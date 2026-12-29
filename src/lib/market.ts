const TROY_OZ_TO_GRAM = 31.1034768;

const QUOTE_SYMBOLS = [
  "^JKSE",
  "USDIDR=X",
  "EURIDR=X",
  "SGDIDR=X",
  "JPYIDR=X",
  "CNYIDR=X",
  "GC=F",
  "CL=F",
  "BTC-USD",
  "ETH-USD",
];

const IDX_SYMBOLS = [
  "BBCA.JK", "BBRI.JK", "BMRI.JK", "TLKM.JK", "ASII.JK",
  "UNVR.JK", "GOTO.JK", "BREN.JK", "AMMN.JK", "TOWR.JK",
  "ADRO.JK", "PGAS.JK", "ICBP.JK", "INDF.JK", "KLBF.JK",
  "EMTK.JK", "MTEL.JK", "SMGR.JK", "EXCL.JK", "TBIG.JK",
];

interface QuoteResult {
  regularMarketPrice?: number;
  regularMarketPreviousClose?: number;
  regularMarketChange?: number;
  regularMarketChangePercent?: number;
  symbol?: string;
  shortName?: string;
  displayName?: string;
}

export interface MarketSnapshot {
  ihsg: {
    price: number;
    prevClose: number;
    change: number;
    changePercent: number;
    direction: "up" | "down" | "flat";
  } | null;
  forex: {
    label: string;
    base: string;
    price: number;
    prevClose: number;
    change: number;
    changePercent: number;
    direction: "up" | "down" | "flat";
    currency: string;
  }[];
  commodity: {
    gold: {
      label: string;
      usdPerOz: number;
      idrPerGram: number;
      prevIdrPerGram: number;
      change: number;
      changePercent: number;
      direction: "up" | "down" | "flat";
    };
    oil: {
      label: string;
      usdPerBarrel: number;
      change: number;
      changePercent: number;
      direction: "up" | "down" | "flat";
    };
  };
  crypto: {
    symbol: string;
    label: string;
    priceUsd: number;
    priceIdr: number;
    change: number;
    changePercent: number;
    direction: "up" | "down" | "flat";
  }[];
  movers: {
    gainers: {
      symbol: string;
      name: string;
      price: number;
      change: number;
      changePercent: number;
      direction: "up" | "down" | "flat";
    }[];
    losers: {
      symbol: string;
      name: string;
      price: number;
      change: number;
      changePercent: number;
      direction: "up" | "down" | "flat";
    }[];
  };
  usdIdrRate: number;
  updatedAt: string;
  source: string;
  dataAvailable: boolean;
}

function direction(pct: number): "up" | "down" | "flat" {
  if (pct > 0.005) return "up";
  if (pct < -0.005) return "down";
  return "flat";
}

async function fetchSingleChartQuote(symbol: string): Promise<QuoteResult | null> {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=5d`;
    const res = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
        Accept: "application/json,text/plain,*/*",
      },
      signal: AbortSignal.timeout(6000),
      next: { revalidate: 300 },
    });
    if (!res.ok) return null;

    const json = await res.json();
    const result = json?.chart?.result?.[0];
    const meta = result?.meta;
    if (!meta || typeof meta.regularMarketPrice !== "number") return null;

    const price = meta.regularMarketPrice;
    const closes: (number | null)[] = result?.indicators?.quote?.[0]?.close ?? [];
    const validCloses = closes.filter((c): c is number => typeof c === "number" && Number.isFinite(c));
    const prevFromSeries = validCloses.length >= 2 ? validCloses[validCloses.length - 2] : validCloses[0];

    const change =
      typeof meta.regularMarketChange === "number"
        ? meta.regularMarketChange
        : typeof meta.fulldayChange === "number"
          ? meta.fulldayChange
          : typeof prevFromSeries === "number"
            ? price - prevFromSeries
            : 0;
    const prevClose =
      typeof prevFromSeries === "number"
        ? prevFromSeries
        : typeof meta.chartPreviousClose === "number"
          ? meta.chartPreviousClose
          : price - change;
    const changePercent =
      typeof meta.regularMarketChangePercent === "number"
        ? meta.regularMarketChangePercent
        : prevClose > 0
          ? (change / prevClose) * 100
          : 0;

    return {
      symbol: meta.symbol || symbol,
      regularMarketPrice: price,
      regularMarketPreviousClose: prevClose,
      regularMarketChange: change,
      regularMarketChangePercent: changePercent,
      shortName: meta.shortName,
      displayName: meta.longName || meta.shortName,
    };
  } catch {
    return null;
  }
}

async function fetchQuotes(symbols: string[]): Promise<Record<string, QuoteResult>> {
  const settled = await Promise.allSettled(symbols.map((s) => fetchSingleChartQuote(s)));
  const map: Record<string, QuoteResult> = {};
  let okCount = 0;
  settled.forEach((res, i) => {
    if (res.status === "fulfilled" && res.value) {
      map[symbols[i]] = res.value;
      okCount++;
    }
  });
  if (okCount === 0 && symbols.length > 0) {
    console.warn(`[market] Yahoo Finance v8 returned no data for ${symbols.length} symbols`);
  }
  return map;
}

export async function fetchMarketSnapshot(): Promise<MarketSnapshot> {
  const [macroMap, idxMap] = await Promise.all([
    fetchQuotes(QUOTE_SYMBOLS),
    fetchQuotes(IDX_SYMBOLS),
  ]);

  const usdIdr = macroMap["USDIDR=X"]?.regularMarketPrice ?? 0;

  const ihsgQ = macroMap["^JKSE"];
  const ihsg = ihsgQ
    ? {
        price: ihsgQ.regularMarketPrice ?? 0,
        prevClose: ihsgQ.regularMarketPreviousClose ?? 0,
        change: Math.round((ihsgQ.regularMarketChange ?? 0) * 100) / 100,
        changePercent: Math.round((ihsgQ.regularMarketChangePercent ?? 0) * 100) / 100,
        direction: direction(ihsgQ.regularMarketChangePercent ?? 0),
      }
    : null;

  const forexPairs = [
    { symbol: "USDIDR=X", label: "USD/IDR", base: "USD" },
    { symbol: "EURIDR=X", label: "EUR/IDR", base: "EUR" },
    { symbol: "SGDIDR=X", label: "SGD/IDR", base: "SGD" },
    { symbol: "JPYIDR=X", label: "JPY/IDR", base: "JPY" },
    { symbol: "CNYIDR=X", label: "CNY/IDR", base: "CNY" },
  ];

  const forex = forexPairs
    .map((p) => {
      const q = macroMap[p.symbol];
      if (!q) return null;
      const pct = q.regularMarketChangePercent ?? 0;
      return {
        label: p.label,
        base: p.base,
        price: Math.round((q.regularMarketPrice ?? 0) * 100) / 100,
        prevClose: Math.round((q.regularMarketPreviousClose ?? 0) * 100) / 100,
        change: Math.round((q.regularMarketChange ?? 0) * 100) / 100,
        changePercent: Math.round(pct * 100) / 100,
        direction: direction(pct),
        currency: "IDR",
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);

  const goldQ = macroMap["GC=F"];
  const oilQ = macroMap["CL=F"];
  const goldUsdOz = goldQ?.regularMarketPrice ?? 0;
  const goldPrevUsdOz = goldQ?.regularMarketPreviousClose ?? 0;
  const goldIdrGram = usdIdr > 0 ? (goldUsdOz * usdIdr) / TROY_OZ_TO_GRAM : 0;
  const goldPrevIdrGram = usdIdr > 0 ? (goldPrevUsdOz * usdIdr) / TROY_OZ_TO_GRAM : 0;
  const goldChange = goldIdrGram - goldPrevIdrGram;
  const goldPct = goldPrevIdrGram > 0 ? (goldChange / goldPrevIdrGram) * 100 : 0;

  const oilUsd = oilQ?.regularMarketPrice ?? 0;
  const oilPct = oilQ?.regularMarketChangePercent ?? 0;

  const btcQ = macroMap["BTC-USD"];
  const ethQ = macroMap["ETH-USD"];

  const idxQuotes = IDX_SYMBOLS.map((sym) => {
    const q = idxMap[sym];
    if (!q) return null;
    const pct = q.regularMarketChangePercent ?? 0;
    return {
      symbol: sym.replace(".JK", ""),
      name: q.displayName ?? q.shortName ?? sym.replace(".JK", ""),
      price: q.regularMarketPrice ?? 0,
      change: Math.round((q.regularMarketChange ?? 0) * 100) / 100,
      changePercent: Math.round(pct * 100) / 100,
      direction: direction(pct),
    };
  }).filter((item): item is NonNullable<typeof item> => item !== null);

  const sorted = [...idxQuotes].sort((a, b) => b.changePercent - a.changePercent);
  const gainers = sorted.filter((s) => s.changePercent > 0).slice(0, 5);
  const losers = [...sorted].reverse().filter((s) => s.changePercent < 0).slice(0, 5);

  const dataAvailable = (ihsg?.price ?? 0) > 0 || usdIdr > 0;

  return {
    ihsg,
    forex,
    commodity: {
      gold: {
        label: "Emas",
        usdPerOz: Math.round(goldUsdOz * 100) / 100,
        idrPerGram: Math.round(goldIdrGram),
        prevIdrPerGram: Math.round(goldPrevIdrGram),
        change: Math.round(goldChange),
        changePercent: Math.round(goldPct * 100) / 100,
        direction: direction(goldPct),
      },
      oil: {
        label: "Minyak Brent",
        usdPerBarrel: Math.round(oilUsd * 100) / 100,
        change: Math.round((oilQ?.regularMarketChange ?? 0) * 100) / 100,
        changePercent: Math.round(oilPct * 100) / 100,
        direction: direction(oilPct),
      },
    },
    crypto: [
      {
        symbol: "BTC",
        label: "Bitcoin",
        priceUsd: Math.round((btcQ?.regularMarketPrice ?? 0) * 100) / 100,
        priceIdr: usdIdr > 0 ? Math.round((btcQ?.regularMarketPrice ?? 0) * usdIdr) : 0,
        change: Math.round((btcQ?.regularMarketChange ?? 0) * 100) / 100,
        changePercent: Math.round((btcQ?.regularMarketChangePercent ?? 0) * 100) / 100,
        direction: direction(btcQ?.regularMarketChangePercent ?? 0),
      },
      {
        symbol: "ETH",
        label: "Ethereum",
        priceUsd: Math.round((ethQ?.regularMarketPrice ?? 0) * 100) / 100,
        priceIdr: usdIdr > 0 ? Math.round((ethQ?.regularMarketPrice ?? 0) * usdIdr) : 0,
        change: Math.round((ethQ?.regularMarketChange ?? 0) * 100) / 100,
        changePercent: Math.round((ethQ?.regularMarketChangePercent ?? 0) * 100) / 100,
        direction: direction(ethQ?.regularMarketChangePercent ?? 0),
      },
    ],
    movers: { gainers, losers },
    usdIdrRate: usdIdr,
    updatedAt: new Date().toISOString(),
    source: dataAvailable
      ? "Yahoo Finance (delayed ~15 min)"
      : "Data sumber sementara tidak tersedia — coba lagi nanti",
    dataAvailable,
  };
}
