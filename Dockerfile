# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS builder
WORKDIR /app

ARG PB_CONTROL_VERSION=0.0.1-alpha.15

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    unzip \
    && rm -rf /var/lib/apt/lists/*

# Download and SHA-256 verify the control-panel PocketOne binary (includes PocketPages v1)
RUN set -eux; \
    dpkgArch="$(dpkg --print-architecture)"; \
    case "$dpkgArch" in \
        amd64) pbArch="amd64" ;; \
        arm64) pbArch="arm64" ;; \
        *) echo "Unsupported architecture: $dpkgArch" >&2; exit 1 ;; \
    esac; \
    zipName="pocketone_${PB_CONTROL_VERSION}_linux_${pbArch}.zip"; \
    baseUrl="https://github.com/pocketonehq/pocketone/releases/download/v${PB_CONTROL_VERSION}"; \
    curl -fsSL "${baseUrl}/checksums.txt" -o /tmp/checksums.txt; \
    curl -fsSL "${baseUrl}/${zipName}" -o "/tmp/${zipName}"; \
    grep " ${zipName}\$" /tmp/checksums.txt | (cd /tmp && sha256sum -c -); \
    unzip -p "/tmp/${zipName}" pocketone > /usr/local/bin/pocketone; \
    chmod 0755 /usr/local/bin/pocketone; \
    rm -f /tmp/checksums.txt "/tmp/${zipName}"

COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

COPY vite.config.mjs tailwind.config.js postcss.config.mjs ./
COPY src ./src
COPY pb_public ./pb_public
RUN npm run build

FROM node:22-alpine AS deps
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

FROM node:22-alpine AS runtime
WORKDIR /app

RUN apk add --no-cache \
    ca-certificates \
    unzip \
    tar \
    tini \
    && ln -sf /sbin/tini /usr/bin/tini \
    && rm -rf /usr/local/lib/node_modules/npm /opt/yarn* /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/yarn /usr/local/bin/yarnpkg

COPY --from=builder /usr/local/bin/pocketone /usr/local/bin/pocketone
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./

COPY supervisor ./supervisor
COPY pb_hooks ./pb_hooks
COPY pb_migrations ./pb_migrations
COPY pb_pages ./pb_pages
COPY --from=builder /app/pb_public ./pb_public

ENV NODE_ENV=production \
    DATA_DIR=/data \
    PORT=8080 \
    CONTROL_PORT=8090 \
    SUPERVISOR_PORT=8091 \
    SFTP_ENABLED=true \
    SFTP_PORT=2222 \
    INSTANCE_PORT_START=18000 \
    INSTANCE_PORT_END=18999 \
    ROUTING_MODE=port \
    AUTO_UPDATE_INTERVAL_HOURS=12 \
    CONTROL_PB_BIN=/usr/local/bin/pocketone

RUN mkdir -p /data
VOLUME ["/data"]

EXPOSE 8080 2222

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["tini", "--"]
CMD ["node", "supervisor/index.js"]
