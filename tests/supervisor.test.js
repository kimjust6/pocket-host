const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");

const { loadConfig, resolveSafeInstanceDir, resolveSafeVersionPaths } = require("../supervisor/config.js");
const { parseChecksums, createVersionManager } = require("../supervisor/versions.js");
const { resolveProxyTarget, sendUnavailableResponse } = require("../supervisor/proxy.js");
const {
    shouldAutostartOnBoot,
    resolveInstanceSuperuserCredentials,
    buildInstanceSpawnEnv,
} = require("../supervisor/processManager.js");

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

    it("picks the highest semver as latestVersion even if GitHub releases are out of order", async () => {
        const suffix = process.platform === "darwin" ? "darwin" : "linux";
        const arch = process.arch === "arm64" ? "arm64" : "amd64";
        const assetSuffix = `${suffix}_${arch}.zip`;
        const mockFetch = async () => ({
            ok: true,
            status: 200,
            json: async () => [
                {
                    tag_name: "v0.25.9",
                    draft: false,
                    prerelease: false,
                    assets: [{ name: `pocketbase_0.25.9_${assetSuffix}`, browser_download_url: "https://example.com/0.25.9.zip" }],
                },
                {
                    tag_name: "v0.36.10",
                    draft: false,
                    prerelease: false,
                    assets: [{ name: `pocketbase_0.36.10_${assetSuffix}`, browser_download_url: "https://example.com/0.36.10.zip" }],
                },
                {
                    tag_name: "v0.36.2",
                    draft: false,
                    prerelease: false,
                    assets: [{ name: `pocketbase_0.36.2_${assetSuffix}`, browser_download_url: "https://example.com/0.36.2.zip" }],
                },
            ],
        });

        const vm = createVersionManager(
            { versionsDir: path.join(os.tmpdir(), `pockethost-ver-test-${Date.now()}`) },
            { fetch: mockFetch }
        );
        const res = await vm.listVersions(true);
        assert.equal(res.latestVersion, "0.36.10");
        assert.deepEqual(
            res.versions.map((v) => v.version),
            ["0.36.10", "0.36.2", "0.25.9"]
        );
        assert.equal(res.versions[0].isLatest, true);
        assert.equal(res.versions[1].isLatest, false);
        assert.equal(await vm.resolveLatestVersion(false), "0.36.10");
    });

    it("fetches newer PocketBase releases from ganigeorgiev.com and merges with GitHub releases", async () => {
        const suffix = process.platform === "darwin" ? "darwin" : "linux";
        const arch = process.arch === "arm64" ? "arm64" : "amd64";
        const assetSuffix = `${suffix}_${arch}.zip`;
        const seenAuthHeaders = [];

        const mockFetch = async (url, opts = {}) => {
            seenAuthHeaders.push({ url, auth: opts.headers?.Authorization || "" });
            if (url.startsWith("https://ganigeorgiev.com/")) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        items: [
                            {
                                id: "sy3x1yr5n3ynkq8",
                                collectionId: "pbc_953728200",
                                tag: "v0.44.0",
                                draft: false,
                                created: "2026-12-29 11:31:35.364Z",
                                files: ["checksums.txt", `pocketbase_0.44.0_${assetSuffix}`],
                            },
                            {
                                id: "draftid12345678",
                                collectionId: "pbc_953728200",
                                tag: "v0.45.0",
                                draft: true,
                                created: "2026-12-30 11:31:35.364Z",
                                files: ["checksums.txt", `pocketbase_0.45.0_${assetSuffix}`],
                            },
                        ],
                    }),
                };
            }
            return {
                ok: false,
                status: 403,
                text: async () => "rate limit exceeded",
            };
        };

        const vm = createVersionManager(
            {
                versionsDir: path.join(os.tmpdir(), `pockethost-bugstage-test-${Date.now()}`),
                githubToken: "ghp_secret_token",
            },
            { fetch: mockFetch }
        );

        const releases = await vm.fetchRemoteReleases(true);
        assert.equal(releases.length, 1);
        assert.equal(releases[0].version, "0.44.0");
        assert.equal(
            releases[0].downloadUrl,
            `https://ganigeorgiev.com/api/files/pbc_953728200/sy3x1yr5n3ynkq8/pocketbase_0.44.0_${assetSuffix}`
        );
        assert.equal(
            releases[0].checksumUrl,
            "https://ganigeorgiev.com/api/files/pbc_953728200/sy3x1yr5n3ynkq8/checksums.txt"
        );

        const bugstageCall = seenAuthHeaders.find((c) => c.url.startsWith("https://ganigeorgiev.com/"));
        const githubCall = seenAuthHeaders.find((c) => c.url.startsWith("https://api.github.com/"));
        assert.equal(bugstageCall.auth, "");
        assert.equal(githubCall.auth, "Bearer ghp_secret_token");

        const res = await vm.listVersions(false);
        assert.equal(res.latestVersion, "0.44.0");
        assert.equal(res.remoteError, "");
    });

    it("checks Docker Hub for the latest PocketHost semver tag", async () => {
        const mockFetch = async () => ({
            ok: true,
            status: 200,
            json: async () => ({
                results: [{ name: "latest" }, { name: "1.0.15" }, { name: "99.0.0" }, { name: "1.0.16" }],
            }),
        });

        const vm = createVersionManager(
            { versionsDir: path.join(os.tmpdir(), `pockethost-docker-test-${Date.now()}`), dockerImage: "mletemps/pocket-host:latest" },
            { fetch: mockFetch }
        );
        const status = await vm.checkDockerImageUpdate(true);
        assert.equal(status.image, "mletemps/pocket-host");
        assert.equal(status.latestVersion, "99.0.0");
        assert.equal(status.updateAvailable, true);
    });

    it("loads default instance admin credentials and resolves per-instance fallback without leaking to child env", () => {
        const cfg = loadConfig({
            DEFAULT_INSTANCE_ADMIN_EMAIL: "  default@example.com ",
            DEFAULT_INSTANCE_ADMIN_PASSWORD: "supersecretpassword",
        });
        assert.equal(cfg.defaultInstanceAdminEmail, "default@example.com");
        assert.equal(cfg.defaultInstanceAdminPassword, "supersecretpassword");

        // Falls back to defaults when per-instance credentials are omitted
        assert.deepEqual(resolveInstanceSuperuserCredentials({}, cfg), {
            email: "default@example.com",
            password: "supersecretpassword",
        });

        // Uses explicit credentials when provided and never mixes explicit email with default password
        assert.deepEqual(
            resolveInstanceSuperuserCredentials(
                { superuserEmail: "custom@example.com", superuserPassword: "custompassword123" },
                cfg
            ),
            { email: "custom@example.com", password: "custompassword123" }
        );
        assert.deepEqual(
            resolveInstanceSuperuserCredentials({ superuserEmail: "custom@example.com", superuserPassword: "" }, cfg),
            { email: "custom@example.com", password: "" }
        );

        // Strips default instance admin env vars from child instance process environment
        const prevEmail = process.env.DEFAULT_INSTANCE_ADMIN_EMAIL;
        const prevPass = process.env.DEFAULT_INSTANCE_ADMIN_PASSWORD;
        try {
            process.env.DEFAULT_INSTANCE_ADMIN_EMAIL = "default@example.com";
            process.env.DEFAULT_INSTANCE_ADMIN_PASSWORD = "supersecretpassword";
            const spawnEnv = buildInstanceSpawnEnv({ CUSTOM_VAR: "ok" });
            assert.equal(spawnEnv.DEFAULT_INSTANCE_ADMIN_EMAIL, undefined);
            assert.equal(spawnEnv.DEFAULT_INSTANCE_ADMIN_PASSWORD, undefined);
            assert.equal(spawnEnv.CUSTOM_VAR, "ok");
        } finally {
            if (prevEmail === undefined) delete process.env.DEFAULT_INSTANCE_ADMIN_EMAIL;
            else process.env.DEFAULT_INSTANCE_ADMIN_EMAIL = prevEmail;
            if (prevPass === undefined) delete process.env.DEFAULT_INSTANCE_ADMIN_PASSWORD;
            else process.env.DEFAULT_INSTANCE_ADMIN_PASSWORD = prevPass;
        }
    });
});
