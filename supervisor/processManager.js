const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const { spawn, execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { resolveSafeInstanceDir } = require("./config.js");
const {
    DEFAULT_MAX_CRASH_RETRIES,
    MAX_CRASH_RETRIES_LIMIT,
    DEFAULT_CRASH_RETRY_RESET_MINUTES,
    MAX_CRASH_RETRY_RESET_MINUTES,
} = require("../pb_hooks/utils/constants.js");

const execFileAsync = promisify(execFile);
const MAX_LOG_LINES = 500;
const ENV_KEY_REGEX = /^[A-Za-z_][A-Za-z0-9_]*$/;
const STRIPPED_HOST_ENV_KEYS = new Set([
    "SUPERVISOR_TOKEN",
    "SUPERVISOR_PORT",
    "CONTROL_PORT",
    "ADMIN_EMAIL",
    "ADMIN_PASSWORD",
    "GITHUB_TOKEN",
    "SFTP_USER",
    "SFTP_PASS",
    "CONTROL_PB_BIN",
]);

function shouldAutostartOnBoot(inst) {
    return Boolean(inst?.autostart) && (inst?.status === "running" || inst?.status === "starting");
}

function buildInstanceSpawnEnv(instanceEnvVars = {}) {
    const base = {};
    for (const [k, v] of Object.entries(process.env)) {
        if (!STRIPPED_HOST_ENV_KEYS.has(k) && v !== undefined) {
            base[k] = v;
        }
    }
    if (instanceEnvVars && typeof instanceEnvVars === "object" && !Array.isArray(instanceEnvVars)) {
        for (const [k, v] of Object.entries(instanceEnvVars)) {
            if (ENV_KEY_REGEX.test(k) && !STRIPPED_HOST_ENV_KEYS.has(k) && k !== "PATH") {
                base[k] = v == null ? "" : String(v);
            }
        }
    }
    return base;
}

/**
 * Create the child-process manager for the Control Panel and managed PocketBase instances.
 * @param {Object} config
 * @param {Object} versionManager
 */
function createProcessManager(config, versionManager) {
    const emitter = new EventEmitter();
    const runtimes = new Map();
    const logBuffers = new Map();
    let controlProc = null;
    let shuttingDown = false;
    let maxCrashRetries = normalizeRetries(config.maxCrashRetries, DEFAULT_MAX_CRASH_RETRIES);
    let crashRetryResetMinutes = normalizeResetMinutes(
        config.crashRetryResetMinutes,
        DEFAULT_CRASH_RETRY_RESET_MINUTES
    );
    const retryBaseDelayMs = Math.max(10, Number(config.retryBaseDelayMs ?? 1000) || 1000);
    const retryMaxDelayMs = Math.max(retryBaseDelayMs, Number(config.retryMaxDelayMs ?? 15000) || 15000);
    const retryResetStableMs = Math.max(100, Number(config.retryResetStableMs ?? 60000) || 60000);
    const retryExhaustedResetMsOverride =
        typeof config.retryExhaustedResetMs === "number" && config.retryExhaustedResetMs > 0
            ? config.retryExhaustedResetMs
            : 0;
    const healthcheckTimeoutMs = Math.max(200, Number(config.healthcheckTimeoutMs ?? 12000) || 12000);
    const healthcheckIntervalMs = Math.max(20, Number(config.healthcheckIntervalMs ?? 250) || 250);

    function normalizeRetries(value, fallback = DEFAULT_MAX_CRASH_RETRIES) {
        if (value === undefined || value === null || value === "") return fallback;
        const num = Number(value);
        if (!Number.isFinite(num)) return fallback;
        return Math.max(0, Math.min(MAX_CRASH_RETRIES_LIMIT, Math.floor(num)));
    }

    function normalizeResetMinutes(value, fallback = DEFAULT_CRASH_RETRY_RESET_MINUTES) {
        if (value === undefined || value === null || value === "") return fallback;
        const num = Number(value);
        if (!Number.isFinite(num)) return fallback;
        return Math.max(0, Math.min(MAX_CRASH_RETRY_RESET_MINUTES, Math.floor(num)));
    }

    function getMaxCrashRetries() {
        return maxCrashRetries;
    }

    function setMaxCrashRetries(value) {
        maxCrashRetries = normalizeRetries(value, maxCrashRetries);
        return maxCrashRetries;
    }

    function getCrashRetryResetMinutes() {
        return crashRetryResetMinutes;
    }

    function setCrashRetryResetMinutes(value) {
        crashRetryResetMinutes = normalizeResetMinutes(value, crashRetryResetMinutes);
        return crashRetryResetMinutes;
    }

    function clearInstanceTimers(runtime) {
        if (!runtime) return;
        if (runtime.retryTimer) {
            clearTimeout(runtime.retryTimer);
            runtime.retryTimer = null;
        }
        if (runtime.stableTimer) {
            clearTimeout(runtime.stableTimer);
            runtime.stableTimer = null;
        }
        if (runtime.exhaustedResetTimer) {
            clearTimeout(runtime.exhaustedResetTimer);
            runtime.exhaustedResetTimer = null;
        }
    }

    function appendLog(slug, stream, text) {
        const lines = String(text || "")
            .split(/\r?\n/)
            .filter((line) => line.length > 0);
        if (lines.length === 0) return;

        let buf = logBuffers.get(slug);
        if (!buf) {
            buf = [];
            logBuffers.set(slug, buf);
        }

        const ts = new Date().toISOString();
        for (const line of lines) {
            const entry = { ts, stream, line };
            buf.push(entry);
            if (buf.length > MAX_LOG_LINES) {
                buf.shift();
            }
            emitter.emit("log", { slug, ...entry });
        }
    }

    function getLogs(slug) {
        return logBuffers.get(slug) ? [...logBuffers.get(slug)] : [];
    }

    function subscribeLogs(slug, handler) {
        const wrapped = (evt) => {
            if (evt.slug === slug) handler(evt);
        };
        emitter.on("log", wrapped);
        return () => emitter.off("log", wrapped);
    }

    function ensureInstanceDirectories(slug) {
        const instanceDir = resolveSafeInstanceDir(config.instancesDir, slug);
        for (const sub of ["pb_data", "pb_hooks", "pb_migrations", "pb_public", "backups"]) {
            fs.mkdirSync(path.join(instanceDir, sub), { recursive: true });
        }
        return instanceDir;
    }

    async function waitForHttpHealth(port, timeoutMs = healthcheckTimeoutMs, shouldContinue = null) {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            if (typeof shouldContinue === "function" && !shouldContinue()) {
                return false;
            }
            try {
                const res = await fetch(`http://127.0.0.1:${port}/api/health`);
                if (res.ok) return true;
            } catch (_) {}
            if (typeof shouldContinue === "function" && !shouldContinue()) {
                return false;
            }
            await new Promise((r) => setTimeout(r, healthcheckIntervalMs));
        }
        return false;
    }

    async function syncControlStatus(slug, payload) {
        try {
            await fetch(
                `http://127.0.0.1:${config.controlPort}/api/host/internal/instances/${encodeURIComponent(slug)}/sync`,
                {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        "X-Supervisor-Token": config.supervisorToken,
                    },
                    body: JSON.stringify(payload),
                }
            );
        } catch (_) {}
    }

    function resolveDefaultSuperuserCredentials() {
        const email = String(config.adminEmail || "").trim();
        const password = String(config.adminPassword || "");
        if (!email || !password) {
            return { email: "", password: "" };
        }
        return { email, password };
    }

    async function upsertInstanceSuperuser(binPath, pbDataDir, email, password) {
        if (!email || !password) return;
        try {
            await execFileAsync(binPath, ["superuser", "upsert", email, password, `--dir=${pbDataDir}`]);
        } catch (err) {
            // Fallback for PocketBase < 0.23
            try {
                await execFileAsync(binPath, ["admin", "create", email, password, `--dir=${pbDataDir}`]);
            } catch (legacyErr) {
                try {
                    await execFileAsync(binPath, ["admin", "update", email, password, `--dir=${pbDataDir}`]);
                } catch (_) {
                    throw new Error(
                        `Failed to create superuser: ${err?.stderr || err?.message || legacyErr?.message}`
                    );
                }
            }
        }
    }

    async function deleteInstanceSuperuser(binPath, pbDataDir, email) {
        if (!email) return;
        try {
            await execFileAsync(binPath, ["superuser", "delete", email, `--dir=${pbDataDir}`]);
        } catch (_) {
            // Best-effort cleanup when changing superuser email; older PB versions or missing records may not support delete.
        }
    }

    function getRuntimeSnapshot(slug) {
        const rt = runtimes.get(slug);
        if (!rt) {
            return {
                slug,
                status: "stopped",
                pid: null,
                port: null,
                resolvedVersion: "",
                startedAt: null,
                uptimeSeconds: 0,
                lastError: "",
                retryCount: 0,
                retrying: false,
            };
        }
        const uptimeSeconds =
            rt.status === "running" && rt.startedAt
                ? Math.max(0, Math.floor((Date.now() - Date.parse(rt.startedAt)) / 1000))
                : 0;
        return {
            slug,
            status: rt.status,
            pid: rt.proc?.pid || null,
            port: rt.port,
            resolvedVersion: rt.resolvedVersion || "",
            startedAt: rt.startedAt || null,
            uptimeSeconds,
            lastError: rt.lastError || "",
            retryCount: rt.retryCount || 0,
            retrying: Boolean(rt.retryTimer),
        };
    }

    function getAllRuntimeSnapshots() {
        const out = {};
        for (const slug of runtimes.keys()) {
            out[slug] = getRuntimeSnapshot(slug);
        }
        return out;
    }

    async function stopChildProcess(proc, timeoutMs = 10000) {
        if (!proc || proc.exitCode !== null || proc.killed) return;
        await new Promise((resolve) => {
            let done = false;
            const finish = () => {
                if (!done) {
                    done = true;
                    clearTimeout(killTimer);
                    resolve();
                }
            };
            proc.once("exit", finish);
            proc.kill("SIGTERM");
            const killTimer = setTimeout(() => {
                if (!done && proc.exitCode === null) {
                    try {
                        proc.kill("SIGKILL");
                    } catch (_) {}
                }
                finish();
            }, timeoutMs);
        });
    }

    async function startControlPlane() {
        if (config.adminEmail && config.adminPassword) {
            try {
                await execFileAsync(config.controlPocketBaseBin, [
                    "superuser",
                    "upsert",
                    config.adminEmail,
                    config.adminPassword,
                    `--dir=${config.controlDataDir}`,
                ]);
                console.log(`[supervisor] Bootstrapped control-panel superuser (${config.adminEmail})`);
            } catch (err) {
                console.warn(`[supervisor] Control-panel superuser bootstrap skipped/failed: ${err.message}`);
            }
        }

        const args = [
            "serve",
            `--dir=${config.controlDataDir}`,
            `--hooksDir=${path.join(config.projectRoot, "pb_hooks")}`,
            `--migrationsDir=${path.join(config.projectRoot, "pb_migrations")}`,
            `--publicDir=${path.join(config.projectRoot, "pb_public")}`,
            `--pagesDir=${path.join(config.projectRoot, "pb_pages")}`,
            `--http=127.0.0.1:${config.controlPort}`,
        ];
        if (config.viteDev) {
            args.push("--dev");
        }

        controlProc = spawn(config.controlPocketBaseBin, args, {
            env: {
                ...process.env,
                SUPERVISOR_TOKEN: config.supervisorToken,
                SUPERVISOR_PORT: String(config.supervisorPort),
                INSTANCE_PORT_START: String(config.instancePortStart),
                INSTANCE_PORT_END: String(config.instancePortEnd),
                ROUTING_MODE: config.routingMode,
                BASE_DOMAIN: config.baseDomain,
                PUBLIC_HOST: config.publicHost,
                LOCAL_IP: config.localIp || "",
            },
            stdio: ["ignore", "pipe", "pipe"],
        });

        controlProc.stdout.on("data", (chunk) => process.stdout.write(`[control] ${chunk}`));
        controlProc.stderr.on("data", (chunk) => process.stderr.write(`[control] ${chunk}`));
        controlProc.on("exit", (code, signal) => {
            if (!shuttingDown) {
                console.error(`[supervisor] Control-panel PocketBase exited unexpectedly (code=${code}, signal=${signal})`);
            }
        });

        const healthy = await waitForHttpHealth(config.controlPort, 20000);
        if (!healthy) {
            throw new Error(`Control-panel PocketBase failed healthcheck on port ${config.controlPort}`);
        }
    }

    async function stopInstance(slug) {
        const rt = runtimes.get(slug);
        clearInstanceTimers(rt);
        if (!rt || !rt.proc || rt.proc.exitCode !== null) {
            runtimes.set(slug, {
                ...(rt || { port: null, resolvedVersion: "" }),
                proc: null,
                status: "stopped",
                startedAt: null,
                lastError: "",
                intentionalStop: true,
                retryCount: 0,
                retryTimer: null,
                stableTimer: null,
            });
            return getRuntimeSnapshot(slug);
        }

        rt.intentionalStop = true;
        rt.retryCount = 0;
        appendLog(slug, "system", "Stopping PocketBase instance (SIGTERM)...");
        await stopChildProcess(rt.proc);
        rt.proc = null;
        rt.status = "stopped";
        rt.startedAt = null;
        return getRuntimeSnapshot(slug);
    }

    function scheduleStableReset(slug, runtime) {
        if (runtime.stableTimer) {
            clearTimeout(runtime.stableTimer);
        }
        runtime.stableTimer = setTimeout(() => {
            runtime.stableTimer = null;
            if (runtimes.get(slug) === runtime && runtime.status === "running") {
                runtime.retryCount = 0;
            }
        }, retryResetStableMs);
        if (typeof runtime.stableTimer.unref === "function") {
            runtime.stableTimer.unref();
        }
    }

    function scheduleCrashRetry(slug, runtime, reason) {
        if (shuttingDown || runtime.intentionalStop) return false;
        if (runtime.retryTimer) return true;

        const limit = maxCrashRetries;
        const currentRetries = runtime.retryCount || 0;
        if (currentRetries >= limit) {
            runtime.status = "error";
            runtime.lastError = reason;
            const resetMinutes = crashRetryResetMinutes;
            const resetDelayMs =
                limit > 0 && resetMinutes > 0
                    ? retryExhaustedResetMsOverride || resetMinutes * 60 * 1000
                    : 0;
            if (limit > 0) {
                appendLog(
                    slug,
                    "system",
                    resetDelayMs > 0
                        ? `Exhausted all ${limit} crash ${limit === 1 ? "retry" : "retries"}. Will reset retry counter and retry again in ${resetMinutes}m.`
                        : `Exhausted all ${limit} crash ${limit === 1 ? "retry" : "retries"}. Instance remains in error state.`
                );
            }
            if (resetDelayMs > 0) {
                if (runtime.exhaustedResetTimer) {
                    clearTimeout(runtime.exhaustedResetTimer);
                }
                runtime.exhaustedResetTimer = setTimeout(() => {
                    runtime.exhaustedResetTimer = null;
                    if (
                        shuttingDown ||
                        runtime.intentionalStop ||
                        runtimes.get(slug) !== runtime ||
                        runtime.status !== "error"
                    ) {
                        return;
                    }
                    runtime.retryCount = 0;
                    appendLog(
                        slug,
                        "system",
                        `Crash retry reset timer elapsed (${resetMinutes}m); resetting retry counter and attempting restart.`
                    );
                    scheduleCrashRetry(slug, runtime, runtime.lastError || "Crash recovery reset timer elapsed");
                }, resetDelayMs);
                if (typeof runtime.exhaustedResetTimer.unref === "function") {
                    runtime.exhaustedResetTimer.unref();
                }
            }
            syncControlStatus(slug, {
                status: "error",
                lastError: runtime.lastError,
                ...(limit > 0
                    ? {
                          auditAction: "instance.crash_limit",
                          auditDetails: `Stopped retrying after ${limit} failed ${limit === 1 ? "attempt" : "attempts"}: ${reason}`,
                      }
                    : {}),
            });
            return false;
        }

        runtime.retryCount = currentRetries + 1;
        const attempt = runtime.retryCount;
        const delayMs = Math.min(retryBaseDelayMs * Math.pow(2, attempt - 1), retryMaxDelayMs);
        runtime.status = "starting";
        runtime.lastError = reason;

        appendLog(
            slug,
            "system",
            `Instance crashed/errored (${reason}). Retrying in ${delayMs}ms (attempt ${attempt}/${limit})...`
        );
        syncControlStatus(slug, {
            status: "starting",
            lastError: runtime.lastError,
        });

        runtime.retryTimer = setTimeout(async () => {
            runtime.retryTimer = null;
            if (shuttingDown || runtime.intentionalStop || runtimes.get(slug) !== runtime) {
                return;
            }
            try {
                const snap = await startInstance({
                    slug,
                    port: runtime.port,
                    versionMode: runtime.versionMode,
                    pinnedVersion: runtime.pinnedVersion,
                    envVars: runtime.envVars,
                    _isRetry: true,
                });
                appendLog(slug, "system", `Instance recovered on retry attempt ${attempt}/${limit}.`);
                syncControlStatus(slug, {
                    status: "running",
                    resolvedVersion: snap.resolvedVersion,
                    lastError: "",
                    lastStartedAt: snap.startedAt || new Date().toISOString(),
                    auditAction: "instance.auto_restart",
                    auditDetails: `Recovered on retry attempt ${attempt}/${limit}`,
                });
            } catch (err) {
                const currentRuntime = runtimes.get(slug);
                if (currentRuntime && !shuttingDown && !currentRuntime.intentionalStop) {
                    scheduleCrashRetry(slug, currentRuntime, err?.message || "Retry start failed");
                }
            }
        }, delayMs);
        if (typeof runtime.retryTimer.unref === "function") {
            runtime.retryTimer.unref();
        }
        return true;
    }

    async function startInstance(opts) {
        const {
            slug,
            port,
            versionMode = "latest",
            pinnedVersion = "",
            envVars = {},
            autoRetry = true,
            _isRetry = false,
        } = opts;
        const instanceDir = ensureInstanceDirectories(slug);

        const existing = runtimes.get(slug);
        if (existing?.proc && existing.proc.exitCode === null) {
            return getRuntimeSnapshot(slug);
        }
        clearInstanceTimers(existing);

        const { version, binPath } = await versionManager.ensureVersionInstalled(versionMode, pinnedVersion);
        const bindHost = config.routingMode === "port" ? "0.0.0.0" : "127.0.0.1";

        const args = [
            "serve",
            `--dir=${path.join(instanceDir, "pb_data")}`,
            `--hooksDir=${path.join(instanceDir, "pb_hooks")}`,
            `--migrationsDir=${path.join(instanceDir, "pb_migrations")}`,
            `--publicDir=${path.join(instanceDir, "pb_public")}`,
            `--http=${bindHost}:${port}`,
        ];

        const runtime = {
            slug,
            port,
            versionMode,
            pinnedVersion,
            resolvedVersion: version,
            envVars: envVars && typeof envVars === "object" ? { ...envVars } : {},
            status: "starting",
            startedAt: new Date().toISOString(),
            lastError: "",
            intentionalStop: false,
            starting: true,
            retryCount: _isRetry ? existing?.retryCount || 0 : 0,
            retryTimer: null,
            stableTimer: null,
            proc: null,
        };
        runtimes.set(slug, runtime);

        appendLog(slug, "system", `Starting PocketBase v${version} on ${bindHost}:${port}...`);
        const proc = spawn(binPath, args, {
            cwd: instanceDir,
            env: buildInstanceSpawnEnv(runtime.envVars),
            stdio: ["ignore", "pipe", "pipe"],
        });
        runtime.proc = proc;

        let handledExit = false;
        const handleUnexpectedExit = (reason) => {
            if (handledExit || runtime.proc !== proc) return;
            handledExit = true;
            runtime.proc = null;
            runtime.startedAt = null;
            if (runtime.stableTimer) {
                clearTimeout(runtime.stableTimer);
                runtime.stableTimer = null;
            }
            if (runtime.intentionalStop || shuttingDown) {
                runtime.status = "stopped";
                appendLog(slug, "system", "Instance stopped.");
                return;
            }
            runtime.lastError = reason;
            appendLog(slug, "system", reason);
            if (runtime.starting) {
                runtime.status = "error";
                return;
            }
            scheduleCrashRetry(slug, runtime, reason);
        };

        proc.stdout.on("data", (chunk) => appendLog(slug, "stdout", chunk));
        proc.stderr.on("data", (chunk) => appendLog(slug, "stderr", chunk));
        proc.on("error", (err) => {
            handleUnexpectedExit(`Process error: ${err?.message || "spawn failed"}`);
        });
        proc.on("exit", (code, signal) => {
            handleUnexpectedExit(`Process exited unexpectedly (code=${code}, signal=${signal || "none"})`);
        });

        const healthy = await waitForHttpHealth(
            port,
            healthcheckTimeoutMs,
            () => !shuttingDown && !runtime.intentionalStop && proc.exitCode === null && runtime.proc === proc
        );
        if (!healthy || proc.exitCode !== null || runtime.proc !== proc) {
            runtime.status = "error";
            if (!runtime.lastError) {
                runtime.lastError = `Healthcheck timed out on port ${port}`;
            }
            handledExit = true;
            runtime.starting = false;
            runtime.proc = null;
            runtime.startedAt = null;
            await stopChildProcess(proc).catch(() => {});
            if (!_isRetry && autoRetry !== false && !runtime.intentionalStop && !shuttingDown) {
                scheduleCrashRetry(slug, runtime, runtime.lastError);
            }
            throw new Error(runtime.lastError);
        }

        runtime.starting = false;
        runtime.status = "running";
        runtime.lastError = "";
        scheduleStableReset(slug, runtime);
        return getRuntimeSnapshot(slug);
    }

    async function createInstance(opts) {
        const {
            slug,
            port,
            versionMode = "latest",
            pinnedVersion = "",
            startNow = true,
            envVars = {},
            superuserEmail = "",
            superuserPassword = "",
        } = opts;

        const instanceDir = ensureInstanceDirectories(slug);
        const { version, binPath } = await versionManager.ensureVersionInstalled(versionMode, pinnedVersion);

        const defaults = resolveDefaultSuperuserCredentials();
        const effectiveEmail = String(superuserEmail || defaults.email).trim();
        const effectivePassword = String(superuserPassword || defaults.password);

        if (effectiveEmail && effectivePassword) {
            await upsertInstanceSuperuser(binPath, path.join(instanceDir, "pb_data"), effectiveEmail, effectivePassword);
            appendLog(slug, "system", `Provisioned superuser ${effectiveEmail}.`);
        }

        if (startNow) {
            const started = await startInstance({
                slug,
                port,
                versionMode,
                pinnedVersion: versionMode === "pinned" ? version : "",
                envVars,
            });
            return { ...started, superuserEmail: effectiveEmail };
        }

        const snapshot = {
            slug,
            port,
            versionMode,
            pinnedVersion,
            resolvedVersion: version,
            envVars: envVars && typeof envVars === "object" ? { ...envVars } : {},
            status: "stopped",
            startedAt: null,
            lastError: "",
            proc: null,
        };
        runtimes.set(slug, snapshot);
        return { ...getRuntimeSnapshot(slug), superuserEmail: effectiveEmail };
    }

    async function updateInstanceSuperuser({
        slug,
        versionMode = "latest",
        pinnedVersion = "",
        email,
        password,
        previousEmail = "",
    }) {
        const cleanEmail = String(email || "").trim();
        const cleanPassword = String(password || "");
        const cleanPrev = String(previousEmail || "").trim();

        if (!cleanEmail || !cleanEmail.includes("@") || /\s/.test(cleanEmail)) {
            throw new Error("A valid superuser email is required.");
        }
        if (cleanPassword.length < 10) {
            throw new Error("Superuser password must be at least 10 characters.");
        }

        const instanceDir = resolveSafeInstanceDir(config.instancesDir, slug);
        const pbDataDir = path.join(instanceDir, "pb_data");
        fs.mkdirSync(pbDataDir, { recursive: true });

        const { binPath } = await versionManager.ensureVersionInstalled(versionMode, pinnedVersion);
        await upsertInstanceSuperuser(binPath, pbDataDir, cleanEmail, cleanPassword);

        if (cleanPrev && cleanPrev.toLowerCase() !== cleanEmail.toLowerCase()) {
            await deleteInstanceSuperuser(binPath, pbDataDir, cleanPrev);
        }

        appendLog(slug, "system", `Updated superuser credentials (${cleanEmail}).`);
        return { ok: true, slug, superuserEmail: cleanEmail };
    }

    async function restartInstance(opts) {
        await stopInstance(opts.slug);
        return startInstance(opts);
    }

    async function backupInstance(slug) {
        const instanceDir = resolveSafeInstanceDir(config.instancesDir, slug);
        const pbDataDir = path.join(instanceDir, "pb_data");
        if (!fs.existsSync(pbDataDir)) {
            throw new Error(`Instance "${slug}" has no pb_data directory to back up.`);
        }
        const backupsDir = path.join(instanceDir, "backups");
        fs.mkdirSync(backupsDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        const backupFile = `pb_data-${stamp}.tar.gz`;
        const backupPath = path.join(backupsDir, backupFile);

        await execFileAsync("tar", ["-czf", backupPath, "-C", instanceDir, "pb_data"]);
        appendLog(slug, "system", `Created backup ${backupFile}`);
        return { backupFile, backupPath };
    }

    async function deleteInstance(slug, deleteFiles = true) {
        await stopInstance(slug);
        runtimes.delete(slug);
        logBuffers.delete(slug);

        if (deleteFiles) {
            const instanceDir = resolveSafeInstanceDir(config.instancesDir, slug);
            fs.rmSync(instanceDir, { recursive: true, force: true });
        }
        return { slug, deleted: true };
    }

    async function upgradeInstanceToVersion(inst, targetVersion) {
        const slug = inst.slug;
        const previousRuntime = runtimes.get(slug);
        const wasRunning = previousRuntime?.status === "running";
        const previousVersion = previousRuntime?.resolvedVersion || inst.resolvedVersion || "";
        const envVars = inst.envVars || previousRuntime?.envVars || {};

        await versionManager.downloadAndVerify(targetVersion);
        if (wasRunning) {
            await stopInstance(slug);
        }

        const instanceDir = resolveSafeInstanceDir(config.instancesDir, slug);
        if (fs.existsSync(path.join(instanceDir, "pb_data"))) {
            await backupInstance(slug);
        }

        if (!wasRunning) {
            runtimes.set(slug, {
                ...(previousRuntime || {}),
                slug,
                port: inst.port,
                versionMode: inst.versionMode,
                pinnedVersion: inst.pinnedVersion,
                resolvedVersion: targetVersion,
                status: "stopped",
                proc: null,
            });
            return { slug, upgraded: true, status: "stopped", resolvedVersion: targetVersion };
        }

        try {
            const snap = await startInstance({
                slug,
                port: inst.port,
                versionMode: "pinned",
                pinnedVersion: targetVersion,
                envVars,
                autoRetry: false,
            });
            return { slug, upgraded: true, status: snap.status, resolvedVersion: targetVersion };
        } catch (err) {
            appendLog(slug, "system", `Upgrade to v${targetVersion} failed (${err.message}); attempting rollback.`);
            if (previousVersion) {
                await startInstance({
                    slug,
                    port: inst.port,
                    versionMode: "pinned",
                    pinnedVersion: previousVersion,
                    envVars,
                }).catch(() => {});
            }
            return {
                slug,
                upgraded: false,
                status: getRuntimeSnapshot(slug).status,
                resolvedVersion: previousVersion,
                error: err.message,
            };
        }
    }

    async function upgradeLatestInstances(instances = []) {
        const latestVersion = await versionManager.resolveLatestVersion(true);
        await versionManager.downloadAndVerify(latestVersion);
        const results = [];

        for (const inst of instances) {
            if (inst.versionMode !== "latest") continue;
            const currentResolved = runtimes.get(inst.slug)?.resolvedVersion || inst.resolvedVersion;
            if (currentResolved === latestVersion) {
                results.push({
                    slug: inst.slug,
                    upgraded: false,
                    status: getRuntimeSnapshot(inst.slug).status,
                    resolvedVersion: currentResolved,
                });
                continue;
            }
            const res = await upgradeInstanceToVersion(inst, latestVersion);
            await syncControlStatus(inst.slug, {
                status: res.status,
                resolvedVersion: res.resolvedVersion,
                lastError: res.error || "",
                ...(res.upgraded
                    ? {
                          lastUpgradedAt: new Date().toISOString(),
                          auditAction: "instance.auto_upgrade",
                          auditDetails: `Upgraded to v${res.resolvedVersion}`,
                      }
                    : {}),
            });
            results.push(res);
        }

        return { latestVersion, results };
    }

    async function reconcileBootInstances() {
        try {
            const res = await fetch(`http://127.0.0.1:${config.controlPort}/api/host/internal/bootstrap`, {
                headers: { "X-Supervisor-Token": config.supervisorToken },
            });
            if (!res.ok) {
                console.warn(`[supervisor] Bootstrap query returned HTTP ${res.status}`);
                return;
            }
            const payload = await res.json();
            if (payload?.settings && payload.settings.maxCrashRetries !== undefined) {
                setMaxCrashRetries(payload.settings.maxCrashRetries);
            }
            if (payload?.settings && payload.settings.crashRetryResetMinutes !== undefined) {
                setCrashRetryResetMinutes(payload.settings.crashRetryResetMinutes);
            }
            const instances = Array.isArray(payload?.instances) ? payload.instances : [];
            for (const inst of instances) {
                if (!shouldAutostartOnBoot(inst)) {
                    runtimes.set(inst.slug, {
                        slug: inst.slug,
                        port: inst.port,
                        versionMode: inst.versionMode,
                        pinnedVersion: inst.pinnedVersion,
                        resolvedVersion: inst.resolvedVersion,
                        status: inst.status === "error" ? "error" : "stopped",
                        proc: null,
                    });
                    continue;
                }
                try {
                    const snap = await startInstance(inst);
                    await syncControlStatus(inst.slug, {
                        status: snap.status,
                        resolvedVersion: snap.resolvedVersion,
                        lastStartedAt: snap.startedAt || new Date().toISOString(),
                        lastError: "",
                    });
                } catch (err) {
                    console.error(`[supervisor] Failed to autostart ${inst.slug}:`, err.message);
                    const snap = getRuntimeSnapshot(inst.slug);
                    if (snap.status !== "starting") {
                        await syncControlStatus(inst.slug, {
                            status: "error",
                            lastError: err.message,
                        });
                    }
                }
            }
        } catch (err) {
            console.warn(`[supervisor] Failed to reconcile boot instances: ${err.message}`);
        }
    }

    async function shutdownAll() {
        shuttingDown = true;
        const slugs = Array.from(runtimes.keys());
        await Promise.allSettled(slugs.map((slug) => stopInstance(slug)));
        if (controlProc && controlProc.exitCode === null) {
            await stopChildProcess(controlProc, 10000);
        }
    }

    return {
        getLogs,
        subscribeLogs,
        getRuntimeSnapshot,
        getAllRuntimeSnapshots,
        getMaxCrashRetries,
        setMaxCrashRetries,
        getCrashRetryResetMinutes,
        setCrashRetryResetMinutes,
        startControlPlane,
        reconcileBootInstances,
        createInstance,
        updateInstanceSuperuser,
        startInstance,
        stopInstance,
        restartInstance,
        backupInstance,
        deleteInstance,
        upgradeInstanceToVersion,
        upgradeLatestInstances,
        shutdownAll,
    };
}

module.exports = {
    shouldAutostartOnBoot,
    createProcessManager,
};
