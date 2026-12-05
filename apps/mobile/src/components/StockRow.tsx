import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

interface Props {
  symbol: string;
  name?: string;
  price: number;
  changePct: number;
  subtitle?: string;
  onPress: () => void;
}

export default function StockRow({
  symbol,
  name,
  price,
  changePct,
  subtitle,
  onPress,
}: Props) {
  const isUp = changePct > 0;
  const isDown = changePct < 0;
  const badgeStyle = isUp ? styles.upBadge : isDown ? styles.downBadge : styles.flatBadge;
  const textStyle = isUp ? styles.upText : isDown ? styles.downText : styles.flatText;
  const sign = isUp ? "+" : "";

  return (
    <Pressable style={styles.row} onPress={onPress}>
      <View style={styles.left}>
        <View style={styles.titleLine}>
          <Text style={styles.symbol}>{symbol}</Text>
          {name ? (
            <Text style={styles.name} numberOfLines={1}>
              {name}
            </Text>
          ) : null}
        </View>
        {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
      </View>

      <View style={styles.right}>
        <Text style={styles.price}>{price > 0 ? price.toFixed(2) : "--"}</Text>
        <View style={[styles.badge, badgeStyle]}>
          <Text style={[styles.pct, textStyle]}>
            {sign}
            {Number(changePct || 0).toFixed(2)}%
          </Text>
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 12,
    backgroundColor: "#0f172a",
    borderWidth: 1,
    borderColor: "#1e293b",
    marginBottom: 8,
  },
  left: {
    flex: 1,
    paddingRight: 10,
  },
  titleLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  symbol: {
    color: "#f8fafc",
    fontSize: 15,
    fontWeight: "700",
  },
  name: {
    color: "#94a3b8",
    fontSize: 13,
    flexShrink: 1,
  },
  subtitle: {
    color: "#64748b",
    fontSize: 11,
    marginTop: 2,
  },
  right: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  price: {
    color: "#f8fafc",
    fontSize: 15,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  badge: {
    minWidth: 68,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    alignItems: "center",
  },
  upBadge: {
    backgroundColor: "rgba(244, 63, 94, 0.16)",
  },
  downBadge: {
    backgroundColor: "rgba(16, 185, 129, 0.16)",
  },
  flatBadge: {
    backgroundColor: "rgba(148, 163, 184, 0.14)",
  },
  pct: {
    fontSize: 12,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  upText: {
    color: "#fb7185",
  },
  downText: {
    color: "#34d399",
  },
  flatText: {
    color: "#cbd5e1",
  },
});
