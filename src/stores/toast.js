import { defineStore } from 'pinia';
import { ref } from 'vue';

let nextToastId = 1;

export const useToastStore = defineStore('toast', () => {
    const toasts = ref([]);
    const timers = new Map();

    function dismiss(id) {
        const timer = timers.get(id);
        if (timer) {
            clearTimeout(timer);
            timers.delete(id);
        }
        toasts.value = toasts.value.filter((t) => t.id !== id);
    }

    function show(message, type = 'info', durationMs = 4500) {
        const text = String(message || '').trim();
        if (!text) return null;

        const id = nextToastId++;
        const normalizedType = ['success', 'error', 'warning', 'info'].includes(type) ? type : 'info';

        toasts.value = [...toasts.value, { id, message: text, type: normalizedType }];

        if (durationMs > 0) {
            const timer = setTimeout(() => dismiss(id), durationMs);
            timers.set(id, timer);
        }
        return id;
    }

    function success(message, durationMs = 4000) {
        return show(message, 'success', durationMs);
    }

    function error(message, durationMs = 6000) {
        return show(message, 'error', durationMs);
    }

    function warning(message, durationMs = 5000) {
        return show(message, 'warning', durationMs);
    }

    function info(message, durationMs = 4000) {
        return show(message, 'info', durationMs);
    }

    return {
        toasts,
        show,
        success,
        error,
        warning,
        info,
        dismiss,
    };
});
