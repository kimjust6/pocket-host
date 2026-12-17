<script setup>
import { onMounted, ref } from 'vue';
import { useHostStore } from '../stores/host';

const hostStore = useHostStore();

const maxCrashRetries = ref(3);
const crashRetryResetMinutes = ref(0);
const statusMessage = ref('');
const errorMessage = ref('');

const PRESETS = [
    { label: 'Off (0)', value: 0 },
    { label: '1', value: 1 },
    { label: '3', value: 3 },
    { label: '5', value: 5 },
    { label: '10', value: 10 },
];

const RESET_PRESETS = [
    { label: 'Off (0)', value: 0 },
    { label: '15m', value: 15 },
    { label: '30m', value: 30 },
    { label: '1h (60m)', value: 60 },
    { label: '6h (360m)', value: 360 },
    { label: '24h (1440m)', value: 1440 },
];

function formatResetLabel(minutes) {
    const m = Number(minutes) || 0;
    if (m <= 0) return 'Reset Disabled';
    if (m % 60 === 0) {
        const h = m / 60;
        return `Resets every ${h} ${h === 1 ? 'hour' : 'hours'}`;
    }
    return `Resets every ${m} min`;
}

async function loadSettings() {
    errorMessage.value = '';
    try {
        const settings = await hostStore.fetchSettings();
        maxCrashRetries.value = Number.isInteger(settings?.maxCrashRetries) ? settings.maxCrashRetries : 3;
        crashRetryResetMinutes.value = Number.isInteger(settings?.crashRetryResetMinutes)
            ? settings.crashRetryResetMinutes
            : 0;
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

    const parsedReset = Number(crashRetryResetMinutes.value);
    if (!Number.isFinite(parsedReset) || !Number.isInteger(parsedReset) || parsedReset < 0 || parsedReset > 10080) {
        errorMessage.value = 'Reset timer must be a whole number of minutes between 0 and 10080.';
        return;
    }

    try {
        const res = await hostStore.saveSettings({
            maxCrashRetries: parsed,
            crashRetryResetMinutes: parsedReset,
        });
        maxCrashRetries.value = res?.settings?.maxCrashRetries ?? parsed;
        crashRetryResetMinutes.value = res?.settings?.crashRetryResetMinutes ?? parsedReset;
        if (res?.supervisorSynced === false) {
            statusMessage.value = 'Settings saved to database, but Supervisor could not be reached for live sync.';
        } else {
            statusMessage.value = `Saved global settings (max crash retries: ${maxCrashRetries.value}, reset timer: ${crashRetryResetMinutes.value}m).`;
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
                    <div class="flex flex-wrap items-center gap-1.5">
                        <span class="badge badge-outline badge-sm">
                            {{ maxCrashRetries === 0 ? 'Retries Disabled' : `Up to ${maxCrashRetries} ${maxCrashRetries === 1 ? 'retry' : 'retries'}` }}
                        </span>
                        <span class="badge badge-ghost badge-sm">
                            {{ formatResetLabel(crashRetryResetMinutes) }}
                        </span>
                    </div>
                </div>

                <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
                    <div class="space-y-3">
                        <div class="form-control w-full">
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
                                class="input input-bordered input-sm w-full font-mono bg-base-100"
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
                    </div>

                    <div class="space-y-3">
                        <div class="form-control w-full">
                            <label class="label" for="crash-retry-reset-minutes-input">
                                <span class="label-text font-medium">Retry Reset Timer (minutes)</span>
                            </label>
                            <input
                                id="crash-retry-reset-minutes-input"
                                v-model.number="crashRetryResetMinutes"
                                type="number"
                                min="0"
                                max="10080"
                                step="1"
                                class="input input-bordered input-sm w-full font-mono bg-base-100"
                                :disabled="hostStore.loadingSettings || hostStore.savingSettings"
                            />
                            <label class="label">
                                <span class="label-text-alt opacity-70">
                                    After retries are exhausted, wait this many minutes before resetting the counter and trying again (0 = off, 60 = 1 hour).
                                </span>
                            </label>
                        </div>

                        <div class="flex flex-wrap items-center gap-2">
                            <span class="text-xs opacity-70 mr-1">Quick select:</span>
                            <button
                                v-for="preset in RESET_PRESETS"
                                :key="preset.value"
                                type="button"
                                class="btn btn-xs"
                                :class="crashRetryResetMinutes === preset.value ? 'btn-primary' : 'btn-outline'"
                                :disabled="hostStore.loadingSettings || hostStore.savingSettings"
                                @click="crashRetryResetMinutes = preset.value"
                            >
                                {{ preset.label }}
                            </button>
                        </div>
                    </div>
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
