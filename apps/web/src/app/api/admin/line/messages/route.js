import { NextResponse } from 'next/server';
import { promises as fs } from 'fs';
import path from 'path';
import { db, attempt } from '@/lib/db';
import { verifyUserAuth, handleApiError } from '@/lib/apiMiddleware';
import { sanitizeLineUserId } from '@/lib/line';

/**
 * GET /api/admin/line/messages?userId=<line_user_id>&limit=100
 * 取得單一好友的對話紀錄（舊到新），並標記為已讀。
 *
 * DELETE /api/admin/line/messages?userId=<line_user_id>
 * 刪除該好友的整段對話紀錄。
 */
export async function GET(request) {
    try {
        const authCheck = await verifyUserAuth(request, { requireAdmin: true, endpoint: '/api/admin/line/messages' });
        if (!authCheck.success) return authCheck.error;

        const { searchParams } = new URL(request.url);
        const userId = searchParams.get('userId');
        const limit = Math.min(parseInt(searchParams.get('limit') || '200', 10), 500);

        if (!userId) return NextResponse.json({ error: '缺少 userId' }, { status: 400 });

        const messages = await db
            .selectFrom('line_messages')
            .select(['id', 'role', 'message_type', 'content', 'created_at', 'is_read'])
            .where('line_user_id', '=', userId)
            .orderBy('created_at', 'asc')
            .limit(limit)
            .execute();

        // 標記為已讀（失敗不影響回傳對話紀錄）
        const { error: readError } = await attempt(
            db.updateTable('line_messages')
                .set({ is_read: true })
                .where('line_user_id', '=', userId)
                .where('is_read', '=', false)
                .execute(),
        );
        if (readError) console.warn('[LINE] Mark as read failed:', readError.message);

        return NextResponse.json({ success: true, messages });
    } catch (error) {
        return handleApiError(error, '/api/admin/line/messages');
    }
}

export async function DELETE(request) {
    try {
        const authCheck = await verifyUserAuth(request, { requireAdmin: true, endpoint: '/api/admin/line/messages' });
        if (!authCheck.success) return authCheck.error;

        const { searchParams } = new URL(request.url);
        const userId = searchParams.get('userId');
        if (!userId) return NextResponse.json({ error: '缺少 userId' }, { status: 400 });

        // 1. 一併刪除暫存的附件（圖片等，存於 public/storage/line/<userId>/）
        const safeUser = sanitizeLineUserId(userId);
        if (safeUser) {
            const dir = path.join(process.cwd(), 'public', 'storage', 'line', safeUser);
            await fs.rm(dir, { recursive: true, force: true }).catch(e => {
                console.warn('[LINE] Failed to remove attachment dir:', e.message);
            });
        }

        // 2. 刪除對話紀錄
        await db.deleteFrom('line_messages').where('line_user_id', '=', userId).execute();

        return NextResponse.json({ success: true });
    } catch (error) {
        return handleApiError(error, '/api/admin/line/messages');
    }
}
