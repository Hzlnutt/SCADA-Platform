import { memo, useEffect, useMemo, useRef } from "react";
import { Bar } from "react-chartjs-2";
import type { ChartOptions } from "chart.js";
import "../warehouse/chartjs_bridge";
import {
  createPltsExternalTooltipHandler,
  destroyPltsExternalTooltip
} from "../electricity/pltsWeatherChart";
import type { WaterPm293DailyRunHoursPoint } from "../../services/water.service";

interface WaterPumpRunHoursChartProps {
  points: WaterPm293DailyRunHoursPoint[];
  monthIso: string;
  pumpRunning: boolean;
  isDark: boolean;
  loading?: boolean;
  language: "id" | "en";
  fillHeight?: boolean;
  totalMonthHours?: number;
  avgDailyHours?: number | null;
  totalMonthCycles?: number;
}

export function formatRunSecondsHms(totalSec: number, isEn = false): string {
  const s = Math.max(0, Math.round(totalSec));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (isEn) {
    if (hrs > 0) return `${hrs}h ${mins}m ${secs}s`;
    if (mins > 0) return `${mins}m ${secs}s`;
    return `${secs}s`;
  }
  if (hrs > 0) return `${hrs}j ${mins}m ${secs}d`;
  if (mins > 0) return `${mins}m ${secs}d`;
  return `${secs}d`;
}

export function formatRunSecondsHm(totalSec: number, isEn = false): string {
  const s = Math.max(0, Math.round(totalSec));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  if (isEn) {
    if (hrs > 0) return `${hrs}h ${mins}m`;
    return `${mins}m`;
  }
  if (hrs > 0) return `${hrs}j ${mins}m`;
  return `${mins}m`;
}

function WaterPumpRunHoursChart({
  points,
  monthIso,
  pumpRunning,
  isDark,
  loading = false,
  language,
  fillHeight = false,
  totalMonthHours,
  avgDailyHours,
  totalMonthCycles
}: WaterPumpRunHoursChartProps) {
  const isEn = language === "en";
  const isDarkRef = useRef(isDark);
  isDarkRef.current = isDark;
  const externalTooltipHandler = useMemo(() => createPltsExternalTooltipHandler(isDarkRef), []);
  useEffect(() => () => destroyPltsExternalTooltip(), []);

  const validCount = useMemo(
    () => points.filter((p) => p.runHours !== null && Number.isFinite(p.runHours)).length,
    [points]
  );

  const chartData = useMemo(() => {
    const datasetLabel = isEn ? "Run Hours / Day (h)" : "Run Hours per Hari (jam)";
    return {
      labels: points.map((p) => p.dayLabel),
      datasets: [
        {
          label: datasetLabel,
          data: points.map((p) => p.runHours),
          backgroundColor: points.map((p) => {
            if (p.isToday) {
              if (pumpRunning) {
                return isDark ? "rgba(16, 185, 129, 0.92)" : "rgba(5, 150, 105, 0.9)";
              }
              return isDark ? "rgba(56, 189, 248, 0.92)" : "rgba(14, 165, 233, 0.92)";
            }
            return isDark ? "rgba(20, 184, 166, 0.82)" : "rgba(13, 148, 136, 0.8)";
          }),
          hoverBackgroundColor: isDark ? "#2dd4bf" : "#0f766e",
          borderColor: points.map((p) =>
            p.isToday
              ? pumpRunning
                ? isDark
                  ? "#6ee7b7"
                  : "#047857"
                : isDark
                  ? "#7dd3fc"
                  : "#0369a1"
              : isDark
                ? "rgba(45, 212, 191, 0.35)"
                : "rgba(15, 118, 110, 0.25)"
          ),
          borderWidth: 1,
          borderRadius: { topLeft: 4, topRight: 4, bottomLeft: 0, bottomRight: 0 },
          maxBarThickness: fillHeight ? 30 : 18
        }
      ]
    };
  }, [points, pumpRunning, isDark, isEn, fillHeight]);

  const options = useMemo<ChartOptions<"bar">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 200 },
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
          enabled: false,
          external: externalTooltipHandler,
          filter: (item) => item.raw !== null && item.raw !== undefined,
          callbacks: {
            title: (items) => {
              const idx = items?.[0]?.dataIndex ?? -1;
              const pt = idx >= 0 ? points[idx] : null;
              if (!pt) return items?.[0]?.label || "";
              const tag = pt.isToday
                ? pumpRunning
                  ? " · LIVE RUN"
                  : isEn
                    ? " · Today"
                    : " · Hari Ini"
                : "";
              return `${pt.fullLabel}${tag}`;
            },
            label: (ctx) => {
              const idx = ctx.dataIndex;
              const pt = points[idx];
              const v = ctx.parsed.y;
              if (v === null || v === undefined || !pt) return "";
              const durationText = pt.isToday
                ? formatRunSecondsHms(pt.runSeconds, isEn)
                : formatRunSecondsHm(pt.runSeconds, isEn);
              return `${isEn ? "Run Duration" : "Durasi Operasi"}: ${durationText}`;
            },
            afterBody: (items) => {
              const idx = items?.[0]?.dataIndex ?? -1;
              const pt = idx >= 0 ? points[idx] : null;
              if (!pt || !pt.hasData) return [];
              const lines: string[] = [];
              lines.push(
                `${isEn ? "ON/OFF Cycles" : "Siklus ON/OFF"}: ${pt.cycles} ${isEn ? "cycles" : "siklus"}`
              );
              if (pt.energyKwh !== null && Number.isFinite(pt.energyKwh)) {
                lines.push(
                  `${isEn ? "Daily Energy" : "Energi Harian"}: ${pt.energyKwh.toLocaleString("id-ID", {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2
                  })} kWh`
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
              if (fillHeight) return pt.dayLabel;
              const dayNum = index + 1;
              if (dayNum === 1 || dayNum % 3 === 0 || dayNum === points.length) return pt.dayLabel;
              return "";
            }
          }
        },
        y: {
          beginAtZero: true,
          grace: "15%",
          title: {
            display: true,
            text: isEn ? "Run Hours (h/day)" : "Run Hours (jam/hari)",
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
            callback: (val) =>
              Number(val).toLocaleString("id-ID", { minimumFractionDigits: 0, maximumFractionDigits: 1 })
          }
        }
      }
    }),
    [isDark, points, pumpRunning, isEn, fillHeight, externalTooltipHandler]
  );

  const heightCls = fillHeight ? "flex-1 min-h-[340px]" : "h-[215px]";

  if (loading && validCount === 0) {
    return (
      <div className={`${heightCls} flex items-center justify-center text-xs font-bold text-[#47729f] dark:text-slate-400 animate-pulse`}>
        {isEn ? "Loading daily run hours..." : "Memuat grafik run hours harian..."}
      </div>
    );
  }

  if (validCount === 0) {
    return (
      <div className={`${heightCls} flex flex-col items-center justify-center text-center px-4`}>
        <p className="text-xs font-bold text-[#002b5c] dark:text-slate-300">
          {isEn
            ? `No DW-3 pump run hour logs for ${monthIso}`
            : `Belum ada rekaman run hours pompa DW-3 untuk bulan ${monthIso}`}
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full gap-2">
      <div className={`relative w-full ${heightCls}`}>
        <Bar key={`dw3-rh-${monthIso}-${fillHeight ? "lg" : "sm"}`} data={chartData} options={options} />
      </div>
      {(totalMonthHours !== undefined || avgDailyHours !== undefined) && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-slate-100 dark:border-slate-800/80 text-[10.5px] font-semibold text-slate-500 dark:text-slate-400">
          <span>
            {isEn ? `Month (${monthIso})` : `Total Bulan (${monthIso})`}:{" "}
            <strong className="font-mono text-teal-700 dark:text-teal-300">
              {formatRunSecondsHm((totalMonthHours ?? 0) * 3600, isEn)}
            </strong>
          </span>
          <div className="flex flex-wrap items-center gap-3">
            {avgDailyHours !== null && avgDailyHours !== undefined && (
              <span>
                {isEn ? "Avg/Day" : "Rata-rata"}:{" "}
                <strong className="font-mono text-slate-700 dark:text-slate-200">
                  {formatRunSecondsHm(avgDailyHours * 3600, isEn)}/{isEn ? "day" : "hari"}
                </strong>
              </span>
            )}
            {totalMonthCycles !== undefined && (
              <span>
                {isEn ? "Cycles" : "Siklus"}:{" "}
                <strong className="font-mono text-slate-700 dark:text-slate-200">{totalMonthCycles}×</strong>
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export default memo(WaterPumpRunHoursChart);
