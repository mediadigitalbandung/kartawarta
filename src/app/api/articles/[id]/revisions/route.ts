import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  successResponse,
  errorResponse,
  requireAuth,
  ApiError,
  parsePagination,
} from "@/lib/api-utils";
import { canViewAllArticles } from "@/lib/auth";

// GET /api/articles/:id/revisions
export async function GET(
  request: NextRequest,
  { params: paramsPromise }: { params: Promise<{ id: string }> }
) {
  const params = await paramsPromise;
  try {
    const session = await requireAuth();

    const article = await prisma.article.findUnique({
      where: { id: params.id },
      select: { id: true, authorId: true, reviewedBy: true, assignedEditorId: true },
    });

    if (!article) {
      throw new ApiError("Artikel tidak ditemukan", 404);
    }

    // SUPER_ADMIN, the article's author, or an EDITOR assigned/reviewing this article may view revisions.
    const uid = session.user.id;
    const isAssignedEditor =
      (session.user.role === "EDITOR" || session.user.role === "CHIEF_EDITOR") &&
      (article.assignedEditorId === uid || article.reviewedBy === uid);
    const canSee =
      canViewAllArticles(session.user.role) ||
      article.authorId === uid ||
      isAssignedEditor;
    if (!canSee) {
      throw new ApiError("Artikel tidak ditemukan", 404);
    }

    const { searchParams } = new URL(request.url);
    const { page, limit, skip } = parsePagination(searchParams, { limit: 50, maxLimit: 100 });

    const [revisions, total] = await Promise.all([
      prisma.revision.findMany({
        where: { articleId: params.id },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      prisma.revision.count({ where: { articleId: params.id } }),
    ]);

    return successResponse({ revisions, total, page, limit, totalPages: Math.ceil(total / limit) });
  } catch (error) {
    return errorResponse(error);
  }
}
