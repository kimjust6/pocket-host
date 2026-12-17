<script setup>
import { onMounted, ref } from 'vue';
import { useHostStore } from '../stores/host';

const hostStore = useHostStore();
const actionMessage = ref('');
const actionError = ref('');
const confirmPruneVersion = ref(null);

function formatBytes(bytes) {
    if (!bytes) return '—';
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

onMounted(() => {
    hostStore.fetchVersions(false).catch(() => {});
});

async function handleRefresh() {
    actionError.value = '';
    try {
        await hostStore.fetchVersions(true);
    } catch (err) {
        actionError.value = err.message;
    }
}

async function handleDownload(version) {
    actionError.value = '';
    actionMessage.value = '';
    try {
        await hostStore.downloadVersion(version);
        actionMessage.value = `Verified and cached PocketBase v${version}.`;
    } catch (err) {
        actionError.value = err.message;
    }
}

async function handleDelete(version) {
    actionError.value = '';
    actionMessage.value = '';
    confirmPruneVersion.value = null;
    try {
        await hostStore.deleteVersion(version);
        actionMessage.value = `Removed cached binary v${version}.`;
    } catch (err) {
        actionError.value = err.message;
    }
}

async function handleUpgradeLatest() {
    actionError.value = '';
    actionMessage.value = '';
    try {
        const res = await hostStore.upgradeAllLatest();
        actionMessage.value = `Upgraded 'latest' instances to v${res?.latestVersion || 'unknown'}.`;
    } catch (err) {
        actionError.value = err.message;
    }
}
</script>

<template>
    <section class="mx-auto max-w-6xl px-4 space-y-6">
        <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
                <h1 class="text-2xl font-bold text-base-content">PocketBase Versions</h1>
                <p class="text-sm opacity-70">
                    Official GitHub releases verified via SHA-256 <code>checksums.txt</code> and cached under <code>/data/versions</code>.
                </p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
                <button
                    type="button"
                    class="btn btn-outline btn-sm"
                    :disabled="hostStore.upgradingAll"
                    @click="handleUpgradeLatest"
                >
                    <span v-if="hostStore.upgradingAll" class="loading loading-spinner loading-xs"></span>
                    Upgrade Latest Instances
                </button>
                <button
                    type="button"
                    class="btn btn-primary btn-sm"
                    :disabled="hostStore.loadingVersions"
                    @click="handleRefresh"
                >
                    <span v-if="hostStore.loadingVersions" class="loading loading-spinner loading-xs"></span>
                    Refresh GitHub Releases
                </button>
            </div>
        </div>

        <div v-if="hostStore.versionsError" role="alert" class="alert alert-warning text-sm">
            <span>GitHub API warning: {{ hostStore.versionsError }}</span>
        </div>
        <div v-if="actionError" role="alert" class="alert alert-error text-sm flex items-center justify-between gap-2">
            <span>{{ actionError }}</span>
            <button type="button" class="btn btn-ghost btn-xs btn-square shrink-0" aria-label="Dismiss error" @click="actionError = ''">✕</button>
        </div>
        <div v-if="actionMessage" role="status" class="alert alert-success text-sm py-2 flex items-center justify-between gap-2">
            <span>{{ actionMessage }}</span>
            <button type="button" class="btn btn-ghost btn-xs btn-square shrink-0" aria-label="Dismiss message" @click="actionMessage = ''">✕</button>
        </div>

        <div class="card bg-base-200 border border-base-content/10">
            <!-- Mobile Card List -->
            <div class="md:hidden divide-y divide-base-content/10">
                <div v-if="hostStore.loadingVersions && hostStore.versions.length === 0" class="py-8 text-center">
                    <span class="loading loading-spinner loading-sm"></span>
                </div>
                <div v-else-if="hostStore.versions.length === 0" class="py-8 px-4 text-center text-sm opacity-65">
                    No PocketBase versions found.
                </div>
                <div v-for="v in hostStore.versions" :key="v.version" class="p-4 flex items-center justify-between gap-3">
                    <div class="min-w-0 space-y-1">
                        <div class="flex items-center gap-2 flex-wrap">
                            <span class="font-mono font-semibold text-sm">v{{ v.version }}</span>
                            <span v-if="v.isLatest" class="badge badge-primary badge-xs">Latest</span>
                            <span v-if="v.isDownloaded" class="badge badge-success badge-xs">Cached</span>
                            <span v-else class="badge badge-ghost badge-xs">Remote</span>
                        </div>
                        <p class="text-xs opacity-70 font-mono">
                            {{ v.publishedAt ? v.publishedAt.slice(0, 10) : 'Local cache' }}
                            <template v-if="v.sizeBytes"> · {{ formatBytes(v.sizeBytes) }}</template>
                        </p>
                    </div>
                    <div class="shrink-0 flex items-center gap-1">
                        <button
                            v-if="!v.isDownloaded"
                            type="button"
                            class="btn btn-primary btn-xs"
                            :disabled="hostStore.busyVersions[v.version]"
                            @click="handleDownload(v.version)"
                        >
                            <span v-if="hostStore.busyVersions[v.version]" class="loading loading-spinner loading-xs"></span>
                            Download
                        </button>
                        <template v-else-if="confirmPruneVersion === v.version">
                            <button
                                type="button"
                                class="btn btn-error btn-xs"
                                :disabled="hostStore.busyVersions[v.version]"
                                @click="handleDelete(v.version)"
                            >
                                Confirm
                            </button>
                            <button
                                type="button"
                                class="btn btn-ghost btn-xs"
                                @click="confirmPruneVersion = null"
                            >
                                Cancel
                            </button>
                        </template>
                        <button
                            v-else
                            type="button"
                            class="btn btn-ghost btn-xs text-error"
                            :disabled="hostStore.busyVersions[v.version]"
                            @click="confirmPruneVersion = v.version"
                        >
                            <span v-if="hostStore.busyVersions[v.version]" class="loading loading-spinner loading-xs"></span>
                            Prune
                        </button>
                    </div>
                </div>
            </div>

            <!-- Desktop Table -->
            <div class="hidden md:block overflow-x-auto">
                <table class="table table-sm">
                    <thead>
                        <tr>
                            <th>Version</th>
                            <th>Published</th>
                            <th>Status</th>
                            <th>Binary Size</th>
                            <th class="text-right">Actions</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr v-if="hostStore.loadingVersions && hostStore.versions.length === 0">
                            <td colspan="5" class="text-center py-8">
                                <span class="loading loading-spinner loading-sm"></span>
                            </td>
                        </tr>
                        <tr v-for="v in hostStore.versions" :key="v.version">
                            <td class="font-mono font-semibold">
                                v{{ v.version }}
                                <span v-if="v.isLatest" class="badge badge-primary badge-xs ml-2">Latest</span>
                            </td>
                            <td class="text-xs opacity-75">
                                {{ v.publishedAt ? v.publishedAt.slice(0, 10) : 'Local cache' }}
                            </td>
                            <td>
                                <span v-if="v.isDownloaded" class="badge badge-success badge-sm">Cached</span>
                                <span v-else class="badge badge-ghost badge-sm">Remote</span>
                            </td>
                            <td class="font-mono text-xs">{{ formatBytes(v.sizeBytes) }}</td>
                            <td class="text-right space-x-2 whitespace-nowrap">
                                <button
                                    v-if="!v.isDownloaded"
                                    type="button"
                                    class="btn btn-primary btn-xs"
                                    :disabled="hostStore.busyVersions[v.version]"
                                    @click="handleDownload(v.version)"
                                >
                                    <span v-if="hostStore.busyVersions[v.version]" class="loading loading-spinner loading-xs"></span>
                                    Download
                                </button>
                                <template v-else-if="confirmPruneVersion === v.version">
                                    <button
                                        type="button"
                                        class="btn btn-error btn-xs"
                                        :disabled="hostStore.busyVersions[v.version]"
                                        @click="handleDelete(v.version)"
                                    >
                                        Confirm
                                    </button>
                                    <button
                                        type="button"
                                        class="btn btn-ghost btn-xs"
                                        @click="confirmPruneVersion = null"
                                    >
                                        Cancel
                                    </button>
                                </template>
                                <button
                                    v-else
                                    type="button"
                                    class="btn btn-ghost btn-xs text-error"
                                    :disabled="hostStore.busyVersions[v.version]"
                                    @click="confirmPruneVersion = v.version"
                                >
                                    Prune
                                </button>
                            </td>
                        </tr>
                    </tbody>
                </table>
            </div>
        </div>
    </section>
</template>
