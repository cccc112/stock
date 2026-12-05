import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const MOBILE_ROOT = path.resolve(import.meta.dirname, "..");

function readMobile(relPath) {
  return fs.readFileSync(path.join(MOBILE_ROOT, relPath), "utf8");
}

function collectSourceFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".expo" || entry.name === "dist") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectSourceFiles(full, out);
    } else if (/\.(ts|tsx|json|mjs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function testAppTransportSecurity() {
  const cfg = JSON.parse(readMobile("app.json"));
  assert.equal(cfg.expo?.android?.usesCleartextTraffic, false, "Android must disable cleartext HTTP traffic");
  assert.equal(
    cfg.expo?.ios?.infoPlist?.NSAppTransportSecurity?.NSAllowsArbitraryLoads,
    false,
    "iOS ATS must disable arbitrary loads"
  );
}

function testNoLeakedSecretsOrExternalBillingSteering() {
  const files = collectSourceFiles(MOBILE_ROOT);
  const forbiddenSecretPatterns = [
    /ADMIN_API_KEY\s*=/,
    /GEMINI_API_KEY\s*=/,
    /LINE_CHANNEL_SECRET\s*=/,
    /REVENUECAT_WEBHOOK_AUTH\s*=/,
    /sk_live_[0-9a-zA-Z]+/,
    /whsec_[0-9a-zA-Z]+/,
  ];

  const appCodeFiles = files.filter((f) => {
    const rel = path.relative(MOBILE_ROOT, f).replace(/\\/g, "/");
    return rel.startsWith("app/") || rel.startsWith("src/");
  });

  for (const file of files) {
    if (file.endsWith("verify-security.mjs")) continue;
    const content = fs.readFileSync(file, "utf8");
    for (const pat of forbiddenSecretPatterns) {
      assert.ok(!pat.test(content), `Forbidden secret pattern ${pat} found in ${file}`);
    }
  }

  const forbiddenSteering = [
    /portaly/i,
    /ecpay/i,
    /newebpay/i,
    /MANUAL_BANK/i,
    /銀行轉帳/,
    /街口/,
    /去官網買/,
  ];
  for (const file of appCodeFiles) {
    const content = fs.readFileSync(file, "utf8");
    for (const pat of forbiddenSteering) {
      assert.ok(!pat.test(content), `Apple 3.1.1 external payment steering (${pat}) found in ${file}`);
    }
  }
}

function testSecureStorageAndHttpsGuard() {
  const secSrc = readMobile("src/lib/security.ts");
  assert.ok(secSrc.includes("expo-secure-store"), "Credentials must be stored in expo-secure-store");
  assert.ok(secSrc.includes("Crypto.getRandomBytes"), "Guest key must use Crypto.getRandomBytes");
  assert.ok(!secSrc.includes("Math.random"), "Never use Math.random for security identifiers");
  assert.ok(!secSrc.includes("AsyncStorage"), "Never store auth tokens in unencrypted AsyncStorage");
  assert.ok(secSrc.includes('startsWith("https://")'), "Must enforce HTTPS URL validation");

  const apiSrc = readMobile("src/lib/api.ts");
  assert.ok(apiSrc.includes("assertSafeApiUrl"), "Mobile API client must call assertSafeApiUrl");

  const iapSrc = readMobile("src/lib/iap.ts");
  assert.ok(iapSrc.includes("syncIapMembership"), "IAP must verify authoritative membership on backend server");
}

function testStoreComplianceUi() {
  const vipSrc = readMobile("app/(tabs)/vip.tsx");
  const legalSrc = readMobile("app/legal.tsx");
  const disclaimerSrc = readMobile("src/components/DisclaimerBanner.tsx");

  assert.ok(vipSrc.includes("恢復購買"), "VIP screen must include Restore Purchases");
  assert.ok(vipSrc.includes("自動續訂"), "VIP screen must disclose auto-renewing terms");
  assert.ok(vipSrc.includes("刪除"), "VIP screen must expose account/device data deletion action");
  assert.ok(legalSrc.includes("隱私權政策"), "Legal screen must include Privacy Policy");
  assert.ok(disclaimerSrc.includes("免責聲明"), "DisclaimerBanner must include investment disclaimer");
}

testAppTransportSecurity();
testNoLeakedSecretsOrExternalBillingSteering();
testSecureStorageAndHttpsGuard();
testStoreComplianceUi();

console.log("ALL_MOBILE_SECURITY_CHECKS_PASSED");
