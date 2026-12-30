/**
 * GET /api/public/syndication/celiol
 *
 * Public read-only JSON feed of PUBLISHED Kartawarta articles specifically
 * relevant to Celiol (commercial water dispenser). Intentionally returns
 * excerpt + hero image + canonicalUrl (NOT full body HTML) so partner blogs
 * such as celiol.cloud can showcase Kartawarta coverage without triggering
 * Google duplicate-content penalties.
 */

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

const SITE_URL = (process.env.NEXT_PUBLIC_APP_URL || "https://kartawarta.com").replace(/\/+$/, "");

function toAbsoluteUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `${SITE_URL}/${trimmed.replace(/^\/+/, "")}`;
}

export async function GET() {
  try {
    const articles = await prisma.article.findMany({
      where: {
        status: "PUBLISHED",
        OR: [
          { title: { contains: "celiol", mode: "insensitive" } },
          { content: { contains: "celiol", mode: "insensitive" } },
          { tags: { some: { slug: "celiol" } } },
        ],
      },
      orderBy: [{ publishedAt: "desc" }, { createdAt: "desc" }],
      take: 30,
      select: {
        id: true,
        slug: true,
        title: true,
        excerpt: true,
        featuredImage: true,
        readTime: true,
        publishedAt: true,
        updatedAt: true,
        category: { select: { name: true, slug: true } },
        tags: { select: { name: true, slug: true } },
      },
    });

    const items = articles.map((a) => ({
      id: `kw-${a.id}`,
      slug: a.slug,
      title: a.title,
      excerpt: a.excerpt || "",
      featuredImage: toAbsoluteUrl(a.featuredImage),
      readTime: a.readTime || 3,
      publishedAt: (a.publishedAt || a.updatedAt).toISOString(),
      category: a.category?.name || "Bisnis & Produk",
      tags: a.tags.map((t) => t.name),
      canonicalUrl: `${SITE_URL}/berita/${a.slug}`,
      source: "Kartawarta",
    }));

    return NextResponse.json(
      {
        success: true,
        source: "Kartawarta",
        siteUrl: SITE_URL,
        count: items.length,
        updatedAt: new Date().toISOString(),
        articles: items,
      },
      {
        status: 200,
        headers: {
          "Cache-Control": "public, max-age=300, s-maxage=300",
          "Access-Control-Allow-Origin": "https://celiol.cloud",
        },
      },
    );
  } catch (err) {
    console.error("[syndication/celiol] error:", err);
    return NextResponse.json(
      { success: false, error: "Internal server error" },
      { status: 500 },
    );
  }
}
