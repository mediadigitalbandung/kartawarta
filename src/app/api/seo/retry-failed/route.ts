/**
 * POST /api/seo/retry-failed
 *
 * Admin button endpoint: retries ONLY published articles with
 * `indexStatus IN ('failed', 'pending', null)` (max 50 per click).
 * Unlike `POST /api/seo/bulk-reindex`, this never touches already-`submitted`
 * articles and therefore protects the 200/day Google Indexing API quota.
 *
 * Auth: SUPER_ADMIN | CHIEF_EDITOR
 */

import { NextRequest } from "next/server";
import { errorResponse, logAudit, requireRole, successResponse } from "@/lib/api-utils";
import { retryPendingAndFailedArticles } from "@/lib/seo/retry-indexing";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  try {
    const session = await requireRole(["SUPER_ADMIN", "CHIEF_EDITOR"]);
    const summary = await retryPendingAndFailedArticles(50);

    const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? undefined;
    await logAudit(
      session.user.id,
      "SEO_RETRY_FAILED",
      "Article",
      "batch",
      JSON.stringify(summary.articles),
      ip,
    );

    const { found, succeeded, failed, stoppedEarly } = summary.articles;
    let message =
      found === 0
        ? "Tidak ada artikel failed/pending yang perlu di-retry."
        : `${succeeded} dari ${found} artikel berhasil dikirim ulang ke Google Indexing.`;
    if (failed > 0) message += ` (${failed} gagal)`;
    if (stoppedEarly) {
      message += " Dihentikan sementara karena kuota harian Google penuh.";
    }

    return successResponse({ ...summary, message });
  } catch (err) {
    return errorResponse(err);
  }
}
