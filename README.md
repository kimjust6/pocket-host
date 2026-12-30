# PocketHost

A self-hosted, Dockerized **multi-instance PocketBase manager** built for **Portainer**. Spin up, monitor, upgrade, and back up isolated PocketBase backends from a single web UI powered by **PocketPages + PocketBase**, **Vue 3 + Pinia + Tailwind/DaisyUI**, and a **Node.js Process Supervisor & Reverse Proxy**.

> - Architecture & conversion roadmap: [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md)
> - Agent coding & security guidelines: [AGENTS.md](AGENTS.md)

---

## Features

### Multi-Instance PocketBase Management
- **Subfolder Isolation per Instance:** Every instance runs in its own directory under `<DATA_DIR>/instances/<slug>/` with dedicated `pb_data/`, `pb_hooks/`, `pb_migrations/`, `pb_public/`, and `backups/` folders.
- **Full Lifecycle Controls:** Start, stop, restart, and delete instances from the dashboard, with `autostart` support on container boot and graceful `SIGTERM` forwarding so SQLite WAL journals flush cleanly.
- **Initial Superuser Provisioning:** Optionally create an initial superuser (`superuserEmail` / `superuserPassword`) when spinning up a new instance (supports PocketBase `>=0.23` `superuser upsert` with automatic fallback for older releases).
- **Live Console Log Streaming (SSE):** View real-time `stdout`, `stderr`, and system lifecycle events per instance in the detail drawer (last 500 lines buffered in memory and streamed via Server-Sent Events).
- **Snapshot Backups:** Create on-demand compressed `.tar.gz` backups of any instance's `pb_data/` into `<DATA_DIR>/instances/<slug>/backups/`.
- **Nginx Proxy Manager Integration:** Connect PocketHost to your Nginx Proxy Manager instance (`/proxies`) to create, edit, link, and delete reverse proxy hosts with SSL certificates and WebSocket support.
- **Built-in SFTP Server & Production Push CLI:** Upload existing PocketPages projects directly into `/<slug>/` over SFTP (port `2222`), with [scripts/push.js](scripts/push.js) (`npm run push`) to build production assets, bundle production-only `node_modules`, and restart the target instance.
- **Safe Deletion:** Deleting an instance requires typing its slug to confirm and lets you choose whether to keep or remove its `/data/instances/<slug>` directory on disk.

### PocketBase Version Manager & `"Always Latest"` Mode
- **GitHub Releases Integration:** Browse official `pocketbase/pocketbase` releases (`linux_amd64` / `linux_arm64` auto-detected) from the **Versions** view and pre-download or prune unused binaries.
- **SHA-256 Supply-Chain Verification:** Every downloaded `.zip` archive is verified against the release's official `checksums.txt` SHA-256 digest and checked against zip-slip before extracting `pocketbase` with `0755` permissions into `<DATA_DIR>/versions/<semver>/`.
- **Pinned vs. `Always Latest`:**
  - **Pinned:** Lock an instance to a specific PocketBase version (e.g. `0.39.6`).
  - **`Always Latest`:** Track the newest stable PocketBase release automatically. Instances show an **"Update → vX.Y.Z"** badge when a newer version is available.
- **Zero-Data-Loss Rolling Upgrades:** Trigger **"Upgrade Latest"** from the UI (or automatically on a configurable `AUTO_UPDATE_INTERVAL_HOURS` schedule). Before upgrading, PocketHost stops the instance cleanly, snapshots `pb_data/`, starts the new version, verifies `/api/health`, and rolls back to the previous version if startup fails.

### Routing Modes (Portainer & LAN Friendly)
- **Port Mode (`ROUTING_MODE=port`, default):** Assigns each instance a unique port from `INSTANCE_PORT_START`–`INSTANCE_PORT_END` (e.g. `18000-18020`) bound on `0.0.0.0:<port>`. Works immediately on a LAN or IP address with no DNS setup, and generates direct `/_/` Admin UI links using `PUBLIC_HOST` or the browser hostname.
- **Subdomain Mode (`ROUTING_MODE=subdomain`):** When `BASE_DOMAIN` is set (e.g. `pb.example.com`), the built-in reverse proxy routes `<slug>.<BASE_DOMAIN>` → `127.0.0.1:<instancePort>` (preserving WebSockets and `/api/realtime` SSE) and routes `<BASE_DOMAIN>` / `host.<BASE_DOMAIN>` → the Control Panel UI.

### Security, Auth & Auditing
- **Control-Panel Operator Auth:** Protected by PocketBase `_superusers` authentication (`/login`). On first boot, either pre-seed an admin via `ADMIN_EMAIL` / `ADMIN_PASSWORD` or complete the guarded one-time setup flow in the UI (automatically locked once any superuser exists).
- **Authenticated Internal IPC:** The Node.js supervisor binds its IPC server strictly to `127.0.0.1:8091` and requires an ephemeral per-boot `SUPERVISOR_TOKEN` bearer secret.
- **Path-Traversal Protection:** Instance slugs are validated against `^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$`, reserved slugs (`control`, `api`, `admin`, `versions`, `assets`, `healthz`, etc.) are rejected, and all filesystem paths are verified with `path.resolve(...)` containment checks.
- **Audit Log:** Records operator and automated supervisor actions (`instance.create`, `instance.start/stop/restart`, `instance.update`, `instance.backup`, `instance.delete`, `instance.auto_upgrade`, `version.download/delete`) in the `audit_logs` collection, viewable in `/audit`.
- **Theme Support:** Built with DaisyUI `nord` (light) and `dark` themes, persisted via cookie and `localStorage`.

---

## Architecture & Volume Layout

Inside the container, `tini` launches the **Node.js Supervisor & Reverse Proxy** ([supervisor/index.js](supervisor/index.js)), which manages:
1. **Control Panel (`127.0.0.1:8090`):** PocketBase + PocketPages ([pb_hooks/](pb_hooks/), [pb_migrations/](pb_migrations/)) serving the compiled Vue 3 SPA ([src/](src/) → `pb_public/assets/`).
2. **Supervisor IPC (`127.0.0.1:8091`):** Internal control API for spawning/stopping child processes, downloading/verifying releases, and creating backups.
3. **Reverse Proxy & Healthcheck (`0.0.0.0:8080`):** Routes Control Panel / subdomain traffic, streams SSE logs, and exposes `/healthz` for Docker healthchecks.

All mutable state lives under a single `DATA_DIR` (default `/data` in Docker):

```text
/data/
├── control/
│   └── pb_data/                  # Control-panel SQLite DB (instances, audit_logs, _superusers)
├── versions/
│   └── <semver>/
│       └── pocketbase            # Checksum-verified PocketBase binaries (chmod 0755)
└── instances/
    └── <slug>/
        ├── pb_data/              # Instance SQLite DB & uploaded files
        ├── pb_hooks/             # Instance-specific hooks
        ├── pb_migrations/        # Instance-specific migrations
        ├── pb_public/            # Instance-specific static files
        └── backups/              # Pre-upgrade & manual pb_data tar.gz snapshots
```

---

## Environment Variables

See [.env.example](.env.example) and [docker-compose.yml](docker-compose.yml):

| Variable | Default | Description |
| :--- | :--- | :--- |
| `DATA_DIR` | `/data` (`./data` locally) | Root directory for control DB, cached versions, and instance folders |
| `PORT` | `8080` | External port for the Control Panel UI, `/healthz`, and subdomain proxy |
| `CONTROL_PORT` | `8090` | Internal loopback port for Control-Panel PocketBase |
| `SUPERVISOR_PORT` | `8091` | Internal loopback port for Supervisor IPC |
| `SFTP_ENABLED` | `true` | Enable or disable the embedded SFTP server (`false` to disable) |
| `SFTP_PORT` | `2222` | Port for the embedded SFTP server (jailed to `DATA_DIR/instances/`) |
| `SFTP_USER` / `SFTP_PASS` | `""` | Optional dedicated SFTP credentials (otherwise authenticates against control-panel `_superusers`) |
| `SFTP_ALLOW_PB_DATA` | `false` | Set `true` to allow SFTP writes/deletes inside `pb_data/` (blocked by default for SQLite safety) |
| `INSTANCE_PORT_START` | `18000` | First port allocated to managed PocketBase instances |
| `INSTANCE_PORT_END` | `18999` (`18020` in compose) | Last port allocated to managed PocketBase instances |
| `ROUTING_MODE` | `port` (`subdomain` if `BASE_DOMAIN` set) | `port` for `host:port` access, or `subdomain` for `<slug>.<BASE_DOMAIN>` |
| `BASE_DOMAIN` | `""` | Base domain for subdomain routing (e.g. `pb.example.com`) |
| `PUBLIC_HOST` | `""` | Optional host/IP override used when generating `port`-mode `/_/` links |
| `ADMIN_EMAIL` | `""` | Optional initial control-panel superuser email on boot |
| `ADMIN_PASSWORD` | `""` | Optional initial control-panel superuser password (10+ chars) |
| `DEFAULT_INSTANCE_ADMIN_EMAIL` | `""` | Optional default superuser email provisioned on all new instances |
| `DEFAULT_INSTANCE_ADMIN_PASSWORD` | `""` | Optional default superuser password (10+ chars) provisioned on all new instances |
| `GITHUB_TOKEN` | `""` | Optional GitHub PAT to avoid unauthenticated release API rate limits |
| `AUTO_UPDATE_INTERVAL_HOURS` | `6` | Interval for background `"latest"` instance upgrade checks (`0` disables) |
| `NPM_URL` / `NPM_IDENTITY` / `NPM_SECRET` | `""` | Optional Nginx Proxy Manager URL and admin credentials (also configurable in `/proxies` UI) |
| `NPM_FORWARD_HOST` | `""` | Default forward host/IP prefilled when creating NPM proxy hosts |

---

## Local Development

Prerequisites: **Node.js 22+**, **`pocketbase` binary in `PATH`** (or `CONTROL_PB_BIN`), **`unzip`**, and **`tar`**.

```bash
npm install
cp .env.example .env
npm run dev
```

- **Vite dev server:** `http://localhost:5173` (proxies `/api` and `/_` to the Supervisor).
- **Supervisor / Control UI:** `http://localhost:8080` (override with `PORT=8081 CONTROL_PORT=8092 SUPERVISOR_PORT=8093 npm run dev` if `8080` is already in use).

### Build & Verification Commands

```bash
npm run build   # Compile Vue 3 + Tailwind/DaisyUI assets into pb_public/assets/
npm run check   # Syntax check pb_hooks/ and supervisor/ JS files
npm test        # Run Node unit tests (tests/*.test.js) and Vitest store tests
```

---

## Deploying in Portainer

1. **Build the image** (or push it to your container registry):
   ```bash
   docker build -t pocket-host:latest .
   ```
2. **Create a Stack in Portainer:**
   - Open **Stacks → Add stack** and paste [docker-compose.yml](docker-compose.yml).
   - Mount `/data` to a named volume (`pocket_host_data:/data`) or a host bind mount (e.g. `/srv/pocket-host:/data`) so you can browse instance subfolders directly on the host.
3. **Configure Networking:**
   - **Port mode (LAN / IP):** Keep `ROUTING_MODE=port`, map an instance port range (e.g. `18000-18020:18000-18020`), and optionally set `PUBLIC_HOST` to your server's IP/hostname.
   - **Subdomain mode (Wildcard DNS + Reverse Proxy):** Set `ROUTING_MODE=subdomain` and `BASE_DOMAIN=pb.example.com`, then point `pb.example.com` and `*.pb.example.com` through Traefik, Nginx Proxy Manager, or Caddy to container port `8080`.
   - **Nginx Proxy Manager behind Authelia:** Attach `pocket-host` to NPM's external Docker network (`nginx-proxy-manager_default` in [docker-compose.yml](docker-compose.yml)), set `NPM_URL=http://nginx-proxy-manager-app-1:81` and `NPM_FORWARD_HOST=pocket-host`, and bind NPM's host admin port (`81`) to `127.0.0.1` so NPM's admin/API is not exposed directly without Authelia.
4. **First Sign-In:**
   - If `ADMIN_EMAIL` and `ADMIN_PASSWORD` are set, sign in at `/login`.
   - Otherwise, visit `http://<your-host>:8080/` to create the initial superuser via the one-time setup form.

---

## Pushing a PocketPages Project via SFTP

PocketHost runs an embedded SFTP server on `SFTP_PORT` (default `2222`) jailed to `/data/instances/`. Each instance `<slug>` appears at `/<slug>/`, and writes inside `pb_data/` are blocked by default so live SQLite databases cannot be corrupted by an upload.

You can connect with any SFTP client using your control-panel superuser email/password (or `SFTP_USER`/`SFTP_PASS`, or SSH public keys in `/data/control/authorized_keys`), or use the standalone **`@mletemps/pocket-cli`** npm package (binary: `mlt-cli`) in [packages/cli/](packages/cli/):

```bash
# Install globally from npm (or locally via ./packages/cli):
npm install -g @mletemps/pocket-cli

# Push from any PocketPages project directory:
mlt-cli push \
  --slug my-app \
  --host your-portainer-host \
  --port 2222 \
  --user admin@pockethost.local \
  --password "your-password" \
  --clean \
  --restart
```

Or run one-off without installing globally:

```bash
npx @mletemps/pocket-cli push --slug my-app --host your-portainer-host --user admin@pockethost.local --password "your-password" --clean --restart
```

*(You can also run `npm run push -- --dir /path/to/project ...` directly from this repository. See [packages/cli/README.md](packages/cli/README.md) for all flags and `POCKETHOST_*` environment variables.)*

What `mlt-cli push` ([packages/cli/src/push.js](packages/cli/src/push.js)) does:
1. Runs `npm run build` in the target project (unless `--skip-build` is passed).
2. Stages `pb_hooks/`, `pb_migrations/` (excluding local `*.db*`), `pb_public/`, `package.json`, and `package-lock.json` (plus `.env` when `--include-env` is passed).
3. Installs **production-only** `node_modules` (`npm ci --omit=dev --ignore-scripts`, falling back to copying local `node_modules` if offline) so dev tools like Vite/Vitest are not uploaded (unless `--skip-deps` is passed).
4. Uploads the bundle to `/<slug>/` over SFTP (with `--clean` optionally pruning old `pb_hooks/`, `pb_public/`, `pb_migrations/`, and `node_modules/` without touching `pb_data/` or `backups/`). Use `--dry-run` to build and stage locally without uploading.
5. Optionally restarts the instance via `/api/host/instances/<slug>/restart` when `--restart` is set.

To publish a new version of `@mletemps/pocket-cli` from this repository, set `NPM_AUTH_TOKEN` in `.env` (or log in with `npm login`) and run `npm run publish`.
