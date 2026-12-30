const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const {
    slugifyName,
    validateSlug,
    validateSemver,
    validateVersionSelection,
    validateEnvVars,
    parseEnvVarsField,
    allocateNextPort,
    mergeRuntimeState,
} = require("../pb_hooks/pages/utils/instances.js");
const { constantTimeEqual } = require("../pb_hooks/pages/utils/http.js");
const { callSupervisor } = require("../pb_hooks/pages/utils/supervisorClient.js");

describe("instance validation & allocation helpers", () => {
    it("slugifies display names cleanly", () => {
        assert.equal(slugifyName("  CRM Backend 01! "), "crm-backend-01");
        assert.equal(slugifyName("---My___App---"), "my-app");
    });

    it("rejects invalid and reserved slugs", () => {
        assert.equal(validateSlug("my-app").valid, true);
        assert.equal(validateSlug("a").valid, true);
        assert.equal(validateSlug("-bad").valid, false);
        assert.equal(validateSlug("../escape").valid, false);
        assert.equal(validateSlug("control").valid, false);
        assert.equal(validateSlug("api").valid, false);
        assert.equal(validateSlug("healthz").valid, false);
    });

    it("validates semver and version selection modes", () => {
        assert.deepEqual(validateSemver("v0.39.10"), { valid: true, version: "0.39.10" });
        assert.equal(validateSemver("not-a-ver").valid, false);

        assert.deepEqual(validateVersionSelection("latest", ""), {
            valid: true,
            versionMode: "latest",
            pinnedVersion: "",
        });
        assert.deepEqual(validateVersionSelection("pinned", "v0.39.6"), {
            valid: true,
            versionMode: "pinned",
            pinnedVersion: "0.39.6",
        });
        assert.equal(validateVersionSelection("pinned", "").valid, false);
    });

    it("allocates the lowest free port in range and throws when exhausted", () => {
        assert.equal(allocateNextPort([18000, 18002], 18000, 18005), 18001);
        assert.throws(() => allocateNextPort([18000, 18001], 18000, 18001));
    });

    it("merges live runtime state and computes subdomain access URLs", () => {
        const merged = mergeRuntimeState(
            {
                id: "1",
                name: "Notes",
                slug: "notes",
                port: 18000,
                versionMode: "latest",
                pinnedVersion: "",
                resolvedVersion: "0.39.6",
                status: "stopped",
            },
            { status: "running", pid: 1234, resolvedVersion: "0.39.10", uptimeSeconds: 42 },
            { routingMode: "subdomain", baseDomain: "pb.example.com" }
        );
        assert.equal(merged.status, "running");
        assert.equal(merged.pid, 1234);
        assert.equal(merged.resolvedVersion, "0.39.10");
        assert.equal(merged.accessUrl, "https://notes.pb.example.com");
    });

    it("validates and normalizes per-instance environment variables", () => {
        assert.deepEqual(validateEnvVars({ API_KEY: "secret", PORT_HINT: 3000 }), {
            valid: true,
            envVars: { API_KEY: "secret", PORT_HINT: "3000" },
        });
        assert.equal(validateEnvVars({ "123_BAD": "x" }).valid, false);
        assert.equal(validateEnvVars({ SUPERVISOR_TOKEN: "leak" }).valid, false);
        assert.deepEqual(parseEnvVarsField('{"FOO":"bar","SUPERVISOR_TOKEN":"nope"}'), { FOO: "bar" });
    });
});

describe("http & supervisorClient helpers", () => {
    it("compares tokens in constant time", () => {
        assert.equal(constantTimeEqual("abc123", "abc123"), true);
        assert.equal(constantTimeEqual("abc123", "abc124"), false);
        assert.equal(constantTimeEqual("abc", "abcd"), false);
    });

    it("fails closed when SUPERVISOR_TOKEN is missing and sends Bearer token when set", () => {
        const prev = process.env.SUPERVISOR_TOKEN;
        delete process.env.SUPERVISOR_TOKEN;
        try {
            const unauth = callSupervisor("GET", "/internal/instances", null, 5, () => {
                throw new Error("should not be called");
            });
            assert.equal(unauth.ok, false);
            assert.equal(unauth.status, 503);

            process.env.SUPERVISOR_TOKEN = "test-secret-token";
            let captured = null;
            const res = callSupervisor("POST", "/internal/versions/refresh", { force: true }, 10, (req) => {
                captured = req;
                return { statusCode: 200, json: { latestVersion: "0.39.10" } };
            });
            assert.equal(res.ok, true);
            assert.equal(captured.headers.Authorization, "Bearer test-secret-token");
            assert.equal(res.data.latestVersion, "0.39.10");
        } finally {
            if (prev === undefined) delete process.env.SUPERVISOR_TOKEN;
            else process.env.SUPERVISOR_TOKEN = prev;
        }
    });
});
