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

const ENV_KEY_REGEX = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RESERVED_ENV_KEYS = new Set([
    "SUPERVISOR_TOKEN",
    "SUPERVISOR_PORT",
    "CONTROL_PORT",
    "DATA_DIR",
    "CONTROL_PB_BIN",
    "PATH",
]);

/**
 * Normalize a stored `envVars` field (plain object, JSON string, or null) into `{ [key]: string }`.
 * @param {unknown} raw
 * @returns {Record<string, string>}
 */
function parseEnvVarsField(raw) {
    if (!raw) return {};
    let obj = raw;
    if (typeof raw === "string") {
        const trimmed = raw.trim();
        if (!trimmed) return {};
        try {
            obj = JSON.parse(trimmed);
        } catch (_) {
            return {};
        }
    }
    if (typeof obj !== "object" || Array.isArray(obj)) return {};
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
        if (typeof k === "string" && ENV_KEY_REGEX.test(k) && !RESERVED_ENV_KEYS.has(k)) {
            out[k] = v == null ? "" : String(v);
        }
    }
    return out;
}

/**
 * Validate an object or `[{ key, value }]` array of instance environment variables.
 * @param {unknown} input
 * @returns {{ valid: boolean, envVars: Record<string, string>, error?: string }}
 */
function validateEnvVars(input) {
    if (input === undefined || input === null || input === "") {
        return { valid: true, envVars: {} };
    }

    let entries = [];
    if (Array.isArray(input)) {
        entries = input.map((item) => [String(item?.key || "").trim(), item?.value ?? ""]);
    } else if (typeof input === "object") {
        entries = Object.entries(input).map(([k, v]) => [String(k).trim(), v ?? ""]);
    } else {
        return { valid: false, envVars: {}, error: "envVars must be an object of key/value pairs." };
    }

    if (entries.length > 100) {
        return { valid: false, envVars: {}, error: "A maximum of 100 environment variables is allowed per instance." };
    }

    const normalized = {};
    for (const [key, rawVal] of entries) {
        if (!key) continue;
        if (key.length > 128 || !ENV_KEY_REGEX.test(key)) {
            return {
                valid: false,
                envVars: {},
                error: `Invalid environment variable name "${key}". Use letters, numbers, and underscores (starting with a letter or _).`,
            };
        }
        if (RESERVED_ENV_KEYS.has(key)) {
            return {
                valid: false,
                envVars: {},
                error: `Environment variable "${key}" is reserved by PocketHost.`,
            };
        }
        const val = String(rawVal);
        if (val.length > 8192) {
            return {
                valid: false,
                envVars: {},
                error: `Value for "${key}" exceeds 8192 characters.`,
            };
        }
        normalized[key] = val;
    }

    return { valid: true, envVars: normalized };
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
        description: String(get("description", "")),
        slug: String(get("slug", "")),
        port: Number(get("port", 0)),
        versionMode: String(get("versionMode", "latest")),
        pinnedVersion: String(get("pinnedVersion", "")),
        resolvedVersion: String(get("resolvedVersion", "")),
        autostart: Boolean(get("autostart", true)),
        envVars: parseEnvVarsField(get("envVars", {})),
        superuserEmail: String(get("superuserEmail", "")),
        npmProxyHostId: Number(get("npmProxyHostId", 0)) || 0,
        npmDomain: String(get("npmDomain", "")),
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
    parseEnvVarsField,
    validateEnvVars,
    serializeInstanceRecord,
    mergeRuntimeState,
};
