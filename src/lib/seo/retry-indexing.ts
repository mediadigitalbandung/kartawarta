/**
 * Shared retry logic for Google Indexing API + IndexNow.
 * Used by both cron (`GET /api/seo/ping`) and admin UI (`POST /api/seo/retry-failed`).
 *
 * Priority order:
 *   1. PUBLISHED Articles with `indexStatus IN ('failed', 'pending', null)` (always first!)
 *   2. Quality-approved, indexable Sorotan (`getIndexableSorotanEntries()`, `index, follow`)
 *      with `indexStatus IN ('failed', 'pending', null)` — using leftover daily quota while
 *      leaving headroom reserved for brand-new breaking articles.
 *
 * Stops immediately on `QUOTA_EXCEEDED_DAILY` / 429 so remaining rows stay
 * queued as `pending` rather than being overwritten as hard failures.
 */

import { prisma } from "@/lib/prisma";
import { submitUrlToGoogle } from "@/lib/seo/google-indexing";
import { pingIndexNow } from "@/lib/seo/indexnow";
import { getIndexableSorotanEntries } from "@/lib/seo/sorotan-quality";

const SITE_URL =
  process.env.NEXT_PUBLIC_APP_URL || "https://kartawarta.com";
export const DEFAULT_RETRY_BATCH = 50;
// Keep daily headroom (~50 req) exclusively for brand-new published Articles.
const DAILY_SOROTAN_TOTAL_CAP = 150;
const PER_RUN_SOROTAN_CAP = 25;

export function isQuotaError(error?: string | null): boolean {
  if (!error) return false;
  return /QUOTA_EXCEEDED_DAILY|Quota exceeded|429|rate limit/i.test(error);
}

export interface RetryIndexingSummary {
  articles: {
    found: number;
    processed: number;
    succeeded: number;
    failed: number;
    deferredQuota: number;
    stoppedEarly?: string;
  };
  sorotan: {
    approvedTotal: number;
    found: number;
    processed: number;
    succeeded: number;
    failed: number;
    deferredQuota: number;
    skippedReason?: string;
    stoppedEarly?: string;
  };
  indexNow: { success: boolean; error?: string };
}

export async function retryPendingAndFailedArticles(
  limit = DEFAULT_RETRY_BATCH,
): Promise<RetryIndexingSummary> {
  // ── Priority 1: Main PUBLISHED Articles ──────────────────────────────────
  const articles = await prisma.article.findMany({
    where: {
      status: "PUBLISHED",
      OR: [
        { indexStatus: "failed" },
        { indexStatus: "pending" },
        { indexStatus: null },
      ],
    },
    orderBy: [
      { lastIndexedAt: { sort: "asc", nulls: "first" } },
      { publishedAt: "desc" },
    ],
    take: limit,
    select: { id: true, slug: true },
  });

  let artSucceeded = 0;
  let artFailed = 0;
  let artDeferred = 0;
  let artProcessed = 0;
  let quotaHit = false;
  const pingUrls: string[] = [];

  for (const a of articles) {
    const url = `${SITE_URL}/berita/${a.slug}`;
    pingUrls.push(url);
    const r = await submitUrlToGoogle(url, "URL_UPDATED");
    if (!r.success && isQuotaError(r.error)) {
      artDeferred++;
      quotaHit = true;
      await prisma.article
        .update({
          where: { id: a.id },
          data: {
            indexStatus: "pending",
            indexLastError: "QUOTA_EXCEEDED_DAILY",
          },
        })
        .catch(() => {});
      break;
    }

    artProcessed++;
    if (r.success) artSucceeded++;
    else artFailed++;

    await prisma.article
      .update({
        where: { id: a.id },
        data: {
          indexStatus: r.success ? "submitted" : "failed",
          indexLastError: r.success ? null : (r.error ?? "Unknown error").slice(0, 500),
          lastIndexedAt: new Date(),
        },
      })
      .catch(() => {});
  }

  // ── Priority 2: Indexable Sorotan (only when Articles don't fill batch) ─
  let approvedTotal = 0;
  let sorFound = 0;
  let sorProcessed = 0;
  let sorSucceeded = 0;
  let sorFailed = 0;
  let sorDeferred = 0;
  let sorSkippedReason: string | undefined;
  let sorStoppedEarly: string | undefined;

  const remainingBatch = Math.max(0, limit - artProcessed);
  if (quotaHit) {
    sorSkippedReason = "quota-exhausted-by-articles";
  } else if (remainingBatch <= 0) {
    sorSkippedReason = "batch-filled-by-articles";
  } else {
    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [artLast24h, sorLast24h, approvedEntries] = await Promise.all([
      prisma.article.count({
        where: { status: "PUBLISHED", lastIndexedAt: { gte: since24h } },
      }),
      prisma.sorotan.count({
        where: { indexStatus: "submitted", lastIndexedAt: { gte: since24h } },
      }),
      getIndexableSorotanEntries(),
    ]);
    approvedTotal = approvedEntries.length;
    const dailyHeadroom = Math.max(0, DAILY_SOROTAN_TOTAL_CAP - (artLast24h + sorLast24h));
    const sorLimit = Math.min(remainingBatch, PER_RUN_SOROTAN_CAP, dailyHeadroom);

    if (approvedEntries.length === 0) {
      sorSkippedReason = "no-approved-sorotan";
    } else if (sorLimit <= 0) {
      sorSkippedReason = `reserved-for-articles (24h used=${artLast24h + sorLast24h}/${DAILY_SOROTAN_TOTAL_CAP})`;
    } else {
      const approvedSlugs = approvedEntries.map((e) => e.slug);
      const sorotanRows = await prisma.sorotan.findMany({
        where: {
          slug: { in: approvedSlugs },
          article: { status: "PUBLISHED" },
          OR: [
            { indexStatus: "failed" },
            { indexStatus: "pending" },
            { indexStatus: null },
          ],
        },
        orderBy: [
          { lastIndexedAt: { sort: "asc", nulls: "first" } },
          { updatedAt: "desc" },
        ],
        take: sorLimit,
        select: { id: true, slug: true },
      });
      sorFound = sorotanRows.length;

      if (sorotanRows.length === 0) {
        sorSkippedReason = "all-approved-sorotan-submitted";
      } else {
        for (const s of sorotanRows) {
          const url = `${SITE_URL}/sorotan/${s.slug}`;
          pingUrls.push(url);
          const r = await submitUrlToGoogle(url, "URL_UPDATED");
          if (!r.success && isQuotaError(r.error)) {
            sorDeferred++;
            sorStoppedEarly = "QUOTA_EXCEEDED_DAILY";
            await prisma.sorotan
              .update({
                where: { id: s.id },
                data: {
                  indexStatus: "pending",
                  indexLastError: "QUOTA_EXCEEDED_DAILY",
                },
              })
              .catch(() => {});
            break;
          }

          sorProcessed++;
          if (r.success) sorSucceeded++;
          else sorFailed++;

          await prisma.sorotan
            .update({
              where: { id: s.id },
              data: {
                indexStatus: r.success ? "submitted" : "failed",
                indexLastError: r.success ? null : (r.error ?? "Unknown error").slice(0, 500),
                lastIndexedAt: new Date(),
              },
            })
            .catch(() => {});
        }
      }
    }
  }

  // Send all touched URLs (Articles first, then approved Sorotan) to IndexNow too.
  const indexNow = pingUrls.length > 0 ? await pingIndexNow(pingUrls) : { success: true };

  return {
    articles: {
      found: articles.length,
      processed: artProcessed,
      succeeded: artSucceeded,
      failed: artFailed,
      deferredQuota: artDeferred,
      ...(quotaHit ? { stoppedEarly: "QUOTA_EXCEEDED_DAILY" } : {}),
    },
    sorotan: {
      approvedTotal,
      found: sorFound,
      processed: sorProcessed,
      succeeded: sorSucceeded,
      failed: sorFailed,
      deferredQuota: sorDeferred,
      ...(sorSkippedReason ? { skippedReason: sorSkippedReason } : {}),
      ...(sorStoppedEarly ? { stoppedEarly: sorStoppedEarly } : {}),
    },
    indexNow,
  };
}
