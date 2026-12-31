# syntax=docker/dockerfile:1
#
# 獎學金平台 web（Next.js standalone）。在 repo 根目錄建置：
#   docker build -f apps/web/Dockerfile -t ncue-scholarship-web .
#
# 映像不含任何伺服器端密鑰：NEXT_PUBLIC_* 本來就會送到瀏覽器（建置時寫入），
# 其餘設定一律在執行時由 env_file 提供（由 deploy/make-app-env.py 產生）。

ARG NODE_VERSION=24

# ── 相依：只裝 web 與 core 兩個 workspace（不裝 Expo / React Native）──
FROM node:${NODE_VERSION}-bookworm-slim AS deps
WORKDIR /repo
COPY package.json package-lock.json .npmrc ./
COPY apps/web/package.json apps/web/
COPY apps/mobile/package.json apps/mobile/
COPY packages/core/package.json packages/core/
# --include-workspace-root：@tailwindcss/typography 被提升到根目錄，靠根目錄的 tailwindcss 解析 tailwindcss/plugin
# --ignore-scripts：根目錄的 prepare 需要 core 原始碼，改在 build 階段明確建置
RUN --mount=type=cache,target=/root/.npm \
    npm ci -w @ncue/web -w @ncue/core --include-workspace-root --ignore-scripts --no-audit --no-fund

# ── 建置 ──
FROM deps AS build
COPY packages/core packages/core
COPY apps/web apps/web

ARG NEXT_PUBLIC_SUPABASE_URL
ARG NEXT_PUBLIC_SUPABASE_ANON_KEY
ARG NEXT_PUBLIC_APP_URL
ARG NEXT_PUBLIC_SITE_URL
ARG NEXT_PUBLIC_GOOGLE_CLIENT_ID
ARG NEXT_PUBLIC_TINYMCE_API_KEY
ARG NEXT_PUBLIC_FIREBASE_API_KEY
ARG NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN
ARG NEXT_PUBLIC_FIREBASE_PROJECT_ID
ARG NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET
ARG NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID
ARG NEXT_PUBLIC_FIREBASE_APP_ID
ARG NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID
ARG NEXT_PUBLIC_FIREBASE_VAPID_KEY

ENV NEXT_TELEMETRY_DISABLED=1 \
    NEXT_OUTPUT_STANDALONE=1

# 伺服器端變數用佔位值：模組載入時會檢查，但建置過程不會連線
# （firebase-admin 載入時就會解析私鑰格式，因此每次建置產生一把用完即丟的金鑰）
RUN export SUPABASE_URL=http://127.0.0.1:54321 \
           SUPABASE_SERVICE_ROLE_KEY=build-placeholder \
           FIREBASE_PROJECT_ID=build-placeholder \
           FIREBASE_CLIENT_EMAIL=build@build-placeholder.iam.gserviceaccount.com \
    && export FIREBASE_PRIVATE_KEY="$(node -e "process.stdout.write(require('crypto').generateKeyPairSync('rsa',{modulusLength:2048}).privateKey.export({type:'pkcs8',format:'pem'}))")" \
    && npm run build -w @ncue/core \
    && npm run build -w @ncue/web

# ── 執行 ──
FROM node:${NODE_VERSION}-bookworm-slim AS runner
ARG APP_VERSION=dev
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    APP_VERSION=${APP_VERSION}

# 與主機上的部署帳號同 UID（1001），掛載進來的上傳目錄才能直接讀寫
RUN groupadd --gid 1001 app && useradd --uid 1001 --gid app --no-create-home --shell /usr/sbin/nologin app

WORKDIR /app
COPY --from=build --chown=app:app /repo/apps/web/.next/standalone ./
COPY --from=build --chown=app:app /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=app:app /repo/apps/web/public ./apps/web/public

USER app
# process.cwd() 必須是 apps/web：附件路徑以 cwd/public/storage 計算
WORKDIR /app/apps/web
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
