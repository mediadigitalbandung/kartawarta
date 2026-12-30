import { NextRequest } from "next/server";
import { requireRole, successResponse, errorResponse } from "@/lib/api-utils";
import { prisma } from "@/lib/prisma";
import { decryptSecret } from "@/lib/crypto-secrets";
import {
  exchangeMetaLongLivedToken,
  getMetaAppAccessToken,
  inspectMetaToken,
  shouldAutoExchangeMetaUserToken,
} from "@/lib/social/meta-token";

export const dynamic = "force-dynamic";

const GRAPH_BASE = "https://graph.facebook.com/v21.0";

export async function POST(req: NextRequest) {
  try {
    await requireRole(["SUPER_ADMIN"]);
    const body = await req.json().catch(() => ({}));
    let token: string | null = typeof body.accessToken === "string" ? body.accessToken.trim() : null;

    // If no token is provided, or if it is empty/placeholder, read the saved token from DB
    if (!token || token === "(tidak berubah)" || token.includes("...")) {
      const igSettings = await prisma.instagramSettings.findUnique({
        where: { id: "global" },
      });
      token = igSettings?.accessToken ? decryptSecret(igSettings.accessToken) : null;
    }

    if (!token) {
      return successResponse({
        success: false,
        error: "Access token tidak ditemukan. Harap masukkan Access Token terlebih dahulu.",
      });
    }

    const appAccessToken = getMetaAppAccessToken();
    const inspection = await inspectMetaToken(token, { appAccessToken });

    if (inspection.isExpiredOrInvalid) {
      const detail = inspection.error ? ` (${inspection.error})` : "";
      return successResponse({
        success: false,
        errorCode: 190,
        error: `Access token Meta sudah kedaluwarsa atau tidak valid (code 190)${detail}. Generate ulang token baru di Meta Graph API Explorer lalu tempelkan di kolom Access Token.`,
      });
    }

    // Exchange short-lived USER token for a 60-day long-lived token so
    // /me/accounts returns never-expiring Page Access Tokens.
    let exchangedToLongLived = false;
    if (appAccessToken && shouldAutoExchangeMetaUserToken(inspection)) {
      const exchanged = await exchangeMetaLongLivedToken(token);
      if (exchanged.ok && exchanged.accessToken) {
        token = exchanged.accessToken;
        exchangedToLongLived = true;
        console.log("[scan-accounts] Exchanged short-lived USER token for long-lived token.");
      } else if (exchanged.error) {
        console.warn("[scan-accounts] Token exchange returned error from Meta:", exchanged.error);
      }
    }

    const accountsMap = new Map<
      string,
      {
        pageId: string;
        pageName: string;
        pageAccessToken: string;
        instagramId?: string;
        instagramUsername?: string;
        instagramName?: string;
      }
    >();
    let tokenExpiredDuringFetch = false;
    let lastGraphError: string | undefined;

    // 1. Try traditional me/accounts
    try {
      const GRAPH_URL = `${GRAPH_BASE}/me/accounts?fields=instagram_business_account{id,username,name},name,access_token&access_token=${encodeURIComponent(token)}`;
      const res = await fetch(GRAPH_URL, { signal: AbortSignal.timeout(15_000) });
      const data = await res.json();

      if (data?.error) {
        lastGraphError = data.error.message;
        if (data.error.code === 190) tokenExpiredDuringFetch = true;
      }

      if (data && Array.isArray(data.data)) {
        for (const page of data.data) {
          accountsMap.set(page.id, {
            pageId: page.id,
            pageName: page.name,
            pageAccessToken: page.access_token || token,
            instagramId: page.instagram_business_account?.id,
            instagramUsername: page.instagram_business_account?.username,
            instagramName: page.instagram_business_account?.name,
          });
        }
      }
    } catch (e) {
      console.error("[scan-accounts] me/accounts failed:", e);
    }

    // 2. Fallback / Enhancement: use granular_scopes from debug_token inspection
    // (useful for apps in Development Mode where /me/accounts returns empty).
    try {
      const granularScopes = inspection.granularScopes || [];
      const pageIdsSet = new Set<string>();

      for (const gs of granularScopes) {
        if (
          (gs.scope === "pages_show_list" || gs.scope === "pages_read_engagement") &&
          Array.isArray(gs.target_ids)
        ) {
          for (const pid of gs.target_ids) {
            pageIdsSet.add(pid);
          }
        }
      }

      for (const pid of pageIdsSet) {
        if (!accountsMap.has(pid)) {
          const PAGE_URL = `${GRAPH_BASE}/${encodeURIComponent(pid)}?fields=instagram_business_account{id,username,name},name,access_token&access_token=${encodeURIComponent(token)}`;
          const pageRes = await fetch(PAGE_URL, { signal: AbortSignal.timeout(15_000) });
          const page = await pageRes.json();
          if (page?.error) {
            lastGraphError = lastGraphError || page.error.message;
            if (page.error.code === 190) tokenExpiredDuringFetch = true;
          } else if (page && page.id) {
            accountsMap.set(page.id, {
              pageId: page.id,
              pageName: page.name,
              pageAccessToken: page.access_token || token,
              instagramId: page.instagram_business_account?.id,
              instagramUsername: page.instagram_business_account?.username,
              instagramName: page.instagram_business_account?.name,
            });
          }
        }
      }
    } catch (e) {
      console.error("[scan-accounts] granular_scopes fallback failed:", e);
    }

    const accounts = Array.from(accountsMap.values());

    if (accounts.length === 0) {
      if (tokenExpiredDuringFetch) {
        return successResponse({
          success: false,
          errorCode: 190,
          error: `Access token Meta sudah kedaluwarsa atau tidak valid (code 190)${lastGraphError ? ` (${lastGraphError})` : ""}. Generate ulang token baru di Meta Graph API Explorer.`,
        });
      }
      return successResponse({
        success: false,
        error: lastGraphError
          ? `Tidak ditemukan Facebook Page atau akun Instagram terhubung (${lastGraphError}).`
          : "Tidak ditemukan Facebook Page atau akun Instagram terhubung di bawah token ini.",
      });
    }

    return successResponse({
      success: true,
      exchangedToLongLived,
      accounts,
    });
  } catch (err) {
    return errorResponse(err);
  }
}
