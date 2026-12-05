import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";

const TOKEN_STORE_KEY = "omnitick_google_id_token";
const USER_STORE_KEY = "omnitick_user_profile";
const GUEST_BILLING_KEY = "omnitick_guest_billing_key";

export interface MobileUserProfile {
  sub: string;
  email: string;
  name?: string;
  picture?: string;
}

/**
 * 強制檢查 API 連線網址安全性：
 * 正式建置環境一律只允許 HTTPS；僅本機開發模式 (__DEV__) 允許 localhost HTTP。
 */
export function assertSafeApiUrl(rawUrl: string): string {
  const cleaned = (rawUrl || "").trim().replace(/\/+$/, "");
  if (!cleaned) {
    throw new Error("未設定安全的後端 API 網址");
  }
  if (cleaned.startsWith("https://")) {
    return cleaned;
  }
  const isDevLocal =
    typeof __DEV__ !== "undefined" &&
    __DEV__ &&
    (cleaned.startsWith("http://localhost") || cleaned.startsWith("http://127.0.0.1"));
  if (isDevLocal) {
    return cleaned;
  }
  throw new Error("資安政策禁止使用未加密的 HTTP 連線，請改用 HTTPS API 端點");
}

export async function getAuthToken(): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(TOKEN_STORE_KEY);
  } catch {
    return null;
  }
}

export async function setAuthToken(token: string): Promise<void> {
  const clean = (token || "").trim();
  if (!clean) return;
  await SecureStore.setItemAsync(TOKEN_STORE_KEY, clean, {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  });
}

export async function clearAuthToken(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(TOKEN_STORE_KEY);
  } catch {}
}

export async function getUserProfile(): Promise<MobileUserProfile | null> {
  try {
    const raw = await SecureStore.getItemAsync(USER_STORE_KEY);
    return raw ? (JSON.parse(raw) as MobileUserProfile) : null;
  } catch {
    return null;
  }
}

export async function setUserProfile(profile: MobileUserProfile): Promise<void> {
  await SecureStore.setItemAsync(USER_STORE_KEY, JSON.stringify(profile), {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  });
}

export async function clearUserProfile(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(USER_STORE_KEY);
  } catch {}
}

/**
 * 以系統 CSPRNG 產生高熵訪客識別碼（guest_<24 hex>），安全保存於 Keychain / Keystore。
 */
export async function getOrCreateGuestBillingKey(): Promise<string> {
  try {
    const existing = (await SecureStore.getItemAsync(GUEST_BILLING_KEY)) || "";
    if (/^guest_[0-9a-f]{24,64}$/.test(existing)) {
      return existing;
    }
  } catch {}

  const bytes = Crypto.getRandomBytes(12);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const created = `guest_${hex}`;
  try {
    await SecureStore.setItemAsync(GUEST_BILLING_KEY, created, {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    });
  } catch {}
  return created;
}

/**
 * 決定會員與 IAP 綁定的權威識別碼（已登入為 google:{sub}，否則為高熵 guest key）。
 */
export async function resolveBillingAppUserId(): Promise<string> {
  const profile = await getUserProfile();
  if (profile?.sub) {
    return `google:${profile.sub}`;
  }
  return getOrCreateGuestBillingKey();
}

/**
 * 登出並清除裝置上所有安全憑證（符合 Apple / Google 帳號資料刪除規範）。
 */
export async function clearAllSensitiveData(): Promise<void> {
  await Promise.allSettled([
    SecureStore.deleteItemAsync(TOKEN_STORE_KEY),
    SecureStore.deleteItemAsync(USER_STORE_KEY),
    SecureStore.deleteItemAsync(GUEST_BILLING_KEY),
  ]);
}
