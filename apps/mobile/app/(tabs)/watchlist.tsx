import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useRouter } from "expo-router";
import DisclaimerBanner from "@/components/DisclaimerBanner";
import StockRow from "@/components/StockRow";
import { mobileApi, type PortfolioHoldingItem, type StockQuoteItem } from "@/lib/api";

export default function WatchlistScreen() {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [searchResults, setSearchResults] = useState<
    Array<{ symbol: string; name: string; market: string; industry?: string }>
  >([]);
  const [searching, setSearching] = useState(false);

  const [quotes, setQuotes] = useState<StockQuoteItem[]>([]);
  const [holdings, setHoldings] = useState<PortfolioHoldingItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const loadWatchlistAndHoldings = useCallback(async () => {
    try {
      const [wRes, hRes] = await Promise.allSettled([
        mobileApi.getWatchlistQuotes(),
        mobileApi.getPortfolioHoldings(),
      ]);
      if (wRes.status === "fulfilled") {
        setQuotes(wRes.value || []);
      }
      if (hRes.status === "fulfilled") {
        setHoldings(hRes.value || []);
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadWatchlistAndHoldings();
  }, [loadWatchlistAndHoldings]);

  const handleSearch = async () => {
    const q = query.trim();
    if (!q) {
      setSearchResults([]);
      return;
    }
    setSearching(true);
    try {
      const items = await mobileApi.searchStocks(q);
      setSearchResults(items || []);
    } catch {
      setSearchResults([]);
    } finally {
      setSearching(false);
    }
  };

  const handleAddWatchlist = async (symbol: string, market: string) => {
    try {
      await mobileApi.addWatchlistItem(symbol, market === "US" ? "US" : "TW");
      setQuery("");
      setSearchResults([]);
      await loadWatchlistAndHoldings();
    } catch {}
  };

  return (
    <ScrollView
      style={styles.page}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => {
            setRefreshing(true);
            loadWatchlistAndHoldings();
          }}
          tintColor="#f59e0b"
        />
      }
    >
      <View style={styles.searchBarRow}>
        <TextInput
          style={styles.input}
          value={query}
          onChangeText={setQuery}
          placeholder="搜尋代碼或股名（例：2330、0050、NVDA）"
          placeholderTextColor="#64748b"
          returnKeyType="search"
          onSubmitEditing={handleSearch}
        />
        <Pressable style={styles.searchBtn} onPress={handleSearch}>
          <Text style={styles.searchBtnText}>{searching ? "搜尋中" : "搜尋"}</Text>
        </Pressable>
      </View>

      {searchResults.length > 0 ? (
        <View style={styles.resultsBox}>
          <Text style={styles.sectionTitle}>搜尋結果</Text>
          {searchResults.map((item) => (
            <View key={`sr-${item.symbol}`} style={styles.resultRow}>
              <Pressable
                style={styles.resultInfo}
                onPress={() => router.push(`/stock/${encodeURIComponent(item.symbol)}`)}
              >
                <Text style={styles.resultSymbol}>{item.symbol}</Text>
                <Text style={styles.resultName}>
                  {item.name} · {item.market}
                </Text>
              </Pressable>
              <Pressable
                style={styles.addBtn}
                onPress={() => handleAddWatchlist(item.symbol, item.market)}
              >
                <Text style={styles.addBtnText}>+ 自選</Text>
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}

      <Text style={styles.sectionTitle}>雲端自選股即時監控</Text>
      {loading ? (
        <ActivityIndicator color="#f59e0b" style={{ marginVertical: 20 }} />
      ) : quotes.length === 0 ? (
        <Text style={styles.emptyText}>尚無自選股，請從上方搜尋代碼加入或點擊行情查看個股。</Text>
      ) : (
        quotes.map((q) => (
          <StockRow
            key={`wl-${q.symbol}`}
            symbol={q.symbol}
            name={q.name}
            price={q.price}
            changePct={q.change_pct}
            onPress={() => router.push(`/stock/${encodeURIComponent(q.symbol)}`)}
          />
        ))
      )}

      <Text style={styles.sectionTitle}>個人真實持股損益（需於 VIP 頁登入 Google）</Text>
      {holdings.length === 0 ? (
        <Text style={styles.emptyText}>
          登入 Google 帳號後，將與網站端自動同步您的個人庫存與未實現損益（已套用帳號資料隔離保護）。
        </Text>
      ) : (
        holdings.map((h) => (
          <StockRow
            key={`hd-${h.symbol}`}
            symbol={h.symbol}
            name={h.name}
            price={h.current_price}
            changePct={h.pnl_pct}
            subtitle={`持有 ${h.shares} 股 · 均價 ${h.avg_price.toFixed(2)} · 損益 ${h.pnl >= 0 ? "+" : ""}${h.pnl.toFixed(0)}`}
            onPress={() => router.push(`/stock/${encodeURIComponent(h.symbol)}`)}
          />
        ))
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
  searchBarRow: {
    flexDirection: "row",
    gap: 8,
    marginBottom: 14,
  },
  input: {
    flex: 1,
    backgroundColor: "#0f172a",
    borderWidth: 1,
    borderColor: "#334155",
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: "#f8fafc",
    fontSize: 13,
  },
  searchBtn: {
    backgroundColor: "#f59e0b",
    borderRadius: 10,
    paddingHorizontal: 16,
    justifyContent: "center",
  },
  searchBtnText: {
    color: "#020617",
    fontWeight: "800",
    fontSize: 13,
  },
  resultsBox: {
    marginBottom: 12,
  },
  resultRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: 12,
    borderRadius: 10,
    backgroundColor: "#0f172a",
    borderWidth: 1,
    borderColor: "#1e293b",
    marginBottom: 6,
  },
  resultInfo: {
    flex: 1,
  },
  resultSymbol: {
    color: "#f8fafc",
    fontWeight: "700",
    fontSize: 14,
  },
  resultName: {
    color: "#94a3b8",
    fontSize: 12,
    marginTop: 2,
  },
  addBtn: {
    backgroundColor: "rgba(245, 158, 11, 0.2)",
    borderWidth: 1,
    borderColor: "rgba(245, 158, 11, 0.5)",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  addBtnText: {
    color: "#fbbf24",
    fontSize: 12,
    fontWeight: "700",
  },
  sectionTitle: {
    color: "#e2e8f0",
    fontSize: 14,
    fontWeight: "700",
    marginTop: 8,
    marginBottom: 8,
  },
  emptyText: {
    color: "#64748b",
    fontSize: 12,
    lineHeight: 18,
    marginBottom: 12,
  },
});
