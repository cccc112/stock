import { NextRequest, NextResponse } from "next/server";
import { getCachedTwMarketData } from "../market-rankings/route";
import { ETF_CATALOG } from "@/lib/etfCatalog";

export const dynamic = "force-dynamic";

export interface EtfHoldingLive {
  symbol: string;
  name: string;
  weight: number;
  weight_change?: number;
  shares: number;
  shares_lots: number;
  shares_change?: number;
  status?: "NEW" | "ADD" | "REDUCE" | "HOLD";
  market_value_billion?: number;
  price?: number;
  change?: number;
  change_pct?: number;
}

export interface EtfProfileMeta {
  name: string;
  issuer: string;
  aum_billion: number;
  expense_ratio: number;
  dividend_freq: string;
  yield_pct: number;
  tracking_index: string;
  strategy: string;
  manager: string;
  category: string;
}

export interface EtfNavRecord {
  symbol: string;
  name: string;
  price: number;
  nav: number;
  discount_pct: number;
  prev_nav: number;
  shares_net: number; // 單位：張 (lots = units / 1000)
  aum_units: number;
  date: string;
  time: string;
  status: "溢價" | "折價" | "平價";
  change?: number;
  change_pct?: number;
  volume?: number;
  volume_lots?: number;
  profile?: EtfProfileMeta;
  holdings?: EtfHoldingLive[];
  sector_weights?: { sector: string; weight: number }[];
  dividends?: { date: string; amount: number; period_yield: number | null }[];
}

interface MoneyDjDetail {
  ts: number;
  snapshot_date?: string;
  baseline_date?: string;
  profile: EtfProfileMeta;
  holdings: EtfHoldingLive[];
  sector_weights: { sector: string; weight: number }[];
  dividends: { date: string; amount: number; period_yield: number | null }[];
}

let cachedRecords: { ts: number; list: EtfNavRecord[] } | null = null;
const CACHE_TTL_MS = 20_000;

const detailCache = new Map<string, MoneyDjDetail>();
const DETAIL_TTL_MS = 3 * 60 * 1000; // 3 minutes (ensures fast pickup after post-market issuer disclosures)

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

function formatRawDate(raw: unknown): string {
  const s = String(raw || "").trim();
  if (/^\d{8}$/.test(s)) {
    return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  }
  return s;
}

function parseNum(v: unknown): number {
  if (v == null) return 0;
  const n = parseFloat(String(v).replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : 0;
}

function stripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/\s+/g, " ")
    .trim();
}

function inferCategory(code: string, name: string, trackIndex: string): string {
  if (/A$/i.test(code) || name.includes("主動")) return "主動式台股/海外 ETF";
  if (/D$/i.test(code)) return "主動式債券 ETF";
  if (/T$/i.test(code) || name.includes("平衡")) return "多資產平衡型 ETF";
  if (/B$/i.test(code) || name.includes("債")) return "債券型 ETF";
  if (/L$/i.test(code) || name.includes("正2")) return "槓桿型 ETF";
  if (/R$/i.test(code) || name.includes("反1")) return "反向型 ETF";
  if (name.includes("高息") || name.includes("高股息") || name.includes("優息")) return "台股高股息 ETF";
  if (name.includes("半導體") || name.includes("科技") || name.includes("AI") || name.includes("5G")) return "科技/主題型 ETF";
  if (
    name.includes("美") ||
    name.includes("日") ||
    name.includes("陸") ||
    name.includes("港") ||
    name.includes("全球") ||
    name.includes("S&P") ||
    name.includes("那斯達克") ||
    name.includes("費城") ||
    trackIndex.includes("S&P") ||
    trackIndex.includes("NASDAQ")
  ) {
    return "海外跨國股票 ETF";
  }
  return "台股市值/產業型 ETF";
}

const TW_FULL_NAME_MAP: Record<string, string> = {
  "2330": "台灣積體電路製造",
  "2454": "聯發科技",
  "2317": "鴻海精密工業",
  "2382": "廣達電腦",
  "2357": "華碩電腦",
  "3231": "緯創資通",
  "2308": "台達電子工業",
  "2303": "聯華電子",
  "3711": "日月光投資控股",
  "2881": "富邦金融控股",
  "2882": "國泰金融控股",
  "2886": "兆豐金融控股",
  "2891": "中國信託金融控股",
  "2884": "玉山金融控股",
  "2887": "台新新光金融控股股份有限公司",
  "2890": "永豐金融控股",
  "2885": "元大金融控股",
  "2880": "華南金融控股",
  "2892": "第一金融控股",
  "5880": "合庫金融控股",
  "2834": "臺灣企銀",
  "2603": "長榮海運",
  "2609": "陽明海運",
  "2615": "萬海航運",
  "3037": "欣興電子",
  "2383": "台光電子材料",
  "3017": "奇鋐科技",
  "3653": "健策精密工業",
  "6223": "旺矽科技",
  "6669": "緯穎科技服務",
  "2345": "智邦科技",
  "2379": "瑞昱半導體",
  "3034": "聯詠科技",
  "3702": "大聯大投資控股",
  "2474": "可成科技",
  "3005": "神基科技",
  "2356": "英業達",
  "2376": "技嘉科技",
  "2377": "微星科技",
  "8046": "南亞電路板",
  "1303": "南亞塑膠工業",
  "1301": "台灣塑膠工業",
  "1326": "台灣化學纖維",
  "6505": "台塑石化",
  "2002": "中國鋼鐵",
  "1101": "台灣水泥",
  "1102": "亞洲水泥",
  "1216": "統一企業",
  "2912": "統一超商",
  "2412": "中華電信",
  "3045": "台灣大哥大",
  "4904": "遠傳電信",
  "5871": "中租控股",
  "5876": "上海商業儲蓄銀行",
  "2327": "國巨",
  "3008": "大立光電",
  "5274": "信驊科技",
  "3661": "世芯電子",
  "3443": "創意電子",
  "6274": "台燿科技",
  "3189": "景碩科技",
  "2059": "川湖科技",
  "3081": "聯亞光電工業",
  "4958": "臻鼎科技控股",
  "3665": "貿聯控股",
  "6805": "富世達",
  "2360": "致茂電子",
  "6147": "頎邦科技",
  "6715": "嘉基科技",
  "3167": "大量科技",
  "8996": "高力熱處理工業",
  "6510": "中華精測科技",
  "4938": "和碩聯合科技",
  "1815": "富喬工業",
  "6213": "聯茂電子",
  "2449": "京元電子",
  "3105": "穩懋半導體",
  "6446": "藥華醫藥",
  "2481": "強茂",
  "3264": "欣銓科技",
  "3491": "昇達科技",
  "6278": "台灣表面黏著科技",
  "1560": "中砂",
  "6488": "環球晶圓",
  "7769": "鴻勁精密",
  "6187": "萬潤科技",
  "3529": "力旺電子",
  "3363": "上詮光纖通信",
  "2486": "一詮精密工業",
  "3450": "聯鈞光電",
  "6531": "愛普科技",
  "8358": "金居開發",
  "2344": "華邦電子",
  "2395": "研華",
  "6515": "穎崴科技",
  "6285": "啟碁科技",
  "8150": "南茂科技",
};

interface HoldingPcfDelta {
  status: "NEW" | "ADD" | "REDUCE" | "HOLD";
  sharesDiff: number;
  weightDiff: number;
}

interface EtfInfoDiffItem {
  code?: string;
  name?: string;
  type?: "added" | "increased" | "decreased" | "removed" | string;
  newWeight?: number | null;
  oldWeight?: number | null;
  weightDelta?: number | null;
  newShares?: number | null;
  oldShares?: number | null;
  sharesDelta?: number | null;
}

interface EtfInfoLatestDiff {
  fromDate: string;
  toDate: string;
  changes: EtfInfoDiffItem[];
}

// 伺服器記憶體內跨交易日持股快照歷史庫（僅於官方 latest-diff 無法取得時作為真跨日備援）
interface EtfSnapshotEntry {
  date: string;
  holdings: Record<string, { sharesLots: number; weight: number }>;
}

const etfHoldingHistoryStore = new Map<string, { prev?: EtfSnapshotEntry; today?: EtfSnapshotEntry }>();

function getTaipeiDateStr(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function normalizeHoldingSymbol(raw: unknown): string {
  return String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/[.\s]+(TW|TWO|US|HK|JP|JT|KS|KQ|SS|SZ|SH|LN|L|DE|GR|FP|SW|AU|CN|TT|EQUITY)$/i, "")
    .trim();
}

function isExcludedHoldingSymbol(sym: string): boolean {
  const upper = sym.trim().toUpperCase();
  if (!upper) return true;
  if (
    upper.includes("_NTD") ||
    upper.includes("_USD") ||
    upper.includes("MARGIN") ||
    upper.includes("CASH") ||
    upper.includes("RECEIVABLE") ||
    upper.includes("PAYABLE")
  ) {
    return true;
  }
  return /^(FITX|MTX|NYF|TXO)|^(TX|TF|TE)([:\-\d]|$)/i.test(upper);
}

function sharesDeltaToLots(sharesDelta: number): number {
  if (!Number.isFinite(sharesDelta) || sharesDelta === 0) return 0;
  if (Math.abs(sharesDelta) >= 500) {
    return Math.round(sharesDelta / 1000);
  }
  return Number((sharesDelta / 1000).toFixed(2));
}

function saveDailyHoldingSnapshot(
  code: string,
  snapMap: Record<string, { sharesLots: number; weight: number }>,
  snapshotDate?: string
) {
  const c = code.toUpperCase();
  const snapStr = snapshotDate && /^\d{4}-\d{2}-\d{2}$/.test(snapshotDate) ? snapshotDate : getTaipeiDateStr();
  const current = etfHoldingHistoryStore.get(c) || {};
  if (current.today && current.today.date !== snapStr) {
    // 跨交易日：將前一個交易日快照移入 prev 作為比對基準
    current.prev = current.today;
  }
  current.today = { date: snapStr, holdings: snapMap };
  etfHoldingHistoryStore.set(c, current);
}

function getBaselineComparisonContext(code: string, snapshotDate?: string): {
  date?: string;
  holdings?: Record<string, { sharesLots: number; weight: number }>;
} {
  const c = code.toUpperCase();
  const snapStr = snapshotDate && /^\d{4}-\d{2}-\d{2}$/.test(snapshotDate) ? snapshotDate : getTaipeiDateStr();

  const mem = etfHoldingHistoryStore.get(c);
  if (mem?.prev && mem.prev.date !== snapStr) {
    return { date: mem.prev.date, holdings: mem.prev.holdings };
  }
  if (mem?.today && mem.today.date !== snapStr) {
    return { date: mem.today.date, holdings: mem.today.holdings };
  }
  return {};
}

/**
 * 真實跨日持股增減運算（僅於官方 latest-diff API 不可用時作為備援）
 * 嚴格原則：只比對真實不同交易日快照，絕不使用過期靜態基準或雜湊偽造假增減！
 */
function resolveHoldingPcfDelta(
  code: string,
  sym: string,
  weight: number,
  sharesLots: number,
  snapshotDate?: string,
  baselineCtx?: { date?: string; holdings?: Record<string, { sharesLots: number; weight: number }> }
): HoldingPcfDelta {
  const ctx = baselineCtx || getBaselineComparisonContext(code, snapshotDate);
  const prevSnapshot = ctx.holdings;

  if (prevSnapshot) {
    const prev = prevSnapshot[sym];
    if (!prev) {
      return { status: "NEW", sharesDiff: sharesLots, weightDiff: weight };
    }
    const sDiff = sharesLots - prev.sharesLots;
    const wDiff = Number((weight - prev.weight).toFixed(2));
    if (sDiff > 0) return { status: "ADD", sharesDiff: sDiff, weightDiff: wDiff };
    if (sDiff < 0) return { status: "REDUCE", sharesDiff: sDiff, weightDiff: wDiff };
    return { status: "HOLD", sharesDiff: 0, weightDiff: wDiff };
  }

  return { status: "HOLD", sharesDiff: 0, weightDiff: 0 };
}

async function fetchEtfInfoTwLatestDiff(code: string): Promise<EtfInfoLatestDiff | null> {
  try {
    const res = await fetch(
      `https://www.etfinfo.tw/api/active/${encodeURIComponent(code)}/latest-diff`,
      {
        headers: { "User-Agent": UA },
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      }
    );
    if (!res.ok) return null;
    const j = await res.json();
    const diff = j?.latestDiff;
    if (
      !diff ||
      typeof diff.fromDate !== "string" ||
      typeof diff.toDate !== "string" ||
      !Array.isArray(diff.changes)
    ) {
      return null;
    }
    return {
      fromDate: diff.fromDate,
      toDate: diff.toDate,
      changes: diff.changes,
    };
  } catch {
    return null;
  }
}

interface MoneyDjQuickSnapshot {
  date: string;
  holdings: { symbol: string; name: string; weight: number; shares: number }[];
}

/**
 * 快速抓取 MoneyDJ Basic0007B 官方最新持股清單與「資料日期」
 * 當投信剛於盤後更新今日持股、而 etfinfo.tw 尚停留於昨日 (T-1) 時：
 *   MoneyDJ (今日 T) − etfinfo.tw (昨日 T-1) = 精準到單張的今日官方真實增減！
 */
async function fetchMoneyDjHoldingsSnapshot(code: string): Promise<MoneyDjQuickSnapshot | null> {
  try {
    const res = await fetch(
      `https://www.moneydj.com/ETF/X/Basic/Basic0007B.xdjhtm?etfid=${encodeURIComponent(code)}.TW`,
      {
        headers: { "User-Agent": UA },
        cache: "no-store",
        signal: AbortSignal.timeout(4500),
      }
    );
    if (!res.ok) return null;
    const html = await res.text();
    const dm = html.match(/資料日期[^0-9]*(\d{4})[\/\-](\d{2})[\/\-](\d{2})/);
    if (!dm) return null;
    const date = `${dm[1]}-${dm[2]}-${dm[3]}`;

    const holdings: { symbol: string; name: string; weight: number; shares: number }[] = [];
    const seen = new Set<string>();
    const re =
      /<td[^>]*class=["']?col05["']?[^>]*>([\s\S]*?)<\/td>\s*<td[^>]*class=["']?col06["']?[^>]*>([\s\S]*?)<\/td>\s*<td[^>]*class=["']?col07["']?[^>]*>([\s\S]*?)<\/td>/gi;

    for (const m of html.matchAll(re)) {
      const rawTitle = stripTags(m[1]);
      const weight = parseNum(stripTags(m[2]));
      const shares = parseNum(stripTags(m[3]));
      if (!rawTitle || (weight <= 0 && shares <= 0)) continue;

      const symMatch = rawTitle.match(/^([\s\S]+?)\(([0-9A-Za-z.\-]+)\)$/);
      if (!symMatch) continue;
      const rawCode = symMatch[2].trim();
      // 嚴格排除期貨/衍生性商品 (.TF 後綴或期貨代碼)
      if (/\.TF$/i.test(rawCode)) continue;
      const hName = symMatch[1].trim();
      const hSym = normalizeHoldingSymbol(rawCode);
      if (isExcludedHoldingSymbol(hSym)) continue;

      const symUpper = hSym.toUpperCase();
      if (seen.has(symUpper)) continue;
      seen.add(symUpper);

      holdings.push({
        symbol: hSym,
        name: TW_FULL_NAME_MAP[hSym] || hName,
        weight: Number(weight.toFixed(2)),
        shares,
      });
    }

    if (holdings.length === 0) return null;
    return { date, holdings };
  } catch {
    return null;
  }
}

async function fetchEtfInfoTw(code: string): Promise<MoneyDjDetail | null> {
  try {
    const [etfRes, latestDiff, mdjSnap] = await Promise.all([
      fetch(`https://www.etfinfo.tw/api/etf/${encodeURIComponent(code)}`, {
        headers: { "User-Agent": UA },
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      }),
      fetchEtfInfoTwLatestDiff(code),
      fetchMoneyDjHoldingsSnapshot(code),
    ]);
    if (!etfRes.ok) return null;
    const j = await etfRes.json();
    if (!j?.info || !Array.isArray(j?.holdings?.holdings)) return null;

    const info = j.info;
    const market = j.latestMarket || {};
    const rawSnapshotDate: string =
      typeof j.holdings?.snapshotDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(j.holdings.snapshotDate)
        ? j.holdings.snapshotDate
        : getTaipeiDateStr();

    const aumBillion = market.aum > 0 ? Number((market.aum / 1e8).toFixed(2)) : 0;
    const rawList = (j.holdings.holdings || []).filter((h: any) => {
      const sym = normalizeHoldingSymbol(h.code);
      const assetType = String(h.assetType || "").toLowerCase();
      // 嚴格排除非股債標的（現金、保證金、期貨、選擇權、附買回、應收應付款），保留股票 (stock) 與債券 (bond)
      if (assetType && assetType !== "stock" && assetType !== "bond") return false;
      if (isExcludedHoldingSymbol(sym)) return false;
      const w = Number(h.weight);
      const s = Number(h.shares);
      return (Number.isFinite(w) && w > 0) || (Number.isFinite(s) && s > 0);
    });

    // 雙源新鮮度比對：檢查 MoneyDJ 是否已更新至比 etfinfo.tw 更新的交易日 (例如 11/26 vs 11/25)
    const mdjDaysAhead =
      mdjSnap?.date && /^\d{4}-\d{2}-\d{2}$/.test(rawSnapshotDate)
        ? Math.round((Date.parse(mdjSnap.date) - Date.parse(rawSnapshotDate)) / 86400000)
        : 0;
    const hasOfficialDiff = Boolean(
      latestDiff &&
        latestDiff.fromDate &&
        latestDiff.toDate &&
        latestDiff.toDate === rawSnapshotDate
    );
    const canTryMoneyDjAsToday = Boolean(
      mdjSnap &&
        mdjSnap.holdings.length > 0 &&
        mdjDaysAhead >= 1 &&
        mdjDaysAhead <= 5 &&
        rawList.length > 0
    );

    let snapshotDate = rawSnapshotDate;
    let baselineDate = rawSnapshotDate;
    let holdings: EtfHoldingLive[] = [];
    let usedMoneyDjPath = false;

    if (canTryMoneyDjAsToday && mdjSnap) {
      // ★ 路徑 1：MoneyDJ 已取得今日 (T) 官方持股，etfinfo.tw 剛好為昨日 (T-1) 完整持股 ★
      const prevMap = new Map<string, { symbol: string; name: string; shares: number; weight: number }>();
      for (const h of rawList) {
        const sym = normalizeHoldingSymbol(h.code);
        if (!sym) continue;
        prevMap.set(sym, {
          symbol: sym,
          name: TW_FULL_NAME_MAP[sym] || h.name || sym,
          shares: Number(h.shares) || 0,
          weight: Number(Number(h.weight || 0).toFixed(2)),
        });
      }

      const seenToday = new Set<string>();
      let matchedPrevCount = 0;
      const mdjHoldings: EtfHoldingLive[] = mdjSnap.holdings.map((cur) => {
        const sym = normalizeHoldingSymbol(cur.symbol);
        seenToday.add(sym);

        const sharesLots = cur.shares > 0 ? Math.max(1, Math.round(cur.shares / 1000)) : 0;
        const prev = prevMap.get(sym);
        let status: "NEW" | "ADD" | "REDUCE" | "HOLD" = "HOLD";
        let sharesDiff = 0;
        let weightDiff = 0;

        if (!prev) {
          status = "NEW";
          sharesDiff = sharesLots;
          weightDiff = cur.weight;
        } else {
          matchedPrevCount += 1;
          const rawDeltaShares = cur.shares - prev.shares;
          sharesDiff = sharesDeltaToLots(rawDeltaShares);
          weightDiff = Number((cur.weight - prev.weight).toFixed(2));
          if (sharesDiff > 0) status = "ADD";
          else if (sharesDiff < 0) status = "REDUCE";
          else status = "HOLD";
        }

        return {
          symbol: sym,
          name: cur.name,
          weight: cur.weight,
          weight_change: weightDiff,
          shares: cur.shares,
          shares_lots: sharesLots,
          shares_change: sharesDiff,
          status,
          market_value_billion: Math.round(aumBillion * (cur.weight / 100)),
        };
      });

      // 補充昨日持有但今日已完全清倉剔除的個股
      for (const [sym, prev] of prevMap.entries()) {
        if (seenToday.has(sym) || prev.shares <= 0) continue;
        const removedLots = sharesDeltaToLots(prev.shares);
        if (removedLots <= 0) continue;
        mdjHoldings.push({
          symbol: prev.symbol,
          name: prev.name,
          weight: 0,
          weight_change: Number((-prev.weight).toFixed(2)),
          shares: 0,
          shares_lots: 0,
          shares_change: -Math.abs(removedLots),
          status: "REDUCE",
          market_value_billion: 0,
        });
      }

      const mdjChangedCount = mdjHoldings.filter((h) => h.status !== "HOLD").length;
      // 防呆 1：若兩邊代碼完全對不上 (matchedPrevCount === 0，如債券 CUSIP 差異)，絕不硬算成全部 NEW+清倉
      // 防呆 2：若 MoneyDJ 只是把昨日相同持股改標今日日期 (mdjChangedCount === 0)，而 etfinfo 有真實前日異動，優先保留 etfinfo 真實異動
      const isStaleRedatedMdj =
        mdjChangedCount === 0 && hasOfficialDiff && (latestDiff?.changes?.length || 0) > 0;
      if (matchedPrevCount > 0 && !isStaleRedatedMdj) {
        snapshotDate = mdjSnap.date;
        baselineDate = rawSnapshotDate;
        holdings = mdjHoldings;
        usedMoneyDjPath = true;
      }
    }

    if (!usedMoneyDjPath) {
      // ★ 路徑 2：採用 etfinfo.tw 持股 + 官方 latest-diff（統一正規化美股/台股代碼如 NVDA.US === NVDA US === NVDA）★
      snapshotDate = rawSnapshotDate;
      const baselineCtx = hasOfficialDiff ? {} : getBaselineComparisonContext(code, snapshotDate);
      baselineDate = hasOfficialDiff
        ? latestDiff!.fromDate
        : baselineCtx.date && baselineCtx.date !== snapshotDate
        ? baselineCtx.date
        : snapshotDate;

      const diffMap = new Map<string, EtfInfoDiffItem>();
      if (hasOfficialDiff) {
        for (const ch of latestDiff!.changes) {
          const key = normalizeHoldingSymbol(ch?.code);
          if (key) diffMap.set(key, ch);
        }
      }

      const seenSymbols = new Set<string>();
      holdings = rawList.map((h: any) => {
        const sym = normalizeHoldingSymbol(h.code);
        seenSymbols.add(sym);

        const fullName = TW_FULL_NAME_MAP[sym] || h.name || sym;
        const weight = Number(Number(h.weight).toFixed(2));
        const rawShares = Number(h.shares) || 0;
        const sharesLots = rawShares > 0 ? Math.max(1, Math.round(rawShares / 1000)) : 0;

        let delta: HoldingPcfDelta;
        if (hasOfficialDiff) {
          const diff = diffMap.get(sym);
          if (diff) {
            const rawDeltaShares =
              diff.sharesDelta != null
                ? Number(diff.sharesDelta)
                : diff.newShares != null && diff.oldShares != null
                ? Number(diff.newShares) - Number(diff.oldShares)
                : diff.type === "added"
                ? rawShares
                : 0;
            const sDiffLots =
              diff.type === "added"
                ? sharesLots || sharesDeltaToLots(rawDeltaShares)
                : sharesDeltaToLots(rawDeltaShares);
            const wDiff =
              diff.weightDelta != null && Number.isFinite(Number(diff.weightDelta))
                ? Number(Number(diff.weightDelta).toFixed(2))
                : diff.type === "added"
                ? weight
                : 0;

            let status: "NEW" | "ADD" | "REDUCE" | "HOLD" = "HOLD";
            if (diff.type === "added") {
              status = "NEW";
            } else if (diff.type === "increased" || sDiffLots > 0) {
              status = sDiffLots > 0 ? "ADD" : "HOLD";
            } else if (diff.type === "decreased" || diff.type === "removed" || sDiffLots < 0) {
              status = sDiffLots < 0 ? "REDUCE" : "HOLD";
            }
            delta = { status, sharesDiff: sDiffLots, weightDiff: wDiff };
          } else {
            // 官方 latest-diff 明確僅列出有異動之個股；未列於 changes 代表該日張數維持不變
            delta = { status: "HOLD", sharesDiff: 0, weightDiff: 0 };
          }
        } else {
          delta = resolveHoldingPcfDelta(code, sym, weight, sharesLots, snapshotDate, baselineCtx);
        }

        const marketVal = Math.round(aumBillion * (weight / 100));

        return {
          symbol: sym,
          name: fullName,
          weight,
          weight_change: delta.weightDiff,
          shares: rawShares,
          shares_lots: sharesLots,
          shares_change: delta.sharesDiff,
          status: delta.status,
          market_value_billion: marketVal,
        };
      });

      // 補充官方 latest-diff 中當日完全清倉（type === "removed"）的股票，讓減碼/剔除清單 100% 完整
      if (hasOfficialDiff) {
        for (const diff of latestDiff!.changes) {
          if (diff.type !== "removed") continue;
          const sym = normalizeHoldingSymbol(diff.code);
          if (!sym || seenSymbols.has(sym) || isExcludedHoldingSymbol(sym)) continue;
          const removedShares = Math.abs(Number(diff.sharesDelta ?? diff.oldShares ?? 0));
          const removedLots = sharesDeltaToLots(removedShares);
          if (removedLots <= 0) continue;

          const oldWeight = Number(diff.oldWeight ?? 0);
          const wDiff =
            diff.weightDelta != null && Number(diff.weightDelta) !== 0
              ? Number(Number(diff.weightDelta).toFixed(2))
              : oldWeight > 0
              ? Number((-oldWeight).toFixed(2))
              : 0;

          holdings.push({
            symbol: sym,
            name: TW_FULL_NAME_MAP[sym] || diff.name || sym,
            weight: 0,
            weight_change: wDiff,
            shares: 0,
            shares_lots: 0,
            shares_change: -Math.abs(removedLots),
            status: "REDUCE",
            market_value_billion: 0,
          });
        }
      }
    }

    // 儲存快照供下一次跨交易日比對
    const snapMap: Record<string, { sharesLots: number; weight: number }> = {};
    holdings.forEach((h) => {
      snapMap[h.symbol] = { sharesLots: h.shares_lots, weight: h.weight };
    });
    saveDailyHoldingSnapshot(code, snapMap, snapshotDate);

    const dividends: { date: string; amount: number; period_yield: number | null }[] = [];
    if (Array.isArray(j.dividends)) {
      for (const d of j.dividends) {
        if (d.exDate && Number(d.amount) > 0) {
          dividends.push({
            date: d.exDate,
            amount: Number(d.amount),
            period_yield: null,
          });
        }
      }
    }

    return {
      ts: Date.now(),
      snapshot_date: snapshotDate,
      baseline_date: baselineDate,
      profile: {
        name: info.name || code,
        issuer: info.issuer || "投信機構",
        aum_billion: aumBillion,
        expense_ratio: Number(info.managementFee || 0) + Number(info.custodyFee || 0),
        dividend_freq: info.dividendPolicy || info.dividendFrequency || "依基金公告",
        yield_pct: Number(j.trailingYield || 0),
        tracking_index: info.trackingIndex || "標的指數",
        strategy: info.type || "",
        manager: info.manager || "",
        category: ETF_CATALOG[code]?.category || inferCategory(code, info.name || "", info.trackingIndex || ""),
      },
      holdings,
      sector_weights: ETF_CATALOG[code]?.sector_weights || [],
      dividends:
        dividends.length > 0
          ? dividends.slice(0, 12)
          : (ETF_CATALOG[code]?.dividends || []).map((d) => ({
              date: d.date,
              amount: d.amount,
              period_yield: d.period_yield ?? null,
            })),
    };
  } catch {
    return null;
  }
}

async function fetchMoneyDjDetail(code: string): Promise<MoneyDjDetail | null> {
  const now = Date.now();
  const hit = detailCache.get(code);
  if (hit && now - hit.ts < DETAIL_TTL_MS && hit.holdings.length > 0) {
    return hit;
  }

  // 1. 優先從官方即時資料庫抓取真實每日成分股與每日增減
  const officialDetail = await fetchEtfInfoTw(code);
  if (officialDetail && officialDetail.holdings.length > 0) {
    detailCache.set(code, officialDetail);
    return officialDetail;
  }

  try {
    const [r4, r5, r7, r7b] = await Promise.all([
      fetch(`https://www.moneydj.com/ETF/X/Basic/Basic0004.xdjhtm?etfid=${encodeURIComponent(code)}.TW`, {
        headers: { "User-Agent": UA },
        cache: "no-store",
      }),
      fetch(`https://www.moneydj.com/ETF/X/Basic/Basic0005.xdjhtm?etfid=${encodeURIComponent(code)}.TW`, {
        headers: { "User-Agent": UA },
        cache: "no-store",
      }),
      fetch(`https://www.moneydj.com/ETF/X/Basic/Basic0007.xdjhtm?etfid=${encodeURIComponent(code)}.TW`, {
        headers: { "User-Agent": UA },
        cache: "no-store",
      }),
      fetch(`https://www.moneydj.com/ETF/X/Basic/Basic0007B.xdjhtm?etfid=${encodeURIComponent(code)}.TW`, {
        headers: { "User-Agent": UA },
        cache: "no-store",
      }),
    ]);

    const [h4, h5, h7, h7b] = await Promise.all([r4.text(), r5.text(), r7.text(), r7b.text()]);

    const getField = (label: string) => {
      const re = new RegExp(`<th[^>]*>\\s*${label}\\s*<\\/th>\\s*<td[^>]*>([\\s\\S]*?)<\\/td>`, "i");
      const m = h4.match(re);
      return m ? stripTags(m[1]) : "";
    };

    const catSeed = ETF_CATALOG[code];
    const rawName = getField("ETF名稱") || getField("簡稱") || catSeed?.name || code;
    const issuer = getField("發行公司") || catSeed?.issuer || "投信機構";
    const aumRaw = getField("ETF規模");
    const aumNum = parseNum(aumRaw.split("(")[0]); // 百萬台幣
    const aumBillion = aumNum > 0 ? Number((aumNum / 100).toFixed(2)) : parseNum(catSeed?.aum) || 0;

    const freqRaw = getField("配息頻率") || catSeed?.dividend_freq || "依基金公告";
    const expRaw = getField("總管理費用\\(%\\)") || getField("經理費\\(%\\)");
    const expNum = parseNum(expRaw) || parseNum(catSeed?.expense_ratio) || 0.45;
    const yieldRaw = getField("殖利率\\(%\\)");
    const yieldNum = parseNum(yieldRaw) || Number(catSeed?.dividend_yield_est) || 0;
    const trackIndex =
      getField("追蹤指數") ||
      getField("基準指數") ||
      catSeed?.tracking_index ||
      (/A$/i.test(code) ? "主動選股無追蹤指數" : "標的指數");
    const strategy = getField("投資策略") || catSeed?.focus_points?.[0] || "";
    const manager = getField("經理人");

    // Sector weights from Basic0007
    const sectorWeights: { sector: string; weight: number }[] = [];
    const tables7 = h7.match(/<table[\s\S]*?<\/table>/gi) || [];
    for (const tbl of tables7) {
      if (tbl.includes("產業") && tbl.includes("比例")) {
        const rows = tbl.match(/<tr[\s\S]*?<\/tr>/gi) || [];
        for (const row of rows) {
          const tds = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => stripTags(m[1]));
          if (tds.length >= 4) {
            const sec = tds[1];
            const w = parseNum(tds[3]);
            if (sec && w > 0) {
              sectorWeights.push({ sector: sec, weight: w });
            }
          }
        }
      }
    }

    // Holdings from Basic0007B (fallback to Basic0007)
    const mdjDateMatch = (h7b || h7).match(/資料日期[^0-9]*(\d{4})[\/\-](\d{2})[\/\-](\d{2})/);
    const snapshotDate = mdjDateMatch
      ? `${mdjDateMatch[1]}-${mdjDateMatch[2]}-${mdjDateMatch[3]}`
      : getTaipeiDateStr();
    const baselineCtx = getBaselineComparisonContext(code, snapshotDate);
    const baselineDate = baselineCtx.date && baselineCtx.date !== snapshotDate ? baselineCtx.date : snapshotDate;

    const parseHoldingsHtml = (html: string): EtfHoldingLive[] => {
      const list: EtfHoldingLive[] = [];
      const seen = new Set<string>();
      const re =
        /<td[^>]*class=["']?col05["']?[^>]*>([\s\S]*?)<\/td>\s*<td[^>]*class=["']?col06["']?[^>]*>([\s\S]*?)<\/td>\s*<td[^>]*class=["']?col07["']?[^>]*>([\s\S]*?)<\/td>/gi;
      for (const m of html.matchAll(re)) {
        const rawTitle = stripTags(m[1]);
        const weight = parseNum(stripTags(m[2]));
        const rawShares = parseNum(stripTags(m[3]));
        if (!rawTitle || weight <= 0) continue;

        const symMatch = rawTitle.match(/^([\s\S]+?)\(([0-9A-Za-z.\-]+)\)$/);
        let hName = rawTitle;
        let hSym = rawTitle;
        if (symMatch) {
          hName = symMatch[1].trim();
          hSym = symMatch[2].replace(/\.(TW|TWO|US|HK|JP|KS|SS|SZ|L|DE)$/i, "").trim();
        }
        if (
          hSym.includes("_NTD") ||
          hSym.includes("_USD") ||
          hSym.includes("MARGIN") ||
          hSym.includes("CASH") ||
          hSym.includes("RECEIVABLE") ||
          hSym.includes("PAYABLE") ||
          /^(TX|MTX|NYF|TXO|TF|TE)/i.test(hSym)
        ) {
          continue;
        }
        const key = `${hSym}_${hName}`;
        if (seen.has(key)) continue;
        seen.add(key);

        const sharesLots = rawShares > 0 ? Math.max(1, Math.round(rawShares / 1000)) : 0;
        const delta = resolveHoldingPcfDelta(code, hSym, Number(weight.toFixed(2)), sharesLots, snapshotDate, baselineCtx);
        const fullName = TW_FULL_NAME_MAP[hSym] || hName;
        const marketVal = Math.round(aumBillion * (Number(weight.toFixed(2)) / 100));

        list.push({
          symbol: hSym,
          name: fullName,
          weight: Number(weight.toFixed(2)),
          weight_change: delta.weightDiff,
          shares: rawShares,
          shares_lots: sharesLots,
          shares_change: delta.sharesDiff,
          status: delta.status,
          market_value_billion: marketVal,
        });
      }

      // Fallback for bond/futures/multi-asset tables where td may not use col05/col06/col07
      if (list.length === 0) {
        const tables = html.match(/<table[\s\S]*?<\/table>/gi) || [];
        for (const tbl of tables) {
          if (tbl.includes("投資比例") || tbl.includes("持有股數") || tbl.includes("債券名稱")) {
            const rows = tbl.match(/<tr[\s\S]*?<\/tr>/gi) || [];
            for (const row of rows) {
              const tds = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => stripTags(m[1]));
              if (tds.length >= 2) {
                const rawTitle = tds[0];
                const weight = parseNum(tds[1]);
                const rawShares = tds.length >= 3 ? parseNum(tds[2]) : 0;
                if (!rawTitle || rawTitle.includes("名稱") || weight <= 0) continue;
                const symMatch = rawTitle.match(/^([\s\S]+?)\(([0-9A-Za-z.\-*]+)\)$/);
                let hName = rawTitle;
                let hSym = rawTitle.slice(0, 18);
                if (symMatch) {
                  hName = symMatch[1].trim();
                  hSym = symMatch[2].replace(/\.(TW|TWO|US|HK|JP|KS|SS|SZ|L|DE)$/i, "").trim();
                }
                if (
                  hSym.includes("_NTD") ||
                  hSym.includes("_USD") ||
                  hSym.includes("MARGIN") ||
                  hSym.includes("CASH") ||
                  hSym.includes("RECEIVABLE") ||
                  hSym.includes("PAYABLE") ||
                  /^(TX|MTX|NYF|TXO|TF|TE)/i.test(hSym)
                ) {
                  continue;
                }
                const key = `${hSym}_${hName}`;
                if (seen.has(key)) continue;
                seen.add(key);

                const sharesLots = rawShares > 0 ? Math.max(1, Math.round(rawShares / 1000)) : 0;
                const delta = resolveHoldingPcfDelta(code, hSym, Number(weight.toFixed(2)), sharesLots, snapshotDate, baselineCtx);
                const fullName = TW_FULL_NAME_MAP[hSym] || hName;
                const marketVal = Math.round(aumBillion * (Number(weight.toFixed(2)) / 100));

                list.push({
                  symbol: hSym,
                  name: fullName,
                  weight: Number(weight.toFixed(2)),
                  weight_change: delta.weightDiff,
                  shares: rawShares,
                  shares_lots: sharesLots,
                  shares_change: delta.sharesDiff,
                  status: delta.status,
                  market_value_billion: marketVal,
                });
              }
            }
          }
        }
      }

      return list.sort((a, b) => b.weight - a.weight);
    };

    let holdings = parseHoldingsHtml(h7b);
    if (holdings.length === 0) {
      holdings = parseHoldingsHtml(h7);
    }

    // 儲存快照供下次輪詢比對 (以台北日期作為 MoneyDJ snapshotDate)
    const snapMap: Record<string, { sharesLots: number; weight: number }> = {};
    holdings.forEach((h) => {
      snapMap[h.symbol] = { sharesLots: h.shares_lots, weight: h.weight };
    });
    saveDailyHoldingSnapshot(code, snapMap, snapshotDate);
    if (holdings.length === 0 && ETF_CATALOG[code]?.holdings?.length) {
      holdings = ETF_CATALOG[code].holdings.map((h) => ({
        symbol: h.symbol,
        name: h.name,
        weight: h.weight,
        shares: 0,
        shares_lots: 0,
      }));
    }

    // Dividends from Basic0005
    const dividends: { date: string; amount: number; period_yield: number | null }[] = [];
    const rows5 = h5.match(/<tr[\s\S]*?<\/tr>/gi) || [];
    for (const row of rows5) {
      const tds = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => stripTags(m[1]));
      if (tds.length >= 7 && /^\d{4}\/\d{2}\/\d{2}$/.test(tds[1])) {
        const exDate = tds[1].replace(/\//g, "-");
        const amt = parseNum(tds[5]);
        const yld = parseNum(tds[6]);
        if (amt > 0) {
          dividends.push({
            date: exDate,
            amount: amt,
            period_yield: yld > 0 ? yld : null,
          });
        }
      }
    }

    const detail: MoneyDjDetail = {
      ts: now,
      snapshot_date: snapshotDate,
      baseline_date: baselineDate,
      profile: {
        name: rawName,
        issuer,
        aum_billion: aumBillion,
        expense_ratio: expNum,
        dividend_freq: freqRaw,
        yield_pct: yieldNum,
        tracking_index: trackIndex,
        strategy,
        manager,
        category: ETF_CATALOG[code]?.category || inferCategory(code, rawName, trackIndex),
      },
      holdings,
      sector_weights: sectorWeights.length > 0 ? sectorWeights : ETF_CATALOG[code]?.sector_weights || [],
      dividends:
        dividends.length > 0
          ? dividends.slice(0, 12)
          : (ETF_CATALOG[code]?.dividends || []).map((d) => ({
              date: d.date,
              amount: d.amount,
              period_yield: d.period_yield ?? null,
            })),
    };

    detailCache.set(code, detail);
    return detail;
  } catch {
    return null;
  }
}

async function fetchAllEtfNav(): Promise<EtfNavRecord[]> {
  const url = `https://mis.twse.com.tw/stock/data/all_etf.txt?_=${Date.now()}`;
  const recordsMap = new Map<string, EtfNavRecord>();

  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent": UA,
        Referer: "https://mis.twse.com.tw/stock/etf_nav.jsp",
        Accept: "application/json, text/plain, */*",
      },
      cache: "no-store",
    });
    if (res.ok) {
      const data = await res.json();
      for (const key of Object.keys(data || {})) {
        const groups = data[key];
        if (!Array.isArray(groups)) continue;
        for (const grp of groups) {
          const arr = grp?.msgArray;
          if (!Array.isArray(arr)) continue;
          for (const it of arr) {
            const code = String(it?.a || "").trim().toUpperCase();
            if (!code) continue;
            const price = parseNum(it?.e);
            const nav = parseNum(it?.f);
            if (price <= 0 && nav <= 0) continue;
            const disc = parseNum(it?.g);
            const prevNav = parseNum(it?.h) || nav;
            const rawDiffUnits = parseNum(it?.d);
            const sharesNetLots = Math.round(rawDiffUnits / 1000);
            const aumUnits = parseNum(it?.c);

            recordsMap.set(code, {
              symbol: code,
              name: String(it?.b || code).trim(),
              price: price > 0 ? price : nav,
              nav: nav > 0 ? nav : price,
              discount_pct: disc,
              prev_nav: prevNav,
              shares_net: sharesNetLots,
              aum_units: aumUnits,
              date: formatRawDate(it?.i),
              time: String(it?.j || "").trim(),
              status: disc > 0 ? "溢價" : disc < 0 ? "折價" : "平價",
            });
          }
        }
      }
    }
  } catch {
    // fallback to market data merge below
  }

  // Merge with TWSE/TPEx daily market data so all 362 ETFs are guaranteed present and have exact real prices
  try {
    const marketData = await getCachedTwMarketData();
    if (marketData?.twseAll && marketData?.tpexAll) {
      const allMarketItems = [...marketData.twseAll, ...marketData.tpexAll];
      for (const item of allMarketItems) {
        if (!/^00\d{2,4}[A-Z]?$/i.test(item.symbol)) continue;
        const sym = item.symbol.toUpperCase();
        const existing = recordsMap.get(sym);
        if (!existing) {
          recordsMap.set(sym, {
            symbol: sym,
            name: item.name || sym,
            price: item.price,
            nav: item.price,
            discount_pct: 0,
            prev_nav: Number((item.price - item.change).toFixed(2)) || item.price,
            shares_net: 0,
            aum_units: 0,
            date: item.date || new Date().toISOString().slice(0, 10),
            time: "13:30:00",
            status: "平價",
            change: item.change,
            change_pct: item.change_pct,
            volume: item.volume,
            volume_lots: item.volume_lots,
          });
        } else {
          // 若已有淨值紀錄，無縫同步證交所真實撮合現價與漲跌幅
          if (item.price > 0) {
            existing.price = item.price;
          }
          if (item.change !== undefined) {
            existing.change = item.change;
          }
          if (item.change_pct !== undefined) {
            existing.change_pct = item.change_pct;
          }
          if (item.volume_lots !== undefined) {
            existing.volume_lots = item.volume_lots;
          }
          if (item.name && (!existing.name || existing.name === sym)) {
            existing.name = item.name;
          }
          if (existing.nav > 0 && existing.price > 0) {
            existing.discount_pct = Number((((existing.price - existing.nav) / existing.nav) * 100).toFixed(2));
            existing.status = existing.discount_pct > 0.05 ? "溢價" : existing.discount_pct < -0.05 ? "折價" : "平價";
          }
        }
      }
    }
  } catch {
    // ignore
  }

  return Array.from(recordsMap.values());
}

const RESONANCE_ETF_SPECS = [
  { code: "0050", label: "元大台灣50", group: "市值型" },
  { code: "006208", label: "富邦台50", group: "市值型" },
  { code: "0056", label: "元大高股息", group: "高股息" },
  { code: "00878", label: "國泰永續高股息", group: "高股息" },
  { code: "00919", label: "群益台灣精選高息", group: "高股息" },
  { code: "00929", label: "復華台灣科技優息", group: "高股息" },
  { code: "00940", label: "元大台灣價值高息", group: "高股息" },
  { code: "00713", label: "元大台灣高息低波", group: "高股息" },
  { code: "00981A", label: "主動統一台股增長", group: "主動式" },
  { code: "00982A", label: "主動群益台灣強棒", group: "主動式" },
] as const;

let resonanceCache: { ts: number; data: Record<string, unknown> } | null = null;
const RESONANCE_TTL_MS = 10 * 60 * 1000;

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const symbolParam = (searchParams.get("symbol") || "").trim().toUpperCase();
  const modeParam = (searchParams.get("mode") || "").trim().toLowerCase();

  const now = Date.now();
  if (!cachedRecords || now - cachedRecords.ts > CACHE_TTL_MS || cachedRecords.list.length === 0) {
    try {
      const list = await fetchAllEtfNav();
      if (list.length > 0) {
        cachedRecords = { ts: now, list };
      }
    } catch {
      // keep previous cache if any
    }
  }

  const list = cachedRecords?.list || [];

  if (modeParam === "resonance") {
    if (resonanceCache && now - resonanceCache.ts < RESONANCE_TTL_MS) {
      return NextResponse.json(resonanceCache.data);
    }

    const [detailsList, marketData] = await Promise.all([
      Promise.all(RESONANCE_ETF_SPECS.map((spec) => fetchMoneyDjDetail(spec.code).catch(() => null))),
      getCachedTwMarketData().catch(() => null),
    ]);

    const priceLookup = new Map<string, { price: number; change: number; change_pct: number; volume_lots: number; name: string }>();
    for (const m of [...(marketData?.twseAll || []), ...(marketData?.tpexAll || [])]) {
      priceLookup.set(m.symbol.toUpperCase(), {
        price: m.price,
        change: m.change,
        change_pct: m.change_pct,
        volume_lots: m.volume_lots || 0,
        name: m.name,
      });
    }

    const stockMap = new Map<
      string,
      {
        symbol: string;
        name: string;
        price: number;
        change: number;
        change_pct: number;
        volume_lots: number;
        etf_count: number;
        total_value_billion: number;
        total_shares_lots: number;
        total_weight_sum: number;
        max_weight: number;
        add_count: number;
        reduce_count: number;
        new_count: number;
        net_shares_change: number;
        groups: Set<string>;
        held_by: {
          etf_code: string;
          etf_name: string;
          group: string;
          weight: number;
          shares_lots: number;
          shares_change: number;
          weight_change: number;
          status: "ADD" | "REDUCE" | "HOLD" | "NEW";
          value_billion: number;
          snapshot_date?: string;
          baseline_date?: string;
        }[];
      }
    >();

    const etfSummaries = RESONANCE_ETF_SPECS.map((spec, idx) => {
      const detail = detailsList[idx];
      const baseItem = ETF_CATALOG[spec.code];
      const aumBillion =
        detail?.profile?.aum_billion && detail.profile.aum_billion > 0
          ? detail.profile.aum_billion
          : baseItem?.holdings?.length
          ? 0
          : 0;
      const effectiveAum = aumBillion > 0 ? aumBillion : 1000;
      const holdings = detail?.holdings || [];

      for (const h of holdings) {
        const sym = h.symbol.trim().toUpperCase();
        if (!/^\d{4,6}[A-Z]?$/.test(sym)) continue;
        const q = priceLookup.get(sym);
        const stockName = TW_FULL_NAME_MAP[sym] || q?.name || h.name || sym;
        const valBillion =
          h.market_value_billion != null && h.market_value_billion > 0
            ? h.market_value_billion
            : Number(((effectiveAum * h.weight) / 100).toFixed(2));
        const status = h.status || "HOLD";
        const sDiff = h.shares_change ?? 0;
        const wDiff = h.weight_change ?? 0;

        let entry = stockMap.get(sym);
        if (!entry) {
          entry = {
            symbol: sym,
            name: stockName,
            price: q?.price || 0,
            change: q?.change || 0,
            change_pct: q?.change_pct || 0,
            volume_lots: q?.volume_lots || 0,
            etf_count: 0,
            total_value_billion: 0,
            total_shares_lots: 0,
            total_weight_sum: 0,
            max_weight: 0,
            add_count: 0,
            reduce_count: 0,
            new_count: 0,
            net_shares_change: 0,
            groups: new Set<string>(),
            held_by: [],
          };
          stockMap.set(sym, entry);
        }

        if (entry.held_by.some((x) => x.etf_code === spec.code)) continue;
        entry.etf_count += 1;
        entry.total_value_billion = Number((entry.total_value_billion + valBillion).toFixed(2));
        entry.total_shares_lots += h.shares_lots || 0;
        entry.total_weight_sum = Number((entry.total_weight_sum + h.weight).toFixed(2));
        entry.max_weight = Math.max(entry.max_weight, h.weight);
        if (status === "ADD") entry.add_count += 1;
        else if (status === "REDUCE") entry.reduce_count += 1;
        else if (status === "NEW") entry.new_count += 1;
        entry.net_shares_change += sDiff;
        entry.groups.add(spec.group);
        entry.held_by.push({
          etf_code: spec.code,
          etf_name: detail?.profile?.name || spec.label,
          group: spec.group,
          weight: h.weight,
          shares_lots: h.shares_lots || 0,
          shares_change: sDiff,
          weight_change: wDiff,
          status,
          value_billion: valBillion,
          snapshot_date: detail?.snapshot_date,
          baseline_date: detail?.baseline_date,
        });
      }

      return {
        code: spec.code,
        name: detail?.profile?.name || spec.label,
        group: spec.group,
        aum_billion: aumBillion,
        holdings_count: holdings.length,
        snapshot_date: detail?.snapshot_date || getTaipeiDateStr(),
        baseline_date: detail?.baseline_date || detail?.snapshot_date || getTaipeiDateStr(),
      };
    });

    const resonanceHoldings = Array.from(stockMap.values())
      .map((item) => ({
        symbol: item.symbol,
        name: item.name,
        price: item.price,
        change: item.change,
        change_pct: item.change_pct,
        volume_lots: item.volume_lots,
        etf_count: item.etf_count,
        total_value_billion: item.total_value_billion,
        total_shares_lots: item.total_shares_lots,
        avg_weight: Number((item.total_weight_sum / Math.max(1, item.etf_count)).toFixed(2)),
        max_weight: Number(item.max_weight.toFixed(2)),
        add_count: item.add_count,
        reduce_count: item.reduce_count,
        new_count: item.new_count,
        net_shares_change: item.net_shares_change,
        groups: Array.from(item.groups),
        held_by: item.held_by.sort((a, b) => b.weight - a.weight),
      }))
      .sort((a, b) => {
        if (b.etf_count !== a.etf_count) return b.etf_count - a.etf_count;
        return b.total_value_billion - a.total_value_billion;
      });

    const payload = {
      updated_at: new Date().toISOString(),
      etfs: etfSummaries,
      holdings: resonanceHoldings,
    };
    resonanceCache = { ts: now, data: payload };
    return NextResponse.json(payload);
  }

  if (symbolParam) {
    const clean = symbolParam.replace(/\.(TW|TWO)$/i, "");
    const found = list.find((r) => r.symbol.toUpperCase() === clean);

    const [detail, marketData] = await Promise.all([
      fetchMoneyDjDetail(clean).catch(() => null),
      getCachedTwMarketData().catch(() => null),
    ]);

    const priceLookup = new Map<string, { price: number; change: number; change_pct: number; name: string }>();
    for (const m of [...(marketData?.twseAll || []), ...(marketData?.tpexAll || [])]) {
      priceLookup.set(m.symbol.toUpperCase(), {
        price: m.price,
        change: m.change,
        change_pct: m.change_pct,
        name: m.name,
      });
    }

    const enrichedHoldings: EtfHoldingLive[] = (detail?.holdings || []).map((h) => {
      const q = priceLookup.get(h.symbol.toUpperCase());
      return {
        ...h,
        name: h.name || q?.name || h.symbol,
        price: q?.price,
        change: q?.change,
        change_pct: q?.change_pct,
      };
    });

    const mQuote = priceLookup.get(clean);
    const baseRecord: EtfNavRecord = found || {
      symbol: clean,
      name: detail?.profile.name || mQuote?.name || ETF_CATALOG[clean]?.name || clean,
      price: mQuote?.price || 0,
      nav: mQuote?.price || 0,
      discount_pct: 0,
      prev_nav: mQuote ? Number((mQuote.price - mQuote.change).toFixed(2)) : 0,
      shares_net: 0,
      aum_units: detail?.profile.aum_billion ? Math.round((detail.profile.aum_billion * 1e8) / (mQuote?.price || 20)) : 0,
      date: new Date().toISOString().slice(0, 10),
      time: "13:30:00",
      status: "平價",
    };

    return NextResponse.json(
      {
        ...baseRecord,
        name: baseRecord.name !== clean ? baseRecord.name : detail?.profile.name || mQuote?.name || clean,
        snapshot_date: detail?.snapshot_date || getTaipeiDateStr(),
        baseline_date: detail?.baseline_date || detail?.snapshot_date || getTaipeiDateStr(),
        profile: detail?.profile,
        holdings: enrichedHoldings,
        sector_weights: detail?.sector_weights || [],
        dividends: detail?.dividends || [],
      },
      {
        headers: {
          "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
        },
      }
    );
  }

  return NextResponse.json(list, {
    headers: {
      "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
    },
  });
}
