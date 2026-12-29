/**
 * "Smart" clip selection over a timestamped transcript.
 *
 * The LLM is the brain that picks which moments of a long video make good
 * short clips. To keep it reliable we NEVER let the model emit raw timestamps
 * (they hallucinate / mis-sum). Instead we feed NUMBERED transcript segments
 * and ask for INDEX ranges; we map indices → real seconds in code here.
 *
 * Pure functions only (prompt building, parsing, validation, index→time
 * mapping). The actual callAI() invocation + silence-snapping live in the
 * worker; this module is fully unit-testable without any I/O.
 */

import {
  TIKTOK_SLOT_DURATION_MAX_MS,
  TIKTOK_SLOT_DURATION_MIN_MS,
} from "@/lib/tiktok/specs";

/** One numbered transcript segment (seconds). */
export interface TranscriptSegment {
  idx: number;
  start: number; // seconds
  end: number; // seconds
  text: string;
}

/** Raw shape the model returns (before validation). */
export interface RawClipChoice {
  segmentStartIdx: number;
  segmentEndIdx: number;
  hookCaption: string;
  viralityScore: number;
  summary?: string;
  coherent?: boolean;
  reason?: string;
}

/** Validated, time-resolved clip ready to become a TiktokMediaSlot. */
export interface ClipPlan {
  startMs: number;
  endMs: number;
  durationMs: number;
  hookCaption: string;
  summary?: string;
  score: number; // 0..100
  reason: string;
}

export interface ClipSelectionOptions {
  /** How many clips to aim for. */
  count: number;
  /** Min/max clip length in seconds (defaults clamp to TikTok slot limits). */
  minSec?: number;
  maxSec?: number;
  /** Language of captions the model should write (default Indonesian). */
  lang?: string;
  /** Optional context to bias selection (e.g. the video title). */
  videoTitle?: string;
  /** Hard cap on returned clips (defaults to `count`). */
  maxClips?: number;
  /** Snap endMs back to the last complete segment boundary instead of hard-chopping mid-sentence. */
  snapToSegmentBoundary?: boolean;
  /** Reject weak/filler/anomaly clips (low score or tiny word count). */
  strictCoherence?: boolean;
  /** Minimum virality/coherence score when strictCoherence is enabled (default 55). */
  minScore?: number;
}

const HARD_MIN_MS = TIKTOK_SLOT_DURATION_MIN_MS; // 500
const DEFAULT_HARD_MAX_MS = TIKTOK_SLOT_DURATION_MAX_MS; // 30000
const EXTENDED_HARD_MAX_MS = 60_000; // standalone TikTok news clips up to 60s

/**
 * System + user prompt for the selection call. The system prompt forces a
 * strict JSON contract so parseClipSelection() is robust.
 */
export function buildClipSelectionPrompt(
  segments: TranscriptSegment[],
  opts: ClipSelectionOptions,
): { system: string; user: string } {
  const lang = opts.lang || "Indonesia";
  const minSec = opts.minSec ?? Math.ceil(HARD_MIN_MS / 1000);
  const maxSec = opts.maxSec ?? Math.floor(DEFAULT_HARD_MAX_MS / 1000);

  const system = [
    `Kamu adalah editor video berita senior Kartawarta. Tugasmu memilih ${opts.count} potongan PALING NYAMBUNG, INFORMATIF, dan UTUH dari transkrip video untuk dijadikan video berita pendek TikTok.`,
    `ATURAN KETAT (ANTI-ANOMALI & WAJIB NYAMBUNG):`,
    `1. Setiap klip WAJIB berdiri sendiri (self-contained): punya pembuka/hook jelas, fakta/penjelasan inti, dan akhir kalimat yang tuntas — TIDAK terpotong di tengah gagasan.`,
    `2. JANGAN mulai di tengah kalimat atau kata sambung menggantung (seperti "dan...", "tapi...", "jadi itu tadi...", "nah kalau itu...").`,
    `3. TOLAK & LEWATI bagian tidak penting: salam pembuka/penutup kanal ("halo guys", "jangan lupa subscribe"), sponsor/iklan, basa-basi, tawa kosong, jeda panjang, atau potongan yang membingungkan tanpa konteks.`,
    `4. Setiap klip berdurasi antara ${minSec} dan ${maxSec} detik. Jika lebih baik 0–1 klip daripada memaksakan klip jelek/anomali, pilih hanya yang benar-benar layak.`,
    `5. JANGAN mengarang timestamp. Rujuk HANYA nomor segmen [idx] yang diberikan.`,
    `6. Tulis hookCaption dalam Bahasa ${lang} (maks ~110 karakter, gaya headline berita yang menarik & faktual) dan summary (1 kalimat ringkasan fakta yang benar-benar diucapkan dalam klip).`,
    `Balas HANYA JSON valid (tanpa markdown, tanpa teks di luar JSON) dengan bentuk:`,
    `{"clips":[{"segmentStartIdx":<int>,"segmentEndIdx":<int>,"hookCaption":"<string>","summary":"<string>","viralityScore":<0-100>,"coherent":<true|false>,"reason":"<maks 10 kata alasan nyambung>"}]}`,
  ].join("\n");

  const lines: string[] = [];
  if (opts.videoTitle) lines.push(`Judul video: ${opts.videoTitle}`, "");
  lines.push("Transkrip bernomor (idx | mm:ss | teks):");
  for (const s of segments) {
    lines.push(`[${s.idx}] ${fmtClock(s.start)} ${s.text}`);
  }
  lines.push("", `Pilih ${opts.count} klip terbaik. Balas JSON sesuai skema.`);

  return { system, user: lines.join("\n") };
}

function fmtClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

/**
 * Tolerant parse of the model's reply. Strips markdown code fences and any
 * prose around the JSON object, then validates the basic shape. Returns [] on
 * anything unparseable rather than throwing.
 */
export function parseClipSelection(text: string): RawClipChoice[] {
  if (!text) return [];
  let body = text.trim();

  // Strip ```json ... ``` fences if present.
  const fence = body.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) body = fence[1].trim();

  // Narrow to the outermost {...} if there's leading/trailing prose.
  const first = body.indexOf("{");
  const last = body.lastIndexOf("}");
  if (first === -1 || last === -1 || last <= first) return [];
  body = body.slice(first, last + 1);

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return [];
  }

  const clips = (parsed as { clips?: unknown })?.clips;
  if (!Array.isArray(clips)) return [];

  const out: RawClipChoice[] = [];
  for (const c of clips) {
    if (!c || typeof c !== "object") continue;
    const o = c as Record<string, unknown>;
    const segmentStartIdx = Number(o.segmentStartIdx);
    const segmentEndIdx = Number(o.segmentEndIdx);
    const hookCaption = typeof o.hookCaption === "string" ? o.hookCaption.trim() : "";
    const viralityScore = Number(o.viralityScore);
    if (!Number.isFinite(segmentStartIdx) || !Number.isFinite(segmentEndIdx)) continue;
    out.push({
      segmentStartIdx: Math.trunc(segmentStartIdx),
      segmentEndIdx: Math.trunc(segmentEndIdx),
      hookCaption,
      viralityScore: Number.isFinite(viralityScore) ? viralityScore : 0,
      summary: typeof o.summary === "string" ? o.summary.trim() : "",
      coherent: typeof o.coherent === "boolean" ? o.coherent : undefined,
      reason: typeof o.reason === "string" ? o.reason.trim() : "",
    });
  }
  return out;
}

/**
 * Map model index-ranges onto real timestamps, clamp to TikTok slot bounds,
 * drop invalid / empty / overlapping picks, sort by score, and cap to count.
 *
 * `maxClips` defaults to opts.count. Overlap is resolved greedily by score
 * (higher score wins; later overlapping picks are dropped).
 */
export function validateAndMapClips(
  raw: RawClipChoice[],
  segments: TranscriptSegment[],
  opts: ClipSelectionOptions,
): ClipPlan[] {
  if (!segments.length) return [];
  const byIdx = new Map<number, TranscriptSegment>();
  for (const s of segments) byIdx.set(s.idx, s);

  const minMs = Math.max(HARD_MIN_MS, (opts.minSec ?? 0) * 1000 || HARD_MIN_MS);
  const requestedMaxMs = opts.maxSec ? Math.min(EXTENDED_HARD_MAX_MS, opts.maxSec * 1000) : DEFAULT_HARD_MAX_MS;
  const maxMs = Math.max(minMs, requestedMaxMs);
  const minScore = opts.strictCoherence ? (opts.minScore ?? 55) : 0;

  const candidates: ClipPlan[] = [];
  for (const c of raw) {
    // Respect explicit AI coherence rejection
    if (c.coherent === false) continue;

    const lo = Math.min(c.segmentStartIdx, c.segmentEndIdx);
    const hi = Math.max(c.segmentStartIdx, c.segmentEndIdx);
    const startSeg = byIdx.get(lo);
    const endSeg = byIdx.get(hi);
    if (!startSeg || !endSeg) continue;
    if (!c.hookCaption) continue;

    const score = Math.max(0, Math.min(100, Math.round(c.viralityScore)));
    if (score < minScore) continue;

    const startMs = Math.round(startSeg.start * 1000);
    let endMs = Math.round(endSeg.end * 1000);
    if (endMs <= startMs) continue;

    let finalEndIdx = hi;
    let durationMs = endMs - startMs;
    if (durationMs > maxMs) {
      if (opts.snapToSegmentBoundary) {
        // Snap back to the LAST complete segment end inside maxMs (never cut mid-sentence!)
        let snappedEndMs = startMs;
        let snappedIdx = lo;
        for (let k = hi; k >= lo; k--) {
          const seg = byIdx.get(k);
          if (!seg) continue;
          const candidateEnd = Math.round(seg.end * 1000);
          if (candidateEnd - startMs <= maxMs && candidateEnd > startMs) {
            snappedEndMs = candidateEnd;
            snappedIdx = k;
            break;
          }
        }
        if (snappedEndMs > startMs) {
          endMs = snappedEndMs;
          finalEndIdx = snappedIdx;
          durationMs = endMs - startMs;
        } else {
          endMs = startMs + maxMs;
          durationMs = maxMs;
        }
      } else {
        endMs = startMs + maxMs;
        durationMs = maxMs;
      }
    }
    if (durationMs < minMs) continue; // too short to be a clip

    if (opts.strictCoherence) {
      // Reject empty/noise segments (e.g., music-only or single filler word)
      const spokenWords: string[] = [];
      for (let k = lo; k <= finalEndIdx; k++) {
        const seg = byIdx.get(k);
        if (seg?.text) spokenWords.push(...seg.text.trim().split(/\s+/).filter(Boolean));
      }
      if (spokenWords.length < 10) continue;
    }

    candidates.push({
      startMs,
      endMs,
      durationMs,
      hookCaption: c.hookCaption.slice(0, 150),
      summary: c.summary ? c.summary.slice(0, 320) : undefined,
      score,
      reason: c.reason || "",
    });
  }

  // Sort by score desc, then earlier start.
  candidates.sort((a, b) => b.score - a.score || a.startMs - b.startMs);

  // Greedy de-overlap.
  const chosen: ClipPlan[] = [];
  const maxClips = Math.max(1, opts.maxClips ?? opts.count);
  for (const cand of candidates) {
    if (chosen.length >= maxClips) break;
    const overlaps = chosen.some(
      (k) => cand.startMs < k.endMs && k.startMs < cand.endMs,
    );
    if (overlaps) continue;
    chosen.push(cand);
  }

  // Return in chronological order for a natural review experience.
  chosen.sort((a, b) => a.startMs - b.startMs);
  return chosen;
}

/**
 * Partition segments into time-contiguous chunks whose serialized prompt size
 * stays under `charBudget`. Long videos ("video panjang" is the stated use
 * case) are selected chunk-by-chunk so a single prompt never overflows the
 * model context (esp. the smaller DeepSeek fallback window) or the per-call
 * timeout. Chunks are time-disjoint, so clips from different chunks cannot
 * overlap and merge by simple concatenation + global score-cap.
 */
export function chunkSegments(
  segments: TranscriptSegment[],
  charBudget = 28000,
): TranscriptSegment[][] {
  const chunks: TranscriptSegment[][] = [];
  let cur: TranscriptSegment[] = [];
  let size = 0;
  for (const s of segments) {
    const lineLen = (s.text?.length ?? 0) + 16; // "[idx] mm:ss " overhead
    if (cur.length && size + lineLen > charBudget) {
      chunks.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(s);
    size += lineLen;
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

/**
 * Merge per-chunk clip plans into a final global set: highest score first,
 * capped to `count`, returned chronologically. Chunks are time-disjoint so no
 * cross-chunk overlap is possible.
 */
export function mergeClipPlans(plans: ClipPlan[], count: number): ClipPlan[] {
  const top = [...plans].sort((a, b) => b.score - a.score).slice(0, Math.max(1, count));
  top.sort((a, b) => a.startMs - b.startMs);
  return top;
}
