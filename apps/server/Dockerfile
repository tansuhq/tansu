# Tansu's image (ADR 0016, ADR 0022): one volume at /data, the unprivileged
# `node` user (uid 1000), npm kept for runtime plugin installs, the supervisor
# as entry point. Dependabot updates the tag and digest together, patch only.
# Docker Hub's official image, pulled through Google's mirror: the same
# digest, without Docker Hub's anonymous pull limits and token outages.
# Build from the repository root: docker build -f apps/server/Dockerfile .

# ---- build: install with dev dependencies, build every workspace ----------
FROM mirror.gcr.io/library/node:26.15.1-alpine3.25@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS build
WORKDIR /app
COPY . .
# The committed lockfile pins every integrity hash; no dependency runs a
# lifecycle script (ADR 0022). Then drop dev dependencies for the runtime, and
# the greeting plugins, which exist for the tests and the plugin docs.
RUN npm ci --ignore-scripts --no-audit --no-fund \
 && npm run build \
 && npm prune --omit=dev --ignore-scripts --no-audit --no-fund \
 && find packages plugins -mindepth 2 -maxdepth 2 \( -name src -o -name test -o -name 'tsconfig*.json' \) -exec rm -rf {} + \
 && find packages plugins -name '*.tsbuildinfo' -delete \
 && rm -rf plugins/greeting-* node_modules/@tansuhq/plugin-greeting-*

# ---- runtime ---------------------------------------------------------------
FROM mirror.gcr.io/library/node:26.15.1-alpine3.25@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33
ENV NODE_ENV=production \
    TANSU_DATA_DIR=/data
WORKDIR /app
# The application stays owned by root and read-only to the server; only
# /data belongs to `node`.
# verified.json is optional: the [n] glob lets the copy succeed without it.
COPY --from=build /app/package.json /app/package-lock.json /app/verified.jso[n] ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/server/package.json ./apps/server/
COPY --from=build /app/apps/server/dist ./apps/server/dist
COPY --from=build /app/apps/web/package.json ./apps/web/
COPY --from=build /app/apps/web/dist ./apps/web/dist
COPY --from=build /app/packages ./packages
# The ten standard plugins (ADR 0013).
COPY --from=build /app/plugins ./plugins
RUN mkdir -p /data \
 && chown node:node /data
USER node
VOLUME /data
EXPOSE 7070
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.TANSU_PORT || 7070}/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "apps/server/dist/src/supervise.js"]
