import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { verifyUserAuth, handleApiError, logSuccessAction } from '@/lib/apiMiddleware';

/**
 * GET  /api/admin/line/bind?q=<keyword>
 *      搜尋平台使用者（姓名 / 學號 / Email），供綁定選擇。
 *
 * POST /api/admin/line/bind
 *      Body: { lineUserId, userId }  → 綁定（userId 為 null 即解除綁定）
 *      綁定後，該好友在 LINE 詢問時，AI 會一併參考其網頁版對話紀錄。
 */
export async function GET(request) {
    try {
        const authCheck = await verifyUserAuth(request, { requireAdmin: true, endpoint: '/api/admin/line/bind' });
        if (!authCheck.success) return authCheck.error;

        const { searchParams } = new URL(request.url);
        const q = (searchParams.get('q') || '').trim();
        if (q.length < 1) return NextResponse.json({ success: true, users: [] });

        // 沿用原本的字元過濾（原為防 PostgREST .or() 字串注入；現已參數化，保留以維持相同的搜尋結果）
        const escaped = q.replace(/[%_,]/g, '');
        const pattern = `%${escaped}%`;
        const data = await db
            .selectFrom('profiles')
            .select(['id', 'username', 'student_id', 'email'])
            .where((eb) => eb.or([
                eb('username', 'ilike', pattern),
                eb('student_id', 'ilike', pattern),
                eb('email', 'ilike', pattern),
            ]))
            .limit(8)
            .execute();

        return NextResponse.json({ success: true, users: data });
    } catch (error) {
        return handleApiError(error, '/api/admin/line/bind');
    }
}

export async function POST(request) {
    try {
        const authCheck = await verifyUserAuth(request, { requireAdmin: true, endpoint: '/api/admin/line/bind' });
        if (!authCheck.success) return authCheck.error;

        const { lineUserId, userId } = await request.json();
        if (!lineUserId) return NextResponse.json({ error: '缺少 lineUserId' }, { status: 400 });

        await db
            .updateTable('line_users')
            .set({ bound_user_id: userId || null, updated_at: new Date().toISOString() })
            .where('line_user_id', '=', lineUserId)
            .execute();

        logSuccessAction(userId ? 'LINE_USER_BIND' : 'LINE_USER_UNBIND', '/api/admin/line/bind', {
            adminId: authCheck.user.id, lineUserId, userId: userId || null,
        });
        return NextResponse.json({ success: true });
    } catch (error) {
        return handleApiError(error, '/api/admin/line/bind');
    }
}
