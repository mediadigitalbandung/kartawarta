import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  ApiError,
  errorResponse,
  logAudit,
  requireAuth,
  successResponse,
} from "@/lib/api-utils";
import { canManageTiktok, ownsTiktok } from "@/lib/tiktok/specs";
import { renderTiktokContent } from "@/lib/tiktok/video-generator";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * POST /api/tiktok/contents/:id/render
 *
 * Renders the TikTok 9:16 MP4 (1080×1920) using the existing sharp +
 * ffmpeg-static kinetic typography pipeline with TikTok Safe Zone clearance.
 * Stores output under `/uploads/tiktok-videos/` and sets status to `READY`.
 */
export async function POST(
  _req: NextRequest,
  { params: paramsPromise }: { params: Promise<{ id: string }> },
) {
  const params = await paramsPromise;
  try {
    const session = await requireAuth();
    if (!canManageTiktok(session.user.role)) throw new ApiError("Forbidden", 403);

    const exists = await prisma.tiktokContent.findUnique({
      where: { id: params.id },
      select: { id: true, createdById: true, status: true },
    });
    if (!exists) throw new ApiError("Konten tidak ditemukan", 404);
    if (!ownsTiktok(session.user.role, exists.createdById, session.user.id)) {
      throw new ApiError("Konten tidak ditemukan", 404);
    }
    if (exists.status === "RENDERING") {
      throw new ApiError("Video sedang dirender. Tunggu beberapa saat.", 409);
    }

    const result = await renderTiktokContent(params.id);

    await logAudit(
      session.user.id,
      "TIKTOK_RENDER",
      "tiktok_content",
      params.id,
      `Rendered TikTok MP4 (${result.durationSec}s, tts=${result.usedTts})`,
    );

    return successResponse(result);
  } catch (error) {
    return errorResponse(error);
  }
}
