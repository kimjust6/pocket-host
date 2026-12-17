const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
let dotenv = null;
try {
    dotenv = require("dotenv");
} catch (_) {}

const PROJECT_RC_FILE = ".pockethostrc.json";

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
    return data && (typeof data.instance === "string" || typeof data.slug === "string") ? data : null;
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

function writeProjectLink(cwd, instance) {
    return writeProjectConfig(cwd, { instance }, { merge: true });
}

function loadEnvForDir(absCwd, baseDir) {
    if (!dotenv) return;
    const candidates = [path.join(absCwd, ".env")];
    if (baseDir && baseDir !== absCwd) {
        candidates.push(path.join(baseDir, ".env"));
    }
    for (const envPath of candidates) {
        if (fs.existsSync(envPath)) {
            try {
                dotenv.config({ path: envPath, quiet: true });
            } catch (_) {}
        }
    }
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
    loadEnvForDir(absCwd, baseDir);

    const host =
        overrides.host ||
        process.env.POCKETHOST_HOST ||
        projectCfg.sftpHost ||
        projectCfg.host ||
        globalCfg.host ||
        "127.0.0.1";
    const port = Number(
        overrides.port ||
            process.env.POCKETHOST_SFTP_PORT ||
            projectCfg.sftpPort ||
            projectCfg.port ||
            globalCfg.port ||
            2222
    );
    const httpUrl = (
        overrides.httpUrl ||
        process.env.POCKETHOST_URL ||
        projectCfg.controlPanelUrl ||
        projectCfg.httpUrl ||
        globalCfg.httpUrl ||
        `http://${host}:8080`
    ).replace(/\/+$/, "");
    const user =
        overrides.user ||
        process.env.POCKETHOST_USER ||
        process.env.ADMIN_EMAIL ||
        globalCfg.user ||
        "";
    const password =
        overrides.password ||
        process.env.POCKETHOST_PASS ||
        process.env.ADMIN_PASSWORD ||
        globalCfg.password ||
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
    const token = overrides.token || process.env.POCKETHOST_TOKEN || globalCfg.token || "";
    const slug = (
        overrides.slug ||
        process.env.POCKETHOST_SLUG ||
        projectCfg.instance ||
        projectCfg.slug ||
        ""
    )
        .trim()
        .toLowerCase();

    let dir;
    if (overrides.dir) {
        dir = path.resolve(absCwd, overrides.dir);
    } else if (process.env.POCKETHOST_PROJECT_DIR) {
        dir = path.resolve(absCwd, process.env.POCKETHOST_PROJECT_DIR);
    } else if (typeof projectCfg.dir === "string" && projectCfg.dir.trim()) {
        dir = path.resolve(baseDir, projectCfg.dir.trim());
    } else if (slug) {
        const slugInBase = path.resolve(baseDir, slug);
        const slugInCwd = path.resolve(absCwd, slug);
        if (path.basename(absCwd).toLowerCase() === slug) {
            dir = absCwd;
        } else if (fs.existsSync(slugInBase)) {
            dir = slugInBase;
        } else if (fs.existsSync(slugInCwd)) {
            dir = slugInCwd;
        } else {
            dir = absCwd;
        }
    } else {
        dir = absCwd;
    }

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

function formatEnvValue(val) {
    const str = String(val ?? "");
    if (str === "" || /[\s#"'`$\\]/.test(str)) {
        return JSON.stringify(str);
    }
    return str;
}

function resolveEnvFilePath(cwd = process.cwd()) {
    const absCwd = path.resolve(cwd || process.cwd());
    const localEnv = path.join(absCwd, ".env");
    if (fs.existsSync(localEnv)) return localEnv;
    const foundProject = findProjectConfig(absCwd);
    if (foundProject?.baseDir) {
        const projectEnv = path.join(foundProject.baseDir, ".env");
        if (fs.existsSync(projectEnv)) return projectEnv;
    }
    return localEnv;
}

/**
 * Persist `POCKETHOST_USER` and `POCKETHOST_PASS` to `process.env` and the nearest `.env` file.
 * @param {string} user
 * @param {string} password
 * @param {string} [cwd]
 * @returns {string} path to the `.env` file
 */
function saveCredentialsToEnv(user, password, cwd = process.cwd()) {
    if (user) process.env.POCKETHOST_USER = String(user);
    if (password) process.env.POCKETHOST_PASS = String(password);

    const envPath = resolveEnvFilePath(cwd);
    const existing = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8") : "";
    const lines = existing ? existing.split(/\r?\n/) : [];
    const updates = new Map();
    if (user) updates.set("POCKETHOST_USER", formatEnvValue(user));
    if (password) updates.set("POCKETHOST_PASS", formatEnvValue(password));

    const seen = new Set();
    const nextLines = lines.map((line) => {
        const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/);
        if (match && updates.has(match[1])) {
            seen.add(match[1]);
            return `${match[1]}=${updates.get(match[1])}`;
        }
        return line;
    });

    for (const [key, val] of updates.entries()) {
        if (!seen.has(key)) {
            if (nextLines.length > 0 && nextLines[nextLines.length - 1] !== "") {
                nextLines.push("");
            }
            nextLines.push(`${key}=${val}`);
        }
    }

    const content = nextLines.join("\n").replace(/\n*$/, "\n");
    fs.writeFileSync(envPath, content, { mode: 0o600 });
    return envPath;
}

/**
 * Persist `user` and `password` to `.env` only when `POCKETHOST_USER` / `POCKETHOST_PASS` are not already set there.
 * @param {string} user
 * @param {string} password
 * @param {string} [cwd]
 * @returns {string|null} path to `.env` if written, otherwise null
 */
function saveMissingCredentialsToEnv(user, password, cwd = process.cwd()) {
    const envPath = resolveEnvFilePath(cwd);
    let parsed = {};
    if (fs.existsSync(envPath)) {
        const raw = fs.readFileSync(envPath, "utf8");
        if (dotenv) {
            try {
                parsed = dotenv.parse(raw);
            } catch (_) {}
        }
    }
    const needUser = user && !String(parsed.POCKETHOST_USER || "").trim();
    const needPass = password && !String(parsed.POCKETHOST_PASS || "").trim();
    if (!needUser && !needPass) return null;

    return saveCredentialsToEnv(needUser ? user : "", needPass ? password : "", cwd);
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
    resolveEnvFilePath,
    saveCredentialsToEnv,
    saveMissingCredentialsToEnv,
};
