<script setup>
import AppIcon from './AppIcon.vue';

defineProps({
    navigation: { type: Array, default: () => [] },
    isAuthenticated: { type: Boolean, default: false },
    userEmail: { type: String, default: '' },
});

defineEmits(['close', 'logout']);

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
    <div class="drawer-side z-50" v-if="isAuthenticated">
        <label for="my-drawer-3" aria-label="Close sidebar navigation" class="drawer-overlay"></label>
        <nav
            aria-label="Mobile Navigation"
            class="min-h-full w-72 max-w-[85vw] bg-base-200 p-4 flex flex-col gap-3 border-r border-base-content/10 shadow-2xl"
        >
            <div class="flex items-center justify-between pb-3 border-b border-base-content/10">
                <div class="flex items-center gap-2 min-w-0">
                    <span class="inline-block h-2.5 w-2.5 shrink-0 rounded-full bg-primary"></span>
                    <span class="font-bold text-base-content truncate">PocketHost</span>
                </div>
                <label for="my-drawer-3" class="btn btn-ghost btn-sm btn-square" aria-label="Close menu">
                    <AppIcon name="close" />
                </label>
            </div>
            <ul class="menu p-0 gap-1.5 w-full flex-1">
                <li v-for="item in navigation" :key="item.url">
                    <router-link
                        :to="item.url"
                        @click="$emit('close')"
                        class="flex items-center gap-3 px-4 py-3 rounded-xl font-medium text-base-content"
                        active-class="bg-accent/15 text-accent font-semibold"
                    >
                        <AppIcon :name="navIcon(item.url)" icon-class="h-4 w-4 opacity-80" />
                        {{ item.title }}
                    </router-link>
                </li>
            </ul>
            <div class="pt-3 border-t border-base-content/10 space-y-2.5">
                <p v-if="userEmail" class="text-xs opacity-65 px-1 truncate" :title="userEmail">
                    Signed in as <span class="font-medium text-base-content">{{ userEmail }}</span>
                </p>
                <button type="button" class="btn btn-outline btn-sm w-full" @click="$emit('logout')">
                    Sign out
                </button>
            </div>
        </nav>
    </div>
</template>
