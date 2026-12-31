export const dynamic = 'force-dynamic';

/**
 * 存活檢查：容器 HEALTHCHECK 與部署腳本用來判斷新版本是否已可服務。
 * 刻意不查資料庫——DB 短暫異常不該讓部署誤判新映像壞掉而回滾。
 */
export function GET() {
    return Response.json(
        { ok: true, version: process.env.APP_VERSION || 'dev' },
        { headers: { 'Cache-Control': 'no-store' } },
    );
}
