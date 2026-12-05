import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import DisclaimerBanner from "@/components/DisclaimerBanner";
import { mobileApi } from "@/lib/api";

export default function AiDiagnosisScreen() {
  const [symbolInput, setSymbolInput] = useState("2330");
  const [marketSummary, setMarketSummary] = useState("");
  const [loadingMarket, setLoadingMarket] = useState(true);

  const [stockAnalysis, setStockAnalysis] = useState("");
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    mobileApi
      .getAiMarketSummary()
      .then((res) => setMarketSummary(res?.summary || ""))
      .catch(() => setMarketSummary("暫時無法取得大盤診斷，請稍後重試。"))
      .finally(() => setLoadingMarket(false));
  }, []);

  const handleAnalyze = async () => {
    const clean = symbolInput.trim().toUpperCase();
    if (!clean) return;
    setAnalyzing(true);
    setError("");
    setStockAnalysis("");
    try {
      const res = await mobileApi.analyzeStock(clean, "3mo");
      setStockAnalysis(res?.analysis || "尚無分析結果");
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "AI 個股診斷失敗");
    } finally {
      setAnalyzing(false);
    }
  };

  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.content}>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>AI 個股體檢與量化分析</Text>
        <Text style={styles.cardSub}>輸入台股或美股代碼（例：2330、0050、NVDA）立即診斷</Text>
        <View style={styles.inputRow}>
          <TextInput
            style={styles.input}
            value={symbolInput}
            onChangeText={(t) => setSymbolInput(t.toUpperCase())}
            placeholder="2330"
            placeholderTextColor="#64748b"
            autoCapitalize="characters"
          />
          <Pressable style={styles.btn} onPress={handleAnalyze} disabled={analyzing}>
            <Text style={styles.btnText}>{analyzing ? "分析中..." : "開始診斷"}</Text>
          </Pressable>
        </View>
        {error ? <Text style={styles.errorText}>{error}</Text> : null}
        {analyzing ? <ActivityIndicator color="#f59e0b" style={{ marginTop: 12 }} /> : null}
        {stockAnalysis ? <Text style={styles.analysisBody}>{stockAnalysis}</Text> : null}
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>今日全球與台股大盤 AI 盤勢摘要</Text>
        {loadingMarket ? (
          <ActivityIndicator color="#f59e0b" style={{ marginVertical: 16 }} />
        ) : (
          <Text style={styles.analysisBody}>{marketSummary}</Text>
        )}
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
    marginBottom: 4,
  },
  cardSub: {
    color: "#94a3b8",
    fontSize: 12,
    marginBottom: 10,
  },
  inputRow: {
    flexDirection: "row",
    gap: 8,
  },
  input: {
    flex: 1,
    backgroundColor: "#020617",
    borderWidth: 1,
    borderColor: "#334155",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: "#f8fafc",
    fontWeight: "700",
  },
  btn: {
    backgroundColor: "#f59e0b",
    borderRadius: 10,
    paddingHorizontal: 16,
    justifyContent: "center",
  },
  btnText: {
    color: "#020617",
    fontWeight: "800",
    fontSize: 13,
  },
  analysisBody: {
    color: "#cbd5e1",
    fontSize: 13,
    lineHeight: 20,
    marginTop: 12,
  },
  errorText: {
    color: "#fb7185",
    fontSize: 12,
    marginTop: 8,
  },
});
