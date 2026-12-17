<script setup>
import { onMounted, ref } from 'vue';
import { useHostStore } from '../stores/host';

const hostStore = useHostStore();

const maxCrashRetries = ref(3);
const statusMessage = ref('');
const errorMessage = ref('');

const PRESETS = [
    { label: 'Off (0)', value: 0 },
    { label: '1', value: 1 },
    { label: '3', value: 3 },
    { label: '5', value: 5 },
    { label: '10', value: 10 },
];

async function loadSettings() {
    errorMessage.value = '';
    try {
        const settings = await hostStore.fetchSettings();
        maxCrashRetries.value = Number.isInteger(settings?.maxCrashRetries) ? settings.maxCrashRetries : 3;
    } catch (err) {
        errorMessage.value = err?.message || 'Failed to load global settings.';
    }
}

async function handleSave() {
    statusMessage.value = '';
    errorMessage.value = '';

    const parsed = Number(maxCrashRetries.value);
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 0 || parsed > 100) {
        errorMessage.value = 'Max crash retries must be a whole number between 0 and 100.';
        return;
    }

    try {
        const res = await hostStore.saveSettings({ maxCrashRetries: parsed });
        maxCrashRetries.value = res?.settings?.maxCrashRetries ?? parsed;
        if (res?.supervisorSynced === false) {
            statusMessage.value = 'Settings saved to database, but Supervisor could not be reached for live sync.';
        } else {
            statusMessage.value = `Saved global settings (max crash retries: ${maxCrashRetries.value}).`;
        }
    } catch (err) {
        errorMessage.value = err?.message || 'Failed to save global settings.';
    }
}

onMounted(() => {
    loadSettings();
});
</script>

<template>
    <section class="mx-auto max-w-4xl px-4 space-y-6">
        <div>
            <h1 class="text-2xl font-bold text-base-content">Global Settings</h1>
            <p class="text-sm opacity-70">
                Configure host-wide supervisor behavior applied across all managed PocketBase instances.
            </p>
        </div>

        <div v-if="errorMessage" role="alert" class="alert alert-error text-sm flex items-center justify-between gap-2">
            <span>{{ errorMessage }}</span>
            <button type="button" class="btn btn-ghost btn-xs btn-square shrink-0" aria-label="Dismiss error" @click="errorMessage = ''">✕</button>
        </div>
        <div v-if="statusMessage" role="status" class="alert alert-success text-sm py-2 flex items-center justify-between gap-2">
            <span>{{ statusMessage }}</span>
            <button type="button" class="btn btn-ghost btn-xs btn-square shrink-0" aria-label="Dismiss message" @click="statusMessage = ''">✕</button>
        </div>

        <form @submit.prevent="handleSave" class="card bg-base-200 border border-base-content/10">
            <div class="card-body p-4 sm:p-6 space-y-5">
                <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                    <div>
                        <h2 class="font-semibold text-base text-base-content">Instance Crash Recovery</h2>
                        <p class="text-xs opacity-70 mt-0.5">
                            Automatically restart a PocketBase instance when it crashes or exits with an error.
                        </p>
                    </div>
                    <span class="badge badge-outline badge-sm">
                        {{ maxCrashRetries === 0 ? 'Retries Disabled' : `Up to ${maxCrashRetries} ${maxCrashRetries === 1 ? 'retry' : 'retries'}` }}
                    </span>
                </div>

                <div class="form-control w-full max-w-sm">
                    <label class="label" for="max-crash-retries-input">
                        <span class="label-text font-medium">Max Crash Retries</span>
                    </label>
                    <input
                        id="max-crash-retries-input"
                        v-model.number="maxCrashRetries"
                        type="number"
                        min="0"
                        max="100"
                        step="1"
                        class="input input-bordered input-sm w-full font-mono"
                        :disabled="hostStore.loadingSettings || hostStore.savingSettings"
                    />
                    <label class="label">
                        <span class="label-text-alt opacity-70">
                            Enter 0 to disable automatic retries, or 1–100 for exponential-backoff restart attempts.
                        </span>
                    </label>
                </div>

                <div class="flex flex-wrap items-center gap-2">
                    <span class="text-xs opacity-70 mr-1">Quick select:</span>
                    <button
                        v-for="preset in PRESETS"
                        :key="preset.value"
                        type="button"
                        class="btn btn-xs"
                        :class="maxCrashRetries === preset.value ? 'btn-primary' : 'btn-outline'"
                        :disabled="hostStore.loadingSettings || hostStore.savingSettings"
                        @click="maxCrashRetries = preset.value"
                    >
                        {{ preset.label }}
                    </button>
                </div>

                <div class="card-actions justify-end pt-2 border-t border-base-content/10">
                    <button
                        type="submit"
                        class="btn btn-primary btn-sm w-full sm:w-auto"
                        :disabled="hostStore.loadingSettings || hostStore.savingSettings"
                    >
                        <span v-if="hostStore.savingSettings" class="loading loading-spinner loading-xs"></span>
                        Save Settings
                    </button>
                </div>
            </div>
        </form>
    </section>
</template>
