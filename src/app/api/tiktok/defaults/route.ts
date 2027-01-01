import { NextRequest } from "next/server";
import { z } from "zod";
import {
  ApiError,
  errorResponse,
  logAudit,
  requireAuth,
  successResponse,
} from "@/lib/api-utils";
import { canManageTiktok } from "@/lib/tiktok/specs";
import {
  getTiktokContentDefaults,
  saveTiktokContentDefaults,
} from "@/lib/tiktok/content-defaults";

export const dynamic = "force-dynamic";

const ALLOWED_HIGHLIGHT_COLORS = ["#FACC15", "#38BDF8", "#4ADE80", "#FB7185", "#FFFFFF"] as const;

const updateSchema = z.object({
  layoutTheme: z.enum(["EDITORIAL_NAVY", "CRIMSON_BREAKING", "DARK_MINIMAL"]).optional(),
  showHeaderBrand: z.boolean().optional(),
  showCategoryBadge: z.boolean().optional(),
  showSourceCredit: z.boolean().optional(),
  brandLabel: z.string().min(1).max(32).optional(),
  watermarkText: z.string().max(48).optional(),
  ctaClosingText: z.string().max(90).optional(),
  captionHighlightColor: z.enum(ALLOWED_HIGHLIGHT_COLORS).optional(),
  captionFontSize: z.number().int().min(42).max(68).optional(),
  defaultBgmUrl: z
    .string()
    .max(300)
    .nullable()
    .optional()
    .refine(
      (v) =>
        !v ||
        /^\/uploads\/tiktok-bgm\/[a-zA-Z0-9._-]+\.(mp3|mpeg|m4a|xm4a|mp4|aac|wav|xwav)$/i.test(v),
      "Path file backsong tidak valid",
    ),
  defaultBgmVolume: z.number().int().min(5).max(60).optional(),
  defaultVoVoice: z.enum(["kore", "aoede", "iapetus", "charon", "fenrir", "puck"]).optional(),
  defaultCategoryLabel: z.string().max(40).optional(),
  defaultSourceCredit: z.string().max(64).optional(),
  defaultHashtags: z.string().max(300).optional(),
  defaultClosingScript: z.string().max(180).optional(),
  defaultPhotoDurationSec: z.number().min(2).max(10).optional(),
  maxTotalDurationSec: z.number().int().min(30).max(90).optional(),
});

export async function GET() {
  try {
    const session = await requireAuth();
    if (!canManageTiktok(session.user.role)) throw new ApiError("Forbidden", 403);
    const defaults = await getTiktokContentDefaults();
    return successResponse(defaults);
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PUT(req: NextRequest) {
  try {
    const session = await requireAuth();
    if (!canManageTiktok(session.user.role)) throw new ApiError("Forbidden", 403);
    const body = await req.json();
    const parsed = updateSchema.parse(body);
    const updated = await saveTiktokContentDefaults(parsed);
    await logAudit(
      session.user.id,
      "UPDATE",
      "tiktok_content_defaults",
      "global",
      `Updated TikTok content defaults (theme=${updated.layoutTheme}, voice=${updated.defaultVoVoice}, bgm=${Boolean(updated.defaultBgmUrl)})`,
    );
    return successResponse(updated);
  } catch (err) {
    return errorResponse(err);
  }
}
