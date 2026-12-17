import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { hostApi } from '../services/hostApi';

export const useHostStore = defineStore('host', () => {
    const instances = ref([]);
    const versions = ref([]);
    const latestVersion = ref('');
    const versionsError = ref('');
    const auditLogs = ref([]);
    const supervisorConnected = ref(true);
    const loadingInstances = ref(false);
    const loadingVersions = ref(false);
    const loadingAudit = ref(false);
    const upgradingAll = ref(false);
    const dockerStatus = ref(null);
    const checkingDocker = ref(false);
    const updatingDocker = ref(false);
    const settings = ref({ maxCrashRetries: 3, crashRetryResetMinutes: 0 });
    const loadingSettings = ref(false);
    const savingSettings = ref(false);
    const busySlugs = ref({});
    const busyVersions = ref({});
    const error = ref('');

    const runningCount = computed(() => instances.value.filter((i) => i.status === 'running').length);
    const latestTrackedCount = computed(() => instances.value.filter((i) => i.versionMode === 'latest').length);
    const outdatedLatestCount = computed(() => {
        if (!latestVersion.value) return 0;
        return instances.value.filter(
            (i) => i.versionMode === 'latest' && i.resolvedVersion && i.resolvedVersion !== latestVersion.value
        ).length;
    });

    function setSlugBusy(slug, flag) {
        busySlugs.value = { ...busySlugs.value, [slug]: flag };
    }

    function setVersionBusy(ver, flag) {
        busyVersions.value = { ...busyVersions.value, [ver]: flag };
    }

    async function fetchInstances() {
        loadingInstances.value = true;
        error.value = '';
        try {
            const data = await hostApi.listInstances();
            instances.value = data.instances || [];
            supervisorConnected.value = data.supervisorConnected !== false;
        } catch (err) {
            error.value = err.message;
            throw err;
        } finally {
            loadingInstances.value = false;
        }
    }

    async function fetchVersions(refresh = false) {
        loadingVersions.value = true;
        try {
            const data = await hostApi.listVersions(refresh);
            versions.value = data.versions || [];
            latestVersion.value = data.latestVersion || '';
            versionsError.value = data.remoteError || '';
        } catch (err) {
            error.value = err.message;
            throw err;
        } finally {
            loadingVersions.value = false;
        }
    }

    async function createInstance(payload) {
        const res = await hostApi.createInstance(payload);
        if (res?.instance) {
            instances.value = [...instances.value, res.instance];
        } else {
            await fetchInstances();
        }
        return res.instance;
    }

    async function runInstanceAction(slug, action) {
        setSlugBusy(slug, true);
        error.value = '';
        try {
            const res = await hostApi.instanceAction(slug, action);
            if (res?.instance) {
                instances.value = instances.value.map((i) => (i.slug === slug ? res.instance : i));
            }
            return res.instance;
        } catch (err) {
            error.value = err.message;
            await fetchInstances().catch(() => {});
            throw err;
        } finally {
            setSlugBusy(slug, false);
        }
    }

    async function updateInstance(slug, payload) {
        setSlugBusy(slug, true);
        error.value = '';
        try {
            const res = await hostApi.updateInstance(slug, payload);
            if (res?.instance) {
                instances.value = instances.value.map((i) => (i.slug === slug ? res.instance : i));
            }
            return res.instance;
        } catch (err) {
            error.value = err.message;
            throw err;
        } finally {
            setSlugBusy(slug, false);
        }
    }

    async function backupInstance(slug) {
        setSlugBusy(slug, true);
        try {
            return await hostApi.backupInstance(slug);
        } finally {
            setSlugBusy(slug, false);
        }
    }

    async function updateInstanceSuperuser(slug, payload) {
        setSlugBusy(slug, true);
        error.value = '';
        try {
            const res = await hostApi.updateInstanceSuperuser(slug, payload);
            if (res?.superuserEmail) {
                instances.value = instances.value.map((i) =>
                    i.slug === slug ? { ...i, superuserEmail: res.superuserEmail } : i
                );
            }
            return res;
        } catch (err) {
            error.value = err.message;
            throw err;
        } finally {
            setSlugBusy(slug, false);
        }
    }

    async function deleteInstance(slug, deleteFiles = true) {
        setSlugBusy(slug, true);
        try {
            await hostApi.deleteInstance(slug, deleteFiles);
            instances.value = instances.value.filter((i) => i.slug !== slug);
        } finally {
            setSlugBusy(slug, false);
        }
    }

    async function downloadVersion(version) {
        setVersionBusy(version, true);
        try {
            await hostApi.downloadVersion(version);
            await fetchVersions(false);
        } finally {
            setVersionBusy(version, false);
        }
    }

    async function deleteVersion(version) {
        setVersionBusy(version, true);
        try {
            await hostApi.deleteVersion(version);
            await fetchVersions(false);
        } finally {
            setVersionBusy(version, false);
        }
    }

    async function upgradeAllLatest() {
        upgradingAll.value = true;
        error.value = '';
        try {
            const res = await hostApi.upgradeLatestInstances();
            await Promise.all([fetchInstances(), fetchVersions(false)]);
            return res;
        } catch (err) {
            error.value = err.message;
            throw err;
        } finally {
            upgradingAll.value = false;
        }
    }

    async function fetchAuditLogs(limit = 50) {
        loadingAudit.value = true;
        try {
            const data = await hostApi.listAuditLogs(limit);
            auditLogs.value = data.items || [];
        } finally {
            loadingAudit.value = false;
        }
    }

    async function checkDockerRelease() {
        checkingDocker.value = true;
        try {
            const data = await hostApi.checkDockerRelease();
            dockerStatus.value = data;
            return data;
        } finally {
            checkingDocker.value = false;
        }
    }

    async function updateDockerImage() {
        updatingDocker.value = true;
        try {
            return await hostApi.updateDockerImage();
        } finally {
            updatingDocker.value = false;
        }
    }

    async function fetchSettings() {
        loadingSettings.value = true;
        try {
            const data = await hostApi.getSettings();
            if (data?.settings) {
                settings.value = data.settings;
            }
            return settings.value;
        } finally {
            loadingSettings.value = false;
        }
    }

    async function saveSettings(payload) {
        savingSettings.value = true;
        try {
            const data = await hostApi.saveSettings(payload);
            if (data?.settings) {
                settings.value = data.settings;
            }
            return data;
        } finally {
            savingSettings.value = false;
        }
    }

    return {
        instances,
        versions,
        latestVersion,
        versionsError,
        auditLogs,
        supervisorConnected,
        loadingInstances,
        loadingVersions,
        loadingAudit,
        upgradingAll,
        dockerStatus,
        checkingDocker,
        updatingDocker,
        settings,
        loadingSettings,
        savingSettings,
        busySlugs,
        busyVersions,
        error,
        runningCount,
        latestTrackedCount,
        outdatedLatestCount,
        fetchInstances,
        fetchVersions,
        createInstance,
        runInstanceAction,
        updateInstance,
        updateInstanceSuperuser,
        backupInstance,
        deleteInstance,
        downloadVersion,
        deleteVersion,
        upgradeAllLatest,
        fetchAuditLogs,
        checkDockerRelease,
        updateDockerImage,
        fetchSettings,
        saveSettings,
    };
});
