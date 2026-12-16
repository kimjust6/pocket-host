const AUTH_STORAGE_KEY = 'pockethost_superuser_auth';

export function readJsonScript(id, fallback = null) {
    if (typeof document === 'undefined') return fallback;
    const el = document.getElementById(id);
    if (!el || !el.textContent) return fallback;
    try {
        return JSON.parse(el.textContent);
    } catch (_) {
        return fallback;
    }
}

export function loadStoredAuth() {
    if (typeof localStorage === 'undefined') return { token: '', record: null };
    try {
        const raw = localStorage.getItem(AUTH_STORAGE_KEY);
        if (!raw) return { token: '', record: null };
        const parsed = JSON.parse(raw);
        return {
            token: typeof parsed?.token === 'string' ? parsed.token : '',
            record: parsed?.record || null,
        };
    } catch (_) {
        return { token: '', record: null };
    }
}

export function saveStoredAuth(token, record) {
    if (typeof localStorage === 'undefined') return;
    if (!token) {
        localStorage.removeItem(AUTH_STORAGE_KEY);
        return;
    }
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({ token, record }));
}

async function apiRequest(url, options = {}) {
    const auth = loadStoredAuth();
    const headers = {
        Accept: 'application/json',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(auth.token ? { Authorization: `Bearer ${auth.token}` } : {}),
        ...(options.headers || {}),
    };

    const res = await fetch(url, {
        ...options,
        headers,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
        const message = data?.error || data?.message || `Request failed (HTTP ${res.status})`;
        const err = new Error(message);
        err.status = res.status;
        err.data = data;
        throw err;
    }
    return data;
}

export const hostApi = {
    getSetupStatus() {
        return apiRequest('/api/host/setup/status');
    },
    completeSetup(email, password) {
        return apiRequest('/api/host/setup', {
            method: 'POST',
            body: JSON.stringify({ email, password }),
        });
    },
    async login(identity, password) {
        const data = await apiRequest('/api/collections/_superusers/auth-with-password', {
            method: 'POST',
            body: JSON.stringify({ identity, password }),
        });
        saveStoredAuth(data.token, data.record);
        return data;
    },
    async refreshAuth() {
        const data = await apiRequest('/api/collections/_superusers/auth-refresh', {
            method: 'POST',
        });
        saveStoredAuth(data.token, data.record);
        return data;
    },
    logout() {
        saveStoredAuth('', null);
    },
    listInstances() {
        return apiRequest('/api/host/instances');
    },
    createInstance(payload) {
        return apiRequest('/api/host/instances', {
            method: 'POST',
            body: JSON.stringify(payload),
        });
    },
    updateInstance(slug, payload) {
        return apiRequest(`/api/host/instances/${encodeURIComponent(slug)}`, {
            method: 'PATCH',
            body: JSON.stringify(payload),
        });
    },
    deleteInstance(slug, deleteFiles = true) {
        return apiRequest(
            `/api/host/instances/${encodeURIComponent(slug)}?deleteFiles=${deleteFiles ? 'true' : 'false'}`,
            { method: 'DELETE' }
        );
    },
    instanceAction(slug, action) {
        return apiRequest(`/api/host/instances/${encodeURIComponent(slug)}/${action}`, {
            method: 'POST',
            body: JSON.stringify({}),
        });
    },
    backupInstance(slug) {
        return apiRequest(`/api/host/instances/${encodeURIComponent(slug)}/backup`, {
            method: 'POST',
            body: JSON.stringify({}),
        });
    },
    listVersions(refresh = false) {
        if (refresh) {
            return apiRequest('/api/host/versions/refresh', {
                method: 'POST',
                body: JSON.stringify({}),
            });
        }
        return apiRequest('/api/host/versions');
    },
    downloadVersion(version) {
        return apiRequest('/api/host/versions/download', {
            method: 'POST',
            body: JSON.stringify({ version }),
        });
    },
    deleteVersion(version) {
        return apiRequest(`/api/host/versions/${encodeURIComponent(version)}`, {
            method: 'DELETE',
        });
    },
    upgradeLatestInstances() {
        return apiRequest('/api/host/versions/upgrade-latest', {
            method: 'POST',
            body: JSON.stringify({}),
        });
    },
    listAuditLogs(limit = 50) {
        return apiRequest(`/api/host/audit?limit=${encodeURIComponent(limit)}`);
    },
    getNpmConfig() {
        return apiRequest('/api/host/npm/config');
    },
    saveNpmConfig(payload) {
        return apiRequest('/api/host/npm/config', {
            method: 'PUT',
            body: JSON.stringify(payload),
        });
    },
    testNpmConnection(payload = {}) {
        return apiRequest('/api/host/npm/test', {
            method: 'POST',
            body: JSON.stringify(payload),
        });
    },
    listNpmProxyHosts() {
        return apiRequest('/api/host/npm/proxy-hosts');
    },
    createNpmProxyHost(payload) {
        return apiRequest('/api/host/npm/proxy-hosts', {
            method: 'POST',
            body: JSON.stringify(payload),
        });
    },
    updateNpmProxyHost(id, payload) {
        return apiRequest(`/api/host/npm/proxy-hosts/${Number(id)}`, {
            method: 'PUT',
            body: JSON.stringify(payload),
        });
    },
    deleteNpmProxyHost(id) {
        return apiRequest(`/api/host/npm/proxy-hosts/${Number(id)}`, {
            method: 'DELETE',
        });
    },
    openLogStream(slug, onEntry, onError) {
        const { token } = loadStoredAuth();
        const url = `/api/host/instances/${encodeURIComponent(slug)}/logs?token=${encodeURIComponent(token)}`;
        const es = new EventSource(url);
        es.onmessage = (evt) => {
            try {
                const parsed = JSON.parse(evt.data);
                onEntry(parsed);
            } catch (_) {}
        };
        es.onerror = (err) => {
            if (typeof onError === 'function') onError(err);
        };
        return () => es.close();
    },
};
