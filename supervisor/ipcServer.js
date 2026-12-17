const http = require("node:http");
const crypto = require("node:crypto");
const { createNpmClient } = require("./npmClient.js");
const { createDockerUpdater } = require("./dockerUpdater.js");
const { MAX_CRASH_RETRIES_LIMIT, MAX_CRASH_RETRY_RESET_MINUTES } = require("../pb_hooks/utils/constants.js");

const npmClient = createNpmClient();

function constantTimeTokenMatch(provided, expected) {
    const a = Buffer.from(String(provided || ""), "utf8");
    const b = Buffer.from(String(expected || ""), "utf8");
    if (a.length !== b.length || a.length === 0) return false;
    return crypto.timingSafeEqual(a, b);
}

function sendJson(res, status, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
    });
    res.end(body);
}

const MAX_IPC_BODY_BYTES = 2 * 1024 * 1024;

async function readJson(req) {
    const chunks = [];
    let totalBytes = 0;
    for await (const chunk of req) {
        totalBytes += chunk.length;
        if (totalBytes > MAX_IPC_BODY_BYTES) {
            const err = new Error("IPC request body too large.");
            err.statusCode = 413;
            throw err;
        }
        chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks).toString("utf8").trim();
    if (!raw) return {};
    try {
        return JSON.parse(raw);
    } catch (_) {
        const err = new Error("Invalid JSON request body.");
        err.statusCode = 400;
        throw err;
    }
}

/**
 * Start the loopback-only IPC server for Control Panel -> Supervisor commands.
 * @param {Object} config
 * @param {Object} processManager
 * @param {Object} versionManager
 * @returns {Promise<http.Server>}
 */
function startIpcServer(config, processManager, versionManager) {
    const dockerUpdater = createDockerUpdater(config);
    const server = http.createServer(async (req, res) => {
        const auth = String(req.headers.authorization || "");
        const token = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
        if (!constantTimeTokenMatch(token, config.supervisorToken)) {
            return sendJson(res, 401, { error: "Unauthorized IPC request." });
        }

        const url = new URL(req.url, `http://127.0.0.1:${config.supervisorPort}`);
        const pathname = url.pathname;
        const method = (req.method || "GET").toUpperCase();

        try {
            if (method === "GET" && pathname === "/internal/instances") {
                return sendJson(res, 200, { instances: processManager.getAllRuntimeSnapshots() });
            }

            if (method === "POST" && pathname === "/internal/instances") {
                const body = await readJson(req);
                const instance = await processManager.createInstance(body);
                return sendJson(res, 201, { instance });
            }

            const instMatch = pathname.match(/^\/internal\/instances\/([^/]+)(?:\/(start|stop|restart|backup|logs|superuser))?$/);
            if (instMatch) {
                const slug = decodeURIComponent(instMatch[1]);
                const action = instMatch[2] || "";

                if (method === "PATCH" && !action) {
                    const body = await readJson(req);
                    let instance;
                    let upgraded = false;
                    const current = processManager.getRuntimeSnapshot(slug);
                    if (body.applyImmediately !== false && current.status === "running") {
                        const targetVer =
                            body.versionMode === "pinned"
                                ? body.pinnedVersion
                                : await versionManager.resolveLatestVersion(false);
                        if (targetVer !== current.resolvedVersion) {
                            const resUpgrade = await processManager.upgradeInstanceToVersion(
                                {
                                    slug,
                                    port: current.port,
                                    versionMode: body.versionMode,
                                    pinnedVersion: body.pinnedVersion,
                                    envVars: body.envVars,
                                },
                                targetVer
                            );
                            upgraded = Boolean(resUpgrade.upgraded);
                        } else if (body.envChanged) {
                            await processManager.restartInstance({
                                slug,
                                port: current.port,
                                versionMode: body.versionMode,
                                pinnedVersion: body.pinnedVersion,
                                envVars: body.envVars,
                            });
                        }
                    }
                    instance = processManager.getRuntimeSnapshot(slug);
                    return sendJson(res, 200, { instance, upgraded });
                }

                if (method === "DELETE" && !action) {
                    const deleteFiles = url.searchParams.get("deleteFiles") !== "false";
                    const result = await processManager.deleteInstance(slug, deleteFiles);
                    return sendJson(res, 200, result);
                }

                if (method === "GET" && action === "logs") {
                    return sendJson(res, 200, { slug, logs: processManager.getLogs(slug) });
                }

                if (method === "POST" && action === "start") {
                    const body = await readJson(req);
                    const instance = await processManager.startInstance({ slug, ...body });
                    return sendJson(res, 200, { instance });
                }

                if (method === "POST" && action === "stop") {
                    const instance = await processManager.stopInstance(slug);
                    return sendJson(res, 200, { instance });
                }

                if (method === "POST" && action === "restart") {
                    const body = await readJson(req);
                    const instance = await processManager.restartInstance({ slug, ...body });
                    return sendJson(res, 200, { instance });
                }

                if (method === "POST" && action === "backup") {
                    const result = await processManager.backupInstance(slug);
                    return sendJson(res, 200, result);
                }

                if (method === "POST" && action === "superuser") {
                    const body = await readJson(req);
                    const result = await processManager.updateInstanceSuperuser({ slug, ...body });
                    return sendJson(res, 200, result);
                }
            }

            if (method === "GET" && pathname === "/internal/versions") {
                const catalog = await versionManager.listVersions(false);
                return sendJson(res, 200, catalog);
            }

            if (method === "POST" && pathname === "/internal/versions/refresh") {
                const catalog = await versionManager.listVersions(true);
                return sendJson(res, 200, catalog);
            }

            if (method === "POST" && pathname === "/internal/versions/download") {
                const body = await readJson(req);
                const result = await versionManager.downloadAndVerify(body.version);
                return sendJson(res, 200, result);
            }

            if (method === "POST" && pathname === "/internal/versions/upgrade-latest") {
                const body = await readJson(req);
                const result = await processManager.upgradeLatestInstances(body.instances || []);
                return sendJson(res, 200, result);
            }

            const verMatch = pathname.match(/^\/internal\/versions\/([^/]+)$/);
            if (method === "DELETE" && verMatch) {
                const version = decodeURIComponent(verMatch[1]);
                const result = versionManager.deleteCachedVersion(version);
                return sendJson(res, 200, result);
            }

            if (method === "GET" && pathname === "/internal/settings") {
                return sendJson(res, 200, {
                    settings: {
                        maxCrashRetries: processManager.getMaxCrashRetries(),
                        crashRetryResetMinutes: processManager.getCrashRetryResetMinutes(),
                    },
                });
            }

            if (method === "PUT" && pathname === "/internal/settings") {
                const body = await readJson(req);
                const parsed = Number(body.maxCrashRetries);
                if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 0 || parsed > MAX_CRASH_RETRIES_LIMIT) {
                    return sendJson(res, 400, {
                        error: `maxCrashRetries must be an integer between 0 and ${MAX_CRASH_RETRIES_LIMIT}.`,
                    });
                }
                let crashRetryResetMinutes = processManager.getCrashRetryResetMinutes();
                if (body.crashRetryResetMinutes !== undefined && body.crashRetryResetMinutes !== null && body.crashRetryResetMinutes !== "") {
                    const parsedReset = Number(body.crashRetryResetMinutes);
                    if (
                        !Number.isFinite(parsedReset) ||
                        !Number.isInteger(parsedReset) ||
                        parsedReset < 0 ||
                        parsedReset > MAX_CRASH_RETRY_RESET_MINUTES
                    ) {
                        return sendJson(res, 400, {
                            error: `crashRetryResetMinutes must be an integer between 0 and ${MAX_CRASH_RETRY_RESET_MINUTES}.`,
                        });
                    }
                    crashRetryResetMinutes = processManager.setCrashRetryResetMinutes(parsedReset);
                }
                const maxCrashRetries = processManager.setMaxCrashRetries(parsed);
                return sendJson(res, 200, { settings: { maxCrashRetries, crashRetryResetMinutes } });
            }

            if (method === "GET" && pathname === "/internal/docker/check") {
                const result = await dockerUpdater.checkLatestRelease();
                return sendJson(res, 200, result);
            }

            if (method === "POST" && pathname === "/internal/docker/update") {
                const result = await dockerUpdater.triggerDockerUpdate();
                return sendJson(res, 200, result);
            }

            if (method === "POST" && pathname === "/internal/npm/test") {
                const body = await readJson(req);
                const result = await npmClient.testConnection(body.npmConfig || {});
                return sendJson(res, 200, result);
            }

            if (method === "POST" && pathname === "/internal/npm/proxy-hosts/list") {
                const body = await readJson(req);
                const result = await npmClient.listProxyHosts(body.npmConfig || {});
                return sendJson(res, 200, result);
            }

            if (method === "POST" && pathname === "/internal/npm/proxy-hosts") {
                const body = await readJson(req);
                const result = await npmClient.createProxyHost(body.npmConfig || {}, body.proxyHost || {});
                return sendJson(res, 201, result);
            }

            const npmUpdateMatch = pathname.match(/^\/internal\/npm\/proxy-hosts\/(\d+)$/);
            if (method === "PUT" && npmUpdateMatch) {
                const body = await readJson(req);
                const result = await npmClient.updateProxyHost(
                    body.npmConfig || {},
                    Number(npmUpdateMatch[1]),
                    body.proxyHost || {}
                );
                return sendJson(res, 200, result);
            }

            const npmDeleteMatch = pathname.match(/^\/internal\/npm\/proxy-hosts\/(\d+)\/delete$/);
            if (method === "POST" && npmDeleteMatch) {
                const body = await readJson(req);
                const result = await npmClient.deleteProxyHost(body.npmConfig || {}, Number(npmDeleteMatch[1]));
                return sendJson(res, 200, result);
            }

            return sendJson(res, 404, { error: "Unknown IPC endpoint." });
        } catch (err) {
            const status = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
            return sendJson(res, status, { error: err?.message || "Supervisor internal error." });
        }
    });

    return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(config.supervisorPort, "127.0.0.1", () => {
            resolve(server);
        });
    });
}

module.exports = {
    startIpcServer,
};
