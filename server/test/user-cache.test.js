import { beforeEach, describe, expect, it, vi } from 'vitest';

const rows = new Map();
vi.mock('../../src/services/sqlite.js', () => ({
    default: {
        executeNonQuery: vi.fn(async (sql, params) => {
            if (params?.['@user_id']) {
                rows.set(params['@user_id'], [params['@data'], params['@now']]);
            }
        }),
        execute: vi.fn(async (cb, sql, params) => {
            const row = rows.get(params['@user_id']);
            if (row) {
                cb(row);
            }
        })
    }
}));

const mod = await import('../src/user-cache.js');
const ID = 'usr_00000000-0000-0000-0000-000000000001';
const none = () => null;

describe('user-cache resolveUser', () => {
    beforeEach(() => {
        rows.clear();
        mod.resetUserCacheForTests();
    });

    it('prefers the in-memory cache and never fetches', async () => {
        const fetchUser = vi.fn();
        const user = await mod.resolveUser(ID, { getCachedUser: () => ({ id: ID }), fetchUser });
        expect(user.id).toBe(ID);
        expect(fetchUser).not.toHaveBeenCalled();
    });

    it('fetches from VRChat, persists the full object, then serves from the table', async () => {
        const fetchUser = vi.fn(async () => ({ id: ID, displayName: 'A', statusDescription: 'status', location: 'x' }));
        expect((await mod.resolveUser(ID, { getCachedUser: none, fetchUser })).displayName).toBe('A');
        expect(JSON.parse(rows.get(ID)[0])).toEqual({ id: ID, displayName: 'A', statusDescription: 'status', location: 'x' });
        const again = await mod.resolveUser(ID, { getCachedUser: none, fetchUser });
        expect(again.displayName).toBe('A');
        expect(fetchUser).toHaveBeenCalledTimes(1);
    });

    it('shares one request between concurrent lookups and remembers failures', async () => {
        const fetchUser = vi.fn(async () => {
            throw new Error('404');
        });
        const [a, b] = await Promise.all([
            mod.resolveUser(ID, { getCachedUser: none, fetchUser }),
            mod.resolveUser(ID, { getCachedUser: none, fetchUser })
        ]);
        expect([a, b]).toEqual([null, null]);
        await mod.resolveUser(ID, { getCachedUser: none, fetchUser });
        expect(fetchUser).toHaveBeenCalledTimes(1);
    });

    it('falls back to a stale row when VRChat fails', async () => {
        rows.set(ID, [JSON.stringify({ id: ID, displayName: 'Old' }), '2020-01-01T00:00:00.000Z']);
        const fetchUser = vi.fn(async () => {
            throw new Error('down');
        });
        expect((await mod.resolveUser(ID, { getCachedUser: none, fetchUser })).displayName).toBe('Old');
    });
});

describe('user-cache write side', () => {
    const OTHER = 'usr_00000000-0000-0000-0000-000000000002';
    const get = (path, extra = {}) => ({ url: `https://api.vrchat.cloud/api/1/${path}`, method: 'GET', ...extra });

    beforeEach(() => {
        rows.clear();
        mod.resetUserCacheForTests();
    });

    it('extracts users from user, friends-list and search responses only', () => {
        const user = JSON.stringify({ id: ID, displayName: 'A' });
        expect(mod.extractUsers(get(`users/${ID}`), 200, user)).toHaveLength(1);
        expect(mod.extractUsers(get(`users/${ID}?x=1`), 200, user)).toHaveLength(1);
        expect(mod.extractUsers(get('auth/user/friends?n=50'), 200, JSON.stringify([{ id: ID }, { id: OTHER }]))).toHaveLength(2);
        expect(mod.extractUsers(get('users?search=a'), 200, JSON.stringify([{ id: ID }]))).toHaveLength(1);
        // not users, wrong status/method, or an id that doesn't match the path
        expect(mod.extractUsers(get('auth/user'), 200, user)).toEqual([]);
        expect(mod.extractUsers(get(`users/${ID}/feedback`), 200, user)).toEqual([]);
        expect(mod.extractUsers(get(`users/${OTHER}`), 200, user)).toEqual([]);
        expect(mod.extractUsers(get(`users/${ID}`), 404, user)).toEqual([]);
        expect(mod.extractUsers(get(`users/${ID}`, { method: 'PUT' }), 200, user)).toEqual([]);
        expect(mod.extractUsers(get(`users/${ID}`), 200, 'not json')).toEqual([]);
    });

    it('merges a partial friends-list entry over a stored full user', async () => {
        await mod.writeUser({ id: ID, displayName: 'A', bio: 'hello' });
        await mod.writeUsers([{ id: ID, displayName: 'B' }, { id: OTHER, displayName: 'C' }]);
        expect(JSON.parse(rows.get(ID)[0])).toEqual({ id: ID, displayName: 'B', bio: 'hello' });
        expect(JSON.parse(rows.get(OTHER)[0]).displayName).toBe('C');
    });

    it('ignores objects without a valid user id', async () => {
        await mod.writeUsers([{ id: 'grp_x' }, { displayName: 'no id' }, null]);
        expect(rows.size).toBe(0);
    });

    it('serves stored users to clients only while fresh', async () => {
        expect(await mod.getStoredUser(ID)).toBeNull();
        await mod.writeUser({ id: ID, displayName: 'A' });
        expect((await mod.getStoredUser(ID)).user.displayName).toBe('A');
        rows.set(ID, [JSON.stringify({ id: ID }), '2020-01-01T00:00:00.000Z']);
        expect(await mod.getStoredUser(ID)).toBeNull();
        expect(await mod.getStoredUser('../etc')).toBeNull();
    });
});
