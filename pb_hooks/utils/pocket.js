const {
    POCKET_COLLECTION_INSTANCES,
    POCKET_COLLECTION_AUDIT_LOGS,
    POCKET_COLLECTION_NPM_SETTINGS,
    POCKET_COLLECTION_HOST_SETTINGS,
    DEFAULT_INSTANCE_PORT_START,
    DEFAULT_INSTANCE_PORT_END,
    DEFAULT_MAX_CRASH_RETRIES,
    MAX_CRASH_RETRIES_LIMIT,
    DEFAULT_CRASH_RETRY_RESET_MINUTES,
    MAX_CRASH_RETRY_RESET_MINUTES,
} = require("./constants.js");
const { readEnv } = require("./http.js");
const { allocateNextPort, serializeInstanceRecord } = require("./instances.js");

/**
 * Return true if at least one control-panel superuser exists.
 * @returns {boolean}
 */
function hasAnySuperuser() {
    if (typeof $app === "undefined") return false;
    try {
        return $app.countRecords("_superusers") > 0;
    } catch (_) {
        return false;
    }
}

/**
 * Create the initial superuser account (only safe when `hasAnySuperuser()` is false).
 * @param {string} email
 * @param {string} password
 * @returns {Object}
 */
function createInitialSuperuser(email, password) {
    const collection = $app.findCollectionByNameOrId("_superusers");
    const record = new Record(collection);
    record.set("email", email);
    record.set("password", password);
    $app.save(record);
    return record;
}

/**
 * Fetch all persisted instance records sorted by creation order.
 * @returns {Object[]}
 */
function listInstanceRecords() {
    if (typeof $app === "undefined") return [];
    const records = $app.findRecordsByFilter(POCKET_COLLECTION_INSTANCES, "", "created", 500, 0) || [];
    return records.map(serializeInstanceRecord);
}

/**
 * Find a single instance record by its unique slug.
 * @param {string} slug
 * @returns {Object|null}
 */
function findInstanceBySlug(slug) {
    if (typeof $app === "undefined" || !slug) return null;
    try {
        return $app.findFirstRecordByFilter(POCKET_COLLECTION_INSTANCES, "slug = {:slug}", { slug });
    } catch (_) {
        return null;
    }
}

/**
 * Allocate the next available instance port from configured range.
 * @returns {number}
 */
function getNextAvailablePort() {
    const startPort = Number(readEnv("INSTANCE_PORT_START", String(DEFAULT_INSTANCE_PORT_START))) || DEFAULT_INSTANCE_PORT_START;
    const endPort = Number(readEnv("INSTANCE_PORT_END", String(DEFAULT_INSTANCE_PORT_END))) || DEFAULT_INSTANCE_PORT_END;
    const usedPorts = listInstanceRecords().map((r) => r.port);
    return allocateNextPort(usedPorts, startPort, endPort);
}

/**
 * Create and persist a new `instances` record.
 * @param {Object} input
 * @returns {Object}
 */
function createInstanceRecord(input) {
    const collection = $app.findCollectionByNameOrId(POCKET_COLLECTION_INSTANCES);
    const record = new Record(collection);
    record.set("name", input.name);
    record.set("description", input.description || "");
    record.set("slug", input.slug);
    record.set("port", input.port);
    record.set("versionMode", input.versionMode);
    record.set("pinnedVersion", input.pinnedVersion || "");
    record.set("resolvedVersion", input.resolvedVersion || "");
    record.set("autostart", input.autostart !== false);
    record.set("envVars", input.envVars || {});
    record.set("superuserEmail", input.superuserEmail || "");
    record.set("status", input.status || "stopped");
    record.set("lastError", "");
    $app.save(record);
    return record;
}

/**
 * Update mutable fields on an existing `instances` record.
 * @param {Object} record
 * @param {Object} patch
 * @returns {Object}
 */
function updateInstanceRecord(record, patch = {}) {
    const allowed = [
        "name",
        "description",
        "versionMode",
        "pinnedVersion",
        "resolvedVersion",
        "autostart",
        "envVars",
        "superuserEmail",
        "npmProxyHostId",
        "npmDomain",
        "status",
        "lastError",
        "lastStartedAt",
        "lastUpgradedAt",
    ];
    for (const key of allowed) {
        if (Object.prototype.hasOwnProperty.call(patch, key)) {
            record.set(key, patch[key]);
        }
    }
    $app.save(record);
    return record;
}

/**
 * Delete an existing `instances` record.
 * @param {Object} record
 */
function deleteInstanceRecord(record) {
    $app.delete(record);
}

/**
 * Persist an operator or supervisor audit log entry.
 * @param {string} action
 * @param {string} instanceSlug
 * @param {string} details
 * @param {string} [actor="system"]
 */
function recordAuditLog(action, instanceSlug = "", details = "", actor = "system") {
    if (typeof $app === "undefined") return;
    try {
        const collection = $app.findCollectionByNameOrId(POCKET_COLLECTION_AUDIT_LOGS);
        const record = new Record(collection);
        record.set("action", String(action || "unknown").slice(0, 80));
        record.set("instanceSlug", String(instanceSlug || "").slice(0, 40));
        record.set("details", String(details || "").slice(0, 2000));
        record.set("actor", String(actor || "system").slice(0, 160));
        $app.save(record);
    } catch (err) {
        try {
            $app.logger().warn("Failed to write audit log", "error", err);
        } catch (_) {}
    }
}

/**
 * List recent audit log entries newest-first.
 * @param {number} [limit=50]
 * @returns {Object[]}
 */
function listAuditLogs(limit = 50) {
    if (typeof $app === "undefined") return [];
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
    const records = $app.findRecordsByFilter(POCKET_COLLECTION_AUDIT_LOGS, "", "-created", safeLimit, 0) || [];
    return records.map((rec) => ({
        id: rec.id,
        action: rec.getString("action"),
        instanceSlug: rec.getString("instanceSlug"),
        details: rec.getString("details"),
        actor: rec.getString("actor"),
        created: rec.getString("created"),
    }));
}

/**
 * Read Nginx Proxy Manager connection settings (DB record first, falling back to env vars).
 * @returns {{ url: string, identity: string, secret: string, forwardHost: string }}
 */
function getNpmSettings() {
    let dbRec = null;
    if (typeof $app !== "undefined") {
        try {
            const list = $app.findRecordsByFilter(POCKET_COLLECTION_NPM_SETTINGS, "", "-created", 1, 0) || [];
            dbRec = list[0] || null;
        } catch (_) {}
    }

    const url = (dbRec?.getString("url") || readEnv("NPM_URL")).trim().replace(/\/+$/, "");
    const identity = (dbRec?.getString("identity") || readEnv("NPM_IDENTITY")).trim();
    const secret = dbRec?.getString("secret") || readEnv("NPM_SECRET");
    const forwardHost = (dbRec?.getString("forwardHost") || readEnv("NPM_FORWARD_HOST") || readEnv("PUBLIC_HOST")).trim();

    return { url, identity, secret, forwardHost };
}

/**
 * Save Nginx Proxy Manager connection settings into `npm_settings`.
 * Preserves existing secret if `input.secret` is omitted/blank.
 * @param {Object} input
 * @returns {{ url: string, identity: string, secret: string, forwardHost: string }}
 */
function saveNpmSettings(input = {}) {
    const collection = $app.findCollectionByNameOrId(POCKET_COLLECTION_NPM_SETTINGS);
    const existingList = $app.findRecordsByFilter(POCKET_COLLECTION_NPM_SETTINGS, "", "-created", 1, 0) || [];
    const record = existingList[0] || new Record(collection);

    const url = String(input.url || "").trim().replace(/\/+$/, "");
    const identity = String(input.identity || "").trim();
    const forwardHost = String(input.forwardHost || "").trim();
    const nextSecret = typeof input.secret === "string" && input.secret.length > 0 ? input.secret : record.getString("secret");

    record.set("url", url);
    record.set("identity", identity);
    record.set("secret", nextSecret || "");
    record.set("forwardHost", forwardHost);
    $app.save(record);

    return {
        url,
        identity,
        secret: nextSecret || "",
        forwardHost,
    };
}

/**
 * Clamp and normalize a crash retry count into [0, MAX_CRASH_RETRIES_LIMIT].
 * @param {*} value
 * @param {number} [fallback=DEFAULT_MAX_CRASH_RETRIES]
 * @returns {number}
 */
function normalizeMaxCrashRetries(value, fallback = DEFAULT_MAX_CRASH_RETRIES) {
    if (value === undefined || value === null || value === "") {
        return fallback;
    }
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    return Math.max(0, Math.min(MAX_CRASH_RETRIES_LIMIT, Math.floor(num)));
}

/**
 * Clamp and normalize a crash retry reset interval (minutes) into [0, MAX_CRASH_RETRY_RESET_MINUTES].
 * @param {*} value
 * @param {number} [fallback=DEFAULT_CRASH_RETRY_RESET_MINUTES]
 * @returns {number}
 */
function normalizeCrashRetryResetMinutes(value, fallback = DEFAULT_CRASH_RETRY_RESET_MINUTES) {
    if (value === undefined || value === null || value === "") {
        return fallback;
    }
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    return Math.max(0, Math.min(MAX_CRASH_RETRY_RESET_MINUTES, Math.floor(num)));
}

/**
 * Read global PocketHost settings (DB record first, falling back to env/defaults).
 * @returns {{ maxCrashRetries: number, crashRetryResetMinutes: number }}
 */
function getHostSettings() {
    let dbRec = null;
    if (typeof $app !== "undefined") {
        try {
            const list = $app.findRecordsByFilter(POCKET_COLLECTION_HOST_SETTINGS, "", "-created", 1, 0) || [];
            dbRec = list[0] || null;
        } catch (_) {}
    }

    const envDefault = normalizeMaxCrashRetries(readEnv("INSTANCE_MAX_RETRIES"), DEFAULT_MAX_CRASH_RETRIES);
    const maxCrashRetries = dbRec
        ? normalizeMaxCrashRetries(dbRec.getInt("maxCrashRetries"), envDefault)
        : envDefault;

    const envResetDefault = normalizeCrashRetryResetMinutes(
        readEnv("INSTANCE_RETRY_RESET_MINUTES"),
        DEFAULT_CRASH_RETRY_RESET_MINUTES
    );
    const crashRetryResetMinutes = dbRec
        ? normalizeCrashRetryResetMinutes(dbRec.getInt("crashRetryResetMinutes"), envResetDefault)
        : envResetDefault;

    return { maxCrashRetries, crashRetryResetMinutes };
}

/**
 * Save global PocketHost settings into `host_settings`.
 * @param {Object} input
 * @returns {{ maxCrashRetries: number, crashRetryResetMinutes: number }}
 */
function saveHostSettings(input = {}) {
    const collection = $app.findCollectionByNameOrId(POCKET_COLLECTION_HOST_SETTINGS);
    const existingList = $app.findRecordsByFilter(POCKET_COLLECTION_HOST_SETTINGS, "", "-created", 1, 0) || [];
    const record = existingList[0] || new Record(collection);

    const parsed = Number(input.maxCrashRetries);
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 0 || parsed > MAX_CRASH_RETRIES_LIMIT) {
        throw new Error(`maxCrashRetries must be an integer between 0 and ${MAX_CRASH_RETRIES_LIMIT}.`);
    }

    let parsedReset = DEFAULT_CRASH_RETRY_RESET_MINUTES;
    if (input.crashRetryResetMinutes !== undefined && input.crashRetryResetMinutes !== null && input.crashRetryResetMinutes !== "") {
        parsedReset = Number(input.crashRetryResetMinutes);
        if (
            !Number.isFinite(parsedReset) ||
            !Number.isInteger(parsedReset) ||
            parsedReset < 0 ||
            parsedReset > MAX_CRASH_RETRY_RESET_MINUTES
        ) {
            throw new Error(
                `crashRetryResetMinutes must be an integer between 0 and ${MAX_CRASH_RETRY_RESET_MINUTES}.`
            );
        }
    } else if (existingList[0]) {
        parsedReset = normalizeCrashRetryResetMinutes(
            existingList[0].getInt("crashRetryResetMinutes"),
            DEFAULT_CRASH_RETRY_RESET_MINUTES
        );
    }

    record.set("maxCrashRetries", parsed);
    record.set("crashRetryResetMinutes", parsedReset);
    $app.save(record);

    return { maxCrashRetries: parsed, crashRetryResetMinutes: parsedReset };
}

module.exports = {
    hasAnySuperuser,
    createInitialSuperuser,
    listInstanceRecords,
    findInstanceBySlug,
    getNextAvailablePort,
    createInstanceRecord,
    updateInstanceRecord,
    deleteInstanceRecord,
    recordAuditLog,
    listAuditLogs,
    getNpmSettings,
    saveNpmSettings,
    normalizeMaxCrashRetries,
    getHostSettings,
    saveHostSettings,
};
