const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { resolveSafeVersionPaths } = require("./config.js");

const execFileAsync = promisify(execFile);

const BUGSTAGE_BASE_URL = "https://ganigeorgiev.com";
const BUGSTAGE_RELEASES_URL = `${BUGSTAGE_BASE_URL}/api/collections/releases/records?${new URLSearchParams({
    perPage: "30",
    sort: "-semver",
    filter: "(channel.repository.name='pocketbase'&&channel.name='default'&&draft=false)",
}).toString()}`;
const GITHUB_RELEASES_URL = "https://api.github.com/repos/pocketbase/pocketbase/releases?per_page=30";
const DOCKER_HUB_API_BASE = "https://hub.docker.com/v2/repositories";
const CACHE_TTL_MS = 15 * 60 * 1000;
const appPkg = require("../package.json");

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

function parseSemverTuple(version) {
    const match = String(version || "")
        .trim()
        .replace(/^v/i, "")
        .match(/^(\d+)\.(\d+)\.(\d+)/);
    if (!match) return [0, 0, 0];
    return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareSemver(a, b) {
    const pa = parseSemverTuple(a);
    const pb = parseSemverTuple(b);
    for (let i = 0; i < 3; i++) {
        if (pa[i] !== pb[i]) return pa[i] - pb[i];
    }
    return String(a || "").localeCompare(String(b || ""), undefined, { numeric: true });
}

/**
 * Create a version manager for fetching, verifying, and caching PocketBase binaries.
 * @param {Object} config
 * @param {Object} [deps]
 */
function createVersionManager(config, deps = {}) {
    const fetchImpl = deps.fetch || globalThis.fetch;
    let releaseCache = { ts: 0, releases: [] };
    let dockerCache = { ts: 0, data: null };
    const inflightDownloads = new Map();

    function isGithubUrl(url) {
        return /^https:\/\/(?:api\.)?github\.com\//i.test(String(url || ""));
    }

    function buildHeaders(url = "") {
        const headers = {
            "User-Agent": "pocket-host-supervisor",
        };
        if (isGithubUrl(url)) {
            headers.Accept = "application/vnd.github+json";
            if (config.githubToken) {
                headers.Authorization = `Bearer ${config.githubToken}`;
            }
        } else {
            headers.Accept = "application/json";
        }
        return headers;
    }

    async function fetchBugstageReleases(suffix) {
        const res = await fetchImpl(BUGSTAGE_RELEASES_URL, { headers: buildHeaders(BUGSTAGE_RELEASES_URL) });
        if (!res.ok) {
            const text = await res.text().catch(() => "");
            throw new Error(`PocketBase releases API returned ${res.status}: ${text.slice(0, 200)}`);
        }

        const raw = await res.json();
        const items = Array.isArray(raw?.items) ? raw.items : [];
        return items
            .filter((rel) => !rel?.draft && rel?.tag && rel?.id)
            .map((rel) => {
                const version = String(rel.tag).replace(/^v/i, "");
                const files = Array.isArray(rel.files) ? rel.files : [];
                const assetName = files.find((name) => name && name.endsWith(suffix)) || "";
                const hasChecksum = files.includes("checksums.txt");
                const collectionId = rel.collectionId || "releases";
                const fileBase = `${BUGSTAGE_BASE_URL}/api/files/${encodeURIComponent(collectionId)}/${encodeURIComponent(rel.id)}`;
                return {
                    version,
                    tagName: rel.tag,
                    publishedAt: rel.created || rel.updated || "",
                    releaseNotesUrl: `${BUGSTAGE_BASE_URL}/pocketbase/pocketbase/releases?expr=${encodeURIComponent(`tag="${rel.tag}"`)}`,
                    assetName,
                    downloadUrl: assetName ? `${fileBase}/${encodeURIComponent(assetName)}` : "",
                    checksumUrl: hasChecksum ? `${fileBase}/checksums.txt` : "",
                };
            })
            .filter((rel) => /^\d+\.\d+\.\d+$/.test(rel.version) && rel.downloadUrl);
    }

    async function fetchGithubReleases(suffix) {
        const res = await fetchImpl(GITHUB_RELEASES_URL, { headers: buildHeaders(GITHUB_RELEASES_URL) });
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
            .filter((rel) => /^\d+\.\d+\.\d+/.test(rel.version) && rel.downloadUrl);
    }

    async function fetchRemoteReleases(force = false) {
        const now = Date.now();
        if (!force && releaseCache.releases.length > 0 && now - releaseCache.ts < CACHE_TTL_MS) {
            return releaseCache.releases;
        }

        const { suffix } = getPlatformTarget();
        const [bugstageRes, githubRes] = await Promise.allSettled([
            fetchBugstageReleases(suffix),
            fetchGithubReleases(suffix),
        ]);

        if (bugstageRes.status === "rejected" && githubRes.status === "rejected") {
            throw new Error(`${bugstageRes.reason?.message || bugstageRes.reason}; ${githubRes.reason?.message || githubRes.reason}`);
        }

        const merged = new Map();
        if (githubRes.status === "fulfilled") {
            for (const rel of githubRes.value) {
                merged.set(rel.version, rel);
            }
        }
        if (bugstageRes.status === "fulfilled") {
            for (const rel of bugstageRes.value) {
                merged.set(rel.version, rel);
            }
        }

        const releases = Array.from(merged.values()).sort((a, b) => compareSemver(b.version, a.version));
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
        return cached.sort((a, b) => compareSemver(b.version, a.version));
    }

    async function resolveLatestVersion(forceRefresh = false) {
        let releases = [];
        try {
            releases = await fetchRemoteReleases(forceRefresh);
        } catch (_) {}
        const cached = listCachedVersions();
        const candidates = [releases[0]?.version, cached[0]?.version].filter(Boolean);
        if (candidates.length > 0) {
            candidates.sort((a, b) => compareSemver(b, a));
            return candidates[0];
        }
        throw new Error("Unable to resolve latest PocketBase version from remote releases or local cache.");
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

        const merged = new Map();

        for (const rel of remote) {
            const local = cachedMap.get(rel.version);
            merged.set(rel.version, {
                version: rel.version,
                isLatest: false,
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
                    isLatest: false,
                    isDownloaded: true,
                    sizeBytes: local.sizeBytes,
                    publishedAt: "",
                    releaseNotesUrl: "",
                });
            }
        }

        const versions = Array.from(merged.values()).sort((a, b) => compareSemver(b.version, a.version));
        const latestVersion = versions[0]?.version || "";
        for (const item of versions) {
            item.isLatest = item.version === latestVersion;
        }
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

            const checksumRes = await fetchImpl(rel.checksumUrl, { headers: buildHeaders(rel.checksumUrl) });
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
                const zipRes = await fetchImpl(rel.downloadUrl, { headers: buildHeaders(rel.downloadUrl) });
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

    function normalizeDockerRepo(rawImage) {
        let repo = String(rawImage || process.env.DOCKER_IMAGE || "mletemps/pocket-host").trim();
        const lastColon = repo.lastIndexOf(":");
        const lastSlash = repo.lastIndexOf("/");
        if (lastColon > lastSlash) {
            repo = repo.slice(0, lastColon);
        }
        if (!repo.includes("/")) {
            repo = `library/${repo}`;
        }
        return repo;
    }

    async function checkDockerImageUpdate(force = false) {
        const now = Date.now();
        const currentVersion = String(process.env.POCKET_HOST_VERSION || appPkg.version || "0.0.0").trim();
        const image = normalizeDockerRepo(config.dockerImage);
        const webhookUrl = String(process.env.SELF_UPDATE_WEBHOOK_URL || "").trim();

        if (!force && dockerCache.data && now - dockerCache.ts < CACHE_TTL_MS) {
            return {
                ...dockerCache.data,
                currentVersion,
                webhookConfigured: Boolean(webhookUrl),
            };
        }

        let latestVersion = "";
        let tags = [];
        let remoteError = "";
        try {
            const url = `${DOCKER_HUB_API_BASE}/${image}/tags?page_size=50&ordering=last_updated`;
            const res = await fetchImpl(url, {
                headers: { "User-Agent": "pocket-host-supervisor", Accept: "application/json" },
            });
            if (!res.ok) {
                throw new Error(`Docker Hub returned HTTP ${res.status}`);
            }
            const json = await res.json();
            const results = Array.isArray(json?.results) ? json.results : [];
            tags = results
                .map((t) => String(t?.name || "").trim().replace(/^v/i, ""))
                .filter((t) => /^\d+\.\d+\.\d+$/.test(t))
                .sort((a, b) => compareSemver(b, a));
            latestVersion = tags[0] || "";
        } catch (err) {
            remoteError = err.message || "Failed to check Docker Hub.";
        }

        const updateAvailable = Boolean(latestVersion && compareSemver(latestVersion, currentVersion) > 0);
        const payload = {
            image,
            currentVersion,
            latestVersion,
            updateAvailable,
            tags: tags.slice(0, 10),
            checkedAt: new Date(now).toISOString(),
            webhookConfigured: Boolean(webhookUrl),
            remoteError,
        };
        if (!remoteError) {
            dockerCache = { ts: now, data: payload };
        }
        return payload;
    }

    async function triggerDockerUpgrade() {
        const webhookUrl = String(process.env.SELF_UPDATE_WEBHOOK_URL || "").trim();
        if (!webhookUrl) {
            const err = new Error(
                "SELF_UPDATE_WEBHOOK_URL is not configured. Redeploy the stack in Portainer or run 'docker compose pull && docker compose up -d' on the host."
            );
            err.statusCode = 400;
            throw err;
        }
        const headers = { "User-Agent": "pocket-host-supervisor", Accept: "application/json" };
        const token = String(process.env.SELF_UPDATE_WEBHOOK_TOKEN || "").trim();
        if (token) {
            headers.Authorization = `Bearer ${token}`;
        }
        const res = await fetchImpl(webhookUrl, { method: "POST", headers });
        if (!res.ok) {
            const text = await res.text().catch(() => "");
            throw new Error(`Self-update webhook failed (HTTP ${res.status}): ${text.slice(0, 200)}`);
        }
        return { ok: true, triggered: true };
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
        checkDockerImageUpdate,
        triggerDockerUpgrade,
    };
}

module.exports = {
    getPlatformTarget,
    parseChecksums,
    computeFileSha256,
    compareSemver,
    createVersionManager,
};
