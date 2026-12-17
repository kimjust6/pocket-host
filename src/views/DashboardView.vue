<script setup>
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useConfigStore } from '../stores/config';
import { useHostStore } from '../stores/host';
import { useToastStore } from '../stores/toast';
import AppIcon from '../components/layout/AppIcon.vue';
import CreateInstanceModal from '../components/CreateInstanceModal.vue';
import InstanceDetailDrawer from '../components/InstanceDetailDrawer.vue';

const VALID_DRAWER_TABS = new Set(['settings', 'domains', 'logs', 'danger']);

const route = useRoute();
const router = useRouter();
const configStore = useConfigStore();
const hostStore = useHostStore();
const toastStore = useToastStore();

const createSubmitting = ref(false);
const createError = ref('');
const actionMessage = ref('');
const dockerError = ref('');
const searchQuery = ref('');
const statusFilter = ref('all');
const versionModeFilter = ref('all');

const hasActiveFilters = computed(
    () => searchQuery.value.trim() !== '' || statusFilter.value !== 'all' || versionModeFilter.value !== 'all'
);

const filteredInstances = computed(() => {
    const q = searchQuery.value.trim().toLowerCase();
    return hostStore.instances.filter((inst) => {
        if (statusFilter.value !== 'all' && inst.status !== statusFilter.value) {
            return false;
        }
        if (versionModeFilter.value !== 'all' && inst.versionMode !== versionModeFilter.value) {
            return false;
        }
        if (!q) return true;
        const haystack = [
            inst.name,
            inst.slug,
            inst.description,
            inst.npmDomain,
            inst.port != null ? String(inst.port) : '',
            inst.resolvedVersion,
            inst.pinnedVersion,
        ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
        return haystack.includes(q);
    });
});

function clearInstanceFilters() {
    searchQuery.value = '';
    statusFilter.value = 'all';
    versionModeFilter.value = 'all';
}

const selectedSlug = computed(() => (typeof route.query.project === 'string' ? route.query.project : ''));
const activeTab = computed(() => {
    const tab = typeof route.query.tab === 'string' ? route.query.tab : '';
    return VALID_DRAWER_TABS.has(tab) ? tab : 'settings';
});
const createModalOpen = computed(() => route.query.panel === 'create' && !selectedSlug.value);
const selectedInstance = computed(() => hostStore.instances.find((i) => i.slug === selectedSlug.value) || null);

function updateQuery(patch) {
    const nextQuery = { ...route.query };
    for (const [key, value] of Object.entries(patch)) {
        if (value === null || value === undefined || value === '') {
            delete nextQuery[key];
        } else {
            nextQuery[key] = value;
        }
    }

    const currentKeys = Object.keys(route.query);
    const nextKeys = Object.keys(nextQuery);
    const unchanged =
        currentKeys.length === nextKeys.length &&
        nextKeys.every((key) => String(route.query[key] ?? '') === String(nextQuery[key] ?? ''));

    if (!unchanged) {
        router.push({ query: nextQuery });
    }
}

function openInstanceDrawer(slug, tab = 'settings') {
    updateQuery({
        project: slug,
        tab: VALID_DRAWER_TABS.has(tab) ? tab : 'settings',
        panel: null,
    });
}

function setDrawerTab(tab) {
    if (!selectedSlug.value) return;
    updateQuery({ tab: VALID_DRAWER_TABS.has(tab) ? tab : 'settings' });
}

function closeInstanceDrawer() {
    updateQuery({ project: null, tab: null });
}

function openCreateModal() {
    updateQuery({ panel: 'create', project: null, tab: null });
}

function closeCreateModal() {
    updateQuery({ panel: null });
}

function statusBadgeClass(status) {
    if (status === 'running') return 'badge-success';
    if (status === 'starting') return 'badge-warning';
    if (status === 'error') return 'badge-error';
    return 'badge-ghost';
}

function statusDotClass(status) {
    if (status === 'running') return 'bg-success animate-pulse';
    if (status === 'starting') return 'bg-warning animate-pulse';
    if (status === 'error') return 'bg-error';
    return 'bg-base-content/30';
}

async function handleInstanceAction(slug, action) {
    try {
        await hostStore.runInstanceAction(slug, action);
        const verb = action === 'start' ? 'Started' : action === 'stop' ? 'Stopped' : 'Restarted';
        toastStore.success(`${verb} "${slug}".`);
    } catch (err) {
        toastStore.error(err?.message || `Failed to ${action} "${slug}".`);
    }
}

function formatUptime(seconds) {
    const s = Number(seconds) || 0;
    if (s <= 0) return '—';
    if (s < 60) return `${s}s`;
    if (s < 3600) return `${Math.floor(s / 60)}m`;
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return `${h}h ${m}m`;
}

async function loadData() {
    await Promise.all([hostStore.fetchInstances(), hostStore.fetchVersions(false).catch(() => {})]);
}

onMounted(() => {
    loadData().catch(() => {});
});

async function handleCreate(payload) {
    createError.value = '';
    createSubmitting.value = true;
    try {
        const created = await hostStore.createInstance(payload);
        closeCreateModal();
        toastStore.success(`Created instance "${created?.slug || payload.slug}".`);
    } catch (err) {
        createError.value = err.message || 'Failed to create instance.';
    } finally {
        createSubmitting.value = false;
    }
}

async function handleUpdate(slug, payload) {
    actionMessage.value = '';
    try {
        await hostStore.updateInstance(slug, payload);
        actionMessage.value = `Updated "${slug}".`;
        toastStore.success(`Updated "${slug}".`);
    } catch (err) {
        toastStore.error(err?.message || `Failed to update "${slug}".`);
    }
}

async function handleBackup(slug, done) {
    try {
        const res = await hostStore.backupInstance(slug);
        if (typeof done === 'function') done(res);
        toastStore.success(res?.backupFile ? `Backup saved: ${res.backupFile}` : `Backup complete for "${slug}".`);
    } catch (err) {
        toastStore.error(err?.message || `Backup failed for "${slug}".`);
    }
}

async function handleDelete(slug, deleteFiles) {
    try {
        await hostStore.deleteInstance(slug, deleteFiles);
        closeInstanceDrawer();
        actionMessage.value = `Deleted "${slug}".`;
        toastStore.success(`Deleted "${slug}".`);
    } catch (err) {
        toastStore.error(err?.message || `Failed to delete "${slug}".`);
    }
}

async function handleUpgradeAll() {
    actionMessage.value = '';
    try {
        const res = await hostStore.upgradeAllLatest();
        const msg = `Checked latest releases (v${res?.latestVersion || 'unknown'}).`;
        actionMessage.value = msg;
        toastStore.success(msg);
    } catch (err) {
        toastStore.error(err?.message || 'Failed to upgrade latest instances.');
    }
}

async function handleCheckDockerRelease() {
    dockerError.value = '';
    actionMessage.value = '';
    try {
        const res = await hostStore.checkDockerRelease();
        if (res?.updateAvailable) {
            actionMessage.value = `New Docker image available for ${res.image}: v${res.latestVersion} (current v${res.currentVersion}).`;
        } else if (res?.latestVersion) {
            actionMessage.value = `${res.image} is up to date (v${res.currentVersion}).`;
        } else {
            actionMessage.value = `Checked ${res?.image || 'mletemps/pocket-host'} (current v${res?.currentVersion || 'unknown'}).`;
        }
    } catch (err) {
        dockerError.value = err.message;
    }
}

async function handleUpdateDockerImage() {
    dockerError.value = '';
    actionMessage.value = '';
    try {
        const res = await hostStore.updateDockerImage();
        actionMessage.value = res?.message || 'Docker image update triggered.';
    } catch (err) {
        dockerError.value = err.message;
    }
}
</script>

<template>
    <section class="mx-auto max-w-6xl px-4 space-y-6">
        <!-- Header & Host Image Controls -->
        <div class="card bg-base-200 border border-base-content/10 p-4">
            <div class="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
                <div class="space-y-2 min-w-0">
                    <div>
                        <h1 class="text-xl sm:text-2xl font-bold text-base-content tracking-tight">PocketBase Instances</h1>
                        <p class="text-xs opacity-70 mt-0.5">
                            Manage isolated backends under <code>/data/instances/&lt;slug&gt;</code>.
                        </p>
                    </div>
                    <div class="flex flex-wrap items-center gap-2">
                        <button
                            v-if="hostStore.latestTrackedCount > 0"
                            type="button"
                            class="btn btn-outline btn-sm gap-1.5"
                            :disabled="hostStore.upgradingAll"
                            @click="handleUpgradeAll"
                        >
                            <span v-if="hostStore.upgradingAll" class="loading loading-spinner loading-xs"></span>
                            Upgrade Latest ({{ hostStore.outdatedLatestCount }} pending)
                        </button>
                        <button type="button" class="btn btn-ghost btn-sm gap-1.5" :disabled="hostStore.loadingInstances" @click="loadData">
                            <span v-if="hostStore.loadingInstances" class="loading loading-spinner loading-xs"></span>
                            <AppIcon v-else name="refresh" icon-class="h-3.5 w-3.5" />
                            Refresh
                        </button>
                        <button type="button" class="btn btn-primary btn-sm" @click="openCreateModal">
                            + New Instance
                        </button>
                    </div>
                </div>

                <div class="pt-3 border-t border-base-content/10 lg:pt-0 lg:border-t-0 lg:border-l lg:pl-4 space-y-2 min-w-0 lg:text-right">
                    <div class="space-y-0.5">
                        <div class="flex items-center lg:justify-end gap-2 flex-wrap">
                            <span class="text-xs font-semibold text-base-content">Docker Image</span>
                            <code class="text-xs opacity-75 break-all">{{ hostStore.dockerStatus?.image || 'mletemps/pocket-host' }}</code>
                            <span
                                v-if="hostStore.dockerStatus?.updateAvailable"
                                class="badge badge-warning badge-sm"
                            >
                                Update available: v{{ hostStore.dockerStatus.latestVersion }}
                            </span>
                            <span
                                v-else-if="hostStore.dockerStatus && hostStore.dockerStatus.latestVersion"
                                class="badge badge-success badge-sm"
                            >
                                v{{ hostStore.dockerStatus.currentVersion }} (up to date)
                            </span>
                        </div>
                        <p class="text-xs opacity-70">
                            <template v-if="hostStore.dockerStatus">
                                Running <span class="font-mono">v{{ hostStore.dockerStatus.currentVersion }}</span>
                                <template v-if="hostStore.dockerStatus.latestVersion">
                                    · Latest <span class="font-mono">v{{ hostStore.dockerStatus.latestVersion }}</span>
                                </template>
                            </template>
                            <template v-else>
                                Check Docker Hub for releases and trigger image updates.
                            </template>
                        </p>
                    </div>
                    <div class="flex items-center lg:justify-end gap-2 flex-wrap">
                        <button
                            type="button"
                            class="btn btn-outline btn-xs sm:btn-sm"
                            :disabled="hostStore.checkingDocker || hostStore.updatingDocker"
                            @click="handleCheckDockerRelease"
                        >
                            <span v-if="hostStore.checkingDocker" class="loading loading-spinner loading-xs"></span>
                            Check Docker Release
                        </button>
                        <button
                            type="button"
                            class="btn btn-secondary btn-xs sm:btn-sm"
                            :disabled="hostStore.updatingDocker || hostStore.checkingDocker"
                            @click="handleUpdateDockerImage"
                        >
                            <span v-if="hostStore.updatingDocker" class="loading loading-spinner loading-xs"></span>
                            Upgrade Docker Image
                        </button>
                    </div>
                </div>
            </div>
        </div>

        <!-- Summary Stats -->
        <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div class="card bg-base-200 border border-base-content/10">
                <div class="card-body p-4 gap-1">
                    <span class="text-[11px] font-semibold uppercase tracking-wider opacity-60">Instances</span>
                    <span class="text-2xl font-bold">{{ hostStore.instances.length }}</span>
                </div>
            </div>
            <div class="card bg-base-200 border border-base-content/10">
                <div class="card-body p-4 gap-1">
                    <span class="text-[11px] font-semibold uppercase tracking-wider opacity-60">Running</span>
                    <div class="flex items-center gap-2">
                        <span
                            class="inline-block h-2.5 w-2.5 rounded-full"
                            :class="hostStore.runningCount > 0 ? 'bg-success animate-pulse' : 'bg-base-content/30'"
                        ></span>
                        <span class="text-2xl font-bold text-success">{{ hostStore.runningCount }}</span>
                    </div>
                </div>
            </div>
            <div class="card bg-base-200 border border-base-content/10">
                <div class="card-body p-4 gap-1">
                    <span class="text-[11px] font-semibold uppercase tracking-wider opacity-60">Latest Release</span>
                    <span class="text-2xl font-bold font-mono">
                        {{ hostStore.latestVersion ? `v${hostStore.latestVersion}` : '—' }}
                    </span>
                </div>
            </div>
            <div class="card bg-base-200 border border-base-content/10">
                <div class="card-body p-4 gap-1">
                    <span class="text-[11px] font-semibold uppercase tracking-wider opacity-60">Routing Mode</span>
                    <span class="text-lg font-semibold capitalize">
                        {{ configStore.routingMode }}
                        <span v-if="configStore.baseDomain" class="block text-xs font-mono opacity-70 truncate">
                            *.{{ configStore.baseDomain }}
                        </span>
                    </span>
                </div>
            </div>
        </div>

        <div v-if="!hostStore.supervisorConnected" role="alert" class="alert alert-warning text-sm">
            <span>Supervisor IPC is unreachable. Live process status and lifecycle actions may be unavailable.</span>
        </div>
        <div v-if="hostStore.error" role="alert" class="alert alert-error text-sm">
            <span>{{ hostStore.error }}</span>
        </div>
        <div v-if="dockerError" role="alert" class="alert alert-error text-sm flex items-center justify-between gap-2">
            <span>{{ dockerError }}</span>
            <button type="button" class="btn btn-ghost btn-xs btn-square shrink-0" aria-label="Dismiss error" @click="dockerError = ''">✕</button>
        </div>
        <div v-if="actionMessage" role="status" class="alert alert-success text-sm py-2 flex items-center justify-between gap-2">
            <span>{{ actionMessage }}</span>
            <button type="button" class="btn btn-ghost btn-xs btn-square shrink-0" aria-label="Dismiss message" @click="actionMessage = ''">✕</button>
        </div>

        <!-- Instance List -->
        <div v-if="hostStore.loadingInstances && hostStore.instances.length === 0" class="py-16 text-center">
            <span class="loading loading-spinner loading-md text-primary"></span>
            <p class="text-xs opacity-65 mt-2">Loading instances…</p>
        </div>

        <div
            v-else-if="hostStore.instances.length === 0"
            class="card bg-base-200 border border-dashed border-base-content/20 text-center py-14 px-6"
        >
            <div class="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                <AppIcon name="server" icon-class="h-6 w-6" />
            </div>
            <h2 class="text-lg font-semibold">No PocketBase instances yet</h2>
            <p class="text-sm opacity-70 mt-1 max-w-md mx-auto">
                Spin up your first isolated PocketBase server with pinned or auto-updating versions.
            </p>
            <div class="mt-4">
                <button type="button" class="btn btn-primary btn-sm gap-1.5" @click="openCreateModal">
                    <AppIcon name="plus" icon-class="h-4 w-4" />
                    Create First Instance
                </button>
            </div>
        </div>

        <template v-else>
            <div class="card bg-base-200 border border-base-content/10 p-3">
                <div class="flex flex-col sm:flex-row sm:items-center gap-2.5">
                    <input
                        v-model="searchQuery"
                        type="search"
                        aria-label="Search instances"
                        placeholder="Search by name, slug, port, domain, or description..."
                        class="input input-bordered input-sm flex-1 bg-base-100"
                    />
                    <div class="flex flex-wrap items-center gap-2">
                        <select
                            v-model="statusFilter"
                            aria-label="Filter by status"
                            class="select select-bordered select-sm flex-1 sm:flex-none min-w-[8rem] bg-base-100"
                        >
                            <option value="all">All statuses</option>
                            <option value="running">Running</option>
                            <option value="stopped">Stopped</option>
                            <option value="starting">Starting</option>
                            <option value="error">Error</option>
                        </select>
                        <select
                            v-model="versionModeFilter"
                            aria-label="Filter by version mode"
                            class="select select-bordered select-sm flex-1 sm:flex-none min-w-[8rem] bg-base-100"
                        >
                            <option value="all">All modes</option>
                            <option value="latest">Latest</option>
                            <option value="pinned">Pinned</option>
                        </select>
                        <button
                            v-if="hasActiveFilters"
                            type="button"
                            class="btn btn-ghost btn-sm"
                            @click="clearInstanceFilters"
                        >
                            Clear
                        </button>
                    </div>
                </div>
                <div v-if="hasActiveFilters" class="text-xs opacity-70 mt-2">
                    Showing {{ filteredInstances.length }} of {{ hostStore.instances.length }} instances
                </div>
            </div>

            <div
                v-if="filteredInstances.length === 0"
                class="card bg-base-200 border border-dashed border-base-content/20 text-center py-10 px-6"
            >
                <h2 class="text-base font-semibold">No matching instances</h2>
                <p class="text-sm opacity-70 mt-1">Try adjusting your search or filter criteria.</p>
                <div class="mt-3">
                    <button type="button" class="btn btn-outline btn-sm" @click="clearInstanceFilters">
                        Clear Filters
                    </button>
                </div>
            </div>

            <div v-else class="grid grid-cols-1 md:grid-cols-2 gap-4">
                <article
                    v-for="inst in filteredInstances"
                    :key="inst.slug"
                    class="card bg-base-200 border border-base-content/10 hover:border-primary/40 transition-all shadow-sm hover:shadow-md"
                >
                    <div class="card-body p-4 sm:p-5 space-y-3">
                        <div class="flex items-start justify-between gap-3">
                            <div class="min-w-0 flex-1">
                                <div class="flex items-center gap-2">
                                    <span class="inline-block h-2 w-2 rounded-full shrink-0" :class="statusDotClass(inst.status)"></span>
                                    <h2 class="font-bold text-lg text-base-content truncate">{{ inst.name }}</h2>
                                </div>
                                <p class="text-xs font-mono opacity-70 truncate mt-0.5">/data/instances/{{ inst.slug }} · :{{ inst.port }}</p>
                                <p v-if="inst.description" class="text-xs opacity-75 mt-1.5 line-clamp-2">{{ inst.description }}</p>
                            </div>
                            <span class="badge badge-sm uppercase font-semibold shrink-0" :class="statusBadgeClass(inst.status)">
                                {{ inst.status }}
                            </span>
                        </div>

                        <div class="flex flex-wrap items-center gap-2 text-xs">
                            <span class="badge badge-outline font-mono">
                                {{ inst.versionMode === 'latest' ? 'latest' : 'pinned' }}
                                <template v-if="inst.resolvedVersion || inst.pinnedVersion">
                                    · v{{ inst.resolvedVersion || inst.pinnedVersion }}
                                </template>
                            </span>
                            <span
                                v-if="inst.versionMode === 'latest' && hostStore.latestVersion && inst.resolvedVersion && inst.resolvedVersion !== hostStore.latestVersion"
                                class="badge badge-warning badge-sm"
                            >
                                Update → v{{ hostStore.latestVersion }}
                            </span>
                            <span v-if="inst.autostart" class="badge badge-ghost badge-sm">Autostart</span>
                            <span v-if="inst.status === 'running'" class="opacity-70 ml-auto font-mono">
                                up {{ formatUptime(inst.uptimeSeconds) }}
                            </span>
                        </div>

                        <p v-if="inst.lastError" class="text-xs text-error font-mono bg-error/10 rounded-lg px-2.5 py-1.5 break-words">
                            {{ inst.lastError }}
                        </p>

                        <div class="card-actions justify-between items-center flex-wrap gap-2 pt-2.5 border-t border-base-content/10">
                            <div class="flex flex-wrap items-center gap-1.5">
                                <button
                                    v-if="inst.status !== 'running'"
                                    type="button"
                                    class="btn btn-success btn-xs gap-1"
                                    :disabled="hostStore.busySlugs[inst.slug]"
                                    @click="handleInstanceAction(inst.slug, 'start')"
                                >
                                    <AppIcon name="play" icon-class="h-3 w-3" />
                                    Start
                                </button>
                                <button
                                    v-else
                                    type="button"
                                    class="btn btn-warning btn-xs gap-1"
                                    :disabled="hostStore.busySlugs[inst.slug]"
                                    @click="handleInstanceAction(inst.slug, 'stop')"
                                >
                                    <AppIcon name="square" icon-class="h-3 w-3" />
                                    Stop
                                </button>
                                <button
                                    type="button"
                                    class="btn btn-ghost btn-xs gap-1"
                                    :disabled="hostStore.busySlugs[inst.slug]"
                                    @click="handleInstanceAction(inst.slug, 'restart')"
                                >
                                    <AppIcon name="rotate-cw" icon-class="h-3 w-3" />
                                    Restart
                                </button>
                                <button
                                    type="button"
                                    class="btn btn-ghost btn-xs gap-1"
                                    @click="openInstanceDrawer(inst.slug)"
                                >
                                    <AppIcon name="terminal" icon-class="h-3 w-3" />
                                    Logs &amp; Settings
                                </button>
                            </div>

                            <div v-if="inst.status === 'running'" class="flex items-center gap-1.5 flex-wrap justify-end">
                                <a
                                    v-if="configStore.getInstanceLocalUrl(inst)"
                                    :href="`${configStore.getInstanceLocalUrl(inst)}/_/`"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    class="btn btn-primary btn-outline btn-xs"
                                    :title="`${configStore.getInstanceLocalUrl(inst)}/_/`"
                                >
                                    Local /_/ ↗
                                </a>
                                <a
                                    v-if="configStore.getInstanceNpmUrl(inst)"
                                    :href="`${configStore.getInstanceNpmUrl(inst)}/_/`"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    class="btn btn-secondary btn-outline btn-xs"
                                    :title="`${configStore.getInstanceNpmUrl(inst)}/_/`"
                                >
                                    Domain /_/ ↗
                                </a>
                            </div>
                        </div>
                    </div>
                </article>
            </div>
        </template>

        <CreateInstanceModal
            :open="createModalOpen"
            :versions="hostStore.versions"
            :latest-version="hostStore.latestVersion"
            :submitting="createSubmitting"
            :error="createError"
            @close="closeCreateModal"
            @submit="handleCreate"
        />

        <InstanceDetailDrawer
            :instance="selectedInstance"
            :versions="hostStore.versions"
            :latest-version="hostStore.latestVersion"
            :busy="Boolean(selectedSlug && hostStore.busySlugs[selectedSlug])"
            :tab="activeTab"
            @close="closeInstanceDrawer"
            @update:tab="setDrawerTab"
            @update="handleUpdate"
            @backup="handleBackup"
            @delete="handleDelete"
            @domains-updated="hostStore.fetchInstances()"
        />
    </section>
</template>
