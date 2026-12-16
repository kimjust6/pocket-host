<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { hostApi } from '../services/hostApi';

const props = defineProps({
    instance: { type: Object, default: null },
    versions: { type: Array, default: () => [] },
    latestVersion: { type: String, default: '' },
    busy: { type: Boolean, default: false },
});

const emit = defineEmits(['close', 'update', 'backup', 'delete']);

const logs = ref([]);
const logError = ref('');
const versionMode = ref('latest');
const pinnedVersion = ref('');
const autostart = ref(true);
const deleteConfirmSlug = ref('');
const deleteFiles = ref(true);
const backupMessage = ref('');
let closeStream = null;

function disconnectStream() {
    if (typeof closeStream === 'function') {
        closeStream();
        closeStream = null;
    }
}

watch(
    () => props.instance,
    (inst) => {
        disconnectStream();
        logs.value = [];
        logError.value = '';
        deleteConfirmSlug.value = '';
        backupMessage.value = '';
        if (!inst) return;

        versionMode.value = inst.versionMode || 'latest';
        pinnedVersion.value = inst.pinnedVersion || inst.resolvedVersion || props.latestVersion || '';
        autostart.value = Boolean(inst.autostart);

        closeStream = hostApi.openLogStream(
            inst.slug,
            (entry) => {
                logs.value = [...logs.value.slice(-499), entry];
            },
            () => {
                logError.value = 'Log stream disconnected; retrying automatically…';
            }
        );
    },
    { immediate: true }
);

onBeforeUnmount(() => {
    disconnectStream();
});

const canDelete = computed(() => props.instance && deleteConfirmSlug.value.trim() === props.instance.slug);

function handleSaveSettings() {
    if (!props.instance) return;
    emit('update', props.instance.slug, {
        versionMode: versionMode.value,
        pinnedVersion: versionMode.value === 'pinned' ? pinnedVersion.value : '',
        autostart: autostart.value,
    });
}

async function handleBackup() {
    if (!props.instance) return;
    backupMessage.value = '';
    emit('backup', props.instance.slug, (res) => {
        backupMessage.value = res?.backupFile ? `Saved ${res.backupFile}` : 'Backup complete';
    });
}

function handleDelete() {
    if (!canDelete.value) return;
    emit('delete', props.instance.slug, deleteFiles.value);
}
</script>

<template>
    <div v-if="instance" class="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-xs" @click.self="$emit('close')">
        <aside class="w-full max-w-2xl h-full bg-base-200 border-l border-base-content/10 flex flex-col shadow-2xl">
            <header class="px-6 py-4 border-b border-base-content/10 flex items-center justify-between gap-4">
                <div>
                    <h2 class="text-lg font-bold text-base-content">{{ instance.name }}</h2>
                    <p class="text-xs font-mono opacity-70">/data/instances/{{ instance.slug }} · port {{ instance.port }}</p>
                </div>
                <button type="button" class="btn btn-ghost btn-sm btn-square" @click="$emit('close')" aria-label="Close details">
                    ✕
                </button>
            </header>

            <div class="flex-1 overflow-y-auto p-6 space-y-6">
                <!-- Version & Boot Settings -->
                <section class="card bg-base-100 border border-base-content/10">
                    <div class="card-body p-4 space-y-3">
                        <h3 class="font-semibold text-sm">Version &amp; Lifecycle</h3>
                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div class="form-control">
                                <label class="label py-1"><span class="label-text text-xs">Version Mode</span></label>
                                <select v-model="versionMode" class="select select-bordered select-sm bg-base-200">
                                    <option value="latest">Always Latest ({{ latestVersion ? `v${latestVersion}` : 'Auto' }})</option>
                                    <option value="pinned">Pin Specific Version</option>
                                </select>
                            </div>
                            <div class="form-control" v-if="versionMode === 'pinned'">
                                <label class="label py-1"><span class="label-text text-xs">Pinned Version</span></label>
                                <select v-model="pinnedVersion" class="select select-bordered select-sm bg-base-200">
                                    <option v-for="v in versions" :key="v.version" :value="v.version">
                                        v{{ v.version }}{{ v.isDownloaded ? ' (cached)' : '' }}
                                    </option>
                                </select>
                            </div>
                        </div>

                        <div class="flex flex-wrap items-center justify-between gap-3 pt-1">
                            <label class="label cursor-pointer gap-2 p-0">
                                <input v-model="autostart" type="checkbox" class="checkbox checkbox-primary checkbox-sm" />
                                <span class="label-text text-sm">Auto-start on boot</span>
                            </label>
                            <div class="flex items-center gap-2">
                                <button type="button" class="btn btn-outline btn-sm" :disabled="busy" @click="handleBackup">
                                    Snapshot Backup
                                </button>
                                <button type="button" class="btn btn-primary btn-sm" :disabled="busy" @click="handleSaveSettings">
                                    Apply Changes
                                </button>
                            </div>
                        </div>
                        <p v-if="backupMessage" class="text-xs text-success font-mono">{{ backupMessage }}</p>
                    </div>
                </section>

                <!-- Live Logs -->
                <section class="space-y-2">
                    <div class="flex items-center justify-between">
                        <h3 class="font-semibold text-sm">Live Console Output</h3>
                        <span class="badge badge-sm badge-ghost font-mono">{{ logs.length }} lines</span>
                    </div>
                    <div v-if="logError" class="text-xs text-warning">{{ logError }}</div>
                    <div class="rounded-xl bg-neutral text-neutral-content p-3 font-mono text-xs h-72 overflow-y-auto space-y-1">
                        <div v-if="logs.length === 0" class="opacity-60">Waiting for log output…</div>
                        <div v-for="(entry, idx) in logs" :key="idx" class="leading-relaxed break-all">
                            <span class="opacity-50">[{{ entry.ts?.slice(11, 19) }}]</span>
                            <span
                                class="mx-1.5 uppercase text-[10px] font-bold"
                                :class="entry.stream === 'stderr' ? 'text-error' : entry.stream === 'system' ? 'text-accent' : 'text-info'"
                            >
                                {{ entry.stream }}
                            </span>
                            <span>{{ entry.line }}</span>
                        </div>
                    </div>
                </section>

                <!-- Danger Zone -->
                <section class="card bg-error/10 border border-error/30">
                    <div class="card-body p-4 space-y-3">
                        <h3 class="font-semibold text-sm text-error">Danger Zone</h3>
                        <label class="label cursor-pointer justify-start gap-2 p-0">
                            <input v-model="deleteFiles" type="checkbox" class="checkbox checkbox-error checkbox-xs" />
                            <span class="label-text text-xs">Also delete <code>/data/instances/{{ instance.slug }}</code> from disk</span>
                        </label>
                        <div class="flex flex-col sm:flex-row gap-2">
                            <input
                                v-model="deleteConfirmSlug"
                                type="text"
                                :placeholder="`Type '${instance.slug}' to confirm delete`"
                                class="input input-bordered input-sm flex-1 font-mono bg-base-100"
                            />
                            <button type="button" class="btn btn-error btn-sm" :disabled="!canDelete || busy" @click="handleDelete">
                                Delete Instance
                            </button>
                        </div>
                    </div>
                </section>
            </div>
        </aside>
    </div>
</template>
