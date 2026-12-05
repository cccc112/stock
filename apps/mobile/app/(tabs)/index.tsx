import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useRouter } from "expo-router";
import DisclaimerBanner from "@/components/DisclaimerBanner";
import StockRow from "@/components/StockRow";
import { mobileApi, type StockQuoteItem } from "@/lib/api";

export default function MarketHomeScreen() {
  const router = useRouter();
  const [twse, setTwse] = useState<StockQuoteItem[]>([]);
  const [tpex, setTpex] = useState<StockQuoteItem[]>([]);
  const [etfs, setEtfs] = useState<StockQuoteItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");

  const loadData = useCallback(async () => {
    setError("");
    try {
      const [rankRes, etfRes] = await Promise.all([
        mobileApi.getMarketRankings(8, "volume"),
        mobileApi.getEtfs(),
      ]);
      setTwse(rankRes?.twse || []);
      setTpex(rankRes?.tpex || []);
      setEtfs(etfRes || []);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "無法載入市場行情，請稍後再試");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const onRefresh = () => {
    setRefreshing(true);
    loadData();
  };

  return (
    <ScrollView
      style={styles.page}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#f59e0b" />
      }
    >
      <View style={styles.heroCard}>
        <Text style={styles.heroBadge}>TWSE / TPEX / US 即時連線</Text>
        <Text style={styles.heroTitle}>今日台股熱門成交與 ETF 追蹤</Text>
        <Text style={styles.heroSub}>點擊任一標的即可查看歷史走勢、最新快訊與 AI 量化體檢</Text>
      </View>

      {error ? <Text style={styles.errorBox}>{error}</Text> : null}

      {loading ? (
        <View style={styles.loadingWrap}>
          <ActivityIndicator size="large" color="#f59e0b" />
          <Text style={styles.loadingText}>正在連線後端取得即時報價...</Text>
        </View>
      ) : (
        <>
          <Text style={styles.sectionTitle}>熱門台股 ETF</Text>
          {etfs.map((item) => (
            <StockRow
              key={`etf-${item.symbol}`}
              symbol={item.symbol}
              name={item.name}
              price={item.price}
              changePct={item.change_pct}
              subtitle="台股高人氣 ETF"
              onPress={() => router.push(`/stock/${encodeURIComponent(item.symbol)}`)}
            />
          ))}

          <Text style={styles.sectionTitle}>上市成交量排行 (TWSE)</Text>
          {twse.map((item) => (
            <StockRow
              key={`twse-${item.symbol}`}
              symbol={item.symbol}
              name={item.name}
              price={item.price}
              changePct={item.change_pct}
              subtitle="上市熱門股"
              onPress={() => router.push(`/stock/${encodeURIComponent(item.symbol)}`)}
            />
          ))}

          <Text style={styles.sectionTitle}>上櫃成交量排行 (TPEx)</Text>
          {tpex.map((item) => (
            <StockRow
              key={`tpex-${item.symbol}`}
              symbol={item.symbol}
              name={item.name}
              price={item.price}
              changePct={item.change_pct}
              subtitle="上櫃熱門股"
              onPress={() => router.push(`/stock/${encodeURIComponent(item.symbol)}`)}
            />
          ))}
        </>
      )}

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
  heroCard: {
    padding: 16,
    borderRadius: 14,
    backgroundColor: "#0f172a",
    borderWidth: 1,
    borderColor: "rgba(245, 158, 11, 0.35)",
    marginBottom: 14,
  },
  heroBadge: {
    color: "#f59e0b",
    fontSize: 11,
    fontWeight: "700",
    marginBottom: 4,
  },
  heroTitle: {
    color: "#f8fafc",
    fontSize: 18,
    fontWeight: "800",
    marginBottom: 4,
  },
  heroSub: {
    color: "#94a3b8",
    fontSize: 12,
    lineHeight: 17,
  },
  sectionTitle: {
    color: "#e2e8f0",
    fontSize: 14,
    fontWeight: "700",
    marginTop: 12,
    marginBottom: 8,
  },
  loadingWrap: {
    paddingVertical: 48,
    alignItems: "center",
    gap: 10,
  },
  loadingText: {
    color: "#94a3b8",
    fontSize: 12,
  },
  errorBox: {
    padding: 12,
    borderRadius: 10,
    backgroundColor: "rgba(244, 63, 94, 0.14)",
    color: "#fda4af",
    fontSize: 12,
    marginBottom: 12,
  },
});
