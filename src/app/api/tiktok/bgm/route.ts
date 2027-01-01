import { NextRequest } from "next/server";
import { readdir, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { ApiError, errorResponse, requireAuth, successResponse } from "@/lib/api-utils";
import { prisma } from "@/lib/prisma";
import { canManageTiktok } from "@/lib/tiktok/specs";

export const dynamic = "force-dynamic";

const BGM_LIBRARY_KEY = "tiktok_bgm_library";
const SAFE_BGM_EXT_RE = /\.(mp3|mpeg|m4a|xm4a|mp4|aac|wav|xwav)$/i;
const SAFE_BGM_URL_RE = /^\/uploads\/tiktok-bgm\/[a-zA-Z0-9._-]+\.(mp3|mpeg|m4a|xm4a|mp4|aac|wav|xwav)$/i;

interface BgmEntry {
  url: string;
  name: string;
  size?: number;
  uploadedAt?: string;
}

async function readStoredLibrary(): Promise<BgmEntry[]> {
  try {
    const row = await prisma.systemSetting.findUnique({ where: { key: BGM_LIBRARY_KEY } });
    if (!row?.value) return [];
    const parsed = JSON.parse(row.value);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is BgmEntry => Boolean(x && typeof x.url === "string" && typeof x.name === "string"))
      : [];
  } catch {
    return [];
  }
}

/**
 * GET /api/tiktok/bgm — list all permanently saved TikTok backsong tracks.
 * Merges metadata in SystemSetting (`tiktok_bgm_library`) with files on disk in `public/uploads/tiktok-bgm/`.
 */
export async function GET() {
  try {
    const session = await requireAuth();
    if (!canManageTiktok(session.user.role)) throw new ApiError("Forbidden", 403);

    const bgmDir = path.resolve(process.cwd(), "public", "uploads", "tiktok-bgm");
    const stored = await readStoredLibrary();
    const nameMap = new Map(stored.map((t) => [t.url, t]));

    const files = await readdir(bgmDir).catch(() => []);
    const tracks: BgmEntry[] = [];
    for (const file of files) {
      if (!SAFE_BGM_EXT_RE.test(file)) continue;
      const fullPath = path.join(bgmDir, file);
      const st = await stat(fullPath).catch(() => null);
      if (!st || !st.isFile() || st.size === 0) continue;
      const url = `/uploads/tiktok-bgm/${file}`;
      const meta = nameMap.get(url);
      tracks.push({
        url,
        name: meta?.name || file,
        size: st.size,
        uploadedAt: meta?.uploadedAt || st.mtime.toISOString(),
      });
    }

    tracks.sort((a, b) => (b.uploadedAt || "").localeCompare(a.uploadedAt || ""));
    return successResponse({ tracks });
  } catch (err) {
    return errorResponse(err);
  }
}

const deleteSchema = z.object({ url: z.string().min(1).max(300) });

/** DELETE /api/tiktok/bgm — explicitly remove a saved backsong from the library. */
export async function DELETE(req: NextRequest) {
  try {
    const session = await requireAuth();
    if (!canManageTiktok(session.user.role)) throw new ApiError("Forbidden", 403);

    const { url } = deleteSchema.parse(await req.json().catch(() => ({})));
    const clean = url.trim();
    if (!SAFE_BGM_URL_RE.test(clean) || clean.includes("..")) {
      throw new ApiError("Path backsong tidak valid.", 400);
    }

    const stored = await readStoredLibrary();
    const next = stored.filter((t) => t.url !== clean);
    await prisma.systemSetting.upsert({
      where: { key: BGM_LIBRARY_KEY },
      update: { value: JSON.stringify(next) },
      create: { key: BGM_LIBRARY_KEY, value: JSON.stringify(next) },
    });

    const bgmRoot = path.resolve(process.cwd(), "public", "uploads", "tiktok-bgm");
    const fullPath = path.resolve(process.cwd(), "public", clean.replace(/^\/+/, ""));
    if (fullPath.startsWith(bgmRoot + path.sep)) {
      await unlink(fullPath).catch(() => {});
    }

    return successResponse({ deleted: true });
  } catch (err) {
    return errorResponse(err);
  }
}
