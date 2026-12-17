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

    it("rejects SSRF targets (cloud metadata, embedded credentials, internal control/supervisor ports)", async () => {
        const client = createNpmClient({
            fetch: async () => {
                throw new Error("fetch should not be called for blocked URLs");
            },
        });

        await assert.rejects(
            () => client.testConnection({ url: "http://169.254.169.254", identity: "a@b.com", secret: "pw" }),
            /link-local|metadata/i
        );
        await assert.rejects(
            () => client.testConnection({ url: "http://user:pass@npm:81", identity: "a@b.com", secret: "pw" }),
            /embedded credentials/i
        );
        await assert.rejects(
            () => client.testConnection({ url: "http://127.0.0.1:8091", identity: "a@b.com", secret: "pw" }),
            /internal PocketHost/i
        );
        await assert.rejects(
            () => client.testConnection({ url: "http://localhost:8090", identity: "a@b.com", secret: "pw" }),
            /internal PocketHost/i
        );
    });
});
