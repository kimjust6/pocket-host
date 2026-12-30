const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const { createNpmClient } = require("../supervisor/npmClient.js");

describe("Nginx Proxy Manager client", () => {
    it("normalizes and validates proxy host payloads", () => {
        const client = createNpmClient();
        const normalized = client.normalizeProxyHostPayload({
            domain_names: "App.Example.com, api.example.com",
            forward_scheme: "http",
            forward_host: "pocket-host",
            forward_port: 18000,
            websockets_support: true,
        });
        assert.deepEqual(normalized.domain_names, ["app.example.com", "api.example.com"]);
        assert.equal(normalized.forward_port, 18000);
        assert.equal(normalized.allow_websocket_upgrade, true);
        assert.equal("websockets_support" in normalized, false);

        assert.throws(() => client.normalizeProxyHostPayload({ domain_names: "", forward_host: "x", forward_port: 80 }));
        assert.throws(() =>
            client.normalizeProxyHostPayload({ domain_names: "a.com", forward_host: "x", forward_port: 99999 })
        );
    });

    it("authenticates via /api/tokens and creates/lists proxy hosts", async () => {
        const calls = [];
        const mockFetch = async (url, init = {}) => {
            calls.push({ url, method: init.method || "GET", headers: init.headers || {} });
            if (url.endsWith("/api/tokens")) {
                return { ok: true, status: 200, json: async () => ({ token: "jwt-123" }) };
            }
            if (url.endsWith("/api/nginx/proxy-hosts") && init.method === "GET") {
                return { ok: true, status: 200, json: async () => [{ id: 7, domain_names: ["demo.example.com"] }] };
            }
            if (url.endsWith("/api/nginx/certificates")) {
                return { ok: true, status: 200, json: async () => [{ id: 2, nice_name: "Wildcard" }] };
            }
            if (url.endsWith("/api/nginx/proxy-hosts") && init.method === "POST") {
                return {
                    ok: true,
                    status: 201,
                    json: async () => ({ id: 8, domain_names: ["notes.example.com"], forward_port: 18001 }),
                };
            }
            return { ok: false, status: 404, json: async () => ({}) };
        };

        const client = createNpmClient({ fetch: mockFetch });
        const cfg = { url: "http://npm:81", identity: "admin@example.com", secret: "secret" };

        const testRes = await client.testConnection(cfg);
        assert.equal(testRes.proxyHostCount, 1);
        assert.equal(testRes.certificateCount, 1);

        const created = await client.createProxyHost(cfg, {
            domain_names: ["notes.example.com"],
            forward_host: "pocket-host",
            forward_port: 18001,
        });
        assert.equal(created.proxyHost.id, 8);
        assert.equal(calls.filter((c) => c.url.endsWith("/api/tokens")).length, 1);
    });

    it("auto-creates an NPM proxy host with wildcard SSL cert for a new instance and reuses existing ones", async () => {
        const postedPayloads = [];
        const existingHosts = [{ id: 10, domain_names: ["existing.example.com"], forward_port: 18000 }];
        const mockFetch = async (url, init = {}) => {
            if (url.endsWith("/api/tokens")) {
                return { ok: true, status: 200, json: async () => ({ token: "jwt-abc" }) };
            }
            if (url.endsWith("/api/nginx/proxy-hosts") && init.method === "GET") {
                return { ok: true, status: 200, json: async () => existingHosts };
            }
            if (url.endsWith("/api/nginx/certificates")) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => [{ id: 42, nice_name: "*.example.com", domain_names: ["*.example.com"] }],
                };
            }
            if (url.endsWith("/api/nginx/proxy-hosts") && init.method === "POST") {
                const payload = JSON.parse(init.body);
                postedPayloads.push(payload);
                return { ok: true, status: 201, json: async () => ({ id: 11, ...payload }) };
            }
            return { ok: false, status: 404, json: async () => ({}) };
        };

        const client = createNpmClient({ fetch: mockFetch });
        const cfg = { url: "http://npm:81", identity: "admin@example.com", secret: "secret" };

        const reused = await client.ensureInstanceProxyHost(cfg, {
            slug: "existing",
            baseDomain: "example.com",
            forwardHost: "pocket-host",
            forwardPort: 18000,
        });
        assert.equal(reused.created, false);
        assert.equal(reused.proxyHost.id, 10);
        assert.equal(postedPayloads.length, 0);

        const created = await client.ensureInstanceProxyHost(cfg, {
            slug: "my-app",
            baseDomain: "example.com",
            forwardHost: "pocket-host",
            forwardPort: 18001,
        });
        assert.equal(created.created, true);
        assert.equal(created.proxyHost.id, 11);
        assert.equal(postedPayloads.length, 1);
        assert.deepEqual(postedPayloads[0].domain_names, ["my-app.example.com"]);
        assert.equal(postedPayloads[0].forward_host, "pocket-host");
        assert.equal(postedPayloads[0].forward_port, 18001);
        assert.equal(postedPayloads[0].certificate_id, 42);
        assert.equal(postedPayloads[0].ssl_forced, true);
        assert.equal(postedPayloads[0].allow_websocket_upgrade, true);
    });
});
