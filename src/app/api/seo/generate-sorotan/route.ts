/**
 * GET /api/seo/generate-sorotan
 * Return exact counts of published articles missing Sorotan (0 angles).
 *
 * POST /api/seo/generate-sorotan
 * Batch-generate Sorotan (10 rich structured angles) for multiple articles.
 * - If `articleIds` provided, processes those exact IDs.
 * - Otherwise picks PUBLISHED articles according to `mode`:
 *   - "missing" (default): articles with 0 Sorotan (`sorotan: { none: {} }`)
 *   - "incomplete": articles with fewer than 10 Sorotan angles
 * Also returns `remainingMissing` so the UI can loop safely until 0.
 *
 * Auth: EDITOR+
 */

import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import {
  errorResponse,
  requireRole,
  successResponse,
  logAudit,
} from "@/lib/api-utils";
import { generateSorotan } from "@/lib/seo/sorotan-generator";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const bodySchema = z.object({
  articleIds: z.array(z.string()).optional(),
  limit: z.number().int().min(1).max(25).optional(),
  mode: z.enum(["missing", "incomplete", "upgrade"]).optional(),
});

export async function GET() {
  try {
    const session = await requireRole(["SUPER_ADMIN", "CHIEF_EDITOR", "EDITOR"]);
    const ownerScope =
      session.user.role === "SUPER_ADMIN" ? {} : { authorId: session.user.id };
    const [totalPublished, missingCount] = await Promise.all([
      prisma.article.count({ where: { status: "PUBLISHED", ...ownerScope } }),
      prisma.article.count({
        where: { status: "PUBLISHED", sorotan: { none: {} }, ...ownerScope },
      }),
    ]);
    return successResponse({
      totalPublished,
      missingCount,
      withSorotan: totalPublished - missingCount,
    });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = await requireRole(["SUPER_ADMIN", "CHIEF_EDITOR", "EDITOR"]);
    const isSuperAdmin = session.user.role === "SUPER_ADMIN";
    const ownerScope = isSuperAdmin ? {} : { authorId: session.user.id };
    const body = await req.json().catch(() => ({}));
    const { articleIds, limit, mode = "missing" } = bodySchema.parse(body ?? {});

    let targets: string[] = articleIds ?? [];

    if (targets.length > 0 && !isSuperAdmin) {
      // Prevent generating Sorotan for another user's articles.
      const owned = await prisma.article.findMany({
        where: { id: { in: targets }, authorId: session.user.id },
        select: { id: true },
      });
      targets = owned.map((o) => o.id);
    }

    if (targets.length === 0 && !articleIds?.length) {
      const cap = limit ?? 5;
      if (mode === "missing") {
        const missing = await prisma.article.findMany({
          where: { status: "PUBLISHED", sorotan: { none: {} }, ...ownerScope },
          select: { id: true },
          orderBy: { publishedAt: "desc" },
          take: cap,
        });
        targets = missing.map((c) => c.id);
      } else if (mode === "upgrade") {
        const latest = await prisma.article.findMany({
          where: { status: "PUBLISHED", ...ownerScope },
          select: { id: true },
          orderBy: { publishedAt: "desc" },
          take: cap,
        });
        targets = latest.map((c) => c.id);
      } else {
        const candidates = await prisma.article.findMany({
          where: { status: "PUBLISHED", ...ownerScope },
          select: {
            id: true,
            _count: { select: { sorotan: true } },
          },
          orderBy: { publishedAt: "desc" },
          take: 500,
        });
        targets = candidates
          .filter((c) => c._count.sorotan < 10)
          .slice(0, cap)
          .map((c) => c.id);
      }
    }

    const upgradeLegacy = mode === "upgrade";
    const results = [];
    for (const id of targets) {
      try {
        const r = await generateSorotan(id, { upgradeLegacy });
        results.push(r);
      } catch (err) {
        results.push({
          articleId: id,
          created: 0,
          skipped: 0,
          errors: [err instanceof Error ? err.message : String(err)],
          sorotanIds: [],
        });
      }
    }

    const totalCreated = results.reduce((s, r) => s + r.created, 0);
    const totalErrors = results.reduce((s, r) => s + r.errors.length, 0);
    const remainingMissing = await prisma.article.count({
      where: { status: "PUBLISHED", sorotan: { none: {} } },
    });

    const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? undefined;
    await logAudit(
      session.user.id,
      "SEO_GENERATE_SOROTAN",
      "Article",
      "batch",
      JSON.stringify({ mode, targets: targets.length, totalCreated, totalErrors, remainingMissing }),
      ip,
    );

    return successResponse({
      targets: targets.length,
      totalCreated,
      totalErrors,
      remainingMissing,
      results,
    });
  } catch (err) {
    return errorResponse(err);
  }
}
