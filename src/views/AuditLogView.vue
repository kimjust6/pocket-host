<script setup>
import { onMounted } from 'vue';
import { useHostStore } from '../stores/host';

const hostStore = useHostStore();

onMounted(() => {
    hostStore.fetchAuditLogs(100).catch(() => {});
});
</script>

<template>
    <section class="mx-auto max-w-6xl px-4 space-y-6">
        <div class="flex items-center justify-between">
            <div>
                <h1 class="text-2xl font-bold text-base-content">Audit Log</h1>
                <p class="text-sm opacity-70">Recent operator and automated supervisor events.</p>
            </div>
            <button
                type="button"
                class="btn btn-ghost btn-sm"
                :disabled="hostStore.loadingAudit"
                @click="hostStore.fetchAuditLogs(100)"
            >
                Refresh
            </button>
        </div>

        <div class="card bg-base-200 border border-base-content/10 overflow-x-auto">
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
                    <tr v-if="hostStore.auditLogs.length === 0">
                        <td colspan="5" class="text-center py-8 opacity-60">No audit events recorded yet.</td>
                    </tr>
                    <tr v-for="item in hostStore.auditLogs" :key="item.id">
                        <td class="font-mono text-xs whitespace-nowrap">{{ item.created }}</td>
                        <td class="font-mono text-xs font-semibold">{{ item.action }}</td>
                        <td class="font-mono text-xs">{{ item.instanceSlug || '—' }}</td>
                        <td class="text-xs">{{ item.actor }}</td>
                        <td class="text-xs opacity-80">{{ item.details }}</td>
                    </tr>
                </tbody>
            </table>
        </div>
    </section>
</template>
