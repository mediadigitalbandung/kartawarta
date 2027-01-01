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
 * Enqueue a video clip or multi-media montage job from:
 *   - `localFiles`: 1–50 directly uploaded photos/videos in `/uploads/tiktok-media/`
 *     (recommended — zero YouTube/yt-dlp, supports mixed photo+video 9:16 montage!)
 *   - `localUrl`: single directly uploaded MP4/MOV/WebM/image in `/uploads/tiktok-media/`
 *   - `url`: public video URL supported by yt-dlp (optional fallback)
 */
const localFileItemSchema = z.object({
  url: z.string().min(1).max(300),
  kind: z.enum(["VIDEO", "IMAGE"]),
});

const bodySchema = z.object({
  url: z.string().max(1000).optional(),
  localUrl: z.string().max(300).optional(),
  localFiles: z.array(localFileItemSchema).min(1).max(50).optional(),
  photoDurationSec: z.number().min(2).max(10).optional(),
  mode: z.enum(["DIRECT", "INHOUSE"]).default("DIRECT"),
  autoSplit: z.boolean().optional(),
  clips: z.number().int().min(1).max(20).optional(),
  targetLengthSec: z.number().int().min(5).max(90).optional(),
  startSec: z.number().min(0).max(36000).optional(),
  endSec: z.number().min(1).max(36000).optional(),
  reframe: z.boolean().optional(),
  frameStyle: z.enum(["NEWS_FRAME", "FULL_VERTICAL"]).default("FULL_VERTICAL"),
  categoryLabel: z.string().max(40).optional().nullable(),
  sourceCredit: z.string().max(80).optional().nullable(),
  burnCaptions: z.boolean().optional(),
  accountId: z.string().optional().nullable(),
  videoTitle: z.string().max(300).optional().nullable(),
  caption: z.string().max(2200).optional().nullable(),
  hashtags: z.string().max(300).optional().nullable(),
  introScript: z.string().max(400).optional().nullable(),
  mainScript: z.string().max(800).optional().nullable(),
  contentNotes: z.string().max(1500).optional().nullable(),
  closingScript: z.string().max(400).optional().nullable(),
  voVoice: z.enum(["kore", "iapetus", "aoede", "charon", "fenrir", "puck"]).optional().nullable(),
  bgmUrl: z.string().max(300).optional().nullable(),
  bgmVolume: z.number().min(0.05).max(0.8).optional().nullable(),
  sourceArticleId: z.string().max(100).optional().nullable(),
  rightsBasis: z.string().max(500).optional().nullable(),
});

const SAFE_LOCAL_MEDIA_RE =
  /^\/uploads\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9._-]+\.(mp4|mov|webm|jpe?g|png|webp)$/i;
const SAFE_LOCAL_BGM_RE =
  /^\/uploads\/tiktok-bgm\/[a-zA-Z0-9._-]+\.(mp3|mpeg|m4a|xm4a|mp4|aac|wav|xwav)$/i;
const SAFE_IMAGE_EXT_RE = /\.(jpe?g|png|webp)$/i;

async function verifyLocalBgmFile(localRelRaw: string): Promise<string> {
  const localRel = localRelRaw.trim();
  if (!SAFE_LOCAL_BGM_RE.test(localRel) || localRel.includes("..")) {
    throw new ApiError("Path file backsong tidak valid.", 400);
  }
  const bgmRoot = path.resolve(process.cwd(), "public", "uploads", "tiktok-bgm");
  const fullPath = path.resolve(process.cwd(), "public", localRel.replace(/^\/+/, ""));
  if (!fullPath.startsWith(bgmRoot + path.sep)) {
    throw new ApiError("Path file backsong tidak diizinkan.", 400);
  }
  const st = await stat(fullPath).catch(() => null);
  if (!st || !st.isFile() || st.size === 0) {
    throw new ApiError("File backsong tidak ditemukan di server. Silakan upload ulang.", 404);
  }
  return localRel;
}

async function verifyLocalMediaFile(localRelRaw: string): Promise<string> {
  const localRel = localRelRaw.trim();
  if (!SAFE_LOCAL_MEDIA_RE.test(localRel) || localRel.includes("..")) {
    throw new ApiError("Path file media lokal tidak valid.", 400);
  }
  const uploadsRoot = path.resolve(process.cwd(), "public", "uploads");
  const fullPath = path.resolve(process.cwd(), "public", localRel.replace(/^\/+/, ""));
  if (!fullPath.startsWith(uploadsRoot + path.sep)) {
    throw new ApiError("Path file media lokal tidak diizinkan.", 400);
  }
  const st = await stat(fullPath).catch(() => null);
  if (!st || !st.isFile() || st.size === 0) {
    throw new ApiError("File media tidak ditemukan di server. Silakan upload ulang.", 404);
  }
  return localRel;
}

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

    const hasMulti = Boolean(data.localFiles && data.localFiles.length > 0);
    const hasLocal = Boolean(data.localUrl && data.localUrl.trim());
    const hasUrl = Boolean(data.url && data.url.trim());
    if (!hasMulti && !hasLocal && !hasUrl) {
      throw new ApiError("Unggah foto/video atau tempel tautan video terlebih dahulu.", 400);
    }

    let sourceUrl = "";
    let sourceVideoId = "";
    let platform = "upload";
    let platformLabel = "Upload Media";
    let defaultSourceCredit = "Kartawarta";
    let resolvedLocalRel: string | null = null;
    let multiItems: Array<{ url: string; kind: "VIDEO" | "IMAGE" }> | null = null;

    if (hasMulti) {
      const verified: Array<{ url: string; kind: "VIDEO" | "IMAGE" }> = [];
      for (const item of data.localFiles!) {
        const rel = await verifyLocalMediaFile(item.url);
        const inferredKind: "VIDEO" | "IMAGE" = SAFE_IMAGE_EXT_RE.test(rel) ? "IMAGE" : "VIDEO";
        verified.push({ url: rel, kind: inferredKind });
      }
      if (verified.length === 1 && verified[0].kind === "VIDEO") {
        // Single uploaded video behaves identically to single localUrl (supports AI Auto-Clip!)
        sourceUrl = verified[0].url;
        resolvedLocalRel = verified[0].url;
        sourceVideoId = `upload:${randomBytes(8).toString("hex")}`;
        platformLabel = "Upload MP4";
      } else {
        // Multi-file photo/video montage OR single photo -> 9:16 video
        multiItems = verified;
        sourceUrl = verified[0].url;
        resolvedLocalRel = null;
        sourceVideoId = `montage:${randomBytes(8).toString("hex")}`;
        const photoCount = verified.filter((v) => v.kind === "IMAGE").length;
        const videoCount = verified.filter((v) => v.kind === "VIDEO").length;
        platformLabel =
          photoCount > 0 && videoCount > 0
            ? `${videoCount} Video + ${photoCount} Foto`
            : photoCount > 0
              ? `${photoCount} Foto`
              : `${videoCount} Video`;
      }
    } else if (hasLocal) {
      const rel = await verifyLocalMediaFile(data.localUrl!);
      if (SAFE_IMAGE_EXT_RE.test(rel)) {
        multiItems = [{ url: rel, kind: "IMAGE" }];
        sourceUrl = rel;
        sourceVideoId = `montage:${randomBytes(8).toString("hex")}`;
        platformLabel = "1 Foto";
      } else {
        sourceUrl = rel;
        resolvedLocalRel = rel;
        sourceVideoId = `upload:${randomBytes(8).toString("hex")}`;
        platformLabel = "Upload MP4";
      }
    } else {
      const parsed = parseClipSourceUrl(data.url!);
      if (!parsed) {
        throw new ApiError(
          "URL video tidak valid atau diblokir. Gunakan upload foto/video langsung atau tautan publik TikTok, Instagram, Facebook, X, Vimeo, atau MP4 langsung.",
          400,
        );
      }
      sourceUrl = parsed.canonicalUrl;
      sourceVideoId = parsed.sourceVideoId;
      platform = parsed.platform;
      platformLabel = parsed.platformLabel;
      defaultSourceCredit = parsed.defaultSourceCredit;
    }

    const isMontage = Boolean(multiItems && multiItems.length > 0);
    if (
      !isMontage &&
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

    if (!hasLocal && !hasMulti) {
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
    const engine = isMontage ? "DIRECT" : (data.mode === "DIRECT" ? "DIRECT" : "INHOUSE");
    const autoSplit = !isMontage && engine === "DIRECT" && Boolean(data.autoSplit);
    const requestedClips = isMontage
      ? 1
      : engine === "DIRECT"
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
          burnCaptions: data.burnCaptions ?? true,
          accountId: data.accountId || null,
          videoTitle: data.videoTitle?.trim() || null,
          rightsBasis: data.rightsBasis?.trim() || (hasLocal || hasMulti ? "upload-langsung" : null),
          requestedById: session.user.id,
          requestedByName: session.user.name,
        },
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
        throw new ApiError("Media ini sedang dalam antrean.", 409);
      }
      throw e;
    }

    const resolvedSourceArticleId = data.sourceArticleId?.trim() || null;
    if (resolvedSourceArticleId) {
      const art = await prisma.article.findUnique({
        where: { id: resolvedSourceArticleId },
        select: { id: true, status: true },
      });
      if (!art) throw new ApiError("Artikel sumber tidak ditemukan.", 404);
      if (art.status !== "PUBLISHED") {
        throw new ApiError("Hanya artikel berstatus PUBLISHED yang dapat dijadikan konten TikTok.", 400);
      }
      const imageCount = (multiItems || []).filter((v) => v.kind === "IMAGE").length;
      if (imageCount < 5) {
        throw new ApiError(
          `Minimal 5 gambar pendukung wajib ditambahkan untuk membuat video TikTok dari artikel (saat ini ${imageCount}/5).`,
          400,
        );
      }
    }

    const resolvedBgmRel =
      data.bgmUrl && data.bgmUrl.trim() ? await verifyLocalBgmFile(data.bgmUrl) : null;

    const opts = {
      platform,
      platformLabel,
      frameStyle: data.frameStyle,
      startSec: data.startSec ?? 0,
      endSec: data.endSec ?? null,
      autoSplit,
      localFilePath: resolvedLocalRel,
      multiItems,
      sourceArticleId: resolvedSourceArticleId,
      photoDurationSec: data.photoDurationSec ?? 4,
      burnCaptions: data.burnCaptions ?? true,
      mandatoryIntroOutroVo: true,
      introScript: data.introScript?.trim() || null,
      mainScript: data.mainScript?.trim() || null,
      contentNotes: data.contentNotes?.trim() || null,
      closingScript: data.closingScript?.trim() || null,
      voVoice: data.voVoice || "kore",
      bgmUrl: resolvedBgmRel,
      bgmVolume: data.bgmVolume ?? 0.22,
      categoryLabel: (data.categoryLabel?.trim() || "BERITA VIDEO").slice(0, 32),
      sourceCredit: (data.sourceCredit?.trim() || defaultSourceCredit).slice(0, 64),
      customCaption: data.caption?.trim() || null,
      customHashtags: data.hashtags?.trim() || null,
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
      `Enqueue ${isMontage ? "MONTAGE" : engine}${autoSplit ? "/autoSplit" : ""} (${platformLabel}): ${sourceUrl}${data.rightsBasis ? ` [rights: ${data.rightsBasis}]` : ""}`,
    );

    return successResponse(
      {
        jobId: job.id,
        status: job.status,
        videoId: sourceVideoId,
        platformLabel,
        mode: isMontage ? "MONTAGE" : engine,
        autoSplit,
      },
      201,
    );
  } catch (error) {
    return errorResponse(error);
  }
}
