/**
 * AI 知識庫定期校正腳本（取代 sync-dify-knowledge.js）
 *
 * 用途：cron 定期執行，確保 ai_knowledge 與 announcements 完全一致：
 *   1. 上架公告 → 重建 AI 易讀內容 (upsert)
 *   2. 已刪除 / 已下架公告 → 移除知識條目（知識庫不會越來越大）
 *
 * 執行：需要 DATABASE_URL，且資料庫只在 docker 網路 supabase_default 上可連線，於 repo 根目錄：
 *   docker run --rm --network supabase_default --env-file "$APP/app.env" \
 *     -v "$PWD":/repo -w /repo/apps/web node:24-bookworm-slim node scripts/sync-ai-knowledge.js
 *   （$APP 為部署目錄，見 deploy/README.md；其他注意事項見 scripts/_db.cjs 開頭）
 * 建議 crontab（每日 04:00；部署目錄與 checkout 路徑依實際位置調整）：
 *   0 4 * * * docker run --rm --network supabase_default --env-file /srv/apps/ncue-scholarship/app.env -v /var/www/html/NCUE-Scholarship:/repo -w /repo/apps/web node:24-bookworm-slim node scripts/sync-ai-knowledge.js >> /var/log/sync-ai-knowledge.log 2>&1
 */

const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env.local') });
const { jsonArrayFrom } = require('kysely/helpers/postgres');
const { db, attempt, upsert, jsonb } = require('./_db.cjs');

const APP_URL = process.env.NEXT_PUBLIC_APP_URL || '';

if (!process.env.DATABASE_URL) {
    console.error('[SyncAI] Missing DATABASE_URL');
    process.exit(1);
}

function cleanContent(html) {
    if (!html) return '';
    return html
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
        .replace(/<[^>]*>?/gm, '')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n\s*\n+/g, '\n')
        .trim();
}

function parseExternalUrls(externalUrls) {
    try {
        const parsed = JSON.parse(externalUrls);
        if (Array.isArray(parsed)) return parsed.map(item => item.url).filter(Boolean);
    } catch (e) {
        if (typeof externalUrls === 'string' && externalUrls.startsWith('http')) return [externalUrls];
    }
    return [];
}

function formatAnnouncementForAI(announcement, attachments = []) {
    const summary = cleanContent(announcement.summary);
    const targetAudience = cleanContent(announcement.target_audience);
    const externalUrls = parseExternalUrls(announcement.external_urls);

    const attachmentText = attachments.length > 0
        ? attachments.map(att => `- ${att.file_name}: ${APP_URL}/api/attachments/${att.stored_file_path.split('/').pop()}`).join('\n')
        : '無附件';

    return `
[獎學金公告]
公告ID: ${announcement.id}
標題: ${announcement.title}
內部辨識名: ${announcement.internal_id || '無'}
分類: ${announcement.category || '未分類'}
公告連結: ${APP_URL}/?announcement_id=${announcement.id}
申請開始日期: ${announcement.application_start_date || '未指定'}
申請截止日期: ${announcement.application_end_date || '未指定'}
適用對象: ${targetAudience || '未指定'}
兼領限制: ${announcement.application_limitations === 'Y' ? '可兼領' : (announcement.application_limitations === 'N' ? '不可兼領' : '未指定')}
送件方式: ${announcement.submission_method || '未指定'}
相關連結: ${externalUrls.join(', ') || '無'}
摘要內容:
${summary}

[附件清單]
${attachmentText}
    `.trim();
}

async function reconcile() {
    console.log(`[SyncAI] ${new Date().toISOString()} Starting reconciliation...`);

    const announcements = await db
        .selectFrom('announcements')
        .selectAll('announcements')
        .select((eb) => jsonArrayFrom(
            eb.selectFrom('attachments').selectAll().whereRef('attachments.announcement_id', '=', 'announcements.id'),
        ).as('attachments'))
        .where('announcements.is_active', '=', true)
        .execute();

    const activeIds = new Set(announcements.map(a => a.id));
    console.log(`[SyncAI] Active announcements: ${activeIds.size}`);

    // 既有知識條目的更新時間：未變更公告跳過（避免每晚全量重建、
    // 也避免覆蓋掉後台同步時加入的附件全文內容）
    const { data: existingRows } = await attempt(db.selectFrom('ai_knowledge').select(['announcement_id', 'updated_at']).execute());
    const existingMap = new Map((existingRows || []).map(r => [r.announcement_id, r.updated_at]));

    // 1. Upsert changed active announcements（增量）
    let upserted = 0;
    let skipped = 0;
    for (const ann of announcements) {
        const kUpdated = existingMap.get(ann.id);
        const aUpdated = ann.updated_at || ann.created_at;
        if (kUpdated && aUpdated && new Date(kUpdated) >= new Date(aUpdated)) { skipped++; continue; }
        const row = {
            announcement_id: ann.id,
            title: ann.title || '',
            content: formatAnnouncementForAI(ann, ann.attachments || []),
            metadata: jsonb({
                category: ann.category || null,
                internal_id: ann.internal_id || null,
                application_start_date: ann.application_start_date || null,
                application_end_date: ann.application_end_date || null,
            }),
            updated_at: new Date().toISOString(),
        };
        const { error } = await attempt(upsert('ai_knowledge', row, 'announcement_id').execute());
        if (error) console.error(`[SyncAI] Upsert failed for ${ann.id}:`, error.message);
        else upserted++;
    }

    // 2. Remove stale entries
    const knowledgeRows = await db.selectFrom('ai_knowledge').select(['id', 'announcement_id']).execute();

    const staleIds = knowledgeRows.filter(r => !activeIds.has(r.announcement_id)).map(r => r.id);
    if (staleIds.length > 0) {
        const { error } = await attempt(db.deleteFrom('ai_knowledge').where('id', 'in', staleIds).execute());
        if (error) console.error('[SyncAI] Stale cleanup failed:', error.message);
    }

    console.log(`[SyncAI] Done. Upserted: ${upserted}, Skipped(unchanged): ${skipped}, Removed stale: ${staleIds.length}`);
}

reconcile().catch(err => {
    console.error('[SyncAI] Fatal:', err);
    process.exit(1);
});
