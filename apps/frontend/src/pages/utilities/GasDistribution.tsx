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
  GasSubNav,
  GasZoomExpandButton,
  GasZoomModal
} from "../../components/gas/GasShared";
import {
  computeGasKFactor,
  computeGasMmbtu,
  DEFAULT_GAS_GHV,
  formatIdNum,
  GAS_TB_C
} from "../../data/gasOverviewData";

const MONTH_LABELS_ID = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
const MONTH_LABELS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

interface BoilerLivePayload {
  online: boolean;
  ts: number;
  gasKFactor?: number;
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

interface BoilerGasDailyBucket {
  date: string;
  dayLabel: string;
  boiler4Nm3: number;
  boiler5Nm3: number;
  fact1Nm3: number;
  fact2Nm3: number;
  totalNm3: number;
  hasData: boolean;
}

interface BoilerGasMonthlyBucket {
  month: string;
  monthIndex: number;
  boiler4Nm3: number;
  boiler5Nm3: number;
  fact1Nm3: number;
  fact2Nm3: number;
  totalNm3: number;
  hasData: boolean;
}

interface BoilerGasDistributionSummary {
  today: {
    date: string;
    boiler4Nm3: number;
    boiler5Nm3: number;
    fact1Nm3: number;
    fact2Nm3: number;
    totalNm3: number;
    hasData: boolean;
  };
  thisMonth: {
    month: string;
    boiler4Nm3: number;
    boiler5Nm3: number;
    fact1Nm3: number;
    fact2Nm3: number;
    totalNm3: number;
    hasData: boolean;
  };
  monthlyDaily: {
    month: string;
    daysInMonth: number;
    activeDays: number;
    totalMonthNm3: number;
    fact1MonthNm3: number;
    fact2MonthNm3: number;
    hasData: boolean;
    days: BoilerGasDailyBucket[];
  };
  ytdMonthly: {
    year: string;
    totalYtdNm3: number;
    fact1YtdNm3: number;
    fact2YtdNm3: number;
    boiler4YtdNm3: number;
    boiler5YtdNm3: number;
    selectedMonthTotalNm3: number;
    hasData: boolean;
    months: BoilerGasMonthlyBucket[];
  };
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
  const [zoomView, setZoomView] = useState<"diagram" | "trend" | "ytd" | null>(null);
  const [diagramZoom, setDiagramZoom] = useState<number>(100);

  // Real PostgreSQL summaries, monthly GHV config & gas analytics (ZERO dummy fallbacks)
  const [analyticsData, setAnalyticsData] = useState<any>(null);
  const [distSummary, setDistSummary] = useState<BoilerGasDistributionSummary | null>(null);
  const [activeGhvBtuScf, setActiveGhvBtuScf] = useState<number>(DEFAULT_GAS_GHV);

  // Live PLC state for Boiler 4, Boiler 5, Pressure Gas, Temp Gas & K Factor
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
  const [liveKFactor, setLiveKFactor] = useState<number | null>(null);
  const [liveCorrectionFactor, setLiveCorrectionFactor] = useState<number | null>(null);

  useEffect(() => {
    getJson<{ data?: { ghvBtuScf?: number } }>("/config/gas-formula")
      .then((res) => {
        const ghv = Number(res?.data?.ghvBtuScf);
        if (Number.isFinite(ghv) && ghv > 0) setActiveGhvBtuScf(ghv);
      })
      .catch(() => {});
  }, []);

  const fetchGasAnalytics = useCallback(() => {
    getJson<{ data: any }>(`/analytics/gas?year=${encodeURIComponent(selectedYear)}`)
      .then((res) => {
        if (res?.data) setAnalyticsData(res.data);
      })
      .catch(() => {});
  }, [selectedYear]);

  const fetchDistSummary = useCallback(() => {
    getJson<{ success: boolean; data: BoilerGasDistributionSummary }>(
      `/config/boiler/distribution-summary?month=${encodeURIComponent(selectedMonth)}&year=${encodeURIComponent(selectedYear)}`
    )
      .then((res) => {
        if (res?.data) setDistSummary(res.data);
      })
      .catch(() => {});
  }, [selectedMonth, selectedYear]);

  useEffect(() => {
    fetchGasAnalytics();
    fetchDistSummary();
    const iv = setInterval(fetchDistSummary, 60_000);
    return () => clearInterval(iv);
  }, [fetchGasAnalytics, fetchDistSummary]);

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
        const kVal =
          typeof payload.gasKFactor === "number" && Number.isFinite(payload.gasKFactor)
            ? payload.gasKFactor
            : computeGasKFactor(pGasRaw);
        if (kVal !== null) setLiveKFactor(kVal);
      }

      if (typeof payload.gasCorrectionFactor === "number" && Number.isFinite(payload.gasCorrectionFactor) && payload.gasCorrectionFactor > 0) {
        setLiveCorrectionFactor(payload.gasCorrectionFactor);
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

    const handleGasConfigUpdate = (payload: any) => {
      const nextGhv = Number(payload?.ghvBtuScf ?? payload?.gasConfig?.ghvBtuScf);
      if (Number.isFinite(nextGhv) && nextGhv > 0) setActiveGhvBtuScf(nextGhv);
    };

    socket.on("boiler5:live", handleBoiler5Live);
    socket.on("gas:update", fetchGasAnalytics);
    socket.on("gas:config_update", handleGasConfigUpdate);
    socket.on("config:update", handleGasConfigUpdate);
    socket.on("connect", handleConnect);
    socket.on("disconnect", handleDisconnect);
    socket.emit("boiler5:subscribe");

    return () => {
      socket.off("boiler5:live", handleBoiler5Live);
      socket.off("gas:update", fetchGasAnalytics);
      socket.off("gas:config_update", handleGasConfigUpdate);
      socket.off("config:update", handleGasConfigUpdate);
      socket.off("connect", handleConnect);
      socket.off("disconnect", handleDisconnect);
    };
  }, [fetchGasAnalytics]);

  // ── Strictly Real Live & DB Telemetry (ZERO dummy fallbacks) ────────────────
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

  const hasTodayDb = Boolean(distSummary?.today?.hasData);
  const hasThisMonthDb = Boolean(distSummary?.thisMonth?.hasData);
  const hasMonthlyDailyDb = Boolean(distSummary?.monthlyDaily?.hasData);
  const hasYtdMonthlyDb = Boolean(distSummary?.ytdMonthly?.hasData);

  const boiler4TodayNm3: number | null = hasTodayDb ? distSummary!.today.boiler4Nm3 : null;
  const boiler5TodayNm3: number | null = hasTodayDb ? distSummary!.today.boiler5Nm3 : null;

  const totalUseFlowNm3h: number | null =
    plcOnline && (boiler4Flow !== null || boiler5Flow !== null)
      ? Number(((boiler4Flow ?? 0) + (boiler5Flow ?? 0)).toFixed(1))
      : null;
  const sourceFlowMmbtuh: number | null =
    totalUseFlowNm3h !== null ? Number(computeGasMmbtu(totalUseFlowNm3h, activeGhvBtuScf).toFixed(2)) : null;

  const totalUseTodayNm3: number | null = hasTodayDb ? distSummary!.today.totalNm3 : null;
  const dbTodaySm3 = Number(analyticsData?.summary?.todaySm3 ?? 0);
  const sourceTodayNm3: number | null = dbTodaySm3 > 0 ? Number(dbTodaySm3.toFixed(1)) : totalUseTodayNm3;
  const sourceTodayMmbtu: number | null =
    sourceTodayNm3 !== null ? Number(computeGasMmbtu(sourceTodayNm3, activeGhvBtuScf).toFixed(1)) : null;

  const dbMonthlySm3 = Number(analyticsData?.summary?.monthlySm3 ?? 0);
  const totalMonthNm3: number | null =
    dbMonthlySm3 > 0
      ? Number(dbMonthlySm3.toFixed(1))
      : hasThisMonthDb
        ? distSummary!.thisMonth.totalNm3
        : null;

  const totalizerKumulatifNm3: number | null =
    plcOnline && (liveBoiler5VbTotal !== null || liveBoiler4VbTotal !== null)
      ? Number(((liveBoiler5VbTotal ?? 0) + (liveBoiler4VbTotal ?? 0)).toFixed(1))
      : null;

  const balanceDiffTodayNm3: number | null =
    dbTodaySm3 > 0 && totalUseTodayNm3 !== null ? Number((dbTodaySm3 - totalUseTodayNm3).toFixed(1)) : null;
  const gasBalancePct: number | null =
    dbTodaySm3 > 0 && totalUseTodayNm3 !== null
      ? Number(Math.min(100, Math.max(0, (totalUseTodayNm3 / dbTodaySm3) * 100)).toFixed(1))
      : null;
  const balanceDiffPct: number | null =
    gasBalancePct !== null ? Number(Math.max(0, 100 - gasBalancePct).toFixed(1)) : null;

  const sharePctToday = (val: number | null): number | null =>
    val !== null && totalUseTodayNm3 !== null && totalUseTodayNm3 > 0
      ? Number(((val / totalUseTodayNm3) * 100).toFixed(1))
      : null;

  const ytdTotalNm3 = hasYtdMonthlyDb ? distSummary!.ytdMonthly.totalYtdNm3 : null;
  const ytdFact1Nm3 = hasYtdMonthlyDb ? distSummary!.ytdMonthly.fact1YtdNm3 : null;
  const ytdFact2Nm3 = hasYtdMonthlyDb ? distSummary!.ytdMonthly.fact2YtdNm3 : null;
  const ytdBoiler4Nm3 = hasYtdMonthlyDb ? distSummary!.ytdMonthly.boiler4YtdNm3 : null;
  const ytdBoiler5Nm3 = hasYtdMonthlyDb ? distSummary!.ytdMonthly.boiler5YtdNm3 : null;
  const selectedMonthTotalNm3 = hasMonthlyDailyDb ? distSummary!.monthlyDaily.totalMonthNm3 : null;
  const activeDaysInMonth = distSummary?.monthlyDaily?.activeDays ?? 0;
  const dailyAvgNm3 =
    selectedMonthTotalNm3 !== null && activeDaysInMonth > 0
      ? Number((selectedMonthTotalNm3 / activeDaysInMonth).toFixed(1))
      : null;

  const sharePctYtd = (val: number | null): number | null =>
    val !== null && ytdTotalNm3 !== null && ytdTotalNm3 > 0
      ? Number(((val / ytdTotalNm3) * 100).toFixed(1))
      : null;

  const yearOptions = useMemo(() => {
    const cur = Number(getWibYearStr());
    return [String(cur), String(cur - 1), String(cur - 2)];
  }, []);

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
        todayNm3: null as number | null,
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
        sharePct: sharePctToday(boiler4TodayNm3),
        inletBar: headerPressureBar,
        alarmText: plcOnline ? "Normal" : "No API",
        alarmOk: plcOnline ? true : null,
        color: "#10b981"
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
        todayNm3: null as number | null,
        sharePct: null as number | null,
        inletBar: null as number | null,
        alarmText: "No API",
        alarmOk: null as boolean | null,
        color: "#14b8a6"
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
        sharePct: sharePctToday(boiler5TodayNm3),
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

  // ── Instrument Communication Table ──────────────────────────────────────────
  const instrumentRows = useMemo(
    () => [
      {
        name: "Flow Meter (PGN Supply)",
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

  // ── Chart 1 (Row 3 Right): Daily Gas Trend across Selected Month (1 day/point, 1 month range) ──
  const dailyTrendData = useMemo(() => {
    if (!hasMonthlyDailyDb || !distSummary?.monthlyDaily) return null;
    const days = distSummary.monthlyDaily.days;
    const labels = days.map((d) => d.dayLabel);

    if (trendMode === "summary") {
      return {
        labels,
        datasets: [
          {
            label: isEn ? "Total Daily" : "Total Harian",
            data: days.map((d) => (d.hasData ? d.totalNm3 : null)),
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
            label: "Fact-1 (Boiler 4)",
            data: days.map((d) => (d.hasData ? d.fact1Nm3 : null)),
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
            label: "Fact-2 (Boiler 5)",
            data: days.map((d) => (d.hasData ? d.fact2Nm3 : null)),
            borderColor: "#f59e0b",
            backgroundColor: "#f59e0b",
            borderWidth: 2,
            pointRadius: 2.4,
            pointHoverRadius: 5,
            pointBackgroundColor: "#f59e0b",
            pointBorderColor: isDark ? "#0f172a" : "#ffffff",
            pointBorderWidth: 1.4,
            tension: 0.3,
            spanGaps: false,
            fill: false
          }
        ]
      };
    }

    // Per Asset view (connected PLC units: Boiler 4 & Boiler 5)
    return {
      labels,
      datasets: [
        {
          label: "Boiler 4 (Fact-1)",
          data: days.map((d) => (d.hasData ? d.boiler4Nm3 : null)),
          borderColor: "#10b981",
          backgroundColor: isDark ? "rgba(16, 185, 129, 0.14)" : "rgba(16, 185, 129, 0.12)",
          borderWidth: 2.2,
          pointRadius: 2.6,
          pointHoverRadius: 5,
          pointBackgroundColor: "#10b981",
          pointBorderColor: isDark ? "#0f172a" : "#ffffff",
          pointBorderWidth: 1.4,
          tension: 0.3,
          spanGaps: false,
          fill: true
        },
        {
          label: "Boiler 5 (Fact-2)",
          data: days.map((d) => (d.hasData ? d.boiler5Nm3 : null)),
          borderColor: "#f59e0b",
          backgroundColor: isDark ? "rgba(245, 158, 11, 0.14)" : "rgba(245, 158, 11, 0.12)",
          borderWidth: 2.2,
          pointRadius: 2.6,
          pointHoverRadius: 5,
          pointBackgroundColor: "#f59e0b",
          pointBorderColor: isDark ? "#0f172a" : "#ffffff",
          pointBorderWidth: 1.4,
          tension: 0.3,
          spanGaps: false,
          fill: true
        }
      ]
    };
  }, [hasMonthlyDailyDb, distSummary, trendMode, isDark, isEn]);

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
              const dayObj = idx !== undefined ? distSummary?.monthlyDaily?.days[idx] : undefined;
              if (!dayObj) return "";
              const isProg = dayObj.date === todayIso;
              return `${isEn ? "Date" : "Tanggal"}: ${dayObj.date}${isProg ? (isEn ? " · Progressive" : " · Berjalan") : ""}`;
            },
            label: (ctx) => {
              if (ctx.raw === null || ctx.raw === undefined) return "";
              const val = Number(ctx.parsed.y ?? 0);
              const mmbtu = computeGasMmbtu(val, activeGhvBtuScf);
              return `${ctx.dataset.label}: ${formatIdNum(val, 1)} Nm³ (${formatIdNum(mmbtu, 2)} MMBTU)`;
            },
            afterBody: (items) => {
              const idx = items[0]?.dataIndex;
              const dayObj = idx !== undefined ? distSummary?.monthlyDaily?.days[idx] : undefined;
              if (!dayObj || !dayObj.hasData) return [];
              const totalMmbtu = computeGasMmbtu(dayObj.totalNm3, activeGhvBtuScf);
              return [
                "────",
                `${isEn ? "Total Energy" : "Konversi Energi"}: ${formatIdNum(totalMmbtu, 2)} MMBTU`,
                `ℹ GHV ${formatIdNum(activeGhvBtuScf, 2)} BTU/SCF`
              ];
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
            text: isEn ? "Consumption (Nm³/day)" : "Konsumsi (Nm³/hari)",
            color: isDark ? "#94a3b8" : "#64748b",
            font: { size: 10.5, weight: "bold" }
          }
        }
      }
    }),
    [isDark, isEn, selectedMonth, distSummary, todayIso, activeGhvBtuScf, externalTooltipHandler]
  );

  // ── Chart 2A (Row 4): Monthly YTD Stacked Bar (Jan–Des, 1 Year Range) ──────
  const ytdMonthlyBarData = useMemo(() => {
    if (!hasYtdMonthlyDb || !distSummary?.ytdMonthly) return null;
    const labels = isEn ? MONTH_LABELS_EN : MONTH_LABELS_ID;
    return {
      labels,
      datasets: [
        {
          label: "Fact-1 (Boiler 4)",
          data: distSummary.ytdMonthly.months.map((m) => (m.hasData ? m.fact1Nm3 : null)),
          backgroundColor: "#10b981",
          borderRadius: 5
        },
        {
          label: "Fact-2 (Boiler 5)",
          data: distSummary.ytdMonthly.months.map((m) => (m.hasData ? m.fact2Nm3 : null)),
          backgroundColor: "#f59e0b",
          borderRadius: 5
        }
      ]
    };
  }, [hasYtdMonthlyDb, distSummary, isEn]);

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
              const val = Number(ctx.parsed.y ?? 0);
              const mmbtu = computeGasMmbtu(val, activeGhvBtuScf);
              return `${ctx.dataset.label}: ${formatIdNum(val, 1)} Nm³ (${formatIdNum(mmbtu, 2)} MMBTU)`;
            },
            afterBody: (items) => {
              const valid = items.filter((it) => it.raw !== null && it.raw !== undefined);
              if (valid.length === 0) return [];
              const total = valid.reduce((acc, it) => acc + Number(it.parsed.y ?? 0), 0);
              const mmbtu = computeGasMmbtu(total, activeGhvBtuScf);
              return [
                "────",
                `Total: ${formatIdNum(total, 1)} Nm³`,
                `${isEn ? "Energy Equiv." : "Konversi Energi"}: ${formatIdNum(mmbtu, 2)} MMBTU`
              ];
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
            text: isEn ? "Monthly Total (Nm³)" : "Total Bulanan (Nm³)",
            color: isDark ? "#94a3b8" : "#64748b",
            font: { size: 10.5, weight: "bold" }
          }
        }
      }
    }),
    [isDark, isEn, selectedYear, activeGhvBtuScf, externalTooltipHandler]
  );

  // ── Chart 2B (Row 4): YTD Asset Consumption Doughnut ────────────────────────
  const hasYtdDonutData = ytdTotalNm3 !== null && ytdTotalNm3 > 0;
  const ytdDonutData = useMemo<ChartData<"doughnut"> | null>(() => {
    if (!hasYtdDonutData) return null;
    const slices = [
      { label: "Boiler 4 (Fact-1)", val: ytdBoiler4Nm3 ?? 0, color: "#10b981" },
      { label: "Boiler 5 (Fact-2)", val: ytdBoiler5Nm3 ?? 0, color: "#f59e0b" }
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
  }, [hasYtdDonutData, ytdBoiler4Nm3, ytdBoiler5Nm3, isDark]);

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
              const pct = sharePctYtd(val) ?? 0;
              return `${isEn ? "Volume" : "Volume"}: ${formatIdNum(val, 1)} Nm³ (${formatIdNum(pct, 1)}%)`;
            },
            afterBody: (items) => {
              const val = Number(items[0]?.parsed ?? 0);
              const mmbtu = computeGasMmbtu(val, activeGhvBtuScf);
              return ["────", `${isEn ? "Energy Equiv." : "Konversi Energi"}: ${formatIdNum(mmbtu, 2)} MMBTU`];
            }
          }
        }
      }
    }),
    [isDark, isEn, ytdTotalNm3, selectedYear, activeGhvBtuScf, externalTooltipHandler]
  );

  // ── Main P&ID Gas Distribution Diagram Renderer (Enlarged Readable Text, ZERO Dummy) ──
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
            {/* Unified P&ID Coordinate Canvas (1220x464) so all pipes, header, valves & PT-101 align seamlessly */}
            <div className="relative w-[1220px] h-[464px]">
              {/* UNIFIED SVG PIPING LAYER: Inlet → Filter → Continuous Riser → Overhead Gas Header → 4 Drops & Valves + PT-101 Header Tap */}
              <svg
                className="absolute inset-0 w-[1220px] h-[464px] pointer-events-none"
                viewBox="0 0 1220 464"
                fill="none"
              >
                {/* 1. Vertical Branch Drops (drawn beneath header first so T-junctions join cleanly) */}
                {dropCenters.map((cx, idx) => {
                  const vState = equipmentCards[idx]?.valveState;
                  const isOpen = vState === "OPEN";
                  return (
                    <g key={`drop-base-${cx}`}>
                      <line
                        x1={cx}
                        y1={106}
                        x2={cx}
                        y2={188}
                        stroke={isOpen ? "#ca8a04" : "#94a3b8"}
                        strokeWidth="10"
                      />
                      <line
                        x1={cx}
                        y1={106}
                        x2={cx}
                        y2={188}
                        stroke={isOpen ? "#facc15" : "#cbd5e1"}
                        strokeWidth="6"
                      />
                    </g>
                  );
                })}

                {/* 2. Inlet Pipe from PGN Supply Right Edge (x=284, y=192) to Industrial Filter (x=322, y=192) */}
                <line x1="284" y1="192" x2="322" y2="192" stroke="#ca8a04" strokeWidth="13" />
                <line x1="284" y1="192" x2="322" y2="192" stroke="#facc15" strokeWidth="9" />
                <line x1="284" y1="190" x2="322" y2="190" stroke="#fef08a" strokeWidth="2" strokeOpacity="0.7" />
                {/* Inlet Flanges */}
                <rect x="286" y="182" width="4" height="20" rx="1.2" fill="#a16207" />
                <rect x="315" y="182" width="4" height="20" rx="1.2" fill="#a16207" />
                {/* Flow arrow on inlet pipe */}
                <path d="M298 189 L306 192 L298 195 Z" fill="#ffffff" fillOpacity="0.9" />

                {/* 3. Continuous Unbroken Yellow Pipe: Filter → Riser → 90° Bend → Overhead Gas Header */}
                <path
                  d={mainPipePath}
                  stroke="#ca8a04"
                  strokeWidth="13"
                  strokeLinecap="butt"
                  strokeLinejoin="round"
                />
                <path
                  d={mainPipePath}
                  stroke="#facc15"
                  strokeWidth="9"
                  strokeLinecap="butt"
                  strokeLinejoin="round"
                />
                <path
                  d={mainPipePath}
                  stroke="#fef08a"
                  strokeWidth="2"
                  strokeOpacity="0.65"
                  strokeLinejoin="round"
                />

                {/* Seamless Yellow T-Junction Inner Fill for OPEN Branches */}
                {dropCenters.map((cx, idx) => {
                  const isOpen = equipmentCards[idx]?.valveState === "OPEN";
                  if (!isOpen) return null;
                  return (
                    <line
                      key={`drop-open-${cx}`}
                      x1={cx}
                      y1={106}
                      x2={cx}
                      y2={188}
                      stroke="#facc15"
                      strokeWidth="6"
                    />
                  );
                })}

                {/* Header End-Cap Flange (right end at x=1148) */}
                <rect x="1146" y="96" width="6" height="20" rx="2" fill="#ca8a04" stroke="#854d0e" strokeWidth="1.2" />

                {/* Subtle White Flow Direction Arrows along Overhead Gas Header */}
                <path d="M629 103.2 L638 106 L629 108.8 Z" fill="#ffffff" fillOpacity="0.9" />
                <path d="M827 103.2 L836 106 L827 108.8 Z" fill="#ffffff" fillOpacity="0.9" />
                <path d="M1024 103.2 L1033 106 L1024 108.8 Z" fill="#ffffff" fillOpacity="0.9" />

                {/* 4. Industrial Gas Filter Vessel centered at (334, 192) */}
                <rect x="322" y="162" width="24" height="60" rx="9" fill="#cbd5e1" stroke="#475569" strokeWidth="1.6" />
                <rect x="327" y="168" width="6" height="46" rx="3" fill="#f8fafc" opacity="0.75" />
                <rect x="319" y="178" width="30" height="4" rx="1.5" fill="#64748b" />
                <rect x="319" y="204" width="30" height="4" rx="1.5" fill="#64748b" />
                <rect x="330" y="222" width="8" height="10" rx="1.5" fill="#64748b" />
                <rect x="347" y="182" width="4" height="20" rx="1.2" fill="#a16207" />

                {/* 5. PT-101 Pressure Transmitter Tapped Directly onto Overhead Gas Header at (454, 106) */}
                <line x1="454" y1="62" x2="454" y2="71" stroke="#0284c7" strokeWidth="2.2" strokeDasharray="3 2" />
                <line x1="454" y1="89" x2="454" y2="97" stroke="#475569" strokeWidth="3.2" />
                <rect x="447" y="95" width="14" height="6" rx="1.5" fill="#64748b" stroke="#334155" strokeWidth="1.1" />
                <circle cx="454" cy="80" r="9.5" fill="#0ea5e9" stroke="#0369a1" strokeWidth="1.6" />
                <text x="454" y="83" textAnchor="middle" fill="#ffffff" fontSize="8.5" fontWeight="800">
                  PT
                </text>

                {/* 6. Motorized Isolation Valves (XV-201..204) on each vertical drop */}
                {dropCenters.map((cx, idx) => {
                  const vState = equipmentCards[idx]?.valveState;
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

              {/* LEFT: PGN Supply Card (aligned so its internal yellow pipe sits at exact y=192) */}
              <div className="absolute left-0 top-[96px] w-[286px] z-10">
                <div className="rounded-2xl border-2 border-sky-400/75 dark:border-sky-700/70 bg-white dark:bg-slate-900 shadow-md overflow-hidden">
                  <div className="px-3.5 h-[54px] flex flex-col justify-center bg-gradient-to-r from-sky-700 to-sky-600 dark:from-sky-950 dark:to-slate-900 text-center border-b border-sky-500/40 dark:border-sky-800/60">
                    <div className="text-sm leading-4 font-extrabold text-white tracking-wide uppercase">PGN Supply</div>
                    <div className="text-[11px] leading-4 font-semibold text-sky-100/90">
                      {isEn ? "Industrial Gas Inlet Supply" : "Suplai Gas Industri (PGN)"}
                    </div>
                  </div>

                  {/* Inline Yellow Pipe + PGN Valve/Gauge Graphic (edge-to-edge pipe centered at exact y=192) */}
                  <div className="pt-[10px] pb-[8px] bg-slate-50/80 dark:bg-slate-950/60 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-center">
                    <svg className="w-full h-[56px]" viewBox="0 0 282 56" fill="none">
                      <rect x="0" y="25" width="282" height="10" fill="#eab308" stroke="#ca8a04" strokeWidth="1.2" />
                      <line x1="0" y1="27.5" x2="282" y2="27.5" stroke="#fef08a" strokeWidth="1.6" strokeOpacity="0.65" />
                      <path d="M18 30H34" stroke="#ffffff" strokeWidth="2.4" strokeLinecap="round" />
                      <path d="M31 26L39 30L31 34Z" fill="#ffffff" />
                      <rect x="58" y="20" width="5" height="20" rx="1.5" fill="#ca8a04" stroke="#a16207" strokeWidth="1" />
                      <rect x="216" y="20" width="5" height="20" rx="1.5" fill="#ca8a04" stroke="#a16207" strokeWidth="1" />
                      <rect x="116" y="15" width="40" height="28" rx="6" fill="#facc15" stroke="#ca8a04" strokeWidth="1.4" />
                      <rect x="132" y="5" width="8" height="12" rx="2" fill="#eab308" />
                      <rect x="118" y="2" width="36" height="5" rx="2.5" fill="#fde047" stroke="#a16207" strokeWidth="1" />
                      <circle cx="174" cy="13" r="7" fill="#0f172a" stroke="#eab308" strokeWidth="2" />
                      <path d="M174 13l3.5-3" stroke="#38bdf8" strokeWidth="1.6" strokeLinecap="round" />
                      <rect x="172.5" y="20" width="3" height="8" fill="#eab308" />
                    </svg>
                  </div>

                  <div className="p-3.5 space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-500 dark:text-slate-400">Flow Rate</span>
                      <span
                        className={`font-mono font-extrabold ${
                          totalUseFlowNm3h !== null ? "text-emerald-600 dark:text-emerald-400" : "text-slate-400"
                        }`}
                      >
                        {totalUseFlowNm3h !== null ? `${formatIdNum(totalUseFlowNm3h, 1)} Nm³/h` : "—"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-500 dark:text-slate-400">
                        {isEn ? "Energy Rate" : "Energi Aktual"}
                      </span>
                      <span
                        className={`font-mono font-extrabold ${
                          sourceFlowMmbtuh !== null ? "text-sky-600 dark:text-sky-400" : "text-slate-400"
                        }`}
                      >
                        {sourceFlowMmbtuh !== null ? `${formatIdNum(sourceFlowMmbtuh, 2)} MMBTU/h` : "—"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-500 dark:text-slate-400">Totalizer PLC</span>
                      <span
                        className={`font-mono font-extrabold ${
                          totalizerKumulatifNm3 !== null ? "text-amber-600 dark:text-amber-400" : "text-slate-400"
                        }`}
                      >
                        {totalizerKumulatifNm3 !== null ? `${formatIdNum(totalizerKumulatifNm3, 1)} Nm³` : "—"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-500 dark:text-slate-400">
                        {isEn ? "Header Pressure" : "Tekanan Header"}
                      </span>
                      <span
                        className={`font-mono font-extrabold ${
                          headerPressureBar !== null ? "text-slate-900 dark:text-slate-100" : "text-slate-400"
                        }`}
                      >
                        {headerPressureBar !== null ? `${formatIdNum(headerPressureBar, 2)} bar` : "—"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-500 dark:text-slate-400">Temperatur</span>
                      <span
                        className={`font-mono font-extrabold ${
                          tempGasC !== null ? "text-slate-900 dark:text-slate-100" : "text-slate-400"
                        }`}
                      >
                        {tempGasC !== null ? `${formatIdNum(tempGasC, 1)} °C` : "—"}
                      </span>
                    </div>
                    <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-2">
                      <span className="font-bold text-slate-500 dark:text-slate-400">API PGN Supply</span>
                      <span className="px-2 py-0.5 rounded-md bg-rose-500/12 text-rose-700 dark:text-rose-300 border border-rose-500/30 text-[10.5px] font-extrabold">
                        No API
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* PT-101 Pressure Header Badge (positioned directly above Overhead Gas Header at x=454) */}
              <div className="absolute left-[382px] top-0 w-[144px] z-10">
                <div className="rounded-xl border border-slate-200 dark:border-sky-600/70 bg-white dark:bg-slate-900 px-3 py-1.5 shadow-sm text-center">
                  <div className="flex items-center justify-center gap-1.5">
                    <span className="text-xs font-extrabold text-slate-900 dark:text-slate-200">PT-101</span>
                    <span
                      className={`w-2 h-2 rounded-full ${
                        headerPressureBar !== null ? "bg-emerald-500 animate-pulse" : "bg-rose-500"
                      }`}
                    />
                  </div>
                  <div className="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400 leading-tight">
                    Header Gas
                  </div>
                  <div
                    className={`mt-0.5 font-mono text-base font-extrabold leading-tight ${
                      headerPressureBar !== null ? "text-emerald-600 dark:text-emerald-400" : "text-slate-400"
                    }`}
                  >
                    {headerPressureBar !== null ? `${formatIdNum(headerPressureBar, 2)} bar` : "—"}
                  </div>
                </div>
              </div>

              {/* Overhead Gas Header Label Pill */}
              <div className="absolute left-[786px] top-[66px] z-10 pointer-events-none">
                <span className="inline-flex items-center gap-1 px-3 py-0.5 rounded-full bg-amber-100/95 dark:bg-amber-500/20 border border-amber-400/75 dark:border-amber-500/40 text-[11px] font-extrabold tracking-wider text-amber-800 dark:text-amber-300 uppercase shadow-xs">
                  Gas Header
                </span>
              </div>

              {/* Valve Tags & Status Badges (aligned right next to each XV-201..204 actuator at y=146) */}
              <div className="absolute left-[444px] top-[127px] w-[776px] grid grid-cols-4 gap-3.5 pointer-events-none z-10">
                {equipmentCards.map((eq) => (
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

              {/* RIGHT: 4 Equipment Cards (centers at exact x = 536, 733, 931, 1128; top at y = 186) */}
              <div className="absolute left-[444px] top-[186px] w-[776px] grid grid-cols-4 gap-3.5 z-10">
                {equipmentCards.map((eq) => {
                  const isRun = eq.status === "RUN";
                  const isTrouble = eq.status === "TROUBLE";
                  const isNoApi = eq.status === "NO API";
                  return (
                    <div
                      key={eq.id}
                      className={`rounded-2xl border bg-white dark:bg-slate-900 shadow-sm overflow-hidden flex flex-col ${
                        isTrouble
                          ? "border-rose-500 dark:border-rose-600"
                          : isRun
                            ? "border-sky-400/80 dark:border-sky-700/70"
                            : "border-slate-200 dark:border-slate-700"
                      }`}
                    >
                      <div className="px-3 py-2.5 bg-slate-50/90 dark:bg-slate-800/80 border-b border-slate-200/80 dark:border-slate-700">
                        <div className="text-xs font-extrabold text-slate-900 dark:text-white leading-tight truncate">
                          {eq.name}
                        </div>
                        <div className="mt-1 flex items-center justify-between gap-1">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-extrabold ${
                              eq.factory === "Fact-1"
                                ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30"
                                : "bg-sky-500/12 text-sky-700 dark:text-sky-300 border border-sky-500/30"
                            }`}
                          >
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
                        {eq.kind === "genset" ? (
                          <div className="w-12 h-9 rounded-lg bg-amber-100 dark:bg-amber-400/20 border border-amber-400/70 flex flex-col items-center justify-center shrink-0">
                            <span className="text-[10.5px] font-black text-amber-700 dark:text-amber-300 leading-none">
                              CAT
                            </span>
                            <span className="text-[9px] font-bold text-amber-800 dark:text-amber-100 leading-tight">
                              1350
                            </span>
                          </div>
                        ) : (
                          <div className="w-12 h-9 rounded-lg bg-slate-100 dark:bg-sky-400/15 border border-slate-200 dark:border-sky-300/40 flex items-center justify-center shrink-0">
                            <svg className="w-9 h-7" viewBox="0 0 40 30" fill="none">
                              <rect x="4" y="7" width="26" height="16" rx="5" fill="#cbd5e1" stroke="#64748b" strokeWidth="1.2" />
                              <rect x="28" y="10" width="8" height="10" rx="2" fill="#0284c7" />
                              <rect x="12" y="2" width="4" height="6" rx="1" fill="#64748b" />
                              <circle cx="15" cy="15" r="3.2" fill={isRun ? "#10b981" : isTrouble ? "#ef4444" : "#94a3b8"} />
                            </svg>
                          </div>
                        )}

                        <span
                          className={`px-2.5 py-0.5 rounded-md text-[11px] font-extrabold tracking-wide ${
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

                      <div className="p-3 space-y-1.5 text-[11.5px] flex-1">
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-slate-500 dark:text-slate-400 font-semibold">Flow (Aktual)</span>
                          <span className={`font-mono font-extrabold ${eq.flowNm3h !== null ? "text-slate-900 dark:text-white" : "text-slate-400"}`}>
                            {eq.flowNm3h !== null ? `${formatIdNum(eq.flowNm3h, 1)} Nm³/h` : "—"}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-slate-500 dark:text-slate-400 font-semibold">Hari Ini</span>
                          <span className={`font-mono font-bold ${eq.todayNm3 !== null ? "text-sky-600 dark:text-sky-300" : "text-slate-400"}`}>
                            {eq.todayNm3 !== null ? `${formatIdNum(eq.todayNm3, 1)} Nm³` : "—"}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-slate-500 dark:text-slate-400 font-semibold">Kontribusi</span>
                          <span className={`font-mono font-bold ${eq.sharePct !== null ? "text-slate-900 dark:text-slate-200" : "text-slate-400"}`}>
                            {eq.sharePct !== null ? `${formatIdNum(eq.sharePct, 1)} %` : "—"}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-slate-500 dark:text-slate-400 font-semibold">Tekanan Inlet</span>
                          <span className={`font-mono font-bold ${eq.inletBar !== null ? "text-slate-900 dark:text-slate-200" : "text-slate-400"}`}>
                            {eq.inletBar !== null ? `${formatIdNum(eq.inletBar, 2)} bar` : "—"}
                          </span>
                        </div>
                        <div className="pt-1.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-1">
                          <span className="text-slate-500 dark:text-slate-400 font-semibold">Alarm</span>
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-extrabold ${
                              eq.alarmOk === true
                                ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30"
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
    );
  };

  return (
    <div className="space-y-4 pb-6">
      <GasSubNav active="distribution" />

      {/* ── Page Header Banner ── */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 shadow-xs">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-amber-500/15 dark:bg-amber-400/15 border border-amber-500/35 flex items-center justify-center shrink-0">
            <svg className="w-5 h-5 text-amber-600 dark:text-amber-400" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12 2C12 2 6 8.2 6 13.5C6 17.1 8.7 20 12 20C15.3 20 18 17.1 18 13.5C18 11.4 16.9 9.1 15.6 7.3C15.4 9.1 14.3 10.3 13.2 10.3C13.9 8.1 13.4 4.7 12 2Z" />
            </svg>
          </div>
          <div className="min-w-0">
            <h1 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white tracking-wide uppercase">
              GAS DISTRIBUTION
            </h1>
            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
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
        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-extrabold text-slate-500 dark:text-slate-400">
              {isEn ? "Total Gas Flow (Live)" : "Total Flow Gas (Aktual)"}
            </span>
            <span className={`w-2 h-2 rounded-full ${totalUseFlowNm3h !== null ? "bg-emerald-500 animate-pulse" : "bg-rose-500"}`} />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1">
            <span className={`text-xl font-extrabold font-mono ${totalUseFlowNm3h !== null ? "text-slate-900 dark:text-white" : "text-slate-400"}`}>
              {totalUseFlowNm3h !== null ? formatIdNum(totalUseFlowNm3h, 1) : "—"}
            </span>
            {totalUseFlowNm3h !== null && <span className="text-xs font-bold text-slate-500 dark:text-slate-400">Nm³/h</span>}
          </div>
          <div className="mt-1 text-[10px] font-bold text-slate-500 dark:text-slate-400">
            {sourceFlowMmbtuh !== null ? `${formatIdNum(sourceFlowMmbtuh, 2)} MMBTU/h (B4+B5)` : "API Tidak Tersambung"}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-extrabold text-slate-500 dark:text-slate-400">
              {isEn ? "Consumption Today" : "Konsumsi Hari Ini"}
            </span>
            <span className={`w-2 h-2 rounded-full ${sourceTodayNm3 !== null ? "bg-sky-500" : "bg-rose-500"}`} />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1">
            <span className={`text-xl font-extrabold font-mono ${sourceTodayNm3 !== null ? "text-slate-900 dark:text-white" : "text-slate-400"}`}>
              {sourceTodayNm3 !== null ? formatIdNum(sourceTodayNm3, 1) : "—"}
            </span>
            {sourceTodayNm3 !== null && <span className="text-xs font-bold text-slate-500 dark:text-slate-400">Nm³</span>}
          </div>
          <div className="mt-1 text-[10px] font-bold text-slate-500 dark:text-slate-400">
            {sourceTodayMmbtu !== null ? `${formatIdNum(sourceTodayMmbtu, 1)} MMBTU (DB)` : "Tidak Ada Data"}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-extrabold text-slate-500 dark:text-slate-400">
              {isEn ? "Monthly Consumption" : "Konsumsi Bulan Ini"}
            </span>
            <span className={`w-2 h-2 rounded-full ${totalMonthNm3 !== null ? "bg-indigo-500" : "bg-rose-500"}`} />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1">
            <span className={`text-xl font-extrabold font-mono ${totalMonthNm3 !== null ? "text-slate-900 dark:text-white" : "text-slate-400"}`}>
              {totalMonthNm3 !== null ? formatIdNum(totalMonthNm3, 1) : "—"}
            </span>
            {totalMonthNm3 !== null && <span className="text-xs font-bold text-slate-500 dark:text-slate-400">Nm³</span>}
          </div>
          <div className="mt-1 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
            {totalMonthNm3 !== null ? "Akumulasi DB (B4+B5)" : "Belum Ada Data DB"}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-extrabold text-slate-500 dark:text-slate-400">
              {isEn ? "PLC Totalizer (B4+B5)" : "Totalizer PLC (B4+B5)"}
            </span>
            <span className={`w-2 h-2 rounded-full ${totalizerKumulatifNm3 !== null ? "bg-violet-500" : "bg-rose-500"}`} />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1">
            <span className={`text-lg font-extrabold font-mono truncate ${totalizerKumulatifNm3 !== null ? "text-slate-900 dark:text-white" : "text-slate-400"}`}>
              {totalizerKumulatifNm3 !== null ? formatIdNum(totalizerKumulatifNm3, 1) : "—"}
            </span>
            {totalizerKumulatifNm3 !== null && <span className="text-xs font-bold text-slate-500 dark:text-slate-400 shrink-0">Nm³</span>}
          </div>
          <div className="mt-1 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
            {totalizerKumulatifNm3 !== null ? "Live PLC Register" : "API Tidak Tersambung"}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-extrabold text-slate-500 dark:text-slate-400">
              {isEn ? "Header Pressure" : "Tekanan Header"}
            </span>
            <span className={`w-2 h-2 rounded-full ${headerPressureBar !== null ? "bg-emerald-500 animate-pulse" : "bg-rose-500"}`} />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1">
            <span className={`text-xl font-extrabold font-mono ${headerPressureBar !== null ? "text-amber-600 dark:text-amber-400" : "text-slate-400"}`}>
              {headerPressureBar !== null ? formatIdNum(headerPressureBar, 2) : "—"}
            </span>
            {headerPressureBar !== null && <span className="text-xs font-bold text-slate-500 dark:text-slate-400">bar</span>}
          </div>
          <div className="mt-1 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
            {headerPressureBar !== null
              ? `PT-101 · Temp ${tempGasC !== null ? `${formatIdNum(tempGasC, 1)} °C` : "—"}`
              : "API PLC Tidak Tersambung"}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-extrabold text-slate-500 dark:text-slate-400">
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
              : "API PGN Supply Belum Ada"}
          </div>
        </div>
      </div>

      {/* ── Row 2: Main P&ID Gas Distribution Schematic Card ── */}
      <section className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h2 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white tracking-wide">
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

      {/* ── Row 3: SYMMETRICAL 5/7 SPLIT — Left (Gas Balance + Instrument Status stacked) | Right (Daily Trend per Month) ── */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* LEFT (5 cols): Symmetrical vertical stack of Neraca Gas + Status Komunikasi Instrumen */}
        <div className="xl:col-span-5 flex flex-col gap-4">
          {/* Card 3A: Neraca Gas (Gas Balance) */}
          <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs flex flex-col">
            <div className="px-4 py-2.5 rounded-t-2xl border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white">
                {isEn ? "Gas Balance (Source vs Usage)" : "Neraca Gas (Gas Balance)"}
              </h2>
              <GasLiveBadge online={plcOnline || hasTodayDb} compact />
            </div>

            <div className="px-4 pt-3 pb-4">
              <div className="overflow-x-auto scrollbar-thin">
                <table className="w-full min-w-[380px] text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200/80 dark:border-slate-800 text-[10.5px] uppercase text-slate-500 dark:text-slate-400">
                      <th className="py-2 pr-2 font-extrabold">{isEn ? "Description" : "Uraian"}</th>
                      <th className="py-2 px-2 text-right font-extrabold">Flow (Nm³/h)</th>
                      <th className="py-2 px-2 text-right font-extrabold">{isEn ? "Today (Nm³)" : "Hari Ini (Nm³)"}</th>
                      <th className="py-2 pl-2 text-right font-extrabold">%</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-[11.5px]">
                    <tr className="bg-slate-50/80 dark:bg-slate-800/45 font-bold">
                      <td className="py-2 pr-2 text-slate-900 dark:text-white">
                        PGN Supply ({isEn ? "Source" : "Sumber"})
                      </td>
                      <td className="py-2 px-2 text-right font-mono text-slate-400">—</td>
                      <td className="py-2 px-2 text-right font-mono text-slate-900 dark:text-white">
                        {dbTodaySm3 > 0 ? formatIdNum(dbTodaySm3, 1) : <span className="text-slate-400">—</span>}
                      </td>
                      <td className="py-2 pl-2 text-right font-mono text-slate-400">
                        {dbTodaySm3 > 0 ? "100,0 %" : "No API"}
                      </td>
                    </tr>

                    {equipmentCards.map((eq) => (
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
                          {eq.flowNm3h !== null ? formatIdNum(eq.flowNm3h, 1) : <span className="text-slate-400">—</span>}
                        </td>
                        <td className="py-2 px-2 text-right font-mono font-bold text-sky-600 dark:text-sky-300">
                          {eq.todayNm3 !== null ? formatIdNum(eq.todayNm3, 1) : <span className="text-slate-400">—</span>}
                        </td>
                        <td className="py-2 pl-2 text-right font-mono font-bold text-slate-500 dark:text-slate-300">
                          {eq.sharePct !== null ? `${formatIdNum(eq.sharePct, 1)} %` : <span className="text-slate-400">—</span>}
                        </td>
                      </tr>
                    ))}

                    <tr className="bg-slate-50 dark:bg-slate-800/60 font-extrabold">
                      <td className="py-2 pr-2 text-slate-900 dark:text-white">
                        {isEn ? "Total Measured Usage" : "Total Pemakaian Terukur"}
                      </td>
                      <td className="py-2 px-2 text-right font-mono text-slate-900 dark:text-white">
                        {totalUseFlowNm3h !== null ? formatIdNum(totalUseFlowNm3h, 1) : "—"}
                      </td>
                      <td className="py-2 px-2 text-right font-mono text-slate-900 dark:text-white">
                        {totalUseTodayNm3 !== null ? formatIdNum(totalUseTodayNm3, 1) : "—"}
                      </td>
                      <td className="py-2 pl-2 text-right font-mono text-slate-900 dark:text-white">
                        {gasBalancePct !== null ? `${formatIdNum(gasBalancePct, 1)} %` : "—"}
                      </td>
                    </tr>

                    <tr className="bg-emerald-500/12 dark:bg-emerald-500/15 font-extrabold text-emerald-800 dark:text-emerald-300">
                      <td className="py-2 pr-2 pl-2 rounded-bl-lg">
                        {isEn ? "Difference (Source − Use)" : "Selisih (Source − Use)"}
                      </td>
                      <td className="py-2 px-2 text-right font-mono">—</td>
                      <td className="py-2 px-2 text-right font-mono">
                        {balanceDiffTodayNm3 !== null ? formatIdNum(balanceDiffTodayNm3, 1) : "—"}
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

          {/* Card 3B: Status Komunikasi Instrumen (flex-auto so it NEVER shrinks/clips bottom row!) */}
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
                      <th className="py-2 px-2 font-extrabold text-center w-[26%]">Tag</th>
                      <th className="py-2 pl-2 text-right font-extrabold w-[28%]">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-[11.5px]">
                    {instrumentRows.map((row) => (
                      <tr key={row.tag} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/35">
                        <td className="py-2 pr-3 font-semibold text-slate-900 dark:text-slate-200 whitespace-nowrap">
                          {row.name}
                        </td>
                        <td className="py-2 px-2 text-center whitespace-nowrap">
                          <span className="inline-block px-2 py-0.5 rounded-md bg-slate-100/80 dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 font-mono text-[10.5px] font-bold text-sky-600 dark:text-sky-400">
                            {row.tag}
                          </span>
                        </td>
                        <td className="py-2 pl-2 text-right whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold border ${
                              row.online
                                ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35"
                                : "bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/35"
                            }`}
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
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
            </div>

            {/* Clean Bottom Summary Bar so the last row always has clear breathing space */}
            <div className="px-4 py-2 rounded-b-2xl border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 flex flex-wrap items-center justify-between gap-2 text-[10.5px] font-bold">
              <span className="text-emerald-700 dark:text-emerald-400">
                Online: {instrumentRows.filter((r) => r.online).length}/{instrumentRows.length}{" "}
                {isEn ? "Instruments" : "Instrumen"}
              </span>
              <span className="text-rose-600 dark:text-rose-400">
                {isEn ? "Disconnected" : "Tidak Tersambung"}: {instrumentRows.filter((r) => !r.online).length}/
                {instrumentRows.length}
              </span>
            </div>
          </div>
        </div>

        {/* RIGHT (7 cols): Gas Consumption Trend (Daily / Month) — Matches WaterDistribution Daily Trend! */}
        <div className="xl:col-span-7 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <h3 className="text-xs sm:text-sm font-extrabold uppercase tracking-wide text-slate-900 dark:text-slate-100 truncate">
                {isEn ? "Gas Consumption Trend (Daily / Month)" : "Tren Konsumsi Gas (Per Hari / Bulan)"}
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
                  Total & Factory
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
                  {isEn ? "Per Asset" : "Per Aset"}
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
            {/* 3 Monthly Summary KPI Pills */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 px-3 py-2">
                <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
                  {isEn ? `Total (${selectedMonth})` : `Total Bulan (${selectedMonth})`}
                </div>
                <div className="mt-0.5 font-mono text-sm font-extrabold text-slate-900 dark:text-white">
                  {selectedMonthTotalNm3 !== null ? `${formatIdNum(selectedMonthTotalNm3, 1)} Nm³` : "—"}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 px-3 py-2">
                <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400">
                  {isEn ? "Daily Average" : "Rata-Rata Harian"}
                </div>
                <div className="mt-0.5 font-mono text-sm font-extrabold text-sky-600 dark:text-sky-400">
                  {dailyAvgNm3 !== null ? `${formatIdNum(dailyAvgNm3, 1)} Nm³/hari` : "—"}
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

            {/* Chart Area stretching cleanly to balance left stacked cards */}
            <div className="flex-1 min-h-[380px] w-full flex flex-col justify-center">
              {dailyTrendData ? (
                <div className="flex-1 min-h-[380px] w-full">
                  <Line data={dailyTrendData} options={dailyTrendOptions} />
                </div>
              ) : (
                <GasNoApiEmptyState
                  title={isEn ? `No Data for ${selectedMonth}` : `Tidak Ada Data untuk Bulan ${selectedMonth}`}
                  description={
                    isEn
                      ? "No daily gas telemetry from PLC Boiler 4 / Boiler 5 recorded in PostgreSQL for the selected month."
                      : "Belum ada rekaman konsumsi gas harian PLC Boiler 4 / Boiler 5 di PostgreSQL untuk bulan yang dipilih."
                  }
                />
              )}
            </div>

            <div className="text-[10.5px] font-semibold text-slate-500 dark:text-slate-400 flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100 dark:border-slate-800">
              <span>
                {isEn
                  ? "Live DB sources: Boiler 4 (Fact-1) & Boiler 5 (Fact-2)."
                  : "Sumber data live DB: Boiler 4 (Fact-1) & Boiler 5 (Fact-2)."}
              </span>
              <span className="text-rose-600/90 dark:text-rose-400 font-bold">
                Boiler 3 & Genset CAT: {isEn ? "API Disconnected" : "API Tidak Tersambung"}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* ── Row 4: FULL-WIDTH TOTAL GAS CONSUMPTION (YTD — Monthly per 1 Year Range, Matching WaterDistribution!) ── */}
      <section className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs overflow-hidden">
        <div className="px-4 py-2.5 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <h3 className="text-xs sm:text-sm font-extrabold uppercase tracking-wide text-slate-900 dark:text-slate-100 truncate">
              {isEn ? `Total Gas Consumption (YTD ${selectedYear})` : `Total Konsumsi Gas (YTD ${selectedYear})`}
            </h3>
            <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-sky-50 dark:bg-sky-950/60 text-sky-600 dark:text-sky-300 border border-slate-200/80 dark:border-sky-800/60 whitespace-nowrap">
              {isEn ? "Monthly • Yearly Range (YTD)" : "Per Bulan • Range 1 Tahun (YTD)"}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <div className="inline-flex rounded-lg border border-slate-200/80 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5 text-[10.5px] font-bold">
              <button
                type="button"
                onClick={() => setYtdChartMode("monthlyBar")}
                className={`px-2.5 py-0.5 rounded-md cursor-pointer transition ${
                  ytdChartMode === "monthlyBar"
                    ? "bg-sky-600 text-white"
                    : "text-slate-500 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                }`}
              >
                {isEn ? "Monthly Bar (Jan–Dec)" : "Bar Bulanan (Jan–Des)"}
              </button>
              <button
                type="button"
                onClick={() => setYtdChartMode("donut")}
                className={`px-2.5 py-0.5 rounded-md cursor-pointer transition ${
                  ytdChartMode === "donut"
                    ? "bg-sky-600 text-white"
                    : "text-slate-500 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                }`}
              >
                {isEn ? "Asset Donut (YTD)" : "Donut Aset (YTD)"}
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
              className="rounded-lg border border-slate-200/80 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] font-mono font-extrabold text-slate-900 dark:text-white focus:border-sky-600 focus:outline-none"
            >
              {yearOptions.map((yr) => (
                <option key={yr} value={yr}>
                  YTD {yr}
                </option>
              ))}
            </select>
            <GasLiveBadge online={hasYtdMonthlyDb} compact />
            {ytdMonthlyBarData && <GasZoomExpandButton onClick={() => setZoomView("ytd")} />}
          </div>
        </div>

        <div className="p-4 space-y-4">
          {/* 4 Symmetrical YTD Summary Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 px-3.5 py-2.5">
              <div className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
                {isEn ? `Selected Month (${selectedMonth})` : `Konsumsi Bulan (${selectedMonth})`}
              </div>
              <div className="mt-0.5 text-base sm:text-lg font-extrabold font-mono text-slate-900 dark:text-white">
                {selectedMonthTotalNm3 !== null ? `${formatIdNum(selectedMonthTotalNm3, 1)} Nm³` : "—"}
              </div>
            </div>

            <div className="rounded-xl border border-indigo-300/70 dark:border-indigo-800/60 bg-indigo-50/70 dark:bg-indigo-950/30 px-3.5 py-2.5">
              <div className="text-[10.5px] font-bold text-indigo-700 dark:text-indigo-400">
                Total YTD ({selectedYear})
              </div>
              <div className="mt-0.5 text-base sm:text-lg font-extrabold font-mono text-indigo-900 dark:text-indigo-200">
                {ytdTotalNm3 !== null ? `${formatIdNum(ytdTotalNm3, 1)} Nm³` : "—"}
              </div>
              {ytdTotalNm3 !== null && (
                <div className="text-[10px] font-mono font-bold text-indigo-600 dark:text-indigo-400">
                  {formatIdNum(computeGasMmbtu(ytdTotalNm3, activeGhvBtuScf), 1)} MMBTU
                </div>
              )}
            </div>

            <div className="rounded-xl border border-emerald-300/70 dark:border-emerald-800/60 bg-emerald-50/70 dark:bg-emerald-950/30 px-3.5 py-2.5">
              <div className="text-[10.5px] font-bold text-emerald-700 dark:text-emerald-400">
                Factory 1 YTD (B3, B4, CAT)
              </div>
              <div className="mt-0.5 text-base sm:text-lg font-extrabold font-mono text-emerald-800 dark:text-emerald-200">
                {ytdFact1Nm3 !== null ? `${formatIdNum(ytdFact1Nm3, 1)} Nm³` : "—"}
              </div>
              <div className="text-[10px] font-semibold text-emerald-700/80 dark:text-emerald-400/80">
                Boiler 4 Live • B3/CAT No API
              </div>
            </div>

            <div className="rounded-xl border border-amber-300/70 dark:border-amber-800/60 bg-amber-50/70 dark:bg-amber-950/30 px-3.5 py-2.5">
              <div className="text-[10.5px] font-bold text-amber-700 dark:text-amber-400">
                Factory 2 YTD (Boiler 5)
              </div>
              <div className="mt-0.5 text-base sm:text-lg font-extrabold font-mono text-amber-900 dark:text-amber-200">
                {ytdFact2Nm3 !== null ? `${formatIdNum(ytdFact2Nm3, 1)} Nm³` : "—"}
              </div>
              <div className="text-[10px] font-semibold text-amber-700/80 dark:text-amber-400/80">
                Boiler 5 (18 ton) • Live DB
              </div>
            </div>
          </div>

          {/* Balanced 6 / 6 Split: Left Chart (Monthly Bar or YTD Donut) + Right Factory 1 & Factory 2 YTD Breakdown */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
            <div className="lg:col-span-6 flex flex-col justify-center">
              {ytdChartMode === "monthlyBar" ? (
                ytdMonthlyBarData ? (
                  <div className="h-[290px] w-full">
                    <Bar data={ytdMonthlyBarData} options={ytdMonthlyBarOptions} />
                  </div>
                ) : (
                  <GasNoApiEmptyState
                    title={isEn ? `No Monthly YTD Data (${selectedYear})` : `Tidak Ada Data Bulanan YTD (${selectedYear})`}
                    description={
                      isEn
                        ? "No monthly Boiler 4 / Boiler 5 telemetry recorded in PostgreSQL for this year."
                        : "Belum ada total gas bulanan Boiler 4 / Boiler 5 yang terekam di PostgreSQL untuk tahun ini."
                    }
                  />
                )
              ) : ytdDonutData ? (
                <div className="relative h-[290px] max-w-[300px] mx-auto w-full flex items-center justify-center">
                  <Doughnut data={ytdDonutData} options={ytdDonutOptions} />
                  <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none text-center px-3">
                    <div className="text-lg font-extrabold font-mono text-slate-900 dark:text-white leading-tight">
                      {formatIdNum(ytdTotalNm3 ?? 0, 1)}
                    </div>
                    <div className="text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
                      Nm³ (YTD {selectedYear})
                    </div>
                  </div>
                </div>
              ) : (
                <GasNoApiEmptyState
                  title={isEn ? `No YTD Asset Data (${selectedYear})` : `Tidak Ada Data Aset YTD (${selectedYear})`}
                  description={
                    isEn
                      ? "Waiting for Boiler 4 / Boiler 5 gas volume accumulation for the selected year."
                      : "Menunggu akumulasi konsumsi gas Boiler 4 / Boiler 5 untuk tahun yang dipilih."
                  }
                />
              )}
            </div>

            {/* Right 6 Cols: Symmetrical Factory 1 & Factory 2 YTD Asset Breakdown */}
            <div className="lg:col-span-6 grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* Factory 1 YTD Breakdown (Boiler 3, Boiler 4, Genset CAT) */}
              <div className="rounded-xl border border-emerald-300/70 dark:border-emerald-900/60 bg-emerald-50/40 dark:bg-emerald-950/20 p-3.5 flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between gap-2 pb-2 mb-2.5 border-b border-emerald-200/70 dark:border-emerald-900/60">
                    <span className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                      Factory 1 — YTD (3 Unit)
                    </span>
                    <span className="text-[10px] font-mono font-extrabold text-emerald-700 dark:text-emerald-300">
                      {sharePctYtd(ytdFact1Nm3) !== null ? `${formatIdNum(sharePctYtd(ytdFact1Nm3)!, 1)}%` : "—"}
                    </span>
                  </div>

                  <div className="space-y-2.5 text-xs">
                    <div className="flex items-center justify-between gap-2 rounded-lg bg-white/80 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-800 px-2.5 py-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="w-2.5 h-2.5 rounded-xs bg-sky-500 shrink-0" />
                        <span className="font-bold text-slate-900 dark:text-slate-200 truncate">Boiler 3 (6 ton)</span>
                      </div>
                      <span className="text-[10px] font-extrabold text-rose-600 dark:text-rose-400 whitespace-nowrap">
                        — (No API)
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2 rounded-lg bg-white/90 dark:bg-slate-900/75 border border-emerald-300/70 dark:border-emerald-800/60 px-2.5 py-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="w-2.5 h-2.5 rounded-xs bg-emerald-500 shrink-0" />
                        <span className="font-bold text-slate-900 dark:text-slate-100 truncate">Boiler 4 (6 ton)</span>
                      </div>
                      <div className="font-mono font-extrabold text-slate-900 dark:text-white whitespace-nowrap">
                        {ytdBoiler4Nm3 !== null ? `${formatIdNum(ytdBoiler4Nm3, 1)} Nm³` : "—"}
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 rounded-lg bg-white/80 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-800 px-2.5 py-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="w-2.5 h-2.5 rounded-xs bg-teal-500 shrink-0" />
                        <span className="font-bold text-slate-900 dark:text-slate-200 truncate">Genset CAT 1350</span>
                      </div>
                      <span className="text-[10px] font-extrabold text-rose-600 dark:text-rose-400 whitespace-nowrap">
                        — (No API)
                      </span>
                    </div>
                  </div>
                </div>

                <div className="mt-3 pt-2.5 border-t border-emerald-200/70 dark:border-emerald-900/60 flex items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-emerald-800 dark:text-emerald-300">Total Fact-1 YTD</span>
                  <span className="font-mono font-extrabold text-emerald-900 dark:text-emerald-200">
                    {ytdFact1Nm3 !== null ? `${formatIdNum(ytdFact1Nm3, 1)} Nm³` : "—"}
                  </span>
                </div>
              </div>

              {/* Factory 2 YTD Breakdown (Boiler 5 ONLY) */}
              <div className="rounded-xl border border-amber-300/70 dark:border-amber-900/60 bg-amber-50/40 dark:bg-amber-950/20 p-3.5 flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between gap-2 pb-2 mb-2.5 border-b border-amber-200/70 dark:border-amber-900/60">
                    <span className="text-[11px] font-extrabold uppercase tracking-wider text-amber-700 dark:text-amber-400">
                      Factory 2 — YTD (1 Unit)
                    </span>
                    <span className="text-[10px] font-mono font-extrabold text-amber-700 dark:text-amber-300">
                      {sharePctYtd(ytdFact2Nm3) !== null ? `${formatIdNum(sharePctYtd(ytdFact2Nm3)!, 1)}%` : "—"}
                    </span>
                  </div>

                  <div className="space-y-2.5 text-xs">
                    <div className="flex items-center justify-between gap-2 rounded-lg bg-white/90 dark:bg-slate-900/75 border border-amber-300/70 dark:border-amber-800/60 px-2.5 py-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="w-2.5 h-2.5 rounded-xs bg-amber-500 shrink-0" />
                        <span className="font-bold text-slate-900 dark:text-slate-100 truncate">Boiler 5 (18 ton)</span>
                      </div>
                      <div className="font-mono font-extrabold text-slate-900 dark:text-white whitespace-nowrap">
                        {ytdBoiler5Nm3 !== null ? `${formatIdNum(ytdBoiler5Nm3, 1)} Nm³` : "—"}
                      </div>
                    </div>

                    <div className="rounded-lg bg-white/80 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-800 px-2.5 py-2 flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-500 dark:text-slate-400">
                        {isEn ? "Energy Equiv." : "Ekuivalen Energi"}
                      </span>
                      <span className="font-mono font-bold text-sky-600 dark:text-sky-400">
                        {ytdBoiler5Nm3 !== null ? `${formatIdNum(computeGasMmbtu(ytdBoiler5Nm3, activeGhvBtuScf), 1)} MMBTU` : "—"}
                      </span>
                    </div>

                    <div className="rounded-lg bg-white/80 dark:bg-slate-900/60 border border-slate-200/70 dark:border-slate-800 px-2.5 py-2 flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-500 dark:text-slate-400">
                        {isEn ? "Telemetry Source" : "Sumber Data"}
                      </span>
                      <span className="text-[10.5px] font-extrabold text-emerald-600 dark:text-emerald-400">
                        PLC Boiler 5 (Live DB)
                      </span>
                    </div>
                  </div>
                </div>

                <div className="mt-3 pt-2.5 border-t border-amber-200/70 dark:border-amber-900/60 flex items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-amber-800 dark:text-amber-300">Total Fact-2 YTD</span>
                  <span className="font-mono font-extrabold text-amber-900 dark:text-amber-200">
                    {ytdFact2Nm3 !== null ? `${formatIdNum(ytdFact2Nm3, 1)} Nm³` : "—"}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ── Row 5: Bottom Operational Status Strip ── */}
      <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-2.5 shadow-xs flex flex-wrap items-center justify-between gap-3 text-[11.5px]">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 font-semibold text-slate-500 dark:text-slate-300">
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
            <span className="font-mono font-extrabold text-slate-900 dark:text-white">
              {headerPressureBar !== null ? `${formatIdNum(headerPressureBar, 2)} bar` : "—"}
            </span>
          </div>
          <div>
            {isEn ? "Gas Temp:" : "Temperatur Gas:"}{" "}
            <span className="font-mono font-extrabold text-slate-900 dark:text-white">
              {tempGasC !== null ? `${formatIdNum(tempGasC, 1)} °C` : "—"}
            </span>
          </div>
          <div>
            TB:{" "}
            <span className="font-mono font-extrabold text-slate-900 dark:text-white">{GAS_TB_C} °C</span>
          </div>
          <div>
            K:{" "}
            <span className="font-mono font-extrabold text-slate-900 dark:text-white">
              {plcOnline && (liveKFactor ?? computeGasKFactor(headerPressureBar)) !== null
                ? formatIdNum((liveKFactor ?? computeGasKFactor(headerPressureBar))!, 4)
                : "—"}
            </span>
          </div>
          <div>
            CF:{" "}
            <span className="font-mono font-extrabold text-sky-600 dark:text-sky-400">
              {plcOnline && liveCorrectionFactor !== null ? formatIdNum(liveCorrectionFactor, 4) : "—"}
            </span>
          </div>
          <div>
            GHV:{" "}
            <span className="font-mono font-extrabold text-amber-600 dark:text-amber-400">
              {formatIdNum(activeGhvBtuScf, 4)} BTU/SCF
            </span>
          </div>
          <div>
            {isEn ? "Gas Balance:" : "Neraca Gas:"}{" "}
            <span className="font-mono font-extrabold text-emerald-600 dark:text-emerald-400">
              {gasBalancePct !== null ? `${formatIdNum(gasBalancePct, 1)} %` : "—"}
            </span>
          </div>
        </div>

        <div className="text-[11px] font-mono font-bold text-slate-500 dark:text-slate-400">
          Update Data: {lastUpdatedTs !== null ? `${formatWibTimestamp(lastUpdatedTs)} WIB` : "— (No API)"}
        </div>
      </div>

      {/* ── Zoom Modals ── */}
      <GasZoomModal
        open={zoomView === "diagram"}
        onClose={() => setZoomView(null)}
        title={isEn ? "Industrial Gas Distribution P&ID (Realtime)" : "Diagram Distribusi Gas Industri (P&ID Realtime)"}
        subtitle="PGN Supply → Filter & PT-101 Header → Valves XV-201~204 → Fact-1 & Fact-2 Units"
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
        open={zoomView === "trend"}
        onClose={() => setZoomView(null)}
        title={
          isEn
            ? `Daily Gas Consumption Trend (${selectedMonth})`
            : `Tren Konsumsi Gas Per Hari (${selectedMonth})`
        }
        subtitle={
          isEn
            ? "Real daily gas volume (Nm³/day) across all calendar days from PostgreSQL"
            : "Volume gas harian real (Nm³/hari) per tanggal dalam 1 bulan dari PostgreSQL"
        }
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
        title={isEn ? `Total Gas Consumption (YTD ${selectedYear})` : `Total Konsumsi Gas (YTD ${selectedYear})`}
        subtitle={
          isEn
            ? "Monthly accumulation (Jan–Dec) & YTD proportion by asset (Fact-1 & Fact-2)"
            : "Akumulasi bulanan (Jan–Des) & proporsi YTD per aset (Fact-1 & Fact-2)"
        }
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
                    {formatIdNum(ytdTotalNm3 ?? 0, 1)}
                  </span>
                  <span className="text-xs font-bold text-slate-500 dark:text-slate-400">
                    Nm³ (YTD {selectedYear})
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
