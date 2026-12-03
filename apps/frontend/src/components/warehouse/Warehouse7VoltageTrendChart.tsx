import { memo, useMemo } from "react";
import { Line } from "react-chartjs-2";
import type { ChartOptions } from "chart.js";
import "./chartjs_bridge";

export interface Wh7VoltagePoint {
  label: string;
  fullLabel: string;
  v1: number | null;
  v2: number | null;
  v3: number | null;
}

interface Warehouse7VoltageTrendChartProps {
  points: Wh7VoltagePoint[];
  mode: "ll" | "ln";
  isDark: boolean;
  loading?: boolean;
  language: "id" | "en";
  fillHeight?: boolean;
}

const MAJOR_TICKS = new Set([
  "00:00",
  "03:00",
  "06:00",
  "09:00",
  "12:00",
  "15:00",
  "18:00",
  "21:00",
  "23:59"
]);

function Warehouse7VoltageTrendChart({
  points,
  mode,
  isDark,
  loading = false,
  language,
  fillHeight = false
}: Warehouse7VoltageTrendChartProps) {
  const { validCount, yMin, yMax } = useMemo(() => {
    let cnt = 0;
    let minV = Number.POSITIVE_INFINITY;
    let maxV = Number.NEGATIVE_INFINITY;
    for (const p of points) {
      for (const v of [p.v1, p.v2, p.v3]) {
        if (v !== null && Number.isFinite(v) && v > 0) {
          cnt++;
          if (v < minV) minV = v;
          if (v > maxV) maxV = v;
        }
      }
    }
    if (cnt === 0) {
      return mode === "ll"
        ? { validCount: 0, yMin: 360, yMax: 420 }
        : { validCount: 0, yMin: 205, yMax: 245 };
    }
    const span = Math.max(maxV - minV, mode === "ll" ? 10 : 6);
    const pad = Math.max(span * 0.35, mode === "ll" ? 5 : 3);
    return {
      validCount: cnt,
      yMin: Math.floor((minV - pad) / 2) * 2,
      yMax: Math.ceil((maxV + pad) / 2) * 2
    };
  }, [points, mode]);

  const seriesNames = useMemo(
    () =>
      mode === "ll"
        ? ["V-RS (AB)", "V-ST (BC)", "V-TR (CA)"]
        : ["V-RN (AN)", "V-SN (BN)", "V-TN (CN)"],
    [mode]
  );

  const chartData = useMemo(
    () => ({
      labels: points.map((p) => p.label),
      datasets: [
        {
          label: seriesNames[0],
          data: points.map((p) => p.v1),
          borderColor: isDark ? "#fb923c" : "#ea580c",
          backgroundColor: isDark ? "#fb923c" : "#ea580c",
          borderWidth: 2,
          pointRadius: 0,
          pointHoverRadius: 4,
          tension: 0.25,
          spanGaps: false
        },
        {
          label: seriesNames[1],
          data: points.map((p) => p.v2),
          borderColor: isDark ? "#facc15" : "#ca8a04",
          backgroundColor: isDark ? "#facc15" : "#ca8a04",
          borderWidth: 2,
          pointRadius: 0,
          pointHoverRadius: 4,
          tension: 0.25,
          spanGaps: false
        },
        {
          label: seriesNames[2],
          data: points.map((p) => p.v3),
          borderColor: isDark ? "#38bdf8" : "#0284c7",
          backgroundColor: isDark ? "#38bdf8" : "#0284c7",
          borderWidth: 2,
          pointRadius: 0,
          pointHoverRadius: 4,
          tension: 0.25,
          spanGaps: false
        }
      ]
    }),
    [points, seriesNames, isDark]
  );

  const options = useMemo<ChartOptions<"line">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 220 },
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
          titleColor: isDark ? "#f8fafc" : "#002b5c",
          bodyColor: isDark ? "#e2e8f0" : "#334155",
          borderColor: isDark ? "rgba(56, 189, 248, 0.35)" : "rgba(31, 111, 181, 0.3)",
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
              return ` ${ctx.dataset.label}: ${v.toFixed(1).replace(".", ",")} V`;
            },
            afterBody: (items) => {
              const vals = items
                .map((it) => it.parsed.y)
                .filter((v): v is number => v !== null && v !== undefined && Number.isFinite(v));
              if (vals.length < 2) return "";
              const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
              const spread = Math.max(...vals) - Math.min(...vals);
              return [
                ` ${language === "en" ? "Average" : "Rata-rata"}: ${avg.toFixed(1).replace(".", ",")} V`,
                ` ${language === "en" ? "Phase Spread" : "Selisih Fasa"}: ${spread.toFixed(1).replace(".", ",")} V`
              ];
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
            autoSkip: false,
            maxRotation: 0,
            callback: function (_val, index) {
              const lbl = points[index]?.label || "";
              if (fillHeight) {
                return lbl.endsWith(":00") || lbl === "23:59" ? lbl : "";
              }
              return MAJOR_TICKS.has(lbl) ? lbl : "";
            }
          }
        },
        y: {
          min: yMin,
          max: yMax,
          title: {
            display: true,
            text: language === "en" ? "Voltage (V)" : "Tegangan (V)",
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

  if (loading && validCount === 0) {
    return (
      <div className={`${heightCls} flex items-center justify-center text-xs font-bold text-[#47729f] dark:text-slate-400 animate-pulse`}>
        {language === "en" ? "Loading 24h voltage trend..." : "Memuat tren tegangan 24 jam..."}
      </div>
    );
  }

  if (validCount === 0) {
    return (
      <div className={`${heightCls} flex flex-col items-center justify-center text-center px-4`}>
        <p className="text-xs font-bold text-[#002b5c] dark:text-slate-300">
          {language === "en" ? "No PM226 voltage data for today" : "Belum ada data tegangan PM226 hari ini"}
        </p>
      </div>
    );
  }

  return (
    <div className={`relative w-full ${heightCls}`}>
      <Line key={`wh7-volt-${mode}-${fillHeight ? "lg" : "sm"}`} data={chartData} options={options} />
    </div>
  );
}

export default memo(Warehouse7VoltageTrendChart);
