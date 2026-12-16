<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { hostApi } from '../services/hostApi';
import { ENV_KEY_REGEX, mergeEnvRows, parseEnvText } from '../utils/envParser';

const props = defineProps({
    instance: { type: Object, default: null },
    versions: { type: Array, default: () => [] },
    latestVersion: { type: String, default: '' },
    busy: { type: Boolean, default: false },
    tab: { type: String, default: 'settings' },
});

const emit = defineEmits(['close', 'update', 'backup', 'delete', 'update:tab']);

const VALID_TABS = ['settings', 'logs', 'danger'];
const activeTab = computed(() => (VALID_TABS.includes(props.tab) ? props.tab : 'settings'));

function selectTab(nextTab) {
    const normalized = VALID_TABS.includes(nextTab) ? nextTab : 'settings';
    if (normalized !== activeTab.value) {
        emit('update:tab', normalized);
    }
}

const logs = ref([]);
const logError = ref('');
const versionMode = ref('latest');
const pinnedVersion = ref('');
const autostart = ref(true);
const envRows = ref([]);
const envError = ref('');
const pasteBoxOpen = ref(false);
const pasteText = ref('');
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

function toEnvRows(envObj) {
    if (!envObj || typeof envObj !== 'object') return [];
    return Object.entries(envObj).map(([key, value]) => ({
        key,
        value: value == null ? '' : String(value),
    }));
}

watch(
    () => props.instance,
    (inst) => {
        disconnectStream();
        logs.value = [];
        logError.value = '';
        envError.value = '';
        pasteBoxOpen.value = false;
        pasteText.value = '';
        deleteConfirmSlug.value = '';
        backupMessage.value = '';
        if (!inst) return;

        versionMode.value = inst.versionMode || 'latest';
        pinnedVersion.value = inst.pinnedVersion || inst.resolvedVersion || props.latestVersion || '';
        autostart.value = Boolean(inst.autostart);
        envRows.value = toEnvRows(inst.envVars);

        closeStream = hostApi.openLogStream(
            inst.slug,
            (entry) => {
                logError.value = '';
                logs.value = [...logs.value.slice(-499), entry];
            },
            () => {
                logError.value = 'Log stream disconnected; retrying automatically…';
            },
            () => {
                logError.value = '';
            }
        );
    },
    { immediate: true }
);

onBeforeUnmount(() => {
    disconnectStream();
});

const canDelete = computed(() => props.instance && deleteConfirmSlug.value.trim() === props.instance.slug);

function addEnvRow() {
    envRows.value = [...envRows.value, { key: '', value: '' }];
}

function removeEnvRow(idx) {
    envRows.value = envRows.value.filter((_, i) => i !== idx);
}

function importEnvText(text, replaceIndex = -1) {
    const entries = parseEnvText(text);
    if (entries.length === 0) return false;
    envError.value = '';
    envRows.value = mergeEnvRows(envRows.value, entries, replaceIndex);
    return true;
}

function handleRowKeyPaste(evt, idx) {
    const text = evt.clipboardData?.getData('text') || '';
    if (!text.includes('=')) return;
    if (importEnvText(text, idx)) {
        evt.preventDefault();
    }
}

function handleBulkPaste(evt) {
    const text = evt.clipboardData?.getData('text') || '';
    if (importEnvText(text)) {
        evt.preventDefault();
        pasteText.value = '';
        pasteBoxOpen.value = false;
    }
}

function handleApplyPasteText() {
    if (importEnvText(pasteText.value)) {
        pasteText.value = '';
        pasteBoxOpen.value = false;
    } else {
        envError.value = 'No valid KEY=VALUE lines found in pasted text.';
    }
}

function handleSaveSettings() {
    if (!props.instance) return;
    envError.value = '';
    const envVars = {};

    for (const row of envRows.value) {
        const key = String(row.key || '').trim();
        const val = row.value == null ? '' : String(row.value);
        if (!key && !val) continue;
        if (!ENV_KEY_REGEX.test(key)) {
            envError.value = `Invalid environment variable name "${key || '(empty)'}".`;
            return;
        }
        envVars[key] = val;
    }

    emit('update', props.instance.slug, {
        versionMode: versionMode.value,
        pinnedVersion: versionMode.value === 'pinned' ? pinnedVersion.value : '',
        autostart: autostart.value,
        envVars,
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

            <div role="tablist" class="tabs tabs-bordered px-6 pt-2 border-b border-base-content/10 bg-base-200">
                <button
                    type="button"
                    role="tab"
                    class="tab text-xs font-medium"
                    :class="{ 'tab-active': activeTab === 'settings' }"
                    :aria-selected="activeTab === 'settings'"
                    @click="selectTab('settings')"
                >
                    Settings
                </button>
                <button
                    type="button"
                    role="tab"
                    class="tab text-xs font-medium gap-1.5"
                    :class="{ 'tab-active': activeTab === 'logs' }"
                    :aria-selected="activeTab === 'logs'"
                    @click="selectTab('logs')"
                >
                    Logs
                    <span class="badge badge-xs badge-ghost font-mono">{{ logs.length }}</span>
                </button>
                <button
                    type="button"
                    role="tab"
                    class="tab text-xs font-medium text-error"
                    :class="{ 'tab-active': activeTab === 'danger' }"
                    :aria-selected="activeTab === 'danger'"
                    @click="selectTab('danger')"
                >
                    Danger Zone
                </button>
            </div>

            <div class="flex-1 overflow-y-auto p-6 space-y-6">
                <!-- Version, Environment Variables & Boot Settings -->
                <section v-show="activeTab === 'settings'" class="card bg-base-100 border border-base-content/10">
                    <div class="card-body p-4 space-y-4">
                        <h3 class="font-semibold text-sm">Settings &amp; Lifecycle</h3>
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

                        <!-- Environment Variables -->
                        <div class="pt-2 border-t border-base-content/10 space-y-2">
                            <div class="flex items-center justify-between gap-2">
                                <div>
                                    <h4 class="text-xs font-semibold uppercase tracking-wider opacity-80">Environment Variables</h4>
                                    <p class="text-[11px] opacity-60">
                                        Passed to this PocketBase process (restarts automatically if running).
                                    </p>
                                </div>
                                <div class="flex items-center gap-1.5">
                                    <button type="button" class="btn btn-ghost btn-xs" @click="pasteBoxOpen = !pasteBoxOpen">
                                        {{ pasteBoxOpen ? 'Hide Paste' : 'Paste .env' }}
                                    </button>
                                    <button type="button" class="btn btn-ghost btn-xs" @click="addEnvRow">
                                        + Add Variable
                                    </button>
                                </div>
                            </div>

                            <div v-if="pasteBoxOpen" class="rounded-lg bg-base-200 border border-base-content/10 p-3 space-y-2">
                                <textarea
                                    v-model="pasteText"
                                    rows="4"
                                    placeholder="Paste .env contents here (e.g. PORT=8080) — populates automatically on paste"
                                    aria-label="Paste .env contents"
                                    class="textarea textarea-bordered textarea-xs font-mono w-full bg-base-100"
                                    @paste="handleBulkPaste"
                                ></textarea>
                                <div class="flex justify-end gap-2">
                                    <button type="button" class="btn btn-ghost btn-xs" @click="pasteBoxOpen = false; pasteText = ''">
                                        Cancel
                                    </button>
                                    <button type="button" class="btn btn-primary btn-xs" @click="handleApplyPasteText">
                                        Import Variables
                                    </button>
                                </div>
                            </div>

                            <div v-if="envRows.length === 0" class="text-xs opacity-60 py-1">
                                No custom environment variables configured.
                            </div>

                            <div v-else class="space-y-2">
                                <div v-for="(row, idx) in envRows" :key="idx" class="flex items-center gap-2">
                                    <input
                                        v-model="row.key"
                                        type="text"
                                        placeholder="KEY_NAME"
                                        aria-label="Environment variable name"
                                        class="input input-bordered input-xs font-mono w-40 sm:w-48 bg-base-200"
                                        @paste="handleRowKeyPaste($event, idx)"
                                    />
                                    <input
                                        v-model="row.value"
                                        type="text"
                                        placeholder="value"
                                        aria-label="Environment variable value"
                                        class="input input-bordered input-xs font-mono flex-1 bg-base-200"
                                    />
                                    <button
                                        type="button"
                                        class="btn btn-ghost btn-xs text-error"
                                        aria-label="Remove environment variable"
                                        @click="removeEnvRow(idx)"
                                    >
                                        ✕
                                    </button>
                                </div>
                            </div>

                            <p v-if="envError" class="text-xs text-error">{{ envError }}</p>
                        </div>

                        <div class="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-base-content/10">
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
                <section v-show="activeTab === 'logs'" class="space-y-2 flex flex-col h-full">
                    <div class="flex items-center justify-between">
                        <h3 class="font-semibold text-sm">Live Console Output</h3>
                        <span class="badge badge-sm badge-ghost font-mono">{{ logs.length }} lines</span>
                    </div>
                    <div v-if="logError" class="text-xs text-warning">{{ logError }}</div>
                    <div class="rounded-xl bg-neutral text-neutral-content p-3 font-mono text-xs flex-1 min-h-72 overflow-y-auto space-y-1">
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
                <section v-show="activeTab === 'danger'" class="card bg-error/10 border border-error/30">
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
