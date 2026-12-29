import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  errorResponse,
  successResponse,
  verifyCronSecret,
} from "@/lib/api-utils";
import { recordCronRun } from "@/lib/cron-tracker";
import { releaseAdvisoryLock, tryAdvisoryLock } from "@/lib/cron-lock";
import { checkTiktokAntiBanGuard, publishTiktokContent } from "@/lib/tiktok/client";

export const dynamic = "force-dynamic";
export const maxDuration = 180;

/**
 * GET/POST /api/cron/tiktok-publish
 *
 * Publishes at most ONE due `SCHEDULED` TikTokContent per invocation while
 * enforcing TikTok anti-ban limits (max/hour, max/24h, min gap, quiet hours WIB).
 *
 * Recommended schedule: every 10–15 minutes.
 */
async function handler(request: NextRequest) {
  const started = Date.now();
  const LOCK_KEY = "cron:tiktok-publish";
  let lockAcquired = false;

  try {
    verifyCronSecret(request);
    lockAcquired = await tryAdvisoryLock(LOCK_KEY);
    if (!lockAcquired) {
      return successResponse({ processed: 0, skipped: "ANOTHER_RUN_IN_PROGRESS" });
    }

    const guard = await checkTiktokAntiBanGuard();
    if (!guard.allowed) {
      await recordCronRun("tiktok-publish", { ok: true, durationMs: Date.now() - started });
      return successResponse({ processed: 0, held: guard.reason });
    }

    const candidate = await prisma.tiktokContent.findFirst({
      where: {
        status: "SCHEDULED",
        scheduledAt: { lte: new Date() },
        outputUrl: { not: null },
        accountId: { not: null },
      },
      orderBy: { scheduledAt: "asc" },
      select: { id: true, title: true },
    });

    if (!candidate) {
      await recordCronRun("tiktok-publish", { ok: true, durationMs: Date.now() - started });
      return successResponse({ processed: 0, message: "No scheduled TikTok video due" });
    }

    const result = await publishTiktokContent(candidate.id, { bypassAntiBan: true });
    await recordCronRun("tiktok-publish", { ok: true, durationMs: Date.now() - started });
    return successResponse({
      processed: 1,
      id: candidate.id,
      title: candidate.title,
      ...result,
    });
  } catch (err) {
    await recordCronRun("tiktok-publish", {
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
