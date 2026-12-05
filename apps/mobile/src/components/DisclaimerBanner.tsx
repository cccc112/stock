import React from "react";
import { StyleSheet, Text, View } from "react-native";

export default function DisclaimerBanner() {
  return (
    <View style={styles.box}>
      <Text style={styles.title}>投資與 AI 免責聲明</Text>
      <Text style={styles.body}>
        本 App 提供之台美股報價、量化模型與 AI 診斷內容僅供資訊研究參考，不構成任何投資買賣建議或獲利保證。金融市場具波動風險，投資人應自行審慎評估並自負盈虧。
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    marginTop: 16,
    marginBottom: 12,
    padding: 12,
    borderRadius: 12,
    backgroundColor: "#0f172a",
    borderWidth: 1,
    borderColor: "#1e293b",
  },
  title: {
    color: "#f59e0b",
    fontSize: 12,
    fontWeight: "700",
    marginBottom: 4,
  },
  body: {
    color: "#94a3b8",
    fontSize: 11,
    lineHeight: 16,
  },
});
