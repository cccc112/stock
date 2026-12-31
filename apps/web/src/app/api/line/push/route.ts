import { NextRequest, NextResponse } from "next/server";
import {
  createRadarAlertFlexCard,
  RadarSignalData,
} from "@/lib/line/flexCards";
import { getOwnLineLink } from "@/lib/line/accountLink";
import { authorizeLineDispatch } from "@/lib/line/security";

export const dynamic = "force-dynamic";

/**
 * 清理 Token 去除前後引號與 Bearer 前綴
 */
function cleanToken(t?: string | null): string {
  if (!t || typeof t !== "string") return "";
  let res = t.trim();
  res = res.replace(/^["']|["']$/g, "").trim();
  res = res.replace(/^Bearer\s+/i, "").trim();
  return res;
}

export interface LineTokenResult {
  token: string;
  source: string;
  diagnostic?: string;
}

/**
 * 僅從伺服器端環境變數讀取 LINE Channel Access Token（絕不讀取 NEXT_PUBLIC_* 或前端傳入值）
 */
export function getChannelAccessToken(): LineTokenResult {
  const standardKeys = [
    "LINE_CHANNEL_ACCESS_TOKEN",
    "LINE_ACCESS_TOKEN",
    "CHANNEL_ACCESS_TOKEN",
    "LINE_BOT_CHANNEL_ACCESS_TOKEN",
    "LINE_CHANNEL_TOKEN",
    "LINE_TOKEN",
    "LINE_MESSAGING_TOKEN",
    "MESSAGING_API_TOKEN",
  ];

  for (const k of standardKeys) {
    const val = cleanToken(process.env[k]);
    if (val && val.length >= 80) {
      return { token: val, source: `env:${k}` };
    }
  }

  // 僅針對名稱包含 LINE / CHANNEL 且同時含 TOKEN / ACCESS 的伺服器環境變數做大小寫與舊別名相容
  for (const [key, rawVal] of Object.entries(process.env)) {
    const upperKey = key.toUpperCase();
    if (!upperKey.includes("LINE") && !upperKey.includes("CHANNEL")) continue;
    if (!upperKey.includes("TOKEN") && !upperKey.includes("ACCESS")) continue;
    const val = cleanToken(rawVal);
    if (val && val.length >= 80) {
      return { token: val, source: "env_compat" };
    }
  }

  return { token: "", source: "none" };
}

// 記憶體快取自動換發的 Token (有效期限 30 天)
let autoTokenCache: { token: string; expiresAt: number } | null = null;

/**
 * 使用 LINE 官方 OAuth client_credentials 端點，以 Channel ID + Channel Secret 自動換發 Access Token
 */
export async function fetchTokenFromOAuth(
  channelId: string,
  channelSecret: string
): Promise<{ token?: string; error?: string }> {
  const now = Date.now();
  if (autoTokenCache && autoTokenCache.expiresAt > now + 60000) {
    return { token: autoTokenCache.token };
  }

  try {
    const params = new URLSearchParams();
    params.append("grant_type", "client_credentials");
    params.append("client_id", channelId.trim());
    params.append("client_secret", channelSecret.trim());

    const res = await fetch("https://api.line.me/v2/oauth/accessToken", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString(),
    });

    const data = await res.json();
    if (res.ok && data.access_token) {
      const expiresInSec = Number(data.expires_in) || 2592000;
      autoTokenCache = {
        token: data.access_token,
        expiresAt: now + (expiresInSec - 300) * 1000,
      };
      return { token: data.access_token };
    }

    return {
      error:
        data.error_description ||
        data.message ||
        data.error ||
        "LINE OAuth 驗證失敗，請檢查伺服器環境變數配置",
    };
  } catch (err: any) {
    return { error: `連線至 LINE 換發伺服器失敗: ${err.message}` };
  }
}

/**
 * 從伺服器端環境變數讀取 Channel ID 與 Channel Secret（僅限包含 LINE / CHANNEL 的鍵名，絕不掃描無關環境變數）
 */
export function findChannelCredentials(): { channelId?: string; channelSecret?: string } {
  const idCandidates = [
    process.env.LINE_CHANNEL_ID,
    process.env.CHANNEL_ID,
    process.env.LINE_CLIENT_ID,
    process.env.CLIENT_ID,
    process.env.LINE_ID,
  ];
  let channelId = idCandidates
    .map((c) => cleanToken(c))
    .find((c) => c.length >= 8 && /^\d+$/.test(c));

  const secretCandidates = [
    process.env.LINE_CHANNEL_SECRET,
    process.env.CHANNEL_SECRET,
    process.env.LINE_CLIENT_SECRET,
    process.env.CLIENT_SECRET,
    process.env.LINE_SECRET,
  ];
  let channelSecret = secretCandidates
    .map((c) => cleanToken(c))
    .find((c) => c.length >= 25);

  if (!channelId || !channelSecret) {
    for (const [k, rawVal] of Object.entries(process.env)) {
      if (typeof rawVal !== "string") continue;
      const upper = k.toUpperCase();
      if (!upper.includes("LINE") && !upper.includes("CHANNEL")) continue;
      const clean = cleanToken(rawVal);
      if (!clean) continue;

      if (!channelId) {
        if (/^\d{8,14}$/.test(clean)) {
          channelId = clean;
        } else {
          const idMatch = clean.match(/(?:^|[^\d])(20\d{8})(?:[^\d]|$)/);
          if (idMatch) channelId = idMatch[1];
        }
      }

      if (!channelSecret) {
        if (/^[a-fA-F0-9]{32}$/.test(clean)) {
          channelSecret = clean;
        } else {
          const secretMatch = clean.match(/(?:^|[^a-fA-F0-9])([a-fA-F0-9]{32})(?:[^a-fA-F0-9]|$)/);
          if (secretMatch) channelSecret = secretMatch[1];
        }
      }

      if (channelId && channelSecret) break;
    }
  }

  return { channelId, channelSecret };
}

/**
 * 完整解析 Token（僅限伺服器環境變數）：
 * 1. 直接讀取 Access Token (>= 80 碼)
 * 2. 若無，則以伺服器環境變數 LINE_CHANNEL_ID + LINE_CHANNEL_SECRET 自動換發
 */
export async function resolveChannelAccessToken(): Promise<LineTokenResult> {
  const direct = getChannelAccessToken();
  if (direct.token) return direct;

  const envCreds = findChannelCredentials();
  const activeId = envCreds.channelId;
  const activeSecret = envCreds.channelSecret;

  if (activeId && activeSecret) {
    const oauthRes = await fetchTokenFromOAuth(activeId, activeSecret);
    if (oauthRes.token) {
      return {
        token: oauthRes.token,
        source: "env_oauth",
      };
    }
    return {
      token: "",
      source: "oauth_failed",
      diagnostic: `LINE OAuth 換發 Token 失敗: ${oauthRes.error}`,
    };
  }

  return direct;
}

/**
 * 查詢 LINE Bot 公開基本資訊（GET）— 僅回傳是否可用與機器人顯示資訊，絕不洩漏環境變數或金鑰碎片
 */
export async function GET() {
  const tokenRes = await resolveChannelAccessToken();
  const token = tokenRes.token;

  if (!token) {
    return NextResponse.json({
      configured: false,
      valid: false,
      bot: null,
    });
  }

  try {
    const botInfoRes = await fetch("https://api.line.me/v2/bot/info", {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(4000),
    });
    const botInfoData = botInfoRes.ok ? await botInfoRes.json() : null;

    let addFriendUrl = "";
    if (botInfoData?.basicId) {
      const cleanBasic = botInfoData.basicId.startsWith("@")
        ? botInfoData.basicId
        : `@${botInfoData.basicId}`;
      addFriendUrl = `https://line.me/R/ti/p/${encodeURIComponent(cleanBasic)}`;
    } else if (botInfoData?.premiumId) {
      addFriendUrl = `https://line.me/R/ti/p/@${botInfoData.premiumId}`;
    }

    return NextResponse.json({
      configured: true,
      valid: Boolean(botInfoData),
      service: "OmniTick LINE Push & Broadcast Dispatcher",
      bot: botInfoData
        ? {
            displayName: botInfoData.displayName,
            basicId: botInfoData.basicId,
            pictureUrl: botInfoData.pictureUrl,
            addFriendUrl,
          }
        : null,
    });
  } catch {
    return NextResponse.json({
      configured: true,
      valid: false,
      bot: null,
    });
  }
}

/**
 * 主動發送 LINE 警報推播 (POST) — 需通過伺服器密鑰或同源已登入 Google 帳號＋限流驗證
 */
export async function POST(req: NextRequest) {
  try {
    const auth = await authorizeLineDispatch(req, { allowGoogleUser: true });
    if (!auth.ok) {
      return NextResponse.json(
        { success: false, error: auth.error },
        { status: auth.status }
      );
    }

    const body = await req.json().catch(() => ({}));
    const tokenRes = await resolveChannelAccessToken();
    const token = tokenRes.token;

    if (!token) {
      return NextResponse.json(
        {
          success: false,
          code: "TOKEN_NOT_FOUND",
          error: "伺服器尚未完成 LINE 金鑰設定，無法發送推播",
        },
        { status: 503 }
      );
    }

    const mode = auth.actor === "server" ? body.mode || "broadcast" : "push";

    // 一般使用者僅允許發送結構化股票雷達卡片，且只會送到自己綁定的 LINE，不能指定收件人或群發
    let ownLineUserId = "";
    if (auth.actor !== "server") {
      if (body.type !== "radar" || !body.data) {
        return NextResponse.json(
          {
            success: false,
            error: "一般使用者僅能透過系統雷達卡片推播，禁止自訂任意內容",
          },
          { status: 403 }
        );
      }
      const link = await getOwnLineLink(req.headers.get("authorization"));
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
      ownLineUserId = link.lineUserId;
    }

    const targetUserId = body.to || body.userId;
    let messages: any[] = [];

    if (body.type === "radar" && body.data) {
      const radarData: RadarSignalData = {
        symbol: String(body.data.symbol || "2330").slice(0, 20),
        name: String(body.data.name || "台積電").slice(0, 40),
        price: Number(body.data.price) || 0,
        change: Number(body.data.change) || 0,
        changePct: Number(body.data.changePct) || 0,
        volumeLots: Number(body.data.volumeLots) || 0,
        triggerName: String(body.data.triggerName || "即時雷達警示").slice(0, 60),
        triggerDesc: String(body.data.triggerDesc || "").slice(0, 180),
        category: body.data.category === "VOLUME" ? "VOLUME" : "BREAKOUT",
      };
      messages = [createRadarAlertFlexCard(radarData)];
    } else if (auth.actor === "server" && (body.type === "text" || body.text)) {
      messages = [
        {
          type: "text",
          text: String(body.text || "").trim().slice(0, 2000),
        },
      ];
    } else if (auth.actor === "server" && Array.isArray(body.messages) && body.messages.length > 0) {
      messages = body.messages;
    } else {
      return NextResponse.json(
        { success: false, error: "不支援的推播訊息格式" },
        { status: 400 }
      );
    }

    let endpoint = "https://api.line.me/v2/bot/message/broadcast";
    let payload: any = { messages };

    if (ownLineUserId) {
      endpoint = "https://api.line.me/v2/bot/message/push";
      payload = { to: ownLineUserId, messages };
    } else if (auth.actor === "server" && mode === "push") {
      if (!targetUserId || typeof targetUserId !== "string") {
        return NextResponse.json(
          { success: false, error: "push 模式必須提供 to (LINE userId)" },
          { status: 400 }
        );
      }
      endpoint = "https://api.line.me/v2/bot/message/push";
      payload = { to: targetUserId, messages };
    } else if (auth.actor === "server" && mode === "multicast") {
      if (!Array.isArray(targetUserId) || targetUserId.length === 0) {
        return NextResponse.json(
          { success: false, error: "multicast 模式必須提供 to (userId 字串陣列)" },
          { status: 400 }
        );
      }
      endpoint = "https://api.line.me/v2/bot/message/multicast";
      payload = { to: targetUserId, messages };
    }

    const lineRes = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });

    if (!lineRes.ok) {
      const errText = await lineRes.text();
      console.error("[LINE Push Failed]", lineRes.status, errText);
      return NextResponse.json(
        {
          success: false,
          status: lineRes.status,
          error: `LINE 推播伺服器回應錯誤 (${lineRes.status})`,
        },
        { status: 502 }
      );
    }

    return NextResponse.json({
      success: true,
      mode,
      messagesCount: messages.length,
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    console.error("LINE push dispatch error:", err);
    return NextResponse.json(
      { success: false, error: "伺服器執行錯誤" },
      { status: 500 }
    );
  }
}
