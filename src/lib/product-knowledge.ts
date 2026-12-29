/**
 * Product Knowledge text extractors for PDF, DOCX, TXT/MD, and Website URLs.
 *
 * Reuses already-installed packages (`pdf-parse` v2, `mammoth`, `cheerio`)
 * with strict SSRF protection on website fetches.
 */

import * as cheerio from "cheerio";
import { isBlockedHost } from "@/lib/youtube/multi-url";

export const MAX_SOURCE_CHARS = 6500;
export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024; // 15 MB

function normalizeText(raw: string, maxChars = MAX_SOURCE_CHARS): string {
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, maxChars);
}

export async function extractTextFromFile(
  buffer: Buffer,
  filename: string,
  mimeType: string,
): Promise<{ kind: "PDF" | "DOCX" | "TEXT"; text: string }> {
  const lower = (filename || "").toLowerCase();
  const mime = (mimeType || "").toLowerCase();

  if (lower.endsWith(".pdf") || mime === "application/pdf") {
    const { PDFParse } = await import("pdf-parse");
    const parser = new PDFParse({ data: buffer });
    let raw = "";
    try {
      const result = await parser.getText();
      raw = result.text || "";
    } finally {
      if (typeof (parser as { destroy?: () => Promise<void> }).destroy === "function") {
        await (parser as { destroy: () => Promise<void> }).destroy().catch(() => {});
      }
    }
    const text = normalizeText(raw);
    if (!text) throw new Error("PDF tidak berisi teks yang dapat dibaca (kemungkinan hasil scan gambar).");
    return { kind: "PDF", text };
  }

  if (
    lower.endsWith(".docx") ||
    mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  ) {
    const mammoth = await import("mammoth");
    const result = await mammoth.extractRawText({ buffer });
    const text = normalizeText(result.value || "");
    if (!text) throw new Error("File DOCX kosong atau tidak dapat dibaca.");
    return { kind: "DOCX", text };
  }

  if (
    lower.endsWith(".txt") ||
    lower.endsWith(".md") ||
    lower.endsWith(".csv") ||
    mime.startsWith("text/")
  ) {
    const text = normalizeText(buffer.toString("utf8"));
    if (!text) throw new Error("File teks kosong.");
    return { kind: "TEXT", text };
  }

  throw new Error("Format file tidak didukung. Gunakan PDF, DOCX, TXT, MD, atau CSV.");
}

export async function extractTextFromWebsite(rawUrl: string): Promise<{
  title: string;
  url: string;
  text: string;
}> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("URL website tidak valid.");
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Hanya URL http/https yang diperbolehkan.");
  }
  if (isBlockedHost(parsed.hostname)) {
    throw new Error("Host website tidak diizinkan (akses jaringan lokal diblokir).");
  }

  const res = await fetch(parsed.toString(), {
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; KartawartaBot/1.0; +https://kartawarta.com)",
      Accept: "text/html,text/plain;q=0.9",
    },
    redirect: "follow",
    signal: AbortSignal.timeout(15000),
  });

  if (!res.ok) {
    throw new Error(`Gagal membuka website (HTTP ${res.status}).`);
  }

  const finalUrl = res.url || parsed.toString();
  try {
    const finalParsed = new URL(finalUrl);
    if (isBlockedHost(finalParsed.hostname)) {
      throw new Error("Redirect ke alamat lokal diblokir.");
    }
  } catch (e) {
    if (e instanceof Error && e.message.includes("lokal")) throw e;
  }

  const contentType = (res.headers.get("content-type") || "").toLowerCase();
  const body = (await res.text()).slice(0, 2 * 1024 * 1024);

  if (contentType.includes("text/plain")) {
    const text = normalizeText(body);
    if (!text) throw new Error("Halaman tidak berisi teks.");
    return { title: parsed.hostname, url: finalUrl, text };
  }

  const $ = cheerio.load(body);
  $("script, style, noscript, iframe, svg, nav, footer, header, form, button").remove();

  const pageTitle =
    $("meta[property='og:title']").attr("content")?.trim() ||
    $("title").text().trim() ||
    parsed.hostname;
  const metaDesc =
    $("meta[name='description']").attr("content")?.trim() ||
    $("meta[property='og:description']").attr("content")?.trim() ||
    "";

  const mainNode = $("main, article, [role='main']").first();
  const rawBody = (mainNode.length ? mainNode.text() : $("body").text()) || "";
  const combined = [metaDesc, rawBody].filter(Boolean).join("\n\n");
  const text = normalizeText(combined);

  if (text.length < 40) {
    throw new Error("Konten teks website terlalu sedikit atau halaman memerlukan JavaScript.");
  }

  return {
    title: pageTitle.slice(0, 120),
    url: finalUrl,
    text,
  };
}
