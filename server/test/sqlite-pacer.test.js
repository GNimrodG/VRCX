/**
 * `window.SQLite` is time-sliced (server/src/shims/sqlite-pacer.js): upstream
 * loops fire one database call per friend without yielding, and behind
 * `node:sqlite` such a loop held the event loop for 11.8 s at login on a
 * 2,000-friend account. The clock is injected so the slicing is deterministic.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PacedSQLite, runAsSeparateCaller, TRANSACTION_STALL_MS } from '../src/shims/sqlite-pacer.js';
import { SQLiteShim } from '../src/shims/sqlite.js';

/** Every read of the clock moves it on by `step` ms. */
function steppingClock(step) {
    let t = 0;
    return () => (t += step);
}

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

// Each plays a caller of its own: a `BEGIN` marks the async context it is
// issued in, and every caller in a test would otherwise share the test's.
const asCaller = runAsSeparateCaller;

/** Waits, in real turns of the event loop, until the queue is empty. */
async function drained(paced) {
    let turns = 0;
    while (paced.pending > 0) {
        await nextTurn();
        turns += 1;
    }
    return turns;
}

describe('PacedSQLite', () => {
    /** @type {SQLiteShim} */
    let shim;

    beforeEach(() => {
        shim = new SQLiteShim().open(':memory:');
        shim.ExecuteNonQuery('CREATE TABLE t (id INTEGER PRIMARY KEY, v INTEGER)');
    });

    afterEach(() => {
        shim.close();
    });

    it('runs statements at once while the turn has time left, as before', () => {
        const paced = new PacedSQLite(shim, { now: () => 0 });
        expect(paced.ExecuteNonQuery('INSERT INTO t (v) VALUES (1)')).toBe(1);
        expect(paced.ExecuteInsert('INSERT INTO t (v) VALUES (2)')).toBe(2);
        expect(paced.Execute('SELECT v FROM t ORDER BY id')).toEqual([[1], [2]]);
        expect(paced.ExecuteJson('SELECT COUNT(*) FROM t')).toBe('[[2]]');
        expect(paced.pending).toBe(0);
    });

    it('slices a loop that runs past the budget, in order, across several turns', async () => {
        const paced = new PacedSQLite(shim, { budgetMs: 50, now: steppingClock(10) });
        const results = [];
        // An upstream-style loop: one write per item, nothing awaited.
        for (let i = 0; i < 40; i += 1) {
            results.push(paced.ExecuteNonQuery('INSERT INTO t (v) VALUES (@v)', { '@v': i }));
        }
        // A read issued after the writes must see every one of them.
        const read = paced.Execute('SELECT v FROM t ORDER BY id');

        expect(results.some((r) => r instanceof Promise)).toBe(true);
        expect(paced.pending).toBeGreaterThan(0);

        let turns = 0;
        while (paced.pending > 0) {
            await nextTurn();
            turns += 1;
        }
        expect(turns).toBeGreaterThan(1);
        expect(await Promise.all(results)).toEqual(Array(40).fill(1));
        expect(await read).toEqual(Array.from({ length: 40 }, (_, i) => [i]));
    });

    it('rejects a queued statement that fails, and keeps going', async () => {
        const paced = new PacedSQLite(shim, { budgetMs: 0, now: steppingClock(1) });
        paced.ExecuteNonQuery('INSERT INTO t (v) VALUES (1)');
        const bad = paced.ExecuteNonQuery('INSERT INTO missing (v) VALUES (1)');
        const good = paced.ExecuteNonQuery('INSERT INTO t (v) VALUES (2)');
        await expect(bad).rejects.toThrow(/no such table: missing/);
        expect(await good).toBe(1);
    });

    it('flushes a backlog on demand, as shutdown does', async () => {
        const paced = new PacedSQLite(shim, { budgetMs: 0, now: steppingClock(1) });
        const calls = [];
        for (let i = 0; i < 10; i += 1) {
            calls.push(paced.ExecuteNonQuery('INSERT INTO t (v) VALUES (@v)', { '@v': i }));
        }
        expect(paced.pending).toBeGreaterThan(0);

        paced.flush();

        expect(paced.pending).toBe(0);
        expect(await Promise.all(calls)).toEqual(Array(10).fill(1));
        expect(shim.Execute('SELECT COUNT(*) FROM t')[0][0]).toBe(10);
    });

    it('never splits a transaction, even far past the budget', async () => {
        const paced = new PacedSQLite(shim, { budgetMs: 0, now: steppingClock(100) });
        paced.ExecuteNonQuery('INSERT INTO t (v) VALUES (0)'); // uses up the turn
        const calls = [paced.ExecuteNonQuery('BEGIN')];
        for (let i = 1; i <= 5; i += 1) {
            calls.push(paced.ExecuteNonQuery('INSERT INTO t (v) VALUES (@v)', { '@v': i }));
        }
        calls.push(paced.ExecuteNonQuery('COMMIT'));
        // Another caller, after the transaction.
        calls.push(paced.ExecuteNonQuery('BEGIN'));
        calls.push(paced.ExecuteNonQuery('INSERT INTO t (v) VALUES (6)'));
        calls.push(paced.ExecuteNonQuery('COMMIT'));

        await nextTurn();
        await nextTurn();
        // The first transaction was run whole in one slice.
        expect(shim.Execute('SELECT COUNT(*) FROM t')[0][0]).toBeGreaterThanOrEqual(6);
        expect(shim.inTransaction).toBe(false);

        await Promise.all(calls);
        expect(shim.Execute('SELECT v FROM t ORDER BY id')).toEqual([[0], [1], [2], [3], [4], [5], [6]]);
    });

    it('runs statements at once while a transaction is open', async () => {
        const paced = new PacedSQLite(shim, { budgetMs: 0, now: steppingClock(100) });
        paced.ExecuteNonQuery('SELECT 1'); // uses up the turn
        await nextTurn();
        await nextTurn();
        expect(paced.ExecuteNonQuery('BEGIN')).not.toBeInstanceOf(Promise);
        // Past the budget, but inside the transaction: still immediate.
        expect(paced.ExecuteNonQuery('INSERT INTO t (v) VALUES (1)')).toBe(1);
        expect(paced.ExecuteNonQuery('COMMIT')).not.toBeInstanceOf(Promise);
        expect(paced.pending).toBe(0);
        expect(shim.Execute('SELECT v FROM t')).toEqual([[1]]);
    });

    it('keeps other callers out of a queued transaction whose caller awaits each statement', async () => {
        const paced = new PacedSQLite(shim, { budgetMs: 50, now: steppingClock(10) });
        const insert = (v) => paced.ExecuteNonQuery('INSERT INTO t (v) VALUES (@v)', { '@v': v });
        // A backlog from one caller, an upstream-style transaction from another
        // in the middle of it, rolled back.
        const others = [];
        asCaller(() => {
            for (let v = 0; v < 10; v += 1) {
                others.push(insert(v));
            }
        });
        const transaction = asCaller(async () => {
            await paced.ExecuteNonQuery('BEGIN');
            await insert(1000);
            await paced.ExecuteNonQuery('ROLLBACK');
        });
        asCaller(() => {
            for (let v = 10; v < 40; v += 1) {
                others.push(insert(v));
            }
        });

        const turns = await drained(paced);
        await transaction;

        // Still sliced: the BEGIN did not pull the rest of the backlog into one turn.
        expect(turns).toBeGreaterThan(2);
        // Nothing but the transaction's own row was rolled back.
        expect(await Promise.all(others)).toEqual(Array(40).fill(1));
        expect(shim.Execute('SELECT v FROM t ORDER BY v')).toEqual(Array.from({ length: 40 }, (_, v) => [v]));
        expect(shim.inTransaction).toBe(false);
    });

    it('holds a statement from another caller until the open transaction closes', async () => {
        const paced = new PacedSQLite(shim, { now: () => 0 });
        await asCaller(async () => {
            await paced.ExecuteNonQuery('BEGIN');
            await paced.ExecuteNonQuery('INSERT INTO t (v) VALUES (1)');
            // Within budget and nothing queued, yet it must not join the transaction.
            const other = asCaller(() => paced.ExecuteNonQuery('INSERT INTO t (v) VALUES (2)'));
            expect(other).toBeInstanceOf(Promise);
            await nextTurn();
            expect(paced.pending).toBe(1);
            await paced.ExecuteNonQuery('ROLLBACK');
            expect(await other).toBe(1);
        });
        expect(shim.Execute('SELECT v FROM t')).toEqual([[2]]);
    });

    it("makes a second caller's transaction wait for the first instead of failing", async () => {
        const paced = new PacedSQLite(shim, { now: () => 0 });
        const transaction = (v) =>
            asCaller(async () => {
                await paced.ExecuteNonQuery('BEGIN');
                await nextTurn(); // the other caller's BEGIN arrives while this one is open
                await paced.ExecuteNonQuery('INSERT INTO t (v) VALUES (@v)', { '@v': v });
                await paced.ExecuteNonQuery('COMMIT');
            });
        await Promise.all([transaction(1), transaction(2)]);
        expect(shim.Execute('SELECT v FROM t ORDER BY v')).toEqual([[1], [2]]);
    });

    it('stops waiting for a transaction whose caller has gone quiet', async () => {
        const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
        let t = 0;
        const paced = new PacedSQLite(shim, { now: () => t });
        asCaller(() => paced.ExecuteNonQuery('BEGIN')); // never closed
        const other = asCaller(() => paced.ExecuteNonQuery('INSERT INTO t (v) VALUES (1)'));
        await nextTurn();
        expect(paced.pending).toBe(1);

        t = TRANSACTION_STALL_MS;
        expect(await other).toBe(1);
        expect(warn).toHaveBeenCalledTimes(1);
        warn.mockRestore();
        shim.ExecuteNonQuery('ROLLBACK');
    });
});
