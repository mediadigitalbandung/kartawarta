"use client";

import { useEffect, useState } from "react";
import BannerAd from "@/components/ads/BannerAd";

const AD_PLACEHOLDER = "<!--AD_SLOT-->";

interface ArticlePaginatedContentProps {
  pages: string[];
  slug: string;
}

/**
 * Renders article body HTML with inline ad slots and client-side pagination.
 *
 * Moving `?page=N` reading out of the Server Component lets
 * `/berita/[slug]/page.tsx` use Next.js ISR (`revalidate = 60`) instead of
 * opting into `no-store` dynamic SSR on every request, dramatically improving
 * TTFB, crawl budget, and Cloudflare edge caching while keeping `?page=N`
 * deep links and pagination UI working identically.
 */
export default function ArticlePaginatedContent({
  pages,
  slug,
}: ArticlePaginatedContentProps) {
  const totalPages = pages.length;
  const [currentPage, setCurrentPage] = useState(1);

  // Sync with ?page=N on initial load and browser back/forward navigation.
  useEffect(() => {
    if (totalPages <= 1) return;

    const readPage = () => {
      const sp = new URLSearchParams(window.location.search);
      const parsed = parseInt(sp.get("page") || "1", 10);
      const clamped = Math.min(
        Math.max(1, Number.isFinite(parsed) ? parsed : 1),
        totalPages,
      );
      setCurrentPage(clamped);
    };

    readPage();
    window.addEventListener("popstate", readPage);
    return () => window.removeEventListener("popstate", readPage);
  }, [totalPages]);

  const goToPage = (page: number) => {
    const clamped = Math.min(Math.max(1, page), totalPages);
    setCurrentPage(clamped);

    const url = clamped === 1 ? `/berita/${slug}` : `/berita/${slug}?page=${clamped}`;
    window.history.pushState(null, "", url);

    const body = document.querySelector("[data-article-body]");
    if (body) {
      body.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  const activeHtml = pages[currentPage - 1] || pages[0] || "";

  return (
    <>
      <div data-article-body className="mt-8 max-w-full overflow-hidden">
        {activeHtml.includes(AD_PLACEHOLDER) ? (
          activeHtml.split(AD_PLACEHOLDER).map((chunk, i, arr) => (
            <div key={`${currentPage}-${i}`}>
              <div
                className="article-content text-base sm:text-[17px] leading-[1.8] break-words text-justify"
                dangerouslySetInnerHTML={{ __html: chunk }}
              />
              {i < arr.length - 1 && (
                <div className="my-6 overflow-hidden">
                  <BannerAd slot="IN_ARTICLE" noWrapper />
                </div>
              )}
            </div>
          ))
        ) : (
          <div
            className="article-content text-base sm:text-[17px] leading-[1.8] break-words text-justify"
            dangerouslySetInnerHTML={{ __html: activeHtml }}
          />
        )}
      </div>

      {totalPages > 1 && (
        <div className="mt-8 flex flex-col gap-3 rounded-sm border border-border bg-surface-secondary p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="text-xs sm:text-sm text-txt-secondary">
            Halaman <span className="font-bold text-txt-primary">{currentPage}</span> dari{" "}
            <span className="font-bold text-txt-primary">{totalPages}</span>
          </div>
          <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
            {currentPage > 1 && (
              <button
                type="button"
                onClick={() => goToPage(currentPage - 1)}
                className="btn-secondary px-3 sm:px-4 py-1.5 sm:py-2 text-xs sm:text-sm"
              >
                ← <span className="hidden sm:inline">Sebelumnya</span>
              </button>
            )}
            {Array.from({ length: totalPages }, (_, i) => (
              <button
                key={i + 1}
                type="button"
                onClick={() => goToPage(i + 1)}
                className={`flex h-8 w-8 sm:h-9 sm:w-9 items-center justify-center rounded-full text-xs sm:text-sm font-semibold transition-colors ${
                  currentPage === i + 1
                    ? "bg-primary text-white"
                    : "hover:bg-surface-tertiary text-txt-secondary"
                }`}
              >
                {i + 1}
              </button>
            ))}
            {currentPage < totalPages && (
              <button
                type="button"
                onClick={() => goToPage(currentPage + 1)}
                className="btn-primary px-3 sm:px-4 py-1.5 sm:py-2 text-xs sm:text-sm"
              >
                <span className="hidden sm:inline">Selanjutnya</span> →
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
