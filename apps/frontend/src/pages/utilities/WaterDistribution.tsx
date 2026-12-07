import { useMemo, useState } from "react";
import { Doughnut, Line } from "react-chartjs-2";
import type { ChartOptions } from "chart.js";
import "../../components/charts/chartjs";
import { useSystemStore } from "../../store/system.store";
import { useTranslation } from "../../i18n/useTranslation";
import {
  StaticApiBadge,
  TargetCircularGauge,
  WaterSubNav,
  WaterZoomModal,
  ZoomExpandButton
} from "../../components/water/WaterShared";
import {
  DIST_DONUT_RANKED,
  DIST_FACTORY1_SUBLINES,
  DIST_MAIN_LINES,
  DIST_SOURCE_PUMPS,
  DIST_TOTAL_SUMMARY,
  DIST_TREND_24H,
  formatIdInt,
  formatIdNum,
  WATER_KPI_STATIC,
  WATER_TANKS_STATIC
} from "../../data/waterMockupData";

function DistNodeIcon({ id }: { id: string }) {
  if (id.includes("hydrant")) {
    return (
      <svg className="w-4 h-4 text-rose-500 shrink-0" fill="currentColor" viewBox="0 0 24 24">
        <path d="M12 2a3 3 0 00-3 3H7v2h10V5h-2a3 3 0 00-3-3zm-5 7H5v5h2v5H5v2h14v-2h-2v-5h2V9h-2V8H7v1zm3 2h4v4h-4v-4z" />
      </svg>
    );
  }
  if (id === "factory-1") {
    return (
      <svg className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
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
  if (id === "csr") {
    return (
      <svg className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" fill="currentColor" viewBox="0 0 24 24">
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
  const [zoomView, setZoomView] = useState<"diagram" | "trend" | "donut" | null>(null);
  const [diagramZoom, setDiagramZoom] = useState<number>(100);

  const flowTrendData = useMemo(
    () => ({
      labels: DIST_TREND_24H.labels,
      datasets: DIST_TREND_24H.series.map((s) => ({
        label: s.label,
        data: s.values,
        borderColor: s.color,
        backgroundColor: s.color,
        borderWidth: 1.9,
        pointRadius: 2.2,
        pointHoverRadius: 4,
        tension: 0.28,
        fill: false
      }))
    }),
    []
  );

  const flowTrendOptions = useMemo<ChartOptions<"line">>(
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
          max: 20,
          ticks: {
            stepSize: 2,
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 9.5, weight: "bold" }
          },
          grid: { color: isDark ? "rgba(51, 65, 85, 0.35)" : "rgba(172, 211, 255, 0.35)" },
          title: {
            display: true,
            text: "Flow (m³/h)",
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 10, weight: "bold" }
          }
        }
      }
    }),
    [isDark]
  );

  const donutData = useMemo(
    () => ({
      labels: DIST_DONUT_RANKED.map((d) => d.label),
      datasets: [
        {
          data: DIST_DONUT_RANKED.map((d) => d.value),
          backgroundColor: DIST_DONUT_RANKED.map((d) => d.color),
          borderColor: isDark ? "#020617" : "#ffffff",
          borderWidth: 2,
          hoverOffset: 4
        }
      ]
    }),
    [isDark]
  );

  const donutOptions = useMemo<ChartOptions<"doughnut">>(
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
              const item = DIST_DONUT_RANKED[ctx.dataIndex];
              return ` ${item.label}: ${formatIdNum(item.value, 1)} m³ (${formatIdNum(item.sharePct, 1)}%)`;
            }
          }
        }
      }
    }),
    [isDark]
  );

  const renderFlowDiagramGrid = (scalePct = 100) => {
    const scale = scalePct / 100;
    return (
      <div className="overflow-x-auto scrollbar-thin">
        <div className="min-w-[1140px] flex justify-center rounded-xl border border-[#acd3ff]/60 dark:border-slate-800 bg-[#fbfdff] dark:bg-slate-900/50 p-4 sm:p-5">
          <div
            className="mx-auto w-fit transition-transform duration-150 origin-top"
            style={scale !== 1 ? { transform: `scale(${scale})`, marginBottom: `${Math.max(0, (scale - 1) * 460)}px` } : undefined}
          >
            {/* 4-Column Horizontal Distribution Flow Layout (Centered!) */}
            <div className="grid grid-cols-[205px_46px_325px_72px_142px_42px_290px] items-center">
              {/* COL 1: Tank-1, Tank-2 & DW Pumps (DW-3 / DW-4) */}
              <div className="flex flex-col justify-between gap-4">
                {/* Tank-1 */}
                <div className="rounded-xl border border-amber-300/80 dark:border-amber-700/60 bg-gradient-to-b from-amber-50/90 to-amber-100/70 dark:from-amber-950/40 dark:to-amber-900/25 p-3 shadow-xs text-center">
                  <div className="flex items-center justify-center gap-1.5 text-xs font-extrabold text-[#002b5c] dark:text-amber-200">
                    <span className="w-3.5 h-3.5 rounded-sm bg-sky-500/80 inline-block" />
                    <span>{WATER_TANKS_STATIC.tank1.name}</span>
                  </div>
                  <div className="mt-1 text-2xl font-extrabold font-mono text-amber-600 dark:text-amber-400">
                    {WATER_TANKS_STATIC.tank1.levelPct}%
                  </div>
                  <div className="text-[11px] font-mono font-bold text-[#47729f] dark:text-slate-300">
                    {formatIdInt(WATER_TANKS_STATIC.tank1.capacityL)} L
                  </div>
                  <div className="text-[10.5px] font-mono font-semibold text-[#47729f] dark:text-slate-400">
                    ({formatIdInt(WATER_TANKS_STATIC.tank1.volumeL)} L)
                  </div>
                </div>

                {/* Tank-2 */}
                <div className="rounded-xl border border-emerald-300/80 dark:border-emerald-700/60 bg-gradient-to-b from-emerald-50/90 to-emerald-100/70 dark:from-emerald-950/40 dark:to-emerald-900/25 p-3 shadow-xs text-center">
                  <div className="flex items-center justify-center gap-1.5 text-xs font-extrabold text-[#002b5c] dark:text-emerald-200">
                    <span className="w-3.5 h-3.5 rounded-sm bg-sky-500/80 inline-block" />
                    <span>{WATER_TANKS_STATIC.tank2.name}</span>
                  </div>
                  <div className="mt-1 text-2xl font-extrabold font-mono text-emerald-600 dark:text-emerald-400">
                    {WATER_TANKS_STATIC.tank2.levelPct}%
                  </div>
                  <div className="text-[11px] font-mono font-bold text-[#47729f] dark:text-slate-300">
                    {formatIdInt(WATER_TANKS_STATIC.tank2.capacityL)} L
                  </div>
                  <div className="text-[10.5px] font-mono font-semibold text-[#47729f] dark:text-slate-400">
                    ({formatIdInt(WATER_TANKS_STATIC.tank2.volumeL)} L)
                  </div>
                </div>

                {/* Upward Feed Connector */}
                <div className="flex items-center justify-around -my-2 px-6 text-sky-500">
                  <svg className="w-4 h-6" viewBox="0 0 16 24" fill="none">
                    <path d="M8 22V6" stroke="currentColor" strokeWidth="2" strokeDasharray="3 2" />
                    <path d="M4 8l4-6 4 6H4z" fill="currentColor" />
                  </svg>
                  <svg className="w-4 h-6" viewBox="0 0 16 24" fill="none">
                    <path d="M8 22V6" stroke="currentColor" strokeWidth="2" strokeDasharray="3 2" />
                    <path d="M4 8l4-6 4 6H4z" fill="currentColor" />
                  </svg>
                </div>

                {/* DW Pump DW-3 & DW-4 */}
                <div className="grid grid-cols-2 gap-2">
                  {DIST_SOURCE_PUMPS.map((pump) => (
                    <div
                      key={pump.id}
                      className="rounded-xl border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-900 p-2 text-center shadow-2xs"
                    >
                      <div className="text-[9.5px] font-bold text-[#47729f] dark:text-slate-400">DW Pump</div>
                      <div className="text-xs font-extrabold text-[#002b5c] dark:text-white">{pump.label}</div>
                      <div className="mt-1 inline-flex items-center gap-1 px-1.5 py-0.2 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[9.5px] font-extrabold">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                        {pump.status}
                      </div>
                      <div className="mt-1 text-[10px] font-mono font-bold text-[#1f6fb5] dark:text-sky-400">
                        {formatIdNum(pump.flowLpm, 1)} L/min
                      </div>
                      <div className="text-[10px] font-mono font-extrabold text-[#002b5c] dark:text-slate-200">
                        {formatIdNum(pump.dailyM3, 1)} m³
                      </div>
                      <div className="text-[8.5px] font-semibold text-slate-400">
                        ({isEn ? "Today" : "Hari Ini"})
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* SVG CONNECTOR 1: Tanks -> 8-Line Manifold */}
              <div className="h-[448px] flex items-center justify-center">
                <svg width="46" height="448" viewBox="0 0 46 448" fill="none" className="text-sky-500">
                  <path d="M0 78H16V230H0" stroke="currentColor" strokeWidth="2.8" fill="none" />
                  <path d="M16 28V420" stroke="currentColor" strokeWidth="2.8" />
                  {[28, 84, 140, 196, 252, 308, 364, 420].map((y) => (
                    <g key={y}>
                      <path d={`M16 ${y}H39`} stroke="currentColor" strokeWidth="2.2" />
                      <path d={`M36 ${y - 4}L44 ${y}L36 ${y + 4}Z`} fill="currentColor" />
                    </g>
                  ))}
                </svg>
              </div>

              {/* COL 2: 8 Main Distribution Lines */}
              <div className="space-y-2">
                {DIST_MAIN_LINES.map((line) => {
                  const cardCls =
                    line.accent === "danger"
                      ? "border-rose-300/80 dark:border-rose-700/60 bg-white dark:bg-slate-900"
                      : line.accent === "amber"
                        ? "border-amber-400/90 dark:border-amber-600/70 bg-white dark:bg-slate-900"
                        : "border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-900";
                  const pillCls =
                    line.accent === "danger"
                      ? "bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300"
                      : line.accent === "amber"
                        ? "bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300"
                        : "bg-emerald-50 dark:bg-emerald-950/35 text-emerald-700 dark:text-emerald-300";

                  return (
                    <div
                      key={line.id}
                      className={`rounded-xl border ${cardCls} overflow-hidden shadow-2xs flex items-stretch justify-between min-h-[48px]`}
                    >
                      <div className="px-2.5 py-1.5 flex items-center gap-2 min-w-0 flex-1">
                        <DistNodeIcon id={line.id} />
                        <div className="min-w-0">
                          <div className="text-xs font-extrabold text-[#002b5c] dark:text-slate-100 leading-tight truncate">
                            {line.label}
                          </div>
                          <div className="text-[10px] font-mono font-bold text-[#1f6fb5] dark:text-sky-400 whitespace-nowrap">
                            {formatIdNum(line.flowLpm, 1)} L/min{" "}
                            <span className="text-slate-300 dark:text-slate-600">|</span>{" "}
                            {formatIdNum(line.flowM3h, 2)} m³/h
                          </div>
                        </div>
                      </div>

                      <div className={`px-2.5 py-1.5 text-right flex flex-col justify-center shrink-0 min-w-[106px] ${pillCls}`}>
                        <div className="text-[9px] font-bold opacity-85 leading-none">
                          {isEn ? "Today Usage" : "Konsumsi Hari Ini"}
                        </div>
                        <div className="mt-0.5 text-xs font-extrabold font-mono leading-tight whitespace-nowrap">
                          {formatIdNum(line.dailyM3, 1)} m³
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* SVG CONNECTOR 2: Orange Dashed PIPELINE from Factory-1 to Factory-1 Tank */}
              <div className="h-[448px] relative flex items-center justify-center">
                <svg width="72" height="448" viewBox="0 0 72 448" fill="none" className="text-amber-500">
                  <path
                    d="M0 364H34V216H63"
                    stroke="currentColor"
                    strokeWidth="2.8"
                    strokeDasharray="6 4"
                    fill="none"
                  />
                  <path d="M59 211L70 216L59 221Z" fill="currentColor" />
                </svg>
                <span className="absolute top-[186px] left-1 px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[9px] font-extrabold tracking-wider">
                  PIPELINE
                </span>
              </div>

              {/* COL 3: Factory-1 Tank */}
              <div className="flex flex-col items-center justify-center">
                <div className="w-full rounded-xl border border-emerald-300/90 dark:border-emerald-700/60 bg-gradient-to-b from-emerald-50/90 to-cyan-50/90 dark:from-emerald-950/40 dark:to-cyan-950/35 p-3.5 shadow-sm text-center">
                  <div className="flex items-center justify-center gap-1.5 text-xs font-extrabold text-[#002b5c] dark:text-emerald-200">
                    <span className="w-3.5 h-3.5 rounded-sm bg-sky-500/80 inline-block" />
                    <span>Factory-1 Tank</span>
                  </div>
                  <div className="mt-1.5 text-3xl font-extrabold font-mono text-emerald-600 dark:text-emerald-400">
                    {WATER_TANKS_STATIC.tank3.levelPct}%
                  </div>
                  <div className="mt-1 text-[11px] font-mono font-bold text-[#47729f] dark:text-slate-300">
                    {formatIdInt(WATER_TANKS_STATIC.tank3.capacityL)} L
                  </div>
                  <div className="text-[10.5px] font-mono font-semibold text-[#47729f] dark:text-slate-400">
                    ({formatIdInt(WATER_TANKS_STATIC.tank3.volumeL)} L)
                  </div>
                </div>
              </div>

              {/* SVG CONNECTOR 3: Factory-1 Tank -> 6 Sub-Distribution Lines */}
              <div className="h-[344px] flex items-center justify-center">
                <svg width="42" height="344" viewBox="0 0 42 344" fill="none" className="text-sky-500">
                  <path d="M0 172H15" stroke="currentColor" strokeWidth="2.4" strokeDasharray="4 3" />
                  <path d="M15 28V316" stroke="currentColor" strokeWidth="2.2" strokeDasharray="4 3" />
                  {[28, 86, 144, 202, 260, 316].map((y) => (
                    <g key={y}>
                      <path d={`M15 ${y}H34`} stroke="currentColor" strokeWidth="2" strokeDasharray="4 3" />
                      <path d={`M32 ${y - 4}L40 ${y}L32 ${y + 4}Z`} fill="currentColor" />
                    </g>
                  ))}
                </svg>
              </div>

              {/* COL 4: 6 Factory-1 Sub-Distribution Lines */}
              <div className="space-y-2.5">
                {DIST_FACTORY1_SUBLINES.map((sub) => {
                  const isDanger = sub.accent === "danger";
                  return (
                    <div
                      key={sub.id}
                      className={`rounded-xl border ${
                        isDanger
                          ? "border-rose-300/80 dark:border-rose-700/60"
                          : "border-[#acd3ff] dark:border-slate-700"
                      } bg-white dark:bg-slate-900 overflow-hidden shadow-2xs flex items-stretch justify-between min-h-[48px]`}
                    >
                      <div className="px-2.5 py-1.5 flex items-center gap-2 min-w-0 flex-1">
                        <DistNodeIcon id={sub.id} />
                        <div className="min-w-0">
                          <div className="text-xs font-extrabold text-[#002b5c] dark:text-slate-100 leading-tight truncate">
                            {sub.label}
                          </div>
                          <div className="text-[10px] font-mono font-bold text-[#1f6fb5] dark:text-sky-400 whitespace-nowrap">
                            {formatIdNum(sub.flowLpm, 1)} L/min{" "}
                            <span className="text-slate-300 dark:text-slate-600">|</span>{" "}
                            {formatIdNum(sub.flowM3h, 2)} m³/h
                          </div>
                        </div>
                      </div>

                      <div
                        className={`px-2.5 py-1.5 text-right flex flex-col justify-center shrink-0 min-w-[94px] ${
                          isDanger
                            ? "bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300"
                            : "bg-emerald-50 dark:bg-emerald-950/35 text-emerald-700 dark:text-emerald-300"
                        }`}
                      >
                        <div className="text-[9px] font-bold opacity-85 leading-none">
                          {isEn ? "Today Usage" : "Konsumsi Hari Ini"}
                        </div>
                        <div className="mt-0.5 text-xs font-extrabold font-mono leading-tight whitespace-nowrap">
                          {formatIdNum(sub.dailyM3, 1)} m³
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
                  ? "Real-time Distribution Network, Flow Rate & Daily Consumption Monitoring"
                  : "Sistem Distribusi, Flow, dan Konsumsi Realtime"}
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

      {/* ═══════════ ROW 1: 6 EXECUTIVE KPI CARDS ═══════════ */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
        {/* KPI 1 */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex items-center gap-3">
          <span className="w-10 h-10 rounded-xl bg-sky-500/12 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
            <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
              <path d="M12 2.69l5.66 5.66a8 8 0 11-11.31 0z" />
            </svg>
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
                {isEn ? "Total Production" : "Total Produksi"}
              </span>
              <span title={isEn ? "Static preview" : "Data statis (API belum ada)"} className="w-2 h-2 rounded-full bg-amber-400 shrink-0" />
            </div>
            <div className="mt-0.5 text-lg font-extrabold font-mono text-[#002b5c] dark:text-white leading-tight">
              {formatIdNum(WATER_KPI_STATIC.distTotalProductionM3h, 1)} <span className="text-xs font-bold">m³/h</span>
            </div>
          </div>
        </div>

        {/* KPI 2 */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex items-center gap-3">
          <span className="w-10 h-10 rounded-xl bg-cyan-500/12 text-cyan-600 dark:text-cyan-400 flex items-center justify-center shrink-0">
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
              <circle cx="12" cy="5" r="2.2" />
              <circle cx="5" cy="18" r="2.2" />
              <circle cx="19" cy="18" r="2.2" />
              <path strokeLinecap="round" d="M12 7.2V12m0 0l-5.2 4.3M12 12l5.2 4.3" />
            </svg>
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
                {isEn ? "Total Distribution" : "Total Distribusi"}
              </span>
              <span title={isEn ? "Static preview" : "Data statis (API belum ada)"} className="w-2 h-2 rounded-full bg-amber-400 shrink-0" />
            </div>
            <div className="mt-0.5 text-lg font-extrabold font-mono text-[#002b5c] dark:text-white leading-tight">
              {formatIdNum(WATER_KPI_STATIC.totalDistributionTodayM3, 1)} <span className="text-xs font-bold">m³/h</span>
            </div>
          </div>
        </div>

        {/* KPI 3 */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex items-center gap-3">
          <span className="w-10 h-10 rounded-xl bg-blue-500/12 text-[#1f6fb5] dark:text-sky-400 flex items-center justify-center shrink-0">
            <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
              <path d="M12 2.69l5.66 5.66a8 8 0 11-11.31 0z" />
            </svg>
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
                {isEn ? "Consumption Today" : "Konsumsi Hari Ini"}
              </span>
              <span title={isEn ? "Static preview" : "Data statis (API belum ada)"} className="w-2 h-2 rounded-full bg-amber-400 shrink-0" />
            </div>
            <div className="mt-0.5 text-lg font-extrabold font-mono text-[#002b5c] dark:text-white leading-tight">
              {formatIdNum(WATER_KPI_STATIC.consumptionTodayM3, 1)} <span className="text-xs font-bold">m³</span>
            </div>
          </div>
        </div>

        {/* KPI 4 */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex items-center gap-3">
          <span className="w-10 h-10 rounded-xl bg-indigo-500/12 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
              <rect x="3" y="4" width="18" height="17" rx="2" />
              <path strokeLinecap="round" d="M8 2v4M16 2v4M3 10h18" />
            </svg>
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
                {isEn ? "Monthly Consumption" : "Konsumsi Bulan Ini"}
              </span>
              <span title={isEn ? "Static preview" : "Data statis (API belum ada)"} className="w-2 h-2 rounded-full bg-amber-400 shrink-0" />
            </div>
            <div className="mt-0.5 text-lg font-extrabold font-mono text-[#002b5c] dark:text-white leading-tight">
              {formatIdNum(WATER_KPI_STATIC.monthlyConsumptionM3, 1)} <span className="text-xs font-bold">m³</span>
            </div>
          </div>
        </div>

        {/* KPI 5 */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex items-center gap-3">
          <span className="w-10 h-10 rounded-xl bg-sky-500/12 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
              <circle cx="12" cy="12" r="8" />
              <circle cx="12" cy="12" r="4" />
              <circle cx="12" cy="12" r="1.2" fill="currentColor" />
            </svg>
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
                {isEn ? "Monthly Target" : "Target Bulan"}
              </span>
              <span title={isEn ? "Static preview" : "Data statis (API belum ada)"} className="w-2 h-2 rounded-full bg-amber-400 shrink-0" />
            </div>
            <div className="mt-0.5 text-lg font-extrabold font-mono text-[#002b5c] dark:text-white leading-tight">
              {formatIdNum(WATER_KPI_STATIC.monthlyTargetM3, 1)} <span className="text-xs font-bold">m³</span>
            </div>
          </div>
        </div>

        {/* KPI 6 */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex items-center justify-between gap-2.5">
          <TargetCircularGauge percent={WATER_KPI_STATIC.monthlyTargetPct} size={50} />
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[11px] font-extrabold text-[#002b5c] dark:text-slate-100 leading-tight">
                {isEn ? "Monthly Achievement" : "Capaian Target Bulan Ini"}
              </span>
              <span title={isEn ? "Static preview" : "Data statis (API belum ada)"} className="w-2 h-2 rounded-full bg-amber-400 shrink-0" />
            </div>
          </div>
        </div>
      </section>

      {/* ═══════════ ROW 2: FULL P&ID FLOW DIAGRAM (MOCKUP 2) ═══════════ */}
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
          <div className="flex items-center gap-2 shrink-0">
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

      {/* ═══════════ ROW 3: BOTTOM 3 ANALYTICS CARDS ═══════════ */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* Card 1 (4 cols): KONSUMSI DISTRIBUSI (HARI INI) */}
        <div className="xl:col-span-4 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs sm:text-sm font-extrabold uppercase tracking-wide text-[#002b5c] dark:text-slate-100 truncate">
              {isEn ? "Distribution Consumption (Today)" : "Konsumsi Distribusi (Hari Ini)"}
            </h3>
            <StaticApiBadge compact />
          </div>

          <div className="p-3 flex-1 flex flex-col">
            <div className="overflow-x-auto scrollbar-thin flex-1">
              <table className="w-full min-w-[400px] text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[#acd3ff]/60 dark:border-slate-800 text-[10.5px] font-bold text-[#47729f] dark:text-slate-400">
                    <th className="py-2 px-1.5 text-center">No</th>
                    <th className="py-2 px-2 text-left">{isEn ? "Line" : "Jalur Distribusi"}</th>
                    <th className="py-2 px-1.5 text-right">Flow (L/min)</th>
                    <th className="py-2 px-1.5 text-right">Flow (m³/h)</th>
                    <th className="py-2 px-1.5 text-right">{isEn ? "Usage (m³)" : "Konsumsi (m³)"}</th>
                    <th className="py-2 px-1.5 text-right">% Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {DIST_MAIN_LINES.map((row) => (
                    <tr key={row.id} className="hover:bg-[#f8fbff] dark:hover:bg-slate-900/50">
                      <td className="py-1.5 px-1.5 text-center font-mono text-[#47729f] dark:text-slate-400">
                        {row.no}
                      </td>
                      <td className="py-1.5 px-2 font-bold text-[#002b5c] dark:text-slate-100 whitespace-nowrap">
                        {row.label}
                      </td>
                      <td className="py-1.5 px-1.5 text-right font-mono font-semibold text-[#002b5c] dark:text-slate-200">
                        {formatIdNum(row.flowLpm, 1)}
                      </td>
                      <td className="py-1.5 px-1.5 text-right font-mono font-semibold text-[#002b5c] dark:text-slate-200">
                        {formatIdNum(row.flowM3h, 2)}
                      </td>
                      <td className="py-1.5 px-1.5 text-right font-mono font-extrabold text-[#002b5c] dark:text-white">
                        {formatIdNum(row.dailyM3, 1)}
                      </td>
                      <td className="py-1.5 px-1.5 text-right font-mono font-bold text-[#1f6fb5] dark:text-sky-400">
                        {formatIdNum(row.pctTotal, 1)}%
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="bg-[#1f6fb5] dark:bg-sky-900/70 text-white font-extrabold">
                    <td colSpan={2} className="py-2 px-2 rounded-bl-lg">
                      {isEn ? "Total Distribution" : "Total Distribusi"}
                    </td>
                    <td className="py-2 px-1.5 text-right font-mono">
                      {formatIdNum(DIST_TOTAL_SUMMARY.totalFlowLpm, 1)}
                    </td>
                    <td className="py-2 px-1.5 text-right font-mono">
                      {formatIdNum(DIST_TOTAL_SUMMARY.totalFlowM3h, 2)}
                    </td>
                    <td className="py-2 px-1.5 text-right font-mono">
                      {formatIdNum(DIST_TOTAL_SUMMARY.totalDailyM3, 1)}
                    </td>
                    <td className="py-2 px-1.5 text-right font-mono rounded-br-lg">
                      {formatIdNum(DIST_TOTAL_SUMMARY.totalPct, 1)}%
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        </div>

        {/* Card 2 (4 cols): TREND FLOW DISTRIBUSI (24 JAM TERAKHIR) */}
        <div className="xl:col-span-4 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs sm:text-sm font-extrabold uppercase tracking-wide text-[#002b5c] dark:text-slate-100 truncate">
              {isEn ? "Distribution Flow Trend (24h)" : "Trend Flow Distribusi (24 Jam Terakhir)"}
            </h3>
            <div className="flex items-center gap-1.5 shrink-0">
              <StaticApiBadge compact />
              <ZoomExpandButton onClick={() => setZoomView("trend")} />
            </div>
          </div>

          <div className="p-3.5 flex-1">
            <div className="h-[255px] w-full">
              <Line data={flowTrendData} options={flowTrendOptions} />
            </div>
          </div>
        </div>

        {/* Card 3 (4 cols): TOTAL KONSUMSI */}
        <div className="xl:col-span-4 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs sm:text-sm font-extrabold uppercase tracking-wide text-[#002b5c] dark:text-slate-100 truncate">
              {isEn ? "Total Consumption" : "Total Konsumsi"}
            </h3>
            <div className="flex items-center gap-1.5 shrink-0">
              <StaticApiBadge compact />
              <ZoomExpandButton onClick={() => setZoomView("donut")} />
            </div>
          </div>

          <div className="p-3.5 flex-1 flex flex-col justify-between gap-3">
            {/* Top 2 Summary Boxes */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="rounded-lg border border-[#acd3ff]/70 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/70 px-3 py-2">
                <div className="text-[10px] font-bold text-[#47729f] dark:text-slate-400">
                  {isEn ? "Today Consumption" : "Konsumsi Hari Ini"}
                </div>
                <div className="mt-0.5 text-sm sm:text-base font-extrabold font-mono text-[#002b5c] dark:text-white">
                  {formatIdNum(DIST_TOTAL_SUMMARY.totalDailyM3, 1)} <span className="text-xs font-bold">m³</span>
                </div>
              </div>
              <div className="rounded-lg border border-[#acd3ff]/70 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/70 px-3 py-2">
                <div className="text-[10px] font-bold text-[#47729f] dark:text-slate-400">
                  {isEn ? "Monthly Consumption" : "Konsumsi Bulan Ini"}
                </div>
                <div className="mt-0.5 text-sm sm:text-base font-extrabold font-mono text-[#002b5c] dark:text-white">
                  {formatIdNum(DIST_TOTAL_SUMMARY.totalMonthlyM3, 1)} <span className="text-xs font-bold">m³</span>
                </div>
              </div>
            </div>

            {/* Doughnut + Ranked Breakdown List */}
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-center flex-1">
              <div className="sm:col-span-5 relative h-[168px] flex items-center justify-center">
                <Doughnut data={donutData} options={donutOptions} />
                <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none text-center px-2">
                  <div className="text-sm font-extrabold font-mono text-[#002b5c] dark:text-white leading-tight">
                    {formatIdNum(DIST_TOTAL_SUMMARY.totalDailyM3, 1)}
                  </div>
                  <div className="text-[10px] font-bold text-[#47729f] dark:text-slate-400 leading-tight">
                    m³ ({isEn ? "Today" : "Hari Ini"})
                  </div>
                </div>
              </div>

              <div className="sm:col-span-7 space-y-1.5 text-[11px]">
                {DIST_DONUT_RANKED.map((item) => (
                  <div key={item.label} className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className="w-2.5 h-2.5 rounded-xs shrink-0"
                        style={{ backgroundColor: item.color }}
                      />
                      <span className="font-bold text-[#002b5c] dark:text-slate-200 truncate">
                        {item.label}
                      </span>
                    </div>
                    <div className="font-mono font-bold text-[#002b5c] dark:text-slate-100 whitespace-nowrap">
                      {formatIdNum(item.value, 1)} m³{" "}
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
      </section>

      {/* ═══════════ FULL-SCREEN ZOOM MODAL (DIAGRAM / FLOW TREND / DONUT) ═══════════ */}
      <WaterZoomModal
        open={zoomView !== null}
        onClose={() => setZoomView(null)}
        title={
          zoomView === "diagram"
            ? isEn
              ? "Water Distribution Flow Diagram"
              : "Flow Diagram Distribusi Air"
            : zoomView === "trend"
              ? isEn
                ? "Distribution Flow Trend (24h)"
                : "Trend Flow Distribusi (24 Jam Terakhir)"
              : isEn
                ? "Total Water Consumption Breakdown"
                : "Total Konsumsi Distribusi Air"
        }
        subtitle={
          zoomView === "diagram"
            ? isEn
              ? "DW-3 / DW-4 → Tank-1 & Tank-2 → 8 Main Lines → Factory-1 Tank → 6 Sub-Lines"
              : "DW-3 / DW-4 → Tank-1 & Tank-2 → 8 Jalur Utama → Factory-1 Tank → 6 Sub-Jalur"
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
        {zoomView === "diagram" && renderFlowDiagramGrid(diagramZoom)}
        {zoomView === "trend" && (
          <div className="h-[62vh] min-h-[360px] w-full">
            <Line data={flowTrendData} options={flowTrendOptions} />
          </div>
        )}
        {zoomView === "donut" && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center py-4 max-w-4xl mx-auto">
            <div className="lg:col-span-6 relative h-[340px] flex items-center justify-center">
              <Doughnut data={donutData} options={donutOptions} />
              <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none text-center">
                <div className="text-2xl font-extrabold font-mono text-[#002b5c] dark:text-white">
                  {formatIdNum(DIST_TOTAL_SUMMARY.totalDailyM3, 1)}
                </div>
                <div className="text-xs font-bold text-[#47729f] dark:text-slate-400">
                  m³ ({isEn ? "Today" : "Hari Ini"})
                </div>
              </div>
            </div>
            <div className="lg:col-span-6 space-y-2.5 text-sm">
              {DIST_DONUT_RANKED.map((item) => (
                <div
                  key={item.label}
                  className="flex items-center justify-between gap-3 rounded-lg border border-slate-100 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-950/60 px-3 py-2"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="w-3 h-3 rounded-xs shrink-0" style={{ backgroundColor: item.color }} />
                    <span className="font-bold text-[#002b5c] dark:text-slate-100">{item.label}</span>
                  </div>
                  <div className="font-mono font-extrabold text-[#002b5c] dark:text-white whitespace-nowrap">
                    {formatIdNum(item.value, 1)} m³{" "}
                    <span className="text-xs text-[#47729f] dark:text-slate-400">
                      ({formatIdNum(item.sharePct, 1)}%)
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </WaterZoomModal>
    </div>
  );
}
