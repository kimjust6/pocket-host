const { DEFAULT_SUPERVISOR_PORT } = require("./constants.js");
const { getHttpJson, readEnv } = require("./http.js");

/**
 * Build the base loopback URL for internal supervisor IPC.
 * @returns {string}
 */
function getSupervisorBaseUrl() {
    const port = Number(readEnv("SUPERVISOR_PORT", String(DEFAULT_SUPERVISOR_PORT))) || DEFAULT_SUPERVISOR_PORT;
    return `http://127.0.0.1:${port}`;
}

/**
 * Perform an authenticated JSON request to the local Node.js supervisor daemon.
 * Supports injecting `httpSend` for unit tests.
 * @param {string} method
 * @param {string} path
 * @param {Object|null} [body=null]
 * @param {number} [timeoutSec=30]
 * @param {Function|null} [httpSend=null]
 * @returns {{ ok: boolean, status: number, data: Object|null }}
 */
function callSupervisor(method, path, body = null, timeoutSec = 30, httpSend = null) {
    const token = readEnv("SUPERVISOR_TOKEN");
    if (!token) {
        return {
            ok: false,
            status: 503,
            data: { error: "Supervisor IPC token is not configured." },
        };
    }

    const sender = httpSend || (typeof $http !== "undefined" ? $http.send.bind($http) : null);
    if (!sender) {
        throw new Error("No HTTP client available for supervisor IPC.");
    }

    const req = {
        url: `${getSupervisorBaseUrl()}${path}`,
        method,
        headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json",
        },
        timeout: timeoutSec,
    };

    if (body !== null && body !== undefined) {
        req.headers["Content-Type"] = "application/json";
        req.body = JSON.stringify(body);
    }

    const res = sender(req);
    const status = Number(res?.statusCode || 0);
    const parsed = getHttpJson(res);

    return {
        ok: status >= 200 && status < 300,
        status: status || 502,
        data: parsed,
    };
}

module.exports = {
    getSupervisorBaseUrl,
    callSupervisor,
};
