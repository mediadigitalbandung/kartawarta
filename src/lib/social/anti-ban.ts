import { prisma } from "@/lib/prisma";
import type { Platform } from "./types";

export interface AntiBanSettings {
  enabled: boolean;
  igMaxPerHour: number;
  igMaxPerDay: number;
  igMinGapMinutes: number;
  fbMaxPerHour: number;
  fbMaxPerDay: number;
  fbMinGapMinutes: number;
  threadsMaxPerHour: number;
  threadsMaxPerDay: number;
  threadsMinGapMinutes: number;
  quietHoursEnabled: boolean;
  quietStartHour: number; // 0-23 WIB (Asia/Jakarta)
  quietEndHour: number;   // 0-23 WIB (Asia/Jakarta)
  actionOnLimit: "DRAFT" | "SKIP";
}

export const ANTI_BAN_SETTING_KEY = "social_anti_ban_settings";
export const META_TOKEN_COOLDOWN_KEY = "social_meta_token_cooldown";

interface TokenCooldownEntry {
  until: string;
  reason: string;
  updatedAt: string;
}

type TokenCooldownMap = Partial<Record<"INSTAGRAM" | "FACEBOOK" | "THREADS", TokenCooldownEntry>>;

async function readCooldownMap(): Promise<TokenCooldownMap> {
  try {
    const row = await prisma.systemSetting.findUnique({
      where: { key: META_TOKEN_COOLDOWN_KEY },
      select: { value: true },
    });
    if (!row?.value) return {};
    return JSON.parse(row.value) as TokenCooldownMap;
  } catch {
    return {};
  }
}

export async function getMetaTokenCooldown(
  platform: Platform,
): Promise<{ active: boolean; until?: string; reason?: string }> {
  if (platform !== "INSTAGRAM" && platform !== "FACEBOOK" && platform !== "THREADS") {
    return { active: false };
  }
  const map = await readCooldownMap();
  const entry = map[platform];
  if (!entry?.until) return { active: false };
  const untilMs = new Date(entry.until).getTime();
  if (!Number.isFinite(untilMs) || untilMs <= Date.now()) return { active: false };
  return { active: true, until: entry.until, reason: entry.reason };
}

export async function setMetaTokenCooldown(
  platform: Platform,
  reason: string,
  hours = 6,
): Promise<void> {
  if (platform !== "INSTAGRAM" && platform !== "FACEBOOK" && platform !== "THREADS") return;
  try {
    const map = await readCooldownMap();
    const now = new Date();
    map[platform] = {
      until: new Date(now.getTime() + hours * 60 * 60 * 1000).toISOString(),
      reason: reason.slice(0, 240),
      updatedAt: now.toISOString(),
    };
    await prisma.systemSetting.upsert({
      where: { key: META_TOKEN_COOLDOWN_KEY },
      update: { value: JSON.stringify(map) },
      create: { key: META_TOKEN_COOLDOWN_KEY, value: JSON.stringify(map) },
    });
  } catch {
    // Non-fatal
  }
}

export async function clearMetaTokenCooldown(platform: Platform): Promise<void> {
  if (platform !== "INSTAGRAM" && platform !== "FACEBOOK" && platform !== "THREADS") return;
  try {
    const map = await readCooldownMap();
    if (!map[platform]) return;
    delete map[platform];
    await prisma.systemSetting.upsert({
      where: { key: META_TOKEN_COOLDOWN_KEY },
      update: { value: JSON.stringify(map) },
      create: { key: META_TOKEN_COOLDOWN_KEY, value: JSON.stringify(map) },
    });
  } catch {
    // Non-fatal
  }
}

async function getFacebookWriteMultiplier(): Promise<number> {
  try {
    const fb = await prisma.facebookSettings.findUnique({
      where: { id: "global" },
      select: { postMode: true },
    });
    return fb?.postMode === "both" ? 2 : 1;
  } catch {
    return 1;
  }
}

export const DEFAULT_ANTI_BAN: AntiBanSettings = {
  enabled: true,
  igMaxPerHour: 5,
  igMaxPerDay: 40,
  igMinGapMinutes: 10,
  fbMaxPerHour: 6,
  fbMaxPerDay: 45,
  fbMinGapMinutes: 10,
  threadsMaxPerHour: 5,
  threadsMaxPerDay: 30,
  threadsMinGapMinutes: 10,
  quietHoursEnabled: true,
  quietStartHour: 23,
  quietEndHour: 6,
  actionOnLimit: "DRAFT",
};

export interface PlatformRateUsage {
  lastHour: number;
  last24h: number;
  lastPublishedAt: string | null;
}

export async function getAntiBanSettings(): Promise<AntiBanSettings> {
  try {
    const row = await prisma.systemSetting.findUnique({
      where: { key: ANTI_BAN_SETTING_KEY },
      select: { value: true },
    });
    if (!row?.value) return { ...DEFAULT_ANTI_BAN };
    const parsed = JSON.parse(row.value) as Partial<AntiBanSettings>;
    return { ...DEFAULT_ANTI_BAN, ...parsed };
  } catch {
    return { ...DEFAULT_ANTI_BAN };
  }
}

export async function getSocialRateUsage(): Promise<Record<"INSTAGRAM" | "FACEBOOK" | "THREADS", PlatformRateUsage>> {
  const nowMs = Date.now();
  const hourAgo = new Date(nowMs - 60 * 60 * 1000);
  const dayAgo = new Date(nowMs - 24 * 60 * 60 * 1000);
  const platforms = ["INSTAGRAM", "FACEBOOK", "THREADS"] as const;
  const fbMultiplier = await getFacebookWriteMultiplier();

  const entries = await Promise.all(
    platforms.map(async (platform) => {
      const [lastHourRaw, last24hRaw, latest] = await Promise.all([
        prisma.socialPost.count({
          where: { platform, status: "PUBLISHED", publishedAt: { gte: hourAgo } },
        }),
        prisma.socialPost.count({
          where: { platform, status: "PUBLISHED", publishedAt: { gte: dayAgo } },
        }),
        prisma.socialPost.findFirst({
          where: { platform, status: "PUBLISHED", publishedAt: { not: null } },
          orderBy: { publishedAt: "desc" },
          select: { publishedAt: true },
        }),
      ]);
      // Facebook postMode="both" performs 2 Meta writes (Link + Photo) per row.
      const mult = platform === "FACEBOOK" ? fbMultiplier : 1;
      return [
        platform,
        {
          lastHour: lastHourRaw * mult,
          last24h: last24hRaw * mult,
          lastPublishedAt: latest?.publishedAt ? latest.publishedAt.toISOString() : null,
        },
      ] as const;
    }),
  );

  return Object.fromEntries(entries) as Record<"INSTAGRAM" | "FACEBOOK" | "THREADS", PlatformRateUsage>;
}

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
  // Wraps midnight (e.g., 23:00 → 06:00)
  return hour >= start || hour < end;
}

export async function checkAntiBanGuard(
  platform: Platform,
  opts?: { excludeArticleId?: string },
): Promise<{
  allowed: boolean;
  reason?: string;
  action?: "DRAFT" | "SKIP";
}> {
  if (platform !== "INSTAGRAM" && platform !== "FACEBOOK" && platform !== "THREADS") {
    return { allowed: true };
  }

  const cfg = await getAntiBanSettings();
  if (!cfg.enabled) return { allowed: true };

  // 1. Quiet hours check (Asia/Jakarta WIB)
  if (cfg.quietHoursEnabled) {
    const wibHour = getCurrentWibHour();
    if (isInsideQuietHours(wibHour, cfg.quietStartHour, cfg.quietEndHour)) {
      return {
        allowed: false,
        action: cfg.actionOnLimit,
        reason: `Anti-ban jam tenang aktif (${String(cfg.quietStartHour).padStart(2, "0")}:00–${String(cfg.quietEndHour).padStart(2, "0")}:00 WIB). Posting ditahan agar aman.`,
      };
    }
  }

  // 2. Per-platform limits
  const limits =
    platform === "INSTAGRAM"
      ? { maxHour: cfg.igMaxPerHour, maxDay: cfg.igMaxPerDay, minGap: cfg.igMinGapMinutes }
      : platform === "FACEBOOK"
        ? { maxHour: cfg.fbMaxPerHour, maxDay: cfg.fbMaxPerDay, minGap: cfg.fbMinGapMinutes }
        : { maxHour: cfg.threadsMaxPerHour, maxDay: cfg.threadsMaxPerDay, minGap: cfg.threadsMinGapMinutes };

  const nowMs = Date.now();
  const [lastHourRaw, last24hRaw, latest, fbMultiplier] = await Promise.all([
    prisma.socialPost.count({
      where: { platform, status: "PUBLISHED", publishedAt: { gte: new Date(nowMs - 60 * 60 * 1000) } },
    }),
    prisma.socialPost.count({
      where: { platform, status: "PUBLISHED", publishedAt: { gte: new Date(nowMs - 24 * 60 * 60 * 1000) } },
    }),
    limits.minGap > 0
      ? prisma.socialPost.findFirst({
          where: {
            platform,
            status: "PUBLISHED",
            publishedAt: { not: null },
            ...(opts?.excludeArticleId ? { articleId: { not: opts.excludeArticleId } } : {}),
          },
          orderBy: { publishedAt: "desc" },
          select: { publishedAt: true },
        })
      : Promise.resolve(null),
    platform === "FACEBOOK" ? getFacebookWriteMultiplier() : Promise.resolve(1),
  ]);

  const lastHourCount = lastHourRaw * fbMultiplier;
  const last24hCount = last24hRaw * fbMultiplier;

  if (limits.minGap > 0 && latest?.publishedAt) {
    const elapsedMin = Math.floor((nowMs - latest.publishedAt.getTime()) / 60000);
    if (elapsedMin < limits.minGap) {
      return {
        allowed: false,
        action: cfg.actionOnLimit,
        reason: `Anti-ban jeda minimum ${platform}: baru ${elapsedMin} mnt sejak post terakhir (min ${limits.minGap} mnt).`,
      };
    }
  }

  if (lastHourCount >= limits.maxHour) {
    return {
      allowed: false,
      action: cfg.actionOnLimit,
      reason: `Anti-ban batas per jam ${platform} tercapai (${lastHourCount}/${limits.maxHour}).`,
    };
  }

  if (last24hCount >= limits.maxDay) {
    return {
      allowed: false,
      action: cfg.actionOnLimit,
      reason: `Anti-ban batas 24 jam ${platform} tercapai (${last24hCount}/${limits.maxDay}).`,
    };
  }

  return { allowed: true };
}
