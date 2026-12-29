import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { encryptSecret } from "@/lib/crypto-secrets";
import { logAudit, requireRole } from "@/lib/api-utils";
import { exchangeTiktokCode, fetchTiktokUserInfo } from "@/lib/tiktok/client";

export const dynamic = "force-dynamic";

function redirectWith(params: Record<string, string>) {
  const base = (process.env.NEXT_PUBLIC_APP_URL || "https://kartawarta.com").replace(/\/+$/, "");
  const safeBase = /localhost|127\.0\.0\.1|nip\.io/.test(base) ? "https://kartawarta.com" : base;
  const u = new URL("/panel/tiktok/akun", safeBase);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const res = NextResponse.redirect(u);
  res.cookies.delete("tt_oauth_state");
  return res;
}

export async function GET(req: NextRequest) {
  try {
    const session = await requireRole(["SUPER_ADMIN"]);
    const code = req.nextUrl.searchParams.get("code");
    const state = req.nextUrl.searchParams.get("state");
    const oauthError = req.nextUrl.searchParams.get("error");
    const storedState = req.cookies.get("tt_oauth_state")?.value;

    if (oauthError) {
      return redirectWith({ error: oauthError });
    }
    if (!code || !state || !storedState || state !== storedState) {
      return redirectWith({ error: "invalid_oauth_state" });
    }

    const tokenData = await exchangeTiktokCode(code);
    const profile = await fetchTiktokUserInfo(tokenData.access_token);
    const handle = profile.displayName
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 30) || `tt_${profile.openId.slice(0, 8)}`;

    const expiresAt = new Date(Date.now() + (Number(tokenData.expires_in) || 86400) * 1000);

    const account = await prisma.tiktokAccount.upsert({
      where: { platformUserId: profile.openId },
      update: {
        displayName: profile.displayName,
        avatarUrl: profile.avatarUrl,
        scopes: tokenData.scope || "",
        accessToken: encryptSecret(tokenData.access_token),
        refreshToken: tokenData.refresh_token ? encryptSecret(tokenData.refresh_token) : null,
        expiresAt,
        status: "CONNECTED",
      },
      create: {
        ownerId: session.user.id,
        ownerName: session.user.name || "Super Admin",
        platformUserId: profile.openId,
        username: handle,
        displayName: profile.displayName,
        avatarUrl: profile.avatarUrl,
        scopes: tokenData.scope || "",
        accessToken: encryptSecret(tokenData.access_token),
        refreshToken: tokenData.refresh_token ? encryptSecret(tokenData.refresh_token) : null,
        expiresAt,
        status: "CONNECTED",
      },
    });

    await logAudit(
      session.user.id,
      "TIKTOK_OAUTH_CONNECT",
      "tiktok_account",
      account.id,
      `Connected TikTok account via OAuth: ${profile.displayName}`,
    );

    return redirectWith({ connected: account.username });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "oauth_failed";
    return redirectWith({ error: msg.slice(0, 120) });
  }
}
