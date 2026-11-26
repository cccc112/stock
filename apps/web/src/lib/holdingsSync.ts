"use client";

import { getCurrentUserNamespace } from "@/hooks/useAuth";
import { apiPortfolio, apiSimulator } from "@/lib/api";

export interface SyncedHolding {
  symbol: string;
  name?: string;
  shares: number;
  avg_price?: number;
  current_price?: number;
  pnl?: number;
  pnl_pct?: number;
  market?: string;
  source: "real" | "simulator";
}

const KEY_REAL = "omnitick_synced_real_holdings_v1";
const KEY_SIM = "omnitick_synced_sim_holdings_v1";

function scopedKey(base: string): string {
  const ns = getCurrentUserNamespace();
  return ns === "default" ? base : `${base}_${ns}`;
}

function normalizeHolding(raw: Record<string, unknown>, source: "real" | "simulator"): SyncedHolding | null {
  const symbol = String(raw?.symbol || "").trim().toUpperCase();
  const shares = Number(raw?.shares ?? raw?.qty ?? 0);
  if (!symbol || shares <= 0) return null;

  return {
    symbol,
    name: raw?.name ? String(raw.name).trim() : symbol,
    shares,
    avg_price: Number(raw?.avg_price ?? raw?.avgCost ?? 0) || undefined,
    current_price: Number(raw?.current_price ?? raw?.currentPrice ?? 0) || undefined,
    pnl: raw?.pnl != null ? Number(raw.pnl) : undefined,
    pnl_pct:
      raw?.pnl_pct != null
        ? Number(raw.pnl_pct)
        : raw?.pnlPercent != null
        ? Number(raw.pnlPercent)
        : undefined,
    market: raw?.market ? String(raw.market) : undefined,
    source,
  };
}

export function saveSyncedRealHoldings(holdings: Record<string, unknown>[]): void {
  if (typeof window === "undefined" || !Array.isArray(holdings)) return;
  try {
    const clean = holdings
      .map((h) => normalizeHolding(h, "real"))
      .filter((x): x is SyncedHolding => Boolean(x));
    const serialized = JSON.stringify(clean);
    localStorage.setItem(scopedKey(KEY_REAL), serialized);
    // 同步保存一份於 default key，避免登入狀態切換時瞬間讀空
    localStorage.setItem(KEY_REAL, serialized);
  } catch {}
}

export function saveSyncedSimHoldings(portfolios: { holdings?: Record<string, unknown>[] }[]): void {
  if (typeof window === "undefined" || !Array.isArray(portfolios)) return;
  try {
    const all: SyncedHolding[] = [];
    for (const p of portfolios) {
      if (!Array.isArray(p?.holdings)) continue;
      for (const h of p.holdings) {
        const mapped = normalizeHolding(h, "simulator");
        if (mapped) all.push(mapped);
      }
    }
    const serialized = JSON.stringify(all);
    localStorage.setItem(scopedKey(KEY_SIM), serialized);
    localStorage.setItem(KEY_SIM, serialized);
  } catch {}
}

export function upsertLocalRealHoldingFromTx(tx: {
  symbol: string;
  market?: string;
  type: "BUY" | "SELL";
  price: number;
  shares: number;
}): void {
  if (typeof window === "undefined") return;
  const sym = String(tx.symbol || "").trim().toUpperCase();
  if (!sym || !(tx.shares > 0)) return;

  try {
    const existing = getSyncedHoldings().filter((h) => h.source === "real");
    const idx = existing.findIndex((h) => h.symbol === sym);
    if (tx.type === "BUY") {
      if (idx >= 0) {
        const cur = existing[idx];
        const totalShares = cur.shares + tx.shares;
        const prevCost = cur.shares * (cur.avg_price || tx.price);
        existing[idx] = {
          ...cur,
          shares: totalShares,
          avg_price: Number(((prevCost + tx.shares * tx.price) / totalShares).toFixed(4)),
        };
      } else {
        existing.push({
          symbol: sym,
          name: sym,
          shares: tx.shares,
          avg_price: tx.price,
          current_price: tx.price,
          market: tx.market || (/^\d/.test(sym) ? "TW" : "US"),
          source: "real",
        });
      }
    } else if (idx >= 0) {
      const rem = existing[idx].shares - tx.shares;
      if (rem > 0) {
        existing[idx] = { ...existing[idx], shares: rem };
      } else {
        existing.splice(idx, 1);
      }
    }
    saveSyncedRealHoldings(existing as unknown as Record<string, unknown>[]);
  } catch {}
}

export function getSyncedHoldings(): SyncedHolding[] {
  if (typeof window === "undefined") return [];
  const merged = new Map<string, SyncedHolding>();

  const readList = (storageKey: string) => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      for (const item of parsed) {
        const sym = String(item?.symbol || "").trim().toUpperCase();
        if (!sym || Number(item?.shares || 0) <= 0) continue;
        if (!merged.has(sym)) {
          merged.set(sym, item);
        }
      }
    } catch {}
  };

  // 真實庫存優先，若無則合併模擬庫存；同時相容當前帳號命名空間與 default 備援
  readList(scopedKey(KEY_REAL));
  readList(KEY_REAL);
  readList(scopedKey(KEY_SIM));
  readList(KEY_SIM);

  return Array.from(merged.values());
}

/**
 * 嘗試從後端同步最新真實與模擬庫存至本機快取（預設 6.5 秒保護以相容 Render 冷啟動）
 */
export async function refreshSyncedHoldingsFromApi(timeoutMs = 6500): Promise<SyncedHolding[]> {
  try {
    const syncTask = Promise.allSettled([
      apiPortfolio.getHoldings().then((res) => {
        if (Array.isArray(res?.data) && res.data.length > 0) {
          saveSyncedRealHoldings(res.data);
        } else if (Array.isArray(res?.data)) {
          // 僅在 API 明確成功回傳空陣列時更新
          saveSyncedRealHoldings([]);
        }
      }),
      apiSimulator.getPortfolios().then((res) => {
        if (Array.isArray(res?.data)) {
          saveSyncedSimHoldings(res.data);
        }
      }),
    ]);
    await Promise.race([
      syncTask,
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  } catch {}
  return getSyncedHoldings();
}
