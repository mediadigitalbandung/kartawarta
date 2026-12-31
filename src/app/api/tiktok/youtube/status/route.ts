import { prisma } from "@/lib/prisma";
import { ApiError, errorResponse, requireAuth, successResponse } from "@/lib/api-utils";
import { canManageTiktok } from "@/lib/tiktok/specs";

export const dynamic = "force-dynamic";

/**
 * GET /api/tiktok/youtube/status
 * Reports clipper readiness so the UI honestly surfaces whether AI auto-clip
 * (Deepgram or Groq Whisper) is configured vs direct/auto-split ~60s mode.
 */
export async function GET() {
  try {
    const session = await requireAuth();
    if (!canManageTiktok(session.user.role)) throw new ApiError("Forbidden", 403);

    const dbKeys = await prisma.systemSetting
      .findMany({
        where: { key: { in: ["deepgram_api_key", "groq_api_key"] } },
        select: { key: true, value: true },
      })
      .catch(() => []);

    const hasDb = (k: string) =>
      Boolean(dbKeys.find((r) => r.key === k && r.value && r.value.trim()));

    const deepgramConfigured = Boolean(
      hasDb("deepgram_api_key") ||
        (process.env.DEEPGRAM_API_KEY && process.env.DEEPGRAM_API_KEY.trim()),
    );
    const groqConfigured = Boolean(
      hasDb("groq_api_key") ||
        (process.env.GROQ_API_KEY && process.env.GROQ_API_KEY.trim()),
    );
    const cookiesConfigured = Boolean(
      process.env.YTDLP_COOKIES && process.env.YTDLP_COOKIES.trim(),
    );

    return successResponse({
      deepgramConfigured,
      groqConfigured,
      sttReady: deepgramConfigured || groqConfigured,
      cookiesConfigured,
      directModeReady: true,
      uploadModeReady: true,
    });
  } catch (err) {
    return errorResponse(err);
  }
}
