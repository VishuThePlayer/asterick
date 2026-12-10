# Applyer web app (Next.js). Build from the repository root:  docker build -f apps/web/Dockerfile .
FROM node:22-slim AS build
RUN npm install --global pnpm@11.25.0
WORKDIR /app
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
RUN pnpm install --frozen-lockfile --filter "@applyer/web..."

COPY packages/shared packages/shared
COPY packages/ui packages/ui
COPY apps/web apps/web
# The /v1/* proxy address is fixed when the app is built, so it must be known here.
ARG APPLYER_API=http://api:8787
ENV APPLYER_API=$APPLYER_API NEXT_TELEMETRY_DISABLED=1
RUN cd apps/web && node_modules/.bin/next build

FROM node:22-slim
WORKDIR /app
COPY --from=build /app /app
ARG APPLYER_API=http://api:8787
ENV APPLYER_API=$APPLYER_API NEXT_TELEMETRY_DISABLED=1 NODE_ENV=production
EXPOSE 3100
WORKDIR /app/apps/web
HEALTHCHECK --interval=10s --timeout=4s --start-period=20s --retries=6 \
  CMD node -e "fetch('http://127.0.0.1:3100/landing').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node_modules/.bin/next", "start", "-p", "3100", "-H", "0.0.0.0"]
