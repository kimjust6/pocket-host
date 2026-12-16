# PocketHost

A self-hosted, Dockerized **multi-instance PocketBase manager** built for **Portainer** using **PocketPages + PocketBase** (control plane), **Vue 3 + Tailwind/DaisyUI** (frontend), and a **Node.js Process Supervisor & Reverse Proxy**.

> - Step-by-step architecture & conversion roadmap: [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md)
> - Agent coding & security guidelines: [AGENTS.md](AGENTS.md)

---

## Features

- **Isolated Subfolder per Instance:** Every PocketBase instance runs out of `<DATA_DIR>/instances/<slug>/` (`pb_data`, `pb_hooks`, `pb_migrations`, `pb_public`, `backups`).
- **Flexible Version Management:** Pin instances to any specific PocketBase release or set them to **`Always Latest`** with SHA-256 `checksums.txt` verification, pre-upgrade `pb_data` backups, and automatic rollback if healthchecks fail.
- **Control Plane UI (Vue 3 + PocketPages):** Operator authentication (`_superusers`), one-time initial setup, live SSE console log streaming, start/stop/restart lifecycle controls, snapshot backups, and audit logging.
- **Portainer-Ready Single Volume:** All persistent state lives under `/data` (`control/`, `versions/`, `instances/`).

---

## Local Development

Prerequisites: **Node.js 22+**, **`pocketbase` binary in `PATH`**, **`unzip`**, and **`tar`**.

```bash
npm install
cp .env.example .env
npm run dev
```

- Vite dev server runs on `http://localhost:5173` (proxying `/api` and `/_` to the supervisor).
- Supervisor + Reverse Proxy runs on `http://localhost:8080` (Control Plane on `127.0.0.1:8090`, IPC on `127.0.0.1:8091`).

### Build & Verification

```bash
npm run build   # Compile Vue 3 + Tailwind/DaisyUI assets into pb_public/assets/
npm run check   # Syntax check pb_hooks/ and supervisor/ JS files
npm test        # Run Node unit tests and Vitest frontend tests
```

---

## Deploying in Portainer

1. Build (or push) the image from `Dockerfile`:
   ```bash
   docker build -t pocket-host:latest .
   ```
2. In Portainer, go to **Stacks → Add stack** and paste [docker-compose.yml](docker-compose.yml).
3. Choose your routing mode:
   - **Port mode (`ROUTING_MODE=port`, default):** Works immediately on a LAN or IP address. Expose an instance port range (e.g., `18000-18020:18000-18020`) and optionally set `PUBLIC_HOST` to your server's IP or hostname.
   - **Subdomain mode (`ROUTING_MODE=subdomain`):** Set `BASE_DOMAIN=pb.example.com` and point `*.pb.example.com` at your Portainer host/reverse proxy (Traefik, Nginx Proxy Manager, or Caddy) forwarding to container port `8080`. Each instance `<slug>` is served cleanly at `https://<slug>.pb.example.com/_/`.
4. Mount `/data` to a named volume or host bind mount (e.g., `/srv/pocket-host:/data`) to inspect instance subfolders directly on the host.
