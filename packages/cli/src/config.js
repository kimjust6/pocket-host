const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

let dotenv = null;
try {
    dotenv = require("dotenv");
} catch (_) {}

const PROJECT_RC_FILE = ".pockethostrc.json";

function loadEnvForDirs(dirs) {
    if (!dotenv) return;
    const seen = new Set();
    for (const dir of dirs) {
        if (!dir) continue;
        const absDir = path.resolve(dir);
        if (seen.has(absDir)) continue;
        seen.add(absDir);
        const envPath = path.join(absDir, ".env");
        if (fs.existsSync(envPath)) {
            dotenv.config({ path: envPath, quiet: true });
        }
    }
}

function getGlobalConfigDir() {
    return process.env.MLT_CLI_HOME || path.join(os.homedir(), ".mlt-cli");
}

function getGlobalConfigPath() {
    return path.join(getGlobalConfigDir(), "config.json");
}

function readJsonSafe(filePath) {
    try {
        if (!fs.existsSync(filePath)) return null;
        return JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch (_) {
        return null;
    }
}

function readJsonStrict(filePath) {
    let raw;
    try {
        raw = fs.readFileSync(filePath, "utf8");
    } catch (err) {
        throw new Error(`Unable to read config file ${filePath}: ${err.message}`);
    }
    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch (err) {
        throw new Error(`Invalid JSON in config file ${filePath}: ${err.message}`);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error(`Config file ${filePath} must contain a JSON object.`);
    }
    return parsed;
}

function readGlobalConfig() {
    return readJsonSafe(getGlobalConfigPath()) || {};
}

function writeGlobalConfig(next) {
    const dir = getGlobalConfigDir();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const filePath = getGlobalConfigPath();
    fs.writeFileSync(filePath, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
    return filePath;
}

function clearGlobalConfig() {
    const filePath = getGlobalConfigPath();
    if (fs.existsSync(filePath)) {
        fs.rmSync(filePath, { force: true });
        return true;
    }
    return false;
}

/**
 * Locate and parse `.pockethostrc.json` (walking up from `cwd`) or an explicit config file.
 * @param {string} [cwd]
 * @param {string} [explicitConfigPath]
 * @returns {{ path: string, baseDir: string, config: Record<string, any> } | null}
 */
function findProjectConfig(cwd = process.cwd(), explicitConfigPath = "") {
    const requested = explicitConfigPath || process.env.POCKETHOST_CONFIG || "";
    if (requested) {
        const resolved = path.resolve(cwd, requested);
        if (!fs.existsSync(resolved)) {
            throw new Error(`Config file not found: ${resolved}`);
        }
        return {
            path: resolved,
            baseDir: path.dirname(resolved),
            config: readJsonStrict(resolved),
        };
    }

    let dir = path.resolve(cwd);
    while (true) {
        const candidate = path.join(dir, PROJECT_RC_FILE);
        if (fs.existsSync(candidate)) {
            return {
                path: candidate,
                baseDir: dir,
                config: readJsonStrict(candidate),
            };
        }
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
    }
    return null;
}

function readProjectConfig(cwd = process.cwd(), explicitConfigPath = "") {
    return findProjectConfig(cwd, explicitConfigPath)?.config || null;
}

function readProjectLink(cwd = process.cwd()) {
    const data = readProjectConfig(cwd);
    return data && typeof data.slug === "string" ? data : null;
}

function writeProjectConfig(targetPathOrDir, nextConfig, { merge = true } = {}) {
    const resolvedTarget = path.resolve(targetPathOrDir || process.cwd());
    const filePath =
        resolvedTarget.endsWith(".json") ||
        (fs.existsSync(resolvedTarget) && fs.statSync(resolvedTarget).isFile())
            ? resolvedTarget
            : path.join(resolvedTarget, PROJECT_RC_FILE);

    const existing = merge ? readJsonSafe(filePath) || {} : {};
    const merged = { ...existing };
    delete merged.user;
    delete merged.password;
    delete merged.token;
    for (const [k, v] of Object.entries(nextConfig || {})) {
        if (v === undefined) continue;
        if (k === "user" || k === "password" || k === "token") continue;
        merged[k] = v;
    }

    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(merged, null, 2) + "\n");
    return filePath;
}

function writeProjectLink(cwd, slug) {
    return writeProjectConfig(cwd, { slug }, { merge: true });
}

/**
 * Resolve connection settings from CLI flags > env vars > project config > global config.
 * @param {Object} [overrides]
 * @param {string} [cwd]
 */
function resolveConnection(overrides = {}, cwd = process.cwd()) {
    const absCwd = path.resolve(cwd);
    const globalCfg = readGlobalConfig();
    const foundProject = findProjectConfig(absCwd, overrides.configPath || "");
    const projectCfg = foundProject?.config || {};
    const baseDir = foundProject?.baseDir || absCwd;

    const dir = overrides.dir
        ? path.resolve(absCwd, overrides.dir)
        : process.env.POCKETHOST_PROJECT_DIR
          ? path.resolve(absCwd, process.env.POCKETHOST_PROJECT_DIR)
          : typeof projectCfg.dir === "string" && projectCfg.dir.trim()
            ? path.resolve(baseDir, projectCfg.dir.trim())
            : absCwd;

    loadEnvForDirs([absCwd, baseDir, dir]);

    const host =
        overrides.host ||
        process.env.POCKETHOST_HOST ||
        projectCfg.host ||
        globalCfg.host ||
        "127.0.0.1";
    const port = Number(
        overrides.port ||
            process.env.POCKETHOST_SFTP_PORT ||
            process.env.SFTP_PORT ||
            projectCfg.port ||
            globalCfg.port ||
            2222
    );
    const httpUrl = (
        overrides.httpUrl ||
        process.env.POCKETHOST_URL ||
        projectCfg.httpUrl ||
        globalCfg.httpUrl ||
        `http://${host}:8080`
    ).replace(/\/+$/, "");
    const user =
        overrides.user ||
        process.env.POCKETHOST_USER ||
        process.env.ADMIN_EMAIL ||
        process.env.SFTP_USER ||
        projectCfg.user ||
        globalCfg.user ||
        "";
    const password =
        overrides.password ||
        process.env.POCKETHOST_PASS ||
        process.env.ADMIN_PASSWORD ||
        process.env.SFTP_PASS ||
        projectCfg.password ||
        "";
    const projectKeyPath =
        typeof projectCfg.keyPath === "string" && projectCfg.keyPath.trim()
            ? path.resolve(baseDir, projectCfg.keyPath.trim())
            : "";
    const keyPath =
        overrides.keyPath ||
        process.env.POCKETHOST_SSH_KEY ||
        projectKeyPath ||
        globalCfg.keyPath ||
        "";
    const token =
        overrides.token ||
        process.env.POCKETHOST_TOKEN ||
        projectCfg.token ||
        globalCfg.token ||
        "";
    const slug = (
        overrides.slug ||
        process.env.POCKETHOST_SLUG ||
        projectCfg.slug ||
        ""
    )
        .trim()
        .toLowerCase();

    return {
        httpUrl,
        host,
        port,
        user,
        password,
        keyPath,
        token,
        slug,
        dir,
        configPath: foundProject?.path || "",
        projectConfig: projectCfg,
    };
}

module.exports = {
    PROJECT_RC_FILE,
    getGlobalConfigDir,
    getGlobalConfigPath,
    readGlobalConfig,
    writeGlobalConfig,
    clearGlobalConfig,
    findProjectConfig,
    readProjectConfig,
    writeProjectConfig,
    readProjectLink,
    writeProjectLink,
    resolveConnection,
};
