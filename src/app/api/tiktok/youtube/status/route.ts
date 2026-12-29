import { prisma } from "@/lib/prisma";
import { ApiError, errorResponse, requireAuth, successResponse } from "@/lib/api-utils";
import { canManageTiktok } from "@/lib/tiktok/specs";

export const dynamic = "force-dynamic";

/**
 * GET /api/tiktok/youtube/status
 * Reports clipper readiness so the UI honestly surfaces whether AI auto-clip
 * (Deepgram) is configured vs direct fast-clip mode.
 */
export async function GET() {
  try {
    const session = await requireAuth();
    if (!canManageTiktok(session.user.role)) throw new ApiError("Forbidden", 403);

    const dbKey = await prisma.systemSetting
      .findUnique({ where: { key: "deepgram_api_key" }, select: { value: true } })
      .catch(() => null);

    const deepgramConfigured = Boolean(
      (dbKey?.value && dbKey.value.trim()) ||
        (process.env.DEEPGRAM_API_KEY && process.env.DEEPGRAM_API_KEY.trim()),
    );
    const cookiesConfigured = Boolean(process.env.YTDLP_COOKIES && process.env.YTDLP_COOKIES.trim());

    return successResponse({
      deepgramConfigured,
      cookiesConfigured,
      directModeReady: true,
    });
  } catch (err) {
    return errorResponse(err);
  }
}
