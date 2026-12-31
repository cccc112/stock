import { NextRequest, NextResponse } from "next/server";
import { resolveChannelAccessToken } from "@/app/api/line/push/route";
import { getOwnLineLink } from "@/lib/line/accountLink";
import { authorizeLineDispatch } from "@/lib/line/security";
import {
  createHoldingsOnlyFlexCard,
  createHotAndHoldingsDailyFlex,
  type HotRankLineItem,
} from "@/lib/line/flexCards";
import {
  enrichHoldingsWithLivePrices,
  fetchHoldingsFromBackend,
  fetchHoldingsNews,
  mergeHoldingsSources,
  type IncomingHolding,
} from "@/lib/line/holdingsFeed";
import { getTwMarketPhase } from "@/lib/marketHours";
import { fetchStockNewsQuery } from "@/lib/stockNews";
import { getRealtimeMarketRankings } from "@/lib/twRankings";

export const dynamic = "force-dynamic";

interface NotifyOptions {
  /** 收件人的 LINE userId。有值＝只推給這個人，可以附上他本人的庫存；沒有值＝群發，只含公開行情 */
  recipient?: string;
  holdingsInput?: IncomingHolding[];
  authHeader?: string | null;
  mode?: "hot10_and_holdings" | "holdings_only";
}

function sendToLine(token: string, message: unknown, recipient?: string) {
  const endpoint = recipient ? "push" : "broadcast";
  return fetch(`https://api.line.me/v2/bot/message/${endpoint}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(recipient ? { to: recipient, messages: [message] } : { messages: [message] }),
  });
}

async function runAutoNotify(options: NotifyOptions) {
  const tokenRes = await resolveChannelAccessToken();
  if (!tokenRes.token) {
    return NextResponse.json(
      {
        success: false,
        error: tokenRes.diagnostic || "LINE Token 未配置，無法執行自動主動通報",
      },
      { status: 400 }
    );
  }

  const recipient = options.recipient;
  const mode = recipient && options.mode === "holdings_only" ? "holdings_only" : "hot10_and_holdings";

  // 1. 庫存只在推給本人時才讀取；群發一律不帶任何人的庫存
  const [rankings, backendHoldings] = await Promise.all([
    mode === "holdings_only"
      ? Promise.resolve({ twse: [], tpex: [], date: "" })
      : getRealtimeMarketRankings({ limit: 10, sortBy: "volume" }),
    recipient ? fetchHoldingsFromBackend(options.authHeader, 8000) : Promise.resolve([]),
  ]);

  const mergedRawHoldings = recipient
    ? mergeHoldingsSources(options.holdingsInput, backendHoldings)
    : [];
  const enrichedHoldings = await enrichHoldingsWithLivePrices(mergedRawHoldings);

  const phase = getTwMarketPhase();
  const dateStr = rankings.date || phase.clock.dateStr;
  const timeLabel = phase.clock.formattedTime.slice(0, 5);

  // 專屬「只傳庫存消息」模式
  if (mode === "holdings_only") {
    const holdingNews = await fetchHoldingsNews(enrichedHoldings, 4);
    const flexMsg = createHoldingsOnlyFlexCard({
      date: dateStr,
      timeLabel,
      holdings: enrichedHoldings,
      holdingNews,
    });

    const lineRes = await sendToLine(tokenRes.token, flexMsg, recipient);

    if (!lineRes.ok) {
      const errData = await lineRes.json().catch(() => ({}));
      return NextResponse.json(
        {
          success: false,
          error: errData.message || `LINE 發送失敗 (${lineRes.status})`,
        },
        { status: lineRes.status }
      );
    }

    const first = enrichedHoldings[0];
    return NextResponse.json({
      success: true,
      mode: "holdings_only",
      notifiedAt: new Date().toISOString(),
      date: dateStr,
      target: first
        ? {
            symbol: first.symbol,
            name: first.name,
            price: first.price,
            changePct: first.changePct,
            volumeLots: 0,
          }
        : null,
      holdings: enrichedHoldings,
      holdingNewsCount: holdingNews.length,
      triggerName: `庫存持股即時消息 (${enrichedHoldings.length}檔)`,
    });
  }

  const combinedHot = [...(rankings.twse || []), ...(rankings.tpex || [])]
    .filter((s) => s.price > 0)
    .sort(
      (a, b) =>
        (b.volume_lots || 0) - (a.volume_lots || 0) ||
        (b.turnover_b || 0) - (a.turnover_b || 0)
    );

  // 去重取完整前 10 檔
  const seenHot = new Set<string>();
  const hotTop10: HotRankLineItem[] = [];
  for (const s of combinedHot) {
    if (seenHot.has(s.symbol)) continue;
    seenHot.add(s.symbol);
    hotTop10.push({
      rank: hotTop10.length + 1,
      symbol: s.symbol,
      name: s.name,
      price: s.price,
      changePct: s.change_pct,
      volumeLots: s.volume_lots,
    });
    if (hotTop10.length >= 10) break;
  }

  if (hotTop10.length === 0 && enrichedHoldings.length === 0) {
    return NextResponse.json(
      { success: false, error: "目前無法取得當日熱門 10 檔與庫存行情資訊" },
      { status: 500 }
    );
  }

  // 2. 平行抓取「當天熱門 10 檔」與「使用者庫存持股」最新財經快訊
  const hotQuery = hotTop10
    .slice(0, 3)
    .map((s) => `${s.name} ${s.symbol}`)
    .join(" OR ");

  const [hotNews, holdingNews] = await Promise.all([
    hotQuery ? fetchStockNewsQuery(hotQuery, 3) : Promise.resolve([]),
    fetchHoldingsNews(enrichedHoldings, 4),
  ]);

  const flexMsg = createHotAndHoldingsDailyFlex({
    date: dateStr,
    timeLabel,
    marketStatusLabel: phase.label,
    hotTop10,
    hotNews,
    holdings: enrichedHoldings,
    holdingNews,
  });

  const lineRes = await sendToLine(tokenRes.token, flexMsg, recipient);

  if (!lineRes.ok) {
    const errData = await lineRes.json().catch(() => ({}));
    return NextResponse.json(
      {
        success: false,
        error: errData.message || `LINE 發送失敗 (${lineRes.status})`,
      },
      { status: lineRes.status }
    );
  }

  const top1 = hotTop10[0];
  const firstHolding = enrichedHoldings[0];
  const triggerName = recipient
    ? `當日熱門10檔 + 庫存(${enrichedHoldings.length}檔)消息`
    : "當日熱門10檔消息";

  return NextResponse.json({
    success: true,
    mode: "hot10_and_holdings",
    notifiedAt: new Date().toISOString(),
    date: dateStr,
    target: top1
      ? {
          symbol: top1.symbol,
          name: top1.name,
          price: top1.price,
          changePct: top1.changePct,
          volumeLots: top1.volumeLots,
        }
      : firstHolding
      ? {
          symbol: firstHolding.symbol,
          name: firstHolding.name,
          price: firstHolding.price,
          changePct: firstHolding.changePct,
          volumeLots: 0,
        }
      : null,
    hotTop10,
    holdings: enrichedHoldings,
    hotNewsCount: hotNews.length,
    holdingNewsCount: holdingNews.length,
    triggerName,
  });
}

export async function GET(req: NextRequest) {
  const auth = await authorizeLineDispatch(req, { allowGoogleUser: false });
  if (!auth.ok) {
    return NextResponse.json(
      { success: false, error: auth.error },
      { status: auth.status }
    );
  }
  // 系統排程沒有登入者：只群發公開的熱門行情
  return runAutoNotify({});
}

export async function POST(req: NextRequest) {
  const auth = await authorizeLineDispatch(req, { allowGoogleUser: true });
  if (!auth.ok) {
    return NextResponse.json(
      { success: false, error: auth.error },
      { status: auth.status }
    );
  }
  if (auth.actor === "server") {
    return runAutoNotify({});
  }

  const authHeader = req.headers.get("authorization");
  const link = await getOwnLineLink(authHeader);
  if (link.status === "unavailable") {
    return NextResponse.json(
      { success: false, code: "LINK_UNAVAILABLE", error: "目前無法確認您的 LINE 綁定狀態，請稍後再試" },
      { status: 503 }
    );
  }
  if (link.status === "not_linked") {
    return NextResponse.json(
      { success: false, code: "LINE_NOT_LINKED", error: "請先到「智慧警報」頁綁定您的 LINE，通知只會傳給您本人" },
      { status: 409 }
    );
  }

  const body = await req.json().catch(() => ({}));
  return runAutoNotify({
    recipient: link.lineUserId,
    holdingsInput: Array.isArray(body?.holdings) ? body.holdings : [],
    authHeader,
    mode: body?.mode === "holdings_only" ? "holdings_only" : "hot10_and_holdings",
  });
}
