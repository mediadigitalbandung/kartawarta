import { NextRequest } from "next/server";
import { z } from "zod";
import {
  errorResponse,
  logAudit,
  requireRole,
  successResponse,
} from "@/lib/api-utils";
import {
  getTiktokRateUsage,
  getTiktokRedirectUri,
  getTiktokSettings,
  saveTiktokSettings,
} from "@/lib/tiktok/client";

export const dynamic = "force-dynamic";

function maskSecret(val: string | null | undefined): string {
  if (!val) return "";
  if (val.length <= 8) return "***";
  return `${val.slice(0, 4)}...${val.slice(-4)}`;
}

export async function GET() {
  try {
    await requireRole(["SUPER_ADMIN"]);
    const [cfg, usage] = await Promise.all([getTiktokSettings(), getTiktokRateUsage()]);
    return successResponse({
      clientKey: cfg.clientKey,
      clientSecretMasked: maskSecret(cfg.clientSecret),
      hasClientSecret: Boolean(cfg.clientSecret),
      isOauthConfigured: Boolean(cfg.clientKey && cfg.clientSecret),
      redirectUri: getTiktokRedirectUri(),
      publishMode: cfg.publishMode,
      privacyLevel: cfg.privacyLevel,
      autoDraftOnArticlePublish: cfg.autoDraftOnArticlePublish,
      defaultBgmUrl: cfg.defaultBgmUrl,
      enableTts: cfg.enableTts,
      antiBanEnabled: cfg.antiBanEnabled,
      maxPerHour: cfg.maxPerHour,
      maxPerDay: cfg.maxPerDay,
      minGapMinutes: cfg.minGapMinutes,
      quietHoursEnabled: cfg.quietHoursEnabled,
      quietStartHour: cfg.quietStartHour,
      quietEndHour: cfg.quietEndHour,
      usage,
    });
  } catch (err) {
    return errorResponse(err);
  }
}

const updateSchema = z.object({
  clientKey: z.string().max(120).optional(),
  clientSecret: z.string().max(256).optional(),
  publishMode: z.enum(["INBOX_DRAFT", "DIRECT_POST"]).optional(),
  privacyLevel: z.enum(["PUBLIC_TO_EVERYONE", "SELF_ONLY"]).optional(),
  autoDraftOnArticlePublish: z.boolean().optional(),
  defaultBgmUrl: z.string().max(500).nullable().optional(),
  enableTts: z.boolean().optional(),
  antiBanEnabled: z.boolean().optional(),
  maxPerHour: z.number().int().min(1).max(10).optional(),
  maxPerDay: z.number().int().min(1).max(30).optional(),
  minGapMinutes: z.number().int().min(0).max(480).optional(),
  quietHoursEnabled: z.boolean().optional(),
  quietStartHour: z.number().int().min(0).max(23).optional(),
  quietEndHour: z.number().int().min(0).max(23).optional(),
});

export async function PUT(req: NextRequest) {
  try {
    const session = await requireRole(["SUPER_ADMIN"]);
    const body = await req.json();
    const parsed = updateSchema.parse(body);

    const patch: Record<string, unknown> = { ...parsed, autoDraftOnArticlePublish: false };
    // Preserve existing secret when field is blank or masked
    if (
      parsed.clientSecret === undefined ||
      parsed.clientSecret === "" ||
      parsed.clientSecret === "***" ||
      parsed.clientSecret.includes("...")
    ) {
      delete patch.clientSecret;
    }

    const updated = await saveTiktokSettings(patch);
    await logAudit(
      session.user.id,
      "UPDATE",
      "tiktok_settings",
      "global",
      `Updated TikTok settings (mode=${updated.publishMode}, antiBan=${updated.antiBanEnabled})`,
    );

    return successResponse({
      clientKey: updated.clientKey,
      clientSecretMasked: maskSecret(updated.clientSecret),
      hasClientSecret: Boolean(updated.clientSecret),
      isOauthConfigured: Boolean(updated.clientKey && updated.clientSecret),
      redirectUri: getTiktokRedirectUri(),
      publishMode: updated.publishMode,
      privacyLevel: updated.privacyLevel,
      autoDraftOnArticlePublish: updated.autoDraftOnArticlePublish,
      defaultBgmUrl: updated.defaultBgmUrl,
      enableTts: updated.enableTts,
      antiBanEnabled: updated.antiBanEnabled,
      maxPerHour: updated.maxPerHour,
      maxPerDay: updated.maxPerDay,
      minGapMinutes: updated.minGapMinutes,
      quietHoursEnabled: updated.quietHoursEnabled,
      quietStartHour: updated.quietStartHour,
      quietEndHour: updated.quietEndHour,
    });
  } catch (err) {
    return errorResponse(err);
  }
}
