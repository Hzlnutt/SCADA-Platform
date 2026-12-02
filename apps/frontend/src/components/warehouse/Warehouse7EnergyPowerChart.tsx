import { memo, useMemo } from "react";
import { Line } from "react-chartjs-2";
import type { ChartOptions, ScriptableContext } from "chart.js";
import "./chartjs_bridge";

export interface Wh7EnergyPowerPoint {
  label: string;
  fullLabel: string;
  kw: number | null;
  kwh: number | null;
}

interface Warehouse7EnergyPowerChartProps {
  points: Wh7EnergyPowerPoint[];
  chartKey?: string;
  coverageNote?: string | null;
  isDark: boolean;
  loading?: boolean;
  language: "id" | "en";
  fillHeight?: boolean;
}

function Warehouse7EnergyPowerChart({
  points,
  chartKey = "",
  coverageNote = null,
  isDark,
  loading = false,
  language,
  fillHeight = false
}: Warehouse7EnergyPowerChartProps) {
  const validCount = useMemo(
    () => points.filter((p) => p.kw !== null && Number.isFinite(p.kw)).length,
    [points]
  );

  // Show a visible dot for isolated points (or sparse daily series) so single points are never invisible when spanGaps=false
  const pointRadii = useMemo(() => {
    if (points.length <= 10) {
      return points.map((p) => (p.kw !== null && Number.isFinite(p.kw) ? 3.5 : 0));
    }
    return points.map((p, i) => {
      if (p.kw === null || !Number.isFinite(p.kw)) return 0;
      const prevValid = i > 0 && points[i - 1].kw !== null && Number.isFinite(points[i - 1].kw);
      const nextValid = i < points.length - 1 && points[i + 1].kw !== null && Number.isFinite(points[i + 1].kw);
      return !prevValid && !nextValid ? 4 : 0;
    });
  }, [points]);

  const chartData = useMemo(() => {
    return {
      labels: points.map((p) => p.label),
      datasets: [
        {
          label: language === "en" ? "Active Power (kW)" : "Daya Aktif (kW)",
          data: points.map((p) => p.kw),
          borderColor: isDark ? "#22c55e" : "#16a34a",
          borderWidth: 2.2,
          pointRadius: pointRadii,
          pointBackgroundColor: isDark ? "#22c55e" : "#16a34a",
          pointHoverRadius: 4.5,
          pointHoverBackgroundColor: isDark ? "#22c55e" : "#16a34a",
          pointHoverBorderColor: isDark ? "#0f172a" : "#ffffff",
          pointHoverBorderWidth: 2,
          tension: 0.25,
          spanGaps: false,
          fill: true,
          backgroundColor: (ctx: ScriptableContext<"line">) => {
            const { chart } = ctx;
            const { ctx: canvasCtx, chartArea } = chart;
            if (!chartArea) {
              return isDark ? "rgba(34, 197, 94, 0.25)" : "rgba(22, 163, 74, 0.22)";
            }
            const grad = canvasCtx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
            if (isDark) {
              grad.addColorStop(0, "rgba(34, 197, 94, 0.45)");
              grad.addColorStop(0.7, "rgba(16, 185, 129, 0.16)");
              grad.addColorStop(1, "rgba(16, 185, 129, 0.02)");
            } else {
              grad.addColorStop(0, "rgba(22, 163, 74, 0.38)");
              grad.addColorStop(0.7, "rgba(34, 197, 94, 0.14)");
              grad.addColorStop(1, "rgba(34, 197, 94, 0.02)");
            }
            return grad;
          }
        }
      ]
    };
  }, [points, pointRadii, isDark, language]);

  const options = useMemo<ChartOptions<"line">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 240 },
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          display: true,
          position: "bottom",
          labels: {
            color: isDark ? "#cbd5e1" : "#334155",
            boxWidth: 16,
            boxHeight: 4,
            padding: 10,
            font: { size: 11, weight: 700 }
          }
        },
        tooltip: {
          backgroundColor: isDark ? "rgba(15, 23, 42, 0.96)" : "rgba(255, 255, 255, 0.98)",
          titleColor: isDark ? "#4ade80" : "#15803d",
          bodyColor: isDark ? "#e2e8f0" : "#334155",
          borderColor: isDark ? "rgba(34, 197, 94, 0.35)" : "rgba(22, 163, 74, 0.35)",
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
            },
            afterLabel: (ctx) => {
              const pt = points[ctx.dataIndex];
              if (!pt || pt.kwh === null || !Number.isFinite(pt.kwh)) return "";
              return ` ${language === "en" ? "Energy" : "Energi"}: ${pt.kwh.toFixed(1).replace(".", ",")} kWh`;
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
            maxTicksLimit: fillHeight ? 16 : 7,
            maxRotation: 0
          }
        },
        y: {
          beginAtZero: true,
          grace: "15%",
          title: {
            display: true,
            text: language === "en" ? "Power (kW)" : "Daya (kW)",
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 10.5, weight: 700 }
          },
          grid: {
            color: isDark ? "rgba(148, 163, 184, 0.1)" : "rgba(71, 114, 159, 0.11)"
          },
          ticks: {
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 10, weight: 600 },
            callback: (val) => `${Number(val).toFixed(0)}`
          }
        }
      }
    }),
    [isDark, points, language, fillHeight]
  );

  const heightCls = fillHeight ? "flex-1 min-h-[340px]" : "h-[195px]";

  if (loading && validCount === 0) {
    return (
      <div className={`${heightCls} flex items-center justify-center text-xs font-bold text-[#47729f] dark:text-slate-400 animate-pulse`}>
        {language === "en" ? "Loading PM226 power data..." : "Memuat data daya PM226..."}
      </div>
    );
  }

  if (validCount === 0) {
    return (
      <div className={`${heightCls} rounded-lg border border-dashed border-[#acd3ff] dark:border-slate-800 flex flex-col items-center justify-center text-center p-4`}>
        <div className="text-xs font-extrabold text-[#002b5c] dark:text-slate-200">
          {language === "en" ? "No PM226 active power records" : "Belum ada data daya PM226 pada periode ini"}
        </div>
        <p className="text-[11px] text-[#47729f] dark:text-slate-400 mt-1">
          {language === "en"
            ? "Data is sourced directly from PM226 (F2 WH-7)."
            : "Data diambil langsung dari Power Meter PM226 (F2 WH-7)."}
        </p>
      </div>
    );
  }

  return (
    <div className={`flex flex-col ${fillHeight ? "flex-1 min-h-0" : ""}`}>
      <div className={`relative w-full ${heightCls}`}>
        <Line
          key={`wh7-energy-kw-${fillHeight ? "z" : "c"}-${isDark ? "d" : "l"}-${chartKey}-${points.length}`}
          data={chartData}
          options={options}
        />
      </div>
      {coverageNote && (
        <div className="mt-1.5 text-[10.5px] font-semibold text-[#47729f] dark:text-slate-400 truncate">
          {coverageNote}
        </div>
      )}
    </div>
  );
}

export default memo(Warehouse7EnergyPowerChart);
