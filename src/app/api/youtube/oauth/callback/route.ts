import { NextRequest, NextResponse } from "next/server";
import { logAudit, requireRole } from "@/lib/api-utils";
import {
  exchangeYoutubeCode,
  fetchYoutubeChannelInfo,
  saveYoutubeSettings,
} from "@/lib/youtube/publisher";

export const dynamic = "force-dynamic";

function redirectWith(params: Record<string, string>) {
  const base = (process.env.NEXT_PUBLIC_APP_URL || "https://kartawarta.com").replace(/\/+$/, "");
  const safeBase = /localhost|127\.0\.0\.1|nip\.io/.test(base) ? "https://kartawarta.com" : base;
  const u = new URL("/panel/tiktok/akun", safeBase);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const res = NextResponse.redirect(u);
  res.cookies.delete("yt_oauth_state");
  return res;
}

export async function GET(req: NextRequest) {
  try {
    const session = await requireRole(["SUPER_ADMIN"]);
    const code = req.nextUrl.searchParams.get("code");
    const state = req.nextUrl.searchParams.get("state");
    const oauthErr = req.nextUrl.searchParams.get("error");
    const storedState = req.cookies.get("yt_oauth_state")?.value;

    if (oauthErr) return redirectWith({ yt_error: oauthErr });
    if (!code || !state || !storedState || state !== storedState) {
      return redirectWith({ yt_error: "invalid_oauth_state" });
    }

    const token = await exchangeYoutubeCode(code);
    const channel = await fetchYoutubeChannelInfo(token.access_token);
    const expiresAt = new Date(Date.now() + (Number(token.expires_in) || 3600) * 1000).toISOString();

    await saveYoutubeSettings({
      channelId: channel.channelId,
      channelTitle: channel.channelTitle,
      channelThumb: channel.channelThumb,
      accessToken: token.access_token,
      ...(token.refresh_token ? { refreshToken: token.refresh_token } : {}),
      expiresAt,
    });

    await logAudit(
      session.user.id,
      "YOUTUBE_OAUTH_CONNECT",
      "youtube_settings",
      channel.channelId,
      `Connected YouTube Shorts channel: ${channel.channelTitle}`,
    );

    return redirectWith({ yt_connected: channel.channelTitle });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "oauth_failed";
    return redirectWith({ yt_error: msg.slice(0, 140) });
  }
}
