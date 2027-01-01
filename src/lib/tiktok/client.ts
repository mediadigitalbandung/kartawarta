/**
 * TikTok Developer API v2 Client + Settings + Anti-Ban Guard.
 *
 * Settings persist in `system_settings["tiktok_settings"]` (no Prisma migration).
 * Secrets (`clientSecret`, account `accessToken` / `refreshToken`) are encrypted
 * at rest using AES-256-GCM (`v1:`) via `@/lib/crypto-secrets`.
 *
 * Supports two publish modes:
 *   - "INBOX_DRAFT" (default): uploads to Creator Inbox (`video.upload`) so
 *     apps awaiting TikTok `video.publish` audit can still push drafts with
 *     1-tap publish inside the TikTok mobile app.
 *   - "DIRECT_POST": publishes directly (`video.publish`) once audited.
 *
 * Uses `FILE_UPLOAD` chunked PUT directly from local MP4 on disk so domain
 * ownership verification isn't required before testing.
 */

import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { prisma } from "@/lib/prisma";
import { decryptSecret, encryptSecret } from "@/lib/crypto-secrets";
import { composeFinalCaption } from "./specs";

export const TIKTOK_SETTING_KEY = "tiktok_settings";
const TIKTOK_AUTH_BASE = "https://www.tiktok.com/v2/auth/authorize/";
const TIKTOK_API_BASE = "https://open.tiktokapis.com/v2";
const CHUNK_SIZE = 10 * 1024 * 1024; // 10 MB per TikTok Media Transfer Guide

export interface TiktokSettings {
  clientKey: string;
  clientSecret: string; // encrypted in DB, plaintext in memory when returned by getTiktokSettings()
  publishMode: "INBOX_DRAFT" | "DIRECT_POST";
  privacyLevel: "PUBLIC_TO_EVERYONE" | "SELF_ONLY";
  autoDraftOnArticlePublish: boolean;
  defaultBgmUrl: string | null;
  enableTts: boolean;
  antiBanEnabled: boolean;
  maxPerHour: number;
  maxPerDay: number;
  minGapMinutes: number;
  quietHoursEnabled: boolean;
  quietStartHour: number;
  quietEndHour: number;
}

export const DEFAULT_TIKTOK_SETTINGS: TiktokSettings = {
  clientKey: "",
  clientSecret: "",
  publishMode: "INBOX_DRAFT",
  privacyLevel: "PUBLIC_TO_EVERYONE",
  autoDraftOnArticlePublish: false,
  defaultBgmUrl: null,
  enableTts: false,
  antiBanEnabled: true,
  maxPerHour: 1,
  maxPerDay: 4,
  minGapMinutes: 120,
  quietHoursEnabled: true,
  quietStartHour: 23,
  quietEndHour: 6,
};

function safeDecrypt(val: string | null | undefined): string {
  if (!val) return "";
  try {
    return decryptSecret(val);
  } catch {
    return "";
  }
}

export function getTiktokRedirectUri(): string {
  const base = (process.env.NEXT_PUBLIC_APP_URL || "https://kartawarta.com").replace(/\/+$/, "");
  const safeBase = /localhost|127\.0\.0\.1|nip\.io/.test(base) ? "https://kartawarta.com" : base;
  return `${safeBase}/api/tiktok/oauth/callback`;
}

export async function getTiktokSettings(): Promise<TiktokSettings> {
  try {
    const row = await prisma.systemSetting.findUnique({
      where: { key: TIKTOK_SETTING_KEY },
      select: { value: true },
    });
    if (!row?.value) return { ...DEFAULT_TIKTOK_SETTINGS };
    const parsed = JSON.parse(row.value) as Partial<TiktokSettings>;
    return {
      ...DEFAULT_TIKTOK_SETTINGS,
      ...parsed,
      clientSecret: safeDecrypt(parsed.clientSecret),
    };
  } catch {
    return { ...DEFAULT_TIKTOK_SETTINGS };
  }
}

export async function saveTiktokSettings(patch: Partial<TiktokSettings>): Promise<TiktokSettings> {
  const current = await getTiktokSettings();
  const nextPlain: TiktokSettings = {
    ...current,
    ...patch,
    clientSecret:
      patch.clientSecret !== undefined ? patch.clientSecret : current.clientSecret,
  };
  const toStore: TiktokSettings = {
    ...nextPlain,
    clientSecret: nextPlain.clientSecret ? encryptSecret(nextPlain.clientSecret) : "",
  };
  await prisma.systemSetting.upsert({
    where: { key: TIKTOK_SETTING_KEY },
    update: { value: JSON.stringify(toStore) },
    create: { key: TIKTOK_SETTING_KEY, value: JSON.stringify(toStore) },
  });
  return nextPlain;
}

// ── Rate-limit & Anti-ban Guard ───────────────────────────────────────────

function getCurrentWibHour(): number {
  const formatted = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Jakarta",
    hour: "numeric",
    hour12: false,
  }).format(new Date());
  const h = Number.parseInt(formatted, 10);
  return Number.isFinite(h) ? h % 24 : 0;
}

function isInsideQuietHours(hour: number, start: number, end: number): boolean {
  if (start === end) return false;
  if (start < end) return hour >= start && hour < end;
  return hour >= start || hour < end;
}

export async function getTiktokRateUsage(): Promise<{
  lastHour: number;
  last24h: number;
  lastPublishedAt: string | null;
}> {
  const nowMs = Date.now();
  const [lastHour, last24h, latest] = await Promise.all([
    prisma.tiktokContent.count({
      where: { status: "PUBLISHED", publishedAt: { gte: new Date(nowMs - 60 * 60 * 1000) } },
    }),
    prisma.tiktokContent.count({
      where: { status: "PUBLISHED", publishedAt: { gte: new Date(nowMs - 24 * 60 * 60 * 1000) } },
    }),
    prisma.tiktokContent.findFirst({
      where: { status: "PUBLISHED", publishedAt: { not: null } },
      orderBy: { publishedAt: "desc" },
      select: { publishedAt: true },
    }),
  ]);
  return {
    lastHour,
    last24h,
    lastPublishedAt: latest?.publishedAt ? latest.publishedAt.toISOString() : null,
  };
}

export async function checkTiktokAntiBanGuard(): Promise<{
  allowed: boolean;
  reason?: string;
}> {
  const cfg = await getTiktokSettings();
  if (!cfg.antiBanEnabled) return { allowed: true };

  if (cfg.quietHoursEnabled) {
    const wibHour = getCurrentWibHour();
    if (isInsideQuietHours(wibHour, cfg.quietStartHour, cfg.quietEndHour)) {
      return {
        allowed: false,
        reason: `Anti-ban TikTok jam tenang aktif (${String(cfg.quietStartHour).padStart(2, "0")}:00–${String(cfg.quietEndHour).padStart(2, "0")}:00 WIB).`,
      };
    }
  }

  const usage = await getTiktokRateUsage();
  if (cfg.minGapMinutes > 0 && usage.lastPublishedAt) {
    const elapsedMin = Math.floor((Date.now() - new Date(usage.lastPublishedAt).getTime()) / 60000);
    if (elapsedMin < cfg.minGapMinutes) {
      return {
        allowed: false,
        reason: `Anti-ban jeda minimum TikTok: baru ${elapsedMin} mnt sejak post terakhir (min ${cfg.minGapMinutes} mnt).`,
      };
    }
  }
  if (usage.lastHour >= cfg.maxPerHour) {
    return {
      allowed: false,
      reason: `Anti-ban batas per jam TikTok tercapai (${usage.lastHour}/${cfg.maxPerHour}).`,
    };
  }
  if (usage.last24h >= cfg.maxPerDay) {
    return {
      allowed: false,
      reason: `Anti-ban batas 24 jam TikTok tercapai (${usage.last24h}/${cfg.maxPerDay}).`,
    };
  }

  return { allowed: true };
}

// ── OAuth v2 Helpers ──────────────────────────────────────────────────────

export function buildTiktokAuthUrl(clientKey: string, state: string, publishMode: "INBOX_DRAFT" | "DIRECT_POST"): string {
  const scopes =
    publishMode === "DIRECT_POST"
      ? "user.info.basic,video.upload,video.publish"
      : "user.info.basic,video.upload";
  const url = new URL(TIKTOK_AUTH_BASE);
  url.searchParams.set("client_key", clientKey);
  url.searchParams.set("scope", scopes);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", getTiktokRedirectUri());
  url.searchParams.set("state", state);
  return url.toString();
}

export interface TiktokTokenResponse {
  open_id: string;
  scope: string;
  access_token: string;
  expires_in: number;
  refresh_token: string;
  refresh_expires_in?: number;
}

export async function exchangeTiktokCode(code: string): Promise<TiktokTokenResponse> {
  const cfg = await getTiktokSettings();
  if (!cfg.clientKey || !cfg.clientSecret) {
    throw new Error("TikTok Client Key / Client Secret belum dikonfigurasi.");
  }

  const body = new URLSearchParams({
    client_key: cfg.clientKey,
    client_secret: cfg.clientSecret,
    code,
    grant_type: "authorization_code",
    redirect_uri: getTiktokRedirectUri(),
  });
  const res = await fetch(`${TIKTOK_API_BASE}/oauth/token/`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(15000),
  });
  const json = await res.json();
  if (!res.ok || !json?.access_token) {
    throw new Error(json?.error_description || json?.error || `TikTok OAuth HTTP ${res.status}`);
  }
  return json as TiktokTokenResponse;
}

export async function fetchTiktokUserInfo(accessToken: string): Promise<{
  openId: string;
  displayName: string;
  avatarUrl: string | null;
  username?: string;
}> {
  const res = await fetch(
    `${TIKTOK_API_BASE}/user/info/?fields=open_id,display_name,avatar_url`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(15000),
    },
  );
  const json = await res.json();
  const user = json?.data?.user;
  if (!res.ok || !user?.open_id) {
    throw new Error(json?.error?.message || `Gagal memuat profil TikTok (HTTP ${res.status})`);
  }
  return {
    openId: String(user.open_id),
    displayName: String(user.display_name || "TikTok Account"),
    avatarUrl: user.avatar_url ? String(user.avatar_url) : null,
  };
}

export async function getValidAccountAccessToken(accountId: string): Promise<string> {
  const account = await prisma.tiktokAccount.findUnique({ where: { id: accountId } });
  if (!account) throw new Error("Akun TikTok tidak ditemukan");
  if (!account.accessToken) {
    throw new Error("Akun TikTok belum terhubung OAuth. Klik Hubungkan via OAuth di halaman Akun TikTok.");
  }

  const plainAccess = safeDecrypt(account.accessToken);
  const expiringSoon =
    account.expiresAt && account.expiresAt.getTime() < Date.now() + 5 * 60 * 1000;

  if (!expiringSoon && plainAccess) return plainAccess;

  const plainRefresh = safeDecrypt(account.refreshToken);
  if (!plainRefresh) {
    await prisma.tiktokAccount.update({
      where: { id: account.id },
      data: { status: "TOKEN_EXPIRED" },
    });
    throw new Error("Token TikTok kedaluwarsa. Silakan hubungkan ulang akun via OAuth.");
  }

  const cfg = await getTiktokSettings();
  const body = new URLSearchParams({
    client_key: cfg.clientKey,
    client_secret: cfg.clientSecret,
    grant_type: "refresh_token",
    refresh_token: plainRefresh,
  });
  const res = await fetch(`${TIKTOK_API_BASE}/oauth/token/`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(15000),
  });
  const json = await res.json();
  if (!res.ok || !json?.access_token) {
    await prisma.tiktokAccount.update({
      where: { id: account.id },
      data: { status: "TOKEN_EXPIRED" },
    });
    throw new Error(json?.error_description || "Gagal refresh token TikTok.");
  }

  await prisma.tiktokAccount.update({
    where: { id: account.id },
    data: {
      accessToken: encryptSecret(json.access_token),
      refreshToken: json.refresh_token ? encryptSecret(json.refresh_token) : account.refreshToken,
      expiresAt: new Date(Date.now() + (Number(json.expires_in) || 86400) * 1000),
      status: "CONNECTED",
    },
  });

  return String(json.access_token);
}

// ── Content Posting API v2 ────────────────────────────────────────────────

function resolveOutputMp4Path(outputUrl: string): string {
  const pathname = outputUrl.startsWith("http") ? new URL(outputUrl).pathname : outputUrl;
  const rel = decodeURIComponent(pathname.replace(/^\/+/, ""));
  if (!rel.startsWith("uploads/tiktok-videos/") && !rel.startsWith("uploads/social-reels/")) {
    throw new Error("Lokasi file video tidak valid untuk upload TikTok.");
  }
  const publicDir = path.resolve(process.cwd(), "public");
  const full = path.resolve(publicDir, rel);
  if (!full.startsWith(publicDir + path.sep) || !existsSync(full)) {
    throw new Error("File MP4 hasil render tidak ditemukan di server. Silakan render ulang.");
  }
  return full;
}

export async function publishTiktokContent(
  contentId: string,
  opts?: { bypassAntiBan?: boolean },
): Promise<{
  publishId: string;
  mode: "INBOX_DRAFT" | "DIRECT_POST";
  status: "PUBLISHED";
}> {
  const content = await prisma.tiktokContent.findUnique({ where: { id: contentId } });
  if (!content) throw new Error("Konten TikTok tidak ditemukan");
  if (!content.outputUrl) {
    throw new Error("Video belum dirender. Klik Render Video terlebih dahulu.");
  }
  if (!content.accountId) {
    throw new Error("Pilih akun TikTok terlebih dahulu di tab Publikasi.");
  }

  const cfg = await getTiktokSettings();
  if (!cfg.clientKey || !cfg.clientSecret) {
    throw new Error(
      "TikTok Developer API belum dikonfigurasi (Client Key / Secret kosong). Atur di /panel/tiktok/akun atau unduh MP4 untuk upload manual.",
    );
  }

  if (!opts?.bypassAntiBan) {
    const guard = await checkTiktokAntiBanGuard();
    if (!guard.allowed) throw new Error(guard.reason || "Ditahan oleh proteksi anti-ban TikTok.");
  }

  const mp4Path = resolveOutputMp4Path(content.outputUrl);
  const fileBuf = await fs.readFile(mp4Path);
  const videoSize = fileBuf.byteLength;
  // TikTok Content Posting API v2 Media Transfer Guide:
  // - Single chunk allowed up to 64 MB (chunk_size = video_size, total_chunk_count = 1)
  // - For multi-chunk (>64 MB): total_chunk_count MUST be Math.floor(video_size / chunk_size),
  //   and the final chunk absorbs the trailing remainder bytes.
  const SINGLE_CHUNK_MAX = 64 * 1024 * 1024;
  const useSingleChunk = videoSize <= SINGLE_CHUNK_MAX;
  const chunkSize = useSingleChunk ? videoSize : CHUNK_SIZE;
  const chunkCount = useSingleChunk ? 1 : Math.max(1, Math.floor(videoSize / chunkSize));

  const accessToken = await getValidAccountAccessToken(content.accountId);
  const caption = composeFinalCaption(content.caption, content.hashtags);

  await prisma.tiktokContent.update({
    where: { id: content.id },
    data: { status: "PUBLISHING", publishError: null },
  });

  try {
    const endpoint =
      cfg.publishMode === "DIRECT_POST"
        ? `${TIKTOK_API_BASE}/post/publish/video/init/`
        : `${TIKTOK_API_BASE}/post/publish/inbox/video/init/`;

    const initBody =
      cfg.publishMode === "DIRECT_POST"
        ? {
            post_info: {
              title: caption,
              privacy_level: cfg.privacyLevel,
              disable_duet: false,
              disable_comment: false,
              disable_stitch: false,
            },
            source_info: {
              source: "FILE_UPLOAD",
              video_size: videoSize,
              chunk_size: chunkSize,
              total_chunk_count: chunkCount,
            },
          }
        : {
            source_info: {
              source: "FILE_UPLOAD",
              video_size: videoSize,
              chunk_size: chunkSize,
              total_chunk_count: chunkCount,
            },
          };

    const initRes = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json; charset=UTF-8",
      },
      body: JSON.stringify(initBody),
      signal: AbortSignal.timeout(20000),
    });
    const initJson = await initRes.json();
    const publishId = initJson?.data?.publish_id as string | undefined;
    const uploadUrl = initJson?.data?.upload_url as string | undefined;

    if (!initRes.ok || !publishId || !uploadUrl || (initJson?.error?.code && initJson.error.code !== "ok")) {
      throw new Error(initJson?.error?.message || `TikTok init gagal (HTTP ${initRes.status})`);
    }

    // Stream chunked PUT uploads
    for (let i = 0; i < chunkCount; i++) {
      const start = i * chunkSize;
      const end = i === chunkCount - 1 ? videoSize : Math.min(videoSize, start + chunkSize);
      const slice = fileBuf.subarray(start, end);
      const putRes = await fetch(uploadUrl, {
        method: "PUT",
        headers: {
          "Content-Type": "video/mp4",
          "Content-Length": String(slice.byteLength),
          "Content-Range": `bytes ${start}-${end - 1}/${videoSize}`,
        },
        body: slice,
        signal: AbortSignal.timeout(120000),
      });
      if (!putRes.ok) {
        throw new Error(`Upload chunk ${i + 1}/${chunkCount} gagal (HTTP ${putRes.status})`);
      }
    }

    await prisma.tiktokContent.update({
      where: { id: content.id },
      data: {
        status: "PUBLISHED",
        platformPostId: publishId,
        publishedAt: new Date(),
        publishError: null,
      },
    });

    return { publishId, mode: cfg.publishMode, status: "PUBLISHED" };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await prisma.tiktokContent.update({
      where: { id: content.id },
      data: {
        status: "PUBLISH_FAILED",
        publishError: message.slice(0, 1500),
      },
    });
    throw err;
  }
}
