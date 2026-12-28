import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireRole, successResponse, errorResponse, logAudit } from "@/lib/api-utils";
import { getAllSocialSettings, startApproveDraft } from "@/lib/social/orchestrator";
import type { SocialPlatform } from "@prisma/client";

export const dynamic = "force-dynamic";

const MAX_BATCH = 5;
const RETRY_DELAY_MS = 5000;
const RECENT_WINDOW_MS = 48 * 60 * 60 * 1000;

/**
 * POST /api/social/posts/retry-pending
 * Safely retry up to 5 recent (<=48h) PENDING or REJECTED social posts
 * strictly for currently enabled platforms, with a delay between Meta calls
 * to avoid spam-filter blocks (code 368 / code 9).
 */
export async function POST(req: NextRequest) {
  try {
    const session = await requireRole(["SUPER_ADMIN", "CHIEF_EDITOR", "EDITOR"]);

    const { global, instagram, facebook, threads } = await getAllSocialSettings();
    const enabledPlatforms: SocialPlatform[] = [];
    if (instagram.enabled && global.autoPublishIG) enabledPlatforms.push("INSTAGRAM");
    if (facebook.enabled && global.autoPublishFB) enabledPlatforms.push("FACEBOOK");
    if (threads.enabled && global.autoPublishThreads) enabledPlatforms.push("THREADS");

    if (enabledPlatforms.length === 0) {
      return successResponse({
        processed: 0,
        message: "Tidak ada platform auto-publish yang aktif saat ini.",
      });
    }

    const body = await req.json().catch(() => ({}));
    const requestedPlatform =
      typeof body?.platform === "string" ? body.platform.toUpperCase() : null;
    const targetPlatforms = requestedPlatform
      ? enabledPlatforms.filter((p) => p === requestedPlatform)
      : enabledPlatforms;

    if (targetPlatforms.length === 0) {
      return successResponse({
        processed: 0,
        message: `Platform ${requestedPlatform} sedang nonaktif.`,
      });
    }

    const since = new Date(Date.now() - RECENT_WINDOW_MS);
    const pendingOrRejected = await prisma.socialPost.findMany({
      where: {
        status: { in: ["PENDING", "REJECTED"] },
        platform: { in: targetPlatforms },
        mediaKind: "IMAGE",
        createdAt: { gte: since },
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, platform: true, status: true },
      take: MAX_BATCH,
    });

    if (pendingOrRejected.length === 0) {
      return successResponse({
        processed: 0,
        message: "Tidak ada antrean PENDING atau REJECTED terbaru (48 jam) pada platform aktif.",
      });
    }

    let successCount = 0;
    let failCount = 0;
    const errors: string[] = [];

    for (let i = 0; i < pendingOrRejected.length; i++) {
      const post = pendingOrRejected[i];
      if (i > 0) {
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
      }
      try {
        const res = await startApproveDraft(post.id);
        if (res.success) {
          successCount++;
        } else {
          failCount++;
          if (res.error) errors.push(`${post.platform}: ${res.error}`);
        }
      } catch (e) {
        failCount++;
        errors.push(`${post.platform}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    await logAudit(
      session.user.id,
      "RETRY_BATCH",
      "social_post",
      "batch",
      `Batch retry (${targetPlatforms.join(",")}): ${successCount} success, ${failCount} failed out of ${pendingOrRejected.length}`,
    );

    return successResponse({
      total: pendingOrRejected.length,
      platforms: targetPlatforms,
      successCount,
      failCount,
      errors: Array.from(new Set(errors)),
    });
  } catch (err) {
    return errorResponse(err);
  }
}
