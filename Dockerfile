# Production image for apps/server. Build from the repo root:
#   docker build --build-arg GIT_SHA=$(git rev-parse HEAD) -t quizarena-server .

FROM node:24-slim AS base
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo

FROM base AS deps
# Manifests first, so dependency downloads stay cached until the lockfile changes.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN pnpm fetch
COPY packages/shared packages/shared
COPY apps/server apps/server
# --ignore-scripts skips the root `prepare` (husky); esbuild needs no script to work.
RUN pnpm install --offline --frozen-lockfile --ignore-scripts --filter server...

FROM deps AS build
COPY tsconfig.base.json ./
RUN pnpm --filter server build
# Production node_modules only, without files that are never read at runtime: source maps, TypeScript
# files, docs, and argon2 binaries for other systems.
RUN pnpm --filter server deploy --prod --legacy /out && cp -r apps/server/dist /out/dist \
  && find /out/node_modules -type f \( -name '*.map' -o -name '*.ts' -o -name '*.mts' -o -name '*.cts' -o -name '*.md' \) -delete \
  && find /out/node_modules -type d -path '*/argon2/prebuilds/*' ! -name 'linux-*' -prune -exec rm -r {} +

FROM node:24-slim AS runtime
ENV NODE_ENV=production
ARG GIT_SHA=dev
ENV GIT_SHA=$GIT_SHA
WORKDIR /app
COPY --from=build --chown=node:node /out .
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "dist/index.js"]
