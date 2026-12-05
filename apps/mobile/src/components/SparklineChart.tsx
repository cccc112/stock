import React from "react";
import { StyleSheet, Text, View } from "react-native";
import Svg, { Defs, LinearGradient, Path, Stop } from "react-native-svg";
import type { KlineBarItem } from "@/lib/api";

interface Props {
  bars: KlineBarItem[];
  height?: number;
}

export default function SparklineChart({ bars, height = 160 }: Props) {
  if (!bars || bars.length < 2) {
    return (
      <View style={[styles.empty, { height }]}>
        <Text style={styles.emptyText}>暫無走勢資料</Text>
      </View>
    );
  }

  const width = 320;
  const padY = 12;
  const closes = bars.map((b) => Number(b.close)).filter((n) => Number.isFinite(n) && n > 0);
  if (closes.length < 2) {
    return (
      <View style={[styles.empty, { height }]}>
        <Text style={styles.emptyText}>暫無有效收盤價</Text>
      </View>
    );
  }

  const minVal = Math.min(...closes);
  const maxVal = Math.max(...closes);
  const span = maxVal - minVal || 1;
  const isUp = closes[closes.length - 1] >= closes[0];
  const strokeColor = isUp ? "#f43f5e" : "#10b981";

  const points = closes.map((val, idx) => {
    const x = (idx / (closes.length - 1)) * width;
    const y = padY + (1 - (val - minVal) / span) * (height - padY * 2);
    return { x: Number(x.toFixed(2)), y: Number(y.toFixed(2)) };
  });

  const lineD = points.map((p, idx) => `${idx === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ");
  const areaD = `${lineD} L ${width} ${height} L 0 ${height} Z`;

  return (
    <View style={styles.container}>
      <Svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`}>
        <Defs>
          <LinearGradient id="chartGrad" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0%" stopColor={strokeColor} stopOpacity="0.28" />
            <Stop offset="100%" stopColor={strokeColor} stopOpacity="0.02" />
          </LinearGradient>
        </Defs>
        <Path d={areaD} fill="url(#chartGrad)" />
        <Path d={lineD} fill="none" stroke={strokeColor} strokeWidth={2.2} />
      </Svg>
      <View style={styles.rangeRow}>
        <Text style={styles.rangeText}>區間低點：{minVal.toFixed(2)}</Text>
        <Text style={styles.rangeText}>區間高點：{maxVal.toFixed(2)}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    borderRadius: 12,
    backgroundColor: "#0f172a",
    borderWidth: 1,
    borderColor: "#1e293b",
    padding: 10,
  },
  empty: {
    borderRadius: 12,
    backgroundColor: "#0f172a",
    borderWidth: 1,
    borderColor: "#1e293b",
    alignItems: "center",
    justifyContent: "center",
  },
  emptyText: {
    color: "#64748b",
    fontSize: 12,
  },
  rangeRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 6,
  },
  rangeText: {
    color: "#94a3b8",
    fontSize: 11,
  },
});
