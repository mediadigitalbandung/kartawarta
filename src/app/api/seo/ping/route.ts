/**
 * GET /api/seo/ping
 *
 * Cron endpoint: retry published Articles that have indexStatus='failed'
 * (and pending/null records that haven't been attempted yet). Protected by
 * `Authorization: Bearer ${CRON_SECRET}`.
 *
 * Recommend invocation: every 2 hours (catches daily quota resets promptly).
 */

import { NextRequest } from "next/server";
import { errorResponse, successResponse, verifyCronSecret } from "@/lib/api-utils";
import { retryPendingAndFailedArticles } from "@/lib/seo/retry-indexing";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  try {
    verifyCronSecret(req);
    const summary = await retryPendingAndFailedArticles(50);
    return successResponse(summary);
  } catch (err) {
    return errorResponse(err);
  }
}
