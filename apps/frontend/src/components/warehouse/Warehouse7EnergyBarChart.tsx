import { memo, useMemo } from "react";
import { Bar } from "react-chartjs-2";
import type { ChartOptions } from "chart.js";
import "./chartjs_bridge";

export interface Wh7HourlyEnergyBarPoint {
  hour: number;
  label: string;
  fullLabel: string;
  hourlyKwh: number | null;
  cumulativeKwh: number | null;
  avgKw: number | null;
  costRp: number | null;
  isWbp: boolean;
  isCurrentHour: boolean;
}

interface Warehouse7EnergyBarChartProps {
  points: Wh7HourlyEnergyBarPoint[];
  barMode: "hourly" | "cumulative";
  isDark: boolean;
  loading?: boolean;
  language: "id" | "en";
  fillHeight?: boolean;
}

const MAJOR_HOURS = new Set([0, 3, 6, 9, 12, 15, 18, 21, 23]);

function Warehouse7EnergyBarChart({
  points,
  barMode,
  isDark,
  loading = false,
  language,
  fillHeight = false
}: Warehouse7EnergyBarChartProps) {
  const validCount = useMemo(
    () =>
      points.filter((p) => {
        const v = barMode === "hourly" ? p.hourlyKwh : p.cumulativeKwh;
        return v !== null && Number.isFinite(v) && v >= 0;
      }).length,
    [points, barMode]
  );

  const chartData = useMemo(() => {
    const datasetLabel =
      barMode === "hourly"
        ? language === "en"
          ? "Hourly Energy (kWh)"
          : "Energi per Jam (kWh)"
        : language === "en"
        ? "Cumulative Energy (kWh)"
        : "Energi Kumulatif (kWh)";

    return {
      labels: points.map((p) => p.label),
      datasets: [
        {
          label: datasetLabel,
          data: points.map((p) => (barMode === "hourly" ? p.hourlyKwh : p.cumulativeKwh)),
          backgroundColor: points.map((p) => {
            if (p.isCurrentHour) {
              return isDark ? "rgba(56, 189, 248, 0.92)" : "rgba(14, 165, 233, 0.92)";
            }
            if (barMode === "hourly" && p.isWbp) {
              return isDark ? "rgba(99, 102, 241, 0.85)" : "rgba(59, 130, 246, 0.88)";
            }
            return isDark ? "rgba(31, 111, 181, 0.85)" : "rgba(31, 111, 181, 0.82)";
          }),
          hoverBackgroundColor: isDark ? "#38bdf8" : "#0284c7",
          borderColor: points.map((p) =>
            p.isCurrentHour
              ? isDark
                ? "#7dd3fc"
                : "#0369a1"
              : isDark
              ? "rgba(125, 211, 252, 0.35)"
              : "rgba(0, 43, 92, 0.2)"
          ),
          borderWidth: 1,
          borderRadius: { topLeft: 4, topRight: 4, bottomLeft: 0, bottomRight: 0 },
          maxBarThickness: fillHeight ? 34 : 18
        }
      ]
    };
  }, [points, barMode, isDark, language, fillHeight]);

  const options = useMemo<ChartOptions<"bar">>(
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
            boxHeight: 8,
            padding: 10,
            font: { size: 10.5, weight: 700 }
          }
        },
        tooltip: {
          backgroundColor: isDark ? "rgba(15, 23, 42, 0.96)" : "rgba(255, 255, 255, 0.98)",
          titleColor: isDark ? "#38bdf8" : "#002b5c",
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
              return ` ${ctx.dataset.label}: ${v.toLocaleString("id-ID", {
                minimumFractionDigits: 1,
                maximumFractionDigits: 1
              })} kWh`;
            },
            afterBody: (items) => {
              const idx = items?.[0]?.dataIndex ?? -1;
              const pt = idx >= 0 ? points[idx] : null;
              if (!pt) return "";
              const lines: string[] = [];
              if (barMode === "hourly" && pt.cumulativeKwh !== null) {
                lines.push(
                  ` ${language === "en" ? "Cumulative" : "Kumulatif"}: ${pt.cumulativeKwh.toLocaleString("id-ID", {
                    minimumFractionDigits: 1,
                    maximumFractionDigits: 1
                  })} kWh`
                );
              } else if (barMode === "cumulative" && pt.hourlyKwh !== null) {
                lines.push(
                  ` ${language === "en" ? "This Hour" : "Jam Ini"}: ${pt.hourlyKwh.toLocaleString("id-ID", {
                    minimumFractionDigits: 1,
                    maximumFractionDigits: 1
                  })} kWh`
                );
              }
              if (pt.avgKw !== null && Number.isFinite(pt.avgKw)) {
                lines.push(
                  ` ${language === "en" ? "Avg Power" : "Daya Rata-rata"}: ${pt.avgKw.toFixed(1).replace(".", ",")} kW`
                );
              }
              if (pt.costRp !== null && pt.costRp > 0) {
                lines.push(
                  ` ${language === "en" ? "Est. Cost" : "Est. Biaya"} (${pt.isWbp ? "WBP" : "LWBP"}): Rp ${Math.round(pt.costRp).toLocaleString("id-ID")}`
                );
              }
              return lines;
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
              const pt = points[index];
              if (!pt) return "";
              if (fillHeight) return pt.label;
              return MAJOR_HOURS.has(pt.hour) ? pt.label : "";
            }
          }
        },
        y: {
          beginAtZero: true,
          grace: "12%",
          title: {
            display: true,
            text: language === "en" ? "Energy (kWh)" : "Energi (kWh)",
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 10, weight: 700 }
          },
          grid: {
            color: isDark ? "rgba(148, 163, 184, 0.1)" : "rgba(71, 114, 159, 0.11)"
          },
          ticks: {
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 10, weight: 600 },
            maxTicksLimit: fillHeight ? 9 : 6,
            callback: (val) => Number(val).toLocaleString("id-ID")
          }
        }
      }
    }),
    [isDark, points, barMode, language, fillHeight]
  );

  const heightCls = fillHeight ? "flex-1 min-h-[340px]" : "h-[215px]";

  if (loading && validCount === 0) {
    return (
      <div className={`${heightCls} flex items-center justify-center text-xs font-bold text-[#47729f] dark:text-slate-400 animate-pulse`}>
        {language === "en" ? "Loading 24h energy bars..." : "Memuat bar chart energi 24 jam..."}
      </div>
    );
  }

  if (validCount === 0) {
    return (
      <div className={`${heightCls} flex flex-col items-center justify-center text-center px-4`}>
        <p className="text-xs font-bold text-[#002b5c] dark:text-slate-300">
          {language === "en" ? "No PM226 energy consumption data for today" : "Belum ada data konsumsi energi PM226 hari ini"}
        </p>
      </div>
    );
  }

  return (
    <div className={`relative w-full ${heightCls}`}>
      <Bar key={`wh7-ebar-${barMode}-${fillHeight ? "lg" : "sm"}`} data={chartData} options={options} />
    </div>
  );
}

export default memo(Warehouse7EnergyBarChart);
