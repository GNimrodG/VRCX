import { beforeEach, describe, expect, it, vi } from 'vitest';

const rows = new Map();
const key = (type, id) => `${type}:${id}`;
vi.mock('../../src/services/sqlite.js', () => ({
    default: {
        executeNonQuery: vi.fn(async (sql, params) => {
            if (params?.['@entity_id']) {
                rows.set(key(params['@entity_type'], params['@entity_id']), [params['@data'], params['@now']]);
            }
        }),
        execute: vi.fn(async (cb, sql, params) => {
            const row = rows.get(key(params['@entity_type'], params['@entity_id']));
            if (row) {
                cb(row);
            }
        })
    }
}));

const mod = await import('../src/entity-cache.js');
const WORLD = 'wrld_00000000-0000-0000-0000-000000000001';
const AVATAR = 'avtr_00000000-0000-0000-0000-000000000002';
const OTHER_WORLD = 'wrld_00000000-0000-0000-0000-000000000003';
const get = (path, extra = {}) => ({ url: `https://api.vrchat.cloud/api/1/${path}`, method: 'GET', ...extra });

describe('entity-cache write side', () => {
    beforeEach(() => {
        rows.clear();
        mod.resetEntityCacheForTests();
    });

    it('extracts worlds and avatars from single fetches, PUTs and collections', () => {
        const world = JSON.stringify({ id: WORLD, name: 'W' });
        const avatar = JSON.stringify({ id: AVATAR, name: 'A' });
        expect(mod.extractEntities(get(`worlds/${WORLD}`), 200, world)).toEqual({
            type: 'world',
            entities: [{ id: WORLD, name: 'W' }]
        });
        expect(mod.extractEntities(get(`avatars/${AVATAR}`), 200, avatar)).toEqual({
            type: 'avatar',
            entities: [{ id: AVATAR, name: 'A' }]
        });
        // a mutation returns the updated entity, which must replace the stored copy
        expect(mod.extractEntities(get(`worlds/${WORLD}`, { method: 'PUT' }), 200, world)).toEqual({
            type: 'world',
            entities: [{ id: WORLD, name: 'W' }]
        });
        expect(mod.extractEntities(get(`avatars/${AVATAR}`, { method: 'PUT' }), 200, avatar)).toEqual({
            type: 'avatar',
            entities: [{ id: AVATAR, name: 'A' }]
        });
        expect(mod.extractEntities(get('worlds?search=x'), 200, JSON.stringify([{ id: WORLD }]))).toEqual({
            type: 'world',
            entities: [{ id: WORLD }]
        });
        expect(mod.extractEntities(get('worlds/favorites?n=300'), 200, JSON.stringify([{ id: WORLD }]))).toEqual({
            type: 'world',
            entities: [{ id: WORLD }]
        });
        expect(mod.extractEntities(get('avatars?n=50'), 200, JSON.stringify([{ id: AVATAR }]))).toEqual({
            type: 'avatar',
            entities: [{ id: AVATAR }]
        });
        expect(mod.extractEntities(get('avatars/favorites?n=300'), 200, JSON.stringify([{ id: AVATAR }]))).toEqual({
            type: 'avatar',
            entities: [{ id: AVATAR }]
        });
        // not entities, wrong status/method, an id that doesn't match the path, or unparseable JSON
        expect(mod.extractEntities(get('users/usr_1'), 200, world)).toBeNull();
        expect(mod.extractEntities(get(`worlds/${WORLD}/rating`), 200, JSON.stringify({ value: 1 }))).toBeNull();
        expect(mod.extractEntities(get(`avatars/${AVATAR}/gallery`), 200, JSON.stringify([]))).toBeNull();
        expect(mod.extractEntities(get(`worlds/${OTHER_WORLD}`), 200, world)).toBeNull();
        expect(mod.extractEntities(get(`worlds/${WORLD}`), 404, world)).toBeNull();
        expect(mod.extractEntities(get(`worlds/${WORLD}`, { method: 'DELETE' }), 200, world)).toBeNull();
        expect(mod.extractEntities(get(`worlds/${WORLD}`), 200, 'not json')).toBeNull();
    });

    it('drops non-world/avatar entries from collection responses', async () => {
        await mod.writeEntities(
            'avatar',
            [{ id: 'style_1', name: 'Style' }, { id: AVATAR, name: 'A' }]
        );
        expect(rows.size).toBe(1);
        expect(rows.has(key('avatar', AVATAR))).toBe(true);
    });

    it('merges a partial list entry over a stored full world', async () => {
        await mod.writeEntities('world', [{ id: WORLD, name: 'A', description: 'hello' }]);
        await mod.writeEntities('world', [
            { id: WORLD, name: 'B' },
            { id: OTHER_WORLD, name: 'C' }
        ]);
        expect(JSON.parse(rows.get(key('world', WORLD))[0])).toEqual({
            id: WORLD,
            name: 'B',
            description: 'hello'
        });
        expect(JSON.parse(rows.get(key('world', OTHER_WORLD))[0]).name).toBe('C');
    });

    it('keeps worlds and avatars in separate rows', async () => {
        await mod.writeEntities('world', [{ id: WORLD, name: 'W' }]);
        await mod.writeEntities('avatar', [{ id: AVATAR, name: 'A' }]);
        expect(rows.size).toBe(2);
        expect(JSON.parse(rows.get(key('world', WORLD))[0]).name).toBe('W');
        expect(JSON.parse(rows.get(key('avatar', AVATAR))[0]).name).toBe('A');
    });

    it('ignores entities without a valid id for their type', async () => {
        await mod.writeEntities('world', [{ id: AVATAR }, { id: 'wrld_nope' }, { name: 'no id' }, null]);
        await mod.writeEntities('avatar', [{ id: WORLD }]);
        expect(rows.size).toBe(0);
    });
});

describe('entity-cache read side', () => {
    beforeEach(() => {
        rows.clear();
        mod.resetEntityCacheForTests();
    });

    it('serves stored entities to clients only while fresh', async () => {
        expect(await mod.getStoredEntity('world', WORLD)).toBeNull();
        await mod.writeEntities('world', [{ id: WORLD, name: 'W' }]);
        await mod.writeEntities('avatar', [{ id: AVATAR, name: 'A' }]);
        expect((await mod.getStoredEntity('world', WORLD)).entity.name).toBe('W');
        expect((await mod.getStoredEntity('avatar', AVATAR)).entity.name).toBe('A');
        rows.set(key('world', WORLD), [JSON.stringify({ id: WORLD }), '2020-01-01T00:00:00.000Z']);
        expect(await mod.getStoredEntity('world', WORLD)).toBeNull();
    });

    it('serves only the short fresh window for cache-first reads', async () => {
        await mod.writeEntities('world', [{ id: WORLD, name: 'W' }]);
        expect((await mod.getFreshEntity('world', WORLD)).entity.name).toBe('W');

        const justOutside = new Date(Date.now() - 2 * 60 * 1000).toISOString();
        rows.set(key('world', WORLD), [JSON.stringify({ id: WORLD, name: 'Old' }), justOutside]);
        expect(await mod.getFreshEntity('world', WORLD)).toBeNull();
        // still inside the long fallback window
        expect((await mod.getStoredEntity('world', WORLD)).entity.name).toBe('Old');
    });

    it('rejects unknown or mismatched ids', async () => {
        await mod.writeEntities('world', [{ id: WORLD, name: 'W' }]);
        expect(await mod.getStoredEntity('avatar', WORLD)).toBeNull();
        expect(await mod.getStoredEntity('world', AVATAR)).toBeNull();
        expect(await mod.getStoredEntity('group', WORLD)).toBeNull();
        expect(await mod.getStoredEntity('world', '../etc')).toBeNull();
    });
});
