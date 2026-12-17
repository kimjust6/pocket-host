#!/usr/bin/env node

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

try {
    require("dotenv").config();
} catch (_) {}

const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";
const extraArgs = process.argv.slice(2);
const token = String(process.env.NPM_AUTH_TOKEN || "").trim();

execFileSync(npmBin, ["run", "check"], { stdio: "inherit" });

let tmpDir = null;
try {
    const publishArgs = ["publish", "./packages/cli", "--access", "public", ...extraArgs];
    if (token) {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mlt-cli-npmrc-"));
        const npmrcPath = path.join(tmpDir, ".npmrc");
        fs.writeFileSync(npmrcPath, `//registry.npmjs.org/:_authToken=${token}\n`, { mode: 0o600 });
        publishArgs.push("--userconfig", npmrcPath);
    }
    execFileSync(npmBin, publishArgs, { stdio: "inherit" });
} finally {
    if (tmpDir) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}
