const fs = require("node:fs");
const path = require("node:path");
const SftpClient = require("ssh2-sftp-client");
const { parseCommonFlags } = require("../api.js");
const { saveCredentialsToEnv } = require("../config.js");
const { isInteractiveTty, promptMissingCredentials, repromptCredentials, isSftpAuthError } = require("../prompt.js");

function requireSftpAuth(conn) {
    if (!conn.slug) {
        throw new Error("Instance slug is required (--slug <slug> or run \"mlt-cli link <slug>\").");
    }
    if (!conn.user) {
        throw new Error("SFTP username is required (--user, POCKETHOST_USER, or run \"mlt-cli login\").");
    }
    if (!conn.password && !conn.keyPath) {
        throw new Error("Provide --password or --key (or POCKETHOST_PASS / POCKETHOST_SSH_KEY).");
    }
}

async function withSftp(conn, fn) {
    const wasMissing = !conn.user || (!conn.password && !conn.keyPath);
    if (conn.slug) {
        await promptMissingCredentials(conn);
    }
    requireSftpAuth(conn);
    const sftp = new SftpClient();
    const buildConnectCfg = () => ({
        host: conn.host,
        port: conn.port,
        username: conn.user,
        ...(conn.password ? { password: conn.password } : {}),
        ...(conn.keyPath ? { privateKey: fs.readFileSync(path.resolve(conn.keyPath)) } : {}),
    });

    try {
        await sftp.connect(buildConnectCfg());
        if (wasMissing && conn.user && conn.password) {
            saveCredentialsToEnv(conn.user, conn.password, conn.dir || process.cwd());
        }
    } catch (err) {
        if (!isSftpAuthError(err) || !isInteractiveTty()) {
            throw err;
        }
        console.warn(`[sftp] Authentication failed (${err.message}). Please enter valid credentials.`);
        await repromptCredentials(conn);
        await sftp.connect(buildConnectCfg());
        if (conn.user && conn.password) {
            saveCredentialsToEnv(conn.user, conn.password, conn.dir || process.cwd());
        }
    }
    try {
        return await fn(sftp);
    } finally {
        await sftp.end();
    }
}

async function listRecursive(sftp, remoteDir, prefix = "") {
    const entries = await sftp.list(remoteDir);
    const out = [];
    for (const entry of entries) {
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        const isDir = entry.type === "d";
        out.push({ path: isDir ? `${rel}/` : rel, size: entry.size, type: entry.type });
        if (isDir) {
            const sub = await listRecursive(sftp, `${remoteDir}/${entry.name}`, rel);
            out.push(...sub);
        }
    }
    return out;
}

async function cmdFiles(argv) {
    const { conn, rest } = parseCommonFlags(argv);
    let recursive = false;
    let subPath = "";

    for (const arg of rest) {
        if (arg === "-r" || arg === "--recursive") {
            recursive = true;
        } else if (!arg.startsWith("-") && !subPath) {
            subPath = arg.replace(/^\/+/, "");
        } else {
            throw new Error(`Unknown option: ${arg}`);
        }
    }

    await withSftp(conn, async (sftp) => {
        const target = subPath ? `/${conn.slug}/${subPath}` : `/${conn.slug}`;
        if (recursive) {
            const items = await listRecursive(sftp, target);
            for (const item of items) {
                console.log(`${String(item.size).padStart(10, " ")}  ${item.path}`);
            }
        } else {
            const entries = await sftp.list(target);
            for (const entry of entries) {
                const suffix = entry.type === "d" ? "/" : "";
                console.log(`${String(entry.size).padStart(10, " ")}  ${entry.name}${suffix}`);
            }
        }
    });
}

async function cmdPull(argv) {
    const { conn, rest } = parseCommonFlags(argv);
    let outDir = conn.dir || process.cwd();
    let includeData = false;

    for (let i = 0; i < rest.length; i++) {
        const arg = rest[i];
        if ((arg === "--dir" || arg === "-d") && i + 1 < rest.length) {
            outDir = path.resolve(rest[++i]);
        } else if (arg === "--data") {
            includeData = true;
        } else {
            throw new Error(`Unknown option: ${arg}`);
        }
    }

    const dirs = ["pb_hooks", "pb_public", "pb_migrations"];
    if (includeData) dirs.push("pb_data");

    await withSftp(conn, async (sftp) => {
        const remoteRoot = `/${conn.slug}`;
        if (!(await sftp.exists(remoteRoot))) {
            throw new Error(`Remote instance "${conn.slug}" does not exist on PocketHost.`);
        }

        for (const sub of dirs) {
            const remoteSub = `${remoteRoot}/${sub}`;
            if (await sftp.exists(remoteSub)) {
                const localSub = path.join(outDir, sub);
                fs.mkdirSync(localSub, { recursive: true });
                console.log(`[pull] Downloading ${remoteSub}/ -> ${localSub}/...`);
                await sftp.downloadDir(remoteSub, localSub);
            }
        }
        console.log(`[pull] Pull complete for "${conn.slug}".`);
    });
}

async function cmdRm(argv) {
    const { conn, rest } = parseCommonFlags(argv);
    const targetRel = (rest[0] || "").replace(/^\/+/, "");
    if (!targetRel) {
        throw new Error("Usage: mlt-cli rm <remote-path> [--slug <slug>]");
    }

    await withSftp(conn, async (sftp) => {
        const remotePath = `/${conn.slug}/${targetRel}`;
        const kind = await sftp.exists(remotePath);
        if (!kind) {
            throw new Error(`Remote path not found: ${remotePath}`);
        }
        if (kind === "d") {
            await sftp.rmdir(remotePath, true);
        } else {
            await sftp.delete(remotePath);
        }
        console.log(`Removed ${remotePath}`);
    });
}

module.exports = {
    cmdFiles,
    cmdPull,
    cmdRm,
};
