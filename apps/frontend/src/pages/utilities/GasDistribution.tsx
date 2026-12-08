import { useCallback, useEffect, useMemo, useState } from "react";
import { Chart, Doughnut } from "react-chartjs-2";
import type { ChartData, ChartOptions } from "chart.js";
import "../../components/charts/chartjs";
import { getJson } from "../../services/api.client";
import { getSocket } from "../../services/socket.service";
import { useSystemStore } from "../../store/system.store";
import { useTranslation } from "../../i18n/useTranslation";
import {
  GasLiveBadge,
  GasNoApiEmptyState,
  GasSubNav,
  GasZoomExpandButton,
  GasZoomModal
} from "../../components/gas/GasShared";
import { formatIdNum, GAS_24H_LABELS, NM3_TO_MMBTU } from "../../data/gasOverviewData";

interface BoilerLivePayload {
  online: boolean;
  ts: number;
  gasCorrectionFactor?: number;
  pressureGas?: number | null;
  tempGas?: number | null;
  gasFlowRateNm3h?: number;
  boiler5VbTotal?: number | null;
  boiler4GasRateNm3h?: number;
  boiler4VbTotal?: number | null;
  data: {
    PressureGas_5?: number;
    TempGas_5?: number;
    statusBurner_5?: string;
    statusBurner?: string;
    burnerOn_5?: boolean;
    burnerOn?: boolean;
    burnerTrouble_5?: boolean;
    burnerTrouble?: boolean;
    Burner_Motor_B4?: boolean;
    Ignition_Gas_B4?: boolean;
  } | null;
}

interface BoilerTrendPoint {
  ts: number;
  boiler5VbRate: number;
  boiler4VbRate: number;
  totalBoilerVbRate: number;
  pressureGas: number | null;
  tempGas: number | null;
  gasCorrectionFactor: number;
}

function getWibHourFromTs(tsMs: number): number {
  const wib = new Date(tsMs + 7 * 60 * 60 * 1000);
  return wib.getUTCHours();
}

function formatWibTimestamp(tsMs: number): string {
  return new Date(tsMs).toLocaleString("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  });
}

export default function GasDistribution() {
  const theme = useSystemStore((state) => state.theme);
  const isDark = theme === "dark";
  const { language } = useTranslation();
  const isEn = language === "en";

  const [zoomView, setZoomView] = useState<"diagram" | "trend" | "donut" | null>(null);
  const [diagramZoom, setDiagramZoom] = useState<number>(100);

  // Analytics & 24h trend from backend PostgreSQL (STRICTLY real — ZERO dummy fallbacks)
  const [analyticsData, setAnalyticsData] = useState<any>(null);
  const [boiler24hPoints, setBoiler24hPoints] = useState<BoilerTrendPoint[]>([]);

  // Live PLC state for Boiler 4, Boiler 5, Pressure Gas & Temp Gas
  const [plcOnline, setPlcOnline] = useState<boolean>(false);
  const [lastUpdatedTs, setLastUpdatedTs] = useState<number | null>(null);
  const [liveBoiler5Flow, setLiveBoiler5Flow] = useState<number | null>(null);
  const [liveBoiler4Flow, setLiveBoiler4Flow] = useState<number | null>(null);
  const [liveBoiler5Running, setLiveBoiler5Running] = useState<boolean | null>(null);
  const [liveBoiler4Running, setLiveBoiler4Running] = useState<boolean | null>(null);
  const [liveBoiler5Trouble, setLiveBoiler5Trouble] = useState<boolean>(false);
  const [liveBoiler5VbTotal, setLiveBoiler5VbTotal] = useState<number | null>(null);
  const [liveBoiler4VbTotal, setLiveBoiler4VbTotal] = useState<number | null>(null);
  const [livePressureBar, setLivePressureBar] = useState<number | null>(null);
  const [liveTempC, setLiveTempC] = useState<number | null>(null);

  const fetchGasAnalytics = useCallback(() => {
    const yr = new Date().getFullYear();
    getJson<{ data: any }>(`/analytics/gas?year=${yr}`)
      .then((res) => {
        if (res?.data) setAnalyticsData(res.data);
      })
      .catch(() => {});
  }, []);

  const fetchBoilerTrend24h = useCallback(() => {
    getJson<{ points?: BoilerTrendPoint[] }>("/config/boiler/trend?range=24h")
      .then((res) => {
        if (Array.isArray(res?.points)) {
          setBoiler24hPoints(res.points);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    fetchGasAnalytics();
    fetchBoilerTrend24h();
    const iv = setInterval(fetchBoilerTrend24h, 60_000);
    return () => clearInterval(iv);
  }, [fetchGasAnalytics, fetchBoilerTrend24h]);

  useEffect(() => {
    const socket = getSocket();

    const handleBoiler5Live = (payload: BoilerLivePayload) => {
      if (!payload || !payload.online || !payload.data) {
        setPlcOnline(false);
        return;
      }

      const d = payload.data;
      setPlcOnline(true);
      setLastUpdatedTs(payload.ts || Date.now());

      const pGasRaw = payload.pressureGas ?? d.PressureGas_5;
      if (typeof pGasRaw === "number" && Number.isFinite(pGasRaw) && pGasRaw > 0) {
        setLivePressureBar(Number(pGasRaw.toFixed(2)));
      }

      const tGasRaw = payload.tempGas ?? d.TempGas_5;
      if (typeof tGasRaw === "number" && Number.isFinite(tGasRaw) && tGasRaw > -20) {
        setLiveTempC(Number(tGasRaw.toFixed(1)));
      }

      const b5Trouble = Boolean(d.burnerTrouble_5 ?? d.burnerTrouble);
      setLiveBoiler5Trouble(b5Trouble);

      const b5Active =
        !b5Trouble &&
        (Boolean(d.burnerOn_5 ?? d.burnerOn) ||
          String(d.statusBurner_5 ?? d.statusBurner ?? "")
            .toLowerCase()
            .includes("production"));
      const b4Active = Boolean(d.Ignition_Gas_B4) || Boolean(d.Burner_Motor_B4);

      const rate5 =
        typeof payload.gasFlowRateNm3h === "number" && Number.isFinite(payload.gasFlowRateNm3h)
          ? Math.max(0, Number(payload.gasFlowRateNm3h.toFixed(1)))
          : 0;
      const rate4 =
        typeof payload.boiler4GasRateNm3h === "number" && Number.isFinite(payload.boiler4GasRateNm3h)
          ? Math.max(0, Number(payload.boiler4GasRateNm3h.toFixed(1)))
          : 0;

      setLiveBoiler5Running(b5Active);
      setLiveBoiler4Running(b4Active);
      setLiveBoiler5Flow(b5Active ? rate5 : 0);
      setLiveBoiler4Flow(b4Active ? rate4 : 0);

      if (typeof payload.boiler5VbTotal === "number" && Number.isFinite(payload.boiler5VbTotal)) {
        setLiveBoiler5VbTotal(payload.boiler5VbTotal);
      }
      if (typeof payload.boiler4VbTotal === "number" && Number.isFinite(payload.boiler4VbTotal)) {
        setLiveBoiler4VbTotal(payload.boiler4VbTotal);
      }
    };

    const handleConnect = () => {
      socket.emit("boiler5:subscribe");
    };

    const handleDisconnect = () => {
      setPlcOnline(false);
    };

    socket.on("boiler5:live", handleBoiler5Live);
    socket.on("gas:update", fetchGasAnalytics);
    socket.on("connect", handleConnect);
    socket.on("disconnect", handleDisconnect);
    socket.emit("boiler5:subscribe");

    return () => {
      socket.off("boiler5:live", handleBoiler5Live);
      socket.off("gas:update", fetchGasAnalytics);
      socket.off("connect", handleConnect);
      socket.off("disconnect", handleDisconnect);
    };
  }, [fetchGasAnalytics]);

  // ── Strictly Real Live Telemetry (ZERO dummy fallbacks) ─────────────────────
  // Fact-1: Boiler 3 (No API), Boiler 4 (LIVE PLC), Genset CAT (No API)
  // Fact-2: Boiler 5 (LIVE PLC)
  const boiler4Flow: number | null = plcOnline ? liveBoiler4Flow : null;
  const boiler4Status: "RUN" | "STANDBY" | "NO API" =
    plcOnline && liveBoiler4Running !== null ? (liveBoiler4Running ? "RUN" : "STANDBY") : "NO API";

  const boiler5Flow: number | null = plcOnline ? liveBoiler5Flow : null;
  const boiler5Status: "RUN" | "STANDBY" | "TROUBLE" | "NO API" =
    plcOnline && liveBoiler5Trouble
      ? "TROUBLE"
      : plcOnline && liveBoiler5Running !== null
        ? liveBoiler5Running
          ? "RUN"
          : "STANDBY"
        : "NO API";

  const headerPressureBar: number | null = plcOnline ? livePressureBar : null;
  const tempGasC: number | null = plcOnline ? liveTempC : null;

  // ── 24-Hour Hourly Series (REAL PostgreSQL /config/boiler/trend ONLY) ───────
  const hourlySeries = useMemo(() => {
    const b4Buckets: number[][] = Array.from({ length: 24 }, () => []);
    const b5Buckets: number[][] = Array.from({ length: 24 }, () => []);
    let hasLiveB45History = false;

    for (const pt of boiler24hPoints) {
      const hr = getWibHourFromTs(pt.ts);
      if (hr >= 0 && hr <= 23) {
        if (Number.isFinite(pt.boiler4VbRate)) {
          b4Buckets[hr].push(pt.boiler4VbRate);
          hasLiveB45History = true;
        }
        if (Number.isFinite(pt.boiler5VbRate)) {
          b5Buckets[hr].push(pt.boiler5VbRate);
          hasLiveB45History = true;
        }
      }
    }

    const avgOrZero = (bucket: number[]) =>
      bucket.length > 0 ? Number((bucket.reduce((s, v) => s + v, 0) / bucket.length).toFixed(1)) : 0;

    const b4Hourly = GAS_24H_LABELS.map((_, hr) => avgOrZero(b4Buckets[hr]));
    const b5Hourly = GAS_24H_LABELS.map((_, hr) => avgOrZero(b5Buckets[hr]));

    const cumulativeHourly: number[] = [];
    let runningSum = 0;
    for (let hr = 0; hr < 24; hr++) {
      runningSum += b4Hourly[hr] + b5Hourly[hr];
      cumulativeHourly.push(Number(runningSum.toFixed(1)));
    }

    return {
      hasLiveB45History,
      b4Hourly,
      b5Hourly,
      cumulativeHourly
    };
  }, [boiler24hPoints]);

  // ── Real Per-Equipment Totals & Balance Metrics (NO dummy numbers) ──────────
  const boiler3TodayNm3: number | null = null;
  const gensetTodayNm3: number | null = null;
  const boiler4TodayNm3: number | null = hourlySeries.hasLiveB45History
    ? Number(hourlySeries.b4Hourly.reduce((a, b) => a + b, 0).toFixed(1))
    : null;
  const boiler5TodayNm3: number | null = hourlySeries.hasLiveB45History
    ? Number(hourlySeries.b5Hourly.reduce((a, b) => a + b, 0).toFixed(1))
    : null;

  const totalUseFlowNm3h: number | null =
    plcOnline && (boiler4Flow !== null || boiler5Flow !== null)
      ? Number(((boiler4Flow ?? 0) + (boiler5Flow ?? 0)).toFixed(1))
      : null;
  const sourceFlowMmbtuh: number | null =
    totalUseFlowNm3h !== null ? Number((totalUseFlowNm3h * NM3_TO_MMBTU).toFixed(2)) : null;

  const totalUseTodayNm3: number | null =
    boiler4TodayNm3 !== null || boiler5TodayNm3 !== null
      ? Number(((boiler4TodayNm3 ?? 0) + (boiler5TodayNm3 ?? 0)).toFixed(1))
      : null;

  const dbTodaySm3 = Number(analyticsData?.summary?.todaySm3 ?? 0);
  const sourceTodayNm3: number | null = dbTodaySm3 > 0 ? Number(dbTodaySm3.toFixed(1)) : totalUseTodayNm3;
  const sourceTodayMmbtu: number | null =
    sourceTodayNm3 !== null ? Number((sourceTodayNm3 * NM3_TO_MMBTU).toFixed(1)) : null;

  const dbMonthlySm3 = Number(analyticsData?.summary?.monthlySm3 ?? 0);
  const totalMonthNm3: number | null = dbMonthlySm3 > 0 ? Number(dbMonthlySm3.toFixed(1)) : null;

  const totalizerKumulatifNm3: number | null =
    plcOnline && (liveBoiler5VbTotal !== null || liveBoiler4VbTotal !== null)
      ? Number(((liveBoiler5VbTotal ?? 0) + (liveBoiler4VbTotal ?? 0)).toFixed(1))
      : null;

  // Gas balance only calculable when both source & usage exist (standalone PGN source meter API is not wired yet)
  const balanceDiffTodayNm3: number | null =
    dbTodaySm3 > 0 && totalUseTodayNm3 !== null ? Number((dbTodaySm3 - totalUseTodayNm3).toFixed(1)) : null;
  const gasBalancePct: number | null =
    dbTodaySm3 > 0 && totalUseTodayNm3 !== null
      ? Number(Math.min(100, Math.max(0, (totalUseTodayNm3 / dbTodaySm3) * 100)).toFixed(1))
      : null;
  const balanceDiffPct: number | null =
    gasBalancePct !== null ? Number(Math.max(0, 100 - gasBalancePct).toFixed(1)) : null;

  const fact1TodayNm3: number | null = boiler4TodayNm3;
  const fact2TodayNm3: number | null = boiler5TodayNm3;

  const sharePct = (val: number | null): number | null =>
    val !== null && totalUseTodayNm3 !== null && totalUseTodayNm3 > 0
      ? Number(((val / totalUseTodayNm3) * 100).toFixed(1))
      : null;

  const equipmentCards = useMemo(
    () => [
      {
        id: "boiler3",
        valveTag: "XV-201",
        name: "Boiler 3 (6 ton)",
        shortName: "Boiler 3",
        factory: "Fact-1" as const,
        kind: "boiler" as const,
        isLive: false,
        status: "NO API" as const,
        valveState: "NO API" as const,
        flowNm3h: null as number | null,
        todayNm3: boiler3TodayNm3,
        sharePct: null as number | null,
        inletBar: null as number | null,
        alarmText: "No API",
        alarmOk: null as boolean | null,
        color: "#0ea5e9"
      },
      {
        id: "boiler4",
        valveTag: "XV-202",
        name: "Boiler 4 (6 ton)",
        shortName: "Boiler 4",
        factory: "Fact-1" as const,
        kind: "boiler" as const,
        isLive: plcOnline,
        status: boiler4Status,
        valveState: plcOnline ? (boiler4Status === "RUN" ? ("OPEN" as const) : ("CLOSED" as const)) : ("NO API" as const),
        flowNm3h: boiler4Flow,
        todayNm3: boiler4TodayNm3,
        sharePct: sharePct(boiler4TodayNm3),
        inletBar: headerPressureBar,
        alarmText: plcOnline ? "Normal" : "No API",
        alarmOk: plcOnline ? true : null,
        color: "#38bdf8"
      },
      {
        id: "genset",
        valveTag: "XV-203",
        name: "Genset Caterpillar 1350 kVA",
        shortName: "Genset 1350 kVA",
        factory: "Fact-1" as const,
        kind: "genset" as const,
        isLive: false,
        status: "NO API" as const,
        valveState: "NO API" as const,
        flowNm3h: null as number | null,
        todayNm3: gensetTodayNm3,
        sharePct: null as number | null,
        inletBar: null as number | null,
        alarmText: "No API",
        alarmOk: null as boolean | null,
        color: "#10b981"
      },
      {
        id: "boiler5",
        valveTag: "XV-204",
        name: "Boiler 5 (18 ton)",
        shortName: "Boiler 5",
        factory: "Fact-2" as const,
        kind: "boiler" as const,
        isLive: plcOnline,
        status: boiler5Status,
        valveState: plcOnline ? (boiler5Status === "RUN" ? ("OPEN" as const) : ("CLOSED" as const)) : ("NO API" as const),
        flowNm3h: boiler5Flow,
        todayNm3: boiler5TodayNm3,
        sharePct: sharePct(boiler5TodayNm3),
        inletBar: headerPressureBar,
        alarmText: !plcOnline ? "No API" : boiler5Status === "TROUBLE" ? "Trouble" : "Normal",
        alarmOk: !plcOnline ? null : boiler5Status !== "TROUBLE",
        color: "#f59e0b"
      }
    ],
    [
      boiler4Status,
      boiler4Flow,
      boiler4TodayNm3,
      boiler5Status,
      boiler5Flow,
      boiler5TodayNm3,
      headerPressureBar,
      plcOnline,
      totalUseTodayNm3
    ]
  );

  // ── Instrument Communication Table (Honest Live Connectivity) ───────────────
  const instrumentRows = useMemo(
    () => [
      {
        name: "Flow Meter (PGN Source)",
        tag: "FT-100",
        status: isEn ? "Disconnected" : "Tidak Tersambung",
        online: false
      },
      {
        name: "Pressure Header",
        tag: "PT-101",
        status: plcOnline && livePressureBar !== null ? "Online" : isEn ? "Disconnected" : "Tidak Tersambung",
        online: plcOnline && livePressureBar !== null
      },
      {
        name: "Flow Boiler 3",
        tag: "FT-201",
        status: isEn ? "Disconnected" : "Tidak Tersambung",
        online: false
      },
      {
        name: "Flow Boiler 4",
        tag: "FT-202",
        status: plcOnline ? "Online" : isEn ? "Disconnected" : "Tidak Tersambung",
        online: plcOnline
      },
      {
        name: "Flow Genset CAT",
        tag: "FT-203",
        status: isEn ? "Disconnected" : "Tidak Tersambung",
        online: false
      },
      {
        name: "Flow Boiler 5",
        tag: "FT-204",
        status: plcOnline ? "Online" : isEn ? "Disconnected" : "Tidak Tersambung",
        online: plcOnline
      },
      {
        name: "Valve Control (B4/B5)",
        tag: "XV-202, XV-204",
        status: plcOnline ? "Online" : isEn ? "Disconnected" : "Tidak Tersambung",
        online: plcOnline
      }
    ],
    [plcOnline, livePressureBar, isEn]
  );

  // ── Mixed Chart: Stacked Bar (Connected PLC Units B4 + B5) + Cumulative Line ──
  const trendMixedData = useMemo<ChartData<"bar" | "line"> | null>(() => {
    if (!hourlySeries.hasLiveB45History) return null;
    return {
      labels: GAS_24H_LABELS,
      datasets: [
        {
          type: "bar" as const,
          label: "Boiler 4 (Live)",
          data: hourlySeries.b4Hourly,
          backgroundColor: "#38bdf8",
          borderRadius: 2,
          stack: "gasFlow",
          yAxisID: "y",
          order: 2
        },
        {
          type: "bar" as const,
          label: "Boiler 5 (Live)",
          data: hourlySeries.b5Hourly,
          backgroundColor: "#f59e0b",
          borderRadius: 2,
          stack: "gasFlow",
          yAxisID: "y",
          order: 2
        },
        {
          type: "line" as const,
          label: isEn ? "Cumulative (Nm³)" : "Kumulatif (Nm³)",
          data: hourlySeries.cumulativeHourly,
          borderColor: isDark ? "#facc15" : "#ca8a04",
          backgroundColor: isDark ? "#facc15" : "#ca8a04",
          borderWidth: 2.2,
          pointRadius: 2.2,
          pointHoverRadius: 4.5,
          tension: 0.25,
          fill: false,
          yAxisID: "y1",
          order: 1
        }
      ]
    };
  }, [hourlySeries, isDark, isEn]);

  const trendMixedOptions = useMemo<ChartOptions<"bar" | "line">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          position: "bottom",
          labels: {
            boxWidth: 9,
            boxHeight: 9,
            usePointStyle: true,
            pointStyle: "rectRounded",
            color: isDark ? "#cbd5e1" : "#334155",
            font: { size: 10, weight: "bold" }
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
            label: (ctx) => {
              const val = Number(ctx.parsed.y ?? 0);
              const unit = ctx.dataset.yAxisID === "y1" ? "Nm³" : "Nm³/h";
              return ` ${ctx.dataset.label}: ${formatIdNum(val, 1)} ${unit}`;
            }
          }
        }
      },
      scales: {
        x: {
          stacked: true,
          grid: { color: isDark ? "rgba(51, 65, 85, 0.3)" : "rgba(172, 211, 255, 0.35)" },
          ticks: {
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 8.5, weight: "bold" },
            maxRotation: 45,
            minRotation: 45
          }
        },
        y: {
          stacked: true,
          beginAtZero: true,
          position: "left",
          grid: { color: isDark ? "rgba(51, 65, 85, 0.3)" : "rgba(172, 211, 255, 0.35)" },
          ticks: {
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 9.5, weight: "bold" }
          },
          title: {
            display: true,
            text: "Flow (Nm³/h)",
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 9.5, weight: "bold" }
          }
        },
        y1: {
          beginAtZero: true,
          position: "right",
          grid: { drawOnChartArea: false },
          ticks: {
            color: isDark ? "#facc15" : "#a16207",
            font: { size: 9.5, weight: "bold" }
          },
          title: {
            display: true,
            text: isEn ? "Cumulative (Nm³)" : "Kumulatif (Nm³)",
            color: isDark ? "#facc15" : "#a16207",
            font: { size: 9.5, weight: "bold" }
          }
        }
      }
    }),
    [isDark, isEn]
  );

  // ── Doughnut Chart: Asset Distribution (Real Data Only) ─────────────────────
  const hasDonutData = totalUseTodayNm3 !== null && totalUseTodayNm3 > 0;
  const donutData = useMemo<ChartData<"doughnut"> | null>(() => {
    if (!hasDonutData) return null;
    const active = equipmentCards.filter((eq) => eq.todayNm3 !== null && eq.todayNm3 > 0);
    return {
      labels: active.map((eq) => eq.shortName),
      datasets: [
        {
          data: active.map((eq) => eq.todayNm3 ?? 0),
          backgroundColor: active.map((eq) => eq.color),
          borderColor: isDark ? "#0f172a" : "#ffffff",
          borderWidth: 2.5,
          hoverOffset: 6
        }
      ]
    };
  }, [hasDonutData, equipmentCards, isDark]);

  const donutOptions = useMemo<ChartOptions<"doughnut">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      cutout: "62%",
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
              const val = Number(ctx.parsed ?? 0);
              const pct = sharePct(val) ?? 0;
              return ` ${ctx.label}: ${formatIdNum(val, 1)} Nm³ (${formatIdNum(pct, 1)}%)`;
            }
          }
        }
      }
    }),
    [isDark, totalUseTodayNm3]
  );

  // ── Main P&ID Gas Distribution Diagram Renderer (Light/Dark Harmonized, ZERO Dummy) ──
  const renderDistributionDiagram = (scalePct = 100) => {
    const scale = scalePct / 100;

    return (
      <div className="overflow-x-auto scrollbar-thin">
        <div className="min-w-[1060px] flex justify-center rounded-xl border border-[#acd3ff]/75 dark:border-slate-800 bg-gradient-to-br from-[#f5faff] via-[#eef6ff] to-[#e6f2ff] dark:from-slate-900 dark:via-slate-900/95 dark:to-slate-950 p-5">
          <div
            className="mx-auto w-fit transition-transform duration-150 origin-top"
            style={
              scale !== 1
                ? { transform: `scale(${scale})`, marginBottom: `${Math.max(0, (scale - 1) * 380)}px` }
                : undefined
            }
          >
            <div className="grid grid-cols-[260px_142px_690px] items-stretch">
              {/* ── LEFT: PGN Meter (Real PLC B4/B5 Measured Flow or No API) ── */}
              <div className="flex flex-col justify-center">
                <div className="rounded-xl border-2 border-[#7eb7f5] dark:border-sky-700/70 bg-white/95 dark:bg-slate-900/95 shadow-md overflow-hidden">
                  <div className="px-3 py-2 bg-gradient-to-r from-[#0f4c81] to-[#1f6fb5] dark:from-sky-950 dark:to-slate-900 text-center border-b border-[#7eb7f5]/50 dark:border-sky-800/60">
                    <div className="text-xs font-extrabold text-white tracking-wide uppercase">PGN Meter</div>
                    <div className="text-[10px] font-semibold text-sky-100/90">
                      {isEn ? "Industrial Gas Inlet Metering" : "Metering Gas Industri (PGN)"}
                    </div>
                  </div>

                  {/* Inline Yellow Pipe + PGN Metering Unit SVG */}
                  <div className="px-3 pt-2.5 pb-1.5 bg-[#f8fbff] dark:bg-slate-950/60 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-center">
                    <svg className="w-full max-w-[228px] h-14" viewBox="0 0 228 56" fill="none">
                      <rect x="4" y="23" width="220" height="10" rx="3" fill="#eab308" stroke="#ca8a04" strokeWidth="1.2" />
                      <path d="M12 28H26" stroke="#ffffff" strokeWidth="2.4" strokeLinecap="round" />
                      <path d="M23 24L31 28L23 32Z" fill="#ffffff" />
                      <rect x="46" y="18" width="5" height="20" rx="1.5" fill="#94a3b8" stroke="#475569" strokeWidth="1" />
                      <rect x="174" y="18" width="5" height="20" rx="1.5" fill="#94a3b8" stroke="#475569" strokeWidth="1" />
                      <rect x="78" y="14" width="70" height="28" rx="6" fill="#cbd5e1" stroke="#475569" strokeWidth="1.4" />
                      <rect x="86" y="6" width="54" height="20" rx="4" fill="#0f172a" stroke="#38bdf8" strokeWidth="1.2" />
                      <text
                        x="113"
                        y="19"
                        textAnchor="middle"
                        fill={totalUseFlowNm3h !== null ? "#4ade80" : "#fb7185"}
                        fontSize="8.5"
                        fontWeight="800"
                        fontFamily="ui-monospace, monospace"
                      >
                        {totalUseFlowNm3h !== null ? formatIdNum(totalUseFlowNm3h, 1) : "NO API"}
                      </text>
                      <rect x="109" y="42" width="8" height="8" rx="1" fill="#64748b" />
                      <rect x="97" y="48" width="32" height="4" rx="2" fill="#475569" />
                    </svg>
                  </div>

                  {/* Telemetry Rows inside PGN Meter Card */}
                  <div className="p-3 space-y-1.5 text-[11px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-[#47729f] dark:text-slate-400">Flow Rate</span>
                      <span
                        className={`font-mono font-extrabold ${
                          totalUseFlowNm3h !== null ? "text-emerald-600 dark:text-emerald-400" : "text-slate-400"
                        }`}
                      >
                        {totalUseFlowNm3h !== null ? `${formatIdNum(totalUseFlowNm3h, 1)} Nm³/h` : "—"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-[#47729f] dark:text-slate-400">
                        {isEn ? "Energy Rate" : "Energi Aktual"}
                      </span>
                      <span
                        className={`font-mono font-extrabold ${
                          sourceFlowMmbtuh !== null ? "text-[#1f6fb5] dark:text-sky-400" : "text-slate-400"
                        }`}
                      >
                        {sourceFlowMmbtuh !== null ? `${formatIdNum(sourceFlowMmbtuh, 2)} MMBTU/h` : "—"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-[#47729f] dark:text-slate-400">Totalizer PLC</span>
                      <span
                        className={`font-mono font-extrabold ${
                          totalizerKumulatifNm3 !== null ? "text-amber-600 dark:text-amber-400" : "text-slate-400"
                        }`}
                      >
                        {totalizerKumulatifNm3 !== null ? `${formatIdNum(totalizerKumulatifNm3, 1)} Nm³` : "—"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-[#47729f] dark:text-slate-400">
                        {isEn ? "Header Pressure" : "Tekanan Header"}
                      </span>
                      <span
                        className={`font-mono font-extrabold ${
                          headerPressureBar !== null ? "text-[#002b5c] dark:text-slate-100" : "text-slate-400"
                        }`}
                      >
                        {headerPressureBar !== null ? `${formatIdNum(headerPressureBar, 2)} bar` : "—"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-[#47729f] dark:text-slate-400">Temperatur</span>
                      <span
                        className={`font-mono font-extrabold ${
                          tempGasC !== null ? "text-[#002b5c] dark:text-slate-100" : "text-slate-400"
                        }`}
                      >
                        {tempGasC !== null ? `${formatIdNum(tempGasC, 1)} °C` : "—"}
                      </span>
                    </div>
                    <div className="pt-1.5 border-t border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-2">
                      <span className="font-bold text-[#47729f] dark:text-slate-400">API PGN Meter</span>
                      <span className="px-2 py-0.5 rounded bg-rose-500/12 text-rose-700 dark:text-rose-300 border border-rose-500/30 text-[9.5px] font-extrabold">
                        No API
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* ── MIDDLE: Filter/Regulator + PT-101 Pressure Badge + Riser Pipe ── */}
              <div className="relative flex flex-col items-center justify-start">
                <div className="mt-1 rounded-xl border border-[#7eb7f5] dark:border-sky-600/70 bg-white/95 dark:bg-slate-900/95 px-3 py-1.5 shadow-sm text-center z-10">
                  <div className="flex items-center justify-center gap-1.5">
                    <span className="text-[10px] font-extrabold text-[#002b5c] dark:text-slate-200">PT-101</span>
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        headerPressureBar !== null ? "bg-emerald-500 animate-pulse" : "bg-rose-500"
                      }`}
                    />
                  </div>
                  <div className="text-[9.5px] font-semibold text-[#47729f] dark:text-slate-400 leading-tight">
                    (Header Gas)
                  </div>
                  <div
                    className={`mt-0.5 font-mono text-sm font-extrabold ${
                      headerPressureBar !== null ? "text-emerald-600 dark:text-emerald-400" : "text-slate-400"
                    }`}
                  >
                    {headerPressureBar !== null ? `${formatIdNum(headerPressureBar, 2)} bar` : "—"}
                  </div>
                </div>

                <svg className="w-[142px] h-[240px] -mt-2" viewBox="0 0 142 240" fill="none">
                  <line x1="71" y1="6" x2="71" y2="112" stroke="#0284c7" strokeWidth="2.4" strokeDasharray="3 2" />
                  <circle cx="71" cy="84" r="8" fill="#0ea5e9" stroke="#0369a1" strokeWidth="1.6" />
                  <text x="71" y="87" textAnchor="middle" fill="#ffffff" fontSize="7" fontWeight="800">
                    PT
                  </text>
                  <rect x="0" y="109" width="44" height="10" fill="#eab308" stroke="#ca8a04" strokeWidth="1.2" />
                  <rect x="38" y="86" width="24" height="58" rx="9" fill="#cbd5e1" stroke="#475569" strokeWidth="1.5" />
                  <rect x="43" y="92" width="6" height="44" rx="3" fill="#f8fafc" opacity="0.7" />
                  <rect x="35" y="102" width="30" height="4" rx="1.5" fill="#64748b" />
                  <rect x="35" y="128" width="30" height="4" rx="1.5" fill="#64748b" />
                  <rect x="46" y="144" width="8" height="10" rx="1.5" fill="#64748b" />
                  <path
                    d="M62 114 H116 Q124 114 124 106 V46 Q124 38 132 38 H142"
                    stroke="#ca8a04"
                    strokeWidth="12"
                    strokeLinecap="round"
                    fill="none"
                  />
                  <path
                    d="M62 114 H116 Q124 114 124 106 V46 Q124 38 132 38 H142"
                    stroke="#facc15"
                    strokeWidth="8.5"
                    strokeLinecap="round"
                    fill="none"
                  />
                </svg>
              </div>

              {/* ── RIGHT: Overhead Gas Header + 4 Control Valves (XV-201..204) + 4 Equipment Cards ── */}
              <div className="flex flex-col justify-start">
                <div className="relative h-[108px] w-full">
                  <svg className="w-full h-[108px]" viewBox="0 0 690 108" fill="none" preserveAspectRatio="none">
                    <path d="M0 32 H604" stroke="#ca8a04" strokeWidth="12" strokeLinecap="round" />
                    <path d="M0 32 H604" stroke="#facc15" strokeWidth="8.5" strokeLinecap="round" />
                    {[82, 256, 430, 604].map((x, idx) => {
                      const vState = equipmentCards[idx]?.valveState;
                      const isOpen = vState === "OPEN";
                      return (
                        <g key={x}>
                          <line x1={x} y1="32" x2={x} y2="108" stroke={isOpen ? "#ca8a04" : "#94a3b8"} strokeWidth="8" />
                          <line x1={x} y1="32" x2={x} y2="108" stroke={isOpen ? "#facc15" : "#cbd5e1"} strokeWidth="5" />
                          <rect x={x - 12} y="58" width="24" height="18" rx="4" fill="#e2e8f0" stroke="#475569" strokeWidth="1.4" />
                          <circle
                            cx={x}
                            cy="67"
                            r="4.5"
                            fill={isOpen ? "#10b981" : vState === "NO API" ? "#f43f5e" : "#64748b"}
                          />
                        </g>
                      );
                    })}
                  </svg>

                  <div className="absolute inset-x-0 top-[54px] grid grid-cols-4 gap-3 pointer-events-none">
                    {equipmentCards.map((eq) => (
                      <div key={eq.id} className="flex items-center justify-end pr-1.5">
                        <div className="flex flex-col items-end gap-0.5">
                          <span className="text-[8.5px] font-mono font-bold text-[#47729f] dark:text-slate-400">
                            {eq.valveTag}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[8.5px] font-extrabold tracking-wider ${
                              eq.valveState === "OPEN"
                                ? "bg-emerald-500 text-white shadow-xs"
                                : eq.valveState === "NO API"
                                  ? "bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/35"
                                  : "bg-slate-400 dark:bg-slate-700 text-white dark:text-slate-200"
                            }`}
                          >
                            {eq.valveState}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* 4 Side-by-Side Equipment Cards */}
                <div className="grid grid-cols-4 gap-3">
                  {equipmentCards.map((eq) => {
                    const isRun = eq.status === "RUN";
                    const isTrouble = eq.status === "TROUBLE";
                    const isNoApi = eq.status === "NO API";
                    return (
                      <div
                        key={eq.id}
                        className={`rounded-xl border bg-white/95 dark:bg-slate-900/95 shadow-sm overflow-hidden flex flex-col ${
                          isTrouble
                            ? "border-rose-500 dark:border-rose-600"
                            : isRun
                              ? "border-[#7eb7f5] dark:border-sky-700/70"
                              : "border-slate-300 dark:border-slate-700"
                        }`}
                      >
                        <div className="px-2.5 py-2 bg-[#eef6ff] dark:bg-slate-800/80 border-b border-[#acd3ff]/70 dark:border-slate-700">
                          <div className="text-[11px] font-extrabold text-[#002b5c] dark:text-white leading-tight truncate">
                            {eq.name}
                          </div>
                          <div className="mt-1 flex items-center justify-between gap-1">
                            <span
                              className={`px-1.5 py-0.2 rounded text-[8.5px] font-extrabold ${
                                eq.factory === "Fact-1"
                                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/35"
                                  : "bg-sky-500/15 text-[#1f6fb5] dark:text-sky-300 border border-sky-500/35"
                              }`}
                            >
                              {eq.factory}
                            </span>
                            <span
                              className={`text-[8.5px] font-extrabold ${
                                eq.isLive ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"
                              }`}
                            >
                              {eq.isLive ? "• LIVE PLC" : "• No API"}
                            </span>
                          </div>
                        </div>

                        <div className="px-2.5 py-2 flex items-center justify-between gap-1.5 border-b border-slate-100 dark:border-slate-800/80">
                          {eq.kind === "genset" ? (
                            <div className="w-12 h-9 rounded-lg bg-amber-100 dark:bg-amber-400/20 border border-amber-400/70 flex flex-col items-center justify-center shrink-0">
                              <span className="text-[9.5px] font-black text-amber-700 dark:text-amber-300 leading-none">
                                CAT
                              </span>
                              <span className="text-[8px] font-bold text-amber-800 dark:text-amber-100 leading-tight">
                                1350
                              </span>
                            </div>
                          ) : (
                            <div className="w-12 h-9 rounded-lg bg-[#eef6ff] dark:bg-sky-400/15 border border-[#acd3ff] dark:border-sky-300/40 flex items-center justify-center shrink-0">
                              <svg className="w-9 h-7" viewBox="0 0 40 30" fill="none">
                                <rect x="4" y="7" width="26" height="16" rx="5" fill="#cbd5e1" stroke="#64748b" strokeWidth="1.2" />
                                <rect x="28" y="10" width="8" height="10" rx="2" fill="#1f6fb5" />
                                <rect x="12" y="2" width="4" height="6" rx="1" fill="#64748b" />
                                <circle cx="15" cy="15" r="3.2" fill={isRun ? "#10b981" : isTrouble ? "#ef4444" : "#94a3b8"} />
                              </svg>
                            </div>
                          )}

                          <span
                            className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold tracking-wide ${
                              isTrouble
                                ? "bg-rose-600 text-white"
                                : isRun
                                  ? "bg-emerald-500 text-white"
                                  : isNoApi
                                    ? "bg-rose-500/12 text-rose-700 dark:text-rose-300 border border-rose-500/30"
                                    : "bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-200"
                            }`}
                          >
                            {isRun ? "▶ RUN" : eq.status}
                          </span>
                        </div>

                        <div className="p-2.5 space-y-1 text-[10px] flex-1">
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-[#47729f] dark:text-slate-400 font-semibold">Flow (Aktual)</span>
                            <span className={`font-mono font-extrabold ${eq.flowNm3h !== null ? "text-[#002b5c] dark:text-white" : "text-slate-400"}`}>
                              {eq.flowNm3h !== null ? `${formatIdNum(eq.flowNm3h, 1)} Nm³/h` : "—"}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-[#47729f] dark:text-slate-400 font-semibold">Hari Ini</span>
                            <span className={`font-mono font-bold ${eq.todayNm3 !== null ? "text-[#1f6fb5] dark:text-sky-300" : "text-slate-400"}`}>
                              {eq.todayNm3 !== null ? `${formatIdNum(eq.todayNm3, 1)} Nm³` : "—"}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-[#47729f] dark:text-slate-400 font-semibold">Kontribusi</span>
                            <span className={`font-mono font-bold ${eq.sharePct !== null ? "text-[#002b5c] dark:text-slate-200" : "text-slate-400"}`}>
                              {eq.sharePct !== null ? `${formatIdNum(eq.sharePct, 1)} %` : "—"}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-[#47729f] dark:text-slate-400 font-semibold">Tekanan Inlet</span>
                            <span className={`font-mono font-bold ${eq.inletBar !== null ? "text-[#002b5c] dark:text-slate-200" : "text-slate-400"}`}>
                              {eq.inletBar !== null ? `${formatIdNum(eq.inletBar, 2)} bar` : "—"}
                            </span>
                          </div>
                          <div className="pt-1 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-1">
                            <span className="text-[#47729f] dark:text-slate-400 font-semibold">Alarm</span>
                            <span
                              className={`px-1.5 py-0.2 rounded text-[9px] font-extrabold ${
                                eq.alarmOk === true
                                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30"
                                  : eq.alarmOk === false
                                    ? "bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/35"
                                    : "bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/25"
                              }`}
                            >
                              {eq.alarmText}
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
      <GasSubNav active="distribution" />

      {/* ── Page Header Banner ── */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 shadow-xs">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-amber-500/15 dark:bg-amber-400/15 border border-amber-500/35 flex items-center justify-center shrink-0">
            <svg className="w-5 h-5 text-amber-600 dark:text-amber-400" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12 2C12 2 6 8.2 6 13.5C6 17.1 8.7 20 12 20C15.3 20 18 17.1 18 13.5C18 11.4 16.9 9.1 15.6 7.3C15.4 9.1 14.3 10.3 13.2 10.3C13.9 8.1 13.4 4.7 12 2Z" />
            </svg>
          </div>
          <div className="min-w-0">
            <h1 className="text-sm sm:text-base font-extrabold text-[#002b5c] dark:text-white tracking-wide uppercase">
              GAS DISTRIBUTION
            </h1>
            <p className="text-[11px] font-medium text-[#47729f] dark:text-slate-400">
              {isEn
                ? "Industrial Gas Distribution Monitoring · Fact-1 (Boiler 3, Boiler 4, Genset CAT) & Fact-2 (Boiler 5)"
                : "Monitoring Distribusi Gas Industri · Fact-1 (Boiler 3, Boiler 4, Genset CAT) & Fact-2 (Boiler 5)"}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <GasLiveBadge online={plcOnline} />
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10.5px] font-extrabold border ${
              !plcOnline
                ? "bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/35"
                : liveBoiler5Trouble
                  ? "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/35"
                  : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35"
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                !plcOnline || liveBoiler5Trouble ? "bg-rose-500" : "bg-emerald-500"
              }`}
            />
            {!plcOnline
              ? isEn
                ? "PLC Disconnected"
                : "PLC Tidak Tersambung"
              : liveBoiler5Trouble
                ? isEn
                  ? "Boiler 5 Alarm"
                  : "Alarm Boiler 5"
                : isEn
                  ? "System Normal"
                  : "Sistem Normal"}
          </span>
        </div>
      </div>

      {/* ── Row 1: 6 Top KPI Cards (REAL DATA ONLY) ── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-extrabold text-[#47729f] dark:text-slate-400">
              {isEn ? "Total Gas Flow (Live)" : "Total Flow Gas (Aktual)"}
            </span>
            <span className={`w-2 h-2 rounded-full ${totalUseFlowNm3h !== null ? "bg-emerald-500 animate-pulse" : "bg-rose-500"}`} />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1">
            <span className={`text-xl font-extrabold font-mono ${totalUseFlowNm3h !== null ? "text-[#002b5c] dark:text-white" : "text-slate-400"}`}>
              {totalUseFlowNm3h !== null ? formatIdNum(totalUseFlowNm3h, 1) : "—"}
            </span>
            {totalUseFlowNm3h !== null && <span className="text-xs font-bold text-[#47729f] dark:text-slate-400">Nm³/h</span>}
          </div>
          <div className="mt-1 text-[10px] font-bold text-[#47729f] dark:text-slate-400">
            {sourceFlowMmbtuh !== null ? `${formatIdNum(sourceFlowMmbtuh, 2)} MMBTU/h (B4+B5)` : "API Tidak Tersambung"}
          </div>
        </div>

        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-extrabold text-[#47729f] dark:text-slate-400">
              {isEn ? "Consumption Today" : "Konsumsi Hari Ini"}
            </span>
            <span className={`w-2 h-2 rounded-full ${sourceTodayNm3 !== null ? "bg-sky-500" : "bg-rose-500"}`} />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1">
            <span className={`text-xl font-extrabold font-mono ${sourceTodayNm3 !== null ? "text-[#002b5c] dark:text-white" : "text-slate-400"}`}>
              {sourceTodayNm3 !== null ? formatIdNum(sourceTodayNm3, 1) : "—"}
            </span>
            {sourceTodayNm3 !== null && <span className="text-xs font-bold text-[#47729f] dark:text-slate-400">Nm³</span>}
          </div>
          <div className="mt-1 text-[10px] font-bold text-[#47729f] dark:text-slate-400">
            {sourceTodayMmbtu !== null ? `${formatIdNum(sourceTodayMmbtu, 1)} MMBTU` : "Tidak Ada Data"}
          </div>
        </div>

        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-extrabold text-[#47729f] dark:text-slate-400">
              {isEn ? "Monthly Consumption" : "Konsumsi Bulan Ini"}
            </span>
            <span className={`w-2 h-2 rounded-full ${totalMonthNm3 !== null ? "bg-indigo-500" : "bg-rose-500"}`} />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1">
            <span className={`text-xl font-extrabold font-mono ${totalMonthNm3 !== null ? "text-[#002b5c] dark:text-white" : "text-slate-400"}`}>
              {totalMonthNm3 !== null ? formatIdNum(totalMonthNm3, 1) : "—"}
            </span>
            {totalMonthNm3 !== null && <span className="text-xs font-bold text-[#47729f] dark:text-slate-400">Nm³</span>}
          </div>
          <div className="mt-1 text-[10px] font-semibold text-[#47729f] dark:text-slate-400">
            {totalMonthNm3 !== null ? "Akumulasi DB" : "Belum Ada Data DB"}
          </div>
        </div>

        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-extrabold text-[#47729f] dark:text-slate-400">
              {isEn ? "PLC Totalizer (B4+B5)" : "Totalizer PLC (B4+B5)"}
            </span>
            <span className={`w-2 h-2 rounded-full ${totalizerKumulatifNm3 !== null ? "bg-violet-500" : "bg-rose-500"}`} />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1">
            <span className={`text-lg font-extrabold font-mono truncate ${totalizerKumulatifNm3 !== null ? "text-[#002b5c] dark:text-white" : "text-slate-400"}`}>
              {totalizerKumulatifNm3 !== null ? formatIdNum(totalizerKumulatifNm3, 1) : "—"}
            </span>
            {totalizerKumulatifNm3 !== null && <span className="text-xs font-bold text-[#47729f] dark:text-slate-400 shrink-0">Nm³</span>}
          </div>
          <div className="mt-1 text-[10px] font-semibold text-[#47729f] dark:text-slate-400">
            {totalizerKumulatifNm3 !== null ? "Live PLC Register" : "API Tidak Tersambung"}
          </div>
        </div>

        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-extrabold text-[#47729f] dark:text-slate-400">
              {isEn ? "Header Pressure" : "Tekanan Header"}
            </span>
            <span className={`w-2 h-2 rounded-full ${headerPressureBar !== null ? "bg-emerald-500 animate-pulse" : "bg-rose-500"}`} />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1">
            <span className={`text-xl font-extrabold font-mono ${headerPressureBar !== null ? "text-amber-600 dark:text-amber-400" : "text-slate-400"}`}>
              {headerPressureBar !== null ? formatIdNum(headerPressureBar, 2) : "—"}
            </span>
            {headerPressureBar !== null && <span className="text-xs font-bold text-[#47729f] dark:text-slate-400">bar</span>}
          </div>
          <div className="mt-1 text-[10px] font-semibold text-[#47729f] dark:text-slate-400">
            {headerPressureBar !== null
              ? `PT-101 · Temp ${tempGasC !== null ? `${formatIdNum(tempGasC, 1)} °C` : "—"}`
              : "API PLC Tidak Tersambung"}
          </div>
        </div>

        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-extrabold text-[#47729f] dark:text-slate-400">
              {isEn ? "Gas Balance (Use/Src)" : "Neraca Gas (Use vs Source)"}
            </span>
            <span className={`w-2 h-2 rounded-full ${gasBalancePct !== null ? "bg-teal-500" : "bg-rose-500"}`} />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1">
            <span className={`text-xl font-extrabold font-mono ${gasBalancePct !== null ? "text-emerald-600 dark:text-emerald-400" : "text-slate-400"}`}>
              {gasBalancePct !== null ? `${formatIdNum(gasBalancePct, 1)} %` : "—"}
            </span>
          </div>
          <div className="mt-1 text-[10px] font-semibold text-rose-600/90 dark:text-rose-400">
            {gasBalancePct !== null
              ? `Selisih: ${formatIdNum(balanceDiffTodayNm3 ?? 0, 1)} Nm³`
              : "API PGN Source Belum Ada"}
          </div>
        </div>
      </div>

      {/* ── Row 2: Main P&ID Gas Distribution Schematic Card ── */}
      <section className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h2 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-white tracking-wide">
            {isEn ? "Industrial Gas Distribution P&ID (Realtime)" : "Diagram Distribusi Gas Industri (P&ID Realtime)"}
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <GasLiveBadge online={plcOnline} compact />
            <GasZoomExpandButton
              onClick={() => {
                setDiagramZoom(100);
                setZoomView("diagram");
              }}
            />
          </div>
        </div>

        {renderDistributionDiagram(100)}
      </section>

      {/* ── Row 3: Gas Balance Table + 24h Trend Chart ── */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <section className="lg:col-span-5 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <h2 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-white">
              {isEn ? "Gas Balance (Source vs Usage)" : "Neraca Gas (Gas Balance)"}
            </h2>
            <GasLiveBadge online={plcOnline} compact />
          </div>

          <div className="overflow-x-auto scrollbar-thin flex-1">
            <table className="w-full min-w-[380px] text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-[#acd3ff]/80 dark:border-slate-800 text-[10.5px] uppercase text-[#47729f] dark:text-slate-400">
                  <th className="py-2 pr-2 font-extrabold">{isEn ? "Description" : "Uraian"}</th>
                  <th className="py-2 px-2 text-right font-extrabold">Flow (Nm³/h)</th>
                  <th className="py-2 px-2 text-right font-extrabold">{isEn ? "Today (Nm³)" : "Hari Ini (Nm³)"}</th>
                  <th className="py-2 pl-2 text-right font-extrabold">%</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-[11.5px]">
                <tr className="bg-[#f4f9ff] dark:bg-slate-800/45 font-bold">
                  <td className="py-2 pr-2 text-[#002b5c] dark:text-white">
                    PGN Meter ({isEn ? "Source" : "Sumber"})
                  </td>
                  <td className="py-2 px-2 text-right font-mono text-slate-400">—</td>
                  <td className="py-2 px-2 text-right font-mono text-[#002b5c] dark:text-white">
                    {dbTodaySm3 > 0 ? formatIdNum(dbTodaySm3, 1) : <span className="text-slate-400">—</span>}
                  </td>
                  <td className="py-2 pl-2 text-right font-mono text-slate-400">
                    {dbTodaySm3 > 0 ? "100,0 %" : "No API"}
                  </td>
                </tr>

                {equipmentCards.map((eq) => (
                  <tr key={eq.id} className="hover:bg-[#f8fbff] dark:hover:bg-slate-800/35">
                    <td className="py-2 pr-2 font-semibold text-[#002b5c] dark:text-slate-200">
                      <div className="flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: eq.color }} />
                        <span className="truncate">{eq.name}</span>
                        <span className="text-[9px] font-extrabold text-[#47729f] dark:text-slate-400">
                          ({eq.factory})
                        </span>
                      </div>
                    </td>
                    <td className="py-2 px-2 text-right font-mono font-bold text-[#002b5c] dark:text-slate-200">
                      {eq.flowNm3h !== null ? formatIdNum(eq.flowNm3h, 1) : <span className="text-slate-400">—</span>}
                    </td>
                    <td className="py-2 px-2 text-right font-mono font-bold text-[#1f6fb5] dark:text-sky-300">
                      {eq.todayNm3 !== null ? formatIdNum(eq.todayNm3, 1) : <span className="text-slate-400">—</span>}
                    </td>
                    <td className="py-2 pl-2 text-right font-mono font-bold text-[#47729f] dark:text-slate-300">
                      {eq.sharePct !== null ? `${formatIdNum(eq.sharePct, 1)} %` : <span className="text-slate-400">—</span>}
                    </td>
                  </tr>
                ))}

                <tr className="bg-slate-50 dark:bg-slate-800/60 font-extrabold">
                  <td className="py-2 pr-2 text-[#002b5c] dark:text-white">
                    {isEn ? "Total Measured Usage" : "Total Pemakaian Terukur"}
                  </td>
                  <td className="py-2 px-2 text-right font-mono text-[#002b5c] dark:text-white">
                    {totalUseFlowNm3h !== null ? formatIdNum(totalUseFlowNm3h, 1) : "—"}
                  </td>
                  <td className="py-2 px-2 text-right font-mono text-[#002b5c] dark:text-white">
                    {totalUseTodayNm3 !== null ? formatIdNum(totalUseTodayNm3, 1) : "—"}
                  </td>
                  <td className="py-2 pl-2 text-right font-mono text-[#002b5c] dark:text-white">
                    {gasBalancePct !== null ? `${formatIdNum(gasBalancePct, 1)} %` : "—"}
                  </td>
                </tr>

                <tr className="bg-emerald-500/12 dark:bg-emerald-500/15 font-extrabold text-emerald-800 dark:text-emerald-300">
                  <td className="py-2 pr-2 rounded-bl-lg">
                    {isEn ? "Difference (Source − Use)" : "Selisih (Source − Use)"}
                  </td>
                  <td className="py-2 px-2 text-right font-mono">—</td>
                  <td className="py-2 px-2 text-right font-mono">
                    {balanceDiffTodayNm3 !== null ? formatIdNum(balanceDiffTodayNm3, 1) : "—"}
                  </td>
                  <td className="py-2 pl-2 text-right font-mono rounded-br-lg">
                    {balanceDiffPct !== null ? `${formatIdNum(balanceDiffPct, 1)} %` : "—"}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        {/* Tren Konsumsi Gas (24 Jam — Real History Only) */}
        <section className="lg:col-span-7 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div>
              <h2 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-white">
                {isEn ? "Gas Consumption Trend (Last 24 Hours)" : "Tren Konsumsi Gas (24 Jam Terakhir)"}
              </h2>
              <p className="text-[10.5px] font-medium text-[#47729f] dark:text-slate-400">
                {isEn
                  ? "Real hourly flow from connected PLC units (Boiler 4 & Boiler 5) + cumulative Nm³"
                  : "Flow per jam real dari PLC tersambung (Boiler 4 & Boiler 5) + kumulatif Nm³"}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <GasLiveBadge online={hourlySeries.hasLiveB45History} compact />
              {trendMixedData && <GasZoomExpandButton onClick={() => setZoomView("trend")} />}
            </div>
          </div>

          <div className="h-[275px] w-full flex-1 flex flex-col justify-center">
            {trendMixedData ? (
              <Chart type="bar" data={trendMixedData} options={trendMixedOptions} />
            ) : (
              <GasNoApiEmptyState
                title={isEn ? "No 24-Hour Trend Data" : "API Tidak Tersambung / Belum Ada Data 24 Jam"}
                description={
                  isEn
                    ? "No Boiler 4 / Boiler 5 hourly trend data recorded in the last 24 hours."
                    : "Belum ada data tren per jam Boiler 4 / Boiler 5 dalam 24 jam terakhir."
                }
              />
            )}
          </div>
        </section>
      </div>

      {/* ── Row 4: Asset Consumption Donut + Instrument Communication Status ── */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <section className="lg:col-span-6 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <h2 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-white">
              {isEn ? "Consumption Distribution by Asset (Today)" : "Distribusi Konsumsi per Aset (Hari Ini)"}
            </h2>
            {donutData && <GasZoomExpandButton onClick={() => setZoomView("donut")} />}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center flex-1">
            {donutData ? (
              <div className="relative h-[210px] w-full flex items-center justify-center">
                <Doughnut data={donutData} options={donutOptions} />
                <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none text-center px-2">
                  <span className="text-base sm:text-lg font-extrabold font-mono text-[#002b5c] dark:text-white leading-tight">
                    {formatIdNum(totalUseTodayNm3 ?? 0, 1)}
                  </span>
                  <span className="text-[10.5px] font-bold text-[#47729f] dark:text-slate-400">
                    Nm³ ({isEn ? "Today" : "Hari Ini"})
                  </span>
                </div>
              </div>
            ) : (
              <GasNoApiEmptyState
                compact
                title={isEn ? "No Asset Consumption Data" : "Belum Ada Data Konsumsi"}
                description={
                  isEn
                    ? "Waiting for live PLC gas flow accumulation."
                    : "Menunggu akumulasi konsumsi gas dari PLC."
                }
              />
            )}

            <div className="space-y-2">
              {equipmentCards.map((eq) => (
                <div
                  key={eq.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-slate-200/80 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-800/40 px-2.5 py-1.5 text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: eq.color }} />
                    <span className="font-bold text-[#002b5c] dark:text-slate-200 truncate">{eq.shortName}</span>
                    <span className="text-[9px] font-extrabold text-[#47729f] dark:text-slate-400">{eq.factory}</span>
                  </div>
                  <div className="text-right font-mono shrink-0">
                    {eq.todayNm3 !== null ? (
                      <>
                        <span className="font-extrabold text-[#002b5c] dark:text-white">
                          {formatIdNum(eq.todayNm3, 1)} Nm³
                        </span>
                        <span className="ml-1.5 text-[10.5px] font-bold text-[#1f6fb5] dark:text-sky-400">
                          ({formatIdNum(eq.sharePct ?? 0, 1)}%)
                        </span>
                      </>
                    ) : (
                      <span className="text-[10px] font-sans font-extrabold text-rose-600 dark:text-rose-400">
                        — (No API)
                      </span>
                    )}
                  </div>
                </div>
              ))}

              <div className="pt-2 mt-1 border-t border-slate-200/80 dark:border-slate-800 grid grid-cols-2 gap-2 text-[10.5px]">
                <div className="rounded-lg bg-emerald-500/10 border border-emerald-500/25 px-2.5 py-1.5">
                  <div className="font-bold text-emerald-700 dark:text-emerald-300">Fact-1 (B3, B4, CAT)</div>
                  <div className="font-mono font-extrabold text-[#002b5c] dark:text-white">
                    {fact1TodayNm3 !== null ? `${formatIdNum(fact1TodayNm3, 1)} Nm³` : "—"}
                  </div>
                </div>
                <div className="rounded-lg bg-sky-500/10 border border-sky-500/25 px-2.5 py-1.5">
                  <div className="font-bold text-[#1f6fb5] dark:text-sky-300">Fact-2 (Boiler 5)</div>
                  <div className="font-mono font-extrabold text-[#002b5c] dark:text-white">
                    {fact2TodayNm3 !== null ? `${formatIdNum(fact2TodayNm3, 1)} Nm³` : "—"}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Status Komunikasi Instrumen */}
        <section className="lg:col-span-6 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <h2 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-white">
              {isEn ? "Instrument Communication Status" : "Status Komunikasi Instrumen"}
            </h2>
            <GasLiveBadge online={plcOnline} compact />
          </div>

          <div className="overflow-x-auto scrollbar-thin flex-1">
            <table className="w-full min-w-[360px] text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-[#acd3ff]/80 dark:border-slate-800 text-[10.5px] uppercase text-[#47729f] dark:text-slate-400">
                  <th className="py-2 pr-2 font-extrabold">{isEn ? "Instrument" : "Instrumen"}</th>
                  <th className="py-2 px-2 font-extrabold">Tag</th>
                  <th className="py-2 pl-2 text-right font-extrabold">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-[11.5px]">
                {instrumentRows.map((row) => (
                  <tr key={row.tag} className="hover:bg-[#f8fbff] dark:hover:bg-slate-800/35">
                    <td className="py-2 pr-2 font-semibold text-[#002b5c] dark:text-slate-200">{row.name}</td>
                    <td className="py-2 px-2 font-mono font-bold text-[#1f6fb5] dark:text-sky-400">{row.tag}</td>
                    <td className="py-2 pl-2 text-right">
                      <span
                        className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-extrabold border ${
                          row.online
                            ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35"
                            : "bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/35"
                        }`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            row.online ? "bg-emerald-500 animate-pulse" : "bg-rose-500"
                          }`}
                        />
                        {row.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* ── Row 5: Bottom Operational Status Strip ── */}
      <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-2.5 shadow-xs flex flex-wrap items-center justify-between gap-3 text-[11.5px]">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 font-semibold text-[#47729f] dark:text-slate-300">
          <div className="flex items-center gap-1.5">
            <span className="font-bold">{isEn ? "System Status:" : "Status Sistem:"}</span>
            <span
              className={`px-2 py-0.5 rounded text-[10.5px] font-extrabold ${
                !plcOnline
                  ? "bg-rose-500/12 text-rose-700 dark:text-rose-300"
                  : liveBoiler5Trouble
                    ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                    : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
              }`}
            >
              {!plcOnline ? "PLC OFFLINE" : liveBoiler5Trouble ? "ALARM" : "NORMAL"}
            </span>
          </div>
          <div>
            {isEn ? "Header Pressure:" : "Tekanan Header:"}{" "}
            <span className="font-mono font-extrabold text-[#002b5c] dark:text-white">
              {headerPressureBar !== null ? `${formatIdNum(headerPressureBar, 2)} bar` : "—"}
            </span>
          </div>
          <div>
            {isEn ? "Gas Temp:" : "Temperatur Gas:"}{" "}
            <span className="font-mono font-extrabold text-[#002b5c] dark:text-white">
              {tempGasC !== null ? `${formatIdNum(tempGasC, 1)} °C` : "—"}
            </span>
          </div>
          <div>
            {isEn ? "Gas Balance:" : "Neraca Gas:"}{" "}
            <span className="font-mono font-extrabold text-emerald-600 dark:text-emerald-400">
              {gasBalancePct !== null ? `${formatIdNum(gasBalancePct, 1)} %` : "—"}
            </span>
          </div>
        </div>

        <div className="text-[11px] font-mono font-bold text-[#47729f] dark:text-slate-400">
          Update Data: {lastUpdatedTs !== null ? `${formatWibTimestamp(lastUpdatedTs)} WIB` : "— (No API)"}
        </div>
      </div>

      {/* ── Zoom Modals ── */}
      <GasZoomModal
        open={zoomView === "diagram"}
        onClose={() => setZoomView(null)}
        title={isEn ? "Industrial Gas Distribution P&ID (Realtime)" : "Diagram Distribusi Gas Industri (P&ID Realtime)"}
        subtitle="PGN Meter → Filter & PT-101 Header → Valves XV-201~204 → Fact-1 & Fact-2 Units"
        isLive={plcOnline}
        headerExtra={
          <div className="flex items-center gap-1 rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-800 p-0.5">
            {[85, 100, 115, 125].map((pct) => (
              <button
                key={pct}
                type="button"
                onClick={() => setDiagramZoom(pct)}
                className={`px-2 py-0.5 rounded text-[10.5px] font-extrabold transition cursor-pointer ${
                  diagramZoom === pct
                    ? "bg-[#1f6fb5] text-white"
                    : "text-[#47729f] dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
                }`}
              >
                {pct}%
              </button>
            ))}
          </div>
        }
      >
        {renderDistributionDiagram(diagramZoom)}
      </GasZoomModal>

      <GasZoomModal
        open={zoomView === "trend"}
        onClose={() => setZoomView(null)}
        title={isEn ? "Gas Consumption Trend (Last 24 Hours)" : "Tren Konsumsi Gas (24 Jam Terakhir)"}
        subtitle="Real hourly PLC flow (Boiler 4 & Boiler 5) & Cumulative Volume (Nm³)"
        isLive={plcOnline}
      >
        {trendMixedData && (
          <div className="h-[460px] w-full">
            <Chart type="bar" data={trendMixedData} options={trendMixedOptions} />
          </div>
        )}
      </GasZoomModal>

      <GasZoomModal
        open={zoomView === "donut"}
        onClose={() => setZoomView(null)}
        title={isEn ? "Consumption Distribution by Asset (Today)" : "Distribusi Konsumsi per Aset (Hari Ini)"}
        subtitle="Fact-1 (Boiler 3, Boiler 4, Genset CAT 1350 kVA) & Fact-2 (Boiler 5)"
        isLive={plcOnline}
      >
        {donutData && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-center py-2">
            <div className="relative h-[360px] w-full flex items-center justify-center">
              <Doughnut data={donutData} options={donutOptions} />
              <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none text-center">
                <span className="text-2xl font-extrabold font-mono text-[#002b5c] dark:text-white">
                  {formatIdNum(totalUseTodayNm3 ?? 0, 1)}
                </span>
                <span className="text-xs font-bold text-[#47729f] dark:text-slate-400">
                  Nm³ ({isEn ? "Today" : "Hari Ini"})
                </span>
              </div>
            </div>
            <div className="space-y-3">
              {equipmentCards.map((eq) => (
                <div
                  key={eq.id}
                  className="flex items-center justify-between gap-3 rounded-xl border border-[#acd3ff]/70 dark:border-slate-700 bg-[#f8fbff] dark:bg-slate-800/50 px-4 py-3"
                >
                  <div className="flex items-center gap-2.5">
                    <span className="w-3.5 h-3.5 rounded-sm" style={{ backgroundColor: eq.color }} />
                    <div>
                      <div className="text-sm font-extrabold text-[#002b5c] dark:text-white">{eq.name}</div>
                      <div className="text-[11px] font-bold text-[#47729f] dark:text-slate-400">
                        {eq.factory} · {eq.isLive ? "LIVE PLC" : "API Tidak Tersambung"}
                      </div>
                    </div>
                  </div>
                  <div className="text-right font-mono">
                    <div className="text-sm font-extrabold text-[#002b5c] dark:text-white">
                      {eq.todayNm3 !== null ? `${formatIdNum(eq.todayNm3, 1)} Nm³` : "—"}
                    </div>
                    <div className="text-xs font-bold text-[#1f6fb5] dark:text-sky-400">
                      {eq.sharePct !== null ? `${formatIdNum(eq.sharePct, 1)} %` : "No API"}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </GasZoomModal>
    </div>
  );
}
