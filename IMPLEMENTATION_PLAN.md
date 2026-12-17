# PocketHost — Implementation Plan (Docker & Portainer Multi-Instance PocketBase Manager)

This document defines the phased implementation plan for converting this repository (`pocket-host`, currently a PocketBase + PocketPages + Vue 3 blog codebase) into a self-hosted, Dockerized **multi-instance PocketBase manager** designed to run in **Portainer**.

Future agents should follow these phases sequentially, verifying each phase's acceptance criteria before moving to the next.

---

## 1. Target Architecture & Best Practices

### Why Two Local Processes Inside One Container
PocketPages (`pb_hooks/`) executes inside PocketBase's embedded Goja JavaScript VM, where `$os.cmd(...)` runs synchronously and cannot hold open child-process handles, stream non-blocking logs, or proxy SSE/WebSockets. Combining **Vue.js + PocketPages** cleanly therefore uses two cooperating local processes inside a single Docker container:

1. **Control Panel (`127.0.0.1:8090`) — PocketBase + PocketPages + Vue 3 SPA**
   - Serves the initial SSR shell via PocketPages (`pb_hooks/pages/`) and the compiled Vue 3 + Pinia + Tailwind/DaisyUI frontend (`src/` → `pb_public/assets/`).
   - Handles operator authentication (PocketBase `_superusers` / `users` auth) and persists instance metadata, version preferences, and audit events in SQLite collections (`instances`, `pb_versions`, `audit_logs`).
   - Exposes authenticated control API routes in `pb_hooks/pages/api/` (or `pb_hooks/main.pb.js`) that validate the operator session before calling the local Supervisor API.
2. **Process Supervisor & Reverse Proxy (`PORT`, e.g., `8080`, plus internal loopback IPC `127.0.0.1:8091`)**
   - Runs as the container entrypoint (with `tini` or direct `SIGTERM`/`SIGINT` signal forwarding).
   - Spawns and monitors each managed PocketBase child process (`pocketbase serve --dir=... --http=127.0.0.1:<port>`).
   - Captures per-instance stdout/stderr into bounded ring buffers and exposes log streaming (SSE) to the UI.
   - Downloads, SHA-256 verifies, and caches PocketBase binaries.
   - Reverse-proxies requests to either the Control Panel UI or the target PocketBase instance (preserving WebSockets and `/api/realtime` SSE).

### Persistent Volume Layout (`/data`)
All mutable runtime state MUST live under a single configurable root (`DATA_DIR`, default `/data`) so Portainer only requires one volume or host bind mount:

```text
/data/
├── control/
│   └── pb_data/                  # Control-panel PocketBase DB (isolated from user instances)
├── versions/
│   └── <semver>/
│       └── pocketbase            # Cached, checksum-verified PocketBase binary (chmod 0755)
└── instances/
    └── <slug>/
        ├── pb_data/              # Instance SQLite DB & storage
        ├── pb_hooks/             # Optional instance-specific hooks
        ├── pb_migrations/        # Optional instance-specific migrations
        ├── pb_public/            # Optional instance-specific static files
        └── backups/              # Pre-upgrade / manual snapshots
```

### Control-Panel Auth & State Synchronization
- **Operator Auth (`_superusers`):** The Control Panel authenticates operators against PocketBase's built-in `_superusers` collection (`/api/collections/_superusers/auth-with-password`), and every management route checks `e.hasSuperuserAuth()`.
- **First-Boot Bootstrap:** On startup, if `ADMIN_EMAIL` and `ADMIN_PASSWORD` are set, the Supervisor runs `pocketbase superuser upsert` against `/data/control/pb_data` before starting the Control Panel. If unset and no superuser exists yet, the UI exposes a guarded first-time setup flow (enabled only while `_superusers` count is `0`).
- **Single Source of Truth:** Control-panel SQLite (`instances` collection) stores desired configuration (`name`, `slug`, `port`, `versionMode`, `pinnedVersion`, `autostart`). The Supervisor holds live process state in memory (`status`, `pid`, `startedAt`, `resolvedVersion`, `lastError`, `logs`). On boot, after Control Panel passes `/api/health`, the Supervisor fetches `GET /api/host/internal/bootstrap` (protected by `X-Supervisor-Token`) to auto-start enabled instances.

### Mandatory Security & Reliability Guardrails
- **Auth on all control endpoints:** Never expose instance creation, start/stop, deletion, logs, or version upgrades without verifying an authenticated operator session (`e.hasSuperuserAuth()`).
- **Authenticated internal IPC:** Protect the Supervisor HTTP/socket interface (`127.0.0.1:8091`) and Control-Panel internal bootstrap endpoint with an ephemeral per-boot bearer token (`SUPERVISOR_TOKEN` passed via environment variable to both processes) and bind strictly to `127.0.0.1`.
- **Path-traversal & zip-slip prevention:** Validate every instance slug against `^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$`, reject reserved names (`control`, `api`, `admin`, `versions`, `assets`, `healthz`), assert `path.resolve(INSTANCES_DIR, slug).startsWith(INSTANCES_DIR + path.sep)` before any filesystem operation, and extract only the verified `pocketbase` binary entry from release archives.
- **Binary supply-chain verification:** Verify downloaded PocketBase release `.zip` archives against the official GitHub release `checksums.txt` SHA-256 digest before extracting and marking executable.
- **Graceful shutdown & SQLite safety:** Forward `SIGTERM`/`SIGINT` to all running PocketBase child processes and wait for clean exit before the container terminates so SQLite WAL journals flush cleanly.
- **Upgrade safety:** Before upgrading a `"latest"` instance, stop the process, snapshot `pb_data/`, update the binary symlink/reference, start the new version, and roll back if the healthcheck fails.

---

## 2. Step-by-Step Implementation Phases

### Phase 1: Clean Up Legacy Blog Code & Establish Base Config
- [x] **Archive or remove blog-specific code** while preserving the PocketPages + Vue 3 + Vite + Tailwind/DaisyUI scaffolding:
  - Remove blog/climbing/Zendesk/Discord modules (`pb_hooks/pages/utils/blog.js`, `climbing` routes, `zendesk.js`, `discord.js`, `collection.js`, blog EJS views under `pb_hooks/pages/(navbarLayout)/`, `pb_migrations/` blog migrations, and `src/views/Blog*.vue`, `src/components/blog/*`, `src/services/blogService.js`).
  - Remove personal `pb_data/` data and `phio` SFTP deploy scripts (`push`, `push2` in `package.json`, `scripts/patch-phio.mjs`) unless intentionally retained for reference.
- [x] **Keep and adapt core scaffolding:**
  - Keep `vite.config.mjs`, `tailwind.config.js` (Nord/Dark DaisyUI themes), `src/main.js`, `src/App.vue`, `src/router/index.js`, `src/stores/theme.js`, `src/services/httpClient.js`, and `pb_hooks/pages/+config.js` / `+middleware.js`.
  - Add `.dockerignore` excluding `.git`, `node_modules`, `.env`, `pb_data`, `tests`, and local artifacts.
  - Update `package.json` (`name: "pocket-host"`, `start` running `node supervisor/index.js`, `dev` running Vite + Supervisor, `check` checking `pb_hooks/` and `supervisor/`).
  - Update `.env.example` with manager variables (`DATA_DIR`, `PORT`, `CONTROL_PORT`, `SUPERVISOR_PORT`, `INSTANCE_PORT_START`, `BASE_DOMAIN`, `ROUTING_MODE`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `GITHUB_TOKEN`, `AUTO_UPDATE_INTERVAL_HOURS`).

**Acceptance criteria:** `npm run build`, `npm run check`, and unit tests pass on the clean baseline skeleton.

---

### Phase 2: Control-Panel Schema & PocketPages API (`pb_migrations/` & `pb_hooks/`)
- [x] **Create PocketBase migrations in `pb_migrations/`:**
  - `instances` collection:
    - `name` (text, required)
    - `slug` (text, unique, required, pattern `^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$`)
    - `port` (number, unique, required)
    - `versionMode` (select: `pinned` | `latest`, required)
    - `pinnedVersion` (text — semver string when `pinned`, or last resolved version when `latest`)
    - `autostart` (bool, default `true`)
    - `status` (select: `stopped` | `starting` | `running` | `error`)
    - `lastError` (text)
    - `lastStartedAt`, `lastUpgradedAt` (date)
  - `pb_versions` collection (optional cache of available/downloaded releases):
    - `version` (text, unique), `isLatest` (bool), `isDownloaded` (bool), `sha256` (text), `publishedAt` (date), `releaseNotesUrl` (url).
  - Lock down collection API rules to authenticated operators (`@request.auth.id != ""`).
- [x] **Build PocketPages server helpers in `pb_hooks/pages/utils/`:**
  - `supervisorClient.js`: HTTP client calling `http://127.0.0.1:${SUPERVISOR_PORT}` with `Authorization: Bearer ${SUPERVISOR_TOKEN}`.
  - `instances.js`: Slug validation, reserved-word check, unique port allocation, and view-model formatting.
- [x] **Build PocketPages endpoints (`pb_hooks/pages/api/` or `pb_hooks/main.pb.js`):**
  - `GET /api/host/instances` — List instances merged with live runtime status (PID, uptime, memory, running version) from the Supervisor.
  - `POST /api/host/instances` — Validate slug, create subfolder scaffold, persist DB record, optionally create initial superuser, and start if requested.
  - `POST /api/host/instances/:slug/start` | `stop` | `restart` — Lifecycle controls.
  - `PATCH /api/host/instances/:slug` — Switch between `pinned` version and `latest`, toggle `autostart`.
  - `DELETE /api/host/instances/:slug` — Stop process, optionally remove `/data/instances/<slug>`, delete DB record.
  - `GET /api/host/versions` & `POST /api/host/versions/refresh` — List/refresh GitHub releases and cached binaries.
  - `POST /api/host/versions/upgrade-latest` — Trigger rolling upgrade for all `versionMode = "latest"` instances.
  - `GET /api/host/instances/:slug/logs` — Proxy or redirect to authenticated SSE log stream.

**Acceptance criteria:** All management API endpoints reject unauthenticated requests with `401` and pass syntax checks (`node -c`).

---

### Phase 3: Supervisor Daemon, Version Manager & Reverse Proxy (`supervisor/`)
Create a Node.js module (e.g., `supervisor/`) using native `node:child_process`, `node:fs`, `node:crypto`, and `node:http` (or lightweight dependencies like `http-proxy` / embedded Caddy):

- [x] **Version Manager (`supervisor/versions.js`):**
  - Detect platform (`linux` + `process.arch === 'arm64' ? 'arm64' : 'amd64'`).
  - Fetch releases from `https://api.github.com/repos/pocketbase/pocketbase/releases` (using `GITHUB_TOKEN` if set, caching responses for e.g. 15 minutes).
  - Download `pocketbase_<ver>_linux_<arch>.zip` + `checksums.txt`, verify SHA-256 hash, extract safely to a temp directory, then atomically rename to `/data/versions/<ver>/pocketbase` with `0755` permissions.
  - Expose `resolveLatestVersion()` (filtering out prereleases/drafts) and `ensureVersionInstalled(version)`.
- [x] **Process Supervisor (`supervisor/processManager.js`):**
  - Spawn `pocketbase serve` with per-instance subfolder flags:
    - `--dir=/data/instances/<slug>/pb_data`
    - `--hooksDir=/data/instances/<slug>/pb_hooks`
    - `--migrationsDir=/data/instances/<slug>/pb_migrations`
    - `--publicDir=/data/instances/<slug>/pb_public`
    - `--http=127.0.0.1:<port>` (or `0.0.0.0:<port>` if port-per-instance mode is enabled)
  - Support initial superuser creation on new instances (`pocketbase superuser upsert <email> <password> --dir=...` for PocketBase `>=0.23`, falling back to `admin upsert`/`admin create` for older releases).
  - Capture stdout/stderr into an in-memory circular buffer (e.g., last 500 lines per instance) and emit live log events for SSE subscribers.
  - Handle process crash detection (exponential backoff or status = `error` with exit code) and graceful `SIGTERM` shutdown of all children.
  - Reconcile/auto-start instances marked `autostart: true` on boot, and optionally run a periodic check for `latest` updates (`AUTO_UPDATE_INTERVAL_HOURS`).
- [x] **Reverse Proxy (`supervisor/proxy.js`):**
  - **Primary — Subdomain routing:** When `BASE_DOMAIN` is configured (e.g., `pb.example.com`), route `<slug>.<BASE_DOMAIN>` → `http://127.0.0.1:<instancePort>` and `<BASE_DOMAIN>` (or `host.<BASE_DOMAIN>`) → Control Panel (`http://127.0.0.1:8090`). Subdomain routing ensures PocketBase's `/_/` Admin UI and `/api/realtime` SSE work at `/` without path-rewriting issues.
  - **Fallback — Port-per-instance routing:** When no wildcard DNS is available (LAN / local Portainer), allow binding/exposing a port range (e.g., `18000-18050`) directly to each instance.
  - Support WebSocket upgrades and unbuffered SSE streaming (`X-Accel-Buffering: no`).
  - Expose unauthenticated `/healthz` returning `200 OK` only when the Supervisor and Control Panel are responsive.

**Acceptance criteria:** Creating, starting, stopping, logging, and upgrading two concurrent PocketBase instances on different versions works end-to-end in local dev.

---

### Phase 4: Vue.js + PocketPages Manager UI (`src/` & `pb_hooks/pages/`)
Reuse the existing Vite + Vue 3 + Pinia + Vue Router + Tailwind/DaisyUI pipeline (`vite.config.mjs` → `pb_public/assets`):

- [x] **PocketPages Shell (`pb_hooks/pages/`):**
  - SSR layout injects theme (`nord` / `dark`), `appConfig` (`baseDomain`, `routingMode`, `authRequired`), and Vite asset tags from `pb_public/assets/manifest.json`.
  - Keep non-blocking SSR shell fast; delegate interactive state management to Vue + Pinia stores.
- [x] **Vue Views & Stores (`src/`):**
  - **Login View:** Authenticates against PocketBase control-panel auth (`/api/collections/.../auth-with-password`).
  - **Dashboard / Instances View:**
    - Summary stats (total instances, running count, latest PB release available, disk usage).
    - Instance cards/table: name, subfolder path (`/data/instances/<slug>`), status badge (`running` / `stopped` / `error`), version badge (`0.39.6` or `latest → 0.39.6` with "Update Available" indicator), direct link to `/_/` Admin UI, and **Start / Stop / Restart / Logs / Settings / Delete** controls.
  - **Create Instance Modal/Drawer:**
    - Instance name + auto-generated validated slug.
    - Version selector: `Always Latest (Auto)` or specific cached/GitHub release.
    - Optional initial superuser email/password + `autostart` checkbox.
  - **Instance Detail / Logs Drawer:**
    - Live streaming console logs (SSE), version switcher (`pinned` ↔ `latest`), backup trigger, and delete confirmation (requiring typing the slug to confirm permanent folder deletion).
  - **Versions View:**
    - List cached versions, disk size, download new versions, prune unused binaries, and one-click "Upgrade all `latest` instances".

**Acceptance criteria:** `npm run build` compiles cleanly, UI works in both `nord` and `dark` DaisyUI themes, and `vitest run` covers store/component logic.

---

### Phase 5: Dockerize & Deploy to Portainer
- [x] **Create `Dockerfile` (multi-stage):**
  - **Stage 1 (Builder):** `node:22-bookworm-slim` → `npm ci` → `npm run build` (compiles Vue SPA into `pb_public/assets/`).
  - **Stage 2 (Runtime):** `node:22-bookworm-slim` (glibc-based so prebuilt PocketBase binaries work reliably across versions; install `ca-certificates`, `unzip`, `tini`).
  - Copy compiled assets, `pb_hooks/`, `pb_migrations/`, `supervisor/`, and `package.json` (`npm ci --omit=dev`).
  - Download or bundle the control-panel `pocketbase` binary at build time (checksum-verified) to `/usr/local/bin/pocketbase-control`.
  - Expose `8080` (and optional instance port range), declare `VOLUME ["/data"]`, add `HEALTHCHECK` against `/healthz`, and use `ENTRYPOINT ["/usr/bin/tini", "--"]` with `CMD ["node", "supervisor/index.js"]`.
- [x] **Create `docker-compose.yml` (Portainer Stack template):**
  - Configure service `pocket-host` with `restart: unless-stopped`, volume mount (`pocket_host_data:/data` or host bind mount for direct subfolder inspection), environment variables (`DATA_DIR=/data`, `PORT=8080`, `BASE_DOMAIN`, `GITHUB_TOKEN`, `ROUTING_MODE=subdomain|port`), and port mappings.
- [x] **Document Portainer setup in `README.md`:**
  - Include steps for deploying via Portainer **Stacks**, configuring wildcard DNS / reverse proxy (Traefik/NPM/Caddy) for subdomain mode or port ranges for LAN mode, and backing up `/data`.

**Acceptance criteria:** `docker build` succeeds, container passes `HEALTHCHECK` in Docker/Portainer, data persists across container recreation, and `SIGTERM` cleanly stops all managed PocketBase instances.
