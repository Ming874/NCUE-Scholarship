# 部署（CI/CD）

## 架構

```
開發者 push / 合併 PR 到 main
  └─ GitHub Actions（.github/workflows/ci.yml）
       verify-web ─┬─ publish-image ── 建置映像 → ghcr.io/ming874/ncue-scholarship-web:{main, sha-xxxxxxx}
       secrets ────┘
       verify-mobile（只檢查，不影響部署）

VM 10.21.44.243（只有對外連線，GitHub 不需要連進來）
  cron 每分鐘 → ncue-deploy.sh
       發現 :main 的 digest 變了 → docker compose up --wait → 健康檢查
       ├─ 通過：上線，Discord 通知
       └─ 失敗：自動回滾到前一版，Discord 通知，該版本不再重試

流量：Cloudflare → 10.21.44.251 主 nginx → 本機 nginx :443 → 127.0.0.1:3000（容器 ncue-scholarship-web）
容器經 docker 網路 supabase_default 直連 Kong（http://kong:8000）
```

**為什麼不用 self-hosted runner：** repo 是公開的，任何人都能發 PR。只要在 PR 裡改 workflow 寫上 `runs-on: self-hosted`，就能在這台 VM 上執行任意程式，GitHub 官方也不建議公開 repo 使用 self-hosted runner。改用「VM 自己拉映像」的方式，VM 不必開放入站連線，也不需要保存 GitHub 憑證。

**為什麼是容器：** 原本在正式目錄 `npm ci && next build`，建置期間會吃 VM 的 CPU，失敗時也可能留下半成品。改成映像後：

- 建置移到 GitHub 上完成，VM 只負責拉映像、啟動。
- 每一版都能用 digest 精確回滾。
- 之後的第二個對外服務也能用同一套方式部署。

## 一次性設定

### GitHub（repo Settings）

1. **Secrets and variables → Actions → Variables**：新增下列變數。值從現行的 `.env.local` 複製即可，這些本來就是公開給瀏覽器的值，不是密鑰：

   ```
   NEXT_PUBLIC_SUPABASE_URL           NEXT_PUBLIC_SUPABASE_ANON_KEY       NEXT_PUBLIC_APP_URL
   NEXT_PUBLIC_GOOGLE_CLIENT_ID       NEXT_PUBLIC_FIREBASE_API_KEY        NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN
   NEXT_PUBLIC_FIREBASE_PROJECT_ID    NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID
   NEXT_PUBLIC_FIREBASE_APP_ID        NEXT_PUBLIC_FIREBASE_VAPID_KEY
   （選填）NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID  NEXT_PUBLIC_SITE_URL  NEXT_PUBLIC_TINYMCE_API_KEY
   ```

   缺任何一個必填變數，`publish-image` 都會直接失敗並列出缺少哪些。

2. **第一次發佈成功後**，到 GitHub 個人頁 → Packages → `ncue-scholarship-web` → Package settings → Change visibility → **Public**，VM 就能免登入拉取。

   若想維持 Private：在 VM 上執行 `docker login ghcr.io`，使用只有 `read:packages` 權限的 fine-grained token。

3. **Code security → Code scanning → CodeQL → Default setup**：點一下就啟用，不需要 workflow 檔。

4. **SonarQube Cloud**（公開 repo 免費）：用 GitHub 登入 sonarcloud.io → Import `Ming874/NCUE-Scholarship` → 選 **Automatic Analysis**。掃描範圍設定在根目錄的 `.sonarcloud.properties`。
   - 不建議在這台 VM 自架 SonarQube：Community Build 要 2–4 GB RAM 和 Elasticsearch，而且沒有 PR 分析，這台 VM 之後還要跑第二個服務。

### VM（只需做一次）

```bash
APP=/srv/apps/ncue-scholarship      # /srv 建立前可先用 ~/apps/ncue-scholarship
mkdir -p "$APP"
cp deploy/compose.yml deploy/ncue-deploy.sh "$APP/"
cp deploy/deploy.conf.example "$APP/deploy.conf" && chmod 600 "$APP/deploy.conf"   # 填 DISCORD_WEBHOOK_URL
# 只複製 web 需要的變數（排除 POSTGRES_PASSWORD、VAULT_ENC_KEY 等 Supabase 內部密鑰）
python3 deploy/make-app-env.py /var/www/html/NCUE-Scholarship/.env.local "$APP/app.env"
```

## 從 PM2 切換到容器（約 10 秒中斷）

```bash
docker pull ghcr.io/ming874/ncue-scholarship-web:main     # 1. 確認映像已發佈
pm2 stop ncue-scholarship                                  # 2. 釋出 3000 埠
"$APP/ncue-deploy.sh"                                       # 3. 部署，等到 Healthy
curl -s localhost:3000/api/health                          # 4. 驗證：首頁、登入、LINE 回覆、上傳附件
pm2 delete ncue-scholarship && pm2 save                    # 5. 避免重開機後 PM2 又搶 3000 埠
( crontab -l 2>/dev/null; echo "* * * * * $APP/ncue-deploy.sh >> $APP/deploy.log 2>&1" ) | crontab -   # 6.
```

**切回 PM2：**

1. 先從 crontab 移除上面那一行。
2. 執行 `"$APP/ncue-deploy.sh" stop`。
3. 執行 `cd /var/www/html/NCUE-Scholarship && pm2 start npm --name ncue-scholarship -- run start && pm2 save`。

nginx 不用動：upstream 一直都是 `127.0.0.1:3000`。

## 日常操作

| 要做什麼 | 指令 |
|---|---|
| 上線新版 | 合併到 main。CI 約 5–8 分鐘，VM 在 1 分鐘內接手 |
| 看目前版本 | `$APP/ncue-deploy.sh status`，或 `curl localhost:3000/api/health` |
| 回到前一版 | `$APP/ncue-deploy.sh rollback`（目前這版會被標記為壞版本，下一個 commit 才會再自動部署） |
| 部署指定版本 | `$APP/ncue-deploy.sh pin ghcr.io/ming874/ncue-scholarship-web:sha-1a2b3c4` |
| 應用程式日誌 | `docker logs -f --tail 200 ncue-scholarship-web` |
| 部署日誌 | `tail -f $APP/deploy.log` |
| 更新環境變數 | 改完 `$APP/app.env` 後執行 `$APP/ncue-deploy.sh pin "$(cat $APP/.state/current)"`（env 內容變了，compose 會重建容器，並照樣做健康檢查） |

截止提醒 cron（`/api/cron/deadline-notify`）的網址不變，仍是 `http://localhost:3000`。

## 之後拿掉本機 nginx 時

1. 容器改綁內網 IP：把 `compose.yml` 的 ports 改成 `10.21.44.243:${WEB_PORT}:3000`。
2. 主 nginx（10.21.44.251）的 upstream 改指向 `10.21.44.243:3000`。
3. 本機防火牆限制只有 10.21.44.251 能連 3000 埠。
4. 確認主 nginx 會轉送 `CF-Connecting-IP` / `X-Forwarded-For`：rate limit 和登入紀錄都依賴真實 IP。

連接埠分配表見 VM 上的 `~/ops/README.md`。

## 已知限制

- **單一容器輪替：** 每次部署約有 5–10 秒的中斷，與原本 `pm2 restart` 相同。若要零中斷，可以在 nginx upstream 放兩個埠，做藍綠切換。
- **附件存在本機磁碟（STORAGE_DIR）：** 因此只能跑一個副本。備份見 `~/ops/backup/ncue-backup.sh`。
