#!/usr/bin/env node

const { parseArgs, stagePocketPagesBundle, runPush } = require("../packages/cli/src/push.js");

if (require.main === module) {
    runPush(process.argv.slice(2), { binName: "pocket-host-push" }).catch((err) => {
        console.error(`[push] Error: ${err.message}`);
        process.exit(1);
    });
}

module.exports = {
    parseArgs,
    stagePocketPagesBundle,
    runPush,
};
