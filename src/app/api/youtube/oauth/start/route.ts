import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { errorResponse, requireRole } from "@/lib/api-utils";
import { buildYoutubeAuthUrl, getYoutubeSettings } from "@/lib/youtube/publisher";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await requireRole(["SUPER_ADMIN"]);
    const cfg = await getYoutubeSettings();
    if (!cfg.clientId || !cfg.clientSecret) {
      const base = (process.env.NEXT_PUBLIC_APP_URL || "https://kartawarta.com").replace(/\/+$/, "");
      return NextResponse.redirect(new URL("/panel/tiktok/akun?yt_error=oauth_not_configured", base));
    }
    const state = crypto.randomBytes(16).toString("hex");
    const authUrl = buildYoutubeAuthUrl(cfg.clientId, state);
    const res = NextResponse.redirect(authUrl);
    res.cookies.set("yt_oauth_state", state, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 600,
    });
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
