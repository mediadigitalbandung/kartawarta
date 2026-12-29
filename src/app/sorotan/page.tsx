export const revalidate = 120;

import Link from "next/link";
import { Metadata } from "next";
import { ChevronLeft, ChevronRight, Eye } from "lucide-react";
import { prisma } from "@/lib/prisma";
import { breadcrumbJsonLd } from "@/lib/seo/json-ld";

// Pagination + angle filter canonical: page 1 tanpa filter → "/sorotan",
// page>1 → "/sorotan?page=N", angle filter → "/sorotan?angle=X". Filter
// + page kombinasi self-canonical supaya Google ngerti varian ini halaman
// kontennya genuinely beda (subset by angle), bukan duplicate.
export async function generateMetadata({
  searchParams: searchParamsPromise,
}: PageProps): Promise<Metadata> {
  const searchParams = await searchParamsPromise;
  const parsedPage = Number.parseInt(searchParams.page || "1", 10);
  const page = Number.isFinite(parsedPage) && parsedPage >= 1 ? parsedPage : 1;
  const angleParam = searchParams.angle?.toUpperCase();
  const angleKey = angleParam && Object.prototype.hasOwnProperty.call(ANGLE_LABEL, angleParam) ? angleParam : null;
  const angleLabel = angleKey ? ANGLE_LABEL[angleKey] : null;

  const qs = new URLSearchParams();
  if (angleKey) qs.set("angle", angleKey);
  if (page > 1) qs.set("page", String(page));
  const canonical = qs.toString() ? `/sorotan?${qs.toString()}` : "/sorotan";

  const titleParts = ["Sorotan"];
  if (angleLabel) titleParts.push(angleLabel);
  if (page > 1) titleParts.push(`Halaman ${page}`);
  const title = titleParts.join(" — ");

  return {
    title,
    description:
      "Sorotan — sudut pandang kronologi, analisis, dampak, dan latar belakang atas berita pilihan Kartawarta (bisnis, ekonomi, pemerintahan, hukum, olahraga, dan topik lainnya).",
    robots: { index: true, follow: true },
    openGraph: {
      title: `${title} - Kartawarta`,
      description:
        "Sudut pandang kronologi, analisis, dampak, dan latar belakang atas berita pilihan Kartawarta.",
      type: "website",
    },
    alternates: { canonical },
  };
}

const PER_PAGE = 12;

// Mirror keys di src/lib/seo/sorotan-generator.ts ANGLES (10 angle aktif).
// Generator nulis 9 angle baru + FAQ legacy untuk backward-compat.
// Kalau angle baru ditambahkan ke generator, sync di sini juga.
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

const ANGLE_COLOR: Record<string, string> = {
  KRONOLOGI: "bg-blue-50 text-blue-700 border-blue-200",
  ANALISIS: "bg-amber-50 text-amber-700 border-amber-200",
  DAMPAK: "bg-rose-50 text-rose-700 border-rose-200",
  LATAR_BELAKANG: "bg-purple-50 text-purple-700 border-purple-200",
  PROFIL: "bg-emerald-50 text-emerald-700 border-emerald-200",
  REAKSI: "bg-pink-50 text-pink-700 border-pink-200",
  HUKUM: "bg-primary-light text-primary border-primary/20",
  EKONOMI: "bg-orange-50 text-orange-700 border-orange-200",
  PROYEKSI: "bg-cyan-50 text-cyan-700 border-cyan-200",
  FAQ: "bg-indigo-50 text-indigo-700 border-indigo-200",
};

const VALID_ANGLES = Object.keys(ANGLE_LABEL) as (keyof typeof ANGLE_LABEL)[];

interface PageProps {
  searchParams: Promise<{
    page?: string;
    angle?: string;
  }>;
}

export default async function SorotanListPage({ searchParams: searchParamsPromise }: PageProps) {
  const searchParams = await searchParamsPromise;
  const parsedPage = Number.parseInt(searchParams.page || "1", 10);
  const page = Number.isFinite(parsedPage) && parsedPage >= 1 ? parsedPage : 1;
  const angleParam = searchParams.angle?.toUpperCase();
  const validAngle =
    angleParam && (VALID_ANGLES as string[]).includes(angleParam)
      ? (angleParam as (typeof VALID_ANGLES)[number])
      : null;

  // Cast diperlukan karena Prisma SorotanAngle enum strict-typed dan validAngle
  // sudah kita verifikasi sebagai member set yang valid.
  const where = validAngle
    ? ({ angle: validAngle } as { angle: (typeof VALID_ANGLES)[number] })
    : {};

  const [sorotan, total] = await Promise.all([
    prisma.sorotan.findMany({
      where,
      include: {
        article: {
          select: {
            slug: true,
            title: true,
            featuredImage: true,
            category: { select: { name: true, slug: true } },
            author: { select: { name: true } },
            publishedAt: true,
            viewCount: true,
          },
        },
      },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * PER_PAGE,
      take: PER_PAGE,
    }),
    prisma.sorotan.count({ where }),
  ]);

  const totalPages = Math.max(1, Math.ceil(total / PER_PAGE));

  function buildUrl(params: { page?: number; angle?: string | null }) {
    const qs = new URLSearchParams();
    qs.set("page", String(params.page ?? page));
    const a = params.angle === undefined ? validAngle : params.angle;
    if (a) qs.set("angle", a);
    return `/sorotan?${qs.toString()}`;
  }

  const breadcrumbLd = breadcrumbJsonLd([
    { name: "Beranda", url: "/" },
    { name: "Sorotan", url: "/sorotan" },
  ]);

  return (
    <div className="bg-surface min-h-screen">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbLd) }}
      />
      <div className="container-main py-8">
        <div className="mb-6 border-t-2 border-primary pt-3">
          <span className="kicker block">Bedah Berita</span>
          <h1 className="font-serif text-headline-sm font-bold text-on-surface tracking-tight sm:text-headline-md lg:text-headline-lg">
            Sorotan
          </h1>
          <p className="mt-1.5 text-sm text-txt-secondary">
            Ringkasan sudut pandang — kronologi, analisis, dampak, dan tanya jawab — dari
            berita pilihan redaksi.
          </p>
          <p className="mt-1 text-xs text-txt-muted">
            {total.toLocaleString("id-ID")} sorotan tersedia
          </p>
        </div>

        {/* Angle filter — sharp editorial tabs */}
        <div className="mb-6 flex flex-wrap gap-0 border-b border-border-strong">
          <Link
            href={buildUrl({ page: 1, angle: null })}
            className={`px-4 py-2.5 text-[12px] font-bold uppercase tracking-[0.08em] transition-colors border-b-2 -mb-px ${
              !validAngle
                ? "border-secondary text-secondary"
                : "border-transparent text-txt-secondary hover:text-primary"
            }`}
          >
            Semua
          </Link>
          {(["KRONOLOGI", "ANALISIS", "DAMPAK", "FAQ"] as const).map((a) => (
            <Link
              key={a}
              href={buildUrl({ page: 1, angle: a })}
              className={`px-4 py-2.5 text-[12px] font-bold uppercase tracking-[0.08em] transition-colors border-b-2 -mb-px ${
                validAngle === a
                  ? "border-secondary text-secondary"
                  : "border-transparent text-txt-secondary hover:text-primary"
              }`}
            >
              {ANGLE_LABEL[a]}
            </Link>
          ))}
        </div>

        {/* List — crisp hairline grid */}
        {sorotan.length > 0 ? (
          <div className="grid grid-cols-1 gap-px bg-border border border-border sm:grid-cols-2 lg:grid-cols-3">
            {sorotan.map((s) => (
              <Link
                key={s.id}
                href={`/sorotan/${s.slug}`}
                className="group flex h-full flex-col rounded-none bg-surface-container-lowest p-5 transition-colors hover:bg-surface-container-low"
              >
                <div className="mb-2.5 flex items-center gap-2">
                  <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-secondary">
                    {ANGLE_LABEL[s.angle] ?? s.angle}
                  </span>
                  <span className="text-border-strong">·</span>
                  <span className="text-[10px] font-bold uppercase tracking-[0.1em] text-primary">
                    {s.article.category.name}
                  </span>
                </div>
                <h2 className="font-serif line-clamp-3 text-[17px] font-semibold leading-snug text-on-surface transition-colors group-hover:text-primary">
                  {s.title}
                </h2>
                <p className="mt-2 line-clamp-3 text-sm text-txt-secondary">
                  {s.content.slice(0, 200).replace(/\s+/g, " ").trim()}…
                </p>
                <div className="mt-auto pt-4 text-xs text-txt-muted">
                  <span>{s.article.author.name}</span>
                  <span className="mx-1">·</span>
                  <span>
                    {s.createdAt.toLocaleDateString("id-ID", {
                      day: "numeric",
                      month: "short",
                      year: "numeric",
                    })}
                  </span>
                  {(s.article.viewCount ?? 0) > 0 && (
                    <>
                      <span className="mx-1">·</span>
                      <span className="inline-flex items-center gap-0.5 align-middle">
                        <Eye size={11} aria-hidden />
                        {(s.article.viewCount ?? 0).toLocaleString("id-ID")}
                      </span>
                    </>
                  )}
                </div>
              </Link>
            ))}
          </div>
        ) : (
          <div className="border-t border-b border-border py-16 text-center">
            <p className="font-serif text-xl font-semibold text-on-surface">Belum ada sorotan</p>
            <p className="mt-2 text-sm text-txt-muted">
              Sorotan akan muncul setelah redaksi mempublikasikan artikel baru.
            </p>
          </div>
        )}

        {/* Pagination */}
        {totalPages > 1 && (
          <div className="mt-10 flex items-center justify-center gap-2">
            {page > 1 ? (
              <Link
                href={buildUrl({ page: page - 1 })}
                className="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-4 py-2 text-sm font-medium text-txt-primary transition-all hover:border-primary hover:text-primary"
              >
                <ChevronLeft size={16} />
                <span className="hidden sm:inline">Sebelumnya</span>
              </Link>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-4 py-2 text-sm font-medium text-txt-muted opacity-50">
                <ChevronLeft size={16} />
                <span className="hidden sm:inline">Sebelumnya</span>
              </span>
            )}
            <span className="text-sm font-medium text-txt-secondary">
              Halaman {page} dari {totalPages}
            </span>
            {page < totalPages ? (
              <Link
                href={buildUrl({ page: page + 1 })}
                className="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-4 py-2 text-sm font-medium text-txt-primary transition-all hover:border-primary hover:text-primary"
              >
                <span className="hidden sm:inline">Selanjutnya</span>
                <ChevronRight size={16} />
              </Link>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-4 py-2 text-sm font-medium text-txt-muted opacity-50">
                <span className="hidden sm:inline">Selanjutnya</span>
                <ChevronRight size={16} />
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
