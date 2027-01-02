/**
 * Shared retry logic for Google Indexing API + IndexNow.
 * Used by both cron (`GET /api/seo/ping`) and admin UI (`POST /api/seo/retry-failed`).
 *
 * Priority order:
 *   1. PUBLISHED Articles with `indexStatus IN ('failed', 'pending', null)` (always first!)
 *   2. Quality-approved, indexable Sorotan (`getIndexableSorotanEntries()`, `index, follow`)
 *      with `indexStatus IN ('failed', 'pending', null)` — using leftover daily quota while
 *      leaving headroom reserved for brand-new breaking articles.
 *   3. Oldest PUBLISHED Articles whose `lastIndexedAt` is >30 days ago (only once Priority 1
 *      and Priority 2 queues are completely empty, so idle quota keeps refreshing old news).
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
// Keep daily headroom (~20 req) exclusively for brand-new published Articles.
// In the final hour before Google's midnight Pacific Time reset (23:00–23:59 PT,
// i.e. 14:00–14:59 WIB in PST / 13:00–13:59 WIB in PDT), unlock the full 200/day
// cap so unused quota is spent on pending main articles first, then approved Sorotan.
const DAILY_NORMAL_CAP = 180;
const DAILY_PRERESET_CAP = 200;
const PER_RUN_SOROTAN_CAP = 35;
const PER_RUN_REFRESH_CAP = 15;

export function isPreResetWindow(now = new Date()): boolean {
  const ptHourStr = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    hour: "numeric",
    hour12: false,
  }).format(now);
  const ptHour = Number.parseInt(ptHourStr, 10) % 24;
  return ptHour === 23;
}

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
  refreshedArticles?: {
    found: number;
    processed: number;
    succeeded: number;
    failed: number;
    deferredQuota: number;
  };
  preResetSweep: boolean;
  dailyCap: number;
  indexNow: { success: boolean; error?: string };
}

export async function retryPendingAndFailedArticles(
  limit = DEFAULT_RETRY_BATCH,
): Promise<RetryIndexingSummary> {
  const preResetSweep = isPreResetWindow();
  const dailyCap = preResetSweep ? DAILY_PRERESET_CAP : DAILY_NORMAL_CAP;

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
    const dailyHeadroom = Math.max(0, dailyCap - (artLast24h + sorLast24h));
    const sorLimit = Math.min(remainingBatch, PER_RUN_SOROTAN_CAP, dailyHeadroom);

    if (approvedEntries.length === 0) {
      sorSkippedReason = "no-approved-sorotan";
    } else if (sorLimit <= 0) {
      sorSkippedReason = `reserved-for-articles (24h used=${artLast24h + sorLast24h}/${dailyCap})`;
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

  // ── Priority 3: Refresh oldest PUBLISHED Articles (>30d) when queues empty ─
  let refFound = 0;
  let refProcessed = 0;
  let refSucceeded = 0;
  let refFailed = 0;
  let refDeferred = 0;
  const remainingAfterSorotan = Math.max(0, limit - artProcessed - sorProcessed);
  if (!quotaHit && !sorStoppedEarly && sorFound === 0 && remainingAfterSorotan > 0) {
    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [artLast24h, sorLast24h] = await Promise.all([
      prisma.article.count({
        where: { status: "PUBLISHED", lastIndexedAt: { gte: since24h } },
      }),
      prisma.sorotan.count({
        where: { indexStatus: "submitted", lastIndexedAt: { gte: since24h } },
      }),
    ]);
    const refreshHeadroom = Math.max(0, dailyCap - (artLast24h + sorLast24h));
    const refreshLimit = Math.min(remainingAfterSorotan, PER_RUN_REFRESH_CAP, refreshHeadroom);
    if (refreshLimit > 0) {
      const olderThan30d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      const staleArts = await prisma.article.findMany({
        where: {
          status: "PUBLISHED",
          indexStatus: "submitted",
          lastIndexedAt: { lt: olderThan30d },
        },
        orderBy: { lastIndexedAt: "asc" },
        take: refreshLimit,
        select: { id: true, slug: true },
      });
      refFound = staleArts.length;
      for (const a of staleArts) {
        const url = `${SITE_URL}/berita/${a.slug}`;
        pingUrls.push(url);
        const r = await submitUrlToGoogle(url, "URL_UPDATED");
        if (!r.success && isQuotaError(r.error)) {
          refDeferred++;
          break;
        }
        refProcessed++;
        if (r.success) refSucceeded++;
        else refFailed++;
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
    }
  }

  // Send all touched URLs (Articles first, then approved Sorotan, then refreshed Articles) to IndexNow too.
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
    refreshedArticles: {
      found: refFound,
      processed: refProcessed,
      succeeded: refSucceeded,
      failed: refFailed,
      deferredQuota: refDeferred,
    },
    preResetSweep,
    dailyCap,
    indexNow,
  };
}
