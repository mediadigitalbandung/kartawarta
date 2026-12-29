import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { ApiError, errorResponse, requireAuth, successResponse } from "@/lib/api-utils";
import { canManageTiktok } from "@/lib/tiktok/specs";

export const dynamic = "force-dynamic";

/**
 * GET /api/tiktok/articles?q=...
 * Lightweight search of PUBLISHED articles for the TikTok "Dari Artikel" picker.
 */
export async function GET(req: NextRequest) {
  try {
    const session = await requireAuth();
    if (!canManageTiktok(session.user.role)) throw new ApiError("Forbidden", 403);

    const q = req.nextUrl.searchParams.get("q")?.trim() || "";
    const where: Record<string, unknown> = { status: "PUBLISHED" };
    if (q) {
      where.title = { contains: q, mode: "insensitive" };
    }
    if (session.user.role === "EDITOR") {
      where.OR = [
        { authorId: session.user.id },
        { assignedEditorId: session.user.id },
        { reviewedBy: session.user.id },
      ];
    }

    const articles = await prisma.article.findMany({
      where,
      orderBy: { publishedAt: "desc" },
      take: 25,
      select: {
        id: true,
        title: true,
        slug: true,
        excerpt: true,
        featuredImage: true,
        publishedAt: true,
        category: { select: { name: true } },
      },
    });

    return successResponse(articles);
  } catch (err) {
    return errorResponse(err);
  }
}
