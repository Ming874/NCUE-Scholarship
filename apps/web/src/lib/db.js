/**
 * 資料庫存取（Kysely + node-postgres）
 *
 * 取代伺服器端的 supabaseServer.from()：Next.js 以 scholarship_app 角色直連 Postgres，
 * 不再經 Kong → PostgREST 兩跳 HTTP。該角色登入後自動切成 service_role，
 * 權限與原本使用 service role key 完全相同（見 migration 20261231000000_app_db_role.sql）。
 *
 * 回傳型別刻意對齊 PostgREST 的 JSON，呼叫端原有的字串比較、slice、JSON 回應都不必改：
 *   date → 'YYYY-MM-DD'；timestamptz → ISO 8601 字串；bigint / numeric（含 count(*)）→ number
 * 寫入 jsonb 與 pgvector 欄位前要先轉字串，見 jsonb()、vector()。
 */
import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';

const { Pool, types } = pg;

// date：保留 'YYYY-MM-DD'。預設會轉成「本地午夜」的 Date，時區一差就跨日、字串比較也會壞
types.setTypeParser(types.builtins.DATE, (v) => v);
// timestamptz：'2026-12-31 08:00:00.123+00' → '2026-12-31T08:00:00.123+00:00'（與 PostgREST 相同）
types.setTypeParser(types.builtins.TIMESTAMPTZ, (v) => v.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00'));
types.setTypeParser(types.builtins.TIMESTAMP, (v) => v.replace(' ', 'T'));
// count(*) 等回傳 bigint；PostgREST 給的是 number
types.setTypeParser(types.builtins.INT8, (v) => Number(v));
types.setTypeParser(types.builtins.NUMERIC, (v) => Number(v));

function createDb() {
    return new Kysely({
        dialect: new PostgresDialect({
            // 第一次查詢時才建立連線池：建置階段會載入模組但不連線，缺少 DATABASE_URL 也不影響建置
            pool: async () => {
                const connectionString = process.env.DATABASE_URL;
                if (!connectionString) {
                    throw new Error('缺少 DATABASE_URL（建立方式見 supabase/migrations/20261231000000_app_db_role.sql）');
                }
                const pool = new Pool({
                    connectionString,
                    max: 10,
                    idleTimeoutMillis: 30_000,
                    connectionTimeoutMillis: 5_000,
                });
                // 閒置連線被資料庫端關閉（例如每日 03:00 重開機）時只記錄，不讓程序崩潰
                pool.on('error', (err) => console.error('[DB] idle client error:', err.message));
                return pool;
            },
        }),
    });
}

// 開發模式熱更新會重新載入模組，共用同一個實例避免連線池越開越多
export const db = globalThis.__ncueDb ?? (globalThis.__ncueDb = createDb());

export { sql };

/**
 * 寫入 jsonb 欄位用。pg 會把 JS 陣列當成 Postgres 陣列（{a,b}）送出，jsonb 欄位會拒收，
 * 所以一律先序列化；null / undefined 維持原樣（寫入 SQL NULL 或略過欄位）。
 */
export const jsonb = (value) => (value == null ? value : JSON.stringify(value));

/** 寫入 pgvector 欄位用：[0.1, 0.2] → '[0.1,0.2]' */
export const vector = (values) => (values == null ? values : `[${values.join(',')}]`);

/**
 * 執行查詢並以 { data, error } 回傳、不丟例外。
 * 用於原本以 supabase-js 寫成「失敗就略過／降級」的地方，避免把原本容忍的錯誤變成 500。
 * 原本遇錯就 throw 的地方，直接 await 查詢即可（Kysely 失敗時本來就會丟例外）。
 */
export async function attempt(query) {
    try {
        return { data: await query, error: null };
    } catch (error) {
        return { data: null, error };
    }
}

/**
 * INSERT … ON CONFLICT (conflict) DO UPDATE，對應 supabase-js 的 upsert(values, { onConflict })：
 * 衝突時以這次提供的欄位覆寫既有資料列（未提供的欄位不動）。
 * @param {string} table
 * @param {object|object[]} values
 * @param {string|string[]} conflict  衝突判斷欄位（主鍵或唯一索引）
 */
export function upsert(table, values, conflict) {
    const target = Array.isArray(conflict) ? conflict : [conflict];
    const rows = Array.isArray(values) ? values : [values];
    // 值為 undefined 的欄位不覆寫（PostgREST 經 JSON.stringify 會丟掉這些鍵；Kysely 的 values() 也會略過，
    // 若仍放進 DO UPDATE SET 會變成以 excluded 的 NULL 蓋掉既有資料）
    const updateColumns = [...new Set(rows.flatMap((r) => Object.keys(r).filter((k) => r[k] !== undefined)))]
        .filter((c) => !target.includes(c));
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

/** 轉義 LIKE / ILIKE 的萬用字元，讓使用者輸入只做字面比對 */
export const escapeLike = (text) => String(text).replace(/[\\%_]/g, (m) => `\\${m}`);
