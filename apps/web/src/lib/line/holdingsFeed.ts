import { type HoldingLineItem } from "@/lib/line/flexCards";
import { fetchStockNewsQuery, type NewsHeadlineItem } from "@/lib/stockNews";
import {
  enrichAllWithRealtimeTwse,
  getCachedTwMarketData,
  type RankedStockItem,
} from "@/lib/twRankings";

export interface IncomingHolding {
  symbol: string;
  name?: string;
  shares?: number;
  avg_price?: number;
  current_price?: number;
  pnl_pct?: number;
  source?: string;
}

const DEFAULT_BACKEND_URL = "https://stock-backend-lz9p.onrender.com";

// 熱實例暫存：當前端同步過非空庫存時記錄，供背景 Cron 備援
let lastKnownHoldingsCache: IncomingHolding[] = [];

function getBackendApiBase(): string {
  const raw = (
    process.env.BACKEND_API_URL ||
    process.env.NEXT_PUBLIC_API_URL ||
    DEFAULT_BACKEND_URL
  )
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/api\/v1$/, "");
  return `${raw}/api/v1`;
}

export function rememberSyncedHoldings(list: IncomingHolding[]) {
  if (Array.isArray(list) && list.length > 0) {
    lastKnownHoldingsCache = list.slice(0, 20);
  }
}

function normalizeRaw(raw: Record<string, unknown>, defaultSource: string): IncomingHolding | null {
  const sym = String(raw?.symbol || "").trim().toUpperCase();
  const shares = Number(raw?.shares ?? raw?.qty ?? 0);
  if (!sym || !(shares > 0)) return null;

  return {
    symbol: sym,
    name: raw?.name ? String(raw.name).trim() : sym,
    shares,
    avg_price: Number(raw?.avg_price ?? raw?.avgCost ?? 0) || undefined,
    current_price: Number(raw?.current_price ?? raw?.currentPrice ?? 0) || undefined,
    pnl_pct:
      raw?.pnl_pct != null
        ? Number(raw.pnl_pct)
        : raw?.pnlPercent != null
        ? Number(raw.pnlPercent)
        : undefined,
    source: raw?.source ? String(raw.source) : defaultSource,
  };
}

/**
 * 從後端 Postgres (Render FastAPI) 主動拉取真實庫存與模擬庫存
 * 解決 Vercel Cron (GET) 或瀏覽器逾時時收不到庫存的問題
 */
export async function fetchHoldingsFromBackend(
  authHeader?: string | null,
  timeoutMs = 8000
): Promise<IncomingHolding[]> {
  const base = getBackendApiBase();
  const headers: Record<string, string> = { Accept: "application/json" };
  if (authHeader && authHeader.trim()) {
    headers["Authorization"] = authHeader.trim();
  } else if (process.env.ADMIN_API_KEY?.trim()) {
    headers["X-Admin-Key"] = process.env.ADMIN_API_KEY.trim();
  }

  const [realRes, simRes] = await Promise.allSettled([
    fetch(`${base}/portfolio/holdings`, {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    }).then((r) => (r.ok ? r.json() : [])),
    fetch(`${base}/simulator/portfolios`, {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    }).then((r) => (r.ok ? r.json() : [])),
  ]);

  const out: IncomingHolding[] = [];
  const seen = new Set<string>();

  if (realRes.status === "fulfilled" && Array.isArray(realRes.value)) {
    for (const item of realRes.value) {
      const n = normalizeRaw(item as Record<string, unknown>, "real");
      if (n && !seen.has(n.symbol)) {
        seen.add(n.symbol);
        out.push(n);
      }
    }
  }

  if (simRes.status === "fulfilled" && Array.isArray(simRes.value)) {
    for (const port of simRes.value) {
      const holdings = Array.isArray(port?.holdings) ? port.holdings : [];
      for (const item of holdings) {
        const n = normalizeRaw(item as Record<string, unknown>, "simulator");
        if (n && !seen.has(n.symbol)) {
          seen.add(n.symbol);
          out.push(n);
        }
      }
    }
  }

  if (out.length > 0) {
    rememberSyncedHoldings(out);
  }
  return out;
}

export function mergeHoldingsSources(
  incoming?: IncomingHolding[],
  backend?: IncomingHolding[]
): IncomingHolding[] {
  const merged = new Map<string, IncomingHolding>();

  const ingest = (items?: IncomingHolding[], defaultSource = "real") => {
    if (!Array.isArray(items)) return;
    for (const raw of items) {
      const n = normalizeRaw(raw as unknown as Record<string, unknown>, defaultSource);
      if (!n) continue;
      const prev = merged.get(n.symbol);
      if (!prev || (prev.source === "simulator" && n.source === "real")) {
        merged.set(n.symbol, n);
      }
    }
  };

  ingest(incoming, "real");
  ingest(backend, "real");

  if (merged.size === 0 && lastKnownHoldingsCache.length > 0) {
    ingest(lastKnownHoldingsCache, "real");
  }

  const list = Array.from(merged.values());
  if (list.length > 0) {
    rememberSyncedHoldings(list);
  }
  return list;
}

async function fetchYahooSingleQuote(symbol: string): Promise<{
  price: number;
  changePct: number;
  name?: string;
} | null> {
  try {
    const res = await fetch(
      `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
        symbol
      )}?range=1d&interval=1d`,
      {
        headers: { "User-Agent": "Mozilla/5.0" },
        cache: "no-store",
        signal: AbortSignal.timeout(3500),
      }
    );
    if (!res.ok) return null;
    const json = await res.json();
    const meta = json?.chart?.result?.[0]?.meta;
    const price = Number(meta?.regularMarketPrice);
    const prev = Number(meta?.chartPreviousClose) || price;
    if (!(price > 0)) return null;
    const changePct = prev > 0 ? Number((((price - prev) / prev) * 100).toFixed(2)) : 0;
    return {
      price,
      changePct,
      name: meta?.shortName || meta?.symbol,
    };
  } catch {
    return null;
  }
}

export async function enrichHoldingsWithLivePrices(
  rawHoldings: IncomingHolding[]
): Promise<HoldingLineItem[]> {
  if (!Array.isArray(rawHoldings) || rawHoldings.length === 0) return [];

  const uniqueMap = new Map<string, IncomingHolding>();
  for (const h of rawHoldings) {
    const sym = String(h?.symbol || "").trim().toUpperCase();
    const shares = Number(h?.shares ?? 0);
    if (!sym || shares <= 0) continue;
    if (!uniqueMap.has(sym)) uniqueMap.set(sym, { ...h, symbol: sym, shares });
  }
  const list = Array.from(uniqueMap.values()).slice(0, 10);
  if (list.length === 0) return [];

  const twCodes = list.filter((h) => /^\d{4,6}[A-Z]?$/i.test(h.symbol));
  const nonTwList = list.filter((h) => !/^\d{4,6}[A-Z]?$/i.test(h.symbol));

  const twLiveMap = new Map<string, RankedStockItem>();
  if (twCodes.length > 0) {
    const marketCache = await getCachedTwMarketData().catch(() => null);
    const knownByCode = new Map<string, RankedStockItem>();
    const tpexSet = new Set<string>();
    for (const s of marketCache?.twseAll || []) knownByCode.set(s.symbol, s);
    for (const s of marketCache?.tpexAll || []) {
      knownByCode.set(s.symbol, s);
      tpexSet.add(s.symbol);
    }

    const candidates: RankedStockItem[] = twCodes.map((h) => {
      const found = knownByCode.get(h.symbol);
      if (found) return found;
      return {
        symbol: h.symbol,
        name: h.name || h.symbol,
        market: "TWSE",
        price: Number(h.current_price || h.avg_price || 0),
        change: 0,
        change_pct: 0,
        volume: 0,
        volume_lots: 0,
        turnover_b: 0,
        date: "",
        stale: false,
        is_etf: h.symbol.startsWith("00"),
      };
    });

    const enriched = await enrichAllWithRealtimeTwse(candidates, tpexSet);
    for (const [k, v] of enriched.entries()) twLiveMap.set(k, v);
  }

  const nonTwLiveMap = new Map<string, { price: number; changePct: number; name?: string }>();
  if (nonTwList.length > 0) {
    await Promise.allSettled(
      nonTwList.map(async (h) => {
        const q = await fetchYahooSingleQuote(h.symbol);
        if (q) nonTwLiveMap.set(h.symbol, q);
      })
    );
  }

  return list.map((h) => {
    const tw = twLiveMap.get(h.symbol);
    const nonTw = nonTwLiveMap.get(h.symbol);
    const livePrice = tw?.price || nonTw?.price || Number(h.current_price || 0);
    const changePct = tw ? tw.change_pct : nonTw ? nonTw.changePct : 0;
    const avgPrice = Number(h.avg_price || 0);
    const pnlPct =
      avgPrice > 0 && livePrice > 0
        ? Number((((livePrice - avgPrice) / avgPrice) * 100).toFixed(2))
        : typeof h.pnl_pct === "number"
        ? h.pnl_pct
        : undefined;

    return {
      symbol: h.symbol,
      name: tw?.name || h.name || nonTw?.name || h.symbol,
      shares: Number(h.shares || 0),
      price: livePrice,
      changePct,
      pnlPct,
      source: h.source,
    };
  });
}

/**
 * 針對每檔庫存股獨立平行抓取最新財經新聞並去重排序，避免單一過長 OR 查詢回傳空結果
 */
export async function fetchHoldingsNews(
  holdings: HoldingLineItem[],
  limit = 4
): Promise<NewsHeadlineItem[]> {
  if (!Array.isArray(holdings) || holdings.length === 0) return [];
  const targets = holdings.slice(0, 4);
  const results = await Promise.allSettled(
    targets.map((h) => {
      const hasDistinctName = h.name && h.name !== h.symbol;
      const isTw = /^\d{4,6}[A-Z]?$/i.test(h.symbol);
      const q = hasDistinctName
        ? `${h.name} ${h.symbol}`
        : isTw
        ? `${h.symbol} 台股`
        : `${h.symbol} 股價`;
      return fetchStockNewsQuery(q, 2);
    })
  );

  const combined: NewsHeadlineItem[] = [];
  for (const r of results) {
    if (r.status === "fulfilled" && Array.isArray(r.value)) {
      combined.push(...r.value);
    }
  }
  combined.sort((a, b) => b.timestamp - a.timestamp);

  const seen = new Set<string>();
  const unique: NewsHeadlineItem[] = [];
  for (const item of combined) {
    const key = item.title.slice(0, 22);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
    if (unique.length >= limit) break;
  }
  return unique;
}
