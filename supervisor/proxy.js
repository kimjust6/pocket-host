const http = require("node:http");
const net = require("node:net");

/**
 * Resolve target `{ host, port }` for an incoming HTTP/WS request based on Host header and `BASE_DOMAIN`.
 * @param {string} hostHeader
 * @param {Object} config
 * @param {Object} processManager
 * @returns {{ targetPort: number, kind: "control"|"instance", slug?: string, unavailable?: boolean }}
 */
function resolveProxyTarget(hostHeader, config, processManager) {
    if (config.routingMode === "subdomain" && config.baseDomain) {
        const hostname = String(hostHeader || "")
            .split(":")[0]
            .trim()
            .toLowerCase();
        const suffix = `.${config.baseDomain}`;
        if (hostname.endsWith(suffix)) {
            const sub = hostname.slice(0, -suffix.length);
            if (sub && sub !== "host" && sub !== "www") {
                const snap = processManager.getRuntimeSnapshot(sub);
                if (!snap || snap.status !== "running" || !snap.port) {
                    return { targetPort: 0, kind: "instance", slug: sub, unavailable: true };
                }
                return { targetPort: snap.port, kind: "instance", slug: sub, unavailable: false };
            }
        }
    }

    return { targetPort: config.controlPort, kind: "control", unavailable: false };
}

async function verifySuperuserToken(controlPort, token) {
    if (!token) return false;
    try {
        const res = await fetch(`http://127.0.0.1:${controlPort}/api/collections/_superusers/auth-refresh`, {
            method: "POST",
            headers: { Authorization: `Bearer ${token}` },
        });
        return res.ok;
    } catch (_) {
        return false;
    }
}

function handleHttpProxy(req, res, targetPort) {
    const proxyReq = http.request(
        {
            hostname: "127.0.0.1",
            port: targetPort,
            path: req.url,
            method: req.method,
            headers: {
                ...req.headers,
                "x-forwarded-host": req.headers.host || "",
                "x-forwarded-proto": req.headers["x-forwarded-proto"] || "http",
            },
        },
        (proxyRes) => {
            res.writeHead(proxyRes.statusCode || 502, {
                ...proxyRes.headers,
                "x-accel-buffering": "no",
            });
            proxyRes.pipe(res);
        }
    );

    proxyReq.on("error", (err) => {
        if (!res.headersSent) {
            res.writeHead(502, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: `Upstream proxy error: ${err.message}` }));
        } else {
            res.destroy();
        }
    });

    req.pipe(proxyReq);
}

/**
 * Start the external reverse proxy + SSE log stream + healthz server on `config.port`.
 * @param {Object} config
 * @param {Object} processManager
 * @returns {Promise<http.Server>}
 */
function startProxyServer(config, processManager) {
    const server = http.createServer(async (req, res) => {
        const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

        if (reqUrl.pathname === "/healthz") {
            try {
                const health = await fetch(`http://127.0.0.1:${config.controlPort}/api/health`);
                if (health.ok) {
                    res.writeHead(200, { "Content-Type": "application/json" });
                    res.end(JSON.stringify({ status: "ok" }));
                    return;
                }
            } catch (_) {}
            res.writeHead(503, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ status: "unavailable" }));
            return;
        }

        const target = resolveProxyTarget(req.headers.host, config, processManager);
        if (target.unavailable) {
            res.writeHead(503, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: `Instance "${target.slug}" is not currently running.` }));
            return;
        }

        // Handle live SSE log streaming directly in the supervisor so PocketBase JSVM does not hold SSE sockets
        const logMatch =
            target.kind === "control" &&
            req.method === "GET" &&
            reqUrl.searchParams.get("format") !== "json" &&
            reqUrl.pathname.match(/^\/api\/host\/instances\/([^/]+)\/logs$/);

        if (logMatch) {
            const slug = decodeURIComponent(logMatch[1]);
            const authHeader = String(req.headers.authorization || "");
            const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
            const token = bearer || String(reqUrl.searchParams.get("token") || "").trim();

            const authorized = await verifySuperuserToken(config.controlPort, token);
            if (!authorized) {
                res.writeHead(401, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: "Unauthorized: superuser token required." }));
                return;
            }

            res.writeHead(200, {
                "Content-Type": "text/event-stream",
                "Cache-Control": "no-cache, no-transform",
                Connection: "keep-alive",
                "X-Accel-Buffering": "no",
            });

            const buffered = processManager.getLogs(slug);
            for (const entry of buffered) {
                res.write(`data: ${JSON.stringify(entry)}\n\n`);
            }

            const unsubscribe = processManager.subscribeLogs(slug, (entry) => {
                res.write(`data: ${JSON.stringify(entry)}\n\n`);
            });
            const keepalive = setInterval(() => {
                res.write(": keepalive\n\n");
            }, 15000);

            req.on("close", () => {
                clearInterval(keepalive);
                unsubscribe();
            });
            return;
        }

        handleHttpProxy(req, res, target.targetPort);
    });

    // Pipe WebSocket upgrades transparently to control plane or target instance
    server.on("upgrade", (req, clientSocket, head) => {
        const target = resolveProxyTarget(req.headers.host, config, processManager);
        if (target.unavailable || !target.targetPort) {
            clientSocket.destroy();
            return;
        }

        const upstream = net.connect(target.targetPort, "127.0.0.1", () => {
            const headerLines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
            for (let i = 0; i < req.rawHeaders.length; i += 2) {
                headerLines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
            }
            headerLines.push("", "");
            upstream.write(headerLines.join("\r\n"));
            if (head && head.length) upstream.write(head);
            upstream.pipe(clientSocket);
            clientSocket.pipe(upstream);
        });

        upstream.on("error", () => clientSocket.destroy());
        clientSocket.on("error", () => upstream.destroy());
    });

    return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(config.port, "0.0.0.0", () => {
            resolve(server);
        });
    });
}

module.exports = {
    resolveProxyTarget,
    startProxyServer,
};
