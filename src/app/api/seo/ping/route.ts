/**
 * GET /api/seo/ping
 *
 * Cron endpoint: retry published Articles that have indexStatus='failed'
 * (and pending/null records that haven't been attempted yet). Protected by
 * `Authorization: Bearer ${CRON_SECRET}`.
 *
 * NOTE: Sorotan pages are intentionally NOT submitted — they are AI
 * re-framings marked `noindex, follow` (and removed from sitemaps), so
 * submitting them to Google Indexing API / IndexNow only wastes quota.
 *
 * For each candidate Article URL:
 *  1. Submit to Google Indexing API (oldest/unattempted first — NULLS FIRST)
 *  2. Stop immediately on QUOTA_EXCEEDED_DAILY without overwriting remaining rows
 *  3. Update indexStatus / indexLastError / lastIndexedAt
 *  4. Ping IndexNow (single batch at the end)
 *
 * Recommend invocation: every 12 hours.
 */

import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { errorResponse, successResponse, verifyCronSecret } from "@/lib/api-utils";
import { submitUrlToGoogle } from "@/lib/seo/google-indexing";
import { pingIndexNow } from "@/lib/seo/indexnow";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const SITE_URL =
  process.env.NEXT_PUBLIC_APP_URL || "https://kartawarta.com";
const BATCH_ARTICLES = 50;

export async function GET(req: NextRequest) {
  try {
    verifyCronSecret(req);

    // ----- Articles: prioritize never-attempted (NULLS FIRST), then oldest failed/pending -----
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
      take: BATCH_ARTICLES,
      select: { id: true, slug: true },
    });

    const articleResults: Array<{
      id: string;
      url: string;
      success: boolean;
      error?: string;
    }> = [];
    let quotaHit = false;

    for (const a of articles) {
      const url = `${SITE_URL}/berita/${a.slug}`;
      const r = await submitUrlToGoogle(url, "URL_UPDATED");
      if (!r.success && r.error === "QUOTA_EXCEEDED_DAILY") {
        // Stop immediately so remaining articles keep their original status/timestamp
        // and stay at the front of the queue for the next day.
        quotaHit = true;
        break;
      }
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
        // ignore
      }
      articleResults.push({
        id: a.id,
        url,
        success: r.success,
        error: r.error,
      });
    }

    // Single IndexNow batch for the articles processed this run.
    // Even if Google's daily quota is exhausted, IndexNow still accepts pings.
    const urls = articles.map((a) => `${SITE_URL}/berita/${a.slug}`);
    const indexNow = urls.length > 0 ? await pingIndexNow(urls) : { success: true };

    const articleSucceeded = articleResults.filter((r) => r.success).length;

    return successResponse({
      articles: {
        processed: articleResults.length,
        succeeded: articleSucceeded,
        failed: articleResults.length - articleSucceeded,
        ...(quotaHit ? { stoppedEarly: "QUOTA_EXCEEDED_DAILY" } : {}),
      },
      sorotan: {
        processed: 0,
        succeeded: 0,
        failed: 0,
        skippedReason: "noindexed",
      },
      indexNow,
    });
  } catch (err) {
    return errorResponse(err);
  }
}
