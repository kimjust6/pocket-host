<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { hostApi } from '../services/hostApi';
import { useConfigStore } from '../stores/config';
import { useHostStore } from '../stores/host';
import { useToastStore } from '../stores/toast';
import { ENV_KEY_REGEX, mergeEnvRows, parseEnvText } from '../utils/envParser';

const props = defineProps({
    instance: { type: Object, default: null },
    versions: { type: Array, default: () => [] },
    latestVersion: { type: String, default: '' },
    busy: { type: Boolean, default: false },
    tab: { type: String, default: 'settings' },
});

const emit = defineEmits(['close', 'update', 'backup', 'delete', 'update:tab', 'domains-updated']);

const configStore = useConfigStore();
const hostStore = useHostStore();
const toast = useToastStore();
const VALID_TABS = ['settings', 'domains', 'logs', 'danger'];
const activeTab = computed(() => (VALID_TABS.includes(props.tab) ? props.tab : 'settings'));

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

const npmConfigured = ref(false);
const npmForwardHost = ref('');
const npmLoading = ref(false);
const npmSaving = ref(false);
const npmError = ref('');
const npmSuccess = ref('');
const npmCertificates = ref([]);
const npmProxyHosts = ref([]);
const linkedProxyHost = ref(null);
const domainRows = ref([]);
const domainForwardScheme = ref('http');
const domainForwardHost = ref('');
const domainForwardPort = ref(18000);
const domainCertId = ref(0);
const domainSslForced = ref(false);
const domainHttp2 = ref(false);
const domainWebsockets = ref(true);

const settingsBaseline = ref('');
const domainsBaseline = ref('');
const pendingAction = ref(null);

let closeStream = null;

function getSettingsSnapshot() {
    return JSON.stringify({
        versionMode: versionMode.value,
        pinnedVersion: versionMode.value === 'pinned' ? pinnedVersion.value : '',
        autostart: Boolean(autostart.value),
        envRows: envRows.value.map((r) => ({
            key: String(r.key || ''),
            value: r.value == null ? '' : String(r.value),
        })),
    });
}

function getDomainsSnapshot() {
    return JSON.stringify({
        domainRows: domainRows.value.map((r) => ({
            subdomain: String(r.subdomain || '').trim().toLowerCase(),
            domain: String(r.domain || '').trim().toLowerCase(),
        })),
        domainForwardScheme: domainForwardScheme.value === 'https' ? 'https' : 'http',
        domainForwardHost: String(domainForwardHost.value || '').trim(),
        domainForwardPort: Number(domainForwardPort.value) || 0,
        domainCertId: Number(domainCertId.value) || 0,
        domainSslForced: Boolean(domainSslForced.value),
        domainHttp2: Boolean(domainHttp2.value),
        domainWebsockets: Boolean(domainWebsockets.value),
    });
}

const isSettingsDirty = computed(() => Boolean(props.instance) && settingsBaseline.value !== '' && getSettingsSnapshot() !== settingsBaseline.value);
const isDomainsDirty = computed(() => Boolean(props.instance) && npmConfigured.value && domainsBaseline.value !== '' && getDomainsSnapshot() !== domainsBaseline.value);

const normalizedBaseDomain = computed(() =>
    String(configStore.baseDomain || '')
        .trim()
        .toLowerCase()
        .replace(/^\.+|\.+$/g, '')
);

const wildcardCert = computed(() => {
    const base = normalizedBaseDomain.value;
    if (!base) return null;
    const target = `*.${base}`;
    return (
        npmCertificates.value.find(
            (cert) =>
                (Array.isArray(cert.domain_names) &&
                    cert.domain_names.some((d) => String(d).trim().toLowerCase() === target)) ||
                String(cert.nice_name || '').trim().toLowerCase().includes(target)
        ) || null
    );
});

function stripSchemeAndPath(raw) {
    return String(raw || '')
        .trim()
        .toLowerCase()
        .replace(/^https?:\/\//, '')
        .replace(/\/.*$/, '');
}

function splitDomainParts(rawDomain, base) {
    const cleaned = stripSchemeAndPath(rawDomain).replace(/^\.+|\.+$/g, '');
    if (!cleaned) {
        return { subdomain: '', domain: base || '' };
    }
    if (base) {
        if (cleaned === base) {
            return { subdomain: '', domain: base };
        }
        const suffix = `.${base}`;
        if (cleaned.endsWith(suffix)) {
            return {
                subdomain: cleaned.slice(0, -suffix.length).replace(/^\.+|\.+$/g, ''),
                domain: base,
            };
        }
    }
    const parts = cleaned.split('.').filter(Boolean);
    if (parts.length >= 3) {
        return {
            subdomain: parts.slice(0, -2).join('.'),
            domain: parts.slice(-2).join('.'),
        };
    }
    return { subdomain: '', domain: cleaned };
}

function buildDomainNames(subdomainRaw, domainRaw) {
    const root = stripSchemeAndPath(domainRaw).replace(/^\.+|\.+$/g, '');
    if (!root) return [];

    const subs = String(subdomainRaw || '')
        .split(/[\s,]+/)
        .map((token) => stripSchemeAndPath(token).replace(/^\.+|\.+$/g, ''))
        .filter(Boolean);

    if (subs.length === 0) {
        return [root];
    }

    const mapped = subs.map((sub) => {
        const suffix = `.${root}`;
        const cleanSub = sub.endsWith(suffix) ? sub.slice(0, -suffix.length).replace(/^\.+|\.+$/g, '') : sub;
        return cleanSub ? `${cleanSub}.${root}` : root;
    });

    return Array.from(new Set(mapped));
}

const defaultForwardPort = computed(() => {
    if (configStore.routingMode === 'subdomain') {
        const host = String(domainForwardHost.value || npmForwardHost.value || configStore.publicHost || '').trim().toLowerCase();
        return host === 'pocket-host' ? 8080 : 8090;
    }
    return Number(props.instance?.port) || nextAvailablePort.value;
});

const nextAvailablePort = computed(() => {
    const used = new Set();
    for (const item of hostStore.instances || []) {
        const port = Number(item?.port);
        if (Number.isInteger(port) && port > 0) {
            used.add(port);
        }
    }
    for (const host of npmProxyHosts.value || []) {
        const port = Number(host?.forward_port);
        if (Number.isInteger(port) && port > 0) {
            used.add(port);
        }
    }
    let candidate = 18000;
    while (used.has(candidate) && candidate < 65535) {
        candidate += 1;
    }
    return candidate;
});

const currentDomainNames = computed(() =>
    Array.from(new Set(domainRows.value.flatMap((row) => buildDomainNames(row.subdomain, row.domain))))
);

const matchedExistingHost = computed(() => {
    if (linkedProxyHost.value) return null;
    const targets = new Set(currentDomainNames.value.map((d) => d.toLowerCase()));
    if (targets.size === 0) return null;
    return (
        npmProxyHosts.value.find(
            (host) =>
                Array.isArray(host.domain_names) &&
                host.domain_names.some((d) => targets.has(String(d).trim().toLowerCase()))
        ) || null
    );
});

const isCurrentTabDirty = computed(() => {
    if (activeTab.value === 'settings') return isSettingsDirty.value;
    if (activeTab.value === 'domains') return isDomainsDirty.value;
    return false;
});

function executePendingAction(action) {
    if (!action) return;
    if (action.type === 'close') {
        emit('close');
    } else if (action.type === 'tab' && action.tab !== activeTab.value) {
        emit('update:tab', action.tab);
    }
}

function selectTab(nextTab) {
    const normalized = VALID_TABS.includes(nextTab) ? nextTab : 'settings';
    if (normalized === activeTab.value) return;
    if (isCurrentTabDirty.value) {
        pendingAction.value = { type: 'tab', tab: normalized };
        return;
    }
    emit('update:tab', normalized);
}

function requestClose() {
    if (isCurrentTabDirty.value) {
        pendingAction.value = { type: 'close' };
        return;
    }
    emit('close');
}

function discardCurrentTab() {
    if (activeTab.value === 'settings' && props.instance) {
        versionMode.value = props.instance.versionMode || 'latest';
        pinnedVersion.value = props.instance.pinnedVersion || props.instance.resolvedVersion || props.latestVersion || '';
        autostart.value = Boolean(props.instance.autostart);
        envRows.value = toEnvRows(props.instance.envVars);
        envError.value = '';
        pasteBoxOpen.value = false;
        pasteText.value = '';
        settingsBaseline.value = getSettingsSnapshot();
    } else if (activeTab.value === 'domains' && props.instance) {
        resetDomainForm(props.instance, linkedProxyHost.value);
        npmError.value = '';
    }
}

async function handlePromptSave() {
    const action = pendingAction.value;
    let ok = true;
    if (activeTab.value === 'settings') {
        ok = handleSaveSettings();
    } else if (activeTab.value === 'domains') {
        ok = await handleSaveDomains();
    }
    pendingAction.value = null;
    if (ok) {
        executePendingAction(action);
    }
}

function handlePromptDiscard() {
    const action = pendingAction.value;
    discardCurrentTab();
    pendingAction.value = null;
    executePendingAction(action);
}

function handlePromptCancel() {
    pendingAction.value = null;
}

function resetDomainForm(inst, proxyHost = null) {
    linkedProxyHost.value = proxyHost;
    const base = normalizedBaseDomain.value;
    const defaultCertId = wildcardCert.value ? Number(wildcardCert.value.id) : 0;
    if (proxyHost) {
        const list = Array.isArray(proxyHost.domain_names) ? proxyHost.domain_names : [];
        domainRows.value =
            list.length > 0
                ? list.map((d) => {
                      const parts = splitDomainParts(d, base);
                      return { subdomain: parts.subdomain, domain: parts.domain || base };
                  })
                : [{ subdomain: inst?.slug || '', domain: base }];
        domainForwardScheme.value = proxyHost.forward_scheme === 'https' ? 'https' : 'http';
        domainForwardHost.value = proxyHost.forward_host || npmForwardHost.value || configStore.publicHost || 'pocket-host';
        domainForwardPort.value = Number(proxyHost.forward_port) || defaultForwardPort.value;
        domainCertId.value = Number(proxyHost.certificate_id) || defaultCertId;
        domainSslForced.value = Boolean(proxyHost.ssl_forced);
        domainHttp2.value = Boolean(proxyHost.http2_support);
        domainWebsockets.value = Boolean(proxyHost.allow_websocket_upgrade ?? proxyHost.websockets_support ?? true);
    } else {
        if (inst?.npmDomain) {
            const parsed = splitDomainParts(inst.npmDomain, base);
            domainRows.value = [{ subdomain: parsed.subdomain, domain: parsed.domain || base }];
        } else {
            domainRows.value = [{ subdomain: inst?.slug || '', domain: base }];
        }
        domainForwardScheme.value = 'http';
        domainForwardHost.value = npmForwardHost.value || configStore.publicHost || 'pocket-host';
        domainForwardPort.value = defaultForwardPort.value;
        domainCertId.value = defaultCertId;
        domainSslForced.value = Boolean(base);
        domainHttp2.value = false;
        domainWebsockets.value = true;
    }
    domainsBaseline.value = getDomainsSnapshot();
}

function addDomainRow() {
    domainRows.value = [...domainRows.value, { subdomain: '', domain: normalizedBaseDomain.value }];
}

function removeDomainRow(idx) {
    if (domainRows.value.length <= 1) return;
    domainRows.value = domainRows.value.filter((_, i) => i !== idx);
}

async function loadDomainsForInstance(inst) {
    if (!inst) return;
    npmLoading.value = true;
    npmError.value = '';
    npmSuccess.value = '';
    try {
        const cfg = await hostApi.getNpmConfig();
        npmConfigured.value = Boolean(cfg?.configured);
        npmForwardHost.value = cfg?.forwardHost || configStore.publicHost || 'pocket-host';

        if (!npmConfigured.value) {
            npmProxyHosts.value = [];
            npmCertificates.value = [];
            resetDomainForm(inst, null);
            return;
        }

        const data = await hostApi.listNpmProxyHosts();
        const hosts = Array.isArray(data?.proxyHosts) ? data.proxyHosts : [];
        npmProxyHosts.value = hosts;
        npmCertificates.value = Array.isArray(data?.certificates) ? data.certificates : [];

        const matched =
            (inst.npmProxyHostId ? hosts.find((h) => Number(h.id) === Number(inst.npmProxyHostId)) : null) ||
            hosts.find((h) => Number(h.forward_port) === Number(inst.port)) ||
            null;

        resetDomainForm(inst, matched);
    } catch (err) {
        npmError.value = err.message || 'Failed to load Nginx Proxy Manager domains.';
    } finally {
        npmLoading.value = false;
    }
}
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
        npmError.value = '';
        npmSuccess.value = '';
        pendingAction.value = null;
        if (!inst) {
            npmProxyHosts.value = [];
            linkedProxyHost.value = null;
            settingsBaseline.value = '';
            domainsBaseline.value = '';
            return;
        }

        versionMode.value = inst.versionMode || 'latest';
        pinnedVersion.value = inst.pinnedVersion || inst.resolvedVersion || props.latestVersion || '';
        autostart.value = Boolean(inst.autostart);
        envRows.value = toEnvRows(inst.envVars);
        settingsBaseline.value = getSettingsSnapshot();
        if (activeTab.value === 'domains') {
            loadDomainsForInstance(inst);
        }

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

watch(
    () => activeTab.value,
    (nextTab) => {
        if (nextTab === 'domains' && props.instance) {
            loadDomainsForInstance(props.instance);
        }
    }
);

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
    if (!props.instance) return false;
    envError.value = '';
    const envVars = {};

    for (const row of envRows.value) {
        const key = String(row.key || '').trim();
        const val = row.value == null ? '' : String(row.value);
        if (!key && !val) continue;
        if (!ENV_KEY_REGEX.test(key)) {
            envError.value = `Invalid environment variable name "${key || '(empty)'}".`;
            return false;
        }
        envVars[key] = val;
    }

    emit('update', props.instance.slug, {
        versionMode: versionMode.value,
        pinnedVersion: versionMode.value === 'pinned' ? pinnedVersion.value : '',
        autostart: autostart.value,
        envVars,
    });
    settingsBaseline.value = getSettingsSnapshot();
    return true;
}

async function handleBackup() {
    if (!props.instance) return;
    backupMessage.value = '';
    emit('backup', props.instance.slug, (res, err) => {
        if (err || !res) return;
        backupMessage.value = res.backupFile ? `Saved ${res.backupFile}` : 'Backup complete';
    });
}

function handleDelete() {
    if (!canDelete.value) return;
    emit('delete', props.instance.slug, deleteFiles.value);
}

async function handleSaveDomains() {
    if (!props.instance || !npmConfigured.value) return false;
    npmError.value = '';
    npmSuccess.value = '';

    const domainNames = currentDomainNames.value;
    if (domainNames.length === 0) {
        npmError.value = 'Enter at least one domain (e.g. jkim.win).';
        return false;
    }

    const forwardHost =
        String(domainForwardHost.value || '').trim() ||
        String(npmForwardHost.value || configStore.publicHost || 'pocket-host').trim();
    if (!forwardHost) {
        npmError.value = 'Destination host (IP or domain) is required.';
        return false;
    }

    const forwardPort = Number(domainForwardPort.value) || defaultForwardPort.value;
    if (!Number.isInteger(forwardPort) || forwardPort < 1 || forwardPort > 65535) {
        npmError.value = 'Destination port must be between 1 and 65535.';
        return false;
    }

    npmSaving.value = true;
    try {
        const existing = linkedProxyHost.value || matchedExistingHost.value;
        const payload = {
            instanceSlug: props.instance.slug,
            proxyHost: {
                domain_names: domainNames,
                forward_scheme: domainForwardScheme.value === 'https' ? 'https' : 'http',
                forward_host: forwardHost,
                forward_port: forwardPort,
                access_list_id: Number(existing?.access_list_id) || 0,
                certificate_id: Number(domainCertId.value) || 0,
                ssl_forced: Boolean(domainSslForced.value),
                http2_support: Boolean(domainHttp2.value),
                websockets_support: Boolean(domainWebsockets.value),
                block_exploits: existing ? existing.block_exploits !== false : true,
                caching_enabled: Boolean(existing?.caching_enabled),
                advanced_config: existing?.advanced_config || '',
                locations: Array.isArray(existing?.locations) ? existing.locations : [],
                meta: existing?.meta || { letsencrypt_agree: false, dns_challenge: false },
            },
        };

        const res = existing?.id
            ? await hostApi.updateNpmProxyHost(existing.id, payload)
            : await hostApi.createNpmProxyHost(payload);

        const savedHost = res?.proxyHost || null;
        if (savedHost?.id) {
            const idx = npmProxyHosts.value.findIndex((h) => Number(h.id) === Number(savedHost.id));
            if (idx >= 0) {
                npmProxyHosts.value = npmProxyHosts.value.map((h, i) => (i === idx ? savedHost : h));
            } else {
                npmProxyHosts.value = [...npmProxyHosts.value, savedHost];
            }
        }
        resetDomainForm(props.instance, savedHost);
        const msg = existing?.id
            ? `Updated Nginx Proxy Manager host #${existing.id}.`
            : `Created Nginx Proxy Manager host #${savedHost?.id || ''}.`;
        npmSuccess.value = msg;
        toast.success(msg);
        emit('domains-updated');
        return true;
    } catch (err) {
        const msg = err.message || 'Failed to update Nginx Proxy Manager domains.';
        npmError.value = msg;
        toast.error(msg);
        return false;
    } finally {
        npmSaving.value = false;
    }
}

async function handleRemoveDomains() {
    if (!props.instance || !linkedProxyHost.value?.id) return;
    npmError.value = '';
    npmSuccess.value = '';
    npmSaving.value = true;
    try {
        const removedId = Number(linkedProxyHost.value.id);
        await hostApi.deleteNpmProxyHost(removedId);
        npmProxyHosts.value = npmProxyHosts.value.filter((h) => Number(h.id) !== removedId);
        resetDomainForm(props.instance, null);
        npmSuccess.value = 'Removed proxy host from Nginx Proxy Manager.';
        toast.success(npmSuccess.value);
        emit('domains-updated');
    } catch (err) {
        const msg = err.message || 'Failed to remove proxy host.';
        npmError.value = msg;
        toast.error(msg);
    } finally {
        npmSaving.value = false;
    }
}

function loadMatchedExistingHost() {
    if (!props.instance || !matchedExistingHost.value) return;
    npmError.value = '';
    npmSuccess.value = '';
    resetDomainForm(props.instance, matchedExistingHost.value);
}
</script>

<template>
    <div v-if="instance" class="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-xs" @click.self="requestClose">
        <aside class="w-full max-w-2xl h-full bg-base-200 border-l border-base-content/10 flex flex-col shadow-2xl">
            <header class="px-6 py-4 border-b border-base-content/10 flex items-center justify-between gap-4">
                <div>
                    <h2 class="text-lg font-bold text-base-content">{{ instance.name }}</h2>
                    <p class="text-xs font-mono opacity-70">
                        /data/instances/{{ instance.slug }} ·
                        {{
                            configStore.routingMode === 'subdomain' && configStore.baseDomain
                                ? `${instance.slug}.${configStore.baseDomain}`
                                : `port ${instance.port}`
                        }}
                    </p>
                </div>
                <button type="button" class="btn btn-ghost btn-sm btn-square" @click="requestClose" aria-label="Close details">
                    ✕
                </button>
            </header>

            <div role="tablist" class="tabs tabs-bordered px-6 pt-2 border-b border-base-content/10 bg-base-200">
                <button
                    type="button"
                    role="tab"
                    class="tab text-xs font-medium gap-1.5"
                    :class="{ 'tab-active': activeTab === 'settings' }"
                    :aria-selected="activeTab === 'settings'"
                    @click="selectTab('settings')"
                >
                    Settings
                    <span v-if="isSettingsDirty" class="badge badge-warning badge-xs" title="Unsaved changes"></span>
                </button>
                <button
                    type="button"
                    role="tab"
                    class="tab text-xs font-medium gap-1.5"
                    :class="{ 'tab-active': activeTab === 'domains' }"
                    :aria-selected="activeTab === 'domains'"
                    @click="selectTab('domains')"
                >
                    Domains
                    <span v-if="isDomainsDirty" class="badge badge-warning badge-xs" title="Unsaved changes"></span>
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

                <!-- Domains (Nginx Proxy Manager) -->
                <section v-show="activeTab === 'domains'" class="card bg-base-100 border border-base-content/10">
                    <div class="card-body p-4 space-y-4">
                        <div class="flex items-center justify-between gap-2">
                            <div>
                                <h3 class="font-semibold text-sm">Domains &amp; Nginx Proxy Manager</h3>
                                <p class="text-[11px] opacity-60">
                                    Changes here update Nginx Proxy Manager directly for
                                    {{
                                        configStore.routingMode === 'subdomain'
                                            ? `port ${defaultForwardPort} (subdomain proxy)`
                                            : `port ${instance.port}`
                                    }}.
                                </p>
                            </div>
                            <button
                                v-if="npmConfigured"
                                type="button"
                                class="btn btn-ghost btn-xs"
                                :disabled="npmLoading"
                                @click="loadDomainsForInstance(instance)"
                            >
                                Refresh
                            </button>
                        </div>

                        <div v-if="npmLoading" class="py-6 text-center">
                            <span class="loading loading-spinner loading-sm text-primary"></span>
                        </div>

                        <div v-else-if="!npmConfigured" class="alert alert-warning text-xs flex items-center justify-between gap-3">
                            <span>Nginx Proxy Manager is not configured yet.</span>
                            <router-link to="/proxies" class="btn btn-xs btn-outline">
                                Configure NPM
                            </router-link>
                        </div>

                        <form v-else class="space-y-3" @submit.prevent="handleSaveDomains">
                            <div class="space-y-2">
                                <div class="flex items-center justify-between gap-2">
                                    <span class="label-text text-xs font-medium">Domains</span>
                                    <button type="button" class="btn btn-ghost btn-xs" @click="addDomainRow">
                                        + Add Domain
                                    </button>
                                </div>
                                <div v-for="(row, idx) in domainRows" :key="idx" class="flex items-end gap-2">
                                    <div class="form-control flex-1">
                                        <label v-if="idx === 0" class="label py-0.5">
                                            <span class="label-text text-[11px] opacity-70">Subdomain</span>
                                        </label>
                                        <input
                                            v-model="row.subdomain"
                                            type="text"
                                            :placeholder="instance.slug || 'test'"
                                            aria-label="Subdomain"
                                            class="input input-bordered input-sm font-mono bg-base-200 w-full"
                                        />
                                    </div>
                                    <div class="form-control flex-1">
                                        <label v-if="idx === 0" class="label py-0.5">
                                            <span class="label-text text-[11px] opacity-70">Domain</span>
                                        </label>
                                        <input
                                            v-model="row.domain"
                                            type="text"
                                            :placeholder="normalizedBaseDomain || 'example.com'"
                                            aria-label="Domain"
                                            class="input input-bordered input-sm font-mono bg-base-200 w-full"
                                        />
                                    </div>
                                    <button
                                        v-if="domainRows.length > 1"
                                        type="button"
                                        class="btn btn-ghost btn-sm text-error"
                                        aria-label="Remove domain"
                                        @click="removeDomainRow(idx)"
                                    >
                                        ✕
                                    </button>
                                </div>
                            </div>

                            <div class="grid grid-cols-1 sm:grid-cols-4 gap-3">
                                <div class="form-control">
                                    <label class="label py-1"><span class="label-text text-xs">Scheme</span></label>
                                    <select v-model="domainForwardScheme" aria-label="Destination scheme" class="select select-bordered select-sm bg-base-200">
                                        <option value="http">http</option>
                                        <option value="https">https</option>
                                    </select>
                                </div>
                                <div class="form-control sm:col-span-2">
                                    <label class="label py-1"><span class="label-text text-xs">Destination Host / IP</span></label>
                                    <input
                                        v-model="domainForwardHost"
                                        type="text"
                                        :placeholder="npmForwardHost || configStore.publicHost || 'pocket-host'"
                                        aria-label="Destination host"
                                        class="input input-bordered input-sm font-mono bg-base-200"
                                    />
                                </div>
                                <div class="form-control">
                                    <label class="label py-1"><span class="label-text text-xs">Port</span></label>
                                    <input
                                        v-model.number="domainForwardPort"
                                        type="number"
                                        min="1"
                                        max="65535"
                                        :placeholder="String(defaultForwardPort)"
                                        aria-label="Destination port"
                                        class="input input-bordered input-sm font-mono bg-base-200"
                                    />
                                </div>
                            </div>

                            <div class="form-control">
                                <label class="label py-1"><span class="label-text text-xs">SSL Certificate</span></label>
                                <select v-model.number="domainCertId" aria-label="SSL certificate" class="select select-bordered select-sm bg-base-200">
                                    <option :value="0">None (HTTP only)</option>
                                    <option v-for="cert in npmCertificates" :key="cert.id" :value="cert.id">
                                        {{ cert.nice_name || cert.domain_names?.join(', ') || `Cert #${cert.id}` }}
                                    </option>
                                </select>
                            </div>

                            <div class="flex flex-wrap gap-4 pt-1">
                                <label class="label cursor-pointer gap-2 p-0">
                                    <input v-model="domainSslForced" type="checkbox" class="checkbox checkbox-primary checkbox-xs" />
                                    <span class="label-text text-xs">Force SSL</span>
                                </label>
                                <label class="label cursor-pointer gap-2 p-0">
                                    <input v-model="domainHttp2" type="checkbox" class="checkbox checkbox-primary checkbox-xs" />
                                    <span class="label-text text-xs">HTTP/2</span>
                                </label>
                                <label class="label cursor-pointer gap-2 p-0">
                                    <input v-model="domainWebsockets" type="checkbox" class="checkbox checkbox-primary checkbox-xs" />
                                    <span class="label-text text-xs">Websockets</span>
                                </label>
                            </div>

                            <div v-if="npmError" class="text-xs text-error">{{ npmError }}</div>
                            <div v-if="npmSuccess" class="text-xs text-success">{{ npmSuccess }}</div>

                            <div class="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-base-content/10">
                                <button
                                    v-if="linkedProxyHost"
                                    type="button"
                                    class="btn btn-error btn-outline btn-xs"
                                    :disabled="npmSaving"
                                    @click="handleRemoveDomains"
                                >
                                    Remove from NPM
                                </button>
                                <div v-else-if="matchedExistingHost" class="flex flex-wrap items-center gap-2">
                                    <span class="text-[11px] text-warning">
                                        Proxy host #{{ matchedExistingHost.id }} already exists in NPM ({{
                                            matchedExistingHost.forward_scheme || 'http'
                                        }}://{{ matchedExistingHost.forward_host }}:{{ matchedExistingHost.forward_port }})
                                    </span>
                                    <button
                                        type="button"
                                        class="btn btn-ghost btn-xs"
                                        :disabled="npmSaving"
                                        @click="loadMatchedExistingHost"
                                    >
                                        Load existing
                                    </button>
                                </div>
                                <span v-else class="text-[11px] opacity-60">No proxy host linked yet</span>

                                <button type="submit" class="btn btn-primary btn-sm" :disabled="npmSaving">
                                    <span v-if="npmSaving" class="loading loading-spinner loading-xs"></span>
                                    {{ linkedProxyHost ? 'Update NPM Domains' : matchedExistingHost ? 'Update in NPM' : 'Create in NPM' }}
                                </button>
                            </div>
                        </form>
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
                            <span class="label-text text-xs">
                                Also delete <code>/data/instances/{{ instance.slug }}</code> from disk (and remove any linked Nginx Proxy Manager host)
                            </span>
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

        <dialog
            class="modal bg-black/50 backdrop-blur-xs"
            :class="{ 'modal-open': Boolean(pendingAction) }"
            @click.self="handlePromptCancel"
        >
            <div class="modal-box max-w-md bg-base-100 border border-base-content/15 shadow-2xl p-6">
                <div class="flex items-start gap-3.5">
                    <div class="rounded-xl bg-warning/15 text-warning p-2.5 shrink-0 mt-0.5">
                        <svg
                            xmlns="http://www.w3.org/2000/svg"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="2"
                            stroke-linecap="round"
                            stroke-linejoin="round"
                            class="w-5 h-5"
                        >
                            <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                            <line x1="12" y1="9" x2="12" y2="13" />
                            <line x1="12" y1="17" x2="12.01" y2="17" />
                        </svg>
                    </div>
                    <div class="min-w-0">
                        <h3 class="font-bold text-lg text-base-content leading-tight">Unsaved Changes</h3>
                        <p class="text-sm text-base-content/75 mt-1.5 leading-relaxed">
                            You have unsaved changes in the <span class="font-semibold capitalize text-base-content">{{ activeTab }}</span> tab. Would you like to save or discard them?
                        </p>
                    </div>
                </div>
                <div class="modal-action mt-6 pt-4 border-t border-base-content/10 flex items-center justify-between gap-2">
                    <button type="button" class="btn btn-ghost btn-sm" @click="handlePromptCancel">
                        Keep Editing
                    </button>
                    <div class="flex items-center gap-2">
                        <button type="button" class="btn btn-error btn-outline btn-sm" @click="handlePromptDiscard">
                            Discard Changes
                        </button>
                        <button type="button" class="btn btn-primary btn-sm" :disabled="busy || npmSaving" @click="handlePromptSave">
                            <span v-if="busy || npmSaving" class="loading loading-spinner loading-xs"></span>
                            Save &amp; Continue
                        </button>
                    </div>
                </div>
            </div>
        </dialog>
    </div>
</template>
