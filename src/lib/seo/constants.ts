/**
 * Shared SEO constants so sitemaps, page metadata (robots noindex), and
 * /api/panel/seo stay strictly in sync and never advertise noindexed URLs.
 */

/** Minimum published articles required before a /tag/[slug] page is indexed. */
export const MIN_INDEXABLE_TAG_ARTICLES = 5;

/** Hand-tuned tag hub pages that stay indexable regardless of article count. */
export const TAG_META_OVERRIDES: Record<
  string,
  { title: string; description: string }
> = {
  "bank-bjb": {
    title: "Bank BJB — Liputan Lengkap RUPST, Direksi & Kinerja",
    description:
      "Liputan terverifikasi Kartawarta tentang Bank BJB: RUPST 2025, jajaran direksi & komisaris, dividen, kinerja keuangan, dan kerja sama strategis Bank Pembangunan Daerah Jawa Barat dan Banten.",
  },
};

export const INDEXABLE_TAG_OVERRIDE_SLUGS = Object.keys(TAG_META_OVERRIDES);

/** Max articles emitted inside the main /sitemap.xml <urlset>. */
export const MAIN_SITEMAP_ARTICLE_LIMIT = 20_000;

/**
 * Static and evergreen hub URLs included in /sitemap.xml.
 * Keep in sync with /api/panel/seo so reported sitemap counts stay accurate.
 */
export const STATIC_SITEMAP_PATHS: Array<{
  path: string;
  changefreq: string;
  priority: number;
}> = [
  { path: "", changefreq: "hourly", priority: 1.0 },
  { path: "/berita", changefreq: "hourly", priority: 0.9 },
  { path: "/topik", changefreq: "weekly", priority: 0.7 },
  { path: "/rangkuman", changefreq: "daily", priority: 0.7 },
  { path: "/rangkuman/harian", changefreq: "daily", priority: 0.6 },
  { path: "/live", changefreq: "hourly", priority: 0.7 },
  { path: "/video", changefreq: "daily", priority: 0.6 },
  { path: "/regulasi", changefreq: "weekly", priority: 0.6 },
  { path: "/pejabat", changefreq: "weekly", priority: 0.6 },
  { path: "/pasar", changefreq: "hourly", priority: 0.6 },
  { path: "/ekonomi-bandung", changefreq: "daily", priority: 0.6 },
  { path: "/emiten", changefreq: "weekly", priority: 0.5 },
  { path: "/kalender-emiten", changefreq: "daily", priority: 0.5 },
  { path: "/anggaran", changefreq: "monthly", priority: 0.5 },
  { path: "/unduh", changefreq: "monthly", priority: 0.6 },
  { path: "/newsletter", changefreq: "monthly", priority: 0.5 },
  { path: "/iklan", changefreq: "monthly", priority: 0.4 },
  { path: "/pasang-iklan", changefreq: "monthly", priority: 0.4 },
  { path: "/tentang", changefreq: "monthly", priority: 0.3 },
  { path: "/redaksi", changefreq: "monthly", priority: 0.3 },
  { path: "/kontak", changefreq: "monthly", priority: 0.3 },
  { path: "/privasi", changefreq: "yearly", priority: 0.2 },
  { path: "/syarat-ketentuan", changefreq: "yearly", priority: 0.2 },
  { path: "/kode-etik", changefreq: "yearly", priority: 0.2 },
  { path: "/pedoman-media", changefreq: "yearly", priority: 0.2 },
];
