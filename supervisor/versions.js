const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { resolveSafeVersionPaths } = require("./config.js");

const execFileAsync = promisify(execFile);

const GITHUB_RELEASES_URL = "https://api.github.com/repos/pocketbase/pocketbase/releases?per_page=30";
const BUGSTAGE_ORIGIN = "https://ganigeorgiev.com";
const BUGSTAGE_RELEASES_URL =
    `${BUGSTAGE_ORIGIN}/api/collections/releases/records` +
    `?perPage=50&filter=${encodeURIComponent("(channel='txqvk9m38gdowv1' && draft=false)")}&sort=-semver`;
const CACHE_TTL_MS = 15 * 60 * 1000;

/**
 * Map Node `process.platform` and `process.arch` to PocketBase release asset suffixes.
 * @returns {{ os: string, arch: string, suffix: string }}
 */
function getPlatformTarget() {
    const os = process.platform === "darwin" ? "darwin" : "linux";
    const arch = process.arch === "arm64" ? "arm64" : "amd64";
    return { os, arch, suffix: `${os}_${arch}.zip` };
}

/**
 * Parse a PocketBase `checksums.txt` file into a filename -> lowercase sha256 map.
 * @param {string} text
 * @returns {Record<string, string>}
 */
function parseChecksums(text) {
    const map = {};
    for (const line of String(text || "").split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const match = trimmed.match(/^([a-fA-F0-9]{64})\s+\*?(.+)$/);
        if (match) {
            map[match[2].trim()] = match[1].toLowerCase();
        }
    }
    return map;
}

/**
 * Compute the SHA-256 hex digest of a file on disk.
 * @param {string} filePath
 * @returns {Promise<string>}
 */
async function computeFileSha256(filePath) {
    return new Promise((resolve, reject) => {
        const hash = crypto.createHash("sha256");
        const stream = fs.createReadStream(filePath);
        stream.on("data", (chunk) => hash.update(chunk));
        stream.on("end", () => resolve(hash.digest("hex")));
        stream.on("error", reject);
    });
}

/**
 * Create a version manager for fetching, verifying, and caching PocketBase binaries.
 * @param {Object} config
 * @param {Object} [deps]
 */
function createVersionManager(config, deps = {}) {
    const fetchImpl = deps.fetch || globalThis.fetch;
    let releaseCache = { ts: 0, releases: [] };
    const inflightDownloads = new Map();

    function buildGitHubHeaders() {
        const headers = {
            "User-Agent": "pocket-host-supervisor",
            Accept: "application/vnd.github+json",
        };
        if (config.githubToken) {
            headers.Authorization = `Bearer ${config.githubToken}`;
        }
        return headers;
    }

    function buildGenericHeaders() {
        return {
            "User-Agent": "pocket-host-supervisor",
            Accept: "application/json",
        };
    }

    function buildHeadersForUrl(url) {
        return String(url || "").startsWith("https://api.github.com/") || String(url || "").startsWith("https://github.com/")
            ? buildGitHubHeaders()
            : buildGenericHeaders();
    }

    function withTimeoutSignal(ms) {
        return typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
            ? { signal: AbortSignal.timeout(ms) }
            : {};
    }

    async function fetchBugStageReleases(suffix) {
        const res = await fetchImpl(BUGSTAGE_RELEASES_URL, {
            headers: buildGenericHeaders(),
            ...withTimeoutSignal(30000),
        });
        if (!res.ok) {
            const text = await res.text().catch(() => "");
            throw new Error(`ganigeorgiev.com releases API returned ${res.status}: ${text.slice(0, 200)}`);
        }

        const data = await res.json();
        const items = Array.isArray(data?.items) ? data.items : [];
        return items
            .filter((rel) => !rel.draft && !rel.prerelease && rel.tag)
            .map((rel) => {
                const version = String(rel.tag).replace(/^v/i, "");
                const files = Array.isArray(rel.files) ? rel.files : [];
                const zipName = files.find((f) => typeof f === "string" && f.endsWith(suffix)) || "";
                const checksumName = files.find((f) => f === "checksums.txt") || "";
                const fileBase = `${BUGSTAGE_ORIGIN}/api/files/${encodeURIComponent(rel.collectionId)}/${encodeURIComponent(rel.id)}`;
                return {
                    version,
                    tagName: rel.tag,
                    publishedAt: rel.created || "",
                    releaseNotesUrl: `${BUGSTAGE_ORIGIN}/pocketbase/pocketbase/releases?expr=${encodeURIComponent(`tag="${rel.tag}"`)}`,
                    assetName: zipName,
                    downloadUrl: zipName ? `${fileBase}/${encodeURIComponent(zipName)}` : "",
                    checksumUrl: checksumName ? `${fileBase}/${encodeURIComponent(checksumName)}` : "",
                };
            })
            .filter((rel) => /^\d+\.\d+\.\d+$/.test(rel.version) && rel.downloadUrl);
    }

    async function fetchGitHubReleases(suffix) {
        const res = await fetchImpl(GITHUB_RELEASES_URL, {
            headers: buildGitHubHeaders(),
            ...withTimeoutSignal(30000),
        });
        if (!res.ok) {
            const text = await res.text().catch(() => "");
            throw new Error(`GitHub releases API returned ${res.status}: ${text.slice(0, 200)}`);
        }

        const raw = await res.json();
        return (Array.isArray(raw) ? raw : [])
            .filter((rel) => !rel.draft && !rel.prerelease && rel.tag_name)
            .map((rel) => {
                const version = String(rel.tag_name).replace(/^v/i, "");
                const assets = Array.isArray(rel.assets) ? rel.assets : [];
                const zipAsset = assets.find((a) => a.name && a.name.endsWith(suffix));
                const checksumAsset = assets.find((a) => a.name === "checksums.txt");
                return {
                    version,
                    tagName: rel.tag_name,
                    publishedAt: rel.published_at || "",
                    releaseNotesUrl: rel.html_url || "",
                    assetName: zipAsset?.name || "",
                    downloadUrl: zipAsset?.browser_download_url || "",
                    checksumUrl: checksumAsset?.browser_download_url || "",
                };
            })
            .filter((rel) => /^\d+\.\d+\.\d+$/.test(rel.version) && rel.downloadUrl);
    }

    async function fetchRemoteReleases(force = false) {
        const now = Date.now();
        if (!force && releaseCache.releases.length > 0 && now - releaseCache.ts < CACHE_TTL_MS) {
            return releaseCache.releases;
        }

        const { suffix } = getPlatformTarget();
        const [bugstageResult, githubResult] = await Promise.allSettled([
            fetchBugStageReleases(suffix),
            fetchGitHubReleases(suffix),
        ]);

        const merged = new Map();
        const errors = [];

        if (githubResult.status === "fulfilled") {
            for (const rel of githubResult.value) {
                merged.set(rel.version, rel);
            }
        } else {
            errors.push(githubResult.reason?.message || String(githubResult.reason));
        }

        if (bugstageResult.status === "fulfilled") {
            for (const rel of bugstageResult.value) {
                merged.set(rel.version, rel);
            }
        } else {
            errors.push(bugstageResult.reason?.message || String(bugstageResult.reason));
        }

        if (merged.size === 0 && errors.length === 2) {
            throw new Error(errors.join(" | "));
        }

        const releases = Array.from(merged.values()).sort((a, b) =>
            b.version.localeCompare(a.version, undefined, { numeric: true })
        );

        releaseCache = { ts: now, releases };
        return releases;
    }

    function listCachedVersions() {
        if (!fs.existsSync(config.versionsDir)) return [];
        const entries = fs.readdirSync(config.versionsDir, { withFileTypes: true });
        const cached = [];
        for (const entry of entries) {
            if (!entry.isDirectory()) continue;
            try {
                const { version, binPath } = resolveSafeVersionPaths(config.versionsDir, entry.name);
                if (fs.existsSync(binPath)) {
                    const stat = fs.statSync(binPath);
                    cached.push({
                        version,
                        sizeBytes: stat.size,
                        binPath,
                    });
                }
            } catch (_) {}
        }
        return cached.sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));
    }

    async function resolveLatestVersion(forceRefresh = false) {
        const releases = await fetchRemoteReleases(forceRefresh);
        if (releases.length > 0) {
            return releases[0].version;
        }
        const cached = listCachedVersions();
        if (cached.length > 0) {
            return cached[0].version;
        }
        throw new Error("Unable to resolve latest PocketBase version from GitHub or local cache.");
    }

    async function listVersions(forceRefresh = false) {
        const cached = listCachedVersions();
        const cachedMap = new Map(cached.map((c) => [c.version, c]));
        let remote = [];
        let remoteError = "";
        try {
            remote = await fetchRemoteReleases(forceRefresh);
        } catch (err) {
            remoteError = err.message;
        }

        const latestVersion = remote[0]?.version || cached[0]?.version || "";
        const merged = new Map();

        for (const rel of remote) {
            const local = cachedMap.get(rel.version);
            merged.set(rel.version, {
                version: rel.version,
                isLatest: rel.version === latestVersion,
                isDownloaded: Boolean(local),
                sizeBytes: local?.sizeBytes || 0,
                publishedAt: rel.publishedAt,
                releaseNotesUrl: rel.releaseNotesUrl,
            });
        }
        for (const local of cached) {
            if (!merged.has(local.version)) {
                merged.set(local.version, {
                    version: local.version,
                    isLatest: local.version === latestVersion,
                    isDownloaded: true,
                    sizeBytes: local.sizeBytes,
                    publishedAt: "",
                    releaseNotesUrl: "",
                });
            }
        }

        const versions = Array.from(merged.values()).sort((a, b) =>
            b.version.localeCompare(a.version, undefined, { numeric: true })
        );
        return { latestVersion, versions, remoteError };
    }

    async function downloadAndVerify(rawVersion) {
        const { version, dir, binPath } = resolveSafeVersionPaths(config.versionsDir, rawVersion);
        if (fs.existsSync(binPath)) {
            return { version, binPath, alreadyCached: true };
        }
        if (inflightDownloads.has(version)) {
            return inflightDownloads.get(version);
        }

        const task = (async () => {
            const releases = await fetchRemoteReleases(false);
            let rel = releases.find((r) => r.version === version);
            if (!rel) {
                const refreshed = await fetchRemoteReleases(true);
                rel = refreshed.find((r) => r.version === version);
            }
            if (!rel || !rel.downloadUrl) {
                throw new Error(`PocketBase release v${version} not found for current platform.`);
            }
            if (!rel.checksumUrl) {
                throw new Error(`Release v${version} is missing checksums.txt; refusing unverified download.`);
            }

            const checksumRes = await fetchImpl(rel.checksumUrl, {
                headers: buildHeadersForUrl(rel.checksumUrl),
                ...withTimeoutSignal(30000),
            });
            if (!checksumRes.ok) {
                throw new Error(`Failed to fetch checksums.txt for v${version} (HTTP ${checksumRes.status}).`);
            }
            const checksums = parseChecksums(await checksumRes.text());
            const expectedSha = checksums[rel.assetName];
            if (!expectedSha) {
                throw new Error(`Checksum entry for ${rel.assetName} not found in checksums.txt.`);
            }

            const tmpDir = fs.mkdtempSync(path.join(config.versionsDir, `.tmp-${version}-`));
            const zipPath = path.join(tmpDir, rel.assetName);
            const extractedBinPath = path.join(tmpDir, "pocketbase");

            try {
                const zipRes = await fetchImpl(rel.downloadUrl, {
                    headers: buildHeadersForUrl(rel.downloadUrl),
                    ...withTimeoutSignal(120000),
                });
                if (!zipRes.ok) {
                    throw new Error(`Failed to download ${rel.assetName} (HTTP ${zipRes.status}).`);
                }
                const buffer = Buffer.from(await zipRes.arrayBuffer());
                fs.writeFileSync(zipPath, buffer);

                const actualSha = await computeFileSha256(zipPath);
                if (actualSha !== expectedSha) {
                    throw new Error(
                        `SHA-256 verification failed for ${rel.assetName}: expected ${expectedSha}, got ${actualSha}.`
                    );
                }

                // Verify archive contains the exact `pocketbase` entry before streaming it out (zip-slip safe)
                const { stdout: listOut } = await execFileAsync("unzip", ["-Z1", zipPath]);
                const entries = listOut
                    .split(/\r?\n/)
                    .map((s) => s.trim())
                    .filter(Boolean);
                if (!entries.includes("pocketbase")) {
                    throw new Error(`Archive ${rel.assetName} does not contain a top-level 'pocketbase' binary.`);
                }

                const { stdout: binBuf } = await execFileAsync("unzip", ["-p", zipPath, "pocketbase"], {
                    encoding: "buffer",
                    maxBuffer: 256 * 1024 * 1024,
                });
                fs.writeFileSync(extractedBinPath, binBuf, { mode: 0o755 });
                fs.chmodSync(extractedBinPath, 0o755);

                fs.mkdirSync(dir, { recursive: true });
                fs.renameSync(extractedBinPath, binPath);
                return { version, binPath, sha256: actualSha, alreadyCached: false };
            } finally {
                fs.rmSync(tmpDir, { recursive: true, force: true });
            }
        })();

        inflightDownloads.set(version, task);
        try {
            return await task;
        } finally {
            inflightDownloads.delete(version);
        }
    }

    async function ensureVersionInstalled(versionMode, pinnedVersion = "") {
        if (versionMode === "pinned") {
            const downloaded = await downloadAndVerify(pinnedVersion);
            return downloaded;
        }
        const latest = await resolveLatestVersion(false);
        return downloadAndVerify(latest);
    }

    function deleteCachedVersion(rawVersion) {
        const { version, dir } = resolveSafeVersionPaths(config.versionsDir, rawVersion);
        if (!fs.existsSync(dir)) {
            return { version, removed: false };
        }
        fs.rmSync(dir, { recursive: true, force: true });
        return { version, removed: true };
    }

    return {
        getPlatformTarget,
        parseChecksums,
        fetchRemoteReleases,
        listCachedVersions,
        resolveLatestVersion,
        listVersions,
        downloadAndVerify,
        ensureVersionInstalled,
        deleteCachedVersion,
    };
}

module.exports = {
    getPlatformTarget,
    parseChecksums,
    computeFileSha256,
    createVersionManager,
};
