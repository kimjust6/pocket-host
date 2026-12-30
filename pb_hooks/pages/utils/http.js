/**
 * Read an environment variable safely across PocketBase Goja JSVM (`$os.getenv`) and Node.js (`process.env`).
 * @param {string} name
 * @param {string} [fallback=""]
 * @returns {string}
 */
function readEnv(name, fallback = "") {
    try {
        if (typeof $os !== "undefined" && typeof $os.getenv === "function") {
            const val = $os.getenv(name);
            if (val != null && String(val).trim() !== "") return String(val).trim();
        }
    } catch (_) {}

    try {
        if (typeof process !== "undefined" && process?.env?.[name]) {
            const val = String(process.env[name]).trim();
            if (val !== "") return val;
        }
    } catch (_) {}

    return fallback;
}

/**
 * Compare two strings in constant time to avoid timing leaks on shared tokens.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function constantTimeEqual(a, b) {
    if (typeof a !== "string" || typeof b !== "string") return false;
    const len = Math.max(a.length, b.length);
    let diff = a.length ^ b.length;
    for (let i = 0; i < len; i++) {
        diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
    }
    return diff === 0;
}

/**
 * Extract a request header case-insensitively from a PocketBase request event.
 * @param {Object} e
 * @param {string} headerName
 * @returns {string}
 */
function getRequestHeader(e, headerName) {
    try {
        const direct = e?.request?.header?.get?.(headerName);
        if (direct) return String(direct).trim();
    } catch (_) {}

    try {
        const reqInfo = typeof e?.requestInfo === "function" ? e.requestInfo() : null;
        const headers = reqInfo?.headers || {};
        const lower = headerName.toLowerCase();
        if (headers[lower]) return String(headers[lower]).trim();
        if (headers[headerName]) return String(headers[headerName]).trim();
    } catch (_) {}

    return "";
}

/**
 * Verify that the incoming request is authenticated as a control-panel superuser.
 * @param {Object} e
 * @returns {boolean}
 */
function isSuperuserRequest(e) {
    try {
        if (typeof e?.hasSuperuserAuth === "function") {
            return Boolean(e.hasSuperuserAuth());
        }
    } catch (_) {}
    return false;
}

/**
 * Verify the internal `X-Supervisor-Token` (or Bearer token) against `SUPERVISOR_TOKEN`.
 * Fails closed if `SUPERVISOR_TOKEN` is unset.
 * @param {Object} e
 * @returns {boolean}
 */
function isSupervisorAuthorized(e) {
    const expected = readEnv("SUPERVISOR_TOKEN");
    if (!expected) return false;

    const candidates = [];
    const custom = getRequestHeader(e, "X-Supervisor-Token");
    if (custom) candidates.push(custom);

    const auth = getRequestHeader(e, "Authorization");
    if (auth.toLowerCase().startsWith("bearer ")) {
        candidates.push(auth.slice(7).trim());
    }

    return candidates.some((val) => constantTimeEqual(val, expected));
}

/**
 * Parse the JSON request body safely via PocketBase `e.requestInfo().body`.
 * @param {Object} e
 * @returns {Object}
 */
function readJsonBody(e) {
    try {
        const info = typeof e?.requestInfo === "function" ? e.requestInfo() : null;
        if (info?.body && typeof info.body === "object") {
            return info.body;
        }
    } catch (_) {}
    return {};
}

/**
 * Decode raw HTTP response bodies (string, Uint8Array, or byte array) to UTF-8 text.
 * @param {string|Uint8Array|number[]|null|undefined} rawBody
 * @returns {string}
 */
function decodeHttpBody(rawBody) {
    if (rawBody == null) return "";
    if (typeof rawBody === "string") return rawBody;

    if (typeof TextDecoder !== "undefined" && rawBody instanceof Uint8Array) {
        try {
            return new TextDecoder().decode(rawBody);
        } catch (_) {
            return String(rawBody);
        }
    }

    if (Array.isArray(rawBody)) {
        try {
            if (typeof TextDecoder !== "undefined") {
                return new TextDecoder().decode(Uint8Array.from(rawBody));
            }
        } catch (_) {}
        return rawBody.map((value) => String.fromCharCode(value)).join("");
    }

    return String(rawBody);
}

/**
 * Parse a PocketBase `$http.send` response into JSON when available.
 * @param {Object|null|undefined} response
 * @returns {Object|null}
 */
function getHttpJson(response) {
    if (response?.json && typeof response.json === "object") {
        return response.json;
    }
    const payload = decodeHttpBody(response?.raw ?? response?.body);
    if (!payload.trim()) return null;
    try {
        return JSON.parse(payload);
    } catch (_) {
        return null;
    }
}

/**
 * Read routing mode and base domain from environment.
 * @returns {{ baseDomain: string, routingMode: string }}
 */
function getRoutingMeta() {
    const baseDomain = readEnv("BASE_DOMAIN");
    const routingMode = readEnv("ROUTING_MODE", baseDomain ? "subdomain" : "port");
    return { baseDomain, routingMode };
}

/**
 * Extract authenticated operator email from a PocketBase request event.
 * @param {Object} e
 * @returns {string}
 */
function getActorEmail(e) {
    try {
        return e?.auth?.getString?.("email") || "superuser";
    } catch (_) {
        return "superuser";
    }
}

module.exports = {
    readEnv,
    constantTimeEqual,
    getRequestHeader,
    isSuperuserRequest,
    isSupervisorAuthorized,
    readJsonBody,
    decodeHttpBody,
    getHttpJson,
    getRoutingMeta,
    getActorEmail,
};
