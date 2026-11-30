// Fork-owned (no upstream counterpart). Lets `queryRequest.ts`'s `user`
// resource answer from the server's persistent user cache
// (`server/src/user-cache.js`) instead of spending a VRChat API call.
import type { Json } from '../types/vrcx';
import { applyUser } from '../coordinators/userCoordinator';
import { useUserStore } from '../stores';
import userRequest from './user';

type StoredUser = { user: Json<any>; fetchedAt: number } | null;

/**
 * `userRequest.getUser`, except a user this client has never held in memory is
 * first looked up in the server's persistent cache (a user the server has seen
 * at any point in the last `VRCX_USER_CACHE_TTL` seconds, mass fetches
 * included). `window.UserCache` is installed per platform by
 * `src/plugins/interopApi.js` (clients) and `server/src/webapi-init.js`
 * (server); where it's absent this is exactly `getUser`.
 *
 * A user already in `cachedUsers` always goes to the API: this call is then a
 * refresh, and re-applying older stored data over a newer in-memory ref would
 * fire false feed/notification diffs (`applyUser` diffs existing refs). A
 * brand-new ref is created without diffing, so that path is safe.
 *
 * `user.dialog` and `user.force` deliberately don't use this: opening a
 * profile or pressing refresh asks for fresh data.
 */
export async function getUserPreferCache(params: { userId: string }) {
    const cache = (globalThis as any).UserCache;
    if (cache?.get && !useUserStore().cachedUsers.has(params.userId)) {
        let stored: StoredUser = null;
        try {
            stored = await cache.get(params.userId);
        } catch {
            // a cache miss, not an error
        }
        if (stored?.user?.id === params.userId) {
            const json = { ...stored.user, $lastFetch: stored.fetchedAt };
            return { json, params, ref: applyUser(json) };
        }
    }
    return userRequest.getUser(params);
}
