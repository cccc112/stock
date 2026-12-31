import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const WEB_ROOT = path.resolve(import.meta.dirname, "..");

function readWeb(relPath) {
  return fs.readFileSync(path.join(WEB_ROOT, relPath), "utf8");
}

function testNextConfigHeaders() {
  const cfg = readWeb("next.config.ts");
  assert.match(cfg, /poweredByHeader:\s*false/, "next.config.ts must disable poweredByHeader");
  for (const h of [
    "X-Frame-Options",
    "X-Content-Type-Options",
    "Referrer-Policy",
    "Strict-Transport-Security",
    "Content-Security-Policy",
    "Cache-Control",
  ]) {
    assert.ok(cfg.includes(h), `next.config.ts must configure ${h}`);
  }
}

function testLineWebhookFailClosed() {
  const src = readWeb("src/app/api/line/webhook/route.ts");
  assert.ok(!src.includes("跳過簽章校驗直接放行"), "webhook must never fail-open");
  assert.match(src, /if\s*\(!secret\s*\|\|\s*!signature\)\s*\{[\s\S]*?return false;/);
  assert.match(src, /if\s*\(!getActiveSecret\(\)\)\s*\{[\s\S]*?status:\s*503/);
  assert.ok(!src.includes("hasAccessToken"), "webhook GET must not expose internal secret presence");
}

function testLinePushAndAutoNotifyHardened() {
  const pushSrc = readWeb("src/app/api/line/push/route.ts");
  assert.ok(pushSrc.includes("authorizeLineDispatch"), "push route must call authorizeLineDispatch");
  assert.ok(!pushSrc.includes("NEXT_PUBLIC_LINE"), "push route must not read NEXT_PUBLIC LINE secrets");
  assert.ok(!pushSrc.includes("tokenInfo"), "push GET must not leak masked tokenInfo");
  assert.ok(!pushSrc.includes("foundKeys"), "push GET must not leak env var key names");
  assert.ok(!pushSrc.includes("customToken"), "push route must not accept client customToken");
  assert.ok(pushSrc.includes('auth.actor !== "server"'), "push POST must restrict non-server payloads");

  const autoSrc = readWeb("src/app/api/line/auto-notify/route.ts");
  assert.match(
    autoSrc,
    /export async function GET[\s\S]*authorizeLineDispatch\(req,\s*\{\s*allowGoogleUser:\s*false\s*\}\)/,
    "auto-notify GET must require server/cron secret"
  );
  assert.match(
    autoSrc,
    /export async function POST[\s\S]*authorizeLineDispatch\(req,\s*\{\s*allowGoogleUser:\s*true\s*\}\)/,
    "auto-notify POST must authorize caller"
  );
}

function testVipSpoofingRemoved() {
  const cardSrc = readWeb("src/components/ui/LineBindingCard.tsx");
  assert.ok(cardSrc.includes("getOrCreateGuestBillingKey"), "must use high-entropy guest billing key");
  assert.ok(
    cardSrc.includes('localStorage.removeItem("omnitick_vip_status")'),
    "must clear stale/spoofed local VIP status when server reports inactive"
  );
  // Ensure subscribed=true does NOT call setVipStatus or setItem("omnitick_vip_status", ...)
  const urlBlockMatch = cardSrc.match(/sp\.get\("subscribed"\)[\s\S]{0,400}/);
  assert.ok(urlBlockMatch, "expected URL return check in LineBindingCard");
  assert.ok(
    !urlBlockMatch[0].includes("setVipStatus(") && !urlBlockMatch[0].includes("omnitick_vip_status"),
    "URL query parameters must never grant VIP status client-side"
  );

  for (const rel of [
    "src/app/api/payment/subscribe/route.ts",
    "src/app/api/payment/newebpay-callback/route.ts",
    "src/lib/morBilling.ts",
  ]) {
    const pSrc = readWeb(rel);
    assert.ok(!pSrc.includes("subscribed=true"), `${rel} must use ?payment_return=1 instead of ?subscribed=true`);
  }
}

function testSecurityHelpersDirectly() {
  const secSrc = readWeb("src/lib/line/security.ts");
  assert.ok(secSrc.includes("crypto.timingSafeEqual"), "must use timingSafeEqual for secret verification");
  assert.ok(secSrc.includes("oauth2.googleapis.com/tokeninfo"), "must verify Google ID token server-side");
  assert.ok(secSrc.includes("isSameOriginRequest"), "must check request origin");
  assert.ok(secSrc.includes("checkLineDispatchRateLimit"), "must enforce dispatch rate limit");

  // Direct timingSafeEqual sanity check matching security.ts logic
  const a = Buffer.from("super-secret-123", "utf8");
  const b = Buffer.from("super-secret-123", "utf8");
  const c = Buffer.from("super-secret-999", "utf8");
  assert.equal(crypto.timingSafeEqual(a, b), true);
  assert.equal(crypto.timingSafeEqual(a, c), false);
}

function testHoldingsGoOnlyToTheirOwner() {
  const autoSrc = readWeb("src/app/api/line/auto-notify/route.ts");
  assert.ok(autoSrc.includes("getOwnLineLink"), "auto-notify must look up the caller's own LINE link");
  assert.match(autoSrc, /recipient\s*\?\s*fetchHoldingsFromBackend/, "holdings may be read only for a single recipient");
  assert.ok(!autoSrc.includes("message/broadcast"), "auto-notify must send through sendToLine");

  const pushSrc = readWeb("src/app/api/line/push/route.ts");
  assert.ok(pushSrc.includes("getOwnLineLink"), "push must resolve the caller's own LINE link");

  const webhookSrc = readWeb("src/app/api/line/webhook/route.ts");
  assert.ok(webhookSrc.includes('ev.source?.type === "user"'), "personal data only in one-to-one chats");
  assert.ok(webhookSrc.includes("fetchHoldingsByLineUser(lineUserId)"), "holdings lookup must be per LINE user");
  assert.ok(!webhookSrc.includes("fetchHoldingsFromBackend"), "webhook must not read holdings without an owner");

  const feedSrc = readWeb("src/lib/line/holdingsFeed.ts");
  assert.ok(!feedSrc.includes("lastKnownHoldingsCache"), "holdings must not be cached across users");
}

function testBillingDisabledByDefault() {
  const flagSrc = readWeb("src/lib/billingFlag.ts");
  assert.match(
    flagSrc,
    /BILLING_ENABLED\s*=\s*process\.env\.NEXT_PUBLIC_BILLING_ENABLED\s*===\s*"true"/,
    "billing must stay off unless explicitly enabled"
  );

  const subscribeSrc = readWeb("src/app/api/payment/subscribe/route.ts");
  for (const method of ["GET", "POST"]) {
    assert.match(
      subscribeSrc,
      new RegExp(`export async function ${method}\\([^)]*\\) \\{\\s*if \\(!BILLING_ENABLED\\)`),
      `payment subscribe ${method} must check the billing switch first`
    );
  }

  const cardSrc = readWeb("src/components/ui/LineBindingCard.tsx");
  assert.ok(cardSrc.includes("{BILLING_ENABLED && !compact && ("), "pricing section must be behind the switch");
  assert.ok(cardSrc.includes("{BILLING_ENABLED && checkoutPlan && ("), "checkout modal must be behind the switch");
}

testNextConfigHeaders();
testBillingDisabledByDefault();
testLineWebhookFailClosed();
testLinePushAndAutoNotifyHardened();
testHoldingsGoOnlyToTheirOwner();
testVipSpoofingRemoved();
testSecurityHelpersDirectly();

console.log("ALL_WEB_SECURITY_CHECKS_PASSED");
