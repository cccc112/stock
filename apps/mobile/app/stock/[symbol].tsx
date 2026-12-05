import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useLocalSearchParams } from "expo-router";
import DisclaimerBanner from "@/components/DisclaimerBanner";
import SparklineChart from "@/components/SparklineChart";
import {
  mobileApi,
  type KlineBarItem,
  type StockNewsItem,
  type StockQuoteItem,
} from "@/lib/api";

export default function StockDetailScreen() {
  const { symbol } = useLocalSearchParams<{ symbol: string }>();
  const cleanSymbol = decodeURIComponent(String(symbol || "2330")).trim().toUpperCase();

  const [quote, setQuote] = useState<StockQuoteItem | null>(null);
  const [bars, setBars] = useState<KlineBarItem[]>([]);
  const [news, setNews] = useState<StockNewsItem[]>([]);
  const [period, setPeriod] = useState<"1mo" | "3mo">("3mo");
  const [loading, setLoading] = useState(true);

  const [aiText, setAiText] = useState("");
  const [aiLoading, setAiLoading] = useState(false);
  const [wlMessage, setWlMessage] = useState("");

  useEffect(() => {
    let alive = true;
    setLoading(true);
    Promise.allSettled([
      mobileApi.getQuote(cleanSymbol),
      mobileApi.getHistory(cleanSymbol, period),
      mobileApi.getNews(cleanSymbol),
    ])
      .then(([qRes, hRes, nRes]) => {
        if (!alive) return;
        if (qRes.status === "fulfilled") setQuote(qRes.value);
        if (hRes.status === "fulfilled") setBars(hRes.value || []);
        if (nRes.status === "fulfilled") setNews((nRes.value || []).slice(0, 8));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [cleanSymbol, period]);

  const handleAddWatchlist = async () => {
    try {
      const market = /^\d/.test(cleanSymbol) ? "TW" : "US";
      await mobileApi.addWatchlistItem(cleanSymbol, market);
      setWlMessage("已加入雲端自選股");
    } catch {
      setWlMessage("加入失敗，請稍後再試");
    }
  };

  const handleRunAi = async () => {
    setAiLoading(true);
    setAiText("");
    try {
      const res = await mobileApi.analyzeStock(cleanSymbol, period);
      setAiText(res?.analysis || "暫無分析資料");
    } catch (e: unknown) {
      setAiText(e instanceof Error ? e.message : "AI 診斷失敗");
    } finally {
      setAiLoading(false);
    }
  };

  const isUp = (quote?.change_pct || 0) >= 0;

  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.content}>
      {loading ? (
        <ActivityIndicator color="#f59e0b" size="large" style={{ marginVertical: 40 }} />
      ) : (
        <>
          <View style={styles.headerCard}>
            <Text style={styles.symbolText}>
              {cleanSymbol} {quote?.name ? `· ${quote.name}` : ""}
            </Text>
            <View style={styles.priceRow}>
              <Text style={styles.priceText}>{quote ? quote.price.toFixed(2) : "--"}</Text>
              <Text style={[styles.chgText, { color: isUp ? "#fb7185" : "#34d399" }]}>
                {isUp ? "+" : ""}
                {quote?.change?.toFixed(2) || "0.00"} ({isUp ? "+" : ""}
                {quote?.change_pct?.toFixed(2) || "0.00"}%)
              </Text>
            </View>

            <View style={styles.actionRow}>
              <Pressable style={styles.actionBtn} onPress={handleAddWatchlist}>
                <Text style={styles.actionBtnText}>+ 加入自選股</Text>
              </Pressable>
              <Pressable style={styles.aiBtn} onPress={handleRunAi} disabled={aiLoading}>
                <Text style={styles.aiBtnText}>{aiLoading ? "AI 運算中..." : "AI 量化體檢"}</Text>
              </Pressable>
            </View>
            {wlMessage ? <Text style={styles.wlNote}>{wlMessage}</Text> : null}
          </View>

          <View style={styles.periodRow}>
            {(["1mo", "3mo"] as const).map((p) => (
              <Pressable
                key={p}
                style={[styles.periodBtn, period === p && styles.periodBtnActive]}
                onPress={() => setPeriod(p)}
              >
                <Text style={[styles.periodText, period === p && styles.periodTextActive]}>
                  {p === "1mo" ? "近 1 月" : "近 3 月"}
                </Text>
              </Pressable>
            ))}
          </View>

          <SparklineChart bars={bars} />

          {aiText ? (
            <View style={styles.card}>
              <Text style={styles.sectionTitle}>AI 診斷報告</Text>
              <Text style={styles.bodyText}>{aiText}</Text>
            </View>
          ) : null}

          <View style={styles.card}>
            <Text style={styles.sectionTitle}>近期相關財經新聞</Text>
            {news.length === 0 ? (
              <Text style={styles.muted}>暫無近期新聞</Text>
            ) : (
              news.map((n, idx) => (
                <View key={idx} style={styles.newsItem}>
                  <Text style={styles.newsTitle}>{n.title}</Text>
                  <Text style={styles.newsMeta}>
                    {n.source} · {n.date}
                  </Text>
                </View>
              ))
            )}
          </View>
        </>
      )}

      <DisclaimerBanner />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: "#020617" },
  content: { padding: 16, paddingBottom: 28 },
  headerCard: {
    padding: 15,
    borderRadius: 14,
    backgroundColor: "#0f172a",
    borderWidth: 1,
    borderColor: "#1e293b",
    marginBottom: 12,
  },
  symbolText: { color: "#e2e8f0", fontSize: 16, fontWeight: "800" },
  priceRow: { flexDirection: "row", alignItems: "baseline", gap: 10, marginTop: 6 },
  priceText: { color: "#f8fafc", fontSize: 28, fontWeight: "900" },
  chgText: { fontSize: 14, fontWeight: "700" },
  actionRow: { flexDirection: "row", gap: 8, marginTop: 12 },
  actionBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: "#1e293b",
    alignItems: "center",
  },
  actionBtnText: { color: "#f8fafc", fontSize: 12, fontWeight: "700" },
  aiBtn: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: "#f59e0b",
    alignItems: "center",
  },
  aiBtnText: { color: "#020617", fontSize: 12, fontWeight: "800" },
  wlNote: { color: "#34d399", fontSize: 11, marginTop: 8 },
  periodRow: { flexDirection: "row", gap: 8, marginBottom: 8 },
  periodBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: "#0f172a",
    borderWidth: 1,
    borderColor: "#1e293b",
  },
  periodBtnActive: {
    backgroundColor: "rgba(245, 158, 11, 0.2)",
    borderColor: "#f59e0b",
  },
  periodText: { color: "#94a3b8", fontSize: 12, fontWeight: "700" },
  periodTextActive: { color: "#fbbf24" },
  card: {
    marginTop: 12,
    padding: 14,
    borderRadius: 12,
    backgroundColor: "#0f172a",
    borderWidth: 1,
    borderColor: "#1e293b",
  },
  sectionTitle: { color: "#f8fafc", fontSize: 14, fontWeight: "800", marginBottom: 8 },
  bodyText: { color: "#cbd5e1", fontSize: 13, lineHeight: 20 },
  muted: { color: "#64748b", fontSize: 12 },
  newsItem: {
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: "#1e293b",
  },
  newsTitle: { color: "#e2e8f0", fontSize: 13, lineHeight: 18 },
  newsMeta: { color: "#64748b", fontSize: 11, marginTop: 3 },
});
