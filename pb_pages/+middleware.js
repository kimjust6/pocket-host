const { SITE_NAME, SITE_DESCRIPTION, SITE_NAVIGATION } = require(`${__hooks}/utils/constants.js`);
const { readEnv } = require(`${__hooks}/utils/http.js`);

module.exports = function (ctx, next) {
    let cookieValue = "dark";
    try {
        const cookiesMap = ctx.request?.cookies?.();
        if (cookiesMap && cookiesMap.theme) {
            const rawTheme = String(cookiesMap.theme.value || cookiesMap.theme || "").trim();
            if (rawTheme === "dark" || rawTheme === "nord") {
                cookieValue = rawTheme;
            }
        }
    } catch (_) {}

    let pathname = "/";
    try {
        if (ctx.request?.url?.pathname) {
            pathname = ctx.request.url.pathname;
        } else if (ctx.request?.url?.path) {
            pathname = ctx.request.url.path;
        }
    } catch (_) {}

    const isViteDev = readEnv("VITE_DEV") === "true";
    const devOrigin = isViteDev ? " http://localhost:5173" : "";
    const devWs = isViteDev ? " ws://localhost:5173" : "";

    try {
        const res = ctx.res || ctx.response;
        const setHeader =
            typeof res?.header === "function"
                ? (k, v) => res.header(k, v)
                : typeof res?.setHeader === "function"
                  ? (k, v) => res.setHeader(k, v)
                  : null;
        if (setHeader) {
            if (!pathname.startsWith("/api/")) {
                setHeader("Cache-Control", "no-cache, private, must-revalidate");
                setHeader("Vary", "Cookie");
            }
            setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
            setHeader(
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

    ctx.data.currentPath = pathname;
    ctx.data.siteName = SITE_NAME;
    ctx.data.siteDescription = SITE_DESCRIPTION;
    ctx.data.theme = cookieValue;
    ctx.data.navigation = SITE_NAVIGATION;

    return next();
};
