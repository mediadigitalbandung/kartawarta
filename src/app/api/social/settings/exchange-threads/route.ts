import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { encryptSecret } from "@/lib/crypto-secrets";
import { clearMetaTokenCooldown } from "@/lib/social/anti-ban";
import {
  ApiError,
  errorResponse,
  logAudit,
  requireRole,
  successResponse,
} from "@/lib/api-utils";

export const dynamic = "force-dynamic";

const REDIRECT_URI = "https://kartawarta.com/";

/**
 * Clean pasted Threads OAuth authorization code:
 * - Accepts raw code, `?code=...`, `code=...`, or the full redirect URL
 * - Always strips Meta's trailing `#_` fragment and any extra query params
 */
function extractThreadsAuthCode(rawInput: string): string {
  let raw = rawInput.trim();
  if (!raw) return "";

  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw);
      raw = parsed.searchParams.get("code") || "";
    } catch {
      // fall through to manual cleanup
    }
  } else {
    const codeMatch = raw.match(/(?:^|[?&])code=([^&#\s]+)/i);
    if (codeMatch?.[1]) raw = codeMatch[1];
  }

  raw = raw.split("#")[0].split("&")[0].trim();
  if (raw.includes("%")) {
    try {
      raw = decodeURIComponent(raw);
    } catch {
      // keep raw
    }
  }
  return raw.replace(/#_?$/, "").trim();
}

export async function POST(req: NextRequest) {
  try {
    const session = await requireRole(["SUPER_ADMIN"]);
    const body = await req.json().catch(() => ({}));
    const { code } = body;

    if (!code || typeof code !== "string") {
      throw new ApiError("Kode otorisasi wajib disertakan.", 400);
    }
    const cleanCode = extractThreadsAuthCode(code);
    if (!cleanCode) {
      throw new ApiError(
        "Format kode otorisasi tidak valid. Tempel full URL redirect atau nilai setelah ?code=.",
        400
      );
    }

    const clientId = process.env.THREADS_APP_ID;
    const clientSecret = process.env.THREADS_APP_SECRET;
    if (!clientId || !clientSecret) {
      throw new ApiError(
        "Konfigurasi Threads belum lengkap: THREADS_APP_ID dan THREADS_APP_SECRET wajib diatur di environment server.",
        500
      );
    }

    // 1. Exchange authorization code for short-lived token
    const exchangeRes = await fetch("https://graph.threads.net/oauth/access_token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "authorization_code",
        redirect_uri: REDIRECT_URI,
        code: cleanCode,
      }).toString(),
      signal: AbortSignal.timeout(15000),
    });

    const exchangeJson = await exchangeRes.json();
    if (!exchangeRes.ok) {
      const rawErr = exchangeJson.error?.message || "Gagal menukarkan kode otorisasi Threads.";
      const friendly =
        /invalid verification code|code has been used|expired/i.test(rawErr)
          ? `${rawErr} — Kode otorisasi Threads hanya berlaku 1 kali pakai dan cepat kedaluwarsa. Klik ulang "Buka Link Otorisasi Threads" lalu segera tempel kode baru.`
          : rawErr;
      throw new ApiError(friendly, exchangeRes.status);
    }

    const shortLivedToken = exchangeJson.access_token;
    const threadsUserId = exchangeJson.user_id;

    // 2. Exchange short-lived token for 60-day long-lived token
    // Meta Threads API specifies GET /access_token with grant_type=th_exchange_token.
    const longLivedParams = new URLSearchParams({
      grant_type: "th_exchange_token",
      client_secret: clientSecret,
      access_token: shortLivedToken,
    });
    const longLivedRes = await fetch(
      `https://graph.threads.net/access_token?${longLivedParams.toString()}`,
      { method: "GET", signal: AbortSignal.timeout(15000) }
    );
    const longLivedJson = await longLivedRes.json();

    if (!longLivedRes.ok) {
      throw new ApiError(
        longLivedJson.error?.message || "Gagal memperpanjang token Threads menjadi long-lived.",
        longLivedRes.status
      );
    }

    const longLivedToken = longLivedJson.access_token;
    const expiresInSeconds = longLivedJson.expires_in || 5184000; // default 60 days
    const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);

    // 3. Save to database
    const updatedSettings = await prisma.threadsSettings.upsert({
      where: { id: "global" },
      update: {
        accessToken: encryptSecret(longLivedToken),
        threadsUserId: String(threadsUserId),
        enabled: true,
        tokenExpiresAt: expiresAt,
      },
      create: {
        id: "global",
        accessToken: encryptSecret(longLivedToken),
        threadsUserId: String(threadsUserId),
        enabled: true,
        tokenExpiresAt: expiresAt,
      },
    });

    // Enable autoPublishThreads in global SocialMediaSettings
    await prisma.socialMediaSettings.upsert({
      where: { id: "global" },
      update: { autoPublishThreads: true },
      create: { id: "global", autoPublishThreads: true },
    });

    // Clear any stale TOKEN_EXPIRED cooldown so posting resumes immediately
    await clearMetaTokenCooldown("THREADS").catch(() => {});

    await logAudit(
      session.user.id,
      "UPDATE",
      "social_settings",
      "threads",
      `Connected Threads account: ${threadsUserId}`
    );

    return successResponse({
      success: true,
      threadsUserId: updatedSettings.threadsUserId,
      enabled: updatedSettings.enabled,
      tokenExpiresAt: expiresAt,
    });
  } catch (err) {
    console.error("[threads-exchange] Exchange failed error:", err);
    return errorResponse(err);
  }
}
