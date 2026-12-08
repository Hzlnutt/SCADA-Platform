import { useCallback, useEffect, useMemo, useState } from "react";
import { Line } from "react-chartjs-2";
import type { ChartOptions } from "chart.js";
import "../../components/charts/chartjs";
import { getJson } from "../../services/api.client";
import { getSocket } from "../../services/socket.service";
import { useSystemStore } from "../../store/system.store";
import { useCurrencyStore } from "../../store/currency.store";
import { useTranslation } from "../../i18n/useTranslation";
import {
  GasLiveBadge,
  GasStaticBadge,
  GasSubNav,
  GasZoomExpandButton,
  GasZoomModal
} from "../../components/gas/GasShared";
import {
  formatIdInt,
  formatIdNum,
  formatIdRp,
  formatUsd,
  GAS_24H_FALLBACK_CURVES,
  GAS_24H_LABELS,
  GAS_CONDITION_FALLBACK,
  GAS_CONSUMPTION_PERIOD_FALLBACK,
  GAS_EQUIPMENT_DEFAULTS,
  NM3_TO_MMBTU
} from "../../data/gasOverviewData";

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
    boilerRunningHour_5?: number;
    boilerRunningHour?: number;
    burnerRunningHour_5?: number;
    burnerRunningHour?: number;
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

export default function GasOverview() {
  const theme = useSystemStore((state) => state.theme);
  const isDark = theme === "dark";
  const { language } = useTranslation();
  const isEn = language === "en";

  const usdToIdr = useCurrencyStore((state) => state.rate);
  const fxSource = useCurrencyStore((state) => state.source);
  const fetchUsdIdr = useCurrencyStore((state) => state.fetchUsdIdr);

  const [zoomView, setZoomView] = useState<"diagram" | "trend" | null>(null);
  const [diagramZoom, setDiagramZoom] = useState<number>(100);

  // Utility tariff config & PostgreSQL gas analytics
  const [gasConfig, setGasConfig] = useState({ pricePerSm3: 11000, usdPerMmbtu: 9.5 });
  const [analyticsData, setAnalyticsData] = useState<any>(null);

  // Live PLC state for Boiler 4, Boiler 5, Pressure Gas, Temp Gas & Correction Factor
  const [plcOnline, setPlcOnline] = useState<boolean>(false);
  const [liveBoiler5Flow, setLiveBoiler5Flow] = useState<number | null>(null);
  const [liveBoiler4Flow, setLiveBoiler4Flow] = useState<number | null>(null);
  const [liveBoiler5Running, setLiveBoiler5Running] = useState<boolean | null>(null);
  const [liveBoiler4Running, setLiveBoiler4Running] = useState<boolean | null>(null);
  const [liveBoiler5RunHours, setLiveBoiler5RunHours] = useState<number | null>(null);
  const [livePressureBar, setLivePressureBar] = useState<number | null>(null);
  const [liveTempC, setLiveTempC] = useState<number | null>(null);
  const [liveCorrectionFactor, setLiveCorrectionFactor] = useState<number | null>(null);
  const [boiler24hPoints, setBoiler24hPoints] = useState<BoilerTrendPoint[]>([]);

  useEffect(() => {
    void fetchUsdIdr();
  }, [fetchUsdIdr]);

  useEffect(() => {
    getJson<{ data: any }>("/config/utility")
      .then((res) => {
        if (res?.data?.gasConfig) {
          setGasConfig({
            pricePerSm3: Number(res.data.gasConfig.pricePerSm3 ?? 11000),
            usdPerMmbtu: Number(res.data.gasConfig.usdPerMmbtu ?? 9.5)
          });
        }
      })
      .catch(() => {});
  }, []);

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

  // Subscribe to real-time PLC Boiler 4/5 & Gas Analytics Socket.IO updates
  useEffect(() => {
    const socket = getSocket();

    const handleBoiler5Live = (payload: BoilerLivePayload) => {
      if (!payload || !payload.online || !payload.data) {
        setPlcOnline(false);
        return;
      }

      const d = payload.data;
      setPlcOnline(true);

      const factor =
        typeof payload.gasCorrectionFactor === "number" && Number.isFinite(payload.gasCorrectionFactor)
          ? payload.gasCorrectionFactor
          : null;
      if (factor !== null && factor > 0) setLiveCorrectionFactor(factor);

      const pGasRaw = payload.pressureGas ?? d.PressureGas_5;
      if (typeof pGasRaw === "number" && Number.isFinite(pGasRaw) && pGasRaw > 0) {
        setLivePressureBar(Number(pGasRaw.toFixed(2)));
      }

      const tGasRaw = payload.tempGas ?? d.TempGas_5;
      if (typeof tGasRaw === "number" && Number.isFinite(tGasRaw) && tGasRaw > -20) {
        setLiveTempC(Number(tGasRaw.toFixed(1)));
      }

      const b5Trouble = Boolean(d.burnerTrouble_5 ?? d.burnerTrouble);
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

      const rh5 = d.boilerRunningHour_5 ?? d.boilerRunningHour ?? d.burnerRunningHour_5 ?? d.burnerRunningHour;
      if (typeof rh5 === "number" && Number.isFinite(rh5) && rh5 >= 0) {
        setLiveBoiler5RunHours(Math.round(rh5));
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

  // ── Hybrid Equipment Metrics (Live B4/B5 when PLC Online, Static Fallback Otherwise) ──
  const boiler3Flow = GAS_EQUIPMENT_DEFAULTS.boiler3.fallbackFlowNm3h;
  const boiler3Status = GAS_EQUIPMENT_DEFAULTS.boiler3.fallbackStatus;
  const boiler3RunHours = GAS_EQUIPMENT_DEFAULTS.boiler3.fallbackRunHours;

  const boiler4Flow =
    plcOnline && liveBoiler4Flow !== null ? liveBoiler4Flow : GAS_EQUIPMENT_DEFAULTS.boiler4.fallbackFlowNm3h;
  const boiler4Status: "RUN" | "STANDBY" =
    plcOnline && liveBoiler4Running !== null
      ? liveBoiler4Running
        ? "RUN"
        : "STANDBY"
      : GAS_EQUIPMENT_DEFAULTS.boiler4.fallbackStatus;
  const boiler4RunHours = GAS_EQUIPMENT_DEFAULTS.boiler4.fallbackRunHours;

  const gensetFlow = GAS_EQUIPMENT_DEFAULTS.genset.fallbackFlowNm3h;
  const gensetStatus = GAS_EQUIPMENT_DEFAULTS.genset.fallbackStatus;
  const gensetRunHours = GAS_EQUIPMENT_DEFAULTS.genset.fallbackRunHours;

  const boiler5Flow =
    plcOnline && liveBoiler5Flow !== null ? liveBoiler5Flow : GAS_EQUIPMENT_DEFAULTS.boiler5.fallbackFlowNm3h;
  const boiler5Status: "RUN" | "STANDBY" =
    plcOnline && liveBoiler5Running !== null
      ? liveBoiler5Running
        ? "RUN"
        : "STANDBY"
      : GAS_EQUIPMENT_DEFAULTS.boiler5.fallbackStatus;
  const boiler5RunHours =
    plcOnline && liveBoiler5RunHours !== null
      ? liveBoiler5RunHours
      : GAS_EQUIPMENT_DEFAULTS.boiler5.fallbackRunHours;

  const liveTotalFlowNm3h = Number((boiler3Flow + boiler4Flow + gensetFlow + boiler5Flow).toFixed(1));

  // Gas Condition parameters (LIVE from Boiler-5 PLC when available, else fallback)
  const pressureBar =
    plcOnline && livePressureBar !== null ? livePressureBar : GAS_CONDITION_FALLBACK.pressureBar;
  const tempGasC = plcOnline && liveTempC !== null ? liveTempC : GAS_CONDITION_FALLBACK.tempC;
  const correctionFactor =
    plcOnline && liveCorrectionFactor !== null
      ? liveCorrectionFactor
      : GAS_CONDITION_FALLBACK.correctionFactor;
  const calorificValue = GAS_CONDITION_FALLBACK.calorificValueMmbtuPerNm3;

  // ── 24-Hour Hourly Series (1-hour polling interval, 24h range) ────────────────
  const hourlySeries = useMemo(() => {
    // Aggregate live Boiler 4 & Boiler 5 trend points by WIB hour when available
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

    const avgOrFallback = (bucket: number[], fb: number) =>
      bucket.length > 0
        ? Number((bucket.reduce((s, v) => s + v, 0) / bucket.length).toFixed(1))
        : fb;

    const fact1Hourly = GAS_24H_FALLBACK_CURVES.fact1Boiler3;
    const b4Hourly = GAS_24H_LABELS.map((_, hr) =>
      hasLiveB45History && b4Buckets[hr].length > 0
        ? avgOrFallback(b4Buckets[hr], GAS_24H_FALLBACK_CURVES.fact2Boiler4[hr])
        : GAS_24H_FALLBACK_CURVES.fact2Boiler4[hr]
    );
    const b5Hourly = GAS_24H_LABELS.map((_, hr) =>
      hasLiveB45History && b5Buckets[hr].length > 0
        ? avgOrFallback(b5Buckets[hr], GAS_24H_FALLBACK_CURVES.fact2Boiler5[hr])
        : GAS_24H_FALLBACK_CURVES.fact2Boiler5[hr]
    );
    const fact2Hourly = GAS_24H_LABELS.map((_, hr) => Number((b4Hourly[hr] + b5Hourly[hr]).toFixed(1)));
    const totalHourly = GAS_24H_LABELS.map((_, hr) =>
      Number((fact1Hourly[hr] + fact2Hourly[hr]).toFixed(1))
    );

    return {
      hasLiveB45History,
      fact1Hourly,
      fact2Hourly,
      b4Hourly,
      b5Hourly,
      totalHourly
    };
  }, [boiler24hPoints]);

  // ── Factory 1 & Factory 2 Today & Monthly Totals (Hybrid DB + Live + Fallback) ──
  const dbTodaySm3 = Number(analyticsData?.summary?.todaySm3 ?? 0);
  const dbMonthlySm3 = Number(analyticsData?.summary?.monthlySm3 ?? 0);
  const dbYearlySm3 = Number(analyticsData?.summary?.yearlySm3 ?? 0);

  const fact1TodayNm3 = GAS_EQUIPMENT_DEFAULTS.boiler3.fallbackTodayNm3;
  const fact2TodayNm3 = useMemo(() => {
    if (hourlySeries.hasLiveB45History) {
      const sumB45 = hourlySeries.b4Hourly.reduce((a, b) => a + b, 0) + hourlySeries.b5Hourly.reduce((a, b) => a + b, 0);
      if (sumB45 > 0) return Number(sumB45.toFixed(1));
    }
    return Number(
      (
        GAS_EQUIPMENT_DEFAULTS.boiler4.fallbackTodayNm3 +
        GAS_EQUIPMENT_DEFAULTS.boiler5.fallbackTodayNm3 +
        GAS_EQUIPMENT_DEFAULTS.genset.fallbackTodayNm3
      ).toFixed(1)
    );
  }, [hourlySeries]);

  const totalTodayNm3 = dbTodaySm3 > 0 ? Number(dbTodaySm3.toFixed(1)) : Number((fact1TodayNm3 + fact2TodayNm3).toFixed(1));

  const monthFact1Nm3 = GAS_CONSUMPTION_PERIOD_FALLBACK.monthFact1Nm3;
  const monthFact2Nm3 = GAS_CONSUMPTION_PERIOD_FALLBACK.monthFact2Nm3;
  const totalMonthNm3 =
    dbMonthlySm3 > 0 ? Number(dbMonthlySm3.toFixed(1)) : Number((monthFact1Nm3 + monthFact2Nm3).toFixed(1));

  const yearTotalNm3 =
    dbYearlySm3 > 0
      ? Number(dbYearlySm3.toFixed(1))
      : Number((GAS_CONSUMPTION_PERIOD_FALLBACK.yearFact1Nm3 + GAS_CONSUMPTION_PERIOD_FALLBACK.yearFact2Nm3).toFixed(1));

  // ── Energy (MMBTU) & Real-Time USD/IDR Cost Calculations ────────────────────
  const effectiveFxRate = analyticsData?.summary?.currentUsdIdrRate || usdToIdr || 16200;
  const todayMmbtu = Number((totalTodayNm3 * NM3_TO_MMBTU).toFixed(1));
  const monthMmbtu = Number((totalMonthNm3 * NM3_TO_MMBTU).toFixed(1));

  const todayCostUsd =
    typeof analyticsData?.summary?.todayCostUsd === "number" && analyticsData.summary.todayCostUsd > 0
      ? analyticsData.summary.todayCostUsd
      : Number((todayMmbtu * gasConfig.usdPerMmbtu).toFixed(2));
  const todayCostIdr =
    typeof analyticsData?.summary?.todayCostIdr === "number" && analyticsData.summary.todayCostIdr > 0
      ? analyticsData.summary.todayCostIdr
      : Math.round(todayCostUsd * effectiveFxRate);

  const monthCostUsd =
    typeof analyticsData?.summary?.monthlyCostUsd === "number" && analyticsData.summary.monthlyCostUsd > 0
      ? analyticsData.summary.monthlyCostUsd
      : Number((monthMmbtu * gasConfig.usdPerMmbtu).toFixed(2));
  const monthCostIdr =
    typeof analyticsData?.summary?.monthlyCostIdr === "number" && analyticsData.summary.monthlyCostIdr > 0
      ? analyticsData.summary.monthlyCostIdr
      : Math.round(monthCostUsd * effectiveFxRate);

  // ── Equipment Status Table Rows ─────────────────────────────────────────────
  const machineStatusRows = useMemo(
    () => [
      {
        id: "boiler3",
        name: "Boiler 3 (6t)",
        factory: "Fact-1",
        status: boiler3Status,
        flowNm3h: boiler3Flow,
        runHours: boiler3RunHours,
        isLive: false
      },
      {
        id: "boiler4",
        name: "Boiler 4 (6t)",
        factory: "Fact-2",
        status: boiler4Status,
        flowNm3h: boiler4Flow,
        runHours: boiler4RunHours,
        isLive: plcOnline
      },
      {
        id: "genset",
        name: "Genset CAT 1350",
        factory: "Fact-2",
        status: gensetStatus,
        flowNm3h: gensetFlow,
        runHours: gensetRunHours,
        isLive: false
      },
      {
        id: "boiler5",
        name: "Boiler 5 (18t)",
        factory: "Fact-2",
        status: boiler5Status,
        flowNm3h: boiler5Flow,
        runHours: boiler5RunHours,
        isLive: plcOnline
      }
    ],
    [
      boiler3Status,
      boiler3Flow,
      boiler3RunHours,
      boiler4Status,
      boiler4Flow,
      boiler4RunHours,
      gensetStatus,
      gensetFlow,
      gensetRunHours,
      boiler5Status,
      boiler5Flow,
      boiler5RunHours,
      plcOnline
    ]
  );

  // ── Gas Condition & Quality Rows (A2: Pressure, Temp, Correction Factor, Calorific Value) ──
  const gasConditionRows = useMemo(
    () => [
      {
        key: "pressure",
        parameter: "Pressure Gas",
        valueText: `${formatIdNum(pressureBar, 2)} bar`,
        standardText: "4,0 – 5,5 bar",
        ok: pressureBar >= 3.5 && pressureBar <= 6.0,
        isLive: plcOnline && livePressureBar !== null
      },
      {
        key: "temp",
        parameter: "Temp Gas",
        valueText: `${formatIdNum(tempGasC, 1)} °C`,
        standardText: "15 – 40 °C",
        ok: tempGasC >= 10 && tempGasC <= 45,
        isLive: plcOnline && liveTempC !== null
      },
      {
        key: "correction",
        parameter: "Correction Factor",
        valueText: formatIdNum(correctionFactor, 4),
        standardText: "0,95 – 1,15",
        ok: correctionFactor >= 0.9 && correctionFactor <= 1.2,
        isLive: plcOnline && liveCorrectionFactor !== null
      },
      {
        key: "hhv",
        parameter: "Calorific Value",
        valueText: `${formatIdNum(calorificValue, 5)} MMBTU/Nm³`,
        standardText: "≥ 0,0350",
        ok: calorificValue >= 0.035,
        isLive: false
      }
    ],
    [pressureBar, tempGasC, correctionFactor, calorificValue, plcOnline, livePressureBar, liveTempC, liveCorrectionFactor]
  );

  const compliancePct = useMemo(() => {
    const passCount = gasConditionRows.filter((r) => r.ok).length;
    return Number(((passCount / gasConditionRows.length) * 100).toFixed(2));
  }, [gasConditionRows]);

  // ── Period Consumption Table Rows ───────────────────────────────────────────
  const consumptionTableRows = useMemo(
    () => [
      {
        period: "Hari Ini",
        periodEn: "Today",
        fact1: fact1TodayNm3,
        fact2: fact2TodayNm3,
        total: totalTodayNm3
      },
      {
        period: "Kemarin",
        periodEn: "Yesterday",
        fact1: GAS_CONSUMPTION_PERIOD_FALLBACK.yesterdayFact1Nm3,
        fact2: GAS_CONSUMPTION_PERIOD_FALLBACK.yesterdayFact2Nm3,
        total: Number(
          (
            GAS_CONSUMPTION_PERIOD_FALLBACK.yesterdayFact1Nm3 +
            GAS_CONSUMPTION_PERIOD_FALLBACK.yesterdayFact2Nm3
          ).toFixed(1)
        )
      },
      {
        period: "Bulan Ini",
        periodEn: "This Month",
        fact1: monthFact1Nm3,
        fact2: monthFact2Nm3,
        total: totalMonthNm3
      },
      {
        period: "Bulan Lalu",
        periodEn: "Last Month",
        fact1: GAS_CONSUMPTION_PERIOD_FALLBACK.lastMonthFact1Nm3,
        fact2: GAS_CONSUMPTION_PERIOD_FALLBACK.lastMonthFact2Nm3,
        total: Number(
          (
            GAS_CONSUMPTION_PERIOD_FALLBACK.lastMonthFact1Nm3 +
            GAS_CONSUMPTION_PERIOD_FALLBACK.lastMonthFact2Nm3
          ).toFixed(1)
        )
      },
      {
        period: "Tahun Ini",
        periodEn: "This Year",
        fact1: GAS_CONSUMPTION_PERIOD_FALLBACK.yearFact1Nm3,
        fact2: GAS_CONSUMPTION_PERIOD_FALLBACK.yearFact2Nm3,
        total: yearTotalNm3
      }
    ],
    [fact1TodayNm3, fact2TodayNm3, totalTodayNm3, monthFact1Nm3, monthFact2Nm3, totalMonthNm3, yearTotalNm3]
  );

  // ── Chart: Tren Konsumsi Gas (24 Jam Terakhir — Interval Per 1 Jam) ─────────
  const trendChartData = useMemo(
    () => ({
      labels: GAS_24H_LABELS,
      datasets: [
        {
          label: isEn ? "Total Gas (Nm³/h)" : "Total Gas (Nm³/h)",
          data: hourlySeries.totalHourly,
          borderColor: "#f59e0b",
          backgroundColor: isDark ? "rgba(245, 158, 11, 0.16)" : "rgba(245, 158, 11, 0.18)",
          borderWidth: 2.3,
          pointRadius: 2.3,
          pointHoverRadius: 4.5,
          pointBackgroundColor: "#f59e0b",
          tension: 0.32,
          fill: true
        },
        {
          label: "Fact-2 (B4 + B5)",
          data: hourlySeries.fact2Hourly,
          borderColor: "#10b981",
          backgroundColor: "#10b981",
          borderWidth: 1.8,
          pointRadius: 1.8,
          pointHoverRadius: 4,
          tension: 0.32,
          fill: false
        },
        {
          label: "Fact-1 (Boiler 3)",
          data: hourlySeries.fact1Hourly,
          borderColor: "#0ea5e9",
          backgroundColor: "#0ea5e9",
          borderWidth: 1.8,
          pointRadius: 1.8,
          pointHoverRadius: 4,
          tension: 0.32,
          fill: false
        }
      ]
    }),
    [hourlySeries, isDark, isEn]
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
            boxWidth: 9,
            boxHeight: 9,
            usePointStyle: true,
            pointStyle: "circle",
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
            label: (ctx) => ` ${ctx.dataset.label}: ${formatIdNum(Number(ctx.parsed.y ?? 0), 1)} Nm³/h`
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
          beginAtZero: true,
          ticks: {
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 10, weight: "bold" }
          },
          grid: { color: isDark ? "rgba(51, 65, 85, 0.35)" : "rgba(172, 211, 255, 0.35)" },
          title: {
            display: true,
            text: "Nm³/h",
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 10, weight: "bold" }
          }
        }
      }
    }),
    [isDark]
  );

  // ── Row 2 Left: Diagram Alir Sistem Gas (Realtime) — Exact Mockup Flow ──────
  // Sumber Gas (PGN) -> Gas Meter -> Gas Header (P: X bar) -> 4 Equipment Units
  const renderGasFlowDiagram = (scalePct = 100) => {
    const scale = scalePct / 100;
    // Exact vertical Y centers for 4 cards of h-[56px] + 10px gap = 254px total height
    const branchYCenters = [28, 94, 160, 226];

    const equipmentNodes = [
      {
        id: "boiler3",
        title: "Boiler 3 (6 ton)",
        factory: "Fact-1",
        status: boiler3Status,
        flow: boiler3Flow,
        isLive: false,
        kind: "boiler" as const
      },
      {
        id: "boiler4",
        title: "Boiler 4 (6 ton)",
        factory: "Fact-2",
        status: boiler4Status,
        flow: boiler4Flow,
        isLive: plcOnline,
        kind: "boiler" as const
      },
      {
        id: "genset",
        title: "Genset Caterpillar 1350 kVA",
        factory: "Fact-2",
        status: gensetStatus,
        flow: gensetFlow,
        isLive: false,
        kind: "genset" as const
      },
      {
        id: "boiler5",
        title: "Boiler 5 (18 ton)",
        factory: "Fact-2",
        status: boiler5Status,
        flow: boiler5Flow,
        isLive: plcOnline,
        kind: "boiler" as const
      }
    ];

    return (
      <div className="overflow-x-auto scrollbar-thin">
        <div className="min-w-[830px] flex justify-center rounded-xl border border-[#acd3ff]/70 dark:border-slate-800 bg-gradient-to-br from-[#061834] via-[#0a2549] to-[#05142b] p-5 shadow-inner">
          <div
            className="mx-auto w-fit transition-transform duration-150 origin-top"
            style={
              scale !== 1
                ? { transform: `scale(${scale})`, marginBottom: `${Math.max(0, (scale - 1) * 260)}px` }
                : undefined
            }
          >
            <div className="grid grid-cols-[132px_36px_162px_36px_142px_46px_252px] items-center">
              {/* NODE 1: Sumber Gas (PGN) */}
              <div className="flex flex-col items-center text-center">
                <div className="w-24 h-20 flex items-center justify-center">
                  {/* Golden Industrial PGN Regulator / Valve Station SVG */}
                  <svg className="w-24 h-20 drop-shadow" viewBox="0 0 96 80" fill="none">
                    {/* Horizontal Main Pipe */}
                    <rect x="6" y="42" width="84" height="10" rx="3" fill="#eab308" stroke="#fef08a" strokeWidth="1.2" />
                    {/* Left & Right Flanges */}
                    <rect x="10" y="36" width="6" height="22" rx="1.5" fill="#ca8a04" stroke="#fef08a" strokeWidth="1" />
                    <rect x="80" y="36" width="6" height="22" rx="1.5" fill="#ca8a04" stroke="#fef08a" strokeWidth="1" />
                    {/* Center Regulator Dome */}
                    <rect x="34" y="28" width="28" height="28" rx="6" fill="#facc15" stroke="#fef9c3" strokeWidth="1.4" />
                    <rect x="44" y="14" width="8" height="16" rx="2" fill="#eab308" />
                    {/* Top Handwheel */}
                    <rect x="31" y="10" width="34" height="5" rx="2.5" fill="#fde047" stroke="#a16207" strokeWidth="1" />
                    {/* Pressure Gauge Dial */}
                    <circle cx="67" cy="24" r="7" fill="#0f172a" stroke="#facc15" strokeWidth="2" />
                    <path d="M67 24l3.5-3" stroke="#38bdf8" strokeWidth="1.6" strokeLinecap="round" />
                    <rect x="65.5" y="31" width="3" height="11" fill="#eab308" />
                    {/* Stand Legs */}
                    <rect x="24" y="52" width="5" height="14" rx="1" fill="#a16207" />
                    <rect x="67" y="52" width="5" height="14" rx="1" fill="#a16207" />
                    <rect x="18" y="64" width="60" height="4" rx="2" fill="#713f12" />
                  </svg>
                </div>
                <div className="mt-1.5 w-full rounded-lg border border-sky-400/50 bg-[#0b2a52]/90 px-2.5 py-2 shadow-sm">
                  <div className="text-xs font-extrabold text-white leading-tight">Sumber Gas</div>
                  <div className="text-[11px] font-bold text-amber-300">(PGN)</div>
                </div>
              </div>

              {/* ARROW 1: PGN -> Gas Meter */}
              <div className="flex items-center justify-center text-amber-400">
                <svg width="36" height="20" viewBox="0 0 36 20" fill="none">
                  <path d="M0 10H26" stroke="currentColor" strokeWidth="3.5" />
                  <path d="M23 4L35 10L23 16Z" fill="currentColor" />
                </svg>
              </div>

              {/* NODE 2: Gas Meter */}
              <div className="flex flex-col items-center text-center">
                <div className="w-28 h-20 flex items-center justify-center">
                  {/* Industrial Gas Meter SVG */}
                  <svg className="w-28 h-20 drop-shadow" viewBox="0 0 112 80" fill="none">
                    {/* Side Pipe Stubs */}
                    <rect x="4" y="40" width="16" height="10" rx="2" fill="#eab308" />
                    <rect x="92" y="40" width="16" height="10" rx="2" fill="#eab308" />
                    {/* Meter Housing */}
                    <rect x="18" y="14" width="76" height="54" rx="8" fill="#cbd5e1" stroke="#f8fafc" strokeWidth="1.6" />
                    <rect x="24" y="20" width="64" height="42" rx="5" fill="#e2e8f0" stroke="#94a3b8" strokeWidth="1.2" />
                    {/* Digital Readout Screen */}
                    <rect x="31" y="26" width="50" height="16" rx="2.5" fill="#0f172a" stroke="#38bdf8" strokeWidth="1.2" />
                    <text
                      x="56"
                      y="37"
                      textAnchor="middle"
                      fill="#4ade80"
                      fontSize="8.5"
                      fontWeight="800"
                      fontFamily="ui-monospace, monospace"
                    >
                      {formatIdNum(liveTotalFlowNm3h, 1)}
                    </text>
                    {/* Bottom Dial Dots */}
                    <circle cx="40" cy="51" r="4" fill="#334155" />
                    <circle cx="56" cy="51" r="4" fill="#0ea5e9" />
                    <circle cx="72" cy="51" r="4" fill="#334155" />
                  </svg>
                </div>
                <div className="mt-1.5 w-full rounded-lg border border-sky-400/55 bg-[#0b2a52]/90 px-2.5 py-2 shadow-sm">
                  <div className="text-xs font-extrabold text-white">Gas Meter</div>
                  <div className="mt-0.5 font-mono text-sm font-extrabold text-emerald-400 leading-tight">
                    {formatIdNum(liveTotalFlowNm3h, 1)} <span className="text-[10.5px]">Nm³/h</span>
                  </div>
                  <div className="mt-1 pt-1 border-t border-sky-400/25 text-[10px] font-semibold text-sky-200">
                    {isEn ? "Totalizer (Today)" : "Totalizer (Hari Ini)"}
                  </div>
                  <div className="font-mono text-xs font-extrabold text-amber-300">
                    {formatIdNum(totalTodayNm3, 1)} Nm³
                  </div>
                </div>
              </div>

              {/* ARROW 2: Gas Meter -> Gas Header */}
              <div className="flex items-center justify-center text-amber-400">
                <svg width="36" height="20" viewBox="0 0 36 20" fill="none">
                  <path d="M0 10H26" stroke="currentColor" strokeWidth="3.5" />
                  <path d="M23 4L35 10L23 16Z" fill="currentColor" />
                </svg>
              </div>

              {/* NODE 3: Gas Header */}
              <div className="flex flex-col items-center text-center">
                <div className="w-28 h-20 flex items-center justify-center">
                  {/* Industrial Yellow Gas Header Vessel SVG */}
                  <svg className="w-28 h-20 drop-shadow" viewBox="0 0 112 80" fill="none">
                    {/* Top Safety Nozzle */}
                    <rect x="52" y="16" width="8" height="12" rx="1.5" fill="#ca8a04" />
                    <rect x="47" y="12" width="18" height="5" rx="2" fill="#fde047" />
                    {/* Horizontal Pressure Tank Body */}
                    <rect x="12" y="26" width="88" height="28" rx="14" fill="#eab308" stroke="#fef08a" strokeWidth="1.6" />
                    {/* Specular Highlight */}
                    <rect x="22" y="31" width="68" height="5" rx="2.5" fill="#fef9c3" opacity="0.55" />
                    {/* Saddles / Legs */}
                    <rect x="26" y="54" width="8" height="12" rx="1.5" fill="#a16207" />
                    <rect x="78" y="54" width="8" height="12" rx="1.5" fill="#a16207" />
                    <rect x="20" y="64" width="72" height="4" rx="2" fill="#713f12" />
                  </svg>
                </div>
                <div className="mt-1.5 w-full rounded-lg border border-sky-400/55 bg-[#0b2a52]/90 px-2.5 py-2 shadow-sm">
                  <div className="flex items-center justify-center gap-1.5">
                    <span className="text-xs font-extrabold text-white">Gas Header</span>
                    <span
                      title={plcOnline ? "Live PLC Pressure" : "Preview Pressure"}
                      className={`w-1.5 h-1.5 rounded-full ${
                        plcOnline && livePressureBar !== null ? "bg-emerald-400 animate-pulse" : "bg-amber-400"
                      }`}
                    />
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-extrabold text-amber-300">
                    P : {formatIdNum(pressureBar, 2)} bar
                  </div>
                  <div className="font-mono text-[10px] font-bold text-sky-200">
                    T : {formatIdNum(tempGasC, 1)} °C
                  </div>
                </div>
              </div>

              {/* 4-BRANCH MANIFOLD CONNECTOR: Gas Header -> 4 Equipment Units */}
              <div className="h-[254px] flex items-center justify-center text-amber-400">
                <svg width="46" height="254" viewBox="0 0 46 254" fill="none">
                  <path d="M0 127H16" stroke="currentColor" strokeWidth="3.2" />
                  <path d="M16 28V226" stroke="currentColor" strokeWidth="3.2" />
                  {branchYCenters.map((y) => (
                    <g key={y}>
                      <path d={`M16 ${y}H36`} stroke="currentColor" strokeWidth="2.8" />
                      <path d={`M33 ${y - 5}L44 ${y}L33 ${y + 5}Z`} fill="currentColor" />
                    </g>
                  ))}
                </svg>
              </div>

              {/* COL 4: 4 Gas Equipment Units (Boiler 3, Boiler 4, Genset CAT 1350 kVA, Boiler 5) */}
              <div className="space-y-2.5">
                {equipmentNodes.map((eq) => {
                  const isRunning = eq.status === "RUN";
                  return (
                    <div
                      key={eq.id}
                      className="h-[56px] rounded-xl border border-sky-400/55 bg-[#0b2a52]/95 px-2.5 py-1.5 shadow-sm flex items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {/* Equipment Mini Icon */}
                        {eq.kind === "genset" ? (
                          <div className="w-10 h-9 rounded-lg bg-amber-400/20 border border-amber-400/60 flex flex-col items-center justify-center shrink-0">
                            <span className="text-[9px] font-black tracking-tight text-amber-300 leading-none">CAT</span>
                            <span className="text-[7.5px] font-bold text-amber-100 leading-tight">1350</span>
                          </div>
                        ) : (
                          <div className="w-10 h-9 rounded-lg bg-sky-400/15 border border-sky-300/50 flex items-center justify-center shrink-0">
                            <svg className="w-7 h-6 text-slate-200" viewBox="0 0 36 28" fill="none">
                              <rect x="4" y="6" width="24" height="16" rx="5" fill="#cbd5e1" stroke="#f8fafc" strokeWidth="1.2" />
                              <rect x="26" y="10" width="6" height="8" rx="1.5" fill="#38bdf8" />
                              <rect x="11" y="2" width="4" height="5" rx="1" fill="#94a3b8" />
                              <circle cx="14" cy="14" r="3" fill={isRunning ? "#22c55e" : "#64748b"} />
                            </svg>
                          </div>
                        )}

                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-[11.5px] font-extrabold text-white truncate leading-tight">
                              {eq.title}
                            </span>
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5 text-[9.5px] font-bold">
                            <span
                              className={`px-1.5 py-0.2 rounded text-[8.5px] font-extrabold ${
                                eq.factory === "Fact-1"
                                  ? "bg-emerald-500/25 text-emerald-300 border border-emerald-400/40"
                                  : "bg-sky-500/25 text-sky-200 border border-sky-400/40"
                              }`}
                            >
                              {eq.factory}
                            </span>
                            <span className="font-mono text-amber-300">
                              {formatIdNum(eq.flow, 1)} Nm³/h
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-col items-end justify-center gap-0.5 shrink-0">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[9px] font-extrabold ${
                            isRunning
                              ? "bg-emerald-500 text-white"
                              : "bg-slate-600/80 text-slate-200"
                          }`}
                        >
                          {eq.status}
                        </span>
                        <span
                          className={`text-[8px] font-extrabold tracking-wide ${
                            eq.isLive ? "text-emerald-300" : "text-amber-300/90"
                          }`}
                        >
                          {eq.isLive ? "● LIVE" : "● Statis"}
                        </span>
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
      <GasSubNav active="overview" />

      {/* ═══════════ HEADER BANNER ═══════════ */}
      <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 px-4 py-3 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-400/45 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
              <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
                <path d="M12.74 2.13c-.33-.26-.8-.19-1.03.16C9.59 5.5 7 7.98 7 12.2A5 5 0 0017 12.2c0-2.76-1.45-4.73-2.66-6.29-.3-.38-.88-.24-.98.23-.15.72-.48 1.46-1.08 1.98-.11.1-.28.01-.27-.14.12-1.88.95-4.24.73-5.85z" />
              </svg>
            </span>
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-extrabold text-[#002b5c] dark:text-slate-100 tracking-tight truncate">
                {isEn ? "GAS UTILITY (PGN & BOILER SYSTEM)" : "SISTEM GAS ALAM (PGN & BOILER)"}
              </h1>
              <p className="text-[11px] sm:text-xs font-medium text-[#47729f] dark:text-slate-400">
                {isEn
                  ? "PGN Gas Flow, Header Pressure, Boiler & Genset Status, Consumption & Operational Cost Monitoring"
                  : "Monitoring Aliran Gas PGN, Tekanan Header, Status Mesin Boiler & Genset serta Biaya Operasional"}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <GasLiveBadge online={plcOnline} />
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/35">
              <span className="w-2 h-2 rounded-full bg-emerald-500" />
              {isEn ? "System Normal" : "Sistem Normal"}
            </span>
          </div>
        </div>
      </div>

      {/* ═══════════ ROW 1: 5 TOP KPI CARDS (EXACT MOCKUP TITLES & ORDER) ═══════════ */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3">
        {/* KPI 1: Total Konsumsi Gas Hari Ini */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
              {isEn ? "Total Gas Consumption Today" : "Total Konsumsi Gas Hari Ini"}
            </span>
            <span
              title={
                dbTodaySm3 > 0 || hourlySeries.hasLiveB45History
                  ? "Hybrid: Live PLC B4/B5 + Statis B3/Genset"
                  : "Preview statis sementara"
              }
              className={`w-2 h-2 rounded-full shrink-0 ${
                dbTodaySm3 > 0 || plcOnline ? "bg-emerald-500" : "bg-amber-400"
              }`}
            />
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
              <svg className="w-4.5 h-4.5" fill="currentColor" viewBox="0 0 24 24">
                <path d="M12.74 2.13c-.33-.26-.8-.19-1.03.16C9.59 5.5 7 7.98 7 12.2A5 5 0 0017 12.2c0-2.76-1.45-4.73-2.66-6.29-.3-.38-.88-.24-.98.23-.15.72-.48 1.46-1.08 1.98-.11.1-.28.01-.27-.14.12-1.88.95-4.24.73-5.85z" />
              </svg>
            </span>
            <div className="min-w-0">
              <div className="text-xl font-extrabold font-mono text-emerald-600 dark:text-emerald-400 leading-tight">
                {formatIdNum(totalTodayNm3, 1)} <span className="text-xs font-bold">Nm³</span>
              </div>
              <div className="mt-0.5 text-[10.5px] font-mono font-bold text-[#47729f] dark:text-slate-400 leading-tight">
                {formatIdNum(todayMmbtu, 1)} MMBTU
              </div>
            </div>
          </div>
          <div className="mt-2 text-[10.5px] font-mono font-semibold text-[#47729f] dark:text-slate-400">
            PGN Totalizer (Fact-1 + Fact-2)
          </div>
        </div>

        {/* KPI 2: Konsumsi Gas Fact-1 (Boiler 3) */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
              {isEn ? "Fact-1 Gas Consumption" : "Konsumsi Gas Fact-1"}
            </span>
            <span
              title={isEn ? "Static preview (Boiler 3 sensor API pending)" : "Data statis (API sensor Boiler 3 belum tersedia)"}
              className="w-2 h-2 rounded-full bg-amber-400 shrink-0"
            />
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <svg className="w-4.5 h-4.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 21h18M4 21V10l5 3V10l5 3V6h6v15" />
              </svg>
            </span>
            <div className="min-w-0">
              <div className="text-xl font-extrabold font-mono text-[#002b5c] dark:text-slate-100 leading-tight">
                {formatIdNum(fact1TodayNm3, 1)} <span className="text-xs font-bold">Nm³</span>
              </div>
              <div className="mt-0.5 text-[10.5px] font-mono font-bold text-emerald-600 dark:text-emerald-400 leading-tight">
                {formatIdNum(fact1TodayNm3 * NM3_TO_MMBTU, 1)} MMBTU{" "}
                <span className="font-sans font-semibold text-[#47729f] dark:text-slate-400">
                  {isEn ? "today" : "hari ini"}
                </span>
              </div>
            </div>
          </div>
          <div className="mt-2 text-[10.5px] font-mono font-semibold text-[#47729f] dark:text-slate-400">
            Boiler 3 (6 ton)
          </div>
        </div>

        {/* KPI 3: Konsumsi Gas Fact-2 (Boiler 4, Boiler 5 & Genset CAT) */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
              {isEn ? "Fact-2 Gas Consumption" : "Konsumsi Gas Fact-2"}
            </span>
            <span
              title={
                plcOnline || hourlySeries.hasLiveB45History
                  ? "Hybrid: Boiler 4 & Boiler 5 LIVE PLC + Genset Statis"
                  : "Data statis (PLC Boiler 4/5 standby)"
              }
              className={`w-2 h-2 rounded-full shrink-0 ${
                plcOnline || hourlySeries.hasLiveB45History ? "bg-emerald-500 animate-pulse" : "bg-amber-400"
              }`}
            />
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-cyan-500/12 text-cyan-600 dark:text-cyan-400 flex items-center justify-center shrink-0">
              <svg className="w-4.5 h-4.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 21h18M4 21V10l5 3V10l5 3V6h6v15" />
              </svg>
            </span>
            <div className="min-w-0">
              <div className="text-xl font-extrabold font-mono text-[#002b5c] dark:text-slate-100 leading-tight">
                {formatIdNum(fact2TodayNm3, 1)} <span className="text-xs font-bold">Nm³</span>
              </div>
              <div className="mt-0.5 text-[10.5px] font-mono font-bold text-cyan-600 dark:text-cyan-400 leading-tight">
                {formatIdNum(fact2TodayNm3 * NM3_TO_MMBTU, 1)} MMBTU{" "}
                <span className="font-sans font-semibold text-[#47729f] dark:text-slate-400">
                  {isEn ? "today" : "hari ini"}
                </span>
              </div>
            </div>
          </div>
          <div className="mt-2 text-[10.5px] font-mono font-semibold text-[#47729f] dark:text-slate-400 truncate">
            Boiler 4, Boiler 5 & Genset CAT
          </div>
        </div>

        {/* KPI 4: Konsumsi Gas Bulan Ini */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
              {isEn ? "Monthly Gas Consumption" : "Konsumsi Gas Bulan Ini"}
            </span>
            <span
              title={dbMonthlySm3 > 0 ? "Data akumulasi PostgreSQL" : "Preview statis sementara"}
              className={`w-2 h-2 rounded-full shrink-0 ${dbMonthlySm3 > 0 ? "bg-emerald-500" : "bg-amber-400"}`}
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
              <div className="text-xl font-extrabold font-mono text-[#002b5c] dark:text-slate-100 leading-tight">
                {formatIdNum(totalMonthNm3, 1)} <span className="text-xs font-bold">Nm³</span>
              </div>
              <div className="mt-0.5 text-[10.5px] font-mono font-bold text-indigo-600 dark:text-indigo-400 leading-tight">
                {formatIdNum(monthMmbtu, 1)} MMBTU
              </div>
            </div>
          </div>
          <div className="mt-2 text-[10.5px] font-semibold text-[#47729f] dark:text-slate-400">
            {isEn ? "Total month-to-date" : "Total akumulasi bulan ini"}
          </div>
        </div>

        {/* KPI 5: Pressure Gas (LIVE from Boiler-5 PLC when Online) */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
              Pressure Gas
            </span>
            <span
              title={
                plcOnline && livePressureBar !== null
                  ? "LIVE PressureGas_5 dari PLC Boiler-5"
                  : "Preview statis (menunggu PLC)"
              }
              className={`w-2 h-2 rounded-full shrink-0 ${
                plcOnline && livePressureBar !== null ? "bg-emerald-500 animate-pulse" : "bg-amber-400"
              }`}
            />
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-orange-500/15 text-orange-600 dark:text-orange-400 flex items-center justify-center shrink-0">
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <circle cx="12" cy="12" r="8" />
                <path strokeLinecap="round" d="M12 12l3.5-3.5M8.5 16h7" />
              </svg>
            </span>
            <div className="min-w-0">
              <div className="text-xl font-extrabold font-mono text-amber-600 dark:text-amber-400 leading-tight">
                {formatIdNum(pressureBar, 2)} <span className="text-xs font-bold">bar</span>
              </div>
              <div className="mt-0.5 text-[10.5px] font-mono font-bold text-[#47729f] dark:text-slate-400 leading-tight">
                Temp {formatIdNum(tempGasC, 1)} °C
              </div>
            </div>
          </div>
          <div className="mt-2 text-[10.5px] font-semibold text-[#47729f] dark:text-slate-400">
            {plcOnline && livePressureBar !== null
              ? isEn
                ? "Gas Header (PLC Live)"
                : "Gas Header (PLC Live)"
              : isEn
                ? "Gas Header PGN (Realtime)"
                : "Gas Header PGN (Realtime)"}
          </div>
        </div>
      </section>

      {/* ═══════════ ROW 2: DIAGRAM ALIR SISTEM GAS + STATUS MESIN & PARAMETER GAS ═══════════ */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* LEFT (8 cols): Diagram Alir Sistem Gas (Realtime) */}
        <div className="xl:col-span-8 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-6 h-6 rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 24 24">
                  <path d="M12.74 2.13c-.33-.26-.8-.19-1.03.16C9.59 5.5 7 7.98 7 12.2A5 5 0 0017 12.2c0-2.76-1.45-4.73-2.66-6.29-.3-.38-.88-.24-.98.23-.15.72-.48 1.46-1.08 1.98-.11.1-.28.01-.27-.14.12-1.88.95-4.24.73-5.85z" />
                </svg>
              </span>
              <h2 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                {isEn ? "Gas System Flow Diagram (Realtime)" : "Diagram Alir Sistem Gas (Realtime)"}
              </h2>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <GasLiveBadge online={plcOnline} compact />
              <GasZoomExpandButton
                onClick={() => {
                  setDiagramZoom(100);
                  setZoomView("diagram");
                }}
              />
            </div>
          </div>

          <div className="p-3 sm:p-4 flex-1 flex flex-col justify-center">
            {renderGasFlowDiagram(100)}
          </div>
        </div>

        {/* RIGHT (4 cols): Stacked Status Mesin + Parameter & Kondisi Gas */}
        <div className="xl:col-span-4 flex flex-col gap-4">
          {/* Card 1: Status Mesin (4 Equipment Units) */}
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
                  {isEn ? "Machine Status" : "Status Mesin"}
                </h3>
              </div>
              <GasLiveBadge online={plcOnline} compact />
            </div>

            <div className="p-3">
              <div className="overflow-x-auto scrollbar-thin">
                <table className="w-full min-w-[320px] text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-[#acd3ff]/50 dark:border-slate-800 text-[10.5px] font-bold text-[#47729f] dark:text-slate-400">
                      <th className="py-1.5 px-1.5 text-left">{isEn ? "Machine" : "Mesin"}</th>
                      <th className="py-1.5 px-1.5 text-center">Status</th>
                      <th className="py-1.5 px-1.5 text-right">Flow (Nm³/h)</th>
                      <th className="py-1.5 px-1.5 text-right">Run Hour</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {machineStatusRows.map((m) => (
                      <tr key={m.id} className="hover:bg-[#f8fbff] dark:hover:bg-slate-900/50">
                        <td className="py-2 px-1.5 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <span
                              title={m.isLive ? "Live PLC" : "Static preview"}
                              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                m.isLive ? "bg-emerald-500 animate-pulse" : "bg-amber-400"
                              }`}
                            />
                            <span className="font-extrabold text-[#002b5c] dark:text-slate-100">
                              {m.name}
                            </span>
                          </div>
                        </td>
                        <td className="py-2 px-1.5 text-center">
                          <span
                            className={`inline-flex px-2 py-0.5 rounded-md text-[9.5px] font-extrabold ${
                              m.status === "RUN"
                                ? "bg-emerald-500 text-white"
                                : "bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
                            }`}
                          >
                            {m.status}
                          </span>
                        </td>
                        <td className="py-2 px-1.5 text-right font-mono font-bold text-[#002b5c] dark:text-slate-200 whitespace-nowrap">
                          {formatIdNum(m.flowNm3h, 1)}
                        </td>
                        <td className="py-2 px-1.5 text-right font-mono font-extrabold text-[#002b5c] dark:text-slate-100 whitespace-nowrap">
                          {formatIdInt(m.runHours)} h
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Card 2: Parameter & Kondisi Gas (A2) */}
          <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex-1 flex flex-col">
            <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-6 h-6 rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
                  </svg>
                </span>
                <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                  {isEn ? "Gas Parameters & Condition" : "Parameter & Kondisi Gas"}
                </h3>
              </div>
              <GasLiveBadge online={plcOnline} compact />
            </div>

            <div className="p-3 flex-1 flex flex-col">
              <div className="overflow-x-auto scrollbar-thin flex-1">
                <table className="w-full min-w-[320px] text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-[#acd3ff]/50 dark:border-slate-800 text-[10.5px] font-bold text-[#47729f] dark:text-slate-400">
                      <th className="py-1.5 px-1.5 text-left">Parameter</th>
                      <th className="py-1.5 px-1.5 text-right">{isEn ? "Actual" : "Nilai"}</th>
                      <th className="py-1.5 px-1.5 text-center">{isEn ? "Standard" : "Standar"}</th>
                      <th className="py-1.5 px-1.5 text-center">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {gasConditionRows.map((row) => (
                      <tr key={row.key} className="hover:bg-[#f8fbff] dark:hover:bg-slate-900/50">
                        <td className="py-2 px-1.5 font-bold text-[#002b5c] dark:text-slate-100 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1.5">
                            <span
                              title={row.isLive ? "Live PLC" : "Static standard"}
                              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                row.isLive ? "bg-emerald-500 animate-pulse" : "bg-amber-400"
                              }`}
                            />
                            <span>{row.parameter}</span>
                          </span>
                        </td>
                        <td className="py-2 px-1.5 text-right font-mono font-bold text-[#002b5c] dark:text-slate-200 whitespace-nowrap">
                          {row.valueText}
                        </td>
                        <td className="py-2 px-1.5 text-center font-mono text-[10.5px] font-semibold text-[#47729f] dark:text-slate-400 whitespace-nowrap">
                          {row.standardText}
                        </td>
                        <td className="py-2 px-1.5 text-center">
                          <span
                            className={`inline-flex w-5 h-5 rounded-full text-white items-center justify-center text-[11px] font-extrabold ${
                              row.ok ? "bg-emerald-500" : "bg-amber-500"
                            }`}
                          >
                            {row.ok ? "✓" : "!"}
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

      {/* ═══════════ ROW 3: TREN GAS (24H HOURLY) + KONSUMSI GAS + KONSUMSI & BIAYA GAS ═══════════ */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* Card 1 (5 cols): Tren Konsumsi Gas (24 Jam Terakhir — Interval 1 Jam) */}
        <div className="lg:col-span-5 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                {isEn ? "Gas Consumption Trend (24h)" : "Tren Konsumsi Gas (24 Jam Terakhir)"}
              </h3>
              <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border border-amber-300/70 dark:border-amber-700/60 whitespace-nowrap">
                {isEn ? "1h Interval" : "Per 1 Jam"}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <GasLiveBadge online={hourlySeries.hasLiveB45History || plcOnline} compact />
              <GasZoomExpandButton onClick={() => setZoomView("trend")} />
            </div>
          </div>
          <div className="p-3.5 flex-1 flex flex-col justify-center">
            <div className="h-[255px] w-full">
              <Line data={trendChartData} options={trendChartOptions} />
            </div>
          </div>
        </div>

        {/* Card 2 (3 cols): Konsumsi Gas (Periode Table — Fact-1, Fact-2, Total) */}
        <div className="lg:col-span-3 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
              {isEn ? "Gas Consumption" : "Konsumsi Gas"}
            </h3>
            <GasStaticBadge compact />
          </div>
          <div className="p-3 flex-1 flex flex-col">
            <div className="overflow-x-auto scrollbar-thin flex-1 flex flex-col">
              <table className="w-full h-full flex-1 min-w-[260px] text-xs border-collapse">
                <thead className="h-9">
                  <tr className="h-9 border-b border-[#acd3ff]/50 dark:border-slate-800 text-[10.5px] font-bold text-[#47729f] dark:text-slate-400">
                    <th className="py-1.5 px-1.5 text-left">{isEn ? "Period" : "Periode"}</th>
                    <th className="py-1.5 px-1.5 text-right">Fact-1 (Nm³)</th>
                    <th className="py-1.5 px-1.5 text-right">Fact-2 (Nm³)</th>
                    <th className="py-1.5 px-1.5 text-right">Total (Nm³)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {consumptionTableRows.map((row) => (
                    <tr key={row.period} className="hover:bg-[#f8fbff] dark:hover:bg-slate-900/50">
                      <td className="py-2.5 px-1.5 font-bold text-[#002b5c] dark:text-slate-200 whitespace-nowrap">
                        {isEn ? row.periodEn : row.period}
                      </td>
                      <td className="py-2.5 px-1.5 text-right font-mono font-semibold text-[#47729f] dark:text-slate-300">
                        {formatIdNum(row.fact1, 1)}
                      </td>
                      <td className="py-2.5 px-1.5 text-right font-mono font-semibold text-[#47729f] dark:text-slate-300">
                        {formatIdNum(row.fact2, 1)}
                      </td>
                      <td className="py-2.5 px-1.5 text-right font-mono font-extrabold text-[#002b5c] dark:text-white">
                        {formatIdNum(row.total, 1)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Card 3 (4 cols): Konsumsi & Biaya Gas (A3: 4 rounded rows + 2 bottom side-by-side Rp & USD cost cards) */}
        <div className="lg:col-span-4 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-7 h-7 rounded-lg bg-amber-500/15 border border-amber-400/35 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24">
                  <path d="M12.74 2.13c-.33-.26-.8-.19-1.03.16C9.59 5.5 7 7.98 7 12.2A5 5 0 0017 12.2c0-2.76-1.45-4.73-2.66-6.29-.3-.38-.88-.24-.98.23-.15.72-.48 1.46-1.08 1.98-.11.1-.28.01-.27-.14.12-1.88.95-4.24.73-5.85z" />
                </svg>
              </span>
              <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                {isEn ? "Gas Consumption & Cost" : "Konsumsi & Biaya Gas"}
              </h3>
            </div>
            <GasLiveBadge
              online={Boolean(usdToIdr)}
              label={`LIVE FX • ${fxSource ? fxSource.split(" ")[0] : "USD/IDR"}`}
              compact
            />
          </div>

          <div className="p-3.5 flex-1 flex flex-col justify-between gap-2">
            {/* Row 1: Live Flow Rate */}
            <div className="rounded-xl border border-[#acd3ff]/70 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/70 px-3.5 py-2.5 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#47729f] dark:text-slate-300">
                Live Flow Rate
              </span>
              <span className="font-mono text-sm sm:text-base font-extrabold text-[#1f6fb5] dark:text-sky-400 whitespace-nowrap">
                {formatIdNum(liveTotalFlowNm3h, 1)} Nm³/h
              </span>
            </div>

            {/* Row 2: Energi Hari Ini (MMBTU) */}
            <div className="rounded-xl border border-[#acd3ff]/70 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/70 px-3.5 py-2.5 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#47729f] dark:text-slate-300">
                {isEn ? "Today's Energy" : "Energi Hari Ini"}
              </span>
              <span className="font-mono text-sm sm:text-base font-extrabold text-[#002b5c] dark:text-slate-100 whitespace-nowrap">
                {formatIdNum(todayMmbtu, 1)} MMBTU
              </span>
            </div>

            {/* Row 3: Energi Bulan Ini (MMBTU) */}
            <div className="rounded-xl border border-[#acd3ff]/70 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/70 px-3.5 py-2.5 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#47729f] dark:text-slate-300">
                {isEn ? "Monthly Energy" : "Energi Bulan Ini"}
              </span>
              <span className="font-mono text-sm sm:text-base font-extrabold text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                {formatIdNum(monthMmbtu, 1)} MMBTU
              </span>
            </div>

            {/* Row 4: Tarif & Kurs USD/IDR (Live) */}
            <div className="rounded-xl border border-[#acd3ff]/70 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/70 px-3.5 py-2.5 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#47729f] dark:text-slate-300">
                {isEn ? "Tariff & Live FX" : "Tarif & Kurs USD/IDR"}
              </span>
              <span className="font-mono text-xs sm:text-[13px] font-extrabold text-[#002b5c] dark:text-slate-100 whitespace-nowrap">
                ${formatIdNum(gasConfig.usdPerMmbtu, 2)}/MMBTU • Rp {formatIdInt(effectiveFxRate)}
              </span>
            </div>

            {/* Row 5: Biaya Hari Ini & Biaya Bulan Ini (Rp & USD) side-by-side */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-0.5">
              <div className="rounded-xl border border-emerald-300/70 dark:border-emerald-800/60 bg-emerald-50/75 dark:bg-emerald-950/30 px-3 py-2">
                <div className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
                  {isEn ? "Today's Cost" : "Biaya Hari Ini"}
                </div>
                <div className="mt-0.5 font-mono text-xs sm:text-sm font-extrabold text-emerald-800 dark:text-emerald-300 truncate">
                  {formatIdRp(todayCostIdr)}
                </div>
                <div className="font-mono text-[10px] font-bold text-emerald-700/80 dark:text-emerald-400/80 truncate">
                  {formatUsd(todayCostUsd)}
                </div>
              </div>
              <div className="rounded-xl border border-sky-300/70 dark:border-sky-800/60 bg-sky-50/75 dark:bg-sky-950/30 px-3 py-2">
                <div className="text-[11px] font-bold text-[#1f6fb5] dark:text-sky-400">
                  {isEn ? "Monthly Cost" : "Biaya Bulan Ini"}
                </div>
                <div className="mt-0.5 font-mono text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-sky-300 truncate">
                  {formatIdRp(monthCostIdr)}
                </div>
                <div className="font-mono text-[10px] font-bold text-[#1f6fb5]/80 dark:text-sky-400/80 truncate">
                  {formatUsd(monthCostUsd)}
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
                {isEn ? "Gas System Compliance" : "Kepatuhan (Compliance) Sistem Gas"}
              </div>
              <div className="text-[11px] font-medium text-[#47729f] dark:text-slate-400">
                {isEn
                  ? "PGN header pressure, gas temperature & boiler operation within SOP"
                  : "Tekanan Header PGN, Temperatur Gas & Operasi Boiler sesuai SOP"}
              </div>
            </div>
          </div>
          <span className="px-3.5 py-1.5 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-700 dark:text-emerald-300 font-mono text-base font-extrabold shrink-0">
            {formatIdNum(compliancePct, 2)} %
          </span>
        </div>

        <div className="lg:col-span-7 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 px-4 py-3 shadow-sm flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center font-extrabold text-sm shrink-0">
              i
            </span>
            <span className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100">
              {isEn ? "Operational Info" : "Informasi Operasional"}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-semibold text-[#47729f] dark:text-slate-300">
            <span>
              {isEn ? "Source:" : "Sumber:"}{" "}
              <strong className="text-[#002b5c] dark:text-white">PGN</strong>
            </span>
            <span className="hidden sm:inline text-slate-300 dark:text-slate-700">|</span>
            <span>
              Fact-1: <strong className="text-[#002b5c] dark:text-white">Boiler 3 (6 ton)</strong>
            </span>
            <span className="hidden sm:inline text-slate-300 dark:text-slate-700">|</span>
            <span>
              Fact-2:{" "}
              <strong className="text-[#002b5c] dark:text-white">
                Boiler 4 (6t), Boiler 5 (18t) & Genset CAT 1350 kVA
              </strong>
            </span>
          </div>
        </div>
      </section>

      {/* ═══════════ FULL-SCREEN ZOOM MODAL (GAS DIAGRAM / 24H TREND) ═══════════ */}
      <GasZoomModal
        open={zoomView !== null}
        onClose={() => setZoomView(null)}
        isLive={plcOnline}
        title={
          zoomView === "diagram"
            ? isEn
              ? "Gas System Flow Diagram (Realtime)"
              : "Diagram Alir Sistem Gas (Realtime)"
            : isEn
              ? "Gas Consumption Trend (24h — Hourly)"
              : "Tren Konsumsi Gas (24 Jam — Per Jam)"
        }
        subtitle={
          zoomView === "diagram"
            ? "Sumber Gas (PGN) → Gas Meter → Gas Header → Boiler 3 (6t), Boiler 4 (6t), Genset CAT 1350 kVA & Boiler 5 (18t)"
            : isEn
              ? "Polling interval: 1 hour (24-hour range • Fact-1 & Fact-2)"
              : "Interval data: per 1 jam (rentang 24 jam • Fact-1 & Fact-2)"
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
        {zoomView === "diagram" && renderGasFlowDiagram(diagramZoom)}
        {zoomView === "trend" && (
          <div className="h-[62vh] min-h-[360px] w-full">
            <Line data={trendChartData} options={trendChartOptions} />
          </div>
        )}
      </GasZoomModal>
    </div>
  );
}
