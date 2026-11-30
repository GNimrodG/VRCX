import { createPinia, defineStore, setActivePinia } from 'pinia';
import { nextTick, ref } from 'vue';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const isGameRunning = ref(false);
const setObject = vi.fn(() => Promise.resolve());
const getObject = vi.fn(() => Promise.resolve(null));

vi.mock('../game', () => ({
    useGameStore: defineStore('GameMock', () => ({ isGameRunning }))
}));
vi.mock('../../services/config', () => ({ default: { setObject, getObject } }));

const { CURRENT_INSTANCE_KEY, normalizeSnapshot, useCurrentInstanceStore } = await import('../currentInstance');
const { useLocationStore } = await import('../location');

const LOCATION = 'wrld_00000000-0000-0000-0000-000000000001:12345~region(eu)';

function join(locationStore, userId, displayName, joinTime) {
    locationStore.lastLocation.playerList.set(userId, { userId, displayName, joinTime });
}

describe('normalizeSnapshot', () => {
    test('rejects anything without a location', () => {
        expect(normalizeSnapshot(null)).toBeNull();
        expect(normalizeSnapshot({})).toBeNull();
        expect(normalizeSnapshot({ location: '' })).toBeNull();
        expect(normalizeSnapshot('x')).toBeNull();
    });

    test('keeps only well-formed players and defaults the rest', () => {
        expect(
            normalizeSnapshot({
                location: LOCATION,
                players: [{ userId: 'usr_a', displayName: 'A', joinTime: 5 }, { displayName: 'no id' }, null]
            })
        ).toEqual({
            location: LOCATION,
            worldName: '',
            players: [{ userId: 'usr_a', displayName: 'A', joinTime: 5 }],
            gameRunning: false,
            updatedAt: 0
        });
    });
});

describe('useCurrentInstanceStore', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        setActivePinia(createPinia());
        isGameRunning.value = false;
        setObject.mockClear();
        getObject.mockReset().mockResolvedValue(null);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    test('publishes the live player list, debounced, while in an instance', async () => {
        const store = useCurrentInstanceStore();
        const locationStore = useLocationStore();
        isGameRunning.value = true;
        locationStore.lastLocation.location = LOCATION;
        locationStore.lastLocation.name = 'Home';
        join(locationStore, 'usr_a', 'A', 100);
        await nextTick();
        join(locationStore, 'usr_b', 'B', 200);
        await nextTick();

        expect(store.snapshot.players.map((p) => p.userId)).toEqual(['usr_a', 'usr_b']);
        expect(store.snapshot.gameRunning).toBe(true);
        expect(setObject).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(600);
        expect(setObject).toHaveBeenCalledTimes(1);
        expect(setObject.mock.calls[0][0]).toBe(CURRENT_INSTANCE_KEY);
        expect(setObject.mock.calls[0][1].players).toHaveLength(2);
    });

    test('keeps the last instance, marked offline, when the game closes', async () => {
        const store = useCurrentInstanceStore();
        const locationStore = useLocationStore();
        isGameRunning.value = true;
        locationStore.lastLocation.location = LOCATION;
        join(locationStore, 'usr_a', 'A', 100);
        await nextTick();

        // what runLastLocationResetFlow does when the game exits
        isGameRunning.value = false;
        locationStore.lastLocation.location = '';
        locationStore.lastLocation.playerList = new Map();
        await nextTick();
        await vi.advanceTimersByTimeAsync(600);

        expect(store.snapshot.location).toBe(LOCATION);
        expect(store.snapshot.gameRunning).toBe(false);
        expect(store.snapshot.players).toHaveLength(1);
        expect(setObject.mock.calls.at(-1)[1].gameRunning).toBe(false);
    });

    test('a client that never ran the game publishes nothing', async () => {
        useCurrentInstanceStore();
        isGameRunning.value = true;
        isGameRunning.value = false;
        await nextTick();
        await vi.advanceTimersByTimeAsync(600);
        expect(setObject).not.toHaveBeenCalled();
    });

    test('loads the stored snapshot and applies remote ones unless live', async () => {
        const stored = { location: LOCATION, players: [{ userId: 'usr_a', displayName: 'A', joinTime: 1 }] };
        getObject.mockResolvedValue(stored);
        const store = useCurrentInstanceStore();
        await store.load();
        expect(store.snapshot.players).toHaveLength(1);

        store.applyRemote({ location: LOCATION, players: [], gameRunning: true });
        expect(store.snapshot.players).toHaveLength(0);
        store.applyRemote(null);
        expect(store.snapshot).toBeNull();

        const locationStore = useLocationStore();
        isGameRunning.value = true;
        locationStore.lastLocation.location = LOCATION;
        join(locationStore, 'usr_live', 'Live', 1);
        await nextTick();
        store.applyRemote(stored);
        expect(store.snapshot.players.map((p) => p.userId)).toEqual(['usr_live']);
    });
});
