import { NextRequest } from "next/server";
import path from "node:path";
import { stat } from "node:fs/promises";
import { prisma } from "@/lib/prisma";
import {
  errorResponse,
  successResponse,
  verifyCronSecret,
} from "@/lib/api-utils";
import { recordCronRun } from "@/lib/cron-tracker";
import { releaseAdvisoryLock, tryAdvisoryLock } from "@/lib/cron-lock";
import {
  checkAntiBanGuard,
  getAntiBanSettings,
  getMetaTokenCooldown,
  getSocialRateUsage,
} from "@/lib/social/anti-ban";
import { approveDraft } from "@/lib/social/orchestrator";

export const dynamic = "force-dynamic";
export const maxDuration = 180;

const PLATFORMS = ["INSTAGRAM", "FACEBOOK", "THREADS"] as const;
type QueuePlatform = (typeof PLATFORMS)[number];

// Keep headroom strictly reserved for brand-new fresh articles publishing immediately.
const RESERVE_PER_HOUR = 1;
const RESERVE_PER_DAY = 5;
// Never auto-publish stale news older than 7 days from the backlog.
const MAX_BACKLOG_AGE_DAYS = 7;

interface PlatformQueueResult {
  platform: QueuePlatform;
  status: "PUBLISHED" | "SKIPPED" | "HELD" | "FAILED" | "EMPTY";
  postId?: string;
  articleId?: string;
  externalId?: string;
  reason?: string;
  deduped?: number;
}

async function localImageExists(imageUrl: string): Promise<boolean> {
  try {
    const parsed = new URL(imageUrl, "https://kartawarta.com");
    if (!parsed.pathname.startsWith("/uploads/")) return true; // external URL
    const rel = parsed.pathname.replace(/^\/+/, "");
    const uploadsRoot = path.resolve(process.cwd(), "public", "uploads");
    const full = path.resolve(process.cwd(), "public", rel);
    if (!full.startsWith(uploadsRoot + path.sep)) return false;
    const st = await stat(full).catch(() => null);
    return Boolean(st && st.isFile() && st.size > 0);
  } catch {
    return true;
  }
}

/**
 * GET/POST /api/cron/social-queue
 *
 * Drains anti-ban / token-cooldown held `DRAFT` social posts (`IMAGE`) ONLY
 * when each platform has spare capacity beyond the fresh-article reserve:
 *   - Fresh articles always publish immediately when created (using reserved slots).
 *   - When quiet / idle, this cron publishes at most 1 queued draft per platform
 *     per run, newest first (`createdAt DESC`), max 7 days old.
 *   - Deduplicates identical `(articleId, platform)` rows automatically so the
 *     exact same article is never posted twice.
 *
 * Recommended schedule: every 15 minutes (`*​/15 * * * *`).
 */
async function handler(request: NextRequest) {
  const started = Date.now();
  const LOCK_KEY = "cron:social-queue";
  let lockAcquired = false;

  try {
    verifyCronSecret(request);
    lockAcquired = await tryAdvisoryLock(LOCK_KEY);
    if (!lockAcquired) {
      return successResponse({ processed: 0, skipped: "ANOTHER_RUN_IN_PROGRESS" });
    }

    const [antiBan, usage, ig, fb, th] = await Promise.all([
      getAntiBanSettings(),
      getSocialRateUsage(),
      prisma.instagramSettings.findUnique({ where: { id: "global" }, select: { enabled: true } }),
      prisma.facebookSettings.findUnique({ where: { id: "global" }, select: { enabled: true } }),
      prisma.threadsSettings.findUnique({ where: { id: "global" }, select: { enabled: true } }),
    ]);

    const enabledMap: Record<QueuePlatform, boolean> = {
      INSTAGRAM: Boolean(ig?.enabled),
      FACEBOOK: Boolean(fb?.enabled),
      THREADS: Boolean(th?.enabled),
    };

    const limitsMap: Record<QueuePlatform, { maxHour: number; maxDay: number }> = {
      INSTAGRAM: { maxHour: antiBan.igMaxPerHour, maxDay: antiBan.igMaxPerDay },
      FACEBOOK: { maxHour: antiBan.fbMaxPerHour, maxDay: antiBan.fbMaxPerDay },
      THREADS: { maxHour: antiBan.threadsMaxPerHour, maxDay: antiBan.threadsMaxPerDay },
    };

    const cutoffDate = new Date(Date.now() - MAX_BACKLOG_AGE_DAYS * 24 * 60 * 60 * 1000);
    const results: PlatformQueueResult[] = [];

    for (const platform of PLATFORMS) {
      if (!enabledMap[platform]) {
        results.push({ platform, status: "SKIPPED", reason: "platform-disabled" });
        continue;
      }

      const cooldown = await getMetaTokenCooldown(platform);
      if (cooldown.active) {
        results.push({ platform, status: "HELD", reason: `token-cooldown until ${cooldown.until}` });
        continue;
      }

      // 1) Enforce anti-ban guard first (quiet hours, min gap, absolute limits)
      const guard = await checkAntiBanGuard(platform);
      if (!guard.allowed) {
        results.push({ platform, status: "HELD", reason: guard.reason });
        continue;
      }

      // 2) Keep headroom strictly reserved for brand-new fresh articles
      if (antiBan.enabled) {
        const u = usage[platform];
        const lim = limitsMap[platform];
        const maxQueueHour = Math.max(0, lim.maxHour - RESERVE_PER_HOUR);
        const maxQueueDay = Math.max(0, lim.maxDay - RESERVE_PER_DAY);
        if (u.lastHour >= maxQueueHour) {
          results.push({
            platform,
            status: "HELD",
            reason: `reserved-for-fresh-hourly (${u.lastHour}/${lim.maxHour})`,
          });
          continue;
        }
        if (u.last24h >= maxQueueDay) {
          results.push({
            platform,
            status: "HELD",
            reason: `reserved-for-fresh-daily (${u.last24h}/${lim.maxDay})`,
          });
          continue;
        }
      }

      // 3) Pull newest queued auto-held IMAGE drafts (max 7 days old)
      const candidates = await prisma.socialPost.findMany({
        where: {
          platform,
          status: "DRAFT",
          mediaKind: "IMAGE",
          imageUrl: { not: null },
          caption: { not: null },
          createdAt: { gte: cutoffDate },
          article: { status: "PUBLISHED" },
          OR: [
            { errorMessage: { startsWith: "Anti-ban" } },
            { errorMessage: { startsWith: "Auto-pause" } },
          ],
        },
        orderBy: { createdAt: "desc" },
        take: 25,
        select: {
          id: true,
          articleId: true,
          imageUrl: true,
        },
      });

      if (candidates.length === 0) {
        results.push({ platform, status: "EMPTY" });
        continue;
      }

      let deduped = 0;
      let chosen: { id: string; articleId: string } | null = null;

      // Batch-check which articles already have a PUBLISHED IMAGE post on this platform
      const articleIds = Array.from(new Set(candidates.map((c) => c.articleId)));
      const alreadyPub = await prisma.socialPost.findMany({
        where: {
          platform,
          mediaKind: "IMAGE",
          status: "PUBLISHED",
          articleId: { in: articleIds },
        },
        select: { articleId: true },
      });
      const publishedSet = new Set(alreadyPub.map((r) => r.articleId));
      const seenInLoop = new Set<string>();

      for (const c of candidates) {
        if (publishedSet.has(c.articleId) || seenInLoop.has(c.articleId)) {
          await prisma.socialPost
            .update({
              where: { id: c.id },
              data: {
                status: "REJECTED",
                errorMessage: "Duplicate skipped by social-queue",
              },
            })
            .catch(() => {});
          deduped++;
          continue;
        }
        seenInLoop.add(c.articleId);

        if (chosen) continue;

        if (!c.imageUrl || !(await localImageExists(c.imageUrl))) {
          await prisma.socialPost
            .update({
              where: { id: c.id },
              data: {
                status: "REJECTED",
                errorMessage: "Image file missing on disk (skipped by social-queue)",
              },
            })
            .catch(() => {});
          deduped++;
          continue;
        }

        chosen = { id: c.id, articleId: c.articleId };
      }

      if (!chosen) {
        results.push({ platform, status: "EMPTY", deduped });
        continue;
      }

      const pub = await approveDraft(chosen.id);
      if (pub.success) {
        // Also collapse any remaining older duplicate DRAFTs for this same article
        const extra = await prisma.socialPost
          .updateMany({
            where: {
              platform,
              mediaKind: "IMAGE",
              status: "DRAFT",
              articleId: chosen.articleId,
              id: { not: chosen.id },
            },
            data: {
              status: "REJECTED",
              errorMessage: "Duplicate skipped after publish by social-queue",
            },
          })
          .catch(() => ({ count: 0 }));

        results.push({
          platform,
          status: "PUBLISHED",
          postId: chosen.id,
          articleId: chosen.articleId,
          externalId: pub.externalId,
          deduped: deduped + extra.count,
        });
      } else {
        results.push({
          platform,
          status: "FAILED",
          postId: chosen.id,
          articleId: chosen.articleId,
          reason: pub.error,
          deduped,
        });
      }
    }

    const publishedCount = results.filter((r) => r.status === "PUBLISHED").length;
    await recordCronRun("social-queue", { ok: true, durationMs: Date.now() - started });
    return successResponse({
      processed: publishedCount,
      results,
      durationMs: Date.now() - started,
    });
  } catch (err) {
    await recordCronRun("social-queue", {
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
