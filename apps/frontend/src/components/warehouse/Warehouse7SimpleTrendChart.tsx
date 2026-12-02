import { memo, useMemo } from "react";
import { Link } from "react-router-dom";
import { Line } from "react-chartjs-2";
import type { ChartOptions, Plugin } from "chart.js";
import "./chartjs_bridge";
import type { Warehouse7TrendPayload } from "./Warehouse7LineChart";

interface Warehouse7SimpleTrendChartProps {
  trend: Warehouse7TrendPayload | null;
  selectedDeviceId: string | null;
  isDark: boolean;
  minTemp: number;
  maxTemp: number;
  language: "id" | "en";
}

const SIMPLE_LINE_COLORS = [
  "#1f6fb5", // Widatra Primary Blue
  "#0ea5e9", // Sky Cyan
  "#10b981", // Emerald
  "#f59e0b", // Amber
  "#8b5cf6", // Violet
  "#ec4899"  // Pink
];

const FIXED_24H_LABELS = [
  "00:00", "01:00", "02:00", "03:00", "04:00", "05:00",
  "06:00", "07:00", "08:00", "09:00", "10:00", "11:00",
  "12:00", "13:00", "14:00", "15:00", "16:00", "17:00",
  "18:00", "19:00", "20:00", "21:00", "22:00", "23:00",
  "23:59"
];

function extractSlotIndex(ts: string): number | null {
  const m = /[T ](\d{2}):(\d{2})/.exec(ts);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isFinite(h) || h < 0 || h > 23) return null;
  if (h === 23 && Number.isFinite(min) && min >= 50) return 24;
  return h;
}

function Warehouse7SimpleTrendChart({
  trend,
  selectedDeviceId,
  isDark,
  minTemp,
  maxTemp,
  language
}: Warehouse7SimpleTrendChartProps) {
  const visibleDevices = useMemo(() => {
    const list = trend?.devices || [];
    if (selectedDeviceId) {
      const matched = list.filter((d) => d.deviceId === selectedDeviceId);
      if (matched.length > 0) return matched;
    }
    return list;
  }, [trend?.devices, selectedDeviceId]);

  const { chartData, yMin, yMax, hasAnyData } = useMemo(() => {
    let minVal = minTemp;
    let maxVal = maxTemp;
    let totalValidPoints = 0;

    const datasets = visibleDevices.map((dev, idx) => {
      const slotValues: Array<number | null> = Array.from({ length: FIXED_24H_LABELS.length }, () => null);
      let devicePoints = 0;

      for (const pt of dev.points) {
        const slotIdx = extractSlotIndex(pt.ts);
        if (slotIdx === null || !Number.isFinite(pt.suhu)) continue;
        slotValues[slotIdx] = pt.suhu;
        devicePoints += 1;
        totalValidPoints += 1;
        if (pt.suhu < minVal) minVal = pt.suhu;
        if (pt.suhu > maxVal) maxVal = pt.suhu;
      }

      const color = SIMPLE_LINE_COLORS[idx % SIMPLE_LINE_COLORS.length];
      // Short clean label like "Aa-10-04 (T44)"
      const shortName = dev.deviceLabel.replace(/\s*\(#?[A-Z0-9]+\s*-\s*([^)]+)\)/i, " ($1)");

      return {
        label: shortName,
        data: slotValues,
        borderColor: color,
        backgroundColor: color,
        borderWidth: 2.2,
        pointRadius: devicePoints === 1 ? 4 : 0,
        pointHoverRadius: 4.5,
        pointHoverBackgroundColor: color,
        pointHoverBorderColor: isDark ? "#0f172a" : "#ffffff",
        pointHoverBorderWidth: 2,
        tension: 0.35,
        spanGaps: true,
        fill: false
      };
    });

    const computedMin = Math.floor(Math.min(minVal, minTemp) - 2);
    const computedMax = Math.ceil(Math.max(maxVal, maxTemp) + 2);

    return {
      chartData: { labels: FIXED_24H_LABELS, datasets },
      yMin: computedMin,
      yMax: computedMax,
      hasAnyData: totalValidPoints > 0
    };
  }, [visibleDevices, minTemp, maxTemp, isDark]);

  // Lightweight canvas plugin drawing dashed Upper & Lower SOP Limit Lines with crisp badge labels
  const thresholdPlugin = useMemo<Plugin<"line">>(
    () => ({
      id: "wh7SimpleThresholds",
      afterDatasetsDraw(chart) {
        const { ctx, chartArea, scales } = chart;
        const yScale = scales.y;
        if (!chartArea || !yScale) return;

        const drawLimit = (val: number, color: string, bg: string, text: string) => {
          const yPos = yScale.getPixelForValue(val);
          if (yPos < chartArea.top - 4 || yPos > chartArea.bottom + 4) return;

          ctx.save();
          ctx.beginPath();
          ctx.setLineDash([6, 4]);
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.6;
          ctx.moveTo(chartArea.left, yPos);
          ctx.lineTo(chartArea.right, yPos);
          ctx.stroke();
          ctx.setLineDash([]);

          ctx.font = "700 10px ui-sans-serif, system-ui, sans-serif";
          const textW = ctx.measureText(text).width;
          const pillW = textW + 14;
          const pillH = 18;
          const pillX = chartArea.right - pillW - 6;
          const pillY = Math.max(chartArea.top + 2, yPos - pillH - 4);

          ctx.fillStyle = bg;
          ctx.beginPath();
          if (typeof ctx.roundRect === "function") {
            ctx.roundRect(pillX, pillY, pillW, pillH, 5);
          } else {
            ctx.rect(pillX, pillY, pillW, pillH);
          }
          ctx.fill();

          ctx.fillStyle = "#ffffff";
          ctx.textBaseline = "middle";
          ctx.fillText(text, pillX + 7, pillY + pillH / 2);
          ctx.restore();
        };

        drawLimit(
          maxTemp,
          "#ef4444",
          isDark ? "rgba(220, 38, 38, 0.9)" : "#dc2626",
          `${language === "en" ? "Upper Limit" : "Batas Atas"} (${maxTemp} °C)`
        );
        drawLimit(
          minTemp,
          "#10b981",
          isDark ? "rgba(5, 150, 105, 0.9)" : "#059669",
          `${language === "en" ? "Lower Limit" : "Batas Bawah"} (${minTemp} °C)`
        );
      }
    }),
    [minTemp, maxTemp, isDark, language]
  );

  const options = useMemo<ChartOptions<"line">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 250 },
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          display: true,
          position: "bottom",
          labels: {
            color: isDark ? "#cbd5e1" : "#334155",
            boxWidth: 16,
            boxHeight: 3,
            padding: 12,
            font: { size: 11, weight: 700 }
          }
        },
        tooltip: {
          backgroundColor: isDark ? "rgba(15, 23, 42, 0.96)" : "rgba(255, 255, 255, 0.97)",
          titleColor: isDark ? "#f8fafc" : "#002b5c",
          bodyColor: isDark ? "#e2e8f0" : "#334155",
          borderColor: isDark ? "#334155" : "#acd3ff",
          borderWidth: 1,
          padding: 10,
          callbacks: {
            label: (ctx) => {
              const v = ctx.parsed.y;
              if (v === null || v === undefined) return "";
              return ` ${ctx.dataset.label}: ${v.toFixed(1).replace(".", ",")} °C`;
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
            font: { size: 10, weight: 600 },
            autoSkip: false,
            maxRotation: 0,
            callback: (_val, index) => {
              if (
                index === 0 ||
                index === 4 ||
                index === 8 ||
                index === 12 ||
                index === 16 ||
                index === 20 ||
                index === 24
              ) {
                return FIXED_24H_LABELS[index];
              }
              return "";
            }
          }
        },
        y: {
          min: yMin,
          max: yMax,
          title: {
            display: true,
            text: language === "en" ? "Temp (°C)" : "Temperatur (°C)",
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 10, weight: 700 }
          },
          grid: {
            color: isDark ? "rgba(148, 163, 184, 0.1)" : "rgba(71, 114, 159, 0.11)"
          },
          ticks: {
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 10, weight: 600 },
            stepSize: 2,
            callback: (val) => `${Number(val).toFixed(1).replace(".", ",")}`
          }
        }
      }
    }),
    [isDark, yMin, yMax, language]
  );

  return (
    <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm flex flex-col h-full overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-[#f8fbff] dark:bg-slate-900/50">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="w-7 h-7 rounded-lg bg-[#1f6fb5]/12 text-[#1f6fb5] dark:text-sky-400 border border-[#acd3ff] dark:border-sky-800/50 flex items-center justify-center shrink-0">
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
              <path strokeLinecap="round" strokeLinejoin="round" d="M3 17l6-6 4 4 8-8m0 0h-5m5 0v5" />
            </svg>
          </span>
          <div className="min-w-0">
            <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
              {language === "en" ? "Today's Temperature Trend (00:00 – 23:59)" : "Tren Temperatur Hari Ini (00:00 – 23:59)"}
            </h3>
            <p className="text-[11px] font-medium text-[#47729f] dark:text-slate-400 truncate">
              {language === "en"
                ? "Fixed 24-hour axis (00:00–23:59 WIB) — open Trend Analysis for full historical view"
                : "Rentang tetap 24 jam (00:00–23:59 WIB) — buka Analisis Tren untuk grafik historis lengkap"}
            </p>
          </div>
        </div>

        <Link
          to="statistics"
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold text-[#1f6fb5] dark:text-sky-400 bg-[#e8f3ff] dark:bg-sky-950/50 border border-[#acd3ff] dark:border-sky-800/60 hover:bg-[#d8ebff] dark:hover:bg-sky-900/40 transition shrink-0"
        >
          <span>{language === "en" ? "Trend Analysis" : "Analisis Tren"}</span>
          <span>→</span>
        </Link>
      </div>

      {/* Chart Body */}
      <div className="p-4 flex-1 flex flex-col justify-center">
        {hasAnyData && visibleDevices.length > 0 ? (
          <div className="relative w-full h-[225px] sm:h-[245px]">
            <Line
              key={`wh7-simple-trend-${isDark ? "d" : "l"}-${minTemp}-${maxTemp}-${selectedDeviceId || "all"}`}
              data={chartData}
              options={options}
              plugins={[thresholdPlugin]}
            />
          </div>
        ) : (
          <div className="h-[225px] rounded-lg border border-dashed border-[#acd3ff] dark:border-slate-800 flex flex-col items-center justify-center text-center p-4">
            <div className="text-xs font-extrabold text-[#002b5c] dark:text-slate-200">
              {language === "en" ? "No 24h temperature data yet" : "Belum ada data tren 24 jam"}
            </div>
            <p className="text-[11px] text-[#47729f] dark:text-slate-400 mt-1 max-w-xs">
              {language === "en"
                ? "Temperature readings will appear automatically once Warehouse 7 telemetry is received."
                : "Grafik tren akan tampil otomatis saat data telemetri Warehouse 7 masuk."}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

export default memo(Warehouse7SimpleTrendChart);
