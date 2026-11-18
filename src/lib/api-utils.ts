import { NextResponse } from "next/server";
import { NextRequest } from "next/server";
import { getServerSession } from "next-auth";
import { timingSafeEqual } from "crypto";
import dns from "node:dns/promises";
import net from "node:net";
import { authOptions } from "./auth";
import { Role } from "@prisma/client";
import { prisma } from "./prisma";
import { ZodError, z } from "zod";
import { EDITOR_ROLES } from "./roles";

export async function getSession() {
  const session = await getServerSession(authOptions);
  if (
    !session ||
    (session as unknown as Record<string, unknown>).sessionInvalid ||
    (session.user as unknown as Record<string, unknown> | undefined)?.invalid ||
    !session.user?.id ||
    !session.user?.role
  ) {
    return null;
  }
  return session;
}

export async function requireAuth() {
  const session = await getSession();
  if (!session?.user?.id || !session?.user?.role) {
    throw new ApiError("Unauthorized", 401);
  }
  return session;
}

export async function requireRole(roles: Role[]) {
  const session = await requireAuth();
  if (!session.user.role || !roles.includes(session.user.role)) {
    throw new ApiError("Forbidden", 403);
  }
  return session;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public statusCode: number = 400
  ) {
    super(message);
  }
}

/**
 * Validate an explicitly-assigned editor id before it is stored on an article.
 * An empty / null / undefined value is allowed (it means "auto/random" on create
 * or "unassign"/no-change on update). A non-empty value MUST reference an
 * existing user whose role can act as an editor (EDITOR_ROLES, which includes
 * SUPER_ADMIN to match the editor picker in the UI).
 *
 * This is the server-side trust boundary: the article forms only ever offer
 * editors, but the create/update API previously stored whatever id the client
 * sent — letting a writer assign review to a non-editor (article then stalls,
 * since non-editors cannot approve) or grant an arbitrary account read access
 * to their own draft. The dedicated assign-editor endpoint already validates;
 * this brings the create/update paths in line.
 */
export async function assertValidEditorAssignment(assignedEditorId: unknown): Promise<void> {
  if (!assignedEditorId || typeof assignedEditorId !== "string") return;
  const editor = await prisma.user.findUnique({
    where: { id: assignedEditorId },
    select: { role: true },
  });
  if (!editor || !EDITOR_ROLES.includes(editor.role)) {
    throw new ApiError("Editor yang ditugaskan tidak valid (harus user dengan peran Editor).", 400);
  }
}

export function successResponse(data: unknown, status = 200) {
  return NextResponse.json({ success: true, data }, { status });
}

export function errorResponse(error: unknown) {
  if (error instanceof ApiError) {
    return NextResponse.json(
      { success: false, error: error.message },
      { status: error.statusCode }
    );
  }
  if (error instanceof ZodError) {
    const fieldLabels: Record<string, string> = {
      title: "Judul",
      content: "Konten",
      excerpt: "Ringkasan",
      seoTitle: "SEO Title",
      seoDescription: "Meta Description",
      reviewNote: "Catatan review",
      featuredImage: "Gambar utama",
      categoryId: "Kategori",
      authorId: "Penulis",
      assignedEditorId: "Editor",
      scheduledAt: "Jadwal terbit",
      tags: "Tag",
      sources: "Narasumber",
    };
    const translate = (msg: string): string =>
      msg
        .replace(/String must contain at most (\d+) character\(s\)/, "maksimal $1 karakter")
        .replace(/String must contain at least (\d+) character\(s\)/, "minimal $1 karakter")
        .replace(/^Required$/, "wajib diisi")
        .replace(/^Invalid$/, "tidak valid")
        .replace(/Invalid url/i, "URL tidak valid")
        .replace(/Invalid datetime/i, "format tanggal tidak valid");
    const messages = error.errors
      .map((e) => {
        const fieldKey = e.path[0]?.toString();
        const label = (fieldKey && fieldLabels[fieldKey]) || fieldKey;
        const translated = translate(e.message);
        return label ? `${label}: ${translated}` : translated;
      })
      .join("; ");
    return NextResponse.json(
      { success: false, error: messages || "Validasi gagal" },
      { status: 400 }
    );
  }
  console.error("API Error:", error);
  const message = error instanceof Error ? error.message : "Internal server error";
  // Don't leak internal error details to clients in production. Expected,
  // user-facing errors are thrown as ApiError (handled above); anything that
  // reaches here is unexpected — keep the detail server-side via console.error.
  const clientMessage =
    process.env.NODE_ENV === "production"
      ? "Terjadi kesalahan internal pada server."
      : message;
  return NextResponse.json(
    { success: false, error: clientMessage },
    { status: 500 }
  );
}

export async function logAudit(
  userId: string | null,
  action: string,
  entity: string,
  entityId: string,
  detail?: string,
  ip?: string
) {
  // System actors (cron jobs, anonymous events) pass null since AuditLog.userId
  // is now nullable (Sprint 1 schema change). Non-existent string IDs would
  // violate the user FK — coerce to null for safety.
  await prisma.auditLog.create({
    data: { userId: userId || null, action, entity, entityId, detail, ip },
  });
}

/**
 * Verify Bearer CRON_SECRET on cron endpoints.
 * - Throws 500 if CRON_SECRET env is missing/empty (closes empty-bypass).
 * - Uses timingSafeEqual to prevent timing side-channel.
 *
 * Use:
 *   export async function POST(req: NextRequest) {
 *     try { verifyCronSecret(req); ... }
 *     catch (e) { return errorResponse(e); }
 *   }
 */
export function verifyCronSecret(req: NextRequest): void {
  const expected = process.env.CRON_SECRET;
  if (!expected || expected.length < 16) {
    throw new ApiError("CRON_SECRET not configured on server", 500);
  }
  const auth = req.headers.get("authorization") ?? "";
  const prefix = "Bearer ";
  if (!auth.startsWith(prefix)) {
    throw new ApiError("Unauthorized", 401);
  }
  const provided = auth.slice(prefix.length);
  // timingSafeEqual requires equal-length buffers — pad/truncate to expected length
  // by simulating a constant-time comparison of differing lengths via fixed length buffers.
  const expectedBuf = Buffer.from(expected, "utf8");
  const providedBuf = Buffer.from(provided, "utf8");
  if (providedBuf.length !== expectedBuf.length) {
    // Still do a constant-time op against expected to keep timing uniform-ish
    timingSafeEqual(expectedBuf, expectedBuf);
    throw new ApiError("Unauthorized", 401);
  }
  if (!timingSafeEqual(expectedBuf, providedBuf)) {
    throw new ApiError("Unauthorized", 401);
  }
}

/**
 * Safely parse `page` and `limit` query parameters, guarding against NaN,
 * negative/zero values, and unbounded limits.
 */
export function parsePagination(
  searchParams: URLSearchParams,
  defaults: { page?: number; limit?: number; maxLimit?: number } = {},
): { page: number; limit: number; skip: number } {
  const defaultPage = defaults.page ?? 1;
  const defaultLimit = defaults.limit ?? 20;
  const maxLimit = defaults.maxLimit ?? 100;

  const rawPage = Number.parseInt(searchParams.get("page") ?? "", 10);
  const rawLimit = Number.parseInt(searchParams.get("limit") ?? "", 10);

  const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : defaultPage;
  const limit =
    Number.isFinite(rawLimit) && rawLimit >= 1
      ? Math.min(maxLimit, rawLimit)
      : defaultLimit;

  return { page, limit, skip: (page - 1) * limit };
}

/**
 * Check whether a URL is safe for storage/rendering:
 * - Allows `http://` and `https://` URLs.
 * - When `allowUploads` is true (default), allows local `/uploads/...` paths
 *   without traversal (`..`), backslashes, whitespace/control chars, or `//`.
 * - Rejects `javascript:`, `data:`, `file:`, `vbscript:`, protocol-relative `//`.
 */
export function isSafeUrl(
  value: string,
  options: { allowUploads?: boolean } = {},
): boolean {
  const allowUploads = options.allowUploads ?? true;
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048 || /[\r\n\0]/.test(trimmed)) {
    return false;
  }
  if (trimmed.startsWith("//")) return false;

  if (allowUploads && trimmed.startsWith("/uploads/")) {
    if (trimmed.includes("\\") || /\s/.test(trimmed)) return false;
    const segments = trimmed.split("/");
    return !segments.includes("..");
  }

  try {
    const parsed = new URL(trimmed);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      Boolean(parsed.hostname)
    );
  } catch {
    return false;
  }
}

/** Zod schema for URLs allowing http(s):// or local /uploads/... paths. */
export const safeUrlSchema = z
  .string()
  .trim()
  .refine((v) => isSafeUrl(v, { allowUploads: true }), {
    message: "URL harus berupa http(s):// atau path /uploads/ yang valid",
  });

/** Zod schema for image URLs allowing http(s):// or local /uploads/... paths. */
export const safeImageUrlSchema = safeUrlSchema;

/** Zod schema for external http(s):// URLs only (no local paths). */
export const safeHttpUrlSchema = z
  .string()
  .trim()
  .refine((v) => isSafeUrl(v, { allowUploads: false }), {
    message: "URL harus menggunakan protokol http:// atau https:// yang valid",
  });

/**
 * Returns true if an IPv4/IPv6 address belongs to private, loopback,
 * link-local, CGNAT, multicast, or unspecified/reserved ranges.
 */
export function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!normalized) return true;

  if (normalized.startsWith("::ffff:")) {
    const mapped = normalized.slice(7);
    if (net.isIPv4(mapped)) return isPrivateOrReservedIp(mapped);
    // Hex-encoded IPv4-mapped IPv6 e.g. ::ffff:7f00:1
    const parts = mapped.split(":");
    if (parts.length === 2) {
      const hi = Number.parseInt(parts[0], 16);
      const lo = Number.parseInt(parts[1], 16);
      if (Number.isFinite(hi) && Number.isFinite(lo)) {
        const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPrivateOrReservedIp(ipv4);
      }
    }
    return true;
  }

  if (net.isIPv4(normalized)) {
    const octets = normalized.split(".").map((n) => Number.parseInt(n, 10));
    if (octets.length !== 4 || octets.some((o) => Number.isNaN(o))) return true;
    const [a, b] = octets;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 0) return true; // 192.0.0.0/24 & 192.0.2.0/24
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
    if (a >= 224) return true; // multicast & reserved (224.0.0.0/4+)
    return false;
  }

  if (net.isIPv6(normalized)) {
    if (normalized === "::" || normalized === "::1") return true;
    const firstHextet = Number.parseInt(normalized.split(":")[0] || "0", 16);
    if (!Number.isFinite(firstHextet)) return true;
    // fc00::/7 (ULA)
    if ((firstHextet & 0xfe00) === 0xfc00) return true;
    // fe80::/10 (link-local)
    if ((firstHextet & 0xffc0) === 0xfe80) return true;
    // ff00::/8 (multicast)
    if ((firstHextet & 0xff00) === 0xff00) return true;
    // ::ffff:0:0/96 handled above; 64:ff9b::/96 (NAT64)
    if (normalized.startsWith("64:ff9b:")) return true;
    return false;
  }

  return true;
}

/**
 * Validate an external URL against SSRF (http/https only, blocks private,
 * loopback, link-local, CGNAT IPs, internal hostnames, and DNS resolution to
 * internal addresses).
 */
export async function assertSafeExternalUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ApiError("URL tidak valid", 400);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ApiError("URL harus menggunakan protokol http:// atau https://", 400);
  }
  if (parsed.username || parsed.password) {
    throw new ApiError("URL tidak boleh mengandung kredensial", 400);
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    throw new ApiError("Host internal atau localhost tidak diizinkan", 400);
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new ApiError("Alamat IP privat/lokal tidak diizinkan", 400);
    }
    return parsed;
  }

  try {
    const records = await dns.lookup(host, { all: true, verbatim: true });
    if (!records || records.length === 0) {
      throw new ApiError("Hostname URL tidak dapat diresolusi", 400);
    }
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        throw new ApiError("Hostname mengarah ke alamat IP privat/lokal", 400);
      }
    }
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError("Hostname URL tidak dapat diresolusi", 400);
  }

  return parsed;
}
