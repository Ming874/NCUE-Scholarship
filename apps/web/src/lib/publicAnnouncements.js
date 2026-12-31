/**
 * 公開資料層：對外 API / RSS / 嵌入式 Widget 共用
 */

import { db } from './db';
import { CATEGORY_NAMES, toPublicAnnouncementDto } from '@ncue/core';

const MAX_LIMIT = 100;

/**
 * 取得上架公告（分頁 + 分類過濾）。
 * @returns {{ items, total, limit, offset }}
 */
export async function fetchPublicAnnouncements({ category = null, limit = 20, offset = 0 } = {}) {
    const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 20, 1), MAX_LIMIT);
    const safeOffset = Math.max(parseInt(offset, 10) || 0, 0);

    let base = db.selectFrom('announcements').where('is_active', '=', true);
    if (category && CATEGORY_NAMES[category]) base = base.where('category', '=', category);

    const [data, { count }] = await Promise.all([
        base
            .select(['id', 'title', 'category', 'summary', 'target_audience', 'application_start_date', 'application_end_date', 'submission_method', 'application_limitations', 'created_at', 'updated_at'])
            .orderBy('created_at', 'desc')
            .offset(safeOffset)
            .limit(safeLimit)
            .execute(),
        base.select((eb) => eb.fn.countAll().as('count')).executeTakeFirstOrThrow(),
    ]);

    return {
        items: (data || []).map(toPublicAnnouncementDto),
        total: count || 0,
        limit: safeLimit,
        offset: safeOffset,
    };
}

export { toPublicAnnouncementDto };
export { stripHtml } from '@ncue/core';
