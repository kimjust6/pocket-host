#!/usr/bin/env node

const { printHelp: printPushHelp, runPush } = require("../src/push.js");
const { cmdLogin, cmdLogout, cmdWhoami, cmdLink, cmdInit } = require("../src/commands/auth.js");
const {
    cmdList,
    cmdShow,
    cmdCreate,
    cmdDelete,
    cmdPower,
    cmdLogs,
    cmdSecrets,
} = require("../src/commands/instances.js");
const { cmdFiles, cmdPull, cmdRm } = require("../src/commands/sftp.js");

function printGlobalHelp() {
    console.log(`Usage: mlt-cli <command> [options]

PocketHost CLI (@mletemps/pocket-cli)

Auth & Project:
  login                    Authenticate with the PocketHost Control Panel
  logout                   Clear saved credentials
  whoami                   Show current session, endpoints, and linked project
  init [slug]              Create a .pockethostrc.json configuration file
  link <slug>              Link current directory to a PocketHost instance

Deployments & Files (SFTP):
  push | deploy            Build, stage, and upload project files via SFTP
  pull [--data]            Download pb_hooks/pb_public/pb_migrations (or pb_data)
  files [path] [-r]        List remote files on an instance
  rm <path>                Remove a remote file or directory

Instances & Logs:
  list | ls                List all managed PocketBase instances
  show [slug]              Show detailed instance status & metadata
  create <slug>            Create a new PocketBase instance
  delete <slug>            Delete an instance (--delete-files to wipe folder)
  power <on|off|restart>   Start, stop, or restart an instance
  start | stop | restart   Shorthand for power on/off/restart
  logs [slug] [-f]         View or tail (-f) instance logs
  secrets <list|set|rm>    Manage per-instance environment variables

Run "mlt-cli push --help" for push/deploy options.
Global flags: --http-url, --host, --port, --user, --password, --key, -s/--slug, -c/--config`);
}

async function main() {
    const argv = process.argv.slice(2);
    const cmd = argv[0];
    const rest = argv.slice(1);

    if (!cmd || cmd === "--help" || cmd === "help") {
        printGlobalHelp();
        return;
    }

    switch (cmd) {
        case "login":
            return cmdLogin(rest);
        case "logout":
            return cmdLogout();
        case "whoami":
            return cmdWhoami(rest);
        case "link":
            return cmdLink(rest);
        case "init":
            return cmdInit(rest);
        case "push":
        case "deploy":
            if (rest.includes("--help")) {
                printPushHelp(`mlt-cli ${cmd}`);
                return;
            }
            return runPush(rest, { binName: `mlt-cli ${cmd}` });
        case "pull":
            return cmdPull(rest);
        case "files":
        case "ls-files":
            return cmdFiles(rest);
        case "rm":
            return cmdRm(rest);
        case "list":
        case "ls":
            return cmdList(rest);
        case "show":
            return cmdShow(rest);
        case "create":
            return cmdCreate(rest);
        case "delete":
            return cmdDelete(rest);
        case "power":
            return cmdPower(null, rest);
        case "start":
            return cmdPower("on", rest);
        case "stop":
            return cmdPower("off", rest);
        case "restart":
            return cmdPower("restart", rest);
        case "logs":
            return cmdLogs(rest);
        case "secrets":
        case "env":
            return cmdSecrets(rest);
        default:
            if (cmd.startsWith("-")) {
                return runPush(argv, { binName: "mlt-cli push" });
            }
            throw new Error(`Unknown command "${cmd}". Run "mlt-cli --help" for usage.`);
    }
}

main().catch((err) => {
    console.error(`[mlt-cli] Error: ${err.message}`);
    process.exit(1);
});
