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
import { decryptSecret } from "@/lib/crypto-secrets";
import { InstagramPublisher } from "@/lib/social/instagram";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

function toPublicHttpsUrl(relOrUrl: string | null | undefined): string | null {
  if (!relOrUrl) return null;
  const clean = relOrUrl.trim();
  if (/^https?:\/\//i.test(clean)) return clean;
  if (!clean.startsWith("/")) return null;
  const base = (process.env.NEXT_PUBLIC_APP_URL || "https://kartawarta.com").replace(/\/+$/, "");
  const safeBase = /localhost|127\.0\.0\.1|nip\.io/.test(base) ? "https://kartawarta.com" : base;
  return `${safeBase}${clean}`;
}

/**
 * POST /api/tiktok/contents/:id/publish-reel
 *
 * Cross-posts a rendered TikTok 9:16 MP4 video straight to Instagram Reels
 * using the configured global Instagram Business account (`instagramSettings["global"]`).
 * Includes full caption + hashtags (capped at 30 tags / 2,200 chars for Meta Graph v21).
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
        thumbnailUrl: true,
        sourceArticleId: true,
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

    const videoUrl = toPublicHttpsUrl(content.outputUrl);
    if (!videoUrl) {
      throw new ApiError("URL video tidak valid untuk Instagram Reels.", 400);
    }
    const coverUrl = toPublicHttpsUrl(content.thumbnailUrl) || undefined;

    const ig = await prisma.instagramSettings.findUnique({ where: { id: "global" } });
    if (!ig?.accessToken || !ig?.igUserId) {
      throw new ApiError(
        "Instagram Business belum dikonfigurasi (accessToken/igUserId kosong). Atur di /panel/sosial-media.",
        400,
      );
    }

    // Instagram Graph limits: max 30 hashtags, max 2,200 chars
    const limitedTags = (content.hashtags || "")
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 30)
      .join(",");
    const caption = composeFinalCaption(content.caption || content.title, limitedTags);

    const plainToken = decryptSecret(ig.accessToken);
    if (!plainToken) {
      throw new ApiError(
        "Token Instagram gagal didekripsi. Silakan simpan ulang token di /panel/sosial-media.",
        400,
      );
    }

    const publisher = new InstagramPublisher({
      accessToken: plainToken,
      igUserId: ig.igUserId,
    });

    const result = await publisher.publish({
      platform: "INSTAGRAM",
      mediaType: "REELS",
      videoUrl,
      coverUrl,
      imageUrl: coverUrl || "",
      caption,
      articleId: content.sourceArticleId || content.id,
    });

    if (!result.success) {
      const errMsg = result.error || "Gagal mempublish ke Instagram Reels.";
      if (/TOKEN_EXPIRED|code 190/i.test(errMsg)) {
        throw new ApiError(errMsg, 401);
      }
      if (/rate limit|code 9|code 4|code 368/i.test(errMsg)) {
        throw new ApiError(errMsg, 429);
      }
      throw new ApiError(errMsg, 502);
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
          igReelPublished: true,
          igReelExternalId: result.externalId || null,
          igReelPublishedAt: publishedAt,
        } as unknown as object,
      },
    });

    await logAudit(
      session.user.id,
      "INSTAGRAM_REEL_PUBLISH",
      "tiktok_content",
      content.id,
      `Cross-posted TikTok 9:16 video to Instagram Reels (externalId=${result.externalId})`,
    );

    return successResponse({
      externalId: result.externalId,
      publishedAt,
      platform: "INSTAGRAM_REELS",
    });
  } catch (err) {
    return errorResponse(err);
  }
}
