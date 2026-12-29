import { successResponse, errorResponse } from "@/lib/api-utils";
import { fetchMarketSnapshot } from "@/lib/market";

export const revalidate = 300; // ISR: revalidate every 5 minutes

export async function GET() {
  try {
    const snapshot = await fetchMarketSnapshot();
    return successResponse(snapshot);
  } catch (e) {
    return errorResponse(e);
  }
}
