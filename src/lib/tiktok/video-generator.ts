/**
 * TikTok News Video Generator.
 *
 * Reuses the battle-tested Reels kinetic typography + ffmpeg-static pipeline
 * (`reel-frame.ts`, `video-renderer.ts`, `tts.ts`, `ai-caption.ts`) with
 * TikTok Safe Zone clearance so text never overlaps TikTok's right icon bar
 * or bottom caption area.
 *
 * Output MP4 + cover JPG are stored under `public/uploads/tiktok-videos/` so
 * the Reels retention purge never touches active TikTok assets.
 */

import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { prisma } from "@/lib/prisma";
import { generateReelQuotes } from "@/lib/social/ai-caption";
import {
  renderSmoothTiktokVideo,
  TIKTOK_SMOOTH_OPEN_SEC,
  TIKTOK_SMOOTH_CLOSE_SEC,
  TIKTOK_SMOOTH_SLIDE_HOLD_SEC,
  TIKTOK_SMOOTH_XFADE_SEC,
} from "./smooth-renderer";
import { renderReelVideo } from "@/lib/social/video-renderer";
import { isTtsConfigured, synthesizeIndonesianSpeech, silencePcm, pcmToWav } from "@/lib/social/tts";
import type { ArticleForPublish } from "@/lib/social/types";
import { normalizeHashtags } from "./specs";

export const TIKTOK_VIDEOS_DIR = path.join(process.cwd(), "public", "uploads", "tiktok-videos");

export interface TiktokOverlayData {
  hook?: string;
  category?: string;
  featuredImage?: string | null;
  slides?: string[];
  enableTts?: boolean;
  wpm?: number;
}

function stripHtml(raw: string): string {
  return raw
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

function splitFallbackSegments(text: string, maxParts = 4): string[] {
  const clean = stripHtml(text);
  if (!clean) return [];
  const sentences = clean
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 12);
  const parts: string[] = [];
  for (let i = 0; i < sentences.length && parts.length < maxParts; i += 2) {
    const chunk = [sentences[i], sentences[i + 1]].filter(Boolean).join(" ").slice(0, 220);
    if (chunk) parts.push(chunk);
  }
  if (parts.length === 0) parts.push(clean.slice(0, 220));
  return parts;
}

function resolveLocalAudioPath(bgmUrl: string | null | undefined): string | null {
  if (!bgmUrl) return null;
  try {
    const pathname = bgmUrl.startsWith("http") ? new URL(bgmUrl).pathname : bgmUrl;
    const rel = decodeURIComponent(pathname.replace(/^\/+/, ""));
    if (
      !rel.startsWith("uploads/social-reels/") &&
      !rel.startsWith("uploads/tiktok-bgm/") &&
      !rel.startsWith("uploads/tiktok-media/")
    ) {
      return null;
    }
    const publicDir = path.resolve(process.cwd(), "public");
    const candidate = path.resolve(publicDir, rel);
    if (!candidate.startsWith(publicDir + path.sep)) return null;
    return existsSync(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

function resolveLocalImagePath(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const pathname = url.startsWith("http") ? new URL(url).pathname : url;
    const rel = decodeURIComponent(pathname.replace(/^\/+/, ""));
    if (!rel.startsWith("uploads/")) return null;
    const publicDir = path.resolve(process.cwd(), "public");
    const candidate = path.resolve(publicDir, rel);
    if (!candidate.startsWith(publicDir + path.sep)) return null;
    return existsSync(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

export async function draftTiktokFromArticle(articleId: string): Promise<{
  title: string;
  hook: string;
  slides: string[];
  caption: string;
  hashtags: string;
  category: string;
  featuredImage: string | null;
}> {
  const article = await prisma.article.findUnique({
    where: { id: articleId },
    include: {
      author: { select: { id: true, name: true, avatar: true } },
      category: { select: { id: true, name: true, slug: true } },
      tags: { select: { id: true, name: true, slug: true } },
    },
  });
  if (!article) {
    throw new Error("Artikel tidak ditemukan");
  }

  let slides: string[] = [];
  try {
    const aiRes = await generateReelQuotes(article as unknown as ArticleForPublish, 4);
    if (Array.isArray(aiRes?.quotes) && aiRes.quotes.length > 0) {
      slides = aiRes.quotes.map((s) => stripHtml(s)).filter(Boolean).slice(0, 5);
    }
  } catch {
    // Fallback below if AI unavailable
  }

  if (slides.length < 3) {
    const extra = splitFallbackSegments(article.content || article.excerpt || "", 4);
    const seen = new Set(slides.map((s) => s.toLowerCase().slice(0, 32)));
    for (const part of extra) {
      if (slides.length >= 4) break;
      const key = part.toLowerCase().slice(0, 32);
      if (!seen.has(key)) {
        seen.add(key);
        slides.push(part);
      }
    }
  }
  if (slides.length === 0) {
    slides = [article.title];
  }

  const hook = article.title.trim().slice(0, 140);
  const summaryLine = (article.excerpt || slides[0] || "").trim().slice(0, 260);
  const caption = [
    hook,
    summaryLine && summaryLine !== hook ? summaryLine : "",
    `Selengkapnya di kartawarta.com/berita/${article.slug}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const rawTags = [
    "kartawarta",
    "beritaterkini",
    "bandung",
    "infobandung",
    article.category?.slug?.replace(/-/g, "") || "",
    ...article.tags.slice(0, 4).map((t) => t.name.replace(/\s+/g, "")),
  ]
    .filter(Boolean)
    .join(",");

  return {
    title: hook.slice(0, 145),
    hook,
    slides,
    caption: caption.slice(0, 2200),
    hashtags: normalizeHashtags(rawTags),
    category: article.category?.name || "BERITA",
    featuredImage: article.featuredImage || null,
  };
}

async function moveToTiktokDir(srcPath: string, filename: string): Promise<string> {
  await fs.mkdir(TIKTOK_VIDEOS_DIR, { recursive: true });
  const dest = path.join(TIKTOK_VIDEOS_DIR, filename);
  try {
    await fs.rename(srcPath, dest);
  } catch {
    await fs.copyFile(srcPath, dest);
    await fs.unlink(srcPath).catch(() => {});
  }
  return `/uploads/tiktok-videos/${filename}`;
}

async function tryBuildTtsNarration(
  segments: string[],
  enableTts: boolean,
): Promise<{ voiceWav: Buffer | null; segmentDurations?: number[] }> {
  if (!enableTts) return { voiceWav: null };
  try {
    const configured = await isTtsConfigured();
    if (!configured) return { voiceWav: null };

    const chunks: Buffer[] = [];
    const segmentDurations: number[] = [];

    // Lead-in silence matching opening minus xfade overlap (seconds)
    const leadSec = Math.max(0.5, TIKTOK_SMOOTH_OPEN_SEC - TIKTOK_SMOOTH_XFADE_SEC);
    chunks.push(silencePcm(leadSec));

    for (const seg of segments) {
      const ttsRes = await synthesizeIndonesianSpeech(seg);
      if (!ttsRes || ttsRes.pcm.length === 0) {
        return { voiceWav: null };
      }
      segmentDurations.push(ttsRes.durationSec);
      chunks.push(ttsRes.pcm);
      chunks.push(silencePcm(TIKTOK_SMOOTH_SLIDE_HOLD_SEC));
    }

    // Trailing silence for closing clip (seconds)
    chunks.push(silencePcm(TIKTOK_SMOOTH_CLOSE_SEC));

    return {
      voiceWav: pcmToWav(Buffer.concat(chunks)),
      segmentDurations,
    };
  } catch (err) {
    console.warn("[tiktok-video] TTS fallback to silent/BGM:", err);
    return { voiceWav: null };
  }
}

async function buildSlotImageFrames(
  slots: Array<{ kind: "IMAGE" | "VIDEO"; url: string; durationMs: number; caption: string | null }>,
  title: string,
): Promise<{ buffer: Buffer; durationSec: number }[]> {
  const imageSlots = slots.filter((s) => s.kind === "IMAGE");
  const frames: { buffer: Buffer; durationSec: number }[] = [];

  for (const slot of imageSlots) {
    const localPath = resolveLocalImagePath(slot.url);
    let imgBuf: Buffer | null = null;
    if (localPath) {
      imgBuf = await sharp(localPath)
        .resize(1080, 1920, { fit: "cover", position: "centre" })
        .jpeg({ quality: 88 })
        .toBuffer();
    } else if (/^https?:\/\//i.test(slot.url)) {
      const res = await fetch(slot.url, { signal: AbortSignal.timeout(10000) }).catch(() => null);
      if (res?.ok) {
        const ab = await res.arrayBuffer();
        imgBuf = await sharp(Buffer.from(ab))
          .resize(1080, 1920, { fit: "cover", position: "centre" })
          .jpeg({ quality: 88 })
          .toBuffer();
      }
    }
    if (!imgBuf) continue;

    const label = (slot.caption || title || "").trim().slice(0, 120);
    if (label) {
      const escaped = label
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920">
        <rect x="0" y="1320" width="1080" height="600" fill="url(#g)" />
        <defs>
          <linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#001530" stop-opacity="0" />
            <stop offset="100%" stop-color="#001530" stop-opacity="0.92" />
          </linearGradient>
        </defs>
        <rect x="60" y="1435" width="880" height="110" rx="10" fill="#001530" fill-opacity="0.82" />
        <text x="86" y="1502" font-family="'Work Sans','Helvetica',sans-serif" font-size="34" font-weight="700" fill="#ffffff">${escaped.slice(0, 44)}</text>
      </svg>`;
      imgBuf = await sharp(imgBuf)
        .composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
        .jpeg({ quality: 88 })
        .toBuffer();
    }

    frames.push({
      buffer: imgBuf,
      durationSec: Math.min(15, Math.max(1.5, (slot.durationMs || 3500) / 1000)),
    });
  }

  return frames;
}

export async function renderTiktokContent(contentId: string): Promise<{
  jobId: string;
  outputUrl: string;
  thumbnailUrl: string;
  durationSec: number;
  usedTts: boolean;
}> {
  const content = await prisma.tiktokContent.findUnique({
    where: { id: contentId },
    include: { slots: { orderBy: { order: "asc" } } },
  });
  if (!content) throw new Error("Konten TikTok tidak ditemukan");

  const job = await prisma.tiktokRenderJob.create({
    data: {
      contentId: content.id,
      status: "RUNNING",
      progress: 10,
      startedAt: new Date(),
      workerId: "in-process-ffmpeg",
    },
  });

  await prisma.tiktokContent.update({
    where: { id: content.id },
    data: { status: "RENDERING", publishError: null },
  });

  try {
    const overlay = (content.overlayJson ?? {}) as TiktokOverlayData;
    const bgmPath = resolveLocalAudioPath(content.bgmUrl);
    const bgmVolume = Math.min(1, Math.max(0, content.bgmVolume ?? 0.35));

    // Mode 1: Native 30 FPS smooth broadcast-news video (from linked article OR explicit slides)
    const hasSlides = Array.isArray(overlay.slides) && overlay.slides.some((s) => Boolean(s?.trim()));
    if (content.sourceArticleId || hasSlides) {
      let articleTitle = overlay.hook || content.title;
      let category = overlay.category || "BERITA";
      let featuredImage = overlay.featuredImage ?? content.slots.find((s) => s.kind === "IMAGE")?.url ?? null;
      let segments = hasSlides ? (overlay.slides as string[]).map((s) => s.trim()).filter(Boolean) : [];

      if (content.sourceArticleId) {
        const article = await prisma.article.findUnique({
          where: { id: content.sourceArticleId },
          select: {
            title: true,
            excerpt: true,
            content: true,
            featuredImage: true,
            category: { select: { name: true } },
          },
        });
        if (article) {
          if (!overlay.hook) articleTitle = article.title;
          if (!overlay.category) category = article.category?.name || "BERITA";
          if (!featuredImage) featuredImage = article.featuredImage;
          if (segments.length === 0) {
            segments = splitFallbackSegments(article.excerpt || article.content, 4);
          }
        }
      }

      if (segments.length === 0) {
        segments = [stripHtml(content.caption || content.title)].filter(Boolean).slice(0, 2);
      }

      await prisma.tiktokRenderJob.update({
        where: { id: job.id },
        data: { progress: 30 },
      });

      const tts = await tryBuildTtsNarration(segments, Boolean(overlay.enableTts));
      const smooth = await renderSmoothTiktokVideo({
        title: articleTitle,
        category,
        segments,
        featuredImage,
        bgmPath,
        bgmVolume,
        voiceWav: tts.voiceWav,
        segmentDurations: tts.segmentDurations,
        outDir: TIKTOK_VIDEOS_DIR,
      });

      const outputUrl = `/uploads/tiktok-videos/${smooth.mp4Filename}`;
      const thumbnailUrl = `/uploads/tiktok-videos/${smooth.coverFilename}`;

      await prisma.tiktokRenderJob.update({
        where: { id: job.id },
        data: {
          status: "SUCCEEDED",
          progress: 100,
          outputUrl,
          finishedAt: new Date(),
        },
      });

      await prisma.tiktokContent.update({
        where: { id: content.id },
        data: {
          outputUrl,
          thumbnailUrl,
          duration: smooth.durationSec,
          status: "READY",
          publishError: null,
        },
      });

      return {
        jobId: job.id,
        outputUrl,
        thumbnailUrl,
        durationSec: smooth.durationSec,
        usedTts: Boolean(tts.voiceWav),
      };
    }

    // Mode 2: Manual image slots slideshow
    let frames: { buffer: Buffer; durationSec: number }[] = [];
    const voiceWav: Buffer | null = null;
    const usedTts = false;
    const openingSec = 0;
    const closingSec = 0;

    if (content.slots.length > 0) {
      frames = await buildSlotImageFrames(content.slots, content.title);
    }

    if (frames.length === 0) {
      throw new Error(
        "Tidak ada bahan render. Pilih artikel berita atau tambahkan minimal 1 slot gambar.",
      );
    }

    await prisma.tiktokRenderJob.update({
      where: { id: job.id },
      data: { progress: 65 },
    });

    const rendered = await renderReelVideo({
      frames,
      bgmPath,
      bgmVolume,
      voiceWav,
      openingSec,
      closingSec,
    });

    const outputUrl = await moveToTiktokDir(rendered.mp4Path, rendered.mp4Filename);
    const thumbnailUrl = await moveToTiktokDir(rendered.coverPath, rendered.coverFilename);

    await prisma.tiktokRenderJob.update({
      where: { id: job.id },
      data: {
        status: "SUCCEEDED",
        progress: 100,
        outputUrl,
        finishedAt: new Date(),
      },
    });

    await prisma.tiktokContent.update({
      where: { id: content.id },
      data: {
        outputUrl,
        thumbnailUrl,
        duration: rendered.durationSec,
        status: "READY",
        publishError: null,
      },
    });

    return {
      jobId: job.id,
      outputUrl,
      thumbnailUrl,
      durationSec: rendered.durationSec,
      usedTts,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await prisma.tiktokRenderJob.update({
      where: { id: job.id },
      data: {
        status: "FAILED",
        progress: 100,
        errorMessage: message.slice(0, 1500),
        finishedAt: new Date(),
      },
    });
    await prisma.tiktokContent.update({
      where: { id: content.id },
      data: {
        status: "RENDER_FAILED",
        publishError: message.slice(0, 1500),
      },
    });
    throw err;
  }
}

/**
 * Best-effort non-blocking hook called from `onArticlePublished`.
 * Only creates + renders a TikTok preview draft when `autoDraftOnArticlePublish`
 * is enabled in TikTok settings. Never auto-publishes — editors preview first.
 */
export async function autoDraftTiktokIfEnabled(articleId: string): Promise<void> {
  try {
    const { getTiktokSettings } = await import("./client");
    const cfg = await getTiktokSettings();
    if (!cfg.autoDraftOnArticlePublish) return;

    // Avoid duplicate drafts for the same article
    const existing = await prisma.tiktokContent.findFirst({
      where: { sourceArticleId: articleId },
      select: { id: true },
    });
    if (existing) return;

    const admin = await prisma.user.findFirst({
      where: { role: "SUPER_ADMIN" },
      select: { id: true, name: true },
      orderBy: { createdAt: "asc" },
    });
    if (!admin) return;

    const defaultAccount = await prisma.tiktokAccount.findFirst({
      where: { status: "CONNECTED" },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });

    const draft = await draftTiktokFromArticle(articleId);
    const overlay: TiktokOverlayData = {
      hook: draft.hook,
      category: draft.category,
      featuredImage: draft.featuredImage,
      slides: draft.slides,
      enableTts: cfg.enableTts,
      wpm: 230,
    };

    const created = await prisma.tiktokContent.create({
      data: {
        accountId: defaultAccount?.id ?? null,
        title: draft.title,
        caption: draft.caption,
        hashtags: draft.hashtags,
        sourceArticleId: articleId,
        aspectRatio: "PORTRAIT_9_16",
        bgmUrl: cfg.defaultBgmUrl || null,
        bgmVolume: 0.35,
        overlayJson: overlay as unknown as object,
        status: "DRAFT",
        createdById: admin.id,
        createdByName: admin.name || "Redaksi",
      },
    });

    await renderTiktokContent(created.id);
  } catch (err) {
    console.warn("[tiktok-auto-draft] failed:", err);
  }
}
