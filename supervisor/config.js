const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
    SLUG_REGEX,
    RESERVED_SLUGS,
    DEFAULT_SUPERVISOR_PORT,
    DEFAULT_INSTANCE_PORT_START,
    DEFAULT_INSTANCE_PORT_END,
    DEFAULT_MAX_CRASH_RETRIES,
    MAX_CRASH_RETRIES_LIMIT,
    DEFAULT_CRASH_RETRY_RESET_MINUTES,
    MAX_CRASH_RETRY_RESET_MINUTES,
} = require("../pb_hooks/utils/constants.js");

/**
 * Detect the host's primary non-internal IPv4 LAN address (e.g. 192.168.x.x).
 * @returns {string}
 */
function detectLocalIp() {
    const interfaces = os.networkInterfaces();
    const candidates = [];
    for (const entries of Object.values(interfaces)) {
        if (!Array.isArray(entries)) continue;
        for (const entry of entries) {
            if (!entry || entry.internal || entry.family !== "IPv4") continue;
            if (entry.address.startsWith("169.254.")) continue;
            candidates.push(entry.address);
        }
    }
    return (
        candidates.find((ip) => ip.startsWith("192.168.")) ||
        candidates.find((ip) => ip.startsWith("10.")) ||
        candidates.find((ip) => /^172\.(1[6-9]|2\d|3[01])\./.test(ip)) ||
        candidates[0] ||
        ""
    );
}

/**
 * Load runtime configuration from environment variables with safe defaults.
 * Generates a per-boot `SUPERVISOR_TOKEN` if one is not already set.
 * @param {NodeJS.ProcessEnv} [env=process.env]
 * @returns {Object}
 */
function loadConfig(env = process.env) {
    const projectRoot = path.resolve(__dirname, "..");
    const dataDir = path.resolve(env.DATA_DIR || path.join(projectRoot, "data"));
    const baseDomain = String(env.BASE_DOMAIN || "").trim().toLowerCase();
    const routingMode = String(env.ROUTING_MODE || (baseDomain ? "subdomain" : "port")).trim().toLowerCase();

    if (!env.SUPERVISOR_TOKEN) {
        env.SUPERVISOR_TOKEN = crypto.randomBytes(32).toString("hex");
    }

    return {
        projectRoot,
        dataDir,
        controlDataDir: path.join(dataDir, "control", "pb_data"),
        sftpHostKeyPath: path.join(dataDir, "control", "sftp_host_key"),
        sftpAuthorizedKeysPath: path.join(dataDir, "control", "authorized_keys"),
        versionsDir: path.join(dataDir, "versions"),
        instancesDir: path.join(dataDir, "instances"),
        port: Number(env.PORT) || 8080,
        controlPort: Number(env.CONTROL_PORT) || 8090,
        supervisorPort: Number(env.SUPERVISOR_PORT) || DEFAULT_SUPERVISOR_PORT,
        sftpEnabled: env.SFTP_ENABLED !== "false",
        sftpPort: Number(env.SFTP_PORT) || 2222,
        sftpUser: String(env.SFTP_USER || "").trim(),
        sftpPass: String(env.SFTP_PASS || ""),
        sftpAllowPbData: env.SFTP_ALLOW_PB_DATA === "true",
        instancePortStart: Number(env.INSTANCE_PORT_START) || DEFAULT_INSTANCE_PORT_START,
        instancePortEnd: Number(env.INSTANCE_PORT_END) || DEFAULT_INSTANCE_PORT_END,
        routingMode: routingMode === "subdomain" ? "subdomain" : "port",
        baseDomain,
        publicHost: String(env.PUBLIC_HOST || "").trim(),
        localIp: String(env.LOCAL_IP || "").trim() || detectLocalIp(),
        githubToken: String(env.GITHUB_TOKEN || "").trim(),
        autoUpdateIntervalHours: Math.max(0, Number(env.AUTO_UPDATE_INTERVAL_HOURS ?? 6) || 0),
        maxCrashRetries: (() => {
            const raw = env.INSTANCE_MAX_RETRIES;
            if (raw === undefined || raw === null || String(raw).trim() === "") {
                return DEFAULT_MAX_CRASH_RETRIES;
            }
            const num = Number(raw);
            if (!Number.isFinite(num)) return DEFAULT_MAX_CRASH_RETRIES;
            return Math.max(0, Math.min(MAX_CRASH_RETRIES_LIMIT, Math.floor(num)));
        })(),
        crashRetryResetMinutes: (() => {
            const raw = env.INSTANCE_RETRY_RESET_MINUTES;
            if (raw === undefined || raw === null || String(raw).trim() === "") {
                return DEFAULT_CRASH_RETRY_RESET_MINUTES;
            }
            const num = Number(raw);
            if (!Number.isFinite(num)) return DEFAULT_CRASH_RETRY_RESET_MINUTES;
            return Math.max(0, Math.min(MAX_CRASH_RETRY_RESET_MINUTES, Math.floor(num)));
        })(),
        adminEmail: String(env.ADMIN_EMAIL || "").trim(),
        adminPassword: String(env.ADMIN_PASSWORD || ""),
        controlPocketBaseBin: String(env.CONTROL_PB_BIN || "pocketone").trim(),
        supervisorToken: env.SUPERVISOR_TOKEN,
        viteDev: env.VITE_DEV === "true",
        dockerImage: String(env.DOCKER_IMAGE || "mletemps/pocket-host").trim() || "mletemps/pocket-host",
        dockerUpdateWebhookUrl: String(env.DOCKER_UPDATE_WEBHOOK_URL || "").trim(),
        dockerUpdateWebhookToken: String(env.DOCKER_UPDATE_WEBHOOK_TOKEN || "").trim(),
        currentVersion: require("../package.json").version,
    };
}

/**
 * Create the top-level persistent directories under `DATA_DIR`.
 * @param {Object} config
 */
function ensureDataDirectories(config) {
    for (const dir of [config.dataDir, config.controlDataDir, config.versionsDir, config.instancesDir]) {
        fs.mkdirSync(dir, { recursive: true });
    }
}

/**
 * Validate an instance slug and resolve its directory strictly inside `instancesDir`.
 * Throws if slug validation or path-containment check fails.
 * @param {string} instancesDir
 * @param {string} slug
 * @returns {string}
 */
function resolveSafeInstanceDir(instancesDir, slug) {
    const normalized = String(slug || "").trim().toLowerCase();
    if (!SLUG_REGEX.test(normalized) || RESERVED_SLUGS.has(normalized)) {
        throw new Error(`Invalid or reserved instance slug: "${slug}"`);
    }
    const base = path.resolve(instancesDir);
    const target = path.resolve(base, normalized);
    if (!target.startsWith(base + path.sep)) {
        throw new Error(`Path traversal rejected for slug: "${slug}"`);
    }
    return target;
}

/**
 * Validate a semver string and resolve its version directory strictly inside `versionsDir`.
 * @param {string} versionsDir
 * @param {string} rawVersion
 * @returns {{ version: string, dir: string, binPath: string }}
 */
function resolveSafeVersionPaths(versionsDir, rawVersion) {
    const version = String(rawVersion || "").trim().replace(/^v/i, "");
    if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
        throw new Error(`Invalid PocketBase version: "${rawVersion}"`);
    }
    const base = path.resolve(versionsDir);
    const dir = path.resolve(base, version);
    if (!dir.startsWith(base + path.sep)) {
        throw new Error(`Path traversal rejected for version: "${rawVersion}"`);
    }
    return {
        version,
        dir,
        binPath: path.join(dir, "pocketbase"),
    };
}

module.exports = {
    loadConfig,
    ensureDataDirectories,
    resolveSafeInstanceDir,
    resolveSafeVersionPaths,
};
