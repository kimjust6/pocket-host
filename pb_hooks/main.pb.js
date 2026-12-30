/// <reference path="../pb_data/types.d.ts" />

// Security headers and static asset cache headers
routerUse((e) => {
    try {
        const header = e.response.header();
        header.set("X-Content-Type-Options", "nosniff");
        header.set("X-Frame-Options", "SAMEORIGIN");
        header.set("Referrer-Policy", "strict-origin-when-cross-origin");

        const path = String(e?.request?.url?.path || e?.request?.url || "");
        if (path.startsWith("/assets/")) {
            header.set("Cache-Control", "public, max-age=31536000, immutable");
        } else if (path.startsWith("/api/")) {
            header.set("Cache-Control", "no-store");
        }
    } catch (_) {}
    return e.next();
});

// Public setup status check (does not expose instance data)
routerAdd("GET", "/api/host/setup/status", (e) => {
    const { hasAnySuperuser } = require(`${__hooks}/pages/utils/pocket.js`);
    const { getRoutingMeta } = require(`${__hooks}/pages/utils/http.js`);
    const { baseDomain, routingMode } = getRoutingMeta();
    return e.json(200, {
        needsSetup: !hasAnySuperuser(),
        routingMode,
        baseDomain,
    });
});

// One-time initial superuser creation (disabled permanently once any superuser exists)
routerAdd("POST", "/api/host/setup", (e) => {
    const { hasAnySuperuser, createInitialSuperuser, recordAuditLog } = require(`${__hooks}/pages/utils/pocket.js`);
    const { readJsonBody } = require(`${__hooks}/pages/utils/http.js`);

    if (hasAnySuperuser()) {
        return e.json(403, { error: "Setup is already complete." });
    }

    const body = readJsonBody(e);
    const email = String(body.email || "").trim();
    const password = String(body.password || "");

    if (!email || !email.includes("@")) {
        return e.json(400, { error: "A valid email address is required." });
    }
    if (password.length < 10) {
        return e.json(400, { error: "Password must be at least 10 characters." });
    }

    try {
        createInitialSuperuser(email, password);
        recordAuditLog("setup.superuser", "", `Initial superuser created (${email})`, email);
        return e.json(201, { ok: true, email });
    } catch (err) {
        $app.logger().error("Initial setup failed", "error", err);
        return e.json(400, { error: err?.message || "Failed to create superuser." });
    }
});

// Internal bootstrap endpoint used by the Supervisor on startup
routerAdd("GET", "/api/host/internal/bootstrap", (e) => {
    const { isSupervisorAuthorized } = require(`${__hooks}/pages/utils/http.js`);
    if (!isSupervisorAuthorized(e)) {
        return e.json(401, { error: "Unauthorized: invalid supervisor token." });
    }
    const { listInstanceRecords } = require(`${__hooks}/pages/utils/pocket.js`);
    return e.json(200, { instances: listInstanceRecords() });
});

// Internal status/version sync callback from the Supervisor
routerAdd("POST", "/api/host/internal/instances/{slug}/sync", (e) => {
    const { isSupervisorAuthorized, readJsonBody } = require(`${__hooks}/pages/utils/http.js`);
    if (!isSupervisorAuthorized(e)) {
        return e.json(401, { error: "Unauthorized: invalid supervisor token." });
    }

    const { findInstanceBySlug, updateInstanceRecord, recordAuditLog } = require(`${__hooks}/pages/utils/pocket.js`);
    const slug = e.request.pathValue("slug");
    const record = findInstanceBySlug(slug);
    if (!record) {
        return e.json(404, { error: "Instance not found." });
    }

    const body = readJsonBody(e);
    const patch = {};
    if (typeof body.status === "string") patch.status = body.status;
    if (typeof body.resolvedVersion === "string") patch.resolvedVersion = body.resolvedVersion;
    if (typeof body.lastError === "string") patch.lastError = body.lastError;
    if (typeof body.lastStartedAt === "string") patch.lastStartedAt = body.lastStartedAt;
    if (typeof body.lastUpgradedAt === "string") patch.lastUpgradedAt = body.lastUpgradedAt;

    updateInstanceRecord(record, patch);
    if (body.auditAction) {
        recordAuditLog(body.auditAction, slug, body.auditDetails || "", "supervisor");
    }
    return e.json(200, { ok: true });
});

// List all instances merged with live Supervisor runtime state
routerAdd("GET", "/api/host/instances", (e) => {
    const { isSuperuserRequest, getRoutingMeta } = require(`${__hooks}/pages/utils/http.js`);
    if (!isSuperuserRequest(e)) {
        return e.json(401, { error: "Unauthorized: superuser authentication required." });
    }

    const { listInstanceRecords } = require(`${__hooks}/pages/utils/pocket.js`);
    const { mergeRuntimeState } = require(`${__hooks}/pages/utils/instances.js`);
    const { callSupervisor } = require(`${__hooks}/pages/utils/supervisorClient.js`);

    const records = listInstanceRecords();
    const supRes = callSupervisor("GET", "/internal/instances", null, 10);
    const runtimeMap = supRes.ok && supRes.data?.instances ? supRes.data.instances : {};
    const routing = getRoutingMeta();

    const instances = records.map((rec) => mergeRuntimeState(rec, runtimeMap[rec.slug] || null, routing));
    return e.json(200, {
        instances,
        supervisorConnected: supRes.ok,
        routing,
    });
});

// Create a new PocketBase instance
routerAdd("POST", "/api/host/instances", (e) => {
    const { isSuperuserRequest, readJsonBody, getRoutingMeta, getActorEmail, readEnv } = require(`${__hooks}/pages/utils/http.js`);
    if (!isSuperuserRequest(e)) {
        return e.json(401, { error: "Unauthorized: superuser authentication required." });
    }

    const {
        findInstanceBySlug,
        getNextAvailablePort,
        getNpmSettings,
        createInstanceRecord,
        updateInstanceRecord,
        deleteInstanceRecord,
        recordAuditLog,
    } = require(`${__hooks}/pages/utils/pocket.js`);
    const {
        slugifyName,
        validateSlug,
        validateVersionSelection,
        validateEnvVars,
        serializeInstanceRecord,
        mergeRuntimeState,
    } = require(`${__hooks}/pages/utils/instances.js`);
    const { callSupervisor } = require(`${__hooks}/pages/utils/supervisorClient.js`);

    const body = readJsonBody(e);
    const name = String(body.name || "").trim();
    const rawSlug = body.slug ? String(body.slug) : slugifyName(name);
    const slugCheck = validateSlug(rawSlug);
    if (!slugCheck.valid) {
        return e.json(400, { error: slugCheck.error });
    }
    if (!name) {
        return e.json(400, { error: "Instance name is required." });
    }
    if (findInstanceBySlug(slugCheck.slug)) {
        return e.json(409, { error: `An instance with slug "${slugCheck.slug}" already exists.` });
    }

    const versionCheck = validateVersionSelection(body.versionMode || "latest", body.pinnedVersion || "");
    if (!versionCheck.valid) {
        return e.json(400, { error: versionCheck.error });
    }

    const envCheck = validateEnvVars(body.envVars);
    if (!envCheck.valid) {
        return e.json(400, { error: envCheck.error });
    }

    const superuserEmail = String(body.superuserEmail || "").trim();
    const superuserPassword = String(body.superuserPassword || "");
    if ((superuserEmail || superuserPassword) && (!superuserEmail.includes("@") || superuserPassword.length < 10)) {
        return e.json(400, {
            error: "If creating an initial instance superuser, provide a valid email and >=10 char password.",
        });
    }

    let port;
    try {
        port = getNextAvailablePort();
    } catch (err) {
        return e.json(503, { error: err.message });
    }

    const autostart = body.autostart !== false;
    const startNow = body.startNow !== false;

    let record;
    try {
        record = createInstanceRecord({
            name,
            slug: slugCheck.slug,
            port,
            versionMode: versionCheck.versionMode,
            pinnedVersion: versionCheck.pinnedVersion,
            resolvedVersion: versionCheck.pinnedVersion,
            autostart,
            envVars: envCheck.envVars,
            status: startNow ? "starting" : "stopped",
        });
    } catch (err) {
        return e.json(400, { error: err?.message || "Failed to persist instance record." });
    }

    const supRes = callSupervisor(
        "POST",
        "/internal/instances",
        {
            slug: slugCheck.slug,
            port,
            versionMode: versionCheck.versionMode,
            pinnedVersion: versionCheck.pinnedVersion,
            autostart,
            startNow,
            envVars: envCheck.envVars,
            superuserEmail,
            superuserPassword,
        },
        120
    );

    if (!supRes.ok) {
        try {
            deleteInstanceRecord(record);
        } catch (_) {}
        return e.json(supRes.status || 502, {
            error: supRes.data?.error || "Supervisor failed to provision instance.",
        });
    }

    const runtime = supRes.data?.instance || {};
    updateInstanceRecord(record, {
        status: runtime.status || (startNow ? "running" : "stopped"),
        resolvedVersion: runtime.resolvedVersion || versionCheck.pinnedVersion,
        lastStartedAt: runtime.startedAt || "",
    });

    const routing = getRoutingMeta();
    const cleanBaseDomain = String(routing.baseDomain || "")
        .trim()
        .toLowerCase()
        .replace(/^\.+|\.+$/g, "");
    const npmCfg = getNpmSettings();

    if (npmCfg.url && npmCfg.identity && npmCfg.secret && cleanBaseDomain) {
        const forwardHost = npmCfg.forwardHost || readEnv("PUBLIC_HOST") || "pocket-host";
        const isContainerHost = String(forwardHost).trim().toLowerCase() === "pocket-host";
        const forwardPort =
            routing.routingMode === "subdomain"
                ? Number(
                      readEnv("NPM_FORWARD_PORT") ||
                          (isContainerHost ? readEnv("PORT", "8080") : readEnv("HOST_PORT", "8090"))
                  ) || (isContainerHost ? 8080 : 8090)
                : port;
        const npmRes = callSupervisor(
            "POST",
            "/internal/npm/proxy-hosts/ensure",
            {
                npmConfig: npmCfg,
                instance: {
                    slug: slugCheck.slug,
                    baseDomain: cleanBaseDomain,
                    forwardHost,
                    forwardPort,
                },
            },
            20
        );
        if (npmRes.ok && npmRes.data?.proxyHost?.id) {
            const proxyHost = npmRes.data.proxyHost;
            const domainName =
                (Array.isArray(proxyHost.domain_names) && proxyHost.domain_names[0]) ||
                `${slugCheck.slug}.${cleanBaseDomain}`;
            updateInstanceRecord(record, {
                npmProxyHostId: Number(proxyHost.id),
                npmDomain: domainName,
            });
            if (npmRes.data?.created) {
                recordAuditLog(
                    "npm.proxy.create",
                    slugCheck.slug,
                    `Auto-created NPM proxy host #${proxyHost.id} (${domainName})`,
                    getActorEmail(e)
                );
            }
        } else {
            const errMsg = npmRes.data?.error || "Failed to auto-create NPM proxy host.";
            console.warn(`[pockethost] ${errMsg} (slug=${slugCheck.slug})`);
            recordAuditLog("npm.proxy.error", slugCheck.slug, errMsg, getActorEmail(e));
        }
    }

    recordAuditLog(
        "instance.create",
        slugCheck.slug,
        `Created instance (${versionCheck.versionMode}${versionCheck.pinnedVersion ? `:${versionCheck.pinnedVersion}` : ""}) on port ${port}`,
        getActorEmail(e)
    );

    return e.json(201, {
        instance: mergeRuntimeState(serializeInstanceRecord(record), runtime, routing),
    });
});

// Update instance settings (name, versionMode, pinnedVersion, autostart)
routerAdd("PATCH", "/api/host/instances/{slug}", (e) => {
    const { isSuperuserRequest, readJsonBody, getRoutingMeta, getActorEmail, readEnv } = require(`${__hooks}/pages/utils/http.js`);
    if (!isSuperuserRequest(e)) {
        return e.json(401, { error: "Unauthorized: superuser authentication required." });
    }

    const { findInstanceBySlug, updateInstanceRecord, recordAuditLog } = require(`${__hooks}/pages/utils/pocket.js`);
    const {
        validateVersionSelection,
        validateEnvVars,
        parseEnvVarsField,
        serializeInstanceRecord,
        mergeRuntimeState,
    } = require(`${__hooks}/pages/utils/instances.js`);
    const { callSupervisor } = require(`${__hooks}/pages/utils/supervisorClient.js`);

    const slug = e.request.pathValue("slug");
    const record = findInstanceBySlug(slug);
    if (!record) {
        return e.json(404, { error: "Instance not found." });
    }

    const body = readJsonBody(e);
    const nextMode = body.versionMode !== undefined ? body.versionMode : record.getString("versionMode");
    const nextPinned =
        body.pinnedVersion !== undefined ? body.pinnedVersion : record.getString("pinnedVersion");
    const versionCheck = validateVersionSelection(nextMode, nextPinned);
    if (!versionCheck.valid) {
        return e.json(400, { error: versionCheck.error });
    }

    const patch = {
        versionMode: versionCheck.versionMode,
        pinnedVersion: versionCheck.pinnedVersion,
    };
    if (typeof body.name === "string" && body.name.trim()) {
        patch.name = body.name.trim().slice(0, 80);
    }
    if (typeof body.autostart === "boolean") {
        patch.autostart = body.autostart;
    }

    let nextEnvVars = parseEnvVarsField(record.get("envVars"));
    let envChanged = false;
    if (body.envVars !== undefined) {
        const envCheck = validateEnvVars(body.envVars);
        if (!envCheck.valid) {
            return e.json(400, { error: envCheck.error });
        }
        envChanged = JSON.stringify(nextEnvVars) !== JSON.stringify(envCheck.envVars);
        nextEnvVars = envCheck.envVars;
        patch.envVars = nextEnvVars;
    }

    const supRes = callSupervisor(
        "PATCH",
        `/internal/instances/${encodeURIComponent(slug)}`,
        {
            versionMode: patch.versionMode,
            pinnedVersion: patch.pinnedVersion,
            autostart: patch.autostart ?? record.getBool("autostart"),
            envVars: nextEnvVars,
            envChanged,
            applyImmediately: body.applyImmediately !== false,
        },
        120
    );

    if (!supRes.ok) {
        return e.json(supRes.status || 502, {
            error: supRes.data?.error || "Supervisor failed to update instance.",
        });
    }

    const runtime = supRes.data?.instance || {};
    if (runtime.resolvedVersion) patch.resolvedVersion = runtime.resolvedVersion;
    if (runtime.status) patch.status = runtime.status;
    if (supRes.data?.upgraded) patch.lastUpgradedAt = new Date().toISOString();

    updateInstanceRecord(record, patch);
    recordAuditLog(
        "instance.update",
        slug,
        `Updated versionMode=${patch.versionMode} pinned=${patch.pinnedVersion || "-"}`,
        getActorEmail(e)
    );

    return e.json(200, {
        instance: mergeRuntimeState(serializeInstanceRecord(record), runtime, getRoutingMeta()),
    });
});

// Lifecycle actions: start, stop, restart
routerAdd("POST", "/api/host/instances/{slug}/{action}", (e) => {
    const { isSuperuserRequest, getRoutingMeta, getActorEmail } = require(`${__hooks}/pages/utils/http.js`);
    if (!isSuperuserRequest(e)) {
        return e.json(401, { error: "Unauthorized: superuser authentication required." });
    }

    const action = e.request.pathValue("action");
    if (action !== "start" && action !== "stop" && action !== "restart") {
        if (action === "backup") {
            const { findInstanceBySlug, recordAuditLog } = require(`${__hooks}/pages/utils/pocket.js`);
            const { callSupervisor } = require(`${__hooks}/pages/utils/supervisorClient.js`);
            const slug = e.request.pathValue("slug");
            if (!findInstanceBySlug(slug)) {
                return e.json(404, { error: "Instance not found." });
            }
            const supRes = callSupervisor("POST", `/internal/instances/${encodeURIComponent(slug)}/backup`, {}, 120);
            if (!supRes.ok) {
                return e.json(supRes.status || 502, { error: supRes.data?.error || "Backup failed." });
            }
            recordAuditLog("instance.backup", slug, `Created backup ${supRes.data?.backupFile || ""}`, getActorEmail(e));
            return e.json(200, supRes.data || { ok: true });
        }
        return e.json(404, { error: "Unknown instance action." });
    }

    const { findInstanceBySlug, updateInstanceRecord, recordAuditLog } = require(`${__hooks}/pages/utils/pocket.js`);
    const { parseEnvVarsField, serializeInstanceRecord, mergeRuntimeState } = require(`${__hooks}/pages/utils/instances.js`);
    const { callSupervisor } = require(`${__hooks}/pages/utils/supervisorClient.js`);

    const slug = e.request.pathValue("slug");
    const record = findInstanceBySlug(slug);
    if (!record) {
        return e.json(404, { error: "Instance not found." });
    }

    const supRes = callSupervisor(
        "POST",
        `/internal/instances/${encodeURIComponent(slug)}/${action}`,
        {
            port: record.getInt("port"),
            versionMode: record.getString("versionMode"),
            pinnedVersion: record.getString("pinnedVersion"),
            autostart: record.getBool("autostart"),
            envVars: parseEnvVarsField(record.get("envVars")),
        },
        120
    );

    if (!supRes.ok) {
        updateInstanceRecord(record, {
            status: "error",
            lastError: supRes.data?.error || `Failed to ${action} instance.`,
        });
        return e.json(supRes.status || 502, {
            error: supRes.data?.error || `Failed to ${action} instance.`,
        });
    }

    const runtime = supRes.data?.instance || {};
    updateInstanceRecord(record, {
        status: runtime.status || (action === "stop" ? "stopped" : "running"),
        resolvedVersion: runtime.resolvedVersion || record.getString("resolvedVersion"),
        lastError: "",
        ...(runtime.startedAt ? { lastStartedAt: runtime.startedAt } : {}),
    });
    recordAuditLog(`instance.${action}`, slug, `Action ${action} completed`, getActorEmail(e));

    return e.json(200, {
        instance: mergeRuntimeState(serializeInstanceRecord(record), runtime, getRoutingMeta()),
    });
});

// Fetch buffered instance logs (used when connecting directly to CONTROL_PORT instead of supervisor SSE proxy)
routerAdd("GET", "/api/host/instances/{slug}/logs", (e) => {
    const { isSuperuserRequest } = require(`${__hooks}/pages/utils/http.js`);
    if (!isSuperuserRequest(e)) {
        return e.json(401, { error: "Unauthorized: superuser authentication required." });
    }

    const { findInstanceBySlug } = require(`${__hooks}/pages/utils/pocket.js`);
    const { callSupervisor } = require(`${__hooks}/pages/utils/supervisorClient.js`);

    const slug = e.request.pathValue("slug");
    const record = findInstanceBySlug(slug);
    if (!record) {
        return e.json(404, { error: "Instance not found." });
    }

    const supRes = callSupervisor("GET", `/internal/instances/${encodeURIComponent(slug)}/logs`, null, 10);
    if (!supRes.ok) {
        return e.json(supRes.status || 502, { error: supRes.data?.error || "Failed to fetch instance logs." });
    }

    return e.json(200, {
        slug,
        logs: Array.isArray(supRes.data?.logs) ? supRes.data.logs : [],
    });
});

// Delete an instance (and optionally remove its subfolder directory + linked NPM proxy host)
routerAdd("DELETE", "/api/host/instances/{slug}", (e) => {
    const { isSuperuserRequest, getActorEmail } = require(`${__hooks}/pages/utils/http.js`);
    if (!isSuperuserRequest(e)) {
        return e.json(401, { error: "Unauthorized: superuser authentication required." });
    }

    const {
        findInstanceBySlug,
        deleteInstanceRecord,
        getNpmSettings,
        recordAuditLog,
    } = require(`${__hooks}/pages/utils/pocket.js`);
    const { callSupervisor } = require(`${__hooks}/pages/utils/supervisorClient.js`);

    const slug = e.request.pathValue("slug");
    const record = findInstanceBySlug(slug);
    if (!record) {
        return e.json(404, { error: "Instance not found." });
    }

    const npmProxyHostId = Number(record.get("npmProxyHostId")) || 0;
    const instancePort = Number(record.get("port")) || 0;
    const npmDomain = String(record.get("npmDomain") || "").trim().toLowerCase();

    let deleteFiles = true;
    try {
        const q = e.requestInfo()?.query?.deleteFiles;
        if (q === "false" || q === "0") deleteFiles = false;
    } catch (_) {}

    let npmDeleted = false;
    let deletedProxyId = 0;
    const npmCfg = getNpmSettings();
    if (npmCfg.url && npmCfg.identity && npmCfg.secret) {
        let targetProxyId = npmProxyHostId;
        if (targetProxyId <= 0) {
            const listRes = callSupervisor("POST", "/internal/npm/proxy-hosts/list", { npmConfig: npmCfg }, 20);
            if (!listRes.ok) {
                return e.json(listRes.status || 502, {
                    error: listRes.data?.error || "Failed to check Nginx Proxy Manager. Instance was not deleted.",
                });
            }
            const hosts = Array.isArray(listRes.data?.proxyHosts) ? listRes.data.proxyHosts : [];
            const matched =
                hosts.find((h) => instancePort > 0 && Number(h.forward_port) === instancePort) ||
                (npmDomain
                    ? hosts.find(
                          (h) =>
                              Array.isArray(h.domain_names) &&
                              h.domain_names.some((d) => String(d).trim().toLowerCase() === npmDomain)
                      )
                    : null);
            if (matched?.id) {
                targetProxyId = Number(matched.id) || 0;
            }
        }

        if (targetProxyId > 0) {
            const delRes = callSupervisor(
                "POST",
                `/internal/npm/proxy-hosts/${targetProxyId}/delete`,
                { npmConfig: npmCfg },
                20
            );
            const delErr = String(delRes.data?.error || "");
            const alreadyMissing = delRes.status === 404 || /HTTP 404/i.test(delErr);
            if (!delRes.ok && !alreadyMissing) {
                return e.json(delRes.status || 502, {
                    error: delErr || "Failed to delete linked Nginx Proxy Manager host. Instance was not deleted.",
                });
            }
            npmDeleted = delRes.ok;
            deletedProxyId = delRes.ok ? targetProxyId : 0;
        }
    }

    const supRes = callSupervisor(
        "DELETE",
        `/internal/instances/${encodeURIComponent(slug)}?deleteFiles=${deleteFiles ? "true" : "false"}`,
        null,
        60
    );
    if (!supRes.ok) {
        return e.json(supRes.status || 502, { error: supRes.data?.error || "Failed to stop/remove instance." });
    }

    const actor = getActorEmail(e);
    deleteInstanceRecord(record);
    recordAuditLog(
        "instance.delete",
        slug,
        `Deleted instance (deleteFiles=${deleteFiles}${npmDeleted ? `, npmProxyHostId=${deletedProxyId} deleted` : ""})`,
        actor
    );
    return e.json(200, {
        ok: true,
        slug,
        deleteFiles,
        npmDeleted,
        npmProxyHostId: deletedProxyId,
    });
});

// Docker self-update status & webhook trigger
routerAdd("GET", "/api/host/self-update", (e) => {
    const { isSuperuserRequest } = require(`${__hooks}/pages/utils/http.js`);
    if (!isSuperuserRequest(e)) {
        return e.json(401, { error: "Unauthorized: superuser authentication required." });
    }
    const { callSupervisor } = require(`${__hooks}/pages/utils/supervisorClient.js`);
    let refresh = false;
    try {
        const q = e.requestInfo()?.query?.refresh;
        if (q === "1" || q === "true") refresh = true;
    } catch (_) {}
    const supRes = callSupervisor("GET", `/internal/self-update?refresh=${refresh ? "1" : "0"}`, null, 20);
    if (!supRes.ok) {
        return e.json(supRes.status || 502, { error: supRes.data?.error || "Failed to check Docker version." });
    }
    return e.json(200, supRes.data);
});

routerAdd("POST", "/api/host/self-update/upgrade", (e) => {
    const { isSuperuserRequest, getActorEmail } = require(`${__hooks}/pages/utils/http.js`);
    if (!isSuperuserRequest(e)) {
        return e.json(401, { error: "Unauthorized: superuser authentication required." });
    }
    const { recordAuditLog } = require(`${__hooks}/pages/utils/pocket.js`);
    const { callSupervisor } = require(`${__hooks}/pages/utils/supervisorClient.js`);
    const supRes = callSupervisor("POST", "/internal/self-update/upgrade", {}, 30);
    if (!supRes.ok) {
        return e.json(supRes.status || 502, { error: supRes.data?.error || "Failed to trigger Docker upgrade." });
    }
    recordAuditLog("system.docker_upgrade", "", "Triggered PocketHost Docker image upgrade webhook", getActorEmail(e));
    return e.json(200, supRes.data);
});

// Version catalog & cache management
routerAdd("GET", "/api/host/versions", (e) => {
    const { isSuperuserRequest } = require(`${__hooks}/pages/utils/http.js`);
    if (!isSuperuserRequest(e)) {
        return e.json(401, { error: "Unauthorized: superuser authentication required." });
    }
    const { callSupervisor } = require(`${__hooks}/pages/utils/supervisorClient.js`);
    const supRes = callSupervisor("GET", "/internal/versions", null, 20);
    if (!supRes.ok) {
        return e.json(supRes.status || 502, { error: supRes.data?.error || "Failed to fetch versions." });
    }
    return e.json(200, supRes.data);
});

routerAdd("POST", "/api/host/versions/refresh", (e) => {
    const { isSuperuserRequest } = require(`${__hooks}/pages/utils/http.js`);
    if (!isSuperuserRequest(e)) {
        return e.json(401, { error: "Unauthorized: superuser authentication required." });
    }
    const { callSupervisor } = require(`${__hooks}/pages/utils/supervisorClient.js`);
    const supRes = callSupervisor("POST", "/internal/versions/refresh", {}, 30);
    if (!supRes.ok) {
        return e.json(supRes.status || 502, { error: supRes.data?.error || "Failed to refresh releases." });
    }
    return e.json(200, supRes.data);
});

routerAdd("POST", "/api/host/versions/download", (e) => {
    const { isSuperuserRequest, readJsonBody, getActorEmail } = require(`${__hooks}/pages/utils/http.js`);
    if (!isSuperuserRequest(e)) {
        return e.json(401, { error: "Unauthorized: superuser authentication required." });
    }
    const { validateSemver } = require(`${__hooks}/pages/utils/instances.js`);
    const { recordAuditLog } = require(`${__hooks}/pages/utils/pocket.js`);
    const { callSupervisor } = require(`${__hooks}/pages/utils/supervisorClient.js`);

    const body = readJsonBody(e);
    const verCheck = validateSemver(body.version);
    if (!verCheck.valid) {
        return e.json(400, { error: verCheck.error });
    }

    const supRes = callSupervisor("POST", "/internal/versions/download", { version: verCheck.version }, 120);
    if (!supRes.ok) {
        return e.json(supRes.status || 502, { error: supRes.data?.error || "Failed to download version." });
    }
    recordAuditLog("version.download", "", `Downloaded PocketBase v${verCheck.version}`, getActorEmail(e));
    return e.json(200, supRes.data);
});

routerAdd("DELETE", "/api/host/versions/{version}", (e) => {
    const { isSuperuserRequest, getActorEmail } = require(`${__hooks}/pages/utils/http.js`);
    if (!isSuperuserRequest(e)) {
        return e.json(401, { error: "Unauthorized: superuser authentication required." });
    }
    const { validateSemver } = require(`${__hooks}/pages/utils/instances.js`);
    const { listInstanceRecords, recordAuditLog } = require(`${__hooks}/pages/utils/pocket.js`);
    const { callSupervisor } = require(`${__hooks}/pages/utils/supervisorClient.js`);

    const verCheck = validateSemver(e.request.pathValue("version"));
    if (!verCheck.valid) {
        return e.json(400, { error: verCheck.error });
    }

    const inUse = listInstanceRecords().some(
        (inst) => inst.resolvedVersion === verCheck.version || inst.pinnedVersion === verCheck.version
    );
    if (inUse) {
        return e.json(409, { error: `Version ${verCheck.version} is currently referenced by an instance.` });
    }

    const supRes = callSupervisor("DELETE", `/internal/versions/${encodeURIComponent(verCheck.version)}`, null, 30);
    if (!supRes.ok) {
        return e.json(supRes.status || 502, { error: supRes.data?.error || "Failed to delete cached version." });
    }
    recordAuditLog("version.delete", "", `Removed cached PocketBase v${verCheck.version}`, getActorEmail(e));
    return e.json(200, supRes.data || { ok: true });
});

// Rolling upgrade for all instances configured with versionMode = "latest"
routerAdd("POST", "/api/host/versions/upgrade-latest", (e) => {
    const { isSuperuserRequest, getActorEmail } = require(`${__hooks}/pages/utils/http.js`);
    if (!isSuperuserRequest(e)) {
        return e.json(401, { error: "Unauthorized: superuser authentication required." });
    }
    const { listInstanceRecords, findInstanceBySlug, updateInstanceRecord, recordAuditLog } = require(`${__hooks}/pages/utils/pocket.js`);
    const { callSupervisor } = require(`${__hooks}/pages/utils/supervisorClient.js`);

    const latestInstances = listInstanceRecords().filter((i) => i.versionMode === "latest");
    const supRes = callSupervisor("POST", "/internal/versions/upgrade-latest", { instances: latestInstances }, 300);
    if (!supRes.ok) {
        return e.json(supRes.status || 502, { error: supRes.data?.error || "Rolling upgrade failed." });
    }

    const results = supRes.data?.results || [];
    for (const res of results) {
        const rec = findInstanceBySlug(res.slug);
        if (!rec) continue;
        updateInstanceRecord(rec, {
            status: res.status || rec.getString("status"),
            resolvedVersion: res.resolvedVersion || rec.getString("resolvedVersion"),
            lastError: res.error || "",
            ...(res.upgraded ? { lastUpgradedAt: new Date().toISOString() } : {}),
        });
    }

    recordAuditLog(
        "version.upgrade_latest",
        "",
        `Upgraded latest instances to v${supRes.data?.latestVersion || "unknown"}`,
        getActorEmail(e)
    );
    return e.json(200, supRes.data);
});

// Recent operator/supervisor audit logs
routerAdd("GET", "/api/host/audit", (e) => {
    const { isSuperuserRequest } = require(`${__hooks}/pages/utils/http.js`);
    if (!isSuperuserRequest(e)) {
        return e.json(401, { error: "Unauthorized: superuser authentication required." });
    }
    const { listAuditLogs } = require(`${__hooks}/pages/utils/pocket.js`);
    let limit = 50;
    try {
        const q = Number(e.requestInfo()?.query?.limit);
        if (q > 0) limit = q;
    } catch (_) {}
    return e.json(200, { items: listAuditLogs(limit) });
});

// Nginx Proxy Manager (NPM) integration endpoints
routerAdd("GET", "/api/host/npm/config", (e) => {
    const { isSuperuserRequest } = require(`${__hooks}/pages/utils/http.js`);
    if (!isSuperuserRequest(e)) {
        return e.json(401, { error: "Unauthorized: superuser authentication required." });
    }
    const { getNpmSettings } = require(`${__hooks}/pages/utils/pocket.js`);
    const cfg = getNpmSettings();
    return e.json(200, {
        url: cfg.url,
        identity: cfg.identity,
        hasSecret: Boolean(cfg.secret),
        forwardHost: cfg.forwardHost,
        configured: Boolean(cfg.url && cfg.identity && cfg.secret),
    });
});

routerAdd("PUT", "/api/host/npm/config", (e) => {
    const { isSuperuserRequest, readJsonBody, getActorEmail } = require(`${__hooks}/pages/utils/http.js`);
    if (!isSuperuserRequest(e)) {
        return e.json(401, { error: "Unauthorized: superuser authentication required." });
    }
    const { saveNpmSettings, recordAuditLog } = require(`${__hooks}/pages/utils/pocket.js`);
    const body = readJsonBody(e);
    const url = String(body.url || "").trim();
    if (url && !/^https?:\/\/.+/i.test(url)) {
        return e.json(400, { error: "NPM URL must start with http:// or https://." });
    }

    const saved = saveNpmSettings(body);
    recordAuditLog("npm.config", "", `Updated NPM settings (${saved.url || "cleared"})`, getActorEmail(e));
    return e.json(200, {
        url: saved.url,
        identity: saved.identity,
        hasSecret: Boolean(saved.secret),
        forwardHost: saved.forwardHost,
        configured: Boolean(saved.url && saved.identity && saved.secret),
    });
});

routerAdd("POST", "/api/host/npm/test", (e) => {
    const { isSuperuserRequest, readJsonBody } = require(`${__hooks}/pages/utils/http.js`);
    if (!isSuperuserRequest(e)) {
        return e.json(401, { error: "Unauthorized: superuser authentication required." });
    }
    const { getNpmSettings } = require(`${__hooks}/pages/utils/pocket.js`);
    const { callSupervisor } = require(`${__hooks}/pages/utils/supervisorClient.js`);
    const saved = getNpmSettings();
    const body = readJsonBody(e);

    const cfg = {
        url: String(body.url || saved.url || "").trim().replace(/\/+$/, ""),
        identity: String(body.identity || saved.identity || "").trim(),
        secret: typeof body.secret === "string" && body.secret.length > 0 ? body.secret : saved.secret,
    };
    if (!cfg.url || !cfg.identity || !cfg.secret) {
        return e.json(400, { error: "NPM URL, identity, and password/secret are required." });
    }

    const supRes = callSupervisor("POST", "/internal/npm/test", { npmConfig: cfg }, 20);
    if (!supRes.ok) {
        return e.json(supRes.status || 502, { error: supRes.data?.error || "Failed to connect to Nginx Proxy Manager." });
    }
    return e.json(200, supRes.data);
});

routerAdd("GET", "/api/host/npm/proxy-hosts", (e) => {
    const { isSuperuserRequest } = require(`${__hooks}/pages/utils/http.js`);
    if (!isSuperuserRequest(e)) {
        return e.json(401, { error: "Unauthorized: superuser authentication required." });
    }
    const { getNpmSettings } = require(`${__hooks}/pages/utils/pocket.js`);
    const { callSupervisor } = require(`${__hooks}/pages/utils/supervisorClient.js`);
    const cfg = getNpmSettings();
    if (!cfg.url || !cfg.identity || !cfg.secret) {
        return e.json(400, { error: "Nginx Proxy Manager is not configured yet." });
    }

    const supRes = callSupervisor("POST", "/internal/npm/proxy-hosts/list", { npmConfig: cfg }, 20);
    if (!supRes.ok) {
        return e.json(supRes.status || 502, { error: supRes.data?.error || "Failed to list NPM proxy hosts." });
    }
    return e.json(200, supRes.data);
});

routerAdd("POST", "/api/host/npm/proxy-hosts", (e) => {
    const { isSuperuserRequest, readJsonBody, getActorEmail } = require(`${__hooks}/pages/utils/http.js`);
    if (!isSuperuserRequest(e)) {
        return e.json(401, { error: "Unauthorized: superuser authentication required." });
    }
    const { getNpmSettings, findInstanceBySlug, updateInstanceRecord, recordAuditLog } = require(`${__hooks}/pages/utils/pocket.js`);
    const { callSupervisor } = require(`${__hooks}/pages/utils/supervisorClient.js`);
    const cfg = getNpmSettings();
    if (!cfg.url || !cfg.identity || !cfg.secret) {
        return e.json(400, { error: "Nginx Proxy Manager is not configured yet." });
    }

    const body = readJsonBody(e);
    const supRes = callSupervisor(
        "POST",
        "/internal/npm/proxy-hosts",
        { npmConfig: cfg, proxyHost: body.proxyHost || body },
        20
    );
    if (!supRes.ok) {
        return e.json(supRes.status || 502, { error: supRes.data?.error || "Failed to create NPM proxy host." });
    }

    const created = supRes.data?.proxyHost || supRes.data;
    const slug = String(body.instanceSlug || "").trim();
    if (slug && created?.id) {
        const rec = findInstanceBySlug(slug);
        if (rec) {
            updateInstanceRecord(rec, {
                npmProxyHostId: Number(created.id),
                npmDomain: Array.isArray(created.domain_names) ? created.domain_names[0] || "" : "",
            });
        }
    }

    recordAuditLog(
        "npm.proxy.create",
        slug,
        `Created NPM proxy host #${created?.id || "?"} (${(created?.domain_names || []).join(", ")})`,
        getActorEmail(e)
    );
    return e.json(201, { proxyHost: created });
});

routerAdd("PUT", "/api/host/npm/proxy-hosts/{id}", (e) => {
    const { isSuperuserRequest, readJsonBody, getActorEmail } = require(`${__hooks}/pages/utils/http.js`);
    if (!isSuperuserRequest(e)) {
        return e.json(401, { error: "Unauthorized: superuser authentication required." });
    }
    const { getNpmSettings, findInstanceBySlug, updateInstanceRecord, recordAuditLog } = require(`${__hooks}/pages/utils/pocket.js`);
    const { callSupervisor } = require(`${__hooks}/pages/utils/supervisorClient.js`);
    const cfg = getNpmSettings();
    if (!cfg.url || !cfg.identity || !cfg.secret) {
        return e.json(400, { error: "Nginx Proxy Manager is not configured yet." });
    }

    const id = Number(e.request.pathValue("id"));
    if (!Number.isInteger(id) || id <= 0) {
        return e.json(400, { error: "Invalid proxy host ID." });
    }

    const body = readJsonBody(e);
    const supRes = callSupervisor(
        "PUT",
        `/internal/npm/proxy-hosts/${id}`,
        { npmConfig: cfg, proxyHost: body.proxyHost || body },
        20
    );
    if (!supRes.ok) {
        return e.json(supRes.status || 502, { error: supRes.data?.error || "Failed to update NPM proxy host." });
    }

    const updated = supRes.data?.proxyHost || supRes.data;
    const slug = String(body.instanceSlug || "").trim();
    if (slug && updated?.id) {
        const rec = findInstanceBySlug(slug);
        if (rec) {
            updateInstanceRecord(rec, {
                npmProxyHostId: Number(updated.id),
                npmDomain: Array.isArray(updated.domain_names) ? updated.domain_names[0] || "" : "",
            });
        }
    }

    recordAuditLog(
        "npm.proxy.update",
        slug,
        `Updated NPM proxy host #${id} (${(updated?.domain_names || []).join(", ")})`,
        getActorEmail(e)
    );
    return e.json(200, { proxyHost: updated });
});

routerAdd("DELETE", "/api/host/npm/proxy-hosts/{id}", (e) => {
    const { isSuperuserRequest, getActorEmail } = require(`${__hooks}/pages/utils/http.js`);
    if (!isSuperuserRequest(e)) {
        return e.json(401, { error: "Unauthorized: superuser authentication required." });
    }
    const { getNpmSettings, listInstanceRecords, findInstanceBySlug, updateInstanceRecord, recordAuditLog } = require(`${__hooks}/pages/utils/pocket.js`);
    const { callSupervisor } = require(`${__hooks}/pages/utils/supervisorClient.js`);
    const cfg = getNpmSettings();
    if (!cfg.url || !cfg.identity || !cfg.secret) {
        return e.json(400, { error: "Nginx Proxy Manager is not configured yet." });
    }

    const id = Number(e.request.pathValue("id"));
    if (!Number.isInteger(id) || id <= 0) {
        return e.json(400, { error: "Invalid proxy host ID." });
    }

    const supRes = callSupervisor("POST", `/internal/npm/proxy-hosts/${id}/delete`, { npmConfig: cfg }, 20);
    if (!supRes.ok) {
        return e.json(supRes.status || 502, { error: supRes.data?.error || "Failed to delete NPM proxy host." });
    }

    for (const inst of listInstanceRecords()) {
        if (inst.npmProxyHostId === id) {
            const rec = findInstanceBySlug(inst.slug);
            if (rec) {
                updateInstanceRecord(rec, { npmProxyHostId: 0, npmDomain: "" });
            }
        }
    }

    recordAuditLog("npm.proxy.delete", "", `Deleted NPM proxy host #${id}`, getActorEmail(e));
    return e.json(200, { ok: true, id });
});
