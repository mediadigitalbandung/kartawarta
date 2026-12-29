import crypto from "node:crypto";
import { NextRequest } from "next/server";
import { z } from "zod";
import {
  ApiError,
  errorResponse,
  logAudit,
  requireRole,
  successResponse,
} from "@/lib/api-utils";
import {
  getAllProducts,
  saveProducts,
  type ProductKnowledgeSource,
} from "@/lib/products";
import {
  extractTextFromFile,
  extractTextFromWebsite,
  MAX_SOURCE_CHARS,
  MAX_UPLOAD_BYTES,
} from "@/lib/product-knowledge";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_SOURCES_PER_PRODUCT = 15;

export async function GET(
  _req: NextRequest,
  { params: paramsPromise }: { params: Promise<{ id: string }> },
) {
  try {
    await requireRole(["SUPER_ADMIN"]);
    const { id } = await paramsPromise;
    const all = await getAllProducts();
    const product = all.find((p) => p.id === id);
    if (!product) throw new ApiError("Produk tidak ditemukan", 404);
    return successResponse(product.knowledgeSources || []);
  } catch (err) {
    return errorResponse(err);
  }
}

const jsonBodySchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("WEBSITE"),
    url: z.string().trim().min(5).max(800),
    title: z.string().trim().max(140).optional(),
  }),
  z.object({
    kind: z.literal("TEXT"),
    title: z.string().trim().min(2).max(140),
    text: z.string().trim().min(20).max(20000),
  }),
]);

export async function POST(
  req: NextRequest,
  { params: paramsPromise }: { params: Promise<{ id: string }> },
) {
  try {
    const session = await requireRole(["SUPER_ADMIN"]);
    const { id } = await paramsPromise;

    const all = await getAllProducts();
    const idx = all.findIndex((p) => p.id === id);
    if (idx === -1) throw new ApiError("Produk tidak ditemukan", 404);

    const existingSources = all[idx].knowledgeSources || [];
    if (existingSources.length >= MAX_SOURCES_PER_PRODUCT) {
      throw new ApiError(`Maksimal ${MAX_SOURCES_PER_PRODUCT} sumber knowledge per produk.`, 400);
    }

    const contentType = (req.headers.get("content-type") || "").toLowerCase();
    let newSource: ProductKnowledgeSource;

    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      const file = formData.get("file");
      const customTitle = String(formData.get("title") || "").trim();
      if (!(file instanceof File)) {
        throw new ApiError("Pilih file PDF, DOCX, TXT, MD, atau CSV terlebih dahulu.", 400);
      }
      if (file.size === 0) throw new ApiError("File kosong.", 400);
      if (file.size > MAX_UPLOAD_BYTES) {
        throw new ApiError("Ukuran file maksimal 15 MB.", 400);
      }
      const buffer = Buffer.from(await file.arrayBuffer());
      const extracted = await extractTextFromFile(buffer, file.name, file.type);

      newSource = {
        id: `kn_${crypto.randomBytes(5).toString("hex")}`,
        kind: extracted.kind,
        title: (customTitle || file.name).slice(0, 140),
        sourceUrl: null,
        extractedText: extracted.text,
        charCount: extracted.text.length,
        addedAt: new Date().toISOString(),
      };
    } else {
      const rawJson = await req.json();
      const parsed = jsonBodySchema.parse(rawJson);

      if (parsed.kind === "WEBSITE") {
        const scraped = await extractTextFromWebsite(parsed.url);
        newSource = {
          id: `kn_${crypto.randomBytes(5).toString("hex")}`,
          kind: "WEBSITE",
          title: (parsed.title || scraped.title).slice(0, 140),
          sourceUrl: scraped.url,
          extractedText: scraped.text,
          charCount: scraped.text.length,
          addedAt: new Date().toISOString(),
        };
      } else {
        const cleanText = parsed.text.replace(/\r\n/g, "\n").trim().slice(0, MAX_SOURCE_CHARS);
        newSource = {
          id: `kn_${crypto.randomBytes(5).toString("hex")}`,
          kind: "TEXT",
          title: parsed.title,
          sourceUrl: null,
          extractedText: cleanText,
          charCount: cleanText.length,
          addedAt: new Date().toISOString(),
        };
      }
    }

    const updatedSources = [newSource, ...existingSources];
    all[idx] = {
      ...all[idx],
      knowledgeSources: updatedSources,
      updatedAt: new Date().toISOString(),
    };
    await saveProducts(all);

    await logAudit(
      session.user.id,
      "UPDATE",
      "product_knowledge",
      id,
      `Added ${newSource.kind} knowledge source "${newSource.title}" (${newSource.charCount} chars)`,
    );

    return successResponse(
      { source: newSource, sources: updatedSources },
      201,
    );
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(
  req: NextRequest,
  { params: paramsPromise }: { params: Promise<{ id: string }> },
) {
  try {
    const session = await requireRole(["SUPER_ADMIN"]);
    const { id } = await paramsPromise;
    const sourceId = req.nextUrl.searchParams.get("sourceId");
    if (!sourceId) throw new ApiError("sourceId wajib diisi.", 400);

    const all = await getAllProducts();
    const idx = all.findIndex((p) => p.id === id);
    if (idx === -1) throw new ApiError("Produk tidak ditemukan", 404);

    const cur = all[idx].knowledgeSources || [];
    const next = cur.filter((s) => s.id !== sourceId);
    if (next.length === cur.length) {
      throw new ApiError("Sumber knowledge tidak ditemukan.", 404);
    }

    all[idx] = {
      ...all[idx],
      knowledgeSources: next,
      updatedAt: new Date().toISOString(),
    };
    await saveProducts(all);

    await logAudit(
      session.user.id,
      "DELETE",
      "product_knowledge",
      id,
      `Removed knowledge source ${sourceId}`,
    );

    return successResponse({ sources: next });
  } catch (err) {
    return errorResponse(err);
  }
}
