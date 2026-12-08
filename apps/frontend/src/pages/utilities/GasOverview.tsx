import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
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
  GasNoApiEmptyState,
  GasSubNav,
  GasZoomExpandButton,
  GasZoomModal
} from "../../components/gas/GasShared";
import {
  computeGasKFactor,
  computeGasMmbtu,
  computeMmbtuPerVb,
  DEFAULT_GAS_GHV,
  formatIdInt,
  formatIdNum,
  formatIdRp,
  formatUsd,
  GAS_24H_LABELS,
  GAS_TB_C
} from "../../data/gasOverviewData";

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

  // Real utility tariff config & PostgreSQL gas analytics (including monthly configurable GHV)
  const [gasConfig, setGasConfig] = useState<{
    pricePerSm3: number;
    usdPerMmbtu: number;
    ghvBtuScf: number;
  } | null>(null);
  const [analyticsData, setAnalyticsData] = useState<any>(null);

  // Live PLC state for Boiler 4, Boiler 5, Pressure Gas, Temp Gas, K & Correction Factor (STRICTLY real — null when offline)
  const [plcOnline, setPlcOnline] = useState<boolean>(false);
  const [liveBoiler5Flow, setLiveBoiler5Flow] = useState<number | null>(null);
  const [liveBoiler4Flow, setLiveBoiler4Flow] = useState<number | null>(null);
  const [liveBoiler5Running, setLiveBoiler5Running] = useState<boolean | null>(null);
  const [liveBoiler5Trouble, setLiveBoiler5Trouble] = useState<boolean>(false);
  const [liveBoiler4Running, setLiveBoiler4Running] = useState<boolean | null>(null);
  const [liveBoiler5RunHours, setLiveBoiler5RunHours] = useState<number | null>(null);
  const [livePressureBar, setLivePressureBar] = useState<number | null>(null);
  const [liveTempC, setLiveTempC] = useState<number | null>(null);
  const [liveKFactor, setLiveKFactor] = useState<number | null>(null);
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
            usdPerMmbtu: Number(res.data.gasConfig.usdPerMmbtu ?? 9.5),
            ghvBtuScf:
              typeof res.data.gasConfig.ghvBtuScf === "number" && res.data.gasConfig.ghvBtuScf > 0
                ? Number(res.data.gasConfig.ghvBtuScf)
                : DEFAULT_GAS_GHV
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
        const kVal =
          typeof payload.gasKFactor === "number" && Number.isFinite(payload.gasKFactor)
            ? payload.gasKFactor
            : computeGasKFactor(pGasRaw);
        if (kVal !== null) setLiveKFactor(kVal);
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

    const handleGasConfigUpdate = (payload: any) => {
      const nextGhv = Number(payload?.ghvBtuScf ?? payload?.gasConfig?.ghvBtuScf);
      if (Number.isFinite(nextGhv) && nextGhv > 0) {
        setGasConfig((prev) => ({
          pricePerSm3: prev?.pricePerSm3 ?? 11000,
          usdPerMmbtu: prev?.usdPerMmbtu ?? 9.5,
          ghvBtuScf: nextGhv
        }));
      }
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

  // ── Strictly Real Live Equipment Telemetry (NO dummy values!) ───────────────
  // Factory 1 (Fact-1): Boiler 3 (No API), Boiler 4 (LIVE PLC), Genset CAT (No API)
  // Factory 2 (Fact-2): Boiler 5 (LIVE PLC)
  const boiler3Flow: number | null = null;
  const boiler3Status = "NO API" as const;
  const boiler3RunHours: number | null = null;

  const boiler4Flow: number | null = plcOnline ? liveBoiler4Flow : null;
  const boiler4Status: "RUN" | "STANDBY" | "NO API" =
    plcOnline && liveBoiler4Running !== null ? (liveBoiler4Running ? "RUN" : "STANDBY") : "NO API";
  const boiler4RunHours: number | null = null; // No run-hour tag in PLC for Boiler 4

  const gensetFlow: number | null = null;
  const gensetStatus = "NO API" as const;
  const gensetRunHours: number | null = null;

  const boiler5Flow: number | null = plcOnline ? liveBoiler5Flow : null;
  const boiler5Status: "RUN" | "STANDBY" | "TROUBLE" | "NO API" =
    plcOnline && liveBoiler5Trouble
      ? "TROUBLE"
      : plcOnline && liveBoiler5Running !== null
        ? liveBoiler5Running
          ? "RUN"
          : "STANDBY"
        : "NO API";
  const boiler5RunHours: number | null = plcOnline ? liveBoiler5RunHours : null;

  // Active Monthly GHV (BTU/SCF) -> MMBTU = (35.3147 / 1) × (GHV / 1,000,000) × VB
  const activeGhvBtuScf = gasConfig?.ghvBtuScf ?? DEFAULT_GAS_GHV;
  const calorificValue = computeMmbtuPerVb(activeGhvBtuScf);

  // Live total flow across connected PLC units (null when PLC is offline)
  const liveTotalFlowNm3h: number | null =
    plcOnline && (boiler4Flow !== null || boiler5Flow !== null)
      ? Number(((boiler4Flow ?? 0) + (boiler5Flow ?? 0)).toFixed(1))
      : null;
  const liveTotalFlowMmbtuh: number | null =
    liveTotalFlowNm3h !== null ? Number(computeGasMmbtu(liveTotalFlowNm3h, activeGhvBtuScf).toFixed(2)) : null;

  // Gas Condition parameters (LIVE from PLC only — null when offline)
  const pressureBar: number | null = plcOnline ? livePressureBar : null;
  const tempGasC: number | null = plcOnline ? liveTempC : null;
  const kFactor: number | null = plcOnline ? (liveKFactor ?? computeGasKFactor(pressureBar)) : null;
  const correctionFactor: number | null = plcOnline ? liveCorrectionFactor : null;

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

    // Fact-1 = Boiler 4 (LIVE; B3 & Genset No API) | Fact-2 = Boiler 5 (LIVE)
    const fact1Hourly = GAS_24H_LABELS.map((_, hr) => avgOrZero(b4Buckets[hr]));
    const fact2Hourly = GAS_24H_LABELS.map((_, hr) => avgOrZero(b5Buckets[hr]));
    const totalHourly = GAS_24H_LABELS.map((_, hr) => Number((fact1Hourly[hr] + fact2Hourly[hr]).toFixed(1)));

    return {
      hasLiveB45History,
      fact1Hourly,
      fact2Hourly,
      totalHourly
    };
  }, [boiler24hPoints]);

  // ── Real Today / Monthly / Yearly Totals (ZERO Dummy Fallbacks) ─────────────
  const dbTodaySm3 = Number(analyticsData?.summary?.todaySm3 ?? 0);
  const dbMonthlySm3 = Number(analyticsData?.summary?.monthlySm3 ?? 0);
  const dbYearlySm3 = Number(analyticsData?.summary?.yearlySm3 ?? 0);

  const fact1TodayNm3: number | null = hourlySeries.hasLiveB45History
    ? Number(hourlySeries.fact1Hourly.reduce((a, b) => a + b, 0).toFixed(1))
    : null;
  const fact2TodayNm3: number | null = hourlySeries.hasLiveB45History
    ? Number(hourlySeries.fact2Hourly.reduce((a, b) => a + b, 0).toFixed(1))
    : null;

  const totalTodayNm3: number | null =
    dbTodaySm3 > 0
      ? Number(dbTodaySm3.toFixed(1))
      : fact1TodayNm3 !== null || fact2TodayNm3 !== null
        ? Number(((fact1TodayNm3 ?? 0) + (fact2TodayNm3 ?? 0)).toFixed(1))
        : null;

  const totalMonthNm3: number | null = dbMonthlySm3 > 0 ? Number(dbMonthlySm3.toFixed(1)) : null;
  const yearTotalNm3: number | null = dbYearlySm3 > 0 ? Number(dbYearlySm3.toFixed(1)) : null;

  // ── Energy (MMBTU) & Real-Time USD/IDR Cost Calculations ────────────────────
  const effectiveFxRate = analyticsData?.summary?.currentUsdIdrRate || usdToIdr || null;
  const usdPerMmbtu = gasConfig?.usdPerMmbtu ?? null;

  const todayMmbtu: number | null =
    totalTodayNm3 !== null ? Number(computeGasMmbtu(totalTodayNm3, activeGhvBtuScf).toFixed(1)) : null;
  const monthMmbtu: number | null =
    totalMonthNm3 !== null ? Number(computeGasMmbtu(totalMonthNm3, activeGhvBtuScf).toFixed(1)) : null;

  const todayCostUsd: number | null =
    typeof analyticsData?.summary?.todayCostUsd === "number" && analyticsData.summary.todayCostUsd > 0
      ? analyticsData.summary.todayCostUsd
      : todayMmbtu !== null && usdPerMmbtu !== null
        ? Number((todayMmbtu * usdPerMmbtu).toFixed(2))
        : null;
  const todayCostIdr: number | null =
    typeof analyticsData?.summary?.todayCostIdr === "number" && analyticsData.summary.todayCostIdr > 0
      ? analyticsData.summary.todayCostIdr
      : todayCostUsd !== null && effectiveFxRate !== null
        ? Math.round(todayCostUsd * effectiveFxRate)
        : null;

  const monthCostUsd: number | null =
    typeof analyticsData?.summary?.monthlyCostUsd === "number" && analyticsData.summary.monthlyCostUsd > 0
      ? analyticsData.summary.monthlyCostUsd
      : monthMmbtu !== null && usdPerMmbtu !== null
        ? Number((monthMmbtu * usdPerMmbtu).toFixed(2))
        : null;
  const monthCostIdr: number | null =
    typeof analyticsData?.summary?.monthlyCostIdr === "number" && analyticsData.summary.monthlyCostIdr > 0
      ? analyticsData.summary.monthlyCostIdr
      : monthCostUsd !== null && effectiveFxRate !== null
        ? Math.round(monthCostUsd * effectiveFxRate)
        : null;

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
        factory: "Fact-1",
        status: boiler4Status,
        flowNm3h: boiler4Flow,
        runHours: boiler4RunHours,
        isLive: plcOnline
      },
      {
        id: "genset",
        name: "Genset CAT 1350",
        factory: "Fact-1",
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
    [boiler4Status, boiler4Flow, boiler5Status, boiler5Flow, boiler5RunHours, plcOnline]
  );

  // ── Gas Condition & Quality Rows (Strictly LIVE PLC + Contract Fixed + Monthly GHV) ──
  const gasConditionRows = useMemo(
    () => [
      {
        key: "pressure",
        parameter: "Pressure Gas (P)",
        valueText: pressureBar !== null ? `${formatIdNum(pressureBar, 2)} bar` : "—",
        standardText: "2,0 – 5,5 bar",
        hasData: pressureBar !== null,
        ok: pressureBar !== null && pressureBar >= 1.5 && pressureBar <= 6.0,
        isLive: pressureBar !== null
      },
      {
        key: "temp",
        parameter: "Temp Gas (Tavg)",
        valueText: tempGasC !== null ? `${formatIdNum(tempGasC, 1)} °C` : "—",
        standardText: "15 – 45 °C",
        hasData: tempGasC !== null,
        ok: tempGasC !== null && tempGasC >= 10 && tempGasC <= 50,
        isLive: tempGasC !== null
      },
      {
        key: "tb",
        parameter: "Base Temp (TB)",
        valueText: `${GAS_TB_C} °C`,
        standardText: "Fixed Kontrak",
        hasData: true,
        ok: true,
        isLive: false
      },
      {
        key: "kfactor",
        parameter: "Factor K (1+0,002×P)",
        valueText: kFactor !== null ? formatIdNum(kFactor, 4) : "—",
        standardText: "1 + 0,002×P",
        hasData: kFactor !== null,
        ok: kFactor !== null && kFactor >= 1.0 && kFactor <= 1.05,
        isLive: kFactor !== null
      },
      {
        key: "correction",
        parameter: "Correction Factor (VB)",
        valueText: correctionFactor !== null ? formatIdNum(correctionFactor, 4) : "—",
        standardText: "PTZ × K",
        hasData: correctionFactor !== null,
        ok: correctionFactor !== null && correctionFactor >= 1.0 && correctionFactor <= 8.0,
        isLive: correctionFactor !== null
      },
      {
        key: "ghv",
        parameter: "GHV (Monthly)",
        valueText: `${formatIdNum(activeGhvBtuScf, 4)} BTU/SCF`,
        standardText: "Config Bulanan",
        hasData: true,
        ok: true,
        isLive: false
      },
      {
        key: "hhv",
        parameter: "Calorific Factor",
        valueText: `${formatIdNum(calorificValue, 5)} MMBTU/Nm³`,
        standardText: "35,3147×GHV/10⁶",
        hasData: true,
        ok: true,
        isLive: false
      }
    ],
    [pressureBar, tempGasC, kFactor, correctionFactor, activeGhvBtuScf, calorificValue]
  );

  const compliancePct: number | null = useMemo(() => {
    const liveRows = gasConditionRows.filter((r) => r.isLive && r.hasData);
    if (liveRows.length === 0) return null;
    const passCount = liveRows.filter((r) => r.ok).length;
    return Number(((passCount / liveRows.length) * 100).toFixed(2));
  }, [gasConditionRows]);

  // ── Period Consumption Table Rows (Real Data Only, else "—") ────────────────
  const consumptionTableRows = useMemo(
    () => [
      { period: "Hari Ini", periodEn: "Today", fact1: fact1TodayNm3, fact2: fact2TodayNm3, total: totalTodayNm3 },
      { period: "Kemarin", periodEn: "Yesterday", fact1: null, fact2: null, total: null },
      { period: "Bulan Ini", periodEn: "This Month", fact1: null, fact2: null, total: totalMonthNm3 },
      { period: "Bulan Lalu", periodEn: "Last Month", fact1: null, fact2: null, total: null },
      { period: "Tahun Ini", periodEn: "This Year", fact1: null, fact2: null, total: yearTotalNm3 }
    ],
    [fact1TodayNm3, fact2TodayNm3, totalTodayNm3, totalMonthNm3, yearTotalNm3]
  );

  // ── Chart: Tren Konsumsi Gas (24 Jam Terakhir — Real PLC History Only) ──────
  const trendChartData = useMemo(() => {
    if (!hourlySeries.hasLiveB45History) return null;
    return {
      labels: GAS_24H_LABELS,
      datasets: [
        {
          label: "Total Measured (B4 + B5)",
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
          label: "Fact-1 (Boiler 4 Live)",
          data: hourlySeries.fact1Hourly,
          borderColor: "#10b981",
          backgroundColor: "#10b981",
          borderWidth: 1.8,
          pointRadius: 1.8,
          pointHoverRadius: 4,
          tension: 0.32,
          fill: false
        },
        {
          label: "Fact-2 (Boiler 5 Live)",
          data: hourlySeries.fact2Hourly,
          borderColor: "#0ea5e9",
          backgroundColor: "#0ea5e9",
          borderWidth: 1.8,
          pointRadius: 1.8,
          pointHoverRadius: 4,
          tension: 0.32,
          fill: false
        }
      ]
    };
  }, [hourlySeries, isDark]);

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

  // ── Row 2 Left: Diagram Alir Sistem Gas (Realtime) ──────────────────────────
  // Card #1 = PGN Meter DIRECTLY ("Sumber Gas" card REMOVED per user instruction!)
  // PGN Meter (Nm³/h, MMBTU/h, Totalizer) -> Gas Header (P, T) -> 4 Units (Fact-1: B3/B4/CAT, Fact-2: B5)
  const renderGasFlowDiagram = (scalePct = 100) => {
    const scale = scalePct / 100;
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
        factory: "Fact-1",
        status: boiler4Status,
        flow: boiler4Flow,
        isLive: plcOnline,
        kind: "boiler" as const
      },
      {
        id: "genset",
        title: "Genset Caterpillar 1350 kVA",
        factory: "Fact-1",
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
        <div className="min-w-[770px] flex justify-center rounded-xl border border-[#acd3ff]/70 dark:border-slate-800 bg-gradient-to-br from-[#f5faff] via-[#eef6ff] to-[#e6f2ff] dark:from-slate-900 dark:via-slate-900/95 dark:to-slate-950 p-5">
          <div
            className="mx-auto w-fit transition-transform duration-150 origin-top"
            style={
              scale !== 1
                ? { transform: `scale(${scale})`, marginBottom: `${Math.max(0, (scale - 1) * 260)}px` }
                : undefined
            }
          >
            {/* 5-Column Grid: PGN Supply -> Arrow -> Gas Header -> 4-Branch Manifold -> 4 Units */}
            <div className="grid grid-cols-[206px_40px_156px_48px_278px] items-center">
              {/* NODE 1 (FIRST CARD): PGN Supply (Previous PGN Supply yellow valve icon + 3 values: Nm³/h, MMBTU/h, Totalizer) */}
              <div className="flex flex-col items-center text-center">
                <div className="w-24 h-20 flex items-center justify-center">
                  <svg className="w-24 h-20 drop-shadow-xs" viewBox="0 0 96 80" fill="none">
                    <rect x="6" y="42" width="84" height="10" rx="3" fill="#eab308" stroke="#ca8a04" strokeWidth="1.2" />
                    <rect x="10" y="36" width="6" height="22" rx="1.5" fill="#ca8a04" stroke="#a16207" strokeWidth="1" />
                    <rect x="80" y="36" width="6" height="22" rx="1.5" fill="#ca8a04" stroke="#a16207" strokeWidth="1" />
                    <rect x="34" y="28" width="28" height="28" rx="6" fill="#facc15" stroke="#ca8a04" strokeWidth="1.4" />
                    <rect x="44" y="14" width="8" height="16" rx="2" fill="#eab308" />
                    <rect x="31" y="10" width="34" height="5" rx="2.5" fill="#fde047" stroke="#a16207" strokeWidth="1" />
                    <circle cx="67" cy="24" r="7" fill="#0f172a" stroke="#eab308" strokeWidth="2" />
                    <path d="M67 24l3.5-3" stroke="#38bdf8" strokeWidth="1.6" strokeLinecap="round" />
                    <rect x="65.5" y="31" width="3" height="11" fill="#eab308" />
                    <rect x="24" y="52" width="5" height="14" rx="1" fill="#a16207" />
                    <rect x="67" y="52" width="5" height="14" rx="1" fill="#a16207" />
                    <rect x="18" y="64" width="60" height="4" rx="2" fill="#92400e" />
                  </svg>
                </div>
                <div className="mt-1.5 w-full rounded-xl border border-amber-400/70 dark:border-amber-600/60 bg-white/95 dark:bg-slate-900/95 px-3 py-2.5 shadow-sm space-y-1">
                  <div className="flex items-center justify-center gap-1.5">
                    <span className="text-xs font-extrabold text-[#002b5c] dark:text-white">PGN Supply</span>
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        plcOnline ? "bg-emerald-500 animate-pulse" : "bg-rose-500"
                      }`}
                    />
                  </div>
                  {/* Value 1: Nm³/h */}
                  <div className="flex items-center justify-between gap-1 text-[10px]">
                    <span className="font-bold text-[#47729f] dark:text-slate-400">Flow</span>
                    <span
                      className={`font-mono text-xs font-extrabold ${
                        liveTotalFlowNm3h !== null ? "text-emerald-600 dark:text-emerald-400" : "text-slate-400"
                      }`}
                    >
                      {liveTotalFlowNm3h !== null ? `${formatIdNum(liveTotalFlowNm3h, 1)} Nm³/h` : "—"}
                    </span>
                  </div>
                  {/* Value 2: MMBTU/h (Realtime) */}
                  <div className="flex items-center justify-between gap-1 text-[10px]">
                    <span className="font-bold text-[#47729f] dark:text-slate-400">Energi</span>
                    <span
                      className={`font-mono text-[11px] font-extrabold ${
                        liveTotalFlowMmbtuh !== null ? "text-[#1f6fb5] dark:text-sky-400" : "text-slate-400"
                      }`}
                    >
                      {liveTotalFlowMmbtuh !== null ? `${formatIdNum(liveTotalFlowMmbtuh, 2)} MMBTU/h` : "—"}
                    </span>
                  </div>
                  {/* Value 3: Totalizer (Hari Ini) */}
                  <div className="pt-1 border-t border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-1 text-[10px]">
                    <span className="font-bold text-[#47729f] dark:text-slate-400">Totalizer</span>
                    <span
                      className={`font-mono text-[11px] font-extrabold ${
                        totalTodayNm3 !== null ? "text-amber-600 dark:text-amber-400" : "text-slate-400"
                      }`}
                    >
                      {totalTodayNm3 !== null ? `${formatIdNum(totalTodayNm3, 1)} Nm³` : "—"}
                    </span>
                  </div>
                  <div className="text-[8.5px] font-bold text-[#47729f] dark:text-slate-400 pt-0.5">
                    {plcOnline ? "Live B4+B5 · PGN/B3/CAT No API" : "API Tidak Tersambung"}
                  </div>
                </div>
              </div>

              {/* ARROW: PGN Meter -> Gas Header */}
              <div className="flex items-center justify-center text-amber-500 dark:text-amber-400">
                <svg width="40" height="20" viewBox="0 0 40 20" fill="none">
                  <path d="M0 10H30" stroke="currentColor" strokeWidth="3.2" />
                  <path d="M27 4L39 10L27 16Z" fill="currentColor" />
                </svg>
              </div>

              {/* NODE 2: Gas Header */}
              <div className="flex flex-col items-center text-center">
                <div className="w-28 h-20 flex items-center justify-center">
                  <svg className="w-28 h-20 drop-shadow-xs" viewBox="0 0 112 80" fill="none">
                    <rect x="52" y="16" width="8" height="12" rx="1.5" fill="#ca8a04" />
                    <rect x="47" y="12" width="18" height="5" rx="2" fill="#fde047" stroke="#ca8a04" strokeWidth="0.9" />
                    <rect x="12" y="26" width="88" height="28" rx="14" fill="#eab308" stroke="#ca8a04" strokeWidth="1.5" />
                    <rect x="22" y="31" width="68" height="5" rx="2.5" fill="#fef9c3" opacity="0.65" />
                    <rect x="26" y="54" width="8" height="12" rx="1.5" fill="#a16207" />
                    <rect x="78" y="54" width="8" height="12" rx="1.5" fill="#a16207" />
                    <rect x="20" y="64" width="72" height="4" rx="2" fill="#92400e" />
                  </svg>
                </div>
                <div className="mt-1.5 w-full rounded-xl border border-[#acd3ff] dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 px-2.5 py-2 shadow-sm">
                  <div className="flex items-center justify-center gap-1.5">
                    <span className="text-xs font-extrabold text-[#002b5c] dark:text-white">Gas Header</span>
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        pressureBar !== null ? "bg-emerald-500 animate-pulse" : "bg-rose-500"
                      }`}
                    />
                  </div>
                  <div
                    className={`mt-0.5 font-mono text-sm font-extrabold ${
                      pressureBar !== null ? "text-amber-600 dark:text-amber-400" : "text-slate-400"
                    }`}
                  >
                    P : {pressureBar !== null ? `${formatIdNum(pressureBar, 2)} bar` : "—"}
                  </div>
                  <div className="font-mono text-[10px] font-bold text-[#47729f] dark:text-slate-400">
                    T : {tempGasC !== null ? `${formatIdNum(tempGasC, 1)} °C` : "—"}
                  </div>
                  {pressureBar === null && (
                    <div className="mt-0.5 text-[8.5px] font-extrabold text-rose-600 dark:text-rose-400">No API</div>
                  )}
                </div>
              </div>

              {/* 4-BRANCH MANIFOLD CONNECTOR: Gas Header -> 4 Equipment Units */}
              <div className="h-[254px] flex items-center justify-center text-amber-500 dark:text-amber-400">
                <svg width="48" height="254" viewBox="0 0 48 254" fill="none">
                  <path d="M0 127H16" stroke="currentColor" strokeWidth="3" />
                  <path d="M16 28V226" stroke="currentColor" strokeWidth="3" />
                  {branchYCenters.map((y) => (
                    <g key={y}>
                      <path d={`M16 ${y}H38`} stroke="currentColor" strokeWidth="2.6" />
                      <path d={`M35 ${y - 5}L46 ${y}L35 ${y + 5}Z`} fill="currentColor" />
                    </g>
                  ))}
                </svg>
              </div>

              {/* NODE 3: 4 Gas Equipment Units */}
              <div className="space-y-2.5">
                {equipmentNodes.map((eq) => {
                  const isRunning = eq.status === "RUN";
                  const isTrouble = eq.status === "TROUBLE";
                  const isNoApi = eq.status === "NO API";
                  return (
                    <div
                      key={eq.id}
                      className="h-[56px] rounded-xl border border-[#acd3ff] dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 px-2.5 py-1.5 shadow-sm flex items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {eq.kind === "genset" ? (
                          <div className="w-10 h-9 rounded-lg bg-amber-100 dark:bg-amber-400/20 border border-amber-400/70 flex flex-col items-center justify-center shrink-0">
                            <span className="text-[9px] font-black tracking-tight text-amber-700 dark:text-amber-300 leading-none">
                              CAT
                            </span>
                            <span className="text-[7.5px] font-bold text-amber-800 dark:text-amber-100 leading-tight">
                              1350
                            </span>
                          </div>
                        ) : (
                          <div className="w-10 h-9 rounded-lg bg-[#eef6ff] dark:bg-sky-400/15 border border-[#acd3ff] dark:border-sky-300/40 flex items-center justify-center shrink-0">
                            <svg className="w-7 h-6" viewBox="0 0 36 28" fill="none">
                              <rect x="4" y="6" width="24" height="16" rx="5" fill="#cbd5e1" stroke="#64748b" strokeWidth="1.2" />
                              <rect x="26" y="10" width="6" height="8" rx="1.5" fill="#1f6fb5" />
                              <rect x="11" y="2" width="4" height="5" rx="1" fill="#64748b" />
                              <circle
                                cx="14"
                                cy="14"
                                r="3"
                                fill={isRunning ? "#10b981" : isTrouble ? "#ef4444" : "#94a3b8"}
                              />
                            </svg>
                          </div>
                        )}

                        <div className="min-w-0">
                          <div className="text-[11.5px] font-extrabold text-[#002b5c] dark:text-white truncate leading-tight">
                            {eq.title}
                          </div>
                          <div className="mt-0.5 flex items-center gap-1.5 text-[9.5px] font-bold">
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
                              className={`font-mono ${
                                eq.flow !== null ? "text-[#1f6fb5] dark:text-amber-300" : "text-slate-400"
                              }`}
                            >
                              {eq.flow !== null ? `${formatIdNum(eq.flow, 1)} Nm³/h` : "—"}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-col items-end justify-center gap-0.5 shrink-0">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[9px] font-extrabold ${
                            isTrouble
                              ? "bg-rose-600 text-white"
                              : isRunning
                                ? "bg-emerald-500 text-white"
                                : isNoApi
                                  ? "bg-rose-500/12 text-rose-700 dark:text-rose-300 border border-rose-500/30"
                                  : "bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-200"
                          }`}
                        >
                          {eq.status}
                        </span>
                        <span
                          className={`text-[8px] font-extrabold tracking-wide ${
                            eq.isLive ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"
                          }`}
                        >
                          {eq.isLive ? "● LIVE" : "● Tidak Tersambung"}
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
            <span
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold border ${
                plcOnline
                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35"
                  : "bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/35"
              }`}
            >
              <span className={`w-2 h-2 rounded-full ${plcOnline ? "bg-emerald-500" : "bg-rose-500"}`} />
              {plcOnline
                ? isEn
                  ? "PLC B4/B5 Online"
                  : "PLC B4/B5 Tersambung"
                : isEn
                  ? "PLC Disconnected"
                  : "PLC Tidak Tersambung"}
            </span>
          </div>
        </div>
      </div>

      {/* ═══════════ ROW 1: 5 TOP KPI CARDS (REAL DATA ONLY) ═══════════ */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3">
        {/* KPI 1: Total Konsumsi Gas Hari Ini */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
              {isEn ? "Total Gas Consumption Today" : "Total Konsumsi Gas Hari Ini"}
            </span>
            <span className={`w-2 h-2 rounded-full shrink-0 ${totalTodayNm3 !== null ? "bg-emerald-500" : "bg-rose-500"}`} />
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
              <svg className="w-4.5 h-4.5" fill="currentColor" viewBox="0 0 24 24">
                <path d="M12.74 2.13c-.33-.26-.8-.19-1.03.16C9.59 5.5 7 7.98 7 12.2A5 5 0 0017 12.2c0-2.76-1.45-4.73-2.66-6.29-.3-.38-.88-.24-.98.23-.15.72-.48 1.46-1.08 1.98-.11.1-.28.01-.27-.14.12-1.88.95-4.24.73-5.85z" />
              </svg>
            </span>
            <div className="min-w-0">
              <div className="text-xl font-extrabold font-mono text-emerald-600 dark:text-emerald-400 leading-tight">
                {totalTodayNm3 !== null ? (
                  <>
                    {formatIdNum(totalTodayNm3, 1)} <span className="text-xs font-bold">Nm³</span>
                  </>
                ) : (
                  <span className="text-slate-400">—</span>
                )}
              </div>
              <div className="mt-0.5 text-[10.5px] font-mono font-bold text-[#47729f] dark:text-slate-400 leading-tight">
                {todayMmbtu !== null ? `${formatIdNum(todayMmbtu, 1)} MMBTU` : "—"}
              </div>
            </div>
          </div>
          <div className="mt-2 text-[10px] font-semibold text-[#47729f] dark:text-slate-400">
            {totalTodayNm3 !== null
              ? "Live B4 + B5 (PGN/B3/CAT No API)"
              : isEn
                ? "API Disconnected · No Data"
                : "API Tidak Tersambung · Tidak Ada Data"}
          </div>
        </div>

        {/* KPI 2: Konsumsi Gas Fact-1 (Boiler 3, Boiler 4 & Genset CAT) */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
              {isEn ? "Fact-1 Gas Consumption" : "Konsumsi Gas Fact-1"}
            </span>
            <span className={`w-2 h-2 rounded-full shrink-0 ${fact1TodayNm3 !== null ? "bg-emerald-500 animate-pulse" : "bg-rose-500"}`} />
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <svg className="w-4.5 h-4.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 21h18M4 21V10l5 3V10l5 3V6h6v15" />
              </svg>
            </span>
            <div className="min-w-0">
              <div className="text-xl font-extrabold font-mono text-[#002b5c] dark:text-slate-100 leading-tight">
                {fact1TodayNm3 !== null ? (
                  <>
                    {formatIdNum(fact1TodayNm3, 1)} <span className="text-xs font-bold">Nm³</span>
                  </>
                ) : (
                  <span className="text-slate-400">—</span>
                )}
              </div>
              <div className="mt-0.5 text-[10.5px] font-mono font-bold text-emerald-600 dark:text-emerald-400 leading-tight">
                {fact1TodayNm3 !== null ? `${formatIdNum(computeGasMmbtu(fact1TodayNm3, activeGhvBtuScf), 1)} MMBTU` : "—"}
              </div>
            </div>
          </div>
          <div className="mt-2 text-[10px] font-semibold text-[#47729f] dark:text-slate-400 truncate">
            {fact1TodayNm3 !== null ? "Boiler 4 Live • B3 & CAT No API" : "B3, B4 & CAT (Belum Ada Data)"}
          </div>
        </div>

        {/* KPI 3: Konsumsi Gas Fact-2 (Boiler 5 ONLY) */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
              {isEn ? "Fact-2 Gas Consumption" : "Konsumsi Gas Fact-2"}
            </span>
            <span className={`w-2 h-2 rounded-full shrink-0 ${fact2TodayNm3 !== null ? "bg-emerald-500 animate-pulse" : "bg-rose-500"}`} />
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-cyan-500/12 text-cyan-600 dark:text-cyan-400 flex items-center justify-center shrink-0">
              <svg className="w-4.5 h-4.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 21h18M4 21V10l5 3V10l5 3V6h6v15" />
              </svg>
            </span>
            <div className="min-w-0">
              <div className="text-xl font-extrabold font-mono text-[#002b5c] dark:text-slate-100 leading-tight">
                {fact2TodayNm3 !== null ? (
                  <>
                    {formatIdNum(fact2TodayNm3, 1)} <span className="text-xs font-bold">Nm³</span>
                  </>
                ) : (
                  <span className="text-slate-400">—</span>
                )}
              </div>
              <div className="mt-0.5 text-[10.5px] font-mono font-bold text-cyan-600 dark:text-cyan-400 leading-tight">
                {fact2TodayNm3 !== null ? `${formatIdNum(computeGasMmbtu(fact2TodayNm3, activeGhvBtuScf), 1)} MMBTU` : "—"}
              </div>
            </div>
          </div>
          <div className="mt-2 text-[10px] font-semibold text-[#47729f] dark:text-slate-400 truncate">
            {fact2TodayNm3 !== null ? "Boiler 5 (18 ton) • LIVE" : "Boiler 5 (Belum Ada Data)"}
          </div>
        </div>

        {/* KPI 4: Konsumsi Gas Bulan Ini (Real DB Only) */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
              {isEn ? "Monthly Gas Consumption" : "Konsumsi Gas Bulan Ini"}
            </span>
            <span className={`w-2 h-2 rounded-full shrink-0 ${totalMonthNm3 !== null ? "bg-emerald-500" : "bg-rose-500"}`} />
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
                {totalMonthNm3 !== null ? (
                  <>
                    {formatIdNum(totalMonthNm3, 1)} <span className="text-xs font-bold">Nm³</span>
                  </>
                ) : (
                  <span className="text-slate-400">—</span>
                )}
              </div>
              <div className="mt-0.5 text-[10.5px] font-mono font-bold text-indigo-600 dark:text-indigo-400 leading-tight">
                {monthMmbtu !== null ? `${formatIdNum(monthMmbtu, 1)} MMBTU` : "—"}
              </div>
            </div>
          </div>
          <div className="mt-2 text-[10px] font-semibold text-[#47729f] dark:text-slate-400">
            {totalMonthNm3 !== null
              ? isEn
                ? "Total month-to-date (DB)"
                : "Total akumulasi bulan ini (DB)"
              : isEn
                ? "No monthly DB data"
                : "Belum ada data bulanan"}
          </div>
        </div>

        {/* KPI 5: Pressure Gas (LIVE PLC Only) */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">Pressure Gas</span>
            <span className={`w-2 h-2 rounded-full shrink-0 ${pressureBar !== null ? "bg-emerald-500 animate-pulse" : "bg-rose-500"}`} />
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
                {pressureBar !== null ? (
                  <>
                    {formatIdNum(pressureBar, 2)} <span className="text-xs font-bold">bar</span>
                  </>
                ) : (
                  <span className="text-slate-400">—</span>
                )}
              </div>
              <div className="mt-0.5 text-[10.5px] font-mono font-bold text-[#47729f] dark:text-slate-400 leading-tight">
                Temp {tempGasC !== null ? `${formatIdNum(tempGasC, 1)} °C` : "—"}
              </div>
            </div>
          </div>
          <div className="mt-2 text-[10px] font-semibold text-[#47729f] dark:text-slate-400">
            {pressureBar !== null ? "Gas Header (PLC Live)" : "API PLC Tidak Tersambung"}
          </div>
        </div>
      </section>

      {/* ═══════════ ROW 2: DIAGRAM ALIR SISTEM GAS + STATUS MESIN & PARAMETER GAS ═══════════ */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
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

          <div className="p-3 sm:p-4 flex-1 flex flex-col justify-center">{renderGasFlowDiagram(100)}</div>
        </div>

        <div className="xl:col-span-4 flex flex-col gap-4">
          {/* Card 1: Status Mesin */}
          <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden">
            <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                {isEn ? "Machine Status" : "Status Mesin"}
              </h3>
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
                              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                m.isLive ? "bg-emerald-500 animate-pulse" : "bg-rose-500"
                              }`}
                            />
                            <span className="font-extrabold text-[#002b5c] dark:text-slate-100">{m.name}</span>
                          </div>
                        </td>
                        <td className="py-2 px-1.5 text-center">
                          <span
                            className={`inline-flex px-2 py-0.5 rounded-md text-[9.5px] font-extrabold ${
                              m.status === "RUN"
                                ? "bg-emerald-500 text-white"
                                : m.status === "TROUBLE"
                                  ? "bg-rose-600 text-white"
                                  : m.status === "NO API"
                                    ? "bg-rose-500/12 text-rose-700 dark:text-rose-300 border border-rose-500/30"
                                    : "bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
                            }`}
                          >
                            {m.status}
                          </span>
                        </td>
                        <td className="py-2 px-1.5 text-right font-mono font-bold text-[#002b5c] dark:text-slate-200 whitespace-nowrap">
                          {m.flowNm3h !== null ? formatIdNum(m.flowNm3h, 1) : <span className="text-slate-400">—</span>}
                        </td>
                        <td className="py-2 px-1.5 text-right font-mono font-extrabold text-[#002b5c] dark:text-slate-100 whitespace-nowrap">
                          {m.runHours !== null ? `${formatIdInt(m.runHours)} h` : <span className="text-slate-400">—</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Card 2: Parameter & Kondisi Gas */}
          <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex-1 flex flex-col">
            <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                {isEn ? "Gas Parameters & Condition" : "Parameter & Kondisi Gas"}
              </h3>
              <div className="flex items-center gap-1.5">
                <Link
                  to="/gas/config"
                  className="px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-amber-500/12 text-amber-700 dark:text-amber-300 border border-amber-500/35 hover:bg-amber-500/20 transition whitespace-nowrap"
                >
                  {isEn ? "Edit GHV" : "Ubah GHV"}
                </Link>
                <GasLiveBadge online={plcOnline} compact />
              </div>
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
                              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                row.isLive
                                  ? "bg-emerald-500 animate-pulse"
                                  : row.hasData
                                    ? "bg-sky-500"
                                    : "bg-rose-500"
                              }`}
                            />
                            <span>{row.parameter}</span>
                          </span>
                        </td>
                        <td
                          className={`py-2 px-1.5 text-right font-mono font-bold whitespace-nowrap ${
                            row.hasData ? "text-[#002b5c] dark:text-slate-200" : "text-slate-400"
                          }`}
                        >
                          {row.valueText}
                        </td>
                        <td className="py-2 px-1.5 text-center font-mono text-[10.5px] font-semibold text-[#47729f] dark:text-slate-400 whitespace-nowrap">
                          {row.standardText}
                        </td>
                        <td className="py-2 px-1.5 text-center">
                          {row.hasData ? (
                            <span
                              className={`inline-flex w-5 h-5 rounded-full text-white items-center justify-center text-[11px] font-extrabold ${
                                row.ok ? "bg-emerald-500" : "bg-amber-500"
                              }`}
                            >
                              {row.ok ? "✓" : "!"}
                            </span>
                          ) : (
                            <span className="inline-flex px-1.5 py-0.5 rounded-full text-[9px] font-extrabold bg-rose-500/10 text-rose-700 dark:text-rose-300 border border-rose-500/30">
                              No API
                            </span>
                          )}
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

      {/* ═══════════ ROW 3: TREN GAS (24H) + KONSUMSI GAS + KONSUMSI & BIAYA GAS ═══════════ */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* Card 1 (5 cols): Tren Konsumsi Gas (24 Jam — Real History Only) */}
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
              <GasLiveBadge online={hourlySeries.hasLiveB45History} compact />
              {trendChartData && <GasZoomExpandButton onClick={() => setZoomView("trend")} />}
            </div>
          </div>
          <div className="p-3.5 flex-1 flex flex-col justify-center">
            {trendChartData ? (
              <div className="h-[255px] w-full">
                <Line data={trendChartData} options={trendChartOptions} />
              </div>
            ) : (
              <GasNoApiEmptyState
                title={isEn ? "No 24-Hour Gas Telemetry" : "API Tidak Tersambung / Belum Ada Data 24 Jam"}
                description={
                  isEn
                    ? "No Boiler 4 / Boiler 5 hourly history recorded in PostgreSQL for the last 24 hours."
                    : "Belum ada data historis per jam Boiler 4 / Boiler 5 dari PLC selama 24 jam terakhir."
                }
              />
            )}
          </div>
        </div>

        {/* Card 2 (3 cols): Konsumsi Gas (Real DB Periods Only) */}
        <div className="lg:col-span-3 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
              {isEn ? "Gas Consumption" : "Konsumsi Gas"}
            </h3>
            <GasLiveBadge online={totalTodayNm3 !== null || totalMonthNm3 !== null} compact />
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
                        {row.fact1 !== null ? formatIdNum(row.fact1, 1) : "—"}
                      </td>
                      <td className="py-2.5 px-1.5 text-right font-mono font-semibold text-[#47729f] dark:text-slate-300">
                        {row.fact2 !== null ? formatIdNum(row.fact2, 1) : "—"}
                      </td>
                      <td className="py-2.5 px-1.5 text-right font-mono font-extrabold text-[#002b5c] dark:text-white">
                        {row.total !== null ? formatIdNum(row.total, 1) : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Card 3 (4 cols): Konsumsi & Biaya Gas */}
        <div className="lg:col-span-4 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
              {isEn ? "Gas Consumption & Cost" : "Konsumsi & Biaya Gas"}
            </h3>
            <GasLiveBadge
              online={Boolean(effectiveFxRate)}
              label={`LIVE FX • ${fxSource ? fxSource.split(" ")[0] : "USD/IDR"}`}
              compact
            />
          </div>

          <div className="p-3.5 flex-1 flex flex-col justify-between gap-2">
            <div className="rounded-xl border border-[#acd3ff]/70 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/70 px-3.5 py-2.5 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#47729f] dark:text-slate-300">Live Flow Rate</span>
              <span
                className={`font-mono text-sm sm:text-base font-extrabold whitespace-nowrap ${
                  liveTotalFlowNm3h !== null ? "text-[#1f6fb5] dark:text-sky-400" : "text-slate-400"
                }`}
              >
                {liveTotalFlowNm3h !== null ? `${formatIdNum(liveTotalFlowNm3h, 1)} Nm³/h` : "—"}
              </span>
            </div>

            <div className="rounded-xl border border-[#acd3ff]/70 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/70 px-3.5 py-2.5 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#47729f] dark:text-slate-300">
                {isEn ? "Today's Energy" : "Energi Hari Ini"}
              </span>
              <span
                className={`font-mono text-sm sm:text-base font-extrabold whitespace-nowrap ${
                  todayMmbtu !== null ? "text-[#002b5c] dark:text-slate-100" : "text-slate-400"
                }`}
              >
                {todayMmbtu !== null ? `${formatIdNum(todayMmbtu, 1)} MMBTU` : "—"}
              </span>
            </div>

            <div className="rounded-xl border border-[#acd3ff]/70 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/70 px-3.5 py-2.5 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#47729f] dark:text-slate-300">
                {isEn ? "Monthly Energy" : "Energi Bulan Ini"}
              </span>
              <span
                className={`font-mono text-sm sm:text-base font-extrabold whitespace-nowrap ${
                  monthMmbtu !== null ? "text-emerald-600 dark:text-emerald-400" : "text-slate-400"
                }`}
              >
                {monthMmbtu !== null ? `${formatIdNum(monthMmbtu, 1)} MMBTU` : "—"}
              </span>
            </div>

            <div className="rounded-xl border border-[#acd3ff]/70 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/70 px-3.5 py-2.5 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#47729f] dark:text-slate-300">
                {isEn ? "Tariff & Live FX" : "Tarif & Kurs USD/IDR"}
              </span>
              <span className="font-mono text-xs sm:text-[13px] font-extrabold text-[#002b5c] dark:text-slate-100 whitespace-nowrap">
                {usdPerMmbtu !== null ? `$${formatIdNum(usdPerMmbtu, 2)}/MMBTU` : "—"} •{" "}
                {effectiveFxRate !== null ? `Rp ${formatIdInt(effectiveFxRate)}` : "—"}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-0.5">
              <div className="rounded-xl border border-emerald-300/70 dark:border-emerald-800/60 bg-emerald-50/75 dark:bg-emerald-950/30 px-3 py-2">
                <div className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
                  {isEn ? "Today's Cost" : "Biaya Hari Ini"}
                </div>
                <div className="mt-0.5 font-mono text-xs sm:text-sm font-extrabold text-emerald-800 dark:text-emerald-300 truncate">
                  {todayCostIdr !== null ? formatIdRp(todayCostIdr) : "—"}
                </div>
                <div className="font-mono text-[10px] font-bold text-emerald-700/80 dark:text-emerald-400/80 truncate">
                  {todayCostUsd !== null ? formatUsd(todayCostUsd) : "—"}
                </div>
              </div>
              <div className="rounded-xl border border-sky-300/70 dark:border-sky-800/60 bg-sky-50/75 dark:bg-sky-950/30 px-3 py-2">
                <div className="text-[11px] font-bold text-[#1f6fb5] dark:text-sky-400">
                  {isEn ? "Monthly Cost" : "Biaya Bulan Ini"}
                </div>
                <div className="mt-0.5 font-mono text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-sky-300 truncate">
                  {monthCostIdr !== null ? formatIdRp(monthCostIdr) : "—"}
                </div>
                <div className="font-mono text-[10px] font-bold text-[#1f6fb5]/80 dark:text-sky-400/80 truncate">
                  {monthCostUsd !== null ? formatUsd(monthCostUsd) : "—"}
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
            <span
              className={`w-9 h-9 rounded-full flex items-center justify-center font-extrabold text-base shrink-0 ${
                compliancePct !== null
                  ? "bg-emerald-500 text-white"
                  : "bg-rose-500/15 text-rose-600 dark:text-rose-400 border border-rose-500/35"
              }`}
            >
              {compliancePct !== null ? "✓" : "!"}
            </span>
            <div className="min-w-0">
              <div className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100">
                {isEn ? "Gas System Compliance" : "Kepatuhan (Compliance) Sistem Gas"}
              </div>
              <div className="text-[11px] font-medium text-[#47729f] dark:text-slate-400">
                {compliancePct !== null
                  ? isEn
                    ? "Evaluated from live PLC pressure, temp & correction factor"
                    : "Dievaluasi dari data live PLC tekanan, temperatur & faktor koreksi"
                  : isEn
                    ? "PLC API disconnected — no live parameters"
                    : "API PLC tidak tersambung — tidak ada data parameter"}
              </div>
            </div>
          </div>
          <span
            className={`px-3.5 py-1.5 rounded-lg border font-mono text-sm font-extrabold shrink-0 ${
              compliancePct !== null
                ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-700 dark:text-emerald-300"
                : "bg-rose-500/10 border-rose-500/35 text-rose-700 dark:text-rose-300"
            }`}
          >
            {compliancePct !== null ? `${formatIdNum(compliancePct, 2)} %` : "— % (No API)"}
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
              Fact-1:{" "}
              <strong className="text-[#002b5c] dark:text-white">
                Boiler 3 (6t), Boiler 4 (6t) & Genset CAT 1350 kVA
              </strong>
            </span>
            <span className="hidden sm:inline text-slate-300 dark:text-slate-700">|</span>
            <span>
              Fact-2: <strong className="text-[#002b5c] dark:text-white">Boiler 5 (18 ton)</strong>
            </span>
          </div>
        </div>
      </section>

      {/* ═══════════ FULL-SCREEN ZOOM MODAL ═══════════ */}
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
            ? "PGN Supply (Nm³/h, MMBTU/h, Totalizer) → Gas Header → Boiler 3, Boiler 4, Genset CAT (Fact-1) & Boiler 5 (Fact-2)"
            : isEn
              ? "Real hourly PLC data (Boiler 4 & Boiler 5)"
              : "Data historis per jam real dari PLC (Boiler 4 & Boiler 5)"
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
        {zoomView === "trend" && trendChartData && (
          <div className="h-[62vh] min-h-[360px] w-full">
            <Line data={trendChartData} options={trendChartOptions} />
          </div>
        )}
      </GasZoomModal>
    </div>
  );
}
