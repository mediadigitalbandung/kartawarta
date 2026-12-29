import { NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import {
  ApiError,
  errorResponse,
  logAudit,
  requireRole,
  successResponse,
} from "@/lib/api-utils";
import {
  getAllProducts,
  normalizeWhatsapp,
  sanitizePublicUrl,
  saveProducts,
} from "@/lib/products";

export const dynamic = "force-dynamic";

const updateProductSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  businessName: z.string().trim().min(2).max(100).optional(),
  category: z.string().trim().min(2).max(50).optional(),
  price: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
  priceLabel: z.string().trim().max(60).nullable().optional(),
  description: z.string().trim().max(1500).optional(),
  imageUrl: z.string().trim().max(600).nullable().optional(),
  whatsapp: z.string().trim().max(30).nullable().optional(),
  buyUrl: z.string().trim().max(600).nullable().optional(),
  location: z.string().trim().max(80).optional(),
  isFeatured: z.boolean().optional(),
  isActive: z.boolean().optional(),
  dailyArticleEnabled: z.boolean().optional(),
  order: z.number().int().min(0).max(9999).optional(),
});

export async function GET(
  _req: NextRequest,
  { params: paramsPromise }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await paramsPromise;
    const all = await getAllProducts();
    const item = all.find((p) => p.id === id || p.slug === id);
    if (!item) throw new ApiError("Produk tidak ditemukan", 404);
    if (!item.isActive) {
      const session = await getServerSession(authOptions);
      if (session?.user?.role !== "SUPER_ADMIN") {
        throw new ApiError("Produk tidak ditemukan", 404);
      }
    }
    return successResponse(item);
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PUT(
  req: NextRequest,
  { params: paramsPromise }: { params: Promise<{ id: string }> },
) {
  try {
    const session = await requireRole(["SUPER_ADMIN"]);
    const { id } = await paramsPromise;
    const body = await req.json();
    const data = updateProductSchema.parse(body);

    const all = await getAllProducts();
    const idx = all.findIndex((p) => p.id === id);
    if (idx === -1) throw new ApiError("Produk tidak ditemukan", 404);

    const cur = all[idx];
    const updated = {
      ...cur,
      ...(data.name !== undefined ? { name: data.name } : {}),
      ...(data.businessName !== undefined ? { businessName: data.businessName } : {}),
      ...(data.category !== undefined ? { category: data.category } : {}),
      ...(data.price !== undefined ? { price: data.price } : {}),
      ...(data.priceLabel !== undefined ? { priceLabel: data.priceLabel || null } : {}),
      ...(data.description !== undefined ? { description: data.description } : {}),
      ...(data.imageUrl !== undefined ? { imageUrl: sanitizePublicUrl(data.imageUrl) } : {}),
      ...(data.whatsapp !== undefined ? { whatsapp: normalizeWhatsapp(data.whatsapp) } : {}),
      ...(data.buyUrl !== undefined ? { buyUrl: sanitizePublicUrl(data.buyUrl) } : {}),
      ...(data.location !== undefined ? { location: data.location } : {}),
      ...(data.isFeatured !== undefined ? { isFeatured: data.isFeatured } : {}),
      ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
      ...(data.dailyArticleEnabled !== undefined ? { dailyArticleEnabled: data.dailyArticleEnabled } : {}),
      ...(data.order !== undefined ? { order: data.order } : {}),
      updatedAt: new Date().toISOString(),
    };

    all[idx] = updated;
    await saveProducts(all);

    revalidatePath("/");
    revalidatePath("/produk");
    revalidatePath(`/produk/${updated.slug}`);

    await logAudit(
      session.user.id,
      "UPDATE",
      "product",
      updated.id,
      `Update produk UMKM: ${updated.name}`,
    );

    return successResponse(updated);
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(
  _req: NextRequest,
  { params: paramsPromise }: { params: Promise<{ id: string }> },
) {
  try {
    const session = await requireRole(["SUPER_ADMIN"]);
    const { id } = await paramsPromise;

    const all = await getAllProducts();
    const target = all.find((p) => p.id === id);
    if (!target) throw new ApiError("Produk tidak ditemukan", 404);

    const remaining = all.filter((p) => p.id !== id);
    await saveProducts(remaining);

    revalidatePath("/");
    revalidatePath("/produk");
    revalidatePath(`/produk/${target.slug}`);

    await logAudit(
      session.user.id,
      "DELETE",
      "product",
      target.id,
      `Hapus produk UMKM: ${target.name}`,
    );

    return successResponse({ deleted: true });
  } catch (err) {
    return errorResponse(err);
  }
}
