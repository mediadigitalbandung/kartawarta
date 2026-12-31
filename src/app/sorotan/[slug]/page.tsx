export const revalidate = 60;

import Link from "next/link";
import Image from "next/image";
import { Metadata } from "next";
import { notFound } from "next/navigation";
import { ArrowRight, BookOpen, Eye } from "lucide-react";
import { prisma } from "@/lib/prisma";
import {
  articleJsonLd,
  breadcrumbJsonLd,
  faqJsonLd,
  organizationJsonLd,
} from "@/lib/seo/json-ld";
import {
  clampSorotanTitle,
  extractFaqItems,
  isSorotanSlugApprovedForIndex,
  renderSorotanPreview,
  renderSorotanSafeHtml,
} from "@/lib/seo/sorotan-quality";

// Uniform editorial styling across all angles.
const ANGLE_LABEL: Record<string, string> = {
  KRONOLOGI: "Kronologi",
  ANALISIS: "Analisis",
  DAMPAK: "Dampak",
  LATAR_BELAKANG: "Latar Belakang",
  PROFIL: "Profil Tokoh",
  REAKSI: "Reaksi",
  HUKUM: "Sudut Hukum",
  EKONOMI: "Sudut Ekonomi",
  PROYEKSI: "Proyeksi",
  FAQ: "Tanya Jawab",
};

async function getSorotan(slug: string) {
  return prisma.sorotan.findUnique({
    where: { slug },
    include: {
      article: {
        include: {
          author: true,
          category: true,
        },
      },
    },
  });
}

export async function generateMetadata({ params: paramsPromise }: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const params = await paramsPromise;
  const sorotan = await getSorotan(params.slug);
  if (!sorotan) return { title: "Sorotan Tidak Ditemukan" };

  const title = clampSorotanTitle(
    sorotan.title || `${ANGLE_LABEL[sorotan.angle] ?? sorotan.angle} — ${sorotan.article.title}`,
    sorotan.article.title,
  );
  const description = renderSorotanPreview(sorotan.content, 155);
  const allowIndex =
    sorotan.article.status === "PUBLISHED" &&
    (await isSorotanSlugApprovedForIndex(params.slug, sorotan.content));

  return {
    title,
    description,
    // Progressive quality gate: only Sorotan entries with >= 450 words + rich
    // HTML structure AND within `SystemSetting.sorotan_index_limit` are indexed.
    // Older thin plain-text entries stay `noindex, follow` until upgraded so
    // Google doesn't dump ~24K pages into "Crawled - currently not indexed".
    robots: allowIndex
      ? {
          index: true,
          follow: true,
          googleBot: { index: true, follow: true, "max-image-preview": "large" },
        }
      : {
          index: false,
          follow: true,
          googleBot: { index: false, follow: true },
        },
    openGraph: {
      title,
      description,
      type: "article",
      publishedTime: sorotan.createdAt.toISOString(),
      modifiedTime: sorotan.updatedAt.toISOString(),
      authors: [sorotan.article.author.name],
      section: sorotan.article.category.name,
      ...(sorotan.article.featuredImage && {
        images: [
          {
            url: sorotan.article.featuredImage,
            width: 1200,
            height: 630,
            alt: sorotan.title,
          },
        ],
      }),
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      ...(sorotan.article.featuredImage && {
        images: [sorotan.article.featuredImage],
      }),
    },
    alternates: {
      canonical: `/sorotan/${params.slug}`,
    },
  };
}

export default async function SorotanDetailPage({ params: paramsPromise }: {
  params: Promise<{ slug: string }>;
}) {
  const params = await paramsPromise;
  const sorotan = await getSorotan(params.slug);
  if (!sorotan) notFound();

  const { article } = sorotan;
  const appUrl =
    process.env.NEXT_PUBLIC_APP_URL || "https://kartawarta.com";
  const sorotanUrl = `${appUrl}/sorotan/${sorotan.slug}`;
  const angleLabel = ANGLE_LABEL[sorotan.angle] ?? sorotan.angle;

  // JSON-LD. Sorotan adalah re-framing dari artikel utama (long-tail SEO),
  // jadi WAJIB declare isBasedOn → article asli supaya Google ngerti relasi
  // dan tidak nge-flag thin/duplicate content. Plus mainEntityOfPage = sorotan
  // URL (self) supaya Google tetap bisa rank halaman sorotan untuk query
  // long-tail spesifik (e.g. "kronologi kasus X").
  const articleLdBase = articleJsonLd(
    {
      title: sorotan.title,
      slug: sorotan.slug,
      excerpt: sorotan.content.slice(0, 200),
      content: sorotan.content,
      featuredImage: article.featuredImage,
      publishedAt: sorotan.createdAt,
      updatedAt: sorotan.updatedAt,
      author: { name: article.author.name },
      category: {
        name: article.category.name,
        slug: article.category.slug,
      },
    },
    `/sorotan/${sorotan.slug}`,
  ) as Record<string, unknown>;
  const articleLd = {
    ...articleLdBase,
    isBasedOn: `${appUrl}/berita/${article.slug}`,
    about: {
      "@type": "NewsArticle",
      headline: article.title,
      url: `${appUrl}/berita/${article.slug}`,
      ...(article.publishedAt && { datePublished: article.publishedAt.toISOString() }),
    },
  };

  // Breadcrumb taut sorotan ke artikel induk supaya search engine + reader
  // dapat path balik yang jelas: Home → Berita → Article → Sorotan-angle.
  const breadcrumbLd = breadcrumbJsonLd([
    { name: "Beranda", url: "/" },
    { name: article.category.name, url: `/kategori/${article.category.slug}` },
    { name: article.title, url: `/berita/${article.slug}` },
    { name: angleLabel, url: `/sorotan/${sorotan.slug}` },
  ]);

  const orgLd = organizationJsonLd();
  const faqItems = sorotan.angle === "FAQ" ? extractFaqItems(sorotan.content) : [];
  const jsonLdBlocks: unknown[] = [articleLd, breadcrumbLd, orgLd];
  if (faqItems.length >= 2) {
    jsonLdBlocks.push(faqJsonLd(faqItems));
  }

  const safeHtml = renderSorotanSafeHtml(sorotan.content);

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(jsonLdBlocks),
        }}
      />

      <div className="bg-surface min-h-screen">
        <div className="container-main py-6 sm:py-8 lg:py-10 2xl:py-14">
          {/* Breadcrumb */}
          <nav
            className="mb-6 flex items-center gap-2 text-xs uppercase tracking-[0.06em] text-txt-muted"
            aria-label="Breadcrumb"
          >
            <Link href="/" className="transition-colors hover:text-primary">
              Beranda
            </Link>
            <span aria-hidden="true">/</span>
            <Link
              href="/sorotan"
              className="transition-colors hover:text-primary"
            >
              Sorotan
            </Link>
            <span aria-hidden="true">/</span>
            <span className="truncate max-w-[200px] sm:max-w-[400px] text-on-surface normal-case tracking-normal font-medium">
              {sorotan.title}
            </span>
          </nav>

          <div className="grid grid-cols-1 gap-10 lg:grid-cols-3">
            <article className="lg:col-span-2">
              {/* Angle kicker + category */}
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center rounded-none bg-secondary px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-[0.12em] text-white">
                  Sorotan · {angleLabel}
                </span>
                <span className="text-border-strong" aria-hidden="true">·</span>
                <Link
                  href={`/kategori/${article.category.slug}`}
                  className="text-[11px] font-bold uppercase tracking-[0.12em] text-primary hover:underline"
                >
                  {article.category.name}
                </Link>
              </div>

              {/* Title */}
              <h1 className="font-serif text-headline-sm font-extrabold leading-tight text-txt-primary tracking-tight sm:text-headline-md lg:text-display-sm">
                {sorotan.title}
              </h1>

              {/* Meta */}
              <div className="mt-4 text-sm text-txt-muted">
                <span>
                  Penulis artikel sumber:{" "}
                  <span className="text-txt-primary font-medium">
                    {article.author.name}
                  </span>
                </span>
                <span className="mx-2">·</span>
                <span>
                  {sorotan.createdAt.toLocaleDateString("id-ID", {
                    day: "numeric",
                    month: "long",
                    year: "numeric",
                  })}
                </span>
                {(article.viewCount ?? 0) > 0 && (
                  <>
                    <span className="mx-2">·</span>
                    <span className="inline-flex items-center gap-1 align-middle">
                      <Eye size={13} aria-hidden />
                      {(article.viewCount ?? 0).toLocaleString("id-ID")} dilihat
                    </span>
                  </>
                )}
              </div>

              <div className="mt-6 h-px bg-border" />

              {/* Featured image from source article */}
              {article.featuredImage && (
                <div className="relative mt-6 aspect-[16/9] overflow-hidden rounded-none">
                  <Image
                    src={article.featuredImage}
                    alt={sorotan.title}
                    fill
                    className="object-cover"
                  />
                </div>
              )}

              {/* Content — supports both rich structured HTML (h2/h3/ul/strong) and legacy paragraphs */}
              <div
                className="article-content mt-8 text-[17px] leading-[1.8] text-on-surface/90"
                dangerouslySetInnerHTML={{ __html: safeHtml }}
              />

              {/* Continue-reading CTA — sharp editorial rule banner */}
              <div className="mt-10 border-t-2 border-primary border-b border-border bg-surface-container-low/70">
                <div className="px-6 pt-5 pb-1">
                  <span className="kicker inline-flex items-center gap-1.5">
                    <BookOpen size={12} />
                    Selesai Baca Sorotan?
                  </span>
                </div>
                <div className="px-6 pb-6">
                  <h3 className="mt-2 font-serif text-headline-sm font-bold text-on-surface leading-tight">
                    Lanjutkan ke artikel utama
                  </h3>
                  <p className="mt-2 line-clamp-2 text-sm font-semibold text-on-surface">
                    {article.title}
                  </p>
                  <p className="mt-1.5 text-xs text-txt-secondary">
                    Versi lengkap dengan semua fakta, narasumber, kutipan, dan konteks latar belakang.
                  </p>
                  <Link
                    href={`/berita/${article.slug}`}
                    className="mt-4 inline-flex items-center gap-2 rounded-none bg-primary px-5 py-2.5 text-label-sm font-bold uppercase tracking-[0.08em] text-white transition-colors hover:bg-secondary"
                  >
                    Lanjut Baca Artikel Lengkap
                    <ArrowRight size={14} />
                  </Link>
                </div>
              </div>
            </article>

            {/* Sidebar / Mobile below-article: other angles for the same article */}
            <aside className="lg:col-span-1">
              <OtherAngles articleId={article.id} currentSlug={sorotan.slug} />
            </aside>
          </div>

          <meta itemProp="url" content={sorotanUrl} />
        </div>
      </div>
    </>
  );
}

async function OtherAngles({
  articleId,
  currentSlug,
}: {
  articleId: string;
  currentSlug: string;
}) {
  const others = await prisma.sorotan.findMany({
    where: { articleId, slug: { not: currentSlug } },
    orderBy: { angle: "asc" },
  });

  if (others.length === 0) return null;

  return (
    <div className="border-t-2 border-primary bg-surface-container-lowest border-b border-border p-5">
      <span className="kicker block">Bedah Lanjutan</span>
      <h3 className="mb-4 font-serif text-title-lg font-bold text-on-surface">
        Sudut Pandang Lain
      </h3>
      <ul className="divide-y divide-border">
        {others.map((o) => (
          <li key={o.id}>
            <Link
              href={`/sorotan/${o.slug}`}
              className="group block py-3 transition-colors hover:bg-surface-container-low/60 -mx-2 px-2"
            >
              <span className="block text-[10px] font-bold uppercase tracking-[0.12em] text-secondary">
                {ANGLE_LABEL[o.angle] ?? o.angle}
              </span>
              <p className="mt-1 font-serif text-[14px] font-semibold leading-snug text-on-surface transition-colors group-hover:text-primary line-clamp-2">
                {o.title}
              </p>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
