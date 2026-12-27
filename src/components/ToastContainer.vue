<script setup>
import { useToastStore } from '../stores/toast';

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
        class="toast toast-bottom toast-end z-[100] p-4 gap-2 max-w-md w-full sm:w-auto pointer-events-none"
        aria-live="polite"
        aria-atomic="false"
    >
        <TransitionGroup name="toast-slide">
            <div
                v-for="item in toastStore.toasts"
                :key="item.id"
                class="alert shadow-lg pointer-events-auto text-sm py-2.5 px-3.5 flex items-center justify-between gap-3 border border-base-content/10"
                :class="alertClass(item.type)"
                role="status"
            >
                <span class="break-words">{{ item.message }}</span>
                <button
                    type="button"
                    class="btn btn-ghost btn-xs btn-square shrink-0"
                    aria-label="Dismiss notification"
                    @click="toastStore.dismiss(item.id)"
                >
                    ✕
                </button>
            </div>
        </TransitionGroup>
    </div>
</template>

<style scoped>
.toast-slide-enter-active,
.toast-slide-leave-active {
    transition: all 0.2s ease;
}
.toast-slide-enter-from {
    opacity: 0;
    transform: translateY(10px) scale(0.97);
}
.toast-slide-leave-to {
    opacity: 0;
    transform: translateX(16px);
}
</style>
