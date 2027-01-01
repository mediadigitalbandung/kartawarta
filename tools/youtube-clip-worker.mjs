/**
 * Kartawarta — Multi-Platform Video Clipper Worker (PM2: kartawarta-youtube-worker).
 *
 * Supports two engines via YoutubeClipJob.engine:
 *   - "DIRECT"  (default, zero Deepgram key needed): downloads video via yt-dlp,
 *     trims startSec..endSec (or first targetLengthSec), wraps in Kartawarta's
 *     9:16 Broadcast News Frame (blurred live backdrop + crisp headline +
 *     category badge + "Sumber: ..." credit + safe-zone footer), extracts
 *     thumbnail JPG, and creates a READY TiktokContent with outputUrl!
 *   - "INHOUSE" (AI multi-clip, requires Deepgram API key): downloads →
 *     transcribes (Deepgram Indonesian) → AI highlight selection → cuts each
 *     window → wraps each clip in Kartawarta 9:16 News Frame → READY contents!
 *
 * Accepts any safe public video URL supported by yt-dlp (YouTube, Shorts,
 * TikTok, Instagram Reels, Facebook Video, X/Twitter, Vimeo, direct MP4).
 */

import { PrismaClient } from "@prisma/client";
import { spawn } from "node:child_process";
import { mkdir, rm, readFile, stat, readdir, copyFile, writeFile } from "node:fs/promises";
import { randomBytes, createDecipheriv } from "node:crypto";
import path from "node:path";
import os from "node:os";
import sharp from "sharp";

try {
  process.loadEnvFile(path.join(process.cwd(), ".env"));
} catch {
  /* rely on exported env */
}

const prisma = new PrismaClient();

const POLL_INTERVAL_MS = 5000;
const STALE_RUNNING_MS = 45 * 60 * 1000;
const WORKER_ID = process.env.HOSTNAME || `yt-worker-${process.pid}`;
const APP_URL = process.env.APP_URL || "http://127.0.0.1:3000";
const YTDLP = process.env.YTDLP_PATH || "yt-dlp";
const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const FFPROBE = process.env.FFPROBE_PATH || "ffprobe";
const UPLOAD_DIR = path.join(process.cwd(), "public", "uploads", "tiktok-videos");

const W = 1080;
const H = 1920;
const PAD_X = 60;
const CONTENT_W = W - PAD_X - 108; // Safe right clearance for TikTok icons

function log(...a) {
  console.log(new Date().toISOString(), "[video-clip]", ...a);
}

function escapeXml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function wrapText(text, maxChars, maxLines) {
  const words = String(text || "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const lines = [];
  let cur = "";
  let overflow = false;
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length <= maxChars) {
      cur = next;
    } else {
      if (cur) {
        lines.push(cur);
        if (lines.length >= maxLines) {
          overflow = true;
          cur = "";
          break;
        }
      }
      cur = w.length > maxChars ? `${w.slice(0, maxChars - 1)}…` : w;
    }
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  else if (cur) overflow = true;
  if (overflow && lines.length > 0) {
    const last = lines[lines.length - 1].replace(/[\s.,;:!?…]+$/, "");
    lines[lines.length - 1] = last.length >= maxChars ? `${last.slice(0, maxChars - 1).trimEnd()}…` : `${last}…`;
  }
  return lines.slice(0, maxLines);
}

function run(cmd, args, { timeoutMs = 20 * 60_000, captureStdout = false } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(cmd, args, { stdio: ["ignore", captureStdout ? "pipe" : "ignore", "pipe"] });
    } catch (e) {
      reject(e);
      return;
    }
    let stderr = "";
    let stdout = "";
    const killer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${cmd} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    if (captureStdout && child.stdout) {
      child.stdout.on("data", (d) => {
        stdout += d.toString();
        if (stdout.length > 64000) stdout = stdout.slice(0, 64000);
      });
    }
    child.stderr.on("data", (d) => {
      stderr += d.toString();
      if (stderr.length > 8000) stderr = stderr.slice(-8000);
    });
    child.on("error", (e) => {
      clearTimeout(killer);
      reject(e.code === "ENOENT" ? new Error(`${cmd} not found — install it on the VPS`) : e);
    });
    child.on("close", (code) => {
      clearTimeout(killer);
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(`${cmd} exited ${code}: ${stderr.slice(-600)}`));
    });
  });
}

async function probeDurationSec(filePath) {
  try {
    const out = await run(
      FFPROBE,
      ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", filePath],
      { timeoutMs: 20_000, captureStdout: true },
    );
    const val = parseFloat(out);
    return Number.isFinite(val) && val > 0 ? val : 30;
  } catch {
    return 30;
  }
}

async function fetchVideoTitle(url) {
  try {
    const args = ["--no-playlist", "--print", "title"];
    if (process.env.YTDLP_COOKIES) args.push("--cookies", process.env.YTDLP_COOKIES);
    args.push("--", url);
    const title = await run(YTDLP, args, { timeoutMs: 30_000, captureStdout: true });
    return title.split("\n")[0].trim().slice(0, 140) || "";
  } catch {
    return "";
  }
}

async function setStage(jobId, stage, progress) {
  await prisma.youtubeClipJob
    .update({ where: { id: jobId }, data: { stage, progress } })
    .catch(() => {});
}

async function loadJobOpts(jobId) {
  try {
    const row = await prisma.systemSetting.findUnique({ where: { key: `yt_clip_opts_${jobId}` } });
    if (!row?.value) return {};
    return JSON.parse(row.value);
  } catch {
    return {};
  }
}

async function claimNext() {
  const candidate = await prisma.youtubeClipJob.findFirst({
    where: { status: "QUEUED" },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  if (!candidate) return null;
  const claim = await prisma.youtubeClipJob.updateMany({
    where: { id: candidate.id, status: "QUEUED" },
    data: { status: "RUNNING", workerId: WORKER_ID, startedAt: new Date(), stage: "DOWNLOADING", progress: 5 },
  });
  if (claim.count === 0) return null;
  return prisma.youtubeClipJob.findUnique({ where: { id: candidate.id } });
}

async function reclaimStale() {
  const cutoff = new Date(Date.now() - STALE_RUNNING_MS);
  await prisma.youtubeClipJob
    .updateMany({
      where: { status: "RUNNING", updatedAt: { lt: cutoff } },
      data: { status: "FAILED", errorMessage: "Worker timeout / crashed (stale RUNNING reclaimed)", finishedAt: new Date() },
    })
    .catch(() => {});
}

function decryptSecret(stored) {
  if (!stored || !stored.startsWith("v1:")) return stored || null;
  const raw = process.env.SETTINGS_ENCRYPTION_KEY;
  if (!raw) return null;
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) return null;
  const parts = stored.split(":");
  if (parts.length !== 4) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(parts[1], "base64"), {
      authTagLength: 16,
    });
    decipher.setAuthTag(Buffer.from(parts[3], "base64"));
    return Buffer.concat([decipher.update(Buffer.from(parts[2], "base64")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

async function getDeepgramKey() {
  try {
    const s = await prisma.systemSetting.findUnique({ where: { key: "deepgram_api_key" } });
    if (s?.value && s.value.trim()) {
      const dec = decryptSecret(s.value.trim());
      if (dec && dec.trim()) return dec.trim();
    }
  } catch {
    /* ignore */
  }
  const env = process.env.DEEPGRAM_API_KEY;
  return env && env.trim() ? env.trim() : null;
}

async function getGroqKey() {
  try {
    const s = await prisma.systemSetting.findUnique({ where: { key: "groq_api_key" } });
    if (s?.value && s.value.trim()) {
      const dec = decryptSecret(s.value.trim());
      if (dec && dec.trim()) return dec.trim();
    }
  } catch {
    /* ignore */
  }
  const env = process.env.GROQ_API_KEY;
  return env && env.trim() ? env.trim() : null;
}

async function getOmniRouteSttConfig() {
  try {
    const rows = await prisma.systemSetting.findMany({
      where: { key: { in: ["omniroute_enabled", "omniroute_base_url", "omniroute_api_key"] } },
      select: { key: true, value: true },
    });
    const map = new Map(rows.map((r) => [r.key, r.value]));
    const enabledVal = (map.get("omniroute_enabled") || process.env.OMNIROUTE_ENABLED || "").trim().toLowerCase();
    const disabled = enabledVal === "false" || enabledVal === "0" || enabledVal === "no" || enabledVal === "off";
    if (disabled) return null;
    const baseUrl = (map.get("omniroute_base_url") || process.env.OMNIROUTE_BASE_URL || "").trim().replace(/\/+$/, "");
    if (!baseUrl) return null;
    const rawKey = (map.get("omniroute_api_key") || process.env.OMNIROUTE_API_KEY || "").trim();
    const apiKey = rawKey ? (decryptSecret(rawKey) || rawKey) : "";
    return { baseUrl, apiKey };
  } catch {
    return null;
  }
}

async function whisperTranscribeFull(audioFilePath, { endpointUrl, apiKey, model, filename = "audio.mp3", mimeType = "audio/mpeg", label = "Whisper" }) {
  const bytes = await readFile(audioFilePath);
  const form = new FormData();
  form.append("file", new Blob([bytes], { type: mimeType }), filename);
  form.append("model", model);
  form.append("language", "id");
  form.append("response_format", "verbose_json");
  form.append("timestamp_granularities[]", "word");
  form.append("timestamp_granularities[]", "segment");
  form.append("temperature", "0");

  const headers = {};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), 5 * 60_000);
  try {
    const res = await fetch(endpointUrl, {
      method: "POST",
      signal: controller.signal,
      headers,
      body: form,
    });
    if (!res.ok) {
      const b = await res.text().catch(() => "");
      throw new Error(`${label} (${model}) HTTP ${res.status}: ${b.slice(0, 300)}`);
    }
    const data = await res.json();
    const rawSegs = Array.isArray(data?.segments) ? data.segments : [];
    const mapped = rawSegs
      .map((s, idx) => ({
        idx,
        start: Number(s.start) || 0,
        end: Math.max(Number(s.end) || 0, (Number(s.start) || 0) + 0.5),
        text: String(s.text || "").replace(/\s+/g, " ").trim(),
      }))
      .filter((s) => s.text.length >= 2);
    const segments =
      mapped.length === 0 && typeof data?.text === "string" && data.text.trim()
        ? [{ idx: 0, start: 0, end: 60, text: data.text.trim() }]
        : mapped;
    const rawWords = Array.isArray(data?.words) ? data.words : [];
    const words = rawWords
      .map((w) => ({
        word: String(w.word || "").replace(/\s+/g, " ").trim(),
        start: Number(w.start) || 0,
        end: Math.max(Number(w.end) || 0, (Number(w.start) || 0) + 0.08),
      }))
      .filter((w) => w.word.length > 0);
    return { segments, words };
  } finally {
    clearTimeout(t);
  }
}

async function groqTranscribeFull(audioFilePath, key) {
  return whisperTranscribeFull(audioFilePath, {
    endpointUrl: "https://api.groq.com/openai/v1/audio/transcriptions",
    apiKey: key,
    model: "whisper-large-v3-turbo",
    label: "Groq Whisper",
  });
}

async function omniRouteTranscribeFull(audioFilePath, cfg) {
  const endpointUrl = `${cfg.baseUrl}/audio/transcriptions`;
  const models = ["groq/whisper-large-v3-turbo", "groq/whisper-large-v3"];
  let lastErr = null;
  for (const model of models) {
    try {
      return await whisperTranscribeFull(audioFilePath, {
        endpointUrl,
        apiKey: cfg.apiKey,
        model,
        label: "OmniRoute",
      });
    } catch (e) {
      lastErr = e;
      log(`OmniRoute STT ${model} failed, trying fallback:`, e instanceof Error ? e.message.slice(0, 180) : e);
    }
  }
  throw lastErr || new Error("OmniRoute audio transcription failed");
}

async function deepgramTranscribe(wavPath, key) {
  if (!key) {
    throw new Error("Deepgram API key belum diset. Gunakan mode Potong Cepat (Direct) agar tidak butuh Deepgram.");
  }
  const bytes = await readFile(wavPath);
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), 5 * 60_000);
  try {
    const res = await fetch(
      "https://api.deepgram.com/v1/listen?model=nova-2&smart_format=true&punctuate=true&language=id",
      {
        method: "POST",
        signal: controller.signal,
        headers: { Authorization: `Token ${key}`, "Content-Type": "audio/wav" },
        body: bytes,
      },
    );
    if (!res.ok) {
      const b = await res.text().catch(() => "");
      throw new Error(`Deepgram HTTP ${res.status}: ${b.slice(0, 300)}`);
    }
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

/**
 * Extract timestamped Indonesian/English subtitles via yt-dlp (FREE, no Deepgram key needed!).
 * Parses YouTube/web `json3` subtitle events into clean sentence-ish TranscriptSegments.
 * Returns [] if no subtitles are available for this URL.
 */
async function extractSubtitlesAsSegments(url, workDir) {
  const subDir = path.join(workDir, "subs");
  await mkdir(subDir, { recursive: true });
  try {
    const args = [
      "--skip-download",
      "--no-playlist",
      "--write-auto-sub",
      "--write-sub",
      "--sub-lang", "id,id-orig,en",
      "--sub-format", "json3",
      "-o", path.join(subDir, "sub.%(ext)s"),
    ];
    if (process.env.YTDLP_COOKIES) args.push("--cookies", process.env.YTDLP_COOKIES);
    args.push("--", url);
    await run(YTDLP, args, { timeoutMs: 60_000 });
  } catch (err) {
    log("subtitle extraction skipped:", err instanceof Error ? err.message.slice(0, 180) : err);
    return [];
  }

  const files = await readdir(subDir).catch(() => []);
  // Prefer Indonesian manual > Indonesian auto > English
  const preferred =
    files.find((f) => /\.id\.json3$/i.test(f)) ||
    files.find((f) => /\.id-orig\.json3$/i.test(f)) ||
    files.find((f) => /\.en\.json3$/i.test(f)) ||
    files.find((f) => f.endsWith(".json3"));
  if (!preferred) return [];

  try {
    const raw = JSON.parse(await readFile(path.join(subDir, preferred), "utf8"));
    const events = Array.isArray(raw?.events) ? raw.events : [];
    const lines = [];
    for (const ev of events) {
      if (!ev || !Array.isArray(ev.segs)) continue;
      const tStartMs = Number(ev.tStartMs);
      const dDurationMs = Number(ev.dDurationMs) || 2500;
      if (!Number.isFinite(tStartMs)) continue;
      const text = ev.segs
        .map((s) => (typeof s?.utf8 === "string" ? s.utf8 : ""))
        .join("")
        .replace(/\[(?:Musik|Music|Applause|Tepuk tangan|Tertawa)\]/gi, "")
        .replace(/\s+/g, " ")
        .trim();
      if (!text) continue;
      lines.push({
        start: tStartMs / 1000,
        end: (tStartMs + Math.max(800, dDurationMs)) / 1000,
        text,
      });
    }
    if (!lines.length) return [];

    // Deduplicate rolling YouTube auto-caption repeats & group into ~6-8s coherent chunks
    const segments = [];
    let idx = 0;
    let curStart = 0;
    let curEnd = 0;
    let curText = "";

    const flush = () => {
      const cleaned = curText.replace(/\s+/g, " ").trim();
      if (cleaned.length >= 4) {
        segments.push({ idx, start: curStart, end: curEnd, text: cleaned });
        idx += 1;
      }
      curText = "";
    };

    let lastLine = "";
    for (const l of lines) {
      if (l.text === lastLine) continue;
      // Skip substring prefix repetition common in rolling auto-captions
      if (lastLine && l.text.startsWith(lastLine)) {
        const added = l.text.slice(lastLine.length).trim();
        lastLine = l.text;
        if (!added) continue;
        curEnd = Math.max(curEnd, l.end);
        curText = `${curText} ${added}`.trim();
      } else {
        lastLine = l.text;
        if (!curText) {
          curStart = l.start;
          curEnd = l.end;
          curText = l.text;
        } else {
          curEnd = Math.max(curEnd, l.end);
          curText = `${curText} ${l.text}`.trim();
        }
      }
      const endsSentence = /[.?!]$/.test(curText);
      const longEnough = curEnd - curStart >= 6.5;
      if (endsSentence || longEnough) flush();
    }
    flush();

    return segments;
  } catch {
    return [];
  }
}

async function selectClips({ deepgramJson, segments }, job) {
  const secret = process.env.CRON_SECRET;
  if (!secret) throw new Error("CRON_SECRET not set on the worker host");
  const payload = {
    count: job.requestedClips,
    targetLengthSec: job.targetLengthSec ?? undefined,
    videoTitle: job.videoTitle ?? undefined,
    userId: job.requestedById,
  };
  if (Array.isArray(segments) && segments.length > 0) {
    payload.segments = segments;
  } else {
    payload.deepgram = deepgramJson;
  }
  const res = await fetch(`${APP_URL}/api/internal/youtube/select-clips`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${secret}` },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.success) {
    throw new Error(`select-clips failed: ${data.error || res.status}`);
  }
  return data.data.clips || [];
}

/**
 * Kartawarta 9:16 editorial overlay — modeled directly after `src/lib/social/reel-frame.ts`.
 * Sleek, airy, non-rigid: top media dissolves seamlessly into deep Kartawarta navy (`#001530`),
 * crisp red category pill, bold headline, clean open space for animated captions, subtle brand bar.
 */
async function buildClipOverlayPng(outPath, { headline, category, sourceCredit, frameStyle }) {
  const cat = (category || "BERITA VIDEO").toUpperCase().slice(0, 22);
  const badgeW = Math.max(132, cat.length * 14 + 40);
  const credit = (sourceCredit || "Kartawarta").slice(0, 38);

  let svg;
  if (frameStyle === "FULL_VERTICAL") {
    const shortHead = wrapText(headline || "Cuplikan Berita Terkini", 44, 2);
    const headTspans = shortHead
      .map((line, i) => `<tspan x="60" dy="${i === 0 ? 0 : 42}">${escapeXml(line)}</tspan>`)
      .join("");
    const headY = shortHead.length > 1 ? 1420 : 1455;
    svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="topScrim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#001530" stop-opacity="0.72" />
      <stop offset="100%" stop-color="#001530" stop-opacity="0" />
    </linearGradient>
    <linearGradient id="botScrim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#001530" stop-opacity="0" />
      <stop offset="48%" stop-color="#001530" stop-opacity="0.62" />
      <stop offset="100%" stop-color="#001530" stop-opacity="0.96" />
    </linearGradient>
  </defs>
  <rect x="0" y="0" width="${W}" height="240" fill="url(#topScrim)" />
  <rect x="0" y="1140" width="${W}" height="780" fill="url(#botScrim)" />

  <rect x="60" y="88" rx="6" ry="6" width="${badgeW}" height="42" fill="#b7102a" />
  <text x="${60 + badgeW / 2}" y="116" text-anchor="middle" font-family="'Inter','DejaVu Sans',sans-serif" font-size="19" font-weight="800" fill="#ffffff" letter-spacing="1.8">${escapeXml(cat)}</text>

  <text font-family="'Inter','DejaVu Sans',sans-serif" font-size="34" font-weight="800" fill="#ffffff">
    <tspan x="60" y="${headY}">${headTspans}</tspan>
  </text>

  <rect x="0" y="1526" width="${W}" height="76" fill="#000000" fill-opacity="0.38" />
  <rect x="60" y="1546" width="6" height="36" fill="#b7102a" />
  <text x="82" y="1576" font-family="'Inter','DejaVu Sans',sans-serif" font-size="30" font-weight="800" fill="#ffffff" letter-spacing="1">KARTAWARTA</text>
  <text x="${W - 60}" y="1574" text-anchor="end" font-family="'Inter','DejaVu Sans',sans-serif" font-size="19" font-weight="600" fill="#e2e8f0">Sumber: ${escapeXml(credit)}</text>
</svg>`;
  } else {
    // Editorial Reels style: full-bleed top media (y=0..960) seamlessly dissolving into #001530 navy
    const headlineLines = wrapText(headline || "Cuplikan Berita Terkini", 26, 3);
    const headFont = headlineLines.length >= 3 ? 44 : 50;
    const headLh = headlineLines.length >= 3 ? 54 : 60;
    const headY = 1044;
    const headlineTspans = headlineLines
      .map((line, i) => `<tspan x="60" dy="${i === 0 ? 0 : headLh}">${escapeXml(line)}</tspan>`)
      .join("");

    svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="imgGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#001530" stop-opacity="0.18" />
      <stop offset="46%" stop-color="#001530" stop-opacity="0.45" />
      <stop offset="82%" stop-color="#001530" stop-opacity="0.92" />
      <stop offset="100%" stop-color="#001530" stop-opacity="1" />
    </linearGradient>
    <linearGradient id="topSoft" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#001530" stop-opacity="0.55" />
      <stop offset="100%" stop-color="#001530" stop-opacity="0" />
    </linearGradient>
  </defs>

  <!-- Silky top vignette + seamless fade into solid Kartawarta navy (#001530) -->
  <rect x="0" y="0" width="${W}" height="150" fill="url(#topSoft)" />
  <rect x="0" y="0" width="${W}" height="960" fill="url(#imgGrad)" />
  <rect x="0" y="960" width="${W}" height="${H - 960}" fill="#001530" />

  <!-- Subtle top-right source credit pill -->
  <text x="${W - 60}" y="94" text-anchor="end" font-family="'Inter','DejaVu Sans',sans-serif" font-size="18" font-weight="600" fill="#f8fafc" fill-opacity="0.9">Sumber: ${escapeXml(credit)}</text>

  <!-- Crisp red category badge right on the fade seam (matches reel-frame.ts) -->
  <rect x="60" y="932" rx="6" ry="6" width="${badgeW}" height="44" fill="#b7102a" />
  <text x="${60 + badgeW / 2}" y="962" text-anchor="middle" font-family="'Inter','DejaVu Sans',sans-serif" font-size="20" font-weight="800" fill="#ffffff" letter-spacing="1.8">${escapeXml(cat)}</text>

  <!-- Bold left-aligned editorial headline (larger than captions, clean open canvas) -->
  <text font-family="'Inter','DejaVu Sans',sans-serif" font-size="${headFont}" font-weight="800" fill="#ffffff" letter-spacing="-0.4">
    <tspan x="60" y="${headY}">${headlineTspans}</tspan>
  </text>

  <!-- Translucent bottom brand bar matching reel-frame.ts safe-zone -->
  <rect x="0" y="1526" width="${W}" height="76" fill="#000000" fill-opacity="0.35" />
  <rect x="60" y="1546" width="6" height="36" fill="#b7102a" />
  <text x="84" y="1576" font-family="'Inter','DejaVu Sans',sans-serif" font-size="32" font-weight="800" fill="#ffffff" letter-spacing="1">KARTAWARTA</text>
  <text x="${W - 60}" y="1573" text-anchor="end" font-family="'Inter','DejaVu Sans',sans-serif" font-size="20" font-weight="600" fill="#facc15">kartawarta.com</text>
</svg>`;
  }

  await sharp(Buffer.from(svg)).png().toFile(outPath);
}

async function probeHasAudio(filePath) {
  try {
    const out = await run(
      FFPROBE,
      [
        "-v", "error",
        "-select_streams", "a:0",
        "-show_entries", "stream=index",
        "-of", "csv=p=0",
        filePath,
      ],
      { timeoutMs: 15_000, captureStdout: true },
    );
    return out.trim().length > 0;
  } catch {
    return false;
  }
}

function fmtAssTime(sec) {
  const safe = Math.max(0, Number(sec) || 0);
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = Math.floor(safe % 60);
  const cs = Math.min(99, Math.floor((safe - Math.floor(safe)) * 100));
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

function escAssText(str) {
  return String(str || "")
    .replace(/[{}\\]/g, "")
    .replace(/\r?\n/g, " ")
    .trim();
}

function segmentsToApproxWords(segments) {
  const out = [];
  for (const seg of segments || []) {
    const tokens = String(seg.text || "").trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;
    const start = Math.max(0, Number(seg.start) || 0);
    const end = Math.max(start + 0.3, Number(seg.end) || start + tokens.length * 0.35);
    const totalChars = tokens.reduce((sum, t) => sum + Math.max(1, t.length), 0);
    let cursor = start;
    for (const tok of tokens) {
      const share = (Math.max(1, tok.length) / totalChars) * (end - start);
      const wEnd = Math.min(end, cursor + Math.max(0.08, share));
      out.push({ word: tok, start: cursor, end: wEnd });
      cursor = wEnd;
    }
  }
  return out;
}

function extractDeepgramWords(dgJson) {
  const raw = dgJson?.results?.channels?.[0]?.alternatives?.[0]?.words;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((w) => ({
      word: String(w.punctuated_word || w.word || "").trim(),
      start: Number(w.start) || 0,
      end: Math.max(Number(w.end) || 0, (Number(w.start) || 0) + 0.08),
    }))
    .filter((w) => w.word.length > 0);
}

const ALLOWED_VO_VOICES = new Set(["kore", "iapetus", "aoede", "charon", "fenrir", "puck"]);

function buildAutoIntroScript({ headline }) {
  const cleanHead = String(headline || "fakta mengejutkan ini").replace(/\s*\(Bagian \d+\)\s*$/i, "").trim().slice(0, 72);
  return `Ternyata begini fakta di balik ${cleanHead}! Lihat detik-detiknya sekarang.`.slice(0, 150);
}

function buildAutoMainScript({ headline, contentNotes, customCaption }) {
  const notes = String(contentNotes || "").replace(/\s+/g, " ").trim();
  if (notes.length >= 20) return notes.slice(0, 480);
  const cap = String(customCaption || "").replace(/Sumber:[^\n]*/gi, "").replace(/\s+/g, " ").trim();
  if (cap.length >= 20) return cap.slice(0, 480);
  const cleanHead = String(headline || "kejadian terbaru ini").replace(/\s*\(Bagian \d+\)\s*$/i, "").trim();
  return `Simak rangkaian foto dan cuplikan terkait ${cleanHead}. Selengkapnya dapat dibaca di kartawarta.com.`.slice(0, 480);
}

function buildAutoClosingScript() {
  return "Menurut kamu gimana? Komen sekarang dan cek detailnya di kartawarta.com!".slice(0, 120);
}

async function synthesizeVoiceOverWav(text, outWavPath, preferredVoice = "kore") {
  const clean = String(text || "").replace(/\s+/g, " ").trim().slice(0, 320);
  if (!clean) throw new Error("Naskah voice-over kosong.");
  const voice = ALLOWED_VO_VOICES.has(String(preferredVoice || "").toLowerCase())
    ? String(preferredVoice).toLowerCase()
    : "kore";

  // 1) Primary: OmniRoute Gemini TTS (zero extra keys, ~3-5s, crisp WAV 24kHz mono)
  const omniCfg = await getOmniRouteSttConfig();
  if (omniCfg?.baseUrl) {
    const models = ["google/gemini-3.8-flash-tts", "google/gemini-3.8-flash-lite-tts", "google/gemini-2.5-flash-preview-tts"];
    for (const model of models) {
      const t0 = Date.now();
      try {
        const headers = { "Content-Type": "application/json" };
        if (omniCfg.apiKey) headers.Authorization = `Bearer ${omniCfg.apiKey}`;
        const res = await fetch(`${omniCfg.baseUrl}/audio/speech`, {
          method: "POST",
          headers,
          body: JSON.stringify({ model, input: clean, voice }),
          signal: AbortSignal.timeout(45_000),
        });
        if (!res.ok) {
          const body = await res.text().catch(() => "");
          log(`VO OmniRoute ${model} HTTP ${res.status}: ${body.slice(0, 180)}`);
          continue;
        }
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length < 1024) continue;
        await writeFile(outWavPath, buf);
        const dur = await probeDurationSec(outWavPath);
        if (dur >= 0.8) {
          log(`VO synthesized via ${model} (${voice}) in ${Date.now() - t0}ms -> ${dur.toFixed(2)}s`);
          return { durationSec: dur, provider: `omniroute-${model}` };
        }
      } catch (e) {
        log(`VO OmniRoute ${model} error:`, e instanceof Error ? e.message.slice(0, 160) : e);
      }
    }
  }

  // 2) Fallback: Direct Gemini TTS API
  try {
    const gRow = await prisma.systemSetting.findUnique({ where: { key: "gemini_api_key" } });
    const gKey = (gRow?.value ? decryptSecret(gRow.value.trim()) : null) || process.env.GEMINI_API_KEY || "";
    if (gKey) {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(process.env.GEMINI_TTS_MODEL || "gemini-2.5-flash-preview-tts")}:generateContent`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": gKey },
          body: JSON.stringify({
            contents: [{ parts: [{ text: `Bacakan dengan jelas dan natural dalam Bahasa Indonesia: ${clean}` }] }],
            generationConfig: {
              responseModalities: ["AUDIO"],
              speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice.charAt(0).toUpperCase() + voice.slice(1) } } },
            },
          }),
          signal: AbortSignal.timeout(45_000),
        },
      );
      if (res.ok) {
        const j = await res.json().catch(() => ({}));
        const b64 = j?.candidates?.[0]?.content?.parts?.find((p) => p?.inlineData?.data)?.inlineData?.data;
        if (b64) {
          const pcm = Buffer.from(b64, "base64");
          const h = Buffer.alloc(44);
          h.write("RIFF", 0);
          h.writeUInt32LE(36 + pcm.length, 4);
          h.write("WAVE", 8);
          h.write("fmt ", 12);
          h.writeUInt32LE(16, 16);
          h.writeUInt16LE(1, 20);
          h.writeUInt16LE(1, 22);
          h.writeUInt32LE(24000, 24);
          h.writeUInt32LE(48000, 28);
          h.writeUInt16LE(2, 32);
          h.writeUInt16LE(16, 34);
          h.write("data", 36);
          h.writeUInt32LE(pcm.length, 40);
          await writeFile(outWavPath, Buffer.concat([h, pcm]));
          const dur = await probeDurationSec(outWavPath);
          if (dur >= 0.8) return { durationSec: dur, provider: "gemini-direct" };
        }
      }
    }
  } catch (e) {
    log("VO Gemini direct fallback error:", e instanceof Error ? e.message.slice(0, 160) : e);
  }

  throw new Error("Gagal membuat voice-over wajib (Intro/Closing). Pastikan OmniRoute TTS aktif.");
}

async function buildRoundedThumbBuffer(srcPath, tw, th, radius = 24) {
  const mask = Buffer.from(
    `<svg width="${tw}" height="${th}" xmlns="http://www.w3.org/2000/svg"><rect x="0" y="0" width="${tw}" height="${th}" rx="${radius}" ry="${radius}" fill="#fff"/></svg>`,
  );
  // Fill rounded box with blurred backdrop so portrait & landscape media both show cleanly with ZERO cropped heads/subjects
  const fillBg = await sharp(srcPath)
    .rotate()
    .resize(tw, th, { fit: "cover", position: "centre" })
    .blur(20)
    .modulate({ brightness: 0.65, saturation: 0.9 })
    .ensureAlpha()
    .toBuffer();
  const sharpFg = await sharp(srcPath)
    .rotate()
    .resize(tw, th, { fit: "inside", withoutEnlargement: false })
    .ensureAlpha()
    .toBuffer();
  const composed = await sharp(fillBg)
    .composite([{ input: sharpFg, gravity: "centre" }])
    .ensureAlpha()
    .toBuffer();
  return sharp(composed)
    .composite([{ input: mask, blend: "dest-in" }])
    .png()
    .toBuffer();
}

/**
 * Sleek Reels-style Opening & Closing visuals matching `src/lib/social/reel-frame.ts`.
 * No bulky boxes or giant cards: clean full-bleed media dissolving into `#001530`,
 * crisp red category kicker, punchy clickbait hook on Opening, minimalist Kartawarta brand on Closing.
 */
async function buildVoCardPng(
  outPath,
  { variant, headline, category, sourceCredit, backdropJpgPath, thumbSourcePath = null },
) {
  const isIntro = variant === "intro";
  const cat = (category || "BERITA VIDEO").toUpperCase().slice(0, 22);
  const credit = (sourceCredit || "Kartawarta").slice(0, 38);
  const cx = W / 2;
  const imgSrc = thumbSourcePath || backdropJpgPath;

  let svg;
  if (isIntro) {
    const hookLines = wrapText(headline || "Fakta Mengejutkan yang Baru Terungkap!", 22, 3);
    const hookFont = hookLines.length >= 3 ? 52 : 60;
    const hookLh = hookLines.length >= 3 ? 62 : 70;
    const hookTspans = hookLines
      .map((line, i) => `<tspan x="${cx}" text-anchor="middle" dy="${i === 0 ? 0 : hookLh}">${escapeXml(line)}</tspan>`)
      .join("");
    svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="ogo" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#001530" stop-opacity="0.22" />
      <stop offset="50%" stop-color="#001530" stop-opacity="0.58" />
      <stop offset="100%" stop-color="#001530" stop-opacity="1" />
    </linearGradient>
  </defs>
  <rect x="0" y="0" width="${W}" height="1060" fill="url(#ogo)" />
  <rect x="0" y="1060" width="${W}" height="${H - 1060}" fill="#001530" />

  <!-- Subtle minimal brand mark at top (no giant box) -->
  <text x="60" y="96" font-family="'Inter','DejaVu Sans',sans-serif" font-size="26" font-weight="800" fill="#ffffff" letter-spacing="2">KARTAWARTA</text>
  <rect x="60" y="106" width="52" height="4" fill="#b7102a" />

  <!-- Open editorial hook right over the smooth fade seam -->
  <text x="${cx}" y="1010" text-anchor="middle" font-family="'Inter','DejaVu Sans',sans-serif" font-size="24" font-weight="800" fill="#facc15" letter-spacing="4">${escapeXml(cat)}</text>
  <text font-family="'Inter','DejaVu Sans',sans-serif" font-size="${hookFont}" font-weight="800" fill="#ffffff" letter-spacing="-0.6">
    <tspan x="${cx}" y="1095">${hookTspans}</tspan>
  </text>
  <rect x="${cx - 110}" y="${1100 + hookLines.length * hookLh - 24}" width="220" height="5" fill="#b7102a" />
  <text x="${cx}" y="${1100 + hookLines.length * hookLh + 20}" text-anchor="middle" font-family="'Inter','DejaVu Sans',sans-serif" font-size="22" font-weight="500" fill="#cbd5e1">Sumber: ${escapeXml(credit)}</text>
</svg>`;
  } else {
    svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="cgo" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#001530" stop-opacity="0.45" />
      <stop offset="55%" stop-color="#001530" stop-opacity="0.88" />
      <stop offset="100%" stop-color="#001530" stop-opacity="1" />
    </linearGradient>
  </defs>
  <rect x="0" y="0" width="${W}" height="820" fill="url(#cgo)" />
  <rect x="0" y="820" width="${W}" height="${H - 820}" fill="#001530" />

  <!-- Minimalist Kartawarta closing mark (matching reel-frame.ts buildClosingSvg) -->
  <text x="${cx}" y="965" text-anchor="middle" font-family="'Inter','DejaVu Sans',sans-serif" font-size="92" font-weight="800" fill="#ffffff" letter-spacing="2">KARTAWARTA</text>
  <rect x="${cx - 160}" y="1006" width="320" height="5" fill="#b7102a" />
  <text x="${cx}" y="1078" text-anchor="middle" font-family="'Inter','DejaVu Sans',sans-serif" font-size="38" font-weight="700" fill="#facc15" letter-spacing="1">kartawarta.com</text>
  <text x="${cx}" y="1142" text-anchor="middle" font-family="'Inter','DejaVu Sans',sans-serif" font-size="26" font-weight="500" fill="#e2e8f0" fill-opacity="0.88">Ikuti @kartawarta • Tulis pendapatmu di komentar</text>
</svg>`;
  }

  const composites = [{ input: Buffer.from(svg), top: 0, left: 0 }];
  if (imgSrc) {
    try {
      const topH = isIntro ? 1060 : 820;
      const topFill = await sharp(imgSrc)
        .rotate()
        .resize(W, topH, { fit: "cover", position: "centre" })
        .blur(22)
        .modulate({ brightness: isIntro ? 0.72 : 0.55, saturation: 0.9 })
        .toBuffer();
      const topSharp = await sharp(imgSrc)
        .rotate()
        .resize(W, topH, { fit: "inside" })
        .toBuffer();
      const topMeta = await sharp(topSharp).metadata();
      const topMerged = await sharp(topFill)
        .composite([
          {
            input: topSharp,
            left: Math.round((W - (topMeta.width || W)) / 2),
            top: Math.round((topH - (topMeta.height || topH)) / 2),
          },
        ])
        .png()
        .toBuffer();
      await sharp({
        create: { width: W, height: H, channels: 4, background: { r: 0, g: 21, b: 48, alpha: 1 } },
      })
        .composite([{ input: topMerged, left: 0, top: 0 }, ...composites])
        .png()
        .toFile(outPath);
      return;
    } catch (e) {
      log("VO Reels-style image fallback:", e instanceof Error ? e.message.slice(0, 120) : e);
    }
  }
  await sharp({
    create: { width: W, height: H, channels: 4, background: { r: 0, g: 21, b: 48, alpha: 1 } },
  })
    .composite(composites)
    .png()
    .toFile(outPath);
}

async function renderVoSlideSegment({
  variant,
  script,
  voice,
  headline,
  category,
  sourceCredit,
  backdropJpgPath,
  thumbSourcePath = null,
  thumbIsPhoto = false,
  burnCaptions = true,
  workDir,
  outputPath,
}) {
  const wavPath = path.join(workDir, `vo-${variant}.wav`);
  const cardPngPath = path.join(workDir, `card-${variant}.png`);
  const assPath = path.join(workDir, `subs-${variant}.ass`);

  const vo = await synthesizeVoiceOverWav(script, wavPath, voice);
  // Keep intro/closing snappy & energetic (clickbait hook never drags)
  const maxVoSeg = variant === "intro" ? 9.5 : 7.0;
  const segDur = Math.max(2.2, Math.min(maxVoSeg, vo.durationSec + 0.35));
  await buildVoCardPng(cardPngPath, {
    variant,
    headline,
    category,
    sourceCredit,
    backdropJpgPath,
    thumbSourcePath,
    thumbIsPhoto,
  });

  // Always render clean text captions synced to the Opening/Closing VO script (no Whisper needed on studio TTS audio)
  const voWords = segmentsToApproxWords([{ start: 0.12, end: Math.max(0.8, vo.durationSec), text: script }]);
  const hasAss = await buildAnimatedAssSubtitles({
    words: voWords,
    clipStartSec: 0,
    clipEndSec: segDur,
    outPath: assPath,
    frameStyle: "VO_CARD",
  });

  const assChain = hasAss ? `,ass='${escapeAssFilterPath(assPath)}'` : "";
  // Gentle Ken Burns slow push-in so intro/closing cards feel dynamic & broadcast-ready
  const vf = `[0:v]zoompan=z='min(zoom+0.0005,1.06)':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${W}x${H}:fps=30,setsar=1${assChain},format=yuv420p[v]`;
  await run(
    FFMPEG,
    [
      "-y",
      "-loop", "1", "-t", segDur.toFixed(3), "-i", cardPngPath,
      "-i", wavPath,
      "-filter_complex", vf,
      "-map", "[v]", "-map", "1:a:0",
      "-af", `loudnorm=I=-16:TP=-1.5:LRA=11,apad=whole_dur=${segDur.toFixed(3)},aresample=async=1:first_pts=0`,
      "-t", segDur.toFixed(3),
      "-c:v", "libx264", "-profile:v", "high", "-preset", "veryfast", "-crf", "23",
      "-pix_fmt", "yuv420p", "-r", "30", "-g", "60", "-threads", "2",
      "-c:a", "aac", "-b:a", "128k", "-ar", "44100", "-ac", "2",
      "-movflags", "+faststart",
      outputPath,
    ],
    { timeoutMs: 3 * 60_000 },
  );
  return { durationSec: segDur, provider: vo.provider };
}

/**
 * Generate TikTok/Reels-style animated ASS subtitles with word-by-word yellow
 * highlight & subtle pop-scale bounce. Uses installed `Inter` font via libass.
 */
async function buildAnimatedAssSubtitles({ words, clipStartSec, clipEndSec, outPath, frameStyle }) {
  const winWords = (words || [])
    .filter((w) => w.end > clipStartSec + 0.05 && w.start < clipEndSec - 0.05)
    .map((w) => ({
      word: escAssText(w.word),
      start: Math.max(0, w.start - clipStartSec),
      end: Math.min(clipEndSec - clipStartSec, w.end - clipStartSec),
    }))
    .filter((w) => w.word.length > 0 && w.end > w.start + 0.02);

  if (winWords.length === 0) return false;

  // Group into punchy 3-4 word display chunks (break on punctuation, pause, or length)
  const chunks = [];
  let cur = [];
  for (let i = 0; i < winWords.length; i++) {
    const w = winWords[i];
    const prev = cur[cur.length - 1];
    const curLen = cur.reduce((n, x) => n + x.word.length + 1, 0);
    const pauseGap = prev ? w.start - prev.end : 0;
    const prevEnded = prev && /[.?!,;:]$/.test(prev.word);
    if (cur.length > 0 && (cur.length >= 4 || curLen + w.word.length > 26 || pauseGap > 0.5 || prevEnded)) {
      chunks.push(cur);
      cur = [];
    }
    cur.push(w);
  }
  if (cur.length > 0) chunks.push(cur);

  // Position cleanly inside open editorial canvas (matches reel-frame.ts safe-zone)
  // NEWS_FRAME: headline ends ~y=1225, brand bar y=1526 -> MarginV=440 sits right in open space y=1260..1490
  // FULL_VERTICAL: headline at y=1420..1495 -> MarginV=560 floats cleanly above headline
  // VO_CARD: intro/closing clean open navy bottom -> MarginV=420 floats cleanly above safe zone
  const marginV = frameStyle === "FULL_VERTICAL" ? 560 : frameStyle === "VO_CARD" ? 420 : 440;
  const header = [
    "[Script Info]",
    "ScriptType: v4.00+",
    "PlayResX: 1080",
    "PlayResY: 1920",
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Cap,Inter,54,&H00FFFFFF,&H0015CCFA,&H00081020,&H99000000,-1,0,0,0,100,100,0.5,0,1,5,2,2,80,108,${marginV},1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];

  const events = [];
  for (let c = 0; c < chunks.length; c++) {
    const chunk = chunks[c];
    const nextChunkStart = chunks[c + 1]?.[0]?.start ?? (clipEndSec - clipStartSec);
    for (let k = 0; k < chunk.length; k++) {
      const active = chunk[k];
      const evStart = active.start;
      let evEnd = k < chunk.length - 1 ? chunk[k + 1].start : active.end + 0.18;
      if (k === chunk.length - 1 && nextChunkStart > evStart + 0.1) {
        evEnd = Math.min(evEnd, nextChunkStart);
      }
      if (evEnd <= evStart + 0.04) evEnd = evStart + 0.12;
      evEnd = Math.min(evEnd, clipEndSec - clipStartSec);
      if (evEnd <= evStart) continue;

      const textParts = chunk.map((w, j) => {
        const up = w.word.toUpperCase();
        if (j === k) {
          // Bright yellow (#FACC15 -> BGR &H0015CCFA&) with crisp pop bounce
          return `{\\c&H0015CCFA&\\fscx110\\fscy110\\t(0,85,\\fscx100\\fscy100)}${up}{\\c&H00FFFFFF&\\fscx100\\fscy100}`;
        }
        return up;
      });
      events.push(`Dialogue: 0,${fmtAssTime(evStart)},${fmtAssTime(evEnd)},Cap,,0,0,0,,${textParts.join(" ")}`);
    }
  }

  if (events.length === 0) return false;
  await writeFile(outPath, [...header, ...events, ""].join("\n"), "utf8");
  return true;
}

async function transcribeWindowWords(videoPath, startSec, durationSec, workDir, prefix) {
  const hasAudio = await probeHasAudio(videoPath);
  if (!hasAudio) return [];
  const groqKey = await getGroqKey();
  const omniCfg = await getOmniRouteSttConfig();
  if (!groqKey && !omniCfg) return [];
  const mp3Path = path.join(workDir, `${prefix}.mp3`);
  try {
    await run(
      FFMPEG,
      [
        "-y", "-ss", Math.max(0, startSec).toFixed(2), "-t", Math.min(180, durationSec).toFixed(2),
        "-i", videoPath, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame", "-b:a", "48k",
        mp3Path,
      ],
      { timeoutMs: 60_000 },
    );
    const st = await stat(mp3Path).catch(() => null);
    if (!st || st.size < 1024) return [];
    const res = groqKey
      ? await groqTranscribeFull(mp3Path, groqKey)
      : await omniRouteTranscribeFull(mp3Path, omniCfg);
    if (res.words && res.words.length > 0) {
      // Shift word timestamps to align with clipStartSec
      return res.words.map((w) => ({ word: w.word, start: w.start + startSec, end: w.end + startSec }));
    }
    return segmentsToApproxWords(res.segments).map((w) => ({ word: w.word, start: w.start + startSec, end: w.end + startSec }));
  } catch (e) {
    log(`caption STT skipped (${prefix}):`, e instanceof Error ? e.message.slice(0, 180) : e);
    return [];
  }
}

function escapeAssFilterPath(p) {
  return String(p || "").replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");
}

async function normalizeMontageSegment({ inputPath, kind, durationSec, startOffsetSec = 0, outputPath, frameStyle, muteAudio = false }) {
  // Align top media cleanly with `reel-frame.ts` (y=0..960 full-bleed dissolving into #001530)
  const vf =
    frameStyle === "FULL_VERTICAL"
      ? `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=30,format=yuv420p[v]`
      : `[0:v]scale=${W}:960:force_original_aspect_ratio=increase,crop=${W}:960,boxblur=24:6,eq=brightness=-0.22:saturation=0.95,setsar=1,fps=30[bg];` +
        `[0:v]scale=${W}:960:force_original_aspect_ratio=decrease,setsar=1,fps=30[fg];` +
        `[bg][fg]overlay=(W-w)/2:(960-h)/2,pad=${W}:${H}:0:0:color=#001530,format=yuv420p[v]`;

  const commonTail = [
    "-c:v", "libx264", "-profile:v", "high", "-preset", "veryfast", "-crf", "23",
    "-pix_fmt", "yuv420p", "-r", "30", "-g", "60", "-threads", "2",
    "-c:a", "aac", "-b:a", "128k", "-ar", "44100", "-ac", "2",
    "-movflags", "+faststart",
    outputPath,
  ];

  if (kind === "IMAGE") {
    const dur = Math.max(1.8, Math.min(8, Number(durationSec) || 3.5));
    await run(FFMPEG, [
      "-y",
      "-loop", "1", "-t", dur.toFixed(2), "-i", inputPath,
      "-f", "lavfi", "-t", dur.toFixed(2), "-i", "anullsrc=channel_layout=stereo:sample_rate=44100",
      "-filter_complex", vf,
      "-map", "[v]", "-map", "1:a",
      "-shortest",
      ...commonTail,
    ], { timeoutMs: 3 * 60_000 });
    return dur;
  }

  const hasAudio = muteAudio ? false : await probeHasAudio(inputPath);
  const fullDur = Math.max(0.5, await probeDurationSec(inputPath));
  const targetDur = Math.max(0.5, Math.min(fullDur, Number(durationSec) || fullDur));
  const safeStart = Math.max(0, Math.min(Math.max(0, fullDur - targetDur), Number(startOffsetSec) || 0));
  if (hasAudio) {
    await run(FFMPEG, [
      "-y",
      "-ss", safeStart.toFixed(3),
      "-i", inputPath,
      "-t", targetDur.toFixed(3),
      "-filter_complex", vf,
      "-map", "[v]", "-map", "0:a:0",
      // Auto-level audio: boost quiet clips up, attenuate overly loud clips down (-16 LUFS broadcast target)
      "-af", "loudnorm=I=-16:TP=-1.5:LRA=11,aresample=async=1:first_pts=0",
      ...commonTail,
    ], { timeoutMs: 6 * 60_000 });
  } else {
    await run(FFMPEG, [
      "-y",
      "-ss", safeStart.toFixed(3),
      "-i", inputPath,
      "-f", "lavfi", "-t", targetDur.toFixed(3), "-i", "anullsrc=channel_layout=stereo:sample_rate=44100",
      "-filter_complex", vf,
      "-map", "[v]", "-map", "1:a",
      "-shortest",
      ...commonTail,
    ], { timeoutMs: 6 * 60_000 });
  }
  return targetDur;
}

function encodeClipArgs({
  input,
  startSec,
  durationSec,
  overlayPng,
  output,
  frameStyle,
  alreadyFramed = false,
  assPath = null,
  hasAudio = true,
  muteOriginalAudio = false,
  voiceOverWavPath = null,
  extendPadSec = 0,
}) {
  const args = ["-y", "-ss", startSec.toFixed(3), "-t", durationSec.toFixed(3), "-i", input, "-i", overlayPng];
  const hasVo = Boolean(voiceOverWavPath);
  const needsNullAudio = !hasVo && muteOriginalAudio;
  if (hasVo) {
    args.push("-i", voiceOverWavPath);
  } else if (needsNullAudio) {
    args.push("-f", "lavfi", "-t", (durationSec + extendPadSec).toFixed(3), "-i", "anullsrc=channel_layout=stereo:sample_rate=44100");
  }
  const assChain = assPath ? `,ass='${escapeAssFilterPath(assPath)}'` : "";
  const padChain = extendPadSec > 0.15 ? `,tpad=stop_mode=clone:stop_duration=${extendPadSec.toFixed(3)}` : "";
  const outDur = durationSec + Math.max(0, extendPadSec);

  if (alreadyFramed) {
    args.push(
      "-filter_complex",
      `[0:v][1:v]overlay=0:0:format=auto${padChain}${assChain},format=yuv420p[v]`,
    );
  } else if (frameStyle === "FULL_VERTICAL") {
    args.push(
      "-filter_complex",
      `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=30[bg];[bg][1:v]overlay=0:0:format=auto${padChain}${assChain},format=yuv420p[v]`,
    );
  } else {
    // Editorial Reels style: full-bleed media in top y=0..960 dissolving into #001530 + crisp overlay + moving captions
    args.push(
      "-filter_complex",
      `[0:v]scale=${W}:960:force_original_aspect_ratio=increase,crop=${W}:960,boxblur=24:6,eq=brightness=-0.22:saturation=0.95,setsar=1,fps=30[bg];` +
        `[0:v]scale=${W}:960:force_original_aspect_ratio=decrease,setsar=1,fps=30[fg];` +
        `[bg][fg]overlay=(W-w)/2:(960-h)/2,pad=${W}:${H}:0:0:color=#001530[mid];[mid][1:v]overlay=0:0:format=auto${padChain}${assChain},format=yuv420p[v]`,
    );
  }

  args.push("-map", "[v]");
  if (hasVo) {
    // Uploaded video audio is completely muted; middle VO narrates cleanly at -16 LUFS
    args.push(
      "-map", "2:a:0",
      "-af", `loudnorm=I=-16:TP=-1.5:LRA=11,apad=whole_dur=${outDur.toFixed(3)},aresample=async=1:first_pts=0`,
      "-t", outDur.toFixed(3),
    );
  } else if (needsNullAudio) {
    args.push("-map", "2:a:0", "-shortest");
  } else {
    args.push("-map", "0:a?");
    if (hasAudio && !alreadyFramed) {
      // Auto-normalize single-clip audio so quiet sources become crisp & loud sources never clip
      args.push("-af", "loudnorm=I=-16:TP=-1.5:LRA=11,aresample=async=1:first_pts=0");
    }
  }
  args.push(
    "-c:v", "libx264", "-profile:v", "high", "-preset", "veryfast", "-crf", "23",
    "-pix_fmt", "yuv420p", "-r", "30", "-g", "60", "-threads", "2",
    "-c:a", "aac", "-b:a", "128k", "-ar", "44100", "-ac", "2",
    "-movflags", "+faststart",
    output,
  );
  return args;
}

const MAX_TOTAL_VIDEO_SEC = 60;
const MAIN_CONTENT_BUDGET_SEC = 48; // Leaves ~12s for snappy Intro VO + Closing VO -> ALWAYS <= 60s total!
const MAX_MONTAGE_HIGHLIGHTS = 12;

function pickSpreadItems(items, maxCount) {
  if (items.length <= maxCount) return items;
  if (maxCount <= 1) return [items[0]];
  const out = [];
  const used = new Set();
  for (let i = 0; i < maxCount; i++) {
    const idx = Math.round((i * (items.length - 1)) / (maxCount - 1));
    if (!used.has(idx)) {
      used.add(idx);
      out.push(items[idx]);
    }
  }
  return out;
}

async function processJob(job) {
  const opts = await loadJobOpts(job.id);
  const frameStyle = opts.frameStyle === "FULL_VERTICAL" ? "FULL_VERTICAL" : (job.reframe ? "NEWS_FRAME" : "FULL_VERTICAL");
  const categoryLabel = opts.categoryLabel || "BERITA VIDEO";
  const sourceCredit = opts.sourceCredit || opts.platformLabel || "Sumber Video";
  const engine = job.engine === "DIRECT" ? "DIRECT" : "INHOUSE";
  const wantBurnCaptions = opts.burnCaptions !== undefined ? Boolean(opts.burnCaptions) : Boolean(job.burnCaptions);

  log(`job ${job.id} start [${engine}/${frameStyle}]: ${job.sourceUrl}`);
  const workDir = path.join(os.tmpdir(), "kartawarta-yt", job.id);
  await mkdir(workDir, { recursive: true });
  await mkdir(UPLOAD_DIR, { recursive: true });
  const sourcePath = path.join(workDir, "source.mp4");
  const audioPath = path.join(workDir, "audio.wav");
  const resultContentIds = [];

  const localFileRel =
    typeof opts.localFilePath === "string" && opts.localFilePath.trim()
      ? opts.localFilePath.trim()
      : null;
  const multiItems =
    Array.isArray(opts.multiItems) && opts.multiItems.length > 0
      ? opts.multiItems
      : null;
  const photoDurationSec = Math.max(2, Math.min(10, Number(opts.photoDurationSec) || 4));
  let isMontageFramed = false;

  try {
    // 1) ACQUIRE SOURCE — multi photo/video montage (smart highlights ≤48s!) OR local MP4 OR yt-dlp URL
    if (multiItems) {
      await setStage(job.id, "CUTTING", 25);
      const mediaRoot = path.resolve(process.cwd(), "public", "uploads", "tiktok-media");
      // Pick up to 12 evenly spread key items when many files are uploaded so total stays punchy ≤ 60s
      const chosenItems = pickSpreadItems(multiItems, MAX_MONTAGE_HIGHLIGHTS);
      const resolvedItems = [];
      for (const item of chosenItems) {
        const rel = String(item?.url || "").trim();
        const kind = item?.kind === "IMAGE" ? "IMAGE" : "VIDEO";
        const resolved = path.resolve(process.cwd(), "public", rel.replace(/^\/+/, ""));
        if (!resolved.startsWith(mediaRoot + path.sep)) {
          throw new Error("Path file montage tidak diizinkan.");
        }
        await stat(resolved);
        const origDur = kind === "IMAGE" ? photoDurationSec : await probeDurationSec(resolved);
        resolvedItems.push({ resolved, kind, origDur });
      }

      // Compute smart per-item highlight budget so total main montage fits inside MAIN_CONTENT_BUDGET_SEC (48s)
      const totalOrigDur = resolvedItems.reduce((sum, x) => sum + Math.max(0.5, x.origDur), 0);
      const needTrim = totalOrigDur > MAIN_CONTENT_BUDGET_SEC;
      const evenSlice = Math.max(2.2, MAIN_CONTENT_BUDGET_SEC / Math.max(1, resolvedItems.length));

      const segPaths = [];
      for (let i = 0; i < resolvedItems.length; i++) {
        const it = resolvedItems[i];
        const segDur = needTrim
          ? it.kind === "IMAGE"
            ? Math.min(evenSlice, 4.0)
            : Math.min(it.origDur, evenSlice)
          : it.origDur;
        // Take the active middle portion of long videos rather than slow dead air at 0:00
        const startOffsetSec =
          it.kind === "VIDEO" && it.origDur > segDur + 1.5
            ? Math.min(Math.max(0, it.origDur - segDur), it.origDur * 0.2)
            : 0;
        const segPath = path.join(workDir, `seg-${String(i).padStart(2, "0")}.mp4`);
        await normalizeMontageSegment({
          inputPath: it.resolved,
          kind: it.kind,
          durationSec: segDur,
          startOffsetSec,
          outputPath: segPath,
          frameStyle,
          muteAudio: !wantBurnCaptions,
        });
        segPaths.push(segPath);
        await setStage(job.id, "CUTTING", Math.min(68, 25 + Math.round(((i + 1) / resolvedItems.length) * 40)));
      }
      if (segPaths.length === 1) {
        await copyFile(segPaths[0], sourcePath);
      } else {
        const listPath = path.join(workDir, "concat.txt");
        await writeFile(
          listPath,
          segPaths.map((sp) => `file '${sp.replace(/'/g, "'\\''")}'`).join("\n"),
          "utf8",
        );
        await run(FFMPEG, [
          "-y", "-f", "concat", "-safe", "0", "-i", listPath, "-c", "copy", sourcePath,
        ], { timeoutMs: 5 * 60_000 });
      }
      isMontageFramed = true;
      log(`job ${job.id}: assembled highlight montage (${segPaths.length}/${multiItems.length} media, budget ${MAIN_CONTENT_BUDGET_SEC}s)`);
    } else if (localFileRel) {
      await setStage(job.id, "DOWNLOADING", 15);
      const mediaRoot = path.resolve(process.cwd(), "public", "uploads", "tiktok-media");
      const resolved = path.resolve(process.cwd(), "public", localFileRel.replace(/^\/+/, ""));
      if (!resolved.startsWith(mediaRoot + path.sep)) {
        throw new Error("Path file upload tidak diizinkan.");
      }
      await stat(resolved);
      await copyFile(resolved, sourcePath);
      log(`job ${job.id}: using local uploaded file (${localFileRel})`);
    } else {
      await setStage(job.id, "DOWNLOADING", 12);
      const ytArgs = [
        "-f", "best[height<=1080][ext=mp4]/bestvideo[height<=1080][ext=mp4]+bestaudio/best[height<=1080]/best",
        "--no-playlist",
        "--merge-output-format", "mp4",
        "--max-filesize", "350M",
      ];
      if (process.env.YTDLP_COOKIES) ytArgs.push("--cookies", process.env.YTDLP_COOKIES);
      ytArgs.push("-o", sourcePath, "--", job.sourceUrl);
      await run(YTDLP, ytArgs, { timeoutMs: 10 * 60_000 });
      await stat(sourcePath);
    }

    const totalDurSec = await probeDurationSec(sourcePath);
    let baseTitle = (job.videoTitle || "").trim();
    if (!baseTitle) {
      if (localFileRel || multiItems) {
        baseTitle = `Berita Video — ${sourceCredit}`;
      } else {
        baseTitle = (await fetchVideoTitle(job.sourceUrl)) || `Klip ${sourceCredit}`;
      }
    }

    // 2) DETERMINE WINDOWS (MONTAGE / DIRECT trim / auto-split ~48s OR INHOUSE AI Auto-Clip)
    let windows = [];
    let transcriptSource = "direct";
    let captionWords = [];
    if (isMontageFramed) {
      const montageDur = Math.max(2, Math.min(MAIN_CONTENT_BUDGET_SEC, totalDurSec));
      windows = [
        {
          startMs: 0,
          durationMs: Math.round(montageDur * 1000),
          hookCaption: baseTitle,
          summary: "",
          reason: `Highlight Montage (${Math.min(multiItems.length, MAX_MONTAGE_HIGHLIGHTS)}/${multiItems.length} media, ≤60s)`,
          score: null,
        },
      ];
      transcriptSource = "montage";
      await setStage(job.id, "CUTTING", 75);
    } else if (engine === "DIRECT") {
      const chunkLen = Math.max(5, Math.min(MAIN_CONTENT_BUDGET_SEC, Number(job.targetLengthSec) || MAIN_CONTENT_BUDGET_SEC));
      if (opts.autoSplit) {
        const maxClips = Math.max(1, Math.min(20, Number(job.requestedClips) || 10));
        let cursor = 0;
        let part = 1;
        while (cursor < totalDurSec && windows.length < maxClips) {
          const remaining = totalDurSec - cursor;
          if (remaining < 3 && windows.length > 0) break;
          const dur = Math.min(chunkLen, remaining);
          windows.push({
            startMs: Math.round(cursor * 1000),
            durationMs: Math.round(dur * 1000),
            hookCaption: totalDurSec > chunkLen + 3 ? `${baseTitle} (Bagian ${part})` : baseTitle,
            summary: "",
            reason: "Auto-split ~" + chunkLen + "s",
            score: null,
          });
          cursor += chunkLen;
          part += 1;
        }
        transcriptSource = "autosplit";
      } else {
        const startSec = Math.max(0, Math.min(Math.max(0, totalDurSec - 1), Number(opts.startSec) || 0));
        const requestedEnd = opts.endSec !== null && opts.endSec !== undefined ? Number(opts.endSec) : null;
        const endSec = requestedEnd && requestedEnd > startSec
          ? Math.min(totalDurSec, requestedEnd)
          : Math.min(totalDurSec, startSec + chunkLen);
        const durationSec = Math.max(2, Math.min(90, endSec - startSec));
        windows = [
          {
            startMs: Math.round(startSec * 1000),
            durationMs: Math.round(durationSec * 1000),
            hookCaption: baseTitle,
            summary: "",
            reason: "",
            score: null,
          },
        ];
      }
      await setStage(job.id, "CUTTING", 55);
    } else {
      await setStage(job.id, "TRANSCRIBING", 35);
      // Try FREE subtitles only for URL sources (skip for local uploaded MP4)
      const subtitleSegments = localFileRel
        ? []
        : await extractSubtitlesAsSegments(job.sourceUrl, workDir);
      let deepgramJson = null;
      let sttSegments = null;

      if (subtitleSegments.length >= 3) {
        transcriptSource = "subtitles";
        sttSegments = subtitleSegments;
        captionWords = segmentsToApproxWords(subtitleSegments);
        log(`job ${job.id}: extracted ${subtitleSegments.length} subtitle segments (FREE)`);
      } else {
        const dgKey = await getDeepgramKey();
        const groqKey = await getGroqKey();
        const omniCfg = await getOmniRouteSttConfig();
        if (!dgKey && !groqKey && !omniCfg) {
          throw new Error(
            "AI Auto-Clip butuh DEEPGRAM_API_KEY, GROQ_API_KEY, atau OmniRoute aktif. Untuk langsung jalan tanpa API key, pilih mode 'Auto-Bagi ~60 Detik'.",
          );
        }
        if (dgKey) {
          // Deepgram uses mono 16kHz WAV
          await run(FFMPEG, ["-y", "-i", sourcePath, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", audioPath]);
          transcriptSource = "deepgram";
          deepgramJson = await deepgramTranscribe(audioPath, dgKey);
          captionWords = extractDeepgramWords(deepgramJson);
          log(`job ${job.id}: transcribed with Deepgram Nova-2`);
        } else {
          // Whisper endpoints (Groq / OmniRoute) cap uploads ~25MB — compact 48kbps mono MP3 fits ~1h easily!
          const mp3Path = path.join(workDir, "audio.mp3");
          await run(FFMPEG, ["-y", "-i", sourcePath, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame", "-b:a", "48k", mp3Path]);
          if (groqKey) {
            transcriptSource = "groq-whisper";
            const res = await groqTranscribeFull(mp3Path, groqKey);
            sttSegments = res.segments;
            captionWords = res.words.length ? res.words : segmentsToApproxWords(res.segments);
            log(`job ${job.id}: transcribed ${sttSegments.length} segments / ${captionWords.length} words with Groq Whisper`);
          } else {
            transcriptSource = "omniroute-whisper";
            const res = await omniRouteTranscribeFull(mp3Path, omniCfg);
            sttSegments = res.segments;
            captionWords = res.words.length ? res.words : segmentsToApproxWords(res.segments);
            log(`job ${job.id}: transcribed ${sttSegments.length} segments / ${captionWords.length} words with OmniRoute (Groq Whisper)`);
          }
        }
      }

      await setStage(job.id, "SELECTING", 60);
      const clips = await selectClips(
        sttSegments ? { segments: sttSegments } : { deepgramJson },
        job,
      );
      if (!clips.length) {
        throw new Error("AI tidak menemukan potongan yang cukup nyambung & layak berita dari video ini.");
      }
      windows = clips;
      await setStage(job.id, "CUTTING", 72);
    }

    // 3) CUT + FRAME each clip + MANDATORY Intro VO & Closing VO cards
    const voVoice = opts.voVoice || "kore";
    const cut = [];
    for (let i = 0; i < windows.length; i++) {
      const c = windows[i];
      // Slight natural breath padding so first/last syllables aren't clipped
      const rawStartSec = Math.max(0, (c.startMs || 0) / 1000 - (engine === "INHOUSE" ? 0.2 : 0));
      const maxWindowDur = MAIN_CONTENT_BUDGET_SEC;
      const rawEndSec = Math.min(
        totalDurSec,
        (c.startMs || 0) / 1000 + Math.max(2, Math.min(maxWindowDur, (c.durationMs || 30000) / 1000)) + (engine === "INHOUSE" ? 0.35 : 0),
      );
      const startSec = rawStartSec;
      const durationSec = Math.max(2, Math.min(maxWindowDur, rawEndSec - rawStartSec));
      const headline = (c.hookCaption || baseTitle).slice(0, 140);
      const slugId = `${Date.now()}-${randomBytes(5).toString("hex")}`;
      const mp4Name = `clip-${slugId}.mp4`;
      const jpgName = `clip-${slugId}.jpg`;
      const mainPath = path.join(workDir, `main-${i}.mp4`);
      const outPath = path.join(UPLOAD_DIR, mp4Name);
      const thumbPath = path.join(UPLOAD_DIR, jpgName);
      const ovPngPath = path.join(workDir, `ov-${i}.png`);
      const backdropPath = path.join(workDir, `backdrop-${i}.jpg`);
      const closingSnapPath = path.join(workDir, `backdrop-end-${i}.jpg`);

      await buildClipOverlayPng(ovPngPath, {
        headline,
        category: categoryLabel,
        sourceCredit,
        frameStyle,
      });

      // Prefer an uploaded PHOTO as thumbnail/backdrop on Intro & Closing cards!
      let preferredPhotoPath = null;
      if (multiItems) {
        const mediaRoot = path.resolve(process.cwd(), "public", "uploads", "tiktok-media");
        const firstImg = multiItems.find((m) => m && m.kind === "IMAGE" && typeof m.url === "string");
        if (firstImg) {
          const candidate = path.resolve(process.cwd(), "public", firstImg.url.trim().replace(/^\/+/, ""));
          if (candidate.startsWith(mediaRoot + path.sep)) {
            const exists = await stat(candidate).then((s) => s.isFile() && s.size > 0).catch(() => false);
            if (exists) preferredPhotoPath = candidate;
          }
        }
      }

      // Extract clean video screenshot(s) for backdrop / thumbnail (crop top 1080x960 if already Reels-framed montage)
      const snapVf = isMontageFramed && frameStyle !== "FULL_VERTICAL" ? ["-vf", "crop=1080:960:0:0"] : [];
      const introSnapTs = startSec + Math.min(1.5, Math.max(0.2, durationSec * 0.25));
      await run(
        FFMPEG,
        ["-y", "-ss", introSnapTs.toFixed(2), "-i", sourcePath, "-frames:v", "1", ...snapVf, "-q:v", "3", backdropPath],
        { timeoutMs: 25_000 },
      ).catch(() => {});
      const hasIntroSnap = await stat(backdropPath).then((s) => s.size > 0).catch(() => false);

      let hasClosingSnap = false;
      if (!preferredPhotoPath && durationSec > 4) {
        const closingSnapTs = startSec + Math.max(0.5, durationSec * 0.78);
        await run(
          FFMPEG,
          ["-y", "-ss", closingSnapTs.toFixed(2), "-i", sourcePath, "-frames:v", "1", ...snapVf, "-q:v", "3", closingSnapPath],
          { timeoutMs: 25_000 },
        ).catch(() => {});
        hasClosingSnap = await stat(closingSnapPath).then((s) => s.size > 0).catch(() => false);
      }

      const introThumbPath = preferredPhotoPath || (hasIntroSnap ? backdropPath : null);
      const closingThumbPath = preferredPhotoPath || (hasClosingSnap ? closingSnapPath : introThumbPath);
      const thumbIsPhoto = Boolean(preferredPhotoPath);

      // Build middle content audio & captions based on mode:
      //  - wantBurnCaptions === true  -> Keep uploaded video's speech (loudnorm) + Whisper captions from uploaded video
      //  - wantBurnCaptions === false -> Automatically MUTE uploaded video + add middle VO + moving text from catatan/konteks!
      let assPath = null;
      let mainVoWavPath = null;
      let mainScriptUsed = null;
      let extendPadSec = 0;

      if (wantBurnCaptions) {
        let clipWords = captionWords;
        if (!clipWords.length) {
          clipWords = await transcribeWindowWords(sourcePath, startSec, durationSec, workDir, `cap-${i}`);
        }
        if (clipWords.length > 0) {
          const candidateAss = path.join(workDir, `subs-${i}.ass`);
          const wrote = await buildAnimatedAssSubtitles({
            words: clipWords,
            clipStartSec: startSec,
            clipEndSec: startSec + durationSec,
            outPath: candidateAss,
            frameStyle,
          });
          if (wrote) {
            assPath = candidateAss;
            log(`job ${job.id}: burning Whisper captions from uploaded video on clip ${i + 1} (${clipWords.length} words)`);
          }
        }
      } else {
        mainScriptUsed =
          (typeof opts.mainScript === "string" && opts.mainScript.trim()) ||
          buildAutoMainScript({
            headline,
            contentNotes: opts.contentNotes,
            customCaption: opts.customCaption,
          });
        const candidateMainWav = path.join(workDir, `vo-main-${i}.wav`);
        const mainVo = await synthesizeVoiceOverWav(mainScriptUsed, candidateMainWav, voVoice);
        mainVoWavPath = candidateMainWav;
        const desiredMainDur = Math.min(MAIN_CONTENT_BUDGET_SEC, mainVo.durationSec + 0.5);
        if (desiredMainDur > durationSec + 0.15) {
          extendPadSec = Math.min(MAIN_CONTENT_BUDGET_SEC - durationSec, desiredMainDur - durationSec);
        }
        const totalMainVisualDur = durationSec + Math.max(0, extendPadSec);
        const mainWords = segmentsToApproxWords([
          { start: 0.12, end: Math.max(0.8, Math.min(totalMainVisualDur - 0.1, mainVo.durationSec)), text: mainScriptUsed },
        ]);
        const candidateAss = path.join(workDir, `subs-main-${i}.ass`);
        const wrote = await buildAnimatedAssSubtitles({
          words: mainWords,
          clipStartSec: 0,
          clipEndSec: totalMainVisualDur,
          outPath: candidateAss,
          frameStyle,
        });
        if (wrote) {
          assPath = candidateAss;
          log(`job ${job.id}: narrated middle VO (${mainVo.durationSec.toFixed(1)}s) + text overlay on clip ${i + 1} (uploaded video MUTED)`);
        }
      }

      const mainHasAudio = wantBurnCaptions ? await probeHasAudio(sourcePath) : false;
      await run(
        FFMPEG,
        encodeClipArgs({
          input: sourcePath,
          startSec,
          durationSec,
          overlayPng: ovPngPath,
          output: mainPath,
          frameStyle,
          alreadyFramed: isMontageFramed,
          assPath,
          hasAudio: mainHasAudio,
          muteOriginalAudio: !wantBurnCaptions,
          voiceOverWavPath: mainVoWavPath,
          extendPadSec,
        }),
        { timeoutMs: 10 * 60_000 },
      );

      // MANDATORY Template: Clickbait Intro VO (4-6s) -> Main Content -> Short Closing VO (3-5s), HARD TOTAL <= 60s
      const introScript =
        (typeof opts.introScript === "string" && opts.introScript.trim()) ||
        buildAutoIntroScript({ headline });
      const closingScript =
        (typeof opts.closingScript === "string" && opts.closingScript.trim()) ||
        buildAutoClosingScript();
      const introMp4 = path.join(workDir, `intro-${i}.mp4`);
      const closingMp4 = path.join(workDir, `closing-${i}.mp4`);

      const [introRes, closingRes] = await Promise.all([
        renderVoSlideSegment({
          variant: "intro",
          script: introScript,
          voice: voVoice,
          headline,
          category: categoryLabel,
          sourceCredit,
          backdropJpgPath: introThumbPath,
          thumbSourcePath: introThumbPath,
          thumbIsPhoto,
          burnCaptions: wantBurnCaptions,
          workDir,
          outputPath: introMp4,
        }),
        renderVoSlideSegment({
          variant: "closing",
          script: closingScript,
          voice: voVoice,
          headline,
          category: categoryLabel,
          sourceCredit,
          backdropJpgPath: closingThumbPath,
          thumbSourcePath: closingThumbPath,
          thumbIsPhoto,
          burnCaptions: wantBurnCaptions,
          workDir,
          outputPath: closingMp4,
        }),
      ]);

      // Enforce hard MAX 60.0s total duration (trim main cleanly if intro + main + closing > 60s)
      const mainActualDur = await probeDurationSec(mainPath);
      const allowedMainDur = Math.max(8, MAX_TOTAL_VIDEO_SEC - introRes.durationSec - closingRes.durationSec - 1.0);
      let finalMainPath = mainPath;
      if (mainActualDur > allowedMainDur + 0.15) {
        finalMainPath = path.join(workDir, `main-capped-${i}.mp4`);
        await run(
          FFMPEG,
          [
            "-y", "-i", mainPath, "-t", allowedMainDur.toFixed(3),
            "-c:v", "libx264", "-profile:v", "high", "-preset", "veryfast", "-crf", "23",
            "-pix_fmt", "yuv420p", "-r", "30", "-g", "60", "-threads", "2",
            "-c:a", "aac", "-b:a", "128k", "-ar", "44100", "-ac", "2",
            "-movflags", "+faststart", finalMainPath,
          ],
          { timeoutMs: 3 * 60_000 },
        );
        log(`job ${job.id}: capped main segment ${mainActualDur.toFixed(1)}s -> ${allowedMainDur.toFixed(1)}s to keep total <= 60s`);
      }

      const finalConcatList = path.join(workDir, `final-concat-${i}.txt`);
      await writeFile(
        finalConcatList,
        [introMp4, finalMainPath, closingMp4].map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join("\n"),
        "utf8",
      );

      // Resolve optional backsong (BGM) safely inside public/uploads/tiktok-bgm/
      let bgmDiskPath = null;
      const rawBgmUrl = typeof opts.bgmUrl === "string" ? opts.bgmUrl.trim() : "";
      if (rawBgmUrl && !rawBgmUrl.includes("..") && /^\/uploads\/tiktok-bgm\/[a-zA-Z0-9._-]+\.(mp3|mpeg|m4a|xm4a|mp4|aac|wav|xwav)$/i.test(rawBgmUrl)) {
        const bgmRoot = path.resolve(process.cwd(), "public", "uploads", "tiktok-bgm");
        const candidate = path.resolve(process.cwd(), "public", rawBgmUrl.replace(/^\/+/, ""));
        if (candidate.startsWith(bgmRoot + path.sep)) {
          const ok = await stat(candidate).then((s) => s.isFile() && s.size > 0).catch(() => false);
          if (ok) bgmDiskPath = candidate;
        }
      }

      const concatOutPath = bgmDiskPath ? path.join(workDir, `concat-nobgm-${i}.mp4`) : outPath;
      await run(
        FFMPEG,
        ["-y", "-f", "concat", "-safe", "0", "-i", finalConcatList, "-c", "copy", "-movflags", "+faststart", concatOutPath],
        { timeoutMs: 5 * 60_000 },
      );

      if (bgmDiskPath) {
        const preDur = Math.max(2, await probeDurationSec(concatOutPath));
        const bgmVol = Math.max(0.05, Math.min(0.8, Number(opts.bgmVolume) || 0.22));
        const fadeOutStart = Math.max(0.5, preDur - 1.5);
        await run(
          FFMPEG,
          [
            "-y",
            "-i", concatOutPath,
            "-stream_loop", "-1", "-i", bgmDiskPath,
            "-filter_complex",
            `[0:a]aresample=async=1:first_pts=0[main];` +
              `[1:a]aresample=44100,aformat=channel_layouts=stereo,volume=${bgmVol.toFixed(3)},afade=t=in:st=0:d=0.8,afade=t=out:st=${fadeOutStart.toFixed(2)}:d=1.5[bgm];` +
              `[main][bgm]amix=inputs=2:duration=first:dropout_transition=2:normalize=0,alimiter=limit=0.95[aout]`,
            "-map", "0:v:0",
            "-map", "[aout]",
            "-c:v", "copy",
            "-c:a", "aac", "-b:a", "128k", "-ar", "44100", "-ac", "2",
            "-movflags", "+faststart",
            outPath,
          ],
          { timeoutMs: 3 * 60_000 },
        );
        log(`job ${job.id}: mixed backsong (vol=${Math.round(bgmVol * 100)}%) onto clip ${i + 1}`);
      }

      const finalDurSec = await probeDurationSec(outPath);
      const st = await stat(outPath).catch(() => null);
      if (!st || st.size === 0) continue;

      // Extract cover frame from the branded Intro opening card
      await run(
        FFMPEG,
        ["-y", "-ss", Math.min(1, introRes.durationSec / 2).toFixed(2), "-i", outPath, "-frames:v", "1", thumbPath],
        { timeoutMs: 30_000 },
      ).catch(() => {});

      cut.push({
        url: `/uploads/tiktok-videos/${mp4Name}`,
        thumbUrl: `/uploads/tiktok-videos/${jpgName}`,
        filename: mp4Name,
        durationMs: Math.round(finalDurSec * 1000),
        durationSec: Math.round(finalDurSec),
        size: st.size,
        headline,
        introScript,
        mainScript: mainScriptUsed,
        closingScript,
        voVoice,
        voProvider: introRes.provider,
        introDurSec: Math.round(introRes.durationSec * 10) / 10,
        closingDurSec: Math.round(closingRes.durationSec * 10) / 10,
        summary: c.summary || "",
        reason: c.reason || "",
        score: c.score ?? null,
      });
    }

    if (!cut.length) throw new Error("Semua potongan gagal di-encode oleh FFmpeg.");

    // 4) CREATE READY TiktokContents (with outputUrl so preview & publish work immediately!)
    await setStage(job.id, "CREATING_CONTENTS", 92);
    for (let i = 0; i < cut.length; i++) {
      const c = cut[i];
      const titleSuffix = cut.length > 1 ? ` — Klip ${i + 1}` : "";
      const customCaption =
        typeof opts.customCaption === "string" && opts.customCaption.trim()
          ? opts.customCaption.trim().slice(0, 2200)
          : "";
      const caption =
        customCaption ||
        [
          c.headline,
          c.summary || "",
          `Sumber: ${sourceCredit}\nSelengkapnya di kartawarta.com`,
        ]
          .filter(Boolean)
          .join("\n\n");
      const rawTags =
        typeof opts.customHashtags === "string" && opts.customHashtags.trim()
          ? opts.customHashtags
          : "kartawarta,beritaterkini,infobandung,fyp";
      const normalizedHashtags =
        Array.from(
          new Set(
            rawTags
              .split(/[,\s]+/)
              .map((t) => t.replace(/^#+/, "").replace(/[^a-zA-Z0-9_]/g, "").toLowerCase().trim())
              .filter((t) => t.length >= 2 && t.length <= 40),
          ),
        ).join(",") || "kartawarta,beritaterkini,infobandung,fyp";
      const content = await prisma.tiktokContent.create({
        data: {
          title: `${baseTitle.slice(0, 120)}${titleSuffix}`,
          caption,
          hashtags: normalizedHashtags,
          aspectRatio: "PORTRAIT_9_16",
          outputUrl: c.url,
          thumbnailUrl: c.thumbUrl,
          bgmUrl: typeof opts.bgmUrl === "string" && opts.bgmUrl.trim() ? opts.bgmUrl.trim() : null,
          duration: c.durationSec,
          status: "READY",
          accountId: job.accountId || null,
          sourceVideoUrl: job.sourceUrl,
          sourceClipJobId: job.id,
          overlayJson: {
            hook: c.headline,
            category: categoryLabel,
            sourceCredit,
            transcriptSource,
            hasIntroOutroVo: true,
            hasBurnedCaptions: wantBurnCaptions,
            hasBgm: Boolean(opts.bgmUrl),
            bgmVolume: opts.bgmUrl ? Number(opts.bgmVolume) || 0.22 : undefined,
            introScript: c.introScript,
            mainScript: c.mainScript || undefined,
            closingScript: c.closingScript,
            uploadedAudioMuted: !wantBurnCaptions,
            voVoice: c.voVoice,
            voProvider: c.voProvider,
            introDurSec: c.introDurSec,
            closingDurSec: c.closingDurSec,
            aiSummary: c.summary || undefined,
            aiReason: c.reason || undefined,
            aiScore: c.score,
          },
          createdById: job.requestedById,
          createdByName: job.requestedByName || "video-clipper",
          slots: {
            create: {
              order: 0,
              kind: "VIDEO",
              url: c.url,
              filename: c.filename,
              mimeType: "video/mp4",
              durationMs: Math.min(30000, Math.max(500, c.durationMs)),
              trimStartMs: 0,
              trimEndMs: null,
              caption: c.headline,
              size: c.size,
            },
          },
        },
        select: { id: true },
      });
      resultContentIds.push(content.id);
    }

    await prisma.youtubeClipJob.update({
      where: { id: job.id },
      data: {
        status: "SUCCEEDED",
        stage: "CREATING_CONTENTS",
        progress: 100,
        videoTitle: baseTitle.slice(0, 280),
        resultContentIds,
        clipCount: resultContentIds.length,
        finishedAt: new Date(),
        errorMessage: null,
      },
    });
    log(`job ${job.id} done: ${resultContentIds.length} READY contents`);
  } catch (e) {
    const rawMsg = e instanceof Error ? e.message : String(e);
    const friendly =
      /Sign in to confirm|bot|cookies/i.test(rawMsg)
        ? `${rawMsg.slice(0, 300)} — Tips: YouTube terkadang memblokir IP VPS; set YTDLP_COOKIES atau gunakan link TikTok/IG/X/MP4 langsung.`
        : rawMsg;
    log(`job ${job.id} FAILED: ${friendly}`);
    await prisma.youtubeClipJob
      .update({
        where: { id: job.id },
        data: {
          status: "FAILED",
          errorMessage: friendly.slice(0, 1000),
          resultContentIds,
          clipCount: resultContentIds.length,
          finishedAt: new Date(),
        },
      })
      .catch(() => {});
  } finally {
    await prisma.systemSetting.deleteMany({ where: { key: `yt_clip_opts_${job.id}` } }).catch(() => {});
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function tick() {
  try {
    await reclaimStale();
    const job = await claimNext();
    if (job) await processJob(job);
  } catch (e) {
    log("tick error:", e instanceof Error ? e.message : String(e));
  }
}

let running = false;
async function loop() {
  if (running) return;
  running = true;
  try {
    await tick();
  } finally {
    running = false;
  }
}

log(`worker ${WORKER_ID} started; polling every ${POLL_INTERVAL_MS}ms; app=${APP_URL}`);
setInterval(loop, POLL_INTERVAL_MS);

async function shutdown() {
  log("shutting down");
  await prisma.$disconnect().catch(() => {});
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
