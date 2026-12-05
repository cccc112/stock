import React from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import DisclaimerBanner from "@/components/DisclaimerBanner";

export default function LegalScreen() {
  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.content}>
      <View style={styles.section}>
        <Text style={styles.heading}>1. 隱私權政策 (Privacy Policy)</Text>
        <Text style={styles.body}>
          OmniTick 僅於您主動登入 Google 帳號或儲存雲端自選股／投資組合時，透過 HTTPS 加密通道傳輸您的必要帳號識別碼（Google sub 與 Email）。所有認證憑證均存放於作業系統級加密儲存區（iOS Keychain / Android Keystore），不會於裝置明文留存或販售給第三方。
        </Text>
      </View>

      <View style={styles.section}>
        <Text style={styles.heading}>2. 自動續訂訂閱條款 (Subscription Terms)</Text>
        <Text style={styles.body}>
          • 本 App 內之 VIP 月訂閱（標準版 / Pro 旗艦版）係透過 Apple App Store 或 Google Play 官方內購機制處理付款與發票開立。{"\n"}
          • 除非於當期訂閱結束前至少 24 小時關閉自動續訂，否則系統將自動於期滿前 24 小時內扣款續期。{"\n"}
          • 您可隨時前往 iPhone「設定 → Apple 帳號 → 訂閱項目」或 Google Play「付款與訂閱 → 訂閱」管理或取消訂閱。
        </Text>
      </View>

      <View style={styles.section}>
        <Text style={styles.heading}>3. 帳號與資料刪除機制 (Account Deletion)</Text>
        <Text style={styles.body}>
          您可隨時於「VIP / 帳號」頁面點擊「登出 / 刪除本機資料」立即清除裝置上的全部憑證與安全識別碼；若需永久刪除伺服器端自選股、投資組合或會員紀錄，請使用註冊信箱聯繫開發者信箱，我們將於 7 個工作天內完成全數清除。
        </Text>
      </View>

      <DisclaimerBanner />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: "#020617" },
  content: { padding: 16, paddingBottom: 28 },
  section: {
    padding: 15,
    borderRadius: 12,
    backgroundColor: "#0f172a",
    borderWidth: 1,
    borderColor: "#1e293b",
    marginBottom: 12,
  },
  heading: {
    color: "#f8fafc",
    fontSize: 15,
    fontWeight: "800",
    marginBottom: 8,
  },
  body: {
    color: "#cbd5e1",
    fontSize: 13,
    lineHeight: 20,
  },
});
