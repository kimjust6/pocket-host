const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { parseArgs, stagePocketPagesBundle } = require("../scripts/push.js");

describe("pocket-host-push CLI", () => {
    it("parses CLI flags cleanly", () => {
        const opts = parseArgs([
            "--slug",
            "My-App",
            "--dir",
            "/tmp/app",
            "--host",
            "10.0.0.5",
            "--port",
            "2223",
            "--clean",
            "--restart",
            "--dry-run",
        ]);
        assert.equal(opts.slug, "my-app");
        assert.equal(opts.host, "10.0.0.5");
        assert.equal(opts.port, 2223);
        assert.equal(opts.clean, true);
        assert.equal(opts.restart, true);
        assert.equal(opts.dryRun, true);
    });

    it("stages pb_hooks, pb_public, and pb_migrations without SQLite db files", () => {
        const proj = fs.mkdtempSync(path.join(os.tmpdir(), "ph-proj-"));
        fs.mkdirSync(path.join(proj, "pb_hooks", "pages"), { recursive: true });
        fs.mkdirSync(path.join(proj, "pb_migrations"), { recursive: true });
        fs.mkdirSync(path.join(proj, "pb_public", "assets"), { recursive: true });
        fs.writeFileSync(path.join(proj, "pb_hooks", "pages", "index.ejs"), "<h1>Hi</h1>");
        fs.writeFileSync(path.join(proj, "pb_migrations", "001_init.js"), "// migration");
        fs.writeFileSync(path.join(proj, "pb_migrations", "data.db"), "ignore-me");
        fs.writeFileSync(path.join(proj, "pb_public", "assets", "main.js"), "console.log(1);");
        fs.writeFileSync(path.join(proj, "package.json"), JSON.stringify({ name: "demo", version: "1.0.0" }));

        const { stagingDir, stats } = stagePocketPagesBundle(proj, { skipBuild: true, skipDeps: true });
        try {
            assert.equal(fs.existsSync(path.join(stagingDir, "pb_hooks", "pages", "index.ejs")), true);
            assert.equal(fs.existsSync(path.join(stagingDir, "pb_migrations", "001_init.js")), true);
            assert.equal(fs.existsSync(path.join(stagingDir, "pb_migrations", "data.db")), false);
            assert.equal(fs.existsSync(path.join(stagingDir, "pb_public", "assets", "main.js")), true);
            assert.equal(stats.files, 4);
        } finally {
            fs.rmSync(stagingDir, { recursive: true, force: true });
            fs.rmSync(proj, { recursive: true, force: true });
        }
    });
});
