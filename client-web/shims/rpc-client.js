/**
 * Shared `POST /api/rpc` helper for every phase 4 client shim
 * (`database.js`, `config.js`, `webapi-target.js`) — one place to change if
 * the wire contract (`server/src/rpc.js`) ever does. Same-origin only (the
 * project's phase 4 decision: the server serves the built client itself, so
 * there is no cross-origin case to handle here — see `client-web/bootstrap.js`).
 *
 * Arguments and results go through `server/src/rpc-codec.js`, so a `Map`,
 * `Set` or `undefined` arrives as itself on both sides (see that file).
 */

import { decodeRpcValue, rpcReplacer } from '../../server/src/rpc-codec.js';

/**
 * Identifies this page to the server so settings sync (`config-sync.js`) does
 * not echo this client's own writes back to it. One per page load, so two tabs
 * count as two clients.
 */
export const clientId = (globalThis.crypto?.randomUUID?.() ?? `c${Math.random().toString(36).slice(2)}${Date.now()}`)
    .replaceAll(/[^A-Za-z0-9_-]/g, '')
    .slice(0, 64);

/**
 * @param {'db' | 'config' | 'webapi' | 'usercache' | 'entitycache'} target
 * @param {string} method
 * @param {any[]} [args]
 * @returns {Promise<any>}
 */
export async function rpcCall(target, method, args = []) {
    const response = await fetch('/api/rpc', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-Vrcx-Client': clientId },
        body: JSON.stringify({ target, method, args }, rpcReplacer)
    });
    if (response.status === 401) {
        throw new Error('Not authenticated with the VRCX server');
    }
    if (response.status === 413) {
        throw new Error(`RPC request too large: ${target}.${method}`);
    }
    const body = await response.json();
    if (!body.ok) {
        throw new Error(body.error ?? 'RPC call failed');
    }
    return decodeRpcValue(body.result);
}
