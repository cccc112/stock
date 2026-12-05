import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useRouter } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import * as Google from "expo-auth-session/providers/google";
import DisclaimerBanner from "@/components/DisclaimerBanner";
import { mobileApi, type MembershipStatus } from "@/lib/api";
import {
  DEFAULT_IAP_PLANS,
  fetchIapPlans,
  purchaseIapPlan,
  restoreIapPurchases,
  type IapProductPlan,
} from "@/lib/iap";
import { sendLocalPriceAlertPreview } from "@/lib/notifications";
import {
  clearAllSensitiveData,
  getUserProfile,
  resolveBillingAppUserId,
  setAuthToken,
  setUserProfile,
  type MobileUserProfile,
} from "@/lib/security";

WebBrowser.maybeCompleteAuthSession();

export default function VipAccountScreen() {
  const router = useRouter();
  const [user, setUser] = useState<MobileUserProfile | null>(null);
  const [appUserId, setAppUserId] = useState("");
  const [membership, setMembership] = useState<MembershipStatus | null>(null);
  const [plans, setPlans] = useState<IapProductPlan[]>(DEFAULT_IAP_PLANS);
  const [nativeIapReady, setNativeIapReady] = useState(false);
  const [busyPlan, setBusyPlan] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");

  const googleConfigured = Boolean(
    process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID ||
      process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID ||
      process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID
  );

  const [request, response, promptAsync] = Google.useIdTokenAuthRequest({
    webClientId: process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID || "unconfigured",
    iosClientId: process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID || "unconfigured",
    androidClientId: process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID || "unconfigured",
  });

  const refreshState = useCallback(async () => {
    const [profile, resolvedKey, iapRes] = await Promise.all([
      getUserProfile(),
      resolveBillingAppUserId(),
      fetchIapPlans(),
    ]);
    setUser(profile);
    setAppUserId(resolvedKey);
    setPlans(iapRes.plans);
    setNativeIapReady(iapRes.nativeReady);

    try {
      const m = await mobileApi.getBillingStatus(resolvedKey);
      setMembership(m);
    } catch {
      setMembership(null);
    }
  }, []);

  useEffect(() => {
    refreshState();
  }, [refreshState]);

  useEffect(() => {
    if (response?.type === "success") {
      const idToken = response.params?.id_token;
      if (!idToken) return;
      (async () => {
        try {
          await setAuthToken(idToken);
          const payloadPart = idToken.split(".")[1];
          const padded = payloadPart.replace(/-/g, "+").replace(/_/g, "/");
          const decoded = JSON.parse(atob(padded));
          if (decoded?.sub && decoded?.email) {
            await setUserProfile({
              sub: String(decoded.sub),
              email: String(decoded.email),
              name: decoded.name ? String(decoded.name) : undefined,
              picture: decoded.picture ? String(decoded.picture) : undefined,
            });
          }
          setStatusMessage("Google 帳號登入成功，已安全保存至裝置加密儲存區並同步會員權限。");
          await refreshState();
        } catch {
          setStatusMessage("Google 登入解析失敗，請重試。");
        }
      })();
    }
  }, [response, refreshState]);

  const handlePurchase = async (plan: IapProductPlan) => {
    setBusyPlan(plan.id);
    setStatusMessage("");
    try {
      const res = await purchaseIapPlan(plan);
      setMembership(res.membership);
      if (res.membership.active) {
        setStatusMessage(
          `訂閱完成並已通過伺服器驗簽！目前方案：${
            res.membership.plan === "pro" ? "Pro 旗艦版" : "標準版"
          }`
        );
      } else if (res.pendingWebhook) {
        setStatusMessage("已完成商店扣款，後端正在核對收據中，請稍候點擊「恢復購買」同步狀態。");
      }
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "內購流程未完成";
      setStatusMessage(msg);
    } finally {
      setBusyPlan(null);
    }
  };

  const handleRestore = async () => {
    setRestoring(true);
    setStatusMessage("");
    try {
      const m = await restoreIapPurchases();
      setMembership(m);
      setStatusMessage(
        m.active
          ? `已恢復購買紀錄並驗證有效！方案：${m.plan === "pro" ? "Pro 旗艦版" : "標準版"}`
          : "目前未查到有效中的商店訂閱紀錄。"
      );
    } catch (e: unknown) {
      setStatusMessage(e instanceof Error ? e.message : "恢復購買失敗");
    } finally {
      setRestoring(false);
    }
  };

  const handleTestNotification = async () => {
    const ok = await sendLocalPriceAlertPreview();
    setStatusMessage(
      ok
        ? "已送出本機價格警示測試通知，盤中警報將透過系統原生通知推播。"
        : "請於系統設定允許 OmniTick 通知權限。"
    );
  };

  const handleClearAccountData = () => {
    Alert.alert(
      "登出並清除裝置憑證",
      "確定要清除此裝置 SecureStore 內的 Google 登入憑證與安全識別碼嗎？",
      [
        { text: "取消", style: "cancel" },
        {
          text: "確定清除",
          style: "destructive",
          onPress: async () => {
            await clearAllSensitiveData();
            setStatusMessage("已清除本機全部登入憑證與識別碼。若需刪除雲端資料，請見條款頁面。");
            await refreshState();
          },
        },
      ]
    );
  };

  const storeLabel = Platform.OS === "ios" ? "Apple App Store" : "Google Play";

  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.content}>
      {/* 1. 帳號與會員狀態卡 */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>帳號安全與 VIP 權限（與網站跨平台共用）</Text>
        <Text style={styles.metaText}>
          登入身分：{user ? `${user.name || user.email} (${user.email})` : "訪客裝置安全碼"}
        </Text>
        <Text style={styles.metaText} numberOfLines={1}>
          綁定識別碼：{appUserId || "載入中..."}
        </Text>
        <View style={styles.statusPill}>
          <Text style={styles.statusPillText}>
            {membership?.active
              ? `VIP 啟用中 · ${membership.plan === "pro" ? "Pro 旗艦版" : "標準版"}（剩餘 ${
                  membership.days_left
                } 天）`
              : "目前為免費基礎方案"}
          </Text>
        </View>

        <View style={styles.btnRow}>
          <Pressable
            style={[styles.secondaryBtn, !googleConfigured && styles.disabledBtn]}
            disabled={!googleConfigured || !request}
            onPress={() => promptAsync()}
          >
            <Text style={styles.secondaryBtnText}>
              {user ? "切換 Google 帳號" : "登入 Google 同步網站權益"}
            </Text>
          </Pressable>
          <Pressable style={styles.dangerBtn} onPress={handleClearAccountData}>
            <Text style={styles.dangerBtnText}>登出 / 刪除本機資料</Text>
          </Pressable>
        </View>
      </View>

      {statusMessage ? <Text style={styles.noticeBox}>{statusMessage}</Text> : null}

      {/* 2. 原生 App Store / Google Play 內購 */}
      <Text style={styles.sectionTitle}>{storeLabel} 原生訂閱方案</Text>
      {!nativeIapReady ? (
        <View style={styles.infoBanner}>
          <Text style={styles.infoBannerText}>
            目前為開發預覽環境或尚未填入 RevenueCat Key。上架 Apple / Google 商店後，將自動呼叫原生收銀台並透過後端 Webhook 驗簽開通 VIP。
          </Text>
        </View>
      ) : null}

      {plans.map((p) => (
        <View key={p.id} style={styles.planCard}>
          <View style={styles.planHeader}>
            <View>
              <Text style={styles.planTitle}>{p.title}</Text>
              <Text style={styles.planPeriod}>{p.periodLabel}</Text>
            </View>
            <Text style={styles.planPrice}>{p.priceLabel}</Text>
          </View>
          {p.features.map((f, idx) => (
            <Text key={idx} style={styles.planFeature}>
              • {f}
            </Text>
          ))}
          <Pressable
            style={styles.buyBtn}
            onPress={() => handlePurchase(p)}
            disabled={busyPlan !== null}
          >
            {busyPlan === p.id ? (
              <ActivityIndicator color="#020617" />
            ) : (
              <Text style={styles.buyBtnText}>透過 {storeLabel} 訂閱</Text>
            )}
          </Pressable>
        </View>
      ))}

      <View style={styles.restoreRow}>
        <Pressable style={styles.secondaryBtn} onPress={handleRestore} disabled={restoring}>
          <Text style={styles.secondaryBtnText}>
            {restoring ? "恢復確認中..." : "恢復購買 (Restore Purchases)"}
          </Text>
        </Pressable>
        <Pressable style={styles.secondaryBtn} onPress={handleTestNotification}>
          <Text style={styles.secondaryBtnText}>開啟 / 測試原生推播</Text>
        </Pressable>
      </View>

      {/* 3. 自動續訂說明與法律連結（App Store 必備） */}
      <View style={styles.card}>
        <Text style={styles.legalHeading}>自動續訂與帳號資料管理規範</Text>
        <Text style={styles.legalText}>
          訂閱將由您的 {storeLabel} 帳號扣款，並於當期結束前 24 小時自動續訂。您可隨時於裝置的商店訂閱管理設定中取消續訂。所有購買憑證皆經伺服器端加密驗證後方才寫入權限。
        </Text>
        <Pressable style={styles.linkBtn} onPress={() => router.push("/legal")}>
          <Text style={styles.linkBtnText}>查看隱私權政策、服務條款與帳號刪除說明 →</Text>
        </Pressable>
      </View>

      <DisclaimerBanner />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: {
    flex: 1,
    backgroundColor: "#020617",
  },
  content: {
    padding: 16,
    paddingBottom: 28,
  },
  card: {
    padding: 15,
    borderRadius: 14,
    backgroundColor: "#0f172a",
    borderWidth: 1,
    borderColor: "#1e293b",
    marginBottom: 14,
  },
  cardTitle: {
    color: "#f8fafc",
    fontSize: 15,
    fontWeight: "800",
    marginBottom: 8,
  },
  metaText: {
    color: "#94a3b8",
    fontSize: 12,
    marginBottom: 4,
  },
  statusPill: {
    marginTop: 8,
    marginBottom: 12,
    padding: 10,
    borderRadius: 10,
    backgroundColor: "rgba(245, 158, 11, 0.14)",
    borderWidth: 1,
    borderColor: "rgba(245, 158, 11, 0.4)",
  },
  statusPillText: {
    color: "#fbbf24",
    fontSize: 12,
    fontWeight: "700",
  },
  btnRow: {
    flexDirection: "row",
    gap: 8,
    flexWrap: "wrap",
  },
  secondaryBtn: {
    flex: 1,
    minWidth: 140,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: "#1e293b",
    alignItems: "center",
  },
  disabledBtn: {
    opacity: 0.55,
  },
  secondaryBtnText: {
    color: "#e2e8f0",
    fontSize: 12,
    fontWeight: "700",
  },
  dangerBtn: {
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: "rgba(244, 63, 94, 0.16)",
    borderWidth: 1,
    borderColor: "rgba(244, 63, 94, 0.4)",
  },
  dangerBtnText: {
    color: "#fda4af",
    fontSize: 12,
    fontWeight: "700",
  },
  noticeBox: {
    padding: 12,
    borderRadius: 10,
    backgroundColor: "rgba(16, 185, 129, 0.14)",
    borderWidth: 1,
    borderColor: "rgba(16, 185, 129, 0.35)",
    color: "#6ee7b7",
    fontSize: 12,
    marginBottom: 12,
  },
  sectionTitle: {
    color: "#e2e8f0",
    fontSize: 14,
    fontWeight: "800",
    marginBottom: 8,
  },
  infoBanner: {
    padding: 12,
    borderRadius: 10,
    backgroundColor: "#0f172a",
    borderWidth: 1,
    borderColor: "#334155",
    marginBottom: 10,
  },
  infoBannerText: {
    color: "#94a3b8",
    fontSize: 11,
    lineHeight: 16,
  },
  planCard: {
    padding: 15,
    borderRadius: 14,
    backgroundColor: "#0f172a",
    borderWidth: 1,
    borderColor: "rgba(245, 158, 11, 0.35)",
    marginBottom: 12,
  },
  planHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 8,
  },
  planTitle: {
    color: "#f8fafc",
    fontSize: 16,
    fontWeight: "800",
  },
  planPeriod: {
    color: "#94a3b8",
    fontSize: 11,
    marginTop: 2,
  },
  planPrice: {
    color: "#f59e0b",
    fontSize: 18,
    fontWeight: "900",
  },
  planFeature: {
    color: "#cbd5e1",
    fontSize: 12,
    marginBottom: 4,
  },
  buyBtn: {
    marginTop: 10,
    paddingVertical: 11,
    borderRadius: 10,
    backgroundColor: "#f59e0b",
    alignItems: "center",
  },
  buyBtnText: {
    color: "#020617",
    fontSize: 13,
    fontWeight: "800",
  },
  restoreRow: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 14,
  },
  legalHeading: {
    color: "#e2e8f0",
    fontSize: 13,
    fontWeight: "700",
    marginBottom: 6,
  },
  legalText: {
    color: "#94a3b8",
    fontSize: 11,
    lineHeight: 16,
  },
  linkBtn: {
    marginTop: 10,
  },
  linkBtnText: {
    color: "#38bdf8",
    fontSize: 12,
    fontWeight: "700",
  },
});
