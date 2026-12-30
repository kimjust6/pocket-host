#!/usr/bin/env node

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { bumpPatchVersion } = require("./bump-patch");

try {
    require("dotenv").config();
} catch (_) {}

const rootDir = path.resolve(__dirname, "..");
const cliDir = path.join(rootDir, "packages", "cli");
const npmBin = process.platform === "win32" ? "npm.cmd" : "npm";
const extraArgs = process.argv.slice(2);
const dryRun = extraArgs.includes("--dry-run");
const token = String(process.env.NPM_AUTH_TOKEN || "").trim();

const npmExecOpts = { stdio: "inherit", shell: process.platform === "win32" };

execFileSync(npmBin, ["run", "check"], { cwd: rootDir, ...npmExecOpts });

const cliPkgPath = path.join(cliDir, "package.json");
const originalCliPkg = dryRun ? fs.readFileSync(cliPkgPath, "utf8") : null;

let tmpDir = null;
try {
    const { previous, next } = bumpPatchVersion(cliDir, { dryRun: false });
    console.log(`> version bump (@mletemps/pocket-cli): ${previous} -> ${next}${dryRun ? " (dry-run)" : ""}`);

    const publishArgs = ["publish", "./packages/cli", "--access", "public", ...extraArgs];
    if (token) {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mlt-cli-npmrc-"));
        const npmrcPath = path.join(tmpDir, ".npmrc");
        fs.writeFileSync(npmrcPath, `//registry.npmjs.org/:_authToken=${token}\n`, { mode: 0o600 });
        publishArgs.push("--userconfig", npmrcPath);
    }
    execFileSync(npmBin, publishArgs, npmExecOpts);
} finally {
    if (dryRun && originalCliPkg !== null) {
        fs.writeFileSync(cliPkgPath, originalCliPkg);
    }
    if (tmpDir) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}
