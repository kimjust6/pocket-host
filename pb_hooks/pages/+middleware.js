const { SITE_NAME, SITE_DESCRIPTION, SITE_NAVIGATION } = require("./utils/constants.js");
const { readEnv } = require("./utils/http.js");

/** @type {import('pocketpages').MiddlewareLoaderFunc} */
module.exports = function (api) {
    let cookieValue = "dark";
    try {
        const cookiesMap = api.request.cookies();
        if (cookiesMap && cookiesMap.theme) {
            const rawTheme = String(cookiesMap.theme.value || cookiesMap.theme || "").trim();
            if (rawTheme === "dark" || rawTheme === "nord") {
                cookieValue = rawTheme;
            }
        }
    } catch (_) {}

    let pathname = "/";
    try {
        if (api.request?.url?.pathname) {
            pathname = api.request.url.pathname;
        }
    } catch (_) {}

    const isViteDev = readEnv("VITE_DEV") === "true";
    const devOrigin = isViteDev ? " http://localhost:5173" : "";
    const devWs = isViteDev ? " ws://localhost:5173" : "";

    try {
        if (api.response?.header) {
            if (!pathname.startsWith("/api/")) {
                api.response.header("Cache-Control", "no-cache, private, must-revalidate");
                api.response.header("Vary", "Cookie");
            }
            api.response.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
            api.response.header(
                "Content-Security-Policy",
                [
                    "default-src 'self'",
                    `script-src 'self' 'unsafe-inline'${devOrigin}`,
                    "frame-ancestors 'self'",
                    "img-src 'self' data: blob:",
                    `connect-src 'self'${devOrigin}${devWs}`,
                    `style-src 'self' 'unsafe-inline'${devOrigin}`,
                    "font-src 'self' data:",
                    "object-src 'none'",
                    "base-uri 'self'",
                    "form-action 'self'",
                ].join("; ")
            );
        }
    } catch (_) {}

    return {
        currentPath: pathname,
        siteName: SITE_NAME,
        siteDescription: SITE_DESCRIPTION,
        theme: cookieValue,
        navigation: SITE_NAVIGATION,
    };
};
