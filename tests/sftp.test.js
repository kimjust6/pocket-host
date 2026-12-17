const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const SftpClient = require("ssh2-sftp-client");

const { resolveSftpPath, startSftpServer } = require("../supervisor/sftpServer.js");

describe("embedded SFTP server", () => {
    it("enforces path containment and blocks pb_data writes by default", () => {
        const base = path.join(os.tmpdir(), "ph-sftp-paths");
        const hooks = resolveSftpPath(base, "/my-app/pb_hooks/main.pb.js", { writeIntent: true });
        assert.equal(hooks.slug, "my-app");
        assert.equal(hooks.fsPath, path.join(base, "my-app", "pb_hooks", "main.pb.js"));

        assert.throws(() => resolveSftpPath(base, "/my-app/../../control/pb_hooks"));
        assert.throws(() => resolveSftpPath(base, "/control/pb_hooks"));
        assert.throws(() => resolveSftpPath(base, "/bad_slug/pb_hooks"));
        assert.throws(() =>
            resolveSftpPath(base, "/my-app/pb_data/data.db", { writeIntent: true, allowPbDataWrite: false })
        );

        const pbDataRead = resolveSftpPath(base, "/my-app/pb_data/data.db", { writeIntent: false });
        assert.equal(pbDataRead.fsPath, path.join(base, "my-app", "pb_data", "data.db"));
    });

    it("authenticates and uploads files into an instance subfolder over SFTP", async () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ph-sftp-e2e-"));
        const instancesDir = path.join(tmpRoot, "instances");
        const appDir = path.join(instancesDir, "demo-app");
        fs.mkdirSync(path.join(appDir, "pb_data"), { recursive: true });
        fs.mkdirSync(path.join(appDir, "pb_hooks"), { recursive: true });

        const server = await startSftpServer({
            instancesDir,
            sftpHostKeyPath: path.join(tmpRoot, "control", "sftp_host_key"),
            sftpAuthorizedKeysPath: path.join(tmpRoot, "control", "authorized_keys"),
            sftpPort: 0,
            sftpUser: "deploy",
            sftpPass: "super-secret-pass",
            sftpAllowPbData: false,
            controlPort: 0,
        });

        const port = server.address().port;
        const client = new SftpClient();
        try {
            await client.connect({
                host: "127.0.0.1",
                port,
                username: "deploy",
                password: "super-secret-pass",
            });

            const rootEntries = await client.list("/");
            assert.equal(rootEntries.some((e) => e.name === "demo-app"), true);

            const localFile = path.join(tmpRoot, "hello.txt");
            fs.writeFileSync(localFile, "hello pocketpages");
            await client.fastPut(localFile, "/demo-app/pb_hooks/hello.txt");

            assert.equal(
                fs.readFileSync(path.join(appDir, "pb_hooks", "hello.txt"), "utf8"),
                "hello pocketpages"
            );

            await assert.rejects(() => client.fastPut(localFile, "/demo-app/pb_data/evil.db"));
        } finally {
            await client.end().catch(() => {});
            await new Promise((r) => server.close(() => r()));
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });

    it("blocks symlink escapes outside the instance jail and into pb_data", () => {
        const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ph-sftp-symlink-"));
        try {
            const instancesDir = path.join(tmpRoot, "instances");
            const appDir = path.join(instancesDir, "demo-app");
            const outsideDir = path.join(tmpRoot, "outside");
            fs.mkdirSync(path.join(appDir, "pb_hooks"), { recursive: true });
            fs.mkdirSync(path.join(appDir, "pb_data"), { recursive: true });
            fs.mkdirSync(outsideDir, { recursive: true });
            fs.writeFileSync(path.join(outsideDir, "secret.txt"), "top-secret");

            fs.symlinkSync(outsideDir, path.join(appDir, "pb_hooks", "escape-dir"));
            fs.symlinkSync(path.join(appDir, "pb_data"), path.join(appDir, "pb_hooks", "pbdata-link"));

            assert.throws(() => resolveSftpPath(instancesDir, "/demo-app/pb_hooks/escape-dir/secret.txt"));
            assert.throws(() =>
                resolveSftpPath(instancesDir, "/demo-app/pb_hooks/pbdata-link/data.db", {
                    writeIntent: true,
                    allowPbDataWrite: false,
                })
            );
        } finally {
            fs.rmSync(tmpRoot, { recursive: true, force: true });
        }
    });
});
