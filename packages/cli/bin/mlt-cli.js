#!/usr/bin/env node

const { printHelp, runPush } = require("../src/push.js");

async function main() {
    const argv = process.argv.slice(2);
    const first = argv[0];

    if (!first || first === "--help" || first === "help") {
        printHelp("mlt-cli push");
        return;
    }

    if (first === "push") {
        await runPush(argv.slice(1), { binName: "mlt-cli push" });
        return;
    }

    if (first.startsWith("-")) {
        await runPush(argv, { binName: "mlt-cli push" });
        return;
    }

    throw new Error(`Unknown command "${first}". Run "mlt-cli --help" for usage.`);
}

main().catch((err) => {
    console.error(`[mlt-cli] Error: ${err.message}`);
    process.exit(1);
});
