const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { parseArgs, stagePocketPagesBundle } = require("../scripts/push.js");
const { pruneRemoteStale, runPush, countDirectories, createProgressReporter, uploadStagedBundle } = require("../packages/cli/src/push.js");
const cliPkg = require("../packages/cli/package.json");

describe("mlt-cli / pocket-host-push CLI", () => {
    it("exposes mlt-cli package metadata and help output", () => {
        assert.equal(cliPkg.name, "@mletemps/pocket-cli");
        assert.equal(cliPkg.bin["mlt-cli"], "bin/mlt-cli.js");
        const out = execFileSync(process.execPath, [path.resolve("packages/cli/bin/mlt-cli.js"), "--help"], {
            encoding: "utf8",
        });
        assert.match(out, /PocketHost CLI \(@mletemps\/pocket-cli\)/);
        assert.match(out, /login/);
        assert.match(out, /push \| deploy/);
        assert.match(out, /secrets <list\|set\|rm>/);

        const pushHelp = execFileSync(
            process.execPath,
            [path.resolve("packages/cli/bin/mlt-cli.js"), "push", "--help"],
            { encoding: "utf8" }
        );
        assert.match(pushHelp, /Usage: mlt-cli push --slug <instance-slug>/);
    });

    it("parses CLI flags cleanly with or without push subcommand", () => {
        const opts = parseArgs([
            "push",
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
        assert.equal(opts.prune, true);
        assert.equal(opts.restart, true);
        assert.equal(opts.dryRun, true);
        assert.equal(parseArgs(["--no-prune"]).prune, false);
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

    it("prunes stale remote files and directories while preserving pb_data and backups", async () => {
        const localDir = fs.mkdtempSync(path.join(os.tmpdir(), "ph-prune-"));
        fs.mkdirSync(path.join(localDir, "pb_hooks"), { recursive: true });
        fs.writeFileSync(path.join(localDir, "pb_hooks", "keep.js"), "// keep");
        fs.writeFileSync(path.join(localDir, "package.json"), "{}");

        const deletedFiles = [];
        const removedDirs = [];
        const mockTree = {
            "/my-app": [
                { name: "pb_data", type: "d" },
                { name: "backups", type: "d" },
                { name: "pb_hooks", type: "d" },
                { name: "pb_public", type: "d" },
                { name: "package.json", type: "-" },
                { name: "old-root.txt", type: "-" },
            ],
            "/my-app/pb_hooks": [
                { name: "keep.js", type: "-" },
                { name: "stale.js", type: "-" },
            ],
        };

        const mockSftp = {
            async list(dir) {
                return mockTree[dir] || [];
            },
            async delete(p) {
                deletedFiles.push(p);
            },
            async rmdir(p) {
                removedDirs.push(p);
            },
        };

        try {
            const pruned = await pruneRemoteStale(mockSftp, "/my-app", localDir);
            assert.equal(pruned, 3);
            assert.deepEqual(deletedFiles.sort(), ["/my-app/old-root.txt", "/my-app/pb_hooks/stale.js"]);
            assert.deepEqual(removedDirs, ["/my-app/pb_public"]);
        } finally {
            fs.rmSync(localDir, { recursive: true, force: true });
        }
    });

    it("loads .pockethostrc.json from parent directories and lets CLI flags override it", () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), "ph-rc-"));
        const sub = path.join(root, "nested", "sub");
        const appDir = path.join(root, "apps", "wedding");
        fs.mkdirSync(sub, { recursive: true });
        fs.mkdirSync(appDir, { recursive: true });

        const rcPath = path.join(root, ".pockethostrc.json");
        fs.writeFileSync(
            rcPath,
            JSON.stringify({
                slug: "Wedding-Site",
                dir: "./apps/wedding",
                host: "10.10.0.2",
                port: 2229,
                httpUrl: "https://host.example.com/",
                user: "deploy@example.com",
                password: "rc-password",
                restart: true,
                clean: true,
                prune: false,
                skipBuild: true,
                skipDeps: true,
                includeEnv: true,
            })
        );

        const prevEnv = {
            POCKETHOST_USER: process.env.POCKETHOST_USER,
            POCKETHOST_PASS: process.env.POCKETHOST_PASS,
            ADMIN_EMAIL: process.env.ADMIN_EMAIL,
            ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
        };
        delete process.env.POCKETHOST_USER;
        delete process.env.POCKETHOST_PASS;
        delete process.env.ADMIN_EMAIL;
        delete process.env.ADMIN_PASSWORD;

        try {
            const fromSub = parseArgs(["push"], sub);
            assert.equal(fromSub.slug, "wedding-site");
            assert.equal(fromSub.dir, appDir);
            assert.equal(fromSub.host, "10.10.0.2");
            assert.equal(fromSub.port, 2229);
            assert.equal(fromSub.httpUrl, "https://host.example.com");
            assert.equal(fromSub.user, "deploy@example.com");
            assert.equal(fromSub.password, "rc-password");
            assert.equal(fromSub.restart, true);
            assert.equal(fromSub.clean, true);
            assert.equal(fromSub.prune, false);
            assert.equal(fromSub.skipBuild, true);
            assert.equal(fromSub.skipDeps, true);
            assert.equal(fromSub.includeEnv, true);
            assert.equal(fromSub.configPath, rcPath);

            const overridden = parseArgs(
                ["push", "--slug", "override", "--dir", sub, "--host", "192.168.1.10"],
                sub
            );
            assert.equal(overridden.slug, "override");
            assert.equal(overridden.dir, sub);
            assert.equal(overridden.host, "192.168.1.10");
        } finally {
            for (const [k, v] of Object.entries(prevEnv)) {
                if (v === undefined) delete process.env[k];
                else process.env[k] = v;
            }
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    it("supports --config <path> and mlt-cli init", () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ph-init-"));
        const customCfg = path.join(tmp, "deploy.json");
        try {
            execFileSync(
                process.execPath,
                [
                    path.resolve("packages/cli/bin/mlt-cli.js"),
                    "init",
                    "test",
                    "--dir",
                    "./wedding",
                    "--restart",
                    "--out",
                    customCfg,
                ],
                { cwd: tmp, encoding: "utf8" }
            );
            const written = JSON.parse(fs.readFileSync(customCfg, "utf8"));
            assert.equal(written.slug, "test");
            assert.equal(written.dir, "./wedding");
            assert.equal(written.restart, true);

            const parsed = parseArgs(["push", "--config", customCfg], tmp);
            assert.equal(parsed.slug, "test");
            assert.equal(parsed.dir, path.join(tmp, "wedding"));
            assert.equal(parsed.restart, true);

            assert.throws(() => {
                execFileSync(
                    process.execPath,
                    [path.resolve("packages/cli/bin/mlt-cli.js"), "init", "test", "--out", customCfg],
                    { cwd: tmp, stdio: "pipe" }
                );
            });
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    it("prompts and writes .pockethostrc.json on push when configuration is missing", async () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ph-prompt-"));
        const appDir = path.join(tmp, "wedding");
        fs.mkdirSync(path.join(appDir, "pb_hooks"), { recursive: true });
        fs.writeFileSync(path.join(appDir, "pb_hooks", "main.pb.js"), "// hook");
        fs.writeFileSync(path.join(appDir, "package.json"), JSON.stringify({ name: "wedding", version: "1.0.0" }));

        const answers = [
            "test-site",
            "./wedding",
            "127.0.0.1",
            "2222",
            "http://127.0.0.1:8080",
            "y",
            "n",
        ];
        const prompts = [];
        const ask = async (q) => {
            prompts.push(q);
            return answers.shift() ?? "";
        };

        try {
            await runPush(["--dry-run", "--skip-build", "--skip-deps"], { cwd: tmp, ask });

            const rcPath = path.join(tmp, ".pockethostrc.json");
            assert.equal(fs.existsSync(rcPath), true);
            const saved = JSON.parse(fs.readFileSync(rcPath, "utf8"));
            assert.equal(saved.slug, "test-site");
            assert.equal(saved.dir, "./wedding");
            assert.equal(saved.host, "127.0.0.1");
            assert.equal(saved.port, 2222);
            assert.equal(saved.httpUrl, "http://127.0.0.1:8080");
            assert.equal(saved.user, undefined);
            assert.equal(saved.password, undefined);
            assert.equal(saved.restart, true);
            assert.equal(saved.clean, false);
            assert.equal(prompts.length, 7);

            const emptyTmp = fs.mkdtempSync(path.join(os.tmpdir(), "ph-empty-"));
            try {
                await assert.rejects(
                    () => runPush(["--dry-run"], { cwd: emptyTmp }),
                    /valid non-reserved --slug is required/i
                );
            } finally {
                fs.rmSync(emptyTmp, { recursive: true, force: true });
            }
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });

    it("reports directory checks and pruned paths via callbacks and TTY progress bar", async () => {
        const localDir = fs.mkdtempSync(path.join(os.tmpdir(), "ph-prog-"));
        fs.mkdirSync(path.join(localDir, "pb_hooks", "pages"), { recursive: true });
        fs.writeFileSync(path.join(localDir, "pb_hooks", "pages", "index.ejs"), "<p>hi</p>");

        assert.equal(countDirectories(localDir), 3);

        const mockTree = {
            "/test": [
                { name: "pb_hooks", type: "d" },
                { name: "stale.txt", type: "-" },
            ],
            "/test/pb_hooks": [
                { name: "pages", type: "d" },
                { name: "old-dir", type: "d" },
            ],
            "/test/pb_hooks/pages": [{ name: "index.ejs", type: "-" }],
        };
        const mockSftp = {
            async list(dir) {
                return mockTree[dir] || [];
            },
            async delete() {},
            async rmdir() {},
        };

        const checkedDirs = [];
        const prunedItems = [];
        const chunks = [];
        const fakeStream = {
            isTTY: true,
            columns: 90,
            write(s) {
                chunks.push(s);
            },
        };

        const progress = createProgressReporter({ total: countDirectories(localDir), stream: fakeStream, width: 10 });
        try {
            const pruned = await pruneRemoteStale(mockSftp, "/test", localDir, {
                onDirCheck(dir) {
                    checkedDirs.push(dir);
                    progress.update({ current: checkedDirs.length, pruned: prunedItems.length, label: dir });
                },
                onPrune(remotePath, isDir) {
                    prunedItems.push({ remotePath, isDir });
                    progress.update({ current: checkedDirs.length, pruned: prunedItems.length, label: remotePath });
                },
            });
            progress.finish();

            assert.equal(pruned, 2);
            assert.deepEqual(checkedDirs, ["/test", "/test/pb_hooks", "/test/pb_hooks/pages"]);
            assert.deepEqual(prunedItems, [
                { remotePath: "/test/pb_hooks/old-dir", isDir: true },
                { remotePath: "/test/stale.txt", isDir: false },
            ]);
            assert.ok(chunks.some((c) => c.includes("[██████████] 100% (3/3 dirs, 2 pruned)")));
            assert.equal(chunks[chunks.length - 1], "\r\x1b[K");
        } finally {
            fs.rmSync(localDir, { recursive: true, force: true });
        }
    });

    it("reports overall file and byte progress while uploading directories and files", async () => {
        const stagingDir = fs.mkdtempSync(path.join(os.tmpdir(), "ph-upload-"));
        const modFile = path.join(stagingDir, "node_modules", "pkg", "index.js");
        const hookFile = path.join(stagingDir, "pb_hooks", "main.pb.js");
        const pkgFile = path.join(stagingDir, "package.json");
        fs.mkdirSync(path.dirname(modFile), { recursive: true });
        fs.mkdirSync(path.dirname(hookFile), { recursive: true });
        fs.writeFileSync(modFile, "module.exports = 1;");
        fs.writeFileSync(hookFile, "// hook");
        fs.writeFileSync(pkgFile, '{"name":"demo"}');

        const listeners = new Map();
        const mockSftp = {
            on(event, fn) {
                if (!listeners.has(event)) listeners.set(event, new Set());
                listeners.get(event).add(fn);
            },
            removeListener(event, fn) {
                listeners.get(event)?.delete(fn);
            },
            async uploadDir(srcDir, dstDir) {
                const walk = (dir, remote) => {
                    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                        const src = path.join(dir, entry.name);
                        const dst = `${remote}/${entry.name}`;
                        if (entry.isDirectory()) {
                            walk(src, dst);
                        } else {
                            for (const fn of listeners.get("upload") || []) {
                                fn({ source: src, destination: dst });
                            }
                        }
                    }
                };
                walk(srcDir, dstDir);
            },
            async fastPut() {},
        };

        const chunks = [];
        const fakeStream = {
            isTTY: true,
            columns: 120,
            write(s) {
                chunks.push(s);
            },
        };

        try {
            const totalBytes =
                fs.statSync(modFile).size + fs.statSync(hookFile).size + fs.statSync(pkgFile).size;
            await uploadStagedBundle(
                mockSftp,
                stagingDir,
                "/sc2",
                { files: 3, bytes: totalBytes },
                { stream: fakeStream }
            );
            assert.ok(chunks.some((c) => c.includes("100% (3/3 files,")));
            assert.ok(chunks.some((c) => c.includes("node_modules/pkg/index.js")));
            assert.equal(listeners.get("upload")?.size || 0, 0);
            assert.equal(chunks[chunks.length - 1], "\r\x1b[K");
        } finally {
            fs.rmSync(stagingDir, { recursive: true, force: true });
        }
    });

    it("loads .env from the project or config directory when run from another directory", () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), "ph-env-"));
        const sub = path.join(root, "nested");
        fs.mkdirSync(sub, { recursive: true });
        fs.writeFileSync(path.join(root, ".pockethostrc.json"), JSON.stringify({ slug: "demo" }));
        fs.writeFileSync(
            path.join(root, ".env"),
            "POCKETHOST_HOST=10.0.0.99\nSFTP_PORT=2225\nSFTP_USER=envuser\nSFTP_PASS=envpass\n"
        );

        const keys = [
            "POCKETHOST_HOST",
            "POCKETHOST_SFTP_PORT",
            "SFTP_PORT",
            "POCKETHOST_USER",
            "ADMIN_EMAIL",
            "SFTP_USER",
            "POCKETHOST_PASS",
            "ADMIN_PASSWORD",
            "SFTP_PASS",
        ];
        const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
        for (const k of keys) delete process.env[k];

        try {
            const parsed = parseArgs(["push"], sub);
            assert.equal(parsed.slug, "demo");
            assert.equal(parsed.host, "10.0.0.99");
            assert.equal(parsed.port, 2225);
            assert.equal(parsed.user, "envuser");
            assert.equal(parsed.password, "envpass");
        } finally {
            for (const k of keys) {
                if (prev[k] === undefined) delete process.env[k];
                else process.env[k] = prev[k];
            }
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});
