/**
 * Kartawarta Produk & UMKM Store (zero Prisma migration).
 *
 * Persisted in `system_settings["kartawarta_products"]` as JSON array.
 * Strictly managed by SUPER_ADMIN via `/panel/produk` and showcased publicly
 * on `/` (homepage editorial strip) and `/produk` (full catalog + detail).
 */

import { prisma } from "@/lib/prisma";

export const PRODUCTS_SETTING_KEY = "kartawarta_products";

export const PRODUCT_CATEGORIES = [
  "Kuliner",
  "Fashion",
  "Jasa",
  "Teknologi",
  "Properti",
  "Kesehatan",
  "Kriya & Oleh-Oleh",
  "Lainnya",
] as const;

export interface ProductKnowledgeSource {
  id: string;
  kind: "PDF" | "DOCX" | "WEBSITE" | "TEXT";
  title: string;
  sourceUrl?: string | null;
  extractedText: string;
  charCount: number;
  addedAt: string;
}

export interface ProductItem {
  id: string;
  slug: string;
  name: string;
  businessName: string;
  category: string;
  price: number | null;
  priceLabel: string | null;
  description: string;
  imageUrl: string | null;
  whatsapp: string | null;
  buyUrl: string | null;
  location: string;
  isFeatured: boolean;
  isActive: boolean;
  dailyArticleEnabled?: boolean;
  lastArticleDate?: string | null; // YYYY-MM-DD WIB
  lastArticleSlug?: string | null;
  articleCount?: number;
  knowledgeSources?: ProductKnowledgeSource[];
  order: number;
  clicks: number;
  createdAt: string;
  updatedAt: string;
}

export function slugifyProduct(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]+/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 80);
}

export function sanitizePublicUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/")) return trimmed;
  try {
    const u = new URL(trimmed);
    if (u.protocol === "https:" || u.protocol === "http:") return u.toString();
    return null;
  } catch {
    return null;
  }
}

export function normalizeWhatsapp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let digits = raw.replace(/\D/g, "");
  if (!digits) return null;
  if (digits.startsWith("0")) digits = `62${digits.slice(1)}`;
  else if (!digits.startsWith("62") && digits.length <= 12) digits = `62${digits}`;
  if (digits.length < 9 || digits.length > 16) return null;
  return digits;
}

export function buildWhatsappUrl(product: Pick<ProductItem, "name" | "businessName" | "whatsapp">): string | null {
  const num = normalizeWhatsapp(product.whatsapp);
  if (!num) return null;
  const msg = `Halo ${product.businessName}, saya melihat produk "${product.name}" di Kartawarta dan ingin bertanya lebih lanjut.`;
  return `https://wa.me/${num}?text=${encodeURIComponent(msg)}`;
}

export function formatRupiah(price: number | null | undefined, label?: string | null): string {
  if (label && label.trim()) return label.trim();
  if (typeof price === "number" && Number.isFinite(price) && price > 0) {
    return new Intl.NumberFormat("id-ID", {
      style: "currency",
      currency: "IDR",
      maximumFractionDigits: 0,
    }).format(price);
  }
  return "Hubungi Penjual";
}

export async function getAllProducts(): Promise<ProductItem[]> {
  try {
    const row = await prisma.systemSetting.findUnique({
      where: { key: PRODUCTS_SETTING_KEY },
      select: { value: true },
    });
    if (!row?.value) return [];
    const parsed = JSON.parse(row.value);
    if (!Array.isArray(parsed)) return [];
    return (parsed as ProductItem[]).sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || b.createdAt.localeCompare(a.createdAt));
  } catch {
    return [];
  }
}

export async function getActiveProducts(opts?: { featuredOnly?: boolean; limit?: number }): Promise<ProductItem[]> {
  const all = await getAllProducts();
  let list = all.filter((p) => p.isActive);
  if (opts?.featuredOnly) {
    const featured = list.filter((p) => p.isFeatured);
    // Fallback to latest active if none explicitly starred yet
    list = featured.length > 0 ? featured : list;
  }
  if (opts?.limit && opts.limit > 0) {
    list = list.slice(0, opts.limit);
  }
  return list;
}

export async function getProductByIdOrSlug(idOrSlug: string): Promise<ProductItem | null> {
  const all = await getAllProducts();
  return all.find((p) => p.id === idOrSlug || p.slug === idOrSlug) || null;
}

export async function saveProducts(items: ProductItem[]): Promise<void> {
  await prisma.systemSetting.upsert({
    where: { key: PRODUCTS_SETTING_KEY },
    update: { value: JSON.stringify(items) },
    create: { key: PRODUCTS_SETTING_KEY, value: JSON.stringify(items) },
  });
}

export async function incrementProductClick(id: string): Promise<number | null> {
  const all = await getAllProducts();
  const idx = all.findIndex((p) => p.id === id);
  if (idx === -1) return null;
  all[idx] = { ...all[idx], clicks: (all[idx].clicks || 0) + 1 };
  await saveProducts(all);
  return all[idx].clicks;
}
