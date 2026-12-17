const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { resolveSafeInstanceDir, resolveSafeVersionPaths } = require("../supervisor/config.js");
const { parseChecksums, createVersionManager, getPlatformTarget } = require("../supervisor/versions.js");
const { resolveProxyTarget, isBlockedControlProxyPath, sendUnavailableResponse } = require("../supervisor/proxy.js");
const { shouldAutostartOnBoot, createProcessManager } = require("../supervisor/processManager.js");

describe("supervisor path safety & checksums", () => {
    it("prevents path traversal on instance slugs and versions", () => {
        const base = path.join(os.tmpdir(), "pockethost-test-instances");
        const okDir = resolveSafeInstanceDir(base, "crm-api");
        assert.equal(okDir, path.join(base, "crm-api"));

        assert.throws(() => resolveSafeInstanceDir(base, "../etc"));
        assert.throws(() => resolveSafeInstanceDir(base, "control"));
        assert.throws(() => resolveSafeVersionPaths(base, "../0.39.10"));
    });

    it("parses PocketBase checksums.txt digests", () => {
        const sample = [
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  pocketbase_0.39.10_linux_amd64.zip",
            "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb *pocketbase_0.39.10_linux_arm64.zip",
        ].join("\n");
        const parsed = parseChecksums(sample);
        assert.equal(
            parsed["pocketbase_0.39.10_linux_amd64.zip"],
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        );
        assert.equal(
            parsed["pocketbase_0.39.10_linux_arm64.zip"],
            "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
        );
    });

    it("routes subdomain requests to running instances and control requests to controlPort", () => {
        const config = {
            routingMode: "subdomain",
            baseDomain: "pb.example.com",
            controlPort: 8090,
        };
        const mockPm = {
            getRuntimeSnapshot(slug) {
                if (slug === "notes") return { status: "running", port: 18001 };
                if (slug === "sleeping") return { status: "stopped", port: 18002 };
                return { status: "stopped", port: null };
            },
        };

        assert.deepEqual(resolveProxyTarget("pb.example.com", config, mockPm), {
            targetPort: 8090,
            kind: "control",
            unavailable: false,
        });
        assert.deepEqual(resolveProxyTarget("pocket.pb.example.com", config, mockPm), {
            targetPort: 8090,
            kind: "control",
            unavailable: false,
        });
        assert.deepEqual(resolveProxyTarget("notes.pb.example.com:8080", config, mockPm), {
            targetPort: 18001,
            kind: "instance",
            slug: "notes",
            unavailable: false,
        });
        assert.deepEqual(resolveProxyTarget("sleeping.pb.example.com", config, mockPm), {
            targetPort: 0,
            kind: "instance",
            slug: "sleeping",
            unavailable: true,
        });
    });

    it("redirects browser requests to /404 and serves a 404 page (or 404 JSON for API) when an instance is off", () => {
        function makeMockRes() {
            return {
                statusCode: null,
                headers: null,
                body: "",
                writeHead(code, headers) {
                    this.statusCode = code;
                    this.headers = headers;
                },
                end(chunk = "") {
                    this.body += chunk;
                },
            };
        }

        const redirectRes = makeMockRes();
        sendUnavailableResponse(
            { url: "/dashboard", headers: { host: "sleeping.pb.example.com", accept: "text/html" } },
            redirectRes,
            "sleeping"
        );
        assert.equal(redirectRes.statusCode, 302);
        assert.equal(redirectRes.headers.Location, "/404");

        const htmlRes = makeMockRes();
        sendUnavailableResponse(
            { url: "/404", headers: { host: "sleeping.pb.example.com", accept: "text/html" } },
            htmlRes,
            "sleeping"
        );
        assert.equal(htmlRes.statusCode, 404);
        assert.match(htmlRes.headers["Content-Type"], /^text\/html/);
        assert.match(htmlRes.body, /404/);
        assert.match(htmlRes.body, /sleeping/);

        const apiRes = makeMockRes();
        sendUnavailableResponse(
            { url: "/api/health", headers: { host: "sleeping.pb.example.com", accept: "application/json" } },
            apiRes,
            "sleeping"
        );
        assert.equal(apiRes.statusCode, 404);
        assert.match(apiRes.headers["Content-Type"], /^application\/json/);
        assert.deepEqual(JSON.parse(apiRes.body), { error: 'Instance "sleeping" is not available.' });
    });

    it("only autostarts instances on boot that were already running and have autostart enabled", () => {
        assert.equal(shouldAutostartOnBoot({ autostart: true, status: "running" }), true);
        assert.equal(shouldAutostartOnBoot({ autostart: true, status: "starting" }), true);
        assert.equal(shouldAutostartOnBoot({ autostart: true, status: "stopped" }), false);
        assert.equal(shouldAutostartOnBoot({ autostart: true, status: "error" }), false);
        assert.equal(shouldAutostartOnBoot({ autostart: false, status: "running" }), false);
    });

    it("merges PocketBase releases from ganigeorgiev.com and GitHub without leaking githubToken", async () => {
        const { suffix } = getPlatformTarget();
        const seenHeaders = [];
        const mockFetch = async (url, opts = {}) => {
            seenHeaders.push({ url, headers: opts.headers || {} });
            if (url.startsWith("https://ganigeorgiev.com/")) {
                return {
                    ok: true,
                    json: async () => ({
                        items: [
                            {
                                id: "wj5ql8fugtzf3fm",
                                collectionId: "pbc_953728200",
                                tag: "v0.43.1",
                                draft: false,
                                prerelease: false,
                                created: "2026-12-08 18:16:01.077Z",
                                files: ["checksums.txt", `pocketbase_0.43.1_${suffix}`],
                            },
                        ],
                    }),
                };
            }
            if (url.startsWith("https://api.github.com/")) {
                return {
                    ok: true,
                    json: async () => [
                        {
                            tag_name: "v0.39.10",
                            draft: false,
                            prerelease: false,
                            published_at: "2026-09-01T00:00:00Z",
                            html_url: "https://github.com/pocketbase/pocketbase/releases/tag/v0.39.10",
                            assets: [
                                { name: "checksums.txt", browser_download_url: "https://github.com/c.txt" },
                                { name: `pocketbase_0.39.10_${suffix}`, browser_download_url: "https://github.com/pb.zip" },
                            ],
                        },
                    ],
                };
            }
            throw new Error(`Unexpected URL: ${url}`);
        };

        const vm = createVersionManager(
            { versionsDir: path.join(os.tmpdir(), "pockethost-nonexistent-versions"), githubToken: "ghp_secret123" },
            { fetch: mockFetch }
        );
        const result = await vm.listVersions(true);
        assert.equal(result.latestVersion, "0.43.1");
        assert.deepEqual(
            result.versions.map((v) => v.version),
            ["0.43.1", "0.39.10"]
        );
        assert.match(result.versions[0].releaseNotesUrl, /^https:\/\/ganigeorgiev\.com\/pocketbase\/pocketbase\/releases/);

        const bugstageCall = seenHeaders.find((c) => c.url.startsWith("https://ganigeorgiev.com/"));
        const githubCall = seenHeaders.find((c) => c.url.startsWith("https://api.github.com/"));
        assert.equal(bugstageCall.headers.Authorization, undefined);
        assert.equal(githubCall.headers.Authorization, "Bearer ghp_secret123");
    });

    it("blocks internal supervisor endpoints on the external control proxy (including encoded/normalized variants)", () => {
        assert.equal(isBlockedControlProxyPath("/api/host/internal"), true);
        assert.equal(isBlockedControlProxyPath("/api/host/internal/bootstrap"), true);
        assert.equal(isBlockedControlProxyPath("/api/host/internal/instances/app1/sync"), true);
        assert.equal(isBlockedControlProxyPath("//api/host/internal/bootstrap"), true);
        assert.equal(isBlockedControlProxyPath("/api/host//internal/bootstrap"), true);
        assert.equal(isBlockedControlProxyPath("/api/host/%69nternal/bootstrap"), true);
        assert.equal(isBlockedControlProxyPath("/api/host/foo/../internal/bootstrap"), true);
        assert.equal(isBlockedControlProxyPath("/api/host/%ZZ"), true);
        assert.equal(isBlockedControlProxyPath("/api/host/instances"), false);
        assert.equal(isBlockedControlProxyPath("/api/host/setup/status"), false);
    });

    it("provisions default superuser on createInstance and updates/deletes on updateInstanceSuperuser", async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pockethost-su-test-"));
        try {
            const instancesDir = path.join(tmpRoot, "instances");
            fs.mkdirSync(instancesDir, { recursive: true });
            const logFile = path.join(tmpRoot, "pb-calls.log");
            const fakeBin = path.join(tmpRoot, "pocketbase");
            fs.writeFileSync(
                fakeBin,
                `#!/usr/bin/env node\nconst fs = require("node:fs");\nfs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(process.argv.slice(2)) + "\\n");\n`,
                { mode: 0o755 }
            );

            const pm = createProcessManager(
                {
                    instancesDir,
                    adminEmail: "default@pockethost.local",
                    adminPassword: "defaultpassword123",
                },
                {
                    ensureVersionInstalled: async () => ({ version: "0.43.1", binPath: fakeBin }),
                }
            );

            const created = await pm.createInstance({
                slug: "demo-app",
                port: 18050,
                startNow: false,
            });
            assert.equal(created.superuserEmail, "default@pockethost.local");

            const updated = await pm.updateInstanceSuperuser({
                slug: "demo-app",
                email: "newadmin@example.com",
                password: "newpassword1234",
                previousEmail: "default@pockethost.local",
            });
            assert.equal(updated.superuserEmail, "newadmin@example.com");

            const calls = fs
                .readFileSync(logFile, "utf8")
                .trim()
                .split("\n")
                .map((line) => JSON.parse(line));

            const pbDataDir = path.join(instancesDir, "demo-app", "pb_data");
            assert.deepEqual(calls[0], [
                "superuser",
                "upsert",
                "default@pockethost.local",
                "defaultpassword123",
                `--dir=${pbDataDir}`,
            ]);
            assert.deepEqual(calls[1], [
                "superuser",
                "upsert",
                "newadmin@example.com",
                "newpassword1234",
                `--dir=${pbDataDir}`,
            ]);
            assert.deepEqual(calls[2], [
                "superuser",
                "delete",
                "default@pockethost.local",
                `--dir=${pbDataDir}`,
            ]);
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it("does not provision hardcoded default superuser credentials when ADMIN_EMAIL/ADMIN_PASSWORD are unset", async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pockethost-no-default-su-"));
        try {
            const instancesDir = path.join(tmpRoot, "instances");
            fs.mkdirSync(instancesDir, { recursive: true });
            const logFile = path.join(tmpRoot, "pb-calls.log");
            const fakeBin = path.join(tmpRoot, "pocketbase");
            fs.writeFileSync(
                fakeBin,
                `#!/usr/bin/env node\nconst fs = require("node:fs");\nfs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(process.argv.slice(2)) + "\\n");\n`,
                { mode: 0o755 }
            );

            const pm = createProcessManager(
                { instancesDir, adminEmail: "", adminPassword: "" },
                { ensureVersionInstalled: async () => ({ version: "0.43.1", binPath: fakeBin }) }
            );

            const created = await pm.createInstance({
                slug: "no-default-app",
                port: 18051,
                startNow: false,
            });
            assert.equal(created.superuserEmail, "");
            assert.equal(fs.existsSync(logFile), false);
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it("retries a crashed instance up to maxCrashRetries and recovers when healthy", async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pockethost-retry-ok-"));
        const net = require("node:net");
        const getFreePort = () =>
            new Promise((resolve, reject) => {
                const srv = net.createServer();
                srv.listen(0, "127.0.0.1", () => {
                    const { port } = srv.address();
                    srv.close(() => resolve(port));
                });
                srv.on("error", reject);
            });

        const port = await getFreePort();
        const countFile = path.join(tmpRoot, "starts.txt");
        const fakeBin = path.join(tmpRoot, "pocketbase");
        fs.writeFileSync(
            fakeBin,
            `#!/usr/bin/env node
const fs = require("node:fs");
const http = require("node:http");
const countFile = ${JSON.stringify(countFile)};
const count = fs.existsSync(countFile) ? Number(fs.readFileSync(countFile, "utf8")) + 1 : 1;
fs.writeFileSync(countFile, String(count));
const httpArg = process.argv.find((a) => a.startsWith("--http=")) || "--http=127.0.0.1:${port}";
const p = Number(httpArg.split(":").pop());
const srv = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ code: 200 }));
});
srv.listen(p, "127.0.0.1", () => {
    if (count === 1) {
        setTimeout(() => process.exit(1), 60);
    }
});
process.on("SIGTERM", () => srv.close(() => process.exit(0)));
`,
            { mode: 0o755 }
        );

        const pm = createProcessManager(
            {
                instancesDir: path.join(tmpRoot, "instances"),
                controlPort: 0,
                supervisorToken: "test-token",
                maxCrashRetries: 2,
                retryBaseDelayMs: 30,
                retryMaxDelayMs: 60,
                healthcheckTimeoutMs: 2000,
                healthcheckIntervalMs: 20,
            },
            { ensureVersionInstalled: async () => ({ version: "0.43.1", binPath: fakeBin }) }
        );

        try {
            const started = await pm.startInstance({ slug: "flaky-app", port });
            assert.equal(started.status, "running");

            const deadline = Date.now() + 3000;
            let snap = pm.getRuntimeSnapshot("flaky-app");
            while (Date.now() < deadline) {
                snap = pm.getRuntimeSnapshot("flaky-app");
                if (fs.existsSync(countFile) && Number(fs.readFileSync(countFile, "utf8")) >= 2 && snap.status === "running") {
                    break;
                }
                await new Promise((r) => setTimeout(r, 30));
            }

            assert.equal(Number(fs.readFileSync(countFile, "utf8")), 2);
            assert.equal(snap.status, "running");
            assert.equal(snap.retryCount, 1);
        } finally {
            await pm.shutdownAll();
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it("stops retrying after maxCrashRetries is exhausted and respects 0 retries", async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pockethost-retry-limit-"));
        const net = require("node:net");
        const getFreePort = () =>
            new Promise((resolve, reject) => {
                const srv = net.createServer();
                srv.listen(0, "127.0.0.1", () => {
                    const { port } = srv.address();
                    srv.close(() => resolve(port));
                });
                srv.on("error", reject);
            });

        const port = await getFreePort();
        const countFile = path.join(tmpRoot, "starts.txt");
        const fakeBin = path.join(tmpRoot, "pocketbase");
        fs.writeFileSync(
            fakeBin,
            `#!/usr/bin/env node
const fs = require("node:fs");
const countFile = ${JSON.stringify(countFile)};
const count = fs.existsSync(countFile) ? Number(fs.readFileSync(countFile, "utf8")) + 1 : 1;
fs.writeFileSync(countFile, String(count));
process.exit(1);
`,
            { mode: 0o755 }
        );

        const pm = createProcessManager(
            {
                instancesDir: path.join(tmpRoot, "instances"),
                controlPort: 0,
                supervisorToken: "test-token",
                maxCrashRetries: 2,
                retryBaseDelayMs: 25,
                retryMaxDelayMs: 50,
                healthcheckTimeoutMs: 500,
                healthcheckIntervalMs: 20,
            },
            { ensureVersionInstalled: async () => ({ version: "0.43.1", binPath: fakeBin }) }
        );

        try {
            await assert.rejects(() => pm.startInstance({ slug: "crash-app", port }));

            const deadline = Date.now() + 3000;
            let snap = pm.getRuntimeSnapshot("crash-app");
            while (Date.now() < deadline) {
                snap = pm.getRuntimeSnapshot("crash-app");
                if (snap.status === "error" && !snap.retrying && snap.retryCount === 2) {
                    break;
                }
                await new Promise((r) => setTimeout(r, 30));
            }

            // 1 initial start + 2 retries = 3 total attempts
            assert.equal(Number(fs.readFileSync(countFile, "utf8")), 3);
            assert.equal(snap.status, "error");
            assert.equal(snap.retryCount, 2);

            // Setting maxCrashRetries to 0 disables retries
            assert.equal(pm.setMaxCrashRetries(0), 0);
            assert.equal(pm.getMaxCrashRetries(), 0);
            fs.writeFileSync(countFile, "0");
            await assert.rejects(() => pm.startInstance({ slug: "crash-app", port }));
            await new Promise((r) => setTimeout(r, 120));
            assert.equal(Number(fs.readFileSync(countFile, "utf8")), 1);
            assert.equal(pm.getRuntimeSnapshot("crash-app").status, "error");
        } finally {
            await pm.shutdownAll();
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it("resets crash retry counter and retries again after crashRetryResetMinutes elapses", async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pockethost-retry-reset-"));
        const net = require("node:net");
        const getFreePort = () =>
            new Promise((resolve, reject) => {
                const srv = net.createServer();
                srv.listen(0, "127.0.0.1", () => {
                    const { port } = srv.address();
                    srv.close(() => resolve(port));
                });
                srv.on("error", reject);
            });

        const port = await getFreePort();
        const countFile = path.join(tmpRoot, "starts.txt");
        const fakeBin = path.join(tmpRoot, "pocketbase");
        // Fail on attempts 1..3 (initial + 2 retries), then succeed on attempt 4 after reset timer fires.
        fs.writeFileSync(
            fakeBin,
            `#!/usr/bin/env node
const fs = require("node:fs");
const http = require("node:http");
const countFile = ${JSON.stringify(countFile)};
const count = fs.existsSync(countFile) ? Number(fs.readFileSync(countFile, "utf8")) + 1 : 1;
fs.writeFileSync(countFile, String(count));
if (count <= 3) {
    process.exit(1);
}
const addr = process.argv.find((a) => a.startsWith("--http="))?.slice(7) || "127.0.0.1:${port}";
const [host, p] = addr.split(":");
const srv = http.createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ code: 200, message: "ok" }));
});
srv.listen(Number(p), host);
process.on("SIGTERM", () => srv.close(() => process.exit(0)));
`,
            { mode: 0o755 }
        );

        const pm = createProcessManager(
            {
                instancesDir: path.join(tmpRoot, "instances"),
                controlPort: 0,
                supervisorToken: "test-token",
                maxCrashRetries: 2,
                crashRetryResetMinutes: 60,
                retryBaseDelayMs: 25,
                retryMaxDelayMs: 40,
                retryExhaustedResetMs: 120,
                healthcheckTimeoutMs: 1500,
                healthcheckIntervalMs: 20,
            },
            { ensureVersionInstalled: async () => ({ version: "0.43.1", binPath: fakeBin }) }
        );

        try {
            assert.equal(pm.getCrashRetryResetMinutes(), 60);
            await assert.rejects(() => pm.startInstance({ slug: "reset-app", port }));

            const deadline = Date.now() + 5000;
            let snap = pm.getRuntimeSnapshot("reset-app");
            while (Date.now() < deadline) {
                snap = pm.getRuntimeSnapshot("reset-app");
                if (snap.status === "running") {
                    break;
                }
                await new Promise((r) => setTimeout(r, 30));
            }

            assert.equal(snap.status, "running");
            assert.equal(Number(fs.readFileSync(countFile, "utf8")), 4);
        } finally {
            await pm.shutdownAll();
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });
});
