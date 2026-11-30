<template>
    <div v-if="users.length" ref="root" class="pl-5.5 grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))]">
        <div
            v-for="user in users"
            :key="user.id"
            :data-user-id="user.id"
            :class="{ 'opacity-50': user.$frozenAt }"
            class="box-border flex min-w-0 items-center p-1.5 text-[13px] cursor-pointer hover:rounded-[25px_5px_5px_25px]"
            @click="showUserDialog(user.id)">
            <div class="relative inline-block flex-none size-9 mr-2.5" :class="userStatusClass(user)">
                <Avatar class="size-9">
                    <AvatarImage :src="userImage(user, true)" class="object-cover" />
                    <AvatarFallback>
                        <User class="size-4 text-muted-foreground" />
                    </AvatarFallback>
                </Avatar>
                <IconFrame :icon-frame="user.iconFrame" />
            </div>
            <div class="flex-1 overflow-hidden">
                <span class="flex items-center gap-1 font-medium leading-4.5">
                    <span class="truncate" :style="{ color: user.$userColour }" v-text="user.displayName || user.id" />
                    <TooltipWrapper
                        v-if="user.id === creatorId"
                        side="top"
                        :content="t('dialog.user.info.instance_creator')">
                        <Crown class="size-3.5 shrink-0 text-yellow-500" />
                    </TooltipWrapper>
                </span>
                <span v-if="user.$frozenAt" class="block truncate text-xs">{{ frozenTime(user) }}</span>
                <span v-else-if="user.location === 'traveling'" class="block truncate text-xs">
                    <Spinner class="inline-block mr-1" />
                    <Timer :epoch="user.$travelingToTime" />
                </span>
                <span v-else class="block truncate text-xs">
                    <Timer :epoch="user.$location_at" />
                </span>
            </div>
        </div>
    </div>
</template>

<script setup>
    import { Crown, User } from 'lucide-vue-next';
    import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
    import IconFrame from '@/components/IconFrame.vue';
    import { Spinner } from '@/components/ui/spinner';
    import { onBeforeUnmount, ref, watch } from 'vue';
    import { useI18n } from 'vue-i18n';

    import { timeToText } from '../shared/utils';
    import { useUserDisplay } from '../composables/useUserDisplay';
    import { showUserDialog } from '../coordinators/userCoordinator';

    const props = defineProps({
        users: {
            type: /** @type {import('vue').PropType<any[]>} */ (Array),
            default: () => []
        },
        creatorId: {
            type: String,
            default: ''
        },
        // Fork: report each tile (once) when it nears the viewport, so the
        // Current Instance page can load profiles lazily.
        observe: {
            type: Boolean,
            default: false
        }
    });
    const emit = defineEmits(['visible']);

    const { t } = useI18n();
    const { userImage, userStatusClass } = useUserDisplay();

    // Fork: a user with `$frozenAt` (Current Instance page) has stopped being
    // timed, because they left or because we did: show how long they were there
    // instead of a live timer, and fade the tile.
    const frozenTime = (user) =>
        user.$frozenAt && user.$location_at ? timeToText(Math.max(0, user.$frozenAt - user.$location_at)) : '-';

    const root = ref(null);
    let observer = null;
    const seen = new Set();
    watch(
        [root, () => props.users, () => props.observe],
        () => {
            observer?.disconnect();
            observer = null;
            if (!props.observe || !root.value || typeof IntersectionObserver === 'undefined') {
                return;
            }
            observer = new IntersectionObserver(
                (entries) => {
                    for (const entry of entries) {
                        const userId = entry.target.dataset.userId;
                        if (entry.isIntersecting && userId && !seen.has(userId)) {
                            seen.add(userId);
                            observer?.unobserve(entry.target);
                            emit('visible', userId);
                        }
                    }
                },
                { rootMargin: '120px' }
            );
            for (const tile of root.value.querySelectorAll('[data-user-id]')) {
                if (!seen.has(tile.dataset.userId)) {
                    observer.observe(tile);
                }
            }
        },
        { flush: 'post', immediate: true }
    );
    onBeforeUnmount(() => observer?.disconnect());
</script>
