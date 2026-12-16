const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");

const { resolveSafeInstanceDir, resolveSafeVersionPaths } = require("../supervisor/config.js");
const { parseChecksums } = require("../supervisor/versions.js");
const { resolveProxyTarget } = require("../supervisor/proxy.js");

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
});
