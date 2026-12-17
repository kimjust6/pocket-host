<script setup>
import AppIcon from './AppIcon.vue';

defineProps({
    navigation: { type: Array, default: () => [] },
    currentTheme: { type: String, default: 'dark' },
    isAuthenticated: { type: Boolean, default: false },
    userEmail: { type: String, default: '' },
});

defineEmits(['toggle-theme', 'logout']);

const NAV_ICONS = {
    '/': 'server',
    '/proxies': 'globe',
    '/versions': 'layers',
    '/audit': 'file-text',
    '/settings': 'settings',
};

function navIcon(url) {
    return NAV_ICONS[url] || 'server';
}
</script>

<template>
    <nav
        class="navbar glass-surface w-full fixed top-0 left-0 right-0 z-40 border-b border-base-content/10"
        aria-label="Main Navigation"
    >
        <div class="flex-none lg:hidden" v-if="isAuthenticated">
            <label for="my-drawer-3" aria-label="Open sidebar menu" class="btn btn-ghost btn-square btn-sm sm:btn-md">
                <AppIcon name="menu" icon-class="h-5 w-5 stroke-current" />
            </label>
        </div>

        <div class="flex-1 min-w-0 px-2 flex items-center gap-2.5 sm:gap-3">
            <router-link to="/" class="text-base sm:text-lg font-bold tracking-tight text-base-content no-underline flex items-center gap-2 truncate">
                <span class="inline-block h-2.5 w-2.5 shrink-0 rounded-full bg-primary"></span>
                <span class="truncate">PocketHost</span>
            </router-link>
            <span class="badge badge-sm badge-outline opacity-70 hidden sm:inline-flex shrink-0">Control Panel</span>
        </div>

        <div v-if="isAuthenticated" class="hidden flex-none lg:flex items-center gap-1.5 px-2 text-sm">
            <router-link
                v-for="item in navigation"
                :key="item.url"
                :to="item.url"
                class="flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium hover:bg-base-content/5 hover:text-secondary transition-colors duration-200 no-underline text-base-content"
                active-class="bg-accent/15 text-accent font-semibold"
            >
                <AppIcon :name="navIcon(item.url)" icon-class="h-4 w-4 opacity-80" />
                {{ item.title }}
            </router-link>
        </div>

        <div class="flex-none flex items-center gap-1.5 sm:gap-2">
            <span v-if="isAuthenticated && userEmail" class="text-xs opacity-65 hidden md:inline max-w-[14rem] truncate" :title="userEmail">
                {{ userEmail }}
            </span>
            <button
                @click="$emit('toggle-theme')"
                type="button"
                class="btn btn-ghost btn-square btn-sm"
                aria-label="Toggle theme"
                :title="currentTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'"
            >
                <AppIcon name="sun" svg-id="theme-icon-sun" v-show="currentTheme === 'dark'" />
                <AppIcon name="moon" svg-id="theme-icon-moon" v-show="currentTheme === 'nord'" />
            </button>
            <button
                v-if="isAuthenticated"
                @click="$emit('logout')"
                type="button"
                class="btn btn-ghost btn-sm text-xs hidden sm:inline-flex"
            >
                Sign out
            </button>
        </div>
    </nav>
</template>
