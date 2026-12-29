"use client";

import Link from "next/link";
import Image from "next/image";
import { useState, useEffect, useCallback, useMemo } from "react";
import { Pause, Play } from "lucide-react";
import ClientDate from "@/components/ClientDate";

interface HeroArticle {
  slug: string;
  title: string;
  excerpt?: string | null;
  featuredImage?: string | null;
  publishedAt: string | Date | null;
  author: { name: string };
  category: { name: string; slug: string };
}

interface HeroCarouselProps {
  main: HeroArticle[];
  side: HeroArticle[];
}

const SIDE_PAGE_SIZE = 3;

export default function HeroCarousel({ main, side }: HeroCarouselProps) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [sidePageIndex, setSidePageIndex] = useState(0);
  const [isPaused, setIsPaused] = useState(false);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    setPrefersReducedMotion(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setPrefersReducedMotion(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const next = useCallback(() => {
    setActiveIndex((prev) => (prev + 1) % main.length);
  }, [main.length]);

  const sidePages = useMemo(() => {
    const pages: HeroArticle[][] = [];
    for (let i = 0; i < side.length; i += SIDE_PAGE_SIZE) {
      const chunk = side.slice(i, i + SIDE_PAGE_SIZE);
      if (chunk.length === SIDE_PAGE_SIZE) pages.push(chunk);
    }
    if (pages.length === 0 && side.length > 0) pages.push(side.slice(0, SIDE_PAGE_SIZE));
    return pages;
  }, [side]);

  const totalSidePages = sidePages.length;

  const nextSide = useCallback(() => {
    setSidePageIndex((prev) => (prev + 1) % Math.max(1, totalSidePages));
  }, [totalSidePages]);

  useEffect(() => {
    if (isPaused || main.length <= 1 || prefersReducedMotion) return;
    const timer = setInterval(next, 6000);
    return () => clearInterval(timer);
  }, [isPaused, next, main.length, prefersReducedMotion]);

  useEffect(() => {
    if (isPaused || totalSidePages <= 1 || prefersReducedMotion) return;
    const timer = setInterval(nextSide, 8000);
    return () => clearInterval(timer);
  }, [isPaused, nextSide, totalSidePages, prefersReducedMotion]);

  if (main.length === 0) return null;

  return (
    <section
      className="bg-on-surface"
      onMouseEnter={() => setIsPaused(true)}
      onMouseLeave={() => setIsPaused(false)}
    >
      <div className="container-main py-0">
        <div
          role="region"
          aria-roledescription="carousel"
          aria-label="Hero artikel utama"
          aria-live="polite"
          className="grid grid-cols-1 sm:grid-cols-12 min-h-[22rem] sm:min-h-[28rem] lg:min-h-[34rem]"
        >
          {/* Main story — 8 cols on sm+, full width below sm */}
          <div className="sm:col-span-8 relative overflow-hidden">
            {main.map((a, i) => (
              <Link
                key={a.slug}
                href={`/berita/${a.slug}`}
                className={`block absolute inset-0 transition-opacity duration-700 ease-in-out group ${
                  i === activeIndex ? "opacity-100 z-10" : "opacity-0 z-0 pointer-events-none"
                }`}
              >
                {a.featuredImage ? (
                  <Image
                    src={a.featuredImage}
                    alt={a.title}
                    fill
                    sizes="(max-width: 640px) 100vw, (max-width: 1152px) 66vw, 768px"
                    className="object-cover transition-transform duration-[6000ms] ease-linear group-hover:scale-[1.02]"
                    style={{ transform: i === activeIndex ? "scale(1.04)" : "scale(1)" }}
                    priority={i === 0}
                  />
                ) : (
                  <div className="absolute inset-0 bg-primary" />
                )}
                <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/45 to-transparent" />
                <div className="absolute bottom-0 left-0 right-0 px-5 py-6 pb-12 sm:px-10 sm:py-10 lg:px-12 lg:py-11">
                  <span className="mb-2 sm:mb-3 inline-flex items-center rounded-none bg-secondary px-2.5 py-0.5 text-[10px] sm:text-[11px] font-bold uppercase tracking-[0.14em] text-white">
                    {a.category.name}
                  </span>
                  <h2 className="font-serif text-headline-sm sm:text-display-sm lg:text-display-md text-white leading-[1.15] sm:leading-[1.1] max-w-2xl pr-4 line-clamp-3">
                    {a.title}
                  </h2>
                  {a.excerpt && (
                    <p className="mt-3 sm:mt-4 text-body-md text-white/75 max-w-xl line-clamp-2 max-sm:hidden">
                      {a.excerpt}
                    </p>
                  )}
                  <div className="mt-2 sm:mt-4 flex items-center gap-2 sm:gap-3 text-[11px] uppercase tracking-wider text-white/60">
                    <span className="text-white/80 font-semibold">{a.author.name}</span>
                    <span>/</span>
                    <span><ClientDate date={a.publishedAt} format="relative" /></span>
                  </div>
                </div>
              </Link>
            ))}

            {/* Layout height spacer */}
            <div className="relative h-full min-h-[20rem] sm:min-h-full invisible" aria-hidden="true" />

            {/* Accessible progress bars (24px+ tap target) + pause/play */}
            <div className="absolute bottom-2 sm:bottom-3 left-5 sm:left-10 lg:left-12 z-20 flex items-center gap-1">
              {main.map((_, i) => (
                <button
                  key={i}
                  onClick={() => setActiveIndex(i)}
                  className="group flex h-6 items-center px-0.5"
                  aria-label={`Slide ${i + 1} dari ${main.length}`}
                  aria-current={i === activeIndex ? "true" : "false"}
                >
                  <span
                    className={`block h-1 rounded-none transition-all duration-300 ${
                      i === activeIndex ? "w-8 bg-secondary" : "w-3 bg-white/40 group-hover:bg-white/70"
                    }`}
                  />
                </button>
              ))}
              <button
                onClick={() => setIsPaused((p) => !p)}
                aria-label={isPaused ? "Putar otomatis hero" : "Jeda otomatis hero"}
                className="ml-1 flex h-6 w-6 items-center justify-center rounded-none bg-white/15 hover:bg-white/30 transition-colors text-white"
              >
                {isPaused ? <Play size={10} aria-hidden /> : <Pause size={10} aria-hidden />}
              </button>
            </div>
          </div>

          {/* Side stories — vertical stack on sm+; readable stacked rows on mobile (<sm) */}
          <div className="sm:col-span-4 relative overflow-hidden border-t border-white/15 sm:border-t-0 sm:border-l sm:border-white/10">
            {/* Mobile (<sm): clean horizontal-list stack with readable typography */}
            <div className="sm:hidden divide-y divide-white/10 bg-on-surface">
              {sidePages[sidePageIndex]?.map((a) => (
                <Link
                  key={a.slug}
                  href={`/berita/${a.slug}`}
                  className="flex items-center gap-3 p-3.5 transition-colors active:bg-white/5"
                >
                  {a.featuredImage ? (
                    <div className="relative h-16 w-24 shrink-0 overflow-hidden bg-primary">
                      <Image
                        src={a.featuredImage}
                        alt={a.title}
                        fill
                        sizes="96px"
                        className="object-cover"
                      />
                    </div>
                  ) : (
                    <div className="h-16 w-24 shrink-0 bg-primary" />
                  )}
                  <div className="min-w-0 flex-1">
                    <span className="block text-[10px] font-bold uppercase tracking-[0.12em] text-secondary">
                      {a.category.name}
                    </span>
                    <h2 className="mt-0.5 font-serif text-[14px] font-semibold leading-snug text-white line-clamp-2">
                      {a.title}
                    </h2>
                    <span className="mt-1 block text-[10px] uppercase tracking-wider text-white/55">
                      <ClientDate date={a.publishedAt} format="relative" />
                    </span>
                  </div>
                </Link>
              ))}
            </div>

            {/* Desktop/Tablet (sm+): rotating vertical photo stack */}
            <div className="hidden sm:block relative h-full min-h-[28rem] lg:min-h-[34rem]">
              {sidePages.map((pageItems, pageIdx) => (
                <div
                  key={pageIdx}
                  className={`absolute inset-0 flex flex-col gap-px bg-white/10 transition-opacity duration-700 ease-in-out ${
                    pageIdx === sidePageIndex ? "opacity-100 z-10" : "opacity-0 z-0 pointer-events-none"
                  }`}
                >
                  {pageItems.map((a) => (
                    <Link
                      key={a.slug}
                      href={`/berita/${a.slug}`}
                      className="group relative flex-1 overflow-hidden bg-primary"
                    >
                      <div className="absolute inset-0">
                        {a.featuredImage ? (
                          <Image
                            src={a.featuredImage}
                            alt={a.title}
                            fill
                            sizes="(max-width: 1152px) 33vw, 384px"
                            className="object-cover transition-transform duration-[6000ms] ease-linear group-hover:scale-[1.02]"
                            style={{
                              transform:
                                pageIdx === sidePageIndex ? "scale(1.04)" : "scale(1)",
                            }}
                          />
                        ) : (
                          <div className="absolute inset-0 bg-primary-container" />
                        )}
                        <div className="absolute inset-0 bg-gradient-to-t from-black/95 via-black/55 to-transparent" />
                      </div>
                      <div className="relative flex h-full min-h-[8rem] flex-col justify-end p-4 lg:p-5">
                        <span className="mb-1 inline-flex items-center self-start rounded-none bg-secondary px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-[0.12em] text-white">
                          {a.category.name}
                        </span>
                        <h2 className="font-serif text-title-md lg:text-title-lg leading-snug text-white line-clamp-2 group-hover:text-white/90 transition-colors">
                          {a.title}
                        </h2>
                        <span className="mt-1.5 text-[10px] text-white/65 uppercase tracking-wider">
                          <ClientDate date={a.publishedAt} format="relative" />
                        </span>
                      </div>
                    </Link>
                  ))}
                </div>
              ))}

              {totalSidePages > 1 && (
                <div className="absolute top-2.5 right-3 z-20 flex items-center gap-0.5">
                  {sidePages.map((_, i) => (
                    <button
                      key={i}
                      onClick={() => setSidePageIndex(i)}
                      className="flex h-6 items-center px-0.5"
                      aria-label={`Panel samping ${i + 1} dari ${totalSidePages}`}
                      aria-current={i === sidePageIndex ? "true" : "false"}
                    >
                      <span
                        className={`block h-1 rounded-none transition-all duration-300 ${
                          i === sidePageIndex ? "w-6 bg-secondary" : "w-2.5 bg-white/45 hover:bg-white/75"
                        }`}
                      />
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
