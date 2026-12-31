-- 2026-12-31：web 改用 Kysely 直連 Postgres（不再經 Kong → PostgREST），建立專用的登入角色。
--
-- scholarship_app 登入後自動切換成 service_role：權限與原本伺服器端用 service role key 打 PostgREST 完全相同
-- （略過 RLS、只能讀寫資料，不能改表結構或建立角色），不必把 postgres 帳號的密碼交給應用程式。
-- 可重複執行；重跑會更新密碼。
--
-- 執行（密碼只出現在環境變數，不寫進檔案）：
--   APP_DB_PASSWORD="$(openssl rand -hex 24)"
--   docker exec -i supabase-db psql -v ON_ERROR_STOP=1 -U supabase_admin -d postgres \
--     -v app_password="$APP_DB_PASSWORD" < apps/web/supabase/migrations/20261231000000_app_db_role.sql
--   然後在部署目錄的 app.env 加上：DATABASE_URL=postgres://scholarship_app:<密碼>@db:5432/postgres

SELECT format('CREATE ROLE scholarship_app LOGIN PASSWORD %L', :'app_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'scholarship_app') \gexec

ALTER ROLE scholarship_app LOGIN PASSWORD :'app_password';
GRANT service_role TO scholarship_app;
ALTER ROLE scholarship_app SET role TO 'service_role';
-- 卡住的查詢不要拖垮連線池；交易閒置過久自動中止
ALTER ROLE scholarship_app SET statement_timeout TO '20s';
ALTER ROLE scholarship_app SET idle_in_transaction_session_timeout TO '60s';
-- 時間一律以 UTC 輸出，與原本 PostgREST 的 JSON 一致
ALTER ROLE scholarship_app SET timezone TO 'UTC';
ALTER ROLE scholarship_app CONNECTION LIMIT 20;
