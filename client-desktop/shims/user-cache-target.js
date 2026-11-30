/**
 * Desktop-client twin of `client-web/shims/user-cache-target.js`: same
 * `window.UserCache` contract over the Electron renderer's RPC channel.
 */
import { rpcCall } from './agent-rpc.js';

export const userCacheTarget = {
    /**
     * @param {string} userId
     * @returns {Promise<{ user: any; fetchedAt: number } | null>}
     */
    async get(userId) {
        try {
            return await rpcCall('usercache', 'get', [userId]);
        } catch {
            return null;
        }
    }
};
