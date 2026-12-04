import type {
    DeleteWorld,
    DeleteWorldRating,
    File,
    GetWorld,
    GetWorldRating,
    LimitedWorld,
    PublishWorld,
    SearchWorlds,
    SetWorldRating,
    UnpublishWorld,
    UpdateWorldRequest,
    World,
    WorldRating
} from 'vrchat';
import type { Json } from '../types/vrcx';
import { patchAndRefetchActiveQuery, queryKeys } from '../queries';
import { request } from '../services/request';
import { applyWorld } from '../coordinators/worldCoordinator';
import { getFreshEntity, getStoredEntity, isUnavailableEntityError } from './entityCache';

const worldReq = {
    /**
     * @param params
     * @param options.force Skip the short cache-first window and ask VRChat
     *   (an explicit refresh); the deleted/private fallback still applies
     */
    async getWorld(
        params: GetWorld['path'],
        options: { force?: boolean } = {}
    ): Promise<{ json: Json<World>; ref: any; params: GetWorld['path'] }> {
        if (!options.force) {
            const stored = await getFreshEntity('world', params.worldId);
            if (stored) {
                const json = { ...stored.entity, $lastFetch: stored.fetchedAt } as Json<World>;
                return {
                    json,
                    params,
                    ref: applyWorld(json)
                };
            }
        }
        try {
            const json = await request(`worlds/${params.worldId}`, {
                method: 'GET'
            });
            return {
                json,
                params,
                ref: applyWorld(json)
            };
        } catch (err) {
            // Deleted/private world (403/404, or request.js's -1 bail for a
            // repeat of one): keep the last data VRChat showed the server
            // instead of surfacing the world as unavailable.
            const stored = isUnavailableEntityError(err) ? await getStoredEntity('world', params.worldId) : null;
            if (!stored) {
                throw err;
            }
            const json = { ...stored.entity, $lastFetch: stored.fetchedAt } as Json<World>;
            return {
                json,
                params,
                ref: applyWorld(json)
            };
        }
    },

    getWorlds(
        params: SearchWorlds['query'],
        option?: string
    ): Promise<{ json: Json<LimitedWorld[]>; params: SearchWorlds['query']; option?: string }> {
        let endpoint = 'worlds';
        if (typeof option !== 'undefined') {
            endpoint = `worlds/${option}`;
        }
        return request(endpoint, {
            method: 'GET',
            params
        }).then((json) => {
            const args = {
                json,
                params,
                option
            };
            for (const json of args.json) {
                applyWorld(json);
            }
            return args;
        });
    },
    deleteWorld(params: DeleteWorld['path']): Promise<{ json: Json<World>; params }> {
        return request(`worlds/${params.worldId}`, {
            method: 'DELETE'
        }).then((json) => {
            const args = {
                json,
                params
            };
            return args;
        });
    },

    saveWorld(
        params: UpdateWorldRequest & { id: string }
    ): Promise<{ json: Json<World>; params: UpdateWorldRequest & { id: string } }> {
        return request(`worlds/${params.id}`, {
            method: 'PUT',
            params
        }).then((json) => {
            const args = {
                json,
                params,
                ref: applyWorld(json)
            };
            patchAndRefetchActiveQuery({
                queryKey: queryKeys.world(args.ref.id),
                nextData: args
            }).catch((err) => {
                console.error('Failed to refresh world query after mutation:', err);
            });
            return args;
        });
    },

    publishWorld(params: PublishWorld['path']): Promise<{ json: unknown; params }> {
        return request(`worlds/${params.worldId}/publish`, {
            method: 'PUT',
            params
        }).then((json) => {
            const args = {
                json,
                params,
                ref: applyWorld(json)
            };
            patchAndRefetchActiveQuery({
                queryKey: queryKeys.world(args.ref.id),
                nextData: args
            }).catch((err) => {
                console.error('Failed to refresh world query after publish:', err);
            });
            return args;
        });
    },

    unpublishWorld(params: UnpublishWorld['path']): Promise<{ json: unknown; params }> {
        return request(`worlds/${params.worldId}/publish`, {
            method: 'DELETE',
            params
        }).then((json) => {
            const args = {
                json,
                params,
                ref: applyWorld(json)
            };
            patchAndRefetchActiveQuery({
                queryKey: queryKeys.world(args.ref.id),
                nextData: args
            }).catch((err) => {
                console.error('Failed to refresh world query after unpublish:', err);
            });
            return args;
        });
    },

    uploadWorldImage(imageData: string): Promise<{ json: Json<File>; params: { tag: string } }> {
        const params = {
            tag: 'worldimage'
        };
        return request('file/image', {
            uploadImage: true,
            matchingDimensions: false,
            postData: JSON.stringify(params),
            imageData
        }).then((json) => {
            const args = {
                json,
                params
            };
            return args;
        });
    },

    getWorldRating(params: GetWorldRating['path']): Promise<{ json: WorldRating; params: GetWorldRating['path'] }> {
        return request(`worlds/${params.worldId}/rating`, {
            method: 'GET'
        }).then((json) => {
            return {
                json,
                params
            };
        });
    },

    setWorldRating(
        params: SetWorldRating['path'] & SetWorldRating['body']
    ): Promise<{ json: Json<WorldRating>; params: SetWorldRating['path'] & SetWorldRating['body'] }> {
        return request(`worlds/${params.worldId}/rating`, {
            method: 'PUT',
            params: { value: params.value }
        }).then((json) => {
            return {
                json,
                params
            };
        });
    },

    deleteWorldRating(
        params: DeleteWorldRating['path']
    ): Promise<{ json: WorldRating; params: DeleteWorldRating['path'] }> {
        return request(`worlds/${params.worldId}/rating`, {
            method: 'DELETE'
        }).then((json) => {
            return {
                json,
                params
            };
        });
    }
};

export default worldReq;
