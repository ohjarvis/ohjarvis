# OhJarvis — Docker image
#
# Built from the project folder (the context holds server/ and gallery/):
#   docker build -f docker/Dockerfile -t ohjarvis .
#
# OhJarvis is plain JavaScript, so there is nothing to compile. Two stages
# only keep npm's cache and build leftovers out of the image.
#
# Debian, not Alpine: the Claude Code CLI and the tools it uses while building
# an app (git, curl) are at home on glibc.

# ── Stage 1: dependencies (the Claude Code CLI) ─────────────────────
FROM node:26-slim AS deps
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
    && test -x node_modules/.bin/claude

# ── Stage 2: runtime ────────────────────────────────────────────────
FROM node:26-slim

# git, openssl and tar are what OhJarvis itself needs (history of changes,
# the certificate for voice, archives); curl and ca-certificates are for the
# app builder, which reads documentation and probes devices; tini hands
# signals on and reaps the processes of stopped apps.
RUN apt-get update \
    && apt-get install -y --no-install-recommends git openssl tar curl ca-certificates tini \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app/server
COPY --from=deps /app/server/node_modules ./node_modules
COPY server/package.json server/package-lock.json server/LICENSE server/LICENSE-APPS server/NOTICE server/CHANGELOG.md ./
COPY server/core ./core
COPY server/runtime ./runtime
COPY server/template ./template

# What a new installation starts with: the simulated home and the gallery.
# OhJarvis copies them into the data volume on the first start.
COPY server/seed ./seed
COPY gallery ./seed/gallery

# One volume, /data, for everything that is yours: your apps and their data,
# what Jarvis remembers, the Claude sign-in and the gallery. The image holds
# the program only, so a new image is an upgrade.
COPY docker/entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh \
    && mkdir /data \
    && chown node:node /data \
    && ln -s /data /app/server/data
# No VOLUME line on purpose: it would give a container started without one a
# nameless volume, which nobody finds again. The entrypoint refuses to start
# instead, and says what to mount.

# Dashboard, and HTTPS for the microphone.
EXPOSE 7700 7743

# Run as non-root user (node user is built into the node images).
USER node

HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.JARVIS_PORT || 7700) + '/api/state').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"

ENTRYPOINT ["/usr/bin/tini", "--", "/entrypoint.sh"]
CMD ["node", "core/server.js"]
