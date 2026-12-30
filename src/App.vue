<script setup>
import { onBeforeUnmount, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import SiteNavbar from './components/layout/SiteNavbar.vue';
import SiteSidebar from './components/layout/SiteSidebar.vue';
import SiteFooter from './components/layout/SiteFooter.vue';
import ToastContainer from './components/ToastContainer.vue';
import { drawerOpen } from './router';
import { useAuthStore } from './stores/auth';
import { useConfigStore } from './stores/config';
import { useThemeStore } from './stores/theme';

const router = useRouter();
const authStore = useAuthStore();
const configStore = useConfigStore();
const themeStore = useThemeStore();

function handleThemeEvent(evt) {
    themeStore.syncFromDom(evt);
}

function handleLogout() {
    authStore.logout();
    drawerOpen.value = false;
    router.push('/login');
}

onMounted(() => {
    window.addEventListener('pageshow', handleThemeEvent);
    window.addEventListener('theme-change', handleThemeEvent);
});

onBeforeUnmount(() => {
    window.removeEventListener('pageshow', handleThemeEvent);
    window.removeEventListener('theme-change', handleThemeEvent);
});
</script>

<template>
    <div class="drawer flex-1">
        <input id="my-drawer-3" v-model="drawerOpen" type="checkbox" class="drawer-toggle" aria-label="Toggle navigation drawer" />
        <div class="drawer-content flex min-h-full flex-col">
            <SiteNavbar
                :navigation="configStore.navigation"
                :current-theme="themeStore.currentTheme"
                :is-authenticated="authStore.isAuthenticated"
                :user-email="authStore.user?.email || ''"
                @toggle-theme="themeStore.toggleTheme()"
                @logout="handleLogout"
            />
            <main id="main-content" tabindex="-1" class="flex-1 pt-20 pb-10">
                <router-view />
            </main>
        </div>
        <SiteSidebar
            :navigation="configStore.navigation"
            :is-authenticated="authStore.isAuthenticated"
            @close="drawerOpen = false"
            @logout="handleLogout"
        />
    </div>
    <SiteFooter />
    <ToastContainer />
</template>
