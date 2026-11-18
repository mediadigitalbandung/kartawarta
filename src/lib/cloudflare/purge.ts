/**
 * Cloudflare cache purge via API v4.
 * Reads API token + zone ID from SystemSetting (env fallback).
 * Non-blocking, graceful failure when not configured.
 */

import { prisma } from "../prisma";
import { decryptSecret } from "../crypto-secrets";

const CF_API = "https://api.cloudflare.com/client/v4";

async function getCredentials(): Promise<{ token: string; zoneId: string } | null> {
  const [tokenRow, zoneRow] = await Promise.all([
    prisma.systemSetting.findUnique({ where: { key: "cloudflare_api_token" } }).catch(() => null),
    prisma.systemSetting.findUnique({ where: { key: "cloudflare_zone_id" } }).catch(() => null),
  ]);
  let token: string | undefined;
  if (tokenRow?.value) {
    try {
      token = decryptSecret(tokenRow.value);
    } catch {
      token = undefined;
    }
  }
  token = token || process.env.CLOUDFLARE_API_TOKEN;
  const zoneId = zoneRow?.value || process.env.CLOUDFLARE_ZONE_ID;
  if (!token || !zoneId) return null;
  return { token, zoneId };
}

export interface PurgeResult {
  success: boolean;
  purgedCount: number;
  error?: string;
}

const MAX_URLS_PER_BATCH = 30;

/**
 * Purge specific URLs from Cloudflare cache (batched in groups of 30 per CF API limits).
 * @param urls Array of absolute URLs (must include https://)
 */
export async function purgeCache(urls: string[]): Promise<PurgeResult> {
  if (!urls.length) return { success: true, purgedCount: 0 };

  const creds = await getCredentials();
  if (!creds) {
    return { success: false, purgedCount: 0, error: "Cloudflare not configured (missing cloudflare_api_token or cloudflare_zone_id)" };
  }

  // Validate URLs must be absolute
  const validUrls = urls.filter((u) => /^https?:\/\//.test(u));
  if (validUrls.length === 0) {
    return { success: false, purgedCount: 0, error: "No valid absolute URLs provided" };
  }

  const endpoint = `${CF_API}/zones/${encodeURIComponent(creds.zoneId)}/purge_cache`;
  let purgedCount = 0;

  try {
    for (let i = 0; i < validUrls.length; i += MAX_URLS_PER_BATCH) {
      const batch = validUrls.slice(i, i + MAX_URLS_PER_BATCH);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);
      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${creds.token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ files: batch }),
          signal: controller.signal,
        });

        const json = (await res.json().catch(() => null)) as {
          success?: boolean;
          errors?: Array<{ message: string }>;
        } | null;

        if (!json?.success) {
          const errMsg = json?.errors?.[0]?.message || `HTTP ${res.status}`;
          return { success: false, purgedCount, error: errMsg };
        }
        purgedCount += batch.length;
      } finally {
        clearTimeout(timeout);
      }
    }

    return { success: true, purgedCount };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    return { success: false, purgedCount, error };
  }
}

/**
 * Purge ALL cache in the zone. DANGEROUS — use sparingly (emergency only).
 */
export async function purgeEverything(): Promise<PurgeResult> {
  const creds = await getCredentials();
  if (!creds) {
    return { success: false, purgedCount: 0, error: "Cloudflare not configured" };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(`${CF_API}/zones/${encodeURIComponent(creds.zoneId)}/purge_cache`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${creds.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ purge_everything: true }),
      signal: controller.signal,
    });

    const json = (await res.json().catch(() => null)) as { success?: boolean; errors?: Array<{ message: string }> } | null;
    if (!json?.success) {
      return { success: false, purgedCount: 0, error: json?.errors?.[0]?.message || `HTTP ${res.status}` };
    }
    return { success: true, purgedCount: -1 };
  } catch (e) {
    return { success: false, purgedCount: 0, error: e instanceof Error ? e.message : String(e) };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Convenience: purge URLs related to an article publication event.
 */
export async function purgeArticleCache(slug: string, categorySlug?: string): Promise<PurgeResult> {
  const baseUrl = process.env.NEXT_PUBLIC_APP_URL || "https://kartawarta.com";
  const urls = [
    `${baseUrl}/`,
    `${baseUrl}/berita/${slug}`,
    `${baseUrl}/berita`,
    `${baseUrl}/sitemap.xml`,
    `${baseUrl}/sitemap-news.xml`,
  ];
  if (categorySlug) {
    urls.push(`${baseUrl}/kategori/${categorySlug}`);
  }
  return purgeCache(urls);
}
