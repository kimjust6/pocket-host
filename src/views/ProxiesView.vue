<script setup>
import { computed, onMounted, ref } from 'vue';
import { hostApi } from '../services/hostApi';
import { useConfigStore } from '../stores/config';
import { useHostStore } from '../stores/host';

const configStore = useConfigStore();
const hostStore = useHostStore();

const npmConfig = ref({
    url: '',
    identity: '',
    secret: '',
    hasSecret: false,
    forwardHost: '',
    configured: false,
});
const configSaving = ref(false);
const testingConnection = ref(false);
const loadingProxies = ref(false);
const proxyHosts = ref([]);
const certificates = ref([]);
const statusMessage = ref('');
const errorMessage = ref('');

const modalOpen = ref(false);
const editingId = ref(null);
const confirmDeleteId = ref(null);
const modalSubmitting = ref(false);
const modalError = ref('');
const form = ref({
    instanceSlug: '',
    domain_names: '',
    forward_scheme: 'http',
    forward_host: '',
    forward_port: 18000,
    certificate_id: 0,
    ssl_forced: false,
    http2_support: false,
    websockets_support: true,
    block_exploits: true,
    caching_enabled: false,
    advanced_config: '',
});

const instanceByProxyId = computed(() => {
    const map = new Map();
    for (const inst of hostStore.instances) {
        if (inst.npmProxyHostId) {
            map.set(inst.npmProxyHostId, inst);
        }
    }
    return map;
});

async function loadAll() {
    errorMessage.value = '';
    try {
        const [cfg] = await Promise.all([
            hostApi.getNpmConfig(),
            hostStore.fetchInstances().catch(() => {}),
        ]);
        npmConfig.value = {
            ...cfg,
            secret: '',
        };
        if (cfg.configured) {
            await fetchProxyHosts();
        } else {
            proxyHosts.value = [];
            certificates.value = [];
        }
    } catch (err) {
        errorMessage.value = err.message;
    }
}

async function fetchProxyHosts() {
    loadingProxies.value = true;
    errorMessage.value = '';
    try {
        const data = await hostApi.listNpmProxyHosts();
        proxyHosts.value = data.proxyHosts || [];
        certificates.value = data.certificates || [];
    } catch (err) {
        errorMessage.value = err.message;
    } finally {
        loadingProxies.value = false;
    }
}

onMounted(() => {
    loadAll();
});

async function handleSaveConfig() {
    configSaving.value = true;
    statusMessage.value = '';
    errorMessage.value = '';
    try {
        const saved = await hostApi.saveNpmConfig({
            url: npmConfig.value.url,
            identity: npmConfig.value.identity,
            secret: npmConfig.value.secret,
            forwardHost: npmConfig.value.forwardHost,
        });
        npmConfig.value = { ...saved, secret: '' };
        statusMessage.value = 'Saved Nginx Proxy Manager connection settings.';
        if (saved.configured) {
            await fetchProxyHosts();
        }
    } catch (err) {
        errorMessage.value = err.message;
    } finally {
        configSaving.value = false;
    }
}

async function handleTestConnection() {
    testingConnection.value = true;
    statusMessage.value = '';
    errorMessage.value = '';
    try {
        const res = await hostApi.testNpmConnection({
            url: npmConfig.value.url,
            identity: npmConfig.value.identity,
            secret: npmConfig.value.secret,
        });
        statusMessage.value = `Connected to NPM (${res.proxyHostCount} proxy hosts, ${res.certificateCount} certificates).`;
    } catch (err) {
        errorMessage.value = err.message;
    } finally {
        testingConnection.value = false;
    }
}

function openCreateModal() {
    editingId.value = null;
    modalError.value = '';
    form.value = {
        instanceSlug: '',
        domain_names: '',
        forward_scheme: 'http',
        forward_host: npmConfig.value.forwardHost || configStore.publicHost || 'pocket-host',
        forward_port: hostStore.instances[0]?.port || 18000,
        certificate_id: 0,
        ssl_forced: false,
        http2_support: false,
        websockets_support: true,
        block_exploits: true,
        caching_enabled: false,
        advanced_config: '',
    };
    modalOpen.value = true;
}

function openEditModal(host) {
    editingId.value = host.id;
    modalError.value = '';
    const linked = instanceByProxyId.value.get(host.id);
    form.value = {
        instanceSlug: linked?.slug || '',
        domain_names: Array.isArray(host.domain_names) ? host.domain_names.join(', ') : '',
        forward_scheme: host.forward_scheme || 'http',
        forward_host: host.forward_host || '',
        forward_port: Number(host.forward_port) || 80,
        certificate_id: Number(host.certificate_id) || 0,
        ssl_forced: Boolean(host.ssl_forced),
        http2_support: Boolean(host.http2_support),
        websockets_support: Boolean(host.allow_websocket_upgrade ?? host.websockets_support),
        block_exploits: Boolean(host.block_exploits),
        caching_enabled: Boolean(host.caching_enabled),
        advanced_config: host.advanced_config || '',
    };
    modalOpen.value = true;
}

function applyInstancePreset() {
    const inst = hostStore.instances.find((i) => i.slug === form.value.instanceSlug);
    if (!inst) return;
    form.value.forward_port = inst.port;
    if (!form.value.forward_host) {
        form.value.forward_host = npmConfig.value.forwardHost || configStore.publicHost || 'pocket-host';
    }
    if (!form.value.domain_names && configStore.baseDomain) {
        form.value.domain_names = `${inst.slug}.${configStore.baseDomain}`;
    }
    form.value.websockets_support = true;
}

async function handleSaveProxyHost() {
    modalSubmitting.value = true;
    modalError.value = '';
    statusMessage.value = '';
    const payload = {
        instanceSlug: form.value.instanceSlug,
        proxyHost: {
            domain_names: form.value.domain_names
                .split(/[,\s]+/)
                .map((s) => s.trim())
                .filter(Boolean),
            forward_scheme: form.value.forward_scheme,
            forward_host: form.value.forward_host,
            forward_port: Number(form.value.forward_port),
            certificate_id: Number(form.value.certificate_id) || 0,
            ssl_forced: form.value.ssl_forced,
            http2_support: form.value.http2_support,
            websockets_support: form.value.websockets_support,
            block_exploits: form.value.block_exploits,
            caching_enabled: form.value.caching_enabled,
            advanced_config: form.value.advanced_config,
        },
    };

    try {
        if (editingId.value) {
            await hostApi.updateNpmProxyHost(editingId.value, payload);
            statusMessage.value = `Updated proxy host #${editingId.value}.`;
        } else {
            await hostApi.createNpmProxyHost(payload);
            statusMessage.value = 'Created new proxy host in Nginx Proxy Manager.';
        }
        modalOpen.value = false;
        await Promise.all([fetchProxyHosts(), hostStore.fetchInstances().catch(() => {})]);
    } catch (err) {
        modalError.value = err.message;
    } finally {
        modalSubmitting.value = false;
    }
}

async function handleDeleteProxyHost(host) {
    errorMessage.value = '';
    statusMessage.value = '';
    confirmDeleteId.value = null;
    try {
        await hostApi.deleteNpmProxyHost(host.id);
        statusMessage.value = `Deleted proxy host #${host.id}.`;
        await Promise.all([fetchProxyHosts(), hostStore.fetchInstances().catch(() => {})]);
    } catch (err) {
        errorMessage.value = err.message;
    }
}
</script>

<template>
    <section class="mx-auto max-w-6xl px-4 space-y-6">
        <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
                <h1 class="text-2xl font-bold text-base-content">Nginx Proxy Manager</h1>
                <p class="text-sm opacity-70">
                    Create, modify, and link Nginx Proxy Manager reverse proxies directly to your PocketBase instances.
                </p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
                <button
                    v-if="npmConfig.configured"
                    type="button"
                    class="btn btn-ghost btn-sm"
                    :disabled="loadingProxies"
                    @click="fetchProxyHosts"
                >
                    <span v-if="loadingProxies" class="loading loading-spinner loading-xs"></span>
                    Refresh
                </button>
                <button
                    v-if="npmConfig.configured"
                    type="button"
                    class="btn btn-primary btn-sm"
                    @click="openCreateModal"
                >
                    + New Proxy Host
                </button>
            </div>
        </div>

        <div v-if="errorMessage" role="alert" class="alert alert-error text-sm flex items-center justify-between gap-2">
            <span>{{ errorMessage }}</span>
            <button type="button" class="btn btn-ghost btn-xs btn-square shrink-0" aria-label="Dismiss error" @click="errorMessage = ''">✕</button>
        </div>
        <div v-if="statusMessage" role="status" class="alert alert-success text-sm py-2 flex items-center justify-between gap-2">
            <span>{{ statusMessage }}</span>
            <button type="button" class="btn btn-ghost btn-xs btn-square shrink-0" aria-label="Dismiss message" @click="statusMessage = ''">✕</button>
        </div>

        <!-- Connection Settings -->
        <div class="card bg-base-200 border border-base-content/10">
            <div class="card-body p-5 space-y-4">
                <div class="flex items-center justify-between">
                    <h2 class="font-semibold text-base">Connection Settings</h2>
                    <span class="badge badge-sm" :class="npmConfig.configured ? 'badge-success' : 'badge-ghost'">
                        {{ npmConfig.configured ? 'Configured' : 'Not Configured' }}
                    </span>
                </div>

                <form class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3" @submit.prevent="handleSaveConfig">
                    <div class="form-control">
                        <label class="label py-1"><span class="label-text text-xs">NPM Admin URL</span></label>
                        <input
                            v-model="npmConfig.url"
                            type="url"
                            placeholder="http://nginx-proxy-manager:81"
                            class="input input-bordered input-sm bg-base-100"
                        />
                    </div>
                    <div class="form-control">
                        <label class="label py-1"><span class="label-text text-xs">Admin Email (identity)</span></label>
                        <input
                            v-model="npmConfig.identity"
                            type="email"
                            placeholder="admin@example.com"
                            class="input input-bordered input-sm bg-base-100"
                        />
                    </div>
                    <div class="form-control">
                        <label class="label py-1">
                            <span class="label-text text-xs">
                                Password {{ npmConfig.hasSecret ? '(saved — leave blank to keep)' : '' }}
                            </span>
                        </label>
                        <input
                            v-model="npmConfig.secret"
                            type="password"
                            placeholder="••••••••"
                            class="input input-bordered input-sm bg-base-100"
                        />
                    </div>
                    <div class="form-control">
                        <label class="label py-1"><span class="label-text text-xs">Default Forward Host</span></label>
                        <input
                            v-model="npmConfig.forwardHost"
                            type="text"
                            placeholder="pocket-host or 192.168.1.50"
                            class="input input-bordered input-sm bg-base-100"
                        />
                    </div>

                    <div class="md:col-span-2 lg:col-span-4 flex flex-wrap justify-end gap-2 pt-1">
                        <button
                            type="button"
                            class="btn btn-outline btn-sm"
                            :disabled="testingConnection"
                            @click="handleTestConnection"
                        >
                            <span v-if="testingConnection" class="loading loading-spinner loading-xs"></span>
                            Test Connection
                        </button>
                        <button type="submit" class="btn btn-primary btn-sm" :disabled="configSaving">
                            <span v-if="configSaving" class="loading loading-spinner loading-xs"></span>
                            Save Settings
                        </button>
                    </div>
                </form>
            </div>
        </div>

        <!-- Proxy Hosts List / Table -->
        <div v-if="npmConfig.configured" class="card bg-base-200 border border-base-content/10">
            <!-- Mobile Card List -->
            <div class="md:hidden divide-y divide-base-content/10">
                <div v-if="loadingProxies && proxyHosts.length === 0" class="py-8 text-center">
                    <span class="loading loading-spinner loading-sm"></span>
                </div>
                <div v-else-if="proxyHosts.length === 0" class="py-8 px-4 text-center text-sm opacity-65">
                    No proxy hosts found in Nginx Proxy Manager.
                </div>
                <div v-for="host in proxyHosts" :key="host.id" class="p-4 space-y-2.5">
                    <div class="flex items-start justify-between gap-2">
                        <div class="min-w-0 font-mono text-xs font-semibold space-y-0.5">
                            <div v-for="dom in host.domain_names || []" :key="dom" class="truncate">{{ dom }}</div>
                        </div>
                        <span v-if="instanceByProxyId.get(host.id)" class="badge badge-primary badge-sm font-mono shrink-0">
                            {{ instanceByProxyId.get(host.id).slug }}
                        </span>
                    </div>
                    <p class="font-mono text-xs opacity-75 truncate">
                        {{ host.forward_scheme }}://{{ host.forward_host }}:{{ host.forward_port }}
                    </p>
                    <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
                        <div class="flex flex-wrap items-center gap-1">
                            <span v-if="host.certificate_id" class="badge badge-success badge-xs">SSL</span>
                            <span v-else class="badge badge-ghost badge-xs">HTTP</span>
                            <span v-if="host.allow_websocket_upgrade" class="badge badge-info badge-xs">WS</span>
                            <span v-if="host.ssl_forced" class="badge badge-outline badge-xs">Force SSL</span>
                        </div>
                        <div class="flex items-center gap-1.5">
                            <button type="button" class="btn btn-ghost btn-xs" @click="openEditModal(host)">Edit</button>
                            <template v-if="confirmDeleteId === host.id">
                                <button type="button" class="btn btn-error btn-xs" @click="handleDeleteProxyHost(host)">Confirm</button>
                                <button type="button" class="btn btn-ghost btn-xs" @click="confirmDeleteId = null">Cancel</button>
                            </template>
                            <button v-else type="button" class="btn btn-ghost btn-xs text-error" @click="confirmDeleteId = host.id">
                                Delete
                            </button>
                        </div>
                    </div>
                </div>
            </div>

            <!-- Desktop Table -->
            <div class="hidden md:block overflow-x-auto">
                <table class="table table-sm">
                    <thead>
                        <tr>
                            <th>Domain Names</th>
                            <th>Destination</th>
                            <th>SSL / Features</th>
                            <th>Linked Instance</th>
                            <th class="text-right">Actions</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr v-if="loadingProxies && proxyHosts.length === 0">
                            <td colspan="5" class="text-center py-8">
                                <span class="loading loading-spinner loading-sm"></span>
                            </td>
                        </tr>
                        <tr v-else-if="proxyHosts.length === 0">
                            <td colspan="5" class="text-center py-8 opacity-65">No proxy hosts found in Nginx Proxy Manager.</td>
                        </tr>
                        <tr v-for="host in proxyHosts" :key="host.id">
                            <td class="font-mono text-xs font-semibold">
                                <div v-for="dom in host.domain_names || []" :key="dom">{{ dom }}</div>
                            </td>
                            <td class="font-mono text-xs">
                                {{ host.forward_scheme }}://{{ host.forward_host }}:{{ host.forward_port }}
                            </td>
                            <td class="space-x-1">
                                <span v-if="host.certificate_id" class="badge badge-success badge-xs">SSL</span>
                                <span v-else class="badge badge-ghost badge-xs">HTTP</span>
                                <span v-if="host.allow_websocket_upgrade" class="badge badge-info badge-xs">WS</span>
                                <span v-if="host.ssl_forced" class="badge badge-outline badge-xs">Force SSL</span>
                            </td>
                            <td class="text-xs font-mono">
                                <span v-if="instanceByProxyId.get(host.id)" class="badge badge-primary badge-sm">
                                    {{ instanceByProxyId.get(host.id).slug }}
                                </span>
                                <span v-else class="opacity-50">—</span>
                            </td>
                            <td class="text-right space-x-2 whitespace-nowrap">
                                <button type="button" class="btn btn-ghost btn-xs" @click="openEditModal(host)">Edit</button>
                                <template v-if="confirmDeleteId === host.id">
                                    <button type="button" class="btn btn-error btn-xs" @click="handleDeleteProxyHost(host)">Confirm</button>
                                    <button type="button" class="btn btn-ghost btn-xs" @click="confirmDeleteId = null">Cancel</button>
                                </template>
                                <button v-else type="button" class="btn btn-ghost btn-xs text-error" @click="confirmDeleteId = host.id">
                                    Delete
                                </button>
                            </td>
                        </tr>
                    </tbody>
                </table>
            </div>
        </div>

        <!-- Create / Edit Proxy Host Modal -->
        <dialog class="modal" :class="{ 'modal-open': modalOpen }" @keydown.escape="!modalSubmitting && (modalOpen = false)">
            <div class="modal-box max-w-xl max-h-[90dvh] overflow-y-auto bg-base-200 border border-base-content/10 p-5 sm:p-6">
                <div class="flex items-center justify-between gap-3">
                    <h3 class="font-bold text-lg text-base-content">
                        {{ editingId ? `Edit Proxy Host #${editingId}` : 'New Nginx Proxy Host' }}
                    </h3>
                    <button
                        type="button"
                        class="btn btn-ghost btn-sm btn-square shrink-0"
                        aria-label="Close modal"
                        :disabled="modalSubmitting"
                        @click="modalOpen = false"
                    >
                        ✕
                    </button>
                </div>

                <form class="mt-4 space-y-4" @submit.prevent="handleSaveProxyHost">
                    <div class="form-control">
                        <label class="label py-1"><span class="label-text text-xs font-medium">Link to PocketHost Instance (optional preset)</span></label>
                        <select v-model="form.instanceSlug" @change="applyInstancePreset" class="select select-bordered select-sm bg-base-100">
                            <option value="">Custom / Unlinked</option>
                            <option v-for="inst in hostStore.instances" :key="inst.slug" :value="inst.slug">
                                {{ inst.name }} ({{ inst.slug }} · :{{ inst.port }})
                            </option>
                        </select>
                    </div>

                    <div class="form-control">
                        <label class="label py-1"><span class="label-text text-xs font-medium">Domain Names (comma-separated)</span></label>
                        <input
                            v-model="form.domain_names"
                            type="text"
                            required
                            placeholder="app.example.com"
                            class="input input-bordered input-sm font-mono bg-base-100"
                        />
                    </div>

                    <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div class="form-control">
                            <label class="label py-1"><span class="label-text text-xs font-medium">Scheme</span></label>
                            <select v-model="form.forward_scheme" class="select select-bordered select-sm bg-base-100">
                                <option value="http">http</option>
                                <option value="https">https</option>
                            </select>
                        </div>
                        <div class="form-control">
                            <label class="label py-1"><span class="label-text text-xs font-medium">Forward Host / IP</span></label>
                            <input
                                v-model="form.forward_host"
                                type="text"
                                required
                                placeholder="pocket-host"
                                class="input input-bordered input-sm font-mono bg-base-100"
                            />
                        </div>
                        <div class="form-control">
                            <label class="label py-1"><span class="label-text text-xs font-medium">Forward Port</span></label>
                            <input
                                v-model.number="form.forward_port"
                                type="number"
                                min="1"
                                max="65535"
                                required
                                class="input input-bordered input-sm font-mono bg-base-100"
                            />
                        </div>
                    </div>

                    <div class="form-control">
                        <label class="label py-1"><span class="label-text text-xs font-medium">SSL Certificate</span></label>
                        <select v-model.number="form.certificate_id" class="select select-bordered select-sm bg-base-100">
                            <option :value="0">None (HTTP only)</option>
                            <option v-for="cert in certificates" :key="cert.id" :value="cert.id">
                                {{ cert.nice_name || (cert.domain_names || []).join(', ') || `Certificate #${cert.id}` }}
                            </option>
                        </select>
                    </div>

                    <div class="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-1">
                        <label class="label cursor-pointer justify-start gap-2 p-0">
                            <input v-model="form.websockets_support" type="checkbox" class="checkbox checkbox-primary checkbox-xs" />
                            <span class="label-text text-xs">WebSockets</span>
                        </label>
                        <label class="label cursor-pointer justify-start gap-2 p-0">
                            <input v-model="form.ssl_forced" type="checkbox" class="checkbox checkbox-primary checkbox-xs" />
                            <span class="label-text text-xs">Force SSL</span>
                        </label>
                        <label class="label cursor-pointer justify-start gap-2 p-0">
                            <input v-model="form.http2_support" type="checkbox" class="checkbox checkbox-primary checkbox-xs" />
                            <span class="label-text text-xs">HTTP/2</span>
                        </label>
                        <label class="label cursor-pointer justify-start gap-2 p-0">
                            <input v-model="form.block_exploits" type="checkbox" class="checkbox checkbox-primary checkbox-xs" />
                            <span class="label-text text-xs">Block Exploits</span>
                        </label>
                        <label class="label cursor-pointer justify-start gap-2 p-0">
                            <input v-model="form.caching_enabled" type="checkbox" class="checkbox checkbox-primary checkbox-xs" />
                            <span class="label-text text-xs">Cache Assets</span>
                        </label>
                    </div>

                    <div class="form-control">
                        <label class="label py-1"><span class="label-text text-xs font-medium">Custom Nginx Config (optional)</span></label>
                        <textarea
                            v-model="form.advanced_config"
                            rows="3"
                            placeholder="client_max_body_size 50m;"
                            class="textarea textarea-bordered textarea-xs font-mono bg-base-100"
                        ></textarea>
                    </div>

                    <div v-if="modalError" class="alert alert-error text-sm py-2">
                        <span>{{ modalError }}</span>
                    </div>

                    <div class="modal-action flex-col-reverse sm:flex-row gap-2">
                        <button type="button" class="btn btn-ghost btn-sm w-full sm:w-auto" :disabled="modalSubmitting" @click="modalOpen = false">
                            Cancel
                        </button>
                        <button type="submit" class="btn btn-primary btn-sm w-full sm:w-auto" :disabled="modalSubmitting">
                            <span v-if="modalSubmitting" class="loading loading-spinner loading-xs"></span>
                            {{ editingId ? 'Save Changes' : 'Create Proxy Host' }}
                        </button>
                    </div>
                </form>
            </div>
            <form method="dialog" class="modal-backdrop">
                <button type="button" @click="modalOpen = false">close</button>
            </form>
        </dialog>
    </section>
</template>
