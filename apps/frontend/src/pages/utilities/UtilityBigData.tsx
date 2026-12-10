import { useEffect, useMemo, useState } from "react";
import { PageHeader } from "../../components/ui/PageHeader";
import {
  BigDataComboChart,
  type BigDataSeriesConfig
} from "../../components/big-data/BigDataComboChart";
import {
  BigDataChartZoomModal,
  ChartExpandButton,
  type BigDataZoomChartPayload
} from "../../components/big-data/BigDataChartZoomModal";
import { BigDataSubNav } from "../../components/big-data/BigDataSubNav";
import {
  downloadStyledBigDataExcelApi,
  EMPTY_BIG_DATA_DATASET,
  fetchBigDataDashboardApi,
  MONTH_NAMES_EN,
  type BigDataDataset
} from "../../data/bigDataDashboard1";
import { useAuthStore } from "../../store/auth.store";
import { waitForPendingBigDataSaves } from "../../store/bigDataEdit.store";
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
  unit,
  value,
  toneClass
}: {
  label: string;
  unit?: string;
  value: string;
  toneClass?: string;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-2.5 border-b border-slate-100 dark:border-slate-800/80 last:border-b-0">
      <div className="min-w-0 flex items-baseline gap-1.5">
        <span className="text-sm sm:text-[15px] font-semibold text-slate-700 dark:text-slate-200 truncate">
          {label}
        </span>
        {unit && (
          <span className="text-xs font-semibold text-slate-400 dark:text-slate-500">
            {unit}
          </span>
        )}
      </div>
      <div
        className={`tabular-nums text-[15px] sm:text-[17px] font-extrabold text-right whitespace-nowrap tracking-tight shrink-0 ${
          toneClass ?? "text-slate-900 dark:text-slate-100"
        }`}
      >
        {value}
      </div>
    </div>
  );
}

function DeltaPill({
  current,
  previous,
  prevYear,
  lowerIsBetter = false
}: {
  current?: number | null;
  previous?: number | null;
  prevYear?: number | null;
  lowerIsBetter?: boolean;
}) {
  if (
    current === null ||
    current === undefined ||
    previous === null ||
    previous === undefined ||
    !Number.isFinite(current) ||
    !Number.isFinite(previous) ||
    previous === 0
  ) {
    return null;
  }
  const pct = ((current - previous) / Math.abs(previous)) * 100;
  if (!Number.isFinite(pct) || Math.abs(pct) < 0.05) return null;
  const isUp = pct > 0;
  const isGood = lowerIsBetter ? !isUp : isUp;
  return (
    <span
      title={prevYear ? `Dibandingkan dengan tahun ${prevYear}` : undefined}
      className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full tabular-nums text-xs font-bold whitespace-nowrap ${
        isGood
          ? "bg-emerald-100/85 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
          : "bg-rose-100/85 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300"
      }`}
    >
      <span>{isUp ? "▲" : "▼"} {Math.abs(pct).toFixed(1)}%</span>
      {prevYear ? <span className="opacity-75 font-semibold">vs {prevYear}</span> : null}
    </span>
  );
}

/**
 * Largest-remainder rounding to 1 decimal place so the 4 utility cost shares
 * ALWAYS add up strictly to 100.0% (never 99.9% or 100.1%).
 */
function allocateCostSharePct(parts: [number, number, number, number]): [number, number, number, number] {
  const safe = parts.map((v) => (Number.isFinite(v) && v > 0 ? v : 0));
  const total = safe.reduce((a, b) => a + b, 0);
  if (total <= 0) return [0, 0, 0, 0];
  const exactTenths = safe.map((v) => (v / total) * 1000);
  const floors = exactTenths.map((x) => Math.floor(x));
  let remainder = 1000 - floors.reduce((a, b) => a + b, 0);
  const order = exactTenths
    .map((x, idx) => ({ idx, frac: x - floors[idx], val: safe[idx] }))
    .filter((o) => o.val > 0)
    .sort((a, b) => b.frac - a.frac);
  for (let i = 0; i < order.length && remainder > 0; i++) {
    floors[order[i].idx] += 1;
    remainder -= 1;
  }
  return [floors[0] / 10, floors[1] / 10, floors[2] / 10, floors[3] / 10];
}

function EmptyChartBox({ heightClass, loading }: { heightClass: string; loading: boolean }) {
  return (
    <div
      className={`${heightClass} rounded-xl border border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/35 flex flex-col items-center justify-center gap-2 text-slate-400 dark:text-slate-500`}
    >
      <svg className="w-7 h-7 opacity-45" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
        <path strokeLinecap="round" strokeLinejoin="round" d="M3 19.5h18M6.75 16.5v-5.25M12 16.5V7.5M17.25 16.5v-3" />
      </svg>
      <span className="text-xs sm:text-[13px] font-semibold">
        {loading ? "Memuat..." : "Belum ada data"}
      </span>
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
  const [zoomChartId, setZoomChartId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);
    waitForPendingBigDataSaves()
      .then(() => fetchBigDataDashboardApi())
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

  const prevYearRow = useMemo(
    () => (selectedYearIdx > 0 ? dataset.yearly[selectedYearIdx - 1] ?? null : null),
    [dataset.yearly, selectedYearIdx]
  );

  const baseCo2Year = useMemo(() => {
    const row =
      dataset.yearly.find((r) => r.year === 2017 && r.tonCo2 > 0) ??
      dataset.yearly.find((r) => r.tonCo2 > 0);
    return row?.year ?? null;
  }, [dataset.yearly]);

  const costShare = useMemo(() => {
    const [pln, gas, water, pv] = allocateCostSharePct([
      activeYearRow?.plnCostIdr ?? 0,
      activeYearRow?.gasCostIdr ?? 0,
      activeYearRow?.waterCostIdr ?? 0,
      activeYearRow?.pvCostIdr ?? 0
    ]);
    return { pln, gas, water, pv };
  }, [activeYearRow]);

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
  const monthlyFullLabels = useMemo(
    () =>
      activeMonthlyRows.length > 0
        ? activeMonthlyRows.map((m) => m.monthLabel)
        : [...MONTH_NAMES_EN],
    [activeMonthlyRows]
  );

  const monthlyShortLabels = useMemo(
    () => monthlyFullLabels.map((m) => m.slice(0, 3)),
    [monthlyFullLabels]
  );

  const monthlyTooltipTitles = useMemo(
    () => (effectiveYear ? monthlyFullLabels.map((m) => `${m} ${effectiveYear}`) : monthlyFullLabels),
    [monthlyFullLabels, effectiveYear]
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

  const activeZoomChart = useMemo<BigDataZoomChartPayload | null>(() => {
    if (!zoomChartId) return null;
    switch (zoomChartId) {
      case "yearly-prod-cost":
        return {
          title: `Production vs Cost / Bottle${yearRangeLabel ? ` (${yearRangeLabel})` : ""}`,
          accentBarClass: "bg-rose-500",
          badgeText: "IDR/btl",
          badgeClass: "bg-rose-100/80 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300",
          chartProps: {
            labels: yearLabels,
            series: yearlyProdVsCostSeries,
            barScaleMultiplier: 1.45,
            leftMin: 0,
            leftMax: yearlyCostPerBottleMax,
            leftAxisLabel: "Cost / Bottle (IDR)",
            leftAxisFormatter: (v) => `${Math.round(v)}`
          }
        };
      case "yearly-gj":
        return {
          title: `Intensitas Energi${yearRangeLabel ? ` (${yearRangeLabel})` : ""}`,
          accentBarClass: "bg-amber-500",
          badgeText: "GJ/btl",
          badgeClass: "bg-amber-100/85 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300",
          chartProps: {
            labels: yearLabels,
            series: yearlyGjSeries,
            barScaleMultiplier: 1.55,
            leftMin: 0,
            leftMax: yearlyGjMax,
            leftAxisLabel: "Giga Joule / Bottle",
            leftAxisFormatter: (v) => v.toFixed(4)
          }
        };
      case "yearly-co2":
        return {
          title: `Rasio Emisi CO₂${yearRangeLabel ? ` (${yearRangeLabel})` : ""}`,
          accentBarClass: "bg-blue-600",
          badgeText: "Target 50%",
          badgeClass: "bg-emerald-100/85 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
          chartProps: {
            labels: yearLabels,
            series: yearlyCo2Series,
            barScaleMultiplier: 1.5,
            leftMin: 0,
            leftMax: yearlyCo2PctMax,
            leftAxisLabel: "% ton CO₂ (vs Baseline)",
            leftAxisFormatter: (v) => `${Math.round(v)}%`
          }
        };
      case "yearly-unit-cost":
        return {
          title: `Biaya per Satuan Energi (Tahunan${yearRangeLabel ? ` · ${yearRangeLabel}` : ""})`,
          accentBarClass: "bg-emerald-500",
          badgeText: "IDR",
          badgeClass: "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300",
          chartProps: {
            labels: yearLabels,
            series: yearlyUnitCostSeries,
            leftMin: 0,
            leftMax: yearlyUnitLeftMax,
            rightMin: yearlyUnitRightBounds.min,
            rightMax: yearlyUnitRightBounds.max,
            leftAxisLabel: "PLN / PV / m³ (IDR)",
            rightAxisLabel: "Gas / MMBTu (IDR)",
            leftAxisFormatter: (v) => fmtInt(v),
            rightAxisFormatter: (v) => fmtCompactInt(v)
          }
        };
      case "yearly-utility-cost":
        return {
          title: `Total Biaya Utilitas vs Produksi${yearRangeLabel ? ` (${yearRangeLabel})` : ""}`,
          accentBarClass: "bg-violet-500",
          badgeText: "IDR",
          badgeClass: "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300",
          chartProps: {
            labels: yearLabels,
            series: yearlyUtilityCostSeries,
            barScaleMultiplier: 1.7,
            leftMin: 0,
            leftMax: yearlyUtilityLeftMax,
            rightMin: 0,
            rightMax: yearlyUtilityRightMax,
            leftAxisLabel: "PLN / Gas / PV (IDR)",
            rightAxisLabel: "Water Cost (IDR)",
            rightAxisColor: isDark ? "#34d399" : "#059669",
            leftAxisFormatter: (v) => (v === 0 ? "0" : `${(v / 1e9).toFixed(0)}B`),
            rightAxisFormatter: (v) => fmtCompactInt(v)
          }
        };
      case "monthly-prod-cost":
        return {
          title: `Produksi vs Cost / Botol Bulanan${effectiveYear ? ` (${effectiveYear})` : ""}`,
          accentBarClass: "bg-lime-500",
          badgeText: "IDR/btl",
          badgeClass: "bg-lime-100/85 dark:bg-lime-500/15 text-lime-800 dark:text-lime-300",
          chartProps: {
            labels: monthlyFullLabels,
            tooltipTitleLabels: monthlyTooltipTitles,
            series: monthlyProdVsCostSeries,
            barScaleMultiplier: 1.25,
            leftMin: monthlyCostBounds.min,
            leftMax: monthlyCostBounds.max,
            leftAxisLabel: "Cost / Bottle (IDR)",
            leftAxisFormatter: (v) => fmtDec(v, 0)
          }
        };
      case "monthly-unit-cost":
        return {
          title: `Biaya per Satuan Energi Bulanan${effectiveYear ? ` (${effectiveYear})` : ""}`,
          accentBarClass: "bg-sky-500",
          badgeText: "Jan–Des",
          badgeClass: "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300",
          chartProps: {
            labels: monthlyFullLabels,
            tooltipTitleLabels: monthlyTooltipTitles,
            series: monthlyUnitCostSeries,
            leftMin: 0,
            leftMax: monthlyLeftMax,
            rightMin: monthlyMmbtuBounds.min,
            rightMax: monthlyMmbtuBounds.max,
            leftAxisLabel: "PLN / PV / m³ (IDR)",
            rightAxisLabel: "Gas / MMBTu (IDR)",
            leftAxisFormatter: (v) => fmtInt(v),
            rightAxisFormatter: (v) => fmtInt(v)
          }
        };
      default:
        return null;
    }
  }, [
    zoomChartId,
    yearRangeLabel,
    yearLabels,
    effectiveYear,
    isDark,
    yearlyProdVsCostSeries,
    yearlyCostPerBottleMax,
    yearlyGjSeries,
    yearlyGjMax,
    yearlyCo2Series,
    yearlyCo2PctMax,
    yearlyUnitCostSeries,
    yearlyUnitLeftMax,
    yearlyUnitRightBounds,
    yearlyUtilityCostSeries,
    yearlyUtilityLeftMax,
    yearlyUtilityRightMax,
    monthlyFullLabels,
    monthlyTooltipTitles,
    monthlyProdVsCostSeries,
    monthlyCostBounds,
    monthlyUnitCostSeries,
    monthlyLeftMax,
    monthlyMmbtuBounds
  ]);

  return (
    <div className="space-y-5">
      {/* Header + Read-Only Action Controls */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageHeader title="Big Data Konsumsi Utilitas" />

        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          <button
            type="button"
            onClick={() => setShowDataLabels((prev) => !prev)}
            className={`inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl border text-[13px] font-bold transition cursor-pointer ${
              showDataLabels
                ? "border-sky-500/35 bg-sky-100/85 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300"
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

      {/* Compact Single-Row Control Bar: Segmented Tabs + Unified Year Stepper */}
      <section className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 px-3.5 py-2.5 shadow-[0_2px_16px_rgba(15,23,42,0.04)] flex flex-wrap items-center justify-between gap-3">
        <BigDataSubNav active="dashboard-1" canEditBigData={canEditBigData} />

        <div className="inline-flex items-center gap-2">
          <label
            htmlFor="bigdata-year-select"
            className="text-xs sm:text-[13px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400"
          >
            Tahun
          </label>
          <div className="inline-flex items-center rounded-xl border border-slate-200/90 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 overflow-hidden shadow-sm">
            <button
              type="button"
              aria-label="Tahun sebelumnya"
              disabled={!hasDatabaseData || selectedYearIdx <= 0}
              onClick={() => {
                if (selectedYearIdx > 0) setSelectedYear(years[selectedYearIdx - 1]);
              }}
              className="px-2.5 py-2 hover:bg-sky-50 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-200 disabled:opacity-35 disabled:cursor-not-allowed transition cursor-pointer"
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
              className="border-x border-slate-200/90 dark:border-slate-700 bg-white dark:bg-slate-900 px-4 py-2 tabular-nums text-[15px] font-extrabold text-[#002b5c] dark:text-white focus:outline-none disabled:opacity-50 cursor-pointer"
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
              className="px-2.5 py-1.5 hover:bg-sky-50 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-200 disabled:opacity-35 disabled:cursor-not-allowed transition cursor-pointer"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
              </svg>
            </button>
          </div>
        </div>
      </section>

      {/* Full-Width Responsive Hero KPI Strip (4 Cards) — Prevents number/badge clipping across all devices */}
      <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        {/* Bottle Finish Good */}
        <div className="min-w-0 overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-[0_4px_20px_rgba(15,23,42,0.04)] hover:shadow-[0_8px_28px_rgba(15,23,42,0.08)] transition-all flex flex-col">
          <div className="h-1 w-full bg-gradient-to-r from-sky-500 to-blue-600" />
          <div className="p-4 sm:p-5 flex-1 flex flex-col gap-3 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="w-9 h-9 rounded-xl bg-sky-100/85 dark:bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
                <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M21 7.5l-9-5.25L3 7.5m18 0l-9 5.25m9-5.25v9l-9 5.25M3 7.5l9 5.25M3 7.5v9l9 5.25m0-9v9" />
                </svg>
              </span>
              <DeltaPill
                current={activeYearRow?.productionBottle}
                previous={prevYearRow?.productionBottle}
                prevYear={prevYearRow?.year}
              />
            </div>
            <div className="min-w-0">
              <div className="text-xs sm:text-[13px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Bottle Finish Good{effectiveYear ? ` · ${effectiveYear}` : ""}
              </div>
              <div className="mt-1 tabular-nums text-[22px] sm:text-[24px] xl:text-[21px] 2xl:text-[26px] leading-tight font-extrabold tracking-tight text-[#002b5c] dark:text-white break-words">
                {fmtInt(activeYearRow?.productionBottle)}
              </div>
            </div>
          </div>
        </div>

        {/* Cost Total */}
        <div className="min-w-0 overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-[0_4px_20px_rgba(15,23,42,0.04)] hover:shadow-[0_8px_28px_rgba(15,23,42,0.08)] transition-all flex flex-col">
          <div className="h-1 w-full bg-gradient-to-r from-amber-400 to-orange-500" />
          <div className="p-4 sm:p-5 flex-1 flex flex-col gap-3 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="w-9 h-9 rounded-xl bg-amber-100/85 dark:bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 18.75a60.07 60.07 0 0115.797 2.101c.727.198 1.453-.342 1.453-1.096V18.75M3.75 4.5v.75A.75.75 0 013 6h-.75m0 0v-.375c0-.621.504-1.125 1.125-1.125H20.25M2.25 6v9m18-10.5v.75c0 .414.336.75.75.75h.75m-1.5-1.5h.375c.621 0 1.125.504 1.125 1.125v9.75c0 .621-.504 1.125-1.125 1.125h-.375m1.5-1.5H21a.75.75 0 00-.75.75v.75m0 0H3.75m0 0h-.375a1.125 1.125 0 01-1.125-1.125V15m1.5 1.5v-.75A.75.75 0 003 15h-.75M15 10.5a3 3 0 11-6 0 3 3 0 016 0z" />
                </svg>
              </span>
              <DeltaPill
                current={activeYearRow?.totalCostIdr}
                previous={prevYearRow?.totalCostIdr}
                prevYear={prevYearRow?.year}
                lowerIsBetter
              />
            </div>
            <div className="min-w-0">
              <div className="text-xs sm:text-[13px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Cost Total · IDR
              </div>
              <div className="mt-1 tabular-nums text-[22px] sm:text-[24px] xl:text-[21px] 2xl:text-[26px] leading-tight font-extrabold tracking-tight text-[#002b5c] dark:text-white break-words">
                {fmtInt(activeYearRow?.totalCostIdr)}
              </div>
            </div>
          </div>
        </div>

        {/* Cost per Bottle */}
        <div className="min-w-0 overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-[0_4px_20px_rgba(15,23,42,0.04)] hover:shadow-[0_8px_28px_rgba(15,23,42,0.08)] transition-all flex flex-col">
          <div className="h-1 w-full bg-gradient-to-r from-rose-500 to-pink-500" />
          <div className="p-4 sm:p-5 flex-1 flex flex-col gap-3 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="w-9 h-9 rounded-xl bg-rose-100/85 dark:bg-rose-500/15 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9.568 3H5.25A2.25 2.25 0 003 5.25v4.318c0 .597.237 1.17.659 1.591l9.581 9.581c.699.699 1.78.872 2.607.33a18.095 18.095 0 005.223-5.223c.542-.827.369-1.908-.33-2.607L11.16 3.66A2.25 2.25 0 009.568 3z" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 6h.008v.008H6V6z" />
                </svg>
              </span>
              <DeltaPill
                current={activeYearRow?.costPerBottle}
                previous={prevYearRow?.costPerBottle}
                prevYear={prevYearRow?.year}
                lowerIsBetter
              />
            </div>
            <div className="min-w-0">
              <div className="text-xs sm:text-[13px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Cost / Bottle · IDR
              </div>
              <div className="mt-1 tabular-nums text-[22px] sm:text-[24px] xl:text-[21px] 2xl:text-[26px] leading-tight font-extrabold tracking-tight text-rose-600 dark:text-rose-400 break-words">
                {fmtDec(activeYearRow?.costPerBottle, 2)}
              </div>
            </div>
          </div>
        </div>

        {/* ton CO2 */}
        <div className="min-w-0 overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-[0_4px_20px_rgba(15,23,42,0.04)] hover:shadow-[0_8px_28px_rgba(15,23,42,0.08)] transition-all flex flex-col">
          <div className="h-1 w-full bg-gradient-to-r from-emerald-500 to-teal-500" />
          <div className="p-4 sm:p-5 flex-1 flex flex-col gap-3 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="w-9 h-9 rounded-xl bg-emerald-100/85 dark:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 21a9.004 9.004 0 008.716-6.747M12 21a9.004 9.004 0 01-8.716-6.747M12 21c2.485 0 4.5-4.03 4.5-9S14.485 3 12 3m0 18c-2.485 0-4.5-4.03-4.5-9S9.515 3 12 3" />
                </svg>
              </span>
              <span
                title={baseCo2Year ? `Rasio terhadap baseline ${baseCo2Year} (100%)` : undefined}
                className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-100/85 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 tabular-nums text-xs font-bold whitespace-nowrap"
              >
                <span>{activeYearRow ? `${activeYearRow.co2Pct}%` : "-"}</span>
                {activeYearRow && baseCo2Year ? (
                  <span className="opacity-75 font-semibold">vs {baseCo2Year}</span>
                ) : null}
              </span>
            </div>
            <div className="min-w-0">
              <div className="text-xs sm:text-[13px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                ton CO₂{effectiveYear ? ` · ${effectiveYear}` : ""}
              </div>
              <div className="mt-1 tabular-nums text-[22px] sm:text-[24px] xl:text-[21px] 2xl:text-[26px] leading-tight font-extrabold tracking-tight text-[#002b5c] dark:text-white break-words">
                {fmtInt(activeYearRow?.tonCo2)}
              </div>
              <div className="relative mt-2 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-teal-400 transition-all duration-500"
                  style={{ width: `${Math.min(100, Math.max(0, activeYearRow?.co2Pct ?? 0))}%` }}
                />
                <span
                  title="Target 50%"
                  className="absolute top-0 bottom-0 left-1/2 w-0.5 bg-rose-500/85"
                />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Main Dashboard 1 Grid — Responsive across mobile, tablet, laptop, desktop & ultra-wide */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
        {/* LEFT COLUMN (Multi-Year Trends: 5 Stacked Charts) */}
        <div className="xl:col-span-6 2xl:col-span-5 flex flex-col gap-4 min-w-0">
          {/* Chart L1: Production Bottle vs Cost_per_Bottle */}
          <section className="min-w-0 overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-[0_4px_20px_rgba(15,23,42,0.04)] hover:shadow-[0_8px_28px_rgba(15,23,42,0.07)] transition-shadow">
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-1 h-5 rounded-full bg-rose-500 shrink-0" />
                <h3 className="text-[15px] sm:text-base font-extrabold tracking-tight text-[#002b5c] dark:text-slate-100 truncate">
                  Production vs Cost / Bottle{yearRangeLabel ? ` (${yearRangeLabel})` : ""}
                </h3>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="px-2.5 py-0.5 rounded-full bg-rose-100/80 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300 text-xs font-bold">
                  IDR/btl
                </span>
                {hasDatabaseData && (
                  <ChartExpandButton
                    onClick={() => setZoomChartId("yearly-prod-cost")}
                    label="Perbesar grafik Production vs Cost / Bottle"
                  />
                )}
              </div>
            </div>
            {hasDatabaseData ? (
              <BigDataComboChart
                labels={yearLabels}
                series={yearlyProdVsCostSeries}
                heightClassName="h-60 sm:h-64"
                disableHorizontalScroll
                compact
                showDataLabels={showDataLabels}
                barScaleMultiplier={1.45}
                leftMin={0}
                leftMax={yearlyCostPerBottleMax}
                leftAxisFormatter={(v) => `${Math.round(v)}`}
              />
            ) : (
              <EmptyChartBox heightClass="h-60 sm:h-64" loading={loading} />
            )}
          </section>

          {/* Chart L2: Production Bottle vs Giga Joule / Bottle */}
          <section className="min-w-0 overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-[0_4px_20px_rgba(15,23,42,0.04)] hover:shadow-[0_8px_28px_rgba(15,23,42,0.07)] transition-shadow">
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-1 h-5 rounded-full bg-amber-500 shrink-0" />
                <h3 className="text-[15px] sm:text-base font-extrabold tracking-tight text-[#002b5c] dark:text-slate-100 truncate">
                  Intensitas Energi
                </h3>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="px-2.5 py-0.5 rounded-full bg-amber-100/85 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 text-xs font-bold">
                  GJ/btl
                </span>
                {hasDatabaseData && (
                  <ChartExpandButton
                    onClick={() => setZoomChartId("yearly-gj")}
                    label="Perbesar grafik Intensitas Energi"
                  />
                )}
              </div>
            </div>
            {hasDatabaseData ? (
              <BigDataComboChart
                labels={yearLabels}
                series={yearlyGjSeries}
                heightClassName="h-64 sm:h-72"
                disableHorizontalScroll
                compact
                showDataLabels={showDataLabels}
                barScaleMultiplier={1.55}
                leftMin={0}
                leftMax={yearlyGjMax}
                leftAxisFormatter={(v) => v.toFixed(4)}
              />
            ) : (
              <EmptyChartBox heightClass="h-64" loading={loading} />
            )}
          </section>

          {/* Chart L3: Production Bottle vs % ton_CO2 & Target CO2 */}
          <section className="min-w-0 overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-[0_4px_20px_rgba(15,23,42,0.04)] hover:shadow-[0_8px_28px_rgba(15,23,42,0.07)] transition-shadow">
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-1 h-5 rounded-full bg-blue-600 shrink-0" />
                <h3 className="text-[15px] sm:text-base font-extrabold tracking-tight text-[#002b5c] dark:text-slate-100 truncate">
                  Rasio Emisi CO₂
                </h3>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="px-2.5 py-0.5 rounded-full bg-emerald-100/85 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-xs font-bold">
                  Target 50%
                </span>
                {hasDatabaseData && (
                  <ChartExpandButton
                    onClick={() => setZoomChartId("yearly-co2")}
                    label="Perbesar grafik Rasio Emisi CO₂"
                  />
                )}
              </div>
            </div>
            {hasDatabaseData ? (
              <BigDataComboChart
                labels={yearLabels}
                series={yearlyCo2Series}
                heightClassName="h-60 sm:h-64"
                disableHorizontalScroll
                compact
                showDataLabels={showDataLabels}
                barScaleMultiplier={1.5}
                leftMin={0}
                leftMax={yearlyCo2PctMax}
                leftAxisFormatter={(v) => `${Math.round(v)}%`}
              />
            ) : (
              <EmptyChartBox heightClass="h-60 sm:h-64" loading={loading} />
            )}
          </section>

          {/* Chart L4: Unit Costs Comparison (Yearly) */}
          <section className="min-w-0 overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-[0_4px_20px_rgba(15,23,42,0.04)] hover:shadow-[0_8px_28px_rgba(15,23,42,0.07)] transition-shadow">
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-1 h-5 rounded-full bg-emerald-500 shrink-0" />
                <h3 className="text-[15px] sm:text-base font-extrabold tracking-tight text-[#002b5c] dark:text-slate-100 truncate">
                  Biaya per Satuan Energi (Tahunan)
                </h3>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-xs font-bold">
                  IDR
                </span>
                {hasDatabaseData && (
                  <ChartExpandButton
                    onClick={() => setZoomChartId("yearly-unit-cost")}
                    label="Perbesar grafik Biaya per Satuan Energi (Tahunan)"
                  />
                )}
              </div>
            </div>
            {hasDatabaseData ? (
              <BigDataComboChart
                labels={yearLabels}
                series={yearlyUnitCostSeries}
                heightClassName="h-64"
                disableHorizontalScroll
                compact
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
              <EmptyChartBox heightClass="h-64" loading={loading} />
            )}
          </section>

          {/* Chart L5: Production Bottle vs Utility Costs Total IDR (Yearly) */}
          <section className="min-w-0 overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-[0_4px_20px_rgba(15,23,42,0.04)] hover:shadow-[0_8px_28px_rgba(15,23,42,0.07)] transition-shadow">
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-1 h-5 rounded-full bg-violet-500 shrink-0" />
                <h3 className="text-[15px] sm:text-base font-extrabold tracking-tight text-[#002b5c] dark:text-slate-100 truncate">
                  Total Biaya Utilitas vs Produksi{yearRangeLabel ? ` (${yearRangeLabel})` : ""}
                </h3>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-xs font-bold">
                  IDR
                </span>
                {hasDatabaseData && (
                  <ChartExpandButton
                    onClick={() => setZoomChartId("yearly-utility-cost")}
                    label="Perbesar grafik Total Biaya Utilitas vs Produksi"
                  />
                )}
              </div>
            </div>
            {hasDatabaseData ? (
              <BigDataComboChart
                labels={yearLabels}
                series={yearlyUtilityCostSeries}
                heightClassName="h-64"
                disableHorizontalScroll
                compact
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
              <EmptyChartBox heightClass="h-64" loading={loading} />
            )}
          </section>
        </div>

        {/* RIGHT COLUMN (Selected Year Detail: Monthly Chart 1 + Utility Matrix + Flex-Fill Monthly Chart 2) */}
        <div className="xl:col-span-6 2xl:col-span-7 flex flex-col gap-4 min-w-0">
          {/* Monthly Chart 1: Production Bottle vs Cost per Bottle (Jan–Dec) */}
          <section className="min-w-0 overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-[0_4px_20px_rgba(15,23,42,0.04)] hover:shadow-[0_8px_28px_rgba(15,23,42,0.07)] transition-shadow">
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-1 h-5 rounded-full bg-lime-500 shrink-0" />
                <h3 className="text-[15px] sm:text-base font-extrabold tracking-tight text-[#002b5c] dark:text-slate-100 truncate">
                  Produksi vs Cost / Botol Bulanan{effectiveYear ? ` (${effectiveYear})` : ""}
                </h3>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="px-2.5 py-0.5 rounded-full bg-lime-100/85 dark:bg-lime-500/15 text-lime-800 dark:text-lime-300 text-xs font-bold">
                  IDR/btl
                </span>
                {hasMonthlyCostData && (
                  <ChartExpandButton
                    onClick={() => setZoomChartId("monthly-prod-cost")}
                    label="Perbesar grafik Produksi vs Cost / Botol Bulanan"
                  />
                )}
              </div>
            </div>

            {hasMonthlyCostData ? (
              <BigDataComboChart
                labels={monthlyShortLabels}
                tooltipTitleLabels={monthlyTooltipTitles}
                series={monthlyProdVsCostSeries}
                heightClassName="h-72 sm:h-80 2xl:h-96"
                disableHorizontalScroll
                compact
                showDataLabels={showDataLabels}
                barScaleMultiplier={1.25}
                leftMin={monthlyCostBounds.min}
                leftMax={monthlyCostBounds.max}
                leftAxisLabel="Cost / Bottle (IDR)"
                leftAxisFormatter={(v) => fmtDec(v, 0)}
              />
            ) : (
              <EmptyChartBox heightClass="h-72 sm:h-80 2xl:h-96" loading={loading} />
            )}
          </section>

          {/* 4 Utility Breakdown Cards — Responsive 1/2 cols so large IDR numbers never clip */}
          <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2 gap-4">
            {/* Electricity PLN */}
            <div className="min-w-0 overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-[0_4px_20px_rgba(15,23,42,0.04)] hover:shadow-[0_8px_28px_rgba(15,23,42,0.08)] transition-all flex flex-col">
              <div className="h-1 w-full bg-gradient-to-r from-sky-500 to-blue-600" />
              <div className="p-4 sm:p-5 flex-1 flex flex-col min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-1 border-b border-slate-100 dark:border-slate-800">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-9 h-9 rounded-xl bg-sky-100/85 dark:bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
                      <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 13.5l10.5-11.25L12 10.5h8.25L9.75 21.75 12 13.5H3.75z" />
                      </svg>
                    </span>
                    <span className="text-[15px] sm:text-base font-extrabold tracking-tight text-[#002b5c] dark:text-sky-300 truncate">
                      Listrik PLN
                    </span>
                  </div>
                  <span
                    title="Porsi dari total biaya utilitas"
                    className="px-2.5 py-0.5 rounded-full bg-sky-100/85 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 tabular-nums text-xs sm:text-[13px] font-extrabold shrink-0"
                  >
                    {activeYearRow ? `${costShare.pln.toFixed(1)}% biaya` : "kWh"}
                  </span>
                </div>
                <MetricLine label="Consumption" unit="kWh" value={fmtInt(activeYearRow?.plnKwh)} toneClass="text-sky-700 dark:text-sky-300" />
                <MetricLine label="Total Cost" unit="IDR" value={fmtInt(activeYearRow?.plnCostIdr)} />
                <MetricLine label="Cost / Bottle" unit="IDR" value={fmtDec(activeYearRow?.plnCostPerBottle, 2)} />
                <MetricLine label="Cost / kWh" unit="IDR" value={fmtDec(activeYearRow?.costPerKwhPln, 2)} />
                <div className="mt-3 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div className="h-full rounded-full bg-sky-500 transition-all duration-500" style={{ width: `${costShare.pln}%` }} />
                </div>
              </div>
            </div>

            {/* Natural Gas */}
            <div className="min-w-0 overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-[0_4px_20px_rgba(15,23,42,0.04)] hover:shadow-[0_8px_28px_rgba(15,23,42,0.08)] transition-all flex flex-col">
              <div className="h-1 w-full bg-gradient-to-r from-amber-400 to-orange-500" />
              <div className="p-4 sm:p-5 flex-1 flex flex-col min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-1 border-b border-slate-100 dark:border-slate-800">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-9 h-9 rounded-xl bg-amber-100/85 dark:bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                      <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M15.362 5.214A8.252 8.252 0 0112 21 8.25 8.25 0 016.038 7.048 8.287 8.287 0 009 9.6a8.983 8.983 0 013.361-6.867 8.21 8.21 0 003 2.48z" />
                      </svg>
                    </span>
                    <span className="text-[15px] sm:text-base font-extrabold tracking-tight text-[#002b5c] dark:text-amber-300 truncate">
                      Natural Gas
                    </span>
                  </div>
                  <span
                    title="Porsi dari total biaya utilitas"
                    className="px-2.5 py-0.5 rounded-full bg-amber-100/85 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 tabular-nums text-xs sm:text-[13px] font-extrabold shrink-0"
                  >
                    {activeYearRow ? `${costShare.gas.toFixed(1)}% biaya` : "MMBTu"}
                  </span>
                </div>
                <MetricLine label="Consumption" unit="MMBTu" value={fmtInt(activeYearRow?.gasMmbtu)} toneClass="text-amber-700 dark:text-amber-300" />
                <MetricLine label="Total Cost" unit="IDR" value={fmtInt(activeYearRow?.gasCostIdr)} />
                <MetricLine label="Cost / Bottle" unit="IDR" value={fmtDec(activeYearRow?.gasCostPerBottle, 2)} />
                <MetricLine label="Cost / MMBTu" unit="IDR" value={fmtDec(activeYearRow?.costPerMmbtu, 2)} />
                <div className="mt-3 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div className="h-full rounded-full bg-amber-500 transition-all duration-500" style={{ width: `${costShare.gas}%` }} />
                </div>
              </div>
            </div>

            {/* Water */}
            <div className="min-w-0 overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-[0_4px_20px_rgba(15,23,42,0.04)] hover:shadow-[0_8px_28px_rgba(15,23,42,0.08)] transition-all flex flex-col">
              <div className="h-1 w-full bg-gradient-to-r from-emerald-500 to-teal-500" />
              <div className="p-4 sm:p-5 flex-1 flex flex-col min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-1 border-b border-slate-100 dark:border-slate-800">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-9 h-9 rounded-xl bg-emerald-100/85 dark:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                      <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M12 2.69l5.66 5.66a8 8 0 11-11.31 0z" />
                      </svg>
                    </span>
                    <span className="text-[15px] sm:text-base font-extrabold tracking-tight text-[#002b5c] dark:text-emerald-300 truncate">
                      Air (Water)
                    </span>
                  </div>
                  <span
                    title="Porsi dari total biaya utilitas"
                    className="px-2.5 py-0.5 rounded-full bg-emerald-100/85 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 tabular-nums text-xs sm:text-[13px] font-extrabold shrink-0"
                  >
                    {activeYearRow ? `${costShare.water.toFixed(1)}% biaya` : "m³"}
                  </span>
                </div>
                <MetricLine label="Consumption" unit="m³" value={fmtInt(activeYearRow?.waterM3)} toneClass="text-emerald-700 dark:text-emerald-300" />
                <MetricLine label="Total Cost" unit="IDR" value={fmtInt(activeYearRow?.waterCostIdr)} />
                <MetricLine label="Cost / Bottle" unit="IDR" value={fmtDec(activeYearRow?.waterCostPerBottle, 2)} />
                <MetricLine label="Cost / m³" unit="IDR" value={fmtDec(activeYearRow?.costPerM3, 2)} />
                <div className="mt-3 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div className="h-full rounded-full bg-emerald-500 transition-all duration-500" style={{ width: `${costShare.water}%` }} />
                </div>
              </div>
            </div>

            {/* Solar Panel (PV) */}
            <div className="min-w-0 overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-[0_4px_20px_rgba(15,23,42,0.04)] hover:shadow-[0_8px_28px_rgba(15,23,42,0.08)] transition-all flex flex-col">
              <div className="h-1 w-full bg-gradient-to-r from-violet-500 to-indigo-500" />
              <div className="p-4 sm:p-5 flex-1 flex flex-col min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-1 border-b border-slate-100 dark:border-slate-800">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-9 h-9 rounded-xl bg-violet-100/85 dark:bg-violet-500/15 text-violet-600 dark:text-violet-400 flex items-center justify-center shrink-0">
                      <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M12 3v2.25m6.364.386l-1.591 1.591M21 12h-2.25m-.386 6.364l-1.591-1.591M12 18.75V21m-4.773-4.227l-1.591 1.591M5.25 12H3m4.227-4.773L5.636 5.636M15.75 12a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0z" />
                      </svg>
                    </span>
                    <span className="text-[15px] sm:text-base font-extrabold tracking-tight text-[#002b5c] dark:text-violet-300 truncate">
                      Solar Panel (PV)
                    </span>
                  </div>
                  <span
                    title="Porsi dari total biaya utilitas"
                    className="px-2.5 py-0.5 rounded-full bg-violet-100/85 dark:bg-violet-500/15 text-violet-700 dark:text-violet-300 tabular-nums text-xs sm:text-[13px] font-extrabold shrink-0"
                  >
                    {activeYearRow ? `${costShare.pv.toFixed(1)}% biaya` : "PV"}
                  </span>
                </div>
                <MetricLine label="Consumption" unit="kWh" value={fmtInt(activeYearRow?.pvKwh)} toneClass="text-violet-700 dark:text-violet-300" />
                <MetricLine label="Total Cost" unit="IDR" value={fmtInt(activeYearRow?.pvCostIdr)} />
                <MetricLine label="Cost / kWh" unit="IDR" value={fmtDec(activeYearRow?.costPerKwhPv, 2)} />
                <MetricLine label="Est. Saving" unit="IDR" value={fmtInt(activeYearRow?.estimatedSavingCostIdr)} toneClass="text-emerald-600 dark:text-emerald-400" />
                <div className="mt-3 h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div className="h-full rounded-full bg-violet-500 transition-all duration-500" style={{ width: `${costShare.pv}%` }} />
                </div>
              </div>
            </div>
          </section>

          {/* Monthly Chart 2: Unit Energy Costs Monthly (Jan–Dec) — Flex-fills remaining column height flush */}
          <section className="min-w-0 overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-[0_4px_20px_rgba(15,23,42,0.04)] hover:shadow-[0_8px_28px_rgba(15,23,42,0.07)] transition-shadow flex-1 flex flex-col">
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-1 h-5 rounded-full bg-sky-500 shrink-0" />
                <h3 className="text-[15px] sm:text-base font-extrabold tracking-tight text-[#002b5c] dark:text-slate-100 truncate">
                  Biaya per Satuan Energi Bulanan{effectiveYear ? ` (${effectiveYear})` : ""}
                </h3>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-xs font-bold">
                  Jan–Des
                </span>
                {hasMonthlyCostData && (
                  <ChartExpandButton
                    onClick={() => setZoomChartId("monthly-unit-cost")}
                    label="Perbesar grafik Biaya per Satuan Energi Bulanan"
                  />
                )}
              </div>
            </div>

            {hasMonthlyCostData ? (
              <BigDataComboChart
                labels={monthlyShortLabels}
                tooltipTitleLabels={monthlyTooltipTitles}
                series={monthlyUnitCostSeries}
                fillHeight
                disableHorizontalScroll
                compact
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
              <EmptyChartBox heightClass="flex-1 min-h-[340px]" loading={loading} />
            )}
          </section>
        </div>
      </div>

      {/* Bottom Data Summary Table (Collapsible, Responsive overflow-x-auto per GEMINI.md) */}
      <section className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-[0_4px_20px_rgba(15,23,42,0.04)] space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="w-1 h-5 rounded-full bg-sky-600" />
            <h3 className="text-[15px] sm:text-base font-extrabold tracking-tight text-[#002b5c] dark:text-slate-100">
              Ringkasan Data
            </h3>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {showSummaryTable && (
              <div className="flex items-center gap-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 p-1">
                <button
                  type="button"
                  onClick={() => setTableTab("yearly")}
                  className={`px-3.5 py-1.5 rounded-lg text-[13px] font-bold transition cursor-pointer ${
                    tableTab === "yearly"
                      ? "bg-white dark:bg-slate-900 text-sky-700 dark:text-sky-300 shadow-sm"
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
                      ? "bg-white dark:bg-slate-900 text-sky-700 dark:text-sky-300 shadow-sm"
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
              <span>{showSummaryTable ? "Sembunyikan" : "Tampilkan"}</span>
            </button>
          </div>
        </div>

        {showSummaryTable && (
          <div className="overflow-x-auto scrollbar-thin rounded-xl border border-slate-200/80 dark:border-slate-800">
            {tableTab === "yearly" ? (
              <table className="w-full min-w-[980px] border-collapse text-left text-sm sm:text-[15px]">
                <thead>
                  <tr className="bg-slate-50/95 dark:bg-slate-800/80 text-xs sm:text-[13px] uppercase tracking-wider text-slate-600 dark:text-slate-300 font-extrabold border-b border-slate-200/80 dark:border-slate-700">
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
                        {loading ? "Memuat..." : "Belum ada data"}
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
                              ? "bg-sky-50/90 dark:bg-sky-950/35 font-bold shadow-[inset_3px_0_0_#0284c7]"
                              : "hover:bg-slate-50/80 dark:hover:bg-slate-800/40"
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
              <table className="w-full min-w-[820px] border-collapse text-left text-sm sm:text-[15px]">
                <thead>
                  <tr className="bg-slate-50/95 dark:bg-slate-800/80 text-xs sm:text-[13px] uppercase tracking-wider text-slate-600 dark:text-slate-300 font-extrabold border-b border-slate-200/80 dark:border-slate-700">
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
                        {loading ? "Memuat..." : "Belum ada data"}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </div>
        )}
      </section>

      <BigDataChartZoomModal
        chart={activeZoomChart}
        showDataLabels={showDataLabels}
        onToggleDataLabels={() => setShowDataLabels((prev) => !prev)}
        onClose={() => setZoomChartId(null)}
      />
    </div>
  );
}
