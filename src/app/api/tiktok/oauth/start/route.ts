import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { errorResponse, requireRole } from "@/lib/api-utils";
import { buildTiktokAuthUrl, getTiktokSettings } from "@/lib/tiktok/client";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await requireRole(["SUPER_ADMIN"]);
    const cfg = await getTiktokSettings();
    if (!cfg.clientKey || !cfg.clientSecret) {
      return NextResponse.redirect(
        new URL("/panel/tiktok/akun?error=oauth_not_configured", process.env.NEXT_PUBLIC_APP_URL || "https://kartawarta.com"),
      );
    }

    const state = crypto.randomBytes(16).toString("hex");
    const authUrl = buildTiktokAuthUrl(cfg.clientKey, state, cfg.publishMode);
    const res = NextResponse.redirect(authUrl);
    res.cookies.set("tt_oauth_state", state, {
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
