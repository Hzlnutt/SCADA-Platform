import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Line } from "react-chartjs-2";
import type { ChartOptions } from "chart.js";
import "../../components/charts/chartjs";
import {
  createPltsExternalTooltipHandler,
  destroyPltsExternalTooltip
} from "../../components/electricity/pltsWeatherChart";
import { getSocket } from "../../services/socket.service";
import {
  downloadRawWaterAudit1sCsv,
  fetchRawWaterOverview,
  type RawWaterLivePayload,
  type RawWaterOverviewPayload,
  type WaterPm293LivePayload
} from "../../services/water.service";
import { useSystemStore } from "../../store/system.store";
import { useTranslation } from "../../i18n/useTranslation";
import {
  CylindricalTankSvg,
  StaticApiBadge,
  WaterLiveBadge,
  WaterNoApiEmptyState,
  WaterSubNav,
  WaterZoomModal,
  ZoomExpandButton
} from "../../components/water/WaterShared";
import {
  formatIdInt,
  formatIdNum,
  OVERVIEW_OPERATIONAL_INFO,
  WATER_TANKS_STATIC
} from "../../data/waterMockupData";

// Fixed SOP reference standards for raw water quality (values remain null until sensor API is connected)
const WATER_QUALITY_STANDARDS = [
  { parameter: "Turbidity", standard: "≤ 1,0 NTU" },
  { parameter: "Hardness", standard: "≤ 300 ppm" },
  { parameter: "pH", standard: "6,5 – 8,5" },
  { parameter: "TDS", standard: "≤ 500 ppm" }
];

export default function WaterOverview() {
  const theme = useSystemStore((state) => state.theme);
  const isDark = theme === "dark";
  const { language } = useTranslation();
  const isEn = language === "en";
  const [zoomView, setZoomView] = useState<"diagram" | "trend" | null>(null);
  const [diagramZoom, setDiagramZoom] = useState<number>(100);
  const [downloadingAuditCsv, setDownloadingAuditCsv] = useState(false);
  const [rawOverview, setRawOverview] = useState<RawWaterOverviewPayload | null>(null);
  const [rawLive, setRawLive] = useState<RawWaterLivePayload | null>(null);
  const [pm293Live, setPm293Live] = useState<WaterPm293LivePayload | null>(null);
  const [pumpTooltip, setPumpTooltip] = useState<{
    kind: "current" | "runHours";
    x: number;
    y: number;
  } | null>(null);
  const isDarkRef = useRef(isDark);
  isDarkRef.current = isDark;

  const externalTooltipHandler = useMemo(() => createPltsExternalTooltipHandler(isDarkRef), []);
  useEffect(() => () => destroyPltsExternalTooltip(), []);
  useEffect(() => {
    if (!pumpTooltip) return;
    const hide = () => setPumpTooltip(null);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("blur", hide);
    return () => {
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("blur", hide);
    };
  }, [pumpTooltip]);

  const loadRawWater = useCallback(() => {
    fetchRawWaterOverview()
      .then((data) => {
        setRawOverview(data);
        if (data?.live) {
          setRawLive((prev) => (!prev || data.live.ts >= prev.ts ? data.live : prev));
        }
        if (data?.pm293?.live) {
          const incoming = data.pm293.live;
          setPm293Live((prev) => (!prev || incoming.ts >= prev.ts ? incoming : prev));
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadRawWater();
    const iv = setInterval(loadRawWater, 15_000);
    return () => clearInterval(iv);
  }, [loadRawWater]);

  useEffect(() => {
    const socket = getSocket();
    const handleRawLive = (payload: RawWaterLivePayload) => {
      if (payload) setRawLive(payload);
    };
    const handlePm293Live = (payload: WaterPm293LivePayload) => {
      if (payload) setPm293Live(payload);
    };
    const handleConnect = () => socket.emit("water:subscribe");
    socket.on("water:raw_live", handleRawLive);
    socket.on("water:pm293_live", handlePm293Live);
    socket.on("connect", handleConnect);
    socket.emit("water:subscribe");
    return () => {
      socket.off("water:raw_live", handleRawLive);
      socket.off("water:pm293_live", handlePm293Live);
      socket.off("connect", handleConnect);
    };
  }, []);

  const apiOnline = Boolean(rawLive?.online);
  const pm293Online = Boolean(pm293Live?.online);
  const hasTodayDb = Boolean(rawOverview?.periods?.today?.hasData);
  const hasMonthDb = Boolean(rawOverview?.periods?.thisMonth?.hasData);
  const hasTrend24h = Boolean(rawOverview?.trend24h?.hasData);
  const hasPmTodayDb = Boolean(rawOverview?.pm293?.periods?.today?.hasData);
  const hasPmMonthDb = Boolean(rawOverview?.pm293?.periods?.thisMonth?.hasData);

  // Strictly real values from Ignition /raw_water + PM293 (electric_ew22) + PostgreSQL (ZERO dummy fallbacks)
  // Physical sensor mapping:
  //   - DW3_FlowRate_RW_F2 (dw3FlowM3h)  = Factory 2 flow rate
  //   - RWU3_Flow_Rate     (rwu3FlowM3h) = WFIU3 branch flow rate (Factory 1 partial)
  //   - Combined live flow               = Factory 2 + WFIU3
  const dw3FlowM3h =
    apiOnline && (rawLive?.dw3FlowM3h !== null && rawLive?.dw3FlowM3h !== undefined || rawLive?.rwu3FlowM3h !== null && rawLive?.rwu3FlowM3h !== undefined)
      ? Number(((rawLive?.dw3FlowM3h ?? 0) + (rawLive?.rwu3FlowM3h ?? 0)).toFixed(3))
      : null;
  const dw3FlowLpm = dw3FlowM3h !== null ? Number(((dw3FlowM3h * 1000) / 60).toFixed(1)) : null;
  // Deep Well 3 Pump status: prefer PM293 motor current (>= 1.5 A) when online because F2/F1 tank outflow can continue while pump is OFF
  const dw3Status: "RUN" | "STOP" | "OFFLINE" = pm293Online
    ? pm293Live?.pumpRunning
      ? "RUN"
      : "STOP"
    : apiOnline
      ? rawLive?.dw3Running
        ? "RUN"
        : "STOP"
      : "OFFLINE";

  const pmActivePowerKw =
    pm293Online && pm293Live?.activePowerKw !== null && pm293Live?.activePowerKw !== undefined
      ? pm293Live.activePowerKw
      : null;
  const pmCurrentAvg =
    pm293Online && pm293Live?.currentAvg !== null && pm293Live?.currentAvg !== undefined
      ? pm293Live.currentAvg
      : null;
  const dw3RunHours = pm293Live?.runHours ?? rawOverview?.pm293?.live?.runHours ?? null;

  const formatHm = (totalSeconds: number) => {
    const s = Math.max(0, Math.round(totalSeconds));
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    return isEn ? `${hrs}h ${mins}m` : `${hrs}j ${mins}m`;
  };
  const formatHms = (totalSeconds: number) => {
    const s = Math.max(0, Math.round(totalSeconds));
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    return isEn ? `${hrs}h ${mins}m ${secs}s` : `${hrs}j ${mins}m ${secs}d`;
  };
  const pmPowerFactor =
    pm293Online && pm293Live?.powerFactor !== null && pm293Live?.powerFactor !== undefined
      ? pm293Live.powerFactor
      : null;
  const pmTodayKwh = hasPmTodayDb ? rawOverview!.pm293!.periods.today.kwh : null;
  const pmTodayCostRp = hasPmTodayDb ? rawOverview!.pm293!.periods.today.costRp : null;
  const pmMonthKwh = hasPmMonthDb ? rawOverview!.pm293!.periods.thisMonth.kwh : null;
  const pmMonthCostRp = hasPmMonthDb ? rawOverview!.pm293!.periods.thisMonth.costRp : null;
  const pmTariffWbp = rawOverview?.pm293?.tariffs?.wbpRate ?? 1553.67;
  const pmTariffLwbp = rawOverview?.pm293?.tariffs?.lwbpRate ?? 1035.78;

  // LevelTank_RW belongs to Factory 2 raw water storage (Tank-1 & Tank-2, 2 × 50.000 L = 100.000 L)
  const factory2TankLevelPct =
    apiOnline && rawLive?.levelTankRwPct !== null && rawLive?.levelTankRwPct !== undefined
      ? rawLive.levelTankRwPct
      : null;
  const tank1VolumeL =
    factory2TankLevelPct !== null
      ? (rawLive?.tank1VolumeL ?? Math.round((factory2TankLevelPct / 100) * WATER_TANKS_STATIC.tank1.capacityL))
      : null;
  const tank2VolumeL =
    factory2TankLevelPct !== null
      ? (rawLive?.tank2VolumeL ?? Math.round((factory2TankLevelPct / 100) * WATER_TANKS_STATIC.tank2.capacityL))
      : null;

  // Prefer live 1-second per-second integrated today volume from Socket.IO `water:raw_live` (fallback to DB overview)
  const factory1TodayM3 =
    rawLive?.todayFactory1M3 !== null && rawLive?.todayFactory1M3 !== undefined
      ? rawLive.todayFactory1M3
      : hasTodayDb
        ? rawOverview!.periods.today.factory1M3
        : null;
  const factory2TodayM3 =
    rawLive?.todayFactory2M3 !== null && rawLive?.todayFactory2M3 !== undefined
      ? rawLive.todayFactory2M3
      : hasTodayDb
        ? rawOverview!.periods.today.factory2M3
        : null;
  const dw3TodayM3 =
    rawLive?.todayTotalM3 !== null && rawLive?.todayTotalM3 !== undefined
      ? rawLive.todayTotalM3
      : hasTodayDb
        ? rawOverview!.periods.today.dw3M3
        : null;
  const factory1TodayLiters = factory1TodayM3 !== null ? Math.round(factory1TodayM3 * 1000) : null;
  const factory2TodayLiters = factory2TodayM3 !== null ? Math.round(factory2TodayM3 * 1000) : null;
  const liveDeltaF1 =
    rawLive?.todayFactory1M3 != null &&
    hasTodayDb &&
    rawLive.todayFactory1M3 >= rawOverview!.periods.today.factory1M3
      ? rawLive.todayFactory1M3 - rawOverview!.periods.today.factory1M3
      : 0;
  const liveDeltaF2 =
    rawLive?.todayFactory2M3 != null &&
    hasTodayDb &&
    rawLive.todayFactory2M3 >= rawOverview!.periods.today.factory2M3
      ? rawLive.todayFactory2M3 - rawOverview!.periods.today.factory2M3
      : 0;
  const liveDeltaTotal = liveDeltaF1 + liveDeltaF2;
  const monthlyConsumptionM3 = hasMonthDb
    ? Number((rawOverview!.periods.thisMonth.dw3M3 + liveDeltaTotal).toFixed(2))
    : null;

  const consumptionTableRows = useMemo(() => {
    const p = rawOverview?.periods;
    return [
      {
        period: "Hari Ini",
        periodEn: "Today",
        fact1M3: factory1TodayM3 ?? (p?.today?.hasData ? p.today.factory1M3 : null),
        fact2M3: factory2TodayM3 ?? (p?.today?.hasData ? p.today.factory2M3 : null),
        dw3M3: dw3TodayM3 ?? (p?.today?.hasData ? p.today.dw3M3 : null)
      },
      {
        period: "Kemarin",
        periodEn: "Yesterday",
        fact1M3: p?.yesterday?.hasData ? p.yesterday.factory1M3 : null,
        fact2M3: p?.yesterday?.hasData ? p.yesterday.factory2M3 : null,
        dw3M3: p?.yesterday?.hasData ? p.yesterday.dw3M3 : null
      },
      {
        period: "Bulan Ini",
        periodEn: "This Month",
        fact1M3: p?.thisMonth?.hasData ? Number((p.thisMonth.factory1M3 + liveDeltaF1).toFixed(2)) : null,
        fact2M3: p?.thisMonth?.hasData ? Number((p.thisMonth.factory2M3 + liveDeltaF2).toFixed(2)) : null,
        dw3M3: p?.thisMonth?.hasData ? Number((p.thisMonth.dw3M3 + liveDeltaTotal).toFixed(2)) : null
      },
      {
        period: "Bulan Lalu",
        periodEn: "Last Month",
        fact1M3: p?.lastMonth?.hasData ? p.lastMonth.factory1M3 : null,
        fact2M3: p?.lastMonth?.hasData ? p.lastMonth.factory2M3 : null,
        dw3M3: p?.lastMonth?.hasData ? p.lastMonth.dw3M3 : null
      },
      {
        period: "Tahun Ini",
        periodEn: "This Year",
        fact1M3: p?.thisYear?.hasData ? Number((p.thisYear.factory1M3 + liveDeltaF1).toFixed(2)) : null,
        fact2M3: p?.thisYear?.hasData ? Number((p.thisYear.factory2M3 + liveDeltaF2).toFixed(2)) : null,
        dw3M3: p?.thisYear?.hasData ? Number((p.thisYear.dw3M3 + liveDeltaTotal).toFixed(2)) : null
      }
    ];
  }, [rawOverview, factory1TodayM3, factory2TodayM3, dw3TodayM3, liveDeltaF1, liveDeltaF2, liveDeltaTotal]);

  const trendChartData = useMemo(() => {
    if (!hasTrend24h || !rawOverview) return null;
    return {
      labels: rawOverview.trend24h.labels,
      datasets: [
        {
          label: "Deep Well 3 (DW-3)",
          data: rawOverview.trend24h.dw3FlowM3h,
          borderColor: "#0284c7",
          backgroundColor: isDark ? "rgba(14, 165, 233, 0.16)" : "rgba(2, 132, 199, 0.12)",
          borderWidth: 2.5,
          pointRadius: 3,
          pointHoverRadius: 5.5,
          pointBackgroundColor: "#0284c7",
          pointBorderColor: isDark ? "#0f172a" : "#ffffff",
          pointBorderWidth: 1.5,
          tension: 0.32,
          spanGaps: false,
          fill: true
        }
      ]
    };
  }, [isDark, rawOverview, hasTrend24h]);

  const trendChartOptions = useMemo<ChartOptions<"line">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      layout: { padding: { top: 8 } },
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          position: "top",
          align: "end",
          labels: {
            boxWidth: 9,
            boxHeight: 9,
            usePointStyle: true,
            pointStyle: "circle",
            color: isDark ? "#cbd5e1" : "#334155",
            font: { size: 11, weight: "bold" }
          }
        },
        tooltip: {
          enabled: false,
          external: externalTooltipHandler,
          filter: (item) => item.raw !== null && item.raw !== undefined,
          callbacks: {
            title: (items) => {
              const idx = items[0]?.dataIndex;
              if (idx === undefined) return "";
              const hh = String(idx).padStart(2, "0");
              const curHr = rawOverview?.trend24h?.currentWibHour;
              const maxMin = rawOverview?.trend24h?.latestMinute?.[idx];
              const isProg = curHr !== undefined && idx === curHr;
              const endMin = isProg && maxMin !== null && maxMin !== undefined ? String(maxMin).padStart(2, "0") : "59";
              return `${hh}:00 - ${hh}:${endMin} WIB${isProg ? (isEn ? " · Progressive" : " · Berjalan") : ""}`;
            },
            label: (ctx) => {
              if (ctx.raw === null || ctx.raw === undefined) return "";
              return `${ctx.dataset.label}: ${formatIdNum(Number(ctx.parsed.y ?? 0), 2)} m³/h`;
            },
            afterBody: (items) => {
              const idx = items[0]?.dataIndex;
              if (idx === undefined || !rawOverview?.trend24h) return [];
              const vol = rawOverview.trend24h.dw3VolumeM3?.[idx];
              const f2Vol = rawOverview.trend24h.factory2VolumeM3?.[idx];
              const f1Vol = rawOverview.trend24h.factory1VolumeM3?.[idx];
              const mins = rawOverview.trend24h.sampleMinutes?.[idx] ?? 0;
              const curHr = rawOverview.trend24h.currentWibHour;
              const lines: string[] = [];
              if (vol !== null && vol !== undefined) {
                lines.push("────");
                lines.push(`${isEn ? "Total Volume" : "Volume Total"}: ${formatIdNum(vol, 2)} m³`);
                if (f2Vol !== null && f2Vol !== undefined) {
                  lines.push(`• Factory 2 (DW3): ${formatIdNum(f2Vol, 2)} m³`);
                }
                if (f1Vol !== null && f1Vol !== undefined) {
                  lines.push(`• WFIU3 / Fact-1 (RWU3): ${formatIdNum(f1Vol, 2)} m³`);
                }
              }
              if (curHr !== undefined && idx === curHr && mins > 0) {
                lines.push(
                  isEn
                    ? `ℹ Progressive hour (${mins} min recorded)`
                    : `ℹ Jam berjalan (progresif ${mins} menit)`
                );
              }
              return lines;
            }
          }
        }
      },
      scales: {
        x: {
          grid: { color: isDark ? "rgba(51, 65, 85, 0.3)" : "rgba(148, 163, 184, 0.18)" },
          ticks: {
            color: isDark ? "#94a3b8" : "#64748b",
            font: { size: 10, weight: "bold" },
            autoSkip: false,
            maxRotation: 45,
            minRotation: 45
          }
        },
        y: {
          beginAtZero: true,
          ticks: {
            color: isDark ? "#94a3b8" : "#64748b",
            font: { size: 11, weight: "bold" }
          },
          grid: { color: isDark ? "rgba(51, 65, 85, 0.3)" : "rgba(148, 163, 184, 0.18)" },
          title: {
            display: true,
            text: "m³/h",
            color: isDark ? "#94a3b8" : "#64748b",
            font: { size: 11, weight: "bold" }
          }
        }
      }
    }),
    [isDark, isEn, externalTooltipHandler, rawOverview]
  );

  const renderOverviewDiagram = (scalePct = 100) => {
    const scale = scalePct / 100;
    return (
      <div className="overflow-x-auto scrollbar-thin">
        <div className="min-w-[900px] flex justify-center rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-6">
          <div
            className="mx-auto w-fit transition-transform duration-150 origin-top"
            style={
              scale !== 1
                ? { transform: `scale(${scale})`, marginBottom: `${Math.max(0, (scale - 1) * 280)}px` }
                : undefined
            }
          >
            <div className="flex items-center justify-center gap-4">
              {/* Source: Deep Well DW-3 (LIVE from Ignition /raw_water) */}
              <div className="w-[234px] shrink-0 flex flex-col items-center">
                <div className="w-full rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-4 shadow-sm">
                  <div className="flex items-center justify-between gap-2 mb-3">
                    <div>
                      <div className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        Deep Well
                      </div>
                      <div className="text-base font-extrabold text-slate-900 dark:text-white">DW-3</div>
                    </div>
                    <span
                      className={`px-2.5 py-0.5 rounded-md text-xs font-extrabold shadow-xs ${
                        dw3Status === "RUN"
                          ? "bg-emerald-500 text-white"
                          : dw3Status === "STOP"
                            ? "bg-slate-400 dark:bg-slate-700 text-white"
                            : "bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/35"
                      }`}
                    >
                      {dw3Status === "OFFLINE" ? "NO API" : dw3Status}
                    </span>
                  </div>

                  <div className="flex items-center gap-3">
                    <div className="w-12 h-28 rounded-xl border border-sky-200 dark:border-sky-800 bg-gradient-to-b from-slate-100 via-sky-100 to-sky-500/40 dark:from-slate-800 dark:via-sky-950 dark:to-sky-700/50 flex flex-col items-center justify-between py-2 shrink-0">
                      <div className="w-6 h-1.5 rounded-full bg-slate-500 dark:bg-slate-400" />
                      <div className="w-2 flex-1 bg-sky-500/80 my-1.5 rounded-full" />
                      <div className="w-6 h-6 rounded-md bg-sky-600 text-white flex items-center justify-center text-xs font-extrabold shadow-xs">
                        P
                      </div>
                    </div>

                    <div className="min-w-0 flex-1 space-y-2">
                      <div>
                        <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">Flow</div>
                        {dw3FlowLpm !== null && dw3FlowM3h !== null ? (
                          <>
                            <div className="font-mono text-sm font-extrabold text-slate-900 dark:text-sky-300 leading-tight">
                              {formatIdNum(dw3FlowLpm, 1)} L/min
                            </div>
                            <div className="font-mono text-xs font-semibold text-slate-500 dark:text-slate-400">
                              ({formatIdNum(dw3FlowM3h, 2)} m³/h)
                            </div>
                          </>
                        ) : (
                          <div className="font-mono text-sm font-bold text-rose-600 dark:text-rose-400">
                            — <span className="font-sans text-xs">(No API)</span>
                          </div>
                        )}
                      </div>
                      <div className="pt-1.5 border-t border-slate-200/80 dark:border-slate-800">
                        <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                          {isEn ? "Total (Today)" : "Total (Hari Ini)"}
                        </div>
                        <div className="font-mono text-sm font-extrabold text-emerald-600 dark:text-emerald-400">
                          {dw3TodayM3 !== null ? `${formatIdNum(dw3TodayM3, 2)} m³` : "—"}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Supply Arrow: DW-3 -> Factory 2 Tanks */}
              <div className="flex flex-col items-center gap-1 text-sky-600 dark:text-sky-400 shrink-0">
                <span className="text-xs font-extrabold uppercase tracking-wider">Supply</span>
                <svg className="w-11 h-5" viewBox="0 0 42 20" fill="none">
                  <path d="M1 10h32" stroke="currentColor" strokeWidth="2.8" strokeDasharray="4 3" />
                  <path d="M31 4l10 6-10 6V4z" fill="currentColor" />
                </svg>
              </div>

              {/* GROUP BOX 1: FACTORY 2 (Tank-1 & Tank-2 — LIVE LevelTank_RW) */}
              <div className="rounded-2xl border-2 border-dashed border-sky-400/80 dark:border-sky-500/60 bg-white dark:bg-slate-900/90 px-5 pt-3.5 pb-4 shadow-xs">
                <div className="flex items-center justify-between gap-3 mb-3 pb-2 border-b border-slate-200/80 dark:border-slate-800">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-sky-600 text-white text-xs font-extrabold tracking-wide shadow-2xs">
                    FACTORY 2
                  </span>
                  <span className="text-xs font-mono font-bold text-slate-600 dark:text-sky-300">
                    Tank-1 & Tank-2 (100.000 L)
                  </span>
                </div>

                <div className="flex items-end justify-center gap-3">
                  <CylindricalTankSvg
                    name={WATER_TANKS_STATIC.tank1.name}
                    capacityL={WATER_TANKS_STATIC.tank1.capacityL}
                    levelPct={factory2TankLevelPct}
                    volumeL={tank1VolumeL}
                  />
                  <svg className="w-7 h-7 mb-14 text-sky-500 shrink-0" viewBox="0 0 24 24" fill="none">
                    <path d="M2 12h14" stroke="currentColor" strokeWidth="2.6" />
                    <path d="M14 7l8 5-8 5V7z" fill="currentColor" />
                  </svg>
                  <CylindricalTankSvg
                    name={WATER_TANKS_STATIC.tank2.name}
                    capacityL={WATER_TANKS_STATIC.tank2.capacityL}
                    levelPct={factory2TankLevelPct}
                    volumeL={tank2VolumeL}
                  />
                </div>
              </div>

              {/* Inter-Factory Pipe Arrow: Factory 2 -> Factory 1 */}
              <div className="flex flex-col items-center gap-1 text-emerald-600 dark:text-emerald-400 shrink-0">
                <span className="text-xs font-extrabold uppercase tracking-wider">Pipeline</span>
                <svg className="w-11 h-5" viewBox="0 0 42 20" fill="none">
                  <path d="M1 10h32" stroke="currentColor" strokeWidth="2.8" />
                  <path d="M31 4l10 6-10 6V4z" fill="currentColor" />
                </svg>
              </div>

              {/* GROUP BOX 2: FACTORY 1 (Tank-3 — No Level Sensor API yet) */}
              <div className="rounded-2xl border-2 border-dashed border-emerald-400/80 dark:border-emerald-500/60 bg-white dark:bg-slate-900/90 px-5 pt-3.5 pb-4 shadow-xs">
                <div className="flex items-center justify-between gap-3 mb-3 pb-2 border-b border-slate-200/80 dark:border-slate-800">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-emerald-600 text-white text-xs font-extrabold tracking-wide shadow-2xs">
                    FACTORY 1
                  </span>
                  <span className="text-xs font-mono font-bold text-slate-600 dark:text-emerald-300">
                    Tank-3 (100.000 L)
                  </span>
                </div>

                <div className="flex items-end justify-center px-2">
                  <CylindricalTankSvg
                    name={WATER_TANKS_STATIC.tank3.name}
                    capacityL={WATER_TANKS_STATIC.tank3.capacityL}
                    levelPct={null}
                    volumeL={null}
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
      <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-9 h-9 rounded-xl bg-sky-500/12 border border-sky-400/40 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 3.25C12 3.25 6 10.1 6 14.25a6 6 0 1012 0C18 10.1 12 3.25 12 3.25z" />
              </svg>
            </span>
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-slate-100 tracking-tight truncate">
                {isEn ? "DEEP WELL (RAW WATER)" : "DEEP WELL (AIR BAKU)"}
              </h1>
              <p className="text-[11px] sm:text-xs font-medium text-slate-500 dark:text-slate-400">
                {isEn
                  ? "Production, Pump Operation, Tank Level & Raw Water Consumption Monitoring"
                  : "Monitoring Produksi, Pompa, Tangki & Konsumsi Air"}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* [TEMP-FLOW-AUDIT-1S] Temporary read-only 1s server flow log CSV download */}
            <button
              type="button"
              disabled={downloadingAuditCsv}
              onClick={async () => {
                if (downloadingAuditCsv) return;
                setDownloadingAuditCsv(true);
                try {
                  await downloadRawWaterAudit1sCsv({ onlyFlowing: false });
                } catch {
                  // ignore transient error
                } finally {
                  setDownloadingAuditCsv(false);
                }
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold border border-sky-400/50 bg-sky-500/10 hover:bg-sky-500/20 text-sky-700 dark:text-sky-300 transition cursor-pointer disabled:opacity-50"
            >
              <svg className="w-3.5 h-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5 5 5-5M12 15V3" />
              </svg>
              {downloadingAuditCsv
                ? isEn
                  ? "Downloading..."
                  : "Mengunduh..."
                : isEn
                  ? "Log 1s CSV (Temp)"
                  : "Log 1s CSV (Temp)"}
            </button>
            {/* [/TEMP-FLOW-AUDIT-1S] */}
            <WaterLiveBadge online={apiOnline} />
            <span
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold border ${
                apiOnline
                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35"
                  : "bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/35"
              }`}
            >
              <span className={`w-2 h-2 rounded-full ${apiOnline ? "bg-emerald-500" : "bg-rose-500"}`} />
              {apiOnline
                ? isEn
                  ? "Raw Water Connected"
                  : "Raw Water Tersambung"
                : isEn
                  ? "API Disconnected"
                  : "API Tidak Tersambung"}
            </span>
          </div>
        </div>
      </div>

      {/* ═══════════ ROW 1: 5 TOP KPI CARDS (REAL DATA ONLY) ═══════════ */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3">
        {/* KPI 1: Total Produksi Hari Ini (DW-3) */}
        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 truncate">
              {isEn ? "Total Production Today" : "Total Produksi Hari Ini"}
            </span>
            <span
              title={hasTodayDb ? "LIVE PostgreSQL Raw Water" : "API Tidak Tersambung / Belum Ada Data"}
              className={`w-2 h-2 rounded-full shrink-0 ${hasTodayDb ? "bg-emerald-500 animate-pulse" : "bg-rose-500"}`}
            />
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-sky-500/12 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
              <svg className="w-4.5 h-4.5" fill="currentColor" viewBox="0 0 24 24">
                <path d="M12 2.69l5.66 5.66a8 8 0 11-11.31 0z" />
              </svg>
            </span>
            <div className="text-xl font-extrabold font-mono text-emerald-600 dark:text-emerald-400 leading-tight">
              {dw3TodayM3 !== null ? (
                <>
                  {formatIdNum(dw3TodayM3, 2)} <span className="text-xs font-bold">m³</span>
                </>
              ) : (
                <span className="text-slate-400">—</span>
              )}
            </div>
          </div>
          <div className="mt-2 text-[10.5px] font-mono font-semibold text-slate-500 dark:text-slate-400">
            {hasTodayDb ? "Fact-2 (DW3) + WFIU3 (RWU3) • LIVE" : "API Tidak Tersambung / Belum Ada Data"}
          </div>
        </div>

        {/* KPI 2: Konsumsi Factory 1 (Parsial: WFIU3 via RWU3 — Main Factory 1 No API) */}
        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 truncate">
              {isEn ? "Factory 1 (Partial: WFIU3)" : "Factory 1 (Parsial: WFIU3)"}
            </span>
            <span
              title={hasTodayDb ? "Parsial jalur WFIU3 (RWU3_Flow_Rate) • Main Flowmeter Factory 1 belum ada API" : "API Tidak Tersambung / Belum Ada Data"}
              className={`w-2 h-2 rounded-full shrink-0 ${hasTodayDb ? "bg-emerald-500 animate-pulse" : "bg-rose-500"}`}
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
              <div className="text-xl font-extrabold font-mono text-slate-900 dark:text-slate-100 leading-tight">
                {factory1TodayM3 !== null ? (
                  <>
                    {formatIdNum(factory1TodayM3, 2)} <span className="text-xs font-bold">m³</span>
                  </>
                ) : (
                  <span className="text-slate-400">—</span>
                )}
              </div>
              <div className="mt-0.5 text-[11px] font-mono font-bold text-emerald-600 dark:text-emerald-400 leading-tight">
                {factory1TodayLiters !== null ? `${formatIdInt(factory1TodayLiters)} L` : "—"}
              </div>
            </div>
          </div>
          <div className="mt-2 text-xs font-mono font-semibold text-slate-500 dark:text-slate-400">
            RWU3 → WFIU3 • Main Fact-1: No API
          </div>
        </div>

        {/* KPI 3: Konsumsi Factory 2 (DW3_FlowRate_RW_F2) */}
        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 truncate">
              {isEn ? "Factory 2 Consumption" : "Konsumsi Factory 2"}
            </span>
            <span
              title={hasTodayDb ? "LIVE DW3_FlowRate_RW_F2 (Factory 2)" : "Belum Ada Data"}
              className={`w-2 h-2 rounded-full shrink-0 ${hasTodayDb ? "bg-emerald-500 animate-pulse" : "bg-rose-500"}`}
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
              <div className="text-xl font-extrabold font-mono text-slate-900 dark:text-slate-100 leading-tight">
                {factory2TodayM3 !== null ? (
                  <>
                    {formatIdNum(factory2TodayM3, 2)} <span className="text-xs font-bold">m³</span>
                  </>
                ) : (
                  <span className="text-slate-400">—</span>
                )}
              </div>
              <div className="mt-0.5 text-[11px] font-mono font-bold text-cyan-600 dark:text-cyan-400 leading-tight">
                {factory2TodayLiters !== null ? `${formatIdInt(factory2TodayLiters)} L` : "—"}
              </div>
            </div>
          </div>
          <div className="mt-2 text-xs font-mono font-semibold text-slate-500 dark:text-slate-400">
            DW3 Flowmeter • Level {factory2TankLevelPct !== null ? `${formatIdNum(factory2TankLevelPct, 1)}%` : "— (No API)"}
          </div>
        </div>

        {/* KPI 4: Konsumsi Bulan Ini */}
        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 truncate">
              {isEn ? "Monthly Consumption" : "Konsumsi Bulan Ini"}
            </span>
            <span
              title={hasMonthDb ? "Akumulasi PostgreSQL bulan ini" : "Belum Ada Data"}
              className={`w-2 h-2 rounded-full shrink-0 ${hasMonthDb ? "bg-emerald-500" : "bg-rose-500"}`}
            />
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-indigo-500/12 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
              <svg className="w-4.5 h-4.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <rect x="3" y="4" width="18" height="17" rx="2" />
                <path strokeLinecap="round" d="M8 2v4M16 2v4M3 10h18" />
              </svg>
            </span>
            <div className="text-xl font-extrabold font-mono text-slate-900 dark:text-slate-100 leading-tight">
              {monthlyConsumptionM3 !== null ? (
                <>
                  {formatIdNum(monthlyConsumptionM3, 2)} <span className="text-xs font-bold">m³</span>
                </>
              ) : (
                <span className="text-slate-400">—</span>
              )}
            </div>
          </div>
          <div className="mt-2 text-[10.5px] font-semibold text-slate-500 dark:text-slate-400">
            {hasMonthDb
              ? isEn
                ? "Total month-to-date (DB)"
                : "Total akumulasi bulan ini (DB)"
              : isEn
                ? "No data recorded yet"
                : "Belum ada data"}
          </div>
        </div>

        {/* KPI 5: Daya Aktif Realtime (LIVE PM293 — DW-3 on EW22) */}
        <div
          className={`rounded-2xl border bg-white dark:bg-slate-900 p-3.5 shadow-sm flex flex-col justify-between ${
            pm293Online
              ? "border-slate-200/80 dark:border-slate-800"
              : "border-rose-300/60 dark:border-rose-900/50"
          }`}
        >
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 truncate">
              {isEn ? "Realtime Power (kW)" : "Daya Aktif Realtime"}
            </span>
            <span
              title={
                pm293Online
                  ? "LIVE 1s PM293 (EW22)"
                  : isEn
                    ? "Power Meter PM293 API disconnected"
                    : "API Power Meter PM293 tidak tersambung"
              }
              className={`w-2 h-2 rounded-full shrink-0 ${pm293Online ? "bg-emerald-500 animate-pulse" : "bg-rose-500"}`}
            />
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span
              className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${
                pm293Online
                  ? "bg-amber-500/12 text-amber-600 dark:text-amber-400"
                  : "bg-rose-500/10 text-rose-500"
              }`}
            >
              <svg className="w-4.5 h-4.5" fill="currentColor" viewBox="0 0 24 24">
                <path d="M13 2L3 14h7l-1 8 10-12h-7l1-8z" />
              </svg>
            </span>
            <div className="min-w-0">
              <div
                className={`text-xl font-extrabold font-mono leading-tight ${
                  pmActivePowerKw !== null
                    ? "text-slate-900 dark:text-slate-100"
                    : "text-slate-400"
                }`}
              >
                {pmActivePowerKw !== null ? (
                  <>
                    {formatIdNum(pmActivePowerKw, 2)} <span className="text-xs font-bold">kW</span>
                  </>
                ) : (
                  <>
                    — <span className="text-xs font-bold">kW</span>
                  </>
                )}
              </div>
              {pm293Online && pm293Live?.apparentPowerKva !== null && (
                <div className="mt-0.5 text-[11px] font-mono font-semibold text-amber-600 dark:text-amber-400 leading-tight">
                  {formatIdNum(pm293Live.apparentPowerKva, 2)} kVA
                </div>
              )}
            </div>
          </div>
          <div
            className={`mt-2 text-[10.5px] font-mono font-semibold ${
              pm293Online
                ? "text-slate-500 dark:text-slate-400"
                : "font-extrabold text-rose-600 dark:text-rose-400"
            }`}
          >
            {pm293Online
              ? `PM293 (DW-3 · EW22) • ${pm293Live?.pumpRunning ? "RUN" : "STANDBY"}`
              : isEn
                ? "Power Meter API Disconnected"
                : "API Power Meter Tidak Tersambung"}
          </div>
        </div>
      </section>

      {/* ═══════════ ROW 2: P&ID PRODUCTION SCHEMATIC + PUMP & QUALITY STACK ═══════════ */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* LEFT (8 cols): Diagram Produksi Deep Well & Penampungan */}
        <div className="xl:col-span-8 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-6 h-6 rounded-lg bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
                <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 24 24">
                  <path d="M12 2.69l5.66 5.66a8 8 0 11-11.31 0z" />
                </svg>
              </span>
              <h2 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-slate-100 truncate">
                {isEn
                  ? "Deep Well Production & Storage Diagram"
                  : "Diagram Produksi Deep Well & Penampungan"}
              </h2>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <WaterLiveBadge online={apiOnline} compact />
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
          {/* Card: Status Pompa Deep Well (Status LIVE; Arus & Run Hour No API) */}
          <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden">
            <div className="px-4 py-2.5 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-6 h-6 rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.3">
                    <circle cx="12" cy="12" r="7" />
                    <path strokeLinecap="round" d="M12 8v4l2.5 2.5" />
                  </svg>
                </span>
                <h3 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-slate-100 truncate">
                  {isEn ? "Deep Well Pump Status" : "Status Pompa Deep Well"}
                </h3>
              </div>
              <WaterLiveBadge online={apiOnline} compact />
            </div>

            <div className="p-3">
              <div className="overflow-x-auto scrollbar-thin">
                <table className="w-full min-w-[300px] text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200/70 dark:border-slate-800 text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
                      <th className="py-2 px-2 text-left">{isEn ? "Pump" : "Pompa"}</th>
                      <th className="py-2 px-2 text-center">Status</th>
                      <th className="py-2 px-2 text-center">{isEn ? "Current (A)" : "Arus (A)"}</th>
                      <th className="py-2 px-2 text-right">Run Hour</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    <tr className="hover:bg-slate-50/70 dark:hover:bg-slate-900/50">
                      <td className="py-2.5 px-2 font-extrabold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                        DW-3 Pump
                      </td>
                      <td className="py-2.5 px-2 text-center">
                        <span
                          className={`inline-flex px-2.5 py-0.5 rounded-md text-[10px] font-extrabold ${
                            dw3Status === "RUN"
                              ? "bg-emerald-500 text-white"
                              : dw3Status === "STOP"
                                ? "bg-slate-400 dark:bg-slate-700 text-white"
                                : "bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/35"
                          }`}
                        >
                          {dw3Status === "OFFLINE" ? "NO API" : dw3Status}
                        </span>
                      </td>
                      <td
                        className={`py-2.5 px-2 text-center font-mono font-bold whitespace-nowrap cursor-default ${
                          pmCurrentAvg !== null
                            ? "text-slate-900 dark:text-slate-100"
                            : "text-slate-400"
                        }`}
                        onMouseEnter={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          setPumpTooltip({ kind: "current", x: rect.left + rect.width / 2, y: rect.bottom + 8 });
                        }}
                        onMouseLeave={() => setPumpTooltip(null)}
                      >
                        {pmCurrentAvg !== null ? `${formatIdNum(pmCurrentAvg, 1)} A` : "—"}
                      </td>
                      <td
                        className="py-2.5 px-2 text-right font-mono whitespace-nowrap cursor-default"
                        onMouseEnter={(e) => {
                          const rect = e.currentTarget.getBoundingClientRect();
                          setPumpTooltip({ kind: "runHours", x: rect.right, y: rect.bottom + 8 });
                        }}
                        onMouseLeave={() => setPumpTooltip(null)}
                      >
                        {dw3RunHours ? (
                          <div className="flex flex-col items-end leading-tight">
                            <span
                              className={`font-extrabold ${
                                dw3Status === "RUN"
                                  ? "text-emerald-600 dark:text-emerald-400"
                                  : "text-slate-900 dark:text-slate-100"
                              }`}
                            >
                              {formatHm(dw3RunHours.totalSeconds)}
                            </span>
                            <span
                              className={`mt-0.5 text-[10px] font-semibold ${
                                dw3Status === "RUN"
                                  ? "text-emerald-600 dark:text-emerald-400"
                                  : "text-slate-500 dark:text-slate-400"
                              }`}
                            >
                              {isEn ? "Today" : "Hari ini"} {formatHms(dw3RunHours.todaySeconds)} (
                              {dw3RunHours.todayCycles}×)
                            </span>
                          </div>
                        ) : (
                          <span className="font-bold text-slate-400">—</span>
                        )}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p className="mt-2 text-[10px] font-medium text-slate-500 dark:text-slate-400">
                {pm293Online
                  ? isEn
                    ? "* Current (A) & Run Hour tracked live (1s) from PM293 (EW22) ON/OFF status accumulation."
                    : "* Arus (A) & Run Hour dihitung real-time 1 detik dari trigger status ON/OFF PM293 (EW22)."
                  : isEn
                    ? "* Waiting for PM293 (EW22) stream • Run Hour accumulates automatically while pump status is RUN."
                    : "* Menunggu koneksi PM293 (EW22) • Run Hour otomatis terakumulasi saat status pompa RUN."}
              </p>
            </div>
          </div>

          {/* Card: Kualitas Air Baku (Deep Well) — No Quality Sensor API Yet */}
          <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden flex-1 flex flex-col">
            <div className="px-4 py-2.5 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-6 h-6 rounded-lg bg-cyan-500/15 text-cyan-600 dark:text-cyan-400 flex items-center justify-center shrink-0">
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 3h6m-5 0v5.5L5.2 17a2 2 0 001.7 3h10.2a2 2 0 001.7-3L14 8.5V3" />
                  </svg>
                </span>
                <h3 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-slate-100 truncate">
                  {isEn ? "Raw Water Quality (Deep Well)" : "Kualitas Air Baku (Deep Well)"}
                </h3>
              </div>
              <StaticApiBadge compact />
            </div>

            <div className="p-3 flex-1 flex flex-col">
              <div className="overflow-x-auto scrollbar-thin flex-1">
                <table className="w-full min-w-[300px] text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200/70 dark:border-slate-800 text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
                      <th className="py-2 px-2 text-left">Parameter</th>
                      <th className="py-2 px-1.5 text-center">DW-3</th>
                      <th className="py-2 px-1.5 text-center">{isEn ? "Standard" : "Standar"}</th>
                      <th className="py-2 px-1.5 text-center">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {WATER_QUALITY_STANDARDS.map((row) => (
                      <tr key={row.parameter} className="hover:bg-slate-50/70 dark:hover:bg-slate-900/50">
                        <td className="py-2.5 px-2 font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                          {row.parameter}
                        </td>
                        <td className="py-2.5 px-1.5 text-center font-mono font-bold text-slate-400 whitespace-nowrap">
                          —
                        </td>
                        <td className="py-2.5 px-1.5 text-center font-mono text-[11px] font-semibold text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {row.standard}
                        </td>
                        <td className="py-2.5 px-1.5 text-center">
                          <span className="inline-flex px-2 py-0.5 rounded-full text-[9.5px] font-extrabold bg-rose-500/10 text-rose-700 dark:text-rose-300 border border-rose-500/30">
                            No API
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

      {/* ═══════════ ROW 3: TREND (DW-3 24H HOURLY), CONSUMPTION & PUMP ENERGY ═══════════ */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* Card 1 (5 cols): Tren Produksi Deep Well (24 Jam Terakhir — Real DB Only) */}
        <div className="lg:col-span-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <h3 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-slate-100 truncate">
                {isEn ? "Deep Well Production Trend (Today)" : "Tren Produksi Deep Well (Hari Ini)"}
              </h3>
              <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-sky-50 dark:bg-sky-950/60 text-sky-600 dark:text-sky-300 border border-slate-200/80 dark:border-sky-800/60 whitespace-nowrap">
                {isEn ? "DW-3 • Hourly · Progressive" : "DW-3 • Per 1 Jam · Progresif"}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <WaterLiveBadge online={apiOnline || hasTrend24h} compact />
              {hasTrend24h && <ZoomExpandButton onClick={() => setZoomView("trend")} />}
            </div>
          </div>
          <div className="p-3.5 flex-1 flex flex-col justify-center">
            {trendChartData ? (
              <div className="h-[250px] w-full">
                <Line data={trendChartData} options={trendChartOptions} />
              </div>
            ) : (
              <WaterNoApiEmptyState
                title={isEn ? "No 24-Hour Telemetry Data" : "Belum Ada Data Tren 24 Jam"}
                description={
                  apiOnline
                    ? isEn
                      ? "Raw Water API is connected — waiting for hourly data buckets in PostgreSQL."
                      : "API Raw Water tersambung — menunggu akumulasi data per jam di database."
                    : isEn
                      ? "Raw Water API is disconnected — no production trend data available."
                      : "API Raw Water tidak tersambung — tidak ada data tren produksi."
                }
              />
            )}
          </div>
        </div>

        {/* Card 2 (3 cols): Konsumsi Deep Well (Real DB Periods Only) */}
        <div className="lg:col-span-3 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-slate-100 truncate">
              {isEn ? "Deep Well Consumption (DW-3)" : "Konsumsi Deep Well (DW-3)"}
            </h3>
            <WaterLiveBadge online={hasTodayDb || apiOnline} compact />
          </div>
          <div className="p-3 flex-1 flex flex-col">
            <div className="overflow-x-auto scrollbar-thin flex-1 flex flex-col">
              <table className="w-full h-full flex-1 min-w-[260px] text-xs border-collapse">
                <thead className="h-9">
                  <tr className="h-9 border-b border-slate-200/70 dark:border-slate-800 text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
                    <th className="py-1.5 px-1.5 text-left">{isEn ? "Period" : "Periode"}</th>
                    <th className="py-1.5 px-1.5 text-right" title="Parsial jalur WFIU3 (RWU3_Flow_Rate) — Main Factory 1 belum ada API">WFIU3 (m³)</th>
                    <th className="py-1.5 px-1.5 text-right" title="Factory 2 (DW3_FlowRate_RW_F2)">Fact-2 (m³)</th>
                    <th className="py-1.5 px-1.5 text-right" title="Total sementara: Fact-2 (DW3) + WFIU3 (RWU3)">Total (m³)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {consumptionTableRows.map((row) => (
                    <tr key={row.period} className="hover:bg-slate-50/70 dark:hover:bg-slate-900/50">
                      <td className="py-2.5 px-1.5 font-bold text-slate-900 dark:text-slate-200 whitespace-nowrap">
                        {isEn ? row.periodEn : row.period}
                      </td>
                      <td className="py-2.5 px-1.5 text-right font-mono font-semibold text-slate-500 dark:text-slate-300">
                        {row.fact1M3 !== null ? formatIdNum(row.fact1M3, 2) : "—"}
                      </td>
                      <td className="py-2.5 px-1.5 text-right font-mono font-semibold text-slate-500 dark:text-slate-300">
                        {row.fact2M3 !== null ? formatIdNum(row.fact2M3, 2) : "—"}
                      </td>
                      <td className="py-2.5 px-1.5 text-right font-mono font-extrabold text-slate-900 dark:text-white">
                        {row.dw3M3 !== null ? formatIdNum(row.dw3M3, 2) : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Card 3 (4 cols): Konsumsi Energi Pompa — LIVE PM293 (EW22) */}
        <div className="lg:col-span-4 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-7 h-7 rounded-lg bg-amber-500/15 border border-amber-400/35 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M13 2L3 14h7l-1 8 10-12h-7l1-8z" />
                </svg>
              </span>
              <h3 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-slate-100 truncate">
                {isEn ? "Pump Energy Consumption" : "Konsumsi Energi Pompa"}
              </h3>
            </div>
            {pm293Online || hasPmTodayDb ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/30 whitespace-nowrap shrink-0">
                <span className={`w-1.5 h-1.5 rounded-full bg-emerald-500 ${pm293Online ? "animate-pulse" : ""}`} />
                LIVE · PM293
              </span>
            ) : (
              <StaticApiBadge compact />
            )}
          </div>

          <div className="p-3.5 flex-1 flex flex-col justify-between gap-2">
            <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 px-3.5 py-2.5 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-500 dark:text-slate-300">
                {isEn ? "Active Power" : "Daya Aktif"}
              </span>
              <span
                className={`font-mono text-sm sm:text-base font-extrabold whitespace-nowrap ${
                  pmActivePowerKw !== null ? "text-amber-600 dark:text-amber-400" : "text-slate-400"
                }`}
              >
                {pmActivePowerKw !== null ? `${formatIdNum(pmActivePowerKw, 2)} kW` : "— kW"}
              </span>
            </div>

            <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 px-3.5 py-2.5 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-500 dark:text-slate-300">
                {isEn ? "Today's Energy" : "Energi Hari Ini"}
              </span>
              <span
                className={`font-mono text-sm sm:text-base font-extrabold whitespace-nowrap ${
                  pmTodayKwh !== null ? "text-slate-900 dark:text-white" : "text-slate-400"
                }`}
              >
                {pmTodayKwh !== null ? `${formatIdNum(pmTodayKwh, 2)} kWh` : "— kWh"}
              </span>
            </div>

            <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 px-3.5 py-2.5 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-500 dark:text-slate-300">
                {isEn ? "Monthly Energy" : "Energi Bulan Ini"}
              </span>
              <span
                className={`font-mono text-sm sm:text-base font-extrabold whitespace-nowrap ${
                  pmMonthKwh !== null ? "text-slate-900 dark:text-white" : "text-slate-400"
                }`}
              >
                {pmMonthKwh !== null ? `${formatIdNum(pmMonthKwh, 2)} kWh` : "— kWh"}
              </span>
            </div>

            <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 px-3.5 py-2.5 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-500 dark:text-slate-300">Power Factor (PF)</span>
              <span
                className={`font-mono text-sm sm:text-base font-extrabold whitespace-nowrap ${
                  pmPowerFactor === null
                    ? "text-slate-400"
                    : !pm293Live?.pumpRunning && pmPowerFactor === 0
                      ? "text-slate-500 dark:text-slate-400"
                      : pmPowerFactor >= 0.9
                        ? "text-emerald-600 dark:text-emerald-400"
                        : pmPowerFactor >= 0.85
                          ? "text-amber-600 dark:text-amber-400"
                          : "text-rose-600 dark:text-rose-400"
                }`}
              >
                {pmPowerFactor !== null
                  ? !pm293Live?.pumpRunning && pmPowerFactor === 0
                    ? "0,00 (Standby)"
                    : formatIdNum(pmPowerFactor, 2)
                  : "—"}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-0.5">
              <div className="rounded-xl border border-emerald-200/80 dark:border-emerald-900/50 bg-emerald-50/40 dark:bg-emerald-950/20 px-3 py-2">
                <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                  {isEn ? "Today's Cost" : "Biaya Hari Ini"}
                </div>
                <div
                  className={`mt-0.5 font-mono text-xs sm:text-sm font-extrabold truncate ${
                    pmTodayCostRp !== null ? "text-emerald-700 dark:text-emerald-400" : "text-slate-400"
                  }`}
                >
                  {pmTodayCostRp !== null ? `Rp ${formatIdInt(pmTodayCostRp)}` : "—"}
                </div>
              </div>
              <div className="rounded-xl border border-emerald-200/80 dark:border-emerald-900/50 bg-emerald-50/40 dark:bg-emerald-950/20 px-3 py-2">
                <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                  {isEn ? "Monthly Cost" : "Biaya Bulan Ini"}
                </div>
                <div
                  className={`mt-0.5 font-mono text-xs sm:text-sm font-extrabold truncate ${
                    pmMonthCostRp !== null ? "text-emerald-700 dark:text-emerald-400" : "text-slate-400"
                  }`}
                >
                  {pmMonthCostRp !== null ? `Rp ${formatIdInt(pmMonthCostRp)}` : "—"}
                </div>
              </div>
            </div>
            <p className="text-[10px] font-medium text-slate-500 dark:text-slate-400 text-center">
              {pm293Online || hasPmTodayDb
                ? `PM293 (DW-3 · EW22) • WBP Rp ${formatIdNum(pmTariffWbp, 2)} / LWBP Rp ${formatIdNum(pmTariffLwbp, 2)}`
                : isEn
                  ? "Waiting for Power Meter PM293 (EW22) telemetry."
                  : "Menunggu telemetri Power Meter PM293 (EW22)."}
            </p>
          </div>
        </div>
      </section>

      {/* ═══════════ ROW 4: BOTTOM COMPLIANCE & OPERATIONAL INFO STRIP ═══════════ */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 shadow-sm flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-9 h-9 rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/35 flex items-center justify-center font-extrabold text-sm shrink-0">
              !
            </span>
            <div className="min-w-0">
              <div className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-slate-100">
                {isEn ? "Daily Compliance" : "Kepatuhan (Compliance) Hari Ini"}
              </div>
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                {isEn
                  ? "Waiting for water quality sensor API (Raw Water & PM293 connected)"
                  : "Menunggu API sensor kualitas air (Raw Water & PM293 sudah tersambung)"}
              </div>
            </div>
          </div>
          <span className="px-3.5 py-1.5 rounded-lg bg-rose-500/10 border border-rose-500/35 text-rose-700 dark:text-rose-300 font-mono text-sm font-extrabold shrink-0">
            — % (No API)
          </span>
        </div>

        <div className="lg:col-span-7 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 shadow-sm flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-full bg-sky-500/10 text-sky-600 dark:text-sky-400 flex items-center justify-center font-extrabold text-sm shrink-0">
              i
            </span>
            <span className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-slate-100">
              {isEn ? "Operational Info" : "Informasi Operasional"}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-semibold text-slate-500 dark:text-slate-300">
            <span>
              {isEn ? "Total DW:" : "Jumlah DW:"}{" "}
              <strong className="text-slate-900 dark:text-white">{OVERVIEW_OPERATIONAL_INFO.dwCount} Unit</strong>
            </span>
            <span className="hidden sm:inline text-slate-300 dark:text-slate-700">|</span>
            <span>
              {isEn ? "Active Pumps:" : "Jumlah Pompa:"}{" "}
              <strong className="text-slate-900 dark:text-white">{OVERVIEW_OPERATIONAL_INFO.pumpCount} Unit</strong>
            </span>
            <span className="hidden sm:inline text-slate-300 dark:text-slate-700">|</span>
            <span>
              {isEn ? "Tank Capacity:" : "Total Kapasitas Tank:"}{" "}
              <strong className="font-mono text-slate-900 dark:text-white">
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
        badge={apiOnline || hasTrend24h ? "live" : "static"}
        title={
          zoomView === "diagram"
            ? isEn
              ? "Deep Well Production & Storage Diagram"
              : "Diagram Produksi Deep Well & Penampungan"
            : isEn
              ? "Deep Well Production Trend (Today — DW-3 Hourly)"
              : "Tren Produksi Deep Well (Hari Ini — DW-3 Per Jam)"
        }
        subtitle={
          zoomView === "diagram"
            ? "Deep Well DW-3 → Factory 2 (Tank-1 & Tank-2 LIVE) → Factory 1 (Tank-3)"
            : isEn
              ? "Hourly interval (progressive current hour, future hours hidden)"
              : "Interval per 1 jam (jam berjalan progresif, jam ke depan disembunyikan)"
        }
        headerExtra={
          zoomView === "diagram" ? (
            <div className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-0.5 text-xs font-bold">
              {[85, 100, 115, 125].map((z) => (
                <button
                  key={z}
                  type="button"
                  onClick={() => setDiagramZoom(z)}
                  className={`px-2.5 py-0.5 rounded-md transition cursor-pointer ${
                    diagramZoom === z
                      ? "bg-sky-600 text-white"
                      : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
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
        {zoomView === "trend" && trendChartData && (
          <div className="h-[62vh] min-h-[360px] w-full">
            <Line data={trendChartData} options={trendChartOptions} />
          </div>
        )}
      </WaterZoomModal>

      {/* Uniform Glassmorphic SCADA Hover Tooltip for Deep Well Pump Status (Current & Run Hour) */}
      {pumpTooltip &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            style={{
              position: "fixed",
              left:
                pumpTooltip.kind === "runHours"
                  ? Math.max(12, Math.min(window.innerWidth - 268, pumpTooltip.x - 256))
                  : Math.max(12, Math.min(window.innerWidth - 236, pumpTooltip.x - 112)),
              top: Math.max(12, Math.min(window.innerHeight - 185, pumpTooltip.y)),
              zIndex: 9999,
              pointerEvents: "none"
            }}
            className={`rounded-xl border px-3.5 py-2.5 shadow-xl backdrop-blur-md text-xs transition-opacity duration-150 ${
              pumpTooltip.kind === "runHours" ? "w-[256px]" : "w-[224px]"
            } ${
              isDark
                ? "bg-slate-900/95 border-slate-700/80 text-slate-100 shadow-slate-950/70"
                : "bg-white/95 border-slate-200/90 text-slate-800 shadow-slate-900/10"
            }`}
          >
            {pumpTooltip.kind === "runHours" ? (
              dw3RunHours ? (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-200/70 dark:border-slate-700/70">
                    <span className="font-extrabold text-[11px] text-slate-900 dark:text-white">
                      DW-3 Pump • Run Hour
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[9.5px] font-extrabold ${
                        dw3Status === "RUN"
                          ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                          : "bg-slate-500/15 text-slate-600 dark:text-slate-300"
                      }`}
                    >
                      {dw3Status === "OFFLINE" ? "NO API" : dw3Status}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-slate-500 dark:text-slate-400">
                      {isEn ? "Total Accumulated" : "Total Akumulasi"}
                    </span>
                    <span className="font-mono font-extrabold text-slate-900 dark:text-white">
                      {formatHm(dw3RunHours.totalSeconds)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-slate-500 dark:text-slate-400">
                      {isEn ? "This Month" : "Bulan Ini"}
                    </span>
                    <span className="font-mono font-bold text-teal-600 dark:text-teal-400">
                      {formatHm(dw3RunHours.monthSeconds)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-slate-500 dark:text-slate-400">
                      {isEn ? "Today" : "Hari Ini"}
                    </span>
                    <span className="font-mono font-bold text-sky-600 dark:text-sky-400">
                      {formatHms(dw3RunHours.todaySeconds)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-slate-500 dark:text-slate-400">
                      {isEn ? "Cycles Today" : "Siklus Hari Ini"}
                    </span>
                    <span className="font-mono font-bold text-slate-800 dark:text-slate-200">
                      {dw3RunHours.todayCycles} {isEn ? "cycles" : "siklus"}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  {isEn ? "Waiting for pump run hour telemetry" : "Menunggu telemetri run hour pompa"}
                </div>
              )
            ) : pmCurrentAvg !== null && pm293Live ? (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-200/70 dark:border-slate-700/70">
                  <span className="font-extrabold text-[11px] text-slate-900 dark:text-white">
                    PM293 (EW22) • {isEn ? "Current" : "Arus"}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="text-slate-500 dark:text-slate-400">{isEn ? "Phase R" : "Fase R"}</span>
                  <span className="font-mono font-bold">
                    {pm293Live.currentA !== null ? `${formatIdNum(pm293Live.currentA, 1)} A` : "—"}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="text-slate-500 dark:text-slate-400">{isEn ? "Phase S" : "Fase S"}</span>
                  <span className="font-mono font-bold">
                    {pm293Live.currentB !== null ? `${formatIdNum(pm293Live.currentB, 1)} A` : "—"}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="text-slate-500 dark:text-slate-400">{isEn ? "Phase T" : "Fase T"}</span>
                  <span className="font-mono font-bold">
                    {pm293Live.currentC !== null ? `${formatIdNum(pm293Live.currentC, 1)} A` : "—"}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-200/70 dark:border-slate-700/70 text-[11px]">
                  <span className="font-bold text-slate-600 dark:text-slate-300">
                    {isEn ? "3-Phase Avg" : "Rata-rata"}
                  </span>
                  <span className="font-mono font-extrabold text-sky-600 dark:text-sky-400">
                    {formatIdNum(pmCurrentAvg, 1)} A
                  </span>
                </div>
              </div>
            ) : (
              <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                {isEn ? "PM293 current disconnected" : "Arus PM293 tidak tersambung"}
              </div>
            )}
          </div>,
          document.body
        )}
    </div>
  );
}
