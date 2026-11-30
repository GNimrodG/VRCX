import { mount } from '@vue/test-utils';
import { describe, expect, test, vi } from 'vitest';

vi.mock('@vueuse/core', () => ({ useIntersectionObserver: () => ({ stop: () => {} }) }));
vi.mock('../../../coordinators/userCoordinator', () => ({ showUserDialog: vi.fn() }));
vi.mock('../../../composables/useUserDisplay', () => ({
    useUserDisplay: () => ({ userImage: () => '', userStatusClass: () => '' })
}));
vi.mock('../../../shared/utils', () => ({
    timeToText: (ms) => `${Math.round(ms / 60000)}m`
}));

const { default: CurrentInstancePlayer } = await import('../CurrentInstancePlayer.vue');

const JOINED = Date.parse('2026-11-30T10:00:00Z');
const player = { userId: 'usr_a', joinTime: JOINED, user: { id: 'usr_a', displayName: 'Alice' } };
const stubs = {
    Avatar: { template: '<div><slot /></div>' },
    AvatarImage: true,
    AvatarFallback: true,
    User: true,
    Spinner: true,
    IconFrame: true,
    Timer: { props: ['epoch'], template: '<span class="live-timer">live</span>' }
};

describe('CurrentInstancePlayer', () => {
    test('while the game runs it shows a live timer and is not faded', () => {
        const wrapper = mount(CurrentInstancePlayer, {
            props: { player, gameRunning: true },
            global: { stubs }
        });
        expect(wrapper.find('.live-timer').exists()).toBe(true);
        expect(wrapper.classes()).not.toContain('opacity-50');
    });

    test('after the game closes the timer is frozen at the time we left, and the tile is faded', () => {
        const wrapper = mount(CurrentInstancePlayer, {
            props: { player, gameRunning: false, endedAt: JOINED + 42 * 60_000 },
            global: { stubs }
        });
        expect(wrapper.find('.live-timer').exists()).toBe(false);
        expect(wrapper.text()).toContain('42m');
        expect(wrapper.classes()).toContain('opacity-50');
    });

    test('shows a dash when the join time or end time is unknown', () => {
        const wrapper = mount(CurrentInstancePlayer, {
            props: { player: { ...player, joinTime: 0 }, gameRunning: false, endedAt: JOINED },
            global: { stubs }
        });
        expect(wrapper.text()).toContain('-');
    });
});
