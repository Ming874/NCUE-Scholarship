/**
 * 維護腳本共用的資料庫存取（Kysely + node-postgres，CommonJS 版）
 *
 * scripts/ 以 `node scripts/xxx.js` 直接執行（CommonJS），無法 import ESM 的 src/lib/db.js，
 * 因此在此複製其必要部分。⚠ 型別轉換（pg type parser）、jsonb()、vector()、attempt()、upsert()、escapeLike()
 * 必須與 src/lib/db.js 保持一致：修改其中一邊時請同步另一邊。
 *
 * 連線：DATABASE_URL（與 web 容器相同的 scholarship_app 角色，見 supabase/migrations/20261231000000_app_db_role.sql）。
 * 資料庫只在 docker 網路 supabase_default 上可連線（主機名 db），因此腳本要在該網路上的容器內執行，於 repo 根目錄：
 *   docker run --rm --network supabase_default --env-file "$APP/app.env" \
 *     -v "$PWD":/repo -w /repo/apps/web node:24-bookworm-slim node scripts/<腳本>.js
 * 注意：
 *   - $APP 為部署目錄（見 deploy/README.md）；docker run --env-file 不會去掉值兩側的引號，DATABASE_URL 請勿加引號。
 *   - 需先在此 checkout 安裝相依套件（npm ci），node_modules 內要有 kysely 與 pg。
 *   - kysely 為純 ESM 套件，以 require() 載入需 Node.js 22.12 以上（node:24 映像即可）。
 */
const { Kysely, PostgresDialect, sql } = require('kysely');
const { Pool, types } = require('pg');

// ── 與 src/lib/db.js 相同的型別轉換：回傳值與 PostgREST 的 JSON 一致 ──
// date：保留 'YYYY-MM-DD'
types.setTypeParser(types.builtins.DATE, (v) => v);
// timestamptz：'2026-12-31 08:00:00.123+00' → '2026-12-31T08:00:00.123+00:00'
types.setTypeParser(types.builtins.TIMESTAMPTZ, (v) => v.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00'));
types.setTypeParser(types.builtins.TIMESTAMP, (v) => v.replace(' ', 'T'));
// count(*) 等回傳 bigint；PostgREST 給的是 number
types.setTypeParser(types.builtins.INT8, (v) => Number(v));
types.setTypeParser(types.builtins.NUMERIC, (v) => Number(v));

const db = new Kysely({
    dialect: new PostgresDialect({
        // 第一次查詢時才建立連線池：缺少 DATABASE_URL 時在查詢處丟出清楚的錯誤
        pool: async () => {
            const connectionString = process.env.DATABASE_URL;
            if (!connectionString) {
                throw new Error('缺少 DATABASE_URL（建立方式見 supabase/migrations/20261231000000_app_db_role.sql）');
            }
            const pool = new Pool({
                connectionString,
                max: 4,
                connectionTimeoutMillis: 5_000,
                // 一次性腳本：連線全部閒置時允許程序結束，腳本不必自行 db.destroy()
                allowExitOnIdle: true,
            });
            pool.on('error', (err) => console.error('[DB] idle client error:', err.message));
            return pool;
        },
    }),
});

/** 寫入 jsonb 欄位用（陣列不先序列化會被 pg 當成 Postgres 陣列送出） */
const jsonb = (value) => (value == null ? value : JSON.stringify(value));

/** 寫入 pgvector 欄位用：[0.1, 0.2] → '[0.1,0.2]' */
const vector = (values) => (values == null ? values : `[${values.join(',')}]`);

/** 執行查詢並以 { data, error } 回傳、不丟例外（對應 supabase-js 的回傳慣例） */
async function attempt(query) {
    try {
        return { data: await query, error: null };
    } catch (error) {
        return { data: null, error };
    }
}

/**
 * INSERT … ON CONFLICT (conflict) DO UPDATE，對應 supabase-js 的 upsert(values, { onConflict })：
 * 衝突時以這次提供的欄位覆寫既有資料列（未提供的欄位不動）。
 */
function upsert(table, values, conflict) {
    const target = Array.isArray(conflict) ? conflict : [conflict];
    const rows = Array.isArray(values) ? values : [values];
    const updateColumns = [...new Set(rows.flatMap(Object.keys))].filter((c) => !target.includes(c));
    return db
        .insertInto(table)
        .values(values)
        .onConflict((oc) => {
            const cols = oc.columns(target);
            return updateColumns.length > 0
                ? cols.doUpdateSet((eb) => Object.fromEntries(updateColumns.map((c) => [c, eb.ref(`excluded.${c}`)])))
                : cols.doNothing();
        });
}

/** 轉義 LIKE / ILIKE 的萬用字元 */
const escapeLike = (text) => String(text).replace(/[\\%_]/g, (m) => `\\${m}`);

module.exports = { db, sql, jsonb, vector, attempt, upsert, escapeLike };
