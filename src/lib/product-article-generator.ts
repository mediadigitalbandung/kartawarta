/**
 * Daily Fresh-Angle SEO Article Generator for UMKM / Product Showcase.
 *
 * Avoids Google's duplicate-content / scaled-content penalty by rotating
 * through 7 genuinely distinct editorial angles (tips, problem/solution,
 * local market trends, review/value, usage ideas, FAQ/GEO, local business
 * story) so every daily update provides real reader value and naturally builds
 * internal link equity back to `/produk/<slug>`.
 *
 * Social auto-publish flags are explicitly set to `false` on these articles so
 * daily advertorials don't flood Instagram/Facebook/Threads feeds.
 */

import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import sharp from "sharp";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { callAI } from "@/lib/ai-client";
import { submitUrlToGoogle } from "@/lib/seo/google-indexing";
import { pingIndexNow } from "@/lib/seo/indexnow";
import { purgeCache } from "@/lib/cloudflare/purge";
import { clampSeoTitle, generateSeoDescription } from "@/lib/seo-auto";
import {
  buildWhatsappUrl,
  formatRupiah,
  getAllProducts,
  saveProducts,
  slugifyProduct,
  type ProductItem,
} from "./products";

const SITE_URL = (process.env.NEXT_PUBLIC_APP_URL || "https://kartawarta.com").replace(/\/+$/, "");

const DAILY_ANGLES = [
  {
    key: "tips",
    label: "Tips & Panduan Memilih",
    instruction:
      "Tulis panduan praktis cara memilih produk/jasa berkualitas di kategori ini. Masukkan tips objektif yang bermanfaat bagi pembaca, lalu rekomendasikan produk ini sebagai salah satu opsi lokal terpercaya.",
  },
  {
    key: "solusi",
    label: "Solusi Kebutuhan Harian",
    instruction:
      "Angkat masalah atau kebutuhan nyata masyarakat sehari-hari yang relevan dengan kategori produk. Jelaskan solusinya secara jelas dan alami, kemudian kaitkan dengan keunggulan produk ini.",
  },
  {
    key: "tren",
    label: "Tren & Wawasan Pasar Lokal",
    instruction:
      "Bahas tren minat konsumen dan perkembangan usaha lokal di kategori ini di kota lokasi usaha. Sisipkan produk ini sebagai contoh pelaku usaha lokal yang mengikuti kebutuhan pasar.",
  },
  {
    key: "review",
    label: "Ulasan & Keunggulan Utama",
    instruction:
      "Buat ulasan informatif mengenai kualitas, nilai harga, keunggulan utama, dan siapa yang paling cocok menggunakan produk ini. Gunakan bahasa jurnalis yang jujur dan tidak berlebihan.",
  },
  {
    key: "ide",
    label: "Inspirasi Penggunaan & Momen Spesial",
    instruction:
      "Tulis ide kreatif cara memanfaatkan, menikmati, atau menghadiahkan produk ini di berbagai momen (acara keluarga, kerja, akhir pekan, hampers, dll.).",
  },
  {
    key: "faq",
    label: "Tanya Jawab (FAQ) Sebelum Membeli",
    instruction:
      "Susun artikel berbasis pertanyaan yang paling sering dicari orang di Google tentang kategori/produk ini (format H3 pertanyaan + jawaban singkat padat) agar ramah Google PAA & AI Overview (GEO).",
  },
  {
    key: "kisah",
    label: "Dukungan Usaha & UMKM Lokal",
    instruction:
      "Sorot pentingnya mendukung ekonomi lokal melalui pelaku usaha seperti bisnis ini, nilai tambah yang ditawarkan bagi warga sekitar, dan kemudahan memesan langsung.",
  },
] as const;

export function getWibDateString(date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function parseAiArticleJson(raw: string): {
  title: string;
  excerpt: string;
  seoTitle: string;
  seoDescription: string;
  contentHtml: string;
} | null {
  const cleaned = raw.trim();
  const fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = (fence ? fence[1] : cleaned).trim();
  const first = body.indexOf("{");
  const last = body.lastIndexOf("}");
  if (first === -1 || last === -1 || last <= first) return null;

  try {
    const parsed = JSON.parse(body.slice(first, last + 1)) as Record<string, unknown>;
    const title = typeof parsed.title === "string" ? parsed.title.trim() : "";
    const contentHtml = typeof parsed.contentHtml === "string" ? parsed.contentHtml.trim() : "";
    if (!title || contentHtml.length < 250) return null;
    return {
      title: title.slice(0, 140),
      excerpt:
        typeof parsed.excerpt === "string" && parsed.excerpt.trim()
          ? parsed.excerpt.trim().slice(0, 220)
          : title.slice(0, 160),
      seoTitle:
        typeof parsed.seoTitle === "string" && parsed.seoTitle.trim()
          ? parsed.seoTitle.trim().slice(0, 70)
          : title.slice(0, 70),
      seoDescription:
        typeof parsed.seoDescription === "string" && parsed.seoDescription.trim()
          ? parsed.seoDescription.trim().slice(0, 160)
          : title.slice(0, 155),
      contentHtml,
    };
  } catch {
    return null;
  }
}

function buildFooterCtaHtml(product: ProductItem): string {
  const productUrl = `${SITE_URL}/produk/${product.slug}`;
  const waUrl = buildWhatsappUrl(product);
  const priceText = formatRupiah(product.price, product.priceLabel);

  const buttons = [
    `<a href="${escapeHtml(productUrl)}" style="display:inline-block;padding:10px 18px;background:#002045;color:#ffffff;text-decoration:none;font-weight:700;font-size:13px;margin-right:8px;margin-bottom:8px;">Lihat Detail Produk</a>`,
    waUrl
      ? `<a href="${escapeHtml(waUrl)}" target="_blank" rel="noopener noreferrer nofollow" style="display:inline-block;padding:10px 18px;background:#b7102a;color:#ffffff;text-decoration:none;font-weight:700;font-size:13px;margin-right:8px;margin-bottom:8px;">Pesan via WhatsApp</a>`
      : "",
    product.buyUrl
      ? `<a href="${escapeHtml(product.buyUrl)}" target="_blank" rel="noopener noreferrer nofollow" style="display:inline-block;padding:10px 18px;border:1px solid #002045;color:#002045;text-decoration:none;font-weight:700;font-size:13px;margin-bottom:8px;">Kunjungi Toko</a>`
      : "",
  ]
    .filter(Boolean)
    .join("");

  return `
<div style="margin-top:28px;padding:18px 20px;background:#faf9f6;border-left:4px solid #b7102a;border-top:1px solid #e5e2db;border-right:1px solid #e5e2db;border-bottom:1px solid #e5e2db;">
  <p style="margin:0 0 4px 0;font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#b7102a;">Informasi Produk · Dukungan UMKM</p>
  <p style="margin:0 0 6px 0;font-size:17px;font-weight:700;color:#141618;">${escapeHtml(product.name)} — ${escapeHtml(product.businessName)}</p>
  <p style="margin:0 0 14px 0;font-size:13px;color:#475569;">Lokasi: ${escapeHtml(product.location)} · Harga: <strong>${escapeHtml(priceText)}</strong></p>
  <div>${buttons}</div>
</div>
<p style="margin-top:16px;font-size:12px;color:#64748b;font-style:italic;">Artikel ini merupakan bagian dari program Dukungan Usaha &amp; UMKM Kartawarta (advertorial informatif).</p>
`.trim();
}

function estimateReadTime(html: string): number {
  const words = html.replace(/<[^>]+>/g, " ").trim().split(/\s+/).filter(Boolean).length;
  return Math.max(2, Math.round(words / 200));
}

/**
 * Generates a real 1200×675 (16:9) editorial framed JPEG for product articles
 * so cards on `/`, category pages, Google News/Discover, and WhatsApp OG
 * previews NEVER awkwardly crop portrait/square/wide product photos.
 */
async function createFramedProductHero(
  imageUrl: string | null | undefined,
  category: string,
): Promise<string | null> {
  if (!imageUrl) return null;
  try {
    let rawBuf: Buffer | null = null;
    if (imageUrl.startsWith("/")) {
      const publicDir = path.resolve(process.cwd(), "public");
      const rel = imageUrl.replace(/^\/+/, "");
      const localPath = path.resolve(publicDir, rel);
      if (localPath.startsWith(publicDir + path.sep)) {
        rawBuf = await fs.readFile(localPath);
      }
    } else if (/^https?:\/\//i.test(imageUrl)) {
      const res = await fetch(imageUrl, { signal: AbortSignal.timeout(10000) });
      if (res.ok) rawBuf = Buffer.from(await res.arrayBuffer());
    }
    if (!rawBuf) return imageUrl;

    const W = 1200;
    const H = 675;
    const blurredBg = await sharp(rawBuf)
      .resize(W, H, { fit: "cover", position: "centre" })
      .blur(26)
      .modulate({ brightness: 1.04, saturation: 0.9 })
      .toBuffer();

    const contained = await sharp(rawBuf)
      .resize(W - 140, H - 96, { fit: "contain", background: { r: 255, g: 255, b: 255, alpha: 0 } })
      .png()
      .toBuffer();

    const cat = (category || "PRODUK & UMKM").toUpperCase().slice(0, 22);
    const badgeW = Math.max(130, cat.length * 11 + 36);
    const overlaySvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
      <rect x="0" y="0" width="${W}" height="${H}" fill="#faf9f6" fill-opacity="0.32" />
      <rect x="14" y="14" width="${W - 28}" height="${H - 28}" fill="none" stroke="#002045" stroke-opacity="0.18" stroke-width="2" />
      <rect x="0" y="0" width="${badgeW}" height="38" fill="#002045" />
      <text x="18" y="25" font-family="'Work Sans','Helvetica',sans-serif" font-size="15" font-weight="700" fill="#ffffff" letter-spacing="1.5">${escapeHtml(cat)}</text>
      <rect x="${W - 178}" y="${H - 46}" width="154" height="28" fill="#ffffff" fill-opacity="0.92" stroke="#d6d3cb" stroke-width="1" />
      <rect x="${W - 166}" y="${H - 36}" width="8" height="8" fill="#b7102a" />
      <text x="${W - 150}" y="${H - 27}" font-family="'Work Sans','Helvetica',sans-serif" font-size="12" font-weight="700" fill="#002045" letter-spacing="1.5">KARTAWARTA</text>
    </svg>`;

    const outDir = path.join(process.cwd(), "public", "uploads", "product-heroes");
    await fs.mkdir(outDir, { recursive: true });
    const filename = `hero-${Date.now()}-${crypto.randomBytes(4).toString("hex")}.jpg`;
    const outPath = path.join(outDir, filename);

    await sharp(blurredBg)
      .composite([
        { input: Buffer.from(overlaySvg), top: 0, left: 0 },
        { input: contained, gravity: "center" },
      ])
      .jpeg({ quality: 88 })
      .toFile(outPath);

    return `/uploads/product-heroes/${filename}`;
  } catch {
    return imageUrl;
  }
}

export async function generateDailyArticleForProduct(
  productId: string,
  opts?: { userId?: string; forceSameDay?: boolean },
): Promise<{
  articleId: string;
  slug: string;
  title: string;
  angle: string;
  url: string;
}> {
  const all = await getAllProducts();
  const idx = all.findIndex((p) => p.id === productId);
  if (idx === -1) throw new Error("Produk tidak ditemukan");
  const product = all[idx];

  const todayWib = getWibDateString();
  if (!opts?.forceSameDay && product.lastArticleDate === todayWib) {
    throw new Error(`Artikel harian untuk "${product.name}" sudah dibuat hari ini (${todayWib}).`);
  }

  // Rotate cleanly through the 7 distinct angles based on articleCount + day index
  const angleIdx = (product.articleCount || 0) % DAILY_ANGLES.length;
  const angle = DAILY_ANGLES[angleIdx];
  const priceText = formatRupiah(product.price, product.priceLabel);
  const productUrl = `${SITE_URL}/produk/${product.slug}`;

  const systemPrompt = [
    "Kamu adalah jurnalis SEO senior di media digital Kartawarta (Bandung & Jawa Barat).",
    "Tugasmu menulis artikel informatif, original, bermanfaat bagi pembaca (BUKAN spam iklan keras) yang mengangkat produk usaha lokal secara natural.",
    "ATURAN SEO & KUALITAS:",
    "- Panjang isi: 500–700 kata dalam HTML bersih (gunakan tag <p>, <h2>, <h3>, <ul>, <li>, <strong>; JANGAN sertakan <html>, <body>, atau <h1>).",
    "- Wajib sisipkan 1–2 tautan internal natural <a href=\"" + productUrl + "\"> ke halaman produk.",
    "- Gunakan kata kunci relevan (nama produk, kategori, lokasi kota) secara wajar tanpa keyword stuffing.",
    "- Hindari kalimat klise AI. Gunakan bahasa Indonesia jurnalistik yang enak dibaca, faktual berdasarkan data produk.",
    "- JANGAN mengarang sertifikasi, testimoni palsu, atau angka klaim medis/keuangan.",
    "Balas HANYA JSON valid (tanpa markdown fence) dengan bentuk:",
    '{"title":"...","excerpt":"...","seoTitle":"... (maks 60 karakter)","seoDescription":"... (maks 155 karakter)","contentHtml":"<p>...</p>"}',
  ].join("\n");

  // Build compact Product Knowledge dossier (capped at 14,000 chars total)
  const sources = Array.isArray(product.knowledgeSources) ? product.knowledgeSources : [];
  let knowledgeBlock = "";
  if (sources.length > 0) {
    let budget = 14000;
    const chunks: string[] = [];
    for (const s of sources) {
      if (budget <= 200) break;
      const snippet = (s.extractedText || "").slice(0, budget).trim();
      if (!snippet) continue;
      chunks.push(`[${s.kind}] ${s.title}${s.sourceUrl ? ` (${s.sourceUrl})` : ""}:\n${snippet}`);
      budget -= snippet.length;
    }
    if (chunks.length > 0) {
      knowledgeBlock = [
        "",
        "SUMBER PRODUCT KNOWLEDGE RESMI (jadikan rujukan fakta utama; jangan mengarang spesifikasi di luar ini):",
        chunks.join("\n\n---\n\n"),
      ].join("\n");
    }
  }

  const userPrompt = [
    `Sudut pandang hari ini: ${angle.label}`,
    `Instruksi sudut pandang: ${angle.instruction}`,
    `Tanggal: ${todayWib}`,
    "",
    "Data Produk / Usaha:",
    `- Nama Produk: ${product.name}`,
    `- Nama Usaha: ${product.businessName}`,
    `- Kategori: ${product.category}`,
    `- Lokasi: ${product.location}`,
    `- Harga: ${priceText}`,
    `- Deskripsi dari pemilik: ${product.description || "Produk unggulan usaha lokal."}`,
    `- URL Halaman Produk: ${productUrl}`,
    knowledgeBlock,
  ].join("\n");

  const aiRes = await callAI({
    feature: "article_draft",
    systemPrompt,
    userPrompt,
    maxTokens: 2500,
    temperature: 0.65,
    timeoutMs: 90_000,
    userId: opts?.userId,
    articleTitle: `[Produk] ${product.name}`,
  });

  const parsed = parseAiArticleJson(aiRes.text);
  if (!parsed) {
    throw new Error("Respons AI tidak dapat diparse menjadi artikel valid. Silakan coba lagi.");
  }

  // Resolve author & category
  const author = await prisma.user.findFirst({
    where: opts?.userId ? { id: opts.userId } : { role: "SUPER_ADMIN" },
    select: { id: true },
    orderBy: { createdAt: "asc" },
  });
  if (!author) throw new Error("Akun penulis SUPER_ADMIN tidak ditemukan.");

  const category =
    (await prisma.category.findFirst({
      where: { slug: { in: ["bisnis-ekonomi", "gaya-hidup", "berita"] } },
      select: { id: true },
    })) ||
    (await prisma.category.findFirst({ select: { id: true }, orderBy: { order: "asc" } }));
  if (!category) throw new Error("Kategori artikel belum tersedia di database.");

  // Unique date-stamped slug to guarantee zero collision across daily updates
  const baseSlug = `${slugifyProduct(parsed.title) || product.slug}-${todayWib.replace(/-/g, "")}`;
  let slug = baseSlug;
  let suffix = 2;
  while (await prisma.article.findUnique({ where: { slug }, select: { id: true } })) {
    slug = `${baseSlug}-${suffix++}`;
  }

  const finalContent = `${parsed.contentHtml}\n\n${buildFooterCtaHtml(product)}`;
  const readTime = estimateReadTime(finalContent);
  const framedHeroUrl = await createFramedProductHero(product.imageUrl, product.category);
  const now = new Date();

  const article = await prisma.article.create({
    data: {
      title: parsed.title,
      slug,
      content: finalContent,
      excerpt: parsed.excerpt,
      featuredImage: framedHeroUrl || product.imageUrl || null,
      status: "PUBLISHED",
      publishedAt: now,
      readTime,
      seoTitle: clampSeoTitle(parsed.seoTitle, parsed.title),
      seoDescription:
        (parsed.seoDescription || "").trim().slice(0, 160) ||
        generateSeoDescription(parsed.excerpt, finalContent),
      authorId: author.id,
      categoryId: category.id,
      isAutoGenerated: true,
      // Explicitly prevent daily product articles from spamming Meta social feeds
      publishToInstagram: false,
      publishToFacebook: false,
      publishToTwitter: false,
    },
    select: { id: true, slug: true, title: true },
  });

  // Update product metadata
  all[idx] = {
    ...product,
    lastArticleDate: todayWib,
    lastArticleSlug: article.slug,
    articleCount: (product.articleCount || 0) + 1,
    updatedAt: now.toISOString(),
  };
  await saveProducts(all);

  // Best-effort SEO indexing & cache invalidation (non-fatal)
  const articleUrl = `${SITE_URL}/berita/${article.slug}`;
  revalidatePath("/");
  revalidatePath("/produk");
  revalidatePath(`/produk/${product.slug}`);
  revalidatePath(`/berita/${article.slug}`);
  void Promise.allSettled([
    submitUrlToGoogle(articleUrl, "URL_UPDATED"),
    pingIndexNow([articleUrl, productUrl]),
    purgeCache([`${SITE_URL}/`, productUrl, articleUrl]),
  ]);

  return {
    articleId: article.id,
    slug: article.slug,
    title: article.title,
    angle: angle.label,
    url: articleUrl,
  };
}

export async function runDailyProductArticlesCron(): Promise<{
  processed: number;
  created: Array<{ productId: string; productName: string; slug: string; angle: string }>;
  skipped: string[];
  errors: Array<{ productId: string; error: string }>;
}> {
  const all = await getAllProducts();
  const todayWib = getWibDateString();
  const eligible = all.filter((p) => p.isActive && p.dailyArticleEnabled);

  const created: Array<{ productId: string; productName: string; slug: string; angle: string }> = [];
  const skipped: string[] = [];
  const errors: Array<{ productId: string; error: string }> = [];

  // Cap at 5 daily product articles per run to keep AI cost & SEO quality safe
  let count = 0;
  for (const p of eligible) {
    if (p.lastArticleDate === todayWib) {
      skipped.push(`${p.name} (sudah terbit hari ini)`);
      continue;
    }
    if (count >= 5) {
      skipped.push(`${p.name} (batas harian 5 artikel/run)`);
      continue;
    }
    try {
      const res = await generateDailyArticleForProduct(p.id);
      created.push({
        productId: p.id,
        productName: p.name,
        slug: res.slug,
        angle: res.angle,
      });
      count += 1;
    } catch (err) {
      errors.push({
        productId: p.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { processed: count, created, skipped, errors };
}
