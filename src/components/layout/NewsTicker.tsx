"use client";

import Link from "next/link";
import { useState, useEffect, useCallback } from "react";
import { ArrowUpRight, ArrowDownRight, Minus } from "lucide-react";

/* ── Types ── */
interface TickerItem { title: string; href: string; hot?: boolean; category?: string | null }
interface StockItem {
  symbol: string; price: number; prevClose: number;
  change: number; changePercent: number; direction: "up" | "down" | "flat";
  unit?: string;
}

function fmtPrice(p: number, sym: string): string {
  // BTC: 1 coin in IDR is in the billions → compact "M" (miliar) / "jt" (juta).
  if (sym === "BTC") {
    if (p >= 1_000_000_000) return "Rp " + (p / 1_000_000_000).toFixed(2) + " M";
    if (p >= 1_000_000) return "Rp " + (p / 1_000_000).toFixed(1) + " jt";
    return "Rp " + p.toLocaleString("id-ID", { maximumFractionDigits: 0 });
  }
  // MINYAK: per barrel in IDR ~Rp 1.7 jt → use "jt" suffix when ≥1 jt.
  if (sym === "MINYAK") {
    if (p >= 1_000_000) return "Rp " + (p / 1_000_000).toFixed(2) + " jt";
    return "Rp " + p.toLocaleString("id-ID", { maximumFractionDigits: 0 });
  }
  // EMAS: now per gram (~Rp 2,5 jt) — show full integer Rupiah.
  if (sym === "EMAS") return "Rp " + Math.round(p).toLocaleString("id-ID");
  if (sym === "USD/IDR") return "Rp " + p.toLocaleString("id-ID", { maximumFractionDigits: 0 });
  if (p >= 1000) return p.toLocaleString("id-ID", { maximumFractionDigits: 0 });
  return p.toLocaleString("id-ID", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtChange(c: number, sym: string): string {
  // Big absolute changes (Rp puluhan ribu+ for converted commodities & USD/IDR)
  // → integer with locale separators. Small (saham, %) → 2 decimals.
  const sign = c >= 0 ? "+" : "";
  const isLargeIdr = ["BTC", "EMAS", "MINYAK", "USD/IDR"].includes(sym);
  if (isLargeIdr) {
    if (Math.abs(c) >= 1_000_000) return sign + (c / 1_000_000).toFixed(2) + " jt";
    return sign + Math.round(c).toLocaleString("id-ID");
  }
  return sign + c.toFixed(2);
}

/* ── Hooks ── */
function useStocks() {
  const [stocks, setStocks] = useState<StockItem[]>([]);
  const [lastUpdate, setLastUpdate] = useState("");

  const fetchStocks = useCallback(async () => {
    try {
      const res = await fetch("/api/stocks", { cache: "no-store" });
      if (!res.ok) throw new Error("err");
      const json = await res.json();
      // /api/stocks returns { success, data: { stocks, updatedAt, usdIdrRate } }.
      // Older shape was { data: [...] } directly, so tolerate both: prefer
      // the nested .stocks, fall back to a bare array if the API ever
      // reverts to the legacy shape.
      const data: StockItem[] = Array.isArray(json.data?.stocks)
        ? json.data.stocks
        : Array.isArray(json.data)
        ? json.data
        : [];
      if (data.length > 0) {
        setStocks(data.map((s: StockItem) => ({
          ...s,
          direction: s.change > 0.001 ? "up" as const : s.change < -0.001 ? "down" as const : "flat" as const,
        })));
        setLastUpdate(new Date().toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", second: "2-digit" }));
      }
    } catch { /* keep existing */ }
  }, []);

  useEffect(() => { fetchStocks(); const i = setInterval(fetchStocks, 15000); return () => clearInterval(i); }, [fetchStocks]);
  return { stocks, lastUpdate };
}

function useTrending() {
  const [items, setItems] = useState<TickerItem[]>([]);
  const fetchTrending = useCallback(() => {
    fetch("/api/trending").then((r) => r.json()).then((json) => {
      const data = json.data || json || [];
      if (Array.isArray(data) && data.length > 0) {
        setItems(data.map((t: { label?: string; href?: string; hot?: boolean; category?: string }) => ({
          title: t.label || "", href: t.href || "/search", hot: t.hot || false, category: t.category || null,
        })));
      }
    }).catch(() => {});
  }, []);
  useEffect(() => {
    fetchTrending();
    const i = setInterval(fetchTrending, 7200000); // refresh every 2 hours
    return () => clearInterval(i);
  }, [fetchTrending]);
  return items;
}

/* ── Stock Card — Crisp Editorial Wire Strip ── */
function StockCard({ s }: { s: StockItem }) {
  const dirColor =
    s.direction === "up"
      ? "text-emerald-700"
      : s.direction === "down"
        ? "text-secondary"
        : "text-txt-muted";
  return (
    <div className="shrink-0 flex items-center gap-2.5 px-3.5 py-2 border-r border-border whitespace-nowrap">
      <span className="text-[11px] font-bold uppercase tracking-[0.06em] text-on-surface">
        {s.symbol}
      </span>
      <span className="text-[12px] font-mono font-bold text-on-surface tabular-nums">
        {fmtPrice(s.price, s.symbol)}
      </span>
      <span className={`inline-flex items-center gap-0.5 text-[11px] font-mono font-semibold tabular-nums ${dirColor}`}>
        {s.direction === "up" ? (
          <ArrowUpRight size={11} strokeWidth={2.5} aria-hidden />
        ) : s.direction === "down" ? (
          <ArrowDownRight size={11} strokeWidth={2.5} aria-hidden />
        ) : (
          <Minus size={11} strokeWidth={2.5} aria-hidden />
        )}
        {s.changePercent >= 0 ? "+" : ""}{s.changePercent.toFixed(2)}%
      </span>
    </div>
  );
}

/* ── Stock Carousel — Compact single-line newspaper wire strip ── */
function StockCarousel({ stocks, lastUpdate }: { stocks: StockItem[]; lastUpdate: string }) {
  const [paused, setPaused] = useState(false);

  if (stocks.length === 0) {
    return (
      <div className="bg-surface-container-low border-b border-border overflow-hidden">
        <div className="flex h-9 items-center justify-between px-4 sm:px-6 text-[10px] uppercase tracking-[0.1em] text-txt-muted">
          <div className="flex items-center gap-2">
            <span className="h-1.5 w-1.5 bg-emerald-600 animate-pulse" aria-hidden />
            <span className="font-bold text-primary">Pasar</span>
          </div>
          <span className="font-mono">Memuat…</span>
        </div>
      </div>
    );
  }

  const duration = stocks.length * 9;

  return (
    <div
      className="google-anno-skip bg-surface-container-low border-b border-border overflow-hidden"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onTouchStart={() => setPaused(true)}
      onTouchEnd={() => setPaused(false)}
    >
      <div className="flex items-center h-9">
        <Link
          href="/pasar"
          className="shrink-0 flex h-full items-center gap-1.5 px-3 sm:px-5 border-r border-border bg-surface-container-low z-10 text-[10px] font-bold uppercase tracking-[0.12em] text-primary hover:text-secondary transition-colors"
        >
          <span className="h-1.5 w-1.5 bg-emerald-600 animate-pulse" aria-hidden />
          Pasar
        </Link>
        <div className="flex-1 overflow-hidden">
          <div
            className="flex w-max"
            style={{
              animation: `stockScroll ${duration}s linear infinite`,
              animationPlayState: paused ? "paused" : "running",
            }}
          >
            <div className="flex items-center">
              {stocks.map((s) => <StockCard key={`a-${s.symbol}`} s={s} />)}
            </div>
            <div className="flex items-center">
              {stocks.map((s) => <StockCard key={`b-${s.symbol}`} s={s} />)}
            </div>
          </div>
        </div>
        {lastUpdate && (
          <span className="hidden md:inline-flex shrink-0 items-center h-full px-4 border-l border-border text-[10px] font-mono text-txt-muted bg-surface-container-low">
            {lastUpdate} WIB
          </span>
        )}
      </div>

      <style jsx>{`
        @keyframes stockScroll {
          0% { transform: translateX(0); }
          100% { transform: translateX(-50%); }
        }
      `}</style>
    </div>
  );
}

/* ── Main Component ── */
export default function NewsTicker() {
  const trendingItems = useTrending();
  const { stocks, lastUpdate } = useStocks();

  // Trending: duplicate for CSS infinite scroll
  const looped = trendingItems.length > 0 ? [...trendingItems, ...trendingItems] : [];
  const trendDuration = Math.max(trendingItems.length * 10, 60); // slow: ~10s per tag

  return (
    <>
      {/* ═══ TRENDING INDONESIA ═══
          Selalu render shell-nya (Trending pill + bar gelap) supaya
          chrome ticker langsung kelihatan di SSR + first paint, walau
          /api/trending belum balas atau kosong. Konten geser baru
          aktif setelah trendingItems terisi. */}
      <div className="google-anno-skip bg-primary border-b border-[#001530] overflow-hidden">
        <div className="flex items-center py-2 sm:py-2.5 lg:py-3 relative">
          <div className="shrink-0 flex items-center gap-1.5 sm:gap-2 px-3 sm:px-6 z-10 bg-primary shadow-[8px_0_12px_-2px_#002045]">
            <span className="h-1.5 w-1.5 sm:h-2 sm:w-2 rounded-full bg-secondary animate-pulse shrink-0" />
            <span className="text-label-sm sm:text-label-md font-bold tracking-widest text-white uppercase whitespace-nowrap">
              Trending
            </span>
          </div>
          {looped.length === 0 ? (
            <div className="flex-1 overflow-hidden pl-2 pr-3 sm:pr-6">
              <span className="text-body-sm sm:text-body-md font-medium text-white/40 whitespace-nowrap">Memuat trending…</span>
            </div>
          ) : (
            // CSS infinite scroll
            <div className="flex-1 overflow-hidden">
              <div
                className="flex w-max hover:[animation-play-state:paused]"
                style={{ animation: `trendScroll ${trendDuration}s linear infinite` }}
              >
                {/* Set 1 */}
                <div className="flex items-center">
                  {trendingItems.map((item, i) => (
                    <Link key={`a-${i}`} href={item.href}
                      className="mx-2.5 sm:mx-5 inline-flex items-center gap-1.5 sm:gap-2 text-body-sm sm:text-body-md font-medium text-white/80 hover:text-white whitespace-nowrap transition-colors">
                      {item.hot && (
                        <span className="inline-flex items-center rounded-none bg-secondary px-1 sm:px-1.5 py-0.5 text-[9px] font-bold text-white tracking-wider">HOT</span>
                      )}
                      {item.category && (
                        <span className="text-[10px] sm:text-label-sm font-bold text-blue-200/80 uppercase tracking-wider">{item.category}</span>
                      )}
                      <span className="h-1 w-1 rounded-full bg-white/20 shrink-0" />
                      {item.title}
                    </Link>
                  ))}
                </div>
                {/* Set 2 */}
                <div className="flex items-center">
                  {trendingItems.map((item, i) => (
                    <Link key={`b-${i}`} href={item.href}
                      className="mx-2.5 sm:mx-5 inline-flex items-center gap-1.5 sm:gap-2 text-body-sm sm:text-body-md font-medium text-white/80 hover:text-white whitespace-nowrap transition-colors">
                      {item.hot && (
                        <span className="inline-flex items-center rounded-none bg-secondary px-1 sm:px-1.5 py-0.5 text-[9px] font-bold text-white tracking-wider">HOT</span>
                      )}
                      {item.category && (
                        <span className="text-[10px] sm:text-label-sm font-bold text-blue-200/80 uppercase tracking-wider">{item.category}</span>
                      )}
                      <span className="h-1 w-1 rounded-full bg-white/20 shrink-0" />
                      {item.title}
                    </Link>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        <style jsx>{`
          @keyframes trendScroll {
            0% { transform: translateX(0); }
            100% { transform: translateX(-50%); }
          }
        `}</style>
      </div>

      {/* ═══ MARKET CAROUSEL ═══ */}
      <StockCarousel stocks={stocks} lastUpdate={lastUpdate} />
    </>
  );
}
