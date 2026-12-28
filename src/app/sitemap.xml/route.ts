/**
 * GET /sitemap.xml
 *
 * Main sitemap — replaces the MetadataRoute sitemap.ts with an explicit
 * route handler so we can set deterministic Cache-Control headers for
 * Cloudflare (s-maxage=600 stale-while-revalidate=86400).
 *
 * Covers: static pages, evergreen hubs, non-empty categories, published
 * articles (up to MAIN_SITEMAP_ARTICLE_LIMIT), indexable tags (>= 5 published
 * articles or override), active authors with published articles, and published
 * topic cluster pages.
 *
 * Filtering rules are shared with page-level `robots` metadata via
 * `src/lib/seo/constants.ts` so the sitemap never advertises noindexed URLs.
 */

import { prisma } from "@/lib/prisma";
import { slugify } from "@/lib/utils";
import {
  INDEXABLE_TAG_OVERRIDE_SLUGS,
  MAIN_SITEMAP_ARTICLE_LIMIT,
  MIN_INDEXABLE_TAG_ARTICLES,
  STATIC_SITEMAP_PATHS,
} from "@/lib/seo/constants";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const SITE_URL = process.env.NEXT_PUBLIC_APP_URL || "https://kartawarta.com";

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function url(
  loc: string,
  lastmod?: Date | string,
  changefreq?: string,
  priority?: number,
): string {
  const lm = lastmod
    ? typeof lastmod === "string"
      ? lastmod
      : lastmod.toISOString().slice(0, 10)
    : new Date().toISOString().slice(0, 10);
  return [
    "  <url>",
    `    <loc>${escapeXml(loc)}</loc>`,
    `    <lastmod>${lm}</lastmod>`,
    changefreq ? `    <changefreq>${changefreq}</changefreq>` : "",
    priority !== undefined ? `    <priority>${priority.toFixed(1)}</priority>` : "",
    "  </url>",
  ]
    .filter(Boolean)
    .join("\n");
}

export async function GET() {
  const now = new Date();

  // Static & evergreen hub pages
  const staticUrls = STATIC_SITEMAP_PATHS.map((p) =>
    url(`${SITE_URL}${p.path}`, now, p.changefreq, p.priority),
  );

  // Category pages — exclude empty categories (noindexed at page level)
  const categories = await prisma.category.findMany({
    where: { articles: { some: { status: "PUBLISHED" } } },
    select: { slug: true },
  });
  const categoryUrls = categories.map((c) =>
    url(`${SITE_URL}/kategori/${c.slug}`, now, "hourly", 0.8),
  );

  // Published articles (up to MAIN_SITEMAP_ARTICLE_LIMIT)
  const articles = await prisma.article.findMany({
    where: { status: "PUBLISHED" },
    select: { slug: true, updatedAt: true },
    orderBy: { publishedAt: "desc" },
    take: MAIN_SITEMAP_ARTICLE_LIMIT,
  });
  const articleUrls = articles.map((a) =>
    url(`${SITE_URL}/berita/${a.slug}`, a.updatedAt, "weekly", 0.6),
  );

  // Tag pages — only tags that meet the page-level indexability threshold
  // (>= MIN_INDEXABLE_TAG_ARTICLES published articles, or hand-tuned override).
  // Prevents advertising thousands of noindexed thin tag hubs in the sitemap.
  const tagsWithCount = await prisma.tag.findMany({
    where: { articles: { some: { status: "PUBLISHED" } } },
    select: {
      slug: true,
      _count: {
        select: {
          articles: { where: { status: "PUBLISHED" } },
        },
      },
    },
  });
  const overrideSet = new Set(INDEXABLE_TAG_OVERRIDE_SLUGS);
  const tagUrls = tagsWithCount
    .filter(
      (t) =>
        overrideSet.has(t.slug) ||
        t._count.articles >= MIN_INDEXABLE_TAG_ARTICLES,
    )
    .map((t) => url(`${SITE_URL}/tag/${t.slug}`, now, "daily", 0.5));

  // Author pages — only real bylines (>= 1 published article). Excludes
  // system/auto-content accounts with empty profiles (thin content).
  const authors = await prisma.user.findMany({
    where: { isActive: true, articles: { some: { status: "PUBLISHED" } } },
    select: { name: true },
  });
  const authorUrls = authors.map((u) =>
    url(`${SITE_URL}/penulis/${slugify(u.name)}`, now, "weekly", 0.4),
  );

  // Topic cluster pages (published only) — guard against missing model
  let topicUrls: string[] = [];
  try {
    // biome-ignore lint: prisma cast until Topic model is in generated client
    const topics = await (prisma as any).topic.findMany({
      where: { isPublished: true },
      select: { slug: true, updatedAt: true },
    }) as { slug: string; updatedAt: Date }[];
    topicUrls = topics.map((t) =>
      url(`${SITE_URL}/topik/${t.slug}`, t.updatedAt, "weekly", 0.7),
    );
  } catch {
    // Topic model may not be available — skip silently
  }

  const allUrls = [
    ...staticUrls,
    ...categoryUrls,
    ...articleUrls,
    ...tagUrls,
    ...authorUrls,
    ...topicUrls,
  ];

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...allUrls,
    "</urlset>",
  ].join("\n");

  return new Response(xml, {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      // s-maxage=600: Cloudflare caches for 10 min. stale-while-revalidate
      // allows serving stale while Next revalidates in background (up to 24h).
      "Cache-Control": "public, s-maxage=600, stale-while-revalidate=86400",
    },
  });
}
