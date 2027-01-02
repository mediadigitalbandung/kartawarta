/** @type {import('next').NextConfig} */
const nextConfig = {
  // Skip TypeScript checking during Next.js build phase. Reason:
  //   Next.js 16 runs `tsc --noEmit` in a forked worker that allocates ~1 GB
  //   per file batch. On the VPS (16 GB RAM, ~10 GB free during build) the
  //   kernel OOM-killer routinely hits the worker mid-typecheck → SIGKILL →
  //   `required-server-files.json` never written → pm2 crash loop with
  //   "Could not find a production build".
  //   We already run `npx tsc --noEmit` locally in the pre-commit pipeline
  //   plus in CI workflow .github/workflows/deploy.yml validate-job, so the
  //   TS contract is verified BEFORE the VPS build kicks off. Skipping the
  //   redundant in-build typecheck cuts peak memory roughly in half and
  //   removes the OOM failure mode without sacrificing type safety.
  typescript: { ignoreBuildErrors: true },
  outputFileTracingExcludes: {
    "*": ["public/uploads/**", "public/uploads/**/*"],
  },
  // Keep `ffmpeg-static` out of the webpack server bundle. It resolves its
  // binary path from `__dirname`; bundling rewrites that and breaks the path,
  // so the Reel video renderer (src/lib/social/video-renderer.ts) would fail
  // to find the ffmpeg binary at runtime. Externalizing keeps the real path.
  serverExternalPackages: ["ffmpeg-static", "pdf-parse", "pdfjs-dist"],
  // ESLint config key removed — Next.js 16 deprecated `eslint` in next.config.js
  // (see https://nextjs.org/docs/app/api-reference/cli/next#next-lint-options).
  // Lint sudah jalan di CI + local pre-commit, jadi tidak perlu di-build phase.
  images: {
    // Disable Next.js's image optimizer entirely. Reasons:
    //   1. The /_next/image proxy fetches /uploads/* from Next.js itself,
    //      and `next start` caches the public/ file list at startup, so
    //      newly-uploaded media returns 404 from the optimizer until PM2
    //      restart — even though Nginx serves the same path fine.
    //   2. Our upload pipeline already converts images to WebP at 1200px max,
    //      so optimizer adds no real benefit.
    //   3. Nginx serves /uploads/* directly with 30-day immutable cache.
    //   4. Unsplash images are already CDN-served and well-sized.
    unoptimized: true,
    remotePatterns: [
      {
        protocol: "https",
        hostname: "kartawarta.com",
      },
      {
        protocol: "https",
        hostname: "images.unsplash.com",
      },
      {
        protocol: "http",
        hostname: "145.79.15.99",
      },
      {
        protocol: "https",
        hostname: "145.79.15.99.nip.io",
      },
    ],
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          // HSTS — force HTTPS, preload-eligible (max-age 1 year + includeSubDomains)
          // Production-only; reverse proxy / dev environment doesn't get HSTS.
          {
            key: "Strict-Transport-Security",
            value: "max-age=31536000; includeSubDomains; preload",
          },
          // Prevent clickjacking
          { key: "X-Frame-Options", value: "DENY" },
          // Prevent MIME type sniffing
          { key: "X-Content-Type-Options", value: "nosniff" },
          // Control referrer info
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          // XSS protection
          { key: "X-XSS-Protection", value: "1; mode=block" },
          // Disable dangerous browser features
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(), interest-cohort=()",
          },
          // Content Security Policy
          {
            key: "Content-Security-Policy",
            value: [
              "default-src 'self'",
              // Cloudflare auto-injects analytics beacon (`static.cloudflareinsights.com/beacon.min.js`)
              // at the edge for any site behind Cloudflare. Whitelist it alongside Turnstile
              // (challenges.cloudflare.com) so the console doesn't log CSP violations on every page.
              // Whitelist Google AdSense + Google Analytics 4 (gtag.js / googletagmanager.com)
              "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://challenges.cloudflare.com https://static.cloudflareinsights.com https://pagead2.googlesyndication.com https://adservice.google.com https://partner.googleadservices.com https://fundingchoicesmessages.google.com https://news.google.com https://*.google.com https://*.adtrafficquality.google https://www.googletagmanager.com",
              "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://news.google.com",
              "font-src 'self' https://fonts.gstatic.com",
              "img-src 'self' data: blob: https: http:",
              // Whitelist Google AdSense + GA4 measurement/beacon connections
              "connect-src 'self' https://api.deepseek.com https://api.anthropic.com https://trends.google.com https://query1.finance.yahoo.com https://query2.finance.yahoo.com https://*.ingest.sentry.io https://*.ingest.us.sentry.io https://*.ingest.de.sentry.io https://cloudflareinsights.com https://pagead2.googlesyndication.com https://adservice.google.com https://*.doubleclick.net https://*.googlesyndication.com https://fundingchoicesmessages.google.com https://*.google.com https://*.adtrafficquality.google https://www.googletagmanager.com https://*.google-analytics.com https://*.analytics.google.com",
              // Whitelist Google AdSense frames & YouTube embeds
              "frame-src 'self' https://challenges.cloudflare.com https://googleads.g.doubleclick.net https://tpc.googlesyndication.com https://*.safeframe.googlesyndication.com https://pagead2.googlesyndication.com https://fundingchoicesmessages.google.com https://news.google.com https://*.google.com https://*.adtrafficquality.google https://www.youtube.com https://www.youtube-nocookie.com",
              "frame-ancestors 'none'",
              "base-uri 'self'",
              "form-action 'self'",
            ].join("; "),
          },
          // Prevent DNS prefetch abuse
          { key: "X-DNS-Prefetch-Control", value: "on" },
          // Cross-Origin policies (allow OAuth/external popups & public static resource embedding)
          { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
          { key: "Cross-Origin-Resource-Policy", value: "cross-origin" },
        ],
      },
    ];
  },
  // Disable x-powered-by header
  poweredByHeader: false,
  async redirects() {
    return [
      // Enforce canonical non-www host on page/SEO routes (fixes duplicate 200 OK on www.kartawarta.com).
      {
        source: "/",
        has: [{ type: "host", value: "www.kartawarta.com" }],
        destination: "https://kartawarta.com/",
        statusCode: 301,
      },
      {
        source: "/:path((?!api(?:/|$)).+)",
        has: [{ type: "host", value: "www.kartawarta.com" }],
        destination: "https://kartawarta.com/:path",
        statusCode: 301,
      },
      // Legacy URL prefix redirect (fixes crawler 404s on /artikel/*).
      {
        source: "/artikel/:slug",
        destination: "/berita/:slug",
        statusCode: 301,
      },
      // Canonical RSS feed alias (/rss.xml -> /feed.xml).
      {
        source: "/rss.xml",
        destination: "/feed.xml",
        statusCode: 301,
      },
      // Browser standard (.well-known/change-password) — password managers
      // and Safari point users here when they want to change their pass.
      // Trust signal weighed by Chrome Safe Browsing & Apple ITP.
      {
        source: "/.well-known/change-password",
        destination: "/login",
        permanent: false,
      },
      // Permanent 301 redirects for consolidated duplicate articles (SEO
      // cannibalization cleanup). Archived in DB after redirects went live.
      ...[
        ["rupst-bank-bjb-2026-setujui-dividen-rp900-miliar-dan-perombakan-jajaran-direksi", "rupst-bank-bjb-2026-setujui-dividen-rp900-miliar-dan-susunan-direksi-baru"],
        ["dua-tahun-berturut-turut-bank-bjb-jadi-bank-teraktif-bank-goes-to-school-ojk-edukasi-digelar-di-81-sekolah-05505b7c", "dua-tahun-berturut-turut-bank-bjb-jadi-bank-teraktif-bank-goes-to-school-ojk-edukasi-digelar-di-81-sekolah"],
        ["igor-tolic-siapkan-evaluasi-persib-70-kali-tembus-area-pertahanan-psim-tetapi-gagal-cetak-gol-fef6eb3a", "igor-tolic-siapkan-evaluasi-persib-70-kali-tembus-area-pertahanan-psim-tetapi-gagal-cetak-gol"],
        ["liverpool-imbang-1-1-kontra-hull-city-di-mkm-stadium-pada-hari-natal", "liverpool-imbang-1-1-kontra-hull-city-di-mkm-stadium-iraola-ungkap-evaluasi-pertandingan"],
        ["belanda-vs-uzbekistan-2-1-dua-penalti-gakpo-dan-drama-kartu-merah-di-new-york", "belanda-vs-uzbekistan-2-1-dua-penalti-gakpo-dan-kartu-merah-warnai-laga-uji-coba"],
        ["spmb-jabar-tahap-2-dibuka-kesempatan-terakhir-masuk-sekolah-negeri-9bf0507e", "spmb-jabar-tahap-2-dibuka-kesempatan-terakhir-masuk-sekolah-negeri"],
        ["david-chau-pimpin-program-keuangan-mingguan-di-abc-news-australia-a25w3l", "david-chau-pimpin-program-keuangan-mingguan-di-abc-news-australia"],
        ["david-chau-pimpin-diskusi-keuangan-rutin-di-abc-news-australia-c5acok", "david-chau-pimpin-diskusi-keuangan-rutin-di-abc-news-australia"],
        ["kur-bank-bjb-2026-syarat-plafon-bunga-dan-cara-daftarnya-ec1491fd", "kur-bank-bjb-2026-syarat-plafon-bunga-dan-cara-daftarnya"],
        ["harga-emas-antam-hari-ini-anjlok-rp24000-momen-beli-atau-tahan-dulu-5f3c3be0", "harga-emas-antam-hari-ini-anjlok-rp24000-momen-beli-atau-tahan-dulu"],
        ["status-darurat-sampah-mengancam-bandung-2026-ini-strategi-pemkot-dan-tni-ad-hadapi-krisis-909cbf44", "status-darurat-sampah-mengancam-bandung-2026-ini-strategi-pemkot-dan-tni-ad-hadapi-krisis"],
        ["dan-ziffer-pimpin-program-keuangan-mingguan-di-abc-news-australia-1tb0iv", "dan-ziffer-pimpin-program-keuangan-mingguan-di-abc-news-australia"],
        // Shortened >240-char slugs (fixes Linux ENAMETOOLONG prerender cache errors)
        ["latihan-fisik-pesepeda-gunung-perkuat-otot-inti-di-rumah-untuk-kebugaran-off-road-maksimal-pikiran-rakyat-menaklukkan-jalur-sepeda-gunung-mountain-bikingmtb-bukan-sekadar-menguji-ketahanan-komponen-sepeda-anda-melainkan-juga-menguji-ketangguhan-fi", "latihan-fisik-pesepeda-gunung-perkuat-otot-inti-di-rumah-untuk-kebugaran-off-road-maksimal"],
        ["bojan-hodak-tinggalkan-kursi-pelatih-persib-kini-jalani-peran-baru-di-manajemen-klub-persib-bandung-resmi-umumkan-perubahan-besar-persib-bandung-resmi-mengumumkan-perubahan-penting-dalam-struktur-tim-untuk-menghadapi-musim-baru-bojan-hodak-dipasti", "bojan-hodak-tinggalkan-kursi-pelatih-persib-kini-jalani-peran-baru-di-manajemen-klub"],
        // Consolidated duplicate articles (hash-suffixed copies -> canonical slug)
        ["6-manfaat-memancing-yang-jarang-disadari-bantu-tubuh-bugar-dan-pikiran-lebih-tenang-bff5789d", "6-manfaat-memancing-yang-jarang-disadari-bantu-tubuh-bugar-dan-pikiran-lebih-tenang"],
        ["bukan-cuma-ptn-ini-5-kampus-swasta-terbaik-di-indonesia-yang-tembus-peringkat-dunia-dan-sediakan-beasiswa-full-dddfb397", "bukan-cuma-ptn-ini-5-kampus-swasta-terbaik-di-indonesia-yang-tembus-peringkat-dunia-dan-sediakan-beasiswa-full"],
        ["filosofi-eling-lan-waspada-inti-spiritual-malam-1-suro-1ec91a0c", "filosofi-eling-lan-waspada-inti-spiritual-malam-1-suro"],
        ["kejati-jabar-geledah-kantor-dprd-indramayu-dokumen-tunjangan-perumahan-20212025-diamankan-22d90722", "kejati-jabar-geledah-kantor-dprd-indramayu-dokumen-tunjangan-perumahan-20212025-diamankan"],
        ["persib-bandung-cetak-sejarah-juara-tiga-kali-beruntun-raih-bintang-kelima-o77h9k", "persib-bandung-cetak-sejarah-juara-tiga-kali-beruntun-raih-bintang-kelima"],
        ["tren-musik-2026-tiktok-bahasa-daerah-dan-peluang-bisnis-baru-7cf1cbce", "tren-musik-2026-tiktok-bahasa-daerah-dan-peluang-bisnis-baru"],
        ["ubah-lahan-kosong-jadi-sumber-pangan-universitas-sahid-edukasi-warga-menteng-dalam-budidaya-olerikultura-89d29f2b", "ubah-lahan-kosong-jadi-sumber-pangan-universitas-sahid-edukasi-warga-menteng-dalam-budidaya-olerikultura"],
      ].map(([from, to]) => ({
        source: `/berita/${from}`,
        destination: `/berita/${to}`,
        statusCode: 301,
      })),
    ];
  },
};

// Wrap with Sentry only when SENTRY_DSN is configured.
// When DSN is empty, return raw config — no source-map upload, no overhead.
const SENTRY_DSN = process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN;

if (SENTRY_DSN) {
  const { withSentryConfig } = require("@sentry/nextjs");
  module.exports = withSentryConfig(nextConfig, {
    silent: true,
    org: process.env.SENTRY_ORG,
    project: process.env.SENTRY_PROJECT,
    authToken: process.env.SENTRY_AUTH_TOKEN,
    // Source map upload — disabled if no auth token; delete maps from bundle after upload
    sourcemaps: {
      disable: !process.env.SENTRY_AUTH_TOKEN,
      deleteSourcemapsAfterUpload: true,
    },
    widenClientFileUpload: true,
  });
} else {
  module.exports = nextConfig;
}
