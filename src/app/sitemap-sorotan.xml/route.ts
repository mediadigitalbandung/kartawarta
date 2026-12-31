/**
 * Sitemap for /sorotan pages — progressive quality-gated rollout.
 *
 * Only lists Sorotan entries whose parent article is PUBLISHED, that meet the
 * quality bar (>= 450 words + structured HTML headings/lists), and that fall
 * within `SystemSetting.sorotan_index_limit` (default 500). Uses the exact
 * same cached selector as `/sorotan/[slug]` metadata so sitemap and page
 * robots tags always agree.
 */

import { getIndexableSorotanEntries } from "@/lib/seo/sorotan-quality";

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
  const entries = await getIndexableSorotanEntries();

  const urls = entries.map(
    (r) =>
      `  <url>\n    <loc>${escapeXml(`${SITE_URL}/sorotan/${r.slug}`)}</loc>\n    <lastmod>${r.updatedAt}</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>0.6</priority>\n  </url>`,
  );

  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    (urls.length > 0 ? urls.join("\n") + "\n" : "") +
    `</urlset>`;

  return new Response(xml, {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
    },
  });
}
