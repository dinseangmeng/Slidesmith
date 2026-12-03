FROM oven/bun:1.3 AS web
WORKDIR /app/web
COPY web/package.json web/bun.lock* ./
RUN bun install --frozen-lockfile || bun install
COPY web ./
COPY src /app/src
RUN bunx vite build

FROM oven/bun:1.3
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    WEB_DIST=/app/web/dist \
    DATA_DIR=/data
RUN apt-get update \
 && apt-get install -y --no-install-recommends poppler-utils libreoffice-impress libreoffice-java-common fontconfig ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json bun.lock* ./
RUN bun install --frozen-lockfile --production || bun install --production
RUN bunx playwright install --with-deps chromium && rm -rf /var/lib/apt/lists/*
COPY src ./src
COPY scripts ./scripts
COPY tsconfig.json ./
COPY web/public ./web/public
COPY --from=web /app/web/dist ./web/dist
VOLUME ["/data"]
EXPOSE 3030
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD curl -fsS http://localhost:3030/api/health || exit 1
CMD ["bun", "src/server.ts"]
