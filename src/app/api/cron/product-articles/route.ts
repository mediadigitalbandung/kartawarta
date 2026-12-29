import { NextRequest } from "next/server";
import {
  errorResponse,
  successResponse,
  verifyCronSecret,
} from "@/lib/api-utils";
import { recordCronRun } from "@/lib/cron-tracker";
import { releaseAdvisoryLock, tryAdvisoryLock } from "@/lib/cron-lock";
import { runDailyProductArticlesCron } from "@/lib/product-article-generator";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * GET/POST /api/cron/product-articles
 *
 * Generates 1 fresh-angle SEO article per day for each active product with
 * `dailyArticleEnabled: true` (max 5/run, WIB date dedup).
 *
 * Recommended schedule: once daily at 08:00 WIB (`0 1 * * *` UTC).
 */
async function handler(request: NextRequest) {
  const started = Date.now();
  const LOCK_KEY = "cron:product-articles";
  let lockAcquired = false;

  try {
    verifyCronSecret(request);
    lockAcquired = await tryAdvisoryLock(LOCK_KEY);
    if (!lockAcquired) {
      return successResponse({ processed: 0, skipped: ["ANOTHER_RUN_IN_PROGRESS"] });
    }

    const result = await runDailyProductArticlesCron();
    await recordCronRun("product-articles", { ok: true, durationMs: Date.now() - started });
    return successResponse({ ...result, durationMs: Date.now() - started });
  } catch (err) {
    await recordCronRun("product-articles", {
      ok: false,
      durationMs: Date.now() - started,
      error: err instanceof Error ? err.message : String(err),
    }).catch(() => {});
    return errorResponse(err);
  } finally {
    if (lockAcquired) {
      await releaseAdvisoryLock(LOCK_KEY).catch(() => {});
    }
  }
}

export async function POST(req: NextRequest) {
  return handler(req);
}

export async function GET(req: NextRequest) {
  return handler(req);
}
