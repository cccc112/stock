import crypto from "node:crypto";
import type { NextRequest } from "next/server";

const ALLOWED_ORIGINS = new Set([
  "https://stock-green-ten.vercel.app",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "capacitor://localhost",
  "http://localhost",
]);

const GOOGLE_TOKEN_CACHE = new Map<
  string,
  { sub: string; email: string; expMs: number }
>();

const LINE_DISPATCH_RATE_STORE = new Map<
  string,
  { count: number; resetAt: number }
>();

export function resetLineSecurityStores(): void {
  GOOGLE_TOKEN_CACHE.clear();
  LINE_DISPATCH_RATE_STORE.clear();
}

export function verifyTimingSafeSecret(provided: string, expected: string): boolean {
  const a = (provided || "").trim();
  const b = (expected || "").trim();
  if (!a || !b) return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function isValidServerSecret(req: NextRequest): boolean {
  const secrets = [
    process.env.CRON_SECRET,
    process.env.LINE_DISPATCH_SECRET,
    process.env.ADMIN_API_KEY,
  ]
    .map((s) => (s || "").trim())
    .filter(Boolean);

  if (secrets.length === 0) return false;

  const authHeader = (req.headers.get("authorization") || "").trim();
  const bearer = authHeader.toLowerCase().startsWith("bearer ")
    ? authHeader.slice(7).trim()
    : "";
  const adminKey = (req.headers.get("x-admin-key") || "").trim();

  for (const secret of secrets) {
    if (bearer && verifyTimingSafeSecret(bearer, secret)) return true;
    if (adminKey && verifyTimingSafeSecret(adminKey, secret)) return true;
  }
  return false;
}

export function isSameOriginRequest(req: NextRequest): boolean {
  const originHeader = (req.headers.get("origin") || "").trim();
  const refererHeader = (req.headers.get("referer") || "").trim();

  const candidate = originHeader || refererHeader;
  if (!candidate) {
    // 瀏覽器同源 fetch 至少會附帶 origin 或 referer，或 Sec-Fetch-Site: same-origin
    const secFetchSite = (req.headers.get("sec-fetch-site") || "").trim().toLowerCase();
    return secFetchSite === "same-origin";
  }

  try {
    const parsedOrigin = new URL(candidate).origin;
    if (parsedOrigin === req.nextUrl.origin) return true;
    return ALLOWED_ORIGINS.has(parsedOrigin);
  } catch {
    return false;
  }
}

export async function verifyGoogleBearerToken(
  req: NextRequest
): Promise<{ sub: string; email: string } | null> {
  const authHeader = (req.headers.get("authorization") || "").trim();
  if (!authHeader.toLowerCase().startsWith("bearer ")) return null;
  const token = authHeader.slice(7).trim();
  if (!token || token.length < 20) return null;

  const expectedAud = (process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || "").trim();
  if (!expectedAud) return null;

  const now = Date.now();
  const cached = GOOGLE_TOKEN_CACHE.get(token);
  if (cached && cached.expMs > now) {
    return { sub: cached.sub, email: cached.email };
  }

  try {
    // 1. JWT ID Token (eyJ...)：透過 Google tokeninfo 端點驗證簽章與受眾
    if (token.startsWith("eyJ") && token.length >= 40) {
      const res = await fetch(
        `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(token)}`,
        { signal: AbortSignal.timeout(4000) }
      );
      if (!res.ok) return null;
      const data = await res.json();
      const sub = String(data?.sub || "").trim();
      const email = String(data?.email || "").trim().toLowerCase();
      const emailVerified = data?.email_verified === true || data?.email_verified === "true";
      if (!sub || !email || !emailVerified) return null;
      if (String(data?.aud || "").trim() !== expectedAud) return null;

      const tokenExpMs = Number(data?.exp || 0) * 1000;
      const cacheExp = Math.min(now + 5 * 60_000, tokenExpMs > now ? tokenExpMs : now + 5 * 60_000);
      GOOGLE_TOKEN_CACHE.set(token, { sub, email, expMs: cacheExp });
      return { sub, email };
    }

    // 2. Google OAuth2 Access Token (ya29...)：透過 Google tokeninfo 端點核實有效性、受眾與身分
    const tokenInfoRes = await fetch("https://oauth2.googleapis.com/tokeninfo", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ access_token: token }).toString(),
      signal: AbortSignal.timeout(4000),
    });
    if (!tokenInfoRes.ok) return null;
    const info = await tokenInfoRes.json();
    if (String(info?.aud || "").trim() !== expectedAud) return null;
    const sub = String(info?.sub || "").trim();
    const email = String(info?.email || "").trim().toLowerCase();
    const emailVerified = info?.email_verified === true || info?.email_verified === "true";
    if (!sub || !email || !emailVerified) return null;

    const remainingMs = Math.max(0, Number(info?.expires_in) || 0) * 1000;
    GOOGLE_TOKEN_CACHE.set(token, { sub, email, expMs: now + Math.min(5 * 60_000, remainingMs) });
    return { sub, email };
  } catch {
    return null;
  }
}

export function checkLineDispatchRateLimit(
  key: string,
  maxRequests = 6,
  windowMs = 600_000,
  nowMs = Date.now()
): { allowed: boolean; retryAfterSec: number } {
  const rec = LINE_DISPATCH_RATE_STORE.get(key);
  if (!rec || rec.resetAt <= nowMs) {
    LINE_DISPATCH_RATE_STORE.set(key, { count: 1, resetAt: nowMs + windowMs });
    return { allowed: true, retryAfterSec: 0 };
  }
  rec.count += 1;
  if (rec.count > maxRequests) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((rec.resetAt - nowMs) / 1000)),
    };
  }
  return { allowed: true, retryAfterSec: 0 };
}

export async function authorizeLineDispatch(
  req: NextRequest,
  opts: { allowGoogleUser: boolean }
): Promise<
  | { ok: true; actor: "server" | "user"; userEmail?: string }
  | { ok: false; status: number; error: string }
> {
  if (isValidServerSecret(req)) {
    return { ok: true, actor: "server" };
  }

  if (!opts.allowGoogleUser) {
    return {
      ok: false,
      status: 401,
      error: "未授權的系統排程請求（請於 Vercel 設定 CRON_SECRET）",
    };
  }

  if (!isSameOriginRequest(req)) {
    return { ok: false, status: 403, error: "拒絕跨站請求" };
  }

  const user = await verifyGoogleBearerToken(req);
  if (!user) {
    return {
      ok: false,
      status: 401,
      error: "基於資安防護，請先登入 Google 帳號後再發送 LINE 推播",
    };
  }

  const rate = checkLineDispatchRateLimit(`user:${user.sub}`);
  if (!rate.allowed) {
    return {
      ok: false,
      status: 429,
      error: `LINE 推播頻率過高，請等待 ${rate.retryAfterSec} 秒後再試`,
    };
  }

  return { ok: true, actor: "user", userEmail: user.email };
}
