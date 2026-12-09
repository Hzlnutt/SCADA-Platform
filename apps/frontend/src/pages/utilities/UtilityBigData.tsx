import { useEffect, useMemo, useState } from "react";
import { PageHeader } from "../../components/ui/PageHeader";
import {
  BigDataComboChart,
  type BigDataSeriesConfig
} from "../../components/big-data/BigDataComboChart";
import { BigDataSubNav } from "../../components/big-data/BigDataSubNav";
import {
  downloadStyledBigDataExcelApi,
  EMPTY_BIG_DATA_DATASET,
  fetchBigDataDashboardApi,
  MONTH_NAMES_EN,
  type BigDataDataset
} from "../../data/bigDataDashboard1";
import { useAuthStore } from "../../store/auth.store";
import { isSeniorUnitHeadOrAdmin } from "../../utils/roles";
import { useSystemStore } from "../../store/system.store";

function fmtInt(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "-";
  return Math.round(val).toLocaleString("en-US");
}

function fmtDec(val: number | null | undefined, digits = 2): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "-";
  return val.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  });
}

function fmtCompactInt(val: number): string {
  const abs = Math.abs(val);
  if (abs >= 1e9) return `${(val / 1e9).toFixed(1)}B`;
  if (abs >= 1e6) return `${(val / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `${(val / 1e3).toFixed(0)}K`;
  return String(Math.round(val));
}

function MetricLine({
  label,
  value,
  subValue,
  toneClass
}: {
  label: string;
  value: string;
  subValue?: string;
  toneClass?: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-2.5 border-b border-slate-100 dark:border-slate-800/80 last:border-b-0">
      <div className="min-w-0">
        <div className="text-[13px] sm:text-sm font-semibold text-slate-600 dark:text-slate-300 leading-snug">
          {label}
        </div>
        {subValue && (
          <div className="text-xs font-medium text-slate-400 dark:text-slate-500">{subValue}</div>
        )}
      </div>
      <div
        className={`font-mono tabular-nums text-sm sm:text-base font-extrabold text-right whitespace-nowrap ${
          toneClass ?? "text-slate-900 dark:text-slate-100"
        }`}
      >
        {value}
      </div>
    </div>
  );
}

export default function UtilityBigData() {
  const theme = useSystemStore((s) => s.theme);
  const isDark = theme === "dark";
  const role = useAuthStore((s) => s.user?.role ?? "user");
  const canEditBigData = isSeniorUnitHeadOrAdmin(role);

  const [dataset, setDataset] = useState<BigDataDataset>(EMPTY_BIG_DATA_DATASET);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [exporting, setExporting] = useState<boolean>(false);
  const [selectedYear, setSelectedYear] = useState<number | null>(null);
  const [showDataLabels, setShowDataLabels] = useState<boolean>(true);
  const [showSummaryTable, setShowSummaryTable] = useState<boolean>(true);
  const [tableTab, setTableTab] = useState<"yearly" | "monthly">("yearly");

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);
    fetchBigDataDashboardApi()
      .then((serverData) => {
        if (!active) return;
        setDataset(serverData);
        if (serverData.yearly.length > 0) {
          setSelectedYear((prev) =>
            prev !== null && serverData.yearly.some((y) => y.year === prev)
              ? prev
              : serverData.yearly[serverData.yearly.length - 1].year
          );
        } else {
          setSelectedYear(null);
        }
      })
      .catch((err: any) => {
        if (!active) return;
        setDataset(EMPTY_BIG_DATA_DATASET);
        setSelectedYear(null);
        setLoadError(err?.message || "Gagal memuat data Big Data dari database PostgreSQL.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleExportExcel = async () => {
    try {
      setExporting(true);
      await downloadStyledBigDataExcelApi(selectedYear);
    } catch (err: any) {
      setLoadError(err?.message || "Gagal mengekspor file Excel.");
    } finally {
      setExporting(false);
    }
  };

  const years = useMemo(() => dataset.yearly.map((y) => y.year), [dataset.yearly]);
  const yearLabels = useMemo(() => years.map(String), [years]);
  const yearRangeLabel = useMemo(() => {
    if (years.length === 0) return "";
    return years[0] === years[years.length - 1]
      ? String(years[0])
      : `${years[0]}–${years[years.length - 1]}`;
  }, [years]);

  const effectiveYear = useMemo(
    () => (selectedYear !== null && years.includes(selectedYear) ? selectedYear : years[years.length - 1] ?? null),
    [selectedYear, years]
  );

  const selectedYearIdx = useMemo(
    () => (effectiveYear !== null ? Math.max(0, years.indexOf(effectiveYear)) : -1),
    [years, effectiveYear]
  );

  const activeYearRow = useMemo(
    () =>
      effectiveYear !== null
        ? dataset.yearly.find((r) => r.year === effectiveYear) ?? dataset.yearly[0] ?? null
        : null,
    [dataset.yearly, effectiveYear]
  );

  const activeMonthlyRows = useMemo(
    () => (effectiveYear !== null ? dataset.monthlyByYear[effectiveYear] ?? [] : []),
    [dataset.monthlyByYear, effectiveYear]
  );

  const hasDatabaseData = dataset.yearly.length > 0;

  const hasMonthlyCostData = useMemo(
    () =>
      activeMonthlyRows.some(
        (m) =>
          m.costPerBottle !== null ||
          m.costPerKwhPln !== null ||
          m.costPerMmbtu !== null ||
          m.costPerM3 !== null
      ),
    [activeMonthlyRows]
  );

  // ── Left Chart 1: Yearly Production Bottle vs Cost per Bottle ──
  const yearlyProdVsCostSeries = useMemo<BigDataSeriesConfig[]>(() => {
    const bottles = dataset.yearly.map((r) => r.productionBottle);
    const costPerBottle = dataset.yearly.map((r) => r.costPerBottle);
    return [
      {
        id: "prod-bottle",
        label: "Production Bottle",
        type: "bar",
        data: bottles,
        yAxisID: "yBar",
        color: isDark ? "rgba(56, 189, 248, 0.5)" : "rgba(59, 130, 246, 0.35)",
        fillColor: isDark ? "rgba(56, 189, 248, 0.24)" : "rgba(147, 197, 253, 0.5)",
        highlightIndex: selectedYearIdx,
        highlightColor: isDark ? "rgba(56, 189, 248, 0.6)" : "rgba(37, 99, 235, 0.48)",
        barLabelPosition: "bottom",
        labelFontSize: 10,
        labelFormatter: (v) => `${(v / 1e6).toFixed(1)}M`,
        tooltipFormatter: (v) => `${fmtInt(v)} botol`
      },
      {
        id: "cost-per-bottle",
        label: "Cost_per_Bottle",
        type: "line",
        data: costPerBottle,
        yAxisID: "y",
        color: "#ef4444",
        labelFontSize: 10.5,
        labelOffsetY: -10,
        labelFormatter: (v) => fmtDec(v, 2),
        tooltipFormatter: (v) => `Rp ${fmtDec(v, 2)} / botol`
      }
    ];
  }, [dataset.yearly, isDark, selectedYearIdx]);

  // ── Left Chart 2: Yearly Production Bottle vs GJ/Bottle ──
  const yearlyGjSeries = useMemo<BigDataSeriesConfig[]>(() => {
    return [
      {
        id: "prod-bottle-gj",
        label: "Production Bottle",
        type: "bar",
        data: dataset.yearly.map((r) => r.productionBottle),
        yAxisID: "yBar",
        color: isDark ? "rgba(56, 189, 248, 0.45)" : "rgba(59, 130, 246, 0.32)",
        fillColor: isDark ? "rgba(56, 189, 248, 0.2)" : "rgba(191, 219, 254, 0.58)",
        highlightIndex: selectedYearIdx,
        highlightColor: isDark ? "rgba(56, 189, 248, 0.5)" : "rgba(59, 130, 246, 0.42)",
        barLabelPosition: "bottom",
        labelFontSize: 10,
        labelFormatter: (v) => `${(v / 1e6).toFixed(1)}M`,
        tooltipFormatter: (v) => `${fmtInt(v)} botol`
      },
      {
        id: "gj-elec",
        label: "GJ Electricity/Bottle",
        type: "line",
        data: dataset.yearly.map((r) => r.gjElectricityPerBottle),
        yAxisID: "y",
        color: "#0284c7",
        labelFontSize: 9.5,
        labelOffsetY: -9,
        labelFormatter: (v) => v.toFixed(5),
        tooltipFormatter: (v) => `${v.toFixed(5)} GJ/botol`
      },
      {
        id: "gj-gas",
        label: "GJ Gas/Bottle",
        type: "line",
        data: dataset.yearly.map((r) => r.gjGasPerBottle),
        yAxisID: "y",
        color: "#d97706",
        labelFontSize: 9.5,
        labelOffsetY: -9,
        labelFormatter: (v) => v.toFixed(5),
        tooltipFormatter: (v) => `${v.toFixed(5)} GJ/botol`
      },
      {
        id: "gj-total",
        label: "Total Giga Joule/Bottle",
        type: "line",
        data: dataset.yearly.map((r) => r.totalGjPerBottle),
        yAxisID: "y",
        color: "#ef4444",
        labelFontSize: 9.5,
        labelOffsetY: -10,
        labelFormatter: (v) => v.toFixed(5),
        tooltipFormatter: (v) => `${v.toFixed(5)} GJ/botol`
      }
    ];
  }, [dataset.yearly, isDark, selectedYearIdx]);

  // ── Left Chart 3: Yearly Production Bottle vs % ton_CO2 & Target CO2 ──
  const yearlyCo2Series = useMemo<BigDataSeriesConfig[]>(() => {
    return [
      {
        id: "prod-bottle-co2",
        label: "Production Bottle",
        type: "bar",
        data: dataset.yearly.map((r) => r.productionBottle),
        yAxisID: "yBar",
        color: isDark ? "rgba(56, 189, 248, 0.45)" : "rgba(59, 130, 246, 0.32)",
        fillColor: isDark ? "rgba(56, 189, 248, 0.2)" : "rgba(191, 219, 254, 0.58)",
        highlightIndex: selectedYearIdx,
        highlightColor: isDark ? "rgba(56, 189, 248, 0.5)" : "rgba(59, 130, 246, 0.42)",
        barLabelPosition: "bottom",
        labelFontSize: 10,
        labelFormatter: (v) => `${(v / 1e6).toFixed(1)}M`,
        tooltipFormatter: (v) => `${fmtInt(v)} botol`
      },
      {
        id: "pct-co2",
        label: "% ton_CO2",
        type: "line",
        data: dataset.yearly.map((r) => r.co2Pct),
        yAxisID: "y",
        color: "#2563eb",
        labelFontSize: 10.5,
        labelOffsetY: -10,
        labelFormatter: (v) => `${Math.round(v)}%`,
        tooltipFormatter: (v) => `${Math.round(v)}% (Baseline 2017 = 100%)`
      },
      {
        id: "target-co2",
        label: "Target CO2",
        type: "line",
        data: dataset.yearly.map((r) => r.targetCo2Pct),
        yAxisID: "y",
        color: "#dc2626",
        dashed: true,
        pointRadius: 0,
        showPointLabels: false,
        tooltipFormatter: (v) => `${Math.round(v)}% (Target)`
      }
    ];
  }, [dataset.yearly, isDark, selectedYearIdx]);

  // ── Left Chart 4: Yearly Unit Costs Comparison ──
  const yearlyUnitCostSeries = useMemo<BigDataSeriesConfig[]>(() => {
    return [
      {
        id: "unit-pln",
        label: "Cost_per_kWh_PLN",
        type: "line",
        data: dataset.yearly.map((r) => r.costPerKwhPln),
        yAxisID: "y",
        color: "#0284c7",
        labelFontSize: 9.5,
        labelOffsetY: 9,
        labelFormatter: (v) => fmtDec(v, 2),
        tooltipFormatter: (v) => `Rp ${fmtDec(v, 2)} / kWh`
      },
      {
        id: "unit-pv",
        label: "Cost_per_kWh_PV",
        type: "line",
        data: dataset.yearly.map((r) => r.costPerKwhPv),
        yAxisID: "y",
        color: "#f97316",
        labelFontSize: 9.5,
        labelOffsetY: 9,
        labelFormatter: (v) => fmtDec(v, 2),
        tooltipFormatter: (v) => `Rp ${fmtDec(v, 2)} / kWh`
      },
      {
        id: "unit-m3",
        label: "Cost_per_m3",
        type: "line",
        data: dataset.yearly.map((r) => r.costPerM3),
        yAxisID: "y",
        color: "#059669",
        labelFontSize: 9.5,
        labelOffsetY: -10,
        labelFormatter: (v) => fmtDec(v, 2),
        tooltipFormatter: (v) => `Rp ${fmtDec(v, 2)} / m³`
      },
      {
        id: "unit-mmbtu",
        label: "Cost_per_MMBTU",
        type: "line",
        data: dataset.yearly.map((r) => r.costPerMmbtu),
        yAxisID: "yRight",
        color: "#ca8a04",
        labelFontSize: 9.5,
        labelOffsetY: -10,
        labelFormatter: (v) => fmtInt(v),
        tooltipFormatter: (v) => `Rp ${fmtDec(v, 2)} / MMBTu`
      }
    ];
  }, [dataset.yearly]);

  // ── Left Chart 5: Yearly Production Bottle vs Utility Total Cost (IDR) ──
  // Matches Excel layout: PLN, Gas & PV on left axis (Billions IDR); Water on right axis (Millions IDR) with continuous line
  const yearlyUtilityCostSeries = useMemo<BigDataSeriesConfig[]>(() => {
    return [
      {
        id: "prod-bottle-cost",
        label: "Production Bottle",
        type: "bar",
        data: dataset.yearly.map((r) => r.productionBottle),
        yAxisID: "yBar",
        color: isDark ? "rgba(56, 189, 248, 0.45)" : "rgba(59, 130, 246, 0.32)",
        fillColor: isDark ? "rgba(56, 189, 248, 0.2)" : "rgba(191, 219, 254, 0.58)",
        highlightIndex: selectedYearIdx,
        highlightColor: isDark ? "rgba(56, 189, 248, 0.5)" : "rgba(59, 130, 246, 0.42)",
        barLabelPosition: "bottom",
        labelFontSize: 10,
        labelFormatter: (v) => `${(v / 1e6).toFixed(1)}M`,
        tooltipFormatter: (v) => `${fmtInt(v)} botol`
      },
      {
        id: "cost-water-yr",
        label: "Water Cost_IDR",
        type: "line",
        data: dataset.yearly.map((r) => r.waterCostIdr),
        yAxisID: "yRight",
        spanGaps: true,
        color: "#059669",
        labelFontSize: 9.5,
        labelOffsetY: -9,
        labelFormatter: (v) => fmtCompactInt(v),
        tooltipFormatter: (v) => `Rp ${fmtInt(v)}`
      },
      {
        id: "cost-pln-yr",
        label: "Electric_PLN_Cost_IDR",
        type: "line",
        data: dataset.yearly.map((r) => r.plnCostIdr),
        yAxisID: "y",
        color: "#0284c7",
        labelFontSize: 9.5,
        labelOffsetY: -10,
        labelFormatter: (v) => `${(v / 1e9).toFixed(1)}B`,
        tooltipFormatter: (v) => `Rp ${fmtInt(v)}`
      },
      {
        id: "cost-pv-yr",
        label: "Electric_PV_Cost_IDR",
        type: "line",
        data: dataset.yearly.map((r) => r.pvCostIdr ?? 0),
        yAxisID: "y",
        color: "#64748b",
        showPointLabels: false,
        tooltipFormatter: (v) => (v === 0 ? "Rp 0" : `Rp ${fmtInt(v)}`)
      },
      {
        id: "cost-gas-yr",
        label: "Gas Cost_IDR",
        type: "line",
        data: dataset.yearly.map((r) => r.gasCostIdr),
        yAxisID: "y",
        color: "#d97706",
        labelFontSize: 9.5,
        labelOffsetY: 9,
        labelFormatter: (v) => `${(v / 1e9).toFixed(1)}B`,
        tooltipFormatter: (v) => `Rp ${fmtInt(v)}`
      }
    ];
  }, [dataset.yearly, isDark, selectedYearIdx]);

  // ── Right Monthly Charts for Selected Year ──
  const monthlyLabels = useMemo(
    () =>
      activeMonthlyRows.length > 0
        ? activeMonthlyRows.map((m) => m.monthLabel)
        : [...MONTH_NAMES_EN],
    [activeMonthlyRows]
  );

  // Dynamic zoom bounds for Monthly Chart 1 (Cost_per_Bottle) so trend variations look sharp
  const monthlyCostBounds = useMemo(() => {
    const vals = activeMonthlyRows
      .map((m) => m.costPerBottle)
      .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    if (vals.length === 0) return { min: undefined, max: undefined };
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    const pad = Math.max(20, (maxV - minV) * 0.45);
    return {
      min: Math.max(0, Math.floor((minV - pad) / 10) * 10),
      max: Math.ceil((maxV + pad * 0.7) / 10) * 10
    };
  }, [activeMonthlyRows]);

  // Dynamic zoom bounds for Monthly Chart 2 (left: PLN/PV/m3, right: Cost_per_MMBTu)
  const monthlyLeftMax = useMemo(() => {
    const vals = activeMonthlyRows
      .flatMap((m) => [m.costPerKwhPln, m.costPerKwhPv, m.costPerM3])
      .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    if (vals.length === 0) return 1400;
    const maxV = Math.max(...vals);
    return Math.ceil((maxV * 1.18) / 100) * 100;
  }, [activeMonthlyRows]);

  const monthlyMmbtuBounds = useMemo(() => {
    const vals = activeMonthlyRows
      .map((m) => m.costPerMmbtu)
      .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    if (vals.length === 0) return { min: undefined, max: undefined };
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    const pad = Math.max(500, (maxV - minV) * 0.38);
    return {
      min: Math.max(0, Math.floor((minV - pad * 1.4) / 500) * 500),
      max: Math.ceil((maxV + pad * 0.6) / 500) * 500
    };
  }, [activeMonthlyRows]);

  const monthlyProdVsCostSeries = useMemo<BigDataSeriesConfig[]>(() => {
    return [
      {
        id: "m-prod-bottle",
        label: "Production Bottle",
        type: "bar",
        data: activeMonthlyRows.map((m) => m.productionBottle),
        yAxisID: "yBar",
        color: isDark ? "rgba(132, 204, 22, 0.75)" : "rgba(101, 163, 13, 0.65)",
        fillColor: isDark ? "rgba(132, 204, 22, 0.48)" : "rgba(163, 230, 53, 0.7)",
        barLabelPosition: "bottom",
        labelFontSize: 10.5,
        labelFormatter: (v) => `${(v / 1e6).toFixed(2)}M`,
        tooltipFormatter: (v) => `${fmtInt(v)} botol`
      },
      {
        id: "m-cost-per-bottle",
        label: "Cost_per_Bottle",
        type: "line",
        data: activeMonthlyRows.map((m) => m.costPerBottle),
        yAxisID: "y",
        color: "#ea580c",
        borderWidth: 2.8,
        labelFontSize: 11,
        labelOffsetY: -10,
        labelFormatter: (v) => fmtDec(v, 2),
        tooltipFormatter: (v) => `Rp ${fmtDec(v, 2)} / botol`
      }
    ];
  }, [activeMonthlyRows, isDark]);

  const monthlyUnitCostSeries = useMemo<BigDataSeriesConfig[]>(() => {
    return [
      {
        id: "m-unit-pln",
        label: "Cost_per_kWh_PLN",
        type: "line",
        data: activeMonthlyRows.map((m) => m.costPerKwhPln),
        yAxisID: "y",
        color: "#0284c7",
        labelFontSize: 10,
        labelOffsetY: -10,
        labelFormatter: (v) => fmtDec(v, 2),
        tooltipFormatter: (v) => `Rp ${fmtDec(v, 2)} / kWh`
      },
      {
        id: "m-unit-pv",
        label: "Cost_per_kWh_PV",
        type: "line",
        data: activeMonthlyRows.map((m) => m.costPerKwhPv),
        yAxisID: "y",
        color: "#f97316",
        labelFontSize: 10,
        labelOffsetY: 9,
        labelFormatter: (v) => fmtDec(v, 2),
        tooltipFormatter: (v) => `Rp ${fmtDec(v, 2)} / kWh`
      },
      {
        id: "m-unit-m3",
        label: "Cost_per_m3 Field",
        type: "line",
        data: activeMonthlyRows.map((m) => m.costPerM3),
        yAxisID: "y",
        color: "#059669",
        labelFontSize: 10,
        labelOffsetY: -10,
        labelFormatter: (v) => fmtDec(v, 2),
        tooltipFormatter: (v) => `Rp ${fmtDec(v, 2)} / m³`
      },
      {
        id: "m-unit-mmbtu",
        label: "Cost_per_MMBTu",
        type: "line",
        data: activeMonthlyRows.map((m) => m.costPerMmbtu),
        yAxisID: "yRight",
        color: "#ca8a04",
        labelFontSize: 9.5,
        labelOffsetY: -10,
        labelFormatter: (v) => fmtDec(v, 2),
        tooltipFormatter: (v) => `Rp ${fmtDec(v, 2)} / MMBTu`
      }
    ];
  }, [activeMonthlyRows]);

  // Dynamic headroom bounds for multi-year left charts (strictly from DB data)
  const yearlyCostPerBottleMax = useMemo(() => {
    const vals = dataset.yearly.map((r) => r.costPerBottle).filter((v) => Number.isFinite(v) && v > 0);
    if (vals.length === 0) return undefined;
    return Math.ceil((Math.max(...vals) * 1.18) / 50) * 50;
  }, [dataset.yearly]);

  const yearlyGjMax = useMemo(() => {
    const vals = dataset.yearly
      .flatMap((r) => [r.totalGjPerBottle, r.gjGasPerBottle, r.gjElectricityPerBottle])
      .filter((v) => Number.isFinite(v) && v > 0);
    if (vals.length === 0) return undefined;
    return +(Math.max(...vals) * 1.18).toFixed(4);
  }, [dataset.yearly]);

  const yearlyCo2PctMax = useMemo(() => {
    const vals = dataset.yearly.map((r) => r.co2Pct).filter((v) => Number.isFinite(v) && v > 0);
    if (vals.length === 0) return 120;
    return Math.max(115, Math.ceil((Math.max(...vals) * 1.15) / 10) * 10);
  }, [dataset.yearly]);

  const yearlyUnitLeftMax = useMemo(() => {
    const vals = dataset.yearly
      .flatMap((r) => [r.costPerKwhPln, r.costPerKwhPv, r.costPerM3])
      .filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0);
    if (vals.length === 0) return undefined;
    return Math.ceil((Math.max(...vals) * 1.18) / 100) * 100;
  }, [dataset.yearly]);

  const yearlyUnitRightBounds = useMemo(() => {
    const vals = dataset.yearly
      .map((r) => r.costPerMmbtu)
      .filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0);
    if (vals.length === 0) return { min: undefined, max: undefined };
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    return {
      min: Math.max(0, Math.floor((minV * 0.85) / 5000) * 5000),
      max: Math.ceil((maxV * 1.12) / 5000) * 5000
    };
  }, [dataset.yearly]);

  const yearlyUtilityLeftMax = useMemo(() => {
    const vals = dataset.yearly
      .flatMap((r) => [r.plnCostIdr, r.gasCostIdr, r.pvCostIdr ?? 0])
      .filter((v) => Number.isFinite(v) && v > 0);
    if (vals.length === 0) return undefined;
    return Math.ceil((Math.max(...vals) * 1.15) / 1e9) * 1e9;
  }, [dataset.yearly]);

  const yearlyUtilityRightMax = useMemo(() => {
    const vals = dataset.yearly.map((r) => r.waterCostIdr).filter((v) => Number.isFinite(v) && v > 0);
    if (vals.length === 0) return undefined;
    return Math.ceil((Math.max(...vals) * 1.2) / 1e7) * 1e7;
  }, [dataset.yearly]);

  return (
    <div className="space-y-5">
      {/* Header + Read-Only Action Controls */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageHeader
          title="Big Data Konsumsi Utilitas"
          description={`Dashboard 1 — Analitik Data Konsumsi Listrik, Gas, Air, Solar Panel & Intensitas Produksi${yearRangeLabel ? ` (${yearRangeLabel})` : ""}`}
        />

        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          <button
            type="button"
            onClick={() => setShowDataLabels((prev) => !prev)}
            className={`inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl border text-[13px] font-bold transition cursor-pointer ${
              showDataLabels
                ? "border-sky-500/35 bg-sky-500/12 text-sky-700 dark:text-sky-300"
                : "border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300"
            }`}
          >
            <span
              className={`w-2.5 h-2.5 rounded-full ${
                showDataLabels ? "bg-sky-500" : "bg-slate-400"
              }`}
            />
            <span>Label Angka</span>
          </button>

          <button
            type="button"
            disabled={exporting}
            onClick={() => void handleExportExcel()}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-[13px] font-bold shadow-sm disabled:opacity-50 transition cursor-pointer"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth="2.2" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3" />
            </svg>
            <span>{exporting ? "Mengekspor..." : "Export Excel"}</span>
          </button>
        </div>
      </div>

      {loadError && (
        <div className="rounded-2xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm font-semibold text-rose-700 dark:text-rose-300 flex flex-wrap items-center justify-between gap-2">
          <span>{loadError}</span>
          <button type="button" onClick={() => setLoadError(null)} className="underline font-bold cursor-pointer">
            Tutup
          </button>
        </div>
      )}

      {/* Compact Single-Row Control Bar: Uniform Tabs + Year Dropdown */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <BigDataSubNav active="dashboard-1" canEditBigData={canEditBigData} />

        <div className="flex flex-wrap items-center gap-2.5">
          {hasDatabaseData && effectiveYear !== null && !hasMonthlyCostData && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500/12 border border-amber-500/30 text-xs font-semibold text-amber-700 dark:text-amber-300">
              Biaya bulanan {effectiveYear} belum diisi di Input Data
            </span>
          )}

          <label
            htmlFor="bigdata-year-select"
            className="text-xs sm:text-[13px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400"
          >
            Filter Tahun:
          </label>
          <div className="inline-flex items-center gap-1">
            <button
              type="button"
              aria-label="Tahun sebelumnya"
              disabled={!hasDatabaseData || selectedYearIdx <= 0}
              onClick={() => {
                if (selectedYearIdx > 0) setSelectedYear(years[selectedYearIdx - 1]);
              }}
              className="px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-sky-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5L8.25 12l7.5-7.5" />
              </svg>
            </button>
            <select
              id="bigdata-year-select"
              disabled={!hasDatabaseData}
              value={effectiveYear ?? ""}
              onChange={(e) => setSelectedYear(Number(e.target.value))}
              className="rounded-xl border border-sky-300 dark:border-sky-700 bg-sky-50/70 dark:bg-slate-800 px-4 py-2 font-mono text-sm font-extrabold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500/40 disabled:opacity-50 cursor-pointer"
            >
              {years.length === 0 ? (
                <option value="">-</option>
              ) : (
                years.map((yr) => (
                  <option key={yr} value={yr}>
                    {yr}
                  </option>
                ))
              )}
            </select>
            <button
              type="button"
              aria-label="Tahun berikutnya"
              disabled={!hasDatabaseData || selectedYearIdx >= years.length - 1}
              onClick={() => {
                if (selectedYearIdx < years.length - 1) setSelectedYear(years[selectedYearIdx + 1]);
              }}
              className="px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-sky-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
              </svg>
            </button>
          </div>
        </div>
      </section>

      {/* Main Dashboard 1 Grid — ALWAYS rendered (empty cards when DB has no rows), items-stretch flush */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
        {/* LEFT COLUMN (Multi-Year Trends: 5 Stacked Charts) */}
        <div className="xl:col-span-5 flex flex-col gap-4">
          {/* Chart L1: Production Bottle vs Cost_per_Bottle */}
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
              <div>
                <h3 className="text-sm sm:text-[15px] font-extrabold uppercase tracking-wide text-slate-800 dark:text-slate-100">
                  Production Bottle vs Cost per Bottle
                </h3>
                <p className="text-xs sm:text-[13px] text-slate-500 dark:text-slate-400">
                  Tren tahunan{yearRangeLabel ? ` ${yearRangeLabel}` : ""} (IDR / botol)
                </p>
              </div>
              <span className="px-2.5 py-1 rounded-lg bg-rose-500/12 text-rose-600 dark:text-rose-400 font-mono text-xs font-bold">
                Multi-Tahun
              </span>
            </div>
            {hasDatabaseData ? (
              <BigDataComboChart
                labels={yearLabels}
                series={yearlyProdVsCostSeries}
                heightClassName="h-60"
                minWidthClassName="min-w-[500px]"
                showDataLabels={showDataLabels}
                barScaleMultiplier={1.45}
                leftMin={0}
                leftMax={yearlyCostPerBottleMax}
                leftAxisFormatter={(v) => `${Math.round(v)}`}
              />
            ) : (
              <div className="h-60 rounded-xl border border-dashed border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 flex items-center justify-center text-xs font-semibold text-slate-400">
                {loading ? "Memuat data..." : "Belum ada data"}
              </div>
            )}
          </section>

          {/* Chart L2: Production Bottle vs Giga Joule / Bottle */}
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
              <div>
                <h3 className="text-sm sm:text-[15px] font-extrabold uppercase tracking-wide text-slate-800 dark:text-slate-100">
                  Intensitas Energi (GJ / Bottle)
                </h3>
                <p className="text-xs sm:text-[13px] text-slate-500 dark:text-slate-400">
                  GJ Electricity/Bottle, GJ Gas/Bottle &amp; Total Giga Joule/Bottle
                </p>
              </div>
              <span className="px-2.5 py-1 rounded-lg bg-amber-500/12 text-amber-700 dark:text-amber-300 font-mono text-xs font-bold">
                GJ/Botol
              </span>
            </div>
            {hasDatabaseData ? (
              <BigDataComboChart
                labels={yearLabels}
                series={yearlyGjSeries}
                heightClassName="h-64"
                minWidthClassName="min-w-[560px]"
                showDataLabels={showDataLabels}
                barScaleMultiplier={1.55}
                leftMin={0}
                leftMax={yearlyGjMax}
                leftAxisFormatter={(v) => v.toFixed(4)}
              />
            ) : (
              <div className="h-64 rounded-xl border border-dashed border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 flex items-center justify-center text-xs font-semibold text-slate-400">
                {loading ? "Memuat data..." : "Belum ada data"}
              </div>
            )}
          </section>

          {/* Chart L3: Production Bottle vs % ton_CO2 & Target CO2 */}
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
              <div>
                <h3 className="text-sm sm:text-[15px] font-extrabold uppercase tracking-wide text-slate-800 dark:text-slate-100">
                  Rasio Emisi CO₂ (% ton_CO2 vs Target 50%)
                </h3>
                <p className="text-xs sm:text-[13px] text-slate-500 dark:text-slate-400">
                  Persentase emisi CO₂ tahunan terhadap baseline awal
                </p>
              </div>
              <span className="px-2.5 py-1 rounded-lg bg-blue-500/12 text-blue-600 dark:text-blue-400 font-mono text-xs font-bold">
                Target 50%
              </span>
            </div>
            {hasDatabaseData ? (
              <BigDataComboChart
                labels={yearLabels}
                series={yearlyCo2Series}
                heightClassName="h-60"
                minWidthClassName="min-w-[500px]"
                showDataLabels={showDataLabels}
                barScaleMultiplier={1.5}
                leftMin={0}
                leftMax={yearlyCo2PctMax}
                leftAxisFormatter={(v) => `${Math.round(v)}%`}
              />
            ) : (
              <div className="h-60 rounded-xl border border-dashed border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 flex items-center justify-center text-xs font-semibold text-slate-400">
                {loading ? "Memuat data..." : "Belum ada data"}
              </div>
            )}
          </section>

          {/* Chart L4: Unit Costs Comparison (Yearly) */}
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
              <div>
                <h3 className="text-sm sm:text-[15px] font-extrabold uppercase tracking-wide text-slate-800 dark:text-slate-100">
                  Biaya per Satuan Energi (Tahunan)
                </h3>
                <p className="text-xs sm:text-[13px] text-slate-500 dark:text-slate-400">
                  Cost/kWh PLN &amp; PV, Cost/m³ (kiri) vs Cost/MMBTu (kanan)
                </p>
              </div>
              <span className="px-2.5 py-1 rounded-lg bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 font-mono text-xs font-bold">
                Dual Axis
              </span>
            </div>
            {hasDatabaseData ? (
              <BigDataComboChart
                labels={yearLabels}
                series={yearlyUnitCostSeries}
                heightClassName="h-64"
                minWidthClassName="min-w-[560px]"
                showDataLabels={showDataLabels}
                leftMin={0}
                leftMax={yearlyUnitLeftMax}
                rightMin={yearlyUnitRightBounds.min}
                rightMax={yearlyUnitRightBounds.max}
                leftAxisLabel="PLN / PV / m³ (IDR)"
                rightAxisLabel="Gas / MMBTu (IDR)"
                leftAxisFormatter={(v) => fmtInt(v)}
                rightAxisFormatter={(v) => fmtCompactInt(v)}
              />
            ) : (
              <div className="h-64 rounded-xl border border-dashed border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 flex items-center justify-center text-xs font-semibold text-slate-400">
                {loading ? "Memuat data..." : "Belum ada data"}
              </div>
            )}
          </section>

          {/* Chart L5: Production Bottle vs Utility Costs Total IDR (Yearly) */}
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
              <div>
                <h3 className="text-sm sm:text-[15px] font-extrabold uppercase tracking-wide text-slate-800 dark:text-slate-100">
                  Total Biaya per Utilitas vs Produksi{yearRangeLabel ? ` (${yearRangeLabel})` : ""}
                </h3>
                <p className="text-xs sm:text-[13px] text-slate-500 dark:text-slate-400">
                  PLN, Gas &amp; PV (kiri) vs Water Cost (kanan) — IDR
                </p>
              </div>
              <span className="px-2.5 py-1 rounded-lg bg-violet-500/12 text-violet-700 dark:text-violet-300 font-mono text-xs font-bold">
                Dual Axis
              </span>
            </div>
            {hasDatabaseData ? (
              <BigDataComboChart
                labels={yearLabels}
                series={yearlyUtilityCostSeries}
                heightClassName="h-64"
                minWidthClassName="min-w-[540px]"
                showDataLabels={showDataLabels}
                barScaleMultiplier={1.7}
                leftMin={0}
                leftMax={yearlyUtilityLeftMax}
                rightMin={0}
                rightMax={yearlyUtilityRightMax}
                leftAxisLabel="PLN / Gas / PV (IDR)"
                rightAxisLabel="Water Cost (IDR)"
                rightAxisColor={isDark ? "#34d399" : "#059669"}
                leftAxisFormatter={(v) => (v === 0 ? "0" : `${(v / 1e9).toFixed(0)}B`)}
                rightAxisFormatter={(v) => fmtCompactInt(v)}
              />
            ) : (
              <div className="h-64 rounded-xl border border-dashed border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 flex items-center justify-center text-xs font-semibold text-slate-400">
                {loading ? "Memuat data..." : "Belum ada data"}
              </div>
            )}
          </section>
        </div>

        {/* RIGHT COLUMN (Selected Year Detail: KPIs + Monthly Chart 1 + Utility Matrix + Flex-Fill Monthly Chart 2) */}
        <div className="xl:col-span-7 flex flex-col gap-4">
          {/* 4 Main KPI Cards */}
          <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-4 shadow-sm hover:shadow-md transition flex flex-col justify-between">
              <div className="text-xs font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Bottle Finish Good ({effectiveYear ?? "-"})
              </div>
              <div className="mt-2 font-mono tabular-nums text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white whitespace-nowrap">
                {fmtInt(activeYearRow?.productionBottle)}
              </div>
              <div className="mt-1.5 text-xs sm:text-[13px] font-semibold text-sky-600 dark:text-sky-400">
                Total produksi botol jadi
              </div>
            </div>

            <div className="rounded-2xl border border-amber-200/80 dark:border-amber-900/40 bg-white dark:bg-slate-900 px-4 py-4 shadow-sm hover:shadow-md transition flex flex-col justify-between">
              <div className="text-xs font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Cost - Total (IDR)
              </div>
              <div className="mt-2 font-mono tabular-nums text-lg sm:text-xl font-extrabold text-slate-900 dark:text-white whitespace-nowrap">
                {fmtInt(activeYearRow?.totalCostIdr)}
              </div>
              <div className="mt-1.5 text-xs sm:text-[13px] font-semibold text-amber-600 dark:text-amber-400">
                Akumulasi biaya utilitas
              </div>
            </div>

            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-4 shadow-sm hover:shadow-md transition flex flex-col justify-between">
              <div className="text-xs font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Cost per Bottle (IDR)
              </div>
              <div className="mt-2 font-mono tabular-nums text-xl sm:text-2xl font-extrabold text-rose-600 dark:text-rose-400 whitespace-nowrap">
                {fmtDec(activeYearRow?.costPerBottle, 2)}
              </div>
              <div className="mt-1.5 text-xs sm:text-[13px] font-semibold text-slate-500 dark:text-slate-400">
                Efisiensi biaya per botol
              </div>
            </div>

            <div className="rounded-2xl border border-emerald-200/80 dark:border-emerald-900/40 bg-white dark:bg-slate-900 px-4 py-4 shadow-sm hover:shadow-md transition flex flex-col justify-between">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  ton CO₂ ({effectiveYear ?? "-"})
                </span>
                <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-mono text-xs font-extrabold">
                  {activeYearRow ? `${activeYearRow.co2Pct}%` : "-"}
                </span>
              </div>
              <div className="mt-2 font-mono tabular-nums text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white whitespace-nowrap">
                {fmtInt(activeYearRow?.tonCo2)}
              </div>
              <div className="mt-1.5 text-xs sm:text-[13px] font-semibold text-emerald-600 dark:text-emerald-400">
                Target reduksi: {activeYearRow ? `${activeYearRow.targetCo2Pct}%` : "-"}
              </div>
            </div>
          </section>

          {/* Monthly Chart 1: Production Bottle vs Cost per Bottle (Jan–Dec) */}
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div>
                <h3 className="text-sm sm:text-base font-extrabold uppercase tracking-wide text-slate-800 dark:text-slate-100">
                  Produksi Botol vs Cost per Botol Bulanan{effectiveYear ? ` (${effectiveYear})` : ""}
                </h3>
                <p className="text-xs sm:text-[13px] text-slate-500 dark:text-slate-400">
                  Output produksi (batang hijau) dan biaya per botol (garis oranye) Januari–Desember
                </p>
              </div>
              <span className="px-3 py-1 rounded-lg bg-lime-500/12 border border-lime-500/25 text-lime-700 dark:text-lime-300 font-mono text-xs font-bold">
                {effectiveYear ? `Tahun ${effectiveYear}` : "Tahun -"}
              </span>
            </div>

            {hasMonthlyCostData ? (
              <BigDataComboChart
                labels={monthlyLabels}
                series={monthlyProdVsCostSeries}
                heightClassName="h-80 sm:h-96"
                minWidthClassName="min-w-[660px]"
                showDataLabels={showDataLabels}
                barScaleMultiplier={1.25}
                leftMin={monthlyCostBounds.min}
                leftMax={monthlyCostBounds.max}
                leftAxisLabel="Cost / Bottle (IDR)"
                leftAxisFormatter={(v) => fmtDec(v, 0)}
              />
            ) : (
              <div className="h-80 sm:h-96 rounded-xl border border-dashed border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 flex items-center justify-center p-6 text-center">
                <p className="text-xs sm:text-sm font-semibold text-slate-400">
                  {loading
                    ? "Memuat data..."
                    : effectiveYear
                      ? `Belum ada data biaya bulanan tahun ${effectiveYear}`
                      : "Belum ada data"}
                </p>
              </div>
            )}
          </section>

          {/* 4 Utility Breakdown Cards (PLN, Natural Gas, Water, Solar Panel) — Equal 4-row height */}
          <section className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Electricity PLN */}
            <div className="rounded-2xl border border-sky-200 dark:border-sky-900/50 bg-white dark:bg-slate-900 p-5 shadow-sm flex flex-col">
              <div className="flex items-center justify-between gap-2 pb-2.5 mb-1 border-b border-sky-100 dark:border-sky-900/40">
                <span className="text-sm font-extrabold uppercase tracking-wider text-sky-700 dark:text-sky-300">
                  Listrik PLN
                </span>
                <span className="px-2.5 py-0.5 rounded-md bg-sky-500/12 text-sky-700 dark:text-sky-300 font-mono text-xs font-bold">
                  kWh
                </span>
              </div>
              <MetricLine
                label="Total Consumption PLN"
                subValue="kWh"
                value={fmtInt(activeYearRow?.plnKwh)}
                toneClass="text-sky-700 dark:text-sky-300"
              />
              <MetricLine
                label="Total Cost"
                subValue="IDR"
                value={fmtInt(activeYearRow?.plnCostIdr)}
              />
              <MetricLine
                label="Cost per Bottle"
                subValue="IDR"
                value={fmtDec(activeYearRow?.plnCostPerBottle, 2)}
              />
              <MetricLine
                label="Cost per kWh"
                subValue="IDR"
                value={fmtDec(activeYearRow?.costPerKwhPln, 2)}
              />
            </div>

            {/* Natural Gas */}
            <div className="rounded-2xl border border-amber-200 dark:border-amber-900/50 bg-white dark:bg-slate-900 p-5 shadow-sm flex flex-col">
              <div className="flex items-center justify-between gap-2 pb-2.5 mb-1 border-b border-amber-100 dark:border-amber-900/40">
                <span className="text-sm font-extrabold uppercase tracking-wider text-amber-700 dark:text-amber-300">
                  Natural Gas
                </span>
                <span className="px-2.5 py-0.5 rounded-md bg-amber-500/12 text-amber-700 dark:text-amber-300 font-mono text-xs font-bold">
                  MMBTu
                </span>
              </div>
              <MetricLine
                label="Total Consumption Gas"
                subValue="MMBTu"
                value={fmtInt(activeYearRow?.gasMmbtu)}
                toneClass="text-amber-700 dark:text-amber-300"
              />
              <MetricLine
                label="Total Cost"
                subValue="IDR"
                value={fmtInt(activeYearRow?.gasCostIdr)}
              />
              <MetricLine
                label="Cost per Bottle"
                subValue="IDR"
                value={fmtDec(activeYearRow?.gasCostPerBottle, 2)}
              />
              <MetricLine
                label="Cost per MMBTu"
                subValue="IDR"
                value={fmtDec(activeYearRow?.costPerMmbtu, 2)}
              />
            </div>

            {/* Water */}
            <div className="rounded-2xl border border-emerald-200 dark:border-emerald-900/50 bg-white dark:bg-slate-900 p-5 shadow-sm flex flex-col">
              <div className="flex items-center justify-between gap-2 pb-2.5 mb-1 border-b border-emerald-100 dark:border-emerald-900/40">
                <span className="text-sm font-extrabold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                  Air (Water)
                </span>
                <span className="px-2.5 py-0.5 rounded-md bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 font-mono text-xs font-bold">
                  m³
                </span>
              </div>
              <MetricLine
                label="Total Consumption Water"
                subValue="m³"
                value={fmtInt(activeYearRow?.waterM3)}
                toneClass="text-emerald-700 dark:text-emerald-300"
              />
              <MetricLine
                label="Total Cost"
                subValue="IDR"
                value={fmtInt(activeYearRow?.waterCostIdr)}
              />
              <MetricLine
                label="Cost per Bottle"
                subValue="IDR"
                value={fmtDec(activeYearRow?.waterCostPerBottle, 2)}
              />
              <MetricLine
                label="Cost per m³"
                subValue="IDR"
                value={fmtDec(activeYearRow?.costPerM3, 2)}
              />
            </div>

            {/* Solar Panel (PV) */}
            <div className="rounded-2xl border border-violet-200 dark:border-violet-900/50 bg-white dark:bg-slate-900 p-5 shadow-sm flex flex-col">
              <div className="flex items-center justify-between gap-2 pb-2.5 mb-1 border-b border-violet-100 dark:border-violet-900/40">
                <span className="text-sm font-extrabold uppercase tracking-wider text-violet-700 dark:text-violet-300">
                  Solar Panel (PV)
                </span>
                <span className="px-2.5 py-0.5 rounded-md bg-violet-500/12 text-violet-700 dark:text-violet-300 font-mono text-xs font-bold">
                  PV
                </span>
              </div>
              <MetricLine
                label="Total Consumption PV"
                subValue="kWh"
                value={fmtInt(activeYearRow?.pvKwh)}
                toneClass="text-violet-700 dark:text-violet-300"
              />
              <MetricLine
                label="Total Cost"
                subValue="IDR"
                value={fmtInt(activeYearRow?.pvCostIdr)}
              />
              <MetricLine
                label="Cost per kWh PV"
                subValue="IDR"
                value={fmtDec(activeYearRow?.costPerKwhPv, 2)}
              />
              <MetricLine
                label="Estimated Saving Cost"
                subValue="IDR"
                value={fmtInt(activeYearRow?.estimatedSavingCostIdr)}
                toneClass="text-emerald-600 dark:text-emerald-400"
              />
            </div>
          </section>

          {/* Monthly Chart 2: Unit Energy Costs Monthly (Jan–Dec) — Flex-fills remaining column height so ZERO empty space! */}
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm flex-1 flex flex-col">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div>
                <h3 className="text-sm sm:text-base font-extrabold uppercase tracking-wide text-slate-800 dark:text-slate-100">
                  Biaya per Satuan Energi Bulanan{effectiveYear ? ` (${effectiveYear})` : ""}
                </h3>
                <p className="text-xs sm:text-[13px] text-slate-500 dark:text-slate-400">
                  Tren bulanan Cost/kWh PLN, Cost/kWh PV, Cost/m³ (sumbu kiri) &amp; Cost/MMBTu (sumbu kanan)
                </p>
              </div>
              <span className="px-3 py-1 rounded-lg bg-amber-500/12 border border-amber-500/25 text-amber-700 dark:text-amber-300 font-mono text-xs font-bold">
                {effectiveYear ? `Jan–Des ${effectiveYear}` : "Jan–Des -"}
              </span>
            </div>

            {hasMonthlyCostData ? (
              <BigDataComboChart
                labels={monthlyLabels}
                series={monthlyUnitCostSeries}
                fillHeight
                minWidthClassName="min-w-[740px]"
                showDataLabels={showDataLabels}
                leftMin={0}
                leftMax={monthlyLeftMax}
                rightMin={monthlyMmbtuBounds.min}
                rightMax={monthlyMmbtuBounds.max}
                leftAxisLabel="PLN / PV / m³ (IDR)"
                rightAxisLabel="Gas / MMBTu (IDR)"
                leftAxisFormatter={(v) => fmtInt(v)}
                rightAxisFormatter={(v) => fmtInt(v)}
              />
            ) : (
              <div className="flex-1 min-h-[340px] rounded-xl border border-dashed border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/30 flex items-center justify-center p-6 text-center">
                <p className="text-xs sm:text-sm font-semibold text-slate-400">
                  {loading
                    ? "Memuat data..."
                    : effectiveYear
                      ? `Belum ada data harga satuan bulanan tahun ${effectiveYear}`
                      : "Belum ada data"}
                </p>
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Bottom Data Summary Table (Collapsible, Responsive overflow-x-auto per GEMINI.md) */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm sm:text-base font-extrabold uppercase tracking-wide text-slate-800 dark:text-slate-100">
              Tabel Ringkasan Data Big Data
            </h3>
            <p className="text-xs sm:text-[13px] text-slate-500 dark:text-slate-400">
              Crosscheck angka eksak di balik grafik tahunan &amp; bulanan (klik baris tahun untuk mengganti filter)
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {showSummaryTable && (
              <div className="flex items-center gap-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 p-1">
                <button
                  type="button"
                  onClick={() => setTableTab("yearly")}
                  className={`px-3.5 py-1.5 rounded-lg text-[13px] font-bold transition cursor-pointer ${
                    tableTab === "yearly"
                      ? "bg-white dark:bg-slate-900 text-sky-700 dark:text-sky-300 shadow-xs"
                      : "text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-white"
                  }`}
                >
                  Tahunan{yearRangeLabel ? ` (${yearRangeLabel})` : ""}
                </button>
                <button
                  type="button"
                  onClick={() => setTableTab("monthly")}
                  className={`px-3.5 py-1.5 rounded-lg text-[13px] font-bold transition cursor-pointer ${
                    tableTab === "monthly"
                      ? "bg-white dark:bg-slate-900 text-sky-700 dark:text-sky-300 shadow-xs"
                      : "text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-white"
                  }`}
                >
                  Bulanan{effectiveYear ? ` (${effectiveYear})` : ""}
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowSummaryTable((prev) => !prev)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs sm:text-[13px] font-bold text-slate-600 dark:text-slate-300 transition cursor-pointer"
            >
              <span>{showSummaryTable ? "Sembunyikan Tabel" : "Tampilkan Tabel"}</span>
            </button>
          </div>
        </div>

        {showSummaryTable && (
          <div className="overflow-x-auto scrollbar-thin rounded-xl border border-slate-100 dark:border-slate-800">
            {tableTab === "yearly" ? (
              <table className="w-full min-w-[980px] border-collapse text-left text-[13px] sm:text-sm">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 font-bold border-b border-slate-100 dark:border-slate-800">
                    <th className="p-3.5">Tahun</th>
                    <th className="p-3.5 text-right">Bottle Finish Good</th>
                    <th className="p-3.5 text-right">Cost Total (IDR)</th>
                    <th className="p-3.5 text-right">Cost / Bottle</th>
                    <th className="p-3.5 text-right">PLN Cost (IDR)</th>
                    <th className="p-3.5 text-right">Gas Cost (IDR)</th>
                    <th className="p-3.5 text-right">Water Cost (IDR)</th>
                    <th className="p-3.5 text-right">GJ/Botol</th>
                    <th className="p-3.5 text-right">% CO₂</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {dataset.yearly.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="p-8 text-center text-slate-400 dark:text-slate-500 font-semibold">
                        {loading ? "Memuat data..." : "Belum ada data tahunan di database."}
                      </td>
                    </tr>
                  ) : (
                    dataset.yearly.map((row) => {
                      const isSel = row.year === effectiveYear;
                      return (
                        <tr
                          key={row.year}
                          onClick={() => setSelectedYear(row.year)}
                          className={`cursor-pointer transition ${
                            isSel
                              ? "bg-sky-50/80 dark:bg-sky-950/30 font-semibold"
                              : "hover:bg-slate-50 dark:hover:bg-slate-800/40"
                          }`}
                        >
                          <td className="p-3.5 font-mono font-extrabold text-slate-900 dark:text-slate-100">
                            {row.year}
                          </td>
                          <td className="p-3.5 text-right font-mono tabular-nums">
                            {fmtInt(row.productionBottle)}
                          </td>
                          <td className="p-3.5 text-right font-mono tabular-nums">
                            {fmtInt(row.totalCostIdr)}
                          </td>
                          <td className="p-3.5 text-right font-mono tabular-nums text-rose-600 dark:text-rose-400">
                            {fmtDec(row.costPerBottle, 2)}
                          </td>
                          <td className="p-3.5 text-right font-mono tabular-nums text-sky-700 dark:text-sky-300">
                            {fmtInt(row.plnCostIdr)}
                          </td>
                          <td className="p-3.5 text-right font-mono tabular-nums text-amber-700 dark:text-amber-300">
                            {fmtInt(row.gasCostIdr)}
                          </td>
                          <td className="p-3.5 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-300">
                            {fmtInt(row.waterCostIdr)}
                          </td>
                          <td className="p-3.5 text-right font-mono tabular-nums">
                            {row.totalGjPerBottle.toFixed(5)}
                          </td>
                          <td className="p-3.5 text-right font-mono tabular-nums font-bold">
                            {row.co2Pct}%
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            ) : (
              <table className="w-full min-w-[820px] border-collapse text-left text-[13px] sm:text-sm">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-800/60 text-slate-600 dark:text-slate-300 font-bold border-b border-slate-100 dark:border-slate-800">
                    <th className="p-3.5">Bulan ({effectiveYear ?? "-"})</th>
                    <th className="p-3.5 text-right">Production Bottle</th>
                    <th className="p-3.5 text-right">Cost / Bottle (IDR)</th>
                    <th className="p-3.5 text-right">Cost / kWh PLN</th>
                    <th className="p-3.5 text-right">Cost / kWh PV</th>
                    <th className="p-3.5 text-right">Cost / m³</th>
                    <th className="p-3.5 text-right">Cost / MMBTu</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {activeMonthlyRows.length > 0 ? (
                    activeMonthlyRows.map((m) => (
                      <tr
                        key={m.monthIndex}
                        className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition"
                      >
                        <td className="p-3.5 font-semibold text-slate-900 dark:text-slate-100">
                          {m.monthLabel}
                        </td>
                        <td className="p-3.5 text-right font-mono tabular-nums">
                          {fmtInt(m.productionBottle)}
                        </td>
                        <td className="p-3.5 text-right font-mono tabular-nums text-rose-600 dark:text-rose-400">
                          {fmtDec(m.costPerBottle, 2)}
                        </td>
                        <td className="p-3.5 text-right font-mono tabular-nums text-sky-700 dark:text-sky-300">
                          {fmtDec(m.costPerKwhPln, 2)}
                        </td>
                        <td className="p-3.5 text-right font-mono tabular-nums text-orange-600 dark:text-orange-400">
                          {fmtDec(m.costPerKwhPv, 2)}
                        </td>
                        <td className="p-3.5 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-300">
                          {fmtDec(m.costPerM3, 2)}
                        </td>
                        <td className="p-3.5 text-right font-mono tabular-nums text-amber-700 dark:text-amber-300">
                          {fmtDec(m.costPerMmbtu, 2)}
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td
                        colSpan={7}
                        className="p-6 text-center text-slate-400 dark:text-slate-500 font-semibold"
                      >
                        {loading
                          ? "Memuat data..."
                          : effectiveYear
                            ? `Belum ada data bulanan untuk tahun ${effectiveYear}.`
                            : "Belum ada data bulanan di database."}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
