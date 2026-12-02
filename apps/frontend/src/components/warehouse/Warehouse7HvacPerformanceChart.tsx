import { memo, useMemo } from "react";
import { Line } from "react-chartjs-2";
import type { ChartOptions } from "chart.js";
import "./chartjs_bridge";

interface Warehouse7HvacPerformanceChartProps {
  xLabels: string[];
  selectedAhu: string;
  isDark: boolean;
  language: "id" | "en";
  fillHeight?: boolean;
}

function Warehouse7HvacPerformanceChart({
  xLabels,
  selectedAhu,
  isDark,
  language,
  fillHeight = false
}: Warehouse7HvacPerformanceChartProps) {
  const effectiveLabels = useMemo(
    () => (xLabels.length > 0 ? xLabels : ["00:00", "04:00", "08:00", "12:00", "16:00", "20:00"]),
    [xLabels]
  );

  // Zero dummy values: Supply Air, Return Air, and Setpoint series remain null until AHU PLC API is connected
  const chartData = useMemo(
    () => ({
      labels: effectiveLabels,
      datasets: [
        {
          label: "Supply Air",
          data: effectiveLabels.map(() => null as number | null),
          borderColor: "#0ea5e9",
          backgroundColor: "#0ea5e9",
          borderWidth: 2
        },
        {
          label: "Return Air",
          data: effectiveLabels.map(() => null as number | null),
          borderColor: "#f97316",
          backgroundColor: "#f97316",
          borderWidth: 2
        },
        {
          label: "Setpoint",
          data: effectiveLabels.map(() => null as number | null),
          borderColor: "#10b981",
          backgroundColor: "#10b981",
          borderDash: [5, 4],
          borderWidth: 2
        }
      ]
    }),
    [effectiveLabels]
  );

  const options = useMemo<ChartOptions<"line">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 0 },
      plugins: {
        legend: {
          display: true,
          position: "bottom",
          labels: {
            color: isDark ? "#cbd5e1" : "#334155",
            boxWidth: 16,
            boxHeight: 3,
            padding: 10,
            font: { size: 11, weight: 700 }
          }
        },
        tooltip: { enabled: false }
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
          min: 10,
          max: 35,
          title: {
            display: true,
            text: language === "en" ? "Temp (°C)" : "Temperatur (°C)",
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 10.5, weight: 700 }
          },
          grid: {
            color: isDark ? "rgba(148, 163, 184, 0.1)" : "rgba(71, 114, 159, 0.11)"
          },
          ticks: {
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 10, weight: 600 },
            stepSize: 5
          }
        }
      }
    }),
    [isDark, language, fillHeight]
  );

  return (
    <div className={`relative w-full ${fillHeight ? "flex-1 min-h-[340px]" : "h-[195px]"}`}>
      <div className="w-full h-full opacity-55 pointer-events-none select-none">
        <Line
          key={`wh7-hvac-perf-${fillHeight ? "z" : "c"}-${isDark ? "d" : "l"}-${selectedAhu}-${effectiveLabels.length}`}
          data={chartData}
          options={options}
        />
      </div>

      {/* Honest API-unavailable overlay so no fake curves are ever rendered */}
      <div className="absolute inset-0 bottom-7 flex items-center justify-center p-3">
        <div className="rounded-xl border border-amber-500/35 bg-white/90 dark:bg-slate-900/90 backdrop-blur-[2px] px-3.5 py-2.5 shadow-sm text-center max-w-[270px]">
          <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-extrabold uppercase tracking-wider">
            <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
            {language === "en" ? "API Unavailable" : "API Belum Tersedia"}
          </div>
          <p className="text-[11px] font-semibold text-[#47729f] dark:text-slate-300 mt-1.5 leading-snug">
            {language === "en"
              ? `PLC telemetry (${selectedAhu}: Supply Air, Return Air & Setpoint) is not yet connected.`
              : `Telemetri PLC ${selectedAhu} (Supply Air, Return Air & Setpoint) belum terhubung.`}
          </p>
        </div>
      </div>
    </div>
  );
}

export default memo(Warehouse7HvacPerformanceChart);
