<script setup>
defineProps({
    navigation: { type: Array, default: () => [] },
    isAuthenticated: { type: Boolean, default: false },
});

defineEmits(['close', 'logout']);
</script>

<template>
    <div class="drawer-side z-50" v-if="isAuthenticated">
        <label for="my-drawer-3" aria-label="Close sidebar navigation" class="drawer-overlay"></label>
        <nav
            aria-label="Mobile Navigation"
            class="min-h-full w-72 max-w-[82vw] bg-base-200 p-4 flex flex-col gap-3 border-r border-base-content/10 shadow-2xl"
        >
            <div class="flex items-center justify-between pb-3 border-b border-base-content/10">
                <span class="font-bold text-base-content">PocketHost</span>
                <label for="my-drawer-3" class="btn btn-ghost btn-sm btn-square" aria-label="Close menu">✕</label>
            </div>
            <ul class="menu p-0 gap-1.5 w-full flex-1">
                <li v-for="item in navigation" :key="item.url">
                    <router-link
                        :to="item.url"
                        @click="$emit('close')"
                        class="flex items-center px-4 py-2.5 rounded-xl font-medium text-base-content"
                        active-class="bg-accent/15 text-accent font-semibold"
                    >
                        {{ item.title }}
                    </router-link>
                </li>
            </ul>
            <button type="button" class="btn btn-outline btn-sm w-full" @click="$emit('logout')">
                Sign out
            </button>
        </nav>
    </div>
</template>
