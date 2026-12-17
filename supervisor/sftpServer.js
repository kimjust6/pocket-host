const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const ssh2 = require("ssh2");
const { resolveSafeInstanceDir } = require("./config.js");

const { Server, utils } = ssh2;
const { STATUS_CODE, flagsToString } = utils.sftp;

function constantTimeStringEqual(a, b) {
    const bufA = Buffer.from(String(a || ""), "utf8");
    const bufB = Buffer.from(String(b || ""), "utf8");
    if (bufA.length !== bufB.length || bufA.length === 0) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Load or generate a persistent Ed25519 SSH host key under `DATA_DIR/control/sftp_host_key`.
 * @param {string} hostKeyPath
 * @returns {string}
 */
function ensureHostKey(hostKeyPath) {
    if (fs.existsSync(hostKeyPath)) {
        return fs.readFileSync(hostKeyPath, "utf8");
    }
    fs.mkdirSync(path.dirname(hostKeyPath), { recursive: true });
    const { private: privateKey } = utils.generateKeyPairSync("ed25519");
    fs.writeFileSync(hostKeyPath, privateKey, { mode: 0o600 });
    return privateKey;
}

/**
 * Load optional OpenSSH public keys from `<DATA_DIR>/control/authorized_keys`.
 * @param {string} authorizedKeysPath
 * @returns {Object[]}
 */
function loadAuthorizedKeys(authorizedKeysPath) {
    if (!fs.existsSync(authorizedKeysPath)) return [];
    const lines = fs.readFileSync(authorizedKeysPath, "utf8").split(/\r?\n/);
    const keys = [];
    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const parsed = utils.parseKey(trimmed);
        if (parsed && !(parsed instanceof Error)) {
            keys.push(parsed);
        }
    }
    return keys;
}

/**
 * Map a virtual SFTP path (`/`, `/<slug>`, `/<slug>/pb_hooks/...`) safely onto `instancesDir`.
 * @param {string} instancesDir
 * @param {string} rawRemotePath
 * @param {{ allowPbDataWrite?: boolean, writeIntent?: boolean }} [opts]
 * @returns {{ isRoot: boolean, slug: string, relInsideInstance: string, fsPath: string }}
 */
function resolveSftpPath(instancesDir, rawRemotePath, opts = {}) {
    const normalized = path.posix.resolve("/", String(rawRemotePath || "/"));
    if (normalized === "/") {
        return {
            isRoot: true,
            slug: "",
            relInsideInstance: "",
            fsPath: path.resolve(instancesDir),
        };
    }

    const parts = normalized.slice(1).split("/").filter(Boolean);
    const slug = parts[0];
    const instanceDir = resolveSafeInstanceDir(instancesDir, slug);
    const relInsideInstance = parts.slice(1).join("/");
    const fsPath = relInsideInstance ? path.resolve(instanceDir, relInsideInstance) : instanceDir;

    if (fsPath !== instanceDir && !fsPath.startsWith(instanceDir + path.sep)) {
        throw new Error(`Path traversal rejected: "${rawRemotePath}"`);
    }

    // Enforce realpath containment to block symlink-based escapes out of the instance jail
    if (fs.existsSync(instanceDir)) {
        const realInstanceDir = fs.realpathSync(instanceDir);
        let probe = fsPath;
        while (!fs.existsSync(probe)) {
            const parent = path.dirname(probe);
            if (parent === probe) break;
            probe = parent;
        }
        if (fs.existsSync(probe)) {
            const realProbe = fs.realpathSync(probe);
            if (realProbe !== realInstanceDir && !realProbe.startsWith(realInstanceDir + path.sep)) {
                throw new Error(`Path traversal rejected: "${rawRemotePath}"`);
            }
            if (opts.writeIntent && !opts.allowPbDataWrite) {
                const realPbDataDir = path.join(realInstanceDir, "pb_data");
                if (realProbe === realPbDataDir || realProbe.startsWith(realPbDataDir + path.sep)) {
                    throw new Error("Writing or deleting inside pb_data/ via SFTP is blocked to protect live SQLite files.");
                }
            }
        }
        if (!opts.lstat && fs.existsSync(fsPath)) {
            const realTarget = fs.realpathSync(fsPath);
            if (realTarget !== realInstanceDir && !realTarget.startsWith(realInstanceDir + path.sep)) {
                throw new Error(`Path traversal rejected: "${rawRemotePath}"`);
            }
            if (opts.writeIntent && !opts.allowPbDataWrite) {
                const realPbDataDir = path.join(realInstanceDir, "pb_data");
                if (realTarget === realPbDataDir || realTarget.startsWith(realPbDataDir + path.sep)) {
                    throw new Error("Writing or deleting inside pb_data/ via SFTP is blocked to protect live SQLite files.");
                }
            }
        }
    }

    if (opts.writeIntent && !opts.allowPbDataWrite) {
        const topSubdir = parts[1] || "";
        if (topSubdir === "pb_data") {
            throw new Error("Writing or deleting inside pb_data/ via SFTP is blocked to protect live SQLite files.");
        }
    }

    return {
        isRoot: false,
        slug,
        relInsideInstance,
        fsPath,
    };
}

function formatLongName(name, stat) {
    const isDir = stat.isDirectory();
    const typeChar = isDir ? "d" : "-";
    const perms = isDir ? "rwxr-xr-x" : "rw-r--r--";
    const size = String(stat.size).padStart(10, " ");
    const date = stat.mtime.toDateString().slice(4, 10);
    const time = stat.mtime.toTimeString().slice(0, 5);
    return `${typeChar}${perms} 1 pockethost pockethost ${size} ${date} ${time} ${name}`;
}

function toSftpAttrs(stat) {
    return {
        mode: stat.mode,
        uid: stat.uid || 0,
        gid: stat.gid || 0,
        size: stat.size,
        atime: Math.floor(stat.atimeMs / 1000),
        mtime: Math.floor(stat.mtimeMs / 1000),
    };
}

async function verifyControlSuperuser(controlPort, email, password) {
    if (!email || !password) return false;
    try {
        const res = await fetch(`http://127.0.0.1:${controlPort}/api/collections/_superusers/auth-with-password`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ identity: email, password }),
        });
        return res.ok;
    } catch (_) {
        return false;
    }
}

/**
 * Start the embedded SFTP server jailed to `config.instancesDir` (`/<slug>/...`).
 * Authenticates via control-panel `_superusers` credentials, optional `SFTP_USER`/`SFTP_PASS`,
 * or `<DATA_DIR>/control/authorized_keys`.
 * @param {Object} config
 * @returns {Promise<ssh2.Server>}
 */
function startSftpServer(config) {
    const hostKey = ensureHostKey(config.sftpHostKeyPath);

    const server = new Server({ hostKeys: [hostKey] }, (client) => {
        let failedAuthAttempts = 0;
        const MAX_AUTH_ATTEMPTS = 5;

        const rejectAuth = (ctx) => {
            failedAuthAttempts += 1;
            ctx.reject(["password", "publickey"]);
            if (failedAuthAttempts >= MAX_AUTH_ATTEMPTS) {
                try {
                    client.end();
                } catch (_) {}
            }
        };

        client.on("authentication", async (ctx) => {
            try {
                if (ctx.method === "password") {
                    if (
                        config.sftpUser &&
                        config.sftpPass &&
                        constantTimeStringEqual(ctx.username, config.sftpUser) &&
                        constantTimeStringEqual(ctx.password, config.sftpPass)
                    ) {
                        return ctx.accept();
                    }
                    const ok = await verifyControlSuperuser(config.controlPort, ctx.username, ctx.password);
                    if (ok) return ctx.accept();
                    return rejectAuth(ctx);
                }

                if (ctx.method === "publickey") {
                    const authorizedKeys = loadAuthorizedKeys(config.sftpAuthorizedKeysPath);
                    for (const allowed of authorizedKeys) {
                        if (ctx.key.algo !== allowed.type) continue;
                        const allowedPub = allowed.getPublicSSH();
                        if (
                            ctx.key.data.length === allowedPub.length &&
                            crypto.timingSafeEqual(ctx.key.data, allowedPub)
                        ) {
                            if (ctx.signature) {
                                const verified = allowed.verify(ctx.blob, ctx.signature, ctx.hashAlgo);
                                if (verified === true) return ctx.accept();
                            } else {
                                return ctx.accept();
                            }
                        }
                    }
                    return rejectAuth(ctx);
                }

                return rejectAuth(ctx);
            } catch (_) {
                return rejectAuth(ctx);
            }
        });

        client.on("ready", () => {
            client.on("session", (accept) => {
                const session = accept();
                session.on("sftp", (acceptSftp) => {
                    const sftp = acceptSftp();
                    const openFiles = new Map();
                    const openDirs = new Map();
                    let nextHandleId = 1;

                    function allocHandle(map, value) {
                        const id = nextHandleId++;
                        map.set(id, value);
                        const buf = Buffer.alloc(4);
                        buf.writeUInt32BE(id, 0);
                        return buf;
                    }

                    function getHandle(map, buf) {
                        if (!Buffer.isBuffer(buf) || buf.length !== 4) return null;
                        const id = buf.readUInt32BE(0);
                        return map.has(id) ? { id, value: map.get(id) } : null;
                    }

                    function mapFsError(err) {
                        if (err?.code === "ENOENT") return STATUS_CODE.NO_SUCH_FILE;
                        if (err?.code === "EACCES" || err?.code === "EPERM") return STATUS_CODE.PERMISSION_DENIED;
                        if (/Path traversal|Invalid or reserved|blocked/i.test(err?.message || "")) {
                            return STATUS_CODE.PERMISSION_DENIED;
                        }
                        return STATUS_CODE.FAILURE;
                    }

                    function cleanupHandles() {
                        for (const fd of openFiles.values()) {
                            try {
                                fs.closeSync(fd);
                            } catch (_) {}
                        }
                        openFiles.clear();
                        openDirs.clear();
                    }

                    sftp.on("end", cleanupHandles);
                    client.on("close", cleanupHandles);

                    sftp.on("REALPATH", (reqId, reqPath) => {
                        try {
                            const normalized = path.posix.resolve("/", String(reqPath || "/"));
                            if (normalized !== "/") {
                                resolveSftpPath(config.instancesDir, normalized);
                            }
                            sftp.name(reqId, [{ filename: normalized, longname: normalized, attrs: {} }]);
                        } catch (err) {
                            sftp.status(reqId, mapFsError(err));
                        }
                    });

                    const handleStat = (followLinks) => (reqId, reqPath) => {
                        try {
                            const resolved = resolveSftpPath(config.instancesDir, reqPath, { lstat: !followLinks });
                            const stat = followLinks ? fs.statSync(resolved.fsPath) : fs.lstatSync(resolved.fsPath);
                            sftp.attrs(reqId, toSftpAttrs(stat));
                        } catch (err) {
                            sftp.status(reqId, mapFsError(err));
                        }
                    };
                    sftp.on("STAT", handleStat(true));
                    sftp.on("LSTAT", handleStat(false));

                    sftp.on("FSTAT", (reqId, handleBuf) => {
                        const found = getHandle(openFiles, handleBuf);
                        if (!found) return sftp.status(reqId, STATUS_CODE.FAILURE);
                        try {
                            const stat = fs.fstatSync(found.value);
                            sftp.attrs(reqId, toSftpAttrs(stat));
                        } catch (err) {
                            sftp.status(reqId, mapFsError(err));
                        }
                    });

                    sftp.on("SETSTAT", (reqId, reqPath, attrs) => {
                        try {
                            const resolved = resolveSftpPath(config.instancesDir, reqPath, {
                                allowPbDataWrite: config.sftpAllowPbData,
                                writeIntent: true,
                            });
                            if (attrs && typeof attrs.mode === "number") {
                                fs.chmodSync(resolved.fsPath, attrs.mode & 0o777);
                            }
                            sftp.status(reqId, STATUS_CODE.OK);
                        } catch (err) {
                            sftp.status(reqId, mapFsError(err));
                        }
                    });

                    sftp.on("FSETSTAT", (reqId, handleBuf, attrs) => {
                        const found = getHandle(openFiles, handleBuf);
                        if (!found) return sftp.status(reqId, STATUS_CODE.FAILURE);
                        try {
                            if (attrs && typeof attrs.mode === "number") {
                                fs.fchmodSync(found.value, attrs.mode & 0o777);
                            }
                            sftp.status(reqId, STATUS_CODE.OK);
                        } catch (err) {
                            sftp.status(reqId, mapFsError(err));
                        }
                    });

                    sftp.on("OPENDIR", (reqId, reqPath) => {
                        try {
                            const resolved = resolveSftpPath(config.instancesDir, reqPath);
                            const entries = fs.readdirSync(resolved.fsPath, { withFileTypes: true });
                            const items = [];
                            for (const entry of entries) {
                                if (resolved.isRoot && !entry.isDirectory()) continue;
                                try {
                                    const full = path.join(resolved.fsPath, entry.name);
                                    const stat = fs.statSync(full);
                                    items.push({
                                        filename: entry.name,
                                        longname: formatLongName(entry.name, stat),
                                        attrs: toSftpAttrs(stat),
                                    });
                                } catch (_) {}
                            }
                            const handle = allocHandle(openDirs, { items, sent: false });
                            sftp.handle(reqId, handle);
                        } catch (err) {
                            sftp.status(reqId, mapFsError(err));
                        }
                    });

                    sftp.on("READDIR", (reqId, handleBuf) => {
                        const found = getHandle(openDirs, handleBuf);
                        if (!found) return sftp.status(reqId, STATUS_CODE.FAILURE);
                        if (found.value.sent) {
                            return sftp.status(reqId, STATUS_CODE.EOF);
                        }
                        found.value.sent = true;
                        sftp.name(reqId, found.value.items);
                    });

                    sftp.on("OPEN", (reqId, reqPath, flags) => {
                        try {
                            const modeStr = flagsToString(flags);
                            if (!modeStr) return sftp.status(reqId, STATUS_CODE.OP_UNSUPPORTED);
                            const writeIntent = modeStr.includes("w") || modeStr.includes("a") || modeStr.includes("+");
                            const resolved = resolveSftpPath(config.instancesDir, reqPath, {
                                allowPbDataWrite: config.sftpAllowPbData,
                                writeIntent,
                            });
                            if (resolved.isRoot || !resolved.relInsideInstance) {
                                return sftp.status(reqId, STATUS_CODE.PERMISSION_DENIED);
                            }
                            if (writeIntent) {
                                const instanceDir = resolveSafeInstanceDir(config.instancesDir, resolved.slug);
                                if (!fs.existsSync(instanceDir)) {
                                    return sftp.status(reqId, STATUS_CODE.NO_SUCH_FILE);
                                }
                            }
                            const fd = fs.openSync(resolved.fsPath, modeStr, 0o644);
                            const handle = allocHandle(openFiles, fd);
                            sftp.handle(reqId, handle);
                        } catch (err) {
                            sftp.status(reqId, mapFsError(err));
                        }
                    });

                    sftp.on("READ", (reqId, handleBuf, offset, length) => {
                        const found = getHandle(openFiles, handleBuf);
                        if (!found) return sftp.status(reqId, STATUS_CODE.FAILURE);
                        try {
                            const safeLen = Math.max(0, Math.min(Number(length) || 0, 256 * 1024));
                            const buf = Buffer.alloc(safeLen);
                            const bytesRead = fs.readSync(found.value, buf, 0, buf.length, offset);
                            if (bytesRead === 0) {
                                return sftp.status(reqId, STATUS_CODE.EOF);
                            }
                            sftp.data(reqId, buf.subarray(0, bytesRead));
                        } catch (err) {
                            sftp.status(reqId, mapFsError(err));
                        }
                    });

                    sftp.on("WRITE", (reqId, handleBuf, offset, data) => {
                        const found = getHandle(openFiles, handleBuf);
                        if (!found) return sftp.status(reqId, STATUS_CODE.FAILURE);
                        try {
                            fs.writeSync(found.value, data, 0, data.length, offset);
                            sftp.status(reqId, STATUS_CODE.OK);
                        } catch (err) {
                            sftp.status(reqId, mapFsError(err));
                        }
                    });

                    sftp.on("CLOSE", (reqId, handleBuf) => {
                        const fileFound = getHandle(openFiles, handleBuf);
                        if (fileFound) {
                            try {
                                fs.closeSync(fileFound.value);
                            } catch (_) {}
                            openFiles.delete(fileFound.id);
                            return sftp.status(reqId, STATUS_CODE.OK);
                        }
                        const dirFound = getHandle(openDirs, handleBuf);
                        if (dirFound) {
                            openDirs.delete(dirFound.id);
                            return sftp.status(reqId, STATUS_CODE.OK);
                        }
                        sftp.status(reqId, STATUS_CODE.FAILURE);
                    });

                    sftp.on("MKDIR", (reqId, reqPath) => {
                        try {
                            const resolved = resolveSftpPath(config.instancesDir, reqPath, {
                                allowPbDataWrite: config.sftpAllowPbData,
                                writeIntent: true,
                            });
                            if (resolved.isRoot || !resolved.relInsideInstance) {
                                return sftp.status(reqId, STATUS_CODE.PERMISSION_DENIED);
                            }
                            const instanceDir = resolveSafeInstanceDir(config.instancesDir, resolved.slug);
                            if (!fs.existsSync(instanceDir)) {
                                return sftp.status(reqId, STATUS_CODE.NO_SUCH_FILE);
                            }
                            fs.mkdirSync(resolved.fsPath, { recursive: false });
                            sftp.status(reqId, STATUS_CODE.OK);
                        } catch (err) {
                            sftp.status(reqId, mapFsError(err));
                        }
                    });

                    sftp.on("RMDIR", (reqId, reqPath) => {
                        try {
                            const resolved = resolveSftpPath(config.instancesDir, reqPath, {
                                allowPbDataWrite: config.sftpAllowPbData,
                                writeIntent: true,
                            });
                            if (resolved.isRoot || !resolved.relInsideInstance) {
                                return sftp.status(reqId, STATUS_CODE.PERMISSION_DENIED);
                            }
                            fs.rmdirSync(resolved.fsPath);
                            sftp.status(reqId, STATUS_CODE.OK);
                        } catch (err) {
                            sftp.status(reqId, mapFsError(err));
                        }
                    });

                    sftp.on("REMOVE", (reqId, reqPath) => {
                        try {
                            const resolved = resolveSftpPath(config.instancesDir, reqPath, {
                                allowPbDataWrite: config.sftpAllowPbData,
                                writeIntent: true,
                            });
                            if (resolved.isRoot || !resolved.relInsideInstance) {
                                return sftp.status(reqId, STATUS_CODE.PERMISSION_DENIED);
                            }
                            fs.unlinkSync(resolved.fsPath);
                            sftp.status(reqId, STATUS_CODE.OK);
                        } catch (err) {
                            sftp.status(reqId, mapFsError(err));
                        }
                    });

                    sftp.on("RENAME", (reqId, oldPath, newPath) => {
                        try {
                            const src = resolveSftpPath(config.instancesDir, oldPath, {
                                allowPbDataWrite: config.sftpAllowPbData,
                                writeIntent: true,
                            });
                            const dst = resolveSftpPath(config.instancesDir, newPath, {
                                allowPbDataWrite: config.sftpAllowPbData,
                                writeIntent: true,
                            });
                            if (src.isRoot || dst.isRoot || !src.relInsideInstance || !dst.relInsideInstance) {
                                return sftp.status(reqId, STATUS_CODE.PERMISSION_DENIED);
                            }
                            fs.renameSync(src.fsPath, dst.fsPath);
                            sftp.status(reqId, STATUS_CODE.OK);
                        } catch (err) {
                            sftp.status(reqId, mapFsError(err));
                        }
                    });
                });
            });
        });

        client.on("error", () => {});
    });

    return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(config.sftpPort, "0.0.0.0", () => {
            resolve(server);
        });
    });
}

module.exports = {
    resolveSftpPath,
    startSftpServer,
};
