const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const { SLUG_REGEX } = require("../pb_hooks/utils/constants.js");

const DEFAULT_CONTROL_SUBDOMAINS = new Set(["host", "www", "pocket"]);

function getControlSubdomains(config) {
    if (Array.isArray(config?.controlSubdomains) && config.controlSubdomains.length > 0) {
        return new Set(config.controlSubdomains.map((s) => String(s || "").trim().toLowerCase()).filter(Boolean));
    }
    if (typeof process.env.CONTROL_SUBDOMAINS === "string" && process.env.CONTROL_SUBDOMAINS.trim()) {
        return new Set(
            process.env.CONTROL_SUBDOMAINS.split(",")
                .map((s) => s.trim().toLowerCase())
                .filter(Boolean)
        );
    }
    return DEFAULT_CONTROL_SUBDOMAINS;
}

/**
 * Resolve target `{ host, port }` for an incoming HTTP/WS request based on Host header and `BASE_DOMAIN`.
 * @param {string} hostHeader
 * @param {Object} config
 * @param {Object} processManager
 * @returns {{ targetPort: number, kind: "control"|"instance", slug?: string, unavailable?: boolean }}
 */
function resolveProxyTarget(hostHeader, config, processManager) {
    if (config.baseDomain) {
        const hostname = String(hostHeader || "")
            .split(":")[0]
            .trim()
            .toLowerCase();
        const suffix = `.${config.baseDomain}`;
        if (hostname.endsWith(suffix)) {
            const sub = hostname.slice(0, -suffix.length);
            const controlSubs = getControlSubdomains(config);
            if (sub && !controlSubs.has(sub)) {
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

function escapeHtml(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function renderNotFoundPage(slug) {
    const safeSlug = escapeHtml(slug || "instance");
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>404 - Not Found</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0f172a; color: #e2e8f0; }
    main { text-align: center; padding: 2rem; max-width: 28rem; }
    h1 { font-size: 3rem; margin: 0 0 0.5rem; }
    p { color: #94a3b8; margin: 0; line-height: 1.5; }
    code { color: #cbd5e1; }
  </style>
</head>
<body>
  <main>
    <h1>404</h1>
    <p>Instance <code>${safeSlug}</code> is not available.</p>
  </main>
</body>
</html>
`;
}

function safeParseRequestUrl(rawUrl) {
    try {
        return new URL(String(rawUrl || "/"), "http://localhost");
    } catch (_) {
        return null;
    }
}

function sendUnavailableResponse(req, res, slug) {
    const reqUrl = safeParseRequestUrl(req.url) || new URL("/", "http://localhost");
    const accept = String(req.headers?.accept || "");
    const wantsJson = reqUrl.pathname.startsWith("/api/") || (accept.includes("application/json") && !accept.includes("text/html"));

    if (wantsJson) {
        res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: `Instance "${slug}" is not available.` }));
        return;
    }

    if (reqUrl.pathname !== "/404") {
        res.writeHead(302, { Location: "/404" });
        res.end();
        return;
    }

    res.writeHead(404, { "Content-Type": "text/html; charset=utf-8" });
    res.end(renderNotFoundPage(slug));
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

function isBlockedControlProxyPath(pathname) {
    let decoded = String(pathname || "");
    try {
        for (let i = 0; i < 2; i++) {
            const next = decodeURIComponent(decoded);
            if (next === decoded) break;
            decoded = next;
        }
    } catch (_) {
        // Fail closed on malformed percent-encoding
        return true;
    }
    const collapsed = decoded.replace(/\\+/g, "/").replace(/\/+/g, "/");
    const normalized = path.posix.normalize(collapsed).toLowerCase();
    return normalized === "/api/host/internal" || normalized.startsWith("/api/host/internal/");
}

/**
 * Start the external reverse proxy + SSE log stream + healthz server on `config.port`.
 * @param {Object} config
 * @param {Object} processManager
 * @returns {Promise<http.Server>}
 */
function startProxyServer(config, processManager) {
    const server = http.createServer(async (req, res) => {
        const reqUrl = safeParseRequestUrl(req.url);
        if (!reqUrl) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Malformed request URL." }));
            return;
        }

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
            sendUnavailableResponse(req, res, target.slug);
            return;
        }

        if (target.kind === "control" && isBlockedControlProxyPath(reqUrl.pathname)) {
            res.writeHead(403, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Forbidden: internal supervisor endpoint." }));
            return;
        }

        // Handle live SSE log streaming directly in the supervisor so PocketBase JSVM does not hold SSE sockets
        const logMatch =
            target.kind === "control" &&
            req.method === "GET" &&
            reqUrl.searchParams.get("format") !== "json" &&
            reqUrl.pathname.match(/^\/api\/host\/instances\/([^/]+)\/logs$/);

        if (logMatch) {
            let slug = "";
            try {
                slug = decodeURIComponent(logMatch[1]).trim().toLowerCase();
            } catch (_) {
                res.writeHead(400, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: "Invalid instance slug encoding." }));
                return;
            }
            if (!SLUG_REGEX.test(slug)) {
                res.writeHead(400, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: "Invalid instance slug." }));
                return;
            }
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

    // Pipe WebSocket upgrades transparently to control panel or target instance
    server.on("upgrade", (req, clientSocket, head) => {
        const reqUrl = safeParseRequestUrl(req.url);
        if (!reqUrl) {
            clientSocket.destroy();
            return;
        }
        const target = resolveProxyTarget(req.headers.host, config, processManager);
        if (target.unavailable || !target.targetPort || (target.kind === "control" && isBlockedControlProxyPath(reqUrl.pathname))) {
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
    isBlockedControlProxyPath,
    renderNotFoundPage,
    sendUnavailableResponse,
    startProxyServer,
};
