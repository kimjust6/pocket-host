const fs = require("node:fs");
const path = require("node:path");

function incrementPatch(version) {
    const match = String(version || "").trim().match(/^(\d+)\.(\d+)\.(\d+)(.*)$/);
    if (!match) {
        throw new Error(`Cannot increment non-semver version: "${version}"`);
    }
    const [, major, minor, patch] = match;
    return `${major}.${minor}.${Number(patch) + 1}`;
}

function bumpPatchVersion(pkgDir, { dryRun = false } = {}) {
    const pkgPath = path.join(pkgDir, "package.json");
    const raw = fs.readFileSync(pkgPath, "utf8");
    const pkg = JSON.parse(raw);
    const previous = pkg.version;
    const next = incrementPatch(previous);

    if (!dryRun) {
        const trailingNewline = raw.endsWith("\n") ? "\n" : "";
        pkg.version = next;
        fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}${trailingNewline}`);

        const lockPath = path.join(pkgDir, "package-lock.json");
        if (fs.existsSync(lockPath)) {
            const lockRaw = fs.readFileSync(lockPath, "utf8");
            const lock = JSON.parse(lockRaw);
            let changed = false;
            if (typeof lock.version === "string") {
                lock.version = next;
                changed = true;
            }
            if (lock.packages && lock.packages[""] && typeof lock.packages[""].version === "string") {
                lock.packages[""].version = next;
                changed = true;
            }
            if (changed) {
                const lockNewline = lockRaw.endsWith("\n") ? "\n" : "";
                fs.writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}${lockNewline}`);
            }
        }
    }

    return { previous, next };
}

module.exports = {
    incrementPatch,
    bumpPatchVersion,
};
