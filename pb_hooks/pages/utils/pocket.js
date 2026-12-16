const {
    POCKET_COLLECTION_INSTANCES,
    POCKET_COLLECTION_AUDIT_LOGS,
    DEFAULT_INSTANCE_PORT_START,
    DEFAULT_INSTANCE_PORT_END,
} = require("./constants.js");
const { readEnv } = require("./http.js");
const { allocateNextPort, serializeInstanceRecord } = require("./instances.js");

/**
 * Return true if at least one control-plane superuser exists.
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
    record.set("slug", input.slug);
    record.set("port", input.port);
    record.set("versionMode", input.versionMode);
    record.set("pinnedVersion", input.pinnedVersion || "");
    record.set("resolvedVersion", input.resolvedVersion || "");
    record.set("autostart", input.autostart !== false);
    record.set("envVars", input.envVars || {});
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
        "versionMode",
        "pinnedVersion",
        "resolvedVersion",
        "autostart",
        "envVars",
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
};
