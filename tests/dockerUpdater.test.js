const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
    compareSemver,
    normalizeDockerRepo,
    validateWebhookUrl,
    createDockerUpdater,
} = require("../supervisor/dockerUpdater.js");

describe("Docker Hub release checker & updater", () => {
    it("validates Docker repository names and compares semver cleanly", () => {
        assert.equal(normalizeDockerRepo("mletemps/pocket-host:latest"), "mletemps/pocket-host");
        assert.equal(normalizeDockerRepo("mletemps/pocket-host"), "mletemps/pocket-host");
        assert.throws(() => normalizeDockerRepo("invalid repo!"));
        assert.equal(compareSemver("1.0.6", "1.0.5") > 0, true);
        assert.equal(compareSemver("1.0.5", "1.0.5"), 0);
        assert.equal(compareSemver("1.0.4", "1.0.5") < 0, true);
    });

    it("checks Docker Hub for mletemps/pocket-host and detects newer releases", async () => {
        const mockFetch = async (url) => {
            assert.match(url, /^https:\/\/hub\.docker\.com\/v2\/repositories\/mletemps\/pocket-host\/tags/);
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    results: [
                        { name: "latest", digest: "sha256:abc", last_updated: "2026-12-16T20:00:00Z" },
                        { name: "1.0.7", digest: "sha256:abc", last_updated: "2026-12-16T20:00:00Z" },
                        { name: "1.0.5", digest: "sha256:old", last_updated: "2026-12-10T10:00:00Z" },
                    ],
                }),
            };
        };

        const updater = createDockerUpdater(
            {
                dockerImage: "mletemps/pocket-host",
                currentVersion: "1.0.5",
                dockerSocketPath: path.join(os.tmpdir(), "nonexistent-docker.sock"),
            },
            { fetch: mockFetch }
        );

        const res = await updater.checkLatestRelease();
        assert.equal(res.image, "mletemps/pocket-host");
        assert.equal(res.currentVersion, "1.0.5");
        assert.equal(res.latestVersion, "1.0.7");
        assert.equal(res.updateAvailable, true);
        assert.equal(res.updateConfigured, false);
    });

    it("triggers webhook update when configured and rejects SSRF webhook URLs", async () => {
        assert.throws(() => validateWebhookUrl("http://169.254.169.254/hook"), /link-local|metadata/i);
        assert.throws(() => validateWebhookUrl("http://127.0.0.1:8091/internal/x"), /internal PocketHost/i);

        const unconfigured = createDockerUpdater({
            dockerImage: "mletemps/pocket-host",
            dockerSocketPath: path.join(os.tmpdir(), "nonexistent-docker.sock"),
        });
        await assert.rejects(() => unconfigured.triggerDockerUpdate(), /DOCKER_UPDATE_WEBHOOK_URL/);

        const calls = [];
        const configured = createDockerUpdater(
            {
                dockerImage: "mletemps/pocket-host",
                currentVersion: "1.0.5",
                dockerUpdateWebhookUrl: "https://portainer.example.com/api/webhooks/123",
                dockerUpdateWebhookToken: "secret-hook-token",
            },
            {
                fetch: async (url, init) => {
                    if (url.startsWith("https://hub.docker.com/")) {
                        return {
                            ok: true,
                            status: 200,
                            json: async () => ({
                                results: [{ name: "9.9.9", digest: "sha256:new", last_updated: "2026-12-16T20:00:00Z" }],
                            }),
                        };
                    }
                    calls.push({ url, method: init.method, headers: init.headers });
                    return { ok: true, status: 204, text: async () => "" };
                },
            }
        );

        const result = await configured.triggerDockerUpdate();
        assert.equal(result.ok, true);
        assert.equal(calls.length, 1);
        assert.equal(calls[0].method, "POST");
        assert.equal(calls[0].headers.Authorization, "Bearer secret-hook-token");
    });

    it("pulls and spawns a helper container via Docker socket when mounted", async () => {
        const tmpSock = path.join(os.tmpdir(), `ph-mock-sock-${Date.now()}`);
        fs.writeFileSync(tmpSock, "");
        const calls = [];
        try {
            const updater = createDockerUpdater(
                { dockerImage: "mletemps/pocket-host", currentVersion: "1.0.5", dockerSocketPath: tmpSock },
                {
                    fetch: async () => ({
                        ok: true,
                        status: 200,
                        json: async () => ({
                            results: [
                                { name: "latest", digest: "sha256:newer", last_updated: "2026-12-16T20:00:00Z" },
                                { name: "9.9.9", digest: "sha256:newer", last_updated: "2026-12-16T20:00:00Z" },
                            ],
                        }),
                    }),
                    dockerSocket: async (_sock, method, apiPath, body) => {
                        calls.push({ method, apiPath, body });
                        if (method === "GET" && apiPath.startsWith("/containers/")) {
                            return { status: 200, text: "", json: { Id: "container123", Image: "sha256:oldimg123" } };
                        }
                        if (method === "GET" && apiPath.startsWith("/images/")) {
                            return { status: 200, text: "", json: { RepoDigests: ["mletemps/pocket-host@sha256:old"] } };
                        }
                        if (method === "POST" && apiPath.startsWith("/images/create")) {
                            return { status: 200, text: '{"status":"Pull complete"}\n', json: null };
                        }
                        if (method === "POST" && apiPath === "/containers/create") {
                            return { status: 201, text: "", json: { Id: "helper456" } };
                        }
                        if (method === "POST" && apiPath === "/containers/helper456/start") {
                            return { status: 204, text: "", json: null };
                        }
                        throw new Error(`Unexpected socket call: ${method} ${apiPath}`);
                    },
                }
            );

            const res = await updater.triggerDockerUpdate();
            assert.equal(res.ok, true);
            assert.equal(res.method, "docker-socket");
            assert.equal(calls.length, 5);
            const createCall = calls.find((c) => c.method === "POST" && c.apiPath === "/containers/create");
            assert.equal(createCall.body.Image, "mletemps/pocket-host:latest");
            assert.equal(createCall.body.HostConfig.AutoRemove, true);
            assert.ok(createCall.body.Env.includes("SELF_UPDATE_OLD_IMAGE_ID=sha256:oldimg123"));
            assert.match(createCall.body.Entrypoint[2], /DELETE.*\/images\//);
        } finally {
            fs.rmSync(tmpSock, { force: true });
        }
    });

    it("skips repull when the running Docker image is already the latest", async () => {
        const tmpSock = path.join(os.tmpdir(), `ph-mock-sock-latest-${Date.now()}`);
        fs.writeFileSync(tmpSock, "");
        const socketCalls = [];
        try {
            const updater = createDockerUpdater(
                {
                    dockerImage: "mletemps/pocket-host",
                    currentVersion: "1.0.5",
                    dockerSocketPath: tmpSock,
                },
                {
                    fetch: async () => ({
                        ok: true,
                        status: 200,
                        json: async () => ({
                            results: [
                                { name: "latest", digest: "sha256:same", last_updated: "2026-12-16T20:00:00Z" },
                                { name: "1.0.5", digest: "sha256:same", last_updated: "2026-12-16T20:00:00Z" },
                            ],
                        }),
                    }),
                    dockerSocket: async (_sock, method, apiPath) => {
                        socketCalls.push({ method, apiPath });
                        if (method === "GET" && apiPath.startsWith("/containers/")) {
                            return { status: 200, text: "", json: { Id: "container123", Image: "sha256:localimg" } };
                        }
                        if (method === "GET" && apiPath.startsWith("/images/")) {
                            return {
                                status: 200,
                                text: "",
                                json: { RepoDigests: ["mletemps/pocket-host@sha256:same"] },
                            };
                        }
                        throw new Error(`Should not pull or recreate when already latest: ${method} ${apiPath}`);
                    },
                }
            );

            const res = await updater.triggerDockerUpdate();
            assert.equal(res.ok, true);
            assert.equal(res.alreadyLatest, true);
            assert.equal(socketCalls.some((c) => c.apiPath.startsWith("/images/create")), false);
        } finally {
            fs.rmSync(tmpSock, { force: true });
        }
    });

    it("falls back to container name 'pocket-host' when os.hostname() is not a container ID", async () => {
        const tmpSock = path.join(os.tmpdir(), `ph-mock-sock-fallback-${Date.now()}`);
        fs.writeFileSync(tmpSock, "");
        try {
            const updater = createDockerUpdater(
                {
                    dockerImage: "mletemps/pocket-host",
                    currentVersion: "1.0.5",
                    dockerSocketPath: tmpSock,
                },
                {
                    fetch: async () => ({
                        ok: true,
                        status: 200,
                        json: async () => ({
                            results: [{ name: "1.0.5", digest: "sha256:same", last_updated: "2026-12-16T20:00:00Z" }],
                        }),
                    }),
                    dockerSocket: async (_sock, method, apiPath) => {
                        if (method === "GET" && apiPath === "/containers/pocket-host/json") {
                            return { status: 200, text: "", json: { Id: "ph123", Image: "sha256:img" } };
                        }
                        if (method === "GET" && apiPath.startsWith("/containers/")) {
                            return { status: 404, text: "", json: { message: "No such container" } };
                        }
                        if (method === "GET" && apiPath.startsWith("/images/")) {
                            return { status: 200, text: "", json: { RepoDigests: ["mletemps/pocket-host@sha256:same"] } };
                        }
                        throw new Error(`Unexpected call: ${method} ${apiPath}`);
                    },
                }
            );

            const res = await updater.triggerDockerUpdate();
            assert.equal(res.ok, true);
            assert.equal(res.alreadyLatest, true);
        } finally {
            fs.rmSync(tmpSock, { force: true });
        }
    });
});
