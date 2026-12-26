FROM oven/bun:1.5.0-alpine AS base
WORKDIR /app

# The root bun.lock is the only lockfile, so the image ships the versions CI tests.
# A frozen install needs every workspace manifest, even when filtered to one workspace.
FROM base AS manifests
COPY package.json bun.lock ./
COPY app/package.json ./app/
COPY app/web/package.json ./app/web/
COPY mcp-server/package.json ./mcp-server/

FROM manifests AS mcp-build
RUN bun install --frozen-lockfile --filter bio-mcp-unified
COPY tsconfig.base.json ./
COPY mcp-server ./mcp-server
RUN cd mcp-server && bun run build

FROM manifests AS web-build
# next build runs on Node; no other stage needs it.
RUN apk add --no-cache nodejs

ARG NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
ARG NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=$NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL

RUN bun install --frozen-lockfile --filter burp-web
# Mirror the repo layout so app/web/tsconfig.json can extend ../../tsconfig.base.json.
COPY tsconfig.base.json ./
COPY app/shared ./app/shared
COPY app/web ./app/web
RUN cd app/web && bun run build

FROM manifests AS server-build
# Hoisted: the runner copies /app/node_modules, so node-jq must be a real top-level directory.
RUN bun install --frozen-lockfile --filter burp --linker hoisted
COPY app/shared ./app/shared
COPY app/server ./app/server
COPY app/scripts/build-server.ts ./app/scripts/
RUN cd app && bun run build:server

FROM base AS runner

# Self-contained bundle: no node_modules needed.
COPY --from=mcp-build /app/mcp-server/dist ./mcp-server/dist

COPY --from=web-build /app/app/web/out ./public

# The bundle must stay at server/index.js: APP_DIR resolves config.yaml and migrations from it.
COPY --from=server-build /app/app/dist/server ./server
COPY --from=server-build /app/app/server/db/migrations ./server/db/migrations
# Runtime externals (node-jq's jq binary) still resolve from node_modules.
COPY --from=server-build /app/node_modules ./node_modules

COPY app/config.yaml ./

RUN mkdir -p /app/data

ENV PORT=3000
ENV DATABASE_URL=/app/data/app.db
ENV MCP_SERVERS_BASE=/app/mcp-server

ARG GIT_SHA=""
ENV GIT_SHA=$GIT_SHA

EXPOSE 3000

VOLUME ["/app/data"]

CMD ["bun", "server/index.js"]
