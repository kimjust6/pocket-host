const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const pkg = require("../package.json");

const DOCKER_REPO_REGEX = /^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)+$/;
const SEMVER_REGEX = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

/**
 * Compare two semantic version strings. Returns >0 if a > b, <0 if a < b, 0 if equal.
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function compareSemver(a, b) {
    const ma = String(a || "").trim().match(SEMVER_REGEX);
    const mb = String(b || "").trim().match(SEMVER_REGEX);
    if (!ma || !mb) return 0;

    for (let i = 1; i <= 3; i++) {
        const diff = Number(ma[i]) - Number(mb[i]);
        if (diff !== 0) return diff;
    }

    const preA = ma[4] || "";
    const preB = mb[4] || "";
    if (!preA && preB) return 1;
    if (preA && !preB) return -1;
    return preA.localeCompare(preB, undefined, { numeric: true });
}

/**
 * Normalize and validate a Docker Hub repository name (e.g. `mletemps/pocket-host`).
 * @param {string} rawImage
 * @returns {string}
 */
function normalizeDockerRepo(rawImage) {
    let repo = String(rawImage || "mletemps/pocket-host").trim();
    if (repo.includes(":")) {
        const lastColon = repo.lastIndexOf(":");
        const lastSlash = repo.lastIndexOf("/");
        if (lastColon > lastSlash) {
            repo = repo.slice(0, lastColon);
        }
    }
    if (!DOCKER_REPO_REGEX.test(repo)) {
        throw new Error(`Invalid Docker repository name: "${rawImage}"`);
    }
    return repo;
}

/**
 * Validate a webhook URL for triggering container updates (blocks SSRF to metadata/internal ports).
 * @param {string} rawUrl
 * @param {{ controlPort?: number, supervisorPort?: number }} [ports]
 * @returns {string}
 */
function validateWebhookUrl(rawUrl, ports = {}) {
    const cleaned = String(rawUrl || "").trim();
    if (!/^https?:\/\/.+/i.test(cleaned)) {
        throw new Error("Docker update webhook URL must start with http:// or https://.");
    }
    let parsed;
    try {
        parsed = new URL(cleaned);
    } catch (_) {
        throw new Error("Docker update webhook URL is malformed.");
    }
    if (parsed.username || parsed.password) {
        throw new Error("Docker update webhook URL must not contain embedded credentials.");
    }
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (
        host === "169.254.169.254" ||
        host.startsWith("169.254.") ||
        host === "metadata.google.internal" ||
        host.startsWith("fe80:")
    ) {
        throw new Error("Docker update webhook URL cannot target link-local or cloud metadata addresses.");
    }
    const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
    const effectivePort = Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
    const blockedPorts = new Set([
        Number(ports.controlPort || process.env.CONTROL_PORT) || 8090,
        Number(ports.supervisorPort || process.env.SUPERVISOR_PORT) || 8091,
    ]);
    if (isLoopback && blockedPorts.has(effectivePort)) {
        throw new Error("Docker update webhook URL cannot target internal PocketHost control or supervisor ports.");
    }
    return cleaned;
}

/**
 * Perform an HTTP request over the Docker Engine Unix socket.
 * @param {string} socketPath
 * @param {string} method
 * @param {string} apiPath
 * @param {Object|null} [bodyObj=null]
 * @param {number} [timeoutMs=60000]
 * @returns {Promise<{ status: number, text: string, json: any }>}
 */
function dockerSocketRequest(socketPath, method, apiPath, bodyObj = null, timeoutMs = 60000) {
    return new Promise((resolve, reject) => {
        const bodyStr = bodyObj !== null ? JSON.stringify(bodyObj) : null;
        const headers = { Host: "localhost" };
        if (bodyStr !== null) {
            headers["Content-Type"] = "application/json";
            headers["Content-Length"] = Buffer.byteLength(bodyStr);
        }

        const req = http.request(
            {
                socketPath,
                path: apiPath,
                method,
                headers,
                timeout: timeoutMs,
            },
            (res) => {
                const chunks = [];
                res.on("data", (chunk) => chunks.push(chunk));
                res.on("end", () => {
                    const text = Buffer.concat(chunks).toString("utf8");
                    let json = null;
                    try {
                        json = text.trim() ? JSON.parse(text) : null;
                    } catch (_) {}
                    resolve({ status: res.statusCode || 500, text, json });
                });
            }
        );

        req.on("timeout", () => {
            req.destroy(new Error(`Docker socket request timed out (${method} ${apiPath})`));
        });
        req.on("error", reject);

        if (bodyStr !== null) {
            req.write(bodyStr);
        }
        req.end();
    });
}

const HELPER_RECREATE_SCRIPT = `
const http = require("node:http");
const sock = "/var/run/docker.sock";
const oldId = process.env.SELF_UPDATE_OLD_ID;
const targetImage = process.env.SELF_UPDATE_TARGET_IMAGE;
const envOldImageId = process.env.SELF_UPDATE_OLD_IMAGE_ID || "";
function req(method, path, body) {
  return new Promise((resolve, reject) => {
    const s = body ? JSON.stringify(body) : null;
    const r = http.request({ socketPath: sock, path, method, headers: s ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(s) } : {} }, (res) => {
      const c = [];
      res.on("data", (d) => c.push(d));
      res.on("end", () => resolve({ status: res.statusCode, text: Buffer.concat(c).toString("utf8") }));
    });
    r.on("error", reject);
    if (s) r.write(s);
    r.end();
  });
}
function sameJson(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}
function cleanEndpoint(ep, shortId) {
  if (!ep || typeof ep !== "object") return {};
  const out = {};
  if (ep.IPAMConfig) out.IPAMConfig = ep.IPAMConfig;
  if (Array.isArray(ep.Links) && ep.Links.length) out.Links = ep.Links;
  if (Array.isArray(ep.Aliases)) {
    const aliases = ep.Aliases.filter((a) => a && a !== shortId);
    if (aliases.length) out.Aliases = aliases;
  }
  return out;
}
(async () => {
  const infoRes = await req("GET", "/containers/" + encodeURIComponent(oldId) + "/json");
  if (infoRes.status >= 300) throw new Error("Inspect failed: " + infoRes.text);
  const info = JSON.parse(infoRes.text);
  const oldImageId = envOldImageId || info.Image || "";
  const shortId = String(info.Id || oldId).slice(0, 12);
  const name = (info.Name || "").replace(/^\\//, "");

  let oldImg = null;
  if (oldImageId) {
    const oldImgRes = await req("GET", "/images/" + encodeURIComponent(oldImageId) + "/json").catch(() => null);
    if (oldImgRes && oldImgRes.status < 300) oldImg = JSON.parse(oldImgRes.text);
  }
  let newImg = null;
  const newImgRes = await req("GET", "/images/" + encodeURIComponent(targetImage) + "/json").catch(() => null);
  if (newImgRes && newImgRes.status < 300) newImg = JSON.parse(newImgRes.text);

  const cfg = { ...info.Config, Image: targetImage };
  if (cfg.Hostname === shortId) delete cfg.Hostname;
  if (!oldImg || sameJson(cfg.Entrypoint, oldImg.Config && oldImg.Config.Entrypoint)) delete cfg.Entrypoint;
  if (!oldImg || sameJson(cfg.Cmd, oldImg.Config && oldImg.Config.Cmd)) delete cfg.Cmd;
  if (!oldImg || sameJson(cfg.WorkingDir, oldImg.Config && oldImg.Config.WorkingDir)) delete cfg.WorkingDir;

  const nets = (info.NetworkSettings && info.NetworkSettings.Networks) || {};
  const netNames = Object.keys(nets);
  const firstNet = netNames[0];
  const createBody = {
    ...cfg,
    HostConfig: info.HostConfig,
    NetworkingConfig: firstNet ? { EndpointsConfig: { [firstNet]: cleanEndpoint(nets[firstNet], shortId) } } : undefined
  };

  await req("POST", "/containers/" + encodeURIComponent(oldId) + "/stop?t=15");
  const backupName = (name || shortId) + "-old-" + Date.now();
  let renamed = false;
  if (name) {
    const renRes = await req("POST", "/containers/" + encodeURIComponent(oldId) + "/rename?name=" + encodeURIComponent(backupName));
    renamed = renRes.status < 300;
  }

  let createdId = "";
  try {
    const createRes = await req("POST", "/containers/create" + (name ? "?name=" + encodeURIComponent(name) : ""), createBody);
    if (createRes.status >= 300) throw new Error("Create failed: " + createRes.text);
    const created = JSON.parse(createRes.text);
    createdId = created.Id;
    for (const extraNet of netNames.slice(1)) {
      const connRes = await req("POST", "/networks/" + encodeURIComponent(extraNet) + "/connect", {
        Container: createdId,
        EndpointConfig: cleanEndpoint(nets[extraNet], shortId)
      });
      if (connRes.status >= 300) throw new Error("Network connect failed (" + extraNet + "): " + connRes.text);
    }
    const startRes = await req("POST", "/containers/" + encodeURIComponent(createdId) + "/start");
    if (startRes.status >= 300) throw new Error("Start failed: " + startRes.text);
  } catch (err) {
    if (createdId) await req("DELETE", "/containers/" + encodeURIComponent(createdId) + "?force=1").catch(() => {});
    if (renamed && name) await req("POST", "/containers/" + encodeURIComponent(oldId) + "/rename?name=" + encodeURIComponent(name)).catch(() => {});
    await req("POST", "/containers/" + encodeURIComponent(oldId) + "/start").catch(() => {});
    throw err;
  }

  await req("DELETE", "/containers/" + encodeURIComponent(oldId));
  if (oldImageId && (!newImg || newImg.Id !== oldImageId)) {
    await req("DELETE", "/images/" + encodeURIComponent(oldImageId)).catch(() => {});
  }
})().catch((err) => { console.error(err); process.exit(1); });
`.trim();

/**
 * Create a Docker Hub release checker and self-updater for `mletemps/pocket-host`.
 * @param {Object} config
 * @param {{ fetch?: Function, dockerSocket?: Function }} [deps]
 */
function createDockerUpdater(config, deps = {}) {
    const fetchImpl = deps.fetch || globalThis.fetch;
    const dockerSocket = deps.dockerSocket || dockerSocketRequest;
    const socketPath = String(config.dockerSocketPath || "/var/run/docker.sock");

    function withTimeoutSignal(ms) {
        return typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
            ? { signal: AbortSignal.timeout(ms) }
            : {};
    }

    async function checkLatestRelease() {
        const repo = normalizeDockerRepo(config.dockerImage || "mletemps/pocket-host");
        const currentVersion = String(config.currentVersion || pkg.version || "0.0.0").replace(/^v/i, "");
        const [namespace, name] = repo.split("/");
        const apiUrl = `https://hub.docker.com/v2/repositories/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}/tags?page_size=25&ordering=last_updated`;

        const res = await fetchImpl(apiUrl, {
            headers: {
                Accept: "application/json",
                "User-Agent": "pocket-host-supervisor",
            },
            ...withTimeoutSignal(15000),
        });

        if (!res.ok) {
            const text = await res.text().catch(() => "");
            throw new Error(`Docker Hub API returned HTTP ${res.status}: ${text.slice(0, 160)}`);
        }

        const data = await res.json();
        const tags = Array.isArray(data?.results) ? data.results : [];
        const latestTagObj = tags.find((t) => t?.name === "latest") || null;

        const semverTags = tags
            .filter((t) => typeof t?.name === "string" && SEMVER_REGEX.test(t.name))
            .map((t) => ({
                tag: t.name,
                version: t.name.replace(/^v/i, ""),
                digest: t.digest || "",
                lastUpdated: t.last_updated || "",
            }))
            .sort((a, b) => compareSemver(b.version, a.version));

        const matchingLatestDigest = latestTagObj?.digest
            ? semverTags.find((t) => t.digest && t.digest === latestTagObj.digest)
            : null;
        const bestRelease = matchingLatestDigest || semverTags[0] || null;

        const latestVersion = bestRelease?.version || "";
        const lastUpdated = latestTagObj?.last_updated || bestRelease?.lastUpdated || "";
        const updateAvailable = latestVersion ? compareSemver(latestVersion, currentVersion) > 0 : false;

        const hasSocket = fs.existsSync(socketPath);
        const updateMethod = config.dockerUpdateWebhookUrl
            ? "webhook"
            : hasSocket
              ? "docker-socket"
              : "none";

        return {
            image: repo,
            currentVersion,
            latestVersion,
            latestTag: bestRelease?.tag || (latestTagObj ? "latest" : ""),
            latestDigest: latestTagObj?.digest || bestRelease?.digest || "",
            lastUpdated,
            updateAvailable,
            updateConfigured: updateMethod !== "none",
            updateMethod,
            checkedAt: new Date().toISOString(),
        };
    }

    function isAlreadyLatest(release, localRepoDigests = []) {
        if (!release) return false;
        if (
            release.latestDigest &&
            Array.isArray(localRepoDigests) &&
            localRepoDigests.some((d) => String(d || "").endsWith(`@${release.latestDigest}`))
        ) {
            return true;
        }
        if (release.latestVersion && !release.updateAvailable) {
            return true;
        }
        return false;
    }

    function extractContainerIdFromProc() {
        for (const procFile of ["/proc/self/mountinfo", "/proc/self/cgroup"]) {
            try {
                const raw = fs.readFileSync(procFile, "utf8");
                const match = raw.match(/(?:docker\/|containers\/)([a-f0-9]{64})/);
                if (match) return match[1];
            } catch (_) {}
        }
        return "";
    }

    async function inspectCurrentContainer() {
        const candidates = [];
        const host = os.hostname();
        if (host) candidates.push(host);
        const procId = extractContainerIdFromProc();
        if (procId && !candidates.includes(procId)) candidates.push(procId);
        const named = String(config.dockerContainerName || "pocket-host").trim();
        if (named && !candidates.includes(named)) candidates.push(named);

        let lastRes = null;
        for (const candidate of candidates) {
            const res = await dockerSocket(
                socketPath,
                "GET",
                `/containers/${encodeURIComponent(candidate)}/json`,
                null,
                15000
            );
            if (res.status < 300 && res.json?.Id) {
                return res;
            }
            lastRes = res;
        }
        throw new Error(
            `Unable to inspect current container (${candidates.join(", ")}) via Docker socket: ${
                lastRes?.json?.message || lastRes?.text || lastRes?.status || "not found"
            }`
        );
    }

    async function upgradeViaDockerSocket(release = null) {
        const repo = normalizeDockerRepo(config.dockerImage || "mletemps/pocket-host");
        const tag = "latest";
        const targetImage = `${repo}:${tag}`;

        const inspectRes = await inspectCurrentContainer();

        let localRepoDigests = [];
        if (inspectRes.json?.Image) {
            const imgRes = await dockerSocket(
                socketPath,
                "GET",
                `/images/${encodeURIComponent(inspectRes.json.Image)}/json`,
                null,
                10000
            ).catch(() => null);
            if (imgRes?.status < 300 && Array.isArray(imgRes.json?.RepoDigests)) {
                localRepoDigests = imgRes.json.RepoDigests;
            }
        }

        if (isAlreadyLatest(release, localRepoDigests)) {
            const verLabel = release.latestVersion || release.currentVersion;
            return {
                ok: true,
                alreadyLatest: true,
                method: "none",
                image: targetImage,
                currentVersion: release.currentVersion,
                latestVersion: release.latestVersion,
                message: `${repo} is already on the latest image${verLabel ? ` (v${verLabel})` : ""}. Skipping repull.`,
            };
        }

        const pullRes = await dockerSocket(
            socketPath,
            "POST",
            `/images/create?fromImage=${encodeURIComponent(repo)}&tag=${encodeURIComponent(tag)}`,
            null,
            300000
        );
        if (pullRes.status >= 300) {
            throw new Error(`Failed to pull ${targetImage}: ${pullRes.json?.message || pullRes.text || pullRes.status}`);
        }
        for (const line of String(pullRes.text || "").split(/\r?\n/)) {
            if (!line.trim()) continue;
            try {
                const evt = JSON.parse(line);
                if (evt.errorDetail || evt.error) {
                    throw new Error(evt.error || evt.errorDetail?.message || "Docker pull failed");
                }
            } catch (e) {
                if (e.message && !/JSON/.test(e.message)) throw e;
            }
        }

        const helperCreate = await dockerSocket(
            socketPath,
            "POST",
            "/containers/create",
            {
                Image: targetImage,
                Entrypoint: ["node", "-e", HELPER_RECREATE_SCRIPT],
                Cmd: [],
                Env: [
                    `SELF_UPDATE_OLD_ID=${inspectRes.json.Id}`,
                    `SELF_UPDATE_TARGET_IMAGE=${targetImage}`,
                    `SELF_UPDATE_OLD_IMAGE_ID=${inspectRes.json.Image || ""}`,
                ],
                HostConfig: {
                    Binds: [`${socketPath}:/var/run/docker.sock`],
                    AutoRemove: true,
                },
            },
            30000
        );

        if (helperCreate.status >= 300 || !helperCreate.json?.Id) {
            throw new Error(
                `Failed to create upgrade helper container: ${helperCreate.json?.message || helperCreate.text || helperCreate.status}`
            );
        }

        const helperStart = await dockerSocket(
            socketPath,
            "POST",
            `/containers/${encodeURIComponent(helperCreate.json.Id)}/start`,
            null,
            15000
        );
        if (helperStart.status >= 300) {
            throw new Error(
                `Failed to start upgrade helper container: ${helperStart.json?.message || helperStart.text || helperStart.status}`
            );
        }

        return {
            ok: true,
            method: "docker-socket",
            image: targetImage,
            message: `Pulled ${targetImage} and started container upgrade. PocketHost will restart in a few seconds.`,
        };
    }

    async function triggerDockerUpdate() {
        const release = await checkLatestRelease().catch(() => null);
        const rawWebhook = String(config.dockerUpdateWebhookUrl || "").trim();
        if (!rawWebhook) {
            if (fs.existsSync(socketPath)) {
                return upgradeViaDockerSocket(release);
            }
            const err = new Error(
                "Docker self-upgrade is not configured. Mount /var/run/docker.sock:/var/run/docker.sock or set DOCKER_UPDATE_WEBHOOK_URL, or run `docker compose pull && docker compose up -d` on your host."
            );
            err.statusCode = 400;
            throw err;
        }

        if (isAlreadyLatest(release, [])) {
            return {
                ok: true,
                alreadyLatest: true,
                method: "none",
                image: release.image,
                currentVersion: release.currentVersion,
                latestVersion: release.latestVersion,
                message: `${release.image} is already on the latest image (v${release.currentVersion}). Skipping repull.`,
            };
        }

        const webhookUrl = validateWebhookUrl(rawWebhook, {
            controlPort: config.controlPort,
            supervisorPort: config.supervisorPort,
        });

        const headers = {
            Accept: "application/json",
            "User-Agent": "pocket-host-supervisor",
        };
        if (config.dockerUpdateWebhookToken) {
            headers.Authorization = `Bearer ${config.dockerUpdateWebhookToken}`;
        }

        const res = await fetchImpl(webhookUrl, {
            method: "POST",
            headers,
            ...withTimeoutSignal(20000),
        });

        if (!res.ok) {
            const text = await res.text().catch(() => "");
            throw new Error(`Docker update webhook returned HTTP ${res.status}: ${text.slice(0, 200)}`);
        }

        return {
            ok: true,
            method: "webhook",
            message: "Docker image update triggered via webhook. The container will restart shortly if a newer image is available.",
        };
    }

    return {
        checkLatestRelease,
        triggerDockerUpdate,
    };
}

module.exports = {
    compareSemver,
    normalizeDockerRepo,
    validateWebhookUrl,
    createDockerUpdater,
};
