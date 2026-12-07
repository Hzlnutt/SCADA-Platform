import { useMemo, useState } from "react";
import { Line } from "react-chartjs-2";
import type { ChartOptions } from "chart.js";
import "../../components/charts/chartjs";
import { useSystemStore } from "../../store/system.store";
import { useTranslation } from "../../i18n/useTranslation";
import {
  CylindricalTankSvg,
  StaticApiBadge,
  TargetCircularGauge,
  WaterSubNav,
  WaterZoomModal,
  ZoomExpandButton
} from "../../components/water/WaterShared";
import {
  formatIdInt,
  formatIdNum,
  formatIdRp,
  OVERVIEW_ALARM_EVENT,
  OVERVIEW_BRANCH_LINES,
  OVERVIEW_CONSUMPTION_TABLE,
  OVERVIEW_DW3_NODE,
  OVERVIEW_OPERATIONAL_INFO,
  OVERVIEW_PUMP_ENERGY,
  OVERVIEW_PUMP_STATUS,
  OVERVIEW_TREND_24H,
  OVERVIEW_WATER_QUALITY,
  WATER_KPI_STATIC,
  WATER_TANKS_STATIC
} from "../../data/waterMockupData";

export default function WaterOverview() {
  const theme = useSystemStore((state) => state.theme);
  const isDark = theme === "dark";
  const { language } = useTranslation();
  const isEn = language === "en";
  const [zoomView, setZoomView] = useState<"diagram" | "trend" | null>(null);
  const [diagramZoom, setDiagramZoom] = useState<number>(100);

  const trendChartData = useMemo(
    () => ({
      labels: OVERVIEW_TREND_24H.labels,
      datasets: [
        {
          label: "Total",
          data: OVERVIEW_TREND_24H.total,
          borderColor: "#f59e0b",
          backgroundColor: isDark ? "rgba(245, 158, 11, 0.14)" : "rgba(245, 158, 11, 0.16)",
          borderWidth: 2.2,
          pointRadius: 2.5,
          pointBackgroundColor: "#f59e0b",
          tension: 0.32,
          fill: true
        },
        {
          label: "DW-3",
          data: OVERVIEW_TREND_24H.dw3,
          borderColor: "#0ea5e9",
          backgroundColor: isDark ? "rgba(14, 165, 233, 0.10)" : "rgba(14, 165, 233, 0.12)",
          borderWidth: 2,
          pointRadius: 2.2,
          pointBackgroundColor: "#0ea5e9",
          tension: 0.32,
          fill: true
        },
        {
          label: "DW-4",
          data: OVERVIEW_TREND_24H.dw4,
          borderColor: "#10b981",
          backgroundColor: isDark ? "rgba(16, 185, 129, 0.10)" : "rgba(16, 185, 129, 0.12)",
          borderWidth: 2,
          pointRadius: 2.2,
          pointBackgroundColor: "#10b981",
          tension: 0.32,
          fill: true
        }
      ]
    }),
    [isDark]
  );

  const trendChartOptions = useMemo<ChartOptions<"line">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          position: "top",
          align: "end",
          labels: {
            boxWidth: 10,
            boxHeight: 10,
            usePointStyle: true,
            pointStyle: "circle",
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
            label: (ctx) => ` ${ctx.dataset.label}: ${formatIdNum(Number(ctx.parsed.y ?? 0), 1)} m³/h`
          }
        }
      },
      scales: {
        x: {
          grid: { color: isDark ? "rgba(51, 65, 85, 0.35)" : "rgba(172, 211, 255, 0.35)" },
          ticks: {
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 9.5, weight: "bold" },
            maxRotation: 0
          }
        },
        y: {
          min: 0,
          max: 40,
          ticks: {
            stepSize: 10,
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 10, weight: "bold" }
          },
          grid: { color: isDark ? "rgba(51, 65, 85, 0.35)" : "rgba(172, 211, 255, 0.35)" },
          title: {
            display: true,
            text: "m³/h",
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 10, weight: "bold" }
          }
        }
      }
    }),
    [isDark]
  );

  const renderOverviewDiagram = (scalePct = 100) => {
    const scale = scalePct / 100;
    return (
      <div className="overflow-x-auto scrollbar-thin">
        <div className="min-w-[820px] flex justify-center rounded-xl border border-[#acd3ff]/70 dark:border-slate-800 bg-gradient-to-br from-[#f5faff] via-[#eef6ff] to-[#e6f2ff] dark:from-slate-900 dark:via-slate-900/95 dark:to-slate-950 p-4">
          <div
            className="w-full max-w-[980px] mx-auto transition-transform duration-150 origin-top"
            style={scale !== 1 ? { transform: `scale(${scale})`, marginBottom: `${Math.max(0, (scale - 1) * 280)}px` } : undefined}
          >
            <div className="grid grid-cols-12 items-center gap-2">
              {/* Column A (3 cols): Deep Well DW-3 */}
              <div className="col-span-3 flex flex-col items-center">
                <div className="w-full rounded-xl border border-sky-400/50 dark:border-sky-700/60 bg-white/95 dark:bg-slate-900/95 p-3 shadow-sm">
                  <div className="flex items-center justify-between gap-1.5 mb-2">
                    <div>
                      <div className="text-[10px] font-bold uppercase tracking-wider text-[#47729f] dark:text-slate-400">
                        Deep Well
                      </div>
                      <div className="text-sm font-extrabold text-[#002b5c] dark:text-white">
                        {OVERVIEW_DW3_NODE.name}
                      </div>
                    </div>
                    <span className="px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-emerald-500 text-white shadow-xs">
                      {OVERVIEW_DW3_NODE.status}
                    </span>
                  </div>

                  <div className="flex items-center gap-2.5">
                    <div className="w-11 h-24 rounded-lg border border-sky-300/70 dark:border-sky-800 bg-gradient-to-b from-slate-100 via-sky-100 to-sky-500/40 dark:from-slate-800 dark:via-sky-950 dark:to-sky-700/50 flex flex-col items-center justify-between py-1.5 shrink-0">
                      <div className="w-6 h-1.5 rounded-full bg-slate-500 dark:bg-slate-400" />
                      <div className="w-1.5 flex-1 bg-sky-500/80 my-1 rounded-full" />
                      <div className="w-5 h-5 rounded-md bg-[#1f6fb5] text-white flex items-center justify-center text-[9px] font-extrabold shadow-xs">
                        P
                      </div>
                    </div>

                    <div className="min-w-0 flex-1 space-y-1.5 text-[10.5px]">
                      <div>
                        <div className="text-[9.5px] font-bold text-[#47729f] dark:text-slate-400">Flow</div>
                        <div className="font-mono font-extrabold text-[#002b5c] dark:text-sky-300 leading-tight">
                          {formatIdNum(OVERVIEW_DW3_NODE.flowLpm, 1)} L/min
                        </div>
                        <div className="font-mono text-[9.5px] font-semibold text-[#47729f] dark:text-slate-400">
                          ({formatIdNum(OVERVIEW_DW3_NODE.flowM3h, 2)} m³/h)
                        </div>
                      </div>
                      <div className="pt-1 border-t border-slate-200/70 dark:border-slate-800">
                        <div className="text-[9.5px] font-bold text-[#47729f] dark:text-slate-400">
                          {isEn ? "Total (Today)" : "Total (Hari Ini)"}
                        </div>
                        <div className="font-mono font-extrabold text-emerald-600 dark:text-emerald-400">
                          {formatIdNum(OVERVIEW_DW3_NODE.todayM3, 1)} m³
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="mt-2 flex items-center gap-1 text-[10px] font-bold text-[#1f6fb5] dark:text-sky-400">
                  <span>Supply</span>
                  <svg className="w-8 h-3" viewBox="0 0 36 12" fill="none">
                    <path d="M1 6h28" stroke="currentColor" strokeWidth="2.5" strokeDasharray="4 3" />
                    <path d="M27 2l7 4-7 4V2z" fill="currentColor" />
                  </svg>
                </div>
              </div>

              {/* Column B (5 cols): 3 Cylindrical Water Tanks */}
              <div className="col-span-5 flex flex-col items-center">
                <div className="flex items-end justify-center gap-1.5 w-full">
                  <CylindricalTankSvg
                    name={WATER_TANKS_STATIC.tank1.name}
                    capacityL={WATER_TANKS_STATIC.tank1.capacityL}
                    levelPct={WATER_TANKS_STATIC.tank1.levelPct}
                    volumeL={WATER_TANKS_STATIC.tank1.volumeL}
                  />
                  <svg className="w-5 h-6 mb-10 text-sky-500 shrink-0" viewBox="0 0 24 24" fill="none">
                    <path d="M2 12h15" stroke="currentColor" strokeWidth="2.6" />
                    <path d="M15 7l7 5-7 5V7z" fill="currentColor" />
                  </svg>
                  <CylindricalTankSvg
                    name={WATER_TANKS_STATIC.tank2.name}
                    capacityL={WATER_TANKS_STATIC.tank2.capacityL}
                    levelPct={WATER_TANKS_STATIC.tank2.levelPct}
                    volumeL={WATER_TANKS_STATIC.tank2.volumeL}
                  />
                  <svg className="w-5 h-6 mb-10 text-sky-500 shrink-0" viewBox="0 0 24 24" fill="none">
                    <path d="M2 12h15" stroke="currentColor" strokeWidth="2.6" />
                    <path d="M15 7l7 5-7 5V7z" fill="currentColor" />
                  </svg>
                  <CylindricalTankSvg
                    name={WATER_TANKS_STATIC.tank3.name}
                    capacityL={WATER_TANKS_STATIC.tank3.capacityL}
                    levelPct={WATER_TANKS_STATIC.tank3.levelPct}
                    volumeL={WATER_TANKS_STATIC.tank3.volumeL}
                    large
                  />
                </div>
              </div>

              {/* Column C (4 cols): Distribusi ke Utilitas & Produksi (7 Lines) */}
              <div className="col-span-4 pl-2 border-l-2 border-sky-400/60 dark:border-sky-500/40 relative">
                <div className="text-[10.5px] font-extrabold uppercase tracking-wider text-[#002b5c] dark:text-sky-300 mb-2 pl-1">
                  {isEn ? "Distribution to Utility & Production" : "Distribusi ke Utilitas & Produksi"}
                </div>
                <div className="space-y-1.5">
                  {OVERVIEW_BRANCH_LINES.map((line) => {
                    const accentCls =
                      line.tone === "danger"
                        ? "border-rose-300/80 dark:border-rose-700/60 bg-rose-50/75 dark:bg-rose-950/30"
                        : line.tone === "amber"
                          ? "border-amber-300/80 dark:border-amber-700/60 bg-amber-50/75 dark:bg-amber-950/30"
                          : "border-[#acd3ff]/80 dark:border-slate-700 bg-white/95 dark:bg-slate-900/90";
                    return (
                      <div key={line.id} className="flex items-center gap-1.5">
                        <span className="w-3 h-0.5 bg-sky-500/80 shrink-0 -ml-2" />
                        <div
                          className={`flex-1 rounded-lg border px-2.5 py-1 flex items-center justify-between gap-2 shadow-2xs ${accentCls}`}
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 ${
                                line.tone === "danger"
                                  ? "bg-rose-500"
                                  : line.tone === "amber"
                                    ? "bg-amber-500"
                                    : "bg-sky-500"
                              }`}
                            />
                            <span className="text-[11px] font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                              {line.label}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 font-mono text-[10.5px] shrink-0">
                            <span className="font-bold text-[#1f6fb5] dark:text-sky-300">
                              {formatIdNum(line.flowM3h, 1)} m³/h
                            </span>
                            <span className="text-slate-300 dark:text-slate-700">|</span>
                            <span className="font-extrabold text-emerald-700 dark:text-emerald-400">
                              {formatIdNum(line.dailyM3, 1)} m³
                            </span>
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
      </div>
    );
  };

  return (
    <div className="space-y-4 pb-6">
      <WaterSubNav active="overview" />

      {/* ═══════════ HEADER BANNER ═══════════ */}
      <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 px-4 py-3 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-9 h-9 rounded-xl bg-sky-500/12 border border-sky-400/40 text-[#1f6fb5] dark:text-sky-400 flex items-center justify-center shrink-0">
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 3.25C12 3.25 6 10.1 6 14.25a6 6 0 1012 0C18 10.1 12 3.25 12 3.25z" />
              </svg>
            </span>
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-extrabold text-[#002b5c] dark:text-slate-100 tracking-tight truncate">
                {isEn ? "DEEP WELL (RAW WATER)" : "DEEP WELL (AIR BAKU)"}
              </h1>
              <p className="text-[11px] sm:text-xs font-medium text-[#47729f] dark:text-slate-400">
                {isEn
                  ? "Production, Pump Operation, Tank Level & Raw Water Consumption Monitoring"
                  : "Monitoring Produksi, Pompa, Tangki & Konsumsi Air"}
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

      {/* ═══════════ ROW 1: 7 EXECUTIVE KPI CARDS ═══════════ */}
      <section className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-7 gap-3">
        {/* KPI 1: Total Produksi Hari Ini */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
              {isEn ? "Total Production Today" : "Total Produksi Hari Ini"}
            </span>
            <span
              title={isEn ? "Static preview (API not connected)" : "Data statis (API belum tersedia)"}
              className="w-2 h-2 rounded-full bg-amber-400 shrink-0"
            />
          </div>
          <div className="mt-1.5 flex items-center gap-2">
            <span className="w-8 h-8 rounded-lg bg-sky-500/12 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
              <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24">
                <path d="M12 2.69l5.66 5.66a8 8 0 11-11.31 0z" />
              </svg>
            </span>
            <div className="text-lg xl:text-xl font-extrabold font-mono text-emerald-600 dark:text-emerald-400 leading-tight">
              {formatIdNum(WATER_KPI_STATIC.totalProductionTodayM3, 1)} <span className="text-xs font-bold">m³</span>
            </div>
          </div>
          <div className="mt-1.5 text-[10px] font-mono font-semibold text-[#47729f] dark:text-slate-400">
            DW-3 : {formatIdNum(WATER_KPI_STATIC.dw3TodayM3, 1)} | DW-4 : {formatIdNum(WATER_KPI_STATIC.dw4TodayM3, 1)}
          </div>
        </div>

        {/* KPI 2: Total Distribusi Hari Ini */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
              {isEn ? "Total Distribution Today" : "Total Distribusi Hari Ini"}
            </span>
            <span
              title={isEn ? "Static preview (API not connected)" : "Data statis (API belum tersedia)"}
              className="w-2 h-2 rounded-full bg-amber-400 shrink-0"
            />
          </div>
          <div className="mt-1.5 flex items-center gap-2">
            <span className="w-8 h-8 rounded-lg bg-cyan-500/12 text-cyan-600 dark:text-cyan-400 flex items-center justify-center shrink-0">
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <circle cx="12" cy="5" r="2.2" />
                <circle cx="5" cy="18" r="2.2" />
                <circle cx="19" cy="18" r="2.2" />
                <path strokeLinecap="round" d="M12 7.2V12m0 0l-5.2 4.3M12 12l5.2 4.3" />
              </svg>
            </span>
            <div className="text-lg xl:text-xl font-extrabold font-mono text-[#002b5c] dark:text-slate-100 leading-tight">
              {formatIdNum(WATER_KPI_STATIC.totalDistributionTodayM3, 1)} <span className="text-xs font-bold">m³</span>
            </div>
          </div>
          <div className="mt-1.5 text-[10px] font-semibold text-[#47729f] dark:text-slate-400">
            {isEn ? "To Utility & Production" : "Ke Utilitas & Produksi"}
          </div>
        </div>

        {/* KPI 3: Level Tank-3 (Fact-1) */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
              Level Tank-3 (Fact-1)
            </span>
            <span
              title={isEn ? "Static preview (API not connected)" : "Data statis (API belum tersedia)"}
              className="w-2 h-2 rounded-full bg-amber-400 shrink-0"
            />
          </div>
          <div className="mt-1.5 flex items-center gap-2">
            <span className="w-8 h-8 rounded-lg bg-sky-500/12 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <ellipse cx="12" cy="6" rx="7" ry="2.5" />
                <path d="M5 6v12c0 1.38 3.13 2.5 7 2.5s7-1.12 7-2.5V6" />
                <path d="M5 13c0 1.38 3.13 2.5 7 2.5s7-1.12 7-2.5" />
              </svg>
            </span>
            <div className="text-lg xl:text-xl font-extrabold font-mono text-emerald-600 dark:text-emerald-400 leading-tight">
              {WATER_TANKS_STATIC.tank3.levelPct} %
            </div>
          </div>
          <div className="mt-1.5 text-[10px] font-mono font-semibold text-[#47729f] dark:text-slate-400">
            ({formatIdInt(WATER_TANKS_STATIC.tank3.volumeL)} L / {formatIdInt(WATER_TANKS_STATIC.tank3.capacityL)} L)
          </div>
        </div>

        {/* KPI 4: Level Tank-2 */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
              Level Tank-2
            </span>
            <span
              title={isEn ? "Static preview (API not connected)" : "Data statis (API belum tersedia)"}
              className="w-2 h-2 rounded-full bg-amber-400 shrink-0"
            />
          </div>
          <div className="mt-1.5 flex items-center gap-2">
            <span className="w-8 h-8 rounded-lg bg-teal-500/12 text-teal-600 dark:text-teal-400 flex items-center justify-center shrink-0">
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <ellipse cx="12" cy="6" rx="7" ry="2.5" />
                <path d="M5 6v12c0 1.38 3.13 2.5 7 2.5s7-1.12 7-2.5V6" />
                <path d="M5 10.5c0 1.38 3.13 2.5 7 2.5s7-1.12 7-2.5" />
              </svg>
            </span>
            <div className="text-lg xl:text-xl font-extrabold font-mono text-emerald-600 dark:text-emerald-400 leading-tight">
              {WATER_TANKS_STATIC.tank2.levelPct} %
            </div>
          </div>
          <div className="mt-1.5 text-[10px] font-mono font-semibold text-[#47729f] dark:text-slate-400">
            ({formatIdInt(WATER_TANKS_STATIC.tank2.volumeL)} L / {formatIdInt(WATER_TANKS_STATIC.tank2.capacityL)} L)
          </div>
        </div>

        {/* KPI 5: Konsumsi Energi */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
              {isEn ? "Energy Consumption" : "Konsumsi Energi"}
            </span>
            <span
              title={isEn ? "Static preview (API not connected)" : "Data statis (API belum tersedia)"}
              className="w-2 h-2 rounded-full bg-amber-400 shrink-0"
            />
          </div>
          <div className="mt-1.5 flex items-center gap-2">
            <span className="w-8 h-8 rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
              <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24">
                <path d="M13 2L3 14h7l-1 8 10-12h-7l1-8z" />
              </svg>
            </span>
            <div className="text-lg xl:text-xl font-extrabold font-mono text-amber-600 dark:text-amber-400 leading-tight">
              {formatIdNum(WATER_KPI_STATIC.energyPumpKwh, 1)} <span className="text-xs font-bold">kWh</span>
            </div>
          </div>
          <div className="mt-1.5 text-[10px] font-semibold text-[#47729f] dark:text-slate-400">
            ({isEn ? "Deep Well Pump" : "Pompa Deep Well"})
          </div>
        </div>

        {/* KPI 6: Konsumsi Bulan Ini */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
              {isEn ? "Monthly Consumption" : "Konsumsi Bulan Ini"}
            </span>
            <span
              title={isEn ? "Static preview (API not connected)" : "Data statis (API belum tersedia)"}
              className="w-2 h-2 rounded-full bg-amber-400 shrink-0"
            />
          </div>
          <div className="mt-1.5 flex items-center gap-2">
            <span className="w-8 h-8 rounded-lg bg-indigo-500/12 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <rect x="3" y="4" width="18" height="17" rx="2" />
                <path strokeLinecap="round" d="M8 2v4M16 2v4M3 10h18" />
              </svg>
            </span>
            <div className="text-lg xl:text-xl font-extrabold font-mono text-[#002b5c] dark:text-slate-100 leading-tight">
              {formatIdNum(WATER_KPI_STATIC.monthlyConsumptionM3, 1)} <span className="text-xs font-bold">m³</span>
            </div>
          </div>
          <div className="mt-1.5 text-[10px] font-semibold text-[#47729f] dark:text-slate-400">
            {isEn ? "Month-to-date total" : "Akumulasi bulan berjalan"}
          </div>
        </div>

        {/* KPI 7: Capaian Target Bulan Ini */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex items-center justify-between gap-2.5">
          <TargetCircularGauge percent={WATER_KPI_STATIC.monthlyTargetPct} size={52} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[11px] font-extrabold text-[#002b5c] dark:text-slate-100 leading-tight">
                {isEn ? "Monthly Target" : "Capaian Target Bulan Ini"}
              </span>
              <span
                title={isEn ? "Static preview (API not connected)" : "Data statis (API belum tersedia)"}
                className="w-2 h-2 rounded-full bg-amber-400 shrink-0"
              />
            </div>
            <div className="mt-1 text-[10.5px] font-mono font-bold text-[#47729f] dark:text-slate-400">
              ({formatIdNum(WATER_KPI_STATIC.monthlyTargetM3, 1)} m³)
            </div>
          </div>
        </div>
      </section>

      {/* ═══════════ ROW 2: P&ID PRODUCTION SCHEMATIC + PUMP & QUALITY STACK ═══════════ */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* LEFT (8 cols): Diagram Produksi Deep Well & Penampungan */}
        <div className="xl:col-span-8 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-6 h-6 rounded-lg bg-sky-500/15 text-[#1f6fb5] dark:text-sky-400 flex items-center justify-center shrink-0">
                <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 24 24">
                  <path d="M12 2.69l5.66 5.66a8 8 0 11-11.31 0z" />
                </svg>
              </span>
              <h2 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                {isEn
                  ? "Deep Well Production & Storage Diagram"
                  : "Diagram Produksi Deep Well & Penampungan"}
              </h2>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <StaticApiBadge compact />
              <ZoomExpandButton
                onClick={() => {
                  setDiagramZoom(100);
                  setZoomView("diagram");
                }}
              />
            </div>
          </div>

          <div className="p-3 sm:p-4 flex-1 flex flex-col justify-center">
            {renderOverviewDiagram(100)}
          </div>
        </div>

        {/* RIGHT (4 cols): Stacked Status Pompa Deep Well + Kualitas Air Baku */}
        <div className="xl:col-span-4 flex flex-col gap-4">
          {/* Card: Status Pompa Deep Well */}
          <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden">
            <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-6 h-6 rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.3">
                    <circle cx="12" cy="12" r="7" />
                    <path strokeLinecap="round" d="M12 8v4l2.5 2.5" />
                  </svg>
                </span>
                <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                  {isEn ? "Deep Well Pump Status" : "Status Pompa Deep Well"}
                </h3>
              </div>
              <StaticApiBadge compact />
            </div>

            <div className="p-3">
              <div className="overflow-x-auto scrollbar-thin">
                <table className="w-full min-w-[300px] text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-[#acd3ff]/50 dark:border-slate-800 text-[10.5px] font-bold text-[#47729f] dark:text-slate-400">
                      <th className="py-2 px-2 text-left">{isEn ? "Pump" : "Pompa"}</th>
                      <th className="py-2 px-2 text-center">Status</th>
                      <th className="py-2 px-2 text-center">{isEn ? "Current (A)" : "Arus (A)"}</th>
                      <th className="py-2 px-2 text-right">Run Hour</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {OVERVIEW_PUMP_STATUS.map((p) => (
                      <tr key={p.id} className="hover:bg-[#f8fbff] dark:hover:bg-slate-900/50">
                        <td className="py-2.5 px-2 font-extrabold text-[#002b5c] dark:text-slate-100 whitespace-nowrap">
                          {p.name}
                        </td>
                        <td className="py-2.5 px-2 text-center">
                          <span className="inline-flex px-2.5 py-0.5 rounded-md text-[10px] font-extrabold bg-emerald-500 text-white">
                            {p.status}
                          </span>
                        </td>
                        <td className="py-2.5 px-2 text-center font-mono font-extrabold text-[#002b5c] dark:text-slate-100">
                          {formatIdNum(p.currentA, 1)}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono font-extrabold text-[#002b5c] dark:text-slate-100 whitespace-nowrap">
                          {formatIdInt(p.runHours)} h
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Card: Kualitas Air Baku (Deep Well) */}
          <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex-1 flex flex-col">
            <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-6 h-6 rounded-lg bg-cyan-500/15 text-cyan-600 dark:text-cyan-400 flex items-center justify-center shrink-0">
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 3h6m-5 0v5.5L5.2 17a2 2 0 001.7 3h10.2a2 2 0 001.7-3L14 8.5V3" />
                  </svg>
                </span>
                <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                  {isEn ? "Raw Water Quality (Deep Well)" : "Kualitas Air Baku (Deep Well)"}
                </h3>
              </div>
              <StaticApiBadge compact />
            </div>

            <div className="p-3 flex-1 flex flex-col">
              <div className="overflow-x-auto scrollbar-thin flex-1">
                <table className="w-full min-w-[340px] text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-[#acd3ff]/50 dark:border-slate-800 text-[10.5px] font-bold text-[#47729f] dark:text-slate-400">
                      <th className="py-2 px-2 text-left">Parameter</th>
                      <th className="py-2 px-1.5 text-center">DW-3</th>
                      <th className="py-2 px-1.5 text-center">DW-4</th>
                      <th className="py-2 px-1.5 text-center">{isEn ? "Standard" : "Standar"}</th>
                      <th className="py-2 px-1.5 text-center">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {OVERVIEW_WATER_QUALITY.map((row) => (
                      <tr key={row.parameter} className="hover:bg-[#f8fbff] dark:hover:bg-slate-900/50">
                        <td className="py-2.5 px-2 font-bold text-[#002b5c] dark:text-slate-100 whitespace-nowrap">
                          {row.parameter}
                        </td>
                        <td className="py-2.5 px-1.5 text-center font-mono font-bold text-[#002b5c] dark:text-slate-200 whitespace-nowrap">
                          {row.dw3}
                        </td>
                        <td className="py-2.5 px-1.5 text-center font-mono font-bold text-[#002b5c] dark:text-slate-200 whitespace-nowrap">
                          {row.dw4}
                        </td>
                        <td className="py-2.5 px-1.5 text-center font-mono text-[11px] font-semibold text-[#47729f] dark:text-slate-400 whitespace-nowrap">
                          {row.standard}
                        </td>
                        <td className="py-2.5 px-1.5 text-center">
                          <span className="inline-flex w-5 h-5 rounded-full bg-emerald-500 text-white items-center justify-center text-[11px] font-extrabold">
                            ✓
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ═══════════ ROW 3: TREND, CONSUMPTION, PUMP ENERGY & ALARMS ═══════════ */}
      <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-12 gap-4 items-stretch">
        {/* Card 1 (4 cols): Tren Produksi Deep Well (24 Jam Terakhir) */}
        <div className="xl:col-span-4 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
              {isEn ? "Deep Well Production Trend (24h)" : "Tren Produksi Deep Well (24 Jam Terakhir)"}
            </h3>
            <div className="flex items-center gap-1.5 shrink-0">
              <StaticApiBadge compact />
              <ZoomExpandButton onClick={() => setZoomView("trend")} />
            </div>
          </div>
          <div className="p-3.5 flex-1">
            <div className="h-[210px] w-full">
              <Line data={trendChartData} options={trendChartOptions} />
            </div>
          </div>
        </div>

        {/* Card 2 (3 cols): Konsumsi Deep Well */}
        <div className="xl:col-span-3 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
              {isEn ? "Deep Well Consumption" : "Konsumsi Deep Well"}
            </h3>
            <StaticApiBadge compact />
          </div>
          <div className="p-3 flex-1 flex flex-col justify-center">
            <div className="overflow-x-auto scrollbar-thin">
              <table className="w-full min-w-[250px] text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[#acd3ff]/50 dark:border-slate-800 text-[10.5px] font-bold text-[#47729f] dark:text-slate-400">
                    <th className="py-1.5 px-1.5 text-left">{isEn ? "Period" : "Periode"}</th>
                    <th className="py-1.5 px-1.5 text-right">DW-3 (m³)</th>
                    <th className="py-1.5 px-1.5 text-right">DW-4 (m³)</th>
                    <th className="py-1.5 px-1.5 text-right">Total (m³)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {OVERVIEW_CONSUMPTION_TABLE.map((row) => (
                    <tr key={row.period} className="hover:bg-[#f8fbff] dark:hover:bg-slate-900/50">
                      <td className="py-2 px-1.5 font-bold text-[#002b5c] dark:text-slate-200 whitespace-nowrap">
                        {isEn ? row.periodEn : row.period}
                      </td>
                      <td className="py-2 px-1.5 text-right font-mono font-semibold text-[#47729f] dark:text-slate-300">
                        {formatIdNum(row.dw3M3, 1)}
                      </td>
                      <td className="py-2 px-1.5 text-right font-mono font-semibold text-[#47729f] dark:text-slate-300">
                        {formatIdNum(row.dw4M3, 1)}
                      </td>
                      <td className="py-2 px-1.5 text-right font-mono font-extrabold text-[#002b5c] dark:text-white">
                        {formatIdNum(row.totalM3, 1)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Card 3 (3 cols): Konsumsi Energi Pompa */}
        <div className="xl:col-span-3 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
              {isEn ? "Pump Energy Consumption" : "Konsumsi Energi Pompa"}
            </h3>
            <StaticApiBadge compact />
          </div>
          <div className="p-3.5 flex-1 flex flex-col justify-center space-y-2.5 text-xs">
            <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-100 dark:border-slate-800/70">
              <span className="font-semibold text-[#47729f] dark:text-slate-400">
                {isEn ? "Active Power (kW)" : "Daya Aktif (kW)"}
              </span>
              <span className="font-mono font-extrabold text-amber-600 dark:text-amber-400">
                {formatIdNum(OVERVIEW_PUMP_ENERGY.activePowerKw, 1)} kW
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-100 dark:border-slate-800/70">
              <span className="font-semibold text-[#47729f] dark:text-slate-400">
                {isEn ? "Energy Today" : "Energi Hari Ini"}
              </span>
              <span className="font-mono font-extrabold text-emerald-600 dark:text-emerald-400">
                {formatIdNum(OVERVIEW_PUMP_ENERGY.energyTodayKwh, 1)} kWh
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-100 dark:border-slate-800/70">
              <span className="font-semibold text-[#47729f] dark:text-slate-400">
                {isEn ? "Energy This Month" : "Energi Bulan Ini"}
              </span>
              <span className="font-mono font-extrabold text-emerald-600 dark:text-emerald-400">
                {formatIdNum(OVERVIEW_PUMP_ENERGY.energyMonthKwh, 1)} kWh
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-100 dark:border-slate-800/70">
              <span className="font-semibold text-[#47729f] dark:text-slate-400">
                {isEn ? "Cost Today" : "Biaya Hari Ini"}
              </span>
              <span className="font-mono font-extrabold text-[#1f6fb5] dark:text-sky-400">
                {formatIdRp(OVERVIEW_PUMP_ENERGY.costTodayRp)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[#47729f] dark:text-slate-400">
                {isEn ? "Cost This Month" : "Biaya Bulan Ini"}
              </span>
              <span className="font-mono font-extrabold text-emerald-600 dark:text-emerald-400">
                {formatIdRp(OVERVIEW_PUMP_ENERGY.costMonthRp)}
              </span>
            </div>
          </div>
        </div>

        {/* Card 4 (2 cols): Alarm & Event */}
        <div className="xl:col-span-2 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col">
          <div className="px-3.5 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-1.5">
            <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
              Alarm & Event
            </h3>
            <StaticApiBadge compact />
          </div>
          <div className="p-3.5 flex-1 flex flex-col justify-between gap-3">
            <div className="flex flex-col items-center justify-center text-center py-2">
              <span className="w-11 h-11 rounded-full bg-emerald-500/15 border-2 border-emerald-500 text-emerald-600 dark:text-emerald-400 flex items-center justify-center text-xl font-extrabold">
                ✓
              </span>
              <div className="mt-2 text-xs font-extrabold text-emerald-600 dark:text-emerald-400">
                {isEn ? "No Active Alarms" : "Tidak Ada Alarm Aktif"}
              </div>
            </div>

            <div className="space-y-1.5 pt-2 border-t border-slate-100 dark:border-slate-800 text-[11px]">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#47729f] dark:text-slate-400">
                  {isEn ? "Alarms Today" : "Alarm Hari Ini"}
                </span>
                <span className="font-mono font-extrabold text-emerald-600 dark:text-emerald-400">
                  {OVERVIEW_ALARM_EVENT.todayCount}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#47729f] dark:text-slate-400">
                  {isEn ? "Alarms This Month" : "Alarm Bulan Ini"}
                </span>
                <span className="font-mono font-extrabold text-emerald-600 dark:text-emerald-400">
                  {OVERVIEW_ALARM_EVENT.monthCount}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#47729f] dark:text-slate-400">
                  {isEn ? "Last Alarm" : "Alarm Terakhir"}
                </span>
                <span className="font-mono font-bold text-slate-400">
                  {OVERVIEW_ALARM_EVENT.lastAlarm}
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ═══════════ ROW 4: BOTTOM COMPLIANCE & OPERATIONAL INFO STRIP ═══════════ */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-5 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 px-4 py-3 shadow-sm flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-9 h-9 rounded-full bg-emerald-500 text-white flex items-center justify-center font-extrabold text-base shrink-0">
              ✓
            </span>
            <div className="min-w-0">
              <div className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100">
                {isEn ? "Daily Compliance" : "Kepatuhan (Compliance) Hari Ini"}
              </div>
              <div className="text-[11px] font-medium text-[#47729f] dark:text-slate-400">
                {isEn
                  ? "Water quality, pump operation & tank levels within SOP"
                  : "Kualitas Air, Operasi Pompa & Level Tangki sesuai SOP"}
              </div>
            </div>
          </div>
          <span className="px-3.5 py-1.5 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-700 dark:text-emerald-300 font-mono text-base font-extrabold shrink-0">
            {formatIdNum(WATER_KPI_STATIC.compliancePct, 2)} %
          </span>
        </div>

        <div className="lg:col-span-7 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 px-4 py-3 shadow-sm flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-full bg-[#1f6fb5]/15 text-[#1f6fb5] dark:text-sky-400 flex items-center justify-center font-extrabold text-sm shrink-0">
              i
            </span>
            <span className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100">
              {isEn ? "Operational Info" : "Informasi Operasional"}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-semibold text-[#47729f] dark:text-slate-300">
            <span>
              {isEn ? "Total DW:" : "Jumlah DW:"}{" "}
              <strong className="text-[#002b5c] dark:text-white">{OVERVIEW_OPERATIONAL_INFO.dwCount} Unit</strong>
            </span>
            <span className="hidden sm:inline text-slate-300 dark:text-slate-700">|</span>
            <span>
              {isEn ? "Active Pumps:" : "Jumlah Pompa:"}{" "}
              <strong className="text-[#002b5c] dark:text-white">{OVERVIEW_OPERATIONAL_INFO.pumpCount} Unit</strong>
            </span>
            <span className="hidden sm:inline text-slate-300 dark:text-slate-700">|</span>
            <span>
              {isEn ? "Tank Capacity:" : "Total Kapasitas Tank:"}{" "}
              <strong className="font-mono text-[#002b5c] dark:text-white">
                {formatIdInt(OVERVIEW_OPERATIONAL_INFO.totalTankCapacityL)} L
              </strong>{" "}
              <span className="text-[11px] opacity-80">({OVERVIEW_OPERATIONAL_INFO.tankSummaryNote})</span>
            </span>
          </div>
        </div>
      </section>

      {/* ═══════════ FULL-SCREEN ZOOM MODAL (OVERVIEW P&ID / TREND CHART) ═══════════ */}
      <WaterZoomModal
        open={zoomView !== null}
        onClose={() => setZoomView(null)}
        title={
          zoomView === "diagram"
            ? isEn
              ? "Deep Well Production & Storage Diagram"
              : "Diagram Produksi Deep Well & Penampungan"
            : isEn
              ? "Deep Well Production Trend (24h)"
              : "Tren Produksi Deep Well (24 Jam Terakhir)"
        }
        subtitle={
          zoomView === "diagram"
            ? isEn
              ? "Deep Well DW-3 → Tank-1, Tank-2, Tank-3 → 7 Utility & Production Branches"
              : "Deep Well DW-3 → Tank-1, Tank-2, Tank-3 → 7 Jalur Utilitas & Produksi"
            : undefined
        }
        headerExtra={
          zoomView === "diagram" ? (
            <div className="inline-flex items-center gap-1 rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-800 p-0.5 text-[11px] font-bold">
              {[85, 100, 115, 125].map((z) => (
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
        {zoomView === "diagram" && renderOverviewDiagram(diagramZoom)}
        {zoomView === "trend" && (
          <div className="h-[62vh] min-h-[360px] w-full">
            <Line data={trendChartData} options={trendChartOptions} />
          </div>
        )}
      </WaterZoomModal>
    </div>
  );
}
