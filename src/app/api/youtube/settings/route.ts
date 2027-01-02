import { NextRequest } from "next/server";
import { z } from "zod";
import {
  errorResponse,
  logAudit,
  requireRole,
  successResponse,
} from "@/lib/api-utils";
import {
  fetchYoutubeChannelStats,
  getYoutubeRedirectUri,
  getYoutubeSettings,
  saveYoutubeSettings,
} from "@/lib/youtube/publisher";

export const dynamic = "force-dynamic";

function maskSecret(val: string | null | undefined): string {
  if (!val) return "";
  if (val.length <= 8) return "***";
  return `${val.slice(0, 4)}...${val.slice(-4)}`;
}

function serialize(cfg: Awaited<ReturnType<typeof getYoutubeSettings>>) {
  return {
    clientId: cfg.clientId,
    clientSecretMasked: maskSecret(cfg.clientSecret),
    hasClientSecret: Boolean(cfg.clientSecret),
    isOauthConfigured: Boolean(cfg.clientId && cfg.clientSecret),
    isConnected: Boolean(cfg.refreshToken && cfg.channelId),
    redirectUri: getYoutubeRedirectUri(),
    privacyStatus: cfg.privacyStatus,
    categoryId: cfg.categoryId,
    channelId: cfg.channelId,
    channelTitle: cfg.channelTitle,
    channelThumb: cfg.channelThumb,
    expiresAt: cfg.expiresAt,
  };
}

export async function GET() {
  try {
    await requireRole(["SUPER_ADMIN"]);
    const cfg = await getYoutubeSettings();
    const stats =
      cfg.refreshToken && cfg.channelId ? await fetchYoutubeChannelStats() : null;
    return successResponse({ ...serialize(cfg), stats });
  } catch (err) {
    return errorResponse(err);
  }
}

const updateSchema = z.object({
  clientId: z.string().max(240).optional(),
  clientSecret: z.string().max(240).optional(),
  privacyStatus: z.enum(["public", "unlisted", "private"]).optional(),
  categoryId: z.string().max(10).optional(),
});

export async function PUT(req: NextRequest) {
  try {
    const session = await requireRole(["SUPER_ADMIN"]);
    const parsed = updateSchema.parse(await req.json());
    const patch: Record<string, unknown> = { ...parsed };
    if (
      parsed.clientSecret === undefined ||
      parsed.clientSecret === "" ||
      parsed.clientSecret === "***" ||
      parsed.clientSecret.includes("...")
    ) {
      delete patch.clientSecret;
    }
    const updated = await saveYoutubeSettings(patch);
    await logAudit(
      session.user.id,
      "UPDATE",
      "youtube_settings",
      "global",
      `Updated YouTube Shorts settings (privacy=${updated.privacyStatus})`,
    );
    return successResponse(serialize(updated));
  } catch (err) {
    return errorResponse(err);
  }
}

/** Disconnect the connected YouTube channel tokens while keeping Client ID/Secret. */
export async function DELETE() {
  try {
    const session = await requireRole(["SUPER_ADMIN"]);
    const updated = await saveYoutubeSettings({
      channelId: null,
      channelTitle: null,
      channelThumb: null,
      accessToken: "",
      refreshToken: "",
      expiresAt: null,
    });
    await logAudit(
      session.user.id,
      "DISCONNECT",
      "youtube_settings",
      "global",
      "Disconnected YouTube Shorts OAuth channel",
    );
    return successResponse(serialize(updated));
  } catch (err) {
    return errorResponse(err);
  }
}
