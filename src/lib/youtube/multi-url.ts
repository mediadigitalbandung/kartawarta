/**
 * Safe multi-platform video URL validation & classification for the Video Clipper.
 *
 * Accepts:
 *   - YouTube (watch, youtu.be, shorts, live, embed)
 *   - TikTok, Instagram Reels/Video, Facebook Video, X/Twitter, Vimeo
 *   - Direct MP4/WebM/MOV links on public hosts
 *
 * Security guardrails:
 *   - Only http/https schemes
 *   - Blocks localhost, loopback, private RFC1918, link-local, and raw IP hosts (SSRF protection)
 *   - Generates deterministic dedup IDs for YoutubeClipJob.sourceVideoId (@unique)
 */

import crypto from "node:crypto";
import { canonicalYouTubeUrl, extractYouTubeId } from "./video-url";

export type VideoPlatform =
  | "YOUTUBE"
  | "YOUTUBE_SHORTS"
  | "TIKTOK"
  | "INSTAGRAM"
  | "FACEBOOK"
  | "TWITTER"
  | "VIMEO"
  | "DIRECT_VIDEO"
  | "OTHER";

export interface ParsedVideoUrl {
  url: string;
  canonicalUrl: string;
  sourceVideoId: string;
  platform: VideoPlatform;
  platformLabel: string;
  defaultSourceCredit: string;
}

const PRIVATE_IP_RE =
  /^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[0-1])\.)/;
const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;

export function isBlockedHost(hostname: string): boolean {
  const h = hostname.toLowerCase().trim();
  if (!h) return true;
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local")) return true;
  if (h === "::1" || h.startsWith("[") || h.includes(":")) return true; // block raw IPv6
  if (PRIVATE_IP_RE.test(h)) return true;
  if (IPV4_RE.test(h)) return true; // block raw IPv4 literals
  return false;
}

export function detectVideoPlatform(url: URL): {
  platform: VideoPlatform;
  label: string;
  credit: string;
} {
  const h = url.hostname.toLowerCase().replace(/^www\.|^m\./, "");
  const p = url.pathname.toLowerCase();

  if (h === "youtube.com" || h === "youtu.be" || h === "music.youtube.com") {
    if (p.includes("/shorts/")) {
      return { platform: "YOUTUBE_SHORTS", label: "YouTube Shorts", credit: "YouTube Shorts" };
    }
    return { platform: "YOUTUBE", label: "YouTube", credit: "YouTube" };
  }
  if (h.endsWith("tiktok.com")) {
    return { platform: "TIKTOK", label: "TikTok", credit: "TikTok" };
  }
  if (h.endsWith("instagram.com")) {
    return { platform: "INSTAGRAM", label: "Instagram", credit: "Instagram" };
  }
  if (h.endsWith("facebook.com") || h === "fb.watch") {
    return { platform: "FACEBOOK", label: "Facebook Video", credit: "Facebook" };
  }
  if (h === "x.com" || h === "twitter.com") {
    return { platform: "TWITTER", label: "X / Twitter", credit: "X" };
  }
  if (h.endsWith("vimeo.com")) {
    return { platform: "VIMEO", label: "Vimeo", credit: "Vimeo" };
  }
  if (/\.(mp4|webm|mov|m3u8)(\?|$)/i.test(url.pathname + url.search)) {
    return { platform: "DIRECT_VIDEO", label: "Video Langsung (MP4)", credit: h };
  }
  return { platform: "OTHER", label: "Link Video Web", credit: h };
}

/**
 * Validate and normalize any supported public video URL.
 * Throws nothing; returns null if invalid or blocked.
 */
export function parseClipSourceUrl(input: string): ParsedVideoUrl | null {
  if (!input || typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > 1000) return null;

  // Bare 11-char YouTube ID still supported
  const bareYt = extractYouTubeId(trimmed);
  if (bareYt && !trimmed.includes("://")) {
    return {
      url: canonicalYouTubeUrl(bareYt),
      canonicalUrl: canonicalYouTubeUrl(bareYt),
      sourceVideoId: bareYt,
      platform: "YOUTUBE",
      platformLabel: "YouTube",
      defaultSourceCredit: "YouTube",
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  if (isBlockedHost(parsed.hostname)) return null;

  // Prefer canonical YouTube ID for YouTube URLs
  const ytId = extractYouTubeId(trimmed);
  const info = detectVideoPlatform(parsed);
  if (ytId) {
    return {
      url: trimmed,
      canonicalUrl: canonicalYouTubeUrl(ytId),
      sourceVideoId: ytId,
      platform: info.platform,
      platformLabel: info.label,
      defaultSourceCredit: info.credit,
    };
  }

  const normalized = parsed.toString();
  const hash = crypto.createHash("sha256").update(normalized).digest("hex").slice(0, 14);
  const prefix = info.platform.toLowerCase().slice(0, 6);

  return {
    url: normalized,
    canonicalUrl: normalized,
    sourceVideoId: `${prefix}_${hash}`,
    platform: info.platform,
    platformLabel: info.label,
    defaultSourceCredit: info.credit,
  };
}
