import { NextRequest, NextResponse } from "next/server";
import { requireRole, ApiError, logAudit } from "@/lib/api-utils";
import { prisma } from "@/lib/prisma";
import { cleanAIShortText } from "@/lib/sanitize";
import { callAI } from "@/lib/ai-client";
import {
  SEO_TITLE_MAX_LENGTH,
  clampSeoTitle,
  generateSeoDescription,
  generateSeoTitle,
} from "@/lib/seo-auto";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const session = await requireRole(["SUPER_ADMIN", "CHIEF_EDITOR"]);

    const body = await req.json().catch(() => ({}));
    const { articleIds } = (body || {}) as { articleIds?: string[] };

    // Find published articles missing SEO fields OR with seoTitle > 60 chars.
    // Prisma doesn't support string length predicates directly, so fetch
    // recent published articles (or the requested IDs) and filter in JS.
    const where: Record<string, unknown> = { status: "PUBLISHED" as const };
    if (articleIds?.length) {
      where.id = { in: articleIds };
    }

    const candidates = await prisma.article.findMany({
      where,
      select: {
        id: true,
        title: true,
        excerpt: true,
        content: true,
        seoTitle: true,
        seoDescription: true,
      },
      orderBy: { publishedAt: "desc" },
      take: articleIds?.length ? articleIds.length : 500,
    });

    const articles = candidates
      .filter((a) => {
        const titleMissing = !a.seoTitle || !a.seoTitle.trim();
        const titleTooLong = Boolean(a.seoTitle && a.seoTitle.trim().length > SEO_TITLE_MAX_LENGTH);
        const descMissing = !a.seoDescription || !a.seoDescription.trim();
        return titleMissing || titleTooLong || descMissing;
      })
      .slice(0, 50);

    if (articles.length === 0) {
      return NextResponse.json({
        success: true,
        data: {
          processed: 0,
          message: "Semua artikel sudah memiliki SEO Title (≤ 60 karakter) dan Meta Description",
        },
      });
    }

    let processed = 0;
    let aiCount = 0;
    let fallbackCount = 0;
    const results: { title: string; seoTitle?: string; seoDescription?: string }[] = [];

    for (const article of articles) {
      try {
        const updates: Record<string, string> = {};
        let usedAi = false;
        let usedFallback = false;

        const currentTitle = article.seoTitle?.trim() || "";
        const needsTitle = !currentTitle || currentTitle.length > SEO_TITLE_MAX_LENGTH;
        const needsDesc = !article.seoDescription?.trim();

        if (needsTitle) {
          if (currentTitle.length > SEO_TITLE_MAX_LENGTH) {
            // Existing title is only too long — clamp cleanly (strips " | Kartawarta"
            // or cuts at word boundary to fit <= 60) without wasting an AI call.
            updates.seoTitle = clampSeoTitle(currentTitle, article.title);
            usedFallback = true;
          } else {
            try {
              const aiRes = await callAI({
                feature: "seo_title",
                systemPrompt:
                  "Kamu adalah asisten SEO untuk media berita Indonesia. Jawab singkat dan langsung.",
                userPrompt: `Buatkan SEO title (maks ${SEO_TITLE_MAX_LENGTH} karakter) untuk artikel berita berikut. Hanya output title saja, tanpa tanda kutip. Judul: ${article.title}`,
                maxTokens: 100,
                temperature: 0.4,
                timeoutMs: 15_000,
                userId: session.user.id,
                articleTitle: article.title,
              });
              const cleaned = cleanAIShortText(aiRes.text.replace(/^["']|["']$/g, ""));
              if (cleaned) {
                updates.seoTitle = clampSeoTitle(cleaned, article.title);
                usedAi = true;
              }
            } catch {
              // Fall back to deterministic generator below
            }
            if (!updates.seoTitle) {
              updates.seoTitle = generateSeoTitle(article.title);
              usedFallback = true;
            }
          }
        }

        if (needsDesc) {
          try {
            const plainSnippet = article.content.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 800);
            const aiRes = await callAI({
              feature: "seo_description",
              systemPrompt:
                "Kamu adalah asisten SEO untuk media berita Indonesia. Jawab singkat dan langsung.",
              userPrompt: `Buatkan meta description (maks 155 karakter) untuk artikel berita berikut. Hanya output deskripsi saja, tanpa tanda kutip. Judul: ${article.title}. Konten: ${plainSnippet}`,
              maxTokens: 140,
              temperature: 0.4,
              timeoutMs: 15_000,
              userId: session.user.id,
              articleTitle: article.title,
            });
            const cleaned = cleanAIShortText(aiRes.text.replace(/^["']|["']$/g, ""));
            if (cleaned) {
              updates.seoDescription = cleaned.slice(0, 160);
              usedAi = true;
            }
          } catch {
            // Fall back to deterministic generator below
          }
          if (!updates.seoDescription) {
            updates.seoDescription = generateSeoDescription(article.excerpt, article.content);
            usedFallback = true;
          }
        }

        if (Object.keys(updates).length > 0) {
          await prisma.article.update({ where: { id: article.id }, data: updates });
          processed++;
          if (usedAi) aiCount++;
          else if (usedFallback) fallbackCount++;
          results.push({ title: article.title, ...updates });
        }
      } catch {
        // Skip failed row, continue batch
      }
    }

    const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? undefined;
    await logAudit(
      session.user.id,
      "AI_BULK_SEO",
      "Article",
      "batch",
      JSON.stringify({ processed, aiCount, fallbackCount, total: articles.length }),
      ip,
    );

    return NextResponse.json({
      success: true,
      data: {
        processed,
        aiCount,
        fallbackCount,
        total: articles.length,
        results,
        message: `${processed} artikel berhasil diperbaiki (${aiCount} via AI, ${fallbackCount} otomatis)`,
      },
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return NextResponse.json({ success: false, error: error.message }, { status: error.statusCode });
    }
    return NextResponse.json({ success: false, error: "Internal server error" }, { status: 500 });
  }
}
