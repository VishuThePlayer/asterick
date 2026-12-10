# Applyer API. Build from the repository root:  docker build -f apps/api/Dockerfile .
# The workspace packages are used as TypeScript source and run with tsx, so there is no compile
# step, and the folder layout is kept (the API finds /app/data and /app/skills from its own path).
FROM node:22-slim
RUN npm install --global pnpm@11.25.0
WORKDIR /app

# Package manifests first, so dependency installation is cached until one of them changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/extension/package.json apps/extension/
COPY apps/worker/package.json apps/worker/
COPY packages/shared/package.json packages/shared/
COPY packages/ai/package.json packages/ai/
COPY packages/adapters/package.json packages/adapters/
COPY packages/ui/package.json packages/ui/
COPY packages/db/package.json packages/db/
COPY packages/engine/package.json packages/engine/
RUN pnpm install --frozen-lockfile --filter "@applyer/api..."

COPY packages/shared packages/shared
COPY packages/ai packages/ai
COPY packages/adapters packages/adapters
COPY apps/api apps/api
COPY skills skills

# 0.0.0.0 inside the container; docker-compose publishes the port on 127.0.0.1 only.
ENV HOST=0.0.0.0 PORT=8787 NODE_ENV=production
EXPOSE 8787
WORKDIR /app/apps/api
HEALTHCHECK --interval=10s --timeout=4s --start-period=20s --retries=6 \
  CMD node -e "fetch('http://127.0.0.1:8787/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node_modules/.bin/tsx", "src/server.ts"]
