import { NextRequest } from "next/server";
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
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
export const maxDuration = 120;

const bodySchema = z.object({
  brief: z.string().max(1500).optional(),
  fileNames: z.array(z.string().max(200)).max(15).optional(),
  sourceUrl: z.string().max(1000).optional(),
  localVideoUrl: z.string().max(300).optional(),
  categoryHint: z.string().max(60).optional(),
  sourceCredit: z.string().max(80).optional(),
});

const SAFE_LOCAL_VIDEO_RE = /^\/uploads\/tiktok-media\/[a-zA-Z0-9._-]+\.(mp4|mov|webm)$/i;
const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";

function runFfmpeg(args: string[], timeoutMs = 45_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(FFMPEG, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("ffmpeg timeout"));
    }, timeoutMs);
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
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exit ${code}: ${stderr.slice(-200)}`));
    });
  });
}

async function tryTranscribeFirstMinute(localVideoUrl: string): Promise<string> {
  if (!SAFE_LOCAL_VIDEO_RE.test(localVideoUrl) || localVideoUrl.includes("..")) {
    return "";
  }
  const mediaRoot = path.resolve(process.cwd(), "public", "uploads", "tiktok-media");
  const fullPath = path.resolve(process.cwd(), "public", localVideoUrl.replace(/^\/+/, ""));
  if (!fullPath.startsWith(mediaRoot + path.sep)) return "";
  const st = await stat(fullPath).catch(() => null);
  if (!st || !st.isFile() || st.size === 0) return "";

  // Resolve OmniRoute / Groq STT config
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

  const endpointUrl = groqKey
    ? "https://api.groq.com/openai/v1/audio/transcriptions"
    : omniBase
      ? `${omniBase}/audio/transcriptions`
      : "";
  const model = groqKey ? "whisper-large-v3-turbo" : "groq/whisper-large-v3-turbo";
  const authKey = groqKey || omniKey;
  if (!endpointUrl) return "";

  const workDir = path.join(os.tmpdir(), `kw-ai-draft-${randomBytes(5).toString("hex")}`);
  const mp3Path = path.join(workDir, "snippet.mp3");
  try {
    await mkdir(workDir, { recursive: true });
    await runFfmpeg([
      "-y", "-t", "60", "-i", fullPath,
      "-vn", "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame", "-b:a", "48k",
      mp3Path,
    ]);
    const bytes = await readFile(mp3Path);
    const form = new FormData();
    form.append("file", new Blob([bytes], { type: "audio/mpeg" }), "snippet.mp3");
    form.append("model", model);
    form.append("language", "id");
    form.append("response_format", "json");
    const headers: Record<string, string> = {};
    if (authKey) headers.Authorization = `Bearer ${authKey}`;
    const res = await fetch(endpointUrl, {
      method: "POST",
      headers,
      body: form,
      signal: AbortSignal.timeout(45_000),
    });
    if (!res.ok) return "";
    const json = await res.json().catch(() => ({}));
    return typeof json?.text === "string" ? json.text.trim().slice(0, 1800) : "";
  } catch {
    return "";
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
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

/**
 * POST /api/tiktok/clip-ai-draft
 * Generates editable Headline, Caption, Hashtags & Category Label BEFORE
 * creating/rendering the TikTok/Reels video job.
 */
export async function POST(request: NextRequest) {
  try {
    const session = await requireAuth();
    if (!canManageTiktok(session.user.role)) {
      throw new ApiError("Anda tidak memiliki izin mengelola konten TikTok", 403);
    }

    const body = await request.json();
    const data = bodySchema.parse(body ?? {});

    // If a local MP4 is uploaded, listen to up to the first 60s via OmniRoute/Groq Whisper!
    let transcript = "";
    if (data.localVideoUrl) {
      transcript = await tryTranscribeFirstMinute(data.localVideoUrl);
    }

    const fileContext = (data.fileNames || [])
      .map((n) => n.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim())
      .filter(Boolean)
      .join(", ");

    const briefText = (data.brief || "").trim();
    if (!briefText && !transcript && !fileContext && !data.sourceUrl) {
      throw new ApiError(
        "Isi catatan/topik singkat atau unggah file foto/video terlebih dahulu agar AI punya konteks.",
        400,
      );
    }

    const sourceCredit = (data.sourceCredit || "Kartawarta").trim();
    const userPrompt = [
      "Buatkan paket teks siap tayang untuk video berita pendek vertikal (9:16, TikTok/Reels/Shorts, durasi ~1 menit) Kartawarta.",
      briefText ? `CATATAN/TOPIK DARI REDAKSI:\n${briefText}` : "",
      transcript ? `TRANSKRIP AUDIO (60 DETIK PERTAMA VIDEO):\n${transcript}` : "",
      fileContext ? `NAMA FILE MEDIA: ${fileContext}` : "",
      data.sourceUrl ? `LINK SUMBER: ${data.sourceUrl}` : "",
      data.categoryHint ? `KATEGORI AWAL: ${data.categoryHint}` : "",
      `KREDIT SUMBER: ${sourceCredit}`,
      "",
      "ATURAN WAJIB:",
      "- HANYA gunakan fakta yang ada pada catatan/transkrip di atas. JANGAN mengarang nama, angka, atau kejadian baru.",
      "- headline: punchy, jelas, informatif untuk dipasang di atas frame video (maks 75 karakter, tanpa emoji berlebihan, tanpa tanda kutip).",
      "- caption: 2–3 paragraf pendek Bahasa Indonesia jurnalistik yang menarik untuk TikTok/Reels (hook kuat di baris pertama + ringkasan + ajakan baca selengkapnya di kartawarta.com). Sertakan 'Sumber: " + sourceCredit + "'.",
      "- hashtags: array 5–7 hashtag relevan huruf kecil tanpa tanda # (selalu sertakan 'kartawarta').",
      "- categoryLabel: 2 kata huruf kapital singkat (mis. 'BERITA BANDUNG', 'BISNIS EKONOMI', 'HUKUM KRIMINAL', 'SEPAK BOLA', 'OTOMOTIF', 'BERITA VIDEO').",
      'Balas HANYA JSON valid: {"headline":"...","caption":"...","hashtags":["kartawarta","..."],"categoryLabel":"..."}',
    ]
      .filter(Boolean)
      .join("\n\n");

    const aiRes = await callAI({
      feature: "social_caption",
      systemPrompt:
        "Kamu adalah editor media sosial senior Kartawarta. Balas HANYA JSON valid tanpa markdown fence.",
      userPrompt,
      maxTokens: 700,
      temperature: 0.5,
      userId: session.user.id,
      articleTitle: briefText.slice(0, 80) || fileContext.slice(0, 80) || "Clip Draft",
    });

    const trimmed = aiRes.text.trim();
    const fenced = trimmed.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/i);
    const candidate = fenced ? fenced[1].trim() : trimmed;
    const objMatch = candidate.match(/\{[\s\S]*\}/);
    if (!objMatch) {
      throw new ApiError("Respons AI tidak valid. Silakan coba lagi.", 502);
    }
    const parsed = JSON.parse(objMatch[0]) as {
      headline?: string;
      caption?: string;
      hashtags?: unknown;
      categoryLabel?: string;
    };

    const headline =
      (cleanAIShortText(parsed.headline) || "").replace(/^["']|["']$/g, "").slice(0, 120) ||
      (briefText || fileContext || "Sorotan Berita Terbaru").slice(0, 75);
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
      headline,
      caption,
      hashtags,
      categoryLabel,
      usedTranscript: Boolean(transcript),
      provider: aiRes.provider,
    });
  } catch (err) {
    return errorResponse(err);
  }
}
