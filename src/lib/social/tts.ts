/**
 * Text-to-Speech for Reel narration (Bahasa Indonesia).
 *
 * Two providers, chosen by the `tts_provider` SystemSetting:
 *   - "gemini"     → Google Gemini API (AI Studio). Returns PCM directly.
 *   - "elevenlabs" → ElevenLabs (eleven_multilingual_v2). Returns MP3, decoded
 *                    to PCM via ffmpeg-static.
 *   - "auto" (default) → ElevenLabs if its key is set, else Gemini.
 *   - "off"        → no narration (silent Reel).
 *
 * Both providers ultimately yield raw PCM (signed 16-bit LE, 24kHz, mono) so the
 * caller can concatenate parts with silence into one narration WAV. Keys live in
 * SystemSetting (`gemini_api_key`, `elevenlabs_api_key`, both encrypted) with env
 * fallbacks. Everything degrades gracefully: on any miss the caller falls back to
 * a silent, reading-speed Reel.
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import ffmpegStatic from "ffmpeg-static";
import { prisma } from "@/lib/prisma";
import { decryptSecret } from "@/lib/crypto-secrets";

export const TTS_SAMPLE_RATE = 24000;
const TIMEOUT_MS = 60_000;

const GEMINI_MODEL = process.env.GEMINI_TTS_MODEL || "gemini-2.5-flash-preview-tts";
const GEMINI_VOICE = process.env.GEMINI_TTS_VOICE || "Iapetus"; // "Clear" — neutral narration

const EL_MODEL = process.env.ELEVENLABS_MODEL || "eleven_multilingual_v2"; // best non-English quality
const EL_DEFAULT_VOICE = process.env.ELEVENLABS_VOICE_ID || "21m00Tcm4TlvDq8ikWAM"; // "Rachel" (default account voice)

type Provider = "gemini" | "elevenlabs" | "qwen" | null;

async function getSettingRaw(key: string): Promise<string | null> {
  try {
    const row = await prisma.systemSetting.findUnique({ where: { key } });
    return row?.value?.trim() || null;
  } catch {
    return null;
  }
}

async function getSettingSecret(key: string): Promise<string | null> {
  const raw = await getSettingRaw(key);
  if (!raw) return null;
  try {
    return decryptSecret(raw);
  } catch (err) {
    console.warn(`[tts] failed to decrypt setting ${key}:`, err);
    return "";
  }
}

interface TtsCandidate {
  provider: Exclude<Provider, null>;
  geminiKey?: string;
  elKey?: string;
  elVoice?: string;
  qwenKey?: string;
}

/** Resolve ordered TTS provider candidates and credentials. */
async function getTtsCandidates(): Promise<TtsCandidate[]> {
  const provider = (await getSettingRaw("tts_provider")) || process.env.TTS_PROVIDER || "auto";
  if (provider === "off") return [];

  const [qwenKey, geminiKey, elKey, elVoiceSetting] = await Promise.all([
    getSettingSecret("qwen_api_key").then((v) => v || process.env.QWEN_API_KEY || ""),
    getSettingSecret("gemini_api_key").then(
      (v) => v || process.env.GEMINI_API_KEY || process.env.GOOGLE_AISTUDIO_KEY || "",
    ),
    getSettingSecret("elevenlabs_api_key").then((v) => v || process.env.ELEVENLABS_API_KEY || ""),
    getSettingRaw("elevenlabs_voice_id"),
  ]);
  const elVoice = elVoiceSetting || EL_DEFAULT_VOICE;

  if (provider === "qwen") return qwenKey ? [{ provider: "qwen", qwenKey }] : [];
  if (provider === "gemini") return geminiKey ? [{ provider: "gemini", geminiKey }] : [];
  if (provider === "elevenlabs") return elKey ? [{ provider: "elevenlabs", elKey, elVoice }] : [];

  // auto — prefer ElevenLabs (multilingual) → Gemini → Qwen, with full fallback on failure.
  // Note: qwen_api_key is shared with LLM chat, so don't let it shadow dedicated TTS keys.
  const candidates: TtsCandidate[] = [];
  if (elKey) candidates.push({ provider: "elevenlabs", elKey, elVoice });
  if (geminiKey) candidates.push({ provider: "gemini", geminiKey });
  if (qwenKey) candidates.push({ provider: "qwen", qwenKey });
  return candidates;
}

/** True when a usable TTS provider + key are configured (so Reels are narrated). */
export async function isTtsConfigured(): Promise<boolean> {
  return (await getTtsCandidates()).length > 0;
}

export interface TtsResult {
  /** Raw PCM: signed 16-bit little-endian, 24kHz, mono. */
  pcm: Buffer;
  durationSec: number;
}

/** `sec` seconds of digital silence as PCM (matches TTS_SAMPLE_RATE/mono/16-bit). */
export function silencePcm(sec: number): Buffer {
  return Buffer.alloc(Math.max(0, Math.round(sec * TTS_SAMPLE_RATE)) * 2);
}

/** Wrap raw PCM in a 44-byte WAV (RIFF) header so ffmpeg can read it directly. */
export function pcmToWav(pcm: Buffer, sampleRate = TTS_SAMPLE_RATE, channels = 1, bitsPerSample = 16): Buffer {
  const byteRate = (sampleRate * channels * bitsPerSample) / 8;
  const blockAlign = (channels * bitsPerSample) / 8;
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write("WAVE", 8);
  h.write("fmt ", 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(byteRate, 28);
  h.writeUInt16LE(blockAlign, 32);
  h.writeUInt16LE(bitsPerSample, 34);
  h.write("data", 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

/** Decode any audio buffer (e.g. ElevenLabs MP3) to PCM s16le/24k/mono via ffmpeg. */
function decodeToPcm(input: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const bin = ffmpegStatic as unknown as string;
    if (!bin || !existsSync(bin)) {
      return reject(new Error(`ffmpeg binary not found at ${bin || "<empty>"}`));
    }
    const proc = spawn(
      bin,
      ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-f", "s16le", "-acodec", "pcm_s16le", "-ar", String(TTS_SAMPLE_RATE), "-ac", "1", "pipe:1"],
      { stdio: ["pipe", "pipe", "pipe"] },
    );
    const out: Buffer[] = [];
    let err = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        proc.kill("SIGKILL");
      } catch {
        // ignore
      }
      reject(new Error("ffmpeg decode timed out after 30s"));
    }, 30_000);

    proc.stdout.on("data", (d) => out.push(d as Buffer));
    proc.stderr.on("data", (d) => {
      err += d.toString();
    });
    proc.on("error", (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(e);
    });
    proc.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) {
        resolve(Buffer.concat(out));
      } else {
        reject(new Error(`ffmpeg decode exit ${code}: ${err.slice(-300)}`));
      }
    });
    proc.stdin.on("error", () => {}); // ignore EPIPE if ffmpeg exits early
    proc.stdin.write(input);
    proc.stdin.end();
  });
}

async function synthGemini(text: string, key: string): Promise<TtsResult | null> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent`;
  const body = {
    contents: [{ parts: [{ text: `Bacakan dengan jelas dan natural dalam Bahasa Indonesia: ${text}` }] }],
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: GEMINI_VOICE } } },
    },
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!res.ok) {
        if ((res.status === 429 || res.status >= 500) && attempt === 0) {
          await new Promise((r) => setTimeout(r, 1500));
          continue;
        }
        console.warn(`[tts:gemini] HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
        return null;
      }
      const json = (await res.json()) as { candidates?: { content?: { parts?: { inlineData?: { data?: string } }[] } }[] };
      const b64 = (json?.candidates?.[0]?.content?.parts || []).find((p) => p?.inlineData?.data)?.inlineData?.data;
      if (!b64) return null;
      const pcm = Buffer.from(b64, "base64");
      if (pcm.length === 0) return null;
      return { pcm, durationSec: pcm.length / 2 / TTS_SAMPLE_RATE };
    } catch (err) {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }
      console.warn("[tts:gemini] failed", err);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

async function synthElevenLabs(text: string, key: string, voiceId: string): Promise<TtsResult | null> {
  // Request MP3 (available on every tier), then decode to PCM. The model
  // auto-handles Indonesian; voice is language-agnostic.
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`;
  const body = {
    text,
    model_id: EL_MODEL,
    voice_settings: { stability: 0.5, similarity_boost: 0.75, style: 0, use_speaker_boost: true },
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "xi-api-key": key, "Content-Type": "application/json", Accept: "audio/mpeg" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!res.ok) {
        if ((res.status === 429 || res.status >= 500) && attempt === 0) {
          await new Promise((r) => setTimeout(r, 1500));
          continue;
        }
        console.warn(`[tts:elevenlabs] HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
        return null;
      }
      const mp3 = Buffer.from(await res.arrayBuffer());
      if (mp3.length === 0) return null;
      const pcm = await decodeToPcm(mp3);
      if (pcm.length === 0) return null;
      return { pcm, durationSec: pcm.length / 2 / TTS_SAMPLE_RATE };
    } catch (err) {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }
      console.warn("[tts:elevenlabs] failed", err);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

async function synthQwen(text: string, key: string): Promise<TtsResult | null> {
  const endpoint =
    (await getSettingRaw("qwen_tts_endpoint")) ||
    process.env.QWEN_TTS_ENDPOINT ||
    "https://dashscope.aliyuncs.com/api/v1/services/audio/tts/generation";

  const model =
    (await getSettingRaw("qwen_tts_model")) ||
    process.env.QWEN_TTS_MODEL ||
    "cosyvoice-v1";

  const voice =
    (await getSettingRaw("qwen_tts_voice")) ||
    process.env.QWEN_TTS_VOICE ||
    "longxiaochun";

  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      let res: Response;
      if (endpoint.includes("/compatible-mode/v1")) {
        const speechUrl = endpoint.endsWith("/audio/speech")
          ? endpoint
          : endpoint.replace(/\/+$/, "") + "/audio/speech";
        res = await fetch(speechUrl, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${key}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model,
            input: text,
            voice,
            response_format: "mp3",
          }),
          signal: controller.signal,
        });
      } else {
        res = await fetch(endpoint, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${key}`,
            "Content-Type": "application/json",
            "X-DashScope-Async": "disable",
          },
          body: JSON.stringify({
            model,
            input: { text },
            parameters: {
              voice,
              format: "mp3",
              sample_rate: 24000,
            },
          }),
          signal: controller.signal,
        });
      }

      if (!res.ok) {
        if ((res.status === 429 || res.status >= 500) && attempt === 0) {
          await new Promise((r) => setTimeout(r, 1500));
          continue;
        }
        console.warn(`[tts:qwen] HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
        return null;
      }

      const contentType = res.headers.get("content-type") || "";
      let audioBuffer: Buffer;

      if (contentType.includes("application/json")) {
        const json = (await res.json()) as {
          output?: { audio_url?: string; audio?: string };
        };
        if (json?.output?.audio_url) {
          const audioRes = await fetch(json.output.audio_url, {
            signal: controller.signal,
          });
          if (!audioRes.ok) {
            console.warn(`[tts:qwen] audio_url HTTP ${audioRes.status}`);
            return null;
          }
          audioBuffer = Buffer.from(await audioRes.arrayBuffer());
        } else if (json?.output?.audio) {
          audioBuffer = Buffer.from(json.output.audio, "base64");
        } else {
          return null;
        }
      } else {
        audioBuffer = Buffer.from(await res.arrayBuffer());
      }

      if (audioBuffer.length === 0) return null;
      const pcm = await decodeToPcm(audioBuffer);
      if (pcm.length === 0) return null;
      return { pcm, durationSec: pcm.length / 2 / TTS_SAMPLE_RATE };
    } catch (err) {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }
      console.warn("[tts:qwen] failed", err);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

/**
 * Synthesize one Indonesian utterance with the configured provider(s). Returns PCM
 * + duration, or null on any failure so the caller can fall back to silence.
 */
export async function synthesizeIndonesianSpeech(text: string): Promise<TtsResult | null> {
  const clean = (text || "").trim();
  if (!clean) return null;
  const candidates = await getTtsCandidates();
  for (const candidate of candidates) {
    let result: TtsResult | null = null;
    if (candidate.provider === "elevenlabs" && candidate.elKey) {
      result = await synthElevenLabs(clean, candidate.elKey, candidate.elVoice || EL_DEFAULT_VOICE);
    } else if (candidate.provider === "gemini" && candidate.geminiKey) {
      result = await synthGemini(clean, candidate.geminiKey);
    } else if (candidate.provider === "qwen" && candidate.qwenKey) {
      result = await synthQwen(clean, candidate.qwenKey);
    }
    if (result) return result;
  }
  return null;
}
