export const revalidate = 120; // ISR: revalidate author page every 2 minutes

import { Metadata } from "next";
import ArticleCard from "@/components/artikel/ArticleCard";
import { FileText, Eye, Calendar } from "lucide-react";
import { prisma } from "@/lib/prisma";
import { notFound } from "next/navigation";
import { slugify } from "@/lib/utils";

async function getAuthorBySlug(slug: string) {
  // Public profile — never pull password/email/phone into request memory.
  const users = await prisma.user.findMany({
    where: { isActive: true },
    select: {
      id: true,
      name: true,
      bio: true,
      role: true,
      specialization: true,
      keahlian: true,
      portofolio: true,
      mediaSosial: true,
      avatar: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  return users.find((u) => slugify(u.name) === slug) || null;
}

function safeHttpUrls(...rawValues: (string | null | undefined)[]): string[] {
  const out: string[] = [];
  for (const raw of rawValues) {
    if (!raw) continue;
    for (const token of raw.split(/[\s,;\n]+/)) {
      const s = token.trim();
      if (/^https?:\/\//i.test(s) && !out.includes(s)) {
        out.push(s);
      }
    }
  }
  return out;
}

const ROLE_LABELS: Record<string, string> = {
  SUPER_ADMIN: "Pemimpin Umum / Redaksi",
  CHIEF_EDITOR: "Pemimpin Redaksi",
  EDITOR: "Editor",
  SENIOR_JOURNALIST: "Jurnalis Senior",
  JOURNALIST: "Jurnalis",
  CONTRIBUTOR: "Kontributor",
};

export async function generateMetadata({ params: paramsPromise }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const params = await paramsPromise;
  const author = await getAuthorBySlug(params.slug);
  if (!author) return { title: "Penulis Tidak Ditemukan" };

  // AdSense thin-content: a profile with zero published articles (e.g. a
  // system/auto-content account) is a thin page — noindex it. Real bylines
  // with published work stay indexable (E-E-A-T signal).
  const publishedCount = await prisma.article.count({
    where: { status: "PUBLISHED", authorId: author.id },
  });
  const indexable = publishedCount > 0;
  const siteUrl = process.env.NEXT_PUBLIC_APP_URL || "https://kartawarta.com";
  const avatarUrl = author.avatar
    ? /^https?:\/\//i.test(author.avatar)
      ? author.avatar
      : `${siteUrl}${author.avatar.startsWith("/") ? "" : "/"}${author.avatar}`
    : undefined;
  const description = author.bio || `Profil ${ROLE_LABELS[author.role] || "Penulis"} ${author.name} di Kartawarta.`;

  return {
    title: `${author.name} - Penulis`,
    description,
    openGraph: {
      title: `${author.name} — Kartawarta`,
      description,
      type: "profile",
      url: `${siteUrl}/penulis/${params.slug}`,
      ...(avatarUrl ? { images: [{ url: avatarUrl, alt: author.name }] } : {}),
    },
    robots: indexable
      ? undefined
      : { index: false, follow: true, googleBot: { index: false } },
    alternates: {
      canonical: `/penulis/${params.slug}`,
    },
  };
}

export default async function PenulisPage({ params: paramsPromise }: { params: Promise<{ slug: string }> }) {
  const params = await paramsPromise;
  const author = await getAuthorBySlug(params.slug);
  if (!author) notFound();

  const [articles, viewAgg] = await Promise.all([
    prisma.article.findMany({
      where: { status: "PUBLISHED", authorId: author.id },
      include: { author: { select: { name: true, avatar: true } }, category: true },
      orderBy: { publishedAt: "desc" },
    }),
    prisma.article.aggregate({
      where: { status: "PUBLISHED", authorId: author.id },
      _sum: { viewCount: true },
    }),
  ]);

  const totalArticles = articles.length;
  const totalViews = viewAgg._sum.viewCount || 0;
  const joinedDate = author.createdAt.toLocaleDateString("id-ID", {
    month: "long",
    year: "numeric",
  });

  const siteUrl = process.env.NEXT_PUBLIC_APP_URL || "https://kartawarta.com";
  const avatarUrl = author.avatar
    ? /^https?:\/\//i.test(author.avatar)
      ? author.avatar
      : `${siteUrl}${author.avatar.startsWith("/") ? "" : "/"}${author.avatar}`
    : undefined;
  const knowsAbout = [author.specialization, author.keahlian]
    .filter(Boolean)
    .flatMap((v) => v!.split(",").map((s) => s.trim()).filter(Boolean));
  const sameAs = safeHttpUrls(author.mediaSosial, author.portofolio);
  const jobTitle = ROLE_LABELS[author.role] || author.role.replace(/_/g, " ");

  const authorJsonLd = {
    "@context": "https://schema.org",
    "@type": "ProfilePage",
    dateCreated: author.createdAt.toISOString(),
    dateModified: author.updatedAt.toISOString(),
    mainEntity: {
      "@type": "Person",
      name: author.name,
      alternateName: params.slug,
      jobTitle,
      description: author.bio || `${jobTitle} di Kartawarta`,
      url: `${siteUrl}/penulis/${params.slug}`,
      ...(avatarUrl ? { image: avatarUrl } : {}),
      ...(knowsAbout.length > 0 ? { knowsAbout } : {}),
      ...(sameAs.length > 0 ? { sameAs } : {}),
      worksFor: {
        "@type": "NewsMediaOrganization",
        name: "Kartawarta",
        url: siteUrl,
      },
    },
    breadcrumb: {
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Beranda", item: siteUrl },
        { "@type": "ListItem", position: 2, name: author.name, item: `${siteUrl}/penulis/${params.slug}` },
      ],
    },
  };

  return (
    <div className="bg-surface min-h-screen">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(authorJsonLd) }} />
      <div className="container-main py-8">
        {/* Author profile */}
        <div className="border-t-2 border-primary border-b border-border bg-surface-container-low/60 p-6">
          <div className="flex flex-col items-center gap-6 sm:flex-row sm:items-start">
            {author.avatar ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={author.avatar}
                alt={author.name}
                className="h-24 w-24 shrink-0 rounded-none border border-border object-cover"
              />
            ) : (
              <div className="flex h-24 w-24 shrink-0 items-center justify-center rounded-none bg-primary font-serif text-4xl font-bold text-white">
                {author.name.charAt(0)}
              </div>
            )}
            <div className="flex-1 text-center sm:text-left">
              <span className="kicker block">{jobTitle}</span>
              <h1 className="mt-1 font-serif text-headline-sm font-bold text-on-surface sm:text-headline-md lg:text-headline-lg">
                {author.name}
              </h1>
              {author.specialization && (
                <p className="mt-1 text-sm text-txt-muted">
                  Spesialisasi: {author.specialization}
                </p>
              )}
              {author.bio && (
                <p className="mt-3 max-w-xl text-sm text-txt-secondary">
                  {author.bio}
                </p>
              )}

              <div className="mt-4 flex flex-wrap justify-center gap-4 sm:gap-6 sm:justify-start">
                <div className="flex items-center gap-1.5 text-sm text-txt-muted">
                  <FileText size={14} />
                  <span className="font-semibold text-txt-primary">
                    {totalArticles}
                  </span>{" "}
                  artikel
                </div>
                <div className="flex items-center gap-1.5 text-sm text-txt-muted">
                  <Eye size={14} />
                  <span className="font-semibold text-txt-primary">
                    {totalViews.toLocaleString("id-ID")}
                  </span>{" "}
                  views
                </div>
                <div className="flex items-center gap-1.5 text-sm text-txt-muted">
                  <Calendar size={14} />
                  Bergabung {joinedDate}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Articles by author */}
        <div className="mt-8">
          <div className="mb-5 border-t-2 border-primary pt-3">
            <span className="kicker block">Arsip Penulis</span>
            <h2 className="font-serif text-headline-sm font-bold text-on-surface">
              Artikel oleh {author.name}
            </h2>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:gap-5 lg:grid-cols-3">
            {articles.map((article) => (
              <ArticleCard key={article.slug} {...article} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
