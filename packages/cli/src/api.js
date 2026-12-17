const { resolveConnection, writeGlobalConfig, readGlobalConfig, saveCredentialsToEnv } = require("./config.js");
const { isInteractiveTty, promptMissingCredentials, repromptCredentials } = require("./prompt.js");

async function authenticateControlPanel(httpUrl, user, password) {
    if (!user || !password) {
        throw new Error(
            "Authentication required. Run \"mlt-cli login\" or pass --user and --password."
        );
    }
    const res = await fetch(`${httpUrl}/api/collections/_superusers/auth-with-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identity: user, password }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.token) {
        throw new Error(`Control-panel login failed (${res.status}): ${data?.message || "unauthorized"}`);
    }
    return { token: data.token, record: data.record || null };
}

/**
 * Make an authenticated JSON request to the PocketHost Control Panel API.
 * Uses saved token or falls back to authenticating with user/password.
 */
async function apiRequest(conn, method, pathname, body = undefined) {
    let token = conn.token;
    const interactive = Boolean(conn._ask || isInteractiveTty());
    const envDir = conn.dir || process.cwd();

    if (!token) {
        const wasMissing = !conn.user || !conn.password;
        if (wasMissing) {
            await promptMissingCredentials(conn, { ask: conn._ask });
        }

        let auth;
        try {
            auth = await authenticateControlPanel(conn.httpUrl, conn.user, conn.password);
            if (wasMissing && conn.user && conn.password) {
                saveCredentialsToEnv(conn.user, conn.password, envDir);
            }
        } catch (err) {
            const isAuthErr = /login failed \((400|401)\)/i.test(err?.message || "");
            if (!isAuthErr || !interactive) {
                throw err;
            }
            console.warn(`[cli] ${err.message}. Please enter valid credentials.`);
            await repromptCredentials(conn, { ask: conn._ask });
            auth = await authenticateControlPanel(conn.httpUrl, conn.user, conn.password);
            saveCredentialsToEnv(conn.user, conn.password, envDir);
        }

        token = auth.token;
        const globalCfg = readGlobalConfig();
        if (globalCfg.httpUrl === conn.httpUrl && globalCfg.user === conn.user) {
            writeGlobalConfig({ ...globalCfg, token });
        }
    }

    const headers = {
        Authorization: `Bearer ${token}`,
    };
    if (body !== undefined) {
        headers["Content-Type"] = "application/json";
    }

    const res = await fetch(`${conn.httpUrl}${pathname}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => null);

    if (res.status === 401 && conn.user && conn.password) {
        const auth = await authenticateControlPanel(conn.httpUrl, conn.user, conn.password);
        const retryRes = await fetch(`${conn.httpUrl}${pathname}`, {
            method,
            headers: {
                ...headers,
                Authorization: `Bearer ${auth.token}`,
            },
            body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        const retryData = await retryRes.json().catch(() => null);
        if (!retryRes.ok) {
            throw new Error(retryData?.error || retryData?.message || `HTTP ${retryRes.status}`);
        }
        return retryData;
    }

    if (!res.ok) {
        throw new Error(data?.error || data?.message || `HTTP ${res.status}`);
    }
    return data;
}

/**
 * Parse common connection flags (--http-url, --host, --port, --user, --password, --key, --slug)
 * and return { conn, rest }.
 */
function parseCommonFlags(argv, cwd = process.cwd()) {
    const overrides = {};
    const rest = [];

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        const next = () => {
            if (i + 1 >= argv.length) throw new Error(`Missing value for ${arg}`);
            return argv[++i];
        };

        switch (arg) {
            case "--http-url":
                overrides.httpUrl = next().trim().replace(/\/+$/, "");
                break;
            case "--host":
            case "-h":
                overrides.host = next().trim();
                break;
            case "--port":
            case "-p":
                overrides.port = Number(next());
                break;
            case "--user":
            case "-u":
                overrides.user = next().trim();
                break;
            case "--password":
                overrides.password = next();
                break;
            case "--key":
            case "-i":
                overrides.keyPath = next();
                break;
            case "--slug":
            case "-s":
            case "-I":
                overrides.slug = next().trim().toLowerCase();
                break;
            case "--config":
            case "-c":
                overrides.configPath = next().trim();
                break;
            default:
                rest.push(arg);
                break;
        }
    }

    return {
        conn: resolveConnection(overrides, cwd),
        rest,
    };
}

module.exports = {
    authenticateControlPanel,
    apiRequest,
    parseCommonFlags,
};
