"use client";

import Link from "next/link";
import Image from "next/image";
import { useState, useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { useSession, signOut } from "next-auth/react";
import ClientDate from "@/components/ClientDate";
import {
  Menu,
  X,
  Search,
  LogOut,
  LogIn,
  LayoutDashboard,
  ChevronRight,
  ChevronDown,
  Bookmark,
  Sparkles,
} from "lucide-react";

const categoryNav = [
  { name: "Hukum", href: "/kategori/hukum" },
  { name: "Bisnis", href: "/kategori/bisnis-ekonomi" },
  { name: "Olahraga", href: "/kategori/olahraga" },
  { name: "Hiburan", href: "/kategori/hiburan" },
  { name: "Kesehatan", href: "/kategori/kesehatan" },
  { name: "Pertanian", href: "/kategori/pertanian-peternakan" },
  { name: "Teknologi", href: "/kategori/teknologi" },
  { name: "Politik", href: "/kategori/politik" },
  { name: "Pendidikan", href: "/kategori/pendidikan" },
  { name: "Lingkungan", href: "/kategori/lingkungan" },
  { name: "Gaya Hidup", href: "/kategori/gaya-hidup" },
  { name: "Opini", href: "/kategori/opini" },
  { name: "Regulasi", href: "/regulasi" },
  { name: "Pejabat", href: "/pejabat" },
  { name: "Live", href: "/live" },
  { name: "Pasang Iklan", href: "/pasang-iklan" },
];

export default function Header() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const { data: session, status } = useSession();
  const pathname = usePathname();

  // Category-bar overflow: instead of clipping the rightmost links, measure how
  // many fit and collapse the rest into a "Lainnya" dropdown.
  const navUlRef = useRef<HTMLUListElement>(null);
  const rulerRef = useRef<HTMLUListElement>(null);
  const [visibleCount, setVisibleCount] = useState(3); // safe SSR default; refined on mount
  const [moreOpen, setMoreOpen] = useState(false);

  useEffect(() => {
    const container = navUlRef.current;
    const ruler = rulerRef.current;
    if (!container || !ruler) return;
    const MORE_WIDTH = 92; // px reserved for the "Lainnya ▾" button when needed
    const compute = () => {
      const avail = container.clientWidth;
      const items = Array.from(ruler.children) as HTMLElement[];
      let used = 0;
      let count = 0;
      for (let i = 0; i < items.length; i++) {
        const w = items[i].getBoundingClientRect().width;
        const reserve = i < items.length - 1 ? MORE_WIDTH : 0; // leave room for the menu unless it's the last item
        if (used + w + reserve <= avail) {
          used += w;
          count++;
        } else {
          break;
        }
      }
      setVisibleCount(Math.max(1, count));
    };
    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(container);
    return () => ro.disconnect();
  }, []);

  // Close the overflow dropdown when navigating.
  useEffect(() => {
    setMoreOpen(false);
  }, [pathname]);

  // Stable client-side date reference so SSR/client hydration never mismatches.
  const [today, setToday] = useState<Date | null>(null);
  useEffect(() => {
    setToday(new Date());
  }, []);

  useEffect(() => {
    if (mobileMenuOpen) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
    return () => { document.body.style.overflow = ""; };
  }, [mobileMenuOpen]);

  useEffect(() => {
    let lastY = 0;
    const onScroll = () => {
      const y = window.scrollY;
      if (y > 150 && y > lastY) {
        setScrolled(true);
      } else if (y < 100) {
        setScrolled(false);
      }
      lastY = y;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <>
      {/* Row 1: Authoritative Utility Strip (Date + Reader Actions) */}
      <div className="google-anno-skip bg-primary text-white/85 border-b border-primary-dark">
        <div className="container-main flex h-9 items-center justify-between gap-4 text-[11px] uppercase tracking-[0.08em]">
          <span className="truncate font-medium text-white/75">
            {today ? <ClientDate date={today} format="weekday-long" live={false} /> : "\u00A0"}
          </span>
          <div className="hidden md:flex items-center gap-4 shrink-0">
            <Link
              href="/untuk-anda"
              className="inline-flex items-center gap-1 text-white/75 transition-colors hover:text-white"
              title="Untuk Anda — Feed Personal"
            >
              <Sparkles size={12} />
              <span>Untuk Anda</span>
            </Link>
            <span className="h-3 w-px bg-white/20" aria-hidden="true" />
            <Link
              href="/bookmark"
              className="inline-flex items-center gap-1 text-white/75 transition-colors hover:text-white"
              title="Bookmark Saya"
            >
              <Bookmark size={12} />
              <span>Bookmark</span>
            </Link>
          </div>
        </div>
      </div>

      {/* Row 2: Editorial Masthead — Classic newspaper wordmark, zero slanted wedges */}
      <header className="google-anno-skip sticky top-0 z-50 bg-surface border-b border-border" role="banner" aria-label="Header utama">
        <div className="container-main flex items-center justify-between gap-4 py-3 sm:py-4">
          {/* Logo & Masthead */}
          <Link href="/" className="group flex shrink-0 items-center gap-3">
            <Image
              src="/kartawarta-icon.png"
              alt="Kartawarta"
              width={96}
              height={96}
              className="h-9 w-9 sm:h-11 sm:w-11 object-contain"
              quality={100}
              priority
            />
            <span className="flex flex-col leading-none">
              <span className="font-serif text-[22px] sm:text-[30px] lg:text-[34px] font-bold text-primary tracking-[-0.025em]">
                Kartawarta
              </span>
              <span className="hidden sm:block mt-1 text-[10px] font-semibold uppercase tracking-[0.18em] text-txt-muted">
                Ekonomi · Hukum · Pemerintahan
              </span>
            </span>
          </Link>

          {/* Right side: Sharp Search + Account + Mobile Toggle */}
          <div className="flex items-center gap-2.5 sm:gap-3">
            <form action="/search" className="relative hidden md:block md:w-64 lg:w-72" role="search" aria-label="Pencarian artikel">
              <Search
                size={15}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-txt-muted"
                aria-hidden="true"
              />
              <input
                type="text"
                name="q"
                placeholder="Cari berita..."
                aria-label="Cari artikel"
                className="w-full rounded-none border border-outline-variant bg-white py-2 pl-9 pr-3 text-body-sm text-on-surface placeholder:text-txt-muted/70 transition-colors focus:border-primary focus:outline-none"
              />
            </form>

            {/* User area */}
            {status === "loading" ? (
              <div className="h-9 w-9 animate-pulse bg-surface-container" aria-hidden="true" />
            ) : session ? (
              <div className="relative">
                <button
                  onClick={() => setUserMenuOpen(!userMenuOpen)}
                  className="flex h-9 w-9 items-center justify-center rounded-none border border-primary bg-primary text-label-md font-bold text-white transition-colors hover:bg-primary-dark"
                  aria-label="Menu pengguna"
                  aria-expanded={userMenuOpen}
                >
                  {session.user?.name?.charAt(0)?.toUpperCase() || "U"}
                </button>
                {userMenuOpen && (
                  <>
                    <div
                      className="fixed inset-0 z-10"
                      onClick={() => setUserMenuOpen(false)}
                    />
                    <div className="absolute right-0 top-full z-20 mt-1.5 w-48 rounded-none border border-border-strong bg-white py-1 shadow-card-hover">
                      <div className="px-4 py-2.5 border-b border-border">
                        <p className="text-title-sm text-on-surface truncate">
                          {session.user?.name || "User"}
                        </p>
                      </div>
                      <Link
                        href="/panel/dashboard"
                        className="flex items-center gap-2 px-4 py-2.5 text-body-sm text-on-surface-variant transition-colors hover:bg-surface-container-low hover:text-primary"
                        onClick={() => setUserMenuOpen(false)}
                      >
                        <LayoutDashboard size={14} />
                        Panel
                      </Link>
                      <button
                        onClick={() => {
                          setUserMenuOpen(false);
                          signOut();
                        }}
                        className="flex w-full items-center gap-2 px-4 py-2.5 text-body-sm text-on-surface-variant transition-colors hover:bg-surface-container-low hover:text-secondary"
                      >
                        <LogOut size={14} />
                        Keluar
                      </button>
                    </div>
                  </>
                )}
              </div>
            ) : (
              <Link
                href="/login"
                className="inline-flex items-center gap-1.5 rounded-none border border-primary bg-primary px-3.5 py-2 text-label-sm font-bold uppercase tracking-[0.08em] text-white transition-colors hover:bg-primary-dark"
                aria-label="Masuk ke akun"
              >
                <LogIn size={13} />
                <span>Masuk</span>
              </Link>
            )}

            {/* Mobile menu toggle */}
            <button
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              className="flex h-10 w-10 items-center justify-center rounded-none border border-border text-on-surface transition-colors hover:bg-surface-container-low lg:hidden"
              aria-label={mobileMenuOpen ? "Tutup menu" : "Buka menu navigasi"}
              aria-expanded={mobileMenuOpen}
              aria-controls="mobile-nav-drawer"
            >
              {mobileMenuOpen ? <X size={20} /> : <Menu size={20} />}
            </button>
          </div>
        </div>

        {/* Mobile search bar */}
        <div className={`overflow-hidden md:hidden transition-all duration-300 ease-in-out container-main ${scrolled || mobileMenuOpen ? "max-h-0 pt-0 pb-0 opacity-0" : "max-h-20 pt-0 pb-3 opacity-100"}`}>
          <form action="/search" className="relative" role="search" aria-label="Pencarian artikel (mobile)">
            <Search
              size={15}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-txt-muted"
              aria-hidden="true"
            />
            <input
              type="text"
              name="q"
              placeholder="Cari berita..."
              aria-label="Cari artikel"
              className="w-full rounded-none border border-outline-variant bg-white py-2 pl-9 pr-3 text-body-sm text-on-surface placeholder:text-txt-muted/70 focus:border-primary focus:outline-none"
            />
          </form>
        </div>

        {/* Row 3: Crisp Editorial Category Rail — Double-rule newspaper strip */}
        <nav className="bg-surface-container-lowest border-t border-primary border-b-2 border-primary" aria-label="Navigasi kategori">
          <div className="container-main relative">
            <ul ref={rulerRef} aria-hidden="true" className="pointer-events-none invisible absolute -left-[9999px] top-0 flex items-center gap-0">
              {categoryNav.map((item) => (
                <li key={item.href} className="shrink-0">
                  <span className="inline-block px-2.5 sm:px-3 py-2.5 text-[12px] sm:text-[13px] font-bold uppercase tracking-[0.06em] whitespace-nowrap">
                    {item.name}
                  </span>
                </li>
              ))}
            </ul>

            <ul ref={navUlRef} className="flex items-center gap-0">
              {categoryNav.slice(0, visibleCount).map((item) => {
                const isActive = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
                return (
                  <li key={item.href} className="shrink-0">
                    <Link
                      href={item.href}
                      className={`relative inline-block px-2.5 sm:px-3 py-2.5 text-[12px] sm:text-[13px] uppercase tracking-[0.06em] transition-colors whitespace-nowrap ${
                        isActive
                          ? "text-secondary font-bold after:absolute after:bottom-0 after:left-2.5 after:right-2.5 after:h-[2px] after:bg-secondary"
                          : "text-on-surface font-semibold hover:text-secondary"
                      }`}
                    >
                      {item.name}
                    </Link>
                  </li>
                );
              })}

              {visibleCount < categoryNav.length && (
                <li className="relative shrink-0">
                  <button
                    type="button"
                    onClick={() => setMoreOpen((o) => !o)}
                    aria-haspopup="true"
                    aria-expanded={moreOpen}
                    className="inline-flex items-center gap-1 px-2.5 sm:px-3 py-2.5 text-[12px] sm:text-[13px] font-semibold uppercase tracking-[0.06em] text-on-surface-variant transition-colors hover:text-secondary whitespace-nowrap"
                  >
                    Lainnya
                    <ChevronDown size={13} className={`transition-transform duration-200 ${moreOpen ? "rotate-180" : ""}`} />
                  </button>
                  {moreOpen && (
                    <>
                      <div className="fixed inset-0 z-30" onClick={() => setMoreOpen(false)} aria-hidden="true" />
                      <div className="absolute left-0 sm:left-auto sm:right-0 top-full z-40 max-h-[70vh] w-56 max-w-[calc(100vw-2rem)] overflow-y-auto overscroll-contain rounded-none border border-border-strong bg-white py-1 shadow-card-hover sm:w-64">
                        {categoryNav.slice(visibleCount).map((item) => {
                          const isActive = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
                          return (
                            <Link
                              key={item.href}
                              href={item.href}
                              onClick={() => setMoreOpen(false)}
                              className={`block border-b border-border/60 last:border-b-0 px-4 py-2.5 text-[13px] uppercase tracking-[0.05em] transition-colors hover:bg-surface-container-low ${
                                isActive ? "font-bold text-secondary" : "font-medium text-on-surface hover:text-secondary"
                              }`}
                            >
                              {item.name}
                            </Link>
                          );
                        })}
                      </div>
                    </>
                  )}
                </li>
              )}
            </ul>
          </div>
        </nav>
      </header>

      {/* Mobile slide-in panel */}
      <div
        className={`fixed inset-0 z-[60] lg:hidden transition-all duration-300 ${
          mobileMenuOpen ? "visible" : "invisible"
        }`}
      >
        <div
          className={`absolute inset-0 bg-black/60 transition-opacity duration-300 ${
            mobileMenuOpen ? "opacity-100" : "opacity-0"
          }`}
          onClick={() => setMobileMenuOpen(false)}
        />

        <div
          id="mobile-nav-drawer"
          role="dialog"
          aria-modal="true"
          aria-label="Menu navigasi"
          className={`google-anno-skip absolute right-0 top-0 h-full w-80 max-w-[85vw] border-l-2 border-primary bg-surface transition-transform duration-300 ease-out ${
            mobileMenuOpen ? "translate-x-0" : "translate-x-full"
          }`}
        >
          <div className="flex items-center justify-between border-b border-border-strong px-5 py-4">
            <span className="font-serif text-lg font-bold text-primary">Kartawarta</span>
            <button
              onClick={() => setMobileMenuOpen(false)}
              className="rounded-none border border-border p-1.5 text-on-surface-variant transition-colors hover:bg-surface-container-low hover:text-primary"
              aria-label="Tutup menu"
            >
              <X size={18} />
            </button>
          </div>

          <div className="overflow-y-auto overscroll-contain" style={{ maxHeight: "calc(100vh - 130px)" }}>
            <div className="border-b border-border px-5 pt-4 pb-2">
              <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-secondary">
                Kategori
              </span>
            </div>
            <ul className="divide-y divide-border px-5 pb-3">
              {categoryNav.map((item) => (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    className="flex min-h-[44px] items-center justify-between py-2.5 text-[13px] font-semibold uppercase tracking-[0.06em] text-on-surface transition-colors hover:text-secondary"
                    onClick={() => setMobileMenuOpen(false)}
                  >
                    {item.name}
                    <ChevronRight size={15} className="text-txt-muted" />
                  </Link>
                </li>
              ))}
            </ul>

            <div className="border-t border-border-strong border-b border-border px-5 pt-4 pb-2">
              <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-secondary">
                Layanan Pembaca
              </span>
            </div>
            <ul className="divide-y divide-border px-5 pb-4">
              <li>
                <Link
                  href="/untuk-anda"
                  className="flex min-h-[44px] items-center gap-2.5 py-2.5 text-body-sm font-medium text-on-surface transition-colors hover:text-secondary"
                  onClick={() => setMobileMenuOpen(false)}
                >
                  <Sparkles size={15} className="text-secondary" />
                  Untuk Anda
                </Link>
              </li>
              <li>
                <Link
                  href="/bookmark"
                  className="flex min-h-[44px] items-center gap-2.5 py-2.5 text-body-sm font-medium text-on-surface transition-colors hover:text-secondary"
                  onClick={() => setMobileMenuOpen(false)}
                >
                  <Bookmark size={15} className="text-primary" />
                  Bookmark Saya
                </Link>
              </li>
              {session && (
                <li>
                  <Link
                    href="/panel/dashboard"
                    className="flex min-h-[44px] items-center gap-2.5 py-2.5 text-body-sm font-medium text-on-surface transition-colors hover:text-secondary"
                    onClick={() => setMobileMenuOpen(false)}
                  >
                    <LayoutDashboard size={15} className="text-primary" />
                    Panel
                  </Link>
                </li>
              )}
            </ul>
          </div>

          <div className="absolute bottom-0 left-0 right-0 border-t border-border-strong bg-surface-container-low px-5 py-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
            {status === "loading" ? (
              <div className="h-10 w-full animate-pulse rounded-none bg-surface-container" />
            ) : session ? (
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-none bg-primary font-serif text-label-lg font-bold text-white">
                  {session.user?.name?.charAt(0)?.toUpperCase() || "U"}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-body-sm font-semibold text-on-surface">
                    {session.user?.name || "User"}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      signOut();
                    }}
                    className="flex items-center gap-1 text-label-sm text-txt-muted transition-colors hover:text-secondary"
                  >
                    <LogOut size={12} />
                    Keluar
                  </button>
                </div>
              </div>
            ) : (
              <Link
                href="/login"
                onClick={() => setMobileMenuOpen(false)}
                className="flex w-full items-center justify-center gap-2 rounded-none bg-primary px-4 py-2.5 text-label-sm font-bold uppercase tracking-[0.1em] text-white transition-colors hover:bg-secondary"
              >
                <LogIn size={15} />
                Masuk
              </Link>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
