import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bar, Doughnut, Line } from "react-chartjs-2";
import type { ChartOptions } from "chart.js";
import "../../components/charts/chartjs";
import {
  createPltsExternalTooltipHandler,
  destroyPltsExternalTooltip
} from "../../components/electricity/pltsWeatherChart";
import { getSocket } from "../../services/socket.service";
import { useSystemStore } from "../../store/system.store";
import { useTranslation } from "../../i18n/useTranslation";
import {
  ManualDataBadge,
  ReportEditIconLink,
  StaticApiBadge,
  WaterLiveBadge,
  WaterNoApiEmptyState,
  WaterSubNav,
  WaterZoomModal,
  ZoomExpandButton
} from "../../components/water/WaterShared";
import {
  DIST_DIAGRAM_LIST1_SLOTS,
  DIST_DIAGRAM_LIST2_KEYS,
  formatIdInt,
  formatIdNum,
  WATER_DIST_LINE_DEFS,
  WATER_DIST_LINE_MAP,
  WATER_TANKS_STATIC
} from "../../data/waterMockupData";
import {
  fetchRawWaterOverview,
  fetchWaterDistributionSummary,
  getWibMonthIso,
  getWibTodayIso,
  getWibYearStr,
  type RawWaterLivePayload,
  type RawWaterOverviewPayload,
  type WaterDailyLineEntry,
  type WaterDailyReportPayload,
  type WaterDistributionSummaryPayload,
  type WaterPm293LivePayload
} from "../../services/water.service";

const MONTH_LABELS_ID = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
const MONTH_LABELS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTH_FULL_ID = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember"
];
const MONTH_FULL_EN = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December"
];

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
    <svg className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
      <rect x="4" y="5" width="16" height="14" rx="2" />
      <path d="M9 5v14M15 5v14" />
    </svg>
  );
}

export default function WaterDistribution() {
  const theme = useSystemStore((state) => state.theme);
  const isDark = theme === "dark";
  const isDarkRef = useRef(isDark);
  isDarkRef.current = isDark;
  const externalTooltipHandler = useMemo(() => createPltsExternalTooltipHandler(isDarkRef), []);
  useEffect(() => () => destroyPltsExternalTooltip(), []);
  const { language } = useTranslation();
  const isEn = language === "en";

  const todayIso = useMemo(() => getWibTodayIso(), []);
  const currentYearStr = useMemo(() => getWibYearStr(), []);
  const [selectedMonth, setSelectedMonth] = useState<string>(() => getWibMonthIso());
  const [selectedYear, setSelectedYear] = useState<string>(() => getWibYearStr());
  const [trendMode, setTrendMode] = useState<"summary" | "byLine">("summary");
  const [ytdChartMode, setYtdChartMode] = useState<"monthlyBar" | "donut">("monthlyBar");
  const [breakdownScope, setBreakdownScope] = useState<"ytd" | "month">("ytd");
  const [zoomView, setZoomView] = useState<"diagram" | "trend" | "ytd" | null>(null);
  const [diagramZoom, setDiagramZoom] = useState<number>(100);

  // Manual user inputs from PostgreSQL (today table + selected month daily + YTD per-line summary)
  const [todayReport, setTodayReport] = useState<WaterDailyReportPayload | null>(null);
  const [distSummary, setDistSummary] = useState<WaterDistributionSummaryPayload | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Real Ignition /raw_water telemetry + PM293 (electric_ew22) + PostgreSQL integrated periods/daily/ytd
  const [rawOverview, setRawOverview] = useState<RawWaterOverviewPayload | null>(null);
  const [rawLive, setRawLive] = useState<RawWaterLivePayload | null>(null);
  const [pm293Live, setPm293Live] = useState<WaterPm293LivePayload | null>(null);

  const selectedMonthNumStr = selectedMonth.slice(5, 7);
  const selectedMonthIdx = Math.max(0, Math.min(11, (Number(selectedMonthNumStr) || 1) - 1));
  const selectedMonthLabelFull = `${(isEn ? MONTH_FULL_EN : MONTH_FULL_ID)[selectedMonthIdx]} ${selectedYear}`;
  const selectedMonthLabelShort = `${(isEn ? MONTH_LABELS_EN : MONTH_LABELS_ID)[selectedMonthIdx]} ${selectedYear}`;
  const daysInSelectedMonth = useMemo(() => {
    const y = Number(selectedYear) || Number(currentYearStr);
    const m = selectedMonthIdx + 1;
    return rawOverview?.monthlyDaily?.daysInMonth ?? new Date(Date.UTC(y, m, 0)).getUTCDate();
  }, [rawOverview?.monthlyDaily?.daysInMonth, selectedYear, selectedMonthIdx, currentYearStr]);

  const loadTodayManualReport = useCallback(async () => {
    setLoadError(null);
    try {
      const summary = await fetchWaterDistributionSummary({
        date: todayIso,
        month: selectedMonth,
        year: selectedYear
      });
      setDistSummary(summary);
      setTodayReport(summary.today);
    } catch (err: any) {
      setLoadError(
        err?.message ||
          (isEn ? "Failed to load distribution manual report." : "Gagal memuat data input laporan distribusi air.")
      );
    }
  }, [todayIso, selectedMonth, selectedYear, isEn]);

  useEffect(() => {
    void loadTodayManualReport();
  }, [loadTodayManualReport]);

  const loadRawOverview = useCallback(() => {
    fetchRawWaterOverview({ month: selectedMonth, year: selectedYear })
      .then((d) => {
        setRawOverview(d);
        if (d?.live) {
          setRawLive((prev) => (!prev || d.live.ts >= prev.ts ? d.live : prev));
        }
        if (d?.pm293?.live) {
          const incoming = d.pm293.live;
          setPm293Live((prev) => (!prev || incoming.ts >= prev.ts ? incoming : prev));
        }
      })
      .catch(() => {});
  }, [selectedMonth, selectedYear]);

  useEffect(() => {
    loadRawOverview();
    const iv = setInterval(loadRawOverview, 30_000);
    return () => clearInterval(iv);
  }, [loadRawOverview]);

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

  const rawApiOnline = Boolean(rawLive?.online);
  const pm293Online = Boolean(pm293Live?.online);
  const hasTodayRawDb = Boolean(rawOverview?.periods?.today?.hasData);
  const hasYearRawDb = Boolean(rawOverview?.periods?.thisYear?.hasData);
  const hasMonthlyDailyDb = Boolean(rawOverview?.monthlyDaily?.hasData);
  const hasYtdMonthlyDb = Boolean(rawOverview?.ytdMonthly?.hasData);

  // Strictly real values from Ignition /raw_water + PM293 + PostgreSQL (ZERO dummy fallbacks)
  // Physical mapping: Factory 2 = DW3_FlowRate_RW_F2, WFIU3 (Factory 1 partial) = RWU3_Flow_Rate, Total = Fact-2 + WFIU3
  // Prefer live 1-second per-second integrated today volume from Socket.IO `water:raw_live` (fallback to DB overview)
  const dw3TodayM3 =
    rawLive?.todayTotalM3 !== null && rawLive?.todayTotalM3 !== undefined
      ? rawLive.todayTotalM3
      : hasTodayRawDb
        ? rawOverview!.periods.today.dw3M3
        : null;
  const factory1TodayM3 =
    rawLive?.todayFactory1M3 !== null && rawLive?.todayFactory1M3 !== undefined
      ? rawLive.todayFactory1M3
      : hasTodayRawDb
        ? rawOverview!.periods.today.factory1M3
        : null;
  const factory2TodayM3 =
    rawLive?.todayFactory2M3 !== null && rawLive?.todayFactory2M3 !== undefined
      ? rawLive.todayFactory2M3
      : hasTodayRawDb
        ? rawOverview!.periods.today.factory2M3
        : null;
  const liveDeltaTotal =
    rawLive?.todayTotalM3 != null &&
    hasTodayRawDb &&
    rawLive.todayTotalM3 >= rawOverview!.periods.today.dw3M3
      ? rawLive.todayTotalM3 - rawOverview!.periods.today.dw3M3
      : 0;
  const yearlyTotalM3 = hasYearRawDb
    ? Number((rawOverview!.periods.thisYear.dw3M3 + liveDeltaTotal).toFixed(2))
    : null;

  // LevelTank_RW belongs to Factory 2 raw water storage (Tank-1 & Tank-2, 2 × 50.000 L = 100.000 L)
  const factory2TankLevelPct =
    rawApiOnline && rawLive?.levelTankRwPct !== null && rawLive?.levelTankRwPct !== undefined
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
  const dw3FlowM3h =
    rawApiOnline &&
    ((rawLive?.dw3FlowM3h !== null && rawLive?.dw3FlowM3h !== undefined) ||
      (rawLive?.rwu3FlowM3h !== null && rawLive?.rwu3FlowM3h !== undefined))
      ? Number(((rawLive?.dw3FlowM3h ?? 0) + (rawLive?.rwu3FlowM3h ?? 0)).toFixed(3))
      : null;
  const dw3FlowLpm = dw3FlowM3h !== null ? Number(((dw3FlowM3h * 1000) / 60).toFixed(1)) : null;
  // Prefer PM293 motor current (>= 1.5 A) when online — matches Ikhtisar & EnPI/EnB
  const dw3PumpStatus: "RUN" | "STOP" | "OFFLINE" = pm293Online
    ? pm293Live?.pumpRunning
      ? "RUN"
      : "STOP"
    : rawApiOnline
      ? rawLive?.dw3Running
        ? "RUN"
        : "STOP"
      : "OFFLINE";
  const f1FlowLpm =
    rawApiOnline && rawLive?.rwu3FlowLpm !== null && rawLive?.rwu3FlowLpm !== undefined
      ? rawLive.rwu3FlowLpm
      : null;
  const f1FlowM3h =
    rawApiOnline && rawLive?.rwu3FlowM3h !== null && rawLive?.rwu3FlowM3h !== undefined
      ? rawLive.rwu3FlowM3h
      : null;

  // Real DB user-input map for "Distribution Consumption (Today)" & diagram line values if entered
  const todayEntryMap = useMemo(() => {
    const map = new Map<string, WaterDailyLineEntry>();
    if (todayReport?.entries) {
      for (const e of todayReport.entries) {
        map.set(e.lineKey, e);
      }
    }
    return map;
  }, [todayReport]);

  // Combined table totals across all 15 lines (WFIU3 uses LIVE RWU3 telemetry; others use manual report input)
  const distTableTotals = useMemo(() => {
    let flowLpmSum = 0;
    let hasFlowLpm = false;
    let flowM3hSum = 0;
    let hasFlowM3h = false;
    let usageM3Sum = 0;
    let hasUsage = false;

    for (const def of WATER_DIST_LINE_DEFS) {
      const isLiveWfiu3 = def.lineKey === "f1_wfiu3";
      const row = todayEntryMap.get(def.lineKey);
      const fl = isLiveWfiu3 ? (f1FlowLpm ?? row?.flowLpm ?? null) : (row?.flowLpm ?? null);
      const fm = isLiveWfiu3 ? (f1FlowM3h ?? row?.flowM3h ?? null) : (row?.flowM3h ?? null);
      const us = isLiveWfiu3 ? (factory1TodayM3 ?? row?.consumptionM3 ?? null) : (row?.consumptionM3 ?? null);
      if (fl !== null) {
        flowLpmSum += fl;
        hasFlowLpm = true;
      }
      if (fm !== null) {
        flowM3hSum += fm;
        hasFlowM3h = true;
      }
      if (us !== null) {
        usageM3Sum += us;
        hasUsage = true;
      }
    }

    return {
      flowLpm: hasFlowLpm ? Number(flowLpmSum.toFixed(2)) : null,
      flowM3h: hasFlowM3h ? Number(flowM3hSum.toFixed(3)) : null,
      usageM3: hasUsage ? Number(usageM3Sum.toFixed(2)) : null
    };
  }, [todayEntryMap, f1FlowLpm, f1FlowM3h, factory1TodayM3]);

  // ── Chart 1: Real Daily Distribution Trend across Selected Month (PostgreSQL raw_water ONLY) ──
  const dailyTrendData = useMemo(() => {
    if (!hasMonthlyDailyDb || !rawOverview?.monthlyDaily || trendMode !== "summary") return null;
    const days = rawOverview.monthlyDaily.days;
    return {
      labels: days.map((d) => d.dayLabel),
      datasets: [
        {
          label: isEn ? "Total DW-3 (m³)" : "Total DW-3 (m³)",
          data: days.map((d) => (d.hasData ? d.dw3M3 : null)),
          borderColor: "#0284c7",
          backgroundColor: isDark ? "rgba(14, 165, 233, 0.16)" : "rgba(2, 132, 199, 0.12)",
          borderWidth: 2.4,
          pointRadius: 2.8,
          pointHoverRadius: 5,
          pointBackgroundColor: "#0284c7",
          pointBorderColor: isDark ? "#0f172a" : "#ffffff",
          pointBorderWidth: 1.5,
          tension: 0.3,
          spanGaps: false,
          fill: true
        },
        {
          label: "WFIU3 / Fact-1 (m³)",
          data: days.map((d) => (d.hasData ? d.factory1M3 : null)),
          borderColor: "#10b981",
          backgroundColor: "#10b981",
          borderWidth: 2,
          pointRadius: 2.4,
          pointHoverRadius: 5,
          pointBackgroundColor: "#10b981",
          pointBorderColor: isDark ? "#0f172a" : "#ffffff",
          pointBorderWidth: 1.4,
          tension: 0.3,
          spanGaps: false,
          fill: false
        },
        {
          label: "Factory 2 (m³)",
          data: days.map((d) => (d.hasData ? d.factory2M3 : null)),
          borderColor: "#06b6d4",
          backgroundColor: "#06b6d4",
          borderWidth: 2,
          pointRadius: 2.4,
          pointHoverRadius: 5,
          pointBackgroundColor: "#06b6d4",
          pointBorderColor: isDark ? "#0f172a" : "#ffffff",
          pointBorderWidth: 1.4,
          tension: 0.3,
          spanGaps: false,
          fill: false
        }
      ]
    };
  }, [hasMonthlyDailyDb, rawOverview, trendMode, isDark, isEn]);

  const dailyTrendOptions = useMemo<ChartOptions<"line">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      layout: { padding: { top: 8 } },
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          position: "top",
          labels: {
            boxWidth: 9,
            boxHeight: 9,
            usePointStyle: true,
            pointStyle: "circle",
            padding: 10,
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
              const dayObj =
                idx !== undefined
                  ? (rawOverview?.monthlyDaily?.days[idx] ?? distSummary?.monthlyDailyTrend?.days[idx])
                  : undefined;
              if (!dayObj) return "";
              const isProg = dayObj.date === todayIso;
              return `${isEn ? "Date" : "Tanggal"}: ${dayObj.date}${isProg ? (isEn ? " · Progressive" : " · Berjalan") : ""}`;
            },
            label: (ctx) => {
              if (ctx.raw === null || ctx.raw === undefined) return "";
              return `${ctx.dataset.label}: ${formatIdNum(Number(ctx.parsed.y ?? 0), 2)} m³`;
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
            maxRotation: 0
          },
          title: {
            display: true,
            text: isEn ? `Day of Month (${selectedMonth})` : `Tanggal (${selectedMonth})`,
            color: isDark ? "#94a3b8" : "#64748b",
            font: { size: 10.5, weight: "bold" }
          }
        },
        y: {
          beginAtZero: true,
          ticks: {
            color: isDark ? "#94a3b8" : "#64748b",
            font: { size: 10.5, weight: "bold" }
          },
          grid: { color: isDark ? "rgba(51, 65, 85, 0.3)" : "rgba(148, 163, 184, 0.18)" },
          title: {
            display: true,
            text: isEn ? "Consumption (m³/day)" : "Konsumsi (m³/hari)",
            color: isDark ? "#94a3b8" : "#64748b",
            font: { size: 10.5, weight: "bold" }
          }
        }
      }
    }),
    [isDark, isEn, selectedMonth, rawOverview, distSummary, todayIso, externalTooltipHandler]
  );

  // ── Chart 2A: Real Monthly YTD Bar Chart (PostgreSQL raw_water ONLY) ──
  const ytdMonthlyBarData = useMemo(() => {
    if (!hasYtdMonthlyDb || !rawOverview?.ytdMonthly) return null;
    const labels = isEn ? MONTH_LABELS_EN : MONTH_LABELS_ID;
    return {
      labels,
      datasets: [
        {
          label: "Factory 2 (m³)",
          data: rawOverview.ytdMonthly.months.map((b) => (b.hasData ? b.factory2M3 : null)),
          backgroundColor: "#0ea5e9",
          borderRadius: 5
        },
        {
          label: "WFIU3 / Fact-1 (m³)",
          data: rawOverview.ytdMonthly.months.map((b) => (b.hasData ? b.factory1M3 : null)),
          backgroundColor: "#10b981",
          borderRadius: 5
        }
      ]
    };
  }, [hasYtdMonthlyDb, rawOverview, isEn]);

  const ytdMonthlyBarOptions = useMemo<ChartOptions<"bar">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      layout: { padding: { top: 8 } },
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          position: "top",
          labels: {
            boxWidth: 10,
            boxHeight: 10,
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
            title: (items) => `${items[0]?.label || ""} ${selectedYear}`,
            label: (ctx) => {
              if (ctx.raw === null || ctx.raw === undefined) return "";
              return `${ctx.dataset.label}: ${formatIdNum(Number(ctx.parsed.y ?? 0), 2)} m³`;
            },
            afterBody: (items) => {
              const valid = items.filter((it) => it.raw !== null && it.raw !== undefined);
              if (valid.length === 0) return [];
              const total = valid.reduce((acc, it) => acc + Number(it.parsed.y ?? 0), 0);
              return ["────", `Total: ${formatIdNum(total, 2)} m³`];
            }
          }
        }
      },
      scales: {
        x: {
          stacked: true,
          grid: { display: false },
          ticks: { color: isDark ? "#94a3b8" : "#64748b", font: { size: 10.5, weight: "bold" } }
        },
        y: {
          stacked: true,
          beginAtZero: true,
          grid: { color: isDark ? "rgba(51, 65, 85, 0.3)" : "rgba(148, 163, 184, 0.18)" },
          ticks: { color: isDark ? "#94a3b8" : "#64748b", font: { size: 10.5, weight: "bold" } },
          title: {
            display: true,
            text: isEn ? "Monthly Total (m³)" : "Total Bulanan (m³)",
            color: isDark ? "#94a3b8" : "#64748b",
            font: { size: 10.5, weight: "bold" }
          }
        }
      }
    }),
    [isDark, isEn, selectedYear, externalTooltipHandler]
  );

  const selectedMonthTotalM3 = hasMonthlyDailyDb ? rawOverview!.monthlyDaily.totalMonthM3 : null;
  const activeDaysInMonth = rawOverview?.monthlyDaily?.days.filter((d) => d.hasData).length ?? 0;
  const dailyAvgM3 =
    selectedMonthTotalM3 !== null && activeDaysInMonth > 0
      ? Number((selectedMonthTotalM3 / activeDaysInMonth).toFixed(2))
      : null;

  const activeMonthsInYear = rawOverview?.ytdMonthly?.months.filter((m) => m.hasData).length ?? 0;
  const ytdMonthlyAvgM3 =
    hasYtdMonthlyDb && activeMonthsInYear > 0
      ? Number((rawOverview!.ytdMonthly.totalYtdM3 / activeMonthsInYear).toFixed(2))
      : null;

  const selectedMonthF2M3 = useMemo(() => {
    if (!hasMonthlyDailyDb || !rawOverview?.monthlyDaily?.days) return null;
    const active = rawOverview.monthlyDaily.days.filter((d) => d.hasData);
    if (active.length === 0) return null;
    return Number(active.reduce((sum, d) => sum + d.factory2M3, 0).toFixed(2));
  }, [hasMonthlyDailyDb, rawOverview?.monthlyDaily]);

  // ── Chart 2A-Monthly: Real Daily Stacked Bar Chart for Selected Month (Row 4 when filter = Monthly) ──
  const monthlyDailyBarData = useMemo(() => {
    if (!hasMonthlyDailyDb || !rawOverview?.monthlyDaily) return null;
    const days = rawOverview.monthlyDaily.days;
    return {
      labels: days.map((d) => d.dayLabel),
      datasets: [
        {
          label: "Factory 2 (m³)",
          data: days.map((d) => (d.hasData ? d.factory2M3 : null)),
          backgroundColor: "#0ea5e9",
          borderRadius: 4
        },
        {
          label: "WFIU3 / Fact-1 (m³)",
          data: days.map((d) => (d.hasData ? d.factory1M3 : null)),
          backgroundColor: "#10b981",
          borderRadius: 4
        }
      ]
    };
  }, [hasMonthlyDailyDb, rawOverview]);

  const monthlyDailyBarOptions = useMemo<ChartOptions<"bar">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      layout: { padding: { top: 8 } },
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          position: "top",
          labels: {
            boxWidth: 10,
            boxHeight: 10,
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
              const dayObj = idx !== undefined ? rawOverview?.monthlyDaily?.days[idx] : undefined;
              if (!dayObj) return `${items[0]?.label || ""} · ${selectedMonthLabelShort}`;
              const isProg = dayObj.date === todayIso;
              return `${isEn ? "Date" : "Tanggal"}: ${dayObj.date}${isProg ? (isEn ? " · Progressive" : " · Berjalan") : ""}`;
            },
            label: (ctx) => {
              if (ctx.raw === null || ctx.raw === undefined) return "";
              return `${ctx.dataset.label}: ${formatIdNum(Number(ctx.parsed.y ?? 0), 2)} m³`;
            },
            afterBody: (items) => {
              const valid = items.filter((it) => it.raw !== null && it.raw !== undefined);
              if (valid.length === 0) return [];
              const total = valid.reduce((acc, it) => acc + Number(it.parsed.y ?? 0), 0);
              return ["────", `Total: ${formatIdNum(total, 2)} m³`];
            }
          }
        }
      },
      scales: {
        x: {
          stacked: true,
          grid: { display: false },
          ticks: {
            color: isDark ? "#94a3b8" : "#64748b",
            font: { size: 9.5, weight: "bold" },
            autoSkip: false,
            maxRotation: 0
          },
          title: {
            display: true,
            text: isEn ? `Day of Month (${selectedMonthLabelShort})` : `Tanggal (${selectedMonthLabelShort})`,
            color: isDark ? "#94a3b8" : "#64748b",
            font: { size: 10.5, weight: "bold" }
          }
        },
        y: {
          stacked: true,
          beginAtZero: true,
          grid: { color: isDark ? "rgba(51, 65, 85, 0.3)" : "rgba(148, 163, 184, 0.18)" },
          ticks: { color: isDark ? "#94a3b8" : "#64748b", font: { size: 10.5, weight: "bold" } },
          title: {
            display: true,
            text: isEn ? "Daily Total (m³)" : "Total Harian (m³)",
            color: isDark ? "#94a3b8" : "#64748b",
            font: { size: 10.5, weight: "bold" }
          }
        }
      }
    }),
    [isDark, isEn, rawOverview, selectedMonthLabelShort, todayIso, externalTooltipHandler]
  );

  // ── Chart 1B: Daily Trend Per Line (LIVE WFIU3 from RWU3 + Manual Inputs from water_distribution_daily_logs) ──
  const perLineDailyTrendData = useMemo(() => {
    if (trendMode !== "byLine") return null;
    const rawDays = rawOverview?.monthlyDaily?.days ?? [];
    const manDays = distSummary?.monthlyDailyTrend?.days ?? [];
    const baseDays = rawDays.length > 0 ? rawDays : manDays;
    if (baseDays.length === 0) return null;

    const labels = baseDays.map((d) => d.dayLabel);
    const manDayByDate = new Map(manDays.map((d) => [d.date, d]));
    const rawDayByDate = new Map(rawDays.map((d) => [d.date, d]));

    const datasets: Array<{
      label: string;
      data: (number | null)[];
      borderColor: string;
      backgroundColor: string;
      borderWidth: number;
      pointRadius: number;
      pointHoverRadius: number;
      pointBackgroundColor: string;
      pointBorderColor: string;
      pointBorderWidth: number;
      tension: number;
      spanGaps: boolean;
      fill: boolean;
    }> = [];

    for (const def of WATER_DIST_LINE_DEFS) {
      const isLiveWfiu3 = def.lineKey === "f1_wfiu3";
      const series = baseDays.map((d) => {
        if (isLiveWfiu3) {
          const r = rawDayByDate.get(d.date);
          if (r && r.hasData) return Number(r.factory1M3.toFixed(2));
        }
        const m = manDayByDate.get(d.date);
        const v = m?.byLine?.[def.lineKey];
        return v !== null && v !== undefined ? Number(v.toFixed(2)) : null;
      });
      if (!series.some((v) => v !== null && v > 0)) continue;

      datasets.push({
        label: isLiveWfiu3 ? `${def.label} (LIVE)` : def.label,
        data: series,
        borderColor: def.color,
        backgroundColor: def.color,
        borderWidth: isLiveWfiu3 ? 2.4 : 1.9,
        pointRadius: 2.3,
        pointHoverRadius: 4.8,
        pointBackgroundColor: def.color,
        pointBorderColor: isDark ? "#0f172a" : "#ffffff",
        pointBorderWidth: 1.2,
        tension: 0.28,
        spanGaps: false,
        fill: false
      });
    }

    if (datasets.length === 0) return null;
    return { labels, datasets };
  }, [trendMode, rawOverview?.monthlyDaily, distSummary?.monthlyDailyTrend, isDark]);

  // ── 15-Line Breakdown Map (LIVE WFIU3 + Manual Report Accumulation for YTD or Selected Month) ──
  const wfiu3SelectedMonthM3 = useMemo(() => {
    if (!hasMonthlyDailyDb || !rawOverview?.monthlyDaily?.days) return null;
    const active = rawOverview.monthlyDaily.days.filter((d) => d.hasData);
    if (active.length === 0) return null;
    return Number(active.reduce((sum, d) => sum + d.factory1M3, 0).toFixed(2));
  }, [hasMonthlyDailyDb, rawOverview?.monthlyDaily]);

  const breakdownByLineMap = useMemo(() => {
    const map = new Map<string, { totalM3: number | null; source: "live" | "manual" | "none" }>();
    const manualList =
      breakdownScope === "ytd"
        ? (distSummary?.ytd?.byLine ?? [])
        : (distSummary?.monthlyDailyTrend?.byLine ?? []);
    const manualMap = new Map(manualList.map((b) => [b.lineKey, b.totalM3]));

    for (const def of WATER_DIST_LINE_DEFS) {
      if (def.lineKey === "f1_wfiu3") {
        const liveVal =
          breakdownScope === "ytd"
            ? hasYtdMonthlyDb
              ? rawOverview!.ytdMonthly.factory1YtdM3
              : null
            : wfiu3SelectedMonthM3;
        if (liveVal !== null) {
          map.set(def.lineKey, { totalM3: Number(liveVal.toFixed(2)), source: "live" });
          continue;
        }
      }
      const manVal = manualMap.get(def.lineKey) ?? null;
      if (manVal !== null) {
        map.set(def.lineKey, { totalM3: Number(manVal.toFixed(1)), source: "manual" });
      } else {
        map.set(def.lineKey, { totalM3: null, source: "none" });
      }
    }
    return map;
  }, [breakdownScope, distSummary, hasYtdMonthlyDb, rawOverview, wfiu3SelectedMonthM3]);

  const breakdownCounts = useMemo(() => {
    let f2Manual = 0;
    let f1Manual = 0;
    let f1Live = 0;
    for (const def of WATER_DIST_LINE_DEFS) {
      const entry = breakdownByLineMap.get(def.lineKey);
      if (!entry || entry.totalM3 === null) continue;
      if (def.group === "factory2") {
        f2Manual += 1;
      } else if (entry.source === "live") {
        f1Live += 1;
      } else {
        f1Manual += 1;
      }
    }
    return { f2Manual, f1Manual, f1Live };
  }, [breakdownByLineMap]);

  // ── Chart 2B: Line Donut (YTD or Selected Month — LIVE WFIU3 + Manual Lines) ──
  const ytdDonutEntries = useMemo(() => {
    const items: Array<{ lineKey: string; label: string; color: string; value: number; source: "live" | "manual" }> = [];
    for (const def of WATER_DIST_LINE_DEFS) {
      const entry = breakdownByLineMap.get(def.lineKey);
      if (entry && entry.totalM3 !== null && entry.totalM3 > 0 && entry.source !== "none") {
        items.push({
          lineKey: def.lineKey,
          label: def.label,
          color: def.color,
          value: entry.totalM3,
          source: entry.source
        });
      }
    }
    return items.sort((a, b) => b.value - a.value);
  }, [breakdownByLineMap]);

  const ytdDonutTotalM3 = useMemo(
    () => Number(ytdDonutEntries.reduce((s, it) => s + it.value, 0).toFixed(2)),
    [ytdDonutEntries]
  );

  const ytdDonutData = useMemo(() => {
    if (ytdDonutEntries.length === 0) return null;
    return {
      labels: ytdDonutEntries.map((it) => (it.source === "live" ? `${it.label} (LIVE)` : it.label)),
      datasets: [
        {
          data: ytdDonutEntries.map((it) => it.value),
          backgroundColor: ytdDonutEntries.map((it) => it.color),
          borderColor: isDark ? "#0f172a" : "#ffffff",
          borderWidth: 2,
          hoverOffset: 6
        }
      ]
    };
  }, [ytdDonutEntries, isDark]);

  const ytdDonutOptions = useMemo<ChartOptions<"doughnut">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      cutout: "62%",
      plugins: {
        legend: {
          position: "right",
          labels: {
            boxWidth: 10,
            boxHeight: 10,
            usePointStyle: true,
            pointStyle: "circle",
            color: isDark ? "#cbd5e1" : "#334155",
            font: { size: 10.5, weight: "bold" },
            padding: 8
          }
        },
        tooltip: {
          enabled: false,
          external: externalTooltipHandler,
          callbacks: {
            title: (items) => {
              const idx = items[0]?.dataIndex ?? -1;
              const it = idx >= 0 ? ytdDonutEntries[idx] : null;
              if (!it) return "";
              const scopeLbl = breakdownScope === "ytd" ? `YTD ${selectedYear}` : selectedMonthLabelShort;
              return `${it.label} (${scopeLbl})`;
            },
            label: (ctx) => {
              const idx = ctx.dataIndex;
              const it = ytdDonutEntries[idx];
              if (!it) return "";
              const pct = ytdDonutTotalM3 > 0 ? (it.value / ytdDonutTotalM3) * 100 : 0;
              return `${formatIdNum(it.value, it.source === "live" ? 2 : 1)} m³ (${formatIdNum(pct, 1)}%)`;
            },
            afterBody: (items) => {
              const idx = items[0]?.dataIndex ?? -1;
              const it = idx >= 0 ? ytdDonutEntries[idx] : null;
              if (!it) return [];
              return [
                it.source === "live"
                  ? isEn
                    ? "Source: LIVE RWU3 API"
                    : "Sumber: LIVE API RWU3"
                  : isEn
                    ? "Source: Manual Report Input"
                    : "Sumber: Input Manual Laporan"
              ];
            }
          }
        }
      }
    }),
    [isDark, externalTooltipHandler, ytdDonutEntries, ytdDonutTotalM3, breakdownScope, selectedYear, selectedMonthLabelShort, isEn]
  );

  const yearOptions = useMemo(() => {
    const cur = Number(getWibYearStr());
    return [String(cur), String(cur - 1), String(cur - 2), String(cur - 3)];
  }, []);

  // ── Water Distribution Flow Diagram (LIVE DW-3 / Factory-2 Tank-1&2 / Flowmeter; NO DUMMY VALUES!) ──
  const renderFlowDiagramGrid = (scalePct = 100) => {
    const scale = scalePct / 100;
    const list1YCenters = [28, 92, 156, 220, 284, 348, 412, 476, 540];
    const list2YCenters = [28, 92, 156, 220, 284, 348, 412];

    return (
      <div className="overflow-x-auto scrollbar-thin">
        <div className="min-w-[1380px] flex justify-center rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-4 sm:p-5">
          <div
            className="mx-auto w-fit transition-transform duration-150 origin-top"
            style={
              scale !== 1
                ? { transform: `scale(${scale})`, marginBottom: `${Math.max(0, (scale - 1) * 570)}px` }
                : undefined
            }
          >
            <div className="grid grid-cols-[204px_46px_328px_72px_162px_38px_156px_44px_308px] items-center">
              {/* COL 1: Tank-1 & Tank-2 (Factory 2 — LIVE LevelTank_RW) & DW-3 Pump (LIVE) */}
              <div className="flex flex-col justify-between gap-3.5">
                {/* Tank-1 (Factory 2 — LIVE LevelTank_RW) */}
                <div className="rounded-2xl border border-emerald-300/90 dark:border-emerald-700/60 bg-gradient-to-b from-emerald-50/90 to-sky-50/70 dark:from-emerald-950/40 dark:to-sky-950/30 p-3.5 shadow-xs text-center">
                  <div className="flex items-center justify-center gap-1.5 text-sm font-extrabold text-slate-900 dark:text-emerald-200">
                    <span className="w-3 h-3 rounded-sm bg-sky-500 inline-block" />
                    <span>{WATER_TANKS_STATIC.tank1.name}</span>
                  </div>
                  <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400">Factory 2</div>
                  <div className="mt-1 text-2xl font-extrabold font-mono text-emerald-600 dark:text-emerald-400">
                    {factory2TankLevelPct !== null ? `${formatIdNum(factory2TankLevelPct, 1)}%` : "—"}
                  </div>
                  <div className="text-xs font-mono font-bold text-slate-700 dark:text-slate-300">
                    {formatIdInt(WATER_TANKS_STATIC.tank1.capacityL)} L
                  </div>
                  <div className="mt-0.5 text-[11px] font-mono font-semibold text-slate-500 dark:text-slate-400">
                    {tank1VolumeL !== null ? `(${formatIdInt(tank1VolumeL)} L)` : "(No API)"}
                  </div>
                </div>

                {/* Tank-2 (Factory 2 — LIVE LevelTank_RW) */}
                <div className="rounded-2xl border border-emerald-300/90 dark:border-emerald-700/60 bg-gradient-to-b from-emerald-50/90 to-sky-50/70 dark:from-emerald-950/40 dark:to-sky-950/30 p-3.5 shadow-xs text-center">
                  <div className="flex items-center justify-center gap-1.5 text-sm font-extrabold text-slate-900 dark:text-emerald-200">
                    <span className="w-3 h-3 rounded-sm bg-sky-500 inline-block" />
                    <span>{WATER_TANKS_STATIC.tank2.name}</span>
                  </div>
                  <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400">Factory 2</div>
                  <div className="mt-1 text-2xl font-extrabold font-mono text-emerald-600 dark:text-emerald-400">
                    {factory2TankLevelPct !== null ? `${formatIdNum(factory2TankLevelPct, 1)}%` : "—"}
                  </div>
                  <div className="text-xs font-mono font-bold text-slate-700 dark:text-slate-300">
                    {formatIdInt(WATER_TANKS_STATIC.tank2.capacityL)} L
                  </div>
                  <div className="mt-0.5 text-[11px] font-mono font-semibold text-slate-500 dark:text-slate-400">
                    {tank2VolumeL !== null ? `(${formatIdInt(tank2VolumeL)} L)` : "(No API)"}
                  </div>
                </div>

                {/* Upward Feed Connector from DW-3 */}
                <div className="flex items-center justify-center -my-1.5 text-sky-500">
                  <svg className="w-5 h-6" viewBox="0 0 20 24" fill="none">
                    <path d="M10 22V6" stroke="currentColor" strokeWidth="2.4" strokeDasharray="3 2" />
                    <path d="M5.5 8.5L10 2l4.5 6.5h-9z" fill="currentColor" />
                  </svg>
                </div>

                {/* Single DW Pump DW-3 Card (LIVE) */}
                <div className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3 text-center shadow-xs">
                  <div className="flex items-center justify-between gap-1.5 mb-1">
                    <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400">DW Pump</span>
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-extrabold ${
                        dw3PumpStatus === "RUN"
                          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                          : dw3PumpStatus === "STOP"
                            ? "bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-400"
                            : "bg-rose-500/12 text-rose-700 dark:text-rose-300"
                      }`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          dw3PumpStatus === "RUN"
                            ? "bg-emerald-500 animate-pulse"
                            : dw3PumpStatus === "STOP"
                              ? "bg-slate-400"
                              : "bg-rose-500"
                        }`}
                      />
                      {dw3PumpStatus === "OFFLINE" ? "NO API" : dw3PumpStatus}
                    </span>
                  </div>
                  <div className="text-base font-extrabold text-slate-900 dark:text-white">DW-3</div>
                  <div className="mt-1 text-xs font-mono font-bold text-sky-600 dark:text-sky-400">
                    {dw3FlowLpm !== null ? `${formatIdNum(dw3FlowLpm, 1)} L/min` : "— L/min"}
                  </div>
                  <div className="text-xs font-mono font-extrabold text-slate-900 dark:text-slate-200">
                    {dw3TodayM3 !== null ? `${formatIdNum(dw3TodayM3, 2)} m³` : "—"}{" "}
                    <span className="font-sans text-[10.5px] font-semibold text-slate-400">
                      ({isEn ? "Today" : "Hari Ini"})
                    </span>
                  </div>
                </div>
              </div>

              {/* COL 2: SVG CONNECTOR 1 */}
              <div className="h-[568px] flex items-center justify-center">
                <svg width="46" height="568" viewBox="0 0 46 568" fill="none" className="text-sky-500">
                  <path d="M0 92H16V268H0" stroke="currentColor" strokeWidth="2.6" fill="none" />
                  <path d="M16 28V540" stroke="currentColor" strokeWidth="2.6" />
                  {list1YCenters.map((y) => (
                    <g key={y}>
                      <path d={`M16 ${y}H39`} stroke="currentColor" strokeWidth="2.2" />
                      <path d={`M36 ${y - 4.5}L45 ${y}L36 ${y + 4.5}Z`} fill="currentColor" />
                    </g>
                  ))}
                </svg>
              </div>

              {/* COL 3: List 1 — 8 Factory 2 Lines (Real Report input if filled, else — / No API) + Empty Factory-1 Pipeline */}
              <div className="space-y-2">
                {DIST_DIAGRAM_LIST1_SLOTS.map((slot) => {
                  if (slot.kind === "pipeline") {
                    return (
                      <div
                        key={slot.id}
                        className="h-[56px] rounded-xl border-2 border-amber-400/90 dark:border-amber-500/75 bg-amber-50/80 dark:bg-amber-950/30 px-3.5 shadow-2xs flex items-center justify-between gap-2"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <DistNodeIcon id="factory-1" />
                          <span className="text-sm font-extrabold text-slate-900 dark:text-amber-200 tracking-wide truncate">
                            {slot.label}
                          </span>
                        </div>
                        <span className="text-xs font-extrabold uppercase tracking-wider text-amber-700 dark:text-amber-300">
                          Pipeline →
                        </span>
                      </div>
                    );
                  }

                  const def = WATER_DIST_LINE_MAP.get(slot.lineKey)!;
                  const realRow = todayEntryMap.get(slot.lineKey);
                  const hasFlow = realRow && (realRow.flowLpm !== null || realRow.flowM3h !== null);
                  const hasUsage = realRow && realRow.consumptionM3 !== null;
                  const isDanger = def.accent === "danger";
                  const cardCls = isDanger
                    ? "border-rose-300/80 dark:border-rose-700/60 bg-white dark:bg-slate-900"
                    : "border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900";
                  const pillCls = hasUsage
                    ? isDanger
                      ? "bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300"
                      : "bg-emerald-50 dark:bg-emerald-950/35 text-emerald-700 dark:text-emerald-300"
                    : "bg-slate-50 dark:bg-slate-800/60 text-slate-400";

                  return (
                    <div
                      key={def.lineKey}
                      className={`h-[56px] rounded-xl border ${cardCls} overflow-hidden shadow-2xs flex items-stretch justify-between`}
                    >
                      <div className="px-3 py-1.5 flex items-center gap-2.5 min-w-0 flex-1">
                        <DistNodeIcon id={def.lineKey} />
                        <div className="min-w-0">
                          <div className="text-sm font-extrabold text-slate-900 dark:text-slate-100 leading-tight truncate">
                            {def.shortLabel}
                          </div>
                          {hasFlow ? (
                            <div className="text-[11px] font-mono font-bold text-sky-600 dark:text-sky-400 whitespace-nowrap">
                              {realRow.flowLpm !== null ? `${formatIdNum(realRow.flowLpm, 1)} L/min` : "—"} |{" "}
                              {realRow.flowM3h !== null ? `${formatIdNum(realRow.flowM3h, 2)} m³/h` : "—"}
                            </div>
                          ) : (
                            <div className="text-[11px] font-bold text-rose-600/85 dark:text-rose-400 whitespace-nowrap">
                              {isEn ? "No Flowmeter API" : "API Flowmeter Belum Ada"}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className={`px-3 py-1.5 text-right flex flex-col justify-center shrink-0 min-w-[100px] ${pillCls}`}>
                        <div className="text-[10px] font-bold opacity-85 leading-none">
                          {isEn ? "Today Usage" : "Hari Ini"}
                        </div>
                        <div className="mt-1 text-xs font-extrabold font-mono leading-tight whitespace-nowrap">
                          {hasUsage ? `${formatIdNum(realRow.consumptionM3!, 1)} m³` : "—"}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* COL 4: SVG CONNECTOR 2 */}
              <div className="h-[568px] relative flex items-center justify-center">
                <svg width="72" height="568" viewBox="0 0 72 568" fill="none" className="text-amber-500">
                  <path
                    d="M0 412H34V284H62"
                    stroke="currentColor"
                    strokeWidth="2.8"
                    strokeDasharray="6 4"
                    fill="none"
                  />
                  <path d="M58 278.5L70 284L58 289.5Z" fill="currentColor" />
                </svg>
                <span className="absolute top-[250px] left-1 px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-extrabold tracking-wider">
                  PIPELINE
                </span>
              </div>

              {/* COL 5: Factory-1 Tank (Tank-3 — No Level Sensor API) */}
              <div className="flex flex-col items-center justify-center">
                <div className="w-full rounded-2xl border border-slate-300/80 dark:border-slate-700 bg-white dark:bg-slate-900 p-3.5 shadow-sm text-center">
                  <div className="flex items-center justify-center gap-1.5 text-sm font-extrabold text-slate-900 dark:text-slate-100">
                    <span className="w-3 h-3 rounded-sm bg-emerald-500/80 inline-block" />
                    <span>Factory-1 Tank</span>
                  </div>
                  <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400">Tank-3</div>
                  <div className="mt-1.5 text-2xl font-extrabold font-mono text-slate-400">—</div>
                  <div className="mt-1 text-xs font-mono font-bold text-slate-700 dark:text-slate-300">
                    {formatIdInt(WATER_TANKS_STATIC.tank3.capacityL)} L
                  </div>
                  <div className="mt-1 text-[11px] font-extrabold text-rose-600 dark:text-rose-400 leading-tight">
                    {isEn ? "Level API Disconnected" : "API Level Belum Ada"}
                  </div>
                </div>
              </div>

              {/* COL 6: SVG CONNECTOR 3a */}
              <div className="flex items-center justify-center text-sky-500">
                <svg width="38" height="24" viewBox="0 0 38 24" fill="none">
                  <path d="M0 12H29" stroke="currentColor" strokeWidth="2.8" />
                  <path d="M26 7L36 12L26 17Z" fill="currentColor" />
                </svg>
              </div>

              {/* COL 7: FLOWMETER CARD (Factory-1 Main — No Flowmeter API yet; RWU3 belongs to WFIU3 branch) */}
              <div className="flex flex-col items-center justify-center">
                <div className="w-full rounded-2xl border-2 border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-3.5 shadow-sm text-center">
                  <div className="mx-auto w-10 h-10 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-300/80 dark:border-slate-700 text-slate-400 dark:text-slate-500 flex items-center justify-center">
                    <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                      <circle cx="12" cy="12" r="8" />
                      <path strokeLinecap="round" d="M12 12l3.5-3.5M8.5 16h7" />
                    </svg>
                  </div>
                  <div className="mt-1.5 text-sm font-extrabold text-slate-900 dark:text-white tracking-wide">
                    Flowmeter
                  </div>
                  <div className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                    Factory-1 Main
                  </div>
                  <div className="mt-2 pt-2 border-t border-slate-200/80 dark:border-slate-800 space-y-0.5">
                    <div className="font-mono text-base font-extrabold text-slate-400 dark:text-slate-500">
                      —
                    </div>
                    <div className="text-[11px] font-extrabold text-rose-600 dark:text-rose-400 leading-tight">
                      {isEn ? "No Flowmeter API" : "API Flowmeter Belum Ada"}
                    </div>
                  </div>
                </div>
              </div>

              {/* COL 8: SVG CONNECTOR 3b */}
              <div className="h-[440px] flex items-center justify-center">
                <svg width="44" height="440" viewBox="0 0 44 440" fill="none" className="text-sky-500">
                  <path d="M0 220H15" stroke="currentColor" strokeWidth="2.6" strokeDasharray="4 3" />
                  <path d="M15 28V412" stroke="currentColor" strokeWidth="2.4" strokeDasharray="4 3" />
                  {list2YCenters.map((y) => (
                    <g key={y}>
                      <path d={`M15 ${y}H35`} stroke="currentColor" strokeWidth="2.2" strokeDasharray="4 3" />
                      <path d={`M32 ${y - 4.5}L42 ${y}L32 ${y + 4.5}Z`} fill="currentColor" />
                    </g>
                  ))}
                </svg>
              </div>

              {/* COL 9: List 2 — 7 Factory-1 Sub-Lines (WFIU3 is LIVE from RWU3_Flow_Rate; others from manual report or No API) */}
              <div className="space-y-2">
                {DIST_DIAGRAM_LIST2_KEYS.map((lineKey) => {
                  const def = WATER_DIST_LINE_MAP.get(lineKey)!;
                  const isLiveWfiu3 = lineKey === "f1_wfiu3";
                  const realRow = todayEntryMap.get(lineKey);
                  const liveFlowLpm = isLiveWfiu3 ? f1FlowLpm : null;
                  const liveFlowM3h = isLiveWfiu3 ? f1FlowM3h : null;
                  const liveUsageM3 = isLiveWfiu3 ? factory1TodayM3 : null;
                  const effectiveFlowLpm = isLiveWfiu3 ? liveFlowLpm : (realRow?.flowLpm ?? null);
                  const effectiveFlowM3h = isLiveWfiu3 ? liveFlowM3h : (realRow?.flowM3h ?? null);
                  const effectiveUsageM3 = isLiveWfiu3 ? liveUsageM3 : (realRow?.consumptionM3 ?? null);
                  const hasFlow = effectiveFlowLpm !== null || effectiveFlowM3h !== null;
                  const hasUsage = effectiveUsageM3 !== null;
                  const isDanger = def.accent === "danger";
                  const isAmber = def.accent === "amber";

                  const borderCls = isLiveWfiu3 && (hasFlow || hasUsage)
                    ? "border-emerald-400/80 dark:border-emerald-600/70"
                    : isDanger
                      ? "border-rose-300/80 dark:border-rose-700/60"
                      : isAmber
                        ? "border-amber-300/85 dark:border-amber-600/70"
                        : "border-slate-200 dark:border-slate-700";

                  const pillCls = hasUsage
                    ? isDanger
                      ? "bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300"
                      : isAmber
                        ? "bg-amber-50 dark:bg-amber-950/35 text-amber-700 dark:text-amber-300"
                        : "bg-emerald-50 dark:bg-emerald-950/35 text-emerald-700 dark:text-emerald-300"
                    : "bg-slate-50 dark:bg-slate-800/60 text-slate-400";

                  return (
                    <div
                      key={def.lineKey}
                      className={`h-[56px] rounded-xl border ${borderCls} bg-white dark:bg-slate-900 overflow-hidden shadow-2xs flex items-stretch justify-between`}
                    >
                      <div className="px-3 py-1.5 flex items-center gap-2.5 min-w-0 flex-1">
                        <DistNodeIcon id={def.lineKey} />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-sm font-extrabold text-slate-900 dark:text-slate-100 leading-tight truncate">
                              {def.shortLabel}
                            </span>
                            {isLiveWfiu3 && (
                              <span
                                title="LIVE dari endpoint RWU3_Flow_Rate"
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 text-[9.5px] font-extrabold uppercase tracking-wide shrink-0"
                              >
                                <span className={`w-1.5 h-1.5 rounded-full ${rawApiOnline ? "bg-emerald-500 animate-pulse" : "bg-rose-500"}`} />
                                LIVE RWU3
                              </span>
                            )}
                          </div>
                          {hasFlow ? (
                            <div className="text-[11px] font-mono font-bold text-sky-600 dark:text-sky-400 whitespace-nowrap">
                              {effectiveFlowLpm !== null ? `${formatIdNum(effectiveFlowLpm, 1)} L/min` : "—"} |{" "}
                              {effectiveFlowM3h !== null ? `${formatIdNum(effectiveFlowM3h, 2)} m³/h` : "—"}
                            </div>
                          ) : (
                            <div className="text-[11px] font-bold text-rose-600/85 dark:text-rose-400 whitespace-nowrap">
                              {isEn ? "No Flowmeter API" : "API Flowmeter Belum Ada"}
                            </div>
                          )}
                        </div>
                      </div>

                      <div className={`px-3 py-1.5 text-right flex flex-col justify-center shrink-0 min-w-[96px] ${pillCls}`}>
                        <div className="text-[10px] font-bold opacity-85 leading-none">
                          {isEn ? "Today Usage" : "Hari Ini"}
                        </div>
                        <div className="mt-1 text-xs font-extrabold font-mono leading-tight whitespace-nowrap">
                          {hasUsage ? `${formatIdNum(effectiveUsageM3!, isLiveWfiu3 ? 2 : 1)} m³` : "—"}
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

  const factory2TableEntries = useMemo(() => WATER_DIST_LINE_DEFS.filter((d) => d.group === "factory2"), []);
  const factory1TableEntries = useMemo(() => WATER_DIST_LINE_DEFS.filter((d) => d.group === "factory1"), []);

  return (
    <div className="space-y-4 pb-6">
      <WaterSubNav active="distribution" />

      {/* ═══════════ HEADER BANNER ═══════════ */}
      <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 px-5 py-3.5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-10 h-10 rounded-xl bg-sky-500/10 border border-sky-500/20 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <circle cx="5" cy="12" r="2.2" />
                <circle cx="19" cy="6" r="2.2" />
                <circle cx="19" cy="18" r="2.2" />
                <path strokeLinecap="round" d="M7.2 12H13m0 0l3.8-4.8M13 12l3.8 4.8" />
              </svg>
            </span>
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-slate-100 tracking-tight truncate">
                {isEn ? "SCADA WATER DISTRIBUTION" : "SCADA DISTRIBUSI AIR"}
              </h1>
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                {isEn
                  ? "Distribution Network, Daily Flow Trend, YTD Consumption & Manual Distribution Table"
                  : "Diagram Distribusi Air, Trend Harian Bulanan, Konsumsi YTD & Tabel Input Distribusi"}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <WaterLiveBadge online={rawApiOnline} />
            <span
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold border ${
                rawApiOnline
                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35"
                  : "bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/35"
              }`}
            >
              <span className={`w-2 h-2 rounded-full ${rawApiOnline ? "bg-emerald-500" : "bg-rose-500"}`} />
              {rawApiOnline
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

      {/* ═══════════ ROW 1: 5 TOP KPI CARDS (REAL DATA ONLY) ═══════════ */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3">
        {/* KPI 1: Total Production */}
        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-xs font-bold text-slate-500 dark:text-slate-400 truncate">
              {isEn ? "Total Production" : "Total Produksi"}
            </span>
            <span className={`w-2 h-2 rounded-full shrink-0 ${hasTodayRawDb ? "bg-emerald-500 animate-pulse" : "bg-rose-500"}`} />
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-xl bg-sky-500/10 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
              <svg className="w-4.5 h-4.5" fill="currentColor" viewBox="0 0 24 24">
                <path d="M12 2.69l5.66 5.66a8 8 0 11-11.31 0z" />
              </svg>
            </span>
            <div className="min-w-0">
              <div className="text-xl font-extrabold font-mono text-emerald-600 dark:text-emerald-400 leading-tight">
                {dw3TodayM3 !== null ? (
                  <>
                    {formatIdNum(dw3TodayM3, 2)} <span className="text-xs font-bold">m³</span>
                  </>
                ) : (
                  <span className="text-slate-400">—</span>
                )}
              </div>
              <div className="mt-0.5 text-[11px] font-mono font-bold text-slate-500 dark:text-slate-400 leading-tight">
                {dw3TodayM3 !== null ? `${formatIdInt(dw3TodayM3 * 1000)} L` : "—"}
              </div>
            </div>
          </div>
          <div className="mt-2 text-[11px] font-mono font-semibold text-slate-500 dark:text-slate-400">
            {hasTodayRawDb ? "Fact-2 (DW3) + WFIU3 (RWU3)" : "Belum ada data"}
          </div>
        </div>

        {/* KPI 2: Factory 1 (Parsial: WFIU3 via RWU3 — Main Factory 1 No API) */}
        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-xs font-bold text-slate-500 dark:text-slate-400 truncate">
              Factory 1 <span className="text-[10px] font-extrabold text-amber-600 dark:text-amber-400">(Parsial: WFIU3)</span>
            </span>
            <span className={`w-2 h-2 rounded-full shrink-0 ${hasTodayRawDb ? "bg-emerald-500 animate-pulse" : "bg-rose-500"}`} />
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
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
                {factory1TodayM3 !== null ? `${formatIdInt(factory1TodayM3 * 1000)} L` : "—"}
              </div>
            </div>
          </div>
          <div className="mt-2 text-[11px] font-mono font-semibold text-slate-500 dark:text-slate-400">
            RWU3 → WFIU3 • Main F1: No API
          </div>
        </div>

        {/* KPI 3: Factory 2 */}
        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-xs font-bold text-slate-500 dark:text-slate-400 truncate">Factory 2</span>
            <span className={`w-2 h-2 rounded-full shrink-0 ${hasTodayRawDb ? "bg-emerald-500 animate-pulse" : "bg-rose-500"}`} />
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-xl bg-cyan-500/10 text-cyan-600 dark:text-cyan-400 flex items-center justify-center shrink-0">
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
                {factory2TodayM3 !== null ? `${formatIdInt(factory2TodayM3 * 1000)} L` : "—"}
              </div>
            </div>
          </div>
          <div className="mt-2 text-[11px] font-mono font-semibold text-slate-500 dark:text-slate-400">
            DW3 (RW_F2) • Level {factory2TankLevelPct !== null ? `${formatIdNum(factory2TankLevelPct, 1)}%` : "— (No API)"}
          </div>
        </div>

        {/* KPI 4: Konsumsi Hari Ini */}
        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-xs font-bold text-slate-500 dark:text-slate-400 truncate">
              {isEn ? "Consumption Today" : "Konsumsi Hari Ini"}
            </span>
            <span className={`w-2 h-2 rounded-full shrink-0 ${hasTodayRawDb ? "bg-emerald-500 animate-pulse" : "bg-rose-500"}`} />
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-xl bg-sky-500/10 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
              <svg className="w-4.5 h-4.5" fill="currentColor" viewBox="0 0 24 24">
                <path d="M12 2.69l5.66 5.66a8 8 0 11-11.31 0z" />
              </svg>
            </span>
            <div className="min-w-0">
              <div className="text-xl font-extrabold font-mono text-slate-900 dark:text-white leading-tight">
                {dw3TodayM3 !== null ? (
                  <>
                    {formatIdNum(dw3TodayM3, 2)} <span className="text-xs font-bold">m³</span>
                  </>
                ) : (
                  <span className="text-slate-400">—</span>
                )}
              </div>
              <div className="mt-0.5 text-[11px] font-mono font-bold text-sky-600 dark:text-sky-400 leading-tight">
                {dw3TodayM3 !== null ? `${formatIdInt(dw3TodayM3 * 1000)} L` : "—"}
              </div>
            </div>
          </div>
          <div className="mt-2 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
            {isEn ? "Fact-2 (DW3) + WFIU3 (partial)" : "Fact-2 (DW3) + WFIU3 (parsial)"}
          </div>
        </div>

        {/* KPI 5: Konsumsi Tahun Ini (YTD — Real PostgreSQL) */}
        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-xs font-bold text-slate-500 dark:text-slate-400 truncate">
              {isEn ? "Yearly Consumption (YTD)" : "Konsumsi Tahun Ini"}
            </span>
            <span className={`w-2 h-2 rounded-full shrink-0 ${hasYearRawDb ? "bg-emerald-500" : "bg-rose-500"}`} />
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
              <svg className="w-4.5 h-4.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <rect x="3" y="4" width="18" height="17" rx="2" />
                <path strokeLinecap="round" d="M8 2v4M16 2v4M3 10h18" />
              </svg>
            </span>
            <div className="min-w-0">
              <div className="text-xl font-extrabold font-mono text-slate-900 dark:text-white leading-tight">
                {yearlyTotalM3 !== null ? (
                  <>
                    {formatIdNum(yearlyTotalM3, 2)} <span className="text-xs font-bold">m³</span>
                  </>
                ) : (
                  <span className="text-slate-400">—</span>
                )}
              </div>
              <div className="mt-0.5 text-[11px] font-mono font-bold text-indigo-600 dark:text-indigo-400 leading-tight">
                {yearlyTotalM3 !== null ? `${formatIdInt(yearlyTotalM3 * 1000)} L` : "—"}
              </div>
            </div>
          </div>
          <div className="mt-2 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
            {hasYearRawDb
              ? isEn
                ? `Cumulative YTD ${currentYearStr} (DB)`
                : `Akumulasi YTD ${currentYearStr} (DB)`
              : isEn
                ? "No data recorded yet"
                : "Belum ada data"}
          </div>
        </div>
      </section>

      {/* ═══════════ ROW 2: FULL WATER DISTRIBUTION FLOW DIAGRAM ═══════════ */}
      <section className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-7 h-7 rounded-lg bg-sky-500/10 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h10" />
              </svg>
            </span>
            <h2 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-slate-100 truncate">
              {isEn ? "Water Distribution Flow Diagram" : "Flow Diagram Distribusi Air"}
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <WaterLiveBadge online={rawApiOnline} compact />
            <ZoomExpandButton
              onClick={() => {
                setDiagramZoom(100);
                setZoomView("diagram");
              }}
            />
          </div>
        </div>

        <div className="p-3 sm:p-4">{renderFlowDiagramGrid(100)}</div>
      </section>

      {/* ═══════════ ROW 3: DISTRIBUTION CONSUMPTION TODAY (MANUAL INPUT) + DAILY MONTHLY TREND ═══════════ */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* LEFT (5 cols): Distribution Consumption (Today) — Manual User Input from /air/laporan */}
        <div className="xl:col-span-5 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <h3 className="text-xs sm:text-sm font-extrabold uppercase tracking-wide text-slate-900 dark:text-slate-100 truncate">
                {isEn ? "Distribution Consumption (Today)" : "Konsumsi Distribusi (Hari Ini)"}
              </h3>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <ManualDataBadge compact />
              <ReportEditIconLink
                to={`/air/laporan?date=${todayIso}`}
                label={isEn ? "Input Report" : "Input Laporan"}
                title={isEn ? "Enter daily distribution values in Water Report" : "Isi nilai konsumsi harian di halaman Laporan"}
              />
            </div>
          </div>

          <div className="p-3.5 flex-1 flex flex-col">
            <div className="overflow-x-auto scrollbar-thin flex-1">
              <table className="w-full min-w-[440px] text-xs border-collapse">
                <thead>
                  <tr className="border-b border-slate-200/80 dark:border-slate-800 text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
                    <th className="py-2 px-1.5 text-center w-8">No</th>
                    <th className="py-2 px-2 text-left">{isEn ? "Distribution Line" : "Jalur Distribusi"}</th>
                    <th className="py-2 px-1.5 text-right">Flow (L/min)</th>
                    <th className="py-2 px-1.5 text-right">Flow (m³/h)</th>
                    <th className="py-2 px-1.5 text-right">{isEn ? "Usage (m³)" : "Konsumsi (m³)"}</th>
                    <th className="py-2 px-1.5 text-right">% Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  <tr className="bg-slate-100/80 dark:bg-slate-800/70">
                    <td colSpan={6} className="py-1.5 px-2 text-[10px] font-extrabold uppercase tracking-wider text-sky-700 dark:text-sky-400">
                      Factory 2 — {isEn ? "Main Manifold (8 Lines incl. RW-1.3)" : "Jalur Utama (8 Jalur incl. RW-1.3)"}
                    </td>
                  </tr>
                  {factory2TableEntries.map((def) => {
                    const row = todayEntryMap.get(def.lineKey);
                    const dispUsageM3 = row?.consumptionM3 ?? null;
                    const dispPct =
                      dispUsageM3 !== null && distTableTotals.usageM3 !== null && distTableTotals.usageM3 > 0
                        ? (dispUsageM3 / distTableTotals.usageM3) * 100
                        : null;
                    return (
                      <tr key={def.lineKey} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                        <td className="py-1.5 px-1.5 text-center font-mono text-slate-500 dark:text-slate-400">
                          {def.no}
                        </td>
                        <td className="py-1.5 px-2 font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1.5">
                            <span className="w-2 h-2 rounded-xs shrink-0" style={{ backgroundColor: def.color }} />
                            <span>{def.label}</span>
                          </span>
                        </td>
                        <td className="py-1.5 px-1.5 text-right font-mono font-semibold text-slate-600 dark:text-slate-300">
                          {row && row.flowLpm !== null ? formatIdNum(row.flowLpm, 1) : "-"}
                        </td>
                        <td className="py-1.5 px-1.5 text-right font-mono font-semibold text-slate-600 dark:text-slate-300">
                          {row && row.flowM3h !== null ? formatIdNum(row.flowM3h, 2) : "-"}
                        </td>
                        <td className="py-1.5 px-1.5 text-right font-mono font-extrabold text-slate-900 dark:text-white">
                          {dispUsageM3 !== null ? formatIdNum(dispUsageM3, 1) : "-"}
                        </td>
                        <td className="py-1.5 px-1.5 text-right font-mono font-bold text-sky-600 dark:text-sky-400">
                          {dispPct !== null ? `${formatIdNum(dispPct, 1)}%` : "-"}
                        </td>
                      </tr>
                    );
                  })}

                  <tr className="bg-emerald-50/80 dark:bg-emerald-950/35">
                    <td colSpan={6} className="py-1.5 px-2 text-[10px] font-extrabold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                      Factory 1 — {isEn ? "After Flowmeter (7 Lines incl. RW-2)" : "Setelah Flowmeter (7 Jalur incl. RW-2)"}
                    </td>
                  </tr>
                  {factory1TableEntries.map((def) => {
                    const isLiveWfiu3 = def.lineKey === "f1_wfiu3";
                    const row = todayEntryMap.get(def.lineKey);
                    const dispFlowLpm = isLiveWfiu3 ? (f1FlowLpm ?? row?.flowLpm ?? null) : (row?.flowLpm ?? null);
                    const dispFlowM3h = isLiveWfiu3 ? (f1FlowM3h ?? row?.flowM3h ?? null) : (row?.flowM3h ?? null);
                    const dispUsageM3 = isLiveWfiu3
                      ? (factory1TodayM3 ?? row?.consumptionM3 ?? null)
                      : (row?.consumptionM3 ?? null);
                    const dispPct =
                      dispUsageM3 !== null && distTableTotals.usageM3 !== null && distTableTotals.usageM3 > 0
                        ? (dispUsageM3 / distTableTotals.usageM3) * 100
                        : null;
                    return (
                      <tr key={def.lineKey} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                        <td className="py-1.5 px-1.5 text-center font-mono text-slate-500 dark:text-slate-400">
                          {def.no}
                        </td>
                        <td className="py-1.5 px-2 font-bold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1.5">
                            <span className="w-2 h-2 rounded-xs shrink-0" style={{ backgroundColor: def.color }} />
                            <span>{def.label}</span>
                            {isLiveWfiu3 && (
                              <span
                                title="LIVE dari endpoint RWU3_Flow_Rate"
                                className="px-1.5 py-0.5 rounded bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 text-[9px] font-extrabold uppercase"
                              >
                                LIVE RWU3
                              </span>
                            )}
                          </span>
                        </td>
                        <td className="py-1.5 px-1.5 text-right font-mono font-semibold text-slate-600 dark:text-slate-300">
                          {dispFlowLpm !== null ? formatIdNum(dispFlowLpm, 1) : "-"}
                        </td>
                        <td className="py-1.5 px-1.5 text-right font-mono font-semibold text-slate-600 dark:text-slate-300">
                          {dispFlowM3h !== null ? formatIdNum(dispFlowM3h, 2) : "-"}
                        </td>
                        <td className="py-1.5 px-1.5 text-right font-mono font-extrabold text-slate-900 dark:text-white">
                          {dispUsageM3 !== null ? formatIdNum(dispUsageM3, isLiveWfiu3 ? 2 : 1) : "-"}
                        </td>
                        <td className="py-1.5 px-1.5 text-right font-mono font-bold text-sky-600 dark:text-sky-400">
                          {dispPct !== null ? `${formatIdNum(dispPct, 1)}%` : "-"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="bg-sky-600 dark:bg-sky-900/75 text-white font-extrabold">
                    <td colSpan={2} className="py-2 px-2 rounded-bl-lg">
                      {isEn ? "Total Distribution" : "Total Distribusi"}
                    </td>
                    <td className="py-2 px-1.5 text-right font-mono">
                      {distTableTotals.flowLpm !== null ? formatIdNum(distTableTotals.flowLpm, 1) : "-"}
                    </td>
                    <td className="py-2 px-1.5 text-right font-mono">
                      {distTableTotals.flowM3h !== null ? formatIdNum(distTableTotals.flowM3h, 2) : "-"}
                    </td>
                    <td className="py-2 px-1.5 text-right font-mono">
                      {distTableTotals.usageM3 !== null ? formatIdNum(distTableTotals.usageM3, 2) : "-"}
                    </td>
                    <td className="py-2 px-1.5 text-right font-mono rounded-br-lg">
                      {distTableTotals.usageM3 !== null && distTableTotals.usageM3 > 0 ? "100,0%" : "-"}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        </div>

        {/* RIGHT (7 cols): Real Daily Distribution Flow Trend — Range Per Month (PostgreSQL raw_water ONLY) */}
        <div className="xl:col-span-7 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <h3 className="text-xs sm:text-sm font-extrabold uppercase tracking-wide text-slate-900 dark:text-slate-100 truncate">
                {isEn ? "Distribution Flow Trend (Daily / Month)" : "Trend Distribusi Air (Per Hari / Bulan)"}
              </h3>
              <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border border-sky-200/80 dark:border-sky-800/60 whitespace-nowrap">
                {isEn ? "Daily • 1 Month Range" : "Per Hari • Range 1 Bulan"}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <div className="inline-flex rounded-lg border border-slate-200/80 dark:border-slate-700 bg-slate-100/90 dark:bg-slate-800/80 p-0.5 text-[10.5px] font-bold">
                <button
                  type="button"
                  onClick={() => setTrendMode("summary")}
                  className={`px-2 py-0.5 rounded-md cursor-pointer transition ${
                    trendMode === "summary"
                      ? "bg-sky-600 text-white shadow-xs"
                      : "text-slate-600 dark:text-slate-300 hover:bg-white/70 dark:hover:bg-slate-700"
                  }`}
                >
                  Total & Factory
                </button>
                <button
                  type="button"
                  onClick={() => setTrendMode("byLine")}
                  className={`px-2 py-0.5 rounded-md cursor-pointer transition ${
                    trendMode === "byLine"
                      ? "bg-sky-600 text-white shadow-xs"
                      : "text-slate-600 dark:text-slate-300 hover:bg-white/70 dark:hover:bg-slate-700"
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
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-0.5 text-[11px] font-mono font-bold text-slate-900 dark:text-white focus:border-sky-500 focus:outline-none"
              />
              {trendMode === "byLine" ? (
                perLineDailyTrendData ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30 text-[10px] font-extrabold uppercase whitespace-nowrap">
                    LIVE + Manual
                  </span>
                ) : (
                  <ManualDataBadge compact />
                )
              ) : (
                <WaterLiveBadge online={hasMonthlyDailyDb} compact />
              )}
              {(trendMode === "byLine" ? perLineDailyTrendData : dailyTrendData) && (
                <ZoomExpandButton onClick={() => setZoomView("trend")} />
              )}
            </div>
          </div>

          <div className="p-4 flex-1 flex flex-col justify-between gap-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 px-3 py-2">
                <div className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
                  {isEn ? `Total (${selectedMonth})` : `Total Bulan (${selectedMonth})`}
                </div>
                <div className="mt-0.5 font-mono text-sm font-extrabold text-slate-900 dark:text-white">
                  {selectedMonthTotalM3 !== null ? `${formatIdNum(selectedMonthTotalM3, 2)} m³` : "—"}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 px-3 py-2">
                <div className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
                  {isEn ? "Daily Average" : "Rata-Rata Harian"}
                </div>
                <div className="mt-0.5 font-mono text-sm font-extrabold text-sky-600 dark:text-sky-400">
                  {dailyAvgM3 !== null ? `${formatIdNum(dailyAvgM3, 2)} m³/hari` : "—"}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 px-3 py-2">
                <div className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
                  {isEn ? "Days Recorded" : "Hari Terekam (DB)"}
                </div>
                <div className="mt-0.5 text-xs font-extrabold text-emerald-600 dark:text-emerald-400">
                  {activeDaysInMonth > 0
                    ? `${activeDaysInMonth} / ${rawOverview?.monthlyDaily?.daysInMonth ?? 30} ${isEn ? "Days" : "Hari"}`
                    : isEn
                      ? "No Data"
                      : "Tidak Ada Data"}
                </div>
              </div>
            </div>

            <div className="flex-1 min-h-[340px] w-full flex flex-col justify-center">
              {trendMode === "byLine" ? (
                perLineDailyTrendData ? (
                  <div className="h-[340px] w-full">
                    <Line data={perLineDailyTrendData} options={dailyTrendOptions} />
                  </div>
                ) : (
                  <WaterNoApiEmptyState
                    title={isEn ? `No Per-Line Data (${selectedMonth})` : `Belum Ada Data Per Jalur (${selectedMonth})`}
                    description={
                      isEn
                        ? "Enter daily sub-line readings in Water Report (/air/laporan) to plot per-line trends alongside LIVE WFIU3."
                        : "Isi catatan konsumsi harian di halaman Laporan Air (/air/laporan) untuk menampilkan tren per jalur bersama WFIU3 LIVE."
                    }
                  />
                )
              ) : dailyTrendData ? (
                <div className="h-[340px] w-full">
                  <Line data={dailyTrendData} options={dailyTrendOptions} />
                </div>
              ) : (
                <WaterNoApiEmptyState
                  title={isEn ? `No Data for ${selectedMonth}` : `Tidak Ada Data untuk Bulan ${selectedMonth}`}
                  description={
                    rawApiOnline
                      ? isEn
                        ? "No daily raw water telemetry has been logged in PostgreSQL for the selected month."
                        : "Belum ada rekaman data harian air baku di PostgreSQL untuk bulan yang dipilih."
                      : isEn
                        ? "Raw Water API is disconnected — no daily distribution data available."
                        : "API Raw Water tidak tersambung — tidak ada data distribusi harian."
                  }
                />
              )}
            </div>
          </div>
        </div>
      </section>

      {/* ═══════════ ROW 4: TOTAL CONSUMPTION (FILTERABLE: YTD DEFAULT OR MONTHLY) ═══════════ */}
      <section className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <h3 className="text-xs sm:text-sm font-extrabold uppercase tracking-wide text-slate-900 dark:text-slate-100 truncate">
              {breakdownScope === "ytd"
                ? isEn
                  ? `Total Consumption (YTD ${selectedYear})`
                  : `Total Konsumsi (YTD ${selectedYear})`
                : isEn
                  ? `Total Consumption (${selectedMonthLabelFull})`
                  : `Total Konsumsi (${selectedMonthLabelFull})`}
            </h3>
            <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border border-sky-200/80 dark:border-sky-800/60 whitespace-nowrap">
              {breakdownScope === "ytd"
                ? isEn
                  ? "Monthly • Yearly Range (YTD)"
                  : "Per Bulan • Range 1 Tahun (YTD)"
                : isEn
                  ? `Daily • ${selectedMonthLabelShort}`
                  : `Per Hari • ${selectedMonthLabelShort}`}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {/* Period Filter: YTD (default) vs Bulanan */}
            <div className="inline-flex rounded-lg border border-slate-200/80 dark:border-slate-700 bg-slate-100/90 dark:bg-slate-800/80 p-0.5 text-[10.5px] font-bold">
              <button
                type="button"
                onClick={() => setBreakdownScope("ytd")}
                className={`px-2.5 py-0.5 rounded-md cursor-pointer transition ${
                  breakdownScope === "ytd"
                    ? "bg-indigo-600 text-white shadow-xs"
                    : "text-slate-600 dark:text-slate-300 hover:bg-white/70 dark:hover:bg-slate-700"
                }`}
                title={isEn ? "Show full-year YTD consumption (default)" : "Tampilkan akumulasi 1 tahun penuh YTD (default)"}
              >
                YTD
              </button>
              <button
                type="button"
                onClick={() => setBreakdownScope("month")}
                className={`px-2.5 py-0.5 rounded-md cursor-pointer transition ${
                  breakdownScope === "month"
                    ? "bg-indigo-600 text-white shadow-xs"
                    : "text-slate-600 dark:text-slate-300 hover:bg-white/70 dark:hover:bg-slate-700"
                }`}
                title={isEn ? "Filter consumption by a specific month" : "Filter konsumsi per bulan dan pilih bulan secara bebas"}
              >
                {isEn ? "Monthly" : "Bulanan"}
              </button>
            </div>

            {/* Dynamic Period Picker: Month + Year when Monthly, Year only when YTD */}
            {breakdownScope === "month" && (
              <select
                aria-label={isEn ? "Select Month" : "Pilih Bulan"}
                value={selectedMonthNumStr}
                onChange={(e) => {
                  const mm = e.target.value;
                  if (/^(0[1-9]|1[0-2])$/.test(mm)) {
                    setSelectedMonth(`${selectedYear}-${mm}`);
                  }
                }}
                className="rounded-lg border border-indigo-300/90 dark:border-indigo-700 bg-white dark:bg-slate-800 px-2.5 py-1 text-[11px] font-bold text-slate-900 dark:text-white focus:border-indigo-500 focus:outline-none cursor-pointer"
              >
                {(isEn ? MONTH_FULL_EN : MONTH_FULL_ID).map((label, idx) => {
                  const mm = String(idx + 1).padStart(2, "0");
                  return (
                    <option key={mm} value={mm}>
                      {label}
                    </option>
                  );
                })}
              </select>
            )}
            <select
              aria-label={isEn ? "Select Year" : "Pilih Tahun"}
              value={selectedYear}
              onChange={(e) => {
                const yr = e.target.value;
                setSelectedYear(yr);
                setSelectedMonth(`${yr}-${selectedMonthNumStr}`);
              }}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1 text-[11px] font-mono font-extrabold text-slate-900 dark:text-white focus:border-sky-500 focus:outline-none cursor-pointer"
            >
              {yearOptions.map((yr) => (
                <option key={yr} value={yr}>
                  {breakdownScope === "ytd" ? `YTD ${yr}` : yr}
                </option>
              ))}
            </select>

            {/* Chart Mode Toggle: Bar vs Line Donut */}
            <div className="inline-flex rounded-lg border border-slate-200/80 dark:border-slate-700 bg-slate-100/90 dark:bg-slate-800/80 p-0.5 text-[10.5px] font-bold">
              <button
                type="button"
                onClick={() => setYtdChartMode("monthlyBar")}
                className={`px-2.5 py-0.5 rounded-md cursor-pointer transition ${
                  ytdChartMode === "monthlyBar"
                    ? "bg-sky-600 text-white shadow-xs"
                    : "text-slate-600 dark:text-slate-300 hover:bg-white/70 dark:hover:bg-slate-700"
                }`}
              >
                {breakdownScope === "ytd"
                  ? isEn
                    ? "Monthly Bar (Jan–Dec)"
                    : "Bar Bulanan (Jan–Des)"
                  : isEn
                    ? `Daily Bar (01–${daysInSelectedMonth})`
                    : `Bar Harian (01–${daysInSelectedMonth})`}
              </button>
              <button
                type="button"
                onClick={() => setYtdChartMode("donut")}
                className={`px-2.5 py-0.5 rounded-md cursor-pointer transition ${
                  ytdChartMode === "donut"
                    ? "bg-sky-600 text-white shadow-xs"
                    : "text-slate-600 dark:text-slate-300 hover:bg-white/70 dark:hover:bg-slate-700"
                }`}
              >
                {isEn ? "Line Donut" : "Donut Jalur"}
              </button>
            </div>

            <WaterLiveBadge online={breakdownScope === "ytd" ? hasYtdMonthlyDb : hasMonthlyDailyDb} compact />
            {(ytdChartMode === "donut"
              ? ytdDonutData
              : breakdownScope === "ytd"
                ? ytdMonthlyBarData
                : monthlyDailyBarData) && <ZoomExpandButton onClick={() => setZoomView("ytd")} />}
          </div>
        </div>

        <div className="p-4 space-y-4">
          {/* 4 Summary KPI Cards — ALL follow the active filter (YTD vs Selected Month) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-xl border border-indigo-200/80 dark:border-indigo-800/60 bg-indigo-50/60 dark:bg-indigo-950/30 px-3.5 py-2.5">
              <div className="text-[11px] font-bold text-indigo-700 dark:text-indigo-400">
                {breakdownScope === "ytd"
                  ? `Total YTD (${selectedYear})`
                  : isEn
                    ? `Total Month (${selectedMonthLabelShort})`
                    : `Total Bulan (${selectedMonthLabelShort})`}
              </div>
              <div className="mt-0.5 text-base sm:text-lg font-extrabold font-mono text-indigo-900 dark:text-indigo-200">
                {breakdownScope === "ytd"
                  ? hasYtdMonthlyDb
                    ? `${formatIdNum(rawOverview!.ytdMonthly.totalYtdM3, 2)} m³`
                    : "—"
                  : selectedMonthTotalM3 !== null
                    ? `${formatIdNum(selectedMonthTotalM3, 2)} m³`
                    : "—"}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 px-3.5 py-2.5">
              <div className="flex items-center justify-between gap-1 text-[11px] font-bold text-slate-500 dark:text-slate-400">
                <span className="truncate">
                  {breakdownScope === "ytd"
                    ? isEn
                      ? `Monthly Avg (${selectedYear})`
                      : `Rata-Rata / Bulan (${selectedYear})`
                    : isEn
                      ? `Daily Avg (${selectedMonthLabelShort})`
                      : `Rata-Rata / Hari (${selectedMonthLabelShort})`}
                </span>
                {breakdownScope === "ytd" && activeMonthsInYear > 0 && (
                  <span className="text-[10px] font-mono text-slate-400 dark:text-slate-500 shrink-0">
                    {activeMonthsInYear}/12 {isEn ? "mo" : "bln"}
                  </span>
                )}
                {breakdownScope === "month" && activeDaysInMonth > 0 && (
                  <span className="text-[10px] font-mono text-slate-400 dark:text-slate-500 shrink-0">
                    {activeDaysInMonth}/{daysInSelectedMonth} {isEn ? "d" : "hr"}
                  </span>
                )}
              </div>
              <div className="mt-0.5 text-base sm:text-lg font-extrabold font-mono text-slate-900 dark:text-white">
                {breakdownScope === "ytd"
                  ? ytdMonthlyAvgM3 !== null
                    ? `${formatIdNum(ytdMonthlyAvgM3, 2)} m³/${isEn ? "mo" : "bln"}`
                    : "—"
                  : dailyAvgM3 !== null
                    ? `${formatIdNum(dailyAvgM3, 2)} m³/${isEn ? "day" : "hari"}`
                    : "—"}
              </div>
            </div>

            <div className="rounded-xl border border-sky-200/80 dark:border-sky-800/60 bg-sky-50/60 dark:bg-sky-950/30 px-3.5 py-2.5">
              <div className="text-[11px] font-bold text-sky-700 dark:text-sky-400">
                {breakdownScope === "ytd"
                  ? "Factory 2 YTD (DW3_RW_F2)"
                  : `Factory 2 — ${selectedMonthLabelShort} (DW3_RW_F2)`}
              </div>
              <div className="mt-0.5 text-base sm:text-lg font-extrabold font-mono text-slate-900 dark:text-sky-200">
                {breakdownScope === "ytd"
                  ? hasYtdMonthlyDb
                    ? `${formatIdNum(rawOverview!.ytdMonthly.factory2YtdM3, 2)} m³`
                    : "—"
                  : selectedMonthF2M3 !== null
                    ? `${formatIdNum(selectedMonthF2M3, 2)} m³`
                    : "—"}
              </div>
            </div>

            <div className="rounded-xl border border-emerald-200/80 dark:border-emerald-800/60 bg-emerald-50/60 dark:bg-emerald-950/30 px-3.5 py-2.5">
              <div className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
                {breakdownScope === "ytd"
                  ? "WFIU3 / Fact-1 YTD (RWU3)"
                  : `WFIU3 / Fact-1 — ${selectedMonthLabelShort} (RWU3)`}
              </div>
              <div className="mt-0.5 text-base sm:text-lg font-extrabold font-mono text-emerald-800 dark:text-emerald-200">
                {breakdownScope === "ytd"
                  ? hasYtdMonthlyDb
                    ? `${formatIdNum(rawOverview!.ytdMonthly.factory1YtdM3, 2)} m³`
                    : "—"
                  : wfiu3SelectedMonthM3 !== null
                    ? `${formatIdNum(wfiu3SelectedMonthM3, 2)} m³`
                    : "—"}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-center">
            <div className="lg:col-span-6">
              {ytdChartMode === "donut" ? (
                ytdDonutData ? (
                  <div className="h-[290px] w-full">
                    <Doughnut data={ytdDonutData} options={ytdDonutOptions} />
                  </div>
                ) : (
                  <WaterNoApiEmptyState
                    title={
                      isEn
                        ? `No Per-Line Data (${breakdownScope === "ytd" ? `YTD ${selectedYear}` : selectedMonthLabelFull})`
                        : `Belum Ada Data Jalur (${breakdownScope === "ytd" ? `YTD ${selectedYear}` : selectedMonthLabelFull})`
                    }
                    description={
                      isEn
                        ? "Enter manual consumption readings in Water Report (/air/laporan) to visualize the line share donut."
                        : "Isi input konsumsi harian di Laporan Air (/air/laporan) untuk menampilkan proporsi donut per jalur."
                    }
                  />
                )
              ) : breakdownScope === "ytd" ? (
                ytdMonthlyBarData ? (
                  <div className="h-[290px] w-full">
                    <Bar data={ytdMonthlyBarData} options={ytdMonthlyBarOptions} />
                  </div>
                ) : (
                  <WaterNoApiEmptyState
                    title={isEn ? `No YTD Data (${selectedYear})` : `Tidak Ada Data YTD (${selectedYear})`}
                    description={
                      isEn
                        ? "No monthly raw water totals recorded in PostgreSQL for this year."
                        : "Belum ada total bulanan air baku yang terekam di PostgreSQL untuk tahun ini."
                    }
                  />
                )
              ) : monthlyDailyBarData ? (
                <div className="h-[290px] w-full">
                  <Bar data={monthlyDailyBarData} options={monthlyDailyBarOptions} />
                </div>
              ) : (
                <WaterNoApiEmptyState
                  title={isEn ? `No Data for ${selectedMonthLabelFull}` : `Tidak Ada Data (${selectedMonthLabelFull})`}
                  description={
                    isEn
                      ? "No daily raw water totals recorded in PostgreSQL for the selected month."
                      : "Belum ada total harian air baku yang terekam di PostgreSQL untuk bulan yang dipilih."
                  }
                />
              )}
            </div>

            {/* 15-Line Breakdown Lists (LIVE WFIU3 + Manual Report Accumulation for YTD or Selected Month) */}
            <div className="lg:col-span-6 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
                <span>
                  {breakdownScope === "ytd"
                    ? isEn
                      ? `Per-Line Accumulation: YTD ${selectedYear} (Jan–Dec)`
                      : `Akumulasi Per Jalur: YTD ${selectedYear} (Jan–Des)`
                    : isEn
                      ? `Per-Line Accumulation: ${selectedMonthLabelFull}`
                      : `Akumulasi Per Jalur: ${selectedMonthLabelFull}`}
                </span>
                <span className="text-[10px] font-semibold text-slate-400 dark:text-slate-500">
                  {isEn ? "WFIU3 = LIVE API • Other lines = Manual Report" : "WFIU3 = LIVE API • Jalur lain = Input Manual"}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 p-3">
                  <div className="flex items-center justify-between gap-2 pb-1.5 mb-2 border-b border-slate-200/80 dark:border-slate-800">
                    <span className="text-[10.5px] font-extrabold uppercase tracking-wider text-sky-700 dark:text-sky-400">
                      Factory 2 (8 {isEn ? "Lines" : "Jalur"})
                    </span>
                    {breakdownCounts.f2Manual > 0 ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[9.5px] font-extrabold uppercase whitespace-nowrap">
                        {breakdownCounts.f2Manual}/8 Manual
                      </span>
                    ) : (
                      <StaticApiBadge compact label={isEn ? "No Input" : "Belum Input"} />
                    )}
                  </div>
                  <div className="space-y-1.5 text-[11px]">
                    {factory2TableEntries.map((item) => {
                      const rec = breakdownByLineMap.get(item.lineKey);
                      const hasVal = rec && rec.totalM3 !== null;
                      return (
                        <div key={item.lineKey} className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="w-2.5 h-2.5 rounded-xs shrink-0" style={{ backgroundColor: item.color }} />
                            <span className="font-bold text-slate-800 dark:text-slate-200 truncate">{item.label}</span>
                            {hasVal && (
                              <span
                                title={isEn ? "Accumulated from manual Water Report" : "Akumulasi dari input manual Laporan Air"}
                                className="px-1 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[8px] font-extrabold uppercase shrink-0"
                              >
                                Manual
                              </span>
                            )}
                          </div>
                          <span
                            className={`font-mono font-bold whitespace-nowrap ${
                              hasVal ? "text-slate-900 dark:text-slate-100" : "text-slate-400"
                            }`}
                          >
                            {hasVal ? `${formatIdNum(rec.totalM3!, 1)} m³` : "—"}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="rounded-xl border border-emerald-200/80 dark:border-emerald-900/60 bg-emerald-50/40 dark:bg-emerald-950/20 p-3">
                  <div className="flex items-center justify-between gap-2 pb-1.5 mb-2 border-b border-emerald-200/70 dark:border-emerald-900/60">
                    <span className="text-[10.5px] font-extrabold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                      Factory 1 (7 {isEn ? "Lines" : "Jalur"})
                    </span>
                    {breakdownCounts.f1Live > 0 || breakdownCounts.f1Manual > 0 ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[9.5px] font-extrabold uppercase whitespace-nowrap">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                        {breakdownCounts.f1Live > 0 && breakdownCounts.f1Manual > 0
                          ? `1 LIVE + ${breakdownCounts.f1Manual} Manual`
                          : breakdownCounts.f1Live > 0
                            ? "1/7 LIVE"
                            : `${breakdownCounts.f1Manual}/7 Manual`}
                      </span>
                    ) : (
                      <StaticApiBadge compact label={isEn ? "No Input" : "Belum Input"} />
                    )}
                  </div>
                  <div className="space-y-1.5 text-[11px]">
                    {factory1TableEntries.map((item) => {
                      const rec = breakdownByLineMap.get(item.lineKey);
                      const hasVal = rec && rec.totalM3 !== null;
                      const isLiveVal = rec?.source === "live";
                      return (
                        <div key={item.lineKey} className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="w-2.5 h-2.5 rounded-xs shrink-0" style={{ backgroundColor: item.color }} />
                            <span className="font-bold text-slate-800 dark:text-slate-200 truncate">{item.label}</span>
                            {item.lineKey === "f1_wfiu3" ? (
                              <span className="px-1 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[8.5px] font-extrabold uppercase shrink-0">
                                LIVE
                              </span>
                            ) : (
                              hasVal && (
                                <span
                                  title={isEn ? "Accumulated from manual Water Report" : "Akumulasi dari input manual Laporan Air"}
                                  className="px-1 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[8px] font-extrabold uppercase shrink-0"
                                >
                                  Manual
                                </span>
                              )
                            )}
                          </div>
                          <span
                            className={`font-mono font-bold whitespace-nowrap ${
                              hasVal
                                ? isLiveVal
                                  ? "text-emerald-700 dark:text-emerald-300"
                                  : "text-slate-900 dark:text-slate-100"
                                : "text-slate-400"
                            }`}
                          >
                            {hasVal ? `${formatIdNum(rec.totalM3!, isLiveVal ? 2 : 1)} m³` : "—"}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ═══════════ FULL-SCREEN ZOOM MODAL ═══════════ */}
      <WaterZoomModal
        open={zoomView !== null}
        onClose={() => setZoomView(null)}
        badge={
          zoomView === "diagram"
            ? rawApiOnline
              ? "live"
              : "static"
            : zoomView === "trend"
              ? hasMonthlyDailyDb || Boolean(perLineDailyTrendData)
                ? "live"
                : "static"
              : ytdChartMode === "donut"
                ? ytdDonutData
                  ? "live"
                  : "static"
                : breakdownScope === "ytd"
                  ? hasYtdMonthlyDb
                    ? "live"
                    : "static"
                  : hasMonthlyDailyDb
                    ? "live"
                    : "static"
        }
        title={
          zoomView === "diagram"
            ? isEn
              ? "Water Distribution Flow Diagram"
              : "Flow Diagram Distribusi Air"
            : zoomView === "trend"
              ? trendMode === "byLine"
                ? isEn
                  ? `Per-Line Daily Trend (${selectedMonthLabelFull})`
                  : `Trend Harian Per Jalur (${selectedMonthLabelFull})`
                : isEn
                  ? `Daily Distribution Flow Trend (${selectedMonthLabelFull})`
                  : `Trend Distribusi Air Per Hari (${selectedMonthLabelFull})`
              : ytdChartMode === "donut"
                ? isEn
                  ? `Line Consumption Share (${breakdownScope === "ytd" ? `YTD ${selectedYear}` : selectedMonthLabelFull})`
                  : `Proporsi Konsumsi Per Jalur (${breakdownScope === "ytd" ? `YTD ${selectedYear}` : selectedMonthLabelFull})`
                : breakdownScope === "ytd"
                  ? isEn
                    ? `Total Water Consumption (YTD ${selectedYear})`
                    : `Total Konsumsi Air (YTD ${selectedYear})`
                  : isEn
                    ? `Total Water Consumption (${selectedMonthLabelFull})`
                    : `Total Konsumsi Air (${selectedMonthLabelFull})`
        }
        subtitle={
          zoomView === "diagram"
            ? "DW-3 → Tank-1 & Tank-2 (Fact-2) → 8 Main Lines (+ RW-1.3) & Factory-1 Pipeline → Factory-1 Tank (Tank-3) → Flowmeter → 7 Sub-Lines (+ RW-2)"
            : zoomView === "trend"
              ? trendMode === "byLine"
                ? isEn
                  ? "LIVE WFIU3 (RWU3) + daily manual inputs from Water Report"
                  : "WFIU3 LIVE (RWU3) + input harian manual dari Laporan Air"
                : isEn
                  ? "Real daily raw water volumes from PostgreSQL"
                  : "Volume harian air baku real dari PostgreSQL"
              : ytdChartMode === "donut"
                ? isEn
                  ? `WFIU3 LIVE API + accumulated manual Water Report entries (${breakdownScope === "ytd" ? `YTD ${selectedYear}` : selectedMonthLabelFull})`
                  : `WFIU3 LIVE API + akumulasi input manual Laporan Air (${breakdownScope === "ytd" ? `YTD ${selectedYear}` : selectedMonthLabelFull})`
                : breakdownScope === "ytd"
                  ? isEn
                    ? `Real monthly raw water accumulation (Jan–Dec ${selectedYear})`
                    : `Akumulasi bulanan air baku real (Jan–Des ${selectedYear})`
                  : isEn
                    ? `Real daily raw water accumulation (${selectedMonthLabelFull})`
                    : `Akumulasi harian air baku real (${selectedMonthLabelFull})`
        }
        headerExtra={
          zoomView === "diagram" ? (
            <div className="inline-flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-100/90 dark:bg-slate-800 p-0.5 text-[11px] font-bold">
              {[75, 85, 100, 115, 125].map((z) => (
                <button
                  key={z}
                  type="button"
                  onClick={() => setDiagramZoom(z)}
                  className={`px-2 py-0.5 rounded-md transition cursor-pointer ${
                    diagramZoom === z
                      ? "bg-sky-600 text-white"
                      : "text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700"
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
        {zoomView === "trend" && trendMode === "summary" && dailyTrendData && (
          <div className="h-[62vh] min-h-[380px] w-full">
            <Line data={dailyTrendData} options={dailyTrendOptions} />
          </div>
        )}
        {zoomView === "trend" && trendMode === "byLine" && perLineDailyTrendData && (
          <div className="h-[62vh] min-h-[380px] w-full">
            <Line data={perLineDailyTrendData} options={dailyTrendOptions} />
          </div>
        )}
        {zoomView === "ytd" && ytdChartMode === "monthlyBar" && breakdownScope === "ytd" && ytdMonthlyBarData && (
          <div className="h-[62vh] min-h-[380px] w-full">
            <Bar data={ytdMonthlyBarData} options={ytdMonthlyBarOptions} />
          </div>
        )}
        {zoomView === "ytd" && ytdChartMode === "monthlyBar" && breakdownScope === "month" && monthlyDailyBarData && (
          <div className="h-[62vh] min-h-[380px] w-full">
            <Bar data={monthlyDailyBarData} options={monthlyDailyBarOptions} />
          </div>
        )}
        {zoomView === "ytd" && ytdChartMode === "donut" && ytdDonutData && (
          <div className="h-[62vh] min-h-[380px] w-full max-w-3xl mx-auto">
            <Doughnut data={ytdDonutData} options={ytdDonutOptions} />
          </div>
        )}
      </WaterZoomModal>
    </div>
  );
}
