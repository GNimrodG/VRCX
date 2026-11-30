// Fork-owned (no upstream counterpart). The "Current Instance" snapshot: who is
// in the logged-in user's instance, kept after the game closes.
//
// Upstream's `locationStore.lastLocation` is the live truth, but it lives only
// in the desktop client's memory and `runLastLocationResetFlow` wipes it when
// the game closes. So the desktop client mirrors it into one shared config key
// (`VRCX_currentInstanceSnapshot`). The server persists it and relays the write
// to every other client (`server/src/config-sync.js`), which is how a web
// client sees the live list and how the last instance survives going offline.
//
// Event-driven, no polling: a Vue `watch` on the live state publishes (debounced),
// and the config relay pushes remote changes in.
import { computed, ref, watch } from 'vue';
import { defineStore } from 'pinia';

import configRepository from '../services/config';
import { isRealInstance } from '../shared/utils';
import { useGameStore } from './game';
import { useLocationStore } from './location';

export const CURRENT_INSTANCE_KEY = 'VRCX_currentInstanceSnapshot';
const PUBLISH_DEBOUNCE_MS = 500;

/**
 * @typedef {{ userId: string; displayName: string; joinTime: number }} SnapshotPlayer
 *
 * @typedef {{
 *     location: string;
 *     worldName: string;
 *     players: SnapshotPlayer[];
 *     gameRunning: boolean;
 *     updatedAt: number;
 * }} CurrentInstanceSnapshot
 */

/**
 * @param {any} value Whatever the config key held
 * @returns {CurrentInstanceSnapshot | null}
 */
export function normalizeSnapshot(value) {
    if (!value || typeof value !== 'object' || typeof value.location !== 'string' || !value.location) {
        return null;
    }
    return {
        location: value.location,
        worldName: typeof value.worldName === 'string' ? value.worldName : '',
        players: Array.isArray(value.players)
            ? value.players
                  .filter((p) => p && typeof p.userId === 'string')
                  .map((p) => ({
                      userId: p.userId,
                      displayName: typeof p.displayName === 'string' ? p.displayName : '',
                      joinTime: Number(p.joinTime) || 0
                  }))
            : [],
        gameRunning: value.gameRunning === true,
        updatedAt: Number(value.updatedAt) || 0
    };
}

export const useCurrentInstanceStore = defineStore('CurrentInstance', () => {
    const locationStore = useLocationStore();
    const gameStore = useGameStore();

    /** @type {import('vue').Ref<CurrentInstanceSnapshot | null>} */
    const snapshot = ref(null);
    /** The last snapshot this client wrote, so going offline can re-mark it. */
    let lastPublished = null;
    let publishTimer = null;

    // Only a client that is itself in a real instance has live data to share.
    // Web clients and a desktop client with the game closed never qualify, so
    // they can never overwrite someone else's snapshot with an empty one.
    const isLive = computed(() => gameStore.isGameRunning && isRealInstance(locationStore.lastLocation.location));

    /** @returns {CurrentInstanceSnapshot} */
    function buildLive() {
        const { location, name, playerList } = locationStore.lastLocation;
        return {
            location,
            worldName: name || '',
            players: [...playerList.values()].map((p) => ({
                userId: p.userId,
                displayName: p.displayName || '',
                joinTime: Number(p.joinTime) || 0
            })),
            gameRunning: true,
            updatedAt: Date.now()
        };
    }

    /** @param {CurrentInstanceSnapshot} next */
    function publish(next) {
        lastPublished = next;
        snapshot.value = next;
        clearTimeout(publishTimer);
        publishTimer = setTimeout(() => {
            configRepository.setObject(CURRENT_INSTANCE_KEY, lastPublished).catch((err) => {
                console.error('Failed to publish the current instance snapshot', err);
            });
        }, PUBLISH_DEBOUNCE_MS);
    }

    // Everything the snapshot depends on, minus the timestamp, so an unrelated
    // reactive change doesn't republish an identical list.
    watch(
        () => (isLive.value ? JSON.stringify({ ...buildLive(), updatedAt: 0 }) : null),
        (serialized) => {
            if (serialized) {
                publish(buildLive());
            }
        },
        { flush: 'post' }
    );

    // Game closed: keep the last instance, mark it offline.
    watch(
        () => gameStore.isGameRunning,
        (running) => {
            if (!running && lastPublished) {
                publish({ ...lastPublished, gameRunning: false, updatedAt: Date.now() });
            }
        }
    );

    async function load() {
        if (isLive.value) {
            return;
        }
        snapshot.value = normalizeSnapshot(await configRepository.getObject(CURRENT_INSTANCE_KEY, null));
    }

    /**
     * Another client published a snapshot. Ignored while this client has live
     * data of its own.
     *
     * @param {any} value
     */
    function applyRemote(value) {
        if (isLive.value) {
            return;
        }
        snapshot.value = normalizeSnapshot(value);
    }

    return { snapshot, isLive, load, applyRemote };
});
