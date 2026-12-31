import { NextResponse } from 'next/server';
import { db, attempt } from '@/lib/db';
import { verifyUserAuth, checkRateLimit, handleApiError, logSuccessAction } from '@/lib/apiMiddleware';
import { pushMessage, buildAnnouncementLineText } from '@/lib/line';

/**
 * POST /api/admin/line/send
 * 管理員親自回覆 LINE 好友（透過同一個官方帳號 push）。
 * Body: { lineUserId, text } 一般文字
 *       { lineUserId, announcementId } 寄送公告（與廣播同格式，聊天室 @ 快捷）
 */
export async function POST(request) {
    try {
        const rateLimitCheck = checkRateLimit(request, 'admin-line-send', 30, 60000);
        if (!rateLimitCheck.success) return rateLimitCheck.error;

        const authCheck = await verifyUserAuth(request, { requireAdmin: true, endpoint: '/api/admin/line/send' });
        if (!authCheck.success) return authCheck.error;

        const { lineUserId, text, announcementId } = await request.json();
        if (!lineUserId || (!text?.trim() && !announcementId)) {
            return NextResponse.json({ error: '缺少 lineUserId 或訊息內容' }, { status: 400 });
        }

        // 公告寄送：以純文字推播（與預覽一致）；聊天室紀錄存同一份可讀文字快照
        let messageText = text?.trim();
        if (announcementId) {
            // attempt：announcementId 格式不符（非 UUID）時同樣回 404，而非 500
            const { data: announcement, error: annError } = await attempt(
                db.selectFrom('announcements')
                    .select(['title', 'category', 'application_start_date', 'application_end_date', 'submission_method', 'target_audience', 'is_active'])
                    .where('id', '=', announcementId)
                    .executeTakeFirst(),
            );
            if (annError || !announcement) {
                return NextResponse.json({ error: '找不到指定的公告' }, { status: 404 });
            }
            messageText = buildAnnouncementLineText(announcement, announcementId);
        }

        await pushMessage(lineUserId, messageText);

        // 訊息已送出：寫入聊天紀錄失敗只記錄，不讓這次回覆變成 500
        const { error: saveError } = await attempt(db.insertInto('line_messages').values({
            line_user_id: lineUserId,
            role: 'admin',
            message_type: 'text',
            content: messageText,
        }).execute());
        if (saveError) console.warn('[LINE] Save admin message failed:', saveError.message);
        await attempt(
            db.updateTable('line_users')
                .set({ last_message_at: new Date().toISOString() })
                .where('line_user_id', '=', lineUserId)
                .execute(),
        );

        logSuccessAction('LINE_ADMIN_REPLY', '/api/admin/line/send', {
            adminId: authCheck.user.id,
            lineUserId,
        });

        return NextResponse.json({ success: true });
    } catch (error) {
        return handleApiError(error, '/api/admin/line/send');
    }
}
