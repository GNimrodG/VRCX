/**
 * A single-writer lock for `VRCX.sqlite3`, held by whichever long-running
 * process (`serve`, `pipeline`) currently owns the VRChat pipeline
 * connection. SQLite/WAL itself gives no exclusivity signal to build this
 * on — `server/src/shims/sqlite.js` deliberately uses `locking_mode=NORMAL`
 * (ported from `Dotnet/SQLite.cs`'s own connection string) so short-lived
 * commands (`query`, `tables`, `info`) can coexist with a running `serve`;
 * `node:sqlite` has no `SQLITE_OPEN_EXCLUSIVE` equivalent either. So this is
 * a hand-rolled PID lockfile next to the database instead, using
 * `fs.openSync(path, 'wx')` — an atomic exclusive-create with no new
 * dependency (throws `EEXIST` if another lock is already there).
 *
 * This only protects against *this fork's own* processes stepping on each
 * other (two `serve`s, or `serve` + `pipeline`, against the same file) —
 * it can't stop an old, unmodified upstream desktop build from opening the
 * same `VRCX.sqlite3` directly, since that build has no idea this lockfile
 * convention exists. That gap is exactly what CLAUDE.md's own "back up
 * VRCX.sqlite3, don't run both at once" warning already covers by
 * documentation; this closes the half of the risk this fork's own code can
 * actually enforce.
 *
 * Staleness used to be checked by pid liveness alone (`kill(pid, 0)`), which
 * is unsound the moment a container is involved: if `serve` is SIGKILLed,
 * OOM-killed, or the host loses power instead of exiting cleanly (so
 * `installLockReleaseOnExit`'s handler never runs), the lockfile survives on
 * the bind-mounted data volume with the old container's pid in it — and a
 * fresh container gets its own, separately-numbered-from-zero pid namespace
 * where pid 1 (or whatever pid got reused) is *always* alive, being that
 * container's own main process. `kill(pid, 0)` has no way to tell "the
 * numerically same pid, but a completely different process" from "still the
 * same process" across that boundary, so the lock looked permanently held —
 * found via a real homelab deployment hitting exactly this after a restart.
 * Fixed by additionally recording each pid's `/proc/<pid>/stat` start-time
 * field (`readProcStartTime`) when the lock is written, and requiring it to
 * still match, when available, before trusting a `kill`-alive pid as the
 * lock's real owner — start time is stable for a process's whole lifetime
 * and, unlike a container's own uptime, measured against the shared host
 * kernel's boot clock, so it stays meaningful across a container restart.
 *
 * That check still assumes the reader and the holder share a PID namespace.
 * Two *live* containers on one data volume don't: each sees the other's pid
 * as missing (or as its own pid 1), so a second `serve` judged the first's
 * lock stale, deleted it and started, and one-off `docker run --rm ...
 * migrate` commands ran against a live server. So each lock now records:
 *
 * - `ns`, the writer's PID-namespace identity (hostname plus the `/proc/self/ns/pid` link on Linux, hostname alone
 *   elsewhere). A reader only probes the pid when `ns` matches its own.
 * - A heartbeat: the holder touches the lock file's mtime every `HEARTBEAT_MS`. A lock from another namespace is held
 *   while its mtime is younger than `STALE_AFTER_MS`, and taken over after that. Without procfs (Windows, macOS) the
 *   heartbeat also settles a reused pid: an alive pid with a stale heartbeat is not the process that wrote the lock.
 * - `token`, a random id, so a process only ever deletes or touches the lock it wrote itself.
 *
 * Taking over a stale lock happens under a short-lived `<lock>.takeover`
 * file (exclusive create), with the staleness re-checked inside it, so two
 * processes that find the same stale lock can't both delete and create.
 */
import { randomUUID } from 'node:crypto';
import {
    closeSync,
    existsSync,
    openSync,
    readFileSync,
    readlinkSync,
    statSync,
    unlinkSync,
    utimesSync,
    writeSync
} from 'node:fs';
import { hostname } from 'node:os';

import { log } from './log.js';

/** How often the holder refreshes the lock file's mtime. */
export const HEARTBEAT_MS = 10_000;
/** A lock whose mtime is older than this is no longer being refreshed. */
export const STALE_AFTER_MS = 60_000;
/** A `.takeover` file older than this was left by a crashed takeover. */
const TAKEOVER_STALE_MS = 10_000;
/** An unparsable lock younger than this is a lock still being written. */
const BEING_WRITTEN_MS = 5_000;

/**
 * @param {string} databasePath
 * @returns {string}
 */
function lockPathFor(databasePath) {
    return `${databasePath}.lock`;
}

/** @type {boolean | undefined} */
let procAvailable;

/**
 * @returns {boolean} Whether `/proc/<pid>/stat` is readable at all on this
 *   platform — checked once via `/proc/self`, which always resolves for
 *   _this_ process if procfs exists at all, regardless of which pid a
 *   later call asks about
 */
function isProcAvailable() {
    if (procAvailable === undefined) {
        procAvailable = existsSync('/proc/self/stat');
    }
    return procAvailable;
}

/** @type {string | undefined} */
let namespaceId;

/**
 * This process's PID-namespace identity: pids recorded under the same value
 * can be probed with `kill`/`/proc`, pids under any other value can't. The
 * hostname alone isn't enough on Linux (a compose `hostname:` can repeat
 * it), and the namespace link alone isn't either (every host's initial
 * namespace has the same inode), so Linux uses both.
 *
 * @returns {string}
 */
export function currentNamespaceId() {
    if (namespaceId === undefined) {
        let ns = '';
        if (isProcAvailable()) {
            try {
                ns = readlinkSync('/proc/self/ns/pid');
            } catch {
                // No namespace link (old kernel, restricted /proc).
            }
        }
        namespaceId = ns ? `${hostname()}/${ns}` : hostname();
    }
    return namespaceId;
}

/**
 * A process's start-time field from `/proc/<pid>/stat` (field 22 — see
 * `man proc`), used as a PID-reuse-proof identity check: unlike the pid
 * itself, this is stable for a given process's whole lifetime and — because
 * it's measured against the *host* kernel's boot clock, not any container's
 * own uptime — stays meaningful across a container restart even though
 * containers get a fresh, reused-from-zero PID namespace each time.
 * `comm` (field 2) is parenthesized and may itself contain spaces/parens,
 * so fields are read from the *last* `)` rather than by splitting on the
 * first space.
 *
 * @param {number} pid
 * @returns {string | null | undefined} The start-time field; `null` if
 *   `/proc` says no such process exists right now; `undefined` if that
 *   can't be determined (no procfs on this platform, or some other read
 *   error) — callers should fall back to a plain `kill(pid, 0)` probe
 */
function readProcStartTime(pid) {
    if (!isProcAvailable()) {
        return undefined;
    }
    let stat;
    try {
        stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    } catch (err) {
        return err.code === 'ENOENT' ? null : undefined;
    }
    try {
        const afterComm = stat.slice(stat.lastIndexOf(')') + 2);
        const fields = afterComm.trim().split(' ');
        return fields[19] ?? undefined;
    } catch {
        return undefined;
    }
}

/**
 * @typedef {{
 *     pid: number;
 *     startedAt: string;
 *     procStart?: string | null;
 *     ns?: string;
 *     token?: string;
 *     heartbeat?: boolean;
 * }} LockRecord
 */

/**
 * @param {string} lockPath
 * @returns {{ record: LockRecord | null; mtimeMs: number } | null} `null` if
 *   the file is missing; `record: null` if it exists but isn't a lock record
 *   (unreadable, not JSON, or empty because its writer is between the
 *   exclusive create and the write)
 */
function readLockFile(lockPath) {
    let mtimeMs;
    try {
        ({ mtimeMs } = statSync(lockPath));
    } catch {
        return null;
    }
    try {
        const record = JSON.parse(readFileSync(lockPath, 'utf8'));
        if (typeof record.pid === 'number') {
            return { record, mtimeMs };
        }
    } catch (err) {
        if (err.code === 'ENOENT') {
            return null;
        }
    }
    return { record: null, mtimeMs };
}

/**
 * @param {number} pid
 * @returns {boolean} Whether `kill(pid, 0)` finds a process
 */
function pidExists(pid) {
    try {
        // Signal 0 sends nothing; it only probes whether the process
        // exists and is signalable. ESRCH = gone, EPERM = alive but owned
        // by someone else (still alive from our point of view — we can't
        // safely treat it as stale).
        process.kill(pid, 0);
        return true;
    } catch (err) {
        return err.code !== 'ESRCH';
    }
}

/**
 * Whether the process that wrote a lock still holds it.
 *
 * - Another PID namespace: its pid means nothing here, so only the heartbeat counts.
 * - This namespace with procfs: pid plus start time, as before.
 * - This namespace without procfs: the pid must exist and, for a lock that keeps a heartbeat, the heartbeat must be
 *   fresh, or the pid was reused.
 *
 * A lock written before these fields existed has no `ns` and no
 * `heartbeat`, and is judged by the pid checks alone, as it used to be.
 *
 * A file that isn't a lock record counts as held for `BEING_WRITTEN_MS`
 * after its mtime: it is most likely a lock whose writer hasn't written it
 * yet, and deleting that would let two processes win.
 *
 * @param {{ record: LockRecord | null; mtimeMs: number }} lock
 * @returns {boolean}
 */
function isHeld({ record, mtimeMs }) {
    const age = Date.now() - mtimeMs;
    if (record === null) {
        return age < BEING_WRITTEN_MS;
    }
    const fresh = age < STALE_AFTER_MS;
    if (record.ns !== undefined && record.ns !== currentNamespaceId()) {
        return fresh;
    }
    const currentStart = readProcStartTime(record.pid);
    if (currentStart === null) {
        return false;
    }
    if (currentStart !== undefined && record.procStart != null) {
        return currentStart === record.procStart;
    }
    if (!pidExists(record.pid)) {
        return false;
    }
    return record.heartbeat === true ? fresh : true;
}

/**
 * Locks this process holds, by database path.
 *
 * @type {Map<string, { token: string; timer: NodeJS.Timeout }>}
 */
const held = new Map();

/**
 * @param {number} ms
 */
function sleepSync(ms) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Runs `fn` while holding `<lockPath>.takeover`. Returns `false` without
 * running it if another process holds that file for the whole wait (~1 s).
 *
 * @param {string} lockPath
 * @param {() => void} fn
 * @returns {boolean}
 */
function withTakeoverMutex(lockPath, fn) {
    const mutexPath = `${lockPath}.takeover`;
    for (let attempt = 0; attempt < 20; attempt++) {
        let fd;
        try {
            fd = openSync(mutexPath, 'wx');
        } catch (err) {
            if (err.code !== 'EEXIST') {
                throw err;
            }
            try {
                if (
                    Date.now() - statSync(mutexPath).mtimeMs >
                    TAKEOVER_STALE_MS
                ) {
                    unlinkSync(mutexPath);
                    continue;
                }
            } catch {
                // Released between our open and stat: retry at once.
                continue;
            }
            sleepSync(50);
            continue;
        }
        try {
            closeSync(fd);
            fn();
        } finally {
            try {
                unlinkSync(mutexPath);
            } catch {
                // Nothing left to clean up.
            }
        }
        return true;
    }
    return false;
}

/**
 * @param {string} databasePath
 * @param {LockRecord | null} record
 * @returns {Error}
 */
function heldError(databasePath, record) {
    const where =
        record?.ns !== undefined && record.ns !== currentNamespaceId()
            ? ` on ${record.ns.split('/')[0]}, another container or machine`
            : '';
    return new Error(
        `Another process already has ${databasePath} open (pid ${record?.pid ?? 'unknown'}${where}). ` +
            'Only one `serve`/`pipeline` can run against a database at a time. ' +
            `If you are sure nothing else is using it, delete ${lockPathFor(databasePath)}.`
    );
}

/**
 * @param {string} databasePath
 * @returns {{ locked: boolean; pid?: number }}
 */
export function isLocked(databasePath) {
    const existing = readLockFile(lockPathFor(databasePath));
    if (existing && isHeld(existing)) {
        return { locked: true, pid: existing.record?.pid };
    }
    return { locked: false };
}

/**
 * Before `acquireLock`: if the lock belongs to another PID namespace, wait
 * while it might only be a dead container's leftover, so a container that
 * restarts after a hard kill starts once the old lock goes stale instead of
 * exiting. Returns as soon as the lock is free or stale, or as soon as its
 * heartbeat moves (the holder is alive, and `acquireLock` will say so).
 * Same-namespace locks return at once: the pid checks settle those.
 *
 * @param {string} databasePath
 * @param {{ pollMs?: number }} [options]
 * @returns {Promise<void>}
 */
export async function waitForForeignLock(databasePath, { pollMs = 2000 } = {}) {
    const lockPath = lockPathFor(databasePath);
    const first = readLockFile(lockPath);
    if (
        !first?.record ||
        first.record.ns === undefined ||
        first.record.ns === currentNamespaceId() ||
        !isHeld(first)
    ) {
        return;
    }
    const waitS = Math.ceil(
        (STALE_AFTER_MS - (Date.now() - first.mtimeMs)) / 1000
    );
    log.warn(
        `${lockPath} belongs to ${first.record.ns.split('/')[0]}, another container or machine. ` +
            `Waiting up to ${waitS}s to see whether it is still running.`
    );
    for (;;) {
        await new Promise((resolve) => setTimeout(resolve, pollMs));
        const current = readLockFile(lockPath);
        if (
            !current ||
            current.record?.token !== first.record.token ||
            current.mtimeMs !== first.mtimeMs ||
            !isHeld(current)
        ) {
            return;
        }
    }
}

/**
 * Keeps the lock's mtime fresh while this process holds it. Stops, loudly,
 * if the file is no longer ours: another process judged it stale (this
 * process was paused for over `STALE_AFTER_MS`) and took it over.
 *
 * @param {string} databasePath
 * @param {string} token
 * @returns {NodeJS.Timeout}
 */
function startHeartbeat(databasePath, token) {
    const lockPath = lockPathFor(databasePath);
    const timer = setInterval(() => {
        if (readLockFile(lockPath)?.record?.token !== token) {
            clearInterval(timer);
            held.delete(databasePath);
            log.error(
                `Lost the write lock on ${databasePath}: ${lockPath} now belongs to another process. ` +
                    'Stop one of them.'
            );
            return;
        }
        try {
            const now = new Date();
            utimesSync(lockPath, now, now);
        } catch {
            // Retried on the next beat.
        }
    }, HEARTBEAT_MS);
    timer.unref();
    return timer;
}

/**
 * Acquires the lock for `databasePath`, throwing a clear error if another
 * live process already holds it. A stale lock is removed under the takeover
 * mutex and the exclusive create retried, so of two processes racing for
 * one lock exactly one wins.
 *
 * @param {string} databasePath
 * @throws If another live process holds the lock
 */
export function acquireLock(databasePath) {
    const lockPath = lockPathFor(databasePath);
    for (let attempt = 0; attempt < 3; attempt++) {
        const token = randomUUID();
        let fd;
        try {
            fd = openSync(lockPath, 'wx');
        } catch (err) {
            if (err.code !== 'EEXIST') {
                throw err;
            }
        }
        if (fd !== undefined) {
            try {
                writeSync(
                    fd,
                    JSON.stringify({
                        pid: process.pid,
                        startedAt: new Date().toISOString(),
                        procStart: readProcStartTime(process.pid) ?? null,
                        ns: currentNamespaceId(),
                        token,
                        heartbeat: true
                    })
                );
            } finally {
                closeSync(fd);
            }
            held.set(databasePath, {
                token,
                timer: startHeartbeat(databasePath, token)
            });
            return;
        }
        const existing = readLockFile(lockPath);
        if (existing && isHeld(existing)) {
            throw heldError(databasePath, existing.record);
        }
        // Stale, or unreadable. Re-check under the mutex: only a file still
        // judged stale there may be deleted, never one another process has
        // just created in its place.
        /** @type {{ record: LockRecord | null } | undefined} */
        let heldBy;
        const ran = withTakeoverMutex(lockPath, () => {
            const current = readLockFile(lockPath);
            if (current && isHeld(current)) {
                heldBy = current;
                return;
            }
            try {
                unlinkSync(lockPath);
            } catch {
                // Already gone; the next exclusive create decides.
            }
        });
        if (heldBy) {
            throw heldError(databasePath, heldBy.record);
        }
        if (!ran) {
            break;
        }
    }
    throw new Error(
        `Could not acquire the lock for ${databasePath} — a concurrent process ` +
            'is racing to acquire it too.'
    );
}

/**
 * Releases the lock if this process holds it. Safe to call when it doesn't
 * (a command that never called `acquireLock`): another process's lock is
 * never deleted.
 *
 * @param {string} databasePath
 */
export function releaseLock(databasePath) {
    const mine = held.get(databasePath);
    if (!mine) {
        return;
    }
    clearInterval(mine.timer);
    held.delete(databasePath);
    const lockPath = lockPathFor(databasePath);
    if (readLockFile(lockPath)?.record?.token !== mine.token) {
        return;
    }
    try {
        unlinkSync(lockPath);
    } catch {
        // Already gone — nothing to do.
    }
}

/**
 * Registers a `process.on('exit', ...)` fallback so the lock is released
 * even if the owning command exits without reaching its own explicit
 * cleanup path (a crash, an uncaught exception). `exit` is the one Node
 * lifecycle event guaranteed to fire synchronously no matter how the
 * process terminates, which is why the release itself has to be the sync
 * `unlinkSync` in `releaseLock` rather than anything async.
 *
 * @param {string} databasePath
 */
export function installLockReleaseOnExit(databasePath) {
    process.on('exit', () => releaseLock(databasePath));
}
