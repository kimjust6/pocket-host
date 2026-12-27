<script setup>
import { computed, onMounted, ref } from 'vue';
import { hostApi } from '../services/hostApi';
import { useHostStore } from '../stores/host';
import { useToastStore } from '../stores/toast';

const hostStore = useHostStore();
const toast = useToastStore();

const dockerStatus = ref(null);
const checkingDocker = ref(false);
const upgradingDocker = ref(false);

const instancesByVersion = computed(() => {
    const map = new Map();
    for (const inst of hostStore.instances || []) {
        const ver =
            String(inst?.resolvedVersion || '').trim() ||
            (inst?.versionMode === 'pinned' ? String(inst?.pinnedVersion || '').trim() : '') ||
            String(hostStore.latestVersion || '').trim();
        if (!ver) continue;
        if (!map.has(ver)) {
            map.set(ver, []);
        }
        map.get(ver).push(inst);
    }
    return map;
});

function formatBytes(bytes) {
    if (!bytes) return '—';
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function fetchDockerStatus(refresh = false) {
    checkingDocker.value = true;
    try {
        dockerStatus.value = await hostApi.getDockerVersionStatus(refresh);
        if (refresh) {
            if (dockerStatus.value?.remoteError) {
                toast.warning(dockerStatus.value.remoteError);
            } else if (dockerStatus.value?.updateAvailable) {
                toast.info(`PocketHost v${dockerStatus.value.latestVersion} is available on Docker Hub.`);
            } else {
                toast.success(`PocketHost v${dockerStatus.value?.currentVersion} is up to date.`);
            }
        }
    } catch (err) {
        if (refresh) toast.error(err.message);
    } finally {
        checkingDocker.value = false;
    }
}

async function handleDockerUpgrade() {
    upgradingDocker.value = true;
    try {
        await hostApi.triggerDockerUpgrade();
        toast.success('Docker upgrade webhook triggered. Container will restart shortly.');
    } catch (err) {
        toast.error(err.message);
    } finally {
        upgradingDocker.value = false;
    }
}

onMounted(() => {
    Promise.allSettled([hostStore.fetchVersions(false), hostStore.fetchInstances(), fetchDockerStatus(false)]);
});

async function handleRefresh() {
    try {
        await hostStore.fetchVersions(true);
        toast.success('Refreshed GitHub releases.');
    } catch (err) {
        toast.error(err.message);
    }
}

async function handleDownload(version) {
    try {
        await hostStore.downloadVersion(version);
        toast.success(`Verified and cached PocketBase v${version}.`);
    } catch (err) {
        toast.error(err.message);
    }
}

async function handleDelete(version) {
    try {
        await hostStore.deleteVersion(version);
        toast.success(`Removed cached binary v${version}.`);
    } catch (err) {
        toast.error(err.message);
    }
}

async function handleUpgradeLatest() {
    try {
        const res = await hostStore.upgradeAllLatest();
        await hostStore.fetchInstances().catch(() => {});
        toast.success(`Upgraded 'latest' instances to v${res?.latestVersion || 'unknown'}.`);
    } catch (err) {
        toast.error(err.message);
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
            <div class="flex items-center gap-2">
                <button
                    type="button"
                    class="btn btn-outline btn-sm"
                    :disabled="hostStore.upgradingAll"
                    @click="handleUpgradeLatest"
                >
                    Upgrade Latest Instances
                </button>
                <button
                    type="button"
                    class="btn btn-primary btn-sm"
                    :disabled="hostStore.loadingVersions"
                    @click="handleRefresh"
                >
                    Refresh GitHub Releases
                </button>
            </div>
        </div>

        <div v-if="hostStore.versionsError" class="alert alert-warning text-sm">
            <span>GitHub API warning: {{ hostStore.versionsError }}</span>
        </div>

        <!-- PocketHost Docker Image Version -->
        <div class="card bg-base-200 border border-base-content/10">
            <div class="card-body p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div class="space-y-1">
                    <div class="flex flex-wrap items-center gap-2">
                        <h2 class="font-semibold text-base">PocketHost Docker Image</h2>
                        <span v-if="dockerStatus?.currentVersion" class="badge badge-sm font-mono">
                            v{{ dockerStatus.currentVersion }}
                        </span>
                        <span
                            v-if="dockerStatus?.updateAvailable"
                            class="badge badge-warning badge-sm"
                        >
                            Update available: v{{ dockerStatus.latestVersion }}
                        </span>
                        <span
                            v-else-if="dockerStatus?.latestVersion"
                            class="badge badge-success badge-sm badge-outline"
                        >
                            Up to date
                        </span>
                    </div>
                    <p class="text-xs opacity-70 font-mono">
                        {{ dockerStatus?.image || 'mletemps/pocket-host' }}
                        <span v-if="dockerStatus?.latestVersion"> · latest tag: v{{ dockerStatus.latestVersion }}</span>
                    </p>
                    <p v-if="dockerStatus?.remoteError" class="text-xs text-warning">
                        {{ dockerStatus.remoteError }}
                    </p>
                </div>

                <div class="flex flex-wrap items-center gap-2">
                    <button
                        type="button"
                        class="btn btn-outline btn-sm"
                        :disabled="checkingDocker"
                        @click="fetchDockerStatus(true)"
                    >
                        <span v-if="checkingDocker" class="loading loading-spinner loading-xs"></span>
                        Check Docker Hub
                    </button>
                    <button
                        v-if="dockerStatus?.updateAvailable"
                        type="button"
                        class="btn btn-primary btn-sm"
                        :disabled="upgradingDocker"
                        @click="handleDockerUpgrade"
                    >
                        <span v-if="upgradingDocker" class="loading loading-spinner loading-xs"></span>
                        Upgrade to v{{ dockerStatus.latestVersion }}
                    </button>
                </div>
            </div>
        </div>

        <div class="card bg-base-200 border border-base-content/10 overflow-x-auto">
            <table class="table table-sm">
                <thead>
                    <tr>
                        <th>Version</th>
                        <th>Published</th>
                        <th>Status</th>
                        <th>Used By</th>
                        <th>Binary Size</th>
                        <th class="text-right">Actions</th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-if="hostStore.loadingVersions && hostStore.versions.length === 0">
                        <td colspan="6" class="text-center py-8">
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
                        <td>
                            <div v-if="(instancesByVersion.get(v.version) || []).length > 0" class="flex flex-wrap gap-1">
                                <router-link
                                    v-for="inst in instancesByVersion.get(v.version)"
                                    :key="inst.slug"
                                    :to="{ path: '/', query: { project: inst.slug } }"
                                    class="badge badge-sm gap-1.5 font-mono hover:badge-primary transition-colors"
                                    :class="inst.status === 'running' ? 'badge-info badge-outline' : 'badge-ghost'"
                                    :title="`${inst.name} (${inst.status}, ${inst.versionMode})`"
                                >
                                    <span
                                        class="w-1.5 h-1.5 rounded-full"
                                        :class="inst.status === 'running' ? 'bg-success' : 'bg-base-content/40'"
                                    ></span>
                                    {{ inst.slug }}
                                </router-link>
                            </div>
                            <span v-else class="text-xs opacity-40">—</span>
                        </td>
                        <td class="font-mono text-xs">{{ formatBytes(v.sizeBytes) }}</td>
                        <td class="text-right space-x-2">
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
                            <button
                                v-else
                                type="button"
                                class="btn btn-ghost btn-xs text-error"
                                :disabled="hostStore.busyVersions[v.version] || (instancesByVersion.get(v.version) || []).length > 0"
                                :title="(instancesByVersion.get(v.version) || []).length > 0 ? 'In use by active instances' : 'Remove cached binary'"
                                @click="handleDelete(v.version)"
                            >
                                Prune
                            </button>
                        </td>
                    </tr>
                </tbody>
            </table>
        </div>
    </section>
</template>
