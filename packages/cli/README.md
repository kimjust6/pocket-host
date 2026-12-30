# @mletemps/pocket-cli (`mlt-cli`)

Lightweight CLI for building, staging, and pushing PocketPages projects to a **PocketHost** instance over SFTP.

## Installation

From npm:

```bash
npm install -g @mletemps/pocket-cli
# or run without installing globally:
npx @mletemps/pocket-cli push --slug my-app --host your-host --user admin@pockethost.local --password "your-password" --clean --restart
```

Or from a local clone of `pocket-host`:

```bash
npm install -g ./packages/cli
# or as a devDependency in your PocketPages project:
npm install -D /path/to/pocket-host/packages/cli
```

## Commands

### Auth & Project Linking
- `mlt-cli login` — Authenticate against the Control Panel and save session to `~/.mlt-cli/config.json`
- `mlt-cli logout` — Clear saved session credentials
- `mlt-cli whoami` — Show current user, URLs, and linked instance
- `mlt-cli init [slug]` — Create a `.pockethostrc.json` configuration file in the current directory
- `mlt-cli link <slug>` — Save `<slug>` in `.pockethostrc.json` so `--slug` can be omitted in this directory

## Project Configuration (`.pockethostrc.json`)

`mlt-cli` automatically searches the current directory and parent directories for `.pockethostrc.json` (or you can pass `-c, --config <path>` / `POCKETHOST_CONFIG`). Relative `dir` and `keyPath` values are resolved relative to the config file's directory.

```json
{
  "slug": "test",
  "dir": ".",
  "host": "127.0.0.1",
  "port": 2222,
  "httpUrl": "http://127.0.0.1:8080",
  "restart": true,
  "clean": false,
  "prune": true,
  "skipBuild": false,
  "skipDeps": false,
  "includeEnv": false
}
```

`.pockethostrc.json` is safe to commit to git: credentials (`user`, `password`, `token`) are never saved to it (use `mlt-cli login`, env vars, or `--user`/`--password`).

Precedence: **CLI flags** > **environment variables** > **`.pockethostrc.json`** > **global config (`~/.mlt-cli/config.json`)** > **defaults**.

If you run `mlt-cli push` in an interactive terminal without a valid configuration (for example, missing `slug`), the CLI prompts for the deployment values and saves them to `.pockethostrc.json` before continuing.

### Deployments & SFTP Files
- `mlt-cli push` (or `mlt-cli deploy`) — Build, stage, and upload project files over SFTP
- `mlt-cli pull [--dir <path>] [--data]` — Download `pb_hooks/`, `pb_public/`, `pb_migrations/` (plus `pb_data/` with `--data`)
- `mlt-cli files [remotePath] [-r]` — List remote instance files
- `mlt-cli rm <remotePath>` — Delete a remote file or directory

### Instances, Secrets & Logs
- `mlt-cli list` (`ls`) — List all managed instances
- `mlt-cli show [slug]` — Show detailed instance JSON/status
- `mlt-cli create <slug> [--name <name>] [--version <ver>] [--autostart]` — Create an instance
- `mlt-cli delete <slug> [--delete-files]` — Delete an instance
- `mlt-cli power <on|off|restart> [slug]` (or `start` / `stop` / `restart`) — Control instance power state
- `mlt-cli logs [slug] [-f]` — View or tail (`-f`) instance logs
- `mlt-cli secrets <list|set|rm> [KEY=VALUE|KEY]` — Manage per-instance environment variables

## Push Usage

```bash
mlt-cli push --slug <instance-slug> [options]
```

### Options

| Flag | Env Var | Description |
| :--- | :--- | :--- |
| `-s, --slug <slug>` | `POCKETHOST_SLUG` | Target PocketHost instance slug (required unless set in `.pockethostrc.json`) |
| `-d, --dir <path>` | `POCKETHOST_PROJECT_DIR` | PocketPages project directory (default: config `dir` or current working directory) |
| `-c, --config <path>` | `POCKETHOST_CONFIG` | Path to `.pockethostrc.json` config file |
| `-h, --host <host>` | `POCKETHOST_HOST` | PocketHost SFTP host (default: `127.0.0.1`) |
| `-p, --port <port>` | `POCKETHOST_SFTP_PORT` | PocketHost SFTP port (default: `2222`) |
| `-u, --user <email>` | `POCKETHOST_USER` / `ADMIN_EMAIL` | Control-panel superuser email or `SFTP_USER` |
| `--password <pass>` | `POCKETHOST_PASS` / `ADMIN_PASSWORD` | Password |
| `-i, --key <path>` | `POCKETHOST_SSH_KEY` | SSH private key path |
| `--http-url <url>` | `POCKETHOST_URL` | Control Panel URL for `--restart` (default: `http://<host>:8080`) |
| `--restart` | — | Restart the target instance via Control Panel API after upload |
| `--clean` | — | Remove remote `pb_hooks`, `pb_public`, `pb_migrations`, and `node_modules` before upload (never touches `pb_data`) |
| `--no-prune` | — | Keep remote files that are no longer in the staged bundle (stale-file pruning is enabled by default) |
| `--skip-build` | — | Skip running `npm run build` |
| `--skip-deps` | — | Skip bundling production `node_modules` |
| `--include-env` | — | Include `.env` in the uploaded bundle |
| `--dry-run` | — | Build and stage locally without connecting over SFTP |
