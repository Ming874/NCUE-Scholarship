import { db, attempt } from '@/lib/db';
import { siteConfig } from '@/lib/siteConfig';

// 每次請求時產生：靜態預渲染會把 sitemap 凍結在建置當下，新公告要等下次部署才會出現
export const dynamic = 'force-dynamic';

export default async function sitemap() {
  const baseUrl = siteConfig.url;

  // Static routes
  const staticRoutes = [
    {
      url: `${baseUrl}`,
      lastModified: new Date(),
      changeFrequency: 'daily',
      priority: 1,
    },
    {
      url: `${baseUrl}/terms-and-privacy`,
      lastModified: new Date(),
      changeFrequency: 'monthly',
      priority: 0.5,
    },
    {
      url: `${baseUrl}/resource`,
      lastModified: new Date(),
      changeFrequency: 'monthly',
      priority: 0.7,
    },
  ];

  try {
    // Dynamic routes (Announcements)
    // Fetch all active announcements
    const { data: announcements, error } = await attempt(db
      .selectFrom('announcements')
      .select(['id', 'updated_at'])
      .where('is_active', '=', true)
      .orderBy('updated_at', 'desc')
      .execute());

    if (error) {
      console.error('Sitemap fetch error:', error);
      return staticRoutes;
    }

    const dynamicRoutes = announcements.map((item) => ({
      url: `${baseUrl}/announcement/${item.id}`,
      lastModified: new Date(item.updated_at),
      changeFrequency: 'weekly',
      priority: 0.8,
    }));

    return [...staticRoutes, ...dynamicRoutes];
  } catch (err) {
    console.error('Sitemap generation error:', err);
    return staticRoutes;
  }
}
