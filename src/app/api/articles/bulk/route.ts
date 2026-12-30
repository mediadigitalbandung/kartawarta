import { NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { z } from "zod";
import {
  successResponse,
  errorResponse,
  requireRole,
  logAudit,
  ApiError,
} from "@/lib/api-utils";
import { onArticlePublished, onArticleUnpublished, generateSeoTitle, generateSeoDescription } from "@/lib/seo-auto";
import { checkArticleQuality } from "@/lib/article-quality";

const bulkActionSchema = z.object({
  action: z.enum(["archive", "delete", "publish"]),
  ids: z.array(z.string()).min(1).max(200),
});

// POST /api/articles/bulk
export async function POST(request: NextRequest) {
  try {
    const session = await requireRole(["SUPER_ADMIN", "CHIEF_EDITOR", "EDITOR"]);
    const body = await request.json();
    const { action, ids } = bulkActionSchema.parse(body);

    const isSuper = session.user.role === "SUPER_ADMIN";
    const isEditor = session.user.role === "EDITOR" || session.user.role === "CHIEF_EDITOR";
    const editScope = isSuper
      ? {}
      : isEditor
        ? {
            OR: [
              { authorId: session.user.id },
              { assignedEditorId: session.user.id },
              { reviewedBy: session.user.id },
            ],
          }
        : { authorId: session.user.id };
    const deleteScope = isSuper ? {} : { authorId: session.user.id };

    if (action === "archive") {
      const previouslyPublished = await prisma.article.findMany({
        where: { id: { in: ids }, status: "PUBLISHED", ...editScope },
        select: { id: true, slug: true, category: { select: { slug: true } } },
      });

      const archRes = await prisma.article.updateMany({
        where: { id: { in: ids }, ...editScope },
        data: {
          status: "ARCHIVED",
          publishedAt: null,
          scheduledAt: null,
        },
      });

      for (const a of previouslyPublished) {
        onArticleUnpublished({
          articleId: a.id,
          slug: a.slug,
          categorySlug: a.category?.slug ?? "",
          permanent: false,
        }).catch(() => {});
      }

      await logAudit(
        session.user.id,
        "UPDATE",
        "article",
        ids.join(","),
        `Bulk archive ${ids.length} artikel`
      );

      try {
        revalidatePath("/");
        revalidatePath("/berita");
      } catch {
        /* harmless */
      }

      return successResponse({ count: archRes.count, requested: ids.length, action: "archive" });
    }

    if (action === "publish") {
      const now = new Date();
      const candidates = await prisma.article.findMany({
        where: {
          id: { in: ids },
          status: { in: ["APPROVED", "DRAFT", "IN_REVIEW", "REJECTED"] },
          ...editScope,
        },
        select: {
          id: true,
          title: true,
          excerpt: true,
          seoTitle: true,
          seoDescription: true,
          status: true,
          content: true,
          featuredImage: true,
          approvedById: true,
          reviewedBy: true,
        },
      });

      const validIds: string[] = [];
      const approvedStampedIds: string[] = [];
      const approvedUnstampedIds: string[] = [];
      const otherValidIds: string[] = [];
      const failedReasons: string[] = [];

      for (const a of candidates) {
        const q = checkArticleQuality(a.content, a.featuredImage);
        if (!q.ok) {
          failedReasons.push(q.reason || "Konten belum memenuhi syarat");
          continue;
        }
        validIds.push(a.id);
        if (a.status === "APPROVED") {
          if (a.approvedById) {
            approvedStampedIds.push(a.id);
          } else {
            approvedUnstampedIds.push(a.id);
          }
        } else {
          otherValidIds.push(a.id);
        }
      }

      if (validIds.length === 0 && failedReasons.length > 0) {
        throw new ApiError(failedReasons[0], 400);
      }

      const [r1, r2, r3] = await Promise.all([
        approvedStampedIds.length > 0
          ? prisma.article.updateMany({
              where: { id: { in: approvedStampedIds }, status: "APPROVED" },
              data: {
                status: "PUBLISHED",
                publishedAt: now,
                verificationLabel: "VERIFIED",
                scheduledAt: null,
              },
            })
          : Promise.resolve({ count: 0 }),
        approvedUnstampedIds.length > 0
          ? prisma.article.updateMany({
              where: { id: { in: approvedUnstampedIds }, status: "APPROVED" },
              data: {
                status: "PUBLISHED",
                publishedAt: now,
                verificationLabel: "VERIFIED",
                scheduledAt: null,
                approvedById: session.user.id,
                approvedAt: now,
              },
            })
          : Promise.resolve({ count: 0 }),
        otherValidIds.length > 0
          ? prisma.article.updateMany({
              where: {
                id: { in: otherValidIds },
                status: { in: ["DRAFT", "IN_REVIEW", "REJECTED"] },
              },
              data: {
                status: "PUBLISHED",
                publishedAt: now,
                verificationLabel: "UNVERIFIED",
                scheduledAt: null,
                approvedById: session.user.id,
                approvedAt: now,
              },
            })
          : Promise.resolve({ count: 0 }),
      ]);
      const result = { count: r1.count + r2.count + r3.count };

      // Fill missing SEO fields immediately so /panel/seo reflects complete metadata right after bulk publish.
      const validIdSet = new Set(validIds);
      const seoBackfills = candidates.filter(
        (c) => validIdSet.has(c.id) && (!c.seoTitle?.trim() || !c.seoDescription?.trim()),
      );
      if (seoBackfills.length > 0) {
        await Promise.allSettled(
          seoBackfills.map((c) =>
            prisma.article.update({
              where: { id: c.id },
              data: {
                ...(!c.seoTitle?.trim() && { seoTitle: generateSeoTitle(c.title) }),
                ...(!c.seoDescription?.trim() && {
                  seoDescription: generateSeoDescription(c.excerpt, c.content),
                }),
              },
            }),
          ),
        );
      }

      await logAudit(
        session.user.id,
        "STATUS_CHANGE",
        "article",
        ids.join(","),
        `Bulk publish ${result.count} dari ${ids.length} artikel`,
      );

      // ISR cache invalidation — essential so homepage/listings reflect new articles.
      try {
        revalidatePath("/");
        revalidatePath("/berita");
      } catch {
        /* revalidatePath may be a no-op outside a route handler — harmless */
      }

      void (async () => {
        try {
          const publishedArticles =
            validIds.length > 0
              ? await prisma.article.findMany({
                  where: { id: { in: validIds }, status: "PUBLISHED" },
                  select: { id: true, slug: true },
                })
              : [];
          const queue = [...publishedArticles];
          const CONCURRENCY = 3;
          const workers: Promise<void>[] = [];
          for (let i = 0; i < CONCURRENCY; i++) {
            workers.push(
              (async () => {
                while (queue.length > 0) {
                  const a = queue.shift();
                  if (!a) break;
                  try {
                    await onArticlePublished(a.slug, a.id);
                  } catch (e) {
                    console.error("[bulk-publish-seo] fail for", a.slug, e);
                  }
                }
              })(),
            );
          }
          await Promise.all(workers);
        } catch (e) {
          console.error("[bulk-publish-seo] fan-out error:", e);
        }
      })();

      return successResponse({
        count: result.count,
        requested: ids.length,
        action: "publish",
        seoChain: "queued-background",
      });
    }

    if (action === "delete") {
      // Ownership scope: owner OR SUPER_ADMIN across all bulk actions.
      const { count, deletedPublished } = await prisma.$transaction(async (tx) => {
        const deletableRows = await tx.article.findMany({
          where: { id: { in: ids }, ...deleteScope },
          select: {
            id: true,
            slug: true,
            status: true,
            category: { select: { slug: true } },
          },
        });
        const deletable = deletableRows.map((a) => a.id);

        if (deletable.length === 0) return { count: 0, deletedPublished: [] };

        const published = deletableRows.filter((a) => a.status === "PUBLISHED");

        // Delete related records first, then the articles themselves.
        await tx.source.deleteMany({ where: { articleId: { in: deletable } } });
        await tx.correction.deleteMany({ where: { articleId: { in: deletable } } });
        await tx.revision.deleteMany({ where: { articleId: { in: deletable } } });
        await tx.comment.deleteMany({ where: { articleId: { in: deletable } } });
        await tx.report.deleteMany({ where: { articleId: { in: deletable } } });
        const res = await tx.article.deleteMany({ where: { id: { in: deletable } } });
        return { count: res.count, deletedPublished: published };
      });

      // Notify search engines (Google URL_DELETED + IndexNow), purge Cloudflare
      // cache, and drop in-process caches for every deleted published article.
      for (const a of deletedPublished) {
        onArticleUnpublished({
          articleId: a.id,
          slug: a.slug,
          categorySlug: a.category?.slug ?? "",
          permanent: true,
        }).catch(() => {});
      }

      await logAudit(
        session.user.id,
        "DELETE",
        "article",
        ids.join(","),
        `Bulk delete ${count} dari ${ids.length} artikel`
      );

      try {
        revalidatePath("/");
        revalidatePath("/berita");
      } catch {
        /* harmless */
      }

      return successResponse({ count, requested: ids.length, action: "delete" });
    }

    throw new ApiError("Invalid action", 400);
  } catch (error) {
    return errorResponse(error);
  }
}
