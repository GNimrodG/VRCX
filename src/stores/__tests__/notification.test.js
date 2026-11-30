import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

vi.mock('../../services/database', () => ({
    database: {
        getJoinCount: vi.fn(),
        addNotificationToDatabase: vi.fn(),
        addNotificationV2ToDatabase: vi.fn(),
        updateNotificationExpired: vi.fn(),
        seenNotificationV2: vi.fn(),
        addFriendLogHistory: vi.fn(),
        recordNotificationDelivery: vi.fn(() => Promise.resolve()),
        getAllUserMemos: vi.fn(() => Promise.resolve([])),
        upgradeDatabaseVersion: vi.fn(() => Promise.resolve())
    },
    dbVars: {
        maxTableSize: 1000
    }
}));

vi.mock('../../api', () => ({
    friendRequest: {},
    instanceRequest: {
        getInstance: vi.fn()
    },
    notificationRequest: {
        sendInvite: vi.fn(() => Promise.resolve({})),
        hideNotification: vi.fn(() => Promise.resolve({})),
        getNotifications: vi.fn(() => Promise.resolve({ json: [] })),
        getNotificationsV2: vi.fn(() => Promise.resolve({ json: [] })),
        getHiddenFriendRequests: vi.fn(() => Promise.resolve({ json: [] }))
    },
    queryRequest: {
        fetch: vi.fn()
    }
}));
vi.mock('@/plugins', () => ({
    i18n: {
        global: {
            t: vi.fn((key) => key)
        }
    },
    loadLocalizedStrings: vi.fn(() => Promise.resolve())
}));
vi.mock('vue-i18n', () => ({
    useI18n: () => ({
        t: vi.fn((key) => key),
        locale: ref('en')
    })
}));
vi.mock('../../services/config', () => ({
    default: {
        getBool: vi.fn((key, defaultValue) => {
            if (key === 'VRCX_autoDeclineFriendRequests') {
                return Promise.resolve(true);
            }
            return Promise.resolve(defaultValue);
        }),
        getInt: vi.fn((_key, defaultValue) => Promise.resolve(defaultValue)),
        getFloat: vi.fn((_key, defaultValue) => Promise.resolve(defaultValue)),
        getString: vi.fn((_key, defaultValue) => Promise.resolve(defaultValue)),

        setBool: vi.fn(),
        setInt: vi.fn(),
        setFloat: vi.fn(),
        setString: vi.fn(),

        remove: vi.fn(() => Promise.resolve())
    }
}));
vi.mock('../ui', () => ({
    useUiStore: () => ({
        notifyMenu: vi.fn(),
        removeNotify: vi.fn()
    })
}));
import { ref } from 'vue';
vi.mock('vue-router', () => ({
    useRouter: () => ({
        currentRoute: ref({
            name: 'test'
        })
    })
}));
vi.mock('../../plugins/router', () => ({
    router: {
        currentRoute: ref({
            name: 'test'
        }),
        push: vi.fn(),
        replace: vi.fn()
    }
}));
vi.mock('../../shared/utils', async () => {
    const actual = await vi.importActual('../../shared/utils');

    return {
        ...(actual ?? {}),
        loadLocalizedStrings: vi.fn(() => Promise.resolve())
    };
});

const { database } = await import('../../services/database');
const { notificationRequest } = await import('../../api');

const { useNotificationStore } = await import('../notification');
const { useGeneralSettingsStore } = await import('../settings/general');
const { useUserStore } = await import('../user');
const { useLocationStore } = await import('../location');
const { useFriendStore } = await import('../friend');
const { queryRequest } = await import('../../api');
const { setTempAutoAcceptEnabled, setTempAutoAcceptUserIds } = await import('../../shared/utils/tempAutoAccept');

describe('notification store - auto decline friend requests', () => {
    let notificationStore;
    let generalSettingsStore;

    beforeEach(() => {
        setActivePinia(createPinia());
        vi.clearAllMocks();

        notificationStore = useNotificationStore();
        generalSettingsStore = useGeneralSettingsStore();

        generalSettingsStore.autoDeclineFriendRequests = true;
    });

    it('declines a friend request when join count is 0', async () => {
        vi.mocked(database.getJoinCount).mockResolvedValue({
            joinCount: '0',
            userId: 'usr_test'
        });

        const ref = {
            id: 'not_test',
            type: 'friendRequest',
            senderUserId: 'usr_test',
            senderUsername: 'TestUser'
        };

        // handleNotification normally runs before handlePipelineNotification,
        // so put the notification in the local table first.
        notificationStore.notificationTable.data.push(ref);

        notificationStore.handlePipelineNotification({
            json: ref,
            params: {
                notificationId: ref.id
            }
        });

        await vi.waitFor(() => {
            expect(database.getJoinCount).toHaveBeenCalledWith({
                id: 'usr_test',
                displayName: 'TestUser'
            });
        });

        await vi.waitFor(() => {
            expect(notificationRequest.hideNotification).toHaveBeenCalledWith({
                notificationId: 'not_test'
            });
        });

        await vi.waitFor(() => {
            expect(notificationStore.notificationTable.data).not.toContain(ref);
        });
    });

    it('does not decline when join count is greater than 0', async () => {
        vi.mocked(database.getJoinCount).mockResolvedValue({
            joinCount: '2',
            userId: 'usr_test'
        });

        const ref = {
            id: 'not_test',
            type: 'friendRequest',
            senderUserId: 'usr_test',
            senderUsername: 'TestUser'
        };

        notificationStore.notificationTable.data.push(ref);

        notificationStore.handlePipelineNotification({
            json: ref,
            params: {
                notificationId: ref.id
            }
        });

        await vi.waitFor(() => {
            expect(database.getJoinCount).toHaveBeenCalled();
        });

        expect(notificationRequest.hideNotification).not.toHaveBeenCalled();
        expect(notificationStore.notificationTable.data.some((n) => n.id === 'not_test')).toBe(true);
    });

    it('does nothing when auto decline is disabled', async () => {
        generalSettingsStore.autoDeclineFriendRequests = false;

        const ref = {
            id: 'not_test',
            type: 'friendRequest',
            senderUserId: 'usr_test',
            senderUsername: 'TestUser'
        };

        notificationStore.handlePipelineNotification({
            json: ref,
            params: {
                notificationId: ref.id
            }
        });

        await Promise.resolve();

        expect(database.getJoinCount).not.toHaveBeenCalled();
        expect(notificationRequest.hideNotification).not.toHaveBeenCalled();
    });

    it('does not run auto decline logic for other notification types', async () => {
        const ref = {
            id: 'not_test',
            type: 'invite',
            senderUserId: 'usr_test',
            senderUsername: 'TestUser'
        };

        notificationStore.handlePipelineNotification({
            json: ref,
            params: {
                notificationId: ref.id
            }
        });

        await Promise.resolve();

        expect(database.getJoinCount).not.toHaveBeenCalled();
        expect(notificationRequest.hideNotification).not.toHaveBeenCalled();
    });
});

describe('notification store - temporary auto-accept from specific friends', () => {
    const request = (senderUserId) => ({
        id: `not_${senderUserId}`,
        type: 'requestInvite',
        senderUserId,
        senderUsername: 'Someone'
    });
    let notificationStore;

    beforeEach(() => {
        setActivePinia(createPinia());
        vi.clearAllMocks();
        notificationStore = useNotificationStore();
        useUserStore().currentUser = { id: 'usr_me', status: 'busy' };
        useLocationStore().lastLocation.location = 'wrld_x:123';
        vi.mocked(queryRequest.fetch).mockResolvedValue({ ref: { name: 'World' } });
        setTempAutoAcceptEnabled(false);
        setTempAutoAcceptUserIds([]);
    });

    const receive = (senderUserId) => {
        const ref = request(senderUserId);
        notificationStore.handlePipelineNotification({ json: ref, params: { notificationId: ref.id } });
    };

    it('does nothing for a friend who is not listed (mode Off)', async () => {
        setTempAutoAcceptEnabled(true);
        setTempAutoAcceptUserIds(['usr_listed']);
        receive('usr_other');
        await Promise.resolve();
        expect(queryRequest.fetch).not.toHaveBeenCalled();
    });

    it('invites a listed friend even though the saved mode is Off', async () => {
        setTempAutoAcceptEnabled(true);
        setTempAutoAcceptUserIds(['usr_listed']);
        receive('usr_listed');
        await vi.waitFor(() => {
            expect(notificationRequest.sendInvite).toHaveBeenCalledWith(
                expect.objectContaining({ worldId: 'wrld_x:123', rsvp: true }),
                'usr_listed'
            );
        });
    });

    it('does nothing once switched off again', async () => {
        setTempAutoAcceptUserIds(['usr_listed']);
        receive('usr_listed');
        await Promise.resolve();
        expect(queryRequest.fetch).not.toHaveBeenCalled();
    });
});

describe('notification store - imported ignored friend requests', () => {
    const ignored = {
        id: 'frq_old',
        type: 'friendRequest',
        senderUserId: 'usr_sender',
        senderUsername: 'Sender',
        created_at: '2024-12-05T19:20:11.291Z'
    };
    let notificationStore;

    beforeEach(() => {
        setActivePinia(createPinia());
        vi.clearAllMocks();
        notificationStore = useNotificationStore();
        useUserStore().currentUser = { id: 'usr_me', status: 'busy' };
        vi.mocked(notificationRequest.getHiddenFriendRequests).mockResolvedValue({ json: [ignored] });
    });

    it('logs a PendingFriendRequestImport entry with the request received time, once', async () => {
        await notificationStore.refreshNotifications();
        await notificationStore.refreshNotifications();
        expect(database.addFriendLogHistory).toHaveBeenCalledTimes(1);
        expect(database.addFriendLogHistory).toHaveBeenCalledWith({
            created_at: '2024-12-05T19:20:11.291Z',
            type: 'PendingFriendRequestImport',
            userId: 'usr_sender',
            displayName: 'Sender'
        });
    });

    it('skips senders who are already friends', async () => {
        useFriendStore().friends.set('usr_sender', {});
        await notificationStore.refreshNotifications();
        expect(database.addFriendLogHistory).not.toHaveBeenCalled();
    });
});
