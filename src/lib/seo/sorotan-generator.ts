/**
 * Sorotan generator — produces 10 rich, structured, SEO-differentiated
 * perspectives per article by delegating to `callAI()`.
 *
 * Each angle is written as a genuine standalone deep-dive (target 600–850
 * words, structured HTML with <h2>/<h3>/<ul>/<strong>, unique SEO title
 * <= 60 chars) so qualifying Sorotan pages can pass Google's quality bar and
 * be progressively indexed via `sorotan-quality.ts` + `sitemap-sorotan.xml`
 * instead of falling into "Crawled - currently not indexed".
 */

import { SorotanAngle } from "@prisma/client";
import { callAI } from "@/lib/ai-client";
import { prisma } from "@/lib/prisma";
import {
  cleanAILongText,
  cleanAIShortText,
  htmlToPlainParagraphs,
  sanitizeHtml,
} from "@/lib/sanitize";
import { clampSorotanTitle, countSorotanWords, isSorotanIndexable } from "@/lib/seo/sorotan-quality";
import { truncateSlug } from "@/lib/utils";

export const ANGLES: SorotanAngle[] = [
  "KRONOLOGI",
  "ANALISIS",
  "DAMPAK",
  "LATAR_BELAKANG",
  "PROFIL",
  "REAKSI",
  "HUKUM",
  "EKONOMI",
  "PROYEKSI",
  "FAQ",
];

const ANGLE_LABEL: Record<SorotanAngle, string> = {
  KRONOLOGI: "Kronologi",
  ANALISIS: "Analisis",
  DAMPAK: "Dampak",
  LATAR_BELAKANG: "Latar Belakang",
  PROFIL: "Profil Tokoh",
  REAKSI: "Reaksi",
  HUKUM: "Sudut Hukum",
  EKONOMI: "Sudut Ekonomi",
  PROYEKSI: "Proyeksi",
  FAQ: "Tanya Jawab (FAQ)",
};

const ANGLE_PROMPTS: Record<SorotanAngle, string> = {
  KRONOLOGI:
    "Tulis bedah sudut KRONOLOGI waktu (600–850 kata, bahasa Indonesia jurnalistik alami). Susun dengan sub-judul <h2> untuk setiap fase waktu, ditambah daftar <ul><li> lini masa berurutan berdasarkan fakta yang ada di artikel sumber. Fokus pada urutan kejadian, perubahan situasi, dan titik balik. JANGAN mengarang fakta/tanggal baru.",
  ANALISIS:
    "Tulis bedah sudut ANALISIS mendalam (600–850 kata, gaya editorial analitis tajam). Gunakan minimal 3 sub-judul <h2> (mis. Akar Masalah, Poin Kunci / Pro-Kontra dalam <ul><li>, Hal yang Belum Terjawab). Hanya gunakan fakta yang tersurat/tersirat di sumber — jangan mengarang fakta baru.",
  DAMPAK:
    "Tulis bedah sudut DAMPAK (600–850 kata). Gunakan minimal 3 sub-judul <h2> dan daftar <ul><li> yang memetakan siapa saja pihak yang terdampak, konsekuensi jangka pendek vs jangka panjang, dan hal praktis yang perlu dicermati pembaca. Jangan mengarang fakta baru.",
  LATAR_BELAKANG:
    "Tulis bedah sudut LATAR BELAKANG (600–850 kata). Gunakan minimal 3 sub-judul <h2> yang mengulas kondisi sebelum peristiwa, faktor pemicu, serta konteks sejarah/kebijakan yang membuat topik ini relevan saat ini (plus <ul><li> ringkasan poin konteks). Hanya berbasis informasi sumber.",
  PROFIL:
    "Tulis bedah sudut PROFIL TOKOH / ENTITAS KUNCI (600–850 kata). Gunakan sub-judul <h2> atau <h3> per tokoh/instansi/klub/lembaga yang disebut di artikel: peran, posisi, tindakan, dan pengaruh mereka dalam peristiwa ini, plus <ul><li> fakta penting. Jangan mengarang biografi di luar sumber.",
  REAKSI:
    "Tulis bedah sudut REAKSI & RESPONS (600–850 kata). Gunakan minimal 3 sub-judul <h2> dan daftar <ul><li> yang memetakan tanggapan pihak terkait, sorotan pengamat/publik yang relevan dengan fakta sumber, serta isu yang masih menjadi perdebatan. Tetap netral dan faktual.",
  HUKUM:
    "Tulis bedah sudut ATURAN, REGULASI & HUKUM (600–850 kata). Gunakan minimal 3 sub-judul <h2> dan <ul><li>. Jika artikel memuat UU/pasal/putusan spesifik, bahas secara akurat TANPA menambah pasal karangan. Jika artikel bukan berita hukum keras (mis. olahraga/otomotif/bisnis), bahas aturan resmi, regulasi industri, kontrak, tata kelola, atau standar kompetisi yang memang relevan dengan konteks artikel — jangan mengarang pasal.",
  EKONOMI:
    "Tulis bedah sudut EKONOMI & NILAI BISNIS (600–850 kata). Gunakan minimal 3 sub-judul <h2> dan <ul><li>. Jika ada angka/transaksi/biaya di sumber, bedah implikasinya secara akurat. Jika tidak ada angka langsung, fokus pada dampak ekonomi tidak langsung, nilai komersial, pasar, atau ekosistem industri terkait berdasarkan fakta sumber — jangan mengarang nominal.",
  PROYEKSI:
    "Tulis bedah sudut PROYEKSI & LANGKAH BERIKUTNYA (600–850 kata). Gunakan minimal 3 sub-judul <h2> dan daftar <ul><li> skenario realistis, agenda lanjutan, serta indikator yang patut dipantau pembaca ke depan. Tetap berbasis fakta sumber, hindari spekulasi liar.",
  FAQ:
    "Tulis panduan TANYA JAWAB (FAQ) lengkap (600–850 kata) berisi 5 sampai 7 pertanyaan paling sering dicari pembaca tentang topik ini. WAJIB gunakan format HTML tepat: setiap pertanyaan dibungkus <h3>Pertanyaan jelas diakhiri tanda tanya?</h3> diikuti 1–2 paragraf <p>Jawaban lugas dan informatif...</p> agar terbaca sebagai FAQ terstruktur. Tambahkan <h2> singkat di awal bila perlu. Jangan mengarang fakta baru.",
};

const SYSTEM_PROMPT = [
  "Kamu adalah editor senior SEO Kartawarta (media berita digital Bandung & Indonesia).",
  "Tugasmu menulis artikel sudut-pandang (Sorotan) yang BENAR-BENAR MENDALAM, terstruktur, dan punya judul unik yang berbeda dari judul artikel induk — agar layak diindeks Google secara mandiri tanpa dianggap duplikat atau konten tipis.",
  "ATURAN WAJIB:",
  "- Target panjang: 600–850 kata dalam HTML bersih (gunakan <h2>, <h3>, <p>, <ul>, <li>, <strong>; DILARANG <h1>, <html>, <body>, <img>, markdown code fence, atau disclaimer AI).",
  "- Judul SEO ('title') WAJIB unik, menarik, spesifik sudut pandangnya, MAKSIMAL 60 karakter, dan BUKAN format '[Label]: [Judul Artikel Asli]'.",
  "- Hanya gunakan fakta dari artikel sumber (parafrase penuh, jangan copy-paste kalimat sumber, ejaan nama orang/instansi/angka harus persis verbatim).",
  'Balas HANYA JSON valid: {"title":"judul unik <= 60 karakter","contentHtml":"<h2>...</h2><p>...</p>"}',
].join("\n");

export interface GenerateSorotanResult {
  articleId: string;
  created: number;
  skipped: number;
  errors: string[];
  sorotanIds: string[];
}

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function deriveFallbackTitle(article: { title: string }, angle: SorotanAngle): string {
  return clampSorotanTitle(`${ANGLE_LABEL[angle]}: ${article.title}`, article.title);
}

function parseSorotanJson(
  raw: string,
): { title?: string; contentHtml?: string } | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const objMatch = candidate.match(/\{[\s\S]*\}/);
  if (!objMatch) return null;
  try {
    const parsed = JSON.parse(objMatch[0]);
    if (parsed && typeof parsed === "object") {
      return {
        title: typeof parsed.title === "string" ? parsed.title : undefined,
        contentHtml:
          typeof parsed.contentHtml === "string"
            ? parsed.contentHtml
            : typeof parsed.content === "string"
              ? parsed.content
              : undefined,
      };
    }
  } catch {
    /* fallback below */
  }
  return null;
}

function toSafeSorotanHtml(raw: string): string {
  const cleaned = cleanAILongText(raw);
  if (!cleaned) return "";
  if (/<(h2|h3|p|ul|ol|li|strong)\b/i.test(cleaned)) {
    return sanitizeHtml(cleaned);
  }
  const paragraphs = htmlToPlainParagraphs(cleaned)
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  return sanitizeHtml(paragraphs.map((p) => `<p>${p}</p>`).join("\n"));
}

async function generateSingleAngle(
  article: { id: string; slug: string; title: string; content: string; excerpt: string | null },
  angle: SorotanAngle,
  existingId?: string,
): Promise<{ id: string; angle: SorotanAngle; upgraded?: boolean } | { error: string; angle: SorotanAngle }> {
  const sourceText = stripHtml(article.content);
  const context = sourceText.length > 7000 ? sourceText.slice(0, 7000) : sourceText;

  const userPrompt = `${ANGLE_PROMPTS[angle]}

JUDUL ARTIKEL SUMBER: ${article.title}
${article.excerpt ? `RINGKASAN ARTIKEL: ${article.excerpt}\n` : ""}
ISI ARTIKEL SUMBER:
${context}`;

  try {
    const result = await callAI({
      feature: "sorotan",
      systemPrompt: SYSTEM_PROMPT,
      userPrompt,
      maxTokens: 2200,
      temperature: 0.55,
      articleTitle: article.title,
    });

    const parsed = parseSorotanJson(result.text);
    const rawHtml = parsed?.contentHtml || result.text;
    const content = toSafeSorotanHtml(rawHtml);

    if (countSorotanWords(content) < 120) {
      return {
        error: `Content too short (${countSorotanWords(content)} words)`,
        angle,
      };
    }

    const aiTitle = parsed?.title ? cleanAIShortText(parsed.title) : "";
    const title = aiTitle
      ? clampSorotanTitle(aiTitle, article.title)
      : deriveFallbackTitle(article, angle);

    const slug = `${truncateSlug(article.slug, 100)}-${angle.toLowerCase()}`;
    if (existingId) {
      // Upgrade in-place so existing URLs/slugs stay valid with zero 404s.
      const sorotan = await prisma.sorotan.update({
        where: { id: existingId },
        data: {
          title,
          content,
          indexStatus: "pending",
        },
        select: { id: true },
      });
      return { id: sorotan.id, angle, upgraded: true };
    }
    const sorotan = await prisma.sorotan.create({
      data: {
        slug,
        articleId: article.id,
        angle,
        title,
        content,
        indexStatus: "pending",
      },
    });
    return { id: sorotan.id, angle };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { error: msg, angle };
  }
}

export interface GenerateSorotanOptions {
  /**
   * When true, regenerate existing Sorotan rows that do NOT yet pass
   * `isSorotanIndexable()` (updates in-place, preserving slug & id).
   */
  upgradeLegacy?: boolean;
}

/**
 * Generate all missing sorotan (all 10 angles) in controlled batches of 3
 * to avoid overwhelming upstream AI rate limits / timeouts.
 * When `options.upgradeLegacy` is true, also upgrades thin plain-text rows.
 */
export async function generateSorotan(
  articleId: string,
  options?: GenerateSorotanOptions,
): Promise<GenerateSorotanResult> {
  const upgradeLegacy = options?.upgradeLegacy === true;
  const article = await prisma.article.findUnique({
    where: { id: articleId },
    select: {
      id: true,
      slug: true,
      title: true,
      content: true,
      excerpt: true,
      sorotan: { select: { id: true, angle: true, content: true } },
    },
  });

  if (!article) {
    return {
      articleId,
      created: 0,
      skipped: 0,
      errors: ["Article not found"],
      sorotanIds: [],
    };
  }

  const existingByAngle = new Map(article.sorotan.map((s) => [s.angle, s]));
  const tasks: Array<{ angle: SorotanAngle; existingId?: string }> = [];
  let skipped = 0;

  for (const angle of ANGLES) {
    const existing = existingByAngle.get(angle);
    if (!existing) {
      tasks.push({ angle });
    } else if (upgradeLegacy && !isSorotanIndexable(existing.content)) {
      tasks.push({ angle, existingId: existing.id });
    } else {
      skipped++;
    }
  }

  const result: GenerateSorotanResult = {
    articleId,
    created: 0,
    skipped,
    errors: [],
    sorotanIds: [],
  };

  if (tasks.length === 0) {
    return result;
  }

  const CONCURRENCY = 3;
  for (let i = 0; i < tasks.length; i += CONCURRENCY) {
    const batch = tasks.slice(i, i + CONCURRENCY);
    const settled = await Promise.all(
      batch.map((t) => generateSingleAngle(article, t.angle, t.existingId)),
    );
    for (const r of settled) {
      if ("id" in r) {
        result.created += 1;
        result.sorotanIds.push(r.id);
      } else {
        result.errors.push(`${r.angle}: ${r.error}`);
      }
    }
  }

  return result;
}

/**
 * Wrapper for use in publish chains: fire `generateSorotan` only if the article
 * doesn't yet have all 10 angles. Errors are swallowed — never block caller.
 */
export async function generateSorotanIfMissing(articleId: string): Promise<void> {
  try {
    const count = await prisma.sorotan.count({ where: { articleId } });
    if (count >= ANGLES.length) return;
    await generateSorotan(articleId);
  } catch {
    // swallow — non-blocking SEO enrichment
  }
}
