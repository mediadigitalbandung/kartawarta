export const revalidate = 60;
export const dynamicParams = true;

export async function generateStaticParams() {
  return [];
}

import Link from "next/link";
import Image from "next/image";
import { Metadata } from "next";
import {
  Flag,
  CheckCircle,
  Eye,
} from "lucide-react";
import CopyProtection from "@/components/artikel/CopyProtection";
import ReadingProgress from "@/components/artikel/ReadingProgress";
import ArticleViewTracker from "@/components/artikel/ArticleViewTracker";
import PrintButton from "@/components/artikel/PrintButton";
import ShareBar from "@/components/artikel/ShareBar";
import { FeaturedImage } from "@/components/artikel/FeaturedImage";
import ProductImageFrame from "@/components/products/ProductImageFrame";
import { ArticleImageFallback } from "@/components/artikel/ArticleImageFallback";
import ArticlePaginatedContent from "@/components/artikel/ArticlePaginatedContent";
import Sidebar from "@/components/layout/Sidebar";
import ArticleCard from "@/components/artikel/ArticleCard";
import BannerAd, { SidebarAd, MultiplexAd } from "@/components/ads/BannerAd";
import CommentSection from "@/components/artikel/CommentSection";
import BookmarkButton from "@/components/artikel/BookmarkButton";
import ReactionBar from "@/components/artikel/ReactionBar";
import { prisma } from "@/lib/prisma";
import { notFound } from "next/navigation";
import { getCached } from "@/lib/cache";
// Note: DOMPurify removed — content sanitized at input via API validation
import { slugify } from "@/lib/utils";
import { renderSorotanPreview } from "@/lib/seo/sorotan-quality";
import { sourceLabelFromUrl, footerSourceHref } from "@/lib/scraper/source-label";
import { faqJsonLd, newsArticleJsonLd } from "@/lib/seo/json-ld";
import {
  INDEXABLE_TAG_OVERRIDE_SLUGS,
  MIN_INDEXABLE_TAG_ARTICLES,
} from "@/lib/seo/constants";
import ReadTracker from "@/components/personalization/ReadTracker";

const INDEXABLE_TAG_OVERRIDE_SET = new Set(INDEXABLE_TAG_OVERRIDE_SLUGS);

async function getArticle(slug: string) {
  const article = await prisma.article.findUnique({
    where: { slug },
    include: {
      author: true,
      category: true,
      sources: true,
      tags: {
        include: {
          _count: { select: { articles: { where: { status: "PUBLISHED" } } } },
        },
      },
    },
  });
  return article;
}

export async function generateMetadata({ params: paramsPromise }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const params = await paramsPromise;
  const article = await getArticle(params.slug);
  if (!article) return { title: "Artikel Tidak Ditemukan" };

  const title = article.seoTitle || article.title;
  const description = article.seoDescription || article.excerpt || "";
  const ogImageUrl = `/api/og?slug=${encodeURIComponent(params.slug)}&v=${article.updatedAt.getTime()}`;

  return {
    title,
    description,
    openGraph: {
      title,
      description,
      type: "article",
      url: `/berita/${params.slug}`,
      publishedTime: article.publishedAt?.toISOString(),
      modifiedTime: article.updatedAt.toISOString(),
      authors: [article.author.name],
      section: article.category.name,
      images: [{ url: ogImageUrl, width: 1200, height: 630, alt: article.title }],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [ogImageUrl],
    },
    alternates: {
      canonical: `/berita/${params.slug}`,
    },
  };
}

// Pagination threshold tuned so typical 400–700-word articles render as a
// single page (so all the Baca Juga injections appear together, not split
// across two clicks). Only genuinely long-form (>900 words) gets paginated.
const WORDS_PER_PAGE = 800;
const TOLERANCE = 100;
const AD_INSERT_WORDS = 100; // inject ad after ~100 words
const AD_MIN_REMAINING = 80; // don't inject if less than 80 words remain
const AD_PLACEHOLDER = '<!--AD_SLOT-->';

function countWords(html: string): number {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().split(" ").filter(Boolean).length;
}

function splitTopLevelHtmlBlocks(html: string): string[] {
  if (!html) return [];
  const voidTags = new Set([
    "area", "base", "br", "col", "embed", "hr", "img", "input",
    "link", "meta", "param", "source", "track", "wbr",
  ]);
  const blocks: string[] = [];
  const tokenRegex = /<\/?([a-zA-Z0-9-]+)(?:\s[^>]*)?\/?>/g;
  let depth = 0;
  let blockStart = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(html)) !== null) {
    const fullTag = match[0];
    const tagName = match[1].toLowerCase();
    const isClosing = fullTag.startsWith("</");
    const isSelfClosing = fullTag.endsWith("/>") || voidTags.has(tagName);

    if (!isClosing && !isSelfClosing) {
      depth++;
    } else if (isClosing) {
      depth = Math.max(0, depth - 1);
      if (depth === 0) {
        const end = match.index + fullTag.length;
        const block = html.slice(blockStart, end);
        if (block.trim()) blocks.push(block);
        blockStart = end;
      }
    } else if (depth === 0 && tagName === "br") {
      // Split consecutive <br> boundaries when top-level content has no <p> wrappers
      const rest = html.slice(match.index);
      const multiBr = /^(?:<br\s*\/?>\s*){2,}/i.exec(rest);
      if (multiBr) {
        const end = match.index + multiBr[0].length;
        const block = html.slice(blockStart, end);
        if (block.trim()) blocks.push(block);
        blockStart = end;
        tokenRegex.lastIndex = end;
      }
    }
  }

  const tail = html.slice(blockStart);
  if (tail.trim()) blocks.push(tail);
  return blocks.length > 0 ? blocks : [html];
}

function injectInlineAds(html: string): string {
  if (!html) return html;

  const totalWords = countWords(html);
  if (totalWords < AD_INSERT_WORDS + AD_MIN_REMAINING) return html;

  const blocks = splitTopLevelHtmlBlocks(html);
  let result = "";
  let wordCount = 0;

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    const blockWords = countWords(block);

    result += block;
    wordCount += blockWords;

    const endsWithHeading = /<\/h[1-6]>\s*$/i.test(block);
    if (wordCount >= AD_INSERT_WORDS && !endsWithHeading && i < blocks.length - 1) {
      // Check remaining words after this point
      const remaining = blocks.slice(i + 1).join("");
      const remainingWords = countWords(remaining);

      if (remainingWords >= AD_MIN_REMAINING) {
        result += AD_PLACEHOLDER;
        wordCount = 0;
      }
    }
  }

  return result;
}

// ── Inline "Baca Juga" block ───────────────────────────────────────────────
// One single block in the middle of the article body (around the 1/3 mark)
// that lists up to BACA_JUGA_LIST_MAX related articles vertically. Lands on
// a paragraph boundary so we never break a sentence.
const BACA_JUGA_TARGET_OFFSET_RATIO = 1 / 3; // place after ~1/3 of total words
const BACA_JUGA_MIN_OFFSET_WORDS = 100;
const BACA_JUGA_MIN_REMAINING = 80;
const BACA_JUGA_LIST_MAX = 5;

function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function injectBacaJuga(
  html: string,
  related: { slug: string; title: string }[],
): string {
  if (!html || related.length === 0) return html;
  const totalWords = countWords(html);
  if (totalWords < BACA_JUGA_MIN_OFFSET_WORDS + BACA_JUGA_MIN_REMAINING) return html;

  const items = related.slice(0, BACA_JUGA_LIST_MAX);
  const targetOffset = Math.max(
    BACA_JUGA_MIN_OFFSET_WORDS,
    Math.floor(totalWords * BACA_JUGA_TARGET_OFFSET_RATIO),
  );

  // Split into complete top-level blocks; inject ONCE right after a </p>
  // block past targetOffset that still leaves enough body afterwards.
  const blocks = splitTopLevelHtmlBlocks(html);
  let result = "";
  let cumulativeWords = 0;
  let injected = false;

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    result += block;
    cumulativeWords += countWords(block);

    const isParagraphBoundary = /<\/p>\s*$/i.test(block);
    if (
      !injected &&
      isParagraphBoundary &&
      cumulativeWords >= targetOffset &&
      i < blocks.length - 1
    ) {
      const remaining = blocks.slice(i + 1).join("");
      if (countWords(remaining) >= BACA_JUGA_MIN_REMAINING) {
        const list = items
          .map(
            (p) =>
              `<li><a href="/berita/${escapeAttr(p.slug)}">${escapeAttr(p.title)}</a></li>`,
          )
          .join("");
        result +=
          `<aside class="baca-juga-list" data-baca-juga-list>` +
          `<span class="baca-juga-list-label">Baca Juga</span>` +
          `<ul>${list}</ul>` +
          `</aside>`;
        injected = true;
      }
    }
  }

  return result;
}

function splitContentIntoPages(html: string): string[] {
  if (!html) return [html];

  const totalWords = countWords(html);
  if (totalWords <= WORDS_PER_PAGE + TOLERANCE) return [html];

  const blocks = splitTopLevelHtmlBlocks(html);

  const pages: string[] = [];
  let currentPage = "";
  let currentWordCount = 0;

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    const blockWords = countWords(block);

    currentPage += block;
    currentWordCount += blockWords;

    const endsWithHeading = /<\/h[1-6]>\s*$/i.test(block);
    if (currentWordCount >= WORDS_PER_PAGE && !endsWithHeading && i < blocks.length - 1) {
      const remaining = blocks.slice(i + 1).join("");
      const remainingWords = countWords(remaining);

      if (remainingWords > TOLERANCE) {
        pages.push(currentPage.trim());
        currentPage = "";
        currentWordCount = 0;
      }
    }
  }

  if (currentPage.trim()) {
    pages.push(currentPage.trim());
  }

  return pages.length > 0 ? pages : [html];
}

export default async function ArticlePage({ params: paramsPromise }: { params: Promise<{ slug: string }> }) {
  const params = await paramsPromise;
  const article = await getArticle(params.slug);
  if (!article) notFound();

  // Fetch featured image credit if present
  let featuredImageCredit: string | null = null;
  if (article.featuredImage) {
    const media = await prisma.media.findFirst({
      where: { url: article.featuredImage },
      select: { credit: true },
    });
    featuredImageCredit = media?.credit || null;
  }

  // Non-published articles are private — only visible to author/editors/admins
  const isPublished = article.status === "PUBLISHED";

  if (!isPublished) {
    // Check if current user has access
    const { getServerSession } = await import("next-auth");
    const { authOptions } = await import("@/lib/auth");
    const session = await getServerSession(authOptions);
    const userRole = session?.user?.role || "";
    const isAuthor = session?.user?.id === article.authorId;
    const hasAccess = isAuthor || ["SUPER_ADMIN", "CHIEF_EDITOR", "EDITOR"].includes(userRole);

    if (!hasAccess) {
      notFound();
    }
  }

  // View tracking is handled client-side via <ArticleViewTracker articleId={article.id} />
  // calling POST /api/articles/view, which filters out search engine crawlers, bots,
  // and Next.js prefetch requests to align 1:1 with Google Search Console & AdSense.

  // Status label mapping for non-published preview
  const statusLabels: Record<string, { label: string; color: string }> = {
    DRAFT: { label: "Draf", color: "bg-gray-500" },
    IN_REVIEW: { label: "Sedang Direview", color: "bg-yellow-500" },
    APPROVED: { label: "Disetujui — Menunggu Publikasi", color: "bg-blue-500" },
    REJECTED: { label: "Ditolak", color: "bg-red-500" },
    ARCHIVED: { label: "Diarsipkan", color: "bg-gray-600" },
  };

  // Resolve editor/reviewer name
  let editorName: string | null = null;
  if (article.reviewedBy) {
    const reviewer = await prisma.user.findUnique({
      where: { id: article.reviewedBy },
      select: { name: true },
    });
    editorName = reviewer?.name || null;
  }

  // Fetch related articles (same category, exclude current). 10 total:
  //   - first up-to-4 used as inline "Baca Juga" suggestions in the body
  //     (actual count depends on article length: ~1 per 200 words, hard max 4)
  //   - first 6 displayed in the "Baca Lainnya" grid at the bottom
  // Inline picks overlap with the grid on purpose — readers who skim past
  // the inline link still see them in the bottom grid.
  const relatedArticles = await prisma.article.findMany({
    where: {
      status: "PUBLISHED",
      categoryId: article.categoryId,
      id: { not: article.id },
    },
    include: { author: true, category: true },
    orderBy: { publishedAt: "desc" },
    take: 10,
  });
  const inlineBacaJuga = relatedArticles.slice(0, 4).map((r) => ({
    slug: r.slug,
    title: r.title,
  }));
  const bacaLainnyaGrid = relatedArticles.slice(0, 6);

  // Sorotan cross-links: surface concise 1–2 sentence teasers (NOT full body
  // text!) so readers can jump into each standalone 10-angle deep-dive without
  // creating duplicate content between /berita/[slug] and /sorotan/[slug].
  const SOROTAN_DISPLAY_ORDER = [
    "ANALISIS", "KRONOLOGI", "DAMPAK", "FAQ", "LATAR_BELAKANG",
    "PROYEKSI", "REAKSI", "PROFIL", "HUKUM", "EKONOMI",
  ];
  const rawArticleSorotan = await prisma.sorotan.findMany({
    where: { articleId: article.id },
    select: { slug: true, title: true, angle: true, content: true },
  });
  const articleSorotan = rawArticleSorotan.sort((a, b) => {
    const ia = SOROTAN_DISPLAY_ORDER.indexOf(a.angle);
    const ib = SOROTAN_DISPLAY_ORDER.indexOf(b.angle);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });

  // Fetch trending for sidebar
  const trendingArticles = await getCached("home:trending:10", 60_000, async () => {
    const past24Hours = new Date(Date.now() - 24 * 60 * 60 * 1000);
    let trending = await prisma.article.findMany({
      where: {
        status: "PUBLISHED",
        publishedAt: { gte: past24Hours },
      },
      include: { category: true },
      orderBy: { viewCount: "desc" },
      take: 10,
    });

    if (trending.length < 6) {
      const past7Days = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      trending = await prisma.article.findMany({
        where: {
          status: "PUBLISHED",
          publishedAt: { gte: past7Days },
        },
        include: { category: true },
        orderBy: { viewCount: "desc" },
        take: 10,
      });
    }

    if (trending.length < 6) {
      trending = await prisma.article.findMany({
        where: { status: "PUBLISHED" },
        include: { category: true },
        orderBy: { viewCount: "desc" },
        take: 10,
      });
    }

    return trending;
  });

  const sidebarTrending = trendingArticles.map((a) => ({
    title: a.title,
    slug: a.slug,
    category: a.category.name,
    publishedAt: a.publishedAt
      ? new Date(a.publishedAt).toLocaleDateString("id-ID")
      : "",
    viewCount: a.viewCount,
    featuredImage: a.featuredImage,
  }));

  const appUrl = process.env.NEXT_PUBLIC_APP_URL || "https://kartawarta.com";
  const articleUrl = `${appUrl}/berita/${params.slug}`;

  // Avoid double-rendering when the article body opens with the same image as
  // the featured image at the top — strips the leading <img> or <figure>...img...</figure>
  // from `content` only when its src matches `article.featuredImage` exactly.
  // 16 articles in the wild had this from the auto-article / migration flow.
  const dedupedContent = (() => {
    const featured = article.featuredImage?.trim();
    if (!featured) return article.content;
    const figureRe = /^\s*<figure[^>]*>\s*<img[^>]*\bsrc=["']([^"']+)["'][^>]*>[\s\S]*?<\/figure>\s*/i;
    const imgRe = /^\s*<img[^>]*\bsrc=["']([^"']+)["'][^>]*\/?>\s*(?:<\/img>)?\s*/i;
    const figMatch = article.content.match(figureRe);
    if (figMatch && figMatch[1] === featured) return article.content.slice(figMatch[0].length);
    const imgMatch = article.content.match(imgRe);
    if (imgMatch && imgMatch[1] === featured) return article.content.slice(imgMatch[0].length);
    return article.content;
  })();

  // Inject inline "Baca Juga" suggestions BEFORE pagination so the threshold
  // is checked against the full article length, not the per-page slice.
  // Pagination then naturally splits the article around the injected asides.
  const contentWithBacaJuga = injectBacaJuga(dedupedContent, inlineBacaJuga);
  const contentPages = splitContentIntoPages(contentWithBacaJuga).map((pageHtml) =>
    injectInlineAds(pageHtml),
  );

  // Use shared NewsArticle builder so publisher renders as NewsMediaOrganization
  // (Google News eligibility) and stays in sync with homepage organization JSON-LD.
  const jsonLd = newsArticleJsonLd({
    title: article.title,
    slug: article.slug,
    excerpt: article.excerpt,
    content: article.content,
    featuredImage: article.featuredImage,
    // Guaranteed fallback so image[] is never empty (Google rich-result req).
    ogImageUrl: `/api/og?slug=${encodeURIComponent(article.slug)}&v=${article.updatedAt.getTime()}`,
    publishedAt: article.publishedAt,
    updatedAt: article.updatedAt,
    author: { name: article.author.name, slug: slugify(article.author.name) },
    category: { name: article.category.name, slug: article.category.slug },
    tags: article.tags.map((t: { name: string }) => ({ name: t.name })),
    wordCount: countWords(article.content),
  });

  const breadcrumbLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Beranda", item: appUrl },
      { "@type": "ListItem", position: 2, name: article.category.name, item: `${appUrl}/kategori/${article.category.slug}` },
      { "@type": "ListItem", position: 3, name: article.title },
    ],
  };

  // Parse FAQ data (JSON) if present. Accept either an array of {question, answer}
  // or an object { items: [...] }. Silently drop malformed payloads.
  let faqLd: object | null = null;
  if (article.faqData && article.faqData.trim().length > 0) {
    try {
      const parsed = JSON.parse(article.faqData) as unknown;
      const items = Array.isArray(parsed)
        ? parsed
        : (parsed as { items?: unknown[] } | null)?.items;
      if (Array.isArray(items) && items.length > 0) {
        const valid = items.filter(
          (it): it is { question: string; answer: string } =>
            typeof it === "object" &&
            it !== null &&
            typeof (it as { question?: unknown }).question === "string" &&
            typeof (it as { answer?: unknown }).answer === "string",
        );
        if (valid.length > 0) {
          faqLd = faqJsonLd(valid);
        }
      }
    } catch {
      // malformed faqData — ignore
    }
  }

  const structuredData = faqLd
    ? [jsonLd, breadcrumbLd, faqLd]
    : [jsonLd, breadcrumbLd];

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(structuredData) }}
      />
      <ReadingProgress />
      {isPublished && (
        <>
          <ReadTracker slug={article.slug} categorySlug={article.category.slug} />
          <ArticleViewTracker articleId={article.id} />
        </>
      )}
      <CopyProtection
        authorName={article.author.name}
        articleUrl={articleUrl}
        articleTitle={article.title}
        categoryName={article.category.name}
        publishedAt={article.publishedAt ? new Date(article.publishedAt).toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric" }) : ""}
      />

      <div className="bg-surface min-h-screen overflow-x-hidden">
        {/* Status banner for non-published articles */}
        {!isPublished && statusLabels[article.status] && (
          <div className={`${statusLabels[article.status].color} text-white`}>
            <div className="container-main flex items-center justify-between gap-3 py-3">
              <div className="flex items-center gap-2 min-w-0">
                <span className="flex h-2 w-2 rounded-full bg-white animate-pulse shrink-0" />
                <span className="text-xs sm:text-sm font-bold uppercase tracking-wider truncate">Preview — {statusLabels[article.status].label}</span>
              </div>
              <span className="hidden sm:inline text-xs text-white/70 shrink-0">Halaman ini hanya dapat dilihat oleh pihak terkait</span>
            </div>
          </div>
        )}

        {/* Ad — Top leaderboard (only on published) */}
        {isPublished && <BannerAd size="slim" className="bg-surface-secondary" />}

        <div className="container-main py-6 sm:py-8 lg:py-10 2xl:py-14 overflow-hidden">
          {/* Breadcrumb */}
          <nav className="mb-6 flex items-center gap-2 text-xs uppercase tracking-[0.06em] text-txt-muted" aria-label="Breadcrumb">
            <Link href="/" className="transition-colors hover:text-primary">Beranda</Link>
            <span aria-hidden="true">/</span>
            <Link href={`/kategori/${article.category.slug}`} className="transition-colors hover:text-primary">
              {article.category.name}
            </Link>
            <span aria-hidden="true">/</span>
            <span className="truncate max-w-[120px] sm:max-w-[200px] lg:max-w-[400px] text-on-surface normal-case tracking-normal font-medium">{article.title}</span>
          </nav>

          <div className="grid grid-cols-1 gap-10 lg:grid-cols-3">
            {/* Article */}
            <article className="lg:col-span-2">
              {/* Print-only header */}
              <div className="print-header hidden">
                <Image src="/kartawarta-icon.png" alt="Kartawarta" width={40} height={40} />
                <div>
                  <div className="print-title">Kartawarta</div>
                  <div className="print-subtitle">Media Berita Digital Bandung — kartawarta.com</div>
                </div>
              </div>

              {/* Category kicker & verification */}
              <div className="mb-3 flex items-center gap-3">
                <Link
                  href={`/kategori/${article.category.slug}`}
                  className="text-[11px] font-bold uppercase tracking-[0.14em] text-secondary hover:underline"
                >
                  {article.category.name}
                </Link>
                {article.verificationLabel === "VERIFIED" && (
                  <span className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-primary">
                    <CheckCircle size={12} /> Terverifikasi
                  </span>
                )}
              </div>

              {/* Title */}
              <h1 className="font-serif text-[28px] sm:text-[36px] lg:text-[42px] font-bold leading-[1.15] text-on-surface tracking-[-0.02em]">
                {article.title}
              </h1>

              {/* Excerpt / Standfirst */}
              {article.excerpt && (
                <p className="mt-4 font-serif text-[18px] sm:text-[20px] leading-[1.5] text-on-surface-variant">
                  {article.excerpt}
                </p>
              )}

              {/* Meta bar — crisp hairline-bounded dateline */}
              <div className="mt-5 border-y border-border py-3 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs sm:text-[13px] text-txt-muted">
                <span>Penulis: <span className="text-txt-primary font-medium">{article.author.name}</span></span>
                {editorName && (
                  <>
                    <span className="text-txt-muted/50">&middot;</span>
                    <span>Editor: <span className="text-txt-primary font-medium">{editorName}</span></span>
                  </>
                )}
                <span className="text-txt-muted/50">&middot;</span>
                <span>
                  {article.publishedAt
                    ? new Date(article.publishedAt).toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric" })
                    : "-"}
                </span>
                <span className="text-txt-muted/50">&middot;</span>
                <span>{article.readTime ?? 0} menit baca</span>
                <span className="text-txt-muted/50">&middot;</span>
                <span className="flex items-center gap-1">
                  <Eye size={13} aria-hidden />
                  {(article.viewCount ?? 0).toLocaleString("id-ID")} dilihat
                </span>
              </div>

              {/* Ad — below meta (removed redundant duplicate h-px border) */}
              <div className="mt-6">
                <BannerAd slot="HEADER" noWrapper />
              </div>

              {/* Featured Image */}
              {article.featuredImage && (
                <div className="group relative">
                  {!article.featuredImage.includes("/uploads/product-heroes/") &&
                  (article.content.includes("Dukungan Usaha &amp; UMKM") ||
                    article.content.includes("/produk/")) ? (
                    <ProductImageFrame
                      src={article.featuredImage}
                      alt={article.title}
                      category="Produk & UMKM"
                      aspect="16/9"
                      size="lg"
                    />
                  ) : (
                    <FeaturedImage src={article.featuredImage} alt={article.title} priority />
                  )}
                  {(() => {
                    let displayCredit = featuredImageCredit;
                    // Auto-generated drafts whose credit is missing or still
                    // says "Kartawarta" (our own site): recover the real
                    // publisher from the upstream source URL's domain.
                    const looksWrong =
                      !displayCredit ||
                      displayCredit.toLowerCase().includes("kartawarta");
                    if (article.isAutoGenerated && looksWrong) {
                      const sourceName = article.sources?.[0]?.name?.trim();
                      displayCredit =
                        sourceLabelFromUrl(article.sources?.[0]?.url) ||
                        (sourceName &&
                        !sourceName.toLowerCase().includes("kartawarta")
                          ? sourceName
                          : null) ||
                        sourceLabelFromUrl(footerSourceHref(article.content));
                    }
                    return displayCredit ? (
                      <p className="mt-2 text-right text-xs italic text-txt-muted">
                        Foto: {displayCredit}
                      </p>
                    ) : null;
                  })()}
                </div>
              )}

              {/* Article content with inline ads and client-side pagination */}
              <ArticleImageFallback />
              <ArticlePaginatedContent pages={contentPages} slug={params.slug} />

              {/* Ad — after content */}
              <div className="mt-8">
                <BannerAd slot="IN_ARTICLE" noWrapper />
              </div>

              {/* Share bar + bookmark */}
              <div className="mt-8">
                <ShareBar articleUrl={articleUrl} articleTitle={article.title} slug={params.slug} />
                <div className="mt-3 flex items-center justify-end gap-2">
                  <PrintButton />
                  <BookmarkButton slug={params.slug} />
                </div>
              </div>

              {/* Reactions — engagement emoji bar */}
              {isPublished && <ReactionBar articleId={article.id} />}

              {/* Sources */}
              {article.sources.length > 0 && (
                <div className="mt-8 border-t-2 border-primary border-b border-border bg-surface-container-low/60 p-5 sm:p-6">
                  <h3 className="mb-3 text-[11px] font-bold uppercase tracking-[0.12em] text-primary">
                    Sumber &amp; Narasumber
                  </h3>
                  <ul className="space-y-2">
                    {article.sources.map((source, i) => (
                      <li key={i} className="text-sm text-txt-secondary">
                        <strong className="text-txt-primary">{source.name}</strong>
                        {source.title && ` — ${source.title}`}
                        {source.institution && `, ${source.institution}`}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Tags — only link indexable tag hubs (>= 5 published articles or override) to avoid wasting crawl budget on 7K+ thin noindex tag pages */}
              {article.tags.length > 0 && (
                <div className="mt-8 flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-txt-secondary">Tags</span>
                  {article.tags.map((tag) => {
                    const isIndexableTag =
                      INDEXABLE_TAG_OVERRIDE_SET.has(tag.slug) ||
                      tag._count.articles >= MIN_INDEXABLE_TAG_ARTICLES;
                    return isIndexableTag ? (
                      <Link
                        key={tag.slug}
                        href={`/tag/${tag.slug}`}
                        className="text-[11px] font-semibold uppercase tracking-[0.06em] text-primary border border-border-strong rounded-none px-2.5 py-1 hover:bg-primary hover:text-white hover:border-primary transition-colors"
                      >
                        #{tag.name}
                      </Link>
                    ) : (
                      <span
                        key={tag.slug}
                        className="text-[11px] font-semibold uppercase tracking-[0.06em] text-txt-secondary border border-border rounded-none px-2.5 py-1"
                      >
                        #{tag.name}
                      </span>
                    );
                  })}
                </div>
              )}

              {/* Ad — after tags */}
              <div className="mt-6">
                <BannerAd slot="BETWEEN_SECTIONS" />
              </div>

              {/* Report button */}
              <div className="mt-8 border-t border-border pt-5">
                <Link href="/kontak?subject=Laporkan Berita" className="inline-flex items-center gap-1.5 rounded-none border border-border px-3 py-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-txt-secondary transition-colors hover:border-secondary hover:text-secondary" aria-label="Laporkan berita ini">
                  <Flag size={12} aria-hidden="true" />
                  Laporkan Berita Ini
                </Link>
              </div>

              {/* Author box */}
              <div id="author" className="mt-8 border-t-2 border-primary border-b border-border bg-surface-container-low/60 p-5 sm:p-6">
                <div className="flex gap-4 sm:gap-5">
                  {article.author.avatar ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={article.author.avatar}
                      alt={article.author.name}
                      className="h-12 w-12 sm:h-14 sm:w-14 shrink-0 rounded-none object-cover border border-border"
                    />
                  ) : (
                    <div className="flex h-12 w-12 sm:h-14 sm:w-14 shrink-0 items-center justify-center rounded-none bg-primary font-serif text-xl font-bold text-white">
                      {article.author.name.charAt(0)}
                    </div>
                  )}
                  <div className="flex-1 min-w-0">
                    <h3 className="font-serif text-lg font-bold text-on-surface">{article.author.name}</h3>
                    <p className="text-[11px] font-bold uppercase tracking-[0.1em] text-secondary">Jurnalis</p>
                    {article.author.bio && (
                      <p className="mt-2 text-sm leading-relaxed text-txt-secondary">
                        {article.author.bio}
                      </p>
                    )}
                    <Link
                      href={`/penulis/${slugify(article.author.name)}`}
                      className="mt-3 inline-block text-xs font-bold uppercase tracking-[0.08em] text-primary transition-colors hover:text-secondary"
                    >
                      Lihat semua artikel &rarr;
                    </Link>
                  </div>
                </div>
              </div>

              {/* Ad — before related */}
              <div className="mt-8">
                <BannerAd slot="FOOTER" noWrapper />
              </div>

              {/* Sorotan — teaser cards linking to standalone 10-angle deep-dives (avoids duplicating full text) */}
              {articleSorotan.length > 0 && (
                <section className="mt-10 border-t-2 border-primary border-b border-border bg-surface-container-lowest">
                  {/* Header */}
                  <div className="flex items-end justify-between gap-3 border-b border-border px-5 py-4 sm:px-6">
                    <div className="min-w-0">
                      <span className="kicker block">Bedah Mendalam</span>
                      <h2 className="font-serif text-headline-sm font-bold leading-tight tracking-tight text-on-surface">
                        Sorotan
                      </h2>
                    </div>
                    <span className="shrink-0 text-[11px] font-bold uppercase tracking-[0.1em] text-txt-muted">
                      {articleSorotan.length} sudut
                    </span>
                  </div>
                  {/* Angle teaser grid — concise preview only, full deep-dive lives on /sorotan/[slug] */}
                  <div className="grid grid-cols-1 gap-px bg-border sm:grid-cols-2 lg:grid-cols-3">
                    {articleSorotan.map((s) => {
                      const angleLabel: Record<string, string> = {
                        KRONOLOGI: "Kronologi", ANALISIS: "Analisis", DAMPAK: "Dampak",
                        LATAR_BELAKANG: "Latar Belakang", PROFIL: "Profil Tokoh", REAKSI: "Reaksi",
                        HUKUM: "Sudut Hukum", EKONOMI: "Sudut Ekonomi", PROYEKSI: "Proyeksi",
                        FAQ: "Tanya Jawab",
                      };
                      const preview = renderSorotanPreview(s.content, 120);
                      return (
                        <Link
                          key={s.slug}
                          href={`/sorotan/${s.slug}`}
                          className="group flex min-h-[140px] flex-col bg-surface-container-lowest p-4 transition-colors duration-200 hover:bg-surface-container-low sm:p-5"
                        >
                          <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-secondary">
                            {angleLabel[s.angle] || s.angle.replace(/_/g, " ")}
                          </span>
                          <h3 className="mt-2 font-serif text-[15px] font-semibold leading-snug text-on-surface line-clamp-2 transition-colors group-hover:text-primary">
                            {s.title}
                          </h3>
                          {preview && (
                            <p className="mt-1.5 text-[12px] leading-relaxed text-txt-secondary line-clamp-2">
                              {preview}
                            </p>
                          )}
                          <span className="mt-auto flex items-center gap-1 pt-3 text-[11px] font-bold uppercase tracking-[0.06em] text-primary transition-colors group-hover:text-secondary">
                            Baca
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="transition-transform duration-200 group-hover:translate-x-0.5" aria-hidden>
                              <path d="M5 12h14" /><path d="m12 5 7 7-7 7" />
                            </svg>
                          </span>
                        </Link>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Multiplex Ad Grid — Recommendations + Sponsored */}
              <MultiplexAd />

              {/* Baca Lainnya — bottom grid */}
              {bacaLainnyaGrid.length > 0 && (
                <section className="mt-10">
                  <div className="flex items-end justify-between gap-3 border-t-2 border-primary pt-3 mb-5">
                    <div>
                      <span className="kicker block">Rekomendasi</span>
                      <h2 className="font-serif text-headline-sm font-bold text-on-surface tracking-tight">
                        Baca Lainnya
                      </h2>
                    </div>
                    <Link
                      href={`/kategori/${article.category.slug}`}
                      className="section-link shrink-0 pb-0.5"
                    >
                      Lihat Semua &rarr;
                    </Link>
                  </div>
                  <div className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3">
                    {bacaLainnyaGrid.map((related) => (
                      <ArticleCard
                        key={related.slug}
                        {...related}
                        variant="standard"
                      />
                    ))}
                  </div>
                </section>
              )}

              {/* Comments — only on published articles */}
              {isPublished && (
                <>
                  <div className="my-8">
                    <BannerAd slot="BETWEEN_SECTIONS" />
                  </div>
                  <CommentSection articleId={article.id} />
                </>
              )}

              {/* Print-only footer */}
              <div className="print-footer hidden">
                &copy; {new Date().getFullYear()} Kartawarta — kartawarta.com
                <br />Artikel ini dicetak pada {new Date().toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric" })}
                <br />Sumber: {articleUrl}
              </div>
            </article>

            {/* Sidebar */}
            <div className="hidden lg:block lg:col-span-1">
              <Sidebar trending={sidebarTrending} />
              <div className="mt-5 space-y-6">
                <SidebarAd index={0} />
                <SidebarAd index={1} />
              </div>
            </div>
          </div>
        </div>

        {/* Ad — Bottom full width */}
        <div className="py-8">
          <BannerAd size="leaderboard" className="bg-surface-secondary" />
        </div>
      </div>
    </>
  );
}
