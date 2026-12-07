import { useCallback, useEffect, useMemo, useState } from "react";
import { Chart, Line } from "react-chartjs-2";
import type { ChartData, ChartOptions } from "chart.js";
import "../../components/charts/chartjs";
import { useSystemStore } from "../../store/system.store";
import { useTranslation } from "../../i18n/useTranslation";
import {
  ManualDataBadge,
  ReportEditIconLink,
  StaticApiBadge,
  WaterSubNav,
  WaterZoomModal,
  ZoomExpandButton
} from "../../components/water/WaterShared";
import { formatIdNum, WATER_KPI_STATIC } from "../../data/waterMockupData";
import { fetchWaterEnpiSettings, type WaterEnpiSettings } from "../../services/water.service";

// Deterministic 30-day DW-3 daily SEC preview values (kWh/m³), ending at 0.536 today
const ENPI_DAILY_30D_SEC = [
  0.598, 0.594, 0.591, 0.586, 0.583, 0.576, 0.578, 0.582, 0.579, 0.577,
  0.575, 0.574, 0.576, 0.572, 0.570, 0.569, 0.566, 0.564, 0.562, 0.561,
  0.558, 0.554, 0.552, 0.551, 0.549, 0.548, 0.547, 0.545, 0.541, 0.536
];

// Deterministic 12-month SEC preview values (kWh/m³) Jan–Dec
const ENPI_MONTHLY_12M_SEC = [
  0.612, 0.601, 0.596, 0.588, 0.580, 0.571, 0.562, 0.557, 0.552, 0.546, 0.541, 0.536
];

const MONTH_LABELS_ID = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agt", "Sep", "Okt", "Nov", "Des"];
const MONTH_LABELS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// DW-3 only production & pump energy (DW-4 removed per user spec)
const DW3_PROD_M3 = WATER_KPI_STATIC.dw3TodayM3; // 732.4 m³
const DW3_ENERGY_KWH = 392.4;
const DW3_ACTUAL_SEC = Number((DW3_ENERGY_KWH / DW3_PROD_M3).toFixed(3)); // 0.536 kWh/m³

function buildLast30DayLabels(isEn: boolean): string[] {
  const months = isEn ? MONTH_LABELS_EN : MONTH_LABELS_ID;
  const now = new Date();
  const wibNow = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  const labels: string[] = [];
  for (let i = 29; i >= 0; i--) {
    const dt = new Date(wibNow.getTime() - i * 86400 * 1000);
    const dd = String(dt.getUTCDate()).padStart(2, "0");
    const mo = months[dt.getUTCMonth()];
    labels.push(`${dd} ${mo}`);
  }
  return labels;
}

function formatCalibrationDate(iso: string | null, isEn: boolean): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "-";
  const [y, m, d] = iso.split("-").map(Number);
  const months = isEn ? MONTH_LABELS_EN : MONTH_LABELS_ID;
  return `${String(d).padStart(2, "0")} ${months[m - 1] || m} ${y}`;
}

export default function WaterEnpiEnb() {
  const theme = useSystemStore((state) => state.theme);
  const isDark = theme === "dark";
  const { language } = useTranslation();
  const isEn = language === "en";

  const [settings, setSettings] = useState<WaterEnpiSettings | null>(null);
  const [zoomView, setZoomView] = useState<"daily" | "monthly" | null>(null);
  const [wibClock, setWibClock] = useState<string>(() =>
    new Date().toLocaleString(isEn ? "en-GB" : "id-ID", {
      timeZone: "Asia/Jakarta",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false
    })
  );

  const loadSettings = useCallback(async () => {
    try {
      const cfg = await fetchWaterEnpiSettings();
      setSettings(cfg);
    } catch {
      // keep null fallback
    }
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  useEffect(() => {
    const iv = setInterval(() => {
      setWibClock(
        new Date().toLocaleString(isEn ? "en-GB" : "id-ID", {
          timeZone: "Asia/Jakarta",
          day: "2-digit",
          month: "short",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: false
        })
      );
    }, 1000);
    return () => clearInterval(iv);
  }, [isEn]);

  const enbSec = settings?.enbSec ?? null;
  const targetSec = settings?.targetSec ?? null;

  // Compute smart Y-axis range that neatly accommodates actual SEC, user EnB & user Target SEC
  const yAxisBounds = useMemo(() => {
    const allVals = [
      ...ENPI_DAILY_30D_SEC,
      ...ENPI_MONTHLY_12M_SEC,
      ...(enbSec !== null ? [enbSec] : []),
      ...(targetSec !== null ? [targetSec] : [])
    ];
    const minVal = Math.min(...allVals);
    const maxVal = Math.max(...allVals);
    const min = Math.max(0, Math.floor((Math.min(minVal, 0.50) - 0.01) * 50) / 50);
    const max = Math.ceil((Math.max(maxVal, 0.70) + 0.01) * 50) / 50;
    return { min: Number(min.toFixed(2)), max: Number(max.toFixed(2)) };
  }, [enbSec, targetSec]);

  const dailyLabels = useMemo(() => buildLast30DayLabels(isEn), [isEn]);

  // ── Chart 1: Tren EnPI (SEC) Harian – 30 Hari Terakhir ────────────────────
  const dailyChartData = useMemo(() => {
    const datasets: any[] = [
      {
        label: isEn ? "Actual EnPI (SEC)" : "EnPI Aktual (SEC)",
        data: ENPI_DAILY_30D_SEC,
        borderColor: "#22c55e",
        backgroundColor: isDark ? "rgba(34, 197, 94, 0.14)" : "rgba(34, 197, 94, 0.16)",
        borderWidth: 2.4,
        pointRadius: 2.8,
        pointHoverRadius: 5,
        pointBackgroundColor: "#22c55e",
        tension: 0.25,
        fill: true
      }
    ];

    if (enbSec !== null) {
      datasets.push({
        label: `EnB = ${formatIdNum(enbSec, 3)}`,
        data: dailyLabels.map(() => enbSec),
        borderColor: "#eab308",
        backgroundColor: "#eab308",
        borderWidth: 2.2,
        borderDash: [7, 5],
        pointRadius: 0,
        pointHoverRadius: 0,
        fill: false
      });
    }

    if (targetSec !== null) {
      datasets.push({
        label: `Target = ${formatIdNum(targetSec, 3)}`,
        data: dailyLabels.map(() => targetSec),
        borderColor: "#06b6d4",
        backgroundColor: "#06b6d4",
        borderWidth: 2.2,
        borderDash: [6, 4],
        pointRadius: 0,
        pointHoverRadius: 0,
        fill: false
      });
    }

    return { labels: dailyLabels, datasets };
  }, [dailyLabels, enbSec, targetSec, isDark, isEn]);

  const dailyChartOptions = useMemo<ChartOptions<"line">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          position: "top",
          labels: {
            boxWidth: 16,
            boxHeight: 2.5,
            color: isDark ? "#cbd5e1" : "#334155",
            font: { size: 10.5, weight: "bold" }
          }
        },
        tooltip: {
          backgroundColor: isDark ? "#0f172a" : "#ffffff",
          titleColor: isDark ? "#f8fafc" : "#002b5c",
          bodyColor: isDark ? "#e2e8f0" : "#334155",
          borderColor: isDark ? "#334155" : "#acd3ff",
          borderWidth: 1,
          callbacks: {
            label: (ctx) => ` ${ctx.dataset.label}: ${formatIdNum(Number(ctx.parsed.y ?? 0), 3)} kWh/m³`
          }
        }
      },
      scales: {
        x: {
          grid: { color: isDark ? "rgba(51, 65, 85, 0.35)" : "rgba(172, 211, 255, 0.35)" },
          ticks: {
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 9.5, weight: "bold" },
            maxTicksLimit: 10,
            maxRotation: 0
          }
        },
        y: {
          min: yAxisBounds.min,
          max: yAxisBounds.max,
          ticks: {
            stepSize: 0.02,
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 9.5, weight: "bold" },
            callback: (val) => formatIdNum(Number(val), 2)
          },
          grid: { color: isDark ? "rgba(51, 65, 85, 0.35)" : "rgba(172, 211, 255, 0.35)" },
          title: {
            display: true,
            text: "SEC (kWh/m³)",
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 10, weight: "bold" }
          }
        }
      }
    }),
    [isDark, yAxisBounds]
  );

  // ── Chart 2: Perbandingan SEC Bulanan (kWh/m³) — Mixed Bar + Reference Lines ─
  const monthlyChartData = useMemo<ChartData<"bar" | "line">>(() => {
    const labels = isEn ? MONTH_LABELS_EN : MONTH_LABELS_ID;
    const datasets: ChartData<"bar" | "line">["datasets"] = [
      {
        type: "bar" as const,
        label: isEn ? "Actual SEC" : "SEC Aktual",
        data: ENPI_MONTHLY_12M_SEC,
        backgroundColor: isDark ? "rgba(34, 197, 94, 0.8)" : "rgba(22, 163, 74, 0.82)",
        hoverBackgroundColor: "#22c55e",
        borderRadius: 5,
        barPercentage: 0.65,
        order: 2
      }
    ];

    if (enbSec !== null) {
      datasets.push({
        type: "line" as const,
        label: `EnB (${formatIdNum(enbSec, 3)})`,
        data: labels.map(() => enbSec),
        borderColor: "#eab308",
        backgroundColor: "#eab308",
        borderWidth: 2.2,
        borderDash: [7, 5],
        pointRadius: 0,
        pointHoverRadius: 0,
        order: 1
      });
    }

    if (targetSec !== null) {
      datasets.push({
        type: "line" as const,
        label: `Target (${formatIdNum(targetSec, 3)})`,
        data: labels.map(() => targetSec),
        borderColor: "#06b6d4",
        backgroundColor: "#06b6d4",
        borderWidth: 2.2,
        borderDash: [6, 4],
        pointRadius: 0,
        pointHoverRadius: 0,
        order: 1
      });
    }

    return { labels, datasets };
  }, [enbSec, targetSec, isDark, isEn]);

  const monthlyChartOptions = useMemo<ChartOptions<"bar" | "line">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          position: "top",
          labels: {
            boxWidth: 14,
            boxHeight: 8,
            color: isDark ? "#cbd5e1" : "#334155",
            font: { size: 10.5, weight: "bold" }
          }
        },
        tooltip: {
          backgroundColor: isDark ? "#0f172a" : "#ffffff",
          titleColor: isDark ? "#f8fafc" : "#002b5c",
          bodyColor: isDark ? "#e2e8f0" : "#334155",
          borderColor: isDark ? "#334155" : "#acd3ff",
          borderWidth: 1,
          callbacks: {
            label: (ctx) => ` ${ctx.dataset.label}: ${formatIdNum(Number(ctx.parsed.y ?? 0), 3)} kWh/m³`
          }
        }
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { color: isDark ? "#94a3b8" : "#47729f", font: { size: 10, weight: "bold" } }
        },
        y: {
          min: yAxisBounds.min,
          max: yAxisBounds.max,
          ticks: {
            stepSize: 0.02,
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 9.5, weight: "bold" },
            callback: (val) => formatIdNum(Number(val), 2)
          },
          grid: { color: isDark ? "rgba(51, 65, 85, 0.35)" : "rgba(172, 211, 255, 0.35)" },
          title: {
            display: true,
            text: "SEC (kWh/m³)",
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 10, weight: "bold" }
          }
        }
      }
    }),
    [isDark, yAxisBounds]
  );

  // Instrument rows (DW-4 & Pressure Transmitter REMOVED per user spec)
  const instrumentRows = useMemo(
    () => [
      { name: "Flow Meter DW-3", status: "Online", note: "Normal" },
      { name: "Power Meter (DW-3)", status: "Online", note: "Normal" },
      { name: "Level Transmitter (Tank)", status: "Online", note: "Normal" }
    ],
    []
  );

  const calibrationText = useMemo(() => {
    if (!settings?.meterCalibrationDate) return "-";
    const formatted = formatCalibrationDate(settings.meterCalibrationDate, isEn);
    return isEn ? `Last: ${formatted}` : `Terakhir: ${formatted}`;
  }, [settings?.meterCalibrationDate, isEn]);

  return (
    <div className="space-y-4 pb-6">
      <WaterSubNav active="enpi" />

      {/* ═══════════ HEADER BANNER ═══════════ */}
      <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 px-4 py-3 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-9 h-9 rounded-xl bg-emerald-500/12 border border-emerald-400/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 3v3m0 12v3m9-9h-3M6 12H3m15.364 6.364l-2.121-2.121M8.757 8.757L6.636 6.636m11.728 0l-2.121 2.121M8.757 15.243l-2.121 2.121" />
              </svg>
            </span>
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-extrabold text-[#002b5c] dark:text-slate-100 tracking-tight truncate">
                {isEn ? "EnPI / EnB — WATER ENERGY PERFORMANCE" : "EnPI / EnB — KINERJA ENERGI AIR BAKU"}
              </h1>
              <p className="text-[11px] sm:text-xs font-medium text-[#47729f] dark:text-slate-400">
                {isEn
                  ? "Specific Energy Consumption (SEC), ISO 50001 Baseline (EnB), Target SEC & Deep Well DW-3 Instrumentation Status"
                  : "Specific Energy Consumption (SEC), Energy Baseline (EnB), Target SEC & Status Instrumen Deep Well DW-3"}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <StaticApiBadge compact />
            <ManualDataBadge compact />
            <ReportEditIconLink
              to="/air/laporan#enpi-config"
              label={isEn ? "Edit EnB / Target" : "Edit EnB / Target"}
            />
          </div>
        </div>
      </div>

      {/* ═══════════ ROW 1: 5 TOP KPI CARDS ("Perbaikan vs Baseline" REMOVED!) ═══════════ */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3">
        {/* KPI 1: EnPI Aktual (SEC) */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
              {isEn ? "Actual EnPI (SEC)" : "EnPI Aktual (SEC)"}
            </span>
            <span
              title={isEn ? "Static preview (sensor API pending)" : "Data statis (API sensor belum tersedia)"}
              className="w-2 h-2 rounded-full bg-amber-400 shrink-0"
            />
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 14l3-3m5 2a8 8 0 10-16 0" />
                <circle cx="12" cy="14" r="1.5" fill="currentColor" />
              </svg>
            </span>
            <div className="text-xl font-extrabold font-mono text-emerald-600 dark:text-emerald-400 leading-tight">
              {formatIdNum(DW3_ACTUAL_SEC, 3)} <span className="text-xs font-bold">kWh/m³</span>
            </div>
          </div>
          <div className="mt-2 text-[10.5px] font-mono font-semibold text-[#47729f] dark:text-slate-400">
            DW-3 ({formatIdNum(DW3_ENERGY_KWH, 1)} / {formatIdNum(DW3_PROD_M3, 1)})
          </div>
        </div>

        {/* KPI 2: Energy Baseline (EnB) — USER INPUT FROM /air/laporan */}
        <div className="rounded-xl border border-amber-300/80 dark:border-amber-700/50 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
              Energy Baseline (EnB)
            </span>
            <div className="flex items-center gap-1 shrink-0">
              <span
                title={isEn ? "User input from Water Report" : "Input manual user dari halaman Laporan"}
                className="w-2 h-2 rounded-full bg-emerald-500 shrink-0"
              />
              <ReportEditIconLink
                to="/air/laporan#enpi-config"
                title={isEn ? "Input Energy Baseline (EnB) in Report page" : "Isi Energy Baseline (EnB) di halaman Laporan"}
              />
            </div>
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <circle cx="12" cy="12" r="8" />
                <circle cx="12" cy="12" r="3" />
                <path strokeLinecap="round" d="M12 2v3M12 19v3M2 12h3M19 12h3" />
              </svg>
            </span>
            <div className="text-xl font-extrabold font-mono text-amber-600 dark:text-amber-400 leading-tight">
              {enbSec !== null ? (
                <>
                  {formatIdNum(enbSec, 3)} <span className="text-xs font-bold">kWh/m³</span>
                </>
              ) : (
                "-"
              )}
            </div>
          </div>
          <div className="mt-2 text-[10.5px] font-semibold text-[#47729f] dark:text-slate-400">
            {enbSec !== null
              ? isEn
                ? "Configured via Report"
                : "Diinput melalui Laporan"
              : isEn
                ? "Click edit icon to set in Report"
                : "Klik ikon edit untuk isi di Laporan"}
          </div>
        </div>

        {/* KPI 3: Target SEC — USER INPUT FROM /air/laporan */}
        <div className="rounded-xl border border-cyan-300/80 dark:border-cyan-700/50 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
              Target SEC
            </span>
            <div className="flex items-center gap-1 shrink-0">
              <span
                title={isEn ? "User input from Water Report" : "Input manual user dari halaman Laporan"}
                className="w-2 h-2 rounded-full bg-emerald-500 shrink-0"
              />
              <ReportEditIconLink
                to="/air/laporan#enpi-config"
                title={isEn ? "Input Target SEC in Report page" : "Isi Target SEC di halaman Laporan"}
              />
            </div>
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-cyan-500/12 text-cyan-600 dark:text-cyan-400 flex items-center justify-center shrink-0">
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <circle cx="12" cy="12" r="8" />
                <circle cx="12" cy="12" r="4" />
                <path strokeLinecap="round" d="M12 12l6-6" />
              </svg>
            </span>
            <div className="text-xl font-extrabold font-mono text-cyan-600 dark:text-cyan-400 leading-tight">
              {targetSec !== null ? (
                <>
                  {formatIdNum(targetSec, 3)} <span className="text-xs font-bold">kWh/m³</span>
                </>
              ) : (
                "-"
              )}
            </div>
          </div>
          <div className="mt-2 text-[10.5px] font-semibold text-[#47729f] dark:text-slate-400">
            {targetSec !== null
              ? isEn
                ? "Configured via Report"
                : "Diinput melalui Laporan"
              : isEn
                ? "Click edit icon to set in Report"
                : "Klik ikon edit untuk isi di Laporan"}
          </div>
        </div>

        {/* KPI 4: Produksi Air Hari Ini (DW-3 only) */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
              {isEn ? "Water Production Today" : "Produksi Air Hari Ini"}
            </span>
            <span
              title={isEn ? "Static preview (sensor API pending)" : "Data statis (API sensor belum tersedia)"}
              className="w-2 h-2 rounded-full bg-amber-400 shrink-0"
            />
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-sky-500/12 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
              <svg className="w-4.5 h-4.5" fill="currentColor" viewBox="0 0 24 24">
                <path d="M12 2.69l5.66 5.66a8 8 0 11-11.31 0z" />
              </svg>
            </span>
            <div className="text-xl font-extrabold font-mono text-[#002b5c] dark:text-white leading-tight">
              {formatIdNum(DW3_PROD_M3, 1)} <span className="text-xs font-bold">m³</span>
            </div>
          </div>
          <div className="mt-2 text-[10.5px] font-mono font-semibold text-[#47729f] dark:text-slate-400">
            Deep Well 3 (DW-3)
          </div>
        </div>

        {/* KPI 5: Konsumsi Listrik Hari Ini (DW-3 only) */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
              {isEn ? "Electricity Usage Today" : "Konsumsi Listrik Hari Ini"}
            </span>
            <span
              title={isEn ? "Static preview (sensor API pending)" : "Data statis (API sensor belum tersedia)"}
              className="w-2 h-2 rounded-full bg-amber-400 shrink-0"
            />
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
              <svg className="w-4.5 h-4.5" fill="currentColor" viewBox="0 0 24 24">
                <path d="M13 2L3 14h7l-1 8 10-12h-7l1-8z" />
              </svg>
            </span>
            <div className="text-xl font-extrabold font-mono text-[#002b5c] dark:text-white leading-tight">
              {formatIdNum(DW3_ENERGY_KWH, 1)} <span className="text-xs font-bold">kWh</span>
            </div>
          </div>
          <div className="mt-2 text-[10.5px] font-mono font-semibold text-[#47729f] dark:text-slate-400">
            Power Meter DW-3
          </div>
        </div>
      </section>

      {/* ═══════════ INFO NOTICE STRIP ═══════════ */}
      <div className="rounded-lg border border-[#acd3ff]/70 dark:border-slate-800 bg-[#f4f9ff] dark:bg-slate-900/60 px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] font-semibold text-[#47729f] dark:text-slate-300">
        <div className="flex items-center gap-2">
          <span className="w-4 h-4 rounded-full bg-[#1f6fb5]/15 text-[#1f6fb5] dark:text-sky-400 inline-flex items-center justify-center text-[10px] font-extrabold shrink-0">
            i
          </span>
          <span>
            {isEn
              ? "Note: Operational SEC figures are currently static preview until sensor APIs are connected; Energy Baseline (EnB), Target SEC & Meter Calibration are live user inputs from the Report page."
              : "Catatan: Angka operasional sensor saat ini menggunakan data preview statis hingga API terhubung; nilai Energy Baseline (EnB), Target SEC & Kalibrasi Meter bersumber dari input user di halaman Laporan."}
          </span>
        </div>
      </div>

      {/* ═══════════ ROW 2: DAILY 30D TREND + MONTHLY SEC COMPARISON CHARTS ═══════════ */}
      <section className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-stretch">
        {/* Left Chart: Tren EnPI (SEC) Harian – 30 Hari Terakhir */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-6 h-6 rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.3">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3 17l6-6 4 4 8-8" />
                </svg>
              </span>
              <h2 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                {isEn ? "Daily EnPI (SEC) Trend – Last 30 Days" : "Tren EnPI (SEC) Harian – 30 Hari Terakhir"}
              </h2>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <span className="px-2 py-0.5 rounded-md text-[10.5px] font-mono font-extrabold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/35">
                {isEn ? "Today" : "Hari Ini"}: {formatIdNum(DW3_ACTUAL_SEC, 3)} kWh/m³
              </span>
              <StaticApiBadge compact />
              <ZoomExpandButton onClick={() => setZoomView("daily")} />
            </div>
          </div>

          <div className="p-3.5 flex-1">
            <div className="h-[275px] w-full">
              <Line data={dailyChartData} options={dailyChartOptions} />
            </div>
          </div>
        </div>

        {/* Right Chart: Perbandingan SEC Bulanan (kWh/m³) */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-6 h-6 rounded-lg bg-[#1f6fb5]/15 text-[#1f6fb5] dark:text-sky-400 flex items-center justify-center shrink-0">
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.3">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M5 19V9m7 10V5m7 14v-7" />
                </svg>
              </span>
              <h2 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                {isEn ? "Monthly SEC Comparison (kWh/m³)" : "Perbandingan SEC Bulanan (kWh/m³)"}
              </h2>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <StaticApiBadge compact />
              <ZoomExpandButton onClick={() => setZoomView("monthly")} />
            </div>
          </div>

          <div className="p-3.5 flex-1">
            <div className="h-[275px] w-full">
              <Chart type="bar" data={monthlyChartData} options={monthlyChartOptions} />
            </div>
          </div>
        </div>
      </section>

      {/* ═══════════ ROW 3: BOTTOM 4 CARDS ("Energy Saving" REMOVED!) ═══════════ */}
      <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-12 gap-4 items-stretch">
        {/* Card 1 (3 cols): Kinerja Deep Well – SEC (DW-3 only, enlarged to fill card without Total row) */}
        <div className="xl:col-span-3 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
              {isEn ? "Deep Well SEC Performance" : "Kinerja Deep Well – SEC"}
            </h3>
            <StaticApiBadge compact />
          </div>

          <div className="p-3.5 flex-1 flex flex-col justify-between gap-3">
            {/* Unit Header Bar */}
            <div className="rounded-xl border border-[#acd3ff]/70 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/70 px-3.5 py-2.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-8 h-8 rounded-lg bg-[#1f6fb5]/15 text-[#1f6fb5] dark:text-sky-400 flex items-center justify-center shrink-0">
                  <svg className="w-4.5 h-4.5" fill="currentColor" viewBox="0 0 24 24">
                    <path d="M12 2.69l5.66 5.66a8 8 0 11-11.31 0z" />
                  </svg>
                </span>
                <div className="min-w-0">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-[#47729f] dark:text-slate-400">
                    {isEn ? "Active Source" : "Sumber Aktif"}
                  </div>
                  <div className="text-sm font-extrabold text-[#002b5c] dark:text-white leading-tight truncate">
                    Deep Well 3 (DW-3)
                  </div>
                </div>
              </div>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-500 text-white shrink-0">
                <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                RUN
              </span>
            </div>

            {/* Hero SEC Metric Box (Fills Vertical Space Cleanly) */}
            <div className="flex-1 rounded-xl border border-emerald-400/50 dark:border-emerald-700/50 bg-gradient-to-br from-emerald-50/90 via-emerald-50/40 to-teal-50/70 dark:from-emerald-950/45 dark:via-emerald-950/25 dark:to-slate-900 px-4 py-5 flex flex-col items-center justify-center text-center">
              <div className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                SEC (EnPI) — DW-3
              </div>
              <div className="mt-1.5 flex items-baseline justify-center gap-1.5">
                <span className="text-3xl sm:text-4xl font-extrabold font-mono text-emerald-600 dark:text-emerald-400 tracking-tight leading-none">
                  {formatIdNum(DW3_ACTUAL_SEC, 3)}
                </span>
                <span className="text-xs sm:text-sm font-extrabold font-mono text-emerald-700 dark:text-emerald-300">
                  kWh/m³
                </span>
              </div>
              <div className="mt-1.5 text-[10.5px] font-semibold text-[#47729f] dark:text-slate-400">
                {isEn ? "Specific Energy Consumption" : "Konsumsi Energi Spesifik"}
              </div>
            </div>

            {/* Bottom 2 Enlarged Source Parameter Cards */}
            <div className="grid grid-cols-2 gap-2.5">
              <div className="rounded-xl border border-sky-300/70 dark:border-sky-800/60 bg-sky-50/70 dark:bg-sky-950/30 px-3 py-2.5">
                <div className="text-[10.5px] font-bold text-[#1f6fb5] dark:text-sky-400">
                  {isEn ? "Water Production" : "Produksi Air"}
                </div>
                <div className="mt-1 font-mono text-base sm:text-lg font-extrabold text-[#002b5c] dark:text-white leading-tight">
                  {formatIdNum(DW3_PROD_M3, 1)}{" "}
                  <span className="text-xs font-bold text-[#47729f] dark:text-slate-400">m³</span>
                </div>
              </div>

              <div className="rounded-xl border border-amber-300/70 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/30 px-3 py-2.5">
                <div className="text-[10.5px] font-bold text-amber-700 dark:text-amber-400">
                  {isEn ? "Energy Usage" : "Konsumsi Energi"}
                </div>
                <div className="mt-1 font-mono text-base sm:text-lg font-extrabold text-[#002b5c] dark:text-white leading-tight">
                  {formatIdNum(DW3_ENERGY_KWH, 1)}{" "}
                  <span className="text-xs font-bold text-[#47729f] dark:text-slate-400">kWh</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Card 2 (3 cols): Rumus & Perhitungan */}
        <div className="xl:col-span-3 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex items-center justify-between gap-2">
            <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
              {isEn ? "Formulas & Calculation" : "Rumus & Perhitungan"}
            </h3>
          </div>

          <div className="p-3.5 flex-1 flex flex-col justify-center gap-3">
            {/* Formula 1: EnPI (SEC) */}
            <div className="rounded-xl border border-[#acd3ff]/70 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/70 p-3 text-center">
              <div className="text-[11px] font-extrabold text-[#1f6fb5] dark:text-sky-400 mb-1.5">
                EnPI (SEC) =
              </div>
              <div className="inline-flex flex-col items-center font-mono text-[11px] font-bold text-[#002b5c] dark:text-slate-100">
                <span className="px-2 pb-1 border-b border-[#002b5c]/40 dark:border-slate-500">
                  {isEn ? "Energy Consumption (kWh)" : "Konsumsi Energi (kWh)"}
                </span>
                <span className="px-2 pt-1">
                  {isEn ? "Water Production (m³)" : "Produksi Air (m³)"}
                </span>
              </div>
            </div>

            {/* Formula 2: Penghematan Relatif */}
            <div className="rounded-xl border border-[#acd3ff]/70 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/70 p-3 text-center">
              <div className="text-[11px] font-extrabold text-emerald-700 dark:text-emerald-400 mb-1.5">
                {isEn ? "Relative Saving (%) =" : "Penghematan Relatif (%) ="}
              </div>
              <div className="inline-flex items-center gap-2 font-mono text-[11px] font-bold text-[#002b5c] dark:text-slate-100">
                <div className="inline-flex flex-col items-center">
                  <span className="px-2 pb-1 border-b border-[#002b5c]/40 dark:border-slate-500">
                    (EnB − EnPI)
                  </span>
                  <span className="px-2 pt-1">EnB</span>
                </div>
                <span>× 100%</span>
              </div>
            </div>
          </div>
        </div>

        {/* Card 3 (3 cols): Energy Baseline (EnB) — USER INPUT VIA /air/laporan */}
        <div className="xl:col-span-3 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-1.5">
            <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
              Energy Baseline (EnB)
            </h3>
            <div className="flex items-center gap-1 shrink-0">
              <ManualDataBadge compact />
              <ReportEditIconLink
                to="/air/laporan#enpi-config"
                title={isEn ? "Edit Energy Baseline & Target SEC in Report" : "Edit Energy Baseline & Target SEC di Laporan"}
              />
            </div>
          </div>

          <div className="p-3 flex-1 flex flex-col justify-between text-[11px] divide-y divide-slate-100 dark:divide-slate-800/70">
            <div className="py-1.5 flex items-start justify-between gap-2">
              <span className="font-bold text-[#47729f] dark:text-slate-400 shrink-0">
                {isEn ? "Baseline Period" : "Periode Baseline"}
              </span>
              <span className="font-semibold text-right text-[#002b5c] dark:text-slate-200">
                {settings?.baselinePeriod || "Jan – Des 2025 (12 bulan)"}
              </span>
            </div>
            <div className="py-1.5 flex items-start justify-between gap-2">
              <span className="font-bold text-[#47729f] dark:text-slate-400 shrink-0">
                {isEn ? "Method" : "Metode Penetapan"}
              </span>
              <span className="font-semibold text-right text-[#002b5c] dark:text-slate-200">
                {settings?.baselineMethod || "Rata-rata tertimbang (SEC)"}
              </span>
            </div>
            <div className="py-1.5 flex items-start justify-between gap-2">
              <span className="font-bold text-[#47729f] dark:text-slate-400 shrink-0">
                {isEn ? "Relevant Variables" : "Variabel Relevan"}
              </span>
              <span className="font-medium text-right text-[#002b5c] dark:text-slate-300 leading-snug">
                {settings?.relevantVariables ||
                  "Jam operasi pompa, tekanan discharge, groundwater level, volume produksi"}
              </span>
            </div>
            <div className="py-1.5 flex items-center justify-between gap-2">
              <span className="font-bold text-[#47729f] dark:text-slate-400 shrink-0">
                {isEn ? "EnB Value (SEC)" : "Nilai EnB (SEC)"}
              </span>
              <div className="flex items-center gap-1.5">
                <span className="font-mono font-extrabold text-amber-600 dark:text-amber-400">
                  {enbSec !== null ? `${formatIdNum(enbSec, 3)} kWh/m³` : "-"}
                </span>
                <ReportEditIconLink to="/air/laporan#enpi-config" />
              </div>
            </div>
            <div className="py-1.5 flex items-center justify-between gap-2">
              <span className="font-bold text-[#47729f] dark:text-slate-400 shrink-0">Target SEC</span>
              <div className="flex items-center gap-1.5">
                <span className="font-mono font-extrabold text-cyan-600 dark:text-cyan-400">
                  {targetSec !== null ? `${formatIdNum(targetSec, 3)} kWh/m³` : "-"}
                </span>
                <ReportEditIconLink to="/air/laporan#enpi-config" />
              </div>
            </div>
            <div className="py-1.5 flex items-start justify-between gap-2">
              <span className="font-bold text-[#47729f] dark:text-slate-400 shrink-0">
                {isEn ? "Review Notes" : "Catatan Review"}
              </span>
              <span className="font-medium text-right text-[#47729f] dark:text-slate-400 leading-snug">
                {settings?.reviewNotes || "Dievaluasi minimal 1 kali/tahun atau bila ada perubahan signifikan."}
              </span>
            </div>
          </div>
        </div>

        {/* Card 4 (3 cols): Status Data & Instrumen (DW-4 & Pressure Transmitter REMOVED; Kalibrasi Meter = User Input + Edit Icon!) */}
        <div className="xl:col-span-3 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
              {isEn ? "Data & Instrument Status" : "Status Data & Instrumen"}
            </h3>
            <StaticApiBadge compact />
          </div>

          <div className="p-3 flex-1 flex flex-col justify-between gap-2.5">
            <div className="overflow-x-auto scrollbar-thin">
              <table className="w-full min-w-[250px] text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[#acd3ff]/60 dark:border-slate-800 text-[10.5px] font-bold text-[#47729f] dark:text-slate-400">
                    <th className="py-1.5 px-1.5 text-left">{isEn ? "Instrument / Data" : "Instrumen / Data"}</th>
                    <th className="py-1.5 px-1.5 text-center">Status</th>
                    <th className="py-1.5 px-1.5 text-right">{isEn ? "Note" : "Keterangan"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {instrumentRows.map((row) => (
                    <tr key={row.name} className="hover:bg-[#f8fbff] dark:hover:bg-slate-900/50">
                      <td className="py-2 px-1.5 font-bold text-[#002b5c] dark:text-slate-200 whitespace-nowrap">
                        {row.name}
                      </td>
                      <td className="py-2 px-1.5 text-center whitespace-nowrap">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                          {row.status}
                        </span>
                      </td>
                      <td className="py-2 px-1.5 text-right font-semibold text-[#47729f] dark:text-slate-300 whitespace-nowrap">
                        {row.note}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Metadata rows incl. User-Input Kalibrasi Meter with small link icon to /air/laporan#enpi-config */}
            <div className="pt-2 border-t border-[#acd3ff]/50 dark:border-slate-800 space-y-1.5 text-[11px]">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-[#47729f] dark:text-slate-400">
                  {isEn ? "Data Timestamp" : "Timestamp Data"}
                </span>
                <span className="font-mono font-bold text-[#002b5c] dark:text-slate-200 text-right">
                  {wibClock}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-[#47729f] dark:text-slate-400">
                  {isEn ? "Meter Calibration" : "Kalibrasi Meter"}
                </span>
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className="font-mono font-extrabold text-[#002b5c] dark:text-white truncate"
                    title={settings?.meterCalibrationNote || undefined}
                  >
                    {calibrationText}
                  </span>
                  <ReportEditIconLink
                    to="/air/laporan#enpi-config"
                    title={
                      isEn
                        ? "Input / update Meter Calibration date in Water Report"
                        : "Isi / ubah tanggal Kalibrasi Meter di halaman Laporan"
                    }
                  />
                </div>
              </div>

              {settings?.meterCalibrationNote && (
                <div className="text-[10px] text-right font-medium text-[#47729f] dark:text-slate-400 truncate">
                  {settings.meterCalibrationNote}
                </div>
              )}

              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-[#47729f] dark:text-slate-400">
                  {isEn ? "Data Completeness" : "Kelengkapan Data"}
                </span>
                <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-mono text-[10.5px] font-extrabold">
                  100,0 % ({isEn ? "Complete" : "Lengkap"})
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ═══════════ FULL-SCREEN ZOOM MODAL (DAILY / MONTHLY EnPI CHARTS) ═══════════ */}
      <WaterZoomModal
        open={zoomView !== null}
        onClose={() => setZoomView(null)}
        badge="static"
        title={
          zoomView === "daily"
            ? isEn
              ? "Daily EnPI (SEC) Trend – Last 30 Days"
              : "Tren EnPI (SEC) Harian – 30 Hari Terakhir"
            : isEn
              ? "Monthly SEC Comparison (kWh/m³)"
              : "Perbandingan SEC Bulanan (kWh/m³)"
        }
        subtitle={
          enbSec !== null || targetSec !== null
            ? `EnB: ${enbSec !== null ? `${formatIdNum(enbSec, 3)} kWh/m³` : "-"} • Target SEC: ${
                targetSec !== null ? `${formatIdNum(targetSec, 3)} kWh/m³` : "-"
              }`
            : isEn
              ? "Set EnB & Target SEC in Water Report to display reference lines"
              : "Isi EnB & Target SEC di halaman Laporan untuk menampilkan garis acuan"
        }
      >
        {zoomView === "daily" && (
          <div className="h-[62vh] min-h-[360px] w-full">
            <Line data={dailyChartData} options={dailyChartOptions} />
          </div>
        )}
        {zoomView === "monthly" && (
          <div className="h-[62vh] min-h-[360px] w-full">
            <Chart type="bar" data={monthlyChartData} options={monthlyChartOptions} />
          </div>
        )}
      </WaterZoomModal>
    </div>
  );
}
