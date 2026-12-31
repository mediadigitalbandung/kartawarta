import { prisma } from "@/lib/prisma";
import { ApiError, errorResponse, requireAuth, successResponse } from "@/lib/api-utils";
import { canManageTiktok } from "@/lib/tiktok/specs";

export const dynamic = "force-dynamic";

/**
 * GET /api/tiktok/youtube/status
 * Reports clipper readiness so the UI honestly surfaces whether AI auto-clip
 * (Deepgram, Groq Whisper, or OmniRoute Whisper) is configured.
 */
export async function GET() {
  try {
    const session = await requireAuth();
    if (!canManageTiktok(session.user.role)) throw new ApiError("Forbidden", 403);

    const dbKeys = await prisma.systemSetting
      .findMany({
        where: {
          key: {
            in: [
              "deepgram_api_key",
              "groq_api_key",
              "omniroute_enabled",
              "omniroute_base_url",
            ],
          },
        },
        select: { key: true, value: true },
      })
      .catch(() => []);

    const getDb = (k: string) =>
      (dbKeys.find((r) => r.key === k)?.value || "").trim();

    const deepgramConfigured = Boolean(
      getDb("deepgram_api_key") ||
        (process.env.DEEPGRAM_API_KEY && process.env.DEEPGRAM_API_KEY.trim()),
    );
    const groqConfigured = Boolean(
      getDb("groq_api_key") ||
        (process.env.GROQ_API_KEY && process.env.GROQ_API_KEY.trim()),
    );
    const omniEnabledVal = (getDb("omniroute_enabled") || process.env.OMNIROUTE_ENABLED || "").toLowerCase();
    const omniDisabled =
      omniEnabledVal === "false" || omniEnabledVal === "0" || omniEnabledVal === "no" || omniEnabledVal === "off";
    const omnirouteConfigured = Boolean(
      !omniDisabled &&
        (getDb("omniroute_base_url") ||
          (process.env.OMNIROUTE_BASE_URL && process.env.OMNIROUTE_BASE_URL.trim())),
    );
    const cookiesConfigured = Boolean(
      process.env.YTDLP_COOKIES && process.env.YTDLP_COOKIES.trim(),
    );

    return successResponse({
      deepgramConfigured,
      groqConfigured,
      omnirouteConfigured,
      sttReady: deepgramConfigured || groqConfigured || omnirouteConfigured,
      cookiesConfigured,
      directModeReady: true,
      uploadModeReady: true,
    });
  } catch (err) {
    return errorResponse(err);
  }
}
