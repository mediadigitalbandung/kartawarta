import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  successResponse,
  errorResponse,
  ApiError,
  getSession,
  assertSafeExternalUrl,
} from "@/lib/api-utils";
import { getClientIp, rateLimit } from "@/lib/rate-limit";

function getIp(req: NextRequest): string {
  return getClientIp(req);
}

// POST /api/push/subscribe
// Body: { subscription: PushSubscriptionJSON, categorySlugs?: string[] }
export async function POST(req: NextRequest) {
  try {
    const ip = getIp(req);
    if (!rateLimit(`push-sub:${ip}`, 10, 60 * 1000).success) {
      throw new ApiError("Terlalu banyak permintaan. Coba lagi sebentar.", 429);
    }

    const body = await req.json().catch(() => ({}));
    const subscription = body.subscription as {
      endpoint?: string;
      keys?: { p256dh?: string; auth?: string };
    } | undefined;
    const categorySlugs: string[] = Array.isArray(body.categorySlugs)
      ? body.categorySlugs.filter((s: unknown): s is string => typeof s === "string").slice(0, 20)
      : [];

    if (
      !subscription?.endpoint ||
      typeof subscription.endpoint !== "string" ||
      subscription.endpoint.length > 2048 ||
      !subscription?.keys?.p256dh ||
      typeof subscription.keys.p256dh !== "string" ||
      subscription.keys.p256dh.length > 512 ||
      !subscription?.keys?.auth ||
      typeof subscription.keys.auth !== "string" ||
      subscription.keys.auth.length > 512
    ) {
      throw new ApiError("Invalid subscription payload", 400);
    }

    const parsedEndpoint = await assertSafeExternalUrl(subscription.endpoint);
    if (parsedEndpoint.protocol !== "https:") {
      throw new ApiError("Push endpoint harus menggunakan HTTPS", 400);
    }

    const userAgent = req.headers.get("user-agent") || undefined;

    // Upsert by endpoint — replaces existing if user re-subscribes same browser
    const sub = await prisma.pushSubscription.upsert({
      where: { endpoint: subscription.endpoint },
      create: {
        endpoint: subscription.endpoint,
        p256dh: subscription.keys.p256dh,
        auth: subscription.keys.auth,
        ip,
        userAgent,
        categorySlugs:
          categorySlugs.length > 0 ? categorySlugs.join(",") : null,
        isActive: true,
        failureCount: 0,
      },
      update: {
        p256dh: subscription.keys.p256dh,
        auth: subscription.keys.auth,
        userAgent,
        ip,
        categorySlugs:
          categorySlugs.length > 0 ? categorySlugs.join(",") : null,
        isActive: true,
        failureCount: 0,
      },
    });

    return successResponse(
      { id: sub.id, message: "Berhasil subscribe push notification" },
      201,
    );
  } catch (e) {
    return errorResponse(e);
  }
}

// DELETE /api/push/subscribe
// Body: { endpoint: string, auth?: string }
export async function DELETE(req: NextRequest) {
  try {
    const ip = getIp(req);
    if (!rateLimit(`push-unsub:${ip}`, 10, 60 * 1000).success) {
      throw new ApiError("Terlalu banyak permintaan. Coba lagi sebentar.", 429);
    }

    const body = await req.json().catch(() => ({}));
    const endpoint = typeof body.endpoint === "string" ? body.endpoint.trim() : "";
    const auth = typeof body.auth === "string" ? body.auth : undefined;
    if (!endpoint || endpoint.length > 2048) {
      throw new ApiError("Missing endpoint", 400);
    }

    const existing = await prisma.pushSubscription.findUnique({
      where: { endpoint },
      select: { id: true, auth: true, ip: true },
    });
    if (!existing) {
      return successResponse({ message: "Berhasil unsubscribe" });
    }

    const session = await getSession();
    const isAdmin = session?.user?.role === "SUPER_ADMIN";
    const matchesAuth = Boolean(auth && existing.auth === auth);
    const matchesIp = Boolean(ip && ip !== "unknown" && existing.ip === ip);

    if (!isAdmin && !matchesAuth && !matchesIp) {
      throw new ApiError("Forbidden", 403);
    }

    await prisma.pushSubscription.update({
      where: { id: existing.id },
      data: { isActive: false },
    });

    return successResponse({ message: "Berhasil unsubscribe" });
  } catch (e) {
    return errorResponse(e);
  }
}
