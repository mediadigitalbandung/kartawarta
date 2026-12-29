import crypto from "node:crypto";
import { NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import {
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
  slugifyProduct,
  type ProductItem,
} from "@/lib/products";

export const dynamic = "force-dynamic";

const createProductSchema = z.object({
  name: z.string().trim().min(2).max(120),
  businessName: z.string().trim().min(2).max(100),
  category: z.string().trim().min(2).max(50).default("Lainnya"),
  price: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
  priceLabel: z.string().trim().max(60).nullable().optional(),
  description: z.string().trim().max(1500).default(""),
  imageUrl: z.string().trim().max(600).nullable().optional(),
  whatsapp: z.string().trim().max(30).nullable().optional(),
  buyUrl: z.string().trim().max(600).nullable().optional(),
  location: z.string().trim().max(80).default("Bandung"),
  isFeatured: z.boolean().optional().default(false),
  isActive: z.boolean().optional().default(true),
  dailyArticleEnabled: z.boolean().optional().default(false),
  order: z.number().int().min(0).max(9999).optional().default(0),
});

export async function GET(req: NextRequest) {
  try {
    const showAll = req.nextUrl.searchParams.get("all") === "1";
    const all = await getAllProducts();

    if (showAll) {
      const session = await getServerSession(authOptions);
      if (session?.user?.role === "SUPER_ADMIN") {
        return successResponse(all);
      }
    }

    return successResponse(all.filter((p) => p.isActive));
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = await requireRole(["SUPER_ADMIN"]);
    const body = await req.json();
    const data = createProductSchema.parse(body);

    const all = await getAllProducts();
    const id = `prd_${crypto.randomBytes(6).toString("hex")}`;
    const baseSlug = slugifyProduct(`${data.name}-${data.businessName}`) || id;
    const slugExists = all.some((p) => p.slug === baseSlug);
    const slug = slugExists ? `${baseSlug}-${id.slice(-4)}` : baseSlug;
    const now = new Date().toISOString();

    const item: ProductItem = {
      id,
      slug,
      name: data.name,
      businessName: data.businessName,
      category: data.category,
      price: data.price ?? null,
      priceLabel: data.priceLabel || null,
      description: data.description || "",
      imageUrl: sanitizePublicUrl(data.imageUrl),
      whatsapp: normalizeWhatsapp(data.whatsapp),
      buyUrl: sanitizePublicUrl(data.buyUrl),
      location: data.location || "Bandung",
      isFeatured: data.isFeatured,
      isActive: data.isActive,
      dailyArticleEnabled: data.dailyArticleEnabled,
      lastArticleDate: null,
      lastArticleSlug: null,
      articleCount: 0,
      order: data.order,
      clicks: 0,
      createdAt: now,
      updatedAt: now,
    };

    all.unshift(item);
    await saveProducts(all);

    revalidatePath("/");
    revalidatePath("/produk");

    await logAudit(
      session.user.id,
      "CREATE",
      "product",
      item.id,
      `Tambah produk UMKM: ${item.name} (${item.businessName})`,
    );

    return successResponse(item, 201);
  } catch (err) {
    return errorResponse(err);
  }
}
