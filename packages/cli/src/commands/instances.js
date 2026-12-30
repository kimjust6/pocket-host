const { apiRequest, parseCommonFlags } = require("../api.js");

function requireSlug(conn, positional) {
    const slug = (positional || conn.slug || "").trim().toLowerCase();
    if (!slug) {
        throw new Error("Instance slug is required. Pass --slug <slug>, positional <slug>, or run \"mlt-cli link <slug>\".");
    }
    return slug;
}

async function cmdList(argv) {
    const { conn } = parseCommonFlags(argv);
    const data = await apiRequest(conn, "GET", "/api/host/instances");
    const instances = Array.isArray(data?.instances) ? data.instances : [];
    if (instances.length === 0) {
        console.log("No instances found.");
        return;
    }

    const rows = instances.map((i) => ({
        SLUG: i.slug,
        NAME: i.name || i.slug,
        STATUS: i.status || "stopped",
        VERSION: i.resolvedVersion || i.pinnedVersion || i.versionMode || "latest",
        PORT: i.port ?? "-",
        URL: i.accessUrl || "-",
    }));
    console.table(rows);
}

async function cmdShow(argv) {
    const { conn, rest } = parseCommonFlags(argv);
    const slug = requireSlug(conn, rest[0]);
    const data = await apiRequest(conn, "GET", "/api/host/instances");
    const instance = (data?.instances || []).find((i) => i.slug === slug);
    if (!instance) {
        throw new Error(`Instance "${slug}" not found.`);
    }
    console.log(JSON.stringify(instance, null, 2));
}

async function cmdCreate(argv) {
    const { conn, rest } = parseCommonFlags(argv);
    let slug = "";
    let name = "";
    let version = "latest";
    let autostart = false;

    for (let i = 0; i < rest.length; i++) {
        const arg = rest[i];
        if (arg === "--name" && i + 1 < rest.length) {
            name = rest[++i];
        } else if (arg === "--version" && i + 1 < rest.length) {
            version = rest[++i];
        } else if (arg === "--autostart") {
            autostart = true;
        } else if (!arg.startsWith("-") && !slug) {
            slug = arg.trim().toLowerCase();
        } else {
            throw new Error(`Unknown option: ${arg}`);
        }
    }

    slug = requireSlug(conn, slug);
    const payload = {
        slug,
        name: name || slug,
        versionMode: version === "latest" ? "latest" : "pinned",
        pinnedVersion: version === "latest" ? "" : version,
        autostart,
    };
    const res = await apiRequest(conn, "POST", "/api/host/instances", payload);
    console.log(`Created instance "${res?.instance?.slug || slug}".`);
}

async function cmdDelete(argv) {
    const { conn, rest } = parseCommonFlags(argv);
    let slug = "";
    let deleteFiles = false;
    for (const arg of rest) {
        if (arg === "--delete-files") {
            deleteFiles = true;
        } else if (!arg.startsWith("-") && !slug) {
            slug = arg;
        } else {
            throw new Error(`Unknown option: ${arg}`);
        }
    }
    slug = requireSlug(conn, slug);
    const suffix = deleteFiles ? "?deleteFiles=true" : "";
    await apiRequest(conn, "DELETE", `/api/host/instances/${encodeURIComponent(slug)}${suffix}`);
    console.log(`Deleted instance "${slug}".`);
}

async function cmdPower(actionArg, argv) {
    const { conn, rest } = parseCommonFlags(argv);
    let subAction = actionArg;
    let positionalSlug = rest[0];

    if (!subAction) {
        subAction = (rest[0] || "").toLowerCase();
        positionalSlug = rest[1];
    }

    const map = {
        on: "start",
        start: "start",
        off: "stop",
        stop: "stop",
        restart: "restart",
    };
    const apiAction = map[subAction];
    if (!apiAction) {
        throw new Error(`Usage: mlt-cli power <on|off|restart> [slug]`);
    }

    const slug = requireSlug(conn, positionalSlug);
    await apiRequest(conn, "POST", `/api/host/instances/${encodeURIComponent(slug)}/${apiAction}`, {});
    console.log(`Instance "${slug}": ${apiAction} requested.`);
}

async function cmdLogs(argv) {
    const { conn, rest } = parseCommonFlags(argv);
    let follow = false;
    let positionalSlug = "";
    for (const arg of rest) {
        if (arg === "-f" || arg === "--follow") {
            follow = true;
        } else if (!arg.startsWith("-") && !positionalSlug) {
            positionalSlug = arg;
        } else {
            throw new Error(`Unknown option: ${arg}`);
        }
    }
    const slug = requireSlug(conn, positionalSlug);

    const fetchAndPrint = async (seenCount = 0) => {
        const data = await apiRequest(conn, "GET", `/api/host/instances/${encodeURIComponent(slug)}/logs`);
        const logs = Array.isArray(data?.logs) ? data.logs : [];
        const slice = seenCount > 0 ? logs.slice(seenCount) : logs;
        for (const line of slice) {
            if (typeof line === "string") {
                console.log(line);
            } else if (line && typeof line === "object") {
                console.log(`[${line.ts || ""}] ${line.stream || "out"}: ${line.line || line.message || JSON.stringify(line)}`);
            }
        }
        return logs.length;
    };

    let count = await fetchAndPrint(0);
    if (!follow) return;

    console.log(`--- Tail logs for "${slug}" (Ctrl+C to exit) ---`);
    await new Promise((resolve) => {
        const timer = setInterval(async () => {
            try {
                const nextCount = await fetchAndPrint(count);
                if (nextCount < count) {
                    count = nextCount;
                } else {
                    count = nextCount;
                }
            } catch (err) {
                console.error(`[logs] ${err.message}`);
            }
        }, 2000);
        process.on("SIGINT", () => {
            clearInterval(timer);
            resolve();
        });
    });
}

async function cmdSecrets(argv) {
    const { conn, rest } = parseCommonFlags(argv);
    const sub = (rest[0] || "list").toLowerCase();
    const slug = requireSlug(conn);

    const data = await apiRequest(conn, "GET", "/api/host/instances");
    const instance = (data?.instances || []).find((i) => i.slug === slug);
    if (!instance) {
        throw new Error(`Instance "${slug}" not found.`);
    }

    const currentEnv =
        instance.envVars && typeof instance.envVars === "object" && !Array.isArray(instance.envVars)
            ? { ...instance.envVars }
            : {};

    if (sub === "list" || sub === "ls") {
        const entries = Object.entries(currentEnv);
        if (entries.length === 0) {
            console.log(`No secrets/env vars configured for "${slug}".`);
            return;
        }
        for (const [key, value] of entries) {
            console.log(`${key}=${value}`);
        }
        return;
    }

    if (sub === "set") {
        const pair = rest[1];
        if (!pair) throw new Error("Usage: mlt-cli secrets set KEY=VALUE [--slug <slug>]");
        const eq = pair.indexOf("=");
        const key = (eq === -1 ? pair : pair.slice(0, eq)).trim();
        const value = eq === -1 ? (rest[2] ?? "") : pair.slice(eq + 1);
        if (!key) throw new Error("Secret key cannot be empty.");

        const nextEnv = { ...currentEnv, [key]: String(value) };
        await apiRequest(conn, "PATCH", `/api/host/instances/${encodeURIComponent(slug)}`, {
            envVars: nextEnv,
        });
        console.log(`Set ${key} on "${slug}".`);
        return;
    }

    if (sub === "rm" || sub === "delete" || sub === "unset") {
        const key = (rest[1] || "").trim();
        if (!key) throw new Error("Usage: mlt-cli secrets rm <KEY> [--slug <slug>]");
        const nextEnv = { ...currentEnv };
        delete nextEnv[key];
        await apiRequest(conn, "PATCH", `/api/host/instances/${encodeURIComponent(slug)}`, {
            envVars: nextEnv,
        });
        console.log(`Removed ${key} from "${slug}".`);
        return;
    }

    throw new Error(`Unknown secrets subcommand "${sub}". Use: list, set, rm`);
}

module.exports = {
    cmdList,
    cmdShow,
    cmdCreate,
    cmdDelete,
    cmdPower,
    cmdLogs,
    cmdSecrets,
};
