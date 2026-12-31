/**
 * SEO Automation Utilities
 * - Ping Google & Bing when articles are published (IndexNow + Indexing API)
 * - Auto-generate seoTitle & seoDescription from content
 * - Sitemap ping to search engines
 * - Trigger Sorotan generator (non-blocking)
 * - Placeholder for Cloudflare cache purge (implemented in Phase 6)
 */

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { submitUrlToGoogle } from "./seo/google-indexing";
import { pingIndexNow } from "./seo/indexnow";
import { isQuotaError } from "./seo/retry-indexing";
import { generateSorotanIfMissing } from "./seo/sorotan-generator";
import { publishArticleToSocial, autoRenderReelIfEnabled } from "./social/orchestrator";
import { autoDraftTiktokIfEnabled } from "./tiktok/video-generator";
import { purgeCache } from "./cloudflare/purge";
import { invalidateCachePrefix } from "./cache";
import { invalidateInternalStatsCache } from "./stats/internal";
import { sendPushToSubscribers } from "./push/send";

const SITE_URL = process.env.NEXT_PUBLIC_APP_URL || "https://kartawarta.com";

// ─── Ping Search Engines ───────────────────────────────────────────

/** Ping Google & Bing sitemap update (legacy sitemap ping — kept for backward compat).
 *  Also persists `sitemap_last_pinged_at` in SystemSetting so the SEO panel can
 *  show "Sitemap ping terakhir" without us having to re-derive that timestamp
 *  from logs. */
export async function pingSitemaps() {
  const sitemapUrl = encodeURIComponent(`${SITE_URL}/sitemap.xml`);
  const newsSitemapUrl = encodeURIComponent(`${SITE_URL}/sitemap-news.xml`);

  const urls = [
    `https://www.google.com/ping?sitemap=${sitemapUrl}`,
    `https://www.google.com/ping?sitemap=${newsSitemapUrl}`,
    `https://www.bing.com/ping?sitemap=${sitemapUrl}`,
  ];

  await Promise.allSettled(
    urls.map((url) =>
      fetch(url, { method: "GET", signal: AbortSignal.timeout(5000) }).catch(() => {})
    )
  );

  // Best-effort timestamp record. Never fails the ping — if the DB is
  // unreachable the panel just won't show the "last pinged" hint.
  try {
    const now = new Date().toISOString();
    await prisma.systemSetting.upsert({
      where: { key: "sitemap_last_pinged_at" },
      create: { key: "sitemap_last_pinged_at", value: now },
      update: { value: now },
    });
  } catch {
    /* swallow — telemetry only */
  }
}

// ─── Auto-Generate SEO Fields ──────────────────────────────────────

export const SEO_TITLE_MAX_LENGTH = 60;
const SEO_TITLE_BRAND_SUFFIX = " | Kartawarta"; // 13 chars

/** Truncate text cleanly at a word boundary to fit within `maxLength` chars. */
function truncateAtWordBoundary(text: string, maxLength: number): string {
  const clean = text.trim();
  if (clean.length <= maxLength) return clean;
  if (maxLength <= 3) return clean.slice(0, maxLength);
  const slice = clean.slice(0, maxLength - 3);
  const atBoundary = slice.replace(/\s+\S*$/, "").trim();
  const base = atBoundary.length > 0 ? atBoundary : slice.trim();
  return `${base}...`;
}

/** Generate seoTitle from article title (strictly <= 60 chars, append brand when it fits) */
export function generateSeoTitle(title: string): string {
  const clean = title.trim();
  if (clean.length <= SEO_TITLE_MAX_LENGTH - SEO_TITLE_BRAND_SUFFIX.length) {
    return `${clean}${SEO_TITLE_BRAND_SUFFIX}`;
  }
  return truncateAtWordBoundary(clean, SEO_TITLE_MAX_LENGTH);
}

/** Clamp an existing or AI-generated seoTitle strictly to <= 60 chars, or generate from fallbackTitle. */
export function clampSeoTitle(raw: string | null | undefined, fallbackTitle: string): string {
  const clean = (raw || "").trim();
  if (!clean) return generateSeoTitle(fallbackTitle);
  if (clean.length <= SEO_TITLE_MAX_LENGTH) return clean;
  if (clean.endsWith(SEO_TITLE_BRAND_SUFFIX)) {
    const stripped = clean.slice(0, -SEO_TITLE_BRAND_SUFFIX.length).trim();
    if (stripped.length > 0 && stripped.length <= SEO_TITLE_MAX_LENGTH) {
      return stripped;
    }
    if (stripped.length > 0) {
      return truncateAtWordBoundary(stripped, SEO_TITLE_MAX_LENGTH);
    }
  }
  return truncateAtWordBoundary(clean, SEO_TITLE_MAX_LENGTH);
}

/** Generate seoDescription from excerpt or content (max 155 chars) */
export function generateSeoDescription(excerpt: string | null, content: string): string {
  // Prefer excerpt
  if (excerpt && excerpt.trim().length > 20) {
    const clean = excerpt.trim();
    if (clean.length <= 155) return clean;
    return clean.substring(0, 152).replace(/\s+\S*$/, "") + "...";
  }
  // Fallback: strip HTML from content
  const text = content
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= 155) return text;
  return text.substring(0, 152).replace(/\s+\S*$/, "") + "...";
}

// ─── Canonical Slug Check ──────────────────────────────────────────

/** Ensure slug doesn't have issues */
export function validateSlug(slug: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) && slug.length <= 100;
}

// ─── All-in-one: call after publish ────────────────────────────────

interface PublishChainSummary {
  url: string;
  googleIndexing: { ok: boolean; error?: string };
  indexNow: { ok: boolean; error?: string };
  sorotan: { ok: boolean; error?: string };
  social: { ok: boolean; error?: string; platforms?: string[] };
  cloudflare: { ok: boolean; purgedCount?: number; error?: string };
  push: { ok: boolean; sent?: number; failed?: number; skipped?: number; error?: string };
}

/**
 * Invoked after an article transitions to PUBLISHED.
 *
 * Fan-out (non-blocking, Promise.allSettled):
 *   1. Google Indexing API submit
 *   2. IndexNow ping (Bing/Yandex/...)
 *   3. Sorotan generator (if missing)
 *   4. Cloudflare cache purge — Phase 6 (placeholder)
 *
 * The function is fire-and-forget from the caller's perspective: it never
 * throws, and updates `Article.indexStatus` / `lastIndexedAt` when Google
 * accepts the URL.
 *
 * `articleId` is optional for backward compatibility with existing callers
 * that only have the slug. When omitted, the Sorotan step and the status
 * update are looked up by slug.
 */
export async function onArticlePublished(
  slug: string,
  articleId?: string,
): Promise<void> {
  const url = `${SITE_URL}/berita/${slug}`;

  // Resolve articleId if caller didn't pass it — needed for Sorotan + status
  let resolvedId = articleId;
  let categorySlug: string | null = null;
  let articleTitle: string = slug;
  let articleExcerpt: string | null = null;
  let articleContent = "";
  let articleSeoTitle: string | null = null;
  let articleSeoDescription: string | null = null;
  if (!resolvedId) {
    try {
      const article = await prisma.article.findUnique({
        where: { slug },
        select: {
          id: true,
          title: true,
          excerpt: true,
          content: true,
          seoTitle: true,
          seoDescription: true,
          category: { select: { slug: true } },
        },
      });
      resolvedId = article?.id;
      categorySlug = article?.category.slug ?? null;
      if (article) {
        articleTitle = article.title;
        articleExcerpt = article.excerpt ?? null;
        articleContent = article.content;
        articleSeoTitle = article.seoTitle;
        articleSeoDescription = article.seoDescription;
      }
    } catch {
      // DB unreachable — continue with indexing-only path
    }
  } else {
    try {
      const article = await prisma.article.findUnique({
        where: { id: resolvedId },
        select: {
          title: true,
          excerpt: true,
          content: true,
          seoTitle: true,
          seoDescription: true,
          category: { select: { slug: true } },
        },
      });
      categorySlug = article?.category.slug ?? null;
      if (article) {
        articleTitle = article.title;
        articleExcerpt = article.excerpt ?? null;
        articleContent = article.content;
        articleSeoTitle = article.seoTitle;
        articleSeoDescription = article.seoDescription;
      }
    } catch {
      // ignore
    }
  }

  // Safety net: ensure every published article has seoTitle (<= 60) and seoDescription
  // regardless of which publish path invoked onArticlePublished().
  if (resolvedId && (!articleSeoTitle?.trim() || !articleSeoDescription?.trim())) {
    try {
      await prisma.article.update({
        where: { id: resolvedId },
        data: {
          ...(!articleSeoTitle?.trim() && { seoTitle: generateSeoTitle(articleTitle) }),
          ...(!articleSeoDescription?.trim() && {
            seoDescription: generateSeoDescription(articleExcerpt, articleContent),
          }),
        },
      });
    } catch {
      // non-fatal — continue SEO/indexing fan-out
    }
  }

  // Invalidate Next.js ISR caches so the new article surfaces on the homepage,
  // its slug page, the berita listing, and its category index immediately
  // (otherwise readers wait up to `revalidate` seconds for the homepage to
  // refresh, which is what made "Berita Terkini" look stale).
  try {
    revalidatePath("/");
    revalidatePath("/berita");
    revalidatePath(`/berita/${slug}`);
    if (categorySlug) revalidatePath(`/kategori/${categorySlug}`);
  } catch {
    // revalidatePath is only valid in route handler / server action context.
    // If invoked outside one (e.g. background job), just skip — the next
    // request will refresh per `export const revalidate = ...`.
  }

  // In-process cache (src/lib/cache.ts) holds homepage / trending data
  // independently from Next.js ISR. Drop those keys so readers see the
  // new article on the next request, not after the in-process TTL expires.
  // Also drop the internal-stats cache (src/lib/stats/internal.ts) so the
  // /panel/statistik dashboard reflects the new article immediately —
  // otherwise editors see stale "Artikel Terbit (Periode)" numbers for up
  // to 5 minutes after a publish.
  try {
    invalidateCachePrefix("home:");
    invalidateCachePrefix("trending:");
    invalidateInternalStatsCache();
  } catch {
    /* swallow */
  }

  // URLs to notify — article page, homepage, news sitemap, category page.
  const indexNowUrls = [
    url,
    `${SITE_URL}/`,
    `${SITE_URL}/sitemap-news.xml`,
    ...(categorySlug ? [`${SITE_URL}/kategori/${categorySlug}`] : []),
  ];

  // URLs to purge from Cloudflare — article, homepage, berita list, sitemaps, category
  const purgeUrls = [
    url,
    `${SITE_URL}/`,
    `${SITE_URL}/berita`,
    `${SITE_URL}/sitemap.xml`,
    `${SITE_URL}/sitemap-news.xml`,
    ...(categorySlug ? [`${SITE_URL}/kategori/${categorySlug}`] : []),
  ];

  const [googleRes, indexNowRes, socialRes, cloudflareRes, pushRes] = await Promise.allSettled([
    submitUrlToGoogle(url, "URL_UPDATED"),
    pingIndexNow(indexNowUrls),
    resolvedId ? publishArticleToSocial(resolvedId) : Promise.resolve({ results: [] }),
    purgeCache(purgeUrls),
    sendPushToSubscribers(
      {
        title: articleTitle,
        body: articleExcerpt || articleTitle,
        url,
        icon: "/icons/icon-192.png",
        tag: resolvedId || slug,
      },
      { categorySlug: categorySlug ?? undefined },
    ),
  ]);

  // Best-effort, non-blocking: ensure every published article receives all
  // 10 Sorotan angles, and auto-generate an Instagram Reel draft when enabled.
  // Kept OUT of the awaited Promise.allSettled above so publish latency stays low.
  if (resolvedId) {
    void generateSorotanIfMissing(resolvedId);
    void autoRenderReelIfEnabled(resolvedId);
    void autoDraftTiktokIfEnabled(resolvedId);
  }

  const summary: PublishChainSummary = {
    url,
    googleIndexing:
      googleRes.status === "fulfilled"
        ? { ok: googleRes.value.success, error: googleRes.value.error }
        : { ok: false, error: String(googleRes.reason) },
    indexNow:
      indexNowRes.status === "fulfilled"
        ? { ok: indexNowRes.value.success, error: indexNowRes.value.error }
        : { ok: false, error: String(indexNowRes.reason) },
    sorotan: { ok: true },
    social:
      socialRes.status === "fulfilled"
        ? {
            ok: true,
            platforms:
              "results" in socialRes.value
                ? socialRes.value.results.map(
                    (r) => `${r.platform}:${r.status}${r.error ? `(${r.error})` : ""}`,
                  )
                : undefined,
          }
        : { ok: false, error: String(socialRes.reason) },
    cloudflare:
      cloudflareRes.status === "fulfilled"
        ? { ok: cloudflareRes.value.success, purgedCount: cloudflareRes.value.purgedCount, error: cloudflareRes.value.error }
        : { ok: false, error: String(cloudflareRes.reason) },
    push:
      pushRes.status === "fulfilled"
        ? { ok: true, sent: pushRes.value.sent, failed: pushRes.value.failed, skipped: pushRes.value.skipped }
        : { ok: false, error: String(pushRes.reason) },
  };

  // Update Article.indexStatus based on Google Indexing result.
  // When Google's daily quota is reached (QUOTA_EXCEEDED_DAILY / 429), keep
  // status as "pending" instead of "failed" so the retry cron picks it up
  // cleanly without triggering false "Indexing gagal" warnings.
  if (resolvedId) {
    const quotaDeferred =
      !summary.googleIndexing.ok && isQuotaError(summary.googleIndexing.error);
    try {
      await prisma.article.update({
        where: { id: resolvedId },
        data: {
          indexStatus: summary.googleIndexing.ok
            ? "submitted"
            : quotaDeferred
              ? "pending"
              : "failed",
          indexLastError: summary.googleIndexing.ok
            ? null
            : quotaDeferred
              ? "QUOTA_EXCEEDED_DAILY"
              : (summary.googleIndexing.error ?? "Unknown error").slice(0, 500),
          lastIndexedAt: new Date(),
        },
      });
    } catch {
      // swallow
    }

    // Audit log entry — non-blocking.
    try {
      await prisma.auditLog.create({
        data: {
          userId: null, // system actor — AuditLog.userId is nullable
          action: "ARTICLE_PUBLISHED_SEO_CHAIN",
          entity: "article",
          entityId: resolvedId,
          detail: JSON.stringify(summary),
        },
      });
    } catch {
      // swallow — AuditLog requires a valid user FK; 'system' may not exist.
    }
  }
}

// ─── All-in-one: call after unpublish / archive / delete ───────────

/**
 * Invoked when a PUBLISHED article transitions out of PUBLISHED status
 * (takedown → DRAFT, archive, or permanent delete).
 *
 * Side effects (fan-out via Promise.allSettled, never throws):
 *   1. revalidatePath (Next.js ISR) for article URL, homepage, category
 *   2. In-process cache invalidation (home: + trending: prefixes)
 *   3. Cloudflare cache purge for article URL + surrounding pages
 *   4. Google Indexing URL_DELETED (only when permanent=true — hard delete)
 *
 * @param permanent - true for hard DELETE (submit URL_DELETED to Google).
 *                    false for archive/takedown (article may be re-published).
 */
export async function onArticleUnpublished(params: {
  articleId: string;
  slug: string;
  categorySlug: string;
  permanent?: boolean;
}): Promise<void> {
  const { articleId, slug, categorySlug, permanent = false } = params;
  const url = `${SITE_URL}/berita/${slug}`;

  // 1. ISR cache invalidation
  try {
    revalidatePath("/");
    revalidatePath("/berita");
    revalidatePath(`/berita/${slug}`);
    if (categorySlug) revalidatePath(`/kategori/${categorySlug}`);
  } catch {
    // revalidatePath only valid in route handler context.
  }

  // 2. In-process cache invalidation
  try {
    invalidateCachePrefix("home:");
    invalidateCachePrefix("trending:");
    invalidateInternalStatsCache();
  } catch {
    /* swallow */
  }

  // URLs to purge from Cloudflare
  const purgeUrls = [
    url,
    `${SITE_URL}/`,
    `${SITE_URL}/berita`,
    `${SITE_URL}/sitemap.xml`,
    `${SITE_URL}/sitemap-news.xml`,
    ...(categorySlug ? [`${SITE_URL}/kategori/${categorySlug}`] : []),
  ];

  // 3 + 4 + 5. Cloudflare purge + IndexNow ping + conditional Google URL_DELETED
  const [cloudflareRes, indexNowRes, googleRes] = await Promise.allSettled([
    purgeCache(purgeUrls),
    pingIndexNow([url]),
    permanent
      ? submitUrlToGoogle(url, "URL_DELETED")
      : Promise.resolve(null),
  ]);

  // Audit log — system actor (userId = null since AuditLog.userId is nullable)
  try {
    await prisma.auditLog.create({
      data: {
        userId: null,
        action: permanent ? "ARTICLE_DELETED_SEO_CHAIN" : "ARTICLE_UNPUBLISHED_SEO_CHAIN",
        entity: "article",
        entityId: articleId,
        detail: JSON.stringify({
          url,
          permanent,
          cloudflare:
            cloudflareRes.status === "fulfilled"
              ? { ok: cloudflareRes.value.success, purgedCount: cloudflareRes.value.purgedCount }
              : { ok: false, error: String(cloudflareRes.reason) },
          indexNow:
            indexNowRes.status === "fulfilled"
              ? { ok: indexNowRes.value.success, error: indexNowRes.value.error }
              : { ok: false, error: String(indexNowRes.reason) },
          googleIndexing: permanent
            ? googleRes.status === "fulfilled"
              ? googleRes.value !== null
                ? { ok: googleRes.value.success, error: googleRes.value.error }
                : { ok: true }
              : { ok: false, error: String((googleRes as PromiseRejectedResult).reason) }
            : null,
        }),
      },
    });
  } catch {
    // swallow
  }
}
