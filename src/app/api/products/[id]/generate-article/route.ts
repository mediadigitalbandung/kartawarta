import { NextRequest } from "next/server";
import {
  errorResponse,
  logAudit,
  requireRole,
  successResponse,
} from "@/lib/api-utils";
import { generateDailyArticleForProduct } from "@/lib/product-article-generator";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * POST /api/products/:id/generate-article
 * Manually trigger an SEO article for a specific product (SUPER_ADMIN only).
 * Supports optional `{ forceSameDay: true }` to create an extra angle today.
 */
export async function POST(
  req: NextRequest,
  { params: paramsPromise }: { params: Promise<{ id: string }> },
) {
  try {
    const session = await requireRole(["SUPER_ADMIN"]);
    const { id } = await paramsPromise;
    const body = await req.json().catch(() => ({}));
    const forceSameDay = Boolean((body as { forceSameDay?: unknown })?.forceSameDay);

    const result = await generateDailyArticleForProduct(id, {
      userId: session.user.id,
      forceSameDay,
    });

    await logAudit(
      session.user.id,
      "CREATE",
      "product_article",
      result.articleId,
      `Generated SEO article for product ${id}: "${result.title}" (angle=${result.angle})`,
    );

    return successResponse(result, 201);
  } catch (err) {
    return errorResponse(err);
  }
}
