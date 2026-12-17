<script setup>
import { useToastStore } from '../../stores/toast';
import AppIcon from './AppIcon.vue';

const toastStore = useToastStore();

function alertClass(type) {
    if (type === 'success') return 'alert-success';
    if (type === 'error') return 'alert-error';
    if (type === 'warning') return 'alert-warning';
    return 'alert-info';
}
</script>

<template>
    <div
        v-if="toastStore.toasts.length > 0"
        class="toast toast-center sm:toast-end toast-bottom z-50 w-full max-w-sm px-4 sm:px-0 pointer-events-none"
        aria-live="polite"
    >
        <div
            v-for="t in toastStore.toasts"
            :key="t.id"
            :role="t.type === 'error' ? 'alert' : 'status'"
            class="alert shadow-xl border border-base-content/10 text-sm py-2.5 px-3.5 flex items-center justify-between gap-2 pointer-events-auto"
            :class="alertClass(t.type)"
        >
            <span class="min-w-0 break-words">{{ t.message }}</span>
            <button
                type="button"
                class="btn btn-ghost btn-xs btn-square shrink-0"
                aria-label="Dismiss notification"
                @click="toastStore.dismiss(t.id)"
            >
                <AppIcon name="close" />
            </button>
        </div>
    </div>
</template>
