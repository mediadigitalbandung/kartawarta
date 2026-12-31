/**
 * Shared retry logic for Google Indexing API + IndexNow.
 * Used by both cron (`GET /api/seo/ping`) and admin UI (`POST /api/seo/retry-failed`).
 *
 * Only retries PUBLISHED articles with `indexStatus IN ('failed', 'pending', null)`.
 * Stops immediately on `QUOTA_EXCEEDED_DAILY` / 429 so remaining rows stay
 * queued as `pending` rather than being overwritten as hard failures.
 */

import { prisma } from "@/lib/prisma";
import { submitUrlToGoogle } from "@/lib/seo/google-indexing";
import { pingIndexNow } from "@/lib/seo/indexnow";

const SITE_URL =
  process.env.NEXT_PUBLIC_APP_URL || "https://kartawarta.com";
export const DEFAULT_RETRY_BATCH = 50;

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
    processed: number;
    succeeded: number;
    failed: number;
    skippedReason: string;
  };
  indexNow: { success: boolean; error?: string };
}

export async function retryPendingAndFailedArticles(
  limit = DEFAULT_RETRY_BATCH,
): Promise<RetryIndexingSummary> {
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

  let succeeded = 0;
  let failed = 0;
  let deferredQuota = 0;
  let processed = 0;
  let quotaHit = false;

  for (const a of articles) {
    const url = `${SITE_URL}/berita/${a.slug}`;
    const r = await submitUrlToGoogle(url, "URL_UPDATED");
    if (!r.success && isQuotaError(r.error)) {
      // Keep this row & all remaining rows in `pending` so the next run picks them up
      // without showing scary "failed" alerts.
      deferredQuota++;
      quotaHit = true;
      try {
        await prisma.article.update({
          where: { id: a.id },
          data: {
            indexStatus: "pending",
            indexLastError: "QUOTA_EXCEEDED_DAILY",
          },
        });
      } catch {
        /* ignore */
      }
      break;
    }

    processed++;
    if (r.success) succeeded++;
    else failed++;

    try {
      await prisma.article.update({
        where: { id: a.id },
        data: {
          indexStatus: r.success ? "submitted" : "failed",
          indexLastError: r.success ? null : (r.error ?? "Unknown error").slice(0, 500),
          lastIndexedAt: new Date(),
        },
      });
    } catch {
      /* ignore */
    }
  }

  // Even if Google's quota is exhausted, IndexNow still accepts pings.
  const urls = articles.map((a) => `${SITE_URL}/berita/${a.slug}`);
  const indexNow = urls.length > 0 ? await pingIndexNow(urls) : { success: true };

  return {
    articles: {
      found: articles.length,
      processed,
      succeeded,
      failed,
      deferredQuota,
      ...(quotaHit ? { stoppedEarly: "QUOTA_EXCEEDED_DAILY" } : {}),
    },
    sorotan: {
      processed: 0,
      succeeded: 0,
      failed: 0,
      skippedReason: "noindexed",
    },
    indexNow,
  };
}
