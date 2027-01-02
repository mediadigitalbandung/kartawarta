/**
 * YouTube Data API v3 Shorts Publisher + Settings Helper.
 *
 * Persists credentials & tokens in `system_settings["youtube_settings"]` (no Prisma migration).
 * Secrets (`clientSecret`, `accessToken`, `refreshToken`) are encrypted at rest with
 * AES-256-GCM (`v1:`) via `@/lib/crypto-secrets`.
 */

import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { prisma } from "@/lib/prisma";
import { decryptSecret, encryptSecret } from "@/lib/crypto-secrets";

export const YOUTUBE_SETTING_KEY = "youtube_settings";
const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const YOUTUBE_API_BASE = "https://www.googleapis.com/youtube/v3";
const YOUTUBE_UPLOAD_URL = "https://www.googleapis.com/upload/youtube/v3/videos";

export type YoutubePrivacy = "public" | "unlisted" | "private";

export interface YoutubeSettings {
  clientId: string;
  clientSecret: string; // encrypted in DB, plaintext in memory
  privacyStatus: YoutubePrivacy;
  categoryId: string; // "25" = News & Politics
  channelId: string | null;
  channelTitle: string | null;
  channelThumb: string | null;
  accessToken: string; // encrypted in DB, plaintext in memory
  refreshToken: string; // encrypted in DB, plaintext in memory
  expiresAt: string | null;
}

export const DEFAULT_YOUTUBE_SETTINGS: YoutubeSettings = {
  clientId: "",
  clientSecret: "",
  privacyStatus: "public",
  categoryId: "25",
  channelId: null,
  channelTitle: null,
  channelThumb: null,
  accessToken: "",
  refreshToken: "",
  expiresAt: null,
};

function safeDecrypt(val: string | null | undefined): string {
  if (!val) return "";
  try {
    return decryptSecret(val);
  } catch {
    return "";
  }
}

export function getYoutubeRedirectUri(): string {
  const base = (process.env.NEXT_PUBLIC_APP_URL || "https://kartawarta.com").replace(/\/+$/, "");
  const safeBase = /localhost|127\.0\.0\.1|nip\.io/.test(base) ? "https://kartawarta.com" : base;
  return `${safeBase}/api/youtube/oauth/callback`;
}

export async function getYoutubeSettings(): Promise<YoutubeSettings> {
  try {
    const row = await prisma.systemSetting.findUnique({
      where: { key: YOUTUBE_SETTING_KEY },
      select: { value: true },
    });
    if (!row?.value) return { ...DEFAULT_YOUTUBE_SETTINGS };
    const parsed = JSON.parse(row.value) as Partial<YoutubeSettings>;
    return {
      ...DEFAULT_YOUTUBE_SETTINGS,
      ...parsed,
      clientSecret: safeDecrypt(parsed.clientSecret),
      accessToken: safeDecrypt(parsed.accessToken),
      refreshToken: safeDecrypt(parsed.refreshToken),
    };
  } catch {
    return { ...DEFAULT_YOUTUBE_SETTINGS };
  }
}

export async function saveYoutubeSettings(
  patch: Partial<YoutubeSettings>,
): Promise<YoutubeSettings> {
  const current = await getYoutubeSettings();
  const nextPlain: YoutubeSettings = {
    ...current,
    ...patch,
    clientSecret: patch.clientSecret !== undefined ? patch.clientSecret : current.clientSecret,
    accessToken: patch.accessToken !== undefined ? patch.accessToken : current.accessToken,
    refreshToken: patch.refreshToken !== undefined ? patch.refreshToken : current.refreshToken,
  };
  const toStore: YoutubeSettings = {
    ...nextPlain,
    clientSecret: nextPlain.clientSecret ? encryptSecret(nextPlain.clientSecret) : "",
    accessToken: nextPlain.accessToken ? encryptSecret(nextPlain.accessToken) : "",
    refreshToken: nextPlain.refreshToken ? encryptSecret(nextPlain.refreshToken) : "",
  };
  await prisma.systemSetting.upsert({
    where: { key: YOUTUBE_SETTING_KEY },
    update: { value: JSON.stringify(toStore) },
    create: { key: YOUTUBE_SETTING_KEY, value: JSON.stringify(toStore) },
  });
  return nextPlain;
}

export function buildYoutubeAuthUrl(clientId: string, state: string): string {
  const u = new URL(GOOGLE_AUTH_URL);
  u.searchParams.set("client_id", clientId);
  u.searchParams.set("redirect_uri", getYoutubeRedirectUri());
  u.searchParams.set("response_type", "code");
  u.searchParams.set(
    "scope",
    "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly",
  );
  u.searchParams.set("access_type", "offline");
  u.searchParams.set("prompt", "consent");
  u.searchParams.set("include_granted_scopes", "true");
  u.searchParams.set("state", state);
  return u.toString();
}

export async function exchangeYoutubeCode(code: string): Promise<{
  access_token: string;
  refresh_token?: string;
  expires_in: number;
}> {
  const cfg = await getYoutubeSettings();
  if (!cfg.clientId || !cfg.clientSecret) {
    throw new Error("Google Client ID / Client Secret untuk YouTube belum dikonfigurasi.");
  }
  const body = new URLSearchParams({
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    code,
    grant_type: "authorization_code",
    redirect_uri: getYoutubeRedirectUri(),
  });
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(15_000),
  });
  const json = await res.json();
  if (!res.ok || !json?.access_token) {
    throw new Error(json?.error_description || json?.error || `Google OAuth HTTP ${res.status}`);
  }
  return json;
}

export async function fetchYoutubeChannelInfo(accessToken: string): Promise<{
  channelId: string;
  channelTitle: string;
  channelThumb: string | null;
}> {
  const res = await fetch(`${YOUTUBE_API_BASE}/channels?part=snippet&mine=true`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(15_000),
  });
  const json = await res.json();
  const ch = json?.items?.[0];
  if (!res.ok || !ch?.id) {
    throw new Error(
      json?.error?.message || "Channel YouTube tidak ditemukan pada akun Google ini.",
    );
  }
  return {
    channelId: String(ch.id),
    channelTitle: String(ch.snippet?.title || "YouTube Channel"),
    channelThumb: ch.snippet?.thumbnails?.default?.url
      ? String(ch.snippet.thumbnails.default.url)
      : null,
  };
}

export interface YoutubeChannelStats {
  subscriberCount: number;
  viewCount: number;
  videoCount: number;
}

/** Best-effort live channel statistics (subscribers, views, videos). */
export async function fetchYoutubeChannelStats(): Promise<YoutubeChannelStats | null> {
  try {
    const token = await getValidYoutubeAccessToken();
    const res = await fetch(`${YOUTUBE_API_BASE}/channels?part=statistics&mine=true`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(6_000),
    });
    if (!res.ok) return null;
    const json = await res.json();
    const st = json?.items?.[0]?.statistics;
    if (!st) return null;
    return {
      subscriberCount: Number(st.subscriberCount || 0),
      viewCount: Number(st.viewCount || 0),
      videoCount: Number(st.videoCount || 0),
    };
  } catch {
    return null;
  }
}

export async function getValidYoutubeAccessToken(): Promise<string> {
  const cfg = await getYoutubeSettings();
  if (!cfg.clientId || !cfg.clientSecret) {
    throw new Error(
      "YouTube Data API belum dikonfigurasi. Isi Google Client ID & Secret di /panel/tiktok/akun.",
    );
  }
  if (!cfg.refreshToken && !cfg.accessToken) {
    throw new Error(
      "Channel YouTube belum terhubung OAuth. Klik Hubungkan Channel YouTube di /panel/tiktok/akun.",
    );
  }

  const expiringSoon =
    !cfg.expiresAt || new Date(cfg.expiresAt).getTime() < Date.now() + 3 * 60 * 1000;
  if (!expiringSoon && cfg.accessToken) {
    return cfg.accessToken;
  }
  if (!cfg.refreshToken) {
    throw new Error("Token YouTube kedaluwarsa. Hubungkan ulang channel YouTube via OAuth.");
  }

  const body = new URLSearchParams({
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    refresh_token: cfg.refreshToken,
    grant_type: "refresh_token",
  });
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(15_000),
  });
  const json = await res.json();
  if (!res.ok || !json?.access_token) {
    throw new Error(
      json?.error_description || json?.error || "Gagal refresh token YouTube. Hubungkan ulang OAuth.",
    );
  }

  await saveYoutubeSettings({
    accessToken: String(json.access_token),
    expiresAt: new Date(Date.now() + (Number(json.expires_in) || 3600) * 1000).toISOString(),
  });
  return String(json.access_token);
}

export function resolveLocalVideoPath(outputUrl: string): string {
  const pathname = outputUrl.startsWith("http") ? new URL(outputUrl).pathname : outputUrl;
  const rel = decodeURIComponent(pathname.replace(/^\/+/, ""));
  if (!rel.startsWith("uploads/tiktok-videos/") && !rel.startsWith("uploads/social-reels/")) {
    throw new Error("Lokasi file video tidak valid untuk upload YouTube.");
  }
  const publicDir = path.resolve(process.cwd(), "public");
  const full = path.resolve(publicDir, rel);
  if (!full.startsWith(publicDir + path.sep) || !existsSync(full)) {
    throw new Error("File MP4 hasil render tidak ditemukan di server.");
  }
  return full;
}

export async function uploadYoutubeShort(params: {
  outputUrl: string;
  title: string;
  description: string;
  tags: string[];
  privacyStatus?: YoutubePrivacy;
  categoryId?: string;
}): Promise<{ videoId: string; url: string; privacyStatus: YoutubePrivacy }> {
  const cfg = await getYoutubeSettings();
  const accessToken = await getValidYoutubeAccessToken();
  const mp4Path = resolveLocalVideoPath(params.outputUrl);
  const fileBuf = await fs.readFile(mp4Path);

  const privacyStatus: YoutubePrivacy = params.privacyStatus || cfg.privacyStatus || "public";
  const categoryId = params.categoryId || cfg.categoryId || "25";

  // Ensure #Shorts appears in title (if space allows) & description so YouTube indexes as Short
  const cleanTitleBase = params.title.replace(/\s+/g, " ").trim().slice(0, 91);
  const title = /#shorts\b/i.test(cleanTitleBase)
    ? params.title.replace(/\s+/g, " ").trim().slice(0, 100)
    : `${cleanTitleBase} #Shorts`.slice(0, 100);

  const baseDesc = params.description.trim();
  const description = (
    /#shorts\b/i.test(baseDesc) ? baseDesc : `${baseDesc}\n\n#Shorts`
  ).slice(0, 4950);

  const cleanTags = Array.from(
    new Set(
      ["Shorts", "Kartawarta", ...params.tags]
        .map((t) => t.replace(/^#+/, "").trim())
        .filter((t) => t.length >= 2 && t.length <= 40),
    ),
  ).slice(0, 15);

  const metadata = {
    snippet: {
      title,
      description,
      tags: cleanTags,
      categoryId,
      defaultLanguage: "id",
      defaultAudioLanguage: "id",
    },
    status: {
      privacyStatus,
      selfDeclaredMadeForKids: false,
    },
  };

  // Step 1: initiate resumable upload session
  const initRes = await fetch(`${YOUTUBE_UPLOAD_URL}?uploadType=resumable&part=snippet,status`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Length": String(fileBuf.byteLength),
      "X-Upload-Content-Type": "video/mp4",
    },
    body: JSON.stringify(metadata),
    signal: AbortSignal.timeout(25_000),
  });
  if (!initRes.ok) {
    const errText = await initRes.text().catch(() => "");
    let msg = errText.slice(0, 240);
    try {
      const ej = JSON.parse(errText);
      msg = ej?.error?.message || msg;
    } catch {
      /* raw text */
    }
    throw new Error(`YouTube init upload HTTP ${initRes.status}: ${msg}`);
  }
  const uploadUrl = initRes.headers.get("location");
  if (!uploadUrl) {
    throw new Error("YouTube tidak mengembalikan URL upload resumable.");
  }

  // Step 2: PUT full MP4 bytes
  const putRes = await fetch(uploadUrl, {
    method: "PUT",
    headers: {
      "Content-Type": "video/mp4",
      "Content-Length": String(fileBuf.byteLength),
    },
    body: fileBuf,
    signal: AbortSignal.timeout(180_000),
  });
  const json = await putRes.json().catch(() => ({}));
  if (!putRes.ok || !json?.id) {
    const msg = json?.error?.message || `HTTP ${putRes.status}`;
    throw new Error(`Upload video YouTube gagal: ${msg}`);
  }

  const videoId = String(json.id);
  return {
    videoId,
    url: `https://youtube.com/shorts/${videoId}`,
    privacyStatus,
  };
}
