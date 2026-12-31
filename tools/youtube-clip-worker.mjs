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

async function whisperTranscribeSegments(audioFilePath, { endpointUrl, apiKey, model, filename = "audio.mp3", mimeType = "audio/mpeg", label = "Whisper" }) {
  const bytes = await readFile(audioFilePath);
  const form = new FormData();
  form.append("file", new Blob([bytes], { type: mimeType }), filename);
  form.append("model", model);
  form.append("language", "id");
  form.append("response_format", "verbose_json");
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
    if (mapped.length === 0 && typeof data?.text === "string" && data.text.trim()) {
      return [{ idx: 0, start: 0, end: 60, text: data.text.trim() }];
    }
    return mapped;
  } finally {
    clearTimeout(t);
  }
}

async function groqTranscribeSegments(audioFilePath, key) {
  return whisperTranscribeSegments(audioFilePath, {
    endpointUrl: "https://api.groq.com/openai/v1/audio/transcriptions",
    apiKey: key,
    model: "whisper-large-v3-turbo",
    label: "Groq Whisper",
  });
}

async function omniRouteTranscribeSegments(audioFilePath, cfg) {
  const endpointUrl = `${cfg.baseUrl}/audio/transcriptions`;
  const models = ["groq/whisper-large-v3-turbo", "groq/whisper-large-v3"];
  let lastErr = null;
  for (const model of models) {
    try {
      return await whisperTranscribeSegments(audioFilePath, {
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

/** Build crisp Kartawarta 9:16 transparent PNG overlay for NEWS_FRAME or FULL_VERTICAL. */
async function buildClipOverlayPng(outPath, { headline, category, sourceCredit, frameStyle }) {
  const cat = (category || "BERITA VIDEO").toUpperCase().slice(0, 24);
  const badgeW = Math.max(150, cat.length * 15 + 56);
  const credit = (sourceCredit || "Sumber Video").slice(0, 44);
  const creditW = Math.max(210, Math.min(CONTENT_W, credit.length * 13 + 120));

  let svg;
  if (frameStyle === "FULL_VERTICAL") {
    svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="topScrim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#001530" stop-opacity="0.72" />
      <stop offset="100%" stop-color="#001530" stop-opacity="0" />
    </linearGradient>
    <linearGradient id="botScrim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#001530" stop-opacity="0" />
      <stop offset="100%" stop-color="#001530" stop-opacity="0.82" />
    </linearGradient>
  </defs>
  <rect x="0" y="0" width="${W}" height="280" fill="url(#topScrim)" />
  <rect x="0" y="1400" width="${W}" height="520" fill="url(#botScrim)" />

  <rect x="${PAD_X}" y="96" rx="8" ry="8" width="276" height="48" fill="#001530" fill-opacity="0.78" />
  <rect x="${PAD_X + 14}" y="108" width="6" height="24" fill="#e11d48" />
  <text x="${PAD_X + 32}" y="129" font-family="'Newsreader','Georgia',serif" font-size="25" font-weight="800" fill="#ffffff" letter-spacing="1.5">KARTAWARTA</text>

  <rect x="${PAD_X}" y="1502" rx="18" ry="18" width="${creditW}" height="38" fill="#000a1a" fill-opacity="0.75" />
  <text x="${PAD_X + 18}" y="1528" font-family="'Work Sans','Helvetica',sans-serif" font-size="19" font-weight="600" fill="#e2e8f0">Sumber: ${escapeXml(credit)}</text>

  <rect x="${PAD_X}" y="1560" width="6" height="32" fill="#e11d48" />
  <text x="${PAD_X + 18}" y="1586" font-family="'Work Sans','Helvetica',sans-serif" font-size="22" font-weight="700" fill="#f8fafc">kartawarta.com</text>
</svg>`;
  } else {
    const headlineLines = wrapText(headline || "Cuplikan Berita Terkini", 30, 3);
    const headlineTspans = headlineLines
      .map((line, i) => `<tspan x="${PAD_X}" dy="${i === 0 ? 0 : 54}">${escapeXml(line)}</tspan>`)
      .join("");
    const headlineY = headlineLines.length <= 2 ? 320 : 280;

    svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <!-- Top brand pill -->
  <rect x="${PAD_X}" y="96" rx="8" ry="8" width="278" height="48" fill="#001530" fill-opacity="0.82" />
  <rect x="${PAD_X + 14}" y="108" width="6" height="24" fill="#e11d48" />
  <text x="${PAD_X + 32}" y="129" font-family="'Newsreader','Georgia',serif" font-size="25" font-weight="800" fill="#ffffff" letter-spacing="1.5">KARTAWARTA</text>

  <!-- Category kicker -->
  <rect x="${PAD_X}" y="${headlineY - 76}" rx="7" ry="7" width="${badgeW}" height="42" fill="#b7102a" />
  <circle cx="${PAD_X + 20}" cy="${headlineY - 55}" r="5" fill="#ffffff" />
  <text x="${PAD_X + 36}" y="${headlineY - 47}" font-family="'Work Sans','Helvetica',sans-serif" font-size="19" font-weight="700" fill="#ffffff" letter-spacing="1.8">${escapeXml(cat)}</text>

  <!-- Bold news headline above the video window -->
  <text font-family="'Newsreader','Georgia',serif" font-size="45" font-weight="800" fill="#ffffff" letter-spacing="-0.4">
    <tspan x="${PAD_X}" y="${headlineY}">${headlineTspans}</tspan>
  </text>

  <!-- Subtle frame borders around center 16:9 video window (y=520..1240 max) -->
  <rect x="0" y="516" width="${W}" height="4" fill="#e11d48" />
  <rect x="0" y="1128" width="${W}" height="4" fill="#e11d48" fill-opacity="0.85" />

  <!-- Source credit pill & safe-zone footer (well above TikTok caption UI) -->
  <rect x="${PAD_X}" y="1174" rx="18" ry="18" width="${creditW}" height="42" fill="#001530" fill-opacity="0.85" />
  <text x="${PAD_X + 20}" y="1202" font-family="'Work Sans','Helvetica',sans-serif" font-size="20" font-weight="600" fill="#facc15">Sumber: ${escapeXml(credit)}</text>

  <text x="${PAD_X}" y="1272" font-family="'Work Sans','Helvetica',sans-serif" font-size="23" font-weight="500" fill="#cbd5e1">Selengkapnya &amp; berita terbaru lainnya</text>
  <rect x="${PAD_X}" y="1302" width="100" height="5" rx="2.5" fill="#e11d48" />

  <rect x="0" y="1556" width="${W}" height="74" fill="#000a1a" fill-opacity="0.72" />
  <rect x="${PAD_X}" y="1576" width="6" height="34" fill="#e11d48" />
  <text x="${PAD_X + 20}" y="1602" font-family="'Newsreader','Georgia',serif" font-size="30" font-weight="800" fill="#ffffff" letter-spacing="1.2">KARTAWARTA</text>
  <text x="${PAD_X + CONTENT_W}" y="1601" text-anchor="end" font-family="'Work Sans','Helvetica',sans-serif" font-size="20" font-weight="500" fill="#cbd5e1">kartawarta.com</text>
</svg>`;
  }

  await sharp(Buffer.from(svg)).png().toFile(outPath);
}

async function probeHasAudio(filePath) {
  try {
    const { stdout } = await run(FFPROBE, [
      "-v", "error",
      "-select_streams", "a:0",
      "-show_entries", "stream=index",
      "-of", "csv=p=0",
      filePath,
    ]);
    return stdout.trim().length > 0;
  } catch {
    return false;
  }
}

async function normalizeMontageSegment({ inputPath, kind, durationSec, outputPath, frameStyle }) {
  const vf =
    frameStyle === "FULL_VERTICAL"
      ? `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=30,format=yuv420p[v]`
      : `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=28:6,eq=brightness=-0.28:saturation=0.9,setsar=1,fps=30[bg];` +
        `[0:v]scale=${W}:608:force_original_aspect_ratio=decrease,pad=${W}:608:(ow-iw)/2:(oh-ih)/2:color=#001530,setsar=1,fps=30[fg];` +
        `[bg][fg]overlay=0:520,format=yuv420p[v]`;

  const commonTail = [
    "-c:v", "libx264", "-profile:v", "high", "-preset", "veryfast", "-crf", "23",
    "-pix_fmt", "yuv420p", "-r", "30", "-g", "60", "-threads", "2",
    "-c:a", "aac", "-b:a", "128k", "-ar", "44100", "-ac", "2",
    "-movflags", "+faststart",
    outputPath,
  ];

  if (kind === "IMAGE") {
    const dur = Math.max(2, Math.min(10, Number(durationSec) || 4));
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

  const hasAudio = await probeHasAudio(inputPath);
  const segDur = Math.max(0.5, Math.min(180, await probeDurationSec(inputPath)));
  if (hasAudio) {
    await run(FFMPEG, [
      "-y",
      "-i", inputPath,
      "-t", segDur.toFixed(3),
      "-filter_complex", vf,
      "-map", "[v]", "-map", "0:a:0",
      ...commonTail,
    ], { timeoutMs: 6 * 60_000 });
  } else {
    await run(FFMPEG, [
      "-y",
      "-i", inputPath,
      "-f", "lavfi", "-t", segDur.toFixed(3), "-i", "anullsrc=channel_layout=stereo:sample_rate=44100",
      "-filter_complex", vf,
      "-map", "[v]", "-map", "1:a",
      "-shortest",
      ...commonTail,
    ], { timeoutMs: 6 * 60_000 });
  }
  return segDur;
}

function encodeClipArgs({ input, startSec, durationSec, overlayPng, output, frameStyle, alreadyFramed = false }) {
  const args = ["-y", "-ss", startSec.toFixed(3), "-t", durationSec.toFixed(3), "-i", input, "-i", overlayPng];

  if (alreadyFramed) {
    args.push(
      "-filter_complex",
      `[0:v][1:v]overlay=0:0:format=auto,format=yuv420p[v]`,
    );
  } else if (frameStyle === "FULL_VERTICAL") {
    args.push(
      "-filter_complex",
      `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1,fps=30[bg];[bg][1:v]overlay=0:0:format=auto,format=yuv420p[v]`,
    );
  } else {
    // Live blurred background + sharp centered 16:9 video window (y=520, h=608) + crisp PNG overlay
    args.push(
      "-filter_complex",
      `[0:v]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=28:6,eq=brightness=-0.28:saturation=0.9,setsar=1,fps=30[bg];` +
        `[0:v]scale=${W}:608:force_original_aspect_ratio=decrease,pad=${W}:608:(ow-iw)/2:(oh-ih)/2:color=#001530,setsar=1,fps=30[fg];` +
        `[bg][fg]overlay=0:520[mid];[mid][1:v]overlay=0:0:format=auto,format=yuv420p[v]`,
    );
  }

  args.push(
    "-map", "[v]",
    "-map", "0:a?",
    "-c:v", "libx264", "-profile:v", "high", "-preset", "veryfast", "-crf", "23",
    "-pix_fmt", "yuv420p", "-r", "30", "-g", "60", "-threads", "2",
    "-c:a", "aac", "-b:a", "128k", "-ar", "44100", "-ac", "2",
    "-movflags", "+faststart",
    output,
  );
  return args;
}

async function processJob(job) {
  const opts = await loadJobOpts(job.id);
  const frameStyle = opts.frameStyle === "FULL_VERTICAL" ? "FULL_VERTICAL" : (job.reframe ? "NEWS_FRAME" : "FULL_VERTICAL");
  const categoryLabel = opts.categoryLabel || "BERITA VIDEO";
  const sourceCredit = opts.sourceCredit || opts.platformLabel || "Sumber Video";
  const engine = job.engine === "DIRECT" ? "DIRECT" : "INHOUSE";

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
    // 1) ACQUIRE SOURCE — multi photo/video montage OR local MP4 OR yt-dlp URL
    if (multiItems) {
      await setStage(job.id, "CUTTING", 25);
      const mediaRoot = path.resolve(process.cwd(), "public", "uploads", "tiktok-media");
      const segPaths = [];
      for (let i = 0; i < multiItems.length; i++) {
        const item = multiItems[i];
        const rel = String(item?.url || "").trim();
        const kind = item?.kind === "IMAGE" ? "IMAGE" : "VIDEO";
        const resolved = path.resolve(process.cwd(), "public", rel.replace(/^\/+/, ""));
        if (!resolved.startsWith(mediaRoot + path.sep)) {
          throw new Error("Path file montage tidak diizinkan.");
        }
        await stat(resolved);
        const segPath = path.join(workDir, `seg-${String(i).padStart(2, "0")}.mp4`);
        await normalizeMontageSegment({
          inputPath: resolved,
          kind,
          durationSec: photoDurationSec,
          outputPath: segPath,
          frameStyle,
        });
        segPaths.push(segPath);
        await setStage(job.id, "CUTTING", Math.min(68, 25 + Math.round(((i + 1) / multiItems.length) * 40)));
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
      log(`job ${job.id}: assembled montage from ${segPaths.length} media item(s)`);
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

    // 2) DETERMINE WINDOWS (MONTAGE / DIRECT trim / auto-split ~60s OR INHOUSE AI Auto-Clip)
    let windows = [];
    let transcriptSource = "direct";
    if (isMontageFramed) {
      const montageDur = Math.max(2, Math.min(180, totalDurSec));
      windows = [
        {
          startMs: 0,
          durationMs: Math.round(montageDur * 1000),
          hookCaption: baseTitle,
          summary: "",
          reason: `Montage ${multiItems.length} media`,
          score: null,
        },
      ];
      transcriptSource = "montage";
      await setStage(job.id, "CUTTING", 75);
    } else if (engine === "DIRECT") {
      const chunkLen = Math.max(5, Math.min(90, Number(job.targetLengthSec) || 60));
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
          log(`job ${job.id}: transcribed with Deepgram Nova-2`);
        } else {
          // Whisper endpoints (Groq / OmniRoute) cap uploads ~25MB — compact 48kbps mono MP3 fits ~1h easily!
          const mp3Path = path.join(workDir, "audio.mp3");
          await run(FFMPEG, ["-y", "-i", sourcePath, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame", "-b:a", "48k", mp3Path]);
          if (groqKey) {
            transcriptSource = "groq-whisper";
            sttSegments = await groqTranscribeSegments(mp3Path, groqKey);
            log(`job ${job.id}: transcribed ${sttSegments.length} segments with Groq Whisper`);
          } else {
            transcriptSource = "omniroute-whisper";
            sttSegments = await omniRouteTranscribeSegments(mp3Path, omniCfg);
            log(`job ${job.id}: transcribed ${sttSegments.length} segments with OmniRoute (Groq Whisper)`);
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

    // 3) CUT + FRAME each clip into Kartawarta 9:16 broadcast video
    const cut = [];
    for (let i = 0; i < windows.length; i++) {
      const c = windows[i];
      // Slight natural breath padding so first/last syllables aren't clipped
      const rawStartSec = Math.max(0, (c.startMs || 0) / 1000 - (engine === "INHOUSE" ? 0.2 : 0));
      const maxWindowDur = isMontageFramed ? 180 : 90;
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
      const outPath = path.join(UPLOAD_DIR, mp4Name);
      const thumbPath = path.join(UPLOAD_DIR, jpgName);
      const ovPngPath = path.join(workDir, `ov-${i}.png`);

      await buildClipOverlayPng(ovPngPath, {
        headline,
        category: categoryLabel,
        sourceCredit,
        frameStyle,
      });

      await run(
        FFMPEG,
        encodeClipArgs({
          input: sourcePath,
          startSec,
          durationSec,
          overlayPng: ovPngPath,
          output: outPath,
          frameStyle,
          alreadyFramed: isMontageFramed,
        }),
        { timeoutMs: 10 * 60_000 },
      );

      const st = await stat(outPath).catch(() => null);
      if (!st || st.size === 0) continue;

      // Extract cover frame
      await run(
        FFMPEG,
        ["-y", "-ss", Math.min(1, durationSec / 2).toFixed(2), "-i", outPath, "-frames:v", "1", thumbPath],
        { timeoutMs: 30_000 },
      ).catch(() => {});

      cut.push({
        url: `/uploads/tiktok-videos/${mp4Name}`,
        thumbUrl: `/uploads/tiktok-videos/${jpgName}`,
        filename: mp4Name,
        durationMs: Math.round(durationSec * 1000),
        durationSec: Math.round(durationSec),
        size: st.size,
        headline,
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
