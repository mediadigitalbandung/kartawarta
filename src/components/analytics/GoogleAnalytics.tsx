import { unstable_cache } from "next/cache";
import { prisma } from "@/lib/prisma";

const DEFAULT_GA4_MEASUREMENT_ID = "G-FD7KLEY5ZF";

/**
 * Injects the Google Analytics 4 (gtag.js) tracking tag into `<head>` on every
 * public page so GA4 collects pageviews/users immediately and passes Google's
 * tag installation verifier.
 *
 * Resolution order:
 *  1. `SystemSetting.ga4_measurement_id` (editable in Pengaturan → Google)
 *  2. `NEXT_PUBLIC_GA_MEASUREMENT_ID` env var
 *  3. `DEFAULT_GA4_MEASUREMENT_ID` (`G-FD7KLEY5ZF`)
 *
 * The DB read is wrapped in `unstable_cache` (5-min TTL, invalidated instantly
 * via `revalidateTag("ga4-measurement-id", "max")` when saved in settings) so
 * it does NOT opt the whole site out of static/ISR rendering.
 */
const getMeasurementId = unstable_cache(
  async (): Promise<string> => {
    try {
      const row = await prisma.systemSetting.findUnique({
        where: { key: "ga4_measurement_id" },
      });
      return (row?.value || "").trim();
    } catch {
      return "";
    }
  },
  ["ga4-measurement-id"],
  { revalidate: 300, tags: ["ga4-measurement-id"] },
);

export default async function GoogleAnalytics() {
  const fromDb = await getMeasurementId();
  const id = (
    fromDb ||
    process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID ||
    DEFAULT_GA4_MEASUREMENT_ID
  ).trim();

  // Only emit the tag for a well-formed Measurement ID (G-XXXXXXXX).
  if (!/^G-[A-Z0-9]{4,}$/i.test(id)) return null;

  return (
    <>
      <script
        async
        src={`https://www.googletagmanager.com/gtag/js?id=${id}`}
      />
      <script
        dangerouslySetInnerHTML={{
          __html: `window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','${id}');`,
        }}
      />
    </>
  );
}
