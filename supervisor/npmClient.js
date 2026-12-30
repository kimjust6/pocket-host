/**
 * Create a Nginx Proxy Manager (NPM) REST API client.
 * @param {{ fetch?: Function }} [deps]
 */
function createNpmClient(deps = {}) {
    const fetchImpl = deps.fetch || globalThis.fetch;
    const tokenCache = new Map();
    const inflightAuth = new Map();

    function normalizeBaseUrl(rawUrl) {
        const cleaned = String(rawUrl || "").trim().replace(/\/+$/, "");
        if (!/^https?:\/\/.+/i.test(cleaned)) {
            throw new Error("NPM URL must start with http:// or https://");
        }
        return cleaned;
    }

    function normalizeProxyHostPayload(input = {}) {
        const rawDomains = Array.isArray(input.domain_names)
            ? input.domain_names
            : String(input.domain_names || "")
                  .split(/[,\s]+/)
                  .filter(Boolean);
        const domain_names = rawDomains.map((d) => String(d).trim().toLowerCase()).filter(Boolean);
        if (domain_names.length === 0) {
            throw new Error("At least one domain name is required.");
        }

        const forward_scheme = input.forward_scheme === "https" ? "https" : "http";
        const forward_host = String(input.forward_host || "").trim();
        if (!forward_host) {
            throw new Error("Forward host (IP or hostname) is required.");
        }

        const forward_port = Number(input.forward_port);
        if (!Number.isInteger(forward_port) || forward_port < 1 || forward_port > 65535) {
            throw new Error("Forward port must be an integer between 1 and 65535.");
        }

        const allowWebsocketUpgrade =
            input.allow_websocket_upgrade !== undefined
                ? Boolean(input.allow_websocket_upgrade)
                : input.websockets_support !== false;

        return {
            domain_names,
            forward_scheme,
            forward_host,
            forward_port,
            access_list_id: Number(input.access_list_id) || 0,
            certificate_id: Number(input.certificate_id) || 0,
            ssl_forced: Boolean(input.ssl_forced),
            caching_enabled: Boolean(input.caching_enabled),
            block_exploits: input.block_exploits !== false,
            advanced_config: String(input.advanced_config || ""),
            http2_support: Boolean(input.http2_support),
            allow_websocket_upgrade: allowWebsocketUpgrade,
            locations: Array.isArray(input.locations) ? input.locations : [],
            meta: input.meta && typeof input.meta === "object" ? input.meta : { letsencrypt_agree: false, dns_challenge: false },
        };
    }

    async function authenticate(cfg, force = false) {
        const baseUrl = normalizeBaseUrl(cfg.url);
        const identity = String(cfg.identity || "").trim();
        const secret = String(cfg.secret || "");
        if (!identity || !secret) {
            throw new Error("NPM identity and password/secret are required.");
        }

        const cacheKey = `${baseUrl}|${identity}`;
        const cached = tokenCache.get(cacheKey);
        if (!force && cached && Date.now() < cached.expiresAt) {
            return { baseUrl, token: cached.token };
        }
        if (!force && inflightAuth.has(cacheKey)) {
            return inflightAuth.get(cacheKey);
        }

        const task = (async () => {
            const res = await fetchImpl(`${baseUrl}/api/tokens`, {
                method: "POST",
                headers: { "Content-Type": "application/json", Accept: "application/json" },
                body: JSON.stringify({ identity, secret }),
            });
            const data = await res.json().catch(() => null);
            if (!res.ok || !data?.token) {
                throw new Error(data?.error?.message || data?.message || `NPM auth failed (HTTP ${res.status})`);
            }

            tokenCache.set(cacheKey, {
                token: data.token,
                expiresAt: Date.now() + 12 * 60 * 60 * 1000,
            });
            return { baseUrl, token: data.token };
        })();

        inflightAuth.set(cacheKey, task);
        try {
            return await task;
        } finally {
            inflightAuth.delete(cacheKey);
        }
    }

    async function npmRequest(cfg, method, apiPath, body = null) {
        let { baseUrl, token } = await authenticate(cfg, false);
        const doFetch = (jwt) =>
            fetchImpl(`${baseUrl}${apiPath}`, {
                method,
                headers: {
                    Authorization: `Bearer ${jwt}`,
                    Accept: "application/json",
                    ...(body !== null ? { "Content-Type": "application/json" } : {}),
                },
                ...(body !== null ? { body: JSON.stringify(body) } : {}),
            });

        let res = await doFetch(token);
        if (res.status === 401) {
            ({ baseUrl, token } = await authenticate(cfg, true));
            res = await doFetch(token);
        }

        const data = await res.json().catch(() => null);
        if (!res.ok) {
            throw new Error(data?.error?.message || data?.message || `NPM API error (HTTP ${res.status})`);
        }
        return data;
    }

    async function testConnection(cfg) {
        const [proxyHosts, certificates] = await Promise.all([
            npmRequest(cfg, "GET", "/api/nginx/proxy-hosts"),
            npmRequest(cfg, "GET", "/api/nginx/certificates").catch(() => []),
        ]);
        return {
            ok: true,
            proxyHostCount: Array.isArray(proxyHosts) ? proxyHosts.length : 0,
            certificateCount: Array.isArray(certificates) ? certificates.length : 0,
        };
    }

    async function listProxyHosts(cfg) {
        const [proxyHosts, certificates] = await Promise.all([
            npmRequest(cfg, "GET", "/api/nginx/proxy-hosts"),
            npmRequest(cfg, "GET", "/api/nginx/certificates").catch(() => []),
        ]);
        return {
            proxyHosts: Array.isArray(proxyHosts) ? proxyHosts : [],
            certificates: Array.isArray(certificates) ? certificates : [],
        };
    }

    async function createProxyHost(cfg, rawPayload) {
        const payload = normalizeProxyHostPayload(rawPayload);
        const proxyHost = await npmRequest(cfg, "POST", "/api/nginx/proxy-hosts", payload);
        return { proxyHost };
    }

    async function updateProxyHost(cfg, id, rawPayload) {
        const payload = normalizeProxyHostPayload(rawPayload);
        const proxyHost = await npmRequest(cfg, "PUT", `/api/nginx/proxy-hosts/${Number(id)}`, payload);
        return { proxyHost };
    }

    async function deleteProxyHost(cfg, id) {
        await npmRequest(cfg, "DELETE", `/api/nginx/proxy-hosts/${Number(id)}`);
        return { ok: true, id: Number(id) };
    }

    function findMatchingCertificate(certificates, domainName, baseDomain) {
        const list = Array.isArray(certificates) ? certificates : [];
        const targetDomain = String(domainName || "").trim().toLowerCase();
        const wildcard = baseDomain ? `*.${String(baseDomain).trim().toLowerCase()}` : "";

        return (
            list.find((cert) => {
                const names = Array.isArray(cert?.domain_names)
                    ? cert.domain_names.map((d) => String(d).trim().toLowerCase())
                    : [];
                const niceName = String(cert?.nice_name || "").trim().toLowerCase();
                if (targetDomain && names.includes(targetDomain)) return true;
                if (wildcard && (names.includes(wildcard) || niceName.includes(wildcard))) return true;
                return false;
            }) || null
        );
    }

    async function ensureInstanceProxyHost(cfg, opts = {}) {
        const slug = String(opts.slug || "").trim().toLowerCase();
        const baseDomain = String(opts.baseDomain || "")
            .trim()
            .toLowerCase()
            .replace(/^\.+|\.+$/g, "");
        if (!slug || !baseDomain) {
            throw new Error("Instance slug and baseDomain are required.");
        }

        const domainName = `${slug}.${baseDomain}`;
        const forwardHost = String(opts.forwardHost || cfg.forwardHost || "pocket-host").trim();
        const forwardPort = Number(opts.forwardPort);
        if (!Number.isInteger(forwardPort) || forwardPort < 1 || forwardPort > 65535) {
            throw new Error("Forward port must be an integer between 1 and 65535.");
        }

        const { proxyHosts, certificates } = await listProxyHosts(cfg);
        const existing = proxyHosts.find(
            (host) =>
                Array.isArray(host?.domain_names) &&
                host.domain_names.some((d) => String(d).trim().toLowerCase() === domainName)
        );
        if (existing) {
            return { proxyHost: existing, created: false };
        }

        const cert = findMatchingCertificate(certificates, domainName, baseDomain);
        const certId = cert ? Number(cert.id) || 0 : 0;

        const { proxyHost } = await createProxyHost(cfg, {
            domain_names: [domainName],
            forward_scheme: "http",
            forward_host: forwardHost,
            forward_port: forwardPort,
            certificate_id: certId,
            ssl_forced: certId > 0,
            allow_websocket_upgrade: true,
            block_exploits: true,
        });

        return { proxyHost, created: true };
    }

    return {
        normalizeProxyHostPayload,
        testConnection,
        listProxyHosts,
        createProxyHost,
        updateProxyHost,
        deleteProxyHost,
        ensureInstanceProxyHost,
    };
}

module.exports = {
    createNpmClient,
};
