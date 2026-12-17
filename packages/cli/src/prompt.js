const readline = require("node:readline/promises");
const { Writable } = require("node:stream");

function isInteractiveTty() {
    return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

/**
 * Prompt for a single line of text on the terminal.
 * @param {string} question
 * @param {string} [defaultVal=""]
 * @returns {Promise<string>}
 */
async function promptLine(question, defaultVal = "") {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
        const suffix = defaultVal ? ` (${defaultVal})` : "";
        const ans = (await rl.question(`${question}${suffix}: `)).trim();
        return ans || defaultVal;
    } finally {
        rl.close();
    }
}

/**
 * Prompt for a password without echoing characters to stdout when running in a TTY.
 * @param {string} [question="Password"]
 * @returns {Promise<string>}
 */
async function promptPassword(question = "Password") {
    let muted = false;
    const output = new Writable({
        write(chunk, encoding, callback) {
            if (!muted) {
                process.stdout.write(chunk, encoding);
            }
            callback();
        },
    });

    const rl = readline.createInterface({
        input: process.stdin,
        output,
        terminal: Boolean(process.stdin.isTTY),
    });

    try {
        process.stdout.write(`${question}: `);
        muted = true;
        const answer = await rl.question("");
        process.stdout.write("\n");
        return answer;
    } finally {
        muted = false;
        rl.close();
    }
}

/**
 * Prompt for missing `user` and `password` on `target` when running interactively (or with an injected `ask` fn).
 * Mutates and returns `target`.
 * @param {{ user?: string, password?: string, keyPath?: string }} target
 * @param {{ ask?: (q: string, opts?: { secret?: boolean }) => Promise<string>, requirePassword?: boolean }} [opts]
 */
async function promptMissingCredentials(target, opts = {}) {
    const ask = opts.ask;
    const requirePassword = opts.requirePassword !== false;
    const interactive = Boolean(ask || isInteractiveTty());
    if (!interactive) return target;

    if (!target.user) {
        const val = ask ? await ask("Username / email", { secret: false }) : await promptLine("Username / email");
        target.user = String(val || "").trim();
    }

    if (requirePassword && !target.password && !target.keyPath) {
        const val = ask ? await ask("Password", { secret: true }) : await promptPassword("Password");
        target.password = String(val || "");
    }

    return target;
}

/**
 * Clear existing `user` and `password` on `target` and prompt the user for valid credentials.
 * @param {{ user?: string, password?: string, keyPath?: string }} target
 * @param {{ ask?: (q: string, opts?: { secret?: boolean }) => Promise<string> }} [opts]
 */
async function repromptCredentials(target, opts = {}) {
    target.user = "";
    target.password = "";
    return promptMissingCredentials(target, { ...opts, requirePassword: true });
}

function isSftpAuthError(err) {
    const msg = String(err?.message || err || "").toLowerCase();
    return (
        msg.includes("authentication") ||
        msg.includes("auth failed") ||
        msg.includes("all configured authentication methods failed") ||
        msg.includes("permission denied")
    );
}

module.exports = {
    isInteractiveTty,
    promptLine,
    promptPassword,
    promptMissingCredentials,
    repromptCredentials,
    isSftpAuthError,
};
