# AGENTS.md - Project Best Practices & Guidelines

Guidelines and coding standards for AI agents working on **`pocket-host`** — a self-hosted, Dockerized multi-instance PocketBase manager designed for Portainer, built with **PocketPages + PocketBase** (control plane), **Vue 3 + Tailwind/DaisyUI** (frontend), and a **Node.js Process Supervisor & Reverse Proxy**.

> [!IMPORTANT]
> **Implementation Roadmap:** See [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) for the step-by-step phases to convert the legacy blog codebase into the multi-instance PocketHost platform.

---

## 1. Architecture & Responsibility Boundaries

- **Control Plane (`pb_hooks/` & `pb_migrations/`):**
  - Keep EJS views clean: delegate data processing, validation, and view-model assembly to helpers under `pb_hooks/pages/utils/` (e.g. `pocket.js`, `instances.js`, `supervisorClient.js`).
  - Use `<script server>` in EJS pages to inject initial theme, config, and Vite asset tags (`pb_public/assets/manifest.json`) before mounting the Vue SPA.
  - Use PocketBase `$app` methods (`$app.findRecordsByFilter`, `$app.findFirstRecordByFilter`, `$app.save`) for control-plane persistence (`instances`, `pb_versions`).
- **Process Supervision (`supervisor/`):**
  - Never spawn or hold long-lived background `pocketbase` daemons directly inside `pb_hooks/` (PocketBase's Goja JSVM `$os.cmd` is synchronous).
  - Run child `pocketbase serve` processes via the Node.js supervisor, bind internal IPC strictly to `127.0.0.1`, and require a per-boot `SUPERVISOR_TOKEN` bearer secret on all IPC calls.
- **Persistent Data Layout (`DATA_DIR`, default `/data`):**
  - Keep all mutable runtime data under `DATA_DIR` (`control/pb_data/`, `versions/<semver>/pocketbase`, `instances/<slug>/`) so Portainer requires a single persistent volume mount.

---

## 2. Security & Reliability Rules

- **Authentication:** Every instance management, log-streaming, and version-management endpoint MUST verify an authenticated control-plane operator session (`@request.auth.id != ""` or explicit token verification in `pb_hooks/`).
- **Path-Traversal Prevention:** Validate every instance slug with `^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$`, reject reserved slugs (`control`, `api`, `admin`, `versions`, `assets`, `healthz`), and verify `path.resolve(INSTANCES_DIR, slug).startsWith(INSTANCES_DIR + path.sep)` before any filesystem operation.
- **Supply-Chain Integrity:** Always verify downloaded PocketBase release `.zip` files against the official `checksums.txt` SHA-256 digest before extracting and marking executable (`0755`).
- **Graceful Shutdown & Safe Upgrades:** Forward `SIGTERM`/`SIGINT` to all running child PocketBase processes so SQLite WAL journals flush cleanly. Before upgrading a `"latest"` instance, stop the process cleanly, snapshot `pb_data/`, swap versions, and verify startup health.

---

## 3. Frontend & Styling (`src/` & `pb_public/`)

- **Vue 3 + Pinia + Vite:** Build new UI features in `src/` (`views/`, `components/`, `stores/`, `services/`) compiled by `vite.config.mjs` into `pb_public/assets/`.
- **Tailwind & DaisyUI:** Use DaisyUI component classes (`btn`, `card`, `badge`, `modal`, `drawer`, `table`, `join`) and Tailwind utilities.
- **Theme Compatibility:** Ensure all views and components work cleanly in both `nord` and `dark` themes.

---

## 4. Verification Before Completion

- **Backend Syntax Check:** Run `npm run check` (`node -c` across `pb_hooks/` and supervisor JS files).
- **Build & Tests:** Run `npm run build` and `npm test` (`node --test tests/*.test.js && vitest run`) after code changes and report exact results.
- **Docker Hygiene:** Never bake `.env`, `node_modules`, or local `pb_data/` into Docker images (enforce via `.dockerignore`).
