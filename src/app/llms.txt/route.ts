/**
 * GET /llms.txt
 *
 * Machine-readable Markdown overview of Kartawarta following the llms.txt
 * convention (https://llmstxt.org) to help AI search & answer engines
 * (ChatGPT Search, Perplexity, Copilot, etc.) discover authoritative content,
 * editorial policies, topic clusters, and feeds accurately.
 */

import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const SITE_URL = (
  process.env.NEXT_PUBLIC_APP_URL || "https://kartawarta.com"
).replace(/\/+$/, "");

export async function GET() {
  const [topics, categories, latestArticles] = await Promise.all([
    prisma.topic
      .findMany({
        where: { isPublished: true },
        select: { slug: true, name: true, description: true },
        orderBy: { name: "asc" },
      })
      .catch(() => []),
    prisma.category
      .findMany({
        where: { articles: { some: { status: "PUBLISHED" } } },
        select: { slug: true, name: true, description: true },
        orderBy: { order: "asc" },
      })
      .catch(() => []),
    prisma.article
      .findMany({
        where: { status: "PUBLISHED" },
        select: { slug: true, title: true, excerpt: true, publishedAt: true },
        orderBy: { publishedAt: "desc" },
        take: 20,
      })
      .catch(() => []),
  ]);

  const lines: string[] = [
    "# Kartawarta",
    "",
    "> Media berita digital berbasis di Bandung, Jawa Barat, Indonesia. Fokus utama pada berita bisnis & ekonomi, pemerintahan, dan hukum, dilengkapi liputan olahraga, teknologi, pendidikan, hiburan, serta peristiwa lokal Bandung dan nasional.",
    "",
    "Bahasa: Bahasa Indonesia (`id-ID`)",
    `Situs resmi: ${SITE_URL}`,
    "Email redaksi: redaksi@kartawarta.com",
    "",
    "## Kebijakan & Transparansi Redaksi",
    `- [Tentang Kartawarta](${SITE_URL}/tentang): Profil, visi, dan misi redaksi.`,
    `- [Susunan Redaksi](${SITE_URL}/redaksi): Tim redaksi dan informasi penerbit.`,
    `- [Pedoman Media Siber](${SITE_URL}/pedoman-media): Standar verifikasi, koreksi, dan keberimbangan berita.`,
    `- [Kode Etik Jurnalistik](${SITE_URL}/kode-etik): Kode etik yang dipatuhi seluruh wartawan Kartawarta.`,
    `- [Kontak & Hak Jawab](${SITE_URL}/kontak): Saluran koreksi, hak jawab, dan kontak redaksi.`,
    `- [Kebijakan Privasi](${SITE_URL}/privasi): Kebijakan perlindungan data pribadi (UU PDP).`,
    "",
  ];

  if (topics.length > 0) {
    lines.push("## Topik Utama (Pillar Pages)");
    for (const t of topics) {
      const desc = (t.description || "").replace(/\s+/g, " ").trim().slice(0, 180);
      lines.push(`- [${t.name}](${SITE_URL}/topik/${t.slug})${desc ? `: ${desc}` : ""}`);
    }
    lines.push("");
  }

  if (categories.length > 0) {
    lines.push("## Kategori Berita");
    for (const c of categories) {
      const desc = (c.description || "").replace(/\s+/g, " ").trim().slice(0, 140);
      lines.push(`- [${c.name}](${SITE_URL}/kategori/${c.slug})${desc ? `: ${desc}` : ""}`);
    }
    lines.push("");
  }

  lines.push(
    "## Referensi & Data Publik",
    `- [Glossary Hukum](${SITE_URL}/glossary): Kamus istilah hukum Indonesia.`,
    `- [Direktori Lokasi Pengadilan](${SITE_URL}/lokasi): Profil dan kontak pengadilan di Jawa Barat dan sekitarnya.`,
    `- [Direktori Regulasi](${SITE_URL}/regulasi): Kumpulan UU, PP, Perpres, Permen, dan Perda.`,
    `- [Direktori Pejabat Publik](${SITE_URL}/pejabat): Profil pejabat publik Bandung & Jawa Barat.`,
    `- [Dashboard Ekonomi Bandung](${SITE_URL}/ekonomi-bandung): Indikator ekonomi Kota Bandung.`,
    `- [Pasar & Bursa](${SITE_URL}/pasar): Informasi IHSG, kurs, komoditas, dan pasar.`,
    `- [Direktori Emiten](${SITE_URL}/emiten): Profil perusahaan tercatat.`,
    `- [Kalender Emiten](${SITE_URL}/kalender-emiten): Jadwal earnings, IPO, RUPS, dan dividen.`,
    `- [APBD & Anggaran Daerah](${SITE_URL}/anggaran): Visualisasi anggaran daerah.`,
    `- [Rangkuman Berita](${SITE_URL}/rangkuman): Ringkasan berita berkala.`,
    `- [Siaran Langsung](${SITE_URL}/live): Liputan langsung peristiwa terkini.`,
    "",
    "## Feed & Sitemap",
    `- [RSS Feed](${SITE_URL}/feed.xml): 30 berita terbaru dalam format RSS 2.0.`,
    `- [Sitemap Utama](${SITE_URL}/sitemap.xml): Seluruh artikel, kategori, tag indeksabel, penulis, dan topik.`,
    `- [Google News Sitemap](${SITE_URL}/sitemap-news.xml): Artikel berita 48 jam terakhir.`,
    `- [Sitemap Glossary](${SITE_URL}/sitemap-glossary.xml): Istilah hukum terbit.`,
    `- [Sitemap Lokasi](${SITE_URL}/sitemap-lokasi.xml): Direktori pengadilan.`,
    "",
  );

  if (latestArticles.length > 0) {
    lines.push("## Berita Terbaru");
    for (const a of latestArticles) {
      const date = a.publishedAt ? a.publishedAt.toISOString().slice(0, 10) : "";
      const summary = (a.excerpt || "").replace(/\s+/g, " ").trim().slice(0, 160);
      lines.push(
        `- [${a.title}](${SITE_URL}/berita/${a.slug})${date ? ` (${date})` : ""}${summary ? `: ${summary}` : ""}`,
      );
    }
    lines.push("");
  }

  return new Response(lines.join("\n"), {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
    },
  });
}
