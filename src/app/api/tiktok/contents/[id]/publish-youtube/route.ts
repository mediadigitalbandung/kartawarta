import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  ApiError,
  errorResponse,
  logAudit,
  requireAuth,
  successResponse,
} from "@/lib/api-utils";
import { canManageTiktok, composeFinalCaption, ownsTiktok } from "@/lib/tiktok/specs";
import { uploadYoutubeShort } from "@/lib/youtube/publisher";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * POST /api/tiktok/contents/:id/publish-youtube
 *
 * Cross-posts a rendered 9:16 MP4 directly to YouTube Shorts via YouTube Data API v3.
 */
export async function POST(
  _req: NextRequest,
  { params: paramsPromise }: { params: Promise<{ id: string }> },
) {
  const params = await paramsPromise;
  try {
    const session = await requireAuth();
    if (!canManageTiktok(session.user.role)) throw new ApiError("Forbidden", 403);

    const content = await prisma.tiktokContent.findUnique({
      where: { id: params.id },
      select: {
        id: true,
        title: true,
        caption: true,
        hashtags: true,
        outputUrl: true,
        overlayJson: true,
        createdById: true,
      },
    });
    if (!content) throw new ApiError("Konten tidak ditemukan", 404);
    if (!ownsTiktok(session.user.role, content.createdById, session.user.id)) {
      throw new ApiError("Konten tidak ditemukan", 404);
    }
    if (!content.outputUrl) {
      throw new ApiError("Video belum dirender. Selesaikan render terlebih dahulu.", 400);
    }

    const description = composeFinalCaption(content.caption || content.title, content.hashtags);
    const tags = (content.hashtags || "")
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);

    let result;
    try {
      result = await uploadYoutubeShort({
        outputUrl: content.outputUrl,
        title: content.title,
        description,
        tags,
      });
    } catch (ytErr) {
      const msg = ytErr instanceof Error ? ytErr.message : String(ytErr);
      if (/quota|exceeded|rateLimit/i.test(msg)) {
        throw new ApiError(`Kuota YouTube API tercapai: ${msg}`, 429);
      }
      if (/belum dikonfigurasi|belum terhubung|kedaluwarsa|tidak ditemukan/i.test(msg)) {
        throw new ApiError(msg, 400);
      }
      if (/invalid_grant|unauthorized|HTTP 401/i.test(msg)) {
        throw new ApiError(msg, 401);
      }
      throw new ApiError(msg, 502);
    }

    const prevOverlay =
      content.overlayJson && typeof content.overlayJson === "object"
        ? (content.overlayJson as Record<string, unknown>)
        : {};
    const publishedAt = new Date().toISOString();
    await prisma.tiktokContent.update({
      where: { id: content.id },
      data: {
        overlayJson: {
          ...prevOverlay,
          ytShortPublished: true,
          ytShortVideoId: result.videoId,
          ytShortUrl: result.url,
          ytShortPublishedAt: publishedAt,
        } as unknown as object,
      },
    });

    await logAudit(
      session.user.id,
      "YOUTUBE_SHORT_PUBLISH",
      "tiktok_content",
      content.id,
      `Cross-posted 9:16 video to YouTube Shorts (${result.url}, privacy=${result.privacyStatus})`,
    );

    return successResponse({
      videoId: result.videoId,
      url: result.url,
      privacyStatus: result.privacyStatus,
      publishedAt,
      platform: "YOUTUBE_SHORTS",
    });
  } catch (err) {
    return errorResponse(err);
  }
}
