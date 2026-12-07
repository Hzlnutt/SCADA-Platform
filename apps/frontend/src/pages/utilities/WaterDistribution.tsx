import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Bar, Doughnut, Line } from "react-chartjs-2";
import type { ChartOptions } from "chart.js";
import "../../components/charts/chartjs";
import { useSystemStore } from "../../store/system.store";
import { useTranslation } from "../../i18n/useTranslation";
import {
  ManualDataBadge,
  StaticApiBadge,
  WaterSubNav,
  WaterZoomModal,
  ZoomExpandButton
} from "../../components/water/WaterShared";
import {
  buildAutoMonthlyDailyTrend,
  buildAutoYtdConsumption,
  DIST_DIAGRAM_LIST1_SLOTS,
  DIST_DIAGRAM_LIST2_KEYS,
  DIST_DIAGRAM_PREVIEW_BY_KEY,
  DIST_DW3_PUMP,
  DIST_FLOWMETER_F1_PREVIEW,
  formatIdInt,
  formatIdNum,
  WATER_DIST_LINE_DEFS,
  WATER_DIST_LINE_MAP,
  WATER_KPI_STATIC,
  WATER_TANKS_STATIC
} from "../../data/waterMockupData";
import {
  fetchWaterDistributionDaily,
  getWibMonthIso,
  getWibTodayIso,
  getWibYearStr,
  type WaterDailyLineEntry,
  type WaterDailyReportPayload
} from "../../services/water.service";

const MONTH_LABELS_ID = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
const MONTH_LABELS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function DistNodeIcon({ id }: { id: string }) {
  if (id.includes("hydrant")) {
    return (
      <svg className="w-4 h-4 text-rose-500 shrink-0" fill="currentColor" viewBox="0 0 24 24">
        <path d="M12 2a3 3 0 00-3 3H7v2h10V5h-2a3 3 0 00-3-3zm-5 7H5v5h2v5H5v2h14v-2h-2v-5h2V9h-2V8H7v1zm3 2h4v4h-4v-4z" />
      </svg>
    );
  }
  if (id.includes("factory-1")) {
    return (
      <svg className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
        <path strokeLinecap="round" strokeLinejoin="round" d="M3 21h18M4 21V10l5 3V10l5 3V6h6v15" />
      </svg>
    );
  }
  if (id.includes("softener")) {
    return (
      <svg className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
        <rect x="4" y="4" width="6" height="16" rx="2" />
        <rect x="14" y="4" width="6" height="16" rx="2" />
      </svg>
    );
  }
  if (id.includes("sanitari")) {
    return (
      <svg className="w-4 h-4 text-cyan-600 dark:text-cyan-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
        <path strokeLinecap="round" strokeLinejoin="round" d="M4 11h11a3 3 0 013 3v1m-9-4V7m-3 0h6m6 11a1.5 1.5 0 11-3 0c0-1 1.5-2.5 1.5-2.5s1.5 1.5 1.5 2.5z" />
      </svg>
    );
  }
  if (id.includes("wfiu")) {
    return (
      <svg className="w-4 h-4 text-blue-600 dark:text-sky-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
        <rect x="5" y="4" width="14" height="16" rx="2" />
        <path strokeLinecap="round" d="M8 9h8M8 13h8M8 17h5" />
      </svg>
    );
  }
  if (id.includes("rw_")) {
    return (
      <svg className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
        <path strokeLinecap="round" strokeLinejoin="round" d="M12 3.25C12 3.25 6.5 9.8 6.5 14a5.5 5.5 0 1011 0C17.5 9.8 12 3.25 12 3.25z" />
        <path strokeLinecap="round" d="M9.5 14.5a2.5 2.5 0 002.5 2.5" />
      </svg>
    );
  }
  if (id.includes("csr")) {
    return (
      <svg className="w-4 h-4 text-slate-600 dark:text-sky-400 shrink-0" fill="currentColor" viewBox="0 0 24 24">
        <path d="M12 2.69l5.66 5.66a8 8 0 11-11.31 0z" />
      </svg>
    );
  }
  return (
    <svg className="w-4 h-4 text-[#1f6fb5] dark:text-sky-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
      <rect x="4" y="5" width="16" height="14" rx="2" />
      <path d="M9 5v14M15 5v14" />
    </svg>
  );
}

export default function WaterDistribution() {
  const theme = useSystemStore((state) => state.theme);
  const isDark = theme === "dark";
  const { language } = useTranslation();
  const isEn = language === "en";

  const todayIso = useMemo(() => getWibTodayIso(), []);
  const [selectedMonth, setSelectedMonth] = useState<string>(() => getWibMonthIso());
  const [selectedYear, setSelectedYear] = useState<string>(() => getWibYearStr());
  const [trendMode, setTrendMode] = useState<"summary" | "byLine">("summary");
  const [ytdChartMode, setYtdChartMode] = useState<"monthlyBar" | "donut">("monthlyBar");
  const [zoomView, setZoomView] = useState<"diagram" | "trend" | "ytd" | null>(null);
  const [diagramZoom, setDiagramZoom] = useState<number>(100);

  // ONLY "Distribution Consumption (Today)" card fetches manual user inputs from PostgreSQL
  const [todayReport, setTodayReport] = useState<WaterDailyReportPayload | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadTodayManualReport = useCallback(async () => {
    setLoadError(null);
    try {
      const data = await fetchWaterDistributionDaily(todayIso);
      setTodayReport(data);
    } catch (err: any) {
      setLoadError(
        err?.message ||
          (isEn ? "Failed to load today's manual report." : "Gagal memuat input laporan harian hari ini.")
      );
    }
  }, [todayIso, isEn]);

  useEffect(() => {
    void loadTodayManualReport();
  }, [loadTodayManualReport]);

  // Top KPI automatic metrics (DW-3, Factory 1 Tank-3, Factory 2 = DW-3 - Fact-1, Consumption Today & Yearly YTD)
  const dw3TodayM3 = WATER_KPI_STATIC.dw3TodayM3;
  const factory1TodayM3 = WATER_KPI_STATIC.factory1ConsumptionTodayM3;
  const factory2TodayM3 = Math.max(0, Number((dw3TodayM3 - factory1TodayM3).toFixed(1)));

  // Automatic Monthly Daily Trend (Point 4) & Automatic Yearly YTD Consumption (Point 5)
  const autoMonthlyTrend = useMemo(() => buildAutoMonthlyDailyTrend(selectedMonth), [selectedMonth]);
  const autoYtd = useMemo(
    () => buildAutoYtdConsumption(selectedYear, selectedMonth),
    [selectedYear, selectedMonth]
  );

  // Real DB user-input map strictly for the "Distribution Consumption (Today)" card
  const todayEntryMap = useMemo(() => {
    const map = new Map<string, WaterDailyLineEntry>();
    if (todayReport?.entries) {
      for (const e of todayReport.entries) {
        map.set(e.lineKey, e);
      }
    }
    return map;
  }, [todayReport]);

  const todayUserTotalM3 = todayReport?.totalConsumptionM3 ?? null;

  // ── Chart 1 (Point 4): Automatic Daily Trend across Selected Month (1 day per point, 1 month range) ──
  const dailyTrendData = useMemo(() => {
    const days = autoMonthlyTrend.days;
    const labels = days.map((d) => d.dayLabel);

    if (trendMode === "summary") {
      return {
        labels,
        datasets: [
          {
            label: isEn ? "Total Daily (m³)" : "Total Harian (m³)",
            data: days.map((d) => d.totalM3),
            borderColor: "#1f6fb5",
            backgroundColor: isDark ? "rgba(14, 165, 233, 0.16)" : "rgba(31, 111, 181, 0.14)",
            borderWidth: 2.3,
            pointRadius: 2.4,
            pointHoverRadius: 4.5,
            tension: 0.28,
            fill: true
          },
          {
            label: "Factory 1 (m³)",
            data: days.map((d) => d.factory1M3),
            borderColor: "#10b981",
            backgroundColor: "#10b981",
            borderWidth: 1.9,
            pointRadius: 2.1,
            pointHoverRadius: 4.5,
            tension: 0.28,
            fill: false
          },
          {
            label: "Factory 2 (m³)",
            data: days.map((d) => d.factory2M3),
            borderColor: "#06b6d4",
            backgroundColor: "#06b6d4",
            borderWidth: 1.9,
            pointRadius: 2.1,
            pointHoverRadius: 4.5,
            tension: 0.28,
            fill: false
          }
        ]
      };
    }

    return {
      labels,
      datasets: WATER_DIST_LINE_DEFS.map((def) => ({
        label: def.label,
        data: days.map((d) => d.byLine[def.lineKey] ?? 0),
        borderColor: def.color,
        backgroundColor: def.color,
        borderWidth: 1.7,
        pointRadius: 1.8,
        pointHoverRadius: 4,
        tension: 0.25,
        fill: false
      }))
    };
  }, [autoMonthlyTrend, trendMode, isDark, isEn]);

  const dailyTrendOptions = useMemo<ChartOptions<"line">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          position: "top",
          labels: {
            boxWidth: 8,
            boxHeight: 8,
            usePointStyle: true,
            pointStyle: "circle",
            padding: 8,
            color: isDark ? "#cbd5e1" : "#334155",
            font: { size: 9.5, weight: "bold" }
          }
        },
        tooltip: {
          backgroundColor: isDark ? "#0f172a" : "#ffffff",
          titleColor: isDark ? "#f8fafc" : "#002b5c",
          bodyColor: isDark ? "#e2e8f0" : "#334155",
          borderColor: isDark ? "#334155" : "#acd3ff",
          borderWidth: 1,
          callbacks: {
            title: (items) => {
              const idx = items[0]?.dataIndex;
              const dayObj = idx !== undefined ? autoMonthlyTrend.days[idx] : undefined;
              return dayObj ? `${isEn ? "Date" : "Tanggal"}: ${dayObj.date}` : "";
            },
            label: (ctx) => ` ${ctx.dataset.label}: ${formatIdNum(Number(ctx.parsed.y ?? 0), 1)} m³`
          }
        }
      },
      scales: {
        x: {
          grid: { color: isDark ? "rgba(51, 65, 85, 0.3)" : "rgba(172, 211, 255, 0.35)" },
          ticks: {
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 9, weight: "bold" },
            autoSkip: false,
            maxRotation: 0
          },
          title: {
            display: true,
            text: isEn ? `Day of Month (${selectedMonth})` : `Tanggal (${selectedMonth})`,
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 10, weight: "bold" }
          }
        },
        y: {
          beginAtZero: true,
          ticks: {
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 10, weight: "bold" }
          },
          grid: { color: isDark ? "rgba(51, 65, 85, 0.35)" : "rgba(172, 211, 255, 0.35)" },
          title: {
            display: true,
            text: isEn ? "Consumption (m³/day)" : "Konsumsi (m³/hari)",
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 10, weight: "bold" }
          }
        }
      }
    }),
    [isDark, isEn, selectedMonth, autoMonthlyTrend]
  );

  // ── Chart 2A (Point 5): Automatic Monthly YTD Bar Chart (Jan–Dec, stacked Factory 2 + Factory 1) ──
  const ytdMonthlyBarData = useMemo(() => {
    const labels = isEn ? MONTH_LABELS_EN : MONTH_LABELS_ID;
    return {
      labels,
      datasets: [
        {
          label: "Factory 2 (m³)",
          data: autoYtd.monthlyTotals.map((b) => b.factory2M3),
          backgroundColor: "#0ea5e9",
          borderRadius: 4
        },
        {
          label: "Factory 1 (m³)",
          data: autoYtd.monthlyTotals.map((b) => b.factory1M3),
          backgroundColor: "#10b981",
          borderRadius: 4
        }
      ]
    };
  }, [autoYtd, isEn]);

  const ytdMonthlyBarOptions = useMemo<ChartOptions<"bar">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          position: "top",
          labels: {
            boxWidth: 10,
            boxHeight: 10,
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
            title: (items) => `${items[0]?.label || ""} ${selectedYear}`,
            label: (ctx) => ` ${ctx.dataset.label}: ${formatIdNum(Number(ctx.parsed.y ?? 0), 1)} m³`,
            footer: (items) => {
              const total = items.reduce((acc, it) => acc + Number(it.parsed.y ?? 0), 0);
              return `Total: ${formatIdNum(total, 1)} m³`;
            }
          }
        }
      },
      scales: {
        x: {
          stacked: true,
          grid: { display: false },
          ticks: { color: isDark ? "#94a3b8" : "#47729f", font: { size: 10, weight: "bold" } }
        },
        y: {
          stacked: true,
          beginAtZero: true,
          grid: { color: isDark ? "rgba(51, 65, 85, 0.35)" : "rgba(172, 211, 255, 0.35)" },
          ticks: { color: isDark ? "#94a3b8" : "#47729f", font: { size: 10, weight: "bold" } },
          title: {
            display: true,
            text: isEn ? "Monthly Total (m³)" : "Total Bulanan (m³)",
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 10, weight: "bold" }
          }
        }
      }
    }),
    [isDark, isEn, selectedYear]
  );

  // ── Chart 2B (Point 5): Automatic YTD Donut Proportion across all 15 lines (incl. RW-1.3 & RW-2) ──
  const ytdDonutData = useMemo(
    () => ({
      labels: autoYtd.byLine.map((d) => d.label),
      datasets: [
        {
          data: autoYtd.byLine.map((d) => d.totalM3),
          backgroundColor: autoYtd.byLine.map((d) => d.color),
          borderColor: isDark ? "#020617" : "#ffffff",
          borderWidth: 2,
          hoverOffset: 4
        }
      ]
    }),
    [autoYtd, isDark]
  );

  const ytdDonutOptions = useMemo<ChartOptions<"doughnut">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      cutout: "66%",
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: isDark ? "#0f172a" : "#ffffff",
          titleColor: isDark ? "#f8fafc" : "#002b5c",
          bodyColor: isDark ? "#e2e8f0" : "#334155",
          borderColor: isDark ? "#334155" : "#acd3ff",
          borderWidth: 1,
          callbacks: {
            label: (ctx) => {
              const item = autoYtd.byLine[ctx.dataIndex];
              if (!item) return "";
              return ` ${item.label}: ${formatIdNum(item.totalM3, 1)} m³ (${formatIdNum(item.sharePct, 1)}%)`;
            }
          }
        }
      }
    }),
    [autoYtd, isDark]
  );

  const yearOptions = useMemo(() => {
    const cur = Number(getWibYearStr());
    return [String(cur), String(cur - 1), String(cur - 2)];
  }, []);

  // ── Point 2: Revised Water Distribution Flow Diagram (Automatic Preview Values) ──
  // - DW-4 REMOVED (DW-3 only)
  // - List 1: 9 cards (8 consumption lines incl. RW-1.3 + empty title-only Factory-1 pipeline card)
  // - After Factory-1 Tank: Flowmeter card before List 2
  // - List 2: 7 cards (incl. RW-2)
  const renderFlowDiagramGrid = (scalePct = 100) => {
    const scale = scalePct / 100;
    const list1YCenters = [23, 77, 131, 185, 239, 293, 347, 401, 455];
    const list2YCenters = [23, 77, 131, 185, 239, 293, 347];

    return (
      <div className="overflow-x-auto scrollbar-thin">
        <div className="min-w-[1280px] flex justify-center rounded-xl border border-[#acd3ff]/60 dark:border-slate-800 bg-[#fbfdff] dark:bg-slate-900/50 p-4 sm:p-5">
          <div
            className="mx-auto w-fit transition-transform duration-150 origin-top"
            style={
              scale !== 1
                ? { transform: `scale(${scale})`, marginBottom: `${Math.max(0, (scale - 1) * 480)}px` }
                : undefined
            }
          >
            {/* 9-Column Centered Horizontal Distribution Flow Grid */}
            <div className="grid grid-cols-[188px_44px_298px_64px_138px_36px_136px_40px_278px] items-center">
              {/* COL 1: Tank-1, Tank-2 & Single DW Pump DW-3 (DW-4 REMOVED!) */}
              <div className="flex flex-col justify-between gap-3.5">
                {/* Tank-1 */}
                <div className="rounded-xl border border-amber-300/80 dark:border-amber-700/60 bg-gradient-to-b from-amber-50/90 to-amber-100/70 dark:from-amber-950/40 dark:to-amber-900/25 p-3 shadow-xs text-center">
                  <div className="flex items-center justify-center gap-1.5 text-xs font-extrabold text-[#002b5c] dark:text-amber-200">
                    <span className="w-3 h-3 rounded-sm bg-sky-500/80 inline-block" />
                    <span>{WATER_TANKS_STATIC.tank1.name}</span>
                  </div>
                  <div className="mt-1 text-2xl font-extrabold font-mono text-amber-600 dark:text-amber-400">
                    {WATER_TANKS_STATIC.tank1.levelPct}%
                  </div>
                  <div className="text-[11px] font-mono font-bold text-[#47729f] dark:text-slate-300">
                    {formatIdInt(WATER_TANKS_STATIC.tank1.capacityL)} L
                  </div>
                  <div className="text-[10px] font-mono font-semibold text-[#47729f] dark:text-slate-400">
                    ({formatIdInt(WATER_TANKS_STATIC.tank1.volumeL)} L)
                  </div>
                </div>

                {/* Tank-2 */}
                <div className="rounded-xl border border-emerald-300/80 dark:border-emerald-700/60 bg-gradient-to-b from-emerald-50/90 to-emerald-100/70 dark:from-emerald-950/40 dark:to-emerald-900/25 p-3 shadow-xs text-center">
                  <div className="flex items-center justify-center gap-1.5 text-xs font-extrabold text-[#002b5c] dark:text-emerald-200">
                    <span className="w-3 h-3 rounded-sm bg-sky-500/80 inline-block" />
                    <span>{WATER_TANKS_STATIC.tank2.name}</span>
                  </div>
                  <div className="mt-1 text-2xl font-extrabold font-mono text-emerald-600 dark:text-emerald-400">
                    {WATER_TANKS_STATIC.tank2.levelPct}%
                  </div>
                  <div className="text-[11px] font-mono font-bold text-[#47729f] dark:text-slate-300">
                    {formatIdInt(WATER_TANKS_STATIC.tank2.capacityL)} L
                  </div>
                  <div className="text-[10px] font-mono font-semibold text-[#47729f] dark:text-slate-400">
                    ({formatIdInt(WATER_TANKS_STATIC.tank2.volumeL)} L)
                  </div>
                </div>

                {/* Upward Feed Connector from DW-3 ONLY */}
                <div className="flex items-center justify-center -my-1.5 text-sky-500">
                  <svg className="w-5 h-6" viewBox="0 0 20 24" fill="none">
                    <path d="M10 22V6" stroke="currentColor" strokeWidth="2.2" strokeDasharray="3 2" />
                    <path d="M5.5 8.5L10 2l4.5 6.5h-9z" fill="currentColor" />
                  </svg>
                </div>

                {/* Single DW Pump DW-3 Card (DW-4 removed) */}
                <div className="rounded-xl border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-900 p-2.5 text-center shadow-2xs">
                  <div className="flex items-center justify-between gap-1.5 mb-1">
                    <span className="text-[10px] font-bold text-[#47729f] dark:text-slate-400">DW Pump</span>
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[9.5px] font-extrabold">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                      {DIST_DW3_PUMP.status}
                    </span>
                  </div>
                  <div className="text-sm font-extrabold text-[#002b5c] dark:text-white">{DIST_DW3_PUMP.label}</div>
                  <div className="mt-1 text-[10.5px] font-mono font-bold text-[#1f6fb5] dark:text-sky-400">
                    {formatIdNum(DIST_DW3_PUMP.flowLpm, 1)} L/min
                  </div>
                  <div className="text-[10.5px] font-mono font-extrabold text-[#002b5c] dark:text-slate-200">
                    {formatIdNum(DIST_DW3_PUMP.dailyM3, 1)} m³{" "}
                    <span className="font-sans text-[9px] font-semibold text-slate-400">
                      ({isEn ? "Today" : "Hari Ini"})
                    </span>
                  </div>
                </div>
              </div>

              {/* COL 2: SVG CONNECTOR 1 — Tanks -> 9-Card Manifold */}
              <div className="h-[478px] flex items-center justify-center">
                <svg width="44" height="478" viewBox="0 0 44 478" fill="none" className="text-sky-500">
                  <path d="M0 80H15V228H0" stroke="currentColor" strokeWidth="2.6" fill="none" />
                  <path d="M15 23V455" stroke="currentColor" strokeWidth="2.6" />
                  {list1YCenters.map((y) => (
                    <g key={y}>
                      <path d={`M15 ${y}H37`} stroke="currentColor" strokeWidth="2.1" />
                      <path d={`M34 ${y - 4}L42 ${y}L34 ${y + 4}Z`} fill="currentColor" />
                    </g>
                  ))}
                </svg>
              </div>

              {/* COL 3: List 1 — 9 Items (8 Factory 2 Consumption Lines incl. RW-1.3 + Empty Factory-1 Pipeline Card) */}
              <div className="space-y-2">
                {DIST_DIAGRAM_LIST1_SLOTS.map((slot) => {
                  if (slot.kind === "pipeline") {
                    // Empty title-only Factory-1 pipeline card (per Point 2)
                    return (
                      <div
                        key={slot.id}
                        className="h-[46px] rounded-xl border-2 border-amber-400/90 dark:border-amber-500/75 bg-amber-50/75 dark:bg-amber-950/30 px-3 shadow-2xs flex items-center justify-between gap-2"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <DistNodeIcon id="factory-1" />
                          <span className="text-xs font-extrabold text-[#002b5c] dark:text-amber-200 tracking-wide truncate">
                            {slot.label}
                          </span>
                        </div>
                        <span className="text-[9.5px] font-extrabold uppercase tracking-wider text-amber-700 dark:text-amber-300">
                          Pipeline →
                        </span>
                      </div>
                    );
                  }

                  const def = WATER_DIST_LINE_MAP.get(slot.lineKey)!;
                  const pv = DIST_DIAGRAM_PREVIEW_BY_KEY[slot.lineKey];
                  const isDanger = def.accent === "danger";
                  const cardCls = isDanger
                    ? "border-rose-300/80 dark:border-rose-700/60 bg-white dark:bg-slate-900"
                    : "border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-900";
                  const pillCls = isDanger
                    ? "bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300"
                    : "bg-emerald-50 dark:bg-emerald-950/35 text-emerald-700 dark:text-emerald-300";

                  return (
                    <div
                      key={def.lineKey}
                      className={`h-[46px] rounded-xl border ${cardCls} overflow-hidden shadow-2xs flex items-stretch justify-between`}
                    >
                      <div className="px-2.5 py-1 flex items-center gap-2 min-w-0 flex-1">
                        <DistNodeIcon id={def.lineKey} />
                        <div className="min-w-0">
                          <div className="text-xs font-extrabold text-[#002b5c] dark:text-slate-100 leading-tight truncate">
                            {def.shortLabel}
                          </div>
                          <div className="text-[9.5px] font-mono font-bold text-[#1f6fb5] dark:text-sky-400 whitespace-nowrap">
                            {formatIdNum(pv.flowLpm, 1)} L/min{" "}
                            <span className="text-slate-300 dark:text-slate-600">|</span>{" "}
                            {formatIdNum(pv.flowM3h, 2)} m³/h
                          </div>
                        </div>
                      </div>

                      <div className={`px-2.5 py-1 text-right flex flex-col justify-center shrink-0 min-w-[92px] ${pillCls}`}>
                        <div className="text-[8.5px] font-bold opacity-85 leading-none">
                          {isEn ? "Today Usage" : "Konsumsi Hari Ini"}
                        </div>
                        <div className="mt-0.5 text-xs font-extrabold font-mono leading-tight whitespace-nowrap">
                          {formatIdNum(pv.dailyM3, 1)} m³
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* COL 4: SVG CONNECTOR 2 — Orange Dashed PIPELINE from Factory-1 (y=347) -> Factory-1 Tank (y=239) */}
              <div className="h-[478px] relative flex items-center justify-center">
                <svg width="64" height="478" viewBox="0 0 64 478" fill="none" className="text-amber-500">
                  <path
                    d="M0 347H30V239H55"
                    stroke="currentColor"
                    strokeWidth="2.8"
                    strokeDasharray="6 4"
                    fill="none"
                  />
                  <path d="M51 234L62 239L51 244Z" fill="currentColor" />
                </svg>
                <span className="absolute top-[208px] left-1 px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[8.5px] font-extrabold tracking-wider">
                  PIPELINE
                </span>
              </div>

              {/* COL 5: Factory-1 Tank */}
              <div className="flex flex-col items-center justify-center">
                <div className="w-full rounded-xl border border-emerald-300/90 dark:border-emerald-700/60 bg-gradient-to-b from-emerald-50/90 to-cyan-50/90 dark:from-emerald-950/40 dark:to-cyan-950/35 p-3 shadow-sm text-center">
                  <div className="flex items-center justify-center gap-1.5 text-xs font-extrabold text-[#002b5c] dark:text-emerald-200">
                    <span className="w-3 h-3 rounded-sm bg-sky-500/80 inline-block" />
                    <span>Factory-1 Tank</span>
                  </div>
                  <div className="mt-1.5 text-3xl font-extrabold font-mono text-emerald-600 dark:text-emerald-400">
                    {WATER_TANKS_STATIC.tank3.levelPct}%
                  </div>
                  <div className="mt-1 text-[11px] font-mono font-bold text-[#47729f] dark:text-slate-300">
                    {formatIdInt(WATER_TANKS_STATIC.tank3.capacityL)} L
                  </div>
                  <div className="text-[10px] font-mono font-semibold text-[#47729f] dark:text-slate-400">
                    ({formatIdInt(WATER_TANKS_STATIC.tank3.volumeL)} L)
                  </div>
                </div>
              </div>

              {/* COL 6: SVG CONNECTOR 3a — Factory-1 Tank -> Flowmeter */}
              <div className="flex items-center justify-center text-sky-500">
                <svg width="36" height="24" viewBox="0 0 36 24" fill="none">
                  <path d="M0 12H27" stroke="currentColor" strokeWidth="2.6" />
                  <path d="M24 7L34 12L24 17Z" fill="currentColor" />
                </svg>
              </div>

              {/* COL 7 (NEW!): FLOWMETER CARD between Factory-1 Tank & List 2 */}
              <div className="flex flex-col items-center justify-center">
                <div className="w-full rounded-xl border-2 border-[#1f6fb5]/65 dark:border-sky-500/60 bg-gradient-to-b from-[#eef6ff] to-white dark:from-sky-950/50 dark:to-slate-900 p-3 shadow-sm text-center">
                  <div className="mx-auto w-9 h-9 rounded-full bg-[#1f6fb5]/15 dark:bg-sky-500/20 border border-[#1f6fb5]/40 text-[#1f6fb5] dark:text-sky-300 flex items-center justify-center">
                    <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                      <circle cx="12" cy="12" r="8" />
                      <path strokeLinecap="round" d="M12 12l3.5-3.5M8.5 16h7" />
                    </svg>
                  </div>
                  <div className="mt-1.5 text-xs font-extrabold text-[#002b5c] dark:text-white tracking-wide">
                    Flowmeter
                  </div>
                  <div className="text-[9.5px] font-bold text-[#47729f] dark:text-slate-400">
                    Factory-1 Main
                  </div>
                  <div className="mt-1.5 pt-1.5 border-t border-[#acd3ff]/60 dark:border-slate-800 space-y-0.5">
                    <div className="text-[9.5px] font-mono font-bold text-[#1f6fb5] dark:text-sky-400 whitespace-nowrap">
                      {formatIdNum(DIST_FLOWMETER_F1_PREVIEW.flowLpm, 1)} L/min
                    </div>
                    <div className="text-[9.5px] font-mono font-semibold text-[#47729f] dark:text-slate-400">
                      ({formatIdNum(DIST_FLOWMETER_F1_PREVIEW.flowM3h, 2)} m³/h)
                    </div>
                    <div className="font-mono text-xs font-extrabold text-emerald-600 dark:text-emerald-400">
                      {formatIdNum(DIST_FLOWMETER_F1_PREVIEW.todayM3, 1)} m³
                    </div>
                  </div>
                </div>
              </div>

              {/* COL 8: SVG CONNECTOR 3b — Flowmeter -> 7 Factory-1 Sub-Distribution Lines */}
              <div className="h-[370px] flex items-center justify-center">
                <svg width="40" height="370" viewBox="0 0 40 370" fill="none" className="text-sky-500">
                  <path d="M0 185H14" stroke="currentColor" strokeWidth="2.4" strokeDasharray="4 3" />
                  <path d="M14 23V347" stroke="currentColor" strokeWidth="2.2" strokeDasharray="4 3" />
                  {list2YCenters.map((y) => (
                    <g key={y}>
                      <path d={`M14 ${y}H32`} stroke="currentColor" strokeWidth="2" strokeDasharray="4 3" />
                      <path d={`M30 ${y - 4}L38 ${y}L30 ${y + 4}Z`} fill="currentColor" />
                    </g>
                  ))}
                </svg>
              </div>

              {/* COL 9: List 2 — 7 Factory-1 Sub-Lines (incl. NEW RW-2!) */}
              <div className="space-y-2">
                {DIST_DIAGRAM_LIST2_KEYS.map((lineKey) => {
                  const def = WATER_DIST_LINE_MAP.get(lineKey)!;
                  const pv = DIST_DIAGRAM_PREVIEW_BY_KEY[lineKey];
                  const isDanger = def.accent === "danger";
                  const isAmber = def.accent === "amber";

                  const borderCls = isDanger
                    ? "border-rose-300/80 dark:border-rose-700/60"
                    : isAmber
                      ? "border-amber-300/85 dark:border-amber-600/70"
                      : "border-[#acd3ff] dark:border-slate-700";

                  const pillCls = isDanger
                    ? "bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300"
                    : isAmber
                      ? "bg-amber-50 dark:bg-amber-950/35 text-amber-700 dark:text-amber-300"
                      : "bg-emerald-50 dark:bg-emerald-950/35 text-emerald-700 dark:text-emerald-300";

                  return (
                    <div
                      key={def.lineKey}
                      className={`h-[46px] rounded-xl border ${borderCls} bg-white dark:bg-slate-900 overflow-hidden shadow-2xs flex items-stretch justify-between`}
                    >
                      <div className="px-2.5 py-1 flex items-center gap-2 min-w-0 flex-1">
                        <DistNodeIcon id={def.lineKey} />
                        <div className="min-w-0">
                          <div className="text-xs font-extrabold text-[#002b5c] dark:text-slate-100 leading-tight truncate">
                            {def.shortLabel}
                          </div>
                          <div className="text-[9.5px] font-mono font-bold text-[#1f6fb5] dark:text-sky-400 whitespace-nowrap">
                            {formatIdNum(pv.flowLpm, 1)} L/min{" "}
                            <span className="text-slate-300 dark:text-slate-600">|</span>{" "}
                            {formatIdNum(pv.flowM3h, 2)} m³/h
                          </div>
                        </div>
                      </div>

                      <div className={`px-2.5 py-1 text-right flex flex-col justify-center shrink-0 min-w-[88px] ${pillCls}`}>
                        <div className="text-[8.5px] font-bold opacity-85 leading-none">
                          {isEn ? "Today Usage" : "Konsumsi Hari Ini"}
                        </div>
                        <div className="mt-0.5 text-xs font-extrabold font-mono leading-tight whitespace-nowrap">
                          {formatIdNum(pv.dailyM3, 1)} m³
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  };

  const factory2TableEntries = useMemo(
    () => WATER_DIST_LINE_DEFS.filter((d) => d.group === "factory2"),
    []
  );
  const factory1TableEntries = useMemo(
    () => WATER_DIST_LINE_DEFS.filter((d) => d.group === "factory1"),
    []
  );

  return (
    <div className="space-y-4 pb-6">
      <WaterSubNav active="distribution" />

      {/* ═══════════ HEADER BANNER ═══════════ */}
      <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 px-4 py-3 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-9 h-9 rounded-xl bg-sky-500/12 border border-sky-400/40 text-[#1f6fb5] dark:text-sky-400 flex items-center justify-center shrink-0">
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <circle cx="5" cy="12" r="2.2" />
                <circle cx="19" cy="6" r="2.2" />
                <circle cx="19" cy="18" r="2.2" />
                <path strokeLinecap="round" d="M7.2 12H13m0 0l3.8-4.8M13 12l3.8 4.8" />
              </svg>
            </span>
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-extrabold text-[#002b5c] dark:text-slate-100 tracking-tight truncate">
                {isEn ? "SCADA WATER DISTRIBUTION" : "SCADA DISTRIBUSI AIR"}
              </h1>
              <p className="text-[11px] sm:text-xs font-medium text-[#47729f] dark:text-slate-400">
                {isEn
                  ? "Distribution Network, Daily Flow Trend, YTD Consumption & Manual Distribution Table"
                  : "Diagram Distribusi Air, Trend Harian Bulanan, Konsumsi YTD & Tabel Input Distribusi"}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <StaticApiBadge />
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/35">
              <span className="w-2 h-2 rounded-full bg-emerald-500" />
              {isEn ? "System Normal" : "Sistem Normal"}
            </span>
          </div>
        </div>
      </div>

      {loadError && (
        <div className="rounded-xl border border-rose-300 dark:border-rose-800/70 bg-rose-50 dark:bg-rose-950/30 px-4 py-2.5 text-xs font-bold text-rose-700 dark:text-rose-300 flex items-center justify-between gap-2">
          <span>{loadError}</span>
          <button
            type="button"
            onClick={() => void loadTodayManualReport()}
            className="px-2.5 py-1 rounded-md bg-rose-600 text-white text-[11px] font-extrabold cursor-pointer"
          >
            {isEn ? "Retry" : "Coba Lagi"}
          </button>
        </div>
      )}

      {/* ═══════════ ROW 1: 5 TOP KPI CARDS (REVISED ORDER PER POINT 1 — ACHIEVEMENT REMOVED) ═══════════ */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3">
        {/* KPI 1: Total Production */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
              {isEn ? "Total Production" : "Total Produksi"}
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
            <div className="min-w-0">
              <div className="text-xl font-extrabold font-mono text-emerald-600 dark:text-emerald-400 leading-tight">
                {formatIdNum(dw3TodayM3, 1)} <span className="text-xs font-bold">m³</span>
              </div>
              <div className="mt-0.5 text-[10.5px] font-mono font-bold text-[#47729f] dark:text-slate-400 leading-tight">
                {formatIdInt(dw3TodayM3 * 1000)} L
              </div>
            </div>
          </div>
          <div className="mt-2 text-[10.5px] font-mono font-semibold text-[#47729f] dark:text-slate-400">
            Deep Well 3 (DW-3)
          </div>
        </div>

        {/* KPI 2: Factory 1 */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
              Factory 1
            </span>
            <span
              title={isEn ? "Static preview (sensor API pending)" : "Data statis (API sensor belum tersedia)"}
              className="w-2 h-2 rounded-full bg-amber-400 shrink-0"
            />
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <svg className="w-4.5 h-4.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <ellipse cx="12" cy="6" rx="7" ry="2.5" />
                <path d="M5 6v12c0 1.38 3.13 2.5 7 2.5s7-1.12 7-2.5V6" />
                <path d="M5 13c0 1.38 3.13 2.5 7 2.5s7-1.12 7-2.5" />
              </svg>
            </span>
            <div className="min-w-0">
              <div className="text-xl font-extrabold font-mono text-[#002b5c] dark:text-slate-100 leading-tight">
                {formatIdNum(factory1TodayM3, 1)} <span className="text-xs font-bold">m³</span>
              </div>
              <div className="mt-0.5 text-[10.5px] font-mono font-bold text-emerald-600 dark:text-emerald-400 leading-tight">
                {formatIdInt(factory1TodayM3 * 1000)} L
              </div>
            </div>
          </div>
          <div className="mt-2 text-[10.5px] font-mono font-semibold text-[#47729f] dark:text-slate-400">
            Tank-3 • Level {WATER_TANKS_STATIC.tank3.levelPct}%
          </div>
        </div>

        {/* KPI 3: Factory 2 */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
              Factory 2
            </span>
            <span
              title={isEn ? "Calculated: DW-3 Today − Factory 1 (Tank-3)" : "Dihitung: Total DW-3 − Factory 1 (Tank-3)"}
              className="w-2 h-2 rounded-full bg-amber-400 shrink-0"
            />
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-cyan-500/12 text-cyan-600 dark:text-cyan-400 flex items-center justify-center shrink-0">
              <svg className="w-4.5 h-4.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <ellipse cx="12" cy="6" rx="7" ry="2.5" />
                <path d="M5 6v12c0 1.38 3.13 2.5 7 2.5s7-1.12 7-2.5V6" />
                <path d="M5 10.5c0 1.38 3.13 2.5 7 2.5s7-1.12 7-2.5" />
              </svg>
            </span>
            <div className="min-w-0">
              <div className="text-xl font-extrabold font-mono text-[#002b5c] dark:text-slate-100 leading-tight">
                {formatIdNum(factory2TodayM3, 1)} <span className="text-xs font-bold">m³</span>
              </div>
              <div className="mt-0.5 text-[10.5px] font-mono font-bold text-cyan-600 dark:text-cyan-400 leading-tight">
                {formatIdInt(factory2TodayM3 * 1000)} L
              </div>
            </div>
          </div>
          <div className="mt-2 text-[10.5px] font-mono font-semibold text-[#47729f] dark:text-slate-400">
            Tank-1 ({WATER_TANKS_STATIC.tank1.levelPct}%) & Tank-2 ({WATER_TANKS_STATIC.tank2.levelPct}%)
          </div>
        </div>

        {/* KPI 4: Konsumsi Hari Ini (Automatic) */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
              {isEn ? "Consumption Today" : "Konsumsi Hari Ini"}
            </span>
            <span
              title={isEn ? "Static preview (sensor API pending)" : "Data statis (API sensor belum tersedia)"}
              className="w-2 h-2 rounded-full bg-amber-400 shrink-0"
            />
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-blue-500/12 text-[#1f6fb5] dark:text-sky-400 flex items-center justify-center shrink-0">
              <svg className="w-4.5 h-4.5" fill="currentColor" viewBox="0 0 24 24">
                <path d="M12 2.69l5.66 5.66a8 8 0 11-11.31 0z" />
              </svg>
            </span>
            <div className="min-w-0">
              <div className="text-xl font-extrabold font-mono text-[#002b5c] dark:text-white leading-tight">
                {formatIdNum(dw3TodayM3, 1)} <span className="text-xs font-bold">m³</span>
              </div>
              <div className="mt-0.5 text-[10.5px] font-mono font-bold text-[#1f6fb5] dark:text-sky-400 leading-tight">
                {formatIdInt(dw3TodayM3 * 1000)} L
              </div>
            </div>
          </div>
          <div className="mt-2 text-[10.5px] font-semibold text-[#47729f] dark:text-slate-400">
            {isEn ? "Factory 1 + Factory 2 (Today)" : "Total Factory 1 + Factory 2"}
          </div>
        </div>

        {/* KPI 5: Konsumsi Tahun Ini (YTD — Automatic) */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
              {isEn ? "Yearly Consumption (YTD)" : "Konsumsi Tahun Ini"}
            </span>
            <span
              title={isEn ? "Static preview (sensor API pending)" : "Data statis (API sensor belum tersedia)"}
              className="w-2 h-2 rounded-full bg-amber-400 shrink-0"
            />
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-indigo-500/12 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
              <svg className="w-4.5 h-4.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <rect x="3" y="4" width="18" height="17" rx="2" />
                <path strokeLinecap="round" d="M8 2v4M16 2v4M3 10h18" />
              </svg>
            </span>
            <div className="min-w-0">
              <div className="text-xl font-extrabold font-mono text-[#002b5c] dark:text-white leading-tight">
                {formatIdNum(autoYtd.totalYtdM3, 1)} <span className="text-xs font-bold">m³</span>
              </div>
              <div className="mt-0.5 text-[10.5px] font-mono font-bold text-indigo-600 dark:text-indigo-400 leading-tight">
                {formatIdInt(autoYtd.totalYtdM3 * 1000)} L
              </div>
            </div>
          </div>
          <div className="mt-2 text-[10.5px] font-semibold text-[#47729f] dark:text-slate-400">
            {isEn ? `Cumulative YTD ${selectedYear}` : `Akumulasi YTD ${selectedYear}`}
          </div>
        </div>
      </section>

      {/* ═══════════ ROW 2: FULL WATER DISTRIBUTION FLOW DIAGRAM (REVISED PER POINT 2) ═══════════ */}
      <section className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden">
        <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-6 h-6 rounded-lg bg-[#1f6fb5]/15 text-[#1f6fb5] dark:text-sky-400 flex items-center justify-center shrink-0">
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h10" />
              </svg>
            </span>
            <h2 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
              {isEn ? "Water Distribution Flow Diagram" : "Flow Diagram Distribusi Air"}
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <StaticApiBadge compact />
            <ZoomExpandButton
              onClick={() => {
                setDiagramZoom(100);
                setZoomView("diagram");
              }}
            />
          </div>
        </div>

        <div className="p-3 sm:p-4">
          {renderFlowDiagramGrid(100)}
        </div>
      </section>

      {/* ═══════════ ROW 3: DISTRIBUTION CONSUMPTION TODAY (MANUAL USER INPUT ONLY) + AUTOMATIC DAILY MONTHLY TREND ═══════════ */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* LEFT (5 cols): Distribution Consumption (Today) — STRICTLY Manual User Input from /air/laporan */}
        <div className="xl:col-span-5 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <h3 className="text-xs sm:text-sm font-extrabold uppercase tracking-wide text-[#002b5c] dark:text-slate-100 truncate">
                {isEn ? "Distribution Consumption (Today)" : "Konsumsi Distribusi (Hari Ini)"}
              </h3>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <ManualDataBadge compact />
              <Link
                to={`/air/laporan?date=${todayIso}`}
                className="px-2.5 py-0.5 rounded-md text-[10.5px] font-extrabold bg-[#1f6fb5] hover:bg-[#185a96] text-white transition"
              >
                {isEn ? "+ Input Report" : "+ Input Laporan"}
              </Link>
            </div>
          </div>

          <div className="p-3 flex-1 flex flex-col">
            <div className="overflow-x-auto scrollbar-thin flex-1">
              <table className="w-full min-w-[440px] text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[#acd3ff]/60 dark:border-slate-800 text-[10.5px] font-bold text-[#47729f] dark:text-slate-400">
                    <th className="py-2 px-1.5 text-center w-8">No</th>
                    <th className="py-2 px-2 text-left">{isEn ? "Distribution Line" : "Jalur Distribusi"}</th>
                    <th className="py-2 px-1.5 text-right">Flow (L/min)</th>
                    <th className="py-2 px-1.5 text-right">Flow (m³/h)</th>
                    <th className="py-2 px-1.5 text-right">{isEn ? "Usage (m³)" : "Konsumsi (m³)"}</th>
                    <th className="py-2 px-1.5 text-right">% Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {/* Factory 2 Group Header */}
                  <tr className="bg-[#eef6ff]/90 dark:bg-slate-900/80">
                    <td colSpan={6} className="py-1.5 px-2 text-[10px] font-extrabold uppercase tracking-wider text-[#1f6fb5] dark:text-sky-400">
                      Factory 2 — {isEn ? "Main Manifold (8 Lines incl. RW-1.3)" : "Jalur Utama (8 Jalur incl. RW-1.3)"}
                    </td>
                  </tr>
                  {factory2TableEntries.map((def) => {
                    const row = todayEntryMap.get(def.lineKey);
                    return (
                      <tr key={def.lineKey} className="hover:bg-[#f8fbff] dark:hover:bg-slate-900/50">
                        <td className="py-1.5 px-1.5 text-center font-mono text-[#47729f] dark:text-slate-400">
                          {def.no}
                        </td>
                        <td className="py-1.5 px-2 font-bold text-[#002b5c] dark:text-slate-100 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1.5">
                            <span className="w-2 h-2 rounded-xs shrink-0" style={{ backgroundColor: def.color }} />
                            <span>{def.label}</span>
                          </span>
                        </td>
                        <td className="py-1.5 px-1.5 text-right font-mono font-semibold text-[#47729f] dark:text-slate-300">
                          {row && row.flowLpm !== null ? formatIdNum(row.flowLpm, 1) : "-"}
                        </td>
                        <td className="py-1.5 px-1.5 text-right font-mono font-semibold text-[#47729f] dark:text-slate-300">
                          {row && row.flowM3h !== null ? formatIdNum(row.flowM3h, 2) : "-"}
                        </td>
                        <td className="py-1.5 px-1.5 text-right font-mono font-extrabold text-[#002b5c] dark:text-white">
                          {row && row.consumptionM3 !== null ? formatIdNum(row.consumptionM3, 1) : "-"}
                        </td>
                        <td className="py-1.5 px-1.5 text-right font-mono font-bold text-[#1f6fb5] dark:text-sky-400">
                          {row && row.pctTotal !== null ? `${formatIdNum(row.pctTotal, 1)}%` : "-"}
                        </td>
                      </tr>
                    );
                  })}

                  {/* Factory 1 Group Header */}
                  <tr className="bg-emerald-50/90 dark:bg-emerald-950/35">
                    <td colSpan={6} className="py-1.5 px-2 text-[10px] font-extrabold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                      Factory 1 — {isEn ? "After Flowmeter (7 Lines incl. RW-2)" : "Setelah Flowmeter (7 Jalur incl. RW-2)"}
                    </td>
                  </tr>
                  {factory1TableEntries.map((def) => {
                    const row = todayEntryMap.get(def.lineKey);
                    return (
                      <tr key={def.lineKey} className="hover:bg-[#f8fbff] dark:hover:bg-slate-900/50">
                        <td className="py-1.5 px-1.5 text-center font-mono text-[#47729f] dark:text-slate-400">
                          {def.no}
                        </td>
                        <td className="py-1.5 px-2 font-bold text-[#002b5c] dark:text-slate-100 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1.5">
                            <span className="w-2 h-2 rounded-xs shrink-0" style={{ backgroundColor: def.color }} />
                            <span>{def.label}</span>
                          </span>
                        </td>
                        <td className="py-1.5 px-1.5 text-right font-mono font-semibold text-[#47729f] dark:text-slate-300">
                          {row && row.flowLpm !== null ? formatIdNum(row.flowLpm, 1) : "-"}
                        </td>
                        <td className="py-1.5 px-1.5 text-right font-mono font-semibold text-[#47729f] dark:text-slate-300">
                          {row && row.flowM3h !== null ? formatIdNum(row.flowM3h, 2) : "-"}
                        </td>
                        <td className="py-1.5 px-1.5 text-right font-mono font-extrabold text-[#002b5c] dark:text-white">
                          {row && row.consumptionM3 !== null ? formatIdNum(row.consumptionM3, 1) : "-"}
                        </td>
                        <td className="py-1.5 px-1.5 text-right font-mono font-bold text-[#1f6fb5] dark:text-sky-400">
                          {row && row.pctTotal !== null ? `${formatIdNum(row.pctTotal, 1)}%` : "-"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="bg-[#1f6fb5] dark:bg-sky-900/75 text-white font-extrabold">
                    <td colSpan={2} className="py-2 px-2 rounded-bl-lg">
                      {isEn ? "Total Distribution" : "Total Distribusi"}
                    </td>
                    <td className="py-2 px-1.5 text-right font-mono">
                      {todayReport?.totalFlowLpm !== null && todayReport?.totalFlowLpm !== undefined
                        ? formatIdNum(todayReport.totalFlowLpm, 1)
                        : "-"}
                    </td>
                    <td className="py-2 px-1.5 text-right font-mono">
                      {todayReport?.totalFlowM3h !== null && todayReport?.totalFlowM3h !== undefined
                        ? formatIdNum(todayReport.totalFlowM3h, 2)
                        : "-"}
                    </td>
                    <td className="py-2 px-1.5 text-right font-mono">
                      {todayUserTotalM3 !== null ? formatIdNum(todayUserTotalM3, 1) : "-"}
                    </td>
                    <td className="py-2 px-1.5 text-right font-mono rounded-br-lg">
                      {todayUserTotalM3 !== null && todayUserTotalM3 > 0 ? "100,0%" : "-"}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        </div>

        {/* RIGHT (7 cols): Automatic Daily Distribution Flow Trend — Range Per Month (POINT 4) */}
        <div className="xl:col-span-7 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <h3 className="text-xs sm:text-sm font-extrabold uppercase tracking-wide text-[#002b5c] dark:text-slate-100 truncate">
                {isEn ? "Distribution Flow Trend (Daily / Month)" : "Trend Distribusi Air (Per Hari / Bulan)"}
              </h3>
              <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-[#e8f3ff] dark:bg-sky-950/60 text-[#1f6fb5] dark:text-sky-300 border border-[#acd3ff] dark:border-sky-800/60 whitespace-nowrap">
                {isEn ? "Daily • 1 Month Range" : "Per Hari • Range 1 Bulan"}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <div className="inline-flex rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5 text-[10.5px] font-bold">
                <button
                  type="button"
                  onClick={() => setTrendMode("summary")}
                  className={`px-2 py-0.5 rounded-md cursor-pointer transition ${
                    trendMode === "summary"
                      ? "bg-[#1f6fb5] text-white"
                      : "text-[#47729f] dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                  }`}
                >
                  {isEn ? "Total & Factory" : "Total & Factory"}
                </button>
                <button
                  type="button"
                  onClick={() => setTrendMode("byLine")}
                  className={`px-2 py-0.5 rounded-md cursor-pointer transition ${
                    trendMode === "byLine"
                      ? "bg-[#1f6fb5] text-white"
                      : "text-[#47729f] dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                  }`}
                >
                  {isEn ? "Per Line" : "Per Jalur"}
                </button>
              </div>
              <input
                type="month"
                value={selectedMonth}
                onChange={(e) => {
                  const val = e.target.value;
                  if (/^\d{4}-\d{2}$/.test(val)) {
                    setSelectedMonth(val);
                    setSelectedYear(val.slice(0, 4));
                  }
                }}
                className="rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-0.5 text-[11px] font-mono font-bold text-[#002b5c] dark:text-white focus:border-[#1f6fb5] focus:outline-none"
              />
              <StaticApiBadge compact />
              <ZoomExpandButton onClick={() => setZoomView("trend")} />
            </div>
          </div>

          <div className="p-3.5 flex-1 flex flex-col justify-between gap-3">
            {/* Monthly summary strip */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="rounded-lg border border-[#acd3ff]/60 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 px-3 py-2">
                <div className="text-[10px] font-bold text-[#47729f] dark:text-slate-400">
                  {isEn ? `Total (${selectedMonth})` : `Total Bulan (${selectedMonth})`}
                </div>
                <div className="mt-0.5 font-mono text-sm font-extrabold text-[#002b5c] dark:text-white">
                  {formatIdNum(autoMonthlyTrend.totalMonthM3, 1)} m³
                </div>
              </div>
              <div className="rounded-lg border border-[#acd3ff]/60 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 px-3 py-2">
                <div className="text-[10px] font-bold text-[#47729f] dark:text-slate-400">
                  {isEn ? "Daily Average" : "Rata-Rata Harian"}
                </div>
                <div className="mt-0.5 font-mono text-sm font-extrabold text-[#1f6fb5] dark:text-sky-400">
                  {formatIdNum(autoMonthlyTrend.totalMonthM3 / autoMonthlyTrend.daysInMonth, 1)} m³/hari
                </div>
              </div>
              <div className="rounded-lg border border-[#acd3ff]/60 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 px-3 py-2">
                <div className="text-[10px] font-bold text-[#47729f] dark:text-slate-400">
                  {isEn ? "Interval & Range" : "Interval & Rentang"}
                </div>
                <div className="mt-0.5 text-xs font-extrabold text-emerald-600 dark:text-emerald-400">
                  {autoMonthlyTrend.daysInMonth} {isEn ? "Days (Daily Auto)" : "Hari (Otomatis Per Hari)"}
                </div>
              </div>
            </div>

            <div className="flex-1 min-h-[340px] w-full">
              <Line data={dailyTrendData} options={dailyTrendOptions} />
            </div>
          </div>
        </div>
      </section>

      {/* ═══════════ ROW 4: TOTAL CONSUMPTION (AUTOMATIC YTD — MONTHLY PER YEAR + 15-LINE BREAKDOWN INCL. RW-1.3 & RW-2) ═══════════ */}
      <section className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden">
        <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <h3 className="text-xs sm:text-sm font-extrabold uppercase tracking-wide text-[#002b5c] dark:text-slate-100 truncate">
              {isEn ? `Total Consumption (YTD ${selectedYear})` : `Total Konsumsi (YTD ${selectedYear})`}
            </h3>
            <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-[#e8f3ff] dark:bg-sky-950/60 text-[#1f6fb5] dark:text-sky-300 border border-[#acd3ff] dark:border-sky-800/60 whitespace-nowrap">
              {isEn ? "Monthly • Yearly Range (YTD)" : "Per Bulan • Range 1 Tahun (YTD)"}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <div className="inline-flex rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5 text-[10.5px] font-bold">
              <button
                type="button"
                onClick={() => setYtdChartMode("monthlyBar")}
                className={`px-2.5 py-0.5 rounded-md cursor-pointer transition ${
                  ytdChartMode === "monthlyBar"
                    ? "bg-[#1f6fb5] text-white"
                    : "text-[#47729f] dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                }`}
              >
                {isEn ? "Monthly Bar (Jan–Dec)" : "Bar Bulanan (Jan–Des)"}
              </button>
              <button
                type="button"
                onClick={() => setYtdChartMode("donut")}
                className={`px-2.5 py-0.5 rounded-md cursor-pointer transition ${
                  ytdChartMode === "donut"
                    ? "bg-[#1f6fb5] text-white"
                    : "text-[#47729f] dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                }`}
              >
                {isEn ? "Line Donut (YTD)" : "Donut Jalur (YTD)"}
              </button>
            </div>
            <select
              value={selectedYear}
              onChange={(e) => {
                const yr = e.target.value;
                setSelectedYear(yr);
                if (!selectedMonth.startsWith(yr)) {
                  setSelectedMonth(`${yr}-${selectedMonth.slice(5, 7)}`);
                }
              }}
              className="rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] font-mono font-extrabold text-[#002b5c] dark:text-white focus:border-[#1f6fb5] focus:outline-none"
            >
              {yearOptions.map((yr) => (
                <option key={yr} value={yr}>
                  YTD {yr}
                </option>
              ))}
            </select>
            <StaticApiBadge compact />
            <ZoomExpandButton onClick={() => setZoomView("ytd")} />
          </div>
        </div>

        <div className="p-4 space-y-4">
          {/* Top Summary Strip inside Total Consumption YTD */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-xl border border-[#acd3ff]/70 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/70 px-3.5 py-2.5">
              <div className="text-[10.5px] font-bold text-[#47729f] dark:text-slate-400">
                {isEn ? `Selected Month (${selectedMonth})` : `Konsumsi Bulan Ini (${selectedMonth})`}
              </div>
              <div className="mt-0.5 text-base sm:text-lg font-extrabold font-mono text-[#002b5c] dark:text-white">
                {formatIdNum(autoYtd.selectedMonthTotalM3, 1)} m³
              </div>
            </div>
            <div className="rounded-xl border border-indigo-300/70 dark:border-indigo-800/60 bg-indigo-50/70 dark:bg-indigo-950/30 px-3.5 py-2.5">
              <div className="text-[10.5px] font-bold text-indigo-700 dark:text-indigo-400">
                {isEn ? `Total YTD (${selectedYear})` : `Total YTD (${selectedYear})`}
              </div>
              <div className="mt-0.5 text-base sm:text-lg font-extrabold font-mono text-indigo-900 dark:text-indigo-200">
                {formatIdNum(autoYtd.totalYtdM3, 1)} m³
              </div>
            </div>
            <div className="rounded-xl border border-sky-300/70 dark:border-sky-800/60 bg-sky-50/70 dark:bg-sky-950/30 px-3.5 py-2.5">
              <div className="text-[10.5px] font-bold text-[#1f6fb5] dark:text-sky-400">
                Factory 2 YTD (incl. RW-1.3)
              </div>
              <div className="mt-0.5 text-base sm:text-lg font-extrabold font-mono text-[#002b5c] dark:text-sky-200">
                {formatIdNum(autoYtd.factory2YtdM3, 1)} m³
              </div>
            </div>
            <div className="rounded-xl border border-emerald-300/70 dark:border-emerald-800/60 bg-emerald-50/70 dark:bg-emerald-950/30 px-3.5 py-2.5">
              <div className="text-[10.5px] font-bold text-emerald-700 dark:text-emerald-400">
                Factory 1 YTD (incl. RW-2)
              </div>
              <div className="mt-0.5 text-base sm:text-lg font-extrabold font-mono text-emerald-800 dark:text-emerald-200">
                {formatIdNum(autoYtd.factory1YtdM3, 1)} m³
              </div>
            </div>
          </div>

          {/* Main Split: Left Chart (Monthly Bar OR Donut) + Right 15-Line YTD Breakdown (incl. RW-1.3 & RW-2) */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-center">
            {/* Chart Area */}
            <div className="lg:col-span-6">
              {ytdChartMode === "monthlyBar" ? (
                <div className="h-[290px] w-full">
                  <Bar data={ytdMonthlyBarData} options={ytdMonthlyBarOptions} />
                </div>
              ) : (
                <div className="relative h-[290px] max-w-[300px] mx-auto flex items-center justify-center">
                  <Doughnut data={ytdDonutData} options={ytdDonutOptions} />
                  <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none text-center px-3">
                    <div className="text-lg font-extrabold font-mono text-[#002b5c] dark:text-white leading-tight">
                      {formatIdNum(autoYtd.totalYtdM3, 1)}
                    </div>
                    <div className="text-[10.5px] font-bold text-[#47729f] dark:text-slate-400">
                      m³ (YTD {selectedYear})
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* 15-Line YTD Breakdown List (Factory 2 incl. RW-1.3 & Factory 1 incl. RW-2) */}
            <div className="lg:col-span-6 grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* Factory 2 Breakdown (8 lines incl. RW-1.3) */}
              <div className="rounded-xl border border-[#acd3ff]/70 dark:border-slate-800 bg-[#f8fbff]/80 dark:bg-slate-900/60 p-3">
                <div className="text-[10.5px] font-extrabold uppercase tracking-wider text-[#1f6fb5] dark:text-sky-400 pb-1.5 mb-2 border-b border-[#acd3ff]/50 dark:border-slate-800">
                  Factory 2 — YTD (8 {isEn ? "Lines" : "Jalur"})
                </div>
                <div className="space-y-1.5 text-[11px]">
                  {autoYtd.byLine
                    .filter((item) => item.group === "factory2")
                    .map((item) => (
                      <div key={item.lineKey} className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="w-2.5 h-2.5 rounded-xs shrink-0" style={{ backgroundColor: item.color }} />
                          <span className="font-bold text-[#002b5c] dark:text-slate-200 truncate">
                            {item.label}
                          </span>
                        </div>
                        <div className="font-mono font-bold text-[#002b5c] dark:text-slate-100 whitespace-nowrap">
                          {formatIdNum(item.totalM3, 1)} m³{" "}
                          <span className="text-[10px] text-[#47729f] dark:text-slate-400">
                            ({formatIdNum(item.sharePct, 1)}%)
                          </span>
                        </div>
                      </div>
                    ))}
                </div>
              </div>

              {/* Factory 1 Breakdown (7 lines incl. RW-2) */}
              <div className="rounded-xl border border-emerald-300/70 dark:border-emerald-900/60 bg-emerald-50/40 dark:bg-emerald-950/20 p-3">
                <div className="text-[10.5px] font-extrabold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 pb-1.5 mb-2 border-b border-emerald-200/70 dark:border-emerald-900/60">
                  Factory 1 — YTD (7 {isEn ? "Lines" : "Jalur"})
                </div>
                <div className="space-y-1.5 text-[11px]">
                  {autoYtd.byLine
                    .filter((item) => item.group === "factory1")
                    .map((item) => (
                      <div key={item.lineKey} className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="w-2.5 h-2.5 rounded-xs shrink-0" style={{ backgroundColor: item.color }} />
                          <span className="font-bold text-[#002b5c] dark:text-slate-200 truncate">
                            {item.label}
                          </span>
                        </div>
                        <div className="font-mono font-bold text-[#002b5c] dark:text-slate-100 whitespace-nowrap">
                          {formatIdNum(item.totalM3, 1)} m³{" "}
                          <span className="text-[10px] text-[#47729f] dark:text-slate-400">
                            ({formatIdNum(item.sharePct, 1)}%)
                          </span>
                        </div>
                      </div>
                    ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ═══════════ FULL-SCREEN ZOOM MODAL (DIAGRAM / DAILY TREND / YTD CONSUMPTION) ═══════════ */}
      <WaterZoomModal
        open={zoomView !== null}
        onClose={() => setZoomView(null)}
        badge="static"
        title={
          zoomView === "diagram"
            ? isEn
              ? "Water Distribution Flow Diagram"
              : "Flow Diagram Distribusi Air"
            : zoomView === "trend"
              ? isEn
                ? `Daily Distribution Flow Trend (${selectedMonth})`
                : `Trend Distribusi Air Per Hari (${selectedMonth})`
              : isEn
                ? `Total Water Consumption (YTD ${selectedYear})`
                : `Total Konsumsi Air (YTD ${selectedYear})`
        }
        subtitle={
          zoomView === "diagram"
            ? isEn
              ? "DW-3 → Tank-1 & Tank-2 → 8 Main Lines (+ RW-1.3) & Factory-1 Pipeline → Factory-1 Tank → Flowmeter → 7 Sub-Lines (+ RW-2)"
              : "DW-3 → Tank-1 & Tank-2 → 8 Jalur Utama (+ RW-1.3) & Pipeline Factory-1 → Factory-1 Tank → Flowmeter → 7 Sub-Jalur (+ RW-2)"
            : zoomView === "trend"
              ? isEn
                ? "Automatic daily consumption per calendar day across the full month"
                : "Konsumsi harian otomatis per tanggal dalam rentang 1 bulan penuh"
              : isEn
                ? "Automatic monthly accumulation (Jan–Dec) & YTD line breakdown including RW-1.3 and RW-2"
                : "Akumulasi otomatis per bulan (Jan–Des) & rincian YTD seluruh jalur termasuk RW-1.3 dan RW-2"
        }
        headerExtra={
          zoomView === "diagram" ? (
            <div className="inline-flex items-center gap-1 rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-800 p-0.5 text-[11px] font-bold">
              {[75, 85, 100, 115, 125].map((z) => (
                <button
                  key={z}
                  type="button"
                  onClick={() => setDiagramZoom(z)}
                  className={`px-2 py-0.5 rounded-md transition cursor-pointer ${
                    diagramZoom === z
                      ? "bg-[#1f6fb5] text-white"
                      : "text-[#47729f] dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
                  }`}
                >
                  {z}%
                </button>
              ))}
            </div>
          ) : undefined
        }
      >
        {zoomView === "diagram" && renderFlowDiagramGrid(diagramZoom)}
        {zoomView === "trend" && (
          <div className="h-[62vh] min-h-[380px] w-full">
            <Line data={dailyTrendData} options={dailyTrendOptions} />
          </div>
        )}
        {zoomView === "ytd" && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
              <div className="lg:col-span-7 h-[360px]">
                <Bar data={ytdMonthlyBarData} options={ytdMonthlyBarOptions} />
              </div>
              <div className="lg:col-span-5 relative h-[320px] flex items-center justify-center">
                <Doughnut data={ytdDonutData} options={ytdDonutOptions} />
                <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none text-center">
                  <div className="text-2xl font-extrabold font-mono text-[#002b5c] dark:text-white">
                    {formatIdNum(autoYtd.totalYtdM3, 1)}
                  </div>
                  <div className="text-xs font-bold text-[#47729f] dark:text-slate-400">
                    m³ (YTD {selectedYear})
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </WaterZoomModal>
    </div>
  );
}
