import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { z } from "zod";
import {
  successResponse,
  errorResponse,
  requireAuth,
  logAudit,
  ApiError,
  assertValidEditorAssignment,
} from "@/lib/api-utils";
import { calculateReadTime, slugify } from "@/lib/utils";
import { canApproveArticles, canViewAllArticles } from "@/lib/auth";
import { sanitizeHtml, cleanAIShortText } from "@/lib/sanitize";
import { notifyArticleStatusChange } from "@/lib/notifications";
import {
  sendArticleApprovedEmail,
  sendArticleRejectedEmail,
  sendArticlePublishedEmail,
  sendNewReviewEmail,
} from "@/lib/email";
import { onArticlePublished, onArticleUnpublished, generateSeoTitle, generateSeoDescription } from "@/lib/seo-auto";
import { extractFirstImageUrl } from "@/lib/image-extract";
import { checkArticleQuality } from "@/lib/article-quality";
import { revalidatePath } from "next/cache";
import { invalidateCachePrefix } from "@/lib/cache";
import { purgeCache } from "@/lib/cloudflare/purge";
import { getStorageDriver } from "@/lib/storage";

const updateArticleSchema = z.object({
  title: z.string().min(5).max(255).optional(),
  content: z.string().min(50).optional(),
  excerpt: z.string().max(500).optional(),
  featuredImage: z.string().optional().nullable(),
  categoryId: z.string().optional(),
  seoTitle: z.string().max(70).optional(),
  seoDescription: z.string().max(160).optional(),
  status: z.enum(["DRAFT", "IN_REVIEW", "APPROVED", "PUBLISHED", "REJECTED", "ARCHIVED"]).optional(),
  scheduledAt: z.string().datetime().optional().nullable(),
  reviewNote: z.string().max(1000).optional().nullable(),
  assignedEditorId: z.string().optional().nullable(),
  authorId: z.string().optional(),
});

// GET /api/articles/:id
export async function GET(
  request: NextRequest,
  { params: paramsPromise }: { params: Promise<{ id: string }> }
) {
  const params = await paramsPromise;
  try {
    // Panel-only endpoint (public pages read by slug via Prisma). Require auth
    // and scope: editors+ (canViewAllArticles) may open any article; creators
    // only their own + the ones assigned/directed to them.
    const session = await requireAuth();

    const article = await prisma.article.findUnique({
      where: { id: params.id },
      include: {
        author: { select: { id: true, name: true, avatar: true, bio: true } },
        category: { select: { id: true, name: true, slug: true } },
        tags: { select: { id: true, name: true, slug: true } },
        sources: true,
        corrections: { orderBy: { createdAt: "desc" } },
        revisions: { orderBy: { createdAt: "desc" }, take: 10 },
      },
    });

    if (!article) {
      throw new ApiError("Artikel tidak ditemukan", 404);
    }

    const uid = session.user.id;
    const isAssignedEditor =
      (session.user.role === "EDITOR" || session.user.role === "CHIEF_EDITOR") &&
      (article.assignedEditorId === uid || article.reviewedBy === uid);
    const canSee =
      canViewAllArticles(session.user.role) ||
      article.authorId === uid ||
      isAssignedEditor;
    if (!canSee) {
      // 404 (not 403) so we don't reveal that the article exists.
      throw new ApiError("Artikel tidak ditemukan", 404);
    }

    // Resolve reviewer name
    let reviewerName: string | null = null;
    if (article.reviewedBy) {
      const reviewer = await prisma.user.findUnique({
        where: { id: article.reviewedBy },
        select: { name: true },
      });
      reviewerName = reviewer?.name || null;
    }

    // Resolve approver name. Prefer the dedicated approvedById; for articles
    // approved before that field existed, fall back to reviewedBy when the
    // article is already APPROVED/PUBLISHED (best-effort historical).
    const approverId =
      article.approvedById ||
      (["APPROVED", "PUBLISHED"].includes(article.status) ? article.reviewedBy : null);
    let approverName: string | null = null;
    if (approverId) {
      const approver =
        approverId === article.reviewedBy
          ? { name: reviewerName }
          : await prisma.user.findUnique({
              where: { id: approverId },
              select: { name: true },
            });
      approverName = approver?.name || null;
    }
    const approvedAt = article.approvedAt || (approverId ? article.reviewedAt : null);

    return successResponse({ ...article, reviewerName, approverName, approvedAt });
  } catch (error) {
    return errorResponse(error);
  }
}

// PUT /api/articles/:id
export async function PUT(
  request: NextRequest,
  { params: paramsPromise }: { params: Promise<{ id: string }> }
) {
  const params = await paramsPromise;
  try {
    const session = await requireAuth();
    const article = await prisma.article.findUnique({
      where: { id: params.id },
      include: { sources: true },
    });

    if (!article) {
      throw new ApiError("Artikel tidak ditemukan", 404);
    }

    const isOwner = article.authorId === session.user.id;
    const isSuperAdmin = session.user.role === "SUPER_ADMIN";
    const isEditor = canApproveArticles(session.user.role);
    const isAssignedEditor =
      (session.user.role === "EDITOR" || session.user.role === "CHIEF_EDITOR") &&
      (article.assignedEditorId === session.user.id || article.reviewedBy === session.user.id);
    const isAdmin = isSuperAdmin || isAssignedEditor || (isOwner && isEditor);
    if (!isOwner && !isSuperAdmin && !isAssignedEditor) {
      throw new ApiError("Tidak memiliki akses untuk mengedit artikel ini", 403);
    }

    const body = await request.json();
    const { tags: tagNames, sources: sourcesData, reviewNote: bodyReviewNote, ...rawData } = body;
    const data = updateArticleSchema.parse({ ...rawData, reviewNote: bodyReviewNote });

    // Reject a bogus / non-editor assignedEditorId across every branch below
    // (journalist submit, editor review, admin edit). Empty/undefined is a no-op.
    await assertValidEditorAssignment(data.assignedEditorId);

    // CRIT-01: Sanitize HTML content ONCE here, before any branch uses it
    if (data.content) {
      data.content = sanitizeHtml(data.content);
    }
    // Strip AI artifact prefixes ("**SEO Title:**", "Berikut...", "(60 char)")
    // dari short fields. Penting karena beberapa flow (panel save, AI auto-fill)
    // pass raw input ke DB — browser tab title langsung tampil markdown ugly.
    if (data.title) data.title = cleanAIShortText(data.title) || data.title;
    if (data.seoTitle) data.seoTitle = cleanAIShortText(data.seoTitle);
    if (data.seoDescription) data.seoDescription = cleanAIShortText(data.seoDescription);
    if (data.excerpt) data.excerpt = cleanAIShortText(data.excerpt);

    // Featured image sync: NEVER wipe an existing hero image when `featuredImage`
    // is simply omitted from a content-only PUT. Only auto-extract from inline
    // content when the article currently has no featuredImage, or when explicitly
    // cleared to "".
    if (data.content !== undefined && data.featuredImage === undefined && !article.featuredImage) {
      data.featuredImage = extractFirstImageUrl(data.content);
    } else if (data.featuredImage === "") {
      data.featuredImage = data.content ? extractFirstImageUrl(data.content) : null;
    }

    // ===== ROLE-BASED WORKFLOW ENFORCEMENT =====

    // --- JURNALIS (article author, non-editor) ---
    if (isOwner && !isEditor) {
      // Jurnalis "Batalkan Review": IN_REVIEW -> DRAFT (only by author)
      if (data.status === "DRAFT" && article.status === "IN_REVIEW") {
        const updated = await prisma.article.update({
          where: { id: params.id },
          data: {
            status: "DRAFT",
            reviewedBy: null,
            reviewNote: null,
            verificationLabel: "UNVERIFIED",
          },
          include: {
            author: { select: { id: true, name: true } },
            category: { select: { id: true, name: true, slug: true } },
            tags: true,
            sources: true,
          },
        });

        await logAudit(
          session.user.id,
          "STATUS_CHANGE",
          "article",
          article.id,
          `Batalkan review: IN_REVIEW → DRAFT. Artikel: ${article.title}`
        );

        return successResponse(updated);
      }

      // Jurnalis can only edit if status is DRAFT or REJECTED
      if (!["DRAFT", "REJECTED"].includes(article.status)) {
        throw new ApiError("Artikel sedang dalam proses review", 403);
      }

      // Jurnalis cannot set PUBLISHED, APPROVED, or REJECTED
      if (data.status && !["DRAFT", "IN_REVIEW"].includes(data.status)) {
        throw new ApiError("Anda hanya dapat menyimpan draf atau mengirim untuk review", 403);
      }

      // If sending for review, assign an editor (use provided or random)
      let assignedReviewerId: string | null = null;
      if (data.status === "IN_REVIEW") {
        if (data.assignedEditorId && data.assignedEditorId !== "") {
          // Explicit editor assigned by user
          assignedReviewerId = data.assignedEditorId;
        } else {
          // Otomatis (random) selected by user or no editor chosen (null or empty)
          const editors = await prisma.user.findMany({
            where: {
              role: { in: ["EDITOR", "CHIEF_EDITOR"] },
              isActive: true,
            },
            select: { id: true },
          });
          if (editors.length > 0) {
            const randomIndex = Math.floor(Math.random() * editors.length);
            assignedReviewerId = editors[randomIndex].id;
          } else {
            assignedReviewerId = article.reviewedBy;
          }
        }
      } else {
        // Not sending for review (e.g. saving draft), keep current reviewer or whatever was assigned
        assignedReviewerId = data.assignedEditorId !== undefined ? (data.assignedEditorId || null) : article.reviewedBy;
      }

      // Save revision if content changed
      if (data.content && data.content !== article.content) {
        await prisma.revision.create({
          data: {
            articleId: article.id,
            content: article.content,
            title: article.title,
            changedBy: session.user.name || session.user.email,
          },
        });
      }

      const readTime = data.content ? calculateReadTime(data.content) : undefined;

      // Strip authorId & reviewNote — non-editors cannot reassign authorship or inject review notes
      const { reviewNote: _rn, authorId: _aid, ...cleanData } = data;

      const uniqueTags =
        tagNames && Array.isArray(tagNames)
          ? Array.from(
              new Map(
                tagNames
                  .map((n: string) => n.trim())
                  .filter(Boolean)
                  .map((name: string) => [slugify(name), name] as const),
              ).entries(),
            ).filter(([slug]) => Boolean(slug))
          : null;

      const updated = await prisma.article.update({
        where: { id: params.id },
        data: {
          ...cleanData,
          readTime,
          verificationLabel: "UNVERIFIED",
          reviewedBy: data.status === "IN_REVIEW" ? assignedReviewerId : article.reviewedBy,
          reviewNote: data.status === "IN_REVIEW" ? null : article.reviewNote,
          scheduledAt: cleanData.scheduledAt ? new Date(cleanData.scheduledAt) : undefined,
          ...(uniqueTags && {
            tags: {
              set: [],
              connectOrCreate: uniqueTags.map(([slug, name]) => ({
                where: { slug },
                create: { name, slug },
              })),
            },
          }),
          ...(sourcesData && Array.isArray(sourcesData) && {
            sources: {
              deleteMany: {},
              create: sourcesData
                .filter((s: { name?: string }) => s?.name?.trim())
                .map((s: { name: string; title?: string; institution?: string; url?: string }) => ({
                  name: s.name.trim(),
                  title: s.title,
                  institution: s.institution,
                  url: s.url,
                })),
            },
          }),
        },
        include: {
          author: { select: { id: true, name: true } },
          category: { select: { id: true, name: true, slug: true } },
          tags: true,
          sources: true,
        },
      });

      await logAudit(
        session.user.id,
        "UPDATE",
        "article",
        article.id,
        `${data.status ? `Status → ${data.status}. ` : ""}Jurnalis mengedit artikel: ${article.title}`
      );

      // Notify & email assigned editor when article submitted for review
      if (data.status === "IN_REVIEW" && assignedReviewerId) {
        await notifyArticleStatusChange(article.id, updated.title, "IN_REVIEW", assignedReviewerId);
        const editor = await prisma.user.findUnique({ where: { id: assignedReviewerId }, select: { email: true } });
        if (editor) await sendNewReviewEmail(editor.email, updated.title, session.user.name || "");
      }

      return successResponse(updated);
    }

    // --- EDITORS & ADMINS (SUPER_ADMIN / CHIEF_EDITOR / EDITOR) ---
    // Every editor-tier role is `isAdmin` here, so they all flow through this
    // branch and may act on ANY article (the newsroom-oversight model: editors
    // are not limited to articles assigned to them). A former EDITOR-only branch
    // that gated actions on `isAssignedEditor` lived here but was unreachable
    // (isEditor and isAdmin cover the same role set) and has been removed.
    if (isAdmin) {
      // Lock ARCHIVED articles: only explicit restore (ARCHIVED -> DRAFT) is allowed.
      if (article.status === "ARCHIVED") {
        if (data.status === "DRAFT") {
          const updated = await prisma.article.update({
            where: { id: params.id },
            data: { status: "DRAFT", verificationLabel: "UNVERIFIED" },
            include: {
              author: { select: { id: true, name: true } },
              category: { select: { id: true, name: true, slug: true } },
              tags: true,
              sources: true,
            },
          });

          await logAudit(
            session.user.id,
            "STATUS_CHANGE",
            "article",
            article.id,
            `Admin restore dari arsip (ARCHIVED → DRAFT): ${article.title}`
          );

          return successResponse(updated);
        }
        throw new ApiError(
          "Artikel yang diarsipkan harus dipulihkan ke draf terlebih dahulu sebelum diedit atau diubah statusnya.",
          400
        );
      }

      // Helper: build editable field updates so Approve/Publish/Takedown/Edit
      // all persist edited fields (title, content, featuredImage, tags, sources, etc.)
      const buildAdminContentUpdate = async () => {
        const patch: Record<string, unknown> = {};
        if (data.title) patch.title = data.title;
        if (data.content) {
          patch.content = data.content;
          patch.readTime = calculateReadTime(data.content);
        }
        if (data.excerpt !== undefined) patch.excerpt = data.excerpt;
        if (data.categoryId) patch.categoryId = data.categoryId;
        if (data.featuredImage !== undefined) patch.featuredImage = data.featuredImage;
        if (data.seoTitle !== undefined) patch.seoTitle = data.seoTitle;
        if (data.seoDescription !== undefined) patch.seoDescription = data.seoDescription;
        if (data.authorId) patch.authorId = data.authorId;
        if (tagNames && Array.isArray(tagNames)) {
          const uniqueTags = Array.from(
            new Map(
              tagNames
                .map((n: string) => n.trim())
                .filter(Boolean)
                .map((name: string) => [slugify(name), name] as const),
            ).entries(),
          ).filter(([slug]) => Boolean(slug));
          patch.tags = {
            set: [],
            connectOrCreate: uniqueTags.map(([slug, name]) => ({
              where: { slug },
              create: { name, slug },
            })),
          };
        }
        if (sourcesData && Array.isArray(sourcesData)) {
          // Atomic nested replace so existing sources aren't lost if update fails.
          patch.sources = {
            deleteMany: {},
            create: sourcesData
              .filter((s: { name?: string }) => s?.name?.trim())
              .map((s: { name: string; title?: string; institution?: string; url?: string }) => ({
                name: s.name.trim(),
                title: s.title,
                institution: s.institution,
                url: s.url,
              })),
          };
        }
        return patch;
      };

      const cleanupReplacedImage = () => {
        if (
          data.featuredImage !== undefined &&
          article.featuredImage !== data.featuredImage &&
          article.featuredImage?.startsWith("/uploads/")
        ) {
          const oldUrl = article.featuredImage;
          // Only delete from disk if no OTHER article references this same file
          // (e.g. shared product hero images across daily advertorials).
          void prisma.article
            .count({ where: { id: { not: article.id }, featuredImage: oldUrl } })
            .then((refCount) => {
              if (refCount === 0) {
                const key = oldUrl.substring("/uploads/".length);
                const storage = getStorageDriver();
                return storage.delete(key);
              }
            })
            .catch(() => {});
        }
      };

      // Admin "Kembalikan ke Editor": APPROVED -> IN_REVIEW
      if (data.status === "IN_REVIEW" && article.status === "APPROVED") {
        const updated = await prisma.article.update({
          where: { id: params.id },
          data: {
            status: "IN_REVIEW",
            verificationLabel: "UNVERIFIED",
            reviewNote: data.reviewNote || "Dikembalikan oleh admin untuk review ulang",
            reviewedAt: new Date(),
            // No longer approved — clear the approver stamp.
            approvedById: null,
            approvedAt: null,
          },
          include: {
            author: { select: { id: true, name: true } },
            category: { select: { id: true, name: true, slug: true } },
            tags: true,
            sources: true,
          },
        });

        await logAudit(
          session.user.id,
          "STATUS_CHANGE",
          "article",
          article.id,
          `Admin/Editor batalkan persetujuan: APPROVED → IN_REVIEW. Artikel: ${article.title}`
        );

        return successResponse(updated);
      }

      // Admin/Editor approve or reject articles IN_REVIEW
      if (article.status === "IN_REVIEW" && data.status && ["APPROVED", "REJECTED"].includes(data.status)) {
        if (data.status === "REJECTED" && !data.reviewNote?.trim()) {
          throw new ApiError("Alasan penolakan wajib diisi", 400);
        }

        // AdSense thin-content gate: an approval queues the article for the
        // publish cron, so enforce substance here too (not just at publish).
        if (data.status === "APPROVED") {
          const q = checkArticleQuality(
            data.content ?? article.content,
            data.featuredImage ?? article.featuredImage,
          );
          if (!q.ok) throw new ApiError(q.reason!, 400);
        }

        if (data.content && data.content !== article.content) {
          await prisma.revision.create({
            data: {
              articleId: article.id,
              title: article.title,
              content: article.content,
              changedBy: session.user.name || session.user.email,
            },
          });
        }

        const contentPatch = await buildAdminContentUpdate();
        const verificationLabel = data.status === "APPROVED" ? "VERIFIED" : "UNVERIFIED";

        const updated = await prisma.article.update({
          where: { id: params.id },
          data: {
            ...contentPatch,
            status: data.status as "APPROVED" | "REJECTED",
            verificationLabel,
            reviewNote: data.reviewNote || null,
            reviewedBy: session.user.id,
            reviewedAt: new Date(),
            // Record the approver on approval; clear it on rejection.
            approvedById: data.status === "APPROVED" ? session.user.id : null,
            approvedAt: data.status === "APPROVED" ? new Date() : null,
          },
          include: {
            author: { select: { id: true, name: true } },
            category: { select: { id: true, name: true, slug: true } },
            tags: true,
            sources: true,
          },
        });

        cleanupReplacedImage();

        await logAudit(
          session.user.id,
          "STATUS_CHANGE",
          "article",
          article.id,
          `Admin ${data.status === "APPROVED" ? "menyetujui" : "menolak"} artikel: ${updated.title}${data.reviewNote ? ` — Catatan: ${data.reviewNote}` : ""}`
        );

        // Notify & email article author
        await notifyArticleStatusChange(article.id, updated.title, data.status!, article.authorId, data.reviewNote || undefined);
        const authorAdmin = await prisma.user.findUnique({ where: { id: article.authorId }, select: { email: true } });
        if (authorAdmin) {
          if (data.status === "APPROVED") {
            await sendArticleApprovedEmail(authorAdmin.email, updated.title, updated.slug);
          } else {
            await sendArticleRejectedEmail(authorAdmin.email, updated.title, data.reviewNote || undefined);
          }
        }

        return successResponse(updated);
      }

      // Admin publish: DRAFT/IN_REVIEW/APPROVED/REJECTED -> PUBLISHED (or schedule)
      if (
        data.status === "PUBLISHED" &&
        ["DRAFT", "IN_REVIEW", "APPROVED", "REJECTED"].includes(article.status)
      ) {
        const q = checkArticleQuality(
          data.content ?? article.content,
          data.featuredImage ?? article.featuredImage,
        );
        if (!q.ok) throw new ApiError(q.reason!, 400);

        // Save revision before publish
        await prisma.revision.create({
          data: {
            articleId: article.id,
            title: article.title,
            content: article.content,
            changedBy: session.user.name || session.user.email,
          },
        });

        const contentPatch = await buildAdminContentUpdate();

        const publishApprovedById =
          article.approvedById ??
          (article.status === "APPROVED" ? article.reviewedBy : null) ??
          session.user.id;
        const publishApprovedAt =
          article.approvedAt ??
          (article.status === "APPROVED" ? article.reviewedAt : null) ??
          new Date();

        if (data.scheduledAt) {
          if (new Date(data.scheduledAt).getTime() <= Date.now()) {
            throw new ApiError("Waktu jadwal harus di masa depan", 400);
          }
          const updated = await prisma.article.update({
            where: { id: params.id },
            data: {
              ...contentPatch,
              status: "APPROVED",
              verificationLabel:
                article.status === "APPROVED"
                  ? "VERIFIED"
                  : (article.verificationLabel || "UNVERIFIED"),
              scheduledAt: new Date(data.scheduledAt),
              approvedById: publishApprovedById,
              approvedAt: publishApprovedAt,
            },
            include: {
              author: { select: { id: true, name: true } },
              category: { select: { id: true, name: true, slug: true } },
              tags: true,
              sources: true,
            },
          });

          cleanupReplacedImage();

          await logAudit(
            session.user.id,
            "STATUS_CHANGE",
            "article",
            article.id,
            `Admin menjadwalkan publikasi artikel: ${updated.title} pada ${new Date(data.scheduledAt).toLocaleString("id-ID")}`
          );

          return successResponse(updated);
        }

        const verificationLabelForPublish =
          article.status === "APPROVED" ? "VERIFIED" : (article.verificationLabel || "UNVERIFIED");

        const updated = await prisma.article.update({
          where: { id: params.id },
          data: {
            ...contentPatch,
            status: "PUBLISHED",
            verificationLabel: verificationLabelForPublish,
            publishedAt: new Date(),
            scheduledAt: null,
            approvedById: publishApprovedById,
            approvedAt: publishApprovedAt,
          },
          include: {
            author: { select: { id: true, name: true } },
            category: { select: { id: true, name: true, slug: true } },
            tags: true,
            sources: true,
          },
        });

        cleanupReplacedImage();

        await logAudit(
          session.user.id,
          "STATUS_CHANGE",
          "article",
          article.id,
          `Admin mempublikasi artikel: ${updated.title}`
        );

        await notifyArticleStatusChange(article.id, updated.title, "PUBLISHED", article.authorId);

        // SEO: auto-fill seoTitle/seoDescription if empty on the saved content.
        if (!updated.seoTitle?.trim() || !updated.seoDescription?.trim()) {
          const filledSeoTitle = !updated.seoTitle?.trim() ? generateSeoTitle(updated.title) : updated.seoTitle;
          const filledSeoDesc = !updated.seoDescription?.trim()
            ? generateSeoDescription(updated.excerpt, updated.content)
            : updated.seoDescription;
          await prisma.article.update({
            where: { id: article.id },
            data: {
              seoTitle: filledSeoTitle,
              seoDescription: filledSeoDesc,
            },
          });
          updated.seoTitle = filledSeoTitle;
          updated.seoDescription = filledSeoDesc;
        }

        void (async () => {
          try {
            const authorPub = await prisma.user.findUnique({ where: { id: article.authorId }, select: { email: true } });
            if (authorPub) await sendArticlePublishedEmail(authorPub.email, updated.title, updated.slug);
          } catch (e) {
            console.error("[publish-email] fail for", updated.slug, e);
          }
          try {
            await onArticlePublished(updated.slug, updated.id);
          } catch (e) {
            console.error("[publish-seo] fail for", updated.slug, e);
          }
        })();

        return successResponse(updated);
      }

      // Admin takedown: PUBLISHED -> DRAFT (unpublish, allow edit)
      if (article.status === "PUBLISHED" && data.status === "DRAFT") {
        const contentPatch = await buildAdminContentUpdate();
        const updated = await prisma.article.update({
          where: { id: params.id },
          data: {
            ...contentPatch,
            status: "DRAFT",
            verificationLabel: "UNVERIFIED",
            publishedAt: null,
            scheduledAt: null,
            reviewNote: data.reviewNote || null,
          },
          include: {
            author: { select: { id: true, name: true } },
            category: { select: { id: true, name: true, slug: true } },
            tags: true,
            sources: true,
          },
        });

        cleanupReplacedImage();

        await logAudit(
          session.user.id,
          "STATUS_CHANGE",
          "article",
          article.id,
          `Admin takedown artikel (PUBLISHED → DRAFT): ${updated.title}${data.reviewNote ? ` — Catatan: ${data.reviewNote}` : ""}`
        );

        onArticleUnpublished({
          articleId: article.id,
          slug: article.slug,
          categorySlug: updated.category?.slug ?? "",
          permanent: false,
        }).catch(() => {});

        return successResponse(updated);
      }

      // Admin "Arsipkan": any non-ARCHIVED status -> ARCHIVED (hide from public, lock edits)
      if (data.status === "ARCHIVED") {
        const updated = await prisma.article.update({
          where: { id: params.id },
          data: {
            status: "ARCHIVED",
            publishedAt: null,
            scheduledAt: null,
            ...(data.reviewNote !== undefined ? { reviewNote: data.reviewNote || null } : {}),
          },
          include: {
            author: { select: { id: true, name: true } },
            category: { select: { id: true, name: true, slug: true } },
            tags: true,
            sources: true,
          },
        });

        // Auto-resolve PENDING reports
        await prisma.report.updateMany({
          where: { articleId: article.id, status: "PENDING" },
          data: { status: "RESOLVED" },
        }).catch(() => {});

        if (article.status === "PUBLISHED") {
          onArticleUnpublished({
            articleId: article.id,
            slug: article.slug,
            categorySlug: updated.category?.slug ?? "",
            permanent: false,
          }).catch(() => {});
        }

        await logAudit(
          session.user.id,
          "STATUS_CHANGE",
          "article",
          article.id,
          `Admin arsipkan artikel (${article.status} → ARCHIVED): ${article.title}`
        );

        return successResponse(updated);
      }

      // Admin/Editor submitting own DRAFT/REJECTED for review, or returning IN_REVIEW/REJECTED to DRAFT
      if (
        (data.status === "IN_REVIEW" && ["DRAFT", "REJECTED"].includes(article.status)) ||
        (data.status === "DRAFT" && ["IN_REVIEW", "REJECTED"].includes(article.status))
      ) {
        if (data.content && data.content !== article.content) {
          await prisma.revision.create({
            data: {
              articleId: article.id,
              title: article.title,
              content: article.content,
              changedBy: session.user.name || session.user.email,
            },
          });
        }

        let assignedReviewerId: string | null = article.reviewedBy;
        if (data.status === "IN_REVIEW") {
          if (data.assignedEditorId) {
            assignedReviewerId = data.assignedEditorId;
          } else {
            const editors = await prisma.user.findMany({
              where: { role: { in: ["EDITOR", "CHIEF_EDITOR"] }, isActive: true },
              select: { id: true },
            });
            if (editors.length > 0) {
              assignedReviewerId = editors[Math.floor(Math.random() * editors.length)].id;
            }
          }
        } else if (article.status === "IN_REVIEW") {
          assignedReviewerId = null;
        }

        const contentPatch = await buildAdminContentUpdate();
        const updated = await prisma.article.update({
          where: { id: params.id },
          data: {
            ...contentPatch,
            status: data.status,
            verificationLabel: "UNVERIFIED",
            reviewedBy: assignedReviewerId,
            reviewNote: data.status === "IN_REVIEW" ? null : (article.status === "IN_REVIEW" ? null : article.reviewNote),
          },
          include: {
            author: { select: { id: true, name: true } },
            category: { select: { id: true, name: true, slug: true } },
            tags: true,
            sources: true,
          },
        });

        cleanupReplacedImage();

        await logAudit(
          session.user.id,
          "STATUS_CHANGE",
          "article",
          article.id,
          `Status → ${data.status} (${article.status} → ${data.status}): ${updated.title}`
        );

        if (data.status === "IN_REVIEW" && assignedReviewerId) {
          await notifyArticleStatusChange(article.id, updated.title, "IN_REVIEW", assignedReviewerId);
          const editor = await prisma.user.findUnique({ where: { id: assignedReviewerId }, select: { email: true } });
          if (editor) await sendNewReviewEmail(editor.email, updated.title, session.user.name || "");
        }

        return successResponse(updated);
      }

      // Reject any other unhandled status transition (e.g. PUBLISHED -> APPROVED/IN_REVIEW/REJECTED, DRAFT -> REJECTED/APPROVED)
      if (data.status && data.status !== article.status) {
        throw new ApiError(
          `Transisi status tidak valid: ${article.status} → ${data.status}`,
          400
        );
      }

      // Admin content edit — save changes without status change
      if (data.content && data.content !== article.content) {
        await prisma.revision.create({
          data: {
            articleId: article.id,
            title: article.title,
            content: article.content,
            changedBy: session.user.name || session.user.email,
          },
        });
      }

      const updateData = await buildAdminContentUpdate();
      if (data.assignedEditorId !== undefined) {
        updateData.assignedEditorId = data.assignedEditorId;
        if (data.assignedEditorId) {
          updateData.reviewedBy = data.assignedEditorId;
        } else {
          if (article.status === "IN_REVIEW") {
            const editors = await prisma.user.findMany({
              where: { role: { in: ["EDITOR", "CHIEF_EDITOR"] }, isActive: true },
              select: { id: true },
            });
            if (editors.length > 0) {
              const randomIndex = Math.floor(Math.random() * editors.length);
              updateData.reviewedBy = editors[randomIndex].id;
            } else {
              updateData.reviewedBy = null;
            }
          } else {
            updateData.reviewedBy = null;
          }
        }
      }

      const updated = await prisma.article.update({
        where: { id: params.id },
        data: updateData,
        include: {
          author: { select: { id: true, name: true } },
          category: { select: { id: true, name: true, slug: true } },
          tags: true,
          sources: true,
        },
      });

      cleanupReplacedImage();

      if (updated.status === "PUBLISHED") {
        try {
          revalidatePath("/");
          revalidatePath(`/berita/${updated.slug}`);
          invalidateCachePrefix("home:");
          invalidateCachePrefix("trending:");
          const SITE = process.env.NEXT_PUBLIC_APP_URL || "https://kartawarta.com";
          purgeCache([`${SITE}/berita/${updated.slug}`]).catch(() => {});
        } catch {/* swallow */}
      }

      await logAudit(session.user.id, "UPDATE", "article", article.id, `Admin mengedit artikel: ${article.title}`);
      return successResponse(updated);
    }

    // Fallback - shouldn't reach here
    throw new ApiError("Aksi tidak diizinkan", 403);
  } catch (error) {
    return errorResponse(error);
  }
}

// PATCH /api/articles/:id — assign editor
export async function PATCH(
  request: NextRequest,
  { params: paramsPromise }: { params: Promise<{ id: string }> }
) {
  const params = await paramsPromise;
  try {
    const session = await requireAuth();
    const isSuperAdmin = session.user.role === "SUPER_ADMIN";

    const article = await prisma.article.findUnique({
      where: { id: params.id },
    });

    if (!article) {
      throw new ApiError("Artikel tidak ditemukan", 404);
    }

    const isOwner = article.authorId === session.user.id;
    if (!isSuperAdmin && !isOwner) {
      throw new ApiError("Hanya Super Admin atau penulis artikel yang dapat menunjuk editor", 403);
    }

    const body = await request.json();
    const { assignedEditorId } = body;

    // Validate that the assigned user exists and has editor role
    if (assignedEditorId) {
      const editor = await prisma.user.findUnique({
        where: { id: assignedEditorId },
        select: { id: true, role: true, name: true },
      });

      if (!editor) {
        throw new ApiError("User tidak ditemukan", 404);
      }

      if (editor.role !== "EDITOR" && editor.role !== "SUPER_ADMIN") {
        throw new ApiError("User yang ditugaskan harus memiliki role Editor", 400);
      }

      const updated = await prisma.article.update({
        where: { id: params.id },
        data: {
          assignedEditorId,
          reviewedBy: assignedEditorId,
        },
        include: {
          author: { select: { id: true, name: true } },
          category: { select: { id: true, name: true, slug: true } },
          tags: true,
        },
      });

      await logAudit(
        session.user.id,
        "ASSIGN_EDITOR",
        "article",
        article.id,
        `Menugaskan editor ${editor.name} untuk artikel: ${article.title}`
      );

      return successResponse(updated);
    } else {
      // Unassign editor (also clear dangling reviewedBy on non-approved/published
      // articles so the unassigned editor immediately loses access).
      const shouldClearReviewedBy =
        Boolean(article.assignedEditorId) &&
        article.reviewedBy === article.assignedEditorId &&
        !["APPROVED", "PUBLISHED"].includes(article.status);
      const updated = await prisma.article.update({
        where: { id: params.id },
        data: {
          assignedEditorId: null,
          ...(shouldClearReviewedBy ? { reviewedBy: null } : {}),
        },
        include: {
          author: { select: { id: true, name: true } },
          category: { select: { id: true, name: true, slug: true } },
          tags: true,
        },
      });

      await logAudit(
        session.user.id,
        "UNASSIGN_EDITOR",
        "article",
        article.id,
        `Menghapus penugasan editor dari artikel: ${article.title}`
      );

      return successResponse(updated);
    }
  } catch (error) {
    return errorResponse(error);
  }
}

// DELETE /api/articles/:id
export async function DELETE(
  request: NextRequest,
  { params: paramsPromise }: { params: Promise<{ id: string }> }
) {
  const params = await paramsPromise;
  try {
    const session = await requireAuth();
    const article = await prisma.article.findUnique({
      where: { id: params.id },
      include: { category: { select: { slug: true } } },
    });

    if (!article) {
      throw new ApiError("Artikel tidak ditemukan", 404);
    }

    const isOwner = article.authorId === session.user.id;
    const isAdmin = session.user.role === "SUPER_ADMIN";

    if (!isOwner && !isAdmin) {
      throw new ApiError("Tidak memiliki akses untuk menghapus artikel ini", 403);
    }

    // Fire SEO/cache invalidation chain (with URL_DELETED to Google)
    if (article.status === "PUBLISHED") {
      await onArticleUnpublished({
        articleId: article.id,
        slug: article.slug,
        categorySlug: article.category?.slug ?? "",
        permanent: true,
      }).catch(() => {});
    }

    // Clean up featured image from local storage only if no other article uses it
    if (article.featuredImage?.startsWith("/uploads/")) {
      const refCount = await prisma.article.count({
        where: { id: { not: article.id }, featuredImage: article.featuredImage },
      });
      if (refCount === 0) {
        const key = article.featuredImage.substring("/uploads/".length);
        const storage = getStorageDriver();
        await storage.delete(key).catch(() => {});
      }
    }

    await prisma.article.delete({ where: { id: params.id } });

    await logAudit(
      session.user.id,
      "DELETE",
      "article",
      params.id,
      `Menghapus artikel: ${article.title}`
    );

    return new NextResponse(null, { status: 204 });
  } catch (error) {
    return errorResponse(error);
  }
}
