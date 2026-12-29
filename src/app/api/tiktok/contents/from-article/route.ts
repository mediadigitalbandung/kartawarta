import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import {
  ApiError,
  errorResponse,
  logAudit,
  requireAuth,
  successResponse,
} from "@/lib/api-utils";
import { canManageTiktok } from "@/lib/tiktok/specs";
import { getTiktokSettings } from "@/lib/tiktok/client";
import {
  draftTiktokFromArticle,
  renderTiktokContent,
  type TiktokOverlayData,
} from "@/lib/tiktok/video-generator";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const createFromArticleSchema = z.object({
  articleId: z.string().min(1),
  accountId: z.string().optional().nullable(),
  bgmUrl: z.string().optional().nullable(),
  bgmVolume: z.number().min(0).max(1).optional(),
  enableTts: z.boolean().optional(),
  autoRender: z.boolean().optional().default(true),
});

/**
 * POST /api/tiktok/contents/from-article
 *
 * Creates a TikTokContent draft from an existing PUBLISHED article using AI
 * news narration (`generateReelQuotes` + fallback), saves editable script
 * slides inside `overlayJson`, and optionally renders the 9:16 preview MP4.
 */
export async function POST(req: NextRequest) {
  try {
    const session = await requireAuth();
    if (!canManageTiktok(session.user.role)) throw new ApiError("Forbidden", 403);

    const body = await req.json();
    const input = createFromArticleSchema.parse(body);

    const article = await prisma.article.findUnique({
      where: { id: input.articleId },
      select: { id: true, status: true, title: true },
    });
    if (!article) throw new ApiError("Artikel tidak ditemukan", 404);
    if (article.status !== "PUBLISHED") {
      throw new ApiError("Hanya artikel berstatus PUBLISHED yang dapat dijadikan video TikTok.", 400);
    }

    const [draft, ttSettings] = await Promise.all([
      draftTiktokFromArticle(article.id),
      getTiktokSettings(),
    ]);

    const overlay: TiktokOverlayData = {
      hook: draft.hook,
      category: draft.category,
      featuredImage: draft.featuredImage,
      slides: draft.slides,
      enableTts: input.enableTts ?? ttSettings.enableTts,
      wpm: 230,
    };

    const created = await prisma.tiktokContent.create({
      data: {
        accountId: input.accountId || null,
        title: draft.title,
        caption: draft.caption,
        hashtags: draft.hashtags,
        sourceArticleId: article.id,
        aspectRatio: "PORTRAIT_9_16",
        bgmUrl: input.bgmUrl !== undefined ? input.bgmUrl || null : ttSettings.defaultBgmUrl || null,
        bgmVolume: input.bgmVolume ?? 0.35,
        overlayJson: overlay as unknown as object,
        status: "DRAFT",
        createdById: session.user.id,
        createdByName: session.user.name || "Redaksi",
      },
    });

    let renderResult: {
      jobId: string;
      outputUrl: string;
      thumbnailUrl: string;
      durationSec: number;
      usedTts: boolean;
    } | null = null;
    let renderError: string | null = null;

    if (input.autoRender) {
      try {
        renderResult = await renderTiktokContent(created.id);
      } catch (err) {
        renderError = err instanceof Error ? err.message : String(err);
      }
    }

    await logAudit(
      session.user.id,
      "CREATE",
      "tiktok_content",
      created.id,
      `Created TikTok draft from article "${article.title}" (rendered=${Boolean(renderResult)})`,
    );

    return successResponse(
      {
        id: created.id,
        content: created,
        render: renderResult,
        renderError,
      },
      201,
    );
  } catch (error) {
    return errorResponse(error);
  }
}
