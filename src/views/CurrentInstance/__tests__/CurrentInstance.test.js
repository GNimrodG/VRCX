import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h, KeepAlive, nextTick, ref } from 'vue';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const L1 = 'wrld_00000000-0000-0000-0000-000000000001:1~region(eu)';
const L2 = 'wrld_00000000-0000-0000-0000-000000000002:2~region(eu)';

const mocks = vi.hoisted(() => ({
    getInstance: vi.fn(),
    fetch: vi.fn(),
    snapshot: null,
    cachedUsers: null
}));

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key) => key }) }));
vi.mock('../../../api', () => ({
    instanceRequest: { getInstance: (...args) => mocks.getInstance(...args) },
    queryRequest: { fetch: (...args) => mocks.fetch(...args) }
}));
vi.mock('../../../coordinators/userCoordinator', () => ({ showUserDialog: vi.fn() }));
vi.mock('../../../coordinators/worldCoordinator', () => ({ showWorldDialog: vi.fn() }));
vi.mock('../../../composables/useUserDisplay', () => ({
    useUserDisplay: () => ({ userImage: () => '', userStatusClass: () => '' })
}));
vi.mock('../../../shared/utils', () => ({
    compareByDisplayName: () => 0,
    isRealInstance: () => true,
    timeToText: () => '1m',
    parseLocation: (tag) => {
        const [worldId, rest = ''] = String(tag).split(':');
        return { tag, worldId, instanceId: rest, shortName: '', isRealInstance: Boolean(tag), userId: '' };
    }
}));
vi.mock('../../../stores', async () => {
    const { reactive: r } = await import('vue');
    const state = {
        friends: r(new Map()),
        gallery: { showFullscreenImageDialog: () => {} },
        location: { lastLocation: r({ location: '' }) },
        user: { cachedUsers: r(new Map()), currentUser: r({ id: 'usr_me' }) }
    };
    return {
        useFriendStore: () => ({ friends: state.friends }),
        useGalleryStore: () => state.gallery,
        useLocationStore: () => state.location,
        useUserStore: () => state.user
    };
});
vi.mock('../../../stores/currentInstance', () => ({
    orderPlayers: (rows) => rows,
    useCurrentInstanceStore: () => ({ snapshot: mocks.snapshot })
}));
vi.mock('@/components/ui/avatar', () => ({
    Avatar: { template: '<div><slot /></div>' },
    AvatarImage: { template: '<div />' },
    AvatarFallback: { template: '<div />' }
}));

const { default: CurrentInstance } = await import('../CurrentInstance.vue');

const stubs = {
    InstanceActionBar: true,
    InstanceInfo: true,
    LocationWorld: true,
    IconFrame: true,
    CurrentInstancePlayer: true,
    User: true
};

const snapshotFor = (location) => ({
    location,
    worldName: 'World',
    players: [{ userId: 'usr_a', displayName: 'A', joinTime: 1, leftTime: 0 }],
    gameRunning: true,
    updatedAt: 1
});

describe('CurrentInstance (hidden tab)', () => {
    let page;
    let snapshot;

    beforeEach(() => {
        mocks.getInstance.mockReset().mockResolvedValue({ ref: { id: 'x', world: {} } });
        mocks.fetch.mockReset().mockResolvedValue({});
        snapshot = ref(snapshotFor(L1));
        mocks.snapshot = snapshot;
        page = ref('instance');
    });

    // Same shape as MainLayout: routed views inside a <KeepAlive>.
    const mountHost = () =>
        mount(
            defineComponent({
                render: () =>
                    h(KeepAlive, null, [page.value === 'instance' ? h(CurrentInstance) : h('div', { key: 'other' })])
            }),
            { global: { stubs } }
        );

    test('fetches the instance when the tab is shown', async () => {
        mountHost();
        await flushPromises();
        expect(mocks.getInstance).toHaveBeenCalledTimes(1);
        expect(mocks.getInstance.mock.calls[0][0].worldId).toBe(L1.split(':')[0]);
    });

    test('a new instance joined while the tab is hidden costs no requests until it is shown', async () => {
        mountHost();
        await flushPromises();
        mocks.getInstance.mockClear();

        page.value = 'other';
        await nextTick();
        snapshot.value = snapshotFor(L2);
        await flushPromises();
        expect(mocks.getInstance).not.toHaveBeenCalled();

        page.value = 'instance';
        await flushPromises();
        expect(mocks.getInstance).toHaveBeenCalledTimes(1);
        expect(mocks.getInstance.mock.calls[0][0].worldId).toBe(L2.split(':')[0]);
    });

    test('hiding and showing the tab again for the same instance does not refetch', async () => {
        mountHost();
        await flushPromises();
        mocks.getInstance.mockClear();

        page.value = 'other';
        await nextTick();
        page.value = 'instance';
        await flushPromises();
        expect(mocks.getInstance).not.toHaveBeenCalled();
    });
});
