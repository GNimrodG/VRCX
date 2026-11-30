<template>
    <div
        ref="el"
        :class="{ 'opacity-50': frozen }"
        class="box-border flex w-[167px] cursor-pointer items-center p-1.5 text-[13px] hover:rounded-[25px_5px_5px_25px]"
        @click="showUserDialog(player.userId)">
        <div class="relative mr-2.5 inline-block size-9 flex-none" :class="userStatusClass(player.user)">
            <Avatar class="size-9">
                <AvatarImage :src="userImage(player.user, true)" class="object-cover" />
                <AvatarFallback>
                    <User class="size-4 text-muted-foreground" />
                </AvatarFallback>
            </Avatar>
            <IconFrame :icon-frame="player.user.iconFrame" />
        </div>
        <div class="flex-1 overflow-hidden">
            <span
                class="block truncate font-medium leading-[18px]"
                :style="{ color: player.user.$userColour }"
                v-text="player.user.displayName || player.userId"></span>
            <span v-if="frozen" class="block truncate text-xs">{{ timeInInstance }}</span>
            <span v-else-if="player.user.location === 'traveling'" class="block truncate text-xs">
                <Spinner class="mr-1 inline-block" />
                <Timer :epoch="player.user.$travelingToTime" />
            </span>
            <span v-else class="block truncate text-xs">
                <Timer :epoch="player.joinTime" />
            </span>
        </div>
    </div>
</template>

<script setup>
    import { computed, ref } from 'vue';
    import { useIntersectionObserver } from '@vueuse/core';
    import { User } from 'lucide-vue-next';
    import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
    import { Spinner } from '@/components/ui/spinner';

    import { timeToText } from '../../shared/utils';
    import { showUserDialog } from '../../coordinators/userCoordinator';
    import { useUserDisplay } from '../../composables/useUserDisplay';

    import IconFrame from '../../components/IconFrame.vue';
    import Timer from '../../components/Timer.vue';

    const props = defineProps({
        player: { type: Object, required: true },
        // 0 while the player is here and the game is running. Otherwise the
        // moment their time stopped: when they left, or when we did (the game
        // closed). The timer freezes there and the tile fades.
        frozenAt: { type: Number, default: 0 }
    });
    const emit = defineEmits(['visible']);

    const { userImage, userStatusClass } = useUserDisplay();

    // The tile is shown straight away from the snapshot's own data; its full
    // profile is only requested once the tile is (nearly) on screen, so a big
    // instance doesn't fetch everyone up front.
    const frozen = computed(() => props.frozenAt > 0);
    const timeInInstance = computed(() =>
        frozen.value && props.player.joinTime ? timeToText(Math.max(0, props.frozenAt - props.player.joinTime)) : '-'
    );

    const el = ref(null);
    const { stop } = useIntersectionObserver(
        el,
        ([entry]) => {
            if (entry?.isIntersecting) {
                emit('visible');
                stop();
            }
        },
        { rootMargin: '120px' }
    );
</script>
