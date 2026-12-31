import { NextResponse } from 'next/server';
import { db, attempt } from '@/lib/db';

export const dynamic = 'force-dynamic';

/**
 * GET /api/faqs — 公開端點：啟用中的 FAQ，依 display_order 排序
 * （資料表尚未建立或為空時回傳空陣列，前台以內建預設內容後備）
 */
export async function GET() {
    try {
        const { data, error } = await attempt(db
            .selectFrom('faqs')
            .select(['id', 'question', 'answer', 'display_order'])
            .where('is_active', '=', true)
            .orderBy('display_order', 'asc')
            .orderBy('created_at', 'asc')
            .execute());

        if (error) {
            console.warn('[faqs] fetch failed (table may not exist yet):', error.message);
            return NextResponse.json({ success: true, faqs: [] });
        }
        return NextResponse.json({ success: true, faqs: data || [] });
    } catch (error) {
        return NextResponse.json({ success: true, faqs: [] });
    }
}
