try {
    require("dotenv").config();
} catch (_) {}

const { loadConfig, ensureDataDirectories } = require("./config.js");
const { createVersionManager } = require("./versions.js");
const { createProcessManager } = require("./processManager.js");
const { startIpcServer } = require("./ipcServer.js");
const { startProxyServer } = require("./proxy.js");

async function main() {
    const config = loadConfig(process.env);
    ensureDataDirectories(config);

    const versionManager = createVersionManager(config);
    const processManager = createProcessManager(config, versionManager);

    const ipcServer = await startIpcServer(config, processManager, versionManager);
    console.log(`[supervisor] IPC listening on 127.0.0.1:${config.supervisorPort}`);

    await processManager.startControlPlane();
    console.log(`[supervisor] Control Plane ready on 127.0.0.1:${config.controlPort}`);

    await processManager.reconcileBootInstances();

    const proxyServer = await startProxyServer(config, processManager);
    console.log(
        `[supervisor] PocketHost listening on 0.0.0.0:${config.port} (routingMode=${config.routingMode}${
            config.baseDomain ? `, baseDomain=${config.baseDomain}` : ""
        })`
    );

    let autoUpdateTimer = null;
    if (config.autoUpdateIntervalHours > 0) {
        const intervalMs = config.autoUpdateIntervalHours * 60 * 60 * 1000;
        autoUpdateTimer = setInterval(async () => {
            try {
                const res = await fetch(`http://127.0.0.1:${config.controlPort}/api/host/internal/bootstrap`, {
                    headers: { "X-Supervisor-Token": config.supervisorToken },
                });
                if (!res.ok) return;
                const payload = await res.json();
                const latestInstances = (payload?.instances || []).filter((i) => i.versionMode === "latest");
                if (latestInstances.length > 0) {
                    await processManager.upgradeLatestInstances(latestInstances);
                }
            } catch (err) {
                console.warn(`[supervisor] Scheduled latest-version check failed: ${err.message}`);
            }
        }, intervalMs);
        autoUpdateTimer.unref();
    }

    let exiting = false;
    async function handleShutdown(signal) {
        if (exiting) return;
        exiting = true;
        console.log(`[supervisor] Received ${signal}; shutting down cleanly...`);
        if (autoUpdateTimer) clearInterval(autoUpdateTimer);
        await new Promise((r) => proxyServer.close(() => r()));
        await new Promise((r) => ipcServer.close(() => r()));
        await processManager.shutdownAll();
        process.exit(0);
    }

    process.on("SIGTERM", () => handleShutdown("SIGTERM"));
    process.on("SIGINT", () => handleShutdown("SIGINT"));
}

main().catch((err) => {
    console.error("[supervisor] Fatal startup error:", err);
    process.exit(1);
});
