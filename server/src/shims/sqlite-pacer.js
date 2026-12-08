/**
 * Time-slices the statements upstream code sends through `window.SQLite`, so
 * a loop of database calls cannot hold the event loop for seconds.
 *
 * Behind .NET every `SQLite.*` call crossed an IPC boundary, so an upstream
 * loop that fires one write per friend only queued messages. Behind
 * `node:sqlite` each call runs to completion where it is made, and `await`ing
 * it yields only to other promises, never to timers or sockets. Found by the
 * audit of 2026-12-05: the first friend-log reconciliation of a 2,000-friend
 * account was one 11.8 s stretch of 8,056 statements. During a stretch like
 * that the server answers nothing, and outgoing connections started just
 * before it time out (see `installConnectAttemptTimeout` in globals.js).
 *
 * The rule: a statement runs at once, exactly as before, while the current
 * turn of the event loop has used less than {@link SLICE_BUDGET_MS}. After
 * that, it and every later statement go into one queue in arrival order,
 * which is worked through in slices of the same length with a real yield
 * (`setImmediate`) between them. One queue in arrival order means a read
 * still sees every write made before it. `src/services/sqlite.js`, the only
 * caller, already `await`s each call, as it did with .NET, so a promise in
 * place of a value changes nothing for it.
 *
 * Transactions. A transaction belongs to the caller that issued its `BEGIN`.
 * That call marks the caller's async context (`AsyncLocalStorage`), so every
 * statement the caller issues afterwards, awaited or not, is recognised as the
 * owner's. While the transaction is open:
 *
 * - the owner's statements run at once, or first if they are queued, whatever
 *   the budget: a transaction is never cut in half by a yield;
 * - everyone else's statements wait in the queue until it closes. They used to
 *   run inside it: a queued `BEGIN` from a caller that awaits each statement
 *   (every upstream transaction does) kept the slice going through the whole
 *   backlog, since its `COMMIT` could not be issued before the slice ended. The
 *   backlog then ran as one hold of the event loop, inside the other caller's
 *   transaction, and a `ROLLBACK` discarded writes already reported as done.
 *
 * A second caller's `BEGIN` waits the same way, where it used to fail with
 * "cannot start a transaction within a transaction". If the owner goes quiet
 * for {@link TRANSACTION_STALL_MS} with the transaction still open, the queue
 * stops waiting for it (and says so), so a transaction that is never closed
 * cannot hold every other statement for ever.
 *
 * A transaction whose owner is not known (opened by a statement other than
 * `BEGIN`, or on the shim directly) is treated as before: a slice keeps going
 * while it is open, and statements from any caller run inside it.
 *
 * Only `window.SQLite` is paced. Server code that holds the shim itself
 * (`handle.sqlite`: the CLI, migrations, the lock, the cookie jar) keeps its
 * synchronous calls.
 *
 * Queued statements would be lost if the process exited with a backlog, so
 * `serve`, `pipeline` and `login` flush the queue before closing the connection
 * (`flushPacedSQLite` in `sqlite.js`).
 *
 * One consequence to know about: upstream methods that fire a write without
 * awaiting it (`addNotificationToDatabase`, `addFriendLogHistory`) can now land
 * a turn or two later, where they used to run before the method returned. Reads
 * through `window.SQLite` keep their order, but a reader that bypasses the
 * queue (`handle.sqlite`) sees the old state in that same turn.
 */

// The real timer and clock, not the globals: a test that fakes timers must
// not stop the database from answering.
import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';
import { setImmediate, setTimeout } from 'node:timers';

import { log } from '../log.js';

const realNow = performance.now.bind(performance);

/** How long one turn of the event loop may spend on queued statements. */
export const SLICE_BUDGET_MS = 50;

/** How long an open transaction's owner may issue nothing before the queue stops waiting for it. */
export const TRANSACTION_STALL_MS = 5000;

/** How often the queue looks again while it waits for a transaction to close. */
const BLOCKED_RETRY_MS = 5;

const BEGIN = /^\s*BEGIN\b/i;

/**
 * The transaction the current async context last began: one token per `BEGIN`.
 * A token outlives its transaction in the contexts that inherited it, which is
 * harmless: it is only ever compared with the open transaction's token.
 *
 * @type {AsyncLocalStorage<object>}
 */
const transactionContext = new AsyncLocalStorage();

/**
 * Runs `fn` as a caller that has begun no transaction, whatever the calling
 * context inherited. Async contexts inherit the mark a `BEGIN` leaves, so work
 * started from inside a transaction's caller counts as that caller unless it
 * is started through here. The tests use it to play several callers.
 *
 * @template T
 * @param {() => T} fn
 * @returns {T}
 */
export function runAsSeparateCaller(fn) {
    return transactionContext.run(undefined, fn);
}

export class PacedSQLite {
    /** @type {import('./sqlite.js').SQLiteShim} */
    #target;
    #budgetMs;
    #now;
    /** @type {{ start: number } | null} the current turn's slice */
    #slice = null;
    /** @type {{ method: string, sql: string, args: unknown, owner: object | undefined, resolve: (value: unknown) => void, reject: (err: unknown) => void }[]} */
    #queue = [];
    #drainScheduled = false;
    /** @type {object | null} the open transaction's owner; null when none is open or its owner is not known */
    #txOwner = null;
    /** When the open transaction's owner last ran a statement. */
    #txActiveAt = 0;

    /**
     * @param {import('./sqlite.js').SQLiteShim} target
     * @param {{ budgetMs?: number, now?: () => number }} [options]
     */
    constructor(target, { budgetMs = SLICE_BUDGET_MS, now = realNow } = {}) {
        this.#target = target;
        this.#budgetMs = budgetMs;
        this.#now = now;
    }

    /** The unpaced shim. */
    get target() {
        return this.#target;
    }

    /** Statements waiting for a slice. */
    get pending() {
        return this.#queue.length;
    }

    /**
     * Runs everything queued right now, ignoring the slice budget and any open
     * transaction, and empties the queue. For shutdown: the queue would
     * otherwise be lost with the connection. Rejections still reach whoever
     * was awaiting the statement.
     */
    flush() {
        this.#drainScheduled = false;
        while (this.#queue.length > 0) {
            this.#settle(this.#queue.shift());
        }
    }

    Execute(sql, args = null) {
        return this.#call('Execute', sql, args);
    }

    ExecuteJson(sql, args = null) {
        return this.#call('ExecuteJson', sql, args);
    }

    ExecuteNonQuery(sql, args = null) {
        return this.#call('ExecuteNonQuery', sql, args);
    }

    ExecuteInsert(sql, args = null) {
        return this.#call('ExecuteInsert', sql, args);
    }

    #call(method, sql, args) {
        let owner = transactionContext.getStore();
        if (typeof sql === 'string' && BEGIN.test(sql)) {
            // From here on, this caller's statements are this transaction's.
            owner = {};
            transactionContext.enterWith(owner);
        }
        const open = this.#target.inTransaction;
        if (open && this.#txOwner !== null) {
            if (owner === this.#txOwner) {
                return this.#run(method, sql, args, owner);
            }
        } else if (this.#queue.length === 0 && (open || this.#withinBudget())) {
            return this.#run(method, sql, args, owner);
        }
        return new Promise((resolve, reject) => {
            this.#queue.push({ method, sql, args, owner, resolve, reject });
            this.#scheduleDrain();
        });
    }

    /** Runs one statement on the shim and keeps track of whose transaction is open. */
    #run(method, sql, args, owner) {
        const wasOpen = this.#target.inTransaction;
        try {
            return this.#target[method](sql, args);
        } finally {
            const isOpen = this.#target.inTransaction;
            if (!isOpen) {
                const waiting = this.#txOwner !== null && this.#queue.length > 0;
                this.#txOwner = null;
                if (waiting) {
                    // Closed: the statements that waited for it need not wait for the retry timer.
                    setImmediate(() => this.#drain());
                }
            } else if (!wasOpen) {
                this.#txOwner = owner ?? null;
                this.#txActiveAt = this.#now();
            } else if (owner !== undefined && owner === this.#txOwner) {
                this.#txActiveAt = this.#now();
            }
        }
    }

    /** Runs a queued statement and settles its promise. */
    #settle(item) {
        try {
            item.resolve(this.#run(item.method, item.sql, item.args, item.owner));
        } catch (err) {
            item.reject(err);
        }
    }

    /** Starts this turn's slice if there is none, and says whether it has time left. */
    #withinBudget() {
        if (this.#slice === null) {
            this.#startSlice();
            return true;
        }
        return this.#now() - this.#slice.start < this.#budgetMs;
    }

    #startSlice() {
        const slice = { start: this.#now() };
        this.#slice = slice;
        // Ends with the turn. Only this turn's slice: an older reset must not
        // clear a newer one.
        setImmediate(() => {
            if (this.#slice === slice) {
                this.#slice = null;
            }
        });
    }

    /** @param {boolean} [blocked] the queue is waiting for a transaction to close */
    #scheduleDrain(blocked = false) {
        if (!this.#drainScheduled) {
            this.#drainScheduled = true;
            if (blocked) {
                setTimeout(() => this.#drain(), BLOCKED_RETRY_MS);
            } else {
                setImmediate(() => this.#drain());
            }
        }
    }

    /**
     * Which queued statement may run next: the first one, or, while a
     * transaction with a known owner is open, that owner's first.
     *
     * @returns {number} its index; -1 while the queue has to wait for the owner
     */
    #nextIndex() {
        if (this.#txOwner === null || !this.#target.inTransaction) {
            return 0;
        }
        const index = this.#queue.findIndex((item) => item.owner === this.#txOwner);
        if (index !== -1) {
            return index;
        }
        if (this.#now() - this.#txActiveAt < TRANSACTION_STALL_MS) {
            return -1;
        }
        log.warn(
            `A database transaction has been open for ${TRANSACTION_STALL_MS} ms with no statement from the caller ` +
                'that began it. Queued statements now run without waiting for it to close.'
        );
        this.#txOwner = null;
        return 0;
    }

    #drain() {
        this.#drainScheduled = false;
        if (this.#queue.length === 0) {
            return;
        }
        this.#startSlice();
        let ran = false;
        let blocked = false;
        while (this.#queue.length > 0) {
            const index = this.#nextIndex();
            if (index === -1) {
                blocked = true;
                break;
            }
            // At least one statement per slice, however slow the last one was,
            // and no yield while a transaction is open.
            if (ran && !this.#target.inTransaction && this.#now() - this.#slice.start >= this.#budgetMs) {
                break;
            }
            this.#settle(this.#queue.splice(index, 1)[0]);
            ran = true;
        }
        if (this.#queue.length > 0) {
            this.#scheduleDrain(blocked);
        }
    }
}
