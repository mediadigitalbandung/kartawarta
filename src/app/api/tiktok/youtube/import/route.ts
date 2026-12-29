import { NextRequest } from "next/server";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  ApiError,
  errorResponse,
  logAudit,
  requireAuth,
  successResponse,
} from "@/lib/api-utils";
import { canManageTiktok, ownsTiktok } from "@/lib/tiktok/specs";
import { youtubeImportRateLimit } from "@/lib/rate-limit";
import { parseClipSourceUrl } from "@/lib/youtube/multi-url";

export const dynamic = "force-dynamic";

/**
 * POST /api/tiktok/youtube/import
 *
 * Enqueue a multi-platform video clip job (YouTube, Shorts, TikTok, Instagram
 * Reels, Facebook Video, X/Twitter, Vimeo, or direct MP4/WebM URLs).
 *
 * Two modes:
 *   - "DIRECT"  (default when Deepgram isn't configured): downloads + trims
 *     the requested range (startSec..endSec / targetLengthSec), wraps in
 *     Kartawarta's 9:16 Broadcast News Frame, outputs READY TikTokContent
 *     with `outputUrl` & `thumbnailUrl` ready to preview/publish.
 *   - "INHOUSE": AI multi-clip mode (requires Deepgram API key for Indonesian
 *     speech-to-text + AI highlight picker).
 *
 * Source-rights guardrail: requester affirms `rightsBasis`; clips are framed
 * with explicit `Sumber: <credit>` attribution.
 */
const bodySchema = z.object({
  url: z.string().min(1).max(1000),
  mode: z.enum(["DIRECT", "INHOUSE"]).default("DIRECT"),
  clips: z.number().int().min(1).max(20).optional(),
  targetLengthSec: z.number().int().min(5).max(60).optional(),
  startSec: z.number().min(0).max(36000).optional(),
  endSec: z.number().min(1).max(36000).optional(),
  reframe: z.boolean().optional(),
  frameStyle: z.enum(["NEWS_FRAME", "FULL_VERTICAL"]).default("NEWS_FRAME"),
  categoryLabel: z.string().max(40).optional().nullable(),
  sourceCredit: z.string().max(80).optional().nullable(),
  burnCaptions: z.boolean().optional(),
  accountId: z.string().optional().nullable(),
  videoTitle: z.string().max(300).optional().nullable(),
  rightsBasis: z.string().max(500).optional().nullable(),
});

export async function POST(request: NextRequest) {
  try {
    const session = await requireAuth();
    if (!canManageTiktok(session.user.role)) {
      throw new ApiError("Anda tidak memiliki izin mengelola konten TikTok", 403);
    }

    const rl = youtubeImportRateLimit(session.user.id);
    if (!rl.success) {
      throw new ApiError("Terlalu banyak permintaan import. Coba lagi nanti.", 429);
    }

    const body = await request.json();
    const data = bodySchema.parse(body);

    const parsed = parseClipSourceUrl(data.url);
    if (!parsed) {
      throw new ApiError(
        "URL video tidak valid atau diblokir. Gunakan tautan publik YouTube, TikTok, Instagram, Facebook, X, Vimeo, atau MP4 langsung.",
        400,
      );
    }

    if (data.startSec !== undefined && data.endSec !== undefined && data.endSec <= data.startSec) {
      throw new ApiError("Waktu selesai harus lebih besar dari waktu mulai.", 400);
    }

    if (data.accountId) {
      const acct = await prisma.tiktokAccount.findUnique({ where: { id: data.accountId } });
      if (!acct || !ownsTiktok(session.user.role, acct.ownerId, session.user.id)) {
        throw new ApiError("Akun TikTok tidak ditemukan", 404);
      }
    }

    // Allow retrying previously FAILED or SUCCEEDED jobs in DIRECT mode with a
    // unique per-attempt key if user specifies a custom clip window, while
    // keeping dedup lock on currently QUEUED/RUNNING jobs.
    const existing = await prisma.youtubeClipJob.findUnique({
      where: { sourceVideoId: parsed.sourceVideoId },
      select: { id: true, status: true },
    });
    if (existing) {
      if (existing.status === "QUEUED" || existing.status === "RUNNING") {
        throw new ApiError(
          `Video ini sedang diproses (status: ${existing.status}). Tunggu hingga selesai.`,
          409,
        );
      }
      // Remove previous finished/failed record so the editor can re-clip a new segment cleanly
      await prisma.systemSetting.deleteMany({ where: { key: `yt_clip_opts_${existing.id}` } }).catch(() => {});
      await prisma.youtubeClipJob.delete({ where: { id: existing.id } });
    }

    const clipLen = data.targetLengthSec ?? 30;
    const engine = data.mode === "DIRECT" ? "DIRECT" : "INHOUSE";

    let job;
    try {
      job = await prisma.youtubeClipJob.create({
        data: {
          sourceUrl: parsed.canonicalUrl,
          sourceVideoId: parsed.sourceVideoId,
          engine,
          status: "QUEUED",
          requestedClips: engine === "DIRECT" ? 1 : (data.clips ?? 5),
          targetLengthSec: clipLen,
          reframe: data.reframe ?? true,
          burnCaptions: false,
          accountId: data.accountId || null,
          videoTitle: data.videoTitle?.trim() || null,
          rightsBasis: data.rightsBasis?.trim() || null,
          requestedById: session.user.id,
          requestedByName: session.user.name,
        },
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        throw new ApiError("Video ini sedang dalam antrean.", 409);
      }
      throw e;
    }

    // Store extended options without a schema migration
    const opts = {
      platform: parsed.platform,
      platformLabel: parsed.platformLabel,
      frameStyle: data.frameStyle,
      startSec: data.startSec ?? 0,
      endSec: data.endSec ?? null,
      categoryLabel: (data.categoryLabel?.trim() || "BERITA VIDEO").slice(0, 32),
      sourceCredit: (data.sourceCredit?.trim() || parsed.defaultSourceCredit).slice(0, 64),
    };
    await prisma.systemSetting.upsert({
      where: { key: `yt_clip_opts_${job.id}` },
      update: { value: JSON.stringify(opts) },
      create: { key: `yt_clip_opts_${job.id}`, value: JSON.stringify(opts) },
    });

    await logAudit(
      session.user.id,
      "TIKTOK_VIDEO_CLIP_IMPORT",
      "youtube_clip_job",
      job.id,
      `Enqueue ${engine} clip (${parsed.platformLabel}): ${parsed.canonicalUrl}${data.rightsBasis ? ` [rights: ${data.rightsBasis}]` : ""}`,
    );

    return successResponse(
      {
        jobId: job.id,
        status: job.status,
        videoId: parsed.sourceVideoId,
        platformLabel: parsed.platformLabel,
        mode: engine,
      },
      201,
    );
  } catch (error) {
    return errorResponse(error);
  }
}
