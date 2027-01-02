import { NextRequest } from "next/server";
import { ApiError, errorResponse, requireRole, successResponse } from "@/lib/api-utils";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ALLOWED_ORIGIN = "https://kartawarta.com";
const PSI_ENDPOINT = "https://www.googleapis.com/pagespeedonline/v5/runPagespeed";

/**
 * GET /api/seo/pagespeed?url=https://kartawarta.com/&strategy=mobile
 *
 * Calls Google PageSpeed Insights API v5 (restricted strictly to kartawarta.com URLs
 * to prevent SSRF) and returns Lighthouse category scores + Core Web Vitals.
 * Uses optional `GOOGLE_PAGESPEED_API_KEY` env var for higher quota if configured.
 */
export async function GET(req: NextRequest) {
  try {
    await requireRole(["SUPER_ADMIN", "EDITOR"]);

    const rawUrl = (req.nextUrl.searchParams.get("url") || `${ALLOWED_ORIGIN}/`).trim();
    const strategy = req.nextUrl.searchParams.get("strategy") === "desktop" ? "desktop" : "mobile";

    let targetUrl: URL;
    try {
      targetUrl = new URL(rawUrl.startsWith("/") ? `${ALLOWED_ORIGIN}${rawUrl}` : rawUrl);
    } catch {
      throw new ApiError("URL tidak valid.", 400);
    }
    if (targetUrl.origin !== ALLOWED_ORIGIN) {
      throw new ApiError("Hanya URL kartawarta.com yang diizinkan untuk dicek.", 400);
    }

    const psiUrl = new URL(PSI_ENDPOINT);
    psiUrl.searchParams.set("url", targetUrl.toString());
    psiUrl.searchParams.set("strategy", strategy);
    psiUrl.searchParams.append("category", "performance");
    psiUrl.searchParams.append("category", "seo");
    psiUrl.searchParams.append("category", "best-practices");
    psiUrl.searchParams.append("category", "accessibility");
    const apiKey = process.env.GOOGLE_PAGESPEED_API_KEY || "";
    if (apiKey) psiUrl.searchParams.set("key", apiKey);

    const res = await fetch(psiUrl.toString(), {
      signal: AbortSignal.timeout(45_000),
      cache: "no-store",
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = json?.error?.message || `PageSpeed API HTTP ${res.status}`;
      throw new ApiError(
        res.status === 429
          ? "Kuota publik PageSpeed Insights sedang penuh. Coba lagi sebentar atau tambahkan GOOGLE_PAGESPEED_API_KEY."
          : msg,
        res.status === 429 ? 429 : 502,
      );
    }

    const cats = json?.lighthouseResult?.categories || {};
    const audits = json?.lighthouseResult?.audits || {};
    const toScore = (c: { score?: number } | undefined) =>
      typeof c?.score === "number" ? Math.round(c.score * 100) : null;

    return successResponse({
      url: targetUrl.toString(),
      strategy,
      fetchedAt: json?.analysisUTCTimestamp || new Date().toISOString(),
      scores: {
        performance: toScore(cats.performance),
        seo: toScore(cats.seo),
        bestPractices: toScore(cats["best-practices"]),
        accessibility: toScore(cats.accessibility),
      },
      metrics: {
        lcp: audits["largest-contentful-paint"]?.displayValue || null,
        fcp: audits["first-contentful-paint"]?.displayValue || null,
        cls: audits["cumulative-layout-shift"]?.displayValue || null,
        tbt: audits["total-blocking-time"]?.displayValue || null,
        speedIndex: audits["speed-index"]?.displayValue || null,
        ttfb: audits["server-response-time"]?.displayValue || null,
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
