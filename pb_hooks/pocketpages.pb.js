require("pocketpages");

// Route SPA paths to the PocketPages root shell and unknown paths to /pagenotfound
routerUse((e) => {
    const SPA_PREFIXES = ["versions", "proxies", "audit", "login", "setup", "instances"];
    let rewriteTarget = null;
    try {
        const method = (e.request?.method || "").toUpperCase();
        const cleanPath = String(e.request?.url?.path || "").replace(/^\/+/, "");

        if (
            (method === "GET" || method === "HEAD") &&
            cleanPath &&
            cleanPath !== "_" &&
            !cleanPath.startsWith("_/") &&
            !cleanPath.startsWith("api/") &&
            cleanPath !== "healthz" &&
            cleanPath !== "pagenotfound"
        ) {
            let existsInPublic = false;
            try {
                const publicFilePath = $filepath.join(__hooks, "../pb_public", cleanPath);
                if ($os.stat(publicFilePath)) existsInPublic = true;
            } catch (_) {}

            if (!existsInPublic) {
                const firstSeg = cleanPath.split("/")[0];
                rewriteTarget = SPA_PREFIXES.includes(firstSeg) ? "/" : "/pagenotfound";
            }
        }
    } catch (err) {
        try {
            $app.logger().error("Error resolving SPA/404 route", "error", err);
        } catch (_) {}
        rewriteTarget = null;
    }

    if (!rewriteTarget) {
        return e.next();
    }

    const customEvent = Object.create(e);
    customEvent.request = {
        method: e.request?.method || "GET",
        url: {
            string: () => rewriteTarget,
        },
        header: e.request?.header,
    };

    require("pocketpages").MiddlewareHandler(customEvent);
});
