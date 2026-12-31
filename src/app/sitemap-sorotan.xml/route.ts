/**
 * Sitemap for /sorotan pages — intentionally empty.
 *
 * Standalone /sorotan/[slug] pages are marked `noindex, follow` and embedded
 * directly inside their parent /berita/[slug] article so Google consolidates
 * indexing authority on main articles rather than ~24K scaled AI re-framings.
 */

export const dynamic = "force-dynamic";

export async function GET() {
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    `</urlset>`;

  return new Response(xml, {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
    },
  });
}
