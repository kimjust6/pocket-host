const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { parseArgs, stagePocketPagesBundle } = require("../scripts/push.js");
const { pruneRemoteStale, runPush } = require("../packages/cli/src/push.js");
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
        assert.equal(parseArgs(["--no-prune"]).prune, true);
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
                restart: true,
                clean: true,
                prune: false,
                skipBuild: true,
                skipDeps: true,
                includeEnv: true,
            })
        );

        try {
            const fromSub = parseArgs(["push"], sub);
            assert.equal(fromSub.slug, "wedding-site");
            assert.equal(fromSub.dir, appDir);
            assert.equal(fromSub.host, "10.10.0.2");
            assert.equal(fromSub.port, 2229);
            assert.equal(fromSub.httpUrl, "https://host.example.com");
            assert.equal(fromSub.restart, true);
            assert.equal(fromSub.clean, true);
            assert.equal(fromSub.prune, true);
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
            assert.equal(written.instance, "test");
            assert.equal(written.dir, "./wedding");
            assert.equal(written.restart, undefined);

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

    it("prompts and writes minimal .pockethostrc.json on push (deriving dir from slug, forcing restart)", async () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ph-prompt-"));
        const appDir = path.join(tmp, "test-site");
        fs.mkdirSync(path.join(appDir, "pb_hooks"), { recursive: true });
        fs.writeFileSync(path.join(appDir, "pb_hooks", "main.pb.js"), "// hook");
        fs.writeFileSync(path.join(appDir, "package.json"), JSON.stringify({ name: "test-site", version: "1.0.0" }));

        const answers = [
            "test-site",
            "127.0.0.1",
            "2222",
            "http://127.0.0.1:8080",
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
            assert.equal(saved.instance, "test-site");
            assert.equal(saved.dir, undefined);
            assert.equal(saved.sftpHost, "127.0.0.1");
            assert.equal(saved.sftpPort, 2222);
            assert.equal(saved.controlPanelUrl, "http://127.0.0.1:8080");
            assert.equal(saved.user, undefined);
            assert.equal(saved.password, undefined);
            assert.equal(saved.restart, undefined);
            assert.equal(saved.clean, undefined);
            assert.equal(prompts.length, 4);

            // Subsequent parseArgs resolves dir automatically from slug
            const parsed = parseArgs(["push"], tmp);
            assert.equal(parsed.dir, appDir);
            assert.equal(parsed.restart, true);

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

    it("prompts for missing username and password on CLI when not provided", async () => {
        const { promptMissingCredentials } = require("../packages/cli/src/prompt.js");

        const asked1 = [];
        const target1 = { user: "", password: "" };
        await promptMissingCredentials(target1, {
            ask: async (q, opts) => {
                asked1.push({ q, secret: Boolean(opts?.secret) });
                return opts?.secret ? "my-secret-pw" : "admin@example.com";
            },
        });
        assert.equal(target1.user, "admin@example.com");
        assert.equal(target1.password, "my-secret-pw");
        assert.deepEqual(asked1, [
            { q: "Username / email", secret: false },
            { q: "Password", secret: true },
        ]);

        // Skips password prompt when SSH key is provided, and skips both when already set
        const asked2 = [];
        const target2 = { user: "", password: "", keyPath: "/home/user/.ssh/id_ed25519" };
        await promptMissingCredentials(target2, {
            ask: async (q) => {
                asked2.push(q);
                return "deploy-user";
            },
        });
        assert.equal(target2.user, "deploy-user");
        assert.deepEqual(asked2, ["Username / email"]);
    });

    it("saves prompted credentials to .env and reprompts when existing credentials are invalid", async () => {
        const { saveCredentialsToEnv } = require("../packages/cli/src/config.js");
        const { repromptCredentials, isSftpAuthError } = require("../packages/cli/src/prompt.js");

        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ph-env-save-"));
        const prevUser = process.env.POCKETHOST_USER;
        const prevPass = process.env.POCKETHOST_PASS;
        try {
            const envPath = path.join(tmp, ".env");
            fs.writeFileSync(envPath, "PORT=8080\nPOCKETHOST_USER=old@example.com\n");

            saveCredentialsToEnv("new@example.com", "p@ss word#1", tmp);
            assert.equal(process.env.POCKETHOST_USER, "new@example.com");
            assert.equal(process.env.POCKETHOST_PASS, "p@ss word#1");

            const envText = fs.readFileSync(envPath, "utf8");
            assert.match(envText, /^PORT=8080$/m);
            assert.match(envText, /^POCKETHOST_USER=new@example\.com$/m);
            assert.match(envText, /^POCKETHOST_PASS="p@ss word#1"$/m);

            const badTarget = { user: "old@example.com", password: "wrong" };
            await repromptCredentials(badTarget, {
                ask: async (_q, opts) => (opts?.secret ? "valid-pass" : "valid@example.com"),
            });
            assert.equal(badTarget.user, "valid@example.com");
            assert.equal(badTarget.password, "valid-pass");

            assert.equal(isSftpAuthError(new Error("All configured authentication methods failed")), true);
            assert.equal(isSftpAuthError(new Error("ECONNREFUSED")), false);

            // Simulate a fresh CLI process in a subdirectory: clear process.env and verify resolveConnection loads from parent .env
            const { resolveConnection } = require("../packages/cli/src/config.js");
            const subDir = path.join(tmp, "sub");
            fs.mkdirSync(subDir, { recursive: true });
            fs.writeFileSync(path.join(tmp, ".pockethostrc.json"), JSON.stringify({ slug: "app1" }));
            delete process.env.POCKETHOST_USER;
            delete process.env.POCKETHOST_PASS;
            const resolved = resolveConnection({}, subDir);
            assert.equal(resolved.user, "new@example.com");
            assert.equal(resolved.password, "p@ss word#1");

            // saveMissingCredentialsToEnv only writes fields that are missing/blank in .env
            const { saveMissingCredentialsToEnv } = require("../packages/cli/src/config.js");
            const partialDir = fs.mkdtempSync(path.join(os.tmpdir(), "ph-env-partial-"));
            try {
                fs.writeFileSync(path.join(partialDir, ".env"), "POCKETHOST_USER=existing@example.com\n");
                saveMissingCredentialsToEnv("cli-user@example.com", "cli-secret", partialDir);
                const updatedText = fs.readFileSync(path.join(partialDir, ".env"), "utf8");
                assert.match(updatedText, /^POCKETHOST_USER=existing@example\.com$/m);
                assert.match(updatedText, /^POCKETHOST_PASS=cli-secret$/m);
                assert.equal(saveMissingCredentialsToEnv("other", "other-pw", partialDir), null);
            } finally {
                fs.rmSync(partialDir, { recursive: true, force: true });
            }

            // withCredentialRetry prompts up to 3 times when .env password is wrong, updating .env each time
            const { withCredentialRetry } = require("../packages/cli/src/prompt.js");
            const retryDir = fs.mkdtempSync(path.join(os.tmpdir(), "ph-env-retry-"));
            try {
                fs.writeFileSync(path.join(retryDir, ".env"), "POCKETHOST_USER=bad@example.com\nPOCKETHOST_PASS=wrong0\n");
                const target = { user: "bad@example.com", password: "wrong0" };
                let authAttempts = 0;
                let promptCount = 0;
                const res = await withCredentialRetry(
                    target,
                    async () => {
                        authAttempts += 1;
                        if (target.password !== "right3") {
                            throw new Error("All configured authentication methods failed");
                        }
                        return "connected";
                    },
                    {
                        envDir: retryDir,
                        maxRetries: 3,
                        isAuthError: isSftpAuthError,
                        ask: async (_q, opts) => {
                            if (!opts?.secret) {
                                promptCount += 1;
                                return `user${promptCount}@example.com`;
                            }
                            return promptCount === 3 ? "right3" : `wrong${promptCount}`;
                        },
                    }
                );
                assert.equal(res, "connected");
                assert.equal(authAttempts, 4);
                assert.equal(promptCount, 3);
                const finalEnv = fs.readFileSync(path.join(retryDir, ".env"), "utf8");
                assert.match(finalEnv, /^POCKETHOST_USER=user3@example\.com$/m);
                assert.match(finalEnv, /^POCKETHOST_PASS=right3$/m);
            } finally {
                fs.rmSync(retryDir, { recursive: true, force: true });
            }
        } finally {
            if (prevUser === undefined) delete process.env.POCKETHOST_USER;
            else process.env.POCKETHOST_USER = prevUser;
            if (prevPass === undefined) delete process.env.POCKETHOST_PASS;
            else process.env.POCKETHOST_PASS = prevPass;
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });
});
