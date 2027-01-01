import { NextRequest } from "next/server";
import { stat } from "node:fs/promises";
import path from "node:path";
import { prisma } from "@/lib/prisma";
import { ApiError, errorResponse, requireAuth, successResponse } from "@/lib/api-utils";
import { canManageTiktok } from "@/lib/tiktok/specs";

export const dynamic = "force-dynamic";

const SAFE_UPLOAD_IMG_RE = /^\/uploads\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9._-]+\.(jpe?g|png|webp)$/i;

function normalizeLocalUploadUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let cleaned = raw.trim();
  // Strip own domain if stored as absolute URL
  cleaned = cleaned.replace(/^https?:\/\/(?:www\.)?kartawarta\.com(?=\/uploads\/)/i, "");
  // Strip query/hash
  cleaned = cleaned.split(/[?#]/)[0];
  if (!SAFE_UPLOAD_IMG_RE.test(cleaned) || cleaned.includes("..")) return null;
  return cleaned;
}

function stripHtmlToText(html: string | null | undefined): string {
  if (!html) return "";
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();
}

async function fileExistsInUploads(relUrl: string): Promise<boolean> {
  const uploadsRoot = path.resolve(process.cwd(), "public", "uploads");
  const fullPath = path.resolve(process.cwd(), "public", relUrl.replace(/^\/+/, ""));
  if (!fullPath.startsWith(uploadsRoot + path.sep)) return false;
  const st = await stat(fullPath).catch(() => null);
  return Boolean(st && st.isFile() && st.size > 0);
}

/**
 * GET /api/tiktok/articles?q=...       -> searchable list of PUBLISHED articles
 * GET /api/tiktok/articles?id=<id>     -> article detail + extracted local images + bodySummary
 */
export async function GET(req: NextRequest) {
  try {
    const session = await requireAuth();
    if (!canManageTiktok(session.user.role)) throw new ApiError("Forbidden", 403);

    const id = req.nextUrl.searchParams.get("id")?.trim();
    if (id) {
      const article = await prisma.article.findUnique({
        where: { id },
        select: {
          id: true,
          title: true,
          slug: true,
          status: true,
          excerpt: true,
          content: true,
          featuredImage: true,
          publishedAt: true,
          category: { select: { name: true } },
        },
      });
      if (!article) throw new ApiError("Artikel tidak ditemukan", 404);
      if (article.status !== "PUBLISHED") {
        throw new ApiError("Hanya artikel berstatus PUBLISHED yang dapat dipilih.", 400);
      }

      const candidates = new Set<string>();
      const feat = normalizeLocalUploadUrl(article.featuredImage);
      if (feat) candidates.add(feat);

      // Extract any embedded local images in article HTML body
      const imgRegex = /<img[^>]+src=["']([^"']+)["']/gi;
      let match: RegExpExecArray | null;
      while ((match = imgRegex.exec(article.content || "")) !== null) {
        const norm = normalizeLocalUploadUrl(match[1]);
        if (norm) candidates.add(norm);
        if (candidates.size >= 20) break;
      }

      const extractedImages: string[] = [];
      for (const rel of candidates) {
        if (await fileExistsInUploads(rel)) {
          extractedImages.push(rel);
        }
      }

      const bodySummary = stripHtmlToText(article.content).slice(0, 3500);
      return successResponse({
        id: article.id,
        title: article.title,
        slug: article.slug,
        excerpt: article.excerpt || "",
        bodySummary,
        featuredImage: article.featuredImage,
        publishedAt: article.publishedAt,
        category: article.category,
        extractedImages,
      });
    }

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
