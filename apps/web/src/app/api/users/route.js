import { NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase/server';
import { db, attempt } from '@/lib/db';
import { verifyUserAuth, checkRateLimit, handleApiError, logSuccessAction } from '@/lib/apiMiddleware';

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const page = parseInt(searchParams.get('page') || '1');
    const limit = parseInt(searchParams.get('limit') || '10');
    const search = searchParams.get('search') || '';
    const role = searchParams.get('role') || '';

    // 1. Rate limiting 檢查
    const rateLimitCheck = checkRateLimit(request, 'users-get', 100, 60000); // 每分鐘100次
    if (!rateLimitCheck.success) {
      return rateLimitCheck.error;
    }

    // 2. 用戶身份驗證（需要管理員權限）
    const authCheck = await verifyUserAuth(request, {
      requireAuth: true,
      requireAdmin: true,
      endpoint: '/api/users'
    });
    
    if (!authCheck.success) {
      return authCheck.error;
    }

    const supabase = supabaseServer;
    const from = (page - 1) * limit;
    const to = from + limit - 1;

    let usersData = [];
    let totalCount = 0;
    let usingView = false;

    // 3. 嘗試從 admin_profiles_view 查詢 (支援 Email 搜尋)
    try {
        let viewQuery = db.selectFrom('admin_profiles_view');

        // 移除 % _ , ( ) 等字元（沿用原 PostgREST 版的搜尋語意，也避免使用者輸入被當成萬用字元）
        const safeSearch = String(search || '').replace(/[%_,()*\\"]/g, ' ').trim();
        if (safeSearch) {
            viewQuery = viewQuery.where(eb => eb.or([
                eb('username', 'ilike', `%${safeSearch}%`),
                eb('student_id', 'ilike', `%${safeSearch}%`),
                eb('email', 'ilike', `%${safeSearch}%`),
            ]));
        }

        if (role) {
            viewQuery = viewQuery.where('role', '=', role);
        }

        // 資料列與總筆數（同一組篩選條件）並行查詢
        const { data, error } = await attempt(Promise.all([
            viewQuery.selectAll().orderBy('created_at', 'desc').offset(from).limit(to - from + 1).execute(),
            viewQuery.select(eb => eb.fn.countAll().as('count')).executeTakeFirstOrThrow(),
        ]));

        if (!error) {
            const [rows, { count }] = data;
            usersData = rows.map(user => ({
                ...user,
                is_google: user.providers ? user.providers.includes('google') : user.provider === 'google'
            }));
            totalCount = count;
            usingView = true;
        } else {
            // 如果 View 不存在 (code 42P01) 或其他錯誤，轉為 Fallback
            if (error.code !== '42P01') {
                console.warn('Error querying admin_profiles_view, attempting fallback:', error);
            }
        }
    } catch (e) {
        console.warn('Exception querying admin_profiles_view:', e);
    }

    // 4. Fallback: 如果 View 查詢失敗，使用原有的 profiles 表查詢
    if (!usingView) {
        let query = db.selectFrom('profiles');

        const safeSearch = String(search || '').replace(/[%_,()*\\"]/g, ' ').trim();
        if (safeSearch) {
            // Fallback 模式不支援 Email 搜尋
            query = query.where(eb => eb.or([
                eb('username', 'ilike', `%${safeSearch}%`),
                eb('student_id', 'ilike', `%${safeSearch}%`),
            ]));
        }

        if (role) {
            query = query.where('role', '=', role);
        }

        const { data: result, error } = await attempt(Promise.all([
            query.selectAll().orderBy('created_at', 'desc').offset(from).limit(to - from + 1).execute(),
            query.select(eb => eb.fn.countAll().as('count')).executeTakeFirstOrThrow(),
        ]));

        if (error) {
            console.error('Error fetching users from profiles:', error);
            throw new Error('獲取用戶資料失敗');
        }
        const [profiles, { count }] = result;

        // 獲取對應的電子信箱資料 (僅針對當前頁面的 User ID)
        const userIds = profiles.map(p => p.id);
        const emailMap = {};
        const providerMap = {};

        // 平行請求獲取 Email
        await Promise.all(userIds.map(async (uid) => {
            try {
                const { data: { user }, error: uError } = await supabase.auth.admin.getUserById(uid);
                if (user && !uError) {
                    emailMap[uid] = user.email;
                    const providers = user.app_metadata?.providers || [];
                    providerMap[uid] = providers.includes('google');
                }
            } catch (e) {
                console.error(`Failed to fetch email for user ${uid}`, e);
            }
        }));

        // 合併資料
        usersData = profiles.map(p => ({
            ...p,
            email: emailMap[p.id],
            is_google: providerMap[p.id] || false
        }));
        totalCount = count;
    }

    // 5. 獲取統計數據
    // 查詢失敗時以 0 計（同原本 count 為 null 的處理）
    const countRole = (r) => attempt(
        db.selectFrom('profiles').select(eb => eb.fn.countAll().as('count')).where('role', '=', r).executeTakeFirstOrThrow()
    ).then(({ data }) => ({ count: data?.count ?? null }));
    const [adminCountRes, userCountRes] = await Promise.all([
        countRole('admin'),
        countRole('user')
    ]);

    // 6. 格式化輸出
    const formattedUsers = usersData.map(user => {
      const email = user.email || '';
      
      return {
        id: user.id,
        studentId: user.student_id || '',
        name: user.username || '',
        // 電子信箱脫敏處理 (只顯示前3個字符和@後的網域)
        email: email ? `${email.substring(0, 3)}***@${email.split('@')[1]}` : '',
        emailFull: email, // 保留完整電子信箱供編輯使用
        role: user.role || 'user',
        joinedAt: user.created_at,
        avatarUrl: user.avatar_url,
        isGoogle: user.is_google,
        // 校外使用者（自備 Gemini 金鑰、無學號）在後台清單標註出來
        accountType: user.account_type === 'external' ? 'external' : 'ncue',
        keyStorage: user.gemini_key_storage || null
      };
    });

    // 記錄成功操作
    logSuccessAction('GET_USERS', '/api/users', {
      adminId: authCheck.user.id,
      userCount: formattedUsers.length,
      page,
      search,
      usingView
    });

    return NextResponse.json({
      success: true,
      users: formattedUsers,
      total: totalCount,
      page,
      limit,
      stats: {
          total: (adminCountRes.count || 0) + (userCountRes.count || 0),
          admins: adminCountRes.count || 0,
          users: userCountRes.count || 0
      }
    });

  } catch (error) {
    return handleApiError(error, '/api/users');
  }
}