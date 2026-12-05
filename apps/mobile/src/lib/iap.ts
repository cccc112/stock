import { Platform } from "react-native";
import Constants from "expo-constants";
import Purchases, { LOG_LEVEL, PurchasesPackage } from "react-native-purchases";
import { mobileApi, type MembershipStatus } from "@/lib/api";
import { resolveBillingAppUserId } from "@/lib/security";

export interface IapProductPlan {
  id: "standard" | "pro";
  title: string;
  priceLabel: string;
  periodLabel: string;
  features: string[];
  pkg?: PurchasesPackage;
}

export const DEFAULT_IAP_PLANS: IapProductPlan[] = [
  {
    id: "standard",
    title: "OmniTick 標準版",
    priceLabel: "NT$ 99",
    periodLabel: "每月自動續訂",
    features: [
      "台美股自選股即時異動監控",
      "技術線型與三大法人資金流向",
      "App 本機即時到價提醒推播",
    ],
  },
  {
    id: "pro",
    title: "OmniTick Pro 旗艦版",
    priceLabel: "NT$ 299",
    periodLabel: "每月自動續訂",
    features: [
      "包含標準版全數即時看盤功能",
      "AI 個股體檢與盤勢深度診斷無上限",
      "網站與 App 會員權限跨平台同步",
    ],
  },
];

let configuredUserId: string | null = null;

function getRevenueCatApiKey(): string {
  if (Platform.OS === "ios") {
    return (process.env.EXPO_PUBLIC_REVENUECAT_IOS_KEY || "").trim();
  }
  return (process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_KEY || "").trim();
}

export function isIapSupportedRuntime(): boolean {
  // Expo Go 不包含 Apple/Google StoreKit/Billing 原生模組，需透過 EAS Dev/Production Build 啟用
  return Constants.appOwnership !== "expo" && Boolean(getRevenueCatApiKey());
}

export async function configureIap(explicitUserId?: string): Promise<boolean> {
  const apiKey = getRevenueCatApiKey();
  if (!apiKey || Constants.appOwnership === "expo") {
    return false;
  }
  const appUserId = explicitUserId || (await resolveBillingAppUserId());
  if (configuredUserId === appUserId) {
    return true;
  }
  try {
    Purchases.setLogLevel(__DEV__ ? LOG_LEVEL.DEBUG : LOG_LEVEL.WARN);
    if (!configuredUserId) {
      Purchases.configure({ apiKey, appUserID: appUserId });
    } else {
      await Purchases.logIn(appUserId);
    }
    configuredUserId = appUserId;
    return true;
  } catch {
    return false;
  }
}

export async function fetchIapPlans(): Promise<{
  plans: IapProductPlan[];
  nativeReady: boolean;
}> {
  const ready = await configureIap();
  if (!ready) {
    return { plans: DEFAULT_IAP_PLANS, nativeReady: false };
  }

  try {
    const offerings = await Purchases.getOfferings();
    const packages = offerings.current?.availablePackages || [];
    if (packages.length === 0) {
      return { plans: DEFAULT_IAP_PLANS, nativeReady: true };
    }

    const mapped: IapProductPlan[] = DEFAULT_IAP_PLANS.map((base) => {
      const matched = packages.find((p) => {
        const pid = p.product.identifier.toLowerCase();
        const pkgId = p.identifier.toLowerCase();
        return base.id === "pro"
          ? pid.includes("pro") || pkgId.includes("pro")
          : pid.includes("std") || pid.includes("standard") || pkgId.includes("standard");
      });
      if (!matched) return base;
      return {
        ...base,
        priceLabel: matched.product.priceString || base.priceLabel,
        pkg: matched,
      };
    });
    return { plans: mapped, nativeReady: true };
  } catch {
    return { plans: DEFAULT_IAP_PLANS, nativeReady: false };
  }
}

/**
 * 執行 Apple App Store / Google Play 原生訂閱購買，並向後端核實伺服器驗簽後的權威會員狀態。
 * 絕不信任客戶端單方面回傳，確保收據真偽由後端 Webhook 與資料庫統一認定。
 */
export async function purchaseIapPlan(plan: IapProductPlan): Promise<{
  membership: MembershipStatus;
  pendingWebhook: boolean;
}> {
  const ready = await configureIap();
  if (!ready || !plan.pkg) {
    throw new Error(
      "請使用 EAS 雲端正式版（iOS / Android App）或已配置 RevenueCat 商品的測試版來開啟 Apple / Google 內購。"
    );
  }

  await Purchases.purchasePackage(plan.pkg);
  const appUserId = await resolveBillingAppUserId();

  // 短暫輪詢等候 Apple/Google -> RevenueCat -> 後端 Webhook 完成資料庫寫入
  for (let i = 0; i < 4; i++) {
    const status = await mobileApi.syncIapMembership(appUserId);
    if (status.active) {
      return { membership: status, pendingWebhook: false };
    }
    await new Promise((r) => setTimeout(r, 1500));
  }

  const finalStatus = await mobileApi.syncIapMembership(appUserId);
  return { membership: finalStatus, pendingWebhook: !finalStatus.active };
}

export async function restoreIapPurchases(): Promise<MembershipStatus> {
  const ready = await configureIap();
  if (!ready) {
    throw new Error("目前執行環境尚未載入 Apple / Google 內購原生模組");
  }
  await Purchases.restorePurchases();
  const appUserId = await resolveBillingAppUserId();
  return mobileApi.syncIapMembership(appUserId);
}
