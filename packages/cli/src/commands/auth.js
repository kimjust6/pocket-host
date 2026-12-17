const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline/promises");
const { stdin, stdout } = require("node:process");
const {
    PROJECT_RC_FILE,
    clearGlobalConfig,
    getGlobalConfigPath,
    readGlobalConfig,
    writeGlobalConfig,
    writeProjectConfig,
    writeProjectLink,
    saveCredentialsToEnv,
} = require("../config.js");
const { authenticateControlPanel, parseCommonFlags } = require("../api.js");
const { promptLine, promptPassword } = require("../prompt.js");

async function promptText(question, defaultVal = "") {
    const rl = readline.createInterface({ input: stdin, output: stdout });
    try {
        const suffix = defaultVal ? ` (${defaultVal})` : "";
        const ans = (await rl.question(`${question}${suffix}: `)).trim();
        return ans || defaultVal;
    } finally {
        rl.close();
    }
}

async function cmdLogin(argv) {
    const { conn } = parseCommonFlags(argv);
    const httpUrl = conn.httpUrl || (await promptText("Control Panel URL", "http://127.0.0.1:8080"));
    const parsedUrl = new URL(httpUrl);
    const host = conn.host || parsedUrl.hostname;
    const port = conn.port || 2222;
    const user = conn.user || (await promptLine("Superuser email"));
    const password = conn.password || (await promptPassword("Password"));

    const { token } = await authenticateControlPanel(httpUrl, user, password);
    saveCredentialsToEnv(user, password);
    const savedPath = writeGlobalConfig({
        httpUrl,
        host,
        port,
        user,
        password,
        token,
    });
    console.log(`Logged in as ${user} on ${httpUrl}`);
    console.log(`Saved session to ${savedPath}`);
}

async function cmdLogout() {
    const removed = clearGlobalConfig();
    console.log(removed ? "Logged out (cleared saved credentials)." : "No saved session found.");
}

async function cmdWhoami(argv) {
    const { conn } = parseCommonFlags(argv);
    const globalCfg = readGlobalConfig();

    if (!globalCfg.token && !conn.user && !conn.configPath) {
        console.log("Not logged in. Run \"mlt-cli login\" to authenticate.");
        return;
    }

    console.log(`User:           ${conn.user || "(unknown)"}`);
    console.log(`Control Panel:  ${conn.httpUrl}`);
    console.log(`SFTP:           ${conn.host}:${conn.port}`);
    console.log(`Global config:  ${getGlobalConfigPath()}`);
    if (conn.configPath) {
        console.log(`Project config: ${conn.configPath}`);
    }
    if (conn.slug) {
        console.log(`Linked slug:    ${conn.slug}`);
    }
    if (conn.configPath && conn.dir) {
        console.log(`Project dir:    ${conn.dir}`);
    }
}

async function cmdLink(argv) {
    const { conn, rest } = parseCommonFlags(argv);
    const slug = (rest[0] || conn.slug || "").trim().toLowerCase();
    if (!slug) {
        throw new Error("Usage: mlt-cli link <instance-slug>");
    }
    const filePath = writeProjectLink(process.cwd(), slug);
    console.log(`Linked ${process.cwd()} -> "${slug}" (${filePath})`);
}

async function cmdInit(argv) {
    const { conn, rest } = parseCommonFlags(argv);
    let dir = "";
    let configTarget = "";
    let restart = false;
    let clean = false;
    let prune = true;
    let skipBuild = false;
    let skipDeps = false;
    let includeEnv = false;
    let force = false;
    let positionalSlug = "";

    for (let i = 0; i < rest.length; i++) {
        const arg = rest[i];
        const next = () => {
            if (i + 1 >= rest.length) throw new Error(`Missing value for ${arg}`);
            return rest[++i];
        };
        switch (arg) {
            case "--dir":
            case "-d":
                dir = next().trim();
                break;
            case "--out":
            case "-o":
                configTarget = next().trim();
                break;
            case "--restart":
                restart = true;
                break;
            case "--clean":
                clean = true;
                break;
            case "--no-prune":
                prune = false;
                break;
            case "--skip-build":
                skipBuild = true;
                break;
            case "--skip-deps":
                skipDeps = true;
                break;
            case "--include-env":
                includeEnv = true;
                break;
            case "--force":
            case "-f":
                force = true;
                break;
            default:
                if (!arg.startsWith("-") && !positionalSlug) {
                    positionalSlug = arg.trim().toLowerCase();
                } else {
                    throw new Error(`Unknown option: ${arg}`);
                }
        }
    }

    const targetPath = configTarget
        ? path.resolve(process.cwd(), configTarget)
        : path.join(process.cwd(), PROJECT_RC_FILE);

    if (fs.existsSync(targetPath) && !force) {
        throw new Error(`${targetPath} already exists. Pass --force to overwrite.`);
    }

    let slug = positionalSlug || conn.slug;
    if (!slug && stdin.isTTY) {
        const defaultSlug = path
            .basename(process.cwd())
            .toLowerCase()
            .replace(/[^a-z0-9-]+/g, "-")
            .replace(/^-+|-+$/g, "");
        slug = (await promptText("Instance slug", defaultSlug)).trim().toLowerCase();
    }
    if (!slug) {
        throw new Error("Instance slug is required (--slug <slug> or positional <slug>).");
    }

    const payload = {
        instance: slug,
        ...(dir ? { dir } : {}),
        ...(conn.host && conn.host !== "127.0.0.1" ? { sftpHost: conn.host } : {}),
        ...(conn.port && conn.port !== 2222 ? { sftpPort: conn.port } : {}),
        ...(conn.httpUrl && conn.httpUrl !== `http://${conn.host}:8080` ? { controlPanelUrl: conn.httpUrl } : {}),
        ...(clean ? { clean: true } : {}),
        ...(prune === false ? { prune: false } : {}),
        ...(skipBuild ? { skipBuild: true } : {}),
        ...(skipDeps ? { skipDeps: true } : {}),
        ...(includeEnv ? { includeEnv: true } : {}),
    };

    const written = writeProjectConfig(targetPath, payload, { merge: false });
    console.log(`Created ${written}`);
}

module.exports = {
    cmdLogin,
    cmdLogout,
    cmdWhoami,
    cmdLink,
    cmdInit,
};
