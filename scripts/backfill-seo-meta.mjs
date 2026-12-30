#!/usr/bin/env node
/**
 * Backfill missing seoTitle / seoDescription and clamp seoTitle > 60 chars
 * across all PUBLISHED articles.
 *
 * Usage:
 *   node scripts/backfill-seo-meta.mjs --dry-run
 *   node scripts/backfill-seo-meta.mjs
 */
import path from "node:path";
import { PrismaClient } from "@prisma/client";

try {
  process.loadEnvFile?.(path.join(process.cwd(), ".env"));
} catch {
  /* rely on exported env */
}

const DRY_RUN = process.argv.includes("--dry-run");
const SEO_TITLE_MAX_LENGTH = 60;
const SEO_TITLE_BRAND_SUFFIX = " | Kartawarta";

function truncateAtWordBoundary(text, maxLength) {
  const clean = text.trim();
  if (clean.length <= maxLength) return clean;
  if (maxLength <= 3) return clean.slice(0, maxLength);
  const slice = clean.slice(0, maxLength - 3);
  const atBoundary = slice.replace(/\s+\S*$/, "").trim();
  const base = atBoundary.length > 0 ? atBoundary : slice.trim();
  return `${base}...`;
}

function generateSeoTitle(title) {
  const clean = (title || "").trim();
  if (clean.length <= SEO_TITLE_MAX_LENGTH - SEO_TITLE_BRAND_SUFFIX.length) {
    return `${clean}${SEO_TITLE_BRAND_SUFFIX}`;
  }
  return truncateAtWordBoundary(clean, SEO_TITLE_MAX_LENGTH);
}

function clampSeoTitle(raw, fallbackTitle) {
  const clean = (raw || "").trim();
  if (!clean) return generateSeoTitle(fallbackTitle);
  if (clean.length <= SEO_TITLE_MAX_LENGTH) return clean;
  if (clean.endsWith(SEO_TITLE_BRAND_SUFFIX)) {
    const stripped = clean.slice(0, -SEO_TITLE_BRAND_SUFFIX.length).trim();
    if (stripped.length > 0 && stripped.length <= SEO_TITLE_MAX_LENGTH) {
      return stripped;
    }
    if (stripped.length > 0) {
      return truncateAtWordBoundary(stripped, SEO_TITLE_MAX_LENGTH);
    }
  }
  return truncateAtWordBoundary(clean, SEO_TITLE_MAX_LENGTH);
}

function generateSeoDescription(excerpt, content) {
  if (excerpt && excerpt.trim().length > 20) {
    const clean = excerpt.trim();
    if (clean.length <= 155) return clean;
    return clean.substring(0, 152).replace(/\s+\S*$/, "") + "...";
  }
  const text = (content || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= 155) return text;
  return text.substring(0, 152).replace(/\s+\S*$/, "") + "...";
}

const prisma = new PrismaClient();

(async () => {
  try {
    const articles = await prisma.article.findMany({
      where: { status: "PUBLISHED" },
      select: {
        id: true,
        slug: true,
        title: true,
        excerpt: true,
        content: true,
        seoTitle: true,
        seoDescription: true,
      },
      orderBy: { publishedAt: "desc" },
    });

    let missingTitle = 0;
    let longTitle = 0;
    let missingDesc = 0;
    let updated = 0;

    for (const a of articles) {
      const data = {};
      const currentTitle = (a.seoTitle || "").trim();
      const currentDesc = (a.seoDescription || "").trim();

      if (!currentTitle) {
        data.seoTitle = generateSeoTitle(a.title);
        missingTitle++;
      } else if (currentTitle.length > SEO_TITLE_MAX_LENGTH) {
        data.seoTitle = clampSeoTitle(currentTitle, a.title);
        longTitle++;
      }

      if (!currentDesc) {
        data.seoDescription = generateSeoDescription(a.excerpt, a.content);
        missingDesc++;
      }

      if (Object.keys(data).length > 0) {
        if (DRY_RUN) {
          console.log(`[dry-run] ${a.slug}`, data);
        } else {
          await prisma.article.update({ where: { id: a.id }, data });
        }
        updated++;
      }
    }

    console.log(
      `${DRY_RUN ? "[dry-run] " : ""}Scanned ${articles.length} published articles: ` +
        `${updated} need/got update (missingTitle=${missingTitle}, longTitle=${longTitle}, missingDesc=${missingDesc}).`,
    );
  } finally {
    await prisma.$disconnect();
  }
})();
