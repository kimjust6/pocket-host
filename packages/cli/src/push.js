const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline/promises");
const { execFileSync } = require("node:child_process");
const SftpClient = require("ssh2-sftp-client");
const { PROJECT_RC_FILE, resolveConnection, writeProjectConfig } = require("./config.js");

try {
    require("dotenv").config();
} catch (_) { }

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
]);

/**
 * Parse CLI arguments for the `push` command.
 * @param {string[]} argv
 * @param {string} [cwd]
 */
function parseArgs(argv, cwd = process.cwd()) {
    const args = argv[0] === "push" || argv[0] === "deploy" ? argv.slice(1) : argv;
    let configPath = "";
    for (let i = 0; i < args.length; i++) {
        if ((args[i] === "--config" || args[i] === "-c") && i + 1 < args.length) {
            configPath = args[i + 1].trim();
            i += 1;
        }
    }

    const base = resolveConnection({ configPath }, cwd);
    const cfg = base.projectConfig || {};
    const opts = {
        dir: base.dir,
        slug: base.slug,
        host: base.host,
        port: base.port,
        user: base.user,
        password: base.password,
        keyPath: base.keyPath,
        httpUrl: process.env.POCKETHOST_URL || base.httpUrl || "",
        configPath: base.configPath || "",
        restart: Boolean(cfg.restart),
        skipBuild: Boolean(cfg.skipBuild),
        skipDeps: Boolean(cfg.skipDeps),
        clean: Boolean(cfg.clean),
        prune: cfg.prune !== undefined ? Boolean(cfg.prune) : true,
        includeEnv: Boolean(cfg.includeEnv),
        dryRun: false,
        help: false,
    };

    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        const next = () => {
            if (i + 1 >= args.length) throw new Error(`Missing value for ${arg}`);
            return args[++i];
        };

        switch (arg) {
            case "--config":
            case "-c":
                opts.configPath = path.resolve(cwd, next().trim());
                break;
            case "--dir":
            case "-d":
                opts.dir = path.resolve(cwd, next());
                break;
            case "--slug":
            case "-s":
                opts.slug = next().trim().toLowerCase();
                break;
            case "--host":
            case "-h":
                opts.host = next().trim();
                break;
            case "--port":
            case "-p":
                opts.port = Number(next());
                break;
            case "--user":
            case "-u":
                opts.user = next().trim();
                break;
            case "--password":
                opts.password = next();
                break;
            case "--key":
            case "-i":
                opts.keyPath = path.resolve(next());
                break;
            case "--http-url":
                opts.httpUrl = next().trim().replace(/\/+$/, "");
                break;
            case "--restart":
                opts.restart = true;
                break;
            case "--skip-build":
                opts.skipBuild = true;
                break;
            case "--skip-deps":
                opts.skipDeps = true;
                break;
            case "--clean":
                opts.clean = true;
                break;
            case "--no-prune":
                opts.prune = false;
                break;
            case "--include-env":
                opts.includeEnv = true;
                break;
            case "--dry-run":
                opts.dryRun = true;
                break;
            case "--help":
                opts.help = true;
                break;
            default:
                throw new Error(`Unknown option: ${arg}`);
        }
    }
    return opts;
}

function printHelp(binName = "mlt-cli push") {
    console.log(`Usage: ${binName} --slug <instance-slug> [options]

Build a PocketPages project for production, stage runtime files & production
node_modules, and push via SFTP to a PocketHost instance (/<slug>).

Options:
  -s, --slug <slug>        Target PocketHost instance slug (required unless in .pockethostrc.json)
  -d, --dir <path>         PocketPages project directory (default: config dir or cwd)
  -c, --config <path>      Path to .pockethostrc.json config file (env: POCKETHOST_CONFIG)
  -h, --host <host>        PocketHost SFTP host (default: 127.0.0.1)
  -p, --port <port>        PocketHost SFTP port (default: 2222)
  -u, --user <email>       Superuser email or SFTP_USER (env: POCKETHOST_USER)
      --password <pass>    Password (env: POCKETHOST_PASS or ADMIN_PASSWORD)
  -i, --key <path>         SSH private key path (env: POCKETHOST_SSH_KEY)
      --http-url <url>     Control Panel URL for --restart (default: http://<host>:8080)
      --restart            Restart the target instance after upload
      --clean              Remove remote pb_hooks/pb_public/pb_migrations/node_modules before upload
      --no-prune           Keep remote files that are no longer in the staged bundle (pruning is on by default)
      --skip-build         Skip running "npm run build"
      --skip-deps          Skip bundling production node_modules
      --include-env        Include .env file in the uploaded bundle
      --dry-run            Build & stage locally without connecting over SFTP
      --help               Show this help message`);
}

function runNpm(args, cwd) {
    const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";
    execFileSync(npmBin, args, { cwd, stdio: "inherit" });
}

function copyFilteredDir(srcDir, dstDir, filterFn = () => true) {
    if (!fs.existsSync(srcDir)) return;
    fs.mkdirSync(dstDir, { recursive: true });
    for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
        const srcPath = path.join(srcDir, entry.name);
        const dstPath = path.join(dstDir, entry.name);
        if (!filterFn(srcPath, entry)) continue;
        if (entry.isDirectory()) {
            copyFilteredDir(srcPath, dstPath, filterFn);
        } else if (entry.isSymbolicLink()) {
            const real = fs.realpathSync(srcPath);
            const stat = fs.statSync(real);
            if (stat.isDirectory()) {
                copyFilteredDir(real, dstPath, filterFn);
            } else {
                fs.copyFileSync(real, dstPath);
            }
        } else if (entry.isFile()) {
            fs.copyFileSync(srcPath, dstPath);
        }
    }
}

function countFilesAndBytes(dir) {
    let files = 0;
    let bytes = 0;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            const sub = countFilesAndBytes(full);
            files += sub.files;
            bytes += sub.bytes;
        } else if (entry.isFile()) {
            files += 1;
            bytes += fs.statSync(full).size;
        }
    }
    return { files, bytes };
}

function countDirectories(dir) {
    let dirs = 1;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
            dirs += countDirectories(path.join(dir, entry.name));
        }
    }
    return dirs;
}

/**
 * Create a lightweight single-line TTY progress reporter that clears cleanly
 * around log lines and degrades to plain line logging when not attached to a TTY.
 * @param {{ total: number, stream?: NodeJS.WriteStream, width?: number, formatDetails?: (state: Record<string, any>, clamped: number, total: number) => string }} opts
 */
function createProgressReporter({ total, stream = process.stdout, width = 20, formatDetails = null }) {
    const safeTotal = Math.max(1, total || 1);
    let active = false;
    let lastState = { current: 0, pruned: 0, label: "" };
    const format =
        typeof formatDetails === "function"
            ? formatDetails
            : (state, clamped, totalCount) => `(${clamped}/${totalCount} dirs, ${state.pruned} pruned)`;

    function render(state) {
        if (!stream.isTTY) return;
        const clamped = Math.min(state.current, safeTotal);
        const ratio = clamped / safeTotal;
        const filled = Math.round(ratio * width);
        const bar = `${"█".repeat(filled)}${"░".repeat(width - filled)}`;
        const pct = Math.round(ratio * 100);
        const prefix = `[push] [${bar}] ${String(pct).padStart(3, " ")}% ${format(state, clamped, safeTotal)}`;
        const cols = stream.columns || 100;
        const maxLabel = Math.max(0, cols - prefix.length - 2);
        let suffix = "";
        if (maxLabel > 4 && state.label) {
            suffix =
                state.label.length > maxLabel
                    ? ` …${state.label.slice(-(maxLabel - 2))}`
                    : ` ${state.label}`;
        }
        stream.write(`\r\x1b[K${prefix}${suffix}`);
        active = true;
    }

    return {
        update(state) {
            lastState = { ...lastState, ...state };
            render(lastState);
        },
        log(message) {
            if (active && stream.isTTY) {
                stream.write("\r\x1b[K");
                active = false;
            }
            console.log(message);
            if (stream.isTTY) {
                render(lastState);
            }
        },
        finish() {
            if (active && stream.isTTY) {
                stream.write("\r\x1b[K");
                active = false;
            }
        },
    };
}

/**
 * Build and stage a PocketPages project into a temporary bundle directory.
 * @param {string} projectDir
 * @param {{ skipBuild?: boolean, skipDeps?: boolean, includeEnv?: boolean }} [opts]
 * @returns {{ stagingDir: string, stats: { files: number, bytes: number } }}
 */
function stagePocketPagesBundle(projectDir, opts = {}) {
    const absProject = path.resolve(projectDir);
    const pbHooksDir = path.join(absProject, "pb_hooks");
    if (!fs.existsSync(pbHooksDir)) {
        throw new Error(`No pb_hooks directory found in ${absProject}. Is this a PocketPages project?`);
    }

    const pkgPath = path.join(absProject, "package.json");
    const pkg = fs.existsSync(pkgPath) ? JSON.parse(fs.readFileSync(pkgPath, "utf8")) : null;

    if (!opts.skipBuild && pkg?.scripts?.build) {
        console.log(`[push] Building production assets in ${absProject}...`);
        runNpm(["run", "build"], absProject);
    }

    const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), "pockethost-bundle-"));
    try {
        console.log(`[push] Staging production bundle in ${stagingDir}...`);
        copyFilteredDir(pbHooksDir, path.join(stagingDir, "pb_hooks"));

        const migrationsDir = path.join(absProject, "pb_migrations");
        if (fs.existsSync(migrationsDir)) {
            copyFilteredDir(migrationsDir, path.join(stagingDir, "pb_migrations"), (_p, entry) => {
                return !/\.db(-wal|-shm)?$/i.test(entry.name);
            });
        }

        const publicDir = path.join(absProject, "pb_public");
        if (fs.existsSync(publicDir)) {
            copyFilteredDir(publicDir, path.join(stagingDir, "pb_public"));
        }

        if (pkg) {
            fs.copyFileSync(pkgPath, path.join(stagingDir, "package.json"));
            const lockPath = path.join(absProject, "package-lock.json");
            if (fs.existsSync(lockPath)) {
                fs.copyFileSync(lockPath, path.join(stagingDir, "package-lock.json"));
            }
        }

        if (opts.includeEnv) {
            const envPath = path.join(absProject, ".env");
            if (fs.existsSync(envPath)) {
                fs.copyFileSync(envPath, path.join(stagingDir, ".env"));
            }
        }

        const hasProdDeps = pkg?.dependencies && Object.keys(pkg.dependencies).length > 0;
        if (!opts.skipDeps && hasProdDeps) {
            const hasLock = fs.existsSync(path.join(stagingDir, "package-lock.json"));
            try {
                console.log("[push] Installing production-only node_modules...");
                runNpm([hasLock ? "ci" : "install", "--omit=dev", "--ignore-scripts"], stagingDir);
            } catch (err) {
                const localModules = path.join(absProject, "node_modules");
                if (fs.existsSync(localModules)) {
                    console.warn(
                        `[push] Production npm install failed (${err.message}); falling back to copying local node_modules.`
                    );
                    copyFilteredDir(localModules, path.join(stagingDir, "node_modules"), (_p, entry) => {
                        return entry.name !== ".cache" && entry.name !== ".vite";
                    });
                } else {
                    throw err;
                }
            }
        }

        const stats = countFilesAndBytes(stagingDir);
        return { stagingDir, stats };
    } catch (err) {
        fs.rmSync(stagingDir, { recursive: true, force: true });
        throw err;
    }
}

const PROTECTED_REMOTE_DIRS = new Set(["pb_data", "backups"]);

/**
 * Recursively remove remote files/directories that do not exist in `localDir`.
 * Never touches top-level `pb_data/` or `backups/`.
 * @param {import("ssh2-sftp-client")} sftp
 * @param {string} remoteDir
 * @param {string} localDir
 * @param {{ isRoot?: boolean, onDirCheck?: (remoteDir: string, entryCount: number) => void, onPrune?: (remotePath: string, isDir: boolean) => void }} [opts]
 * @returns {Promise<number>} number of pruned entries
 */
async function pruneRemoteStale(sftp, remoteDir, localDir, opts = {}) {
    const isRoot = opts.isRoot !== false;
    const onDirCheck = typeof opts.onDirCheck === "function" ? opts.onDirCheck : null;
    const onPrune =
        typeof opts.onPrune === "function"
            ? opts.onPrune
            : (remotePath, isDir) => console.log(`[push] Pruning ${remotePath}${isDir ? "/" : ""}`);

    const entries = await sftp.list(remoteDir);
    if (onDirCheck) {
        onDirCheck(remoteDir, entries.length);
    }
    let pruned = 0;

    for (const entry of entries) {
        if (isRoot && PROTECTED_REMOTE_DIRS.has(entry.name)) {
            continue;
        }
        const remotePath = `${remoteDir}/${entry.name}`;
        const localPath = path.join(localDir, entry.name);
        const existsLocally = fs.existsSync(localPath);

        if (!existsLocally) {
            const isDir = entry.type === "d";
            onPrune(remotePath, isDir);
            if (isDir) {
                await sftp.rmdir(remotePath, true);
            } else {
                await sftp.delete(remotePath);
            }
            pruned += 1;
            continue;
        }

        const localIsDir = fs.statSync(localPath).isDirectory();
        const remoteIsDir = entry.type === "d";
        if (remoteIsDir !== localIsDir) {
            onPrune(remotePath, remoteIsDir);
            if (remoteIsDir) {
                await sftp.rmdir(remotePath, true);
            } else {
                await sftp.delete(remotePath);
            }
            pruned += 1;
            continue;
        }

        if (remoteIsDir && localIsDir) {
            pruned += await pruneRemoteStale(sftp, remotePath, localPath, {
                isRoot: false,
                onDirCheck,
                onPrune,
            });
        }
    }

    return pruned;
}

/**
 * Upload all staged files and directories over SFTP while reporting overall
 * file and byte progress (including nested files inside `node_modules/`).
 * @param {import("ssh2-sftp-client")} sftp
 * @param {string} stagingDir
 * @param {string} remoteRoot
 * @param {{ files: number, bytes: number }} [stats]
 * @param {{ stream?: NodeJS.WriteStream }} [opts]
 */
async function uploadStagedBundle(sftp, stagingDir, remoteRoot, stats = null, opts = {}) {
    const totals = stats || countFilesAndBytes(stagingDir);
    const totalFiles = Math.max(1, totals.files || 0);
    const totalBytes = Math.max(0, totals.bytes || 0);
    const stream = opts.stream || process.stdout;

    const progress = createProgressReporter({
        total: totalFiles,
        stream,
        formatDetails(state, clamped, safeTotal) {
            const uploadedMb = (state.bytes / (1024 * 1024)).toFixed(1);
            const totalMb = (state.totalBytes / (1024 * 1024)).toFixed(1);
            return `(${clamped}/${safeTotal} files, ${uploadedMb}/${totalMb} MB)`;
        },
    });

    let uploadedFiles = 0;
    let uploadedBytes = 0;
    let lastMilestonePct = 0;

    const recordFile = (localPath) => {
        uploadedFiles += 1;
        if (localPath) {
            try {
                uploadedBytes += fs.statSync(localPath).size;
            } catch (_) {}
        }
        const relPath = localPath ? path.relative(stagingDir, localPath).replace(/\\/g, "/") : "";
        progress.update({
            current: uploadedFiles,
            bytes: uploadedBytes,
            totalBytes,
            label: relPath,
        });
        if (!stream.isTTY) {
            const pct = Math.min(100, Math.round((uploadedFiles / totalFiles) * 100));
            if (pct >= lastMilestonePct + 20 || uploadedFiles === totalFiles) {
                lastMilestonePct = pct;
                const uploadedMb = (uploadedBytes / (1024 * 1024)).toFixed(1);
                const totalMb = (totalBytes / (1024 * 1024)).toFixed(1);
                console.log(`[push] Upload progress: ${pct}% (${uploadedFiles}/${totalFiles} files, ${uploadedMb}/${totalMb} MB)`);
            }
        }
    };

    const onUpload = (info) => recordFile(info?.source);
    if (typeof sftp.on === "function") {
        sftp.on("upload", onUpload);
    }

    try {
        for (const entry of fs.readdirSync(stagingDir, { withFileTypes: true })) {
            const localPath = path.join(stagingDir, entry.name);
            const remotePath = `${remoteRoot}/${entry.name}`;
            if (entry.isDirectory()) {
                progress.log(`[push] Uploading directory ${entry.name}/...`);
                await sftp.uploadDir(localPath, remotePath);
            } else if (entry.isFile()) {
                progress.log(`[push] Uploading ${entry.name}...`);
                await sftp.fastPut(localPath, remotePath);
                recordFile(localPath);
            }
        }
    } finally {
        if (typeof sftp.removeListener === "function") {
            sftp.removeListener("upload", onUpload);
        }
        progress.finish();
    }
}

async function restartRemoteInstance(httpUrl, slug, user, password) {
    const authRes = await fetch(`${httpUrl}/api/collections/_superusers/auth-with-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identity: user, password }),
    });
    const authData = await authRes.json().catch(() => null);
    if (!authRes.ok || !authData?.token) {
        throw new Error(`Control-panel login failed (${authRes.status}): ${authData?.message || "unauthorized"}`);
    }

    const restartRes = await fetch(`${httpUrl}/api/host/instances/${encodeURIComponent(slug)}/restart`, {
        method: "POST",
        headers: {
            Authorization: `Bearer ${authData.token}`,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
    });
    const restartData = await restartRes.json().catch(() => null);
    if (!restartRes.ok) {
        throw new Error(`Restart failed (${restartRes.status}): ${restartData?.error || "unknown error"}`);
    }
    return restartData;
}

function isValidSlug(slug) {
    return Boolean(slug && SLUG_REGEX.test(slug) && !RESERVED_SLUGS.has(slug));
}

/**
 * Prompt interactively for missing/invalid push configuration and persist it to `.pockethostrc.json`.
 * @param {ReturnType<typeof parseArgs>} opts
 * @param {{ ask?: (q: string) => Promise<string>, cwd?: string }} [ctx]
 */
async function promptAndSaveConfig(opts, ctx = {}) {
    const cwd = path.resolve(ctx.cwd || process.cwd());
    const targetConfigPath = opts.configPath || path.join(cwd, PROJECT_RC_FILE);
    const configBaseDir = path.dirname(targetConfigPath);

    let rl = null;
    const ask =
        ctx.ask ||
        (async (q) => {
            if (!rl) {
                rl = readline.createInterface({ input: process.stdin, output: process.stdout });
            }
            return rl.question(q);
        });

    const askText = async (label, defaultVal = "") => {
        const suffix = defaultVal !== "" ? ` (${defaultVal})` : "";
        const answer = (await ask(`${label}${suffix}: `)).trim();
        return answer !== "" ? answer : defaultVal;
    };

    const askBool = async (label, defaultVal = false) => {
        const hint = defaultVal ? "Y/n" : "y/N";
        const answer = (await ask(`${label} [${hint}]: `)).trim().toLowerCase();
        if (!answer) return defaultVal;
        return answer === "y" || answer === "yes" || answer === "true" || answer === "1";
    };

    try {
        console.log("[push] No valid configuration found. Enter deployment settings:");

        const defaultSlug = isValidSlug(opts.slug)
            ? opts.slug
            : path
                .basename(opts.dir || cwd)
                .toLowerCase()
                .replace(/[^a-z0-9-]+/g, "-")
                .replace(/^-+|-+$/g, "");

        let slug = "";
        for (let attempt = 0; attempt < 3; attempt++) {
            const candidate = (await askText("Instance slug", defaultSlug)).trim().toLowerCase();
            if (isValidSlug(candidate)) {
                slug = candidate;
                break;
            }
            console.log(
                `[push] Invalid or reserved slug "${candidate}". Must match ${SLUG_REGEX} and not be reserved.`
            );
        }
        if (!isValidSlug(slug)) {
            throw new Error(`A valid non-reserved --slug is required (got "${slug}").`);
        }

        const relDir = path.relative(configBaseDir, opts.dir || cwd) || ".";
        const dirInput = await askText("Project directory", relDir);
        const resolvedDir = path.resolve(configBaseDir, dirInput);

        const host = await askText("SFTP host", opts.host || "127.0.0.1");
        const portRaw = await askText("SFTP port", String(opts.port || 2222));
        const port = Number(portRaw);
        if (!Number.isInteger(port) || port <= 0) {
            throw new Error(`Invalid SFTP port: ${portRaw}`);
        }

        const defaultHttpUrl = opts.httpUrl || `http://${host}:8080`;
        const httpUrl = (await askText("Control Panel URL", defaultHttpUrl)).replace(/\/+$/, "");
        const restart = await askBool("Restart instance after upload?", Boolean(opts.restart));
        const clean = await askBool("Clean remote directories before upload?", Boolean(opts.clean));

        const savedPath = writeProjectConfig(
            targetConfigPath,
            {
                slug,
                dir: dirInput,
                host,
                port,
                httpUrl,
                restart,
                clean,
            },
            { merge: true }
        );

        opts.slug = slug;
        opts.dir = resolvedDir;
        opts.host = host;
        opts.port = port;
        opts.httpUrl = httpUrl;
        opts.restart = restart;
        opts.clean = clean;
        opts.configPath = savedPath;

        console.log(`[push] Saved configuration to ${savedPath}`);
        return opts;
    } finally {
        if (rl) rl.close();
    }
}

/**
 * Execute the push workflow with CLI arguments.
 * @param {string[]} argv
 * @param {{ binName?: string, ask?: (q: string) => Promise<string>, cwd?: string }} [ctx]
 */
async function runPush(argv = process.argv.slice(2), ctx = {}) {
    const cwd = ctx.cwd || process.cwd();
    const opts = parseArgs(argv, cwd);
    if (opts.help) {
        printHelp(ctx.binName);
        return;
    }

    const interactive = Boolean(ctx.ask || (process.stdin.isTTY && process.stdout.isTTY));
    const missingOrInvalidConfig = !isValidSlug(opts.slug) || !fs.existsSync(opts.dir);

    if (missingOrInvalidConfig && interactive) {
        await promptAndSaveConfig(opts, { ask: ctx.ask, cwd });
    }

    if (!isValidSlug(opts.slug)) {
        throw new Error(`A valid non-reserved --slug is required (got "${opts.slug}").`);
    }

    const { stagingDir, stats } = stagePocketPagesBundle(opts.dir, {
        skipBuild: opts.skipBuild,
        skipDeps: opts.skipDeps,
        includeEnv: opts.includeEnv,
    });

    try {
        const mb = (stats.bytes / (1024 * 1024)).toFixed(2);
        console.log(`[push] Staged ${stats.files} files (${mb} MB).`);

        if (opts.dryRun) {
            console.log("[push] Dry run complete; skipping SFTP upload.");
            return;
        }

        if (!opts.user) {
            throw new Error("SFTP username is required (--user or POCKETHOST_USER / ADMIN_EMAIL).");
        }
        if (!opts.password && !opts.keyPath) {
            throw new Error("Provide --password or --key (or POCKETHOST_PASS / POCKETHOST_SSH_KEY).");
        }

        const sftp = new SftpClient();
        const connectCfg = {
            host: opts.host,
            port: opts.port,
            username: opts.user,
            ...(opts.password ? { password: opts.password } : {}),
            ...(opts.keyPath ? { privateKey: fs.readFileSync(opts.keyPath) } : {}),
        };

        console.log(`[push] Connecting to sftp://${opts.user}@${opts.host}:${opts.port}/${opts.slug} ...`);
        await sftp.connect(connectCfg);
        try {
            const remoteRoot = `/${opts.slug}`;
            console.log(`[push] Connected. Verifying remote instance "${remoteRoot}"...`);
            const exists = await sftp.exists(remoteRoot);
            if (!exists) {
                throw new Error(
                    `Remote instance "${opts.slug}" does not exist on PocketHost. Create it in the UI first.`
                );
            }

            if (opts.clean) {
                for (const sub of ["pb_hooks", "pb_public", "pb_migrations", "node_modules"]) {
                    const target = `${remoteRoot}/${sub}`;
                    if (await sftp.exists(target)) {
                        console.log(`[push] Cleaning remote ${target}...`);
                        await sftp.rmdir(target, true);
                    }
                }
            } else if (opts.prune) {
                console.log("[push] Checking remote files to prune...");
                const totalDirs = countDirectories(stagingDir);
                const progress = createProgressReporter({ total: totalDirs });
                let checkedDirs = 0;
                let prunedCount = 0;
                const pruned = await pruneRemoteStale(sftp, remoteRoot, stagingDir, {
                    isRoot: true,
                    onDirCheck(dir) {
                        checkedDirs += 1;
                        progress.update({ current: checkedDirs, pruned: prunedCount, label: dir });
                    },
                    onPrune(remotePath, isDir) {
                        prunedCount += 1;
                        progress.log(`[push] Pruning ${remotePath}${isDir ? "/" : ""}`);
                        progress.update({ current: checkedDirs, pruned: prunedCount, label: remotePath });
                    },
                });
                progress.finish();
                if (pruned > 0) {
                    console.log(`[push] Pruned ${pruned} stale remote item(s).`);
                } else {
                    console.log("[push] No stale remote files to prune.");
                }
            }

            await uploadStagedBundle(sftp, stagingDir, remoteRoot, stats);
            console.log(`[push] Upload complete to /data/instances/${opts.slug}/.`);
        } finally {
            await sftp.end();
        }

        if (opts.restart) {
            const httpUrl = opts.httpUrl || `http://${opts.host}:8080`;
            console.log(`[push] Restarting instance "${opts.slug}" via ${httpUrl}...`);
            await restartRemoteInstance(httpUrl, opts.slug, opts.user, opts.password);
            console.log(`[push] Instance "${opts.slug}" restarted.`);
        }
    } finally {
        fs.rmSync(stagingDir, { recursive: true, force: true });
    }
}

module.exports = {
    SLUG_REGEX,
    RESERVED_SLUGS,
    parseArgs,
    printHelp,
    stagePocketPagesBundle,
    countDirectories,
    createProgressReporter,
    pruneRemoteStale,
    promptAndSaveConfig,
    uploadStagedBundle,
    runPush,
};
