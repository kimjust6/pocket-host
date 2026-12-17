#!/usr/bin/env node

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { bumpPatchVersion } = require("./bump-patch");

const rootDir = path.resolve(__dirname, "..");

function loadEnvFile() {
    const envPath = path.join(rootDir, ".env");
    if (!fs.existsSync(envPath)) return {};
    try {
        const dotenv = require("dotenv");
        return dotenv.parse(fs.readFileSync(envPath, "utf8"));
    } catch (_) {
        return {};
    }
}

const dotEnv = loadEnvFile();
const getEnv = (key) => String(process.env[key] ?? dotEnv[key] ?? "").trim();

const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";

function parseArgs(argv) {
    const opts = {
        image: "",
        tags: [],
        platform: getEnv("DOCKER_PLATFORM"),
        noLatest: getEnv("DOCKER_PUSH_LATEST") === "false",
        skipCheck: false,
        dryRun: false,
    };

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === "--dry-run") {
            opts.dryRun = true;
        } else if (arg === "--skip-check") {
            opts.skipCheck = true;
        } else if (arg === "--no-latest") {
            opts.noLatest = true;
        } else if (arg === "--tag" || arg === "-t") {
            const val = argv[++i];
            if (!val) throw new Error(`${arg} requires a value`);
            opts.tags.push(val);
        } else if (arg === "--platform") {
            const val = argv[++i];
            if (!val) throw new Error("--platform requires a value");
            opts.platform = val;
        } else if (!arg.startsWith("-") && !opts.image) {
            opts.image = arg;
        } else {
            throw new Error(`Unknown argument: ${arg}`);
        }
    }

    return opts;
}

function resolveRepositoryAndTags(opts, version) {
    let repo = opts.image || getEnv("DOCKER_IMAGE");
    const explicitTags = [...opts.tags];

    if (repo && repo.includes(":")) {
        const lastColon = repo.lastIndexOf(":");
        const lastSlash = repo.lastIndexOf("/");
        if (lastColon > lastSlash) {
            explicitTags.push(repo.slice(lastColon + 1));
            repo = repo.slice(0, lastColon);
        }
    }

    if (!repo) {
        const username = getEnv("DOCKERHUB_USERNAME") || getEnv("DOCKER_USERNAME");
        const imageName = getEnv("DOCKER_IMAGE_NAME") || pkg.name || "pocket-host";
        repo = username ? `${username}/${imageName}` : "mletemps/pocket-host";
    }

    const envTag = getEnv("DOCKER_TAG");
    if (explicitTags.length === 0) {
        explicitTags.push(envTag || version || "latest");
    }

    const tagSet = new Set(explicitTags);
    if (!opts.noLatest) {
        tagSet.add("latest");
    }

    return {
        repo,
        fullRefs: [...tagSet].map((tag) => `${repo}:${tag}`),
    };
}

function run(cmd, args, options = {}) {
    const { dryRun = false, ...execOpts } = options;
    const display = `${cmd} ${args.join(" ")}`;
    console.log(`> ${display}`);
    if (dryRun) return;
    execFileSync(cmd, args, { cwd: rootDir, stdio: "inherit", ...execOpts });
}

function assertDockerIgnoreSafe() {
    const dockerIgnorePath = path.join(rootDir, ".dockerignore");
    if (!fs.existsSync(dockerIgnorePath)) {
        throw new Error(".dockerignore is missing; refusing to build Docker image without env exclusions.");
    }
    const lines = fs
        .readFileSync(dockerIgnorePath, "utf8")
        .split(/\r?\n/)
        .map((l) => l.trim());
    if (!lines.includes(".env") || !lines.includes(".env.*")) {
        throw new Error(".dockerignore must exclude .env and .env.* before building.");
    }
}

function assertDockerDaemonReady() {
    try {
        execFileSync("docker", ["info"], { cwd: rootDir, stdio: "ignore" });
    } catch (_) {
        throw new Error(
            "Cannot connect to the Docker daemon (unix:///var/run/docker.sock). " +
                "Ensure Docker is running and your user has permission (e.g. `sudo usermod -aG docker $USER && newgrp docker`)."
        );
    }
}

function main() {
    assertDockerIgnoreSafe();
    const opts = parseArgs(process.argv.slice(2));

    if (!opts.skipCheck) {
        run(npmBin, ["run", "check"], { dryRun: opts.dryRun });
    }

    if (!opts.dryRun) {
        assertDockerDaemonReady();
    }

    const pkgPath = path.join(rootDir, "package.json");
    const lockPath = path.join(rootDir, "package-lock.json");
    const originalPkg = !opts.dryRun ? fs.readFileSync(pkgPath, "utf8") : null;
    const originalLock = !opts.dryRun && fs.existsSync(lockPath) ? fs.readFileSync(lockPath, "utf8") : null;

    const { previous, next } = bumpPatchVersion(rootDir, { dryRun: opts.dryRun });
    console.log(`> version bump: ${previous} -> ${next}${opts.dryRun ? " (dry-run)" : ""}`);

    let reverted = false;
    function restoreVersionFiles() {
        if (opts.dryRun || reverted) return;
        reverted = true;
        if (originalPkg !== null) fs.writeFileSync(pkgPath, originalPkg);
        if (originalLock !== null) fs.writeFileSync(lockPath, originalLock);
        console.log(`> reverted version back to ${previous}`);
    }

    const onSignal = (sig) => {
        restoreVersionFiles();
        process.exit(sig === "SIGINT" ? 130 : 143);
    };
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);

    try {
        const { fullRefs } = resolveRepositoryAndTags(opts, next);
        const username = getEnv("DOCKERHUB_USERNAME") || getEnv("DOCKER_USERNAME");
        const token = getEnv("DOCKERHUB_TOKEN") || getEnv("DOCKER_PASSWORD");

        if (username && token) {
            console.log(`> docker login -u ${username} --password-stdin`);
            if (!opts.dryRun) {
                execFileSync("docker", ["login", "-u", username, "--password-stdin"], {
                    cwd: rootDir,
                    input: `${token}\n`,
                    stdio: ["pipe", "inherit", "inherit"],
                });
            }
        }

        const tagArgs = fullRefs.flatMap((ref) => ["-t", ref]);

        if (opts.platform) {
            run("docker", ["buildx", "build", "--platform", opts.platform, ...tagArgs, "--push", "."], {
                dryRun: opts.dryRun,
            });
        } else {
            run("docker", ["build", ...tagArgs, "."], { dryRun: opts.dryRun });
            for (const ref of fullRefs) {
                run("docker", ["push", ref], { dryRun: opts.dryRun });
            }
        }

        console.log(`\nDone! Pushed: ${fullRefs.join(", ")}`);
    } catch (err) {
        restoreVersionFiles();
        throw err;
    } finally {
        process.off("SIGINT", onSignal);
        process.off("SIGTERM", onSignal);
    }
}

try {
    main();
} catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
}
