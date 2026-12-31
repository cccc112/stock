import { isTwMarketTradingHours, isUsMarketTradingHours } from "./marketHours";

/** 盤中各區塊的更新間隔（毫秒）。數字越小，Vercel 函式用量越高。 */
export const POLL_MS = {
  WATCHLIST: 15_000,
  STOCK_QUOTE: 10_000,
  CHART: 15_000,
  TICKER_TAPE: 20_000,
  OVERVIEW_CARDS: 15_000,
  RANKINGS: 15_000,
  HEATMAP: 20_000,
  ETF: 30_000,
  SCREENER: 30_000,
  /** 相關市場都休市時一律用這個間隔 */
  MARKET_CLOSED: 60_000,
} as const;

/** 該標的所屬市場現在是否可能有新成交（加密貨幣、期貨、外匯視為全天） */
export function isSymbolMarketOpen(symbol: string, date: Date = new Date()): boolean {
  const s = symbol.trim().toUpperCase();
  if (s.endsWith("-USD") || s.includes("=")) return true;
  if (s === "^TWII" || s === "^TWOII" || /^\d/.test(s) || /\.TWO?$/.test(s)) {
    return isTwMarketTradingHours(true, date);
  }
  if (s.startsWith("^")) {
    return isTwMarketTradingHours(true, date) || isUsMarketTradingHours(date);
  }
  return isUsMarketTradingHours(date);
}

/** 只要清單中有任一標的在交易時段就用 openMs，否則改用休市間隔 */
export function pollMsForSymbols(symbols: string[], openMs: number): number {
  return symbols.some((s) => isSymbolMarketOpen(s)) ? openMs : POLL_MS.MARKET_CLOSED;
}

/**
 * 只在分頁看得到時輪詢；切到背景就停止，切回來時若資料已過期會立刻補抓一次。
 * 每輪都會重新計算間隔，所以開盤與收盤會自動切換。首次載入由呼叫端自行觸發。
 */
export function startVisiblePolling(run: () => void, interval: number | (() => number)): () => void {
  const getMs = typeof interval === "function" ? interval : () => interval;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastRun = Date.now();

  const stop = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const schedule = () => {
    stop();
    if (document.hidden) return;
    timer = setTimeout(tick, Math.max(0, getMs() - (Date.now() - lastRun)));
  };
  const tick = () => {
    lastRun = Date.now();
    run();
    schedule();
  };

  document.addEventListener("visibilitychange", schedule);
  schedule();

  return () => {
    stop();
    document.removeEventListener("visibilitychange", schedule);
  };
}
