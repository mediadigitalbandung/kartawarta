/**
 * TikTok Editorial Frame Builder (1080×1920, 9:16).
 *
 * Upgraded broadcast-news aesthetic built specifically for TikTok retention:
 *   - Hook-first opening: full-bleed photo + bold headline in frame 1 (no blank logo intro)
 *   - Subtle Ken Burns motion via a pre-computed zoom bank (butter-smooth, zero jitter)
 *   - Proper multi-line headline wrapping with ellipsis `…` (never drops words silently)
 *   - Active-word highlight (warm gold `#facc15` → crisp white) + crimson left accent bar
 *   - Live category badge, slide step indicator (`01 / 03`), and advancing progress bar
 *   - Smooth crossfade transitions between Opening → Slides → Closing
 *   - Closing engagement CTA card over blurred article photo (comment + follow prompt)
 *   - Strict TikTok Safe Zone clearance (bottom ~280px & right ~110px free of UI overlap)
 */

import sharp, { type OverlayOptions } from "sharp";

const W = 1080;
const H = 1920;
const IMG_H = 920; // Top hero photo height on content slides
const SITE = process.env.NEXT_PUBLIC_APP_URL || "https://kartawarta.com";

export const TIKTOK_OPENING_SEC = 2.1;
export const TIKTOK_CLOSING_SEC = 2.8;
export const TIKTOK_INTRO_SEC = 0.45;
export const TIKTOK_HOLD_SEC = 1.25;
export const TIKTOK_VOICED_HOLD_SEC = 0.55;
export const TIKTOK_TEXT_LEAD_SEC = 0.25;

const TRANSITION_SEC = 0.35;
const TRANSITION_STEPS = 5;
const DEFAULT_WPM = 235;
const ZOOM_STEPS = 10;

// Content slide layout metrics (safe bottom = 283px, safe right = 110px)
const PAD_X = 60;
const CONTENT_W = W - PAD_X - 108; // leaves 108px right clearance for TikTok icons
const BADGE_Y = 890;
const TITLE_Y = 995;
const TITLE_FONT = 44;
const TITLE_LH = 54;
const TITLE_MAX_CHARS = 31;
const TITLE_MAX_LINES = 4;

const DESC_FONT = 33;
const DESC_LH = 44;
const DESC_MAX_CHARS = 38;
const DESC_MAX_LINES = 5;
const DESC_GAP = 34;

const PROGRESS_Y = 1528;
const BRAND_BAR_Y = 1564;
const BRAND_BAR_H = 72; // bottom edge = 1636 → 284px clear safe zone

const ALLOWED_IMG_HOSTS = new Set([
  (() => {
    try {
      return new URL(SITE).hostname;
    } catch {
      return "kartawarta.com";
    }
  })(),
  "kartawarta.com",
  "www.kartawarta.com",
  "images.unsplash.com",
  "graph.facebook.com",
  "scontent.cdninstagram.com",
  "145.79.15.99",
]);

function isAllowedImageHost(rawUrl: string): boolean {
  try {
    const h = new URL(rawUrl).hostname.toLowerCase();
    if (ALLOWED_IMG_HOSTS.has(h)) return true;
    return h.endsWith(".kartawarta.com");
  } catch {
    return false;
  }
}

function escapeXml(str: string): string {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Word-wrap with guaranteed ellipsis `…` whenever remaining words overflow `maxLines`.
 * Never silently drops trailing words like "2026".
 */
function wrapText(text: string, maxChars: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = "";
  let overflowed = false;

  for (let wi = 0; wi < words.length; wi++) {
    const word = words[wi];
    const next = current ? `${current} ${word}` : word;
    if (next.length <= maxChars) {
      current = next;
    } else {
      if (current) {
        lines.push(current);
        if (lines.length >= maxLines) {
          overflowed = true;
          current = "";
          break;
        }
      }
      if (word.length > maxChars) {
        current = word.slice(0, maxChars - 1) + "…";
        if (wi < words.length - 1 || word.length > maxChars) overflowed = true;
      } else {
        current = word;
      }
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  } else if (current) {
    overflowed = true;
  }

  if (overflowed && lines.length > 0) {
    const last = lines[lines.length - 1].replace(/[\s.,;:!?…]+$/, "");
    lines[lines.length - 1] =
      last.length >= maxChars ? `${last.slice(0, maxChars - 1).trimEnd()}…` : `${last}…`;
  }
  return lines.slice(0, maxLines);
}

async function loadRawImage(featuredImage: string | null | undefined): Promise<Buffer | null> {
  if (!featuredImage) return null;
  try {
    let absoluteUrl = featuredImage;
    if (featuredImage.startsWith("/")) absoluteUrl = SITE + featuredImage;

    if (/^https?:\/\//i.test(absoluteUrl)) {
      if (!isAllowedImageHost(absoluteUrl)) return null;
      const res = await fetch(absoluteUrl, { signal: AbortSignal.timeout(10000) });
      if (!res.ok) return null;
      return Buffer.from(await res.arrayBuffer());
    }

    const { default: fs } = await import("node:fs/promises");
    const { default: path } = await import("node:path");
    const publicDir = path.resolve(process.cwd(), "public");
    const rel = featuredImage.replace(/^\/+/, "");
    const localPath = rel.startsWith("public/")
      ? path.resolve(process.cwd(), rel)
      : path.resolve(publicDir, rel);
    if (!localPath.startsWith(publicDir + path.sep)) return null;
    return await fs.readFile(localPath);
  } catch {
    return null;
  }
}

/** Pre-build subtle zoom crops (1.00 → 1.075) so frames animate smoothly with low CPU cost. */
async function buildZoomBank(
  rawImg: Buffer | null,
  targetW: number,
  targetH: number,
  steps = ZOOM_STEPS,
): Promise<Buffer[]> {
  if (!rawImg) return [];
  const base = await sharp(rawImg)
    .resize(Math.round(targetW * 1.12), Math.round(targetH * 1.12), {
      fit: "cover",
      position: "centre",
    })
    .toBuffer();
  const baseMeta = await sharp(base).metadata();
  const bw = baseMeta.width || Math.round(targetW * 1.12);
  const bh = baseMeta.height || Math.round(targetH * 1.12);

  const bank: Buffer[] = [];
  for (let i = 0; i < steps; i++) {
    const t = steps <= 1 ? 0 : i / (steps - 1);
    const scale = 1 + t * 0.08;
    const cropW = Math.min(bw, Math.round(bw / scale));
    const cropH = Math.min(bh, Math.round(bh / scale));
    const left = Math.max(0, Math.round((bw - cropW) / 2));
    // Slight top bias so faces/heads stay framed naturally
    const top = Math.max(0, Math.round((bh - cropH) * 0.35));
    const buf = await sharp(base)
      .extract({ left, top, width: cropW, height: cropH })
      .resize(targetW, targetH, { fit: "cover" })
      .toBuffer();
    bank.push(buf);
  }
  return bank;
}

function buildOpeningSvg(category: string, headlineLines: string[], hasImage: boolean): string {
  const cat = (category || "BERITA").toUpperCase();
  const badgeW = Math.max(150, cat.length * 16 + 64);
  const lineStartY = 1220 - Math.max(0, headlineLines.length - 2) * 58;
  const tspans = headlineLines
    .map((line, i) => `<tspan x="${PAD_X}" dy="${i === 0 ? 0 : 70}">${escapeXml(line)}</tspan>`)
    .join("");

  const bg = hasImage
    ? `<defs>
        <linearGradient id="openGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#001530" stop-opacity="0.55" />
          <stop offset="32%" stop-color="#001530" stop-opacity="0.18" />
          <stop offset="56%" stop-color="#001530" stop-opacity="0.78" />
          <stop offset="80%" stop-color="#001530" stop-opacity="0.96" />
          <stop offset="100%" stop-color="#001530" stop-opacity="1" />
        </linearGradient>
      </defs>
      <rect x="0" y="0" width="${W}" height="${H}" fill="url(#openGrad)" />`
    : `<rect x="0" y="0" width="${W}" height="${H}" fill="#001530" />`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  ${bg}
  <!-- Top brand pill -->
  <rect x="${PAD_X}" y="110" rx="8" ry="8" width="290" height="52" fill="#001530" fill-opacity="0.72" />
  <rect x="${PAD_X + 16}" y="122" width="6" height="28" fill="#e11d48" />
  <text x="${PAD_X + 34}" y="145" font-family="'Newsreader','Georgia',serif" font-size="28" font-weight="800" fill="#ffffff" letter-spacing="1.5">KARTAWARTA</text>

  <!-- Category live kicker -->
  <rect x="${PAD_X}" y="${lineStartY - 122}" rx="8" ry="8" width="${badgeW}" height="46" fill="#b7102a" />
  <circle cx="${PAD_X + 24}" cy="${lineStartY - 99}" r="6" fill="#ffffff" />
  <text x="${PAD_X + 42}" y="${lineStartY - 91}" font-family="'Work Sans','Helvetica',sans-serif" font-size="21" font-weight="700" fill="#ffffff" letter-spacing="2">${escapeXml(cat)}</text>

  <!-- Big hook headline in frame 1 -->
  <text font-family="'Newsreader','Georgia',serif" font-size="58" font-weight="800" fill="#ffffff" letter-spacing="-0.6">
    <tspan x="${PAD_X}" y="${lineStartY}">${tspans}</tspan>
  </text>

  <!-- Subtle swipe/stay bar -->
  <rect x="${PAD_X}" y="1470" width="120" height="6" rx="3" fill="#e11d48" />
  <text x="${PAD_X}" y="1518" font-family="'Work Sans','Helvetica',sans-serif" font-size="25" font-weight="600" fill="#facc15" letter-spacing="1">SIMAK RINGKASANNYA →</text>
</svg>`;
}

function buildContentOverlaySvg({
  category,
  titleLines,
  slideIdx,
  totalSlides,
  progress,
  descText,
  descY,
  activeWord,
  activeOpacity,
  hasImage,
}: {
  category: string;
  titleLines: string[];
  slideIdx: number;
  totalSlides: number;
  progress: number;
  descText: string;
  descY: number;
  activeWord?: string;
  activeOpacity?: number;
  hasImage: boolean;
}): string {
  const cat = (category || "BERITA").toUpperCase();
  const badgeW = Math.max(130, cat.length * 16 + 56);
  const stepLabel = `${String(slideIdx + 1).padStart(2, "0")} / ${String(totalSlides).padStart(2, "0")}`;

  const titleTspans = titleLines
    .map((line, i) => `<tspan x="${PAD_X}" dy="${i === 0 ? 0 : TITLE_LH}">${escapeXml(line)}</tspan>`)
    .join("");

  const bg = hasImage
    ? `<defs>
        <linearGradient id="imgGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#001530" stop-opacity="0.32" />
          <stop offset="38%" stop-color="#001530" stop-opacity="0.14" />
          <stop offset="68%" stop-color="#001530" stop-opacity="0.72" />
          <stop offset="100%" stop-color="#001530" stop-opacity="1" />
        </linearGradient>
      </defs>
      <rect x="0" y="0" width="${W}" height="${IMG_H}" fill="url(#imgGrad)" />
      <rect x="0" y="${IMG_H}" width="${W}" height="${H - IMG_H}" fill="#001530" />`
    : `<rect x="0" y="0" width="${W}" height="${H}" fill="#001530" />`;

  // Description block with crimson accent bar & warm gold active word
  let descSvg = "";
  if (descText) {
    const descLines = wrapText(descText, DESC_MAX_CHARS, DESC_MAX_LINES);
    const lastIdx = descLines.length - 1;
    const isHighlight = Boolean(activeWord);
    const op = activeOpacity ?? 1;

    const tspans = descLines
      .map((line, i) => {
        const pos = i === 0 ? `x="${PAD_X + 26}" y="${descY}"` : `x="${PAD_X + 26}" dy="${DESC_LH}"`;
        if (isHighlight && i === lastIdx) {
          if (line === activeWord) {
            return `<tspan ${pos} fill="#facc15" fill-opacity="${op}" font-weight="700">${escapeXml(line)}</tspan>`;
          }
          const suffix = ` ${activeWord}`;
          if (line.endsWith(suffix)) {
            const prefix = line.slice(0, line.length - suffix.length);
            return `<tspan ${pos}>${escapeXml(prefix + " ")}</tspan><tspan fill="#facc15" fill-opacity="${op}" font-weight="700">${escapeXml(activeWord as string)}</tspan>`;
          }
        }
        return `<tspan ${pos}>${escapeXml(line)}</tspan>`;
      })
      .join("");

    const barTop = descY - DESC_FONT + 4;
    const barHeight = Math.max(46, descLines.length * DESC_LH - 6);
    descSvg = `
      <rect x="${PAD_X}" y="${barTop}" width="6" height="${barHeight}" rx="3" fill="#e11d48" />
      <text xml:space="preserve" font-family="'Work Sans','Helvetica',sans-serif" font-size="${DESC_FONT}" font-weight="500" fill="#f8fafc">${tspans}</text>
    `;
  }

  // Progress bar across safe width
  const trackW = CONTENT_W;
  const fillW = Math.max(18, Math.round(trackW * Math.min(1, Math.max(0.02, progress))));

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  ${bg}

  <!-- Subtle top watermark pill -->
  <rect x="${PAD_X}" y="96" rx="6" ry="6" width="228" height="40" fill="#001530" fill-opacity="0.62" />
  <text x="${PAD_X + 16}" y="123" font-family="'Work Sans','Helvetica',sans-serif" font-size="18" font-weight="700" fill="#f8fafc" letter-spacing="2">BERITA TERKINI</text>

  <!-- Category badge + live dot + slide counter -->
  <rect x="${PAD_X}" y="${BADGE_Y}" rx="7" ry="7" width="${badgeW}" height="44" fill="#b7102a" />
  <circle cx="${PAD_X + 20}" cy="${BADGE_Y + 22}" r="5" fill="#ffffff" />
  <text x="${PAD_X + 36}" y="${BADGE_Y + 30}" font-family="'Work Sans','Helvetica',sans-serif" font-size="20" font-weight="700" fill="#ffffff" letter-spacing="1.8">${escapeXml(cat)}</text>

  <rect x="${PAD_X + CONTENT_W - 114}" y="${BADGE_Y}" rx="22" ry="22" width="114" height="44" fill="#ffffff" fill-opacity="0.14" />
  <text x="${PAD_X + CONTENT_W - 57}" y="${BADGE_Y + 30}" text-anchor="middle" font-family="'Work Sans','Helvetica',sans-serif" font-size="20" font-weight="700" fill="#facc15" letter-spacing="1">${stepLabel}</text>

  <!-- Headline -->
  <text font-family="'Newsreader','Georgia',serif" font-size="${TITLE_FONT}" font-weight="800" fill="#ffffff" letter-spacing="-0.4">
    <tspan x="${PAD_X}" y="${TITLE_Y}">${titleTspans}</tspan>
  </text>

  <!-- Kinetic narration text with crimson accent rule -->
  ${descSvg}

  <!-- Progress bar -->
  <rect x="${PAD_X}" y="${PROGRESS_Y}" width="${trackW}" height="8" rx="4" fill="#ffffff" fill-opacity="0.18" />
  <rect x="${PAD_X}" y="${PROGRESS_Y}" width="${fillW}" height="8" rx="4" fill="#e11d48" />

  <!-- Brand footer bar (safe above TikTok UI) -->
  <rect x="0" y="${BRAND_BAR_Y}" width="${W}" height="${BRAND_BAR_H}" fill="#000a1a" fill-opacity="0.65" />
  <rect x="${PAD_X}" y="${BRAND_BAR_Y + 20}" width="6" height="32" fill="#e11d48" />
  <text x="${PAD_X + 20}" y="${BRAND_BAR_Y + 46}" font-family="'Newsreader','Georgia',serif" font-size="30" font-weight="800" fill="#ffffff" letter-spacing="1.2">KARTAWARTA</text>
  <text x="${PAD_X + CONTENT_W}" y="${BRAND_BAR_Y + 45}" text-anchor="end" font-family="'Work Sans','Helvetica',sans-serif" font-size="20" font-weight="500" fill="#cbd5e1">kartawarta.com</text>
</svg>`;
}

function buildClosingSvg(hasBg: boolean): string {
  const cx = W / 2;
  const overlay = hasBg
    ? `<rect x="0" y="0" width="${W}" height="${H}" fill="#001530" fill-opacity="0.82" />`
    : `<rect x="0" y="0" width="${W}" height="${H}" fill="#001530" />`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  ${overlay}
  <text x="${cx}" y="760" text-anchor="middle" font-family="'Work Sans','Helvetica',sans-serif" font-size="24" font-weight="700" fill="#facc15" letter-spacing="4">SELENGKAPNYA DI</text>
  <text x="${cx}" y="868" text-anchor="middle" font-family="'Newsreader','Georgia',serif" font-size="96" font-weight="800" fill="#ffffff" letter-spacing="2">KARTAWARTA</text>
  <rect x="${cx - 160}" y="906" width="320" height="6" rx="3" fill="#e11d48" />
  <text x="${cx}" y="980" text-anchor="middle" font-family="'Work Sans','Helvetica',sans-serif" font-size="38" font-weight="700" fill="#ffffff">kartawarta.com</text>

  <!-- Engagement CTA pill -->
  <rect x="${cx - 260}" y="1065" rx="34" ry="34" width="520" height="68" fill="#b7102a" />
  <text x="${cx}" y="1109" text-anchor="middle" font-family="'Work Sans','Helvetica',sans-serif" font-size="27" font-weight="700" fill="#ffffff" letter-spacing="0.5">Follow untuk update berita</text>

  <text x="${cx}" y="1210" text-anchor="middle" font-family="'Work Sans','Helvetica',sans-serif" font-size="26" font-weight="400" fill="#e2e8f0">Bagaimana pendapatmu? Tulis di komentar</text>
</svg>`;
}

async function crossfade(
  from: Buffer,
  to: Buffer,
  durSec: number,
  steps = TRANSITION_STEPS,
): Promise<{ buffer: Buffer; durationSec: number }[]> {
  if (durSec <= 0 || steps < 1) return [];
  const per = durSec / steps;
  const out: { buffer: Buffer; durationSec: number }[] = [];
  for (let i = 1; i <= steps; i++) {
    const opacity = i / (steps + 1);
    const layer = await sharp(to)
      .ensureAlpha()
      .composite([
        {
          input: Buffer.from([255, 255, 255, Math.round(opacity * 255)]),
          raw: { width: 1, height: 1, channels: 4 },
          tile: true,
          blend: "dest-in",
        },
      ])
      .png()
      .toBuffer();
    const blended = await sharp(from).composite([{ input: layer, top: 0, left: 0 }]).jpeg({ quality: 88 }).toBuffer();
    out.push({ buffer: blended, durationSec: per });
  }
  return out;
}

export interface TiktokFrameInput {
  title: string;
  category: string;
  segments: string[];
  featuredImage?: string | null;
  wpm?: number;
  segmentDurations?: number[];
}

export async function buildTiktokFrames(
  input: TiktokFrameInput,
): Promise<{ buffer: Buffer; durationSec: number }[]> {
  const category = (input.category || "BERITA").trim();
  const title = (input.title || "Berita Kartawarta").trim();
  const wpm = Math.min(380, Math.max(130, Math.round(input.wpm ?? DEFAULT_WPM)));
  const baseWordDur = 60 / wpm;
  const voiced = Array.isArray(input.segmentDurations) && input.segmentDurations.length > 0;
  const holdSec = voiced ? TIKTOK_VOICED_HOLD_SEC : TIKTOK_HOLD_SEC;

  const segments = (input.segments || [])
    .map((s) => (s || "").trim())
    .filter(Boolean)
    .slice(0, 5);
  if (segments.length === 0) segments.push(title);

  const rawImg = await loadRawImage(input.featuredImage);
  const [heroBank, openBank, closingBg] = await Promise.all([
    buildZoomBank(rawImg, W, IMG_H, ZOOM_STEPS),
    buildZoomBank(rawImg, W, H, 3),
    rawImg
      ? sharp(rawImg).resize(W, H, { fit: "cover", position: "centre" }).blur(24).toBuffer()
      : Promise.resolve(null),
  ]);

  const openingHeadline = wrapText(title, 22, 4);
  const titleLines = wrapText(title, TITLE_MAX_CHARS, TITLE_MAX_LINES);
  const descY = TITLE_Y + (titleLines.length - 1) * TITLE_LH + DESC_GAP + DESC_FONT;

  const renderContentFrame = async ({
    zoomIdx,
    slideIdx,
    progress,
    descText,
    activeWord,
    activeOpacity,
  }: {
    zoomIdx: number;
    slideIdx: number;
    progress: number;
    descText: string;
    activeWord?: string;
    activeOpacity?: number;
  }): Promise<Buffer> => {
    const composites: OverlayOptions[] = [];
    if (heroBank.length > 0) {
      const idx = Math.min(heroBank.length - 1, Math.max(0, zoomIdx));
      composites.push({ input: heroBank[idx], top: 0, left: 0 });
    }
    composites.push({
      input: Buffer.from(
        buildContentOverlaySvg({
          category,
          titleLines,
          slideIdx,
          totalSlides: segments.length,
          progress,
          descText,
          descY,
          activeWord,
          activeOpacity,
          hasImage: heroBank.length > 0,
        }),
      ),
      top: 0,
      left: 0,
    });
    return sharp({
      create: { width: W, height: H, channels: 3, background: { r: 0, g: 21, b: 48 } },
    })
      .composite(composites)
      .jpeg({ quality: 88 })
      .toBuffer();
  };

  const frames: { buffer: Buffer; durationSec: number }[] = [];

  // ── 1. Hook-first Opening (3 quick zoom steps for subtle motion right in frame 1) ──
  const openSvg = Buffer.from(buildOpeningSvg(category, openingHeadline, openBank.length > 0));
  const openHold = Math.max(0.6, TIKTOK_OPENING_SEC - TRANSITION_SEC);
  const openFrames: Buffer[] = [];
  for (let i = 0; i < Math.max(1, openBank.length); i++) {
    const comps: OverlayOptions[] = [];
    if (openBank[i]) comps.push({ input: openBank[i], top: 0, left: 0 });
    comps.push({ input: openSvg, top: 0, left: 0 });
    openFrames.push(
      await sharp({
        create: { width: W, height: H, channels: 3, background: { r: 0, g: 21, b: 48 } },
      })
        .composite(comps)
        .jpeg({ quality: 88 })
        .toBuffer(),
    );
  }
  const perOpen = openHold / openFrames.length;
  for (const buf of openFrames) frames.push({ buffer: buf, durationSec: perOpen });

  const firstContentIntro = await renderContentFrame({
    zoomIdx: 0,
    slideIdx: 0,
    progress: 0.02,
    descText: "",
  });
  frames.push(...(await crossfade(openFrames[openFrames.length - 1], firstContentIntro, TRANSITION_SEC)));
  frames.push({ buffer: firstContentIntro, durationSec: TIKTOK_INTRO_SEC });

  // ── 2. Total word count for smooth progress bar advancement ──
  const allSlideWords = segments.map((s) => s.split(/\s+/).filter(Boolean));
  const totalWords = Math.max(1, allSlideWords.reduce((sum, w) => sum + w.length, 0));
  let wordsDone = 0;
  let lastSlideEndFrame: Buffer = firstContentIntro;

  for (let si = 0; si < allSlideWords.length; si++) {
    const words = allSlideWords[si];
    if (words.length === 0) continue;

    // Crossfade transition between slides
    if (si > 0) {
      const nextZoomIdx = Math.min(ZOOM_STEPS - 1, Math.floor((wordsDone / totalWords) * ZOOM_STEPS));
      const slideStart = await renderContentFrame({
        zoomIdx: nextZoomIdx,
        slideIdx: si,
        progress: wordsDone / totalWords,
        descText: "",
      });
      frames.push(...(await crossfade(lastSlideEndFrame, slideStart, TRANSITION_SEC, 4)));
    }

    const segDur = input.segmentDurations?.[si];
    const wordDur = segDur && segDur > 0 ? Math.max(0.12, segDur / words.length) : baseWordDur;
    const highlightDur = Math.min(0.22, wordDur * 0.65);

    for (let k = 1; k <= words.length; k++) {
      wordsDone++;
      const progress = wordsDone / totalWords;
      const zoomIdx = Math.min(ZOOM_STEPS - 1, Math.floor(progress * ZOOM_STEPS));
      const partial = words.slice(0, k).join(" ");
      const newestWord = words[k - 1];

      // Active speaking word in warm gold (pop!)
      const activeFrame = await renderContentFrame({
        zoomIdx,
        slideIdx: si,
        progress,
        descText: partial,
        activeWord: newestWord,
        activeOpacity: 1,
      });
      frames.push({ buffer: activeFrame, durationSec: highlightDur });

      // Settled crisp white frame (last word of each slide lingers so viewers finish reading)
      const isLastWord = k === words.length;
      const settledDur = Math.max(0.05, wordDur - highlightDur + (isLastWord ? holdSec : 0));
      const settledFrame = await renderContentFrame({
        zoomIdx,
        slideIdx: si,
        progress,
        descText: partial,
      });
      frames.push({ buffer: settledFrame, durationSec: settledDur });
      if (isLastWord) lastSlideEndFrame = settledFrame;
    }
  }

  // Compensate text-lead delay when narrated
  if (voiced && frames.length > 1) {
    frames[frames.length - 1].durationSec += TIKTOK_TEXT_LEAD_SEC;
  }

  // ── 3. Engagement Closing Card over blurred photo ──
  const closeComps: OverlayOptions[] = [];
  if (closingBg) closeComps.push({ input: closingBg, top: 0, left: 0 });
  closeComps.push({ input: Buffer.from(buildClosingSvg(Boolean(closingBg))), top: 0, left: 0 });
  const closingFrame = await sharp({
    create: { width: W, height: H, channels: 3, background: { r: 0, g: 21, b: 48 } },
  })
    .composite(closeComps)
    .jpeg({ quality: 88 })
    .toBuffer();

  frames.push(...(await crossfade(lastSlideEndFrame, closingFrame, TRANSITION_SEC)));
  frames.push({
    buffer: closingFrame,
    durationSec: Math.max(0.8, TIKTOK_CLOSING_SEC - TRANSITION_SEC),
  });

  return frames;
}
