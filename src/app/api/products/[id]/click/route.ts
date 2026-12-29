import { NextRequest } from "next/server";
import { ApiError, errorResponse, successResponse } from "@/lib/api-utils";
import { incrementProductClick } from "@/lib/products";

export const dynamic = "force-dynamic";

export async function POST(
  _req: NextRequest,
  { params: paramsPromise }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await paramsPromise;
    const clicks = await incrementProductClick(id);
    if (clicks === null) throw new ApiError("Produk tidak ditemukan", 404);
    return successResponse({ clicks });
  } catch (err) {
    return errorResponse(err);
  }
}
