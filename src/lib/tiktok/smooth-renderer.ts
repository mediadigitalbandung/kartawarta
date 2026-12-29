/**
 * True 30 FPS Smooth TikTok Video Renderer (Native FFmpeg Compositor).
 *
 * Replaces discrete JPEG step-zoom / 4-step crossfade with native 30 FPS FFmpeg
 * motion and compositing:
 *   - Sub-pixel smooth Ken Burns zoom (`zoompan` from 2x upscaled source — zero jitter)
 *   - Smooth 30 FPS `xfade` dissolves between Opening → Content → Closing
 *   - Cubic ease-out slide-up + smooth alpha fade on every narration slide (`01 / 04`)
 *   - Continuous 30 FPS gliding crimson progress bar (zero step jumps)
 *   - Smart warm-gold `#facc15` emphasis on key numbers/years & short slide headers
 *   - Strict TikTok Safe Zone clearance (bottom ~284px, right ~108px)
 *   - Shares the global `withRenderLock` so concurrent ffmpeg renders never OOM the VPS
 */

import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import sharp from "sharp";
import ffmpegStatic from "ffmpeg-static";
import { withRenderLock } from "@/lib/social/video-renderer";

const W = 1080;
const H = 1920;
const FPS = 30;
const THREADS = 2;
const IMG_H = 920;
const SITE = process.env.NEXT_PUBLIC_APP_URL || "https://kartawarta.com";

export const TIKTOK_SMOOTH_OPEN_SEC = 2.6;
export const TIKTOK_SMOOTH_CLOSE_SEC = 3.0;
export const TIKTOK_SMOOTH_XFADE_SEC = 0.45;
export const TIKTOK_SMOOTH_SLIDE_HOLD_SEC = 0.55;

const PAD_X = 60;
const CONTENT_W = W - PAD_X - 108; // 108px right clearance for TikTok icons
const BADGE_Y = 890;
const TITLE_Y = 995;
const TITLE_FONT = 44;
const TITLE_LH = 54;
const TITLE_MAX_CHARS = 31;
const TITLE_MAX_LINES = 4;

const DESC_FONT = 34;
const DESC_LH = 46;
const DESC_MAX_CHARS = 37;
const DESC_MAX_LINES = 5;
const DESC_GAP = 36;

const PROGRESS_Y = 1528;
const PROGRESS_H = 8;
const BRAND_BAR_Y = 1564;
const BRAND_BAR_H = 72;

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

/** Word-wrap with guaranteed ellipsis `…` whenever remaining words overflow. */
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
        overflowed = true;
      } else {
        current = word;
      }
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  else if (current) overflowed = true;

  if (overflowed && lines.length > 0) {
    const last = lines[lines.length - 1].replace(/[\s.,;:!?…]+$/, "");
    lines[lines.length - 1] =
      last.length >= maxChars ? `${last.slice(0, maxChars - 1).trimEnd()}…` : `${last}…`;
  }
  return lines.slice(0, maxLines);
}

/** Render a line with numbers/stats (e.g. "2026", "1.000", "50%") accented in warm gold. */
function formatLineWithHighlights(line: string): string {
  const tokens = line.split(/(\s+)/);
  return tokens
    .map((tok) => {
      if (/^\s+$/.test(tok)) return tok;
      if (/\d/.test(tok)) {
        return `<tspan fill="#facc15" font-weight="700">${escapeXml(tok)}</tspan>`;
      }
      return escapeXml(tok);
    })
    .join("");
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

function buildOpeningOverlaySvg(category: string, headlineLines: string[]): string {
  const cat = (category || "BERITA").toUpperCase();
  const badgeW = Math.max(150, cat.length * 16 + 64);
  const lineStartY = 1220 - Math.max(0, headlineLines.length - 2) * 58;
  const tspans = headlineLines
    .map((line, i) => `<tspan x="${PAD_X}" dy="${i === 0 ? 0 : 70}">${escapeXml(line)}</tspan>`)
    .join("");

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="openGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#001530" stop-opacity="0.52" />
      <stop offset="32%" stop-color="#001530" stop-opacity="0.16" />
      <stop offset="56%" stop-color="#001530" stop-opacity="0.78" />
      <stop offset="82%" stop-color="#001530" stop-opacity="0.96" />
      <stop offset="100%" stop-color="#001530" stop-opacity="1" />
    </linearGradient>
  </defs>
  <rect x="0" y="0" width="${W}" height="${H}" fill="url(#openGrad)" />

  <rect x="${PAD_X}" y="110" rx="8" ry="8" width="290" height="52" fill="#001530" fill-opacity="0.75" />
  <rect x="${PAD_X + 16}" y="122" width="6" height="28" fill="#e11d48" />
  <text x="${PAD_X + 34}" y="145" font-family="'Newsreader','Georgia',serif" font-size="28" font-weight="800" fill="#ffffff" letter-spacing="1.5">KARTAWARTA</text>

  <rect x="${PAD_X}" y="${lineStartY - 122}" rx="8" ry="8" width="${badgeW}" height="46" fill="#b7102a" />
  <circle cx="${PAD_X + 24}" cy="${lineStartY - 99}" r="6" fill="#ffffff" />
  <text x="${PAD_X + 42}" y="${lineStartY - 91}" font-family="'Work Sans','Helvetica',sans-serif" font-size="21" font-weight="700" fill="#ffffff" letter-spacing="2">${escapeXml(cat)}</text>

  <text font-family="'Newsreader','Georgia',serif" font-size="58" font-weight="800" fill="#ffffff" letter-spacing="-0.6">
    <tspan x="${PAD_X}" y="${lineStartY}">${tspans}</tspan>
  </text>

  <rect x="${PAD_X}" y="1470" width="120" height="6" rx="3" fill="#e11d48" />
  <text x="${PAD_X}" y="1518" font-family="'Work Sans','Helvetica',sans-serif" font-size="25" font-weight="600" fill="#facc15" letter-spacing="1">SIMAK RINGKASANNYA →</text>
</svg>`;
}

function buildContentChromeSvg(category: string, titleLines: string[]): string {
  const cat = (category || "BERITA").toUpperCase();
  const badgeW = Math.max(130, cat.length * 16 + 56);
  const titleTspans = titleLines
    .map((line, i) => `<tspan x="${PAD_X}" dy="${i === 0 ? 0 : TITLE_LH}">${escapeXml(line)}</tspan>`)
    .join("");

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="imgGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#001530" stop-opacity="0.34" />
      <stop offset="36%" stop-color="#001530" stop-opacity="0.12" />
      <stop offset="68%" stop-color="#001530" stop-opacity="0.72" />
      <stop offset="100%" stop-color="#001530" stop-opacity="1" />
    </linearGradient>
  </defs>
  <rect x="0" y="0" width="${W}" height="${IMG_H}" fill="url(#imgGrad)" />
  <rect x="0" y="${IMG_H}" width="${W}" height="${H - IMG_H}" fill="#001530" />

  <rect x="${PAD_X}" y="96" rx="6" ry="6" width="228" height="40" fill="#001530" fill-opacity="0.65" />
  <text x="${PAD_X + 16}" y="123" font-family="'Work Sans','Helvetica',sans-serif" font-size="18" font-weight="700" fill="#f8fafc" letter-spacing="2">BERITA TERKINI</text>

  <rect x="${PAD_X}" y="${BADGE_Y}" rx="7" ry="7" width="${badgeW}" height="44" fill="#b7102a" />
  <circle cx="${PAD_X + 20}" cy="${BADGE_Y + 22}" r="5" fill="#ffffff" />
  <text x="${PAD_X + 36}" y="${BADGE_Y + 30}" font-family="'Work Sans','Helvetica',sans-serif" font-size="20" font-weight="700" fill="#ffffff" letter-spacing="1.8">${escapeXml(cat)}</text>

  <text font-family="'Newsreader','Georgia',serif" font-size="${TITLE_FONT}" font-weight="800" fill="#ffffff" letter-spacing="-0.4">
    <tspan x="${PAD_X}" y="${TITLE_Y}">${titleTspans}</tspan>
  </text>

  <!-- Progress bar track -->
  <rect x="${PAD_X}" y="${PROGRESS_Y}" width="${CONTENT_W}" height="${PROGRESS_H}" rx="4" fill="#ffffff" fill-opacity="0.18" />

  <!-- Brand footer bar -->
  <rect x="0" y="${BRAND_BAR_Y}" width="${W}" height="${BRAND_BAR_H}" fill="#000a1a" fill-opacity="0.68" />
  <rect x="${PAD_X}" y="${BRAND_BAR_Y + 20}" width="6" height="32" fill="#e11d48" />
  <text x="${PAD_X + 20}" y="${BRAND_BAR_Y + 46}" font-family="'Newsreader','Georgia',serif" font-size="30" font-weight="800" fill="#ffffff" letter-spacing="1.2">KARTAWARTA</text>
  <text x="${PAD_X + CONTENT_W}" y="${BRAND_BAR_Y + 45}" text-anchor="end" font-family="'Work Sans','Helvetica',sans-serif" font-size="20" font-weight="500" fill="#cbd5e1">kartawarta.com</text>
</svg>`;
}

function buildSlideOverlaySvg(
  text: string,
  slideIdx: number,
  totalSlides: number,
  descY: number,
): string {
  const stepLabel = `${String(slideIdx + 1).padStart(2, "0")} / ${String(totalSlides).padStart(2, "0")}`;
  const descLines = wrapText(text, DESC_MAX_CHARS, DESC_MAX_LINES);
  const tspans = descLines
    .map((line, i) => {
      const pos = i === 0 ? `x="${PAD_X + 26}" y="${descY}"` : `x="${PAD_X + 26}" dy="${DESC_LH}"`;
      return `<tspan ${pos}>${formatLineWithHighlights(line)}</tspan>`;
    })
    .join("");
  const barTop = descY - DESC_FONT + 4;
  const barHeight = Math.max(48, descLines.length * DESC_LH - 6);

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <!-- Slide step pill -->
  <rect x="${PAD_X + CONTENT_W - 114}" y="${BADGE_Y}" rx="22" ry="22" width="114" height="44" fill="#ffffff" fill-opacity="0.16" />
  <text x="${PAD_X + CONTENT_W - 57}" y="${BADGE_Y + 30}" text-anchor="middle" font-family="'Work Sans','Helvetica',sans-serif" font-size="20" font-weight="700" fill="#facc15" letter-spacing="1">${stepLabel}</text>

  <!-- Crimson accent bar + crisp narration text -->
  <rect x="${PAD_X}" y="${barTop}" width="6" height="${barHeight}" rx="3" fill="#e11d48" />
  <text xml:space="preserve" font-family="'Work Sans','Helvetica',sans-serif" font-size="${DESC_FONT}" font-weight="500" fill="#f8fafc">${tspans}</text>
</svg>`;
}

function buildClosingOverlaySvg(): string {
  const cx = W / 2;
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect x="0" y="0" width="${W}" height="${H}" fill="#001530" fill-opacity="0.80" />
  <text x="${cx}" y="760" text-anchor="middle" font-family="'Work Sans','Helvetica',sans-serif" font-size="24" font-weight="700" fill="#facc15" letter-spacing="4">SELENGKAPNYA DI</text>
  <text x="${cx}" y="868" text-anchor="middle" font-family="'Newsreader','Georgia',serif" font-size="96" font-weight="800" fill="#ffffff" letter-spacing="2">KARTAWARTA</text>
  <rect x="${cx - 160}" y="906" width="320" height="6" rx="3" fill="#e11d48" />
  <text x="${cx}" y="980" text-anchor="middle" font-family="'Work Sans','Helvetica',sans-serif" font-size="38" font-weight="700" fill="#ffffff">kartawarta.com</text>

  <rect x="${cx - 260}" y="1065" rx="34" ry="34" width="520" height="68" fill="#b7102a" />
  <text x="${cx}" y="1109" text-anchor="middle" font-family="'Work Sans','Helvetica',sans-serif" font-size="27" font-weight="700" fill="#ffffff" letter-spacing="0.5">Follow untuk update berita</text>

  <text x="${cx}" y="1210" text-anchor="middle" font-family="'Work Sans','Helvetica',sans-serif" font-size="26" font-weight="400" fill="#e2e8f0">Bagaimana pendapatmu? Tulis di komentar</text>
</svg>`;
}

function resolveFfmpegPath(): string {
  const p = (ffmpegStatic as unknown as string) || "";
  if (!p || !existsSync(p)) {
    throw new Error("ffmpeg binary not found (ffmpeg-static missing).");
  }
  return p;
}

function runFfmpeg(args: string[]): Promise<void> {
  const bin = resolveFfmpegPath();
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    proc.stderr.on("data", (d) => {
      stderr += d.toString();
      if (stderr.length > 8000) stderr = stderr.slice(-8000);
    });
    proc.on("error", (err) => reject(err));
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited ${code}: ${stderr.slice(-1500)}`));
    });
  });
}

export interface SmoothTiktokRenderOptions {
  title: string;
  category: string;
  segments: string[];
  featuredImage?: string | null;
  bgmPath?: string | null;
  bgmVolume?: number;
  voiceWav?: Buffer | null;
  segmentDurations?: number[];
  outDir: string;
}

export interface SmoothTiktokRenderResult {
  mp4Filename: string;
  coverFilename: string;
  mp4Path: string;
  coverPath: string;
  durationSec: number;
}

/**
 * Renders a native 30 FPS smooth MP4 with sub-pixel Ken Burns zoom, cubic
 * ease-out slide-up narration cards, silky progress bar, and xfade dissolves.
 */
export async function renderSmoothTiktokVideo(
  opts: SmoothTiktokRenderOptions,
): Promise<SmoothTiktokRenderResult> {
  const category = (opts.category || "BERITA").trim();
  const title = (opts.title || "Berita Kartawarta").trim();
  const segments = (opts.segments || [])
    .map((s) => (s || "").trim())
    .filter(Boolean)
    .slice(0, 5);
  if (segments.length === 0) segments.push(title);

  // Per-slide timing: natural comfortable reading speed (or exact TTS duration)
  const slideDurs = segments.map((seg, i) => {
    const ttsDur = opts.segmentDurations?.[i];
    if (ttsDur && ttsDur > 0) return Math.max(2.5, ttsDur + TIKTOK_SMOOTH_SLIDE_HOLD_SEC);
    const words = seg.split(/\s+/).filter(Boolean).length;
    return Math.min(8.5, Math.max(4.4, words / 2.9 + 1.8));
  });

  const openDur = TIKTOK_SMOOTH_OPEN_SEC;
  const contentDur = slideDurs.reduce((a, b) => a + b, 0);
  const closeDur = TIKTOK_SMOOTH_CLOSE_SEC;
  const xf = TIKTOK_SMOOTH_XFADE_SEC;
  const totalSec = openDur + contentDur + closeDur - 2 * xf;

  const openFrames = Math.round(openDur * FPS);
  const contentFrames = Math.round(contentDur * FPS);
  const closeFrames = Math.round(closeDur * FPS);

  await fs.mkdir(opts.outDir, { recursive: true });
  const id = crypto.randomUUID();
  const mp4Filename = `${id}.mp4`;
  const coverFilename = `${id}.jpg`;
  const mp4Path = path.join(opts.outDir, mp4Filename);
  const coverPath = path.join(opts.outDir, coverFilename);
  const workDir = path.join(os.tmpdir(), `tt-smooth-${id}`);
  await fs.mkdir(workDir, { recursive: true });

  try {
    const rawImg = await loadRawImage(opts.featuredImage);
    const solidNavy = { r: 0, g: 21, b: 48 };

    // 2× upscaled backgrounds eliminate zoompan sub-pixel rounding jitter completely
    const openBgPath = path.join(workDir, "open-bg.jpg");
    const heroBgPath = path.join(workDir, "hero-bg.jpg");
    const closeBgPath = path.join(workDir, "close-bg.jpg");

    if (rawImg) {
      await Promise.all([
        sharp(rawImg)
          .resize(W * 2, H * 2, { fit: "cover", position: "centre" })
          .jpeg({ quality: 92 })
          .toFile(openBgPath),
        sharp(rawImg)
          .resize(W * 2, IMG_H * 2, { fit: "cover", position: "centre" })
          .jpeg({ quality: 92 })
          .toFile(heroBgPath),
        sharp(rawImg)
          .resize(W, H, { fit: "cover", position: "centre" })
          .blur(24)
          .resize(W * 2, H * 2, { fit: "cover" })
          .jpeg({ quality: 88 })
          .toFile(closeBgPath),
      ]);
    } else {
      await Promise.all([
        sharp({ create: { width: W * 2, height: H * 2, channels: 3, background: solidNavy } })
          .jpeg({ quality: 85 })
          .toFile(openBgPath),
        sharp({ create: { width: W * 2, height: IMG_H * 2, channels: 3, background: solidNavy } })
          .jpeg({ quality: 85 })
          .toFile(heroBgPath),
        sharp({ create: { width: W * 2, height: H * 2, channels: 3, background: solidNavy } })
          .jpeg({ quality: 85 })
          .toFile(closeBgPath),
      ]);
    }

    // Crisp transparent RGBA overlays
    const openOvPath = path.join(workDir, "open-ov.png");
    const chromePath = path.join(workDir, "chrome.png");
    const closeOvPath = path.join(workDir, "close-ov.png");
    const openHeadline = wrapText(title, 22, 4);
    const titleLines = wrapText(title, TITLE_MAX_CHARS, TITLE_MAX_LINES);
    const descY = TITLE_Y + (titleLines.length - 1) * TITLE_LH + DESC_GAP + DESC_FONT;

    const slidePaths: string[] = [];
    await Promise.all([
      sharp(Buffer.from(buildOpeningOverlaySvg(category, openHeadline)))
        .png()
        .toFile(openOvPath),
      sharp(Buffer.from(buildContentChromeSvg(category, titleLines)))
        .png()
        .toFile(chromePath),
      sharp(Buffer.from(buildClosingOverlaySvg()))
        .png()
        .toFile(closeOvPath),
      ...segments.map(async (seg, i) => {
        const sp = path.join(workDir, `slide-${i}.png`);
        slidePaths[i] = sp;
        await sharp(Buffer.from(buildSlideOverlaySvg(seg, i, segments.length, descY)))
          .png()
          .toFile(sp);
      }),
    ]);

    // Save attractive opening cover JPEG (composite open-bg scaled + open-ov)
    const openThumbBase = await sharp(openBgPath).resize(W, H, { fit: "cover" }).toBuffer();
    await sharp(openThumbBase)
      .composite([{ input: openOvPath, top: 0, left: 0 }])
      .jpeg({ quality: 90 })
      .toFile(coverPath);

    // Build FFmpeg inputs
    // 0: open-bg, 1: hero-bg, 2: close-bg, 3: open-ov, 4: chrome, 5: close-ov, 6..6+N-1: slide PNGs
    const inputs: string[] = [
      "-i", openBgPath,
      "-i", heroBgPath,
      "-i", closeBgPath,
      "-loop", "1", "-t", openDur.toFixed(3), "-i", openOvPath,
      "-loop", "1", "-t", contentDur.toFixed(3), "-i", chromePath,
      "-loop", "1", "-t", closeDur.toFixed(3), "-i", closeOvPath,
    ];
    for (const sp of slidePaths) {
      inputs.push("-loop", "1", "-t", contentDur.toFixed(3), "-i", sp);
    }

    const audioBaseIdx = 6 + slidePaths.length;
    const voicePath = opts.voiceWav && opts.voiceWav.length > 44 ? path.join(workDir, "voice.wav") : null;
    if (voicePath) await fs.writeFile(voicePath, opts.voiceWav as Buffer);
    const hasBgm = Boolean(opts.bgmPath && existsSync(opts.bgmPath));
    const bgmVolume = Math.min(1, Math.max(0, opts.bgmVolume ?? 0.35));

    const filterParts: string[] = [];

    // 1. Opening scene — buttery 30 FPS zoompan (1.00 → 1.07) + ease-out overlay fade-in
    filterParts.push(
      `[0:v]zoompan=z='1+0.07*on/${Math.max(1, openFrames)}':x='iw/2-(iw/zoom/2)':y='(ih-ih/zoom)*0.30':d=${openFrames}:s=${W}x${H}:fps=${FPS},setsar=1,format=rgba[obg]`,
    );
    filterParts.push(
      `[3:v]format=rgba,fade=t=in:st=0:d=0.40:alpha=1[oov]`,
    );
    filterParts.push(
      `[obg][oov]overlay=x=0:y='24*pow(max(0,1-t/0.55),3)':format=auto,format=yuv420p[open_v]`,
    );

    // 2. Content scene — continuous 30 FPS hero zoompan (1.00 → 1.10) + chrome + slides + silky progress bar
    filterParts.push(
      `color=c=#001530:s=${W}x${H}:r=${FPS}:d=${contentDur.toFixed(3)},setsar=1[cbase]`,
    );
    filterParts.push(
      `[1:v]zoompan=z='1+0.10*on/${Math.max(1, contentFrames)}':x='iw/2-(iw/zoom/2)':y='(ih-ih/zoom)*0.30':d=${contentFrames}:s=${W}x${IMG_H}:fps=${FPS},setsar=1[chero]`,
    );
    filterParts.push(`[cbase][chero]overlay=x=0:y=0[cbg]`);
    filterParts.push(`[cbg][4:v]overlay=x=0:y=0:format=auto[c0]`);

    let prevLabel = "c0";
    let cursor = 0;
    for (let i = 0; i < slidePaths.length; i++) {
      const start = cursor;
      const dur = slideDurs[i];
      const end = start + dur;
      const inIdx = 6 + i;
      const fadeOutStart = Math.max(start + 0.35, end - 0.30);
      const slideLabel = `sl${i}`;
      const outLabel = `cs${i}`;

      filterParts.push(
        `[${inIdx}:v]format=rgba,fade=t=in:st=${start.toFixed(3)}:d=0.38:alpha=1,fade=t=out:st=${fadeOutStart.toFixed(3)}:d=0.28:alpha=1[${slideLabel}]`,
      );
      filterParts.push(
        `[${prevLabel}][${slideLabel}]overlay=x=0:y='28*pow(max(0,1-(t-${start.toFixed(3)})/0.45),3)':enable='between(t,${start.toFixed(3)},${end.toFixed(3)})':format=auto[${outLabel}]`,
      );
      prevLabel = outLabel;
      cursor = end;
    }

    // Continuous 30 FPS gliding crimson progress bar (clipped neatly inside track)
    filterParts.push(
      `color=c=black@0:s=${CONTENT_W}x${PROGRESS_H}:r=${FPS}:d=${contentDur.toFixed(3)},format=rgba[ptrack]`,
    );
    filterParts.push(
      `color=c=#e11d48:s=${CONTENT_W}x${PROGRESS_H}:r=${FPS}:d=${contentDur.toFixed(3)},format=rgba[pfill]`,
    );
    filterParts.push(
      `[ptrack][pfill]overlay=x='-${CONTENT_W}+${CONTENT_W}*min(1,t/${contentDur.toFixed(3)})':y=0:format=auto[pbar]`,
    );
    filterParts.push(
      `[${prevLabel}][pbar]overlay=x=${PAD_X}:y=${PROGRESS_Y}:format=auto,format=yuv420p[content_v]`,
    );

    // 3. Closing scene — slow 30 FPS zoompan over blurred photo + smooth overlay fade-in
    filterParts.push(
      `[2:v]zoompan=z='1+0.06*on/${Math.max(1, closeFrames)}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${closeFrames}:s=${W}x${H}:fps=${FPS},setsar=1,format=rgba[clbg]`,
    );
    filterParts.push(`[5:v]format=rgba,fade=t=in:st=0.15:d=0.45:alpha=1[clov]`);
    filterParts.push(`[clbg][clov]overlay=x=0:y=0:format=auto,format=yuv420p[close_v]`);

    // 4. True 30 FPS xfade dissolves between Opening → Content → Closing
    const xf1Offset = Math.max(0.5, openDur - xf);
    const xf2Offset = Math.max(xf1Offset + 0.5, openDur + contentDur - 2 * xf);
    filterParts.push(
      `[open_v][content_v]xfade=transition=fade:duration=${xf.toFixed(2)}:offset=${xf1Offset.toFixed(3)}[x1]`,
    );
    filterParts.push(
      `[x1][close_v]xfade=transition=fade:duration=${xf.toFixed(2)}:offset=${xf2Offset.toFixed(3)},fade=t=out:st=${Math.max(0, totalSec - 0.5).toFixed(3)}:d=0.5,format=yuv420p[vout]`,
    );

    // 5. Audio track (Voice + ducked BGM, Voice only, BGM only, or silent stereo AAC)
    let audioMap = "";
    const bgmFadeOutStart = Math.max(0, totalSec - 2.0).toFixed(2);
    if (voicePath && hasBgm) {
      const duckVol = Math.min(bgmVolume, 0.1);
      inputs.push("-i", voicePath, "-stream_loop", "-1", "-i", opts.bgmPath as string);
      filterParts.push(
        `[${audioBaseIdx}:a]aresample=44100,volume=1[av]`,
        `[${audioBaseIdx + 1}:a]aresample=44100,volume=${duckVol},afade=t=in:st=0:d=1.2,afade=t=out:st=${bgmFadeOutStart}:d=2.0[ab]`,
        `[av][ab]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout]`,
      );
      audioMap = "[aout]";
    } else if (voicePath) {
      inputs.push("-i", voicePath);
      audioMap = `${audioBaseIdx}:a`;
    } else if (hasBgm) {
      inputs.push("-stream_loop", "-1", "-i", opts.bgmPath as string);
      filterParts.push(
        `[${audioBaseIdx}:a]volume=${bgmVolume},afade=t=in:st=0:d=1.2,afade=t=out:st=${bgmFadeOutStart}:d=2.0[aout]`,
      );
      audioMap = "[aout]";
    } else {
      inputs.push("-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=44100");
      audioMap = `${audioBaseIdx}:a`;
    }

    await withRenderLock(async () => {
      const args = [
        "-y",
        ...inputs,
        "-filter_complex", filterParts.join(";"),
        "-map", "[vout]",
        "-map", audioMap,
        "-c:v", "libx264",
        "-profile:v", "high",
        "-level", "4.1",
        "-pix_fmt", "yuv420p",
        "-preset", "veryfast",
        "-r", String(FPS),
        "-g", String(FPS * 2),
        "-threads", String(THREADS),
        "-c:a", "aac",
        "-b:a", "128k",
        "-ar", "44100",
        "-ac", "2",
        "-t", totalSec.toFixed(3),
        "-shortest",
        "-movflags", "+faststart",
        mp4Path,
      ];
      await runFfmpeg(args);
    });

    return {
      mp4Filename,
      coverFilename,
      mp4Path,
      coverPath,
      durationSec: Math.round(totalSec),
    };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
