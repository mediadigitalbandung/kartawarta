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
import { publishTiktokContent } from "@/lib/tiktok/client";

export const dynamic = "force-dynamic";
export const maxDuration = 180;

/**
 * POST /api/tiktok/contents/:id/publish
 *
 * Publishes a rendered MP4 to TikTok via Content Posting API v2.
 * Supports `INBOX_DRAFT` (Creator Inbox, works before audit) and
 * `DIRECT_POST` (public publish after TikTok audit approval).
 * Always enforces anti-ban limits & quiet hours.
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
      select: { id: true, createdById: true, outputUrl: true, accountId: true },
    });
    if (!exists) throw new ApiError("Konten tidak ditemukan", 404);
    if (!ownsTiktok(session.user.role, exists.createdById, session.user.id)) {
      throw new ApiError("Konten tidak ditemukan", 404);
    }
    if (!exists.outputUrl) {
      throw new ApiError("Video belum dirender. Klik Render Video terlebih dahulu.", 400);
    }

    // Auto-select connected OAuth TikTok account if content has no explicit accountId yet
    if (!exists.accountId) {
      const defaultAcct = await prisma.tiktokAccount.findFirst({
        where: {
          status: "CONNECTED",
          platformUserId: { not: null },
          accessToken: { not: null },
          ...(session.user.role === "SUPER_ADMIN" ? {} : { ownerId: session.user.id }),
        },
        orderBy: { updatedAt: "desc" },
        select: { id: true },
      });
      if (!defaultAcct) {
        throw new ApiError(
          "Belum ada akun TikTok terhubung via OAuth. Buka Akun & API TikTok (/panel/tiktok/akun) untuk menghubungkan akun terlebih dahulu.",
          400,
        );
      }
      await prisma.tiktokContent.update({
        where: { id: exists.id },
        data: { accountId: defaultAcct.id },
      });
    }

    let result;
    try {
      result = await publishTiktokContent(params.id);
    } catch (pubErr) {
      const msg = pubErr instanceof Error ? pubErr.message : String(pubErr);
      if (/anti-ban|batas|jeda minimum|jam tenang/i.test(msg)) {
        throw new ApiError(msg, 429);
      }
      if (/belum dikonfigurasi|belum dirender|belum terhubung|kedaluwarsa|tidak ditemukan/i.test(msg)) {
        throw new ApiError(msg, 400);
      }
      throw new ApiError(`Gagal publish ke TikTok: ${msg}`, 502);
    }

    await logAudit(
      session.user.id,
      "TIKTOK_PUBLISH",
      "tiktok_content",
      params.id,
      `Published to TikTok (mode=${result.mode}, publishId=${result.publishId})`,
    );

    return successResponse(result);
  } catch (error) {
    return errorResponse(error);
  }
}
