const {
    SLUG_REGEX,
    RESERVED_SLUGS,
    VERSION_MODES,
    DEFAULT_INSTANCE_PORT_START,
    DEFAULT_INSTANCE_PORT_END,
} = require("./constants.js");

/**
 * Normalize a human-readable instance name into a candidate URL/folder slug.
 * @param {string} raw
 * @returns {string}
 */
function slugifyName(raw) {
    return String(raw || "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .replace(/-{2,}/g, "-")
        .slice(0, 32)
        .replace(/-+$/g, "");
}

/**
 * Validate an instance slug against security and reserved-name constraints.
 * @param {string} slug
 * @returns {{ valid: boolean, slug: string, error?: string }}
 */
function validateSlug(slug) {
    const normalized = String(slug || "").trim().toLowerCase();
    if (!normalized) {
        return { valid: false, slug: normalized, error: "Instance slug is required." };
    }
    if (!SLUG_REGEX.test(normalized)) {
        return {
            valid: false,
            slug: normalized,
            error: "Slug must be 1-32 lowercase alphanumeric characters or internal hyphens.",
        };
    }
    if (RESERVED_SLUGS.has(normalized)) {
        return {
            valid: false,
            slug: normalized,
            error: `Slug "${normalized}" is reserved.`,
        };
    }
    return { valid: true, slug: normalized };
}

/**
 * Validate and normalize a PocketBase semver version string (strip optional leading `v`).
 * @param {string} rawVersion
 * @returns {{ valid: boolean, version: string, error?: string }}
 */
function validateSemver(rawVersion) {
    const cleaned = String(rawVersion || "").trim().replace(/^v/i, "");
    if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(cleaned)) {
        return { valid: false, version: cleaned, error: "Invalid semantic version (expected e.g. 0.39.10)." };
    }
    return { valid: true, version: cleaned };
}

/**
 * Validate versionMode and pinnedVersion inputs for instance creation/update.
 * @param {string} versionMode
 * @param {string} pinnedVersion
 * @returns {{ valid: boolean, versionMode: string, pinnedVersion: string, error?: string }}
 */
function validateVersionSelection(versionMode, pinnedVersion = "") {
    const mode = String(versionMode || "latest").trim().toLowerCase();
    if (!VERSION_MODES.includes(mode)) {
        return { valid: false, versionMode: mode, pinnedVersion: "", error: "versionMode must be 'pinned' or 'latest'." };
    }
    if (mode === "pinned") {
        const ver = validateSemver(pinnedVersion);
        if (!ver.valid) {
            return { valid: false, versionMode: mode, pinnedVersion: "", error: ver.error };
        }
        return { valid: true, versionMode: mode, pinnedVersion: ver.version };
    }
    return { valid: true, versionMode: "latest", pinnedVersion: "" };
}

/**
 * Pick the lowest unused integer port inside the configured range.
 * @param {number[]} usedPorts
 * @param {number} [startPort]
 * @param {number} [endPort]
 * @returns {number}
 */
function allocateNextPort(
    usedPorts = [],
    startPort = DEFAULT_INSTANCE_PORT_START,
    endPort = DEFAULT_INSTANCE_PORT_END
) {
    const used = new Set(usedPorts.map((p) => Number(p)).filter(Number.isInteger));
    for (let port = startPort; port <= endPort; port++) {
        if (!used.has(port)) return port;
    }
    throw new Error(`No available instance ports in range ${startPort}-${endPort}`);
}

/**
 * Convert a PocketBase `instances` Record (or plain object) into a serialized DTO.
 * @param {Object} record
 * @returns {Object}
 */
function serializeInstanceRecord(record) {
    const get = (field, fallback = "") =>
        typeof record?.get === "function" ? record.get(field) ?? fallback : record?.[field] ?? fallback;

    return {
        id: record?.id || get("id", ""),
        name: String(get("name", "")),
        slug: String(get("slug", "")),
        port: Number(get("port", 0)),
        versionMode: String(get("versionMode", "latest")),
        pinnedVersion: String(get("pinnedVersion", "")),
        resolvedVersion: String(get("resolvedVersion", "")),
        autostart: Boolean(get("autostart", true)),
        status: String(get("status", "stopped")),
        lastError: String(get("lastError", "")),
        lastStartedAt: String(get("lastStartedAt", "")),
        lastUpgradedAt: String(get("lastUpgradedAt", "")),
        created: String(get("created", "")),
        updated: String(get("updated", "")),
    };
}

/**
 * Merge a persisted instance record with live runtime state from the Supervisor.
 * @param {Object} recordDto
 * @param {Object|null} runtime
 * @param {{ routingMode?: string, baseDomain?: string }} [routing]
 * @returns {Object}
 */
function mergeRuntimeState(recordDto, runtime = null, routing = {}) {
    const status = runtime?.status || recordDto.status || "stopped";
    const resolvedVersion = runtime?.resolvedVersion || recordDto.resolvedVersion || recordDto.pinnedVersion || "";
    const routingMode = routing.routingMode || (routing.baseDomain ? "subdomain" : "port");

    let accessUrl = "";
    if (routingMode === "subdomain" && routing.baseDomain) {
        accessUrl = `https://${recordDto.slug}.${routing.baseDomain}`;
    }

    return {
        ...recordDto,
        status,
        resolvedVersion,
        pid: runtime?.pid ?? null,
        startedAt: runtime?.startedAt ?? null,
        uptimeSeconds: runtime?.uptimeSeconds ?? 0,
        lastError: runtime?.lastError ?? recordDto.lastError ?? "",
        accessUrl,
        routingMode,
    };
}

module.exports = {
    slugifyName,
    validateSlug,
    validateSemver,
    validateVersionSelection,
    allocateNextPort,
    serializeInstanceRecord,
    mergeRuntimeState,
};
