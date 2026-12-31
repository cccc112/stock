import { getBackendApiBase, type IncomingHolding } from "@/lib/line/holdingsFeed";

/**
 * 網站帳號與 LINE 帳號的連結。連結資料存在後端；
 * 需要以 LINE 使用者身分查詢或綁定時，用 LINE_LINK_SECRET（網站與後端各設一份、內容相同）。
 */

async function callInternal<T>(path: string, body: unknown, timeoutMs: number): Promise<T | null> {
  const secret = (process.env.LINE_LINK_SECRET || "").trim();
  if (!secret) return null;
  try {
    const res = await fetch(`${getBackendApiBase()}/line/internal/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Line-Link-Secret": secret },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

export type LinkLookup =
  | { status: "linked"; lineUserId: string }
  | { status: "not_linked" }
  | { status: "unavailable" };

/** 查詢登入者自己連結的 LINE 帳號；查不到時不猜測，由呼叫端停止發送 */
export async function getOwnLineLink(authHeader: string | null, timeoutMs = 8000): Promise<LinkLookup> {
  const authorization = (authHeader || "").trim();
  if (!authorization) return { status: "unavailable" };
  try {
    const res = await fetch(`${getBackendApiBase()}/line/link`, {
      headers: { Accept: "application/json", Authorization: authorization },
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { status: "unavailable" };
    const data = await res.json();
    const lineUserId = typeof data?.line_user_id === "string" ? data.line_user_id.trim() : "";
    return data?.linked === true && lineUserId
      ? { status: "linked", lineUserId }
      : { status: "not_linked" };
  } catch {
    return { status: "unavailable" };
  }
}

export function redeemBindCode(code: string, lineUserId: string) {
  return callInternal<{ linked: boolean }>("bind", { code, line_user_id: lineUserId }, 8000);
}

export function fetchHoldingsByLineUser(lineUserId: string) {
  return callInternal<{ linked: boolean; holdings: IncomingHolding[] }>(
    "holdings",
    { line_user_id: lineUserId },
    12000
  );
}
