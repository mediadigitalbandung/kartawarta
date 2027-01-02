/**
 * GET  /api/social/settings  — return { global, instagram, facebook, threads, telegram, antiBan, usage }.
 * PUT  /api/social/settings  — body { scope, data: {...} }
 * Auth: SUPER_ADMIN
 *
 * Access tokens are returned masked on GET.
 */

import { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import {
  ApiError,
  errorResponse,
  logAudit,
  requireRole,
  successResponse,
} from "@/lib/api-utils";
import { getAllSocialSettings } from "@/lib/social/orchestrator";
import {
  ANTI_BAN_SETTING_KEY,
  clearMetaTokenCooldown,
  getAntiBanSettings,
  getSocialRateUsage,
  type AntiBanSettings,
} from "@/lib/social/anti-ban";
import { encryptSecret } from "@/lib/crypto-secrets";
import {
  exchangeMetaLongLivedToken,
  getMetaAppAccessToken,
  inspectMetaToken,
  shouldAutoExchangeMetaUserToken,
} from "@/lib/social/meta-token";

export const dynamic = "force-dynamic";

function maskToken(t: string | null | undefined): string | null {
  if (!t) return null;
  if (t.length <= 8) return "***";
  return `${t.slice(0, 4)}...${t.slice(-4)}`;
}

function isNewTokenValue(token: string | null | undefined): token is string {
  return Boolean(
    token &&
      token !== "(tidak berubah)" &&
      token !== "***" &&
      !token.includes("...")
  );
}

async function resolveMetaAccessToken(
  rawToken: string,
): Promise<{ token: string; expiresAt: Date | null }> {
  const appAccessToken = getMetaAppAccessToken();
  const checked = await inspectMetaToken(rawToken, { appAccessToken });

  if (checked.isExpiredOrInvalid) {
    const detail = checked.error ? ` (${checked.error})` : "";
    throw new ApiError(
      `Access token Meta tidak valid atau sudah kedaluwarsa (code 190)${detail}. Generate ulang token dari Meta Developers.`,
      400,
    );
  }

  let finalToken = rawToken;
  let expiresAt = checked.expiresAt;

  if (appAccessToken && shouldAutoExchangeMetaUserToken(checked)) {
    const exchanged = await exchangeMetaLongLivedToken(rawToken);
    if (exchanged.ok && exchanged.accessToken) {
      finalToken = exchanged.accessToken;
      expiresAt = exchanged.expiresAt ?? expiresAt;
    } else if (exchanged.error) {
      console.warn("[social/settings] Auto-exchange short-lived token failed:", exchanged.error);
    }
  }

  return { token: finalToken, expiresAt };
}

export async function GET() {
  try {
    await requireRole(["SUPER_ADMIN"]);
    const [settings, antiBan, usage] = await Promise.all([
      getAllSocialSettings(),
      getAntiBanSettings(),
      getSocialRateUsage(),
    ]);

    // Telegram lives in its own table; fetch separately and tolerate the table
    // not existing yet (pre-migration) by falling back to defaults.
    let telegram: { enabled: boolean; chatId: string | null; botToken: string | null } | null = null;
    try {
      telegram = await prisma.telegramSettings.findUnique({ where: { id: "global" } });
    } catch {
      telegram = null;
    }

    return successResponse({
      global: settings.global,
      instagram: {
        ...settings.instagram,
        accessToken: maskToken(settings.instagram.accessToken),
        hasAccessToken: Boolean(settings.instagram.accessToken),
      },
      facebook: {
        ...settings.facebook,
        accessToken: maskToken(settings.facebook.accessToken),
        hasAccessToken: Boolean(settings.facebook.accessToken),
      },
      threads: {
        ...settings.threads,
        accessToken: maskToken(settings.threads.accessToken),
        hasAccessToken: Boolean(settings.threads.accessToken),
        appId: process.env.THREADS_APP_ID || null,
      },
      telegram: {
        enabled: telegram?.enabled ?? false,
        chatId: telegram?.chatId ?? null,
        botToken: maskToken(telegram?.botToken),
        hasBotToken: Boolean(telegram?.botToken),
      },
      antiBan,
      usage,
    });
  } catch (err) {
    return errorResponse(err);
  }
}

const globalSchema = z.object({
  draftMode: z.boolean().optional(),
  autoPublishIG: z.boolean().optional(),
  autoPublishFB: z.boolean().optional(),
  autoPublishTwitter: z.boolean().optional(),
  autoPublishThreads: z.boolean().optional(),
  autoPublishReels: z.boolean().optional(),
  reelDurationSec: z.number().int().min(3).max(60).optional(),
  reelDefaultBgmUrl: z.string().nullable().optional(),
  defaultHashtags: z.string().nullable().optional(),
  defaultCTA: z.string().nullable().optional(),
  captionTemplate: z.string().nullable().optional(),
  liveSyndicateTelegram: z.boolean().optional(),
  liveSyndicateThreads: z.boolean().optional(),
  liveSyndicateHighlightsOnly: z.boolean().optional(),
});

const telegramSchema = z.object({
  botToken: z.string().nullable().optional(),
  chatId: z.string().nullable().optional(),
  enabled: z.boolean().optional(),
});

const instagramSchema = z.object({
  accessToken: z.string().nullable().optional(),
  igUserId: z.string().nullable().optional(),
  templateDefaultId: z.string().nullable().optional(),
  enabled: z.boolean().optional(),
  captionMaxLen: z.number().int().optional(),
  hashtagCount: z.number().int().optional(),
  tokenExpiresAt: z.string().datetime().nullable().optional(),
});

const facebookSchema = z.object({
  accessToken: z.string().nullable().optional(),
  pageId: z.string().nullable().optional(),
  postMode: z.enum(["link", "photo", "both"]).optional(),
  templateDefaultId: z.string().nullable().optional(),
  enabled: z.boolean().optional(),
  tokenExpiresAt: z.string().datetime().nullable().optional(),
});

const threadsSchema = z.object({
  accessToken: z.string().nullable().optional(),
  threadsUserId: z.string().nullable().optional(),
  templateDefaultId: z.string().nullable().optional(),
  enabled: z.boolean().optional(),
  tokenExpiresAt: z.string().datetime().nullable().optional(),
});

const antiBanSchema = z.object({
  enabled: z.boolean().optional(),
  igMaxPerHour: z.number().int().min(1).max(30).optional(),
  igMaxPerDay: z.number().int().min(1).max(100).optional(),
  igMinGapMinutes: z.number().int().min(0).max(180).optional(),
  fbMaxPerHour: z.number().int().min(1).max(30).optional(),
  fbMaxPerDay: z.number().int().min(1).max(100).optional(),
  fbMinGapMinutes: z.number().int().min(0).max(180).optional(),
  threadsMaxPerHour: z.number().int().min(1).max(30).optional(),
  threadsMaxPerDay: z.number().int().min(1).max(100).optional(),
  threadsMinGapMinutes: z.number().int().min(0).max(180).optional(),
  quietHoursEnabled: z.boolean().optional(),
  quietStartHour: z.number().int().min(0).max(23).optional(),
  quietEndHour: z.number().int().min(0).max(23).optional(),
  actionOnLimit: z.enum(["DRAFT", "SKIP"]).optional(),
});

const putSchema = z.object({
  scope: z.enum(["global", "instagram", "facebook", "threads", "telegram", "antiBan"]),
  data: z.record(z.unknown()),
});

async function prepareMetaUpdate<
  T extends { accessToken?: string | null; tokenExpiresAt?: string | null },
>(
  data: T,
  platform: "instagram" | "facebook" | "threads",
): Promise<Omit<T, "accessToken" | "tokenExpiresAt"> & { accessToken?: string | null; tokenExpiresAt?: Date | null }> {
  const { accessToken, tokenExpiresAt, ...rest } = data;
  const prepared: Omit<T, "accessToken" | "tokenExpiresAt"> & {
    accessToken?: string | null;
    tokenExpiresAt?: Date | null;
  } = { ...rest };

  if (accessToken === null) {
    prepared.accessToken = null;
    prepared.tokenExpiresAt = tokenExpiresAt ? new Date(tokenExpiresAt) : null;
  } else if (isNewTokenValue(accessToken)) {
    if (platform === "threads") {
      // Threads tokens use graph.threads.net, not graph.facebook.com/debug_token.
      prepared.accessToken = encryptSecret(accessToken);
      if (tokenExpiresAt !== undefined) {
        prepared.tokenExpiresAt = tokenExpiresAt ? new Date(tokenExpiresAt) : null;
      }
    } else {
      const resolved = await resolveMetaAccessToken(accessToken);
      prepared.accessToken = encryptSecret(resolved.token);
      prepared.tokenExpiresAt = tokenExpiresAt
        ? new Date(tokenExpiresAt)
        : resolved.expiresAt;
    }
  } else if (tokenExpiresAt !== undefined) {
    prepared.tokenExpiresAt = tokenExpiresAt ? new Date(tokenExpiresAt) : null;
  }
  return prepared;
}

export async function PUT(req: NextRequest) {
  try {
    const session = await requireRole(["SUPER_ADMIN"]);
    const body = await req.json();
    const parsed = putSchema.parse(body);

    let responseData: unknown;

    if (parsed.scope === "global") {
      const data = globalSchema.parse(parsed.data);
      responseData = await prisma.socialMediaSettings.upsert({
        where: { id: "global" },
        update: data,
        create: { id: "global", ...data },
      });
    } else if (parsed.scope === "instagram") {
      const data = instagramSchema.parse(parsed.data);
      const prepared = await prepareMetaUpdate(data, "instagram");
      const row = await prisma.instagramSettings.upsert({
        where: { id: "global" },
        update: prepared,
        create: { id: "global", ...prepared },
      });
      if (isNewTokenValue(data.accessToken)) {
        await clearMetaTokenCooldown("INSTAGRAM");
      }
      responseData = {
        ...row,
        accessToken: maskToken(row.accessToken),
        hasAccessToken: Boolean(row.accessToken),
      };
    } else if (parsed.scope === "facebook") {
      const data = facebookSchema.parse(parsed.data);
      const prepared = await prepareMetaUpdate(data, "facebook");
      const row = await prisma.facebookSettings.upsert({
        where: { id: "global" },
        update: prepared,
        create: { id: "global", ...prepared },
      });
      if (isNewTokenValue(data.accessToken)) {
        await clearMetaTokenCooldown("FACEBOOK");
      }
      responseData = {
        ...row,
        accessToken: maskToken(row.accessToken),
        hasAccessToken: Boolean(row.accessToken),
      };
    } else if (parsed.scope === "threads") {
      const data = threadsSchema.parse(parsed.data);
      const prepared = await prepareMetaUpdate(data, "threads");
      const row = await prisma.threadsSettings.upsert({
        where: { id: "global" },
        update: prepared,
        create: { id: "global", ...prepared },
      });
      if (isNewTokenValue(data.accessToken)) {
        await clearMetaTokenCooldown("THREADS");
      }
      responseData = {
        ...row,
        accessToken: maskToken(row.accessToken),
        hasAccessToken: Boolean(row.accessToken),
      };
    } else if (parsed.scope === "telegram") {
      const data = telegramSchema.parse(parsed.data);
      const prepared: Record<string, unknown> = {};
      if (data.chatId !== undefined) prepared.chatId = data.chatId;
      if (data.enabled !== undefined) prepared.enabled = data.enabled;
      if (data.botToken === null) {
        prepared.botToken = null;
      } else if (isNewTokenValue(data.botToken)) {
        prepared.botToken = encryptSecret(data.botToken);
      }
      const row = await prisma.telegramSettings.upsert({
        where: { id: "global" },
        update: prepared,
        create: { id: "global", ...prepared },
      });
      responseData = {
        enabled: row.enabled,
        chatId: row.chatId,
        botToken: maskToken(row.botToken),
        hasBotToken: Boolean(row.botToken),
      };
    } else if (parsed.scope === "antiBan") {
      const data = antiBanSchema.parse(parsed.data);
      const current = await getAntiBanSettings();
      const merged: AntiBanSettings = { ...current, ...data };
      await prisma.systemSetting.upsert({
        where: { key: ANTI_BAN_SETTING_KEY },
        update: { value: JSON.stringify(merged) },
        create: { key: ANTI_BAN_SETTING_KEY, value: JSON.stringify(merged) },
      });
      responseData = merged;
    } else {
      throw new ApiError("Unknown scope", 400);
    }

    await logAudit(
      session.user.id,
      "UPDATE",
      "social_settings",
      parsed.scope,
      `Updated ${parsed.scope} settings`,
    );

    return successResponse(responseData);
  } catch (err) {
    return errorResponse(err);
  }
}
