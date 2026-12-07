import { useMemo, useState } from "react";
import { Line } from "react-chartjs-2";
import type { ChartOptions } from "chart.js";
import "../../components/charts/chartjs";
import { useSystemStore } from "../../store/system.store";
import { useTranslation } from "../../i18n/useTranslation";
import {
  CylindricalTankSvg,
  StaticApiBadge,
  WaterSubNav,
  WaterZoomModal,
  ZoomExpandButton
} from "../../components/water/WaterShared";
import {
  formatIdInt,
  formatIdNum,
  formatIdRp,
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

  // Derived Factory 2 consumption = Total Production Today (DW-3) - Factory 1 (Tank-3)
  const dw3TodayM3 = WATER_KPI_STATIC.dw3TodayM3;
  const factory1TodayM3 = WATER_KPI_STATIC.factory1ConsumptionTodayM3;
  const factory2TodayM3 = Math.max(0, Number((dw3TodayM3 - factory1TodayM3).toFixed(1)));
  const factory1TodayLiters = Math.round(factory1TodayM3 * 1000);
  const factory2TodayLiters = Math.round(factory2TodayM3 * 1000);

  // 24-hour hourly trend — DW-3 only (1-hour interval, 24 data points)
  const trendChartData = useMemo(
    () => ({
      labels: OVERVIEW_TREND_24H.labels,
      datasets: [
        {
          label: "Deep Well 3 (DW-3)",
          data: OVERVIEW_TREND_24H.dw3,
          borderColor: "#0ea5e9",
          backgroundColor: isDark ? "rgba(14, 165, 233, 0.16)" : "rgba(14, 165, 233, 0.18)",
          borderWidth: 2.2,
          pointRadius: 2.4,
          pointHoverRadius: 4.5,
          pointBackgroundColor: "#0ea5e9",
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
            title: (items) => (items[0]?.label ? `${items[0].label} WIB` : ""),
            label: (ctx) => ` ${ctx.dataset.label}: ${formatIdNum(Number(ctx.parsed.y ?? 0), 1)} m³/h`
          }
        }
      },
      scales: {
        x: {
          grid: { color: isDark ? "rgba(51, 65, 85, 0.35)" : "rgba(172, 211, 255, 0.35)" },
          ticks: {
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 8.5, weight: "bold" },
            autoSkip: false,
            maxRotation: 45,
            minRotation: 45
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

  // Diagram visual ONLY (Distribution list removed) + Factory 2 (Tank-1 & Tank-2) & Factory 1 (Tank-3) group boxes
  const renderOverviewDiagram = (scalePct = 100) => {
    const scale = scalePct / 100;
    return (
      <div className="overflow-x-auto scrollbar-thin">
        <div className="min-w-[820px] flex justify-center rounded-xl border border-[#acd3ff]/70 dark:border-slate-800 bg-gradient-to-br from-[#f5faff] via-[#eef6ff] to-[#e6f2ff] dark:from-slate-900 dark:via-slate-900/95 dark:to-slate-950 p-5">
          <div
            className="mx-auto w-fit transition-transform duration-150 origin-top"
            style={
              scale !== 1
                ? { transform: `scale(${scale})`, marginBottom: `${Math.max(0, (scale - 1) * 260)}px` }
                : undefined
            }
          >
            <div className="flex items-center justify-center gap-3">
              {/* Source: Deep Well DW-3 */}
              <div className="w-[196px] shrink-0 flex flex-col items-center">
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
              </div>

              {/* Supply Arrow: DW-3 -> Factory 2 Tanks */}
              <div className="flex flex-col items-center gap-0.5 text-[#1f6fb5] dark:text-sky-400 shrink-0">
                <span className="text-[9.5px] font-extrabold uppercase tracking-wider">Supply</span>
                <svg className="w-10 h-5" viewBox="0 0 42 20" fill="none">
                  <path d="M1 10h32" stroke="currentColor" strokeWidth="2.8" strokeDasharray="4 3" />
                  <path d="M31 4l10 6-10 6V4z" fill="currentColor" />
                </svg>
              </div>

              {/* GROUP BOX 1: FACTORY 2 (Tank-1 & Tank-2) */}
              <div className="rounded-2xl border-2 border-dashed border-sky-400/80 dark:border-sky-500/60 bg-white/75 dark:bg-sky-950/20 px-4 pt-3 pb-3.5 shadow-xs">
                <div className="flex items-center justify-between gap-2 mb-2.5 pb-1.5 border-b border-sky-200/80 dark:border-sky-800/60">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-[#1f6fb5] text-white text-[11px] font-extrabold tracking-wide shadow-2xs">
                    FACTORY 2
                  </span>
                  <span className="text-[10px] font-mono font-bold text-[#47729f] dark:text-sky-300">
                    Tank-1 & Tank-2 (100.000 L)
                  </span>
                </div>

                <div className="flex items-end justify-center gap-2">
                  <CylindricalTankSvg
                    name={WATER_TANKS_STATIC.tank1.name}
                    capacityL={WATER_TANKS_STATIC.tank1.capacityL}
                    levelPct={WATER_TANKS_STATIC.tank1.levelPct}
                    volumeL={WATER_TANKS_STATIC.tank1.volumeL}
                  />
                  <svg className="w-6 h-6 mb-12 text-sky-500 shrink-0" viewBox="0 0 24 24" fill="none">
                    <path d="M2 12h14" stroke="currentColor" strokeWidth="2.6" />
                    <path d="M14 7l8 5-8 5V7z" fill="currentColor" />
                  </svg>
                  <CylindricalTankSvg
                    name={WATER_TANKS_STATIC.tank2.name}
                    capacityL={WATER_TANKS_STATIC.tank2.capacityL}
                    levelPct={WATER_TANKS_STATIC.tank2.levelPct}
                    volumeL={WATER_TANKS_STATIC.tank2.volumeL}
                  />
                </div>
              </div>

              {/* Inter-Factory Pipe Arrow: Factory 2 -> Factory 1 */}
              <div className="flex flex-col items-center gap-0.5 text-emerald-600 dark:text-emerald-400 shrink-0">
                <span className="text-[9.5px] font-extrabold uppercase tracking-wider">Pipeline</span>
                <svg className="w-10 h-5" viewBox="0 0 42 20" fill="none">
                  <path d="M1 10h32" stroke="currentColor" strokeWidth="2.8" />
                  <path d="M31 4l10 6-10 6V4z" fill="currentColor" />
                </svg>
              </div>

              {/* GROUP BOX 2: FACTORY 1 (Tank-3) */}
              <div className="rounded-2xl border-2 border-dashed border-emerald-400/85 dark:border-emerald-500/60 bg-white/75 dark:bg-emerald-950/20 px-4 pt-3 pb-3.5 shadow-xs">
                <div className="flex items-center justify-between gap-2 mb-2.5 pb-1.5 border-b border-emerald-200/80 dark:border-emerald-800/60">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-emerald-600 text-white text-[11px] font-extrabold tracking-wide shadow-2xs">
                    FACTORY 1
                  </span>
                  <span className="text-[10px] font-mono font-bold text-emerald-700 dark:text-emerald-300">
                    Tank-3 (100.000 L)
                  </span>
                </div>

                <div className="flex items-end justify-center px-2">
                  <CylindricalTankSvg
                    name={WATER_TANKS_STATIC.tank3.name}
                    capacityL={WATER_TANKS_STATIC.tank3.capacityL}
                    levelPct={WATER_TANKS_STATIC.tank3.levelPct}
                    volumeL={WATER_TANKS_STATIC.tank3.volumeL}
                    large
                  />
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

      {/* ═══════════ ROW 1: 5 TOP KPI CARDS (REVISED PER USER SPEC) ═══════════ */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3">
        {/* KPI 1: Total Produksi Hari Ini (Deep Well 3 saja) */}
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
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-sky-500/12 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
              <svg className="w-4.5 h-4.5" fill="currentColor" viewBox="0 0 24 24">
                <path d="M12 2.69l5.66 5.66a8 8 0 11-11.31 0z" />
              </svg>
            </span>
            <div className="text-xl font-extrabold font-mono text-emerald-600 dark:text-emerald-400 leading-tight">
              {formatIdNum(dw3TodayM3, 1)} <span className="text-xs font-bold">m³</span>
            </div>
          </div>
          <div className="mt-2 text-[10.5px] font-mono font-semibold text-[#47729f] dark:text-slate-400">
            Deep Well 3 (DW-3)
          </div>
        </div>

        {/* KPI 2: Konsumsi Factory 1 (Tank-3 saja) */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
              {isEn ? "Factory 1 Consumption" : "Konsumsi Factory 1"}
            </span>
            <span
              title={isEn ? "Static preview (API not connected)" : "Data statis (API belum tersedia)"}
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
              <div className="mt-0.5 text-[11px] font-mono font-bold text-emerald-600 dark:text-emerald-400 leading-tight">
                {formatIdInt(factory1TodayLiters)} L{" "}
                <span className="font-sans font-semibold text-[#47729f] dark:text-slate-400">
                  {isEn ? "today" : "hari ini"}
                </span>
              </div>
            </div>
          </div>
          <div className="mt-2 text-[10.5px] font-mono font-semibold text-[#47729f] dark:text-slate-400">
            Tank-3 • Level {WATER_TANKS_STATIC.tank3.levelPct}%
          </div>
        </div>

        {/* KPI 3: Konsumsi Factory 2 (Tank-1 & Tank-2 = DW-3 - Factory 1 Tank-3) */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
              {isEn ? "Factory 2 Consumption" : "Konsumsi Factory 2"}
            </span>
            <span
              title={isEn ? "Calculated: DW-3 Today − Factory 1 (Tank-3)" : "Dihitung: Total DW-3 Hari Ini − Konsumsi Factory 1 (Tank-3)"}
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
              <div className="mt-0.5 text-[11px] font-mono font-bold text-cyan-600 dark:text-cyan-400 leading-tight">
                {formatIdInt(factory2TodayLiters)} L{" "}
                <span className="font-sans font-semibold text-[#47729f] dark:text-slate-400">
                  {isEn ? "today" : "hari ini"}
                </span>
              </div>
            </div>
          </div>
          <div className="mt-2 text-[10.5px] font-mono font-semibold text-[#47729f] dark:text-slate-400">
            Tank-1 ({WATER_TANKS_STATIC.tank1.levelPct}%) & Tank-2 ({WATER_TANKS_STATIC.tank2.levelPct}%) • DW-3 − Fact-1
          </div>
        </div>

        {/* KPI 4: Konsumsi Bulan Ini (Total) */}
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
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-indigo-500/12 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
              <svg className="w-4.5 h-4.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <rect x="3" y="4" width="18" height="17" rx="2" />
                <path strokeLinecap="round" d="M8 2v4M16 2v4M3 10h18" />
              </svg>
            </span>
            <div className="text-xl font-extrabold font-mono text-[#002b5c] dark:text-slate-100 leading-tight">
              {formatIdNum(WATER_KPI_STATIC.monthlyConsumptionM3, 1)} <span className="text-xs font-bold">m³</span>
            </div>
          </div>
          <div className="mt-2 text-[10.5px] font-semibold text-[#47729f] dark:text-slate-400">
            {isEn ? "Total month-to-date" : "Total akumulasi bulan ini"}
          </div>
        </div>

        {/* KPI 5: kW Realtime */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
              {isEn ? "Realtime Power (kW)" : "Daya Aktif Realtime"}
            </span>
            <span
              title={isEn ? "Static preview (API not connected)" : "Data statis (API belum tersedia)"}
              className="w-2 h-2 rounded-full bg-amber-400 shrink-0"
            />
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
              <svg className="w-4.5 h-4.5" fill="currentColor" viewBox="0 0 24 24">
                <path d="M13 2L3 14h7l-1 8 10-12h-7l1-8z" />
              </svg>
            </span>
            <div className="text-xl font-extrabold font-mono text-amber-600 dark:text-amber-400 leading-tight">
              {formatIdNum(WATER_KPI_STATIC.realtimeActivePowerKw, 1)} <span className="text-xs font-bold">kW</span>
            </div>
          </div>
          <div className="mt-2 text-[10.5px] font-semibold text-[#47729f] dark:text-slate-400">
            {isEn ? "Deep Well Pump (Realtime)" : "Pompa Deep Well (Realtime)"}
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

      {/* ═══════════ ROW 3: TREND (DW-3 24H HOURLY), CONSUMPTION & PUMP ENERGY (WH-7 STYLE) ═══════════ */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* Card 1 (5 cols): Tren Produksi Deep Well (24 Jam Terakhir — DW-3, Interval 1 Jam) */}
        <div className="lg:col-span-5 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                {isEn ? "Deep Well Production Trend (24h)" : "Tren Produksi Deep Well (24 Jam Terakhir)"}
              </h3>
              <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-[#e8f3ff] dark:bg-sky-950/60 text-[#1f6fb5] dark:text-sky-300 border border-[#acd3ff] dark:border-sky-800/60 whitespace-nowrap">
                {isEn ? "DW-3 • 1h Interval" : "DW-3 • Per 1 Jam"}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <StaticApiBadge compact />
              <ZoomExpandButton onClick={() => setZoomView("trend")} />
            </div>
          </div>
          <div className="p-3.5 flex-1 flex flex-col justify-center">
            <div className="h-[250px] w-full">
              <Line data={trendChartData} options={trendChartOptions} />
            </div>
          </div>
        </div>

        {/* Card 2 (3 cols): Konsumsi Deep Well */}
        <div className="lg:col-span-3 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
              {isEn ? "Deep Well Consumption" : "Konsumsi Deep Well"}
            </h3>
            <StaticApiBadge compact />
          </div>
          <div className="p-3 flex-1 flex flex-col">
            <div className="overflow-x-auto scrollbar-thin flex-1 flex flex-col">
              <table className="w-full h-full flex-1 min-w-[250px] text-xs border-collapse">
                <thead className="h-9">
                  <tr className="h-9 border-b border-[#acd3ff]/50 dark:border-slate-800 text-[10.5px] font-bold text-[#47729f] dark:text-slate-400">
                    <th className="py-1.5 px-1.5 text-left">{isEn ? "Period" : "Periode"}</th>
                    <th className="py-1.5 px-1.5 text-right">DW-3 (m³)</th>
                    <th className="py-1.5 px-1.5 text-right">DW-4 (m³)</th>
                    <th className="py-1.5 px-1.5 text-right">Total (m³)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {OVERVIEW_CONSUMPTION_TABLE.map((row) => (
                    <tr key={row.period} className="hover:bg-[#f8fbff] dark:hover:bg-slate-900/50">
                      <td className="py-2.5 px-1.5 font-bold text-[#002b5c] dark:text-slate-200 whitespace-nowrap">
                        {isEn ? row.periodEn : row.period}
                      </td>
                      <td className="py-2.5 px-1.5 text-right font-mono font-semibold text-[#47729f] dark:text-slate-300">
                        {formatIdNum(row.dw3M3, 1)}
                      </td>
                      <td className="py-2.5 px-1.5 text-right font-mono font-semibold text-[#47729f] dark:text-slate-300">
                        {formatIdNum(row.dw4M3, 1)}
                      </td>
                      <td className="py-2.5 px-1.5 text-right font-mono font-extrabold text-[#002b5c] dark:text-white">
                        {formatIdNum(row.totalM3, 1)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Card 3 (4 cols): Konsumsi Energi Pompa (Identical parameter layout to WH-7 HVAC Energy!) */}
        <div className="lg:col-span-4 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-7 h-7 rounded-lg bg-amber-500/15 border border-amber-400/35 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M13 2L3 14h7l-1 8 10-12h-7l1-8z" />
                </svg>
              </span>
              <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                {isEn ? "Pump Energy Consumption" : "Konsumsi Energi Pompa"}
              </h3>
            </div>
            <StaticApiBadge compact />
          </div>

          <div className="p-3.5 flex-1 flex flex-col justify-between gap-2">
            {/* Row 1: Active Power */}
            <div className="rounded-xl border border-[#acd3ff]/70 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/70 px-3.5 py-2.5 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#47729f] dark:text-slate-300">
                {isEn ? "Active Power" : "Daya Aktif"}
              </span>
              <span className="font-mono text-sm sm:text-base font-extrabold text-[#1f6fb5] dark:text-sky-400 whitespace-nowrap">
                {formatIdNum(OVERVIEW_PUMP_ENERGY.activePowerKw, 1)} kW
              </span>
            </div>

            {/* Row 2: Today's Energy */}
            <div className="rounded-xl border border-[#acd3ff]/70 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/70 px-3.5 py-2.5 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#47729f] dark:text-slate-300">
                {isEn ? "Today's Energy" : "Energi Hari Ini"}
              </span>
              <span className="font-mono text-sm sm:text-base font-extrabold text-[#002b5c] dark:text-slate-100 whitespace-nowrap">
                {formatIdNum(OVERVIEW_PUMP_ENERGY.energyTodayKwh, 1)} kWh
              </span>
            </div>

            {/* Row 3: Monthly Energy */}
            <div className="rounded-xl border border-[#acd3ff]/70 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/70 px-3.5 py-2.5 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#47729f] dark:text-slate-300">
                {isEn ? "Monthly Energy" : "Energi Bulan Ini"}
              </span>
              <span className="font-mono text-sm sm:text-base font-extrabold text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                {formatIdNum(OVERVIEW_PUMP_ENERGY.energyMonthKwh, 1)} kWh
              </span>
            </div>

            {/* Row 4: Power Factor (PF) */}
            <div className="rounded-xl border border-[#acd3ff]/70 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/70 px-3.5 py-2.5 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#47729f] dark:text-slate-300">
                Power Factor (PF)
              </span>
              <span className="font-mono text-sm sm:text-base font-extrabold text-[#002b5c] dark:text-slate-100 whitespace-nowrap">
                {OVERVIEW_PUMP_ENERGY.powerFactor.toFixed(3)}
              </span>
            </div>

            {/* Row 5: Today's Cost & Monthly Cost side-by-side (matching WH-7) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-0.5">
              <div className="rounded-xl border border-emerald-300/70 dark:border-emerald-800/60 bg-emerald-50/75 dark:bg-emerald-950/30 px-3 py-2">
                <div className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
                  {isEn ? "Today's Cost" : "Biaya Hari Ini"}
                </div>
                <div className="mt-0.5 font-mono text-xs sm:text-sm font-extrabold text-emerald-800 dark:text-emerald-300 truncate">
                  {formatIdRp(OVERVIEW_PUMP_ENERGY.costTodayRp)}
                </div>
              </div>
              <div className="rounded-xl border border-sky-300/70 dark:border-sky-800/60 bg-sky-50/75 dark:bg-sky-950/30 px-3 py-2">
                <div className="text-[11px] font-bold text-[#1f6fb5] dark:text-sky-400">
                  {isEn ? "Monthly Cost" : "Biaya Bulan Ini"}
                </div>
                <div className="mt-0.5 font-mono text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-sky-300 truncate">
                  {formatIdRp(OVERVIEW_PUMP_ENERGY.costMonthRp)}
                </div>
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
              ? "Deep Well Production Trend (24h — DW-3 Hourly)"
              : "Tren Produksi Deep Well (24 Jam — DW-3 Per Jam)"
        }
        subtitle={
          zoomView === "diagram"
            ? isEn
              ? "Deep Well DW-3 → Factory 2 (Tank-1 & Tank-2) → Factory 1 (Tank-3)"
              : "Deep Well DW-3 → Factory 2 (Tank-1 & Tank-2) → Factory 1 (Tank-3)"
            : isEn
              ? "Polling interval: 1 hour (24-hour range)"
              : "Interval data: per 1 jam (rentang 24 jam)"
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
