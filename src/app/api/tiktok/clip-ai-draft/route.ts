import { NextRequest } from "next/server";
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import sharp from "sharp";
import { z } from "zod";
import {
  ApiError,
  errorResponse,
  requireAuth,
  successResponse,
} from "@/lib/api-utils";
import { prisma } from "@/lib/prisma";
import { callAI } from "@/lib/ai-client";
import { decryptSecret } from "@/lib/crypto-secrets";
import { cleanAILongText, cleanAIShortText } from "@/lib/sanitize";
import { canManageTiktok } from "@/lib/tiktok/specs";

export const dynamic = "force-dynamic";
export const maxDuration = 180;

const mediaItemSchema = z.object({
  url: z.string().min(1).max(500),
  kind: z.enum(["VIDEO", "IMAGE"]),
  name: z.string().max(500).nullish(),
});

const bodySchema = z.object({
  brief: z.string().max(20000).nullish(),
  fileNames: z.array(z.string().max(500)).max(50).nullish(),
  selectedMedia: z.array(mediaItemSchema).max(50).nullish(),
  sourceUrl: z.string().max(2000).nullish(),
  localVideoUrl: z.string().max(500).nullish(),
  categoryHint: z.string().max(120).nullish(),
  availableCategories: z.array(z.string().max(80)).max(80).nullish(),
  sourceCredit: z.string().max(120).nullish(),
});

const SAFE_LOCAL_MEDIA_RE =
  /^\/uploads\/tiktok-media\/[a-zA-Z0-9._-]+\.(mp4|mov|webm|jpe?g|png|webp)$/i;
const SAFE_VIDEO_EXT_RE = /\.(mp4|mov|webm)$/i;
const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const FFPROBE = process.env.FFPROBE_PATH || "ffprobe";

// Cap multimodal inspection so large selections (up to 50) stay fast & inside Nginx timeouts.
const MAX_VIDEOS_TO_ANALYZE = 3;
const MAX_PHOTOS_TO_ANALYZE = 6;
const MAX_TOTAL_IMAGES = 8;
const MAX_BRIEF_PROMPT_CHARS = 4000;

function pickSpread<T>(items: T[], maxCount: number): T[] {
  if (items.length <= maxCount) return items;
  if (maxCount <= 1) return [items[0]];
  const out: T[] = [];
  const used = new Set<number>();
  for (let i = 0; i < maxCount; i++) {
    const idx = Math.round((i * (items.length - 1)) / (maxCount - 1));
    if (!used.has(idx)) {
      used.add(idx);
      out.push(items[idx]);
    }
  }
  return out;
}

function runCmd(bin: string, args: string[], timeoutMs = 45_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${bin} timeout`));
    }, timeoutMs);
    child.stdout.on("data", (d) => {
      stdout += d.toString();
      if (stdout.length > 8000) stdout = stdout.slice(-8000);
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString();
      if (stderr.length > 4000) stderr = stderr.slice(-4000);
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(new Error(`${bin} exit ${code}: ${stderr.slice(-200)}`));
    });
  });
}

async function resolveSafeLocalMedia(localRel: string): Promise<string | null> {
  const clean = localRel.trim();
  if (!SAFE_LOCAL_MEDIA_RE.test(clean) || clean.includes("..")) return null;
  const mediaRoot = path.resolve(process.cwd(), "public", "uploads", "tiktok-media");
  const fullPath = path.resolve(process.cwd(), "public", clean.replace(/^\/+/, ""));
  if (!fullPath.startsWith(mediaRoot + path.sep)) return null;
  const st = await stat(fullPath).catch(() => null);
  if (!st || !st.isFile() || st.size === 0) return null;
  return fullPath;
}

async function getSttAndVisionConfig() {
  const rows = await prisma.systemSetting
    .findMany({
      where: {
        key: { in: ["groq_api_key", "omniroute_enabled", "omniroute_base_url", "omniroute_api_key"] },
      },
      select: { key: true, value: true },
    })
    .catch(() => []);
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const rawGroq = (map.get("groq_api_key") || process.env.GROQ_API_KEY || "").trim();
  const groqKey = rawGroq ? decryptSecret(rawGroq) : "";

  const omniEnabled = (map.get("omniroute_enabled") || process.env.OMNIROUTE_ENABLED || "").toLowerCase();
  const omniDisabled = ["false", "0", "no", "off"].includes(omniEnabled);
  const omniBase = !omniDisabled
    ? (map.get("omniroute_base_url") || process.env.OMNIROUTE_BASE_URL || "").trim().replace(/\/+$/, "")
    : "";
  const rawOmniKey = (map.get("omniroute_api_key") || process.env.OMNIROUTE_API_KEY || "").trim();
  const omniKey = rawOmniKey ? decryptSecret(rawOmniKey) : "";

  return { groqKey, omniBase, omniKey };
}

async function probeDurationSec(filePath: string): Promise<number> {
  try {
    const out = await runCmd(
      FFPROBE,
      ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", filePath],
      10_000,
    );
    const n = parseFloat(out.trim());
    return Number.isFinite(n) && n > 0 ? n : 30;
  } catch {
    return 30;
  }
}

async function imageToDataUrl(filePath: string): Promise<string | null> {
  try {
    const buf = await sharp(filePath)
      .rotate()
      .resize({ width: 512, height: 512, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 70 })
      .toBuffer();
    return `data:image/jpeg;base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}

async function extractVideoKeyframes(
  fullPath: string,
  workDir: string,
  prefix: string,
  maxFrames: number,
): Promise<string[]> {
  const dur = await probeDurationSec(fullPath);
  const fractions =
    maxFrames >= 3 ? [0.15, 0.5, 0.82] : maxFrames === 2 ? [0.22, 0.72] : [0.4];
  const urls: string[] = [];
  for (let i = 0; i < fractions.length; i++) {
    const ts = Math.max(0.2, Math.min(Math.max(0.2, dur - 0.3), dur * fractions[i]));
    const jpgPath = path.join(workDir, `${prefix}-f${i}.jpg`);
    try {
      await runCmd(
        FFMPEG,
        ["-y", "-ss", ts.toFixed(2), "-i", fullPath, "-frames:v", "1", "-q:v", "4", jpgPath],
        20_000,
      );
      const dataUrl = await imageToDataUrl(jpgPath);
      if (dataUrl) urls.push(dataUrl);
    } catch {
      /* skip single frame failure */
    }
  }
  return urls;
}

async function transcribeVideoAudio(
  fullPath: string,
  workDir: string,
  prefix: string,
  cfg: { groqKey: string; omniBase: string; omniKey: string },
): Promise<string> {
  const endpointUrl = cfg.groqKey
    ? "https://api.groq.com/openai/v1/audio/transcriptions"
    : cfg.omniBase
      ? `${cfg.omniBase}/audio/transcriptions`
      : "";
  const model = cfg.groqKey ? "whisper-large-v3-turbo" : "groq/whisper-large-v3-turbo";
  const authKey = cfg.groqKey || cfg.omniKey;
  if (!endpointUrl) return "";

  const mp3Path = path.join(workDir, `${prefix}.mp3`);
  try {
    // Listen up to first 90 seconds at 48kbps mono MP3 (~500 KB, fast & catches core topic)
    await runCmd(
      FFMPEG,
      [
        "-y", "-t", "90", "-i", fullPath,
        "-vn", "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame", "-b:a", "48k",
        mp3Path,
      ],
      25_000,
    );
    const bytes = await readFile(mp3Path);
    if (bytes.length < 1024) return "";
    const form = new FormData();
    form.append("file", new Blob([bytes], { type: "audio/mpeg" }), `${prefix}.mp3`);
    form.append("model", model);
    form.append("language", "id");
    form.append("response_format", "json");
    const headers: Record<string, string> = {};
    if (authKey) headers.Authorization = `Bearer ${authKey}`;
    const res = await fetch(endpointUrl, {
      method: "POST",
      headers,
      body: form,
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      console.warn(`[clip-ai-draft] STT ${model} HTTP ${res.status}`);
      return "";
    }
    const json = await res.json().catch(() => ({}));
    return typeof json?.text === "string" ? json.text.trim().slice(0, 2000) : "";
  } catch (err) {
    console.warn("[clip-ai-draft] STT failed:", err instanceof Error ? err.message : err);
    return "";
  }
}

async function callOmniRouteVision(
  cfg: { omniBase: string; omniKey: string },
  systemPrompt: string,
  userText: string,
  imageDataUrls: string[],
): Promise<{ text: string; provider: string } | null> {
  if (!cfg.omniBase || imageDataUrls.length === 0) return null;
  const contentParts: Array<
    { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }
  > = [
    { type: "text", text: userText },
    ...imageDataUrls.map((url) => ({ type: "image_url" as const, image_url: { url } })),
  ];
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (cfg.omniKey) headers.Authorization = `Bearer ${cfg.omniKey}`;

  for (const model of ["auto/vision", "auto/best-vision"]) {
    const t0 = Date.now();
    try {
      const res = await fetch(`${cfg.omniBase}/chat/completions`, {
        method: "POST",
        headers,
        signal: AbortSignal.timeout(60_000),
        body: JSON.stringify({
          model,
          max_tokens: 3000,
          temperature: 0.4,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: contentParts },
          ],
        }),
      });
      if (!res.ok) {
        const errBody = await res.text().catch(() => "");
        console.warn(`[clip-ai-draft] vision ${model} HTTP ${res.status}: ${errBody.slice(0, 180)}`);
        continue;
      }
      const j = await res.json().catch(() => null);
      const msg = j?.choices?.[0]?.message;
      const text = typeof msg?.content === "string" ? msg.content.trim() : "";
      if (text && text.includes("{")) {
        return { text, provider: `omniroute-${j?.model || model}` };
      }
      console.warn(`[clip-ai-draft] vision ${model} returned non-JSON (finish=${j?.choices?.[0]?.finish_reason}, len=${text.length})`);
    } catch (err) {
      const elapsed = Date.now() - t0;
      console.warn(`[clip-ai-draft] vision ${model} error after ${elapsed}ms:`, err instanceof Error ? err.message : err);
      // Avoid double-waiting on a full timeout; fall back to text AI immediately.
      if (elapsed >= 55_000) break;
    }
  }
  return null;
}

function normalizeHashtags(raw: unknown): string {
  const tokens: string[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === "string") tokens.push(item);
    }
  } else if (typeof raw === "string") {
    tokens.push(...raw.split(/[,\s]+/));
  }
  const cleaned = Array.from(
    new Set(
      tokens
        .map((t) => t.replace(/^#+/, "").replace(/[^a-zA-Z0-9_]/g, "").toLowerCase().trim())
        .filter((t) => t.length >= 2 && t.length <= 40),
    ),
  ).slice(0, 8);
  return cleaned.length > 0 ? cleaned.join(", ") : "kartawarta, beritaterkini, infobandung, fyp";
}

function cleanStringArray(raw: unknown, max = 5): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is string => typeof item === "string")
    .map((s) => cleanAIShortText(s) || s.trim())
    .filter((s) => s.length >= 3)
    .slice(0, max)
    .map((s) => s.slice(0, 180));
}

/**
 * POST /api/tiktok/clip-ai-draft
 * Multimodal content analyzer + draft generator:
 *   1. Inspects ALL selected videos (audio transcript up to 3 min via Whisper +
 *      visual keyframes via FFmpeg/Sharp) and ALL selected photos (visual).
 *   2. Uses OmniRoute Vision (`auto/vision`) to genuinely understand WHAT the
 *      content is about, visible text/events/subjects, and its purpose/intent.
 *   3. Returns an editable content analysis + Headline + Caption + Hashtags +
 *      Category Label BEFORE rendering the video.
 */
export async function POST(request: NextRequest) {
  const workDir = path.join(os.tmpdir(), `kw-ai-draft-${randomBytes(5).toString("hex")}`);
  try {
    const session = await requireAuth();
    if (!canManageTiktok(session.user.role)) {
      throw new ApiError("Anda tidak memiliki izin mengelola konten TikTok", 403);
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new ApiError("Format request JSON tidak valid.", 400);
    }
    const parsedBody = bodySchema.safeParse(body ?? {});
    if (!parsedBody.success) {
      console.warn(
        "[clip-ai-draft] Invalid payload:",
        parsedBody.error.errors.map((e) => `${e.path.join(".")}:${e.message}`).join("; "),
      );
      throw parsedBody.error;
    }
    const data = parsedBody.data;
    const cfg = await getSttAndVisionConfig();

    // Normalize selected media list (backward-compatible with single localVideoUrl)
    const rawMedia: Array<{ url: string; kind: "VIDEO" | "IMAGE"; name?: string | null }> =
      data.selectedMedia && data.selectedMedia.length > 0
        ? data.selectedMedia
        : data.localVideoUrl
          ? [{ url: data.localVideoUrl, kind: "VIDEO", name: data.fileNames?.[0] }]
          : [];

    const allVideos = rawMedia.filter((m) => m.kind === "VIDEO" || SAFE_VIDEO_EXT_RE.test(m.url));
    const allPhotos = rawMedia.filter((m) => m.kind === "IMAGE" && !SAFE_VIDEO_EXT_RE.test(m.url));
    const videos = pickSpread(allVideos, MAX_VIDEOS_TO_ANALYZE);
    const photos = pickSpread(allPhotos, MAX_PHOTOS_TO_ANALYZE);

    const imageDataUrls: string[] = [];
    const imageLabels: string[] = [];
    const videoTranscripts: Array<{ label: string; text: string }> = [];
    let analyzedVideos = 0;
    let analyzedPhotos = 0;

    if (videos.length > 0 || photos.length > 0) {
      await mkdir(workDir, { recursive: true });
    }

    // 1. Inspect sampled videos concurrently (audio transcript + visual keyframes)
    const framesPerVideo = videos.length === 1 && photos.length === 0 ? 3 : videos.length <= 2 ? 2 : 1;
    const videoResults = await Promise.all(
      videos.map(async (v, i) => {
        const fullPath = await resolveSafeLocalMedia(v.url);
        if (!fullPath) return null;
        const label = (v.name || `Video ${i + 1}`).trim();
        const [transcript, frames] = await Promise.all([
          transcribeVideoAudio(fullPath, workDir, `vid-${i}`, cfg),
          extractVideoKeyframes(fullPath, workDir, `vid-${i}`, framesPerVideo),
        ]);
        return { label, transcript, frames };
      }),
    );
    for (const r of videoResults) {
      if (!r) continue;
      analyzedVideos++;
      if (r.transcript) {
        videoTranscripts.push({ label: r.label, text: r.transcript });
      }
      for (let f = 0; f < r.frames.length; f++) {
        if (imageDataUrls.length >= MAX_TOTAL_IMAGES) break;
        imageDataUrls.push(r.frames[f]);
        imageLabels.push(`Frame ${f + 1} dari ${r.label}`);
      }
    }

    // 2. Inspect sampled photos visually
    for (let i = 0; i < photos.length; i++) {
      if (imageDataUrls.length >= MAX_TOTAL_IMAGES) break;
      const p = photos[i];
      const fullPath = await resolveSafeLocalMedia(p.url);
      if (!fullPath) continue;
      const dataUrl = await imageToDataUrl(fullPath);
      if (dataUrl) {
        analyzedPhotos++;
        imageDataUrls.push(dataUrl);
        imageLabels.push(`Foto ${i + 1}: ${(p.name || path.basename(fullPath)).trim()}`);
      }
    }

    const fileContext = (data.fileNames || rawMedia.map((m) => m.name || ""))
      .filter((n): n is string => Boolean(n && n.trim()))
      .slice(0, 12)
      .map((n) => n.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim())
      .filter(Boolean)
      .join(", ");

    const rawBrief = (data.brief || "").trim();
    const briefTruncated = rawBrief.length > MAX_BRIEF_PROMPT_CHARS;
    const briefText = rawBrief.slice(0, MAX_BRIEF_PROMPT_CHARS).trim();
    if (
      !briefText &&
      videoTranscripts.length === 0 &&
      imageDataUrls.length === 0 &&
      !fileContext &&
      !data.sourceUrl
    ) {
      throw new ApiError(
        "Unggah & centang foto/video atau isi catatan topik singkat agar AI bisa memahami konten.",
        400,
      );
    }

    const sourceCredit = (data.sourceCredit || "Kartawarta").trim();
    const transcriptsBlock =
      videoTranscripts.length > 0
        ? videoTranscripts
            .map((t) => `[TRANSKRIP AUDIO — ${t.label}]\n${t.text}`)
            .join("\n\n")
        : "";
    const visualBlock =
      imageLabels.length > 0
        ? `GAMBAR / FRAME VIDEO YANG DILAMPIRKAN (${imageLabels.length} gambar secara berurutan):\n${imageLabels.map((l, i) => `${i + 1}. ${l}`).join("\n")}`
        : "";

    const systemPrompt = [
      "Kamu adalah editor multimedia & produser berita sosial senior Kartawarta (media berita digital Bandung & Indonesia).",
      "Analisis SEMUA foto, frame video, dan transkrip audio yang diberikan secara cermat untuk benar-benar memahami: konten ini tentang apa, siapa/lokasi/kejadian yang terlihat, teks/spanduk/logo yang terbaca di gambar, serta maksud dan tujuan utama kontennya.",
      "Balas HANYA JSON valid tanpa markdown fence.",
    ].join("\n");

    const categoriesList = (data.availableCategories || [])
      .map((c) => c.trim())
      .filter(Boolean)
      .slice(0, 40);
    const categoriesRule =
      categoriesList.length > 0
        ? `- categoryLabel: WAJIB pilih 1 rubrik paling cocok dari daftar rubrik Kartawarta ini (huruf kapital persis): ${categoriesList.map((c) => c.toUpperCase()).join(", ")}.`
        : "- categoryLabel: 2 kata huruf kapital singkat (mis. 'BERITA BANDUNG', 'BISNIS EKONOMI', 'HUKUM KRIMINAL', 'SEPAK BOLA', 'OTOMOTIF', 'PROMO UMKM', 'BERITA VIDEO').";

    const userPrompt = [
      briefText ? `CATATAN / KONTEKS REDAKSI:\n${briefText}` : "",
      transcriptsBlock,
      visualBlock,
      fileContext ? `NAMA FILE MEDIA: ${fileContext}` : "",
      rawMedia.length > videos.length + photos.length
        ? `(Catatan: total ${rawMedia.length} file dipilih; sampel representatif ${analyzedVideos} video & ${analyzedPhotos} foto dianalisis.)`
        : "",
      data.sourceUrl ? `LINK SUMBER: ${data.sourceUrl}` : "",
      data.categoryHint ? `KATEGORI AWAL: ${data.categoryHint}` : "",
      `KREDIT SUMBER: ${sourceCredit}`,
      "",
      "ATURAN WAJIB:",
      "- Dasarkan seluruh analisis pada fakta yang BENAR-BENAR terlihat di gambar dan/atau terdengar di transkrip audio / catatan redaksi. JANGAN mengarang fakta, angka, atau nama yang tidak ada.",
      "- Jika gambar & audio menunjukkan teks/nama/lokasi spesifik, sebutkan dengan jelas di ringkasan.",
      "- summary: 2–3 kalimat jelas menjelaskan isi foto/video ini tentang apa (subjek, aktivitas, suasana, teks terlihat, inti pesan).",
      "- purpose: 1–2 kalimat menjelaskan maksud & tujuan konten ini (mis. laporan berita lapangan, sosialisasi/edukasi, promosi produk/UMKM, klarifikasi, ajakan partisipasi, hiburan/olahraga).",
      "- targetAudience: siapa penonton paling cocok untuk konten ini (singkat, 1 kalimat).",
      "- recommendedTone: nada/gaya penyampaian yang paling pas (mis. Informatif & Tegas / Edukatif & Ramah / Breaking News).",
      "- keyPoints: array 3–5 poin fakta/pesan utama yang ditemukan dari foto/video.",
      "- headline: judul CLICKBAIT elegan & bikin penasaran untuk layar utama 9:16 (maks 68 karakter, berbasis fakta yang benar-benar ada, tanpa tanda kutip — contoh: 'Ternyata Ini Fakta di Balik...', 'Detik-Detik Mengejutkan...').",
      "- introScript: naskah voice-over PEMBUKAAN CLICKBAIT yang tajam & bikin orang STOP scroll di 5 detik pertama! Maks 14–18 kata (≤ 135 karakter, durasi baca ±4–6 detik). JANGAN pakai pembuka kaku seperti 'Pemirsa Kartawarta, berikut laporan selengkapnya' — langsung lempar fakta/pertanyaan paling mengejutkan sesuai isi foto/video!",
      "- mainScript: naskah voice-over & teks berjalan AKURAT untuk BAGIAN TENGAH (setelah opening, sebelum closing, saat foto/video diputar)! Rangkum isi catatan/konteks konten + fakta visual/audio secara padat, tajam, dan natural Bahasa Indonesia. 3–5 kalimat (±60–85 kata, maks 560 karakter, durasi baca ±28–40 detik — cukup penuh & jelas sampai inti berita tuntas).",
      "- closingScript: naskah voice-over PENUTUP super singkat (maks 8–12 kata, ≤ 95 karakter, durasi baca ±3.5–5 detik) — ajak komentar cepat & cek detailnya di kartawarta.com.",
      `- caption: 2–3 paragraf pendek Bahasa Indonesia siap tayang di TikTok/Reels (hook kuat di kalimat pertama + inti cerita + ajakan interaksi/baca selengkapnya di kartawarta.com). Sertakan 'Sumber: ${sourceCredit}'.`,
      "- hashtags: array 5–7 hashtag relevan huruf kecil tanpa # (selalu sertakan 'kartawarta').",
      categoriesRule,
      "",
      'Format JSON wajib: {"summary":"...","purpose":"...","targetAudience":"...","recommendedTone":"...","keyPoints":["..."],"headline":"...","introScript":"...","mainScript":"...","closingScript":"...","caption":"...","hashtags":["kartawarta","..."],"categoryLabel":"..."}',
    ]
      .filter(Boolean)
      .join("\n\n");

    let rawText = "";
    let provider = "ai";
    let usedVision = false;

    // Primary: OmniRoute Vision (reads actual photos + video keyframes + transcripts!)
    if (imageDataUrls.length > 0) {
      const visionRes = await callOmniRouteVision(cfg, systemPrompt, userPrompt, imageDataUrls);
      if (visionRes) {
        rawText = visionRes.text;
        provider = visionRes.provider;
        usedVision = true;
      }
    }

    // Fallback: text-only callAI (still uses full Whisper transcripts + redaksi brief!)
    if (!rawText) {
      const aiRes = await callAI({
        feature: "social_caption",
        systemPrompt,
        userPrompt,
        maxTokens: 1200,
        temperature: 0.45,
        userId: session.user.id,
        articleTitle: briefText.slice(0, 80) || fileContext.slice(0, 80) || "Clip Draft",
      });
      rawText = aiRes.text;
      provider = aiRes.provider;
    }

    const trimmed = rawText.trim();
    const fenced = trimmed.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/i);
    const candidate = fenced ? fenced[1].trim() : trimmed;
    const objMatch = candidate.match(/\{[\s\S]*\}/);
    if (!objMatch) {
      throw new ApiError("Respons AI tidak dapat dibaca sebagai JSON. Silakan coba lagi.", 502);
    }
    const parsed = JSON.parse(objMatch[0]) as {
      summary?: string;
      purpose?: string;
      targetAudience?: string;
      recommendedTone?: string;
      keyPoints?: unknown;
      headline?: string;
      introScript?: string;
      mainScript?: string;
      closingScript?: string;
      caption?: string;
      hashtags?: unknown;
      categoryLabel?: string;
    };

    const summary = cleanAILongText(parsed.summary) || "";
    const purpose = cleanAILongText(parsed.purpose) || "";
    const targetAudience = cleanAIShortText(parsed.targetAudience) || "";
    const recommendedTone = cleanAIShortText(parsed.recommendedTone) || "";
    const keyPoints = cleanStringArray(parsed.keyPoints, 5);
    const headline =
      (cleanAIShortText(parsed.headline) || "").replace(/^["']|["']$/g, "").slice(0, 120) ||
      (briefText || fileContext || "Sorotan Berita Terbaru").slice(0, 75);
    const introScript =
      (cleanAILongText(parsed.introScript) || "").replace(/^["']|["']$/g, "").replace(/\s+/g, " ").trim().slice(0, 150) ||
      `Ternyata begini fakta di balik ${headline}! Lihat detik-detiknya sekarang.`;
    const mainScript =
      (cleanAILongText(parsed.mainScript) || "").replace(/^["']|["']$/g, "").replace(/\s+/g, " ").trim().slice(0, 650) ||
      [summary, keyPoints.slice(0, 2).join(". ")].filter(Boolean).join(" ").replace(/\s+/g, " ").trim().slice(0, 650) ||
      briefText.replace(/\s+/g, " ").trim().slice(0, 560) ||
      headline;
    const closingScript =
      (cleanAILongText(parsed.closingScript) || "").replace(/^["']|["']$/g, "").replace(/\s+/g, " ").trim().slice(0, 120) ||
      `Menurut kamu gimana? Komen dan cek lengkapnya di kartawarta.com!`;
    const caption =
      (cleanAILongText(parsed.caption) || "").slice(0, 2000) ||
      `${headline}\n\nSumber: ${sourceCredit}\nSelengkapnya di kartawarta.com`;
    const hashtags = normalizeHashtags(parsed.hashtags);
    const categoryLabel =
      (cleanAIShortText(parsed.categoryLabel) || data.categoryHint || "BERITA VIDEO")
        .toUpperCase()
        .replace(/[^A-Z0-9\s&-]/g, "")
        .trim()
        .slice(0, 32) || "BERITA VIDEO";

    return successResponse({
      summary,
      purpose,
      targetAudience,
      recommendedTone,
      keyPoints,
      headline,
      introScript,
      mainScript,
      closingScript,
      caption,
      hashtags,
      categoryLabel,
      briefTruncated,
      usedVision,
      usedTranscript: videoTranscripts.length > 0,
      analyzedVideos,
      analyzedPhotos,
      inspectedFrames: imageDataUrls.length,
      provider,
    });
  } catch (err) {
    if (err instanceof ApiError) {
      console.warn(`[clip-ai-draft] ApiError ${err.statusCode}: ${err.message}`);
    } else if (!(err instanceof z.ZodError)) {
      console.error("[clip-ai-draft] Unexpected error:", err);
    }
    return errorResponse(err);
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
