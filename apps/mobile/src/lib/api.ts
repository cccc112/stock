import { assertSafeApiUrl, getAuthToken } from "@/lib/security";

const PROD_BACKEND = "https://stock-backend-lz9p.onrender.com";

export function getApiBase(): string {
  const raw = process.env.EXPO_PUBLIC_API_URL || PROD_BACKEND;
  const safe = assertSafeApiUrl(raw).replace(/\/api\/v1$/, "");
  return `${safe}/api/v1`;
}

export interface StockQuoteItem {
  symbol: string;
  name: string;
  price: number;
  change: number;
  change_pct: number;
  volume?: number;
  market?: string;
  stale?: boolean;
}

export interface KlineBarItem {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface StockNewsItem {
  title: string;
  link: string;
  date: string;
  source: string;
}

export interface MembershipStatus {
  active: boolean;
  user_key: string;
  plan: "standard" | "pro" | null;
  expires_at: string | null;
  days_left: number;
  last_order_id: string | null;
}

export interface PortfolioHoldingItem {
  symbol: string;
  name: string;
  shares: number;
  avg_price: number;
  current_price: number;
  pnl: number;
  pnl_pct: number;
  market: string;
}

async function requestJson<T>(
  path: string,
  options?: RequestInit & { timeoutMs?: number }
): Promise<T> {
  const base = getApiBase();
  const token = await getAuthToken();
  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
    ...(options?.headers as Record<string, string> | undefined),
  };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), options?.timeoutMs ?? 20000);
  try {
    const res = await fetch(`${base}${path}`, {
      ...options,
      headers,
      signal: controller.signal,
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : {};
    if (!res.ok) {
      const msg = data?.detail || data?.message || `HTTP ${res.status}`;
      throw new Error(String(msg));
    }
    return data as T;
  } finally {
    clearTimeout(timeoutId);
  }
}

export const mobileApi = {
  getMarketRankings: (limit = 10, sortBy = "volume") =>
    requestJson<{ twse: StockQuoteItem[]; tpex: StockQuoteItem[] }>(
      `/market/rankings?limit=${limit}&sort_by=${encodeURIComponent(sortBy)}`
    ),

  getEtfs: () => requestJson<StockQuoteItem[]>("/market/etfs"),

  searchStocks: (q: string) =>
    requestJson<Array<{ symbol: string; name: string; market: string; industry?: string }>>(
      `/stocks/search?q=${encodeURIComponent(q)}`
    ),

  getQuote: (symbol: string) =>
    requestJson<StockQuoteItem>(`/stocks/${encodeURIComponent(symbol)}/quote`),

  getHistory: (symbol: string, period = "3mo") =>
    requestJson<KlineBarItem[]>(
      `/stocks/${encodeURIComponent(symbol)}/history?period=${encodeURIComponent(period)}`
    ),

  getNews: (symbol: string) =>
    requestJson<StockNewsItem[]>(`/stocks/${encodeURIComponent(symbol)}/news`),

  getAiMarketSummary: () =>
    requestJson<{ summary: string; generated_at: string }>("/ai/market-summary", {
      timeoutMs: 25000,
    }),

  analyzeStock: (symbol: string, period = "3mo") =>
    requestJson<{ symbol: string; analysis: string; generated_at: string }>(
      `/ai/analyze/${encodeURIComponent(symbol)}`,
      {
        method: "POST",
        body: JSON.stringify({ symbol, period }),
        timeoutMs: 25000,
      }
    ),

  getWatchlist: () =>
    requestJson<{ items: Array<{ id: string; symbol: string; market: string }> }>("/watchlist"),

  getWatchlistQuotes: () => requestJson<StockQuoteItem[]>("/watchlist/quotes"),

  addWatchlistItem: (symbol: string, market: "TW" | "US" = "TW") =>
    requestJson<{ id: string; symbol: string; market: string }>("/watchlist/items", {
      method: "POST",
      body: JSON.stringify({ symbol, market }),
    }),

  removeWatchlistItem: (symbol: string) =>
    requestJson<{ message: string }>(`/watchlist/items/${encodeURIComponent(symbol)}`, {
      method: "DELETE",
    }),

  getPortfolioHoldings: () => requestJson<PortfolioHoldingItem[]>("/portfolio/holdings"),

  getBillingStatus: (userKey?: string) =>
    requestJson<MembershipStatus>(
      `/billing/status${userKey ? `?user_key=${encodeURIComponent(userKey)}` : ""}`
    ),

  syncIapMembership: (userKey?: string) =>
    requestJson<MembershipStatus>("/billing/iap/sync", {
      method: "POST",
      body: JSON.stringify(userKey ? { user_key: userKey } : {}),
    }),
};
