import { NextRequest } from "next/server";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { stat } from "node:fs/promises";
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
 * Enqueue a video clip job from either:
 *   - `localUrl`: directly uploaded MP4/MOV/WebM in `/uploads/tiktok-media/`
 *     (recommended — skips yt-dlp completely, zero YouTube 429/bot blocks!)
 *   - `url`: public video URL supported by yt-dlp (optional fallback)
 *
 * Two modes:
 *   - "DIRECT": trims requested window or auto-splits the whole video into
 *     consecutive ~targetLengthSec (default 60s) clips — works immediately
 *     with ZERO external STT API keys.
 *   - "INHOUSE": AI auto-clip (Deepgram Nova-2 or Groq Whisper Large v3 Turbo
 *     Indonesian speech-to-text + LLM highlight picker).
 */
const bodySchema = z.object({
  url: z.string().max(1000).optional(),
  localUrl: z.string().max(300).optional(),
  mode: z.enum(["DIRECT", "INHOUSE"]).default("DIRECT"),
  autoSplit: z.boolean().optional(),
  clips: z.number().int().min(1).max(20).optional(),
  targetLengthSec: z.number().int().min(5).max(90).optional(),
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

const SAFE_LOCAL_UPLOAD_RE = /^\/uploads\/tiktok-media\/[a-zA-Z0-9._-]+\.(mp4|mov|webm)$/i;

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

    const hasLocal = Boolean(data.localUrl && data.localUrl.trim());
    const hasUrl = Boolean(data.url && data.url.trim());
    if (!hasLocal && !hasUrl) {
      throw new ApiError("Unggah file video MP4 atau tempel tautan video terlebih dahulu.", 400);
    }

    let sourceUrl = "";
    let sourceVideoId = "";
    let platform = "upload";
    let platformLabel = "Upload MP4";
    let defaultSourceCredit = "Kartawarta";
    let resolvedLocalRel: string | null = null;

    if (hasLocal) {
      const localRel = data.localUrl!.trim();
      if (!SAFE_LOCAL_UPLOAD_RE.test(localRel) || localRel.includes("..")) {
        throw new ApiError("Path file video lokal tidak valid.", 400);
      }
      const mediaRoot = path.resolve(process.cwd(), "public", "uploads", "tiktok-media");
      const fullPath = path.resolve(process.cwd(), "public", localRel.replace(/^\/+/, ""));
      if (!fullPath.startsWith(mediaRoot + path.sep)) {
        throw new ApiError("Path file video lokal tidak diizinkan.", 400);
      }
      const st = await stat(fullPath).catch(() => null);
      if (!st || !st.isFile() || st.size === 0) {
        throw new ApiError("File video hasil upload tidak ditemukan di server. Silakan upload ulang.", 404);
      }
      sourceUrl = localRel;
      sourceVideoId = `upload:${randomBytes(8).toString("hex")}`;
      resolvedLocalRel = localRel;
    } else {
      const parsed = parseClipSourceUrl(data.url!);
      if (!parsed) {
        throw new ApiError(
          "URL video tidak valid atau diblokir. Gunakan upload MP4 langsung atau tautan publik TikTok, Instagram, Facebook, X, Vimeo, atau MP4 langsung.",
          400,
        );
      }
      sourceUrl = parsed.canonicalUrl;
      sourceVideoId = parsed.sourceVideoId;
      platform = parsed.platform;
      platformLabel = parsed.platformLabel;
      defaultSourceCredit = parsed.defaultSourceCredit;
    }

    if (
      !data.autoSplit &&
      data.startSec !== undefined &&
      data.endSec !== undefined &&
      data.endSec <= data.startSec
    ) {
      throw new ApiError("Waktu selesai harus lebih besar dari waktu mulai.", 400);
    }

    if (data.accountId) {
      const acct = await prisma.tiktokAccount.findUnique({ where: { id: data.accountId } });
      if (!acct || !ownsTiktok(session.user.role, acct.ownerId, session.user.id)) {
        throw new ApiError("Akun TikTok tidak ditemukan", 404);
      }
    }

    if (!hasLocal) {
      const existing = await prisma.youtubeClipJob.findUnique({
        where: { sourceVideoId },
        select: { id: true, status: true },
      });
      if (existing) {
        if (existing.status === "QUEUED" || existing.status === "RUNNING") {
          throw new ApiError(
            `Video ini sedang diproses (status: ${existing.status}). Tunggu hingga selesai.`,
            409,
          );
        }
        await prisma.systemSetting.deleteMany({ where: { key: `yt_clip_opts_${existing.id}` } }).catch(() => {});
        await prisma.youtubeClipJob.delete({ where: { id: existing.id } });
      }
    }

    const clipLen = data.targetLengthSec ?? 60;
    const engine = data.mode === "DIRECT" ? "DIRECT" : "INHOUSE";
    const autoSplit = engine === "DIRECT" && Boolean(data.autoSplit);
    const requestedClips = engine === "DIRECT"
      ? (autoSplit ? (data.clips ?? 10) : 1)
      : (data.clips ?? 5);

    let job;
    try {
      job = await prisma.youtubeClipJob.create({
        data: {
          sourceUrl,
          sourceVideoId,
          engine,
          status: "QUEUED",
          requestedClips,
          targetLengthSec: clipLen,
          reframe: data.reframe ?? true,
          burnCaptions: false,
          accountId: data.accountId || null,
          videoTitle: data.videoTitle?.trim() || null,
          rightsBasis: data.rightsBasis?.trim() || (hasLocal ? "upload-langsung" : null),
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

    const opts = {
      platform,
      platformLabel,
      frameStyle: data.frameStyle,
      startSec: data.startSec ?? 0,
      endSec: data.endSec ?? null,
      autoSplit,
      localFilePath: resolvedLocalRel,
      categoryLabel: (data.categoryLabel?.trim() || "BERITA VIDEO").slice(0, 32),
      sourceCredit: (data.sourceCredit?.trim() || defaultSourceCredit).slice(0, 64),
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
      `Enqueue ${engine}${autoSplit ? "/autoSplit" : ""} clip (${platformLabel}): ${sourceUrl}${data.rightsBasis ? ` [rights: ${data.rightsBasis}]` : ""}`,
    );

    return successResponse(
      {
        jobId: job.id,
        status: job.status,
        videoId: sourceVideoId,
        platformLabel,
        mode: engine,
        autoSplit,
      },
      201,
    );
  } catch (error) {
    return errorResponse(error);
  }
}
