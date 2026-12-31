/**
 * Shared quality-gate & rendering helpers for Sorotan pages.
 *
 * Ensures standalone /sorotan/[slug] pages are only indexed & listed in
 * sitemap-sorotan.xml when they meet strict quality standards (>= 450 words +
 * structured HTML headings/lists/formatting) AND fall within the progressive
 * rollout cap (`SystemSetting.sorotan_index_limit`, default 500).
 *
 * This allows keeping all 10 Sorotan angles generated while preventing
 * ~24K thin plain-text pages from flooding Google's "Crawled - currently not
 * indexed" bucket all at once.
 */

import { prisma } from "@/lib/prisma";
import { getCached } from "@/lib/cache";
import { htmlToPlainParagraphs, sanitizeHtml } from "@/lib/sanitize";

export const SOROTAN_MIN_INDEX_WORDS = 450;
export const DEFAULT_SOROTAN_INDEX_LIMIT = 500;
const SEO_TITLE_MAX = 60;
const INDEXABLE_CACHE_KEY = "seo:sorotan:indexable-entries";
const INDEXABLE_CACHE_TTL_MS = 120_000;

/** Lightweight word-boundary title clamper (keeps Sorotan RSC free of seo-auto/orchestrator deps). */
export function clampSorotanTitle(raw: string | null | undefined, fallbackTitle: string): string {
  const clean = (raw || fallbackTitle || "").trim();
  if (clean.length <= SEO_TITLE_MAX) return clean;
  const suffix = " | Kartawarta";
  if (clean.endsWith(suffix)) {
    const stripped = clean.slice(0, -suffix.length).trim();
    if (stripped.length > 0 && stripped.length <= SEO_TITLE_MAX) return stripped;
  }
  const slice = clean.slice(0, SEO_TITLE_MAX - 3);
  const atBoundary = slice.replace(/\s+\S*$/, "").trim();
  return `${atBoundary || slice.trim()}...`;
}

export function stripTagsToPlainText(input: string): string {
  return (input || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export function countSorotanWords(content: string): number {
  const plain = stripTagsToPlainText(content);
  if (!plain) return 0;
  return plain.split(/\s+/).filter(Boolean).length;
}

export function hasRichStructure(content: string): boolean {
  if (!content) return false;
  return /<(h2|h3|ul|ol|table)\b/i.test(content);
}

/** True when a Sorotan entry is substantial & structured enough to index independently. */
export function isSorotanIndexable(content: string): boolean {
  return (
    countSorotanWords(content) >= SOROTAN_MIN_INDEX_WORDS &&
    hasRichStructure(content)
  );
}

/** Clean 1–2 sentence preview for embedding on /berita/[slug] without duplicating full body text. */
export function renderSorotanPreview(content: string, maxLen = 140): string {
  const plain = stripTagsToPlainText(content);
  if (plain.length <= maxLen) return plain;
  const slice = plain.slice(0, maxLen - 3);
  const atBoundary = slice.replace(/\s+\S*$/, "").trim();
  return `${atBoundary || slice.trim()}...`;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Safely render either new rich-HTML Sorotan entries or legacy plain-paragraph
 * entries into clean, sanitized HTML.
 */
export function renderSorotanSafeHtml(content: string): string {
  const raw = (content || "").trim();
  if (!raw) return "";
  if (/<(p|h2|h3|ul|ol|li|strong|em|blockquote|table)\b/i.test(raw)) {
    return sanitizeHtml(raw);
  }
  const paragraphs = htmlToPlainParagraphs(raw)
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  return paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("\n");
}

/**
 * Extract Q&A pairs from FAQ Sorotan entries for valid FAQPage JSON-LD.
 * Supports `<h3>Question?</h3><p>Answer...</p>` and `Q: ... / A: ...` patterns.
 */
export function extractFaqItems(
  content: string,
): Array<{ question: string; answer: string }> {
  if (!content) return [];
  const items: Array<{ question: string; answer: string }> = [];

  // Pattern 1: <h3>Question</h3><p>Answer</p> (may include multiple <p> until next <h>)
  const headingRegex = /<h[23][^>]*>([\s\S]*?)<\/h[23]>([\s\S]*?)(?=<h[23]\b|$)/gi;
  let match: RegExpExecArray | null;
  while ((match = headingRegex.exec(content)) !== null) {
    const q = stripTagsToPlainText(match[1]);
    const a = stripTagsToPlainText(match[2]);
    if (q.length >= 10 && a.length >= 25) {
      items.push({ question: q, answer: a.slice(0, 1200) });
    }
  }
  if (items.length >= 2) return items.slice(0, 10);

  // Pattern 2: plain text "Q: ... / A: ..." or "Pertanyaan: ... / Jawaban: ..."
  const qaItems: Array<{ question: string; answer: string }> = [];
  const plain = htmlToPlainParagraphs(content);
  const blocks = plain.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean);
  for (let i = 0; i < blocks.length; i++) {
    const qm = blocks[i].match(/^(?:Q|Pertanyaan|\d+\.\s*Q?)\s*[:.]\s*(.+)$/i);
    if (qm) {
      const next = blocks[i + 1] || "";
      const am = next.match(/^(?:A|Jawaban)\s*[:.]\s*([\s\S]+)$/i);
      const q = qm[1].trim();
      const a = (am ? am[1] : next).trim();
      if (q.length >= 10 && a.length >= 25) {
        qaItems.push({ question: q, answer: a.slice(0, 1200) });
        if (am) i++;
      }
    }
  }
  return qaItems.length >= 2 ? qaItems.slice(0, 10) : [];
}

/** Read progressive rollout cap from SystemSetting (`sorotan_index_limit`). */
export async function getSorotanIndexLimit(): Promise<number> {
  try {
    const row = await prisma.systemSetting.findUnique({
      where: { key: "sorotan_index_limit" },
      select: { value: true },
    });
    if (row?.value) {
      const parsed = parseInt(row.value.trim(), 10);
      if (Number.isFinite(parsed) && parsed >= 0) return parsed;
    }
  } catch {
    /* DB fallback */
  }
  return DEFAULT_SOROTAN_INDEX_LIMIT;
}

export interface IndexableSorotanEntry {
  slug: string;
  updatedAt: string;
}

/**
 * Cached list of the top-N newest published Sorotan entries that pass the
 * quality gate (>= 450 words + rich HTML structure). Both sitemap-sorotan.xml
 * and /sorotan/[slug] metadata read this exact source so they never disagree.
 */
export async function getIndexableSorotanEntries(): Promise<IndexableSorotanEntry[]> {
  return getCached<IndexableSorotanEntry[]>(
    INDEXABLE_CACHE_KEY,
    INDEXABLE_CACHE_TTL_MS,
    async () => {
      const limit = await getSorotanIndexLimit();
      if (limit <= 0) return [];

      // Scan newest published Sorotan entries in bounded chunks to find up to `limit` qualifying rows.
      const scanCap = Math.min(Math.max(limit * 4, 1500), 6000);
      const rows = await prisma.sorotan.findMany({
        where: { article: { status: "PUBLISHED" } },
        select: { slug: true, content: true, updatedAt: true },
        orderBy: { updatedAt: "desc" },
        take: scanCap,
      });

      const qualifying: IndexableSorotanEntry[] = [];
      for (const r of rows) {
        if (isSorotanIndexable(r.content)) {
          qualifying.push({
            slug: r.slug,
            updatedAt: r.updatedAt.toISOString(),
          });
          if (qualifying.length >= limit) break;
        }
      }
      return qualifying;
    },
  );
}

/** True if a specific Sorotan slug is currently approved for indexing. */
export async function isSorotanSlugApprovedForIndex(
  slug: string,
  content: string,
): Promise<boolean> {
  if (!isSorotanIndexable(content)) return false;
  const entries = await getIndexableSorotanEntries();
  return entries.some((e) => e.slug === slug);
}
