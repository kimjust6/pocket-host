import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { hostApi, loadStoredAuth } from '../services/hostApi';

export const useAuthStore = defineStore('auth', () => {
    const initial = loadStoredAuth();
    const token = ref(initial.token);
    const user = ref(initial.record);
    const needsSetup = ref(false);
    const initialized = ref(false);

    const isAuthenticated = computed(() => Boolean(token.value));

    async function initialize() {
        if (initialized.value) return;
        try {
            const setup = await hostApi.getSetupStatus();
            needsSetup.value = Boolean(setup?.needsSetup);
        } catch (_) {
            needsSetup.value = false;
        }

        if (token.value && !needsSetup.value) {
            try {
                const refreshed = await hostApi.refreshAuth();
                token.value = refreshed.token;
                user.value = refreshed.record;
            } catch (_) {
                hostApi.logout();
                token.value = '';
                user.value = null;
            }
        }
        initialized.value = true;
    }

    async function login(email, password) {
        const res = await hostApi.login(email, password);
        token.value = res.token;
        user.value = res.record;
        needsSetup.value = false;
        return res;
    }

    async function setup(email, password) {
        await hostApi.completeSetup(email, password);
        needsSetup.value = false;
        return login(email, password);
    }

    function logout() {
        hostApi.logout();
        token.value = '';
        user.value = null;
    }

    return {
        token,
        user,
        needsSetup,
        initialized,
        isAuthenticated,
        initialize,
        login,
        setup,
        logout,
    };
});
