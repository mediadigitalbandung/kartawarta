/**
 * GET/POST /api/cron/check-meta-tokens
 *
 * Weekly cron:
 *  - Inspect Instagram + Facebook tokens via Meta Graph `/debug_token` using
 *    the App Access Token (`META_APP_ID|META_APP_SECRET`) when available so
 *    expired/revoked tokens (code 190 / `is_valid: false`) still report clearly
 *    instead of failing silently.
 *  - Check Threads token expiry and automatically refresh via `th_refresh_token`
 *    when fewer than 14 days remain (and token is still valid / >=24h old).
 *  - Persist updated `tokenExpiresAt` in DB without wiping an existing past
 *    expiry date when a token is revoked/expired.
 *  - Send warning emails to active SUPER_ADMINs for expired or expiring tokens.
 *
 * Recommended VPS crontab cadence: every Monday at 09:00 WIB (02:00 UTC)
 *   0 2 * * 1 curl -sS -X GET -H "Authorization: Bearer ${CRON_SECRET}" \
 *     https://kartawarta.com/api/cron/check-meta-tokens \
 *     >> /var/log/kartawarta-cron.log 2>&1
 *
 * Endpoint never throws — returns HTTP 200 with {success, ...} so cron does
 * not retry-spam.
 */

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { sendEmail } from "@/lib/email";
import { verifyCronSecret, errorResponse, logAudit } from "@/lib/api-utils";
import { decryptSecret, encryptSecret } from "@/lib/crypto-secrets";
import {
  getMetaAppAccessToken,
  inspectMetaToken,
  refreshThreadsLongLivedToken,
} from "@/lib/social/meta-token";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const WARN_DAYS = 14; // warn / auto-refresh when fewer than this many days remain
const THREADS_MIN_AGE_MS = 24 * 60 * 60 * 1000;

interface TokenCheckResult {
  platform: "instagram" | "facebook" | "threads";
  expiresAt: Date | null;
  daysLeft: number | null;
  neverExpires: boolean;
  isValid: boolean | null;
  warning: "expired" | "expiring_soon" | null;
  refreshed?: boolean;
  errorCode?: number | null;
  error?: string;
}

function daysUntil(date: Date): number {
  return Math.floor((date.getTime() - Date.now()) / 86_400_000);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function platformLabel(platform: TokenCheckResult["platform"]): string {
  if (platform === "instagram") return "Instagram";
  if (platform === "facebook") return "Facebook Page";
  return "Threads";
}

async function getSuperAdminEmails(): Promise<string[]> {
  try {
    const admins = await prisma.user.findMany({
      where: { role: "SUPER_ADMIN", isActive: true },
      select: { email: true },
    });
    return admins.map((u) => u.email).filter(Boolean) as string[];
  } catch {
    return [];
  }
}

async function checkMetaPlatform(
  platform: "instagram" | "facebook",
  encryptedToken: string,
  existingExpiresAt: Date | null,
  appAccessToken: string | null,
): Promise<TokenCheckResult> {
  const token = decryptSecret(encryptedToken);
  const checked = await inspectMetaToken(token, { appAccessToken });
  const effectiveExpiresAt = checked.expiresAt ?? existingExpiresAt ?? null;
  const daysLeft = effectiveExpiresAt ? daysUntil(effectiveExpiresAt) : null;

  const result: TokenCheckResult = {
    platform,
    expiresAt: effectiveExpiresAt,
    daysLeft,
    neverExpires: checked.neverExpires,
    isValid: checked.isValid,
    warning: null,
    errorCode: checked.errorCode,
    error: checked.error,
  };

  if (checked.isExpiredOrInvalid) {
    result.warning = "expired";
  } else if (!checked.error && !checked.neverExpires && checked.expiresAt) {
    const left = daysUntil(checked.expiresAt);
    result.daysLeft = left;
    if (left < 0) result.warning = "expired";
    else if (left < WARN_DAYS) result.warning = "expiring_soon";
  }

  // Only overwrite tokenExpiresAt when Meta returned a concrete expiry timestamp.
  // Keeping an existing past timestamp avoids showing "Never Expires" in the UI
  // for a revoked/expired token.
  if (checked.expiresAt) {
    try {
      if (platform === "instagram") {
        await prisma.instagramSettings.update({
          where: { id: "global" },
          data: { tokenExpiresAt: checked.expiresAt },
        });
      } else {
        await prisma.facebookSettings.update({
          where: { id: "global" },
          data: { tokenExpiresAt: checked.expiresAt },
        });
      }
    } catch {
      /* non-fatal */
    }
  }

  return result;
}

async function checkThreadsPlatform(
  encryptedToken: string,
  existingExpiresAt: Date | null,
  updatedAt: Date | null,
): Promise<TokenCheckResult> {
  const daysLeft = existingExpiresAt ? daysUntil(existingExpiresAt) : null;
  const result: TokenCheckResult = {
    platform: "threads",
    expiresAt: existingExpiresAt,
    daysLeft,
    neverExpires: false,
    isValid: null,
    warning: null,
    refreshed: false,
  };

  if (daysLeft !== null && daysLeft < 0) {
    result.isValid = false;
    result.warning = "expired";
    result.error = "Token Threads sudah melewati tanggal kedaluwarsa dan perlu otorisasi ulang.";
    return result;
  }

  const tokenAgeOk = !updatedAt || Date.now() - updatedAt.getTime() >= THREADS_MIN_AGE_MS;
  const shouldRefresh = (daysLeft !== null && daysLeft < WARN_DAYS) || (daysLeft === null && tokenAgeOk);

  if (shouldRefresh && tokenAgeOk) {
    const token = decryptSecret(encryptedToken);
    const refreshed = await refreshThreadsLongLivedToken(token);
    if (refreshed.ok && refreshed.accessToken && refreshed.expiresAt) {
      await prisma.threadsSettings.update({
        where: { id: "global" },
        data: {
          accessToken: encryptSecret(refreshed.accessToken),
          tokenExpiresAt: refreshed.expiresAt,
        },
      });
      result.expiresAt = refreshed.expiresAt;
      result.daysLeft = daysUntil(refreshed.expiresAt);
      result.isValid = true;
      result.refreshed = true;
      return result;
    }

    result.errorCode = refreshed.errorCode ?? null;
    result.error = refreshed.error;
    if (refreshed.isTokenExpired) {
      result.isValid = false;
      result.warning = "expired";
      return result;
    }
  }

  if (daysLeft !== null && daysLeft < WARN_DAYS) {
    result.warning = "expiring_soon";
  }

  return result;
}

async function handler(req: NextRequest) {
  const started = Date.now();
  try {
    try {
      verifyCronSecret(req);
    } catch (e) {
      return errorResponse(e);
    }

    const [igSettings, fbSettings, threadsSettings] = await Promise.all([
      prisma.instagramSettings.findUnique({ where: { id: "global" } }),
      prisma.facebookSettings.findUnique({ where: { id: "global" } }),
      prisma.threadsSettings.findUnique({ where: { id: "global" } }),
    ]);

    const appAccessToken = getMetaAppAccessToken();
    const results: TokenCheckResult[] = [];

    if (igSettings?.accessToken) {
      results.push(
        await checkMetaPlatform(
          "instagram",
          igSettings.accessToken,
          igSettings.tokenExpiresAt,
          appAccessToken,
        ),
      );
    }

    if (fbSettings?.accessToken) {
      results.push(
        await checkMetaPlatform(
          "facebook",
          fbSettings.accessToken,
          fbSettings.tokenExpiresAt,
          appAccessToken,
        ),
      );
    }

    if (threadsSettings?.accessToken) {
      results.push(
        await checkThreadsPlatform(
          threadsSettings.accessToken,
          threadsSettings.tokenExpiresAt,
          threadsSettings.updatedAt,
        ),
      );
    }

    // Send warning emails for platforms that need attention
    const needsWarning = results.filter((r) => r.warning !== null);
    if (needsWarning.length > 0) {
      const adminEmails = await getSuperAdminEmails();
      const panelUrl = `${process.env.NEXT_PUBLIC_APP_URL || "https://kartawarta.com"}/panel/social`;

      for (const r of needsWarning) {
        const isExpired = r.warning === "expired";
        const label = platformLabel(r.platform);
        const subject = isExpired
          ? `[KARTAWARTA] EXPIRED — Meta ${label} token tidak valid / kedaluwarsa`
          : `[KARTAWARTA] Peringatan — Meta ${label} token habis dalam ${r.daysLeft} hari`;
        const expiryInfo = r.expiresAt
          ? escapeHtml(r.expiresAt.toISOString())
          : "tidak diketahui";
        const errorBlock = r.error
          ? `<p style="color:#6b7280;font-size:12px;margin:12px 0 0;">Detail: <code>${escapeHtml(r.error)}</code></p>`
          : "";
        const bodyHtml = `
          <div style="font-family:Work Sans,system-ui,sans-serif;max-width:560px;margin:0 auto;padding:32px 20px;">
            <div style="background:#fff;border-radius:12px;padding:32px;border:1px solid #e5e7eb;">
              <h2 style="color:#002045;margin:0 0 16px;">${isExpired ? "Token Kedaluwarsa / Tidak Valid" : "Token Akan Habis"}</h2>
              <p style="color:#44474e;line-height:1.6;">
                Access token untuk <strong>${escapeHtml(label)}</strong> ${
                  isExpired
                    ? "sudah <strong>kedaluwarsa atau tidak valid</strong>"
                    : `akan habis dalam <strong>${r.daysLeft} hari</strong>`
                } (${expiryInfo}).
              </p>
              ${
                isExpired
                  ? `<div style="background:#fef2f2;border-left:4px solid #b7102a;padding:12px 16px;border-radius:6px;margin:16px 0;">
                      <p style="margin:0;color:#991b1b;font-size:14px;"><strong>Pipeline ${escapeHtml(label)} saat ini tidak dapat mempost.</strong> Segera generate ulang long-lived token (atau System User token Meta).</p>
                      ${errorBlock}
                     </div>`
                  : `<div style="background:#e8edf3;border-left:4px solid #002045;padding:12px 16px;border-radius:6px;margin:16px 0;">
                      <p style="margin:0;color:#002045;font-size:14px;">Harap perbarui token sebelum kedaluwarsa untuk menghindari gangguan posting otomatis.</p>
                      ${errorBlock}
                     </div>`
              }
              <p style="color:#74777f;font-size:12px;margin-top:16px;">
                Perbarui token di: Panel &rarr; Media Sosial &rarr; Settings
              </p>
              <div style="text-align:center;margin:24px 0;">
                <a href="${escapeHtml(panelUrl)}"
                   style="display:inline-block;background:#002045;color:#fff;padding:12px 24px;border-radius:6px;text-decoration:none;font-size:14px;font-weight:600;">
                  Perbarui Token Sekarang
                </a>
              </div>
            </div>
          </div>`;

        for (const email of adminEmails) {
          try {
            await sendEmail({ to: email, subject, html: bodyHtml });
          } catch (mailErr) {
            console.error("[check-meta-tokens] Failed to send warning email:", mailErr);
          }
        }
      }
    }

    const summary: Record<
      string,
      {
        expiresAt: string | null;
        daysLeft: number | null;
        warning: string | null;
        neverExpires: boolean;
        isValid: boolean | null;
        refreshed?: boolean;
        errorCode?: number | null;
        error?: string;
      }
    > = {};
    for (const r of results) {
      summary[r.platform] = {
        expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
        daysLeft: r.daysLeft,
        warning: r.warning,
        neverExpires: r.neverExpires,
        isValid: r.isValid,
        ...(r.refreshed ? { refreshed: true } : {}),
        ...(r.errorCode != null ? { errorCode: r.errorCode } : {}),
        ...(r.error ? { error: r.error } : {}),
      };
    }

    await logAudit(null, "META_TOKEN_CHECK", "MetaSettings", "global", JSON.stringify(summary));

    return NextResponse.json(
      {
        success: true,
        checked: results.length,
        warnings: needsWarning.length,
        usedAppAccessToken: Boolean(appAccessToken),
        summary,
        durationMs: Date.now() - started,
      },
      { status: 200 },
    );
  } catch (e) {
    return NextResponse.json(
      {
        success: false,
        error: e instanceof Error ? e.message : String(e),
        durationMs: Date.now() - started,
      },
      { status: 200 },
    );
  }
}

export async function GET(req: NextRequest) {
  try {
    return await handler(req);
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(req: NextRequest) {
  try {
    return await handler(req);
  } catch (e) {
    return errorResponse(e);
  }
}
