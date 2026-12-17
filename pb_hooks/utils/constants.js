const SITE_NAME = "PocketHost";
const SITE_DESCRIPTION = "Self-hosted multi-instance PocketBase manager for Docker & Portainer.";

const POCKET_COLLECTION_INSTANCES = "instances";
const POCKET_COLLECTION_PB_VERSIONS = "pb_versions";
const POCKET_COLLECTION_AUDIT_LOGS = "audit_logs";
const POCKET_COLLECTION_NPM_SETTINGS = "npm_settings";
const POCKET_COLLECTION_HOST_SETTINGS = "host_settings";

const SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;

const RESERVED_SLUGS = new Set([
    "control",
    "api",
    "admin",
    "versions",
    "assets",
    "healthz",
    "setup",
    "login",
    "instances",
    "host",
    "static",
    "www",
    "settings",
]);

const VERSION_MODES = ["pinned", "latest"];
const INSTANCE_STATUSES = ["stopped", "starting", "running", "error"];

const DEFAULT_SUPERVISOR_PORT = 8091;
const DEFAULT_INSTANCE_PORT_START = 18000;
const DEFAULT_INSTANCE_PORT_END = 18999;
const DEFAULT_INSTANCE_ADMIN_EMAIL = "admin@pockethost.local";
const DEFAULT_INSTANCE_ADMIN_PASSWORD = "changeme123456";
const DEFAULT_MAX_CRASH_RETRIES = 3;
const MAX_CRASH_RETRIES_LIMIT = 100;
const DEFAULT_CRASH_RETRY_RESET_MINUTES = 0;
const MAX_CRASH_RETRY_RESET_MINUTES = 10080;

const SITE_NAVIGATION = [
    { title: "Instances", url: "/" },
    { title: "Proxies", url: "/proxies" },
    { title: "Versions", url: "/versions" },
    { title: "Audit Log", url: "/audit" },
    { title: "Settings", url: "/settings" },
];

module.exports = {
    SITE_NAME,
    SITE_DESCRIPTION,
    POCKET_COLLECTION_INSTANCES,
    POCKET_COLLECTION_PB_VERSIONS,
    POCKET_COLLECTION_AUDIT_LOGS,
    POCKET_COLLECTION_NPM_SETTINGS,
    POCKET_COLLECTION_HOST_SETTINGS,
    SLUG_REGEX,
    RESERVED_SLUGS,
    VERSION_MODES,
    INSTANCE_STATUSES,
    DEFAULT_SUPERVISOR_PORT,
    DEFAULT_INSTANCE_PORT_START,
    DEFAULT_INSTANCE_PORT_END,
    DEFAULT_INSTANCE_ADMIN_EMAIL,
    DEFAULT_INSTANCE_ADMIN_PASSWORD,
    DEFAULT_MAX_CRASH_RETRIES,
    MAX_CRASH_RETRIES_LIMIT,
    DEFAULT_CRASH_RETRY_RESET_MINUTES,
    MAX_CRASH_RETRY_RESET_MINUTES,
    SITE_NAVIGATION,
};
