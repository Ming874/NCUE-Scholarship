import { NextResponse } from 'next/server';
import { db, attempt } from '@/lib/db';
import { verifyUserAuth, handleApiError, getClientIp } from '@/lib/apiMiddleware';

export async function POST(request) {
    const endpoint = '/api/users/login-log';
    try {
        const authCheck = await verifyUserAuth(request, {
            requireAuth: true,
            endpoint
        });
        if (!authCheck.success) return authCheck.error;

        const user = authCheck.user;
        const ip = getClientIp(request);
        const userAgent = request.headers.get('user-agent') || 'unknown';

        // 去重：同一使用者 5 分鐘內已有登入紀錄則跳過，避免重新整理 / 多分頁 / token 刷新造成重複列
        const { data: recent } = await attempt(db
            .selectFrom('login_history')
            .select('login_at')
            .where('user_id', '=', user.id)
            .orderBy('login_at', 'desc')
            .limit(1)
            .executeTakeFirst());
        if (recent?.login_at && (Date.now() - new Date(recent.login_at).getTime()) < 5 * 60 * 1000) {
            return NextResponse.json({ success: true, deduped: true });
        }

        // 1. Insert into login_history（失敗時直接丟出，由 handleApiError 處理）
        await db
            .insertInto('login_history')
            .values({
                user_id: user.id,
                ip_address: ip,
                user_agent: userAgent
            })
            .execute();

        // 2. Update profile last login
        await db
            .updateTable('profiles')
            .set({
                last_login_at: new Date().toISOString(),
                last_login_ip: ip
            })
            .where('id', '=', user.id)
            .execute();

        return NextResponse.json({ success: true });

    } catch (err) {
        return handleApiError(err, endpoint);
    }
}

export async function GET(request) {
    const endpoint = '/api/users/login-log';
    try {
        const authCheck = await verifyUserAuth(request, {
            requireAuth: true,
            endpoint
        });
        if (!authCheck.success) return authCheck.error;

        const data = await db
            .selectFrom('login_history')
            .select(['login_at', 'ip_address'])
            .where('user_id', '=', authCheck.user.id)
            .orderBy('login_at', 'desc')
            .limit(10)
            .execute();

        return NextResponse.json({ history: data });

    } catch (err) {
        return handleApiError(err, endpoint);
    }
}
