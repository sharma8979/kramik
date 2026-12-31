# syntax=docker/dockerfile:1.7
FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/* \
 && npm i -g pnpm@10.34.11
WORKDIR /app

FROM base AS manifests
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/domain/package.json packages/domain/
COPY packages/server/package.json packages/server/
COPY prisma/schema.prisma prisma/

FROM manifests AS server-deps
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --filter '!@kramik/web'

FROM server-deps AS migrate
COPY prisma prisma
USER node
CMD ["node", "node_modules/prisma/build/index.js", "migrate", "deploy"]

FROM server-deps AS server-build
COPY tsconfig.base.json ./
COPY packages packages
RUN pnpm db:generate && pnpm build:packages
COPY apps/api apps/api
COPY apps/worker apps/worker
RUN pnpm --filter @kramik/api --filter @kramik/worker build \
 && mkdir /generated && cp -r node_modules/.pnpm/@prisma+client*/node_modules/.prisma /generated/

# Production dependencies only. The generated Prisma client is copied in, so its install script is not needed.
FROM manifests AS server-runtime
ENV NODE_ENV=production
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --prod --frozen-lockfile --ignore-scripts --filter '@kramik/api...' --filter '@kramik/worker...'
COPY --from=server-build /generated /generated
RUN for d in node_modules/.pnpm/@prisma+client*/node_modules; do cp -r /generated/.prisma "$d/"; done && rm -rf /generated
COPY --from=server-build /app/packages/shared/dist packages/shared/dist
COPY --from=server-build /app/packages/domain/dist packages/domain/dist
COPY --from=server-build /app/packages/server/dist packages/server/dist
USER node

FROM server-runtime AS api
COPY --from=server-build /app/apps/api/dist apps/api/dist
# Uploads live on a volume that the non-root user can write to.
ENV STORAGE_DIR=/data/storage
USER root
RUN mkdir -p /data/storage && chown -R node:node /data
USER node
VOLUME /data/storage
EXPOSE 4100
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=6 CMD ["node", "-e", "fetch('http://127.0.0.1:4100/api/v1/health/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "apps/api/dist/main.js"]

FROM server-runtime AS worker
COPY --from=server-build /app/apps/worker/dist apps/worker/dist
CMD ["node", "apps/worker/dist/main.js"]

FROM manifests AS web-deps
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --ignore-scripts

FROM web-deps AS web-build
ARG API_INTERNAL_URL=http://api:4100
ENV API_INTERNAL_URL=$API_INTERNAL_URL
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
RUN pnpm exec tsc -b packages/shared
COPY apps/web apps/web
RUN pnpm --filter @kramik/web build

FROM node:22-bookworm-slim AS web
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3100 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=web-build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=web-build --chown=node:node /app/apps/web/.next/static apps/web/.next/static
COPY --from=web-build --chown=node:node /app/apps/web/public apps/web/public
USER node
EXPOSE 3100
HEALTHCHECK --interval=10s --timeout=3s --start-period=15s --retries=6 CMD ["node", "-e", "fetch('http://127.0.0.1:3100/').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "apps/web/server.js"]
