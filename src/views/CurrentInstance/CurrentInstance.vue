<template>
    <div class="x-container flex h-full flex-col gap-3 p-4">
        <div class="flex items-center justify-between">
            <span class="header">{{ t('view.current_instance.header') }}</span>
        </div>

        <div v-if="!snapshot" class="rounded-xl bg-(--profile-card) p-6 text-sm text-muted-foreground">
            {{ t('view.current_instance.empty') }}
        </div>

        <div v-else class="flex min-h-0 flex-1 flex-col gap-3 rounded-xl bg-(--profile-card) p-3">
            <div class="flex flex-wrap items-center gap-2 border-b border-muted-foreground/20 pb-2">
                <Location class="text-sm" :location="snapshot.location" :hint="snapshot.worldName" />
                <span
                    class="inline-flex items-center gap-1 rounded-full border border-muted-foreground/30 px-2 py-0.5 text-xs">
                    <UsersRound class="size-3.5" />
                    {{ players.length }}
                </span>
                <span
                    v-if="!snapshot.gameRunning"
                    class="inline-flex items-center rounded-full border border-muted-foreground/30 px-2 py-0.5 text-xs text-muted-foreground">
                    {{ t('view.current_instance.last_known', { time: lastSeen }) }}
                </span>
            </div>

            <div class="flex min-h-0 flex-1 flex-wrap content-start items-start overflow-auto">
                <div
                    v-for="player in players"
                    :key="player.userId"
                    class="box-border flex w-[167px] cursor-pointer items-center p-1.5 text-[13px] hover:rounded-[25px_5px_5px_25px]"
                    @click="showUserDialog(player.userId)">
                    <div class="relative mr-2.5 inline-block size-9 flex-none" :class="userStatusClass(player.user)">
                        <Avatar class="size-9">
                            <AvatarImage v-if="player.user" :src="userImage(player.user, true)" class="object-cover" />
                            <AvatarFallback>
                                <User class="size-4 text-muted-foreground" />
                            </AvatarFallback>
                        </Avatar>
                        <IconFrame v-if="player.user" :icon-frame="player.user.iconFrame" />
                    </div>
                    <div class="flex-1 overflow-hidden">
                        <span
                            class="block truncate font-medium leading-[18px]"
                            :style="{ color: player.user?.$userColour }"
                            v-text="player.user?.displayName || player.displayName || player.userId"></span>
                        <span class="block truncate text-xs">
                            <Timer v-if="snapshot.gameRunning" :epoch="player.joinTime" />
                            <span v-else>{{ formatDateFilter(player.joinTime, 'short') }}</span>
                        </span>
                    </div>
                </div>
            </div>
        </div>
    </div>
</template>

<script setup>
    import { computed, watch } from 'vue';
    import { User, UsersRound } from 'lucide-vue-next';
    import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
    import { storeToRefs } from 'pinia';
    import { useI18n } from 'vue-i18n';

    import { formatDateFilter, timeToText } from '../../shared/utils';
    import { queryRequest } from '../../api';
    import { showUserDialog } from '../../coordinators/userCoordinator';
    import { useCurrentInstanceStore } from '../../stores/currentInstance';
    import { useUserDisplay } from '../../composables/useUserDisplay';
    import { useUserStore } from '../../stores';

    import IconFrame from '../../components/IconFrame.vue';
    import Location from '../../components/Location.vue';
    import Timer from '../../components/Timer.vue';

    const { t } = useI18n();
    const { snapshot } = storeToRefs(useCurrentInstanceStore());
    const { cachedUsers } = storeToRefs(useUserStore());
    const { userImage, userStatusClass } = useUserDisplay();

    const players = computed(() =>
        (snapshot.value?.players ?? [])
            .map((player) => ({ ...player, user: cachedUsers.value.get(player.userId) ?? null }))
            .sort((a, b) => a.joinTime - b.joinTime)
    );

    const lastSeen = computed(() =>
        snapshot.value?.updatedAt ? timeToText(Date.now() - snapshot.value.updatedAt) : ''
    );

    // Players this client has never held: resolve them through the `user`
    // query, which asks the server's persistent user cache before VRChat.
    // Three at a time, once per id, so a full instance doesn't burst the API.
    const requested = new Set();
    watch(
        () => snapshot.value?.players,
        async (list) => {
            const missing = (list ?? [])
                .map((p) => p.userId)
                .filter((id) => !cachedUsers.value.has(id) && !requested.has(id));
            missing.forEach((id) => requested.add(id));
            const queue = [...missing];
            await Promise.all(
                Array.from({ length: 3 }, async () => {
                    while (queue.length) {
                        const userId = queue.shift();
                        try {
                            await queryRequest.fetch('user', { userId });
                        } catch {
                            // leave the snapshot's own display name in place
                        }
                    }
                })
            );
        },
        { immediate: true }
    );
</script>
