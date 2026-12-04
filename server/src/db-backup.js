/**
 * Rotating, gzip-compressed "safety backup" of `VRCX.sqlite3`, taken once at
 * `serve` startup before the app opens the database.
 *
 * Why it exists: `serve` mounts the headless app, and mounting it runs the
 * migration layer (`src/stores/vrcx.js`'s `updateDatabaseVersion`). A bad
 * migration, or any other change that writes before anyone notices, is the
 * one class of bug that damages data rather than just breaking a screen. A
 * copy from the previous startup turns that from "lost history" into "lose
 * what happened since the last restart".
 *
 * Why a SQLite snapshot rather than a plain file copy: the database runs in
 * WAL mode (`server/src/shims/sqlite.js`), so `.sqlite3` on its own can be
 * missing everything written since the last checkpoint - exactly the recent
 * data a safety copy is most valuable for. `VACUUM INTO` reads through the
 * WAL and writes one consistent, already-compacted file, without an app-level
 * connection ever existing. It is only a *read* of the source. If SQLite
 * cannot open or read the source at all (a corrupt database, or one another
 * process is mid-write), the snapshot fails and this falls back to a raw file
 * copy - including the `-wal` sidecar - which is still better as forensic
 * evidence than no backup. `serve` takes the database write lock before
 * calling this, so no other `serve`/`pipeline` can be writing to it during
 * the copy.
 *
 * Why gzip: a VRCX database is mostly text, so it compresses to a small
 * fraction of its size, which makes keeping several copies cheap. The
 * snapshot is streamed through `zlib.createGzip()` into a `.part` file and
 * only renamed into place once complete, so a crash or full disk can never
 * leave a truncated file that looks like a restorable backup.
 *
 * Rotation keeps the newest `keep` snapshots (default
 * {@link DEFAULT_BACKUP_COUNT}); `keep = 0` disables the feature. Files are
 * named `VRCX-<ISO timestamp>.sqlite3.gz`, so lexical order is age order and
 * heap/disk details cannot reorder them. Only files matching that exact
 * pattern (and the `-wal.gz` sidecar of the fallback) are ever deleted, so the
 * directory is safe to share.
 */

import {
    copyFileSync,
    createReadStream,
    createWriteStream,
    existsSync,
    mkdirSync,
    readdirSync,
    renameSync,
    rmSync,
    statSync
} from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';

import { log } from './log.js';
import { SQLiteShim } from './shims/sqlite.js';

/** Default snapshots to keep, when neither the flag nor the env var is set. */
export const DEFAULT_BACKUP_COUNT = 5;

/**
 * `backups/` next to the database, rather than in the app data directory:
 * `VRCX_DATABASE` may point anywhere (a Docker volume, a mounted disk), and
 * the copies belong with the file they are copies of.
 *
 * @param {string} databasePath
 * @returns {string}
 */
export function backupDirectoryFor(databasePath) {
    return path.join(path.dirname(databasePath), 'backups');
}

/**
 * Matches only the completed snapshots this module writes. Anything else in
 * the directory is left alone.
 */
const BACKUP_MAIN = /^VRCX-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.sqlite3\.gz$/;
/** Raw-copy fallback sidecar for a `-wal` that could not be snapshotted. */
const BACKUP_WAL = /^VRCX-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.sqlite3-wal\.gz$/;
/** Interrupted `VACUUM INTO` target, stashed WAL, or gzip output, cleaned on the next run. */
const BACKUP_INTERMEDIATE = /^VRCX-.*\.(work|work-wal|part)$/;

/**
 * `--db-backups=N` on `serve`, else `VRCX_DB_BACKUPS`, else
 * {@link DEFAULT_BACKUP_COUNT}. An unparseable value warns and uses the
 * default rather than stopping the server: a typo in a backup setting must
 * not cost more uptime than having no backups would.
 *
 * @param {{ flags?: Record<string, unknown>, env?: Record<string, string | undefined> }} [options]
 * @returns {number}
 */
export function resolveBackupCount({ flags = {}, env = process.env } = {}) {
    const flagValue = flags['db-backups'];
    const raw = typeof flagValue === 'string' ? flagValue : env.VRCX_DB_BACKUPS;
    if (raw === undefined || raw === null || raw === '') {
        return DEFAULT_BACKUP_COUNT;
    }
    const text = String(raw).trim();
    if (!/^\d+$/.test(text)) {
        log.warn(
            `Ignoring invalid backup count ${JSON.stringify(text)} ` +
                `(VRCX_DB_BACKUPS/--db-backups); using ${DEFAULT_BACKUP_COUNT}.`
        );
        return DEFAULT_BACKUP_COUNT;
    }
    return Number(text);
}

/**
 * Takes one compressed snapshot and rotates older ones out.
 *
 * @param {string} databasePath
 * @param {{ keep?: number, now?: Date }} [options]
 * @returns {Promise<string | null>} the snapshot path, or `null` when nothing
 *   was written (backups disabled, or no database yet - a fresh install
 *   creates one on first run, and there is nothing to protect)
 */
export async function backupDatabaseBeforeStartup(
    databasePath,
    { keep = DEFAULT_BACKUP_COUNT, now = new Date() } = {}
) {
    if (!Number.isInteger(keep) || keep <= 0) {
        return null;
    }
    if (!existsSync(databasePath)) {
        return null;
    }

    const directory = backupDirectoryFor(databasePath);
    mkdirSync(directory, { recursive: true });
    removeIntermediates(directory);

    const destination = path.join(directory, backupFileName(now));
    const startedAt = Date.now();

    // Stash the WAL before SQLite touches the database: opening a corrupt
    // database can make SQLite discard a WAL it considers mismatched, which
    // would lose the one sidecar the raw-copy fallback needs.
    const walStash = `${destination}.work-wal`;
    const hasStashedWal = stashWal(databasePath, walStash);

    const snapshotPath = `${destination}.work`;
    if (writeSqliteSnapshot(databasePath, snapshotPath)) {
        const snapshotBytes = statSync(snapshotPath).size;
        rmSync(walStash, { force: true });
        try {
            await gzipFile(snapshotPath, destination);
        } finally {
            rmSync(snapshotPath, { force: true });
        }
        log.info(
            `Startup database backup written to ${destination} ` +
                `(${formatBytes(statSync(destination).size)} from ${formatBytes(snapshotBytes)}, ` +
                `${Date.now() - startedAt}ms, keeping ${keep}).`
        );
    } else {
        try {
            await writeRawCompressedCopy(databasePath, destination, walStash, hasStashedWal);
        } finally {
            rmSync(walStash, { force: true });
        }
        log.warn(
            `Wrote a raw gzip copy of ${databasePath} to ${destination}, because a consistent ` +
                'SQLite snapshot was not possible. The copy may be missing recent WAL data.'
        );
    }

    rotateBackups(directory, keep);
    return destination;
}

/**
 * @param {Date} date
 * @returns {string}
 */
function backupFileName(date) {
    // `2026-12-04T19:30:00.123Z` -> `VRCX-2026-12-04T19-30-00-123Z.sqlite3.gz`.
    // Colons are not portable in filenames (Windows), and the fixed-width
    // format sorts lexically exactly like it sorts chronologically.
    const stamp = date.toISOString().replaceAll(':', '-').replaceAll('.', '-');
    return `VRCX-${stamp}.sqlite3.gz`;
}

/**
 * Streams a file through gzip into `destination`, via a `.part` file that is
 * renamed only on success.
 *
 * @param {string} source
 * @param {string} destination
 * @returns {Promise<void>}
 */
async function gzipFile(source, destination) {
    const partial = `${destination}.part`;
    try {
        await pipeline(createReadStream(source), createGzip(), createWriteStream(partial));
        renameSync(partial, destination);
    } catch (err) {
        rmSync(partial, { force: true });
        throw err;
    }
}

/**
 * @param {string} databasePath
 * @param {string} destination
 * @returns {boolean} whether the snapshot was written
 */
function writeSqliteSnapshot(databasePath, destination) {
    /** @type {SQLiteShim | undefined} */
    let sqlite;
    try {
        // Read-write, not read-only: opening read-write lets SQLite recover a
        // WAL left behind by a crashed process. A read-only connection cannot
        // perform that recovery, and in that exact case (a crash) the backup
        // matters most. No app code runs on this connection.
        sqlite = new SQLiteShim();
        sqlite.open(databasePath);
        sqlite.ExecuteNonQuery(`VACUUM INTO '${destination.replaceAll("'", "''")}'`);
        return true;
    } catch (err) {
        log.warn('Could not snapshot the database with SQLite', {
            message: err instanceof Error ? err.message : String(err)
        });
        // `VACUUM INTO` either writes the whole file or fails; a partial file
        // is not something `VACUUM` should leave, but make sure a failed
        // attempt cannot be mistaken for an older, valid backup.
        rmSync(destination, { force: true });
        return false;
    } finally {
        sqlite?.close();
    }
}

/**
 * Copies the WAL aside, so the raw-copy fallback still has it even if a
 * failed SQLite open discards the original. SQLite's default auto-checkpoint
 * keeps the WAL around 4 MB, so this is cheap.
 *
 * @param {string} databasePath
 * @param {string} stashPath
 * @returns {boolean} whether a WAL was stashed
 */
function stashWal(databasePath, stashPath) {
    const walPath = `${databasePath}-wal`;
    if (!existsSync(walPath)) {
        return false;
    }
    try {
        copyFileSync(walPath, stashPath);
        return true;
    } catch (err) {
        log.warn('Could not stash the database WAL before backing up', {
            message: err instanceof Error ? err.message : String(err)
        });
        return false;
    }
}

/**
 * Fallback for a database SQLite cannot read. Compresses the main file plus
 * the WAL sidecar when present; `-shm` is scratch state that SQLite rebuilds
 * from the WAL, so it is deliberately not copied.
 *
 * @param {string} databasePath
 * @param {string} destination
 * @param {string} walStash
 * @param {boolean} hasStashedWal
 * @returns {Promise<void>}
 */
async function writeRawCompressedCopy(databasePath, destination, walStash, hasStashedWal) {
    await gzipFile(databasePath, destination);
    if (hasStashedWal) {
        await gzipFile(walStash, destination.replace(/\.sqlite3\.gz$/, '.sqlite3-wal.gz'));
    }
}

/**
 * Removes leftovers from an interrupted run. Safe to do before taking a new
 * snapshot: `serve` holds the write lock, so no backup of ours is in flight.
 *
 * @param {string} directory
 */
function removeIntermediates(directory) {
    for (const name of readdirSync(directory)) {
        if (BACKUP_INTERMEDIATE.test(name)) {
            rmSync(path.join(directory, name), { force: true });
        }
    }
}

/**
 * Deletes the oldest snapshots beyond `keep`. Rotation happens after the new
 * snapshot is on disk, so a crash mid-rotation can only leave one extra copy,
 * never one fewer.
 *
 * @param {string} directory
 * @param {number} keep
 */
function rotateBackups(directory, keep) {
    const names = readdirSync(directory)
        .filter((name) => BACKUP_MAIN.test(name))
        .sort();
    const doomed = names.slice(0, Math.max(0, names.length - keep));
    for (const name of doomed) {
        rmSync(path.join(directory, name), { force: true });
        const wal = path.join(directory, name.replace(/\.sqlite3\.gz$/, '.sqlite3-wal.gz'));
        if (BACKUP_WAL.test(path.basename(wal))) {
            rmSync(wal, { force: true });
        }
    }
}

/**
 * @param {number} bytes
 * @returns {string}
 */
function formatBytes(bytes) {
    if (bytes < 1024) {
        return `${bytes} B`;
    }
    if (bytes < 1024 * 1024) {
        return `${(bytes / 1024).toFixed(1)} KB`;
    }
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
