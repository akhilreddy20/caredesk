# syntax=docker/dockerfile:1
# Build/install may download dependencies. Runtime document processing uses no AI.
FROM node:22-bookworm-slim AS base
RUN npm install --global pnpm@11.25.0
WORKDIR /app

FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY packages/shared/package.json ./packages/shared/package.json
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM base AS production-dependencies
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY packages/shared/package.json ./packages/shared/package.json
RUN pnpm install --prod --frozen-lockfile

FROM base AS runtime
RUN apt-get update \
    && apt-get install --yes --no-install-recommends \
       ca-certificates tesseract-ocr tesseract-ocr-eng tesseract-ocr-hin fonts-noto-core \
    && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    PORT=3001 \
    TESSERACT_PATH=/usr/bin/tesseract
COPY --from=production-dependencies --chown=node:node /app/ ./
COPY --from=build --chown=node:node /app/apps/api/dist ./apps/api/dist
COPY --from=build --chown=node:node /app/apps/web/dist ./apps/web/dist
COPY --from=build --chown=node:node /app/packages/shared/dist ./packages/shared/dist
# The runtime guard and one-off migration runner share the storage policy.
COPY --from=build --chown=node:node /app/scripts ./scripts
COPY --from=build --chown=node:node /app/supabase/migrations ./supabase/migrations
COPY --from=build --chown=node:node /app/supabase/baselines ./supabase/baselines
COPY --from=build --chown=node:node /app/fixtures/classifier-training.json ./fixtures/classifier-training.json
USER node
EXPOSE 3001
# This independent process calls only the local readiness endpoint. The API
# itself checks its configured PostgreSQL and Redis connections for readiness.
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||'3001')+'/api/health',{signal:AbortSignal.timeout(8000)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
# Run migrations explicitly once before startup; never on each replica/restart.
CMD ["node", "apps/api/dist/main.js"]
