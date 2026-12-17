<script setup>
import { computed, onMounted, ref } from 'vue';
import { useHostStore } from '../stores/host';

const hostStore = useHostStore();

const searchQuery = ref('');
const actionFilter = ref('all');
const instanceFilter = ref('all');

const availableActions = computed(() => {
    const set = new Set();
    for (const item of hostStore.auditLogs) {
        if (item?.action) set.add(item.action);
    }
    return Array.from(set).sort();
});

const availableInstances = computed(() => {
    const set = new Set();
    for (const item of hostStore.auditLogs) {
        if (item?.instanceSlug) set.add(item.instanceSlug);
    }
    return Array.from(set).sort();
});

const hasActiveFilters = computed(
    () => searchQuery.value.trim() !== '' || actionFilter.value !== 'all' || instanceFilter.value !== 'all'
);

const filteredAuditLogs = computed(() => {
    const q = searchQuery.value.trim().toLowerCase();
    return hostStore.auditLogs.filter((item) => {
        if (actionFilter.value !== 'all' && item.action !== actionFilter.value) {
            return false;
        }
        if (instanceFilter.value !== 'all' && (item.instanceSlug || '') !== instanceFilter.value) {
            return false;
        }
        if (!q) return true;
        const haystack = [item.created, item.action, item.instanceSlug, item.actor, item.details]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
        return haystack.includes(q);
    });
});

function clearFilters() {
    searchQuery.value = '';
    actionFilter.value = 'all';
    instanceFilter.value = 'all';
}

onMounted(() => {
    hostStore.fetchAuditLogs(100).catch(() => {});
});
</script>

<template>
    <section class="mx-auto max-w-6xl px-4 space-y-6">
        <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
                <h1 class="text-2xl font-bold text-base-content">Audit Log</h1>
                <p class="text-sm opacity-70">Recent operator and automated supervisor events.</p>
            </div>
            <button
                type="button"
                class="btn btn-ghost btn-sm self-start sm:self-auto"
                :disabled="hostStore.loadingAudit"
                @click="hostStore.fetchAuditLogs(100)"
            >
                <span v-if="hostStore.loadingAudit" class="loading loading-spinner loading-xs"></span>
                Refresh
            </button>
        </div>

        <div class="card bg-base-200 border border-base-content/10 p-3">
            <div class="flex flex-col sm:flex-row sm:items-center gap-2.5">
                <input
                    v-model="searchQuery"
                    type="search"
                    aria-label="Search audit log"
                    placeholder="Search action, instance, actor, or details..."
                    class="input input-bordered input-sm flex-1"
                />
                <div class="flex flex-wrap items-center gap-2">
                    <select
                        v-model="actionFilter"
                        aria-label="Filter by action"
                        class="select select-bordered select-sm flex-1 sm:flex-none min-w-[8rem]"
                    >
                        <option value="all">All actions</option>
                        <option v-for="action in availableActions" :key="action" :value="action">
                            {{ action }}
                        </option>
                    </select>
                    <select
                        v-model="instanceFilter"
                        aria-label="Filter by instance"
                        class="select select-bordered select-sm flex-1 sm:flex-none min-w-[8rem]"
                    >
                        <option value="all">All instances</option>
                        <option v-for="slug in availableInstances" :key="slug" :value="slug">
                            {{ slug }}
                        </option>
                    </select>
                    <button
                        v-if="hasActiveFilters"
                        type="button"
                        class="btn btn-ghost btn-sm"
                        @click="clearFilters"
                    >
                        Clear
                    </button>
                </div>
            </div>
            <div v-if="hasActiveFilters" class="text-xs opacity-70 mt-2">
                Showing {{ filteredAuditLogs.length }} of {{ hostStore.auditLogs.length }} events
            </div>
        </div>

        <div class="card bg-base-200 border border-base-content/10">
            <!-- Mobile Card List -->
            <div class="md:hidden divide-y divide-base-content/10">
                <div v-if="hostStore.loadingAudit && hostStore.auditLogs.length === 0" class="py-8 text-center">
                    <span class="loading loading-spinner loading-sm"></span>
                </div>
                <div v-else-if="hostStore.auditLogs.length === 0" class="py-8 px-4 text-center text-sm opacity-60">
                    No audit events recorded yet.
                </div>
                <div v-else-if="filteredAuditLogs.length === 0" class="py-8 px-4 text-center text-sm opacity-60">
                    No audit events match your filters.
                </div>
                <div v-for="item in filteredAuditLogs" :key="item.id" class="p-4 space-y-1.5">
                    <div class="flex items-center justify-between gap-2">
                        <span class="font-mono text-xs font-semibold truncate">{{ item.action }}</span>
                        <span v-if="item.instanceSlug" class="badge badge-outline badge-xs font-mono shrink-0">
                            {{ item.instanceSlug }}
                        </span>
                    </div>
                    <p v-if="item.details" class="text-xs opacity-80 break-words">{{ item.details }}</p>
                    <div class="flex items-center justify-between gap-2 text-[11px] opacity-60 font-mono pt-0.5">
                        <span class="truncate">{{ item.actor }}</span>
                        <span class="shrink-0">{{ item.created }}</span>
                    </div>
                </div>
            </div>

            <!-- Desktop Table -->
            <div class="hidden md:block overflow-x-auto">
                <table class="table table-sm">
                    <thead>
                        <tr>
                            <th>Timestamp</th>
                            <th>Action</th>
                            <th>Instance</th>
                            <th>Actor</th>
                            <th>Details</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr v-if="hostStore.loadingAudit && hostStore.auditLogs.length === 0">
                            <td colspan="5" class="text-center py-8">
                                <span class="loading loading-spinner loading-sm"></span>
                            </td>
                        </tr>
                        <tr v-else-if="hostStore.auditLogs.length === 0">
                            <td colspan="5" class="text-center py-8 opacity-60">No audit events recorded yet.</td>
                        </tr>
                        <tr v-else-if="filteredAuditLogs.length === 0">
                            <td colspan="5" class="text-center py-8 opacity-60">No audit events match your filters.</td>
                        </tr>
                        <tr v-for="item in filteredAuditLogs" :key="item.id">
                            <td class="font-mono text-xs whitespace-nowrap">{{ item.created }}</td>
                            <td class="font-mono text-xs font-semibold">{{ item.action }}</td>
                            <td class="font-mono text-xs">{{ item.instanceSlug || '—' }}</td>
                            <td class="text-xs">{{ item.actor }}</td>
                            <td class="text-xs opacity-80">{{ item.details }}</td>
                        </tr>
                    </tbody>
                </table>
            </div>
        </div>
    </section>
</template>
