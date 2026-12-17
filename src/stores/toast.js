import { defineStore } from 'pinia';
import { ref } from 'vue';

let nextToastId = 1;

export const useToastStore = defineStore('toast', () => {
    const toasts = ref([]);

    function dismiss(id) {
        toasts.value = toasts.value.filter((t) => t.id !== id);
    }

    function push({ message, type = 'info', duration = 4500 }) {
        if (!message) return null;
        const id = nextToastId++;
        toasts.value = [...toasts.value.slice(-3), { id, message, type }];
        if (duration > 0 && typeof setTimeout !== 'undefined') {
            setTimeout(() => dismiss(id), duration);
        }
        return id;
    }

    return {
        toasts,
        dismiss,
        push,
        success: (message, duration) => push({ message, type: 'success', duration }),
        error: (message, duration = 6000) => push({ message, type: 'error', duration }),
        warning: (message, duration = 5500) => push({ message, type: 'warning', duration }),
        info: (message, duration) => push({ message, type: 'info', duration }),
    };
});
