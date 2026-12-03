import { memo, useMemo } from "react";
import { Line } from "react-chartjs-2";
import type { ChartOptions, ScriptableContext } from "chart.js";
import "./chartjs_bridge";

export interface Wh7RealtimeKwPoint {
  ts: number;
  label: string;
  fullLabel: string;
  kw: number;
}

interface Warehouse7RealtimeKwChartProps {
  points: Wh7RealtimeKwPoint[];
  windowKey: "1h" | "6h" | "24h";
  isDark: boolean;
  loading?: boolean;
  language: "id" | "en";
  fillHeight?: boolean;
}

function Warehouse7RealtimeKwChart({
  points,
  windowKey,
  isDark,
  loading = false,
  language,
  fillHeight = false
}: Warehouse7RealtimeKwChartProps) {
  const { yMin, yMax, pointRadii } = useMemo(() => {
    if (points.length === 0) {
      return { yMin: 0, yMax: 200, pointRadii: [] as number[] };
    }
    let minV = Number.POSITIVE_INFINITY;
    let maxV = Number.NEGATIVE_INFINITY;
    for (const p of points) {
      if (p.kw < minV) minV = p.kw;
      if (p.kw > maxV) maxV = p.kw;
    }
    const span = Math.max(maxV - minV, 12);
    const pad = Math.max(span * 0.25, 6);
    const calcMin = Math.max(0, Math.floor((minV - pad) / 5) * 5);
    const calcMax = Math.ceil((maxV + pad) / 5) * 5;
    const radii = points.map((_p, idx) => (idx === points.length - 1 ? 4.5 : 0));
    return { yMin: calcMin, yMax: Math.max(calcMax, calcMin + 10), pointRadii: radii };
  }, [points]);

  const chartData = useMemo(
    () => ({
      labels: points.map((p) => p.label),
      datasets: [
        {
          label: language === "en" ? "Realtime Power (kW)" : "Daya Realtime (kW)",
          data: points.map((p) => p.kw),
          borderColor: isDark ? "#22c55e" : "#16a34a",
          borderWidth: 2.2,
          pointRadius: pointRadii,
          pointBackgroundColor: isDark ? "#4ade80" : "#16a34a",
          pointBorderColor: isDark ? "#0f172a" : "#ffffff",
          pointBorderWidth: 1.8,
          pointHoverRadius: 5,
          pointHoverBackgroundColor: isDark ? "#4ade80" : "#16a34a",
          pointHoverBorderColor: isDark ? "#0f172a" : "#ffffff",
          pointHoverBorderWidth: 2,
          tension: 0.22,
          fill: true,
          backgroundColor: (ctx: ScriptableContext<"line">) => {
            const { chart } = ctx;
            const { ctx: canvasCtx, chartArea } = chart;
            if (!chartArea) {
              return isDark ? "rgba(34, 197, 94, 0.24)" : "rgba(22, 163, 74, 0.2)";
            }
            const grad = canvasCtx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
            if (isDark) {
              grad.addColorStop(0, "rgba(34, 197, 94, 0.42)");
              grad.addColorStop(0.7, "rgba(16, 185, 129, 0.14)");
              grad.addColorStop(1, "rgba(16, 185, 129, 0.02)");
            } else {
              grad.addColorStop(0, "rgba(22, 163, 74, 0.34)");
              grad.addColorStop(0.7, "rgba(34, 197, 94, 0.12)");
              grad.addColorStop(1, "rgba(34, 197, 94, 0.02)");
            }
            return grad;
          }
        }
      ]
    }),
    [points, pointRadii, isDark, language]
  );

  const options = useMemo<ChartOptions<"line">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          display: true,
          position: "bottom",
          labels: {
            color: isDark ? "#cbd5e1" : "#334155",
            boxWidth: 14,
            boxHeight: 3,
            padding: 10,
            font: { size: 10.5, weight: 700 }
          }
        },
        tooltip: {
          backgroundColor: isDark ? "rgba(15, 23, 42, 0.96)" : "rgba(255, 255, 255, 0.98)",
          titleColor: isDark ? "#4ade80" : "#15803d",
          bodyColor: isDark ? "#e2e8f0" : "#334155",
          borderColor: isDark ? "rgba(34, 197, 94, 0.4)" : "rgba(22, 163, 74, 0.35)",
          borderWidth: 1.2,
          padding: 10,
          callbacks: {
            title: (items) => {
              const idx = items?.[0]?.dataIndex ?? -1;
              return idx >= 0 && points[idx] ? points[idx].fullLabel : items?.[0]?.label || "";
            },
            label: (ctx) => {
              const v = ctx.parsed.y;
              if (v === null || v === undefined) return "";
              return ` ${ctx.dataset.label}: ${v.toFixed(1).replace(".", ",")} kW`;
            }
          }
        }
      },
      scales: {
        x: {
          grid: {
            color: isDark ? "rgba(148, 163, 184, 0.08)" : "rgba(71, 114, 159, 0.09)"
          },
          ticks: {
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 9.5, weight: 600 },
            maxTicksLimit: fillHeight ? 14 : 6,
            maxRotation: 0
          }
        },
        y: {
          min: yMin,
          max: yMax,
          title: {
            display: true,
            text: language === "en" ? "Power (kW)" : "Daya (kW)",
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 10, weight: 700 }
          },
          grid: {
            color: isDark ? "rgba(148, 163, 184, 0.1)" : "rgba(71, 114, 159, 0.11)"
          },
          ticks: {
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 10, weight: 600 },
            maxTicksLimit: fillHeight ? 10 : 6,
            callback: (val) => `${Number(val).toFixed(0)}`
          }
        }
      }
    }),
    [isDark, points, yMin, yMax, language, fillHeight]
  );

  const heightCls = fillHeight ? "flex-1 min-h-[340px]" : "h-[215px]";

  if (loading && points.length === 0) {
    return (
      <div className={`${heightCls} flex items-center justify-center text-xs font-bold text-[#47729f] dark:text-slate-400 animate-pulse`}>
        {language === "en" ? "Connecting realtime kW stream..." : "Memuat grafik kW realtime..."}
      </div>
    );
  }

  if (points.length === 0) {
    return (
      <div className={`${heightCls} flex flex-col items-center justify-center text-center px-4`}>
        <p className="text-xs font-bold text-[#002b5c] dark:text-slate-300">
          {language === "en" ? "Waiting for live PM226 kW signal" : "Menunggu sinyal kW realtime PM226"}
        </p>
      </div>
    );
  }

  return (
    <div className={`relative w-full ${heightCls}`}>
      <Line key={`wh7-rtkw-${windowKey}-${fillHeight ? "lg" : "sm"}`} data={chartData} options={options} />
    </div>
  );
}

export default memo(Warehouse7RealtimeKwChart);
