const { SITE_NAME, SITE_DESCRIPTION, SITE_NAVIGATION } = require("./constants.js");
const { readEnv } = require("./http.js");

let cachedViteAssets = null;

/**
 * Resolve Vite dev server scripts or production manifest assets (`pb_public/assets/manifest.json`).
 * @returns {{ scripts: string[], styles: string[] }}
 */
function getViteAssets() {
    const isViteDev = readEnv("VITE_DEV") === "true";
    if (isViteDev) {
        return {
            scripts: ["http://localhost:5173/assets/@vite/client", "http://localhost:5173/assets/src/main.js"],
            styles: [],
        };
    }

    if (cachedViteAssets) return cachedViteAssets;

    try {
        let raw = "";
        const manifestRelPaths = ["../pb_public/assets/manifest.json", "../pb_public/assets/.vite/manifest.json"];
        if (typeof $os !== "undefined" && typeof $os.readFile === "function" && typeof __hooks !== "undefined") {
            for (const rel of manifestRelPaths) {
                try {
                    const manifestPath = $filepath.join(__hooks, rel);
                    raw = toString($os.readFile(manifestPath));
                    if (raw) break;
                } catch (_) {}
            }
        } else {
            const fs = require("node:fs");
            const path = require("node:path");
            for (const rel of ["../../../pb_public/assets/manifest.json", "../../../pb_public/assets/.vite/manifest.json"]) {
                const manifestPath = path.resolve(__dirname, rel);
                if (fs.existsSync(manifestPath)) {
                    raw = fs.readFileSync(manifestPath, "utf8");
                    if (raw) break;
                }
            }
        }

        if (raw) {
            const manifest = JSON.parse(raw);
            const entry = manifest["src/main.js"];
            if (entry) {
                cachedViteAssets = {
                    scripts: entry.file ? [`/assets/${entry.file}`] : [],
                    styles: Array.isArray(entry.css) ? entry.css.map((c) => `/assets/${c}`) : [],
                };
                return cachedViteAssets;
            }
        }
    } catch (_) {}

    return { scripts: [], styles: [] };
}

/**
 * Assemble layout metadata, Vite asset links, and initial config for `+layout.ejs`.
 * @param {Object} [data]
 * @returns {{ viteAssets: { scripts: string[], styles: string[] }, appConfig: Object }}
 */
function buildLayoutContext(data = {}) {
    const baseDomain = readEnv("BASE_DOMAIN");
    const routingMode = readEnv("ROUTING_MODE", baseDomain ? "subdomain" : "port");
    const publicHost = readEnv("PUBLIC_HOST");
    const localIp = readEnv("LOCAL_IP");
    const npmForwardHost = readEnv("NPM_FORWARD_HOST");
    const isLanIp = (val) => /^(?:192\.168\.|10\.|172\.(?:1[6-9]|2\d|3[01])\.)\d+\.\d+$/.test(val);
    const localHost =
        publicHost ||
        (localIp && !localIp.startsWith("172.") ? localIp : "") ||
        (isLanIp(npmForwardHost) ? npmForwardHost : "") ||
        localIp ||
        "";

    return {
        viteAssets: getViteAssets(),
        appConfig: {
            siteName: data.siteName || SITE_NAME,
            siteDescription: data.siteDescription || SITE_DESCRIPTION,
            routingMode,
            baseDomain,
            publicHost,
            localHost,
            navigation: data.navigation || SITE_NAVIGATION,
        },
    };
}

module.exports = {
    getViteAssets,
    buildLayoutContext,
};
