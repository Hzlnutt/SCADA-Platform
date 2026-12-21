import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bar, Doughnut, Line } from "react-chartjs-2";
import type { ChartData, ChartOptions } from "chart.js";
import "../../components/charts/chartjs";
import {
  createPltsExternalTooltipHandler,
  destroyPltsExternalTooltip
} from "../../components/electricity/pltsWeatherChart";
import { getJson } from "../../services/api.client";
import { getSocket } from "../../services/socket.service";
import { getWibMonthIso, getWibTodayIso, getWibYearStr } from "../../services/water.service";
import { useSystemStore } from "../../store/system.store";
import { useTranslation } from "../../i18n/useTranslation";
import {
  GasLiveBadge,
  GasNoApiEmptyState,
  GasZoomExpandButton,
  GasZoomModal
} from "../../components/gas/GasShared";
import { formatIdNum } from "../../data/gasOverviewData";

const MONTH_LABELS_ID = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
const MONTH_LABELS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

interface SteamLivePayload {
  online: boolean;
  ts: number;
  data: {
    boilerPressure_5?: number;
    boilerPressure?: number;
    headerPressure_5?: number;
    headerPressure?: number;
    boilerLevel_5?: number;
    boilerLevel?: number;
    pressSteamB5_5?: number;
    pressSteamB5?: number;
    tempSteamB5_5?: number;
    tempSteamB5?: number;
    flowSteamB5_5?: number;
    flowSteamB5?: number;
    totalSteamB5_5?: number;
    totalSteamB5?: number;
    statusBurner_5?: string;
    statusBurner?: string;
    burnerOn_5?: boolean;
    burnerOn?: boolean;
    burnerTrouble_5?: boolean;
    burnerTrouble?: boolean;
    deaeratorTemp_5?: number;
    deaeratorLevel_5?: number;
    // ST-4
    pressST4_5?: number;
    pressSteamST4_5?: number;
    flowST4_5?: number;
    tempST4_5?: number;
    totalST4_5?: number;
    // ST-5
    pressST5_5?: number;
    pressSteamST5_5?: number;
    flowST5_5?: number;
    tempST5_5?: number;
    totalST5_5?: number;
    // WT
    pressWT_5?: number;
    flowWT_5?: number;
    tempWT_5?: number;
    totalWT_5?: number;
    // Hot Loop
    pressHotLoop_5?: number;
    flowHotLoop_5?: number;
    tempHotLoop_5?: number;
    totalHotLoop_5?: number;
  } | null;
}

interface SteamPeriodBucket {
  b5Ton: number;
  st4Ton: number;
  st5Ton: number;
  wtTon: number;
  hotLoopTon: number;
  usageTon: number;
  b5Kg: number;
  st4Kg: number;
  st5Kg: number;
  wtKg: number;
  hotLoopKg: number;
  usageKg: number;
  hasData: boolean;
}

interface SteamDailyBucket extends SteamPeriodBucket {
  date: string;
  dayLabel: string;
}

interface SteamMonthlyBucket extends SteamPeriodBucket {
  month: string;
  monthIndex: number;
}

interface SteamDistributionSummary {
  today: SteamPeriodBucket & { date: string };
  thisMonth: SteamPeriodBucket & { month: string };
  monthlyDaily: {
    month: string;
    daysInMonth: number;
    activeDays: number;
    totalMonthB5Ton: number;
    totalMonthUsageTon: number;
    hasData: boolean;
    days: SteamDailyBucket[];
  };
  ytdMonthly: {
    year: string;
    b5YtdTon: number;
    st4YtdTon: number;
    st5YtdTon: number;
    wtYtdTon: number;
    hotLoopYtdTon: number;
    usageYtdTon: number;
    hasData: boolean;
    months: SteamMonthlyBucket[];
  };
}

interface SteamFlowTrendPoint {
  ts: number;
  steamFlowB5: number;
  steamFlowST4: number;
  steamFlowST5: number;
  steamFlowWT: number;
  steamFlowHotLoop: number;
  headerPressure: number | null;
  tempSteamB5: number | null;
}

type FlowTrendRange = "live" | "1h" | "6h" | "24h" | "7d";
type FlowTrendView = "all_flows" | "source_vs_dist" | "header_pt";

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

const toNum = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

export default function SteamDistribution() {
  const theme = useSystemStore((state) => state.theme);
  const isDark = theme === "dark";
  const isDarkRef = useRef(isDark);
  isDarkRef.current = isDark;
  const externalTooltipHandler = useMemo(() => createPltsExternalTooltipHandler(isDarkRef), []);
  useEffect(() => () => destroyPltsExternalTooltip(), []);
  const { language } = useTranslation();
  const isEn = language === "en";
  const todayIso = useMemo(() => getWibTodayIso(), []);

  const [selectedMonth, setSelectedMonth] = useState<string>(() => getWibMonthIso());
  const [selectedYear, setSelectedYear] = useState<string>(() => getWibYearStr());
  const [trendMode, setTrendMode] = useState<"summary" | "byAsset">("summary");
  const [ytdChartMode, setYtdChartMode] = useState<"monthlyBar" | "donut">("monthlyBar");
  const [zoomView, setZoomView] = useState<"diagram" | "flowTrend" | "trend" | "ytd" | null>(null);
  const [diagramZoom, setDiagramZoom] = useState<number>(100);

  // Time-series Flow Trend state (Historical PostgreSQL + Live Socket.IO)
  const [flowRange, setFlowRange] = useState<FlowTrendRange>("1h");
  const [flowView, setFlowView] = useState<FlowTrendView>("all_flows");
  const [flowPoints, setFlowPoints] = useState<SteamFlowTrendPoint[]>([]);
  const [flowLoading, setFlowLoading] = useState<boolean>(true);
  const flowRangeRef = useRef<FlowTrendRange>(flowRange);

  useEffect(() => {
    flowRangeRef.current = flowRange;
  }, [flowRange]);

  useEffect(() => {
    let cancelled = false;
    setFlowLoading(true);
    getJson<{ range: string; bucketMinutes: number; points: SteamFlowTrendPoint[] }>(
      `/config/boiler/trend?range=${flowRange}`
    )
      .then((res) => {
        if (!cancelled && Array.isArray(res?.points)) {
          setFlowPoints(res.points);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setFlowLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [flowRange]);

  const [distSummary, setDistSummary] = useState<SteamDistributionSummary | null>(null);

  // Live PLC state for Boiler 5 Steam & Distribution Branches
  const [plcOnline, setPlcOnline] = useState<boolean>(false);
  const [lastUpdatedTs, setLastUpdatedTs] = useState<number | null>(null);
  const [liveBoiler5Trouble, setLiveBoiler5Trouble] = useState<boolean>(false);
  const [liveBoiler5Running, setLiveBoiler5Running] = useState<boolean>(false);
  const [liveHeaderPressBar, setLiveHeaderPressBar] = useState<number | null>(null);
  const [liveBoilerPressBar, setLiveBoilerPressBar] = useState<number | null>(null);
  const [liveSteamPressB5Bar, setLiveSteamPressB5Bar] = useState<number | null>(null);
  const [liveSteamTempB5C, setLiveSteamTempB5C] = useState<number | null>(null);
  const [liveSteamFlowB5Kgh, setLiveSteamFlowB5Kgh] = useState<number | null>(null);
  const [liveSteamTotalB5Kg, setLiveSteamTotalB5Kg] = useState<number | null>(null);
  const [liveDeaeratorTempC, setLiveDeaeratorTempC] = useState<number | null>(null);
  const [liveBoilerLevelPct, setLiveBoilerLevelPct] = useState<number | null>(null);

  // Branch live telemetry
  const [liveSt4Flow, setLiveSt4Flow] = useState<number | null>(null);
  const [liveSt4Press, setLiveSt4Press] = useState<number | null>(null);
  const [liveSt4Temp, setLiveSt4Temp] = useState<number | null>(null);
  const [liveSt5Flow, setLiveSt5Flow] = useState<number | null>(null);
  const [liveSt5Press, setLiveSt5Press] = useState<number | null>(null);
  const [liveSt5Temp, setLiveSt5Temp] = useState<number | null>(null);
  const [liveWtFlow, setLiveWtFlow] = useState<number | null>(null);
  const [liveWtPress, setLiveWtPress] = useState<number | null>(null);
  const [liveWtTemp, setLiveWtTemp] = useState<number | null>(null);
  const [liveHlFlow, setLiveHlFlow] = useState<number | null>(null);
  const [liveHlPress, setLiveHlPress] = useState<number | null>(null);
  const [liveHlTemp, setLiveHlTemp] = useState<number | null>(null);

  const fetchDistSummary = useCallback(() => {
    getJson<{ success: boolean; data: SteamDistributionSummary }>(
      `/config/boiler/steam-distribution-summary?month=${encodeURIComponent(selectedMonth)}&year=${encodeURIComponent(selectedYear)}`
    )
      .then((res) => {
        if (res?.data) setDistSummary(res.data);
      })
      .catch(() => {});
  }, [selectedMonth, selectedYear]);

  useEffect(() => {
    fetchDistSummary();
    const timer = setInterval(fetchDistSummary, 60_000);
    return () => clearInterval(timer);
  }, [fetchDistSummary]);

  useEffect(() => {
    const socket = getSocket();

    const handleLive = (payload: SteamLivePayload) => {
      if (payload && payload.online && payload.data) {
        const d = payload.data;
        setPlcOnline(true);
        setLastUpdatedTs(payload.ts || Date.now());

        const b5Trouble = Boolean(d.burnerTrouble_5 ?? d.burnerTrouble);
        const b5Run =
          !b5Trouble &&
          (Boolean(d.burnerOn_5 ?? d.burnerOn) ||
            String(d.statusBurner_5 ?? d.statusBurner ?? "")
              .toLowerCase()
              .includes("production"));
        setLiveBoiler5Trouble(b5Trouble);
        setLiveBoiler5Running(b5Run);

        setLiveHeaderPressBar(toNum(d.headerPressure_5 ?? d.headerPressure));
        setLiveBoilerPressBar(toNum(d.boilerPressure_5 ?? d.boilerPressure));
        setLiveSteamPressB5Bar(toNum(d.pressSteamB5_5 ?? d.pressSteamB5));
        setLiveSteamTempB5C(toNum(d.tempSteamB5_5 ?? d.tempSteamB5));
        setLiveSteamFlowB5Kgh(toNum(d.flowSteamB5_5 ?? d.flowSteamB5));
        setLiveSteamTotalB5Kg(toNum(d.totalSteamB5_5 ?? d.totalSteamB5));
        setLiveDeaeratorTempC(toNum(d.deaeratorTemp_5));
        setLiveBoilerLevelPct(toNum(d.boilerLevel_5 ?? d.boilerLevel));

        setLiveSt4Flow(toNum(d.flowST4_5));
        setLiveSt4Press(toNum(d.pressSteamST4_5 ?? d.pressST4_5));
        setLiveSt4Temp(toNum(d.tempST4_5));

        setLiveSt5Flow(toNum(d.flowST5_5));
        setLiveSt5Press(toNum(d.pressSteamST5_5 ?? d.pressST5_5));
        setLiveSt5Temp(toNum(d.tempST5_5));

        setLiveWtFlow(toNum(d.flowWT_5));
        setLiveWtPress(toNum(d.pressWT_5));
        setLiveWtTemp(toNum(d.tempWT_5));

        setLiveHlFlow(toNum(d.flowHotLoop_5));
        setLiveHlPress(toNum(d.pressHotLoop_5));
        setLiveHlTemp(toNum(d.tempHotLoop_5));

        const nowMs = payload.ts || Date.now();
        const livePt: SteamFlowTrendPoint = {
          ts: nowMs,
          steamFlowB5: Number((toNum(d.flowSteamB5_5 ?? d.flowSteamB5) ?? 0).toFixed(1)),
          steamFlowST4: Number((toNum(d.flowST4_5) ?? 0).toFixed(1)),
          steamFlowST5: Number((toNum(d.flowST5_5) ?? 0).toFixed(1)),
          steamFlowWT: Number((toNum(d.flowWT_5) ?? 0).toFixed(1)),
          steamFlowHotLoop: Number((toNum(d.flowHotLoop_5) ?? 0).toFixed(1)),
          headerPressure: toNum(d.headerPressure_5 ?? d.headerPressure),
          tempSteamB5: toNum(d.tempSteamB5_5 ?? d.tempSteamB5)
        };

        setFlowPoints((prev) => {
          const activeRange = flowRangeRef.current;
          const stepMs =
            activeRange === "live"
              ? 5000
              : activeRange === "1h"
                ? 60_000
                : activeRange === "6h"
                  ? 5 * 60_000
                  : activeRange === "24h"
                    ? 15 * 60_000
                    : 60 * 60_000;
          const maxPoints =
            activeRange === "live"
              ? 120
              : activeRange === "1h"
                ? 65
                : activeRange === "6h"
                  ? 78
                  : activeRange === "24h"
                    ? 100
                    : 172;

          if (prev.length === 0) return [livePt];
          const last = prev[prev.length - 1];
          if (nowMs - last.ts >= stepMs) {
            const next = [...prev, livePt];
            return next.length > maxPoints ? next.slice(next.length - maxPoints) : next;
          }
          const updated = prev.slice(0, -1);
          updated.push({ ...livePt, ts: last.ts });
          return updated;
        });
      } else {
        setPlcOnline(false);
      }
    };

    const handleConnect = () => socket.emit("boiler5:subscribe");
    const handleDisconnect = () => setPlcOnline(false);

    socket.on("boiler5:live", handleLive);
    socket.on("connect", handleConnect);
    socket.on("disconnect", handleDisconnect);
    socket.emit("boiler5:subscribe");

    return () => {
      socket.off("boiler5:live", handleLive);
      socket.off("connect", handleConnect);
      socket.off("disconnect", handleDisconnect);
    };
  }, []);

  // ── Derived KPIs (REAL DATA ONLY) ──
  const totalBranchFlowKgh = useMemo(() => {
    if (!plcOnline) return null;
    const vals = [liveSt4Flow, liveSt5Flow, liveWtFlow, liveHlFlow].filter((v): v is number => v !== null);
    if (vals.length === 0) return null;
    return Number(vals.reduce((a, b) => a + b, 0).toFixed(1));
  }, [plcOnline, liveSt4Flow, liveSt5Flow, liveWtFlow, liveHlFlow]);

  const hasTodayDb = Boolean(distSummary?.today?.hasData);
  const todayB5Ton = hasTodayDb ? distSummary!.today.b5Ton : null;
  const todayUsageTon = hasTodayDb ? distSummary!.today.usageTon : null;
  const thisMonthB5Ton = distSummary?.thisMonth?.hasData ? distSummary.thisMonth.b5Ton : null;

  const steamBalancePct = useMemo(() => {
    if (todayB5Ton === null || todayB5Ton <= 0 || todayUsageTon === null) return null;
    return Number(((todayUsageTon / todayB5Ton) * 100).toFixed(1));
  }, [todayB5Ton, todayUsageTon]);

  const balanceDiffTodayTon = useMemo(() => {
    if (todayB5Ton === null || todayUsageTon === null) return null;
    return Number((todayB5Ton - todayUsageTon).toFixed(2));
  }, [todayB5Ton, todayUsageTon]);

  const balanceDiffPct = useMemo(() => {
    if (steamBalancePct === null) return null;
    return Number((100 - steamBalancePct).toFixed(1));
  }, [steamBalancePct]);

  const totalizerB5Ton = liveSteamTotalB5Kg !== null ? Number((liveSteamTotalB5Kg / 1000).toFixed(1)) : null;

  // ── 4 Steam Consumer Branch Cards (ST-4, ST-5, WT, Hot Loop) ──
  const branchCards = useMemo(() => {
    const shareOf = (val: number | null) =>
      todayUsageTon !== null && todayUsageTon > 0 && val !== null
        ? Number(((val / todayUsageTon) * 100).toFixed(1))
        : null;

    const makeCard = (
      id: string,
      name: string,
      shortName: string,
      factory: string,
      valveTag: string,
      color: string,
      flowKgh: number | null,
      pressBar: number | null,
      tempC: number | null,
      todayTon: number | null
    ) => {
      const isFlowing = plcOnline && flowKgh !== null && flowKgh > 0.5;
      return {
        id,
        name,
        shortName,
        factory,
        valveTag,
        color,
        isLive: plcOnline,
        status: !plcOnline ? "NO API" : isFlowing ? "RUN" : "STANDBY",
        valveState: !plcOnline ? "NO API" : isFlowing ? "OPEN" : "CLOSED",
        flowKgh: plcOnline ? flowKgh : null,
        pressBar: plcOnline ? pressBar : null,
        tempC: plcOnline ? tempC : null,
        todayTon,
        sharePct: shareOf(todayTon),
        alarmOk: plcOnline ? !liveBoiler5Trouble : null,
        alarmText: !plcOnline ? "No API" : liveBoiler5Trouble ? "B5 Alarm" : "Normal"
      };
    };

    return [
      makeCard(
        "st4",
        "Line ST-4 Steam",
        "ST-4",
        "Fact-1",
        "XV-301",
        "#0284c7",
        liveSt4Flow,
        liveSt4Press,
        liveSt4Temp,
        hasTodayDb ? distSummary!.today.st4Ton : null
      ),
      makeCard(
        "st5",
        "Line ST-5 Steam",
        "ST-5",
        "Fact-2",
        "XV-302",
        "#0ea5e9",
        liveSt5Flow,
        liveSt5Press,
        liveSt5Temp,
        hasTodayDb ? distSummary!.today.st5Ton : null
      ),
      makeCard(
        "wt",
        "Water Treatment (WT)",
        "WT",
        "Utility",
        "XV-303",
        "#10b981",
        liveWtFlow,
        liveWtPress,
        liveWtTemp,
        hasTodayDb ? distSummary!.today.wtTon : null
      ),
      makeCard(
        "hotloop",
        "Hot Loop Steam",
        "Hot Loop",
        "Process",
        "XV-304",
        "#f97316",
        liveHlFlow,
        liveHlPress,
        liveHlTemp,
        hasTodayDb ? distSummary!.today.hotLoopTon : null
      )
    ];
  }, [
    plcOnline,
    liveBoiler5Trouble,
    liveSt4Flow,
    liveSt4Press,
    liveSt4Temp,
    liveSt5Flow,
    liveSt5Press,
    liveSt5Temp,
    liveWtFlow,
    liveWtPress,
    liveWtTemp,
    liveHlFlow,
    liveHlPress,
    liveHlTemp,
    hasTodayDb,
    distSummary,
    todayUsageTon
  ]);

  const instrumentRows = useMemo(
    () => [
      { name: "Boiler-5 Steam Output", online: plcOnline && liveSteamFlowB5Kgh !== null },
      { name: "Header Steam Pressure", online: plcOnline && liveHeaderPressBar !== null },
      { name: "Line ST-4 Steam", online: plcOnline && liveSt4Flow !== null },
      { name: "Line ST-5 Steam", online: plcOnline && liveSt5Flow !== null },
      { name: "Water Treatment Steam", online: plcOnline && liveWtFlow !== null },
      { name: "Hot Loop Distribution", online: plcOnline && liveHlFlow !== null }
    ],
    [plcOnline, liveSteamFlowB5Kgh, liveHeaderPressBar, liveSt4Flow, liveSt5Flow, liveWtFlow, liveHlFlow]
  );

  // ── Time-Series Flow Trend (Live + PostgreSQL) ──
  const flowTrendLabels = useMemo(
    () =>
      flowPoints.map((pt) => {
        const d = new Date(pt.ts);
        if (flowRange === "live") {
          return d.toLocaleTimeString("id-ID", {
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            hour12: false
          });
        }
        if (flowRange === "7d") {
          return d.toLocaleString("id-ID", {
            day: "2-digit",
            month: "short",
            hour: "2-digit",
            minute: "2-digit",
            hour12: false
          });
        }
        return d.toLocaleTimeString("id-ID", {
          hour: "2-digit",
          minute: "2-digit",
          hour12: false
        });
      }),
    [flowPoints, flowRange]
  );

  const flowTrendData = useMemo<ChartData<"line">>(() => {
    const showDots = flowPoints.length <= 36;
    if (flowView === "header_pt") {
      return {
        labels: flowTrendLabels,
        datasets: [
          {
            label: "Header Pressure (bar)",
            data: flowPoints.map((p) => p.headerPressure ?? 0),
            borderColor: "#0284c7",
            backgroundColor: "rgba(2, 132, 199, 0.14)",
            borderWidth: 2,
            tension: 0.3,
            fill: true,
            pointRadius: showDots ? 2.5 : 0,
            yAxisID: "y"
          },
          {
            label: "Steam Temp B5 (°C)",
            data: flowPoints.map((p) => p.tempSteamB5 ?? 0),
            borderColor: "#f97316",
            backgroundColor: "rgba(249, 115, 22, 0.08)",
            borderWidth: 2,
            tension: 0.3,
            fill: false,
            pointRadius: showDots ? 2.5 : 0,
            yAxisID: "y1"
          }
        ]
      };
    }

    if (flowView === "source_vs_dist") {
      return {
        labels: flowTrendLabels,
        datasets: [
          {
            label: "Boiler-5 Source (kg/h)",
            data: flowPoints.map((p) => p.steamFlowB5),
            borderColor: "#0284c7",
            backgroundColor: "rgba(2, 132, 199, 0.14)",
            borderWidth: 2.3,
            tension: 0.3,
            fill: true,
            pointRadius: showDots ? 2.5 : 0,
            yAxisID: "y"
          },
          {
            label: isEn ? "Total Distributed (kg/h)" : "Total Distribusi (kg/h)",
            data: flowPoints.map((p) =>
              Number((p.steamFlowST4 + p.steamFlowST5 + p.steamFlowWT + p.steamFlowHotLoop).toFixed(1))
            ),
            borderColor: "#10b981",
            backgroundColor: "rgba(16, 185, 129, 0.10)",
            borderWidth: 2.2,
            tension: 0.3,
            fill: true,
            pointRadius: showDots ? 2.5 : 0,
            yAxisID: "y"
          }
        ]
      };
    }

    return {
      labels: flowTrendLabels,
      datasets: [
        {
          label: "Boiler-5 (kg/h)",
          data: flowPoints.map((p) => p.steamFlowB5),
          borderColor: "#0f172a",
          backgroundColor: "transparent",
          borderWidth: 2,
          borderDash: [5, 4],
          tension: 0.3,
          fill: false,
          pointRadius: 0,
          yAxisID: "y"
        },
        {
          label: "ST-4 (kg/h)",
          data: flowPoints.map((p) => p.steamFlowST4),
          borderColor: "#0284c7",
          backgroundColor: "rgba(2, 132, 199, 0.10)",
          borderWidth: 2,
          tension: 0.3,
          fill: false,
          pointRadius: showDots ? 2 : 0,
          yAxisID: "y"
        },
        {
          label: "ST-5 (kg/h)",
          data: flowPoints.map((p) => p.steamFlowST5),
          borderColor: "#0ea5e9",
          backgroundColor: "rgba(14, 165, 233, 0.10)",
          borderWidth: 2,
          tension: 0.3,
          fill: false,
          pointRadius: showDots ? 2 : 0,
          yAxisID: "y"
        },
        {
          label: "WT (kg/h)",
          data: flowPoints.map((p) => p.steamFlowWT),
          borderColor: "#10b981",
          backgroundColor: "rgba(16, 185, 129, 0.10)",
          borderWidth: 2,
          tension: 0.3,
          fill: false,
          pointRadius: showDots ? 2 : 0,
          yAxisID: "y"
        },
        {
          label: "Hot Loop (kg/h)",
          data: flowPoints.map((p) => p.steamFlowHotLoop),
          borderColor: "#f97316",
          backgroundColor: "rgba(249, 115, 22, 0.10)",
          borderWidth: 2,
          tension: 0.3,
          fill: false,
          pointRadius: showDots ? 2 : 0,
          yAxisID: "y"
        }
      ]
    };
  }, [flowPoints, flowTrendLabels, flowView, isEn]);

  const flowTrendOptions = useMemo<ChartOptions<"line">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 180 },
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          position: "top",
          labels: {
            usePointStyle: true,
            boxWidth: 8,
            color: isDark ? "#cbd5e1" : "#334155",
            font: { size: 11, weight: "bold" }
          }
        },
        tooltip: {
          enabled: false,
          external: externalTooltipHandler,
          callbacks: {
            label: (ctx) => {
              const unit =
                flowView === "header_pt"
                  ? ctx.datasetIndex === 0
                    ? "bar"
                    : "°C"
                  : "kg/h";
              return `${ctx.dataset.label}: ${formatIdNum(Number(ctx.parsed.y ?? 0), 1)} ${unit}`;
            }
          }
        }
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: {
            maxTicksLimit: 12,
            color: isDark ? "#94a3b8" : "#64748b",
            font: { size: 10, family: "IBM Plex Mono" }
          }
        },
        y: {
          type: "linear",
          display: true,
          position: "left",
          beginAtZero: flowView !== "header_pt",
          grid: { color: isDark ? "rgba(51, 65, 85, 0.3)" : "rgba(148, 163, 184, 0.18)" },
          ticks: {
            color: isDark ? "#94a3b8" : "#64748b",
            font: { size: 10, family: "IBM Plex Mono" },
            callback: (val) => (flowView === "header_pt" ? `${val} bar` : `${val} kg/h`)
          }
        },
        ...(flowView === "header_pt"
          ? {
              y1: {
                type: "linear" as const,
                display: true,
                position: "right" as const,
                grid: { drawOnChartArea: false },
                ticks: {
                  color: isDark ? "#fb923c" : "#ea580c",
                  font: { size: 10, family: "IBM Plex Mono" },
                  callback: (val: string | number) => `${val} °C`
                }
              }
            }
          : {})
      }
    }),
    [isDark, flowView, externalTooltipHandler]
  );

  const flowTrendSummary = useMemo(() => {
    const avg = (arr: number[]) => (arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
    const peak = (arr: number[]) => (arr.length > 0 ? Math.max(...arr) : 0);
    if (flowView === "header_pt") {
      const pVals = flowPoints.map((p) => p.headerPressure).filter((v): v is number => v !== null);
      const tVals = flowPoints.map((p) => p.tempSteamB5).filter((v): v is number => v !== null);
      return [
        {
          label: "Header Pressure (Avg / Peak)",
          val: pVals.length ? `${formatIdNum(avg(pVals), 2)} / ${formatIdNum(peak(pVals), 2)} bar` : "—",
          color: "text-sky-600 dark:text-sky-400"
        },
        {
          label: "Steam Temp B5 (Avg / Peak)",
          val: tVals.length ? `${formatIdNum(avg(tVals), 1)} / ${formatIdNum(peak(tVals), 1)} °C` : "—",
          color: "text-orange-600 dark:text-orange-400"
        },
        {
          label: "Sample Points",
          val: `${flowPoints.length} ${isEn ? "pts" : "titik"}`,
          color: "text-emerald-600 dark:text-emerald-400"
        }
      ];
    }
    const b5Vals = flowPoints.map((p) => p.steamFlowB5);
    const distVals = flowPoints.map((p) => p.steamFlowST4 + p.steamFlowST5 + p.steamFlowWT + p.steamFlowHotLoop);
    const stVals = flowPoints.map((p) => p.steamFlowST4 + p.steamFlowST5);
    return [
      {
        label: "Boiler-5 Flow (Avg / Peak)",
        val: flowPoints.length ? `${formatIdNum(avg(b5Vals), 1)} / ${formatIdNum(peak(b5Vals), 1)} kg/h` : "—",
        color: "text-sky-600 dark:text-sky-400"
      },
      {
        label: "Total Distributed (Avg / Peak)",
        val: flowPoints.length ? `${formatIdNum(avg(distVals), 1)} / ${formatIdNum(peak(distVals), 1)} kg/h` : "—",
        color: "text-emerald-600 dark:text-emerald-400"
      },
      {
        label: "ST-4 + ST-5 Flow (Avg / Peak)",
        val: flowPoints.length ? `${formatIdNum(avg(stVals), 1)} / ${formatIdNum(peak(stVals), 1)} kg/h` : "—",
        color: "text-amber-600 dark:text-amber-400"
      }
    ];
  }, [flowPoints, flowView, isEn]);

  // ── Chart 1 (Row 3 Right): Daily Steam Trend per Month ──
  const dailyBuckets = distSummary?.monthlyDaily?.days ?? [];
  const hasMonthlyDailyDb = Boolean(distSummary?.monthlyDaily?.hasData);
  const activeDaysInMonth = distSummary?.monthlyDaily?.activeDays ?? 0;
  const selectedMonthB5Ton = hasMonthlyDailyDb ? distSummary!.monthlyDaily.totalMonthB5Ton : null;
  const dailyAvgTon = useMemo(() => {
    if (!hasMonthlyDailyDb || activeDaysInMonth === 0 || selectedMonthB5Ton === null) return null;
    return Number((selectedMonthB5Ton / activeDaysInMonth).toFixed(2));
  }, [hasMonthlyDailyDb, activeDaysInMonth, selectedMonthB5Ton]);

  const dailyTrendData = useMemo<ChartData<"line"> | null>(() => {
    if (!hasMonthlyDailyDb || dailyBuckets.length === 0) return null;
    const labels = dailyBuckets.map((d) => d.dayLabel);
    const mask = (v: number, d: SteamDailyBucket) => (d.date > todayIso || !d.hasData ? null : v);

    if (trendMode === "byAsset") {
      return {
        labels,
        datasets: [
          {
            label: "ST-4 (ton)",
            data: dailyBuckets.map((d) => mask(d.st4Ton, d)),
            borderColor: "#0284c7",
            backgroundColor: "rgba(2, 132, 199, 0.14)",
            borderWidth: 2,
            tension: 0.3,
            spanGaps: false,
            pointRadius: 2.5
          },
          {
            label: "ST-5 (ton)",
            data: dailyBuckets.map((d) => mask(d.st5Ton, d)),
            borderColor: "#0ea5e9",
            backgroundColor: "rgba(14, 165, 233, 0.12)",
            borderWidth: 2,
            tension: 0.3,
            spanGaps: false,
            pointRadius: 2.5
          },
          {
            label: "WT (ton)",
            data: dailyBuckets.map((d) => mask(d.wtTon, d)),
            borderColor: "#10b981",
            backgroundColor: "rgba(16, 185, 129, 0.12)",
            borderWidth: 2,
            tension: 0.3,
            spanGaps: false,
            pointRadius: 2.5
          },
          {
            label: "Hot Loop (ton)",
            data: dailyBuckets.map((d) => mask(d.hotLoopTon, d)),
            borderColor: "#f97316",
            backgroundColor: "rgba(249, 115, 22, 0.12)",
            borderWidth: 2,
            tension: 0.3,
            spanGaps: false,
            pointRadius: 2.5
          }
        ]
      };
    }

    return {
      labels,
      datasets: [
        {
          label: isEn ? "Boiler-5 Output (ton)" : "Produksi Boiler-5 (ton)",
          data: dailyBuckets.map((d) => mask(d.b5Ton, d)),
          borderColor: "#0284c7",
          backgroundColor: isDark ? "rgba(2, 132, 199, 0.16)" : "rgba(2, 132, 199, 0.12)",
          borderWidth: 2.5,
          fill: true,
          tension: 0.3,
          spanGaps: false,
          pointRadius: 3
        },
        {
          label: isEn ? "Total Distributed (ton)" : "Total Distribusi (ton)",
          data: dailyBuckets.map((d) => mask(d.usageTon, d)),
          borderColor: "#10b981",
          backgroundColor: "rgba(16, 185, 129, 0.10)",
          borderWidth: 2.2,
          tension: 0.3,
          spanGaps: false,
          pointRadius: 2.5
        }
      ]
    };
  }, [hasMonthlyDailyDb, dailyBuckets, trendMode, todayIso, isEn, isDark]);

  const dailyTrendOptions = useMemo<ChartOptions<"line">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          position: "top",
          labels: {
            usePointStyle: true,
            boxWidth: 8,
            color: isDark ? "#cbd5e1" : "#334155",
            font: { size: 11, weight: "bold" }
          }
        },
        tooltip: {
          enabled: false,
          external: externalTooltipHandler,
          callbacks: {
            title: (items) => `${isEn ? "Day" : "Tanggal"} ${items[0]?.label || ""} (${selectedMonth})`,
            label: (ctx) => {
              if (ctx.raw === null || ctx.raw === undefined) return "";
              return `${ctx.dataset.label}: ${formatIdNum(Number(ctx.parsed.y ?? 0), 2)} ton`;
            }
          }
        }
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: { color: isDark ? "#94a3b8" : "#64748b", font: { size: 10.5, weight: "bold" } }
        },
        y: {
          beginAtZero: true,
          grid: { color: isDark ? "rgba(51, 65, 85, 0.3)" : "rgba(148, 163, 184, 0.18)" },
          ticks: { color: isDark ? "#94a3b8" : "#64748b", font: { size: 10.5, weight: "bold" } },
          title: {
            display: true,
            text: isEn ? "Daily Steam (ton)" : "Steam Harian (ton)",
            color: isDark ? "#94a3b8" : "#64748b",
            font: { size: 10.5, weight: "bold" }
          }
        }
      }
    }),
    [isDark, isEn, selectedMonth, externalTooltipHandler]
  );

  // ── Chart 2 (Row 4): YTD Monthly Bar & Asset Share Doughnut ──
  const ytdMonths = distSummary?.ytdMonthly?.months ?? [];
  const hasYtdMonthlyDb = Boolean(distSummary?.ytdMonthly?.hasData);
  const ytdB5Ton = hasYtdMonthlyDb ? distSummary!.ytdMonthly.b5YtdTon : null;
  const ytdUsageTon = hasYtdMonthlyDb ? distSummary!.ytdMonthly.usageYtdTon : null;

  const ytdMonthlyBarData = useMemo<ChartData<"bar"> | null>(() => {
    if (!hasYtdMonthlyDb || ytdMonths.length === 0) return null;
    const labels = isEn ? MONTH_LABELS_EN : MONTH_LABELS_ID;
    const mask = (v: number, m: SteamMonthlyBucket) => (m.hasData ? v : null);
    return {
      labels,
      datasets: [
        {
          label: "ST-4 (ton)",
          data: ytdMonths.map((m) => mask(m.st4Ton, m)),
          backgroundColor: "#0284c7",
          borderRadius: 4,
          stack: "usage"
        },
        {
          label: "ST-5 (ton)",
          data: ytdMonths.map((m) => mask(m.st5Ton, m)),
          backgroundColor: "#0ea5e9",
          borderRadius: 4,
          stack: "usage"
        },
        {
          label: "WT (ton)",
          data: ytdMonths.map((m) => mask(m.wtTon, m)),
          backgroundColor: "#10b981",
          borderRadius: 4,
          stack: "usage"
        },
        {
          label: "Hot Loop (ton)",
          data: ytdMonths.map((m) => mask(m.hotLoopTon, m)),
          backgroundColor: "#f97316",
          borderRadius: 4,
          stack: "usage"
        }
      ]
    };
  }, [hasYtdMonthlyDb, ytdMonths, isEn]);

  const ytdMonthlyBarOptions = useMemo<ChartOptions<"bar">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          position: "top",
          labels: {
            usePointStyle: true,
            boxWidth: 8,
            color: isDark ? "#cbd5e1" : "#334155",
            font: { size: 11, weight: "bold" }
          }
        },
        tooltip: {
          enabled: false,
          external: externalTooltipHandler,
          callbacks: {
            title: (items) => `${items[0]?.label || ""} ${selectedYear}`,
            label: (ctx) => {
              if (ctx.raw === null || ctx.raw === undefined) return "";
              return `${ctx.dataset.label}: ${formatIdNum(Number(ctx.parsed.y ?? 0), 2)} ton`;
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
            text: isEn ? "Monthly Steam (ton)" : "Total Steam Bulanan (ton)",
            color: isDark ? "#94a3b8" : "#64748b",
            font: { size: 10.5, weight: "bold" }
          }
        }
      }
    }),
    [isDark, isEn, selectedYear, externalTooltipHandler]
  );

  const ytdDonutData = useMemo<ChartData<"doughnut"> | null>(() => {
    if (!hasYtdMonthlyDb || ytdUsageTon === null || ytdUsageTon <= 0) return null;
    const y = distSummary!.ytdMonthly;
    const slices = [
      { label: "ST-4 Steam", val: y.st4YtdTon, color: "#0284c7" },
      { label: "ST-5 Steam", val: y.st5YtdTon, color: "#0ea5e9" },
      { label: "WT Steam", val: y.wtYtdTon, color: "#10b981" },
      { label: "Hot Loop", val: y.hotLoopYtdTon, color: "#f97316" }
    ].filter((s) => s.val > 0);
    if (slices.length === 0) return null;
    return {
      labels: slices.map((s) => s.label),
      datasets: [
        {
          data: slices.map((s) => s.val),
          backgroundColor: slices.map((s) => s.color),
          borderColor: isDark ? "#0f172a" : "#ffffff",
          borderWidth: 2.5,
          hoverOffset: 5
        }
      ]
    };
  }, [hasYtdMonthlyDb, ytdUsageTon, distSummary, isDark]);

  const ytdDonutOptions = useMemo<ChartOptions<"doughnut">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      cutout: "65%",
      plugins: {
        legend: { display: false },
        tooltip: {
          enabled: false,
          external: externalTooltipHandler,
          callbacks: {
            title: (items) => `${items[0]?.label || ""} · YTD ${selectedYear}`,
            label: (ctx) => {
              const val = Number(ctx.parsed ?? 0);
              const pct = ytdUsageTon && ytdUsageTon > 0 ? (val / ytdUsageTon) * 100 : 0;
              return `${formatIdNum(val, 2)} ton (${formatIdNum(pct, 1)}%)`;
            }
          }
        }
      }
    }),
    [selectedYear, ytdUsageTon, externalTooltipHandler]
  );

  // ── Main P&ID Steam Distribution Diagram (matches GasDistribution geometry & style) ──
  const renderDistributionDiagram = (scalePct = 100) => {
    const scale = scalePct / 100;
    const dropCenters = [536, 733, 931, 1128];
    const mainPipePath = "M346 192 H372 Q382 192 382 182 V116 Q382 106 392 106 H1148";

    return (
      <div className="overflow-x-auto scrollbar-thin">
        <div className="min-w-[1260px] flex justify-center rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-5">
          <div
            className="mx-auto w-fit transition-transform duration-150 origin-top"
            style={
              scale !== 1
                ? { transform: `scale(${scale})`, marginBottom: `${Math.max(0, (scale - 1) * 470)}px` }
                : undefined
            }
          >
            <div className="relative w-[1220px] h-[464px]">
              {/* UNIFIED SVG PIPING LAYER (Steam Sky/Cyan Insulated Pipe Palette) */}
              <svg
                className="absolute inset-0 w-[1220px] h-[464px] pointer-events-none"
                viewBox="0 0 1220 464"
                fill="none"
              >
                {/* 1. Vertical Branch Drops */}
                {dropCenters.map((cx, idx) => {
                  const isOpen = branchCards[idx]?.valveState === "OPEN";
                  return (
                    <g key={`drop-base-${cx}`}>
                      <line
                        x1={cx}
                        y1={106}
                        x2={cx}
                        y2={188}
                        stroke={isOpen ? "#0369a1" : "#94a3b8"}
                        strokeWidth="10"
                      />
                      <line
                        x1={cx}
                        y1={106}
                        x2={cx}
                        y2={188}
                        stroke={isOpen ? "#38bdf8" : "#cbd5e1"}
                        strokeWidth="6"
                      />
                    </g>
                  );
                })}

                {/* 2. Inlet Pipe from Boiler-5 Steam Source to Separator */}
                <line x1="284" y1="192" x2="322" y2="192" stroke="#0369a1" strokeWidth="13" />
                <line x1="284" y1="192" x2="322" y2="192" stroke="#38bdf8" strokeWidth="9" />
                <line x1="284" y1="190" x2="322" y2="190" stroke="#bae6fd" strokeWidth="2" strokeOpacity="0.75" />
                <rect x="286" y="182" width="4" height="20" rx="1.2" fill="#075985" />
                <rect x="315" y="182" width="4" height="20" rx="1.2" fill="#075985" />
                <path d="M298 189 L306 192 L298 195 Z" fill="#ffffff" fillOpacity="0.9" />

                {/* 3. Continuous Overhead Steam Header */}
                <path
                  d={mainPipePath}
                  stroke="#0369a1"
                  strokeWidth="13"
                  strokeLinecap="butt"
                  strokeLinejoin="round"
                />
                <path
                  d={mainPipePath}
                  stroke="#38bdf8"
                  strokeWidth="9"
                  strokeLinecap="butt"
                  strokeLinejoin="round"
                />
                <path
                  d={mainPipePath}
                  stroke="#bae6fd"
                  strokeWidth="2"
                  strokeOpacity="0.7"
                  strokeLinejoin="round"
                />

                {/* T-Junction Inner Fill for OPEN Branches */}
                {dropCenters.map((cx, idx) => {
                  const isOpen = branchCards[idx]?.valveState === "OPEN";
                  if (!isOpen) return null;
                  return (
                    <line
                      key={`drop-open-${cx}`}
                      x1={cx}
                      y1={106}
                      x2={cx}
                      y2={188}
                      stroke="#38bdf8"
                      strokeWidth="6"
                    />
                  );
                })}

                {/* Header End-Cap Flange */}
                <rect x="1146" y="96" width="6" height="20" rx="2" fill="#0369a1" stroke="#0c4a6e" strokeWidth="1.2" />

                {/* Flow Direction Arrows */}
                <path d="M629 103.2 L638 106 L629 108.8 Z" fill="#ffffff" fillOpacity="0.9" />
                <path d="M827 103.2 L836 106 L827 108.8 Z" fill="#ffffff" fillOpacity="0.9" />
                <path d="M1024 103.2 L1033 106 L1024 108.8 Z" fill="#ffffff" fillOpacity="0.9" />

                {/* 4. Steam Separator / Moisture Trap */}
                <rect x="322" y="162" width="24" height="60" rx="9" fill="#cbd5e1" stroke="#475569" strokeWidth="1.6" />
                <rect x="327" y="168" width="6" height="46" rx="3" fill="#f8fafc" opacity="0.75" />
                <rect x="319" y="178" width="30" height="4" rx="1.5" fill="#64748b" />
                <rect x="319" y="204" width="30" height="4" rx="1.5" fill="#64748b" />
                <rect x="330" y="222" width="8" height="10" rx="1.5" fill="#64748b" />
                <rect x="347" y="182" width="4" height="20" rx="1.2" fill="#075985" />

                {/* 5. PT-HDR Pressure Transmitter */}
                <line x1="454" y1="62" x2="454" y2="71" stroke="#0284c7" strokeWidth="2.2" strokeDasharray="3 2" />
                <line x1="454" y1="89" x2="454" y2="97" stroke="#475569" strokeWidth="3.2" />
                <rect x="447" y="95" width="14" height="6" rx="1.5" fill="#64748b" stroke="#334155" strokeWidth="1.1" />
                <circle cx="454" cy="80" r="9.5" fill="#0ea5e9" stroke="#0369a1" strokeWidth="1.6" />
                <text x="454" y="83" textAnchor="middle" fill="#ffffff" fontSize="8.5" fontWeight="800">
                  PT
                </text>

                {/* 6. Motorized Isolation Valves (XV-301..304) */}
                {dropCenters.map((cx, idx) => {
                  const vState = branchCards[idx]?.valveState;
                  const isOpen = vState === "OPEN";
                  return (
                    <g key={`valve-${cx}`}>
                      <rect
                        x={cx - 13}
                        y={136}
                        width="26"
                        height="20"
                        rx="4.5"
                        fill="#e2e8f0"
                        stroke="#475569"
                        strokeWidth="1.4"
                      />
                      <circle
                        cx={cx}
                        cy={146}
                        r="5"
                        fill={isOpen ? "#10b981" : vState === "NO API" ? "#f43f5e" : "#64748b"}
                      />
                    </g>
                  );
                })}
              </svg>

              {/* LEFT: Boiler-5 Steam Source Card */}
              <div className="absolute left-0 top-[96px] w-[286px] z-10">
                <div className="rounded-2xl border-2 border-sky-400/75 dark:border-sky-700/70 bg-white dark:bg-slate-900 shadow-md overflow-hidden">
                  <div className="px-3.5 h-[54px] flex flex-col justify-center bg-gradient-to-r from-sky-700 to-cyan-600 dark:from-sky-950 dark:to-slate-900 text-center border-b border-sky-500/40 dark:border-sky-800/60">
                    <div className="text-sm leading-4 font-extrabold text-white tracking-wide uppercase">
                      Boiler-5 Steam
                    </div>
                    <div className="text-[11px] leading-4 font-semibold text-sky-100/90">
                      {isEn ? "Main Steam Source (Fact-2)" : "Sumber Utama Steam (Fact-2)"}
                    </div>
                  </div>

                  <div className="pt-[10px] pb-[8px] bg-slate-50/80 dark:bg-slate-950/60 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-center">
                    <svg className="w-full h-[56px]" viewBox="0 0 282 56" fill="none">
                      <rect x="0" y="25" width="282" height="10" fill="#0284c7" stroke="#0369a1" strokeWidth="1.2" />
                      <line x1="0" y1="27.5" x2="282" y2="27.5" stroke="#bae6fd" strokeWidth="1.6" strokeOpacity="0.7" />
                      <path d="M18 30H34" stroke="#ffffff" strokeWidth="2.4" strokeLinecap="round" />
                      <path d="M31 26L39 30L31 34Z" fill="#ffffff" />
                      <rect x="58" y="20" width="5" height="20" rx="1.5" fill="#0369a1" stroke="#075985" strokeWidth="1" />
                      <rect x="216" y="20" width="5" height="20" rx="1.5" fill="#0369a1" stroke="#075985" strokeWidth="1" />
                      <rect x="116" y="15" width="40" height="28" rx="6" fill="#38bdf8" stroke="#0284c7" strokeWidth="1.4" />
                      <rect x="132" y="5" width="8" height="12" rx="2" fill="#0284c7" />
                      <rect x="118" y="2" width="36" height="5" rx="2.5" fill="#7dd3fc" stroke="#0369a1" strokeWidth="1" />
                      <circle cx="174" cy="13" r="7" fill="#0f172a" stroke="#38bdf8" strokeWidth="2" />
                      <path d="M174 13l3.5-3" stroke="#bae6fd" strokeWidth="1.6" strokeLinecap="round" />
                      <rect x="172.5" y="20" width="3" height="8" fill="#0284c7" />
                    </svg>
                  </div>

                  <div className="p-3.5 space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-500 dark:text-slate-400">Steam Flow B5</span>
                      <span
                        className={`font-mono font-extrabold ${
                          plcOnline && liveSteamFlowB5Kgh !== null ? "text-emerald-600 dark:text-emerald-400" : "text-slate-400"
                        }`}
                      >
                        {plcOnline && liveSteamFlowB5Kgh !== null ? `${formatIdNum(liveSteamFlowB5Kgh, 1)} kg/h` : "—"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-500 dark:text-slate-400">Totalizer B5</span>
                      <span
                        className={`font-mono font-extrabold ${
                          totalizerB5Ton !== null ? "text-sky-600 dark:text-sky-400" : "text-slate-400"
                        }`}
                      >
                        {totalizerB5Ton !== null ? `${formatIdNum(totalizerB5Ton, 1)} ton` : "—"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-500 dark:text-slate-400">
                        {isEn ? "Steam Press" : "Tekanan Steam"}
                      </span>
                      <span
                        className={`font-mono font-extrabold ${
                          plcOnline && liveSteamPressB5Bar !== null ? "text-slate-900 dark:text-slate-100" : "text-slate-400"
                        }`}
                      >
                        {plcOnline && liveSteamPressB5Bar !== null ? `${formatIdNum(liveSteamPressB5Bar, 2)} bar` : "—"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-500 dark:text-slate-400">
                        {isEn ? "Steam Temp" : "Suhu Steam"}
                      </span>
                      <span
                        className={`font-mono font-extrabold ${
                          plcOnline && liveSteamTempB5C !== null ? "text-slate-900 dark:text-slate-100" : "text-slate-400"
                        }`}
                      >
                        {plcOnline && liveSteamTempB5C !== null ? `${formatIdNum(liveSteamTempB5C, 1)} °C` : "—"}
                      </span>
                    </div>
                    <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-500 dark:text-slate-400">Status Boiler-5</span>
                      <span
                        className={`px-2 py-0.5 rounded-md text-[10.5px] font-extrabold border ${
                          !plcOnline
                            ? "bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/30"
                            : liveBoiler5Running
                              ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                              : "bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-600"
                        }`}
                      >
                        {!plcOnline ? "No API" : liveBoiler5Running ? "RUN" : "STANDBY"}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* PT-HDR Pressure Header Badge */}
              <div className="absolute left-[382px] top-0 w-[144px] z-10">
                <div className="rounded-xl border border-slate-200 dark:border-sky-600/70 bg-white dark:bg-slate-900 px-3 py-1.5 shadow-sm text-center">
                  <div className="flex items-center justify-center gap-1.5">
                    <span className="text-xs font-extrabold text-slate-900 dark:text-slate-200">PT-HDR</span>
                    <span
                      className={`w-2 h-2 rounded-full ${
                        plcOnline && liveHeaderPressBar !== null ? "bg-emerald-500 animate-pulse" : "bg-rose-500"
                      }`}
                    />
                  </div>
                  <div className="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400 leading-tight">
                    Header Steam
                  </div>
                  <div
                    className={`mt-0.5 font-mono text-base font-extrabold leading-tight ${
                      plcOnline && liveHeaderPressBar !== null ? "text-emerald-600 dark:text-emerald-400" : "text-slate-400"
                    }`}
                  >
                    {plcOnline && liveHeaderPressBar !== null ? `${formatIdNum(liveHeaderPressBar, 2)} bar` : "—"}
                  </div>
                </div>
              </div>

              {/* Overhead Steam Header Label Pill */}
              <div className="absolute left-[780px] top-[66px] z-10 pointer-events-none">
                <span className="inline-flex items-center gap-1 px-3 py-0.5 rounded-full bg-sky-100/95 dark:bg-sky-500/20 border border-sky-400/75 dark:border-sky-500/40 text-[11px] font-extrabold tracking-wider text-sky-800 dark:text-sky-300 uppercase shadow-xs">
                  Steam Header
                </span>
              </div>

              {/* Valve Tags & Status Badges */}
              <div className="absolute left-[444px] top-[127px] w-[776px] grid grid-cols-4 gap-3.5 pointer-events-none z-10">
                {branchCards.map((eq) => (
                  <div key={eq.id} className="flex items-center justify-end pr-1">
                    <div className="flex flex-col items-end gap-0.5">
                      <span className="text-[10.5px] font-mono font-bold text-slate-600 dark:text-slate-400">
                        {eq.valveTag}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-extrabold tracking-wider ${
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

              {/* RIGHT: 4 Steam Distribution Branch Cards */}
              <div className="absolute left-[444px] top-[186px] w-[776px] grid grid-cols-4 gap-3.5 z-10">
                {branchCards.map((eq) => {
                  const isRun = eq.status === "RUN";
                  const isNoApi = eq.status === "NO API";
                  return (
                    <div
                      key={eq.id}
                      className={`rounded-2xl border bg-white dark:bg-slate-900 shadow-sm overflow-hidden flex flex-col ${
                        isRun
                          ? "border-sky-400/80 dark:border-sky-700/70"
                          : "border-slate-200 dark:border-slate-700"
                      }`}
                    >
                      <div className="px-3 py-2.5 bg-slate-50/90 dark:bg-slate-800/80 border-b border-slate-200/80 dark:border-slate-700">
                        <div className="text-xs font-extrabold text-slate-900 dark:text-white leading-tight truncate">
                          {eq.name}
                        </div>
                        <div className="mt-1 flex items-center justify-between gap-1">
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-extrabold bg-sky-500/12 text-sky-700 dark:text-sky-300 border border-sky-500/30">
                            {eq.factory}
                          </span>
                          <span
                            className={`text-[10px] font-extrabold ${
                              eq.isLive ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"
                            }`}
                          >
                            {eq.isLive ? "• LIVE PLC" : "• No API"}
                          </span>
                        </div>
                      </div>

                      <div className="px-3 py-2 flex items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800/80">
                        <div className="w-12 h-9 rounded-lg bg-slate-100 dark:bg-sky-400/15 border border-slate-200 dark:border-sky-300/40 flex items-center justify-center shrink-0">
                          <svg className="w-8 h-6" viewBox="0 0 36 28" fill="none">
                            <rect x="4" y="6" width="24" height="16" rx="4" fill="#cbd5e1" stroke="#64748b" strokeWidth="1.2" />
                            <path d="M28 10H33V18H28" stroke="#0284c7" strokeWidth="2" />
                            <circle cx="16" cy="14" r="3.2" fill={isRun ? "#10b981" : "#94a3b8"} />
                          </svg>
                        </div>

                        <span
                          className={`px-2.5 py-0.5 rounded-md text-[11px] font-extrabold tracking-wide ${
                            isRun
                              ? "bg-emerald-500 text-white"
                              : isNoApi
                                ? "bg-rose-500/12 text-rose-700 dark:text-rose-300 border border-rose-500/30"
                                : "bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-200"
                          }`}
                        >
                          {isRun ? "▶ RUN" : eq.status}
                        </span>
                      </div>

                      <div className="p-3 space-y-1.5 text-[11.5px] flex-1">
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-slate-500 dark:text-slate-400 font-semibold">Flow (Aktual)</span>
                          <span className={`font-mono font-extrabold ${eq.flowKgh !== null ? "text-slate-900 dark:text-white" : "text-slate-400"}`}>
                            {eq.flowKgh !== null ? `${formatIdNum(eq.flowKgh, 1)} kg/h` : "—"}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-slate-500 dark:text-slate-400 font-semibold">Hari Ini</span>
                          <span className={`font-mono font-bold ${eq.todayTon !== null ? "text-sky-600 dark:text-sky-300" : "text-slate-400"}`}>
                            {eq.todayTon !== null ? `${formatIdNum(eq.todayTon, 2)} ton` : "—"}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-slate-500 dark:text-slate-400 font-semibold">Kontribusi</span>
                          <span className={`font-mono font-bold ${eq.sharePct !== null ? "text-slate-900 dark:text-slate-200" : "text-slate-400"}`}>
                            {eq.sharePct !== null ? `${formatIdNum(eq.sharePct, 1)} %` : "—"}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-slate-500 dark:text-slate-400 font-semibold">Press / Temp</span>
                          <span className={`font-mono font-bold ${eq.pressBar !== null ? "text-slate-900 dark:text-slate-200" : "text-slate-400"}`}>
                            {eq.pressBar !== null ? `${formatIdNum(eq.pressBar, 2)}b` : "—"} / {eq.tempC !== null ? `${formatIdNum(eq.tempC, 0)}°C` : "—"}
                          </span>
                        </div>
                        <div className="pt-1.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-1">
                          <span className="text-slate-500 dark:text-slate-400 font-semibold">Status</span>
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-extrabold ${
                              eq.alarmOk === true
                                ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30"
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
    );
  };

  return (
    <div className="space-y-4 pb-6">
      <div className="mb-1">
        <nav className="inline-flex max-w-full items-center gap-1 overflow-x-auto scrollbar-thin whitespace-nowrap rounded-xl border border-slate-200/80 dark:border-slate-700/80 bg-slate-100/90 dark:bg-slate-800/80 p-1">
          <span className="inline-flex items-center px-4 py-2 rounded-lg bg-sky-600 text-white text-sm font-bold shadow-[0_2px_10px_rgba(2,132,199,0.28)]">
            {isEn ? "Steam Distribution" : "Distribusi Steam"}
          </span>
        </nav>
      </div>

      {/* ── Page Header Banner ── */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 shadow-xs">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-sky-500/15 dark:bg-sky-400/15 border border-sky-500/35 flex items-center justify-center shrink-0">
            <svg className="w-5 h-5 text-sky-600 dark:text-sky-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M8 16c0-2.5 2-3.5 2-6s-2-3.5-2-6M12 18c0-2.5 2-3.5 2-6s-2-3.5-2-6M16 16c0-2.5 2-3.5 2-6s-2-3.5-2-6" />
              <path strokeLinecap="round" d="M4 20h16" />
            </svg>
          </div>
          <div className="min-w-0">
            <h1 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white tracking-wide uppercase">
              STEAM DISTRIBUTION
            </h1>
            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              {isEn
                ? "Industrial Steam Distribution Monitoring · Boiler-5 Source → ST-4, ST-5, WT & Hot Loop"
                : "Monitoring Distribusi Steam Industri · Sumber Boiler-5 → ST-4, ST-5, WT & Hot Loop"}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <GasLiveBadge online={plcOnline} />
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10.5px] font-extrabold border ${
              !plcOnline || liveBoiler5Trouble
                ? "bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/35"
                : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35"
            }`}
          >
            <span className={`w-2 h-2 rounded-full ${!plcOnline || liveBoiler5Trouble ? "bg-rose-500" : "bg-emerald-500"}`} />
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
        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-extrabold text-slate-500 dark:text-slate-400">
              {isEn ? "Steam Flow B5 (Live)" : "Flow Steam B5 (Aktual)"}
            </span>
            <span className={`w-2 h-2 rounded-full ${plcOnline && liveSteamFlowB5Kgh !== null ? "bg-emerald-500 animate-pulse" : "bg-rose-500"}`} />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1">
            <span className={`text-xl font-extrabold font-mono ${plcOnline && liveSteamFlowB5Kgh !== null ? "text-slate-900 dark:text-white" : "text-slate-400"}`}>
              {plcOnline && liveSteamFlowB5Kgh !== null ? formatIdNum(liveSteamFlowB5Kgh, 1) : "—"}
            </span>
            {plcOnline && liveSteamFlowB5Kgh !== null && <span className="text-xs font-bold text-slate-500 dark:text-slate-400">kg/h</span>}
          </div>
          <div className="mt-1 text-[10px] font-bold text-slate-500 dark:text-slate-400">
            {totalBranchFlowKgh !== null ? `Distribusi: ${formatIdNum(totalBranchFlowKgh, 1)} kg/h` : "API Tidak Tersambung"}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-extrabold text-slate-500 dark:text-slate-400">
              {isEn ? "Steam Today (B5)" : "Steam Hari Ini (B5)"}
            </span>
            <span className={`w-2 h-2 rounded-full ${todayB5Ton !== null ? "bg-sky-500" : "bg-rose-500"}`} />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1">
            <span className={`text-xl font-extrabold font-mono ${todayB5Ton !== null ? "text-slate-900 dark:text-white" : "text-slate-400"}`}>
              {todayB5Ton !== null ? formatIdNum(todayB5Ton, 2) : "—"}
            </span>
            {todayB5Ton !== null && <span className="text-xs font-bold text-slate-500 dark:text-slate-400">ton</span>}
          </div>
          <div className="mt-1 text-[10px] font-bold text-slate-500 dark:text-slate-400">
            {todayUsageTon !== null ? `Terdistribusi: ${formatIdNum(todayUsageTon, 2)} ton` : "Tidak Ada Data"}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-extrabold text-slate-500 dark:text-slate-400">
              {isEn ? "Monthly Steam (B5)" : "Steam Bulan Ini (B5)"}
            </span>
            <span className={`w-2 h-2 rounded-full ${thisMonthB5Ton !== null ? "bg-indigo-500" : "bg-rose-500"}`} />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1">
            <span className={`text-xl font-extrabold font-mono ${thisMonthB5Ton !== null ? "text-slate-900 dark:text-white" : "text-slate-400"}`}>
              {thisMonthB5Ton !== null ? formatIdNum(thisMonthB5Ton, 2) : "—"}
            </span>
            {thisMonthB5Ton !== null && <span className="text-xs font-bold text-slate-500 dark:text-slate-400">ton</span>}
          </div>
          <div className="mt-1 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
            {thisMonthB5Ton !== null ? "Akumulasi DB (Boiler-5)" : "Belum Ada Data DB"}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-extrabold text-slate-500 dark:text-slate-400">
              {isEn ? "PLC Steam Totalizer" : "Totalizer Steam PLC"}
            </span>
            <span className={`w-2 h-2 rounded-full ${totalizerB5Ton !== null ? "bg-violet-500" : "bg-rose-500"}`} />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1">
            <span className={`text-lg font-extrabold font-mono truncate ${totalizerB5Ton !== null ? "text-slate-900 dark:text-white" : "text-slate-400"}`}>
              {totalizerB5Ton !== null ? formatIdNum(totalizerB5Ton, 1) : "—"}
            </span>
            {totalizerB5Ton !== null && <span className="text-xs font-bold text-slate-500 dark:text-slate-400 shrink-0">ton</span>}
          </div>
          <div className="mt-1 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
            {totalizerB5Ton !== null ? "Live Register totalSteamB5_5" : "API Tidak Tersambung"}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-extrabold text-slate-500 dark:text-slate-400">
              {isEn ? "Header Pressure" : "Tekanan Header"}
            </span>
            <span className={`w-2 h-2 rounded-full ${plcOnline && liveHeaderPressBar !== null ? "bg-emerald-500 animate-pulse" : "bg-rose-500"}`} />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1">
            <span className={`text-xl font-extrabold font-mono ${plcOnline && liveHeaderPressBar !== null ? "text-sky-600 dark:text-sky-400" : "text-slate-400"}`}>
              {plcOnline && liveHeaderPressBar !== null ? formatIdNum(liveHeaderPressBar, 2) : "—"}
            </span>
            {plcOnline && liveHeaderPressBar !== null && <span className="text-xs font-bold text-slate-500 dark:text-slate-400">bar</span>}
          </div>
          <div className="mt-1 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
            {plcOnline && liveHeaderPressBar !== null
              ? `B5: ${liveSteamTempB5C !== null ? `${formatIdNum(liveSteamTempB5C, 1)} °C` : "—"} · Lvl ${liveBoilerLevelPct !== null ? `${formatIdNum(liveBoilerLevelPct, 0)}%` : "—"}`
              : "API PLC Tidak Tersambung"}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-extrabold text-slate-500 dark:text-slate-400">
              {isEn ? "Steam Balance (Use/Src)" : "Neraca Steam (Use/Src)"}
            </span>
            <span className={`w-2 h-2 rounded-full ${steamBalancePct !== null ? "bg-teal-500" : "bg-rose-500"}`} />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1">
            <span className={`text-xl font-extrabold font-mono ${steamBalancePct !== null ? "text-emerald-600 dark:text-emerald-400" : "text-slate-400"}`}>
              {steamBalancePct !== null ? `${formatIdNum(steamBalancePct, 1)} %` : "—"}
            </span>
          </div>
          <div className="mt-1 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
            {balanceDiffTodayTon !== null
              ? `Selisih: ${formatIdNum(balanceDiffTodayTon, 2)} ton`
              : "Menunggu Data DB"}
          </div>
        </div>
      </div>

      {/* ── Row 2: Main P&ID Steam Distribution Schematic Card ── */}
      <section className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h2 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white tracking-wide">
            {isEn ? "Industrial Steam Distribution P&ID (Realtime)" : "Diagram Distribusi Steam Industri (P&ID Realtime)"}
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

      {/* ── Row 2B: Time-Series Steam Flow Trend (Live Socket.IO + PostgreSQL History) ── */}
      <section className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden">
        <div className="px-4 py-2.5 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <h3 className="text-xs sm:text-sm font-extrabold uppercase tracking-wide text-slate-900 dark:text-slate-100 truncate">
              {isEn ? "Steam Flow Time-Series Trend (Realtime & History)" : "Tren Time-Series Flow Steam (Realtime & Histori)"}
            </h3>
            <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-sky-50 dark:bg-sky-950/60 text-sky-600 dark:text-sky-300 border border-slate-200/80 dark:border-sky-800/60 whitespace-nowrap">
              {flowPoints.length} {isEn ? "points" : "titik"} · Socket.IO + DB
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex flex-wrap rounded-lg border border-slate-200/80 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5 text-[10.5px] font-bold">
              {(
                [
                  { id: "all_flows", label: isEn ? "All Lines (kg/h)" : "Semua Jalur (kg/h)" },
                  { id: "source_vs_dist", label: "B5 vs Distribusi" },
                  { id: "header_pt", label: "Press & Temp" }
                ] as { id: FlowTrendView; label: string }[]
              ).map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => setFlowView(v.id)}
                  className={`px-2 py-0.5 rounded-md cursor-pointer transition ${
                    flowView === v.id
                      ? "bg-sky-600 text-white"
                      : "text-slate-500 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                  }`}
                >
                  {v.label}
                </button>
              ))}
            </div>

            <div className="inline-flex flex-wrap rounded-lg border border-slate-200/80 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5 text-[10.5px] font-bold">
              {(
                [
                  { id: "live", label: "Live" },
                  { id: "1h", label: "1 Jam" },
                  { id: "6h", label: "6 Jam" },
                  { id: "24h", label: "24 Jam" },
                  { id: "7d", label: "7 Hari" }
                ] as { id: FlowTrendRange; label: string }[]
              ).map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setFlowRange(r.id)}
                  className={`px-2 py-0.5 rounded-md cursor-pointer transition ${
                    flowRange === r.id
                      ? "bg-amber-500 text-white"
                      : "text-slate-500 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                  }`}
                >
                  {r.label}
                </button>
              ))}
            </div>

            <GasLiveBadge online={plcOnline} compact />
            {flowPoints.length > 0 && <GasZoomExpandButton onClick={() => setZoomView("flowTrend")} />}
          </div>
        </div>

        <div className="p-4 space-y-3">
          <div className="h-[280px] sm:h-[310px] w-full">
            {flowLoading && flowPoints.length === 0 ? (
              <div className="h-full flex items-center justify-center text-slate-400 font-bold text-xs font-mono">
                {isEn ? "Loading flow time-series..." : "Memuat tren flow time-series..."}
              </div>
            ) : flowPoints.length === 0 ? (
              <GasNoApiEmptyState
                title={isEn ? "No Flow Time-Series Data Yet" : "Belum Ada Data Flow Time-Series"}
                description={
                  isEn
                    ? "Waiting for Boiler-5 / ST-4 / ST-5 / WT / Hot Loop flow telemetry."
                    : "Menunggu data telemetri flow Boiler-5, ST-4, ST-5, WT, dan Hot Loop."
                }
              />
            ) : (
              <Line data={flowTrendData} options={flowTrendOptions} />
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            {flowTrendSummary.map((item, idx) => (
              <div
                key={idx}
                className="rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 px-3 py-2 flex flex-wrap items-center justify-between gap-2"
              >
                <span className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
                  {item.label}
                </span>
                <span className={`font-mono text-xs sm:text-sm font-extrabold ${item.color}`}>
                  {item.val}
                </span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── Row 3: SYMMETRICAL 5/7 SPLIT — Left (Steam Balance + Instrument Status) | Right (Daily Trend per Month) ── */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        <div className="xl:col-span-5 flex flex-col gap-4">
          {/* Card 3A: Neraca Steam */}
          <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs flex flex-col">
            <div className="px-4 py-2.5 rounded-t-2xl border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white">
                {isEn ? "Steam Balance (Source vs Distribution)" : "Neraca Steam (Steam Balance)"}
              </h2>
              <GasLiveBadge online={plcOnline || hasTodayDb} compact />
            </div>

            <div className="px-4 pt-3 pb-4">
              <div className="overflow-x-auto scrollbar-thin">
                <table className="w-full min-w-[380px] text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200/80 dark:border-slate-800 text-[10.5px] uppercase text-slate-500 dark:text-slate-400">
                      <th className="py-2 pr-2 font-extrabold">{isEn ? "Description" : "Uraian"}</th>
                      <th className="py-2 px-2 text-right font-extrabold">Flow (kg/h)</th>
                      <th className="py-2 px-2 text-right font-extrabold">{isEn ? "Today (ton)" : "Hari Ini (ton)"}</th>
                      <th className="py-2 pl-2 text-right font-extrabold">%</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-[11.5px]">
                    <tr className="bg-slate-50/80 dark:bg-slate-800/45 font-bold">
                      <td className="py-2 pr-2 text-slate-900 dark:text-white">
                        Boiler-5 ({isEn ? "Source" : "Sumber"})
                      </td>
                      <td className="py-2 px-2 text-right font-mono text-slate-900 dark:text-white">
                        {plcOnline && liveSteamFlowB5Kgh !== null ? formatIdNum(liveSteamFlowB5Kgh, 1) : "—"}
                      </td>
                      <td className="py-2 px-2 text-right font-mono text-slate-900 dark:text-white">
                        {todayB5Ton !== null ? formatIdNum(todayB5Ton, 2) : "—"}
                      </td>
                      <td className="py-2 pl-2 text-right font-mono text-slate-500 dark:text-slate-300">
                        {todayB5Ton !== null ? "100,0 %" : "—"}
                      </td>
                    </tr>

                    {branchCards.map((eq) => (
                      <tr key={eq.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/35">
                        <td className="py-2 pr-2 font-semibold text-slate-900 dark:text-slate-200">
                          <div className="flex items-center gap-1.5">
                            <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: eq.color }} />
                            <span className="truncate">{eq.shortName}</span>
                            <span className="text-[9px] font-extrabold text-slate-500 dark:text-slate-400">
                              ({eq.factory})
                            </span>
                          </div>
                        </td>
                        <td className="py-2 px-2 text-right font-mono font-bold text-slate-900 dark:text-slate-200">
                          {eq.flowKgh !== null ? formatIdNum(eq.flowKgh, 1) : <span className="text-slate-400">—</span>}
                        </td>
                        <td className="py-2 px-2 text-right font-mono font-bold text-sky-600 dark:text-sky-300">
                          {eq.todayTon !== null ? formatIdNum(eq.todayTon, 2) : <span className="text-slate-400">—</span>}
                        </td>
                        <td className="py-2 pl-2 text-right font-mono font-bold text-slate-500 dark:text-slate-300">
                          {eq.sharePct !== null ? `${formatIdNum(eq.sharePct, 1)} %` : <span className="text-slate-400">—</span>}
                        </td>
                      </tr>
                    ))}

                    <tr className="bg-slate-50 dark:bg-slate-800/60 font-extrabold">
                      <td className="py-2 pr-2 text-slate-900 dark:text-white">
                        {isEn ? "Total Distributed" : "Total Terdistribusi"}
                      </td>
                      <td className="py-2 px-2 text-right font-mono text-slate-900 dark:text-white">
                        {totalBranchFlowKgh !== null ? formatIdNum(totalBranchFlowKgh, 1) : "—"}
                      </td>
                      <td className="py-2 px-2 text-right font-mono text-slate-900 dark:text-white">
                        {todayUsageTon !== null ? formatIdNum(todayUsageTon, 2) : "—"}
                      </td>
                      <td className="py-2 pl-2 text-right font-mono text-slate-900 dark:text-white">
                        {steamBalancePct !== null ? `${formatIdNum(steamBalancePct, 1)} %` : "—"}
                      </td>
                    </tr>

                    <tr className="bg-sky-500/12 dark:bg-sky-500/15 font-extrabold text-sky-800 dark:text-sky-300">
                      <td className="py-2 pr-2 pl-2 rounded-bl-lg">
                        {isEn ? "Difference (Source − Use)" : "Selisih (Source − Use)"}
                      </td>
                      <td className="py-2 px-2 text-right font-mono">—</td>
                      <td className="py-2 px-2 text-right font-mono">
                        {balanceDiffTodayTon !== null ? formatIdNum(balanceDiffTodayTon, 2) : "—"}
                      </td>
                      <td className="py-2 pl-2 pr-2 text-right font-mono rounded-br-lg">
                        {balanceDiffPct !== null ? `${formatIdNum(balanceDiffPct, 1)} %` : "—"}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Card 3B: Status Komunikasi Instrumen */}
          <div className="flex-auto rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs flex flex-col justify-between">
            <div className="px-4 py-2.5 rounded-t-2xl border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white">
                {isEn ? "Instrument Communication Status" : "Status Komunikasi Instrumen"}
              </h2>
              <GasLiveBadge online={plcOnline} compact />
            </div>

            <div className="px-4 pt-3 pb-3 flex-auto">
              <div className="overflow-x-auto scrollbar-thin">
                <table className="w-full min-w-[340px] text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200/80 dark:border-slate-800 text-[10.5px] uppercase text-slate-500 dark:text-slate-400">
                      <th className="py-2 pr-3 font-extrabold w-[46%]">{isEn ? "Instrument" : "Instrumen"}</th>
                      <th className="py-2 pl-2 text-right font-extrabold w-[28%]">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-[11.5px]">
                    {instrumentRows.map((row) => (
                      <tr className="hover:bg-slate-50/70 dark:hover:bg-slate-800/35">
                        <td className="py-2 pr-3 font-semibold text-slate-900 dark:text-slate-200 whitespace-nowrap">
                          {row.name}
                        </td>
                        <td className="py-2 pl-2 text-right whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold border ${
                              row.online
                                ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35"
                                : "bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/35"
                            }`}
                          >
                            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${row.online ? "bg-emerald-500 animate-pulse" : "bg-rose-500"}`} />
                            {row.online ? "Online" : "Offline"}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="px-4 py-2 rounded-b-2xl border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 flex flex-wrap items-center justify-between gap-2 text-[10.5px] font-bold">
              <span className="text-emerald-700 dark:text-emerald-400">
                Online: {instrumentRows.filter((r) => r.online).length}/{instrumentRows.length} {isEn ? "Instruments" : "Instrumen"}
              </span>
              <span className="text-rose-600 dark:text-rose-400">
                Offline: {instrumentRows.filter((r) => !r.online).length}/{instrumentRows.length}
              </span>
            </div>
          </div>
        </div>

        {/* RIGHT (7 cols): Steam Consumption Trend (Daily / Month) */}
        <div className="xl:col-span-7 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <h3 className="text-xs sm:text-sm font-extrabold uppercase tracking-wide text-slate-900 dark:text-slate-100 truncate">
                {isEn ? "Steam Distribution Trend (Daily / Month)" : "Tren Distribusi Steam (Per Hari / Bulan)"}
              </h3>
              <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-sky-50 dark:bg-sky-950/60 text-sky-600 dark:text-sky-300 border border-slate-200/80 dark:border-sky-800/60 whitespace-nowrap">
                {isEn ? "Daily • 1 Month Range" : "Per Hari • Range 1 Bulan"}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <div className="inline-flex rounded-lg border border-slate-200/80 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5 text-[10.5px] font-bold">
                <button
                  type="button"
                  onClick={() => setTrendMode("summary")}
                  className={`px-2 py-0.5 rounded-md cursor-pointer transition ${
                    trendMode === "summary"
                      ? "bg-sky-600 text-white"
                      : "text-slate-500 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                  }`}
                >
                  Source & Total
                </button>
                <button
                  type="button"
                  onClick={() => setTrendMode("byAsset")}
                  className={`px-2 py-0.5 rounded-md cursor-pointer transition ${
                    trendMode === "byAsset"
                      ? "bg-sky-600 text-white"
                      : "text-slate-500 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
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
                className="rounded-lg border border-slate-200/80 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-0.5 text-[11px] font-mono font-bold text-slate-900 dark:text-white focus:border-sky-600 focus:outline-none"
              />
              <GasLiveBadge online={hasMonthlyDailyDb} compact />
              {dailyTrendData && <GasZoomExpandButton onClick={() => setZoomView("trend")} />}
            </div>
          </div>

          <div className="p-4 flex-1 flex flex-col justify-between gap-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 px-3 py-2">
                <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
                  {isEn ? `Total (${selectedMonth})` : `Total Bulan (${selectedMonth})`}
                </div>
                <div className="mt-0.5 font-mono text-sm font-extrabold text-slate-900 dark:text-white">
                  {selectedMonthB5Ton !== null ? `${formatIdNum(selectedMonthB5Ton, 2)} ton` : "—"}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 px-3 py-2">
                <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
                  {isEn ? "Daily Average" : "Rata-Rata Harian"}
                </div>
                <div className="mt-0.5 font-mono text-sm font-extrabold text-sky-600 dark:text-sky-400">
                  {dailyAvgTon !== null ? `${formatIdNum(dailyAvgTon, 2)} ton/hari` : "—"}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 px-3 py-2">
                <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
                  {isEn ? "Days Recorded (DB)" : "Hari Terekam (DB)"}
                </div>
                <div className="mt-0.5 text-xs font-extrabold text-emerald-600 dark:text-emerald-400">
                  {activeDaysInMonth > 0
                    ? `${activeDaysInMonth} / ${distSummary?.monthlyDaily?.daysInMonth ?? 30} ${isEn ? "Days" : "Hari"}`
                    : isEn
                      ? "No Data"
                      : "Tidak Ada Data"}
                </div>
              </div>
            </div>

            <div className="flex-1 min-h-[380px] w-full flex flex-col justify-center">
              {dailyTrendData ? (
                <div className="flex-1 min-h-[380px] w-full">
                  <Line data={dailyTrendData} options={dailyTrendOptions} />
                </div>
              ) : (
                <GasNoApiEmptyState
                  title={isEn ? `No Steam Data for ${selectedMonth}` : `Tidak Ada Data Steam untuk ${selectedMonth}`}
                  description={
                    isEn
                      ? "No daily steam telemetry recorded in PostgreSQL for the selected month."
                      : "Belum ada rekaman steam harian di PostgreSQL untuk bulan yang dipilih."
                  }
                />
              )}
            </div>

            <div className="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400 flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100 dark:border-slate-800">
              <span>
                {isEn
                  ? "Live DB sources: Boiler-5, ST-4, ST-5, WT & Hot Loop."
                  : "Sumber data live DB: Boiler-5, ST-4, ST-5, WT & Hot Loop."}
              </span>
              <span className="font-mono">
                Deaerator: {liveDeaeratorTempC !== null ? `${formatIdNum(liveDeaeratorTempC, 1)} °C` : "—"}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* ── Row 4: FULL-WIDTH TOTAL STEAM CONSUMPTION (YTD) ── */}
      <section className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden">
        <div className="px-4 py-2.5 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <h3 className="text-xs sm:text-sm font-extrabold uppercase tracking-wide text-slate-900 dark:text-slate-100 truncate">
              {isEn ? `Total Steam Distribution (YTD ${selectedYear})` : `Total Distribusi Steam (YTD ${selectedYear})`}
            </h3>
            <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-sky-50 dark:bg-sky-950/60 text-sky-600 dark:text-sky-300 border border-slate-200/80 dark:border-sky-800/60 whitespace-nowrap">
              {isEn ? "Monthly • Yearly Range (YTD)" : "Per Bulan • Range 1 Tahun (YTD)"}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <div className="inline-flex rounded-lg border border-slate-200/80 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5 text-[10.5px] font-bold">
              <button
                type="button"
                onClick={() => setYtdChartMode("monthlyBar")}
                className={`px-2 py-0.5 rounded-md cursor-pointer transition ${
                  ytdChartMode === "monthlyBar"
                    ? "bg-sky-600 text-white"
                    : "text-slate-500 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                }`}
              >
                {isEn ? "Monthly (Jan–Dec)" : "Per Bulan (Jan–Des)"}
              </button>
              <button
                type="button"
                onClick={() => setYtdChartMode("donut")}
                className={`px-2 py-0.5 rounded-md cursor-pointer transition ${
                  ytdChartMode === "donut"
                    ? "bg-sky-600 text-white"
                    : "text-slate-500 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                }`}
              >
                {isEn ? "Share (Donut)" : "Proporsi (Donut)"}
              </button>
            </div>
            <GasLiveBadge online={hasYtdMonthlyDb} compact />
            {hasYtdMonthlyDb && <GasZoomExpandButton onClick={() => setZoomView("ytd")} />}
          </div>
        </div>

        <div className="p-4 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 px-3.5 py-2.5">
              <div className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
                Boiler-5 Source (YTD {selectedYear})
              </div>
              <div className="mt-1 font-mono text-base font-extrabold text-slate-900 dark:text-white">
                {ytdB5Ton !== null ? `${formatIdNum(ytdB5Ton, 2)} ton` : "—"}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 px-3.5 py-2.5">
              <div className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
                Total Distributed (YTD)
              </div>
              <div className="mt-1 font-mono text-base font-extrabold text-sky-600 dark:text-sky-400">
                {ytdUsageTon !== null ? `${formatIdNum(ytdUsageTon, 2)} ton` : "—"}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 px-3.5 py-2.5">
              <div className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
                ST-4 + ST-5 (YTD)
              </div>
              <div className="mt-1 font-mono text-base font-extrabold text-emerald-600 dark:text-emerald-400">
                {hasYtdMonthlyDb
                  ? `${formatIdNum(distSummary!.ytdMonthly.st4YtdTon + distSummary!.ytdMonthly.st5YtdTon, 2)} ton`
                  : "—"}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 px-3.5 py-2.5">
              <div className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
                WT + Hot Loop (YTD)
              </div>
              <div className="mt-1 font-mono text-base font-extrabold text-amber-600 dark:text-amber-400">
                {hasYtdMonthlyDb
                  ? `${formatIdNum(distSummary!.ytdMonthly.wtYtdTon + distSummary!.ytdMonthly.hotLoopYtdTon, 2)} ton`
                  : "—"}
              </div>
            </div>
          </div>

          <div className="h-[300px] w-full">
            {ytdChartMode === "monthlyBar" ? (
              ytdMonthlyBarData ? (
                <Bar data={ytdMonthlyBarData} options={ytdMonthlyBarOptions} />
              ) : (
                <GasNoApiEmptyState />
              )
            ) : ytdDonutData ? (
              <div className="relative h-full w-full flex items-center justify-center">
                <div className="h-[260px] w-[260px]">
                  <Doughnut data={ytdDonutData} options={ytdDonutOptions} />
                </div>
                <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none text-center">
                  <span className="text-xl font-extrabold font-mono text-slate-900 dark:text-white">
                    {formatIdNum(ytdUsageTon ?? 0, 1)}
                  </span>
                  <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400">
                    ton (YTD {selectedYear})
                  </span>
                </div>
              </div>
            ) : (
              <GasNoApiEmptyState />
            )}
          </div>
        </div>
      </section>

      {/* ── Footer Parameter Bar ── */}
      <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-2.5 shadow-xs flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold text-slate-500 dark:text-slate-400">
        <div className="flex flex-wrap items-center gap-3">
          <span>
            Header Press:{" "}
            <span className="font-mono font-extrabold text-slate-900 dark:text-white">
              {liveHeaderPressBar !== null ? `${formatIdNum(liveHeaderPressBar, 2)} bar` : "—"}
            </span>
          </span>
          <span>
            Boiler Press:{" "}
            <span className="font-mono font-extrabold text-slate-900 dark:text-white">
              {liveBoilerPressBar !== null ? `${formatIdNum(liveBoilerPressBar, 2)} bar` : "—"}
            </span>
          </span>
          <span>
            Steam Temp B5:{" "}
            <span className="font-mono font-extrabold text-sky-600 dark:text-sky-400">
              {liveSteamTempB5C !== null ? `${formatIdNum(liveSteamTempB5C, 1)} °C` : "—"}
            </span>
          </span>
          <span>
            {isEn ? "Steam Balance:" : "Neraca Steam:"}{" "}
            <span className="font-mono font-extrabold text-emerald-600 dark:text-emerald-400">
              {steamBalancePct !== null ? `${formatIdNum(steamBalancePct, 1)} %` : "—"}
            </span>
          </span>
        </div>

        <div className="text-[11px] font-mono font-bold text-slate-500 dark:text-slate-400">
          Update Data: {lastUpdatedTs !== null ? `${formatWibTimestamp(lastUpdatedTs)} WIB` : "— (No API)"}
        </div>
      </div>

      {/* ── Zoom Modals ── */}
      <GasZoomModal
        open={zoomView === "diagram"}
        onClose={() => setZoomView(null)}
        title={isEn ? "Industrial Steam Distribution P&ID (Realtime)" : "Diagram Distribusi Steam Industri (P&ID Realtime)"}
        subtitle="Boiler-5 Steam → Separator & PT-HDR → Valves XV-301~304 → ST-4, ST-5, WT & Hot Loop"
        isLive={plcOnline}
        headerExtra={
          <div className="flex items-center gap-1 rounded-lg border border-slate-200/80 dark:border-slate-700 bg-white dark:bg-slate-800 p-0.5">
            {[85, 100, 115, 125].map((pct) => (
              <button
                key={pct}
                type="button"
                onClick={() => setDiagramZoom(pct)}
                className={`px-2 py-0.5 rounded text-[10.5px] font-extrabold transition cursor-pointer ${
                  diagramZoom === pct
                    ? "bg-sky-600 text-white"
                    : "text-slate-500 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700"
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
        open={zoomView === "flowTrend"}
        onClose={() => setZoomView(null)}
        title={isEn ? "Steam Flow Time-Series Trend" : "Tren Time-Series Flow Steam"}
        subtitle={isEn ? "Real-time & historical flow rate (kg/h) across Steam lines" : "Laju alir steam real-time & historis (kg/h) seluruh jalur"}
        isLive={plcOnline}
      >
        {flowPoints.length > 0 && (
          <div className="h-[62vh] min-h-[380px] w-full">
            <Line data={flowTrendData} options={flowTrendOptions} />
          </div>
        )}
      </GasZoomModal>

      <GasZoomModal
        open={zoomView === "trend"}
        onClose={() => setZoomView(null)}
        title={isEn ? `Daily Steam Trend (${selectedMonth})` : `Tren Distribusi Steam Per Hari (${selectedMonth})`}
        subtitle={isEn ? "Daily steam volume (ton/day) from PostgreSQL" : "Volume steam harian (ton/hari) dari PostgreSQL"}
        isLive={hasMonthlyDailyDb}
      >
        {dailyTrendData && (
          <div className="h-[62vh] min-h-[380px] w-full">
            <Line data={dailyTrendData} options={dailyTrendOptions} />
          </div>
        )}
      </GasZoomModal>

      <GasZoomModal
        open={zoomView === "ytd"}
        onClose={() => setZoomView(null)}
        title={isEn ? `Total Steam Distribution (YTD ${selectedYear})` : `Total Distribusi Steam (YTD ${selectedYear})`}
        subtitle={isEn ? "Monthly accumulation (Jan–Dec) & YTD share by line" : "Akumulasi bulanan (Jan–Des) & proporsi YTD per jalur"}
        isLive={hasYtdMonthlyDb}
      >
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-center py-2">
          <div className="lg:col-span-7 h-[380px]">
            {ytdMonthlyBarData && <Bar data={ytdMonthlyBarData} options={ytdMonthlyBarOptions} />}
          </div>
          <div className="lg:col-span-5 relative h-[320px] flex items-center justify-center">
            {ytdDonutData ? (
              <>
                <Doughnut data={ytdDonutData} options={ytdDonutOptions} />
                <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none text-center">
                  <span className="text-2xl font-extrabold font-mono text-slate-900 dark:text-white">
                    {formatIdNum(ytdUsageTon ?? 0, 1)}
                  </span>
                  <span className="text-xs font-bold text-slate-500 dark:text-slate-400">
                    ton (YTD {selectedYear})
                  </span>
                </div>
              </>
            ) : (
              <GasNoApiEmptyState compact />
            )}
          </div>
        </div>
      </GasZoomModal>
    </div>
  );
}
