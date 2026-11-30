<template>
    <div class="x-container flex h-full flex-col gap-3 overflow-auto p-4">
        <div class="flex items-center justify-between">
            <span class="header">{{ t('view.current_instance.header') }}</span>
        </div>

        <div v-if="!snapshot" class="rounded-xl bg-(--profile-card) p-6 text-sm text-muted-foreground">
            {{ t('view.current_instance.empty') }}
        </div>

        <!-- A recreation of the "current instance" card on a user's profile
             (UserDialogInfoTab.vue), for the logged-in user and every player. -->
        <div v-else class="rounded-xl bg-(--profile-card) p-3">
            <div class="mb-2 flex items-center justify-between border-b border-muted-foreground/20 pb-1">
                <span class="flex items-center gap-2 text-[10px] font-bold uppercase tracking-wide">
                    {{ t('dialog.user.info.current_instance') }}
                    <span
                        v-if="!snapshot.gameRunning"
                        class="rounded-full border border-muted-foreground/30 px-2 py-0.5 text-[10px] font-normal normal-case tracking-normal text-muted-foreground">
                        {{ t('view.current_instance.last_known', { time: lastSeen }) }}
                    </span>
                </span>
                <span v-if="isRealInstance(L.tag)">
                    <InstanceActionBar
                        class="mb-1"
                        :showButtons="true"
                        :showInstanceInfo="false"
                        :location="L.tag"
                        :shortname="L.shortName"
                        :currentlocation="lastLocation.location"
                        :instance="instance"
                        :friendcount="friendCount"
                        :players="barPlayers"
                        :refresh-tooltip="t('dialog.user.info.refresh_instance_info')"
                        :on-refresh="refreshInstance" />
                </span>
            </div>
            <div class="flex flex-col">
                <div v-if="isRealInstance(L.tag)" class="flex items-start justify-between gap-1.5">
                    <div class="flex min-w-0 flex-1 flex-col justify-between gap-1.5">
                        <span
                            class="text-md block cursor-pointer truncate text-foreground"
                            :title="worldName"
                            @click="showWorldDialog(L.tag)"
                            >{{ worldName }}</span
                        >
                        <div class="flex min-w-0 flex-wrap items-start gap-1.5">
                            <LocationWorld
                                class="inline-flex w-fit min-w-0 max-w-full border-muted-foreground/30 text-sm"
                                :locationobject="L"
                                :currentuserid="currentUser.id" />
                            <InstanceActionBar
                                class="inline-flex max-w-full shrink-0 border-muted-foreground/30 text-sm"
                                :showButtons="false"
                                :showInstanceInfo="true"
                                :location="L.tag"
                                :shortname="L.shortName"
                                :currentlocation="lastLocation.location"
                                :instance="instance"
                                :friendcount="friendCount"
                                :players="barPlayers"
                                :refresh-tooltip="t('dialog.user.info.refresh_instance_info')"
                                :on-refresh="refreshInstance" />
                        </div>
                    </div>
                    <img
                        v-if="instance.world?.thumbnailImageUrl"
                        :src="instance.world.thumbnailImageUrl"
                        class="cursor-pointer"
                        style="width: 80px; height: 60px; border-radius: var(--radius-xl)"
                        loading="lazy"
                        @click="showFullscreenImageDialog(instance.world?.imageUrl)" />
                </div>
                <div class="flex flex-wrap items-start" style="flex: 1; max-height: 60vh; overflow: auto">
                    <div
                        v-if="creatorId"
                        class="box-border flex w-[167px] cursor-pointer items-center p-1.5 text-[13px] hover:rounded-[25px_5px_5px_25px]"
                        @click="showUserDialog(creatorId)">
                        <template v-if="creator">
                            <div
                                class="relative mr-2.5 inline-block size-9 flex-none"
                                :class="userStatusClass(creator)">
                                <Avatar class="size-9">
                                    <AvatarImage :src="userImage(creator, true)" class="object-cover" />
                                    <AvatarFallback>
                                        <User class="size-4 text-muted-foreground" />
                                    </AvatarFallback>
                                </Avatar>
                                <IconFrame :icon-frame="creator.iconFrame" />
                            </div>
                            <div class="flex-1 overflow-hidden">
                                <span
                                    class="block truncate font-medium leading-[18px]"
                                    :style="{ color: creator.$userColour }"
                                    v-text="creator.displayName || creatorId"></span>
                                <span class="block truncate text-xs">{{ t('dialog.user.info.instance_creator') }}</span>
                            </div>
                        </template>
                        <span v-else v-text="creatorId"></span>
                    </div>
                    <CurrentInstancePlayer
                        v-for="player in rows"
                        :key="player.userId"
                        :player="player"
                        :frozen-at="player.frozenAt"
                        @visible="loadUser(player.userId)" />
                </div>
            </div>
        </div>
    </div>
</template>

<script setup>
    import { computed, onActivated, onDeactivated, ref, watch } from 'vue';
    import { User } from 'lucide-vue-next';
    import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
    import { storeToRefs } from 'pinia';
    import { useI18n } from 'vue-i18n';

    import { compareByDisplayName, isRealInstance, parseLocation, timeToText } from '../../shared/utils';
    import { instanceRequest, queryRequest } from '../../api';
    import { showUserDialog } from '../../coordinators/userCoordinator';
    import { showWorldDialog } from '../../coordinators/worldCoordinator';
    import { useFriendStore, useGalleryStore, useLocationStore, useUserStore } from '../../stores';
    import { orderPlayers, useCurrentInstanceStore } from '../../stores/currentInstance';
    import { useUserDisplay } from '../../composables/useUserDisplay';

    import IconFrame from '../../components/IconFrame.vue';
    import InstanceActionBar from '../../components/InstanceActionBar.vue';
    import LocationWorld from '../../components/LocationWorld.vue';
    import CurrentInstancePlayer from './CurrentInstancePlayer.vue';

    const { t } = useI18n();
    const { snapshot } = storeToRefs(useCurrentInstanceStore());
    const { userImage, userStatusClass } = useUserDisplay();
    const { cachedUsers, currentUser } = storeToRefs(useUserStore());
    const { lastLocation } = storeToRefs(useLocationStore());
    const { friends } = storeToRefs(useFriendStore());
    const { showFullscreenImageDialog } = useGalleryStore();

    const L = computed(() => parseLocation(snapshot.value?.location ?? ''));

    // MainLayout keeps visited views alive (KeepAlive), so a hidden view is
    // still mounted and its watchers still run. Everything that talks to the
    // API waits for the tab to actually be looked at. Joins and leaves are
    // tracked regardless, by `stores/currentInstance.js`, and cost no requests.
    const active = ref(true);
    onActivated(() => {
        active.value = true;
    });
    onDeactivated(() => {
        active.value = false;
    });

    // Same role as `userDialog.instance.ref`: the instance's capacity, platform
    // counts, languages, owner and world. Fetched once per location, the first
    // time the tab is shown for it, and again from the pill's refresh button;
    // kept as the last result if VRChat can't answer (a closed instance after
    // the game exited).
    const instance = ref({});
    let fetchedFor = '';
    async function refreshInstance() {
        const location = L.value;
        if (!location.isRealInstance) {
            return;
        }
        try {
            const args = await instanceRequest.getInstance({
                worldId: location.worldId,
                instanceId: location.instanceId
            });
            // Ignore an answer for a location we've since left.
            if (L.value.tag !== location.tag) {
                return;
            }
            instance.value = { ...args.ref };
            // `applyInstance` fills the world in asynchronously, after this
            // copy is taken, so ask for it directly if it's still incomplete.
            if (args.ref.world?.id && !args.ref.world.thumbnailImageUrl) {
                const world = await queryRequest.fetch('world', { worldId: args.ref.world.id });
                if (L.value.tag === location.tag && world?.ref) {
                    instance.value = { ...instance.value, world: world.ref };
                }
            }
        } catch {
            // keep whatever we already have
        }
    }
    function loadInstanceIfNeeded() {
        if (active.value && fetchedFor !== L.value.tag) {
            fetchedFor = L.value.tag;
            refreshInstance();
        }
    }
    watch(
        () => snapshot.value?.location,
        () => {
            // A new instance: drop the old one's details at once (the header
            // falls back to the snapshot's own world name), fetch when shown.
            instance.value = {};
            fetchedFor = '';
            loadInstanceIfNeeded();
        },
        { immediate: true }
    );
    watch(active, loadInstanceIfNeeded);

    const worldName = computed(() => instance.value.world?.name || snapshot.value?.worldName || L.value.worldId);

    const lastSeen = computed(() =>
        snapshot.value?.updatedAt ? timeToText(Date.now() - snapshot.value.updatedAt) : ''
    );

    // The card's creator tile: the instance owner when it's a person.
    const creatorId = computed(() => {
        const ownerId = instance.value.ownerId;
        return L.value.userId || (ownerId && !ownerId.startsWith('grp_') ? ownerId : '');
    });
    const creator = computed(() => (creatorId.value ? (cachedUsers.value.get(creatorId.value) ?? null) : null));
    watch(
        [creatorId, active],
        ([id, isActive]) => {
            if (isActive && id && !cachedUsers.value.has(id)) {
                queryRequest.fetch('user', { userId: id }).catch(() => {});
            }
        },
        { immediate: true }
    );

    // Every player, not only friends. A player this client has never held is a
    // bare object until it's resolved below.
    const rows = computed(() => {
        const current = snapshot.value;
        const list = (current?.players ?? []).map((player) => ({
            ...player,
            // When this player's time stopped: they left, or we did.
            frozenAt: player.leftTime || (current.gameRunning ? 0 : current.updatedAt),
            user: cachedUsers.value.get(player.userId) ?? { id: player.userId, displayName: player.displayName }
        }));
        return orderPlayers(list);
    });

    // The pill counts and lists who is in the instance, not who has left it.
    const presentPlayers = computed(() => (snapshot.value?.players ?? []).filter((p) => !p.leftTime));
    const barPlayers = computed(() => (snapshot.value ? presentPlayers.value : null));
    const friendCount = computed(
        () =>
            presentPlayers.value.filter((p) => p.userId !== currentUser.value.id && friends.value.has(p.userId)).length
    );

    // A player this client has never held is shown from the snapshot at once
    // (name and join time); the full profile is requested lazily, when the
    // tile scrolls into view. The `user` query asks the server's persistent
    // cache first and only then VRChat, and VRChat calls are rate limited
    // (src/api/userCache.ts), so a 60-person instance can't burst the API.
    const requested = new Set();
    function loadUser(userId) {
        if (!active.value || cachedUsers.value.has(userId) || requested.has(userId)) {
            return;
        }
        requested.add(userId);
        queryRequest.fetch('user', { userId }).catch(() => {
            // leave the snapshot's own display name in place
        });
    }
</script>
