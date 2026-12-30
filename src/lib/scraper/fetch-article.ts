/**
 * Fetch the body of a single article from its detail URL and return
 * a cleaned, sanitised version ready for AI paraphrasing.
 *
 * Pipeline:
 *   1. Fetch HTML.
 *   2. Run Mozilla Readability to extract the main article (battle-tested,
 *      same engine as Firefox's Reader View).
 *   3. Re-sanitise the resulting HTML through our existing whitelist.
 *   4. Detect language (id vs en) on the cleaned text.
 *   5. Resolve the hero image URL — Readability fields first, then
 *      OG/twitter meta as fallback.
 */

import { JSDOM } from "jsdom";
import { Readability } from "@mozilla/readability";
import * as cheerio from "cheerio";
import { fetchHtml } from "./fetch";
import { fetchHtmlHeadless } from "./headless";
import { sanitizeHtml } from "@/lib/sanitize";
import type { ScrapedArticle, ScraperOptions } from "./types";

function detectLang(text: string): "id" | "en" | undefined {
  if (!text) return undefined;
  const sample = text.toLowerCase().slice(0, 4_000);
  // Indonesian function words (high frequency, low overlap with English)
  const idHits =
    (sample.match(/\b(yang|dengan|untuk|tidak|dari|telah|akan|adalah|pada|atau|saja|juga|sudah)\b/g) || [])
      .length;
  const enHits =
    (sample.match(/\b(the|that|with|this|have|from|will|been|were|their|which|would|could)\b/g) || [])
      .length;
  if (idHits === 0 && enHits === 0) return undefined;
  return idHits >= enHits ? "id" : "en";
}

function absolutise(href: string, base: string): string | null {
  try {
    return new URL(href, base).toString();
  } catch {
    return null;
  }
}

function extractHeroFromMeta(
  $: cheerio.CheerioAPI,
  baseUrl: string,
): string | undefined {
  const candidates = [
    $('meta[property="og:image:secure_url"]').attr("content"),
    $('meta[property="og:image"]').attr("content"),
    $('meta[name="og:image"]').attr("content"),
    $('meta[name="twitter:image"]').attr("content"),
    $('meta[name="twitter:image:src"]').attr("content"),
    $('meta[name="thumbnail"]').attr("content"),
    $('meta[itemprop="image"]').attr("content"),
    $('link[rel="image_src"]').attr("href"),
  ].filter((s): s is string => typeof s === "string" && s.trim().length > 0);
  for (const c of candidates) {
    const abs = absolutise(c.trim(), baseUrl);
    if (abs && /^https?:/i.test(abs)) return abs;
  }
  return undefined;
}

function extractHeroFromHtml(html: string, baseUrl: string): string | undefined {
  const $ = cheerio.load(html);
  const selectors = [
    "figure img",
    ".featured-image img",
    ".lead-image img",
    ".post-thumbnail img",
    ".entry-thumb img",
    ".main-image img",
    ".article-image img",
    "article img",
    "main img",
    "img",
  ];

  for (const sel of selectors) {
    const el = $(sel).first();
    if (el.length > 0) {
      const src =
        el.attr("src") ||
        el.attr("data-src") ||
        el.attr("data-original") ||
        el.attr("data-lazy-src") ||
        el.attr("srcset")?.split(",")[0]?.trim()?.split(" ")[0];
      if (src && !src.startsWith("data:")) {
        const abs = absolutise(src, baseUrl);
        if (abs && /^https?:/i.test(abs)) return abs;
      }
    }
  }

  return undefined;
}

function extractDateFromMeta(
  $: cheerio.CheerioAPI,
): Date | undefined {
  const raw =
    $('meta[property="article:published_time"]').attr("content") ||
    $('meta[name="pubdate"]').attr("content") ||
    $('meta[name="publishdate"]').attr("content") ||
    $('meta[name="date"]').attr("content") ||
    $("time[datetime]").first().attr("datetime");
  if (!raw) return undefined;
  const d = new Date(raw);
  return isNaN(d.getTime()) ? undefined : d;
}

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/**
 * Detect bot-protection, JS-shell, or upstream error pages before they ever
 * reach AI paraphrasing (prevents generating bogus articles such as
 * "Kesalahan Muat Halaman" from Slideshare's "required part couldn't load").
 */
export function detectErrorPage(title: string, plainText: string): string | null {
  const t = title.toLowerCase().trim();
  const body = plainText.toLowerCase().trim();
  const words = countWords(body);

  // High-confidence error / challenge signatures (anywhere in short-to-medium body)
  if (words < 350) {
    const hardPatterns: Array<[RegExp, string]> = [
      [/required part couldn['’]?t load|sorry,?\s+a required part couldn['’]?t load/i, "upstream JS error ('required part couldn't load')"],
      [/just a moment\.{0,3}|checking (your|if the site connection is) (browser|secure)|enable javascript and cookies to continue/i, "Cloudflare/bot challenge"],
      [/attention required!\s*\|\s*cloudflare|sorry,?\s+you have been blocked/i, "Cloudflare block page"],
      [/please verify you are (a )?human|verify you are human|complete the security check/i, "CAPTCHA / human verification page"],
      [/you need to enable javascript to run this app|please enable javascript to view/i, "JS-only shell page"],
      [/ray id:\s*[a-f0-9]{12,}/i, "Cloudflare error page"],
    ];
    for (const [re, reason] of hardPatterns) {
      if (re.test(body) || re.test(t)) return reason;
    }
  }

  // Exact/short HTTP error page titles
  if (
    /^(403\s*forbidden|404\s*(not found|error)|500\s*internal server error|502\s*bad gateway|503\s*service unavailable|access denied|attention required!?|just a moment\.{0,3}|page not found|error\s*[-|:]?\s*)/i.test(
      t,
    ) &&
    words < 200
  ) {
    return `HTTP/upstream error page (${title.slice(0, 60)})`;
  }

  // Extremely short pages claiming an error loading content
  if (
    words < 120 &&
    /(error loading (this )?page|unable to load (this )?page|failed to load|kesalahan memuat halaman|gagal memuat halaman|akses ditolak|halaman tidak ditemukan)/i.test(
      body,
    )
  ) {
    return "error loading page message";
  }

  return null;
}

export async function fetchArticle(
  url: string,
  options: ScraperOptions = {},
): Promise<ScrapedArticle> {
  let html: string;
  let finalUrl: string;
  if (options.useHeadless) {
    try {
      const res = await fetchHtmlHeadless(url, {
        timeoutMs: options.timeoutMs,
        waitForSelector: options.contentSelector ?? "article, main, .article-body, .post-content",
        userAgent: options.userAgent,
      });
      html = res.html;
      finalUrl = res.finalUrl;
    } catch (headlessErr) {
      // Fall back to plain HTTP fetch if Playwright times out on ad-heavy SSR sites.
      console.warn(
        `[fetchArticle] headless failed for ${url}, falling back to fetchHtml:`,
        headlessErr instanceof Error ? headlessErr.message : String(headlessErr),
      );
      const res = await fetchHtml(url, {
        userAgent: options.userAgent,
        timeoutMs: options.timeoutMs,
      });
      html = res.html;
      finalUrl = res.finalUrl;
    }
  } else {
    const res = await fetchHtml(url, {
      userAgent: options.userAgent,
      timeoutMs: options.timeoutMs,
    });
    html = res.html;
    finalUrl = res.finalUrl;
  }

  const $ = cheerio.load(html);

  // 1. Try manual content selector first if provided
  let articleHtml = "";
  let articleTitle = "";
  let byline: string | undefined;
  if (options.contentSelector) {
    const node = $(options.contentSelector).first();
    if (node.length > 0) {
      articleHtml = node.html() || "";
      articleTitle =
        $("h1").first().text().trim() ||
        $('meta[property="og:title"]').attr("content") ||
        $("title").text().trim();
    }
  }

  // 2. Fall back to Readability
  if (!articleHtml || articleHtml.length < 200) {
    const dom = new JSDOM(html, { url: finalUrl });
    const reader = new Readability(dom.window.document, {
      charThreshold: 200,
    });
    const parsed = reader.parse();
    if (parsed) {
      articleHtml = parsed.content || "";
      articleTitle = parsed.title || articleTitle;
      byline = parsed.byline || undefined;
    }
  }

  if (!articleHtml || articleHtml.length < 100) {
    // Final fallback: longest <article> or longest text container
    const articleNode = $("article").first();
    if (articleNode.length > 0) {
      articleHtml = articleNode.html() || "";
    } else {
      // Find element with highest <p> count
      let best = "";
      $("body *").each((_, el) => {
        const $el = $(el);
        const pCount = $el.find("p").length;
        if (pCount >= 3) {
          const html = $el.html() || "";
          if (html.length > best.length) best = html;
        }
      });
      articleHtml = best;
    }
  }

  if (!articleHtml || articleHtml.length < 100) {
    throw new Error("Could not extract article body from page");
  }

  // Title fallback to OG / <title>
  if (!articleTitle) {
    articleTitle =
      $('meta[property="og:title"]').attr("content") ||
      $("h1").first().text().trim() ||
      $("title").text().trim() ||
      "Untitled";
  }
  articleTitle = articleTitle.replace(/\s+/g, " ").trim().slice(0, 250);

  // Sanitise — same whitelist as user-submitted HTML.
  const cleanHtml = sanitizeHtml(articleHtml);

  // Plain text for excerpt + word count + lang detection
  const $body = cheerio.load(cleanHtml);
  const plain = $body.root().text().replace(/\s+/g, " ").trim();

  // Reject upstream error / bot-challenge pages before returning to AI paraphrase
  const errorReason = detectErrorPage(articleTitle, plain);
  if (errorReason) {
    throw new Error(`ERROR_PAGE_DETECTED: ${errorReason} (${finalUrl})`);
  }

  // Excerpt — first ~180 chars at word boundary
  const excerpt =
    plain.length <= 180 ? plain : plain.slice(0, 177).replace(/\s+\S*$/, "") + "…";

  const wordCount = countWords(plain);

  // Hero image: meta (og:image/twitter) on full page → custom selector → full page HTML → articleHtml
  let heroImageUrl = extractHeroFromMeta($, finalUrl);

  if (!heroImageUrl && options.imageSelector) {
    const sel = $(options.imageSelector).first();
    if (sel.length > 0) {
      const src =
        sel.attr("src") || sel.attr("data-src") || sel.attr("data-lazy-src") || sel.attr("data-original");
      if (src) {
        const abs = absolutise(src, finalUrl);
        if (abs) heroImageUrl = abs;
      }
    }
  }
  if (!heroImageUrl) {
    heroImageUrl = extractHeroFromHtml(html, finalUrl);
  }
  if (!heroImageUrl) {
    heroImageUrl = extractHeroFromHtml(articleHtml, finalUrl);
  }

  return {
    url: finalUrl,
    title: articleTitle,
    author: byline,
    excerpt,
    contentHtml: cleanHtml,
    wordCount,
    publishedAt: extractDateFromMeta($),
    heroImageUrl,
    lang: detectLang(plain),
  };
}
