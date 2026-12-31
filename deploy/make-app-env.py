#!/usr/bin/env python3
"""從現行的 .env.local 產生容器用的 app.env：只複製 web 實際讀取的變數。

現行 .env.local 同時是自架 Supabase 的 docker 設定，含 POSTGRES_PASSWORD、VAULT_ENC_KEY、
DASHBOARD_PASSWORD 等應用程式用不到的密鑰；拆開後 web 容器即使被入侵也拿不到這些。

用法：python3 make-app-env.py /var/www/html/NCUE-Scholarship/.env.local app.env
清單依據：apps/web 的 process.env.* 與 getSystemConfig()（後者 DB 沒值時會讀同名環境變數）。
"""
import os
import re
import sys

APP_KEYS = [
    # 資料庫（Kysely 直連；scholarship_app 角色，見 supabase/migrations/20261231000000_app_db_role.sql）
    "DATABASE_URL",
    # Supabase（SUPABASE_URL 由 compose.yml 覆寫為 http://kong:8000；登入仍走 GoTrue）
    "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_URL",
    "SUPABASE_SERVICE_ROLE_KEY", "JWT_SECRET",
    # 站台
    "NEXT_PUBLIC_APP_URL", "NEXT_PUBLIC_SITE_URL", "CRON_SECRET", "API_KEY_ENCRYPTION_SECRET",
    # 郵件
    "SMTP_HOST", "SMTP_PORT", "SMTP_USERNAME", "SMTP_PASSWORD", "SENDER_EMAIL", "SENDER_NAME", "FEEDBACK_EMAIL",
    # Firebase（推播）
    "FIREBASE_PROJECT_ID", "FIREBASE_CLIENT_EMAIL", "FIREBASE_PRIVATE_KEY",
    "NEXT_PUBLIC_FIREBASE_API_KEY", "NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN", "NEXT_PUBLIC_FIREBASE_PROJECT_ID",
    "NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET", "NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID", "NEXT_PUBLIC_FIREBASE_APP_ID",
    "NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID", "NEXT_PUBLIC_FIREBASE_VAPID_KEY",
    # Google / LINE / iOS
    "NEXT_PUBLIC_GOOGLE_CLIENT_ID", "LINE_LOGIN_CHANNEL_ID", "LINE_LOGIN_CHANNEL_SECRET", "APPLE_TEAM_ID",
    # getSystemConfig() 的環境變數備援（正式值在 system_settings）
    "GEMINI_API_KEY", "LINE_CHANNEL_ACCESS_TOKEN", "LINE_CHANNEL_SECRET", "SERP_API_KEY",
    "GCP_BILLING_TABLE_ID", "GCP_BILLING_LOCATION", "GCP_SERVICE_ACCOUNT_JSON", "NEXT_PUBLIC_TINYMCE_API_KEY",
]


def closes(value):
    """以引號開頭的值是否在同一行內結束（略過 \\ 跳脫的引號）。"""
    quote, body, i = value[0], value[1:], 0
    while i < len(body):
        if body[i] == "\\":
            i += 2
            continue
        if body[i] == quote:
            return True
        i += 1
    return False


def entries(text):
    """逐一取出 KEY=value 原文（保留引號；支援跨行的引號值，例如未轉義的私鑰）。"""
    lines = text.splitlines(keepends=True)
    i = 0
    while i < len(lines):
        m = re.match(r"^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$", lines[i].rstrip("\n"))
        if not m:
            i += 1
            continue
        key, value, chunk = m.group(1), m.group(2).strip(), lines[i]
        if value[:1] in ('"', "'") and not closes(value):
            while i + 1 < len(lines):
                i += 1
                chunk += lines[i]
                if lines[i].rstrip().endswith(value[0]):
                    break
        yield key, chunk.rstrip("\n") + "\n"
        i += 1


def main(src, dst):
    found = {k: c for k, c in entries(open(src, encoding="utf-8").read()) if k in APP_KEYS}
    fd = os.open(dst, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as out:
        out.write("# 由 deploy/make-app-env.py 產生；只含 web 需要的變數\n")
        for key in APP_KEYS:
            if key in found:
                out.write(found[key])
    missing = [k for k in APP_KEYS if k not in found]
    print(f"寫入 {dst}：{len(found)} 個變數（權限 600）")
    if missing:
        print("來源沒有的（多為選用或改存資料庫）：" + ", ".join(missing))


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
