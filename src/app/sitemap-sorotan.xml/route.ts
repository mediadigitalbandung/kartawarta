/**
 * Sitemap for /sorotan pages (10-angle analysis pages per article).
 * Lists /sorotan plus every Sorotan entry whose parent article is PUBLISHED.
 */

import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

const SITE_URL = (process.env.NEXT_PUBLIC_APP_URL || "https://kartawarta.com").replace(/\/+$/, "");

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export async function GET() {
  const rows = await prisma.sorotan.findMany({
    where: { article: { status: "PUBLISHED" } },
    select: { slug: true, updatedAt: true },
    orderBy: { updatedAt: "desc" },
    take: 49_000,
  });

  const urls = [
    `  <url>\n    <loc>${escapeXml(`${SITE_URL}/sorotan`)}</loc>\n    <changefreq>daily</changefreq>\n    <priority>0.7</priority>\n  </url>`,
    ...rows.map(
      (r) =>
        `  <url>\n    <loc>${escapeXml(`${SITE_URL}/sorotan/${r.slug}`)}</loc>\n    <lastmod>${r.updatedAt.toISOString()}</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>0.6</priority>\n  </url>`,
    ),
  ];

  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    urls.join("\n") +
    `\n</urlset>`;

  return new Response(xml, {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
    },
  });
}
