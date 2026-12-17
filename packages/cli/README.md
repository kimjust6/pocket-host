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

## Usage

```bash
mlt-cli push --slug <instance-slug> [options]
```

### Options

| Flag | Env Var | Description |
| :--- | :--- | :--- |
| `-s, --slug <slug>` | `POCKETHOST_SLUG` | Target PocketHost instance slug (required) |
| `-d, --dir <path>` | `POCKETHOST_PROJECT_DIR` | PocketPages project directory (default: current working directory) |
| `-h, --host <host>` | `POCKETHOST_HOST` | PocketHost SFTP host (default: `127.0.0.1`) |
| `-p, --port <port>` | `POCKETHOST_SFTP_PORT` | PocketHost SFTP port (default: `2222`) |
| `-u, --user <email>` | `POCKETHOST_USER` / `ADMIN_EMAIL` | Control-panel superuser email or `SFTP_USER` |
| `--password <pass>` | `POCKETHOST_PASS` / `ADMIN_PASSWORD` | Password |
| `-i, --key <path>` | `POCKETHOST_SSH_KEY` | SSH private key path |
| `--http-url <url>` | `POCKETHOST_URL` | Control Panel URL for `--restart` (default: `http://<host>:8080`) |
| `--restart` | — | Restart the target instance via Control Panel API after upload |
| `--clean` | — | Remove remote `pb_hooks`, `pb_public`, `pb_migrations`, and `node_modules` before upload (never touches `pb_data`) |
| `--skip-build` | — | Skip running `npm run build` |
| `--skip-deps` | — | Skip bundling production `node_modules` |
| `--include-env` | — | Include `.env` in the uploaded bundle |
| `--dry-run` | — | Build and stage locally without connecting over SFTP |
