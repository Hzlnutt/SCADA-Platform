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
  type BigDataDataset,
  type BigDataMonthlyRow
} from "../../data/bigDataDashboard1";
import { useSystemStore } from "../../store/system.store";
import { useAuthStore } from "../../store/auth.store";
import { waitForPendingBigDataSaves } from "../../store/bigDataEdit.store";
import { isSeniorUnitHeadOrAdmin } from "../../utils/roles";

function fmtInt(val: number | null | undefined, zeroAsDash = false): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "-";
  const r = Math.round(val);
  if (zeroAsDash && r === 0) return "-";
  return r.toLocaleString("en-US");
}

function fmtDec(val: number | null | undefined, digits = 2): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "-";
  return val.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  });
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

export default function UtilityBigData2() {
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
        ? dataset.yearly.find((r) => r.year === effectiveYear) ??
          dataset.yearly[dataset.yearly.length - 1] ??
          null
        : null,
    [dataset.yearly, effectiveYear]
  );

  const prevYearRow = useMemo(
    () => (selectedYearIdx > 0 ? dataset.yearly[selectedYearIdx - 1] ?? null : null),
    [dataset.yearly, selectedYearIdx]
  );

  const hasDatabaseData = dataset.yearly.length > 0;

  // Build fixed 12-month array (January – December) so empty months still render cleanly
  const monthly12 = useMemo<Array<BigDataMonthlyRow | null>>(() => {
    const raw = effectiveYear !== null ? dataset.monthlyByYear[effectiveYear] ?? [] : [];
    const byIdx = new Map<number, BigDataMonthlyRow>();
    for (const r of raw) byIdx.set(r.monthIndex, r);
    return MONTH_NAMES_EN.map((_, idx) => byIdx.get(idx + 1) ?? null);
  }, [dataset.monthlyByYear, effectiveYear]);

  const hasMonthlyConsumption = useMemo(
    () =>
      monthly12.some(
        (m) =>
          m &&
          (m.totalKwh !== null && m.totalKwh !== undefined ||
            m.plnKwh !== null && m.plnKwh !== undefined ||
            m.gasMmbtu !== null && m.gasMmbtu !== undefined ||
            m.waterM3 !== null && m.waterM3 !== undefined)
      ),
    [monthly12]
  );

  // Grand Totals across all years (exact match to DASHBOARD-2 Excel Pivot Table)
  const grandTotal = useMemo(() => {
    const sum = (fn: (r: (typeof dataset.yearly)[number]) => number | null | undefined) =>
      dataset.yearly.reduce((acc, r) => acc + (fn(r) ?? 0), 0);

    const bottle = sum((r) => r.productionBottle);
    const plnKwh = sum((r) => r.plnKwh);
    const pvKwh = sum((r) => r.pvKwh);
    const gasPgn = sum((r) => r.gasMmbtuPgn);
    const gasCng = sum((r) => r.gasMmbtuCng);
    const waterM3 = sum((r) => r.waterM3);
    const plnCost = sum((r) => r.plnCostIdr);
    const pvCost = sum((r) => r.pvCostIdr);
    const gasCost = sum((r) => r.gasCostIdr);
    const waterCost = sum((r) => r.waterCostIdr);

    const totalKwh = plnKwh + pvKwh;
    const totalGas = gasPgn + gasCng;

    return {
      bottle,
      plnKwh,
      pvKwh,
      gasPgn,
      gasCng,
      waterM3,
      plnCost,
      pvCost,
      gasCost,
      waterCost,
      indexKwh: bottle > 0 ? +(totalKwh / bottle).toFixed(3) : 0,
      indexMmbtu: bottle > 0 ? +(totalGas / bottle).toFixed(5) : 0,
      indexM3: bottle > 0 ? +(waterM3 / bottle).toFixed(5) : 0
    };
  }, [dataset.yearly]);

  const monthLabels = useMemo(() => [...MONTH_NAMES_EN], []);
  const monthShortLabels = useMemo(
    () => MONTH_NAMES_EN.map((m) => m.slice(0, 3)),
    []
  );

  // ── Mid Chart 1: Electricity Monthly (PLN + PV + Total kWh) ──
  const elecMonthlySeries = useMemo<BigDataSeriesConfig[]>(() => {
    return [
      {
        id: "d2-elec-bottle",
        label: "Production Bottle",
        type: "bar",
        data: monthly12.map((m) => m?.productionBottle ?? null),
        yAxisID: "yBar",
        color: isDark ? "rgba(56, 189, 248, 0.48)" : "rgba(59, 130, 246, 0.35)",
        fillColor: isDark ? "rgba(56, 189, 248, 0.22)" : "rgba(191, 219, 254, 0.62)",
        barLabelPosition: "bottom",
        labelFontSize: 8,
        labelFormatter: (v) => `${(v / 1e6).toFixed(1)}M`,
        tooltipFormatter: (v) => `${fmtInt(v)} botol`
      },
      {
        id: "d2-elec-pln",
        label: "Electricity_PLN_kWh",
        type: "line",
        data: monthly12.map((m) => m?.plnKwh ?? null),
        yAxisID: "y",
        color: "#0284c7",
        showPointLabels: false,
        tooltipFormatter: (v) => `${fmtInt(v)} kWh`
      },
      {
        id: "d2-elec-pv",
        label: "Electricity_PV_kWh",
        type: "line",
        data: monthly12.map((m) => m?.pvKwh ?? null),
        yAxisID: "y",
        color: "#7c3aed",
        showPointLabels: false,
        tooltipFormatter: (v) => `${fmtInt(v)} kWh`
      },
      {
        id: "d2-elec-total",
        label: "Total kWh",
        type: "line",
        data: monthly12.map((m) => m?.totalKwh ?? null),
        yAxisID: "y",
        color: "#ef4444",
        labelFontSize: 8.2,
        labelOffsetY: -9,
        labelFormatter: (v) => (v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : `${Math.round(v / 1e3)}K`),
        tooltipFormatter: (v) => `${fmtInt(v)} kWh`
      }
    ];
  }, [monthly12, isDark]);

  // ── Mid Chart 2: Gas Monthly (PGN + CNG + Total MMBTu) ──
  const gasMonthlySeries = useMemo<BigDataSeriesConfig[]>(() => {
    return [
      {
        id: "d2-gas-bottle",
        label: "Production Bottle",
        type: "bar",
        data: monthly12.map((m) => m?.productionBottle ?? null),
        yAxisID: "yBar",
        color: isDark ? "rgba(56, 189, 248, 0.45)" : "rgba(59, 130, 246, 0.35)",
        fillColor: isDark ? "rgba(56, 189, 248, 0.2)" : "rgba(191, 219, 254, 0.6)",
        showPointLabels: false,
        tooltipFormatter: (v) => `${fmtInt(v)} botol`
      },
      {
        id: "d2-gas-pgn",
        label: "Gas MMBTu_PGN",
        type: "line",
        data: monthly12.map((m) => m?.gasMmbtuPgn ?? null),
        yAxisID: "y",
        color: "#16a34a",
        showPointLabels: false,
        tooltipFormatter: (v) => `${fmtDec(v, 2)} MMBTu`
      },
      {
        id: "d2-gas-cng",
        label: "Gas MMBTu_CNG",
        type: "line",
        data: monthly12.map((m) => m?.gasMmbtuCng ?? null),
        yAxisID: "y",
        color: "#0ea5e9",
        showPointLabels: false,
        tooltipFormatter: (v) => `${fmtDec(v, 2)} MMBTu`
      },
      {
        id: "d2-gas-total",
        label: "Total_MMBTu",
        type: "line",
        data: monthly12.map((m) => m?.gasMmbtu ?? null),
        yAxisID: "y",
        color: "#ef4444",
        labelFontSize: 8.2,
        labelOffsetY: -9,
        labelFormatter: (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}K` : fmtInt(v)),
        tooltipFormatter: (v) => `${fmtDec(v, 2)} MMBTu`
      }
    ];
  }, [monthly12, isDark]);

  // ── Mid Chart 3: Water Monthly (DW1..DW4 + Total m3) ──
  const waterMonthlySeries = useMemo<BigDataSeriesConfig[]>(() => {
    return [
      {
        id: "d2-w-bottle",
        label: "Production Bottle",
        type: "bar",
        data: monthly12.map((m) => m?.productionBottle ?? null),
        yAxisID: "yBar",
        color: isDark ? "rgba(56, 189, 248, 0.45)" : "rgba(59, 130, 246, 0.35)",
        fillColor: isDark ? "rgba(56, 189, 248, 0.2)" : "rgba(191, 219, 254, 0.6)",
        showPointLabels: false,
        tooltipFormatter: (v) => `${fmtInt(v)} botol`
      },
      {
        id: "d2-w-dw1",
        label: "Water m3_DW1",
        type: "line",
        data: monthly12.map((m) => m?.waterM3Dw1 ?? null),
        yAxisID: "y",
        color: "#f97316",
        showPointLabels: false,
        tooltipFormatter: (v) => `${fmtInt(v)} m³`
      },
      {
        id: "d2-w-dw2",
        label: "Water m3_DW2",
        type: "line",
        data: monthly12.map((m) => m?.waterM3Dw2 ?? null),
        yAxisID: "y",
        color: "#eab308",
        showPointLabels: false,
        tooltipFormatter: (v) => `${fmtInt(v)} m³`
      },
      {
        id: "d2-w-dw3",
        label: "Water m3_DW3",
        type: "line",
        data: monthly12.map((m) => m?.waterM3Dw3 ?? null),
        yAxisID: "y",
        color: "#10b981",
        showPointLabels: false,
        tooltipFormatter: (v) => `${fmtInt(v)} m³`
      },
      {
        id: "d2-w-dw4",
        label: "Water m3_DW4",
        type: "line",
        data: monthly12.map((m) => m?.waterM3Dw4 ?? null),
        yAxisID: "y",
        color: "#6366f1",
        showPointLabels: false,
        tooltipFormatter: (v) => `${fmtInt(v)} m³`
      },
      {
        id: "d2-w-total",
        label: "Total_m3",
        type: "line",
        data: monthly12.map((m) => m?.waterM3 ?? null),
        yAxisID: "y",
        color: "#ef4444",
        labelFontSize: 8.2,
        labelOffsetY: -9,
        labelFormatter: (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}K` : fmtInt(v)),
        tooltipFormatter: (v) => `${fmtInt(v)} m³`
      }
    ];
  }, [monthly12, isDark]);

  // ── Bottom Chart 1: Index kWh / Bottle (Jan–Dec) ──
  const indexKwhSeries = useMemo<BigDataSeriesConfig[]>(() => {
    return [
      {
        id: "d2-ikwh-bottle",
        label: "Production Bottle",
        type: "bar",
        data: monthly12.map((m) => m?.productionBottle ?? null),
        yAxisID: "yBar",
        color: isDark ? "rgba(56, 189, 248, 0.45)" : "rgba(59, 130, 246, 0.35)",
        fillColor: isDark ? "rgba(56, 189, 248, 0.22)" : "rgba(191, 219, 254, 0.65)",
        barLabelPosition: "bottom",
        labelFontSize: 8,
        labelFormatter: (v) => `${(v / 1e6).toFixed(1)}M`,
        tooltipFormatter: (v) => `${fmtInt(v)} botol`
      },
      {
        id: "d2-ikwh-line",
        label: "index_kWh",
        type: "line",
        data: monthly12.map((m) => m?.indexKwh ?? null),
        yAxisID: "y",
        color: "#0284c7",
        borderWidth: 2.4,
        labelFontSize: 8.5,
        labelOffsetY: -9,
        labelFormatter: (v) => v.toFixed(3),
        tooltipFormatter: (v) => `${v.toFixed(3)} kWh / botol`
      }
    ];
  }, [monthly12, isDark]);

  // ── Bottom Chart 2: Index MMBTu & Index m3 / Bottle (Jan–Dec) ──
  const indexGasWaterSeries = useMemo<BigDataSeriesConfig[]>(() => {
    return [
      {
        id: "d2-igw-bottle",
        label: "Production Bottle",
        type: "bar",
        data: monthly12.map((m) => m?.productionBottle ?? null),
        yAxisID: "yBar",
        color: isDark ? "rgba(56, 189, 248, 0.45)" : "rgba(59, 130, 246, 0.35)",
        fillColor: isDark ? "rgba(56, 189, 248, 0.22)" : "rgba(191, 219, 254, 0.65)",
        barLabelPosition: "bottom",
        labelFontSize: 8,
        labelFormatter: (v) => `${(v / 1e6).toFixed(1)}M`,
        tooltipFormatter: (v) => `${fmtInt(v)} botol`
      },
      {
        id: "d2-immbtu-line",
        label: "Index_MMBTu",
        type: "line",
        data: monthly12.map((m) => m?.indexMmbtu ?? null),
        yAxisID: "y",
        color: "#ca8a04",
        borderWidth: 2.3,
        labelFontSize: 7.5,
        labelOffsetY: -8,
        labelFormatter: (v) => v.toFixed(4),
        tooltipFormatter: (v) => `${v.toFixed(5)} MMBTu / botol`
      },
      {
        id: "d2-im3-line",
        label: "Index_m3",
        type: "line",
        data: monthly12.map((m) => m?.indexM3 ?? null),
        yAxisID: "y",
        color: "#059669",
        borderWidth: 2.3,
        labelFontSize: 7.5,
        labelOffsetY: -9,
        labelFormatter: (v) => v.toFixed(4),
        tooltipFormatter: (v) => `${v.toFixed(5)} m³ / botol`
      }
    ];
  }, [monthly12, isDark]);

  // Dynamic headroom for max axes
  const indexKwhMax = useMemo(() => {
    const vals = monthly12
      .map((m) => m?.indexKwh)
      .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    if (vals.length === 0) return 0.35;
    return +(Math.max(...vals) * 1.18).toFixed(2);
  }, [monthly12]);

  const indexGwMax = useMemo(() => {
    const vals = monthly12
      .flatMap((m) => [m?.indexM3, m?.indexMmbtu])
      .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    if (vals.length === 0) return 0.0045;
    return +(Math.max(...vals) * 1.18).toFixed(4);
  }, [monthly12]);

  const monthTooltipTitles = useMemo(
    () => (effectiveYear ? monthLabels.map((m) => `${m} ${effectiveYear}`) : monthLabels),
    [monthLabels, effectiveYear]
  );

  const activeZoomChart = useMemo<BigDataZoomChartPayload | null>(() => {
    if (!zoomChartId) return null;
    switch (zoomChartId) {
      case "d2-elec":
        return {
          title: `Listrik Bulanan${effectiveYear ? ` (${effectiveYear})` : ""}`,
          accentBarClass: "bg-sky-500",
          badgeText: "kWh",
          badgeClass: "bg-sky-100/85 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300",
          chartProps: {
            labels: monthLabels,
            tooltipTitleLabels: monthTooltipTitles,
            series: elecMonthlySeries,
            barScaleMultiplier: 1.2,
            leftMin: 0,
            leftAxisLabel: "Konsumsi Listrik (kWh)",
            leftAxisFormatter: (v) => (v === 0 ? "0" : `${(v / 1e6).toFixed(1)}M`)
          }
        };
      case "d2-gas":
        return {
          title: `Gas Bulanan${effectiveYear ? ` (${effectiveYear})` : ""}`,
          accentBarClass: "bg-amber-500",
          badgeText: "MMBTu",
          badgeClass: "bg-amber-100/85 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300",
          chartProps: {
            labels: monthLabels,
            tooltipTitleLabels: monthTooltipTitles,
            series: gasMonthlySeries,
            barScaleMultiplier: 1.25,
            leftMin: 0,
            leftAxisLabel: "Konsumsi Gas (MMBTu)",
            leftAxisFormatter: (v) => fmtInt(v)
          }
        };
      case "d2-water":
        return {
          title: `Air Bulanan${effectiveYear ? ` (${effectiveYear})` : ""}`,
          accentBarClass: "bg-emerald-500",
          badgeText: "m³",
          badgeClass: "bg-emerald-100/85 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
          chartProps: {
            labels: monthLabels,
            tooltipTitleLabels: monthTooltipTitles,
            series: waterMonthlySeries,
            barScaleMultiplier: 1.22,
            leftMin: 0,
            leftAxisLabel: "Konsumsi Air (m³)",
            leftAxisFormatter: (v) => fmtInt(v)
          }
        };
      case "d2-index-kwh":
        return {
          title: `Index kWh / Botol${effectiveYear ? ` (${effectiveYear})` : ""}`,
          accentBarClass: "bg-sky-500",
          badgeText: "kWh/btl",
          badgeClass: "bg-sky-100/85 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300",
          chartProps: {
            labels: monthLabels,
            tooltipTitleLabels: monthTooltipTitles,
            series: indexKwhSeries,
            barScaleMultiplier: 1.25,
            leftMin: 0,
            leftMax: indexKwhMax,
            leftAxisLabel: "Index Listrik (kWh / Botol)",
            leftAxisFormatter: (v) => v.toFixed(3)
          }
        };
      case "d2-index-gw":
        return {
          title: `Index MMBTu & m³ / Botol${effectiveYear ? ` (${effectiveYear})` : ""}`,
          accentBarClass: "bg-teal-500",
          badgeText: "MMBTu & m³ / btl",
          badgeClass: "bg-teal-100/85 dark:bg-teal-500/15 text-teal-700 dark:text-teal-300",
          chartProps: {
            labels: monthLabels,
            tooltipTitleLabels: monthTooltipTitles,
            series: indexGasWaterSeries,
            barScaleMultiplier: 1.3,
            leftMin: 0,
            leftMax: indexGwMax,
            leftAxisLabel: "Index Gas (MMBTu) & Air (m³) / Botol",
            leftAxisFormatter: (v) => v.toFixed(4)
          }
        };
      default:
        return null;
    }
  }, [
    zoomChartId,
    effectiveYear,
    monthLabels,
    monthTooltipTitles,
    elecMonthlySeries,
    gasMonthlySeries,
    waterMonthlySeries,
    indexKwhSeries,
    indexKwhMax,
    indexGasWaterSeries,
    indexGwMax
  ]);

  const emptyMonthlyPrompt = () => (
    <div className="flex-1 min-h-[270px] rounded-xl border border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/35 flex flex-col items-center justify-center gap-2 p-5 text-slate-400 dark:text-slate-500">
      <svg className="w-7 h-7 opacity-45" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
        <path strokeLinecap="round" strokeLinejoin="round" d="M3 19.5h18M6.75 16.5v-5.25M12 16.5V7.5M17.25 16.5v-3" />
      </svg>
      <p className="text-xs sm:text-[13px] font-semibold">
        {loading ? "Memuat..." : "Belum ada data"}
      </p>
    </div>
  );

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

      {/* Single-Row Control Bar: Segmented Tabs + Unified Year Stepper */}
      <section className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 px-3.5 py-2.5 shadow-[0_2px_16px_rgba(15,23,42,0.04)] flex flex-wrap items-center justify-between gap-3">
        <BigDataSubNav active="dashboard-2" canEditBigData={canEditBigData} />

        <div className="inline-flex items-center gap-2">
          <label
            htmlFor="bigdata2-year-select"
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
              id="bigdata2-year-select"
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

      {/* ROW 1: 3 Modern Hero KPI Cards + Full Pivot Table — Responsive strip on <2xl, side-by-side on 2xl+ */}
      <div className="grid grid-cols-1 2xl:grid-cols-12 gap-4 items-stretch">
        {/* 3 Hero KPI Cards — 1 col mobile, 3 cols tablet/laptop, stacked 3-left on 2xl+ */}
        <div className="2xl:col-span-3 grid grid-cols-1 sm:grid-cols-3 2xl:grid-cols-1 gap-3.5 min-w-0">
          <div className="min-w-0 overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-[0_4px_20px_rgba(15,23,42,0.04)] hover:shadow-[0_8px_28px_rgba(15,23,42,0.08)] transition-all flex">
            <div className="w-1.5 shrink-0 bg-gradient-to-b from-sky-500 to-blue-600" />
            <div className="flex-1 min-w-0 p-4 sm:p-5 flex flex-col justify-center gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-sky-100/85 dark:bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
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
                <div className="mt-1 tabular-nums text-[22px] sm:text-[23px] 2xl:text-[24px] leading-tight font-extrabold tracking-tight text-[#002b5c] dark:text-white break-words">
                  {fmtInt(activeYearRow?.productionBottle)}
                </div>
              </div>
            </div>
          </div>

          <div className="min-w-0 overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-[0_4px_20px_rgba(15,23,42,0.04)] hover:shadow-[0_8px_28px_rgba(15,23,42,0.08)] transition-all flex">
            <div className="w-1.5 shrink-0 bg-gradient-to-b from-amber-400 to-orange-500" />
            <div className="flex-1 min-w-0 p-4 sm:p-5 flex flex-col justify-center gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-amber-100/85 dark:bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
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
                <div className="mt-1 tabular-nums text-[22px] sm:text-[23px] 2xl:text-[24px] leading-tight font-extrabold tracking-tight text-[#002b5c] dark:text-white break-words">
                  {fmtInt(activeYearRow?.totalCostIdr)}
                </div>
              </div>
            </div>
          </div>

          <div className="min-w-0 overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-[0_4px_20px_rgba(15,23,42,0.04)] hover:shadow-[0_8px_28px_rgba(15,23,42,0.08)] transition-all flex">
            <div className="w-1.5 shrink-0 bg-gradient-to-b from-rose-500 to-pink-500" />
            <div className="flex-1 min-w-0 p-4 sm:p-5 flex flex-col justify-center gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-rose-100/85 dark:bg-rose-500/15 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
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
                <div className="mt-1 tabular-nums text-[22px] sm:text-[23px] 2xl:text-[24px] leading-tight font-extrabold tracking-tight text-rose-600 dark:text-rose-400 break-words">
                  {fmtDec(activeYearRow?.costPerBottle, 2)}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Full 11-Column Yearly Pivot Table */}
        <section className="2xl:col-span-9 min-w-0 overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-[0_4px_20px_rgba(15,23,42,0.04)] flex flex-col">
          <div className="h-1 w-full bg-gradient-to-r from-sky-500 via-blue-600 to-indigo-500" />
          <div className="p-4 sm:p-5 flex-1 flex flex-col">
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2.5">
                <span className="w-1 h-5 rounded-full bg-sky-600" />
                <h3 className="text-[15px] sm:text-base font-extrabold tracking-tight text-[#002b5c] dark:text-slate-100">
                  Ringkasan Konsumsi &amp; Biaya Tahunan{yearRangeLabel ? ` (${yearRangeLabel})` : ""}
                </h3>
              </div>
            </div>
            <div className="overflow-x-auto scrollbar-thin rounded-xl border border-slate-200/80 dark:border-slate-800 flex-1">
              <table className="w-full min-w-[1100px] border-collapse text-right text-sm sm:text-[15px]">
                <thead>
                  <tr className="bg-slate-50/95 dark:bg-slate-800/90 text-xs uppercase tracking-wider text-slate-600 dark:text-slate-200 font-extrabold border-b border-slate-200/80 dark:border-slate-700">
                    <th className="sticky left-0 z-10 px-3 py-3 text-center bg-slate-50 dark:bg-slate-800">Year</th>
                    <th className="px-3 py-3">Bottle</th>
                    <th className="px-3 py-3"><span className="inline-block w-1.5 h-1.5 rounded-full bg-sky-500 mr-1.5 align-middle" />PLN kWh</th>
                    <th className="px-3 py-3"><span className="inline-block w-1.5 h-1.5 rounded-full bg-violet-500 mr-1.5 align-middle" />PV kWh</th>
                    <th className="px-3 py-3"><span className="inline-block w-1.5 h-1.5 rounded-full bg-amber-500 mr-1.5 align-middle" />Gas PGN</th>
                    <th className="px-3 py-3"><span className="inline-block w-1.5 h-1.5 rounded-full bg-orange-400 mr-1.5 align-middle" />Gas CNG</th>
                    <th className="px-3 py-3"><span className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-500 mr-1.5 align-middle" />Water m³</th>
                    <th className="px-3 py-3">PLN Cost</th>
                    <th className="px-3 py-3">PV Cost</th>
                    <th className="px-3 py-3">Gas Cost</th>
                    <th className="px-3 py-3">Water Cost</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                  {dataset.yearly.length === 0 ? (
                    <tr>
                      <td colSpan={11} className="px-4 py-16 text-center font-sans text-xs sm:text-sm font-semibold text-slate-400">
                        {loading ? "Memuat..." : "Belum ada data"}
                      </td>
                    </tr>
                  ) : (
                    dataset.yearly.map((r) => {
                      const isSel = r.year === effectiveYear;
                      const isRecent = r.year >= 2024;
                      return (
                        <tr
                          key={r.year}
                          onClick={() => setSelectedYear(r.year)}
                          className={`cursor-pointer transition ${
                            isSel
                              ? "bg-sky-50/90 dark:bg-sky-950/40 font-extrabold shadow-[inset_3px_0_0_#0284c7]"
                              : "hover:bg-slate-50/80 dark:hover:bg-slate-800/40"
                          } ${isRecent ? "text-sky-700 dark:text-sky-300" : "text-slate-800 dark:text-slate-200"}`}
                        >
                          <td
                            className="sticky left-0 z-10 px-3 py-2.5 text-center font-extrabold"
                            style={{
                              backgroundColor: isSel
                                ? isDark ? "#0c2d48" : "#f0f9ff"
                                : isDark ? "#0f172a" : "#ffffff"
                            }}
                          >
                            {r.year}
                          </td>
                          <td className="px-3 py-2.5">{fmtInt(r.productionBottle)}</td>
                          <td className="px-3 py-2.5">{fmtInt(r.plnKwh)}</td>
                          <td className="px-3 py-2.5">{r.pvKwh ? fmtInt(r.pvKwh) : "-"}</td>
                          <td className="px-3 py-2.5">{fmtInt(r.gasMmbtuPgn)}</td>
                          <td className="px-3 py-2.5">{fmtInt(r.gasMmbtuCng, true)}</td>
                          <td className="px-3 py-2.5">{fmtInt(r.waterM3)}</td>
                          <td className="px-3 py-2.5">{fmtInt(r.plnCostIdr)}</td>
                          <td className="px-3 py-2.5">{r.pvCostIdr ? fmtInt(r.pvCostIdr) : "-"}</td>
                          <td className="px-3 py-2.5">{fmtInt(r.gasCostIdr)}</td>
                          <td className="px-3 py-2.5">{fmtInt(r.waterCostIdr)}</td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
                <tfoot>
                  <tr className="bg-sky-50/90 dark:bg-slate-800/95 text-[#002b5c] dark:text-white font-mono tabular-nums font-extrabold border-t-2 border-sky-200 dark:border-sky-800">
                    <td
                      className="sticky left-0 z-10 px-3 py-3 text-center font-sans text-xs uppercase tracking-wider"
                      style={{ backgroundColor: isDark ? "#1e293b" : "#f0f9ff" }}
                    >
                      Total
                    </td>
                    <td className="px-3 py-3">{hasDatabaseData ? fmtInt(grandTotal.bottle) : "-"}</td>
                    <td className="px-3 py-3">{hasDatabaseData ? fmtInt(grandTotal.plnKwh) : "-"}</td>
                    <td className="px-3 py-3">{hasDatabaseData ? fmtInt(grandTotal.pvKwh, true) : "-"}</td>
                    <td className="px-3 py-3">{hasDatabaseData ? fmtInt(grandTotal.gasPgn) : "-"}</td>
                    <td className="px-3 py-3">{hasDatabaseData ? fmtInt(grandTotal.gasCng, true) : "-"}</td>
                    <td className="px-3 py-3">{hasDatabaseData ? fmtInt(grandTotal.waterM3) : "-"}</td>
                    <td className="px-3 py-3">{hasDatabaseData ? fmtInt(grandTotal.plnCost) : "-"}</td>
                    <td className="px-3 py-3">{hasDatabaseData ? fmtInt(grandTotal.pvCost, true) : "-"}</td>
                    <td className="px-3 py-3">{hasDatabaseData ? fmtInt(grandTotal.gasCost) : "-"}</td>
                    <td className="px-3 py-3">{hasDatabaseData ? fmtInt(grandTotal.waterCost) : "-"}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        </section>
      </div>

      {/* ROW 2: 3 Fixed Monthly Consumption Charts (Electricity | Gas | Water) — Responsive 1 / 2 / 3 cols */}
      <div className="grid grid-cols-1 lg:grid-cols-2 2xl:grid-cols-3 gap-4 items-stretch">
        {/* Electricity Monthly */}
        <section className="min-w-0 overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-[0_4px_20px_rgba(15,23,42,0.04)] hover:shadow-[0_8px_28px_rgba(15,23,42,0.07)] transition-shadow flex flex-col">
          <div className="h-1 w-full bg-gradient-to-r from-sky-500 to-blue-600" />
          <div className="p-4 sm:p-5 flex-1 flex flex-col">
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-8 h-8 rounded-lg bg-sky-100/85 dark:bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
                  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 13.5l10.5-11.25L12 10.5h8.25L9.75 21.75 12 13.5H3.75z" />
                  </svg>
                </span>
                <h3 className="text-[15px] sm:text-base font-extrabold tracking-tight text-[#002b5c] dark:text-sky-300 truncate">
                  Listrik Bulanan{effectiveYear ? ` (${effectiveYear})` : ""}
                </h3>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="px-2.5 py-0.5 rounded-full bg-sky-100/85 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 text-xs font-bold">
                  kWh
                </span>
                {hasMonthlyConsumption && (
                  <ChartExpandButton
                    onClick={() => setZoomChartId("d2-elec")}
                    label="Perbesar grafik Listrik Bulanan"
                  />
                )}
              </div>
            </div>
            {hasMonthlyConsumption ? (
              <BigDataComboChart
                labels={monthShortLabels}
                tooltipTitleLabels={monthTooltipTitles}
                series={elecMonthlySeries}
                heightClassName="h-72 sm:h-80"
                disableHorizontalScroll
                compact
                showDataLabels={showDataLabels}
                barScaleMultiplier={1.2}
                leftMin={0}
                leftAxisFormatter={(v) => (v === 0 ? "0" : `${(v / 1e6).toFixed(1)}M`)}
              />
            ) : (
              emptyMonthlyPrompt()
            )}
          </div>
        </section>

        {/* Gas Monthly */}
        <section className="min-w-0 overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-[0_4px_20px_rgba(15,23,42,0.04)] hover:shadow-[0_8px_28px_rgba(15,23,42,0.07)] transition-shadow flex flex-col">
          <div className="h-1 w-full bg-gradient-to-r from-amber-400 to-orange-500" />
          <div className="p-4 sm:p-5 flex-1 flex flex-col">
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-8 h-8 rounded-lg bg-amber-100/85 dark:bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M15.362 5.214A8.252 8.252 0 0112 21 8.25 8.25 0 016.038 7.048 8.287 8.287 0 009 9.6a8.983 8.983 0 013.361-6.867 8.21 8.21 0 003 2.48z" />
                  </svg>
                </span>
                <h3 className="text-[15px] sm:text-base font-extrabold tracking-tight text-[#002b5c] dark:text-amber-300 truncate">
                  Gas Bulanan{effectiveYear ? ` (${effectiveYear})` : ""}
                </h3>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="px-2.5 py-0.5 rounded-full bg-amber-100/85 dark:bg-amber-500/15 text-amber-800 dark:text-amber-300 text-xs font-bold">
                  MMBTu
                </span>
                {hasMonthlyConsumption && (
                  <ChartExpandButton
                    onClick={() => setZoomChartId("d2-gas")}
                    label="Perbesar grafik Gas Bulanan"
                  />
                )}
              </div>
            </div>
            {hasMonthlyConsumption ? (
              <BigDataComboChart
                labels={monthShortLabels}
                tooltipTitleLabels={monthTooltipTitles}
                series={gasMonthlySeries}
                heightClassName="h-72 sm:h-80"
                disableHorizontalScroll
                compact
                showDataLabels={showDataLabels}
                barScaleMultiplier={1.25}
                leftMin={0}
                leftAxisFormatter={(v) => fmtInt(v)}
              />
            ) : (
              emptyMonthlyPrompt()
            )}
          </div>
        </section>

        {/* Water Monthly — spans full width in 2-col laptop view so no empty orphan cell */}
        <section className="min-w-0 lg:col-span-2 2xl:col-span-1 overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-[0_4px_20px_rgba(15,23,42,0.04)] hover:shadow-[0_8px_28px_rgba(15,23,42,0.07)] transition-shadow flex flex-col">
          <div className="h-1 w-full bg-gradient-to-r from-emerald-500 to-teal-500" />
          <div className="p-4 sm:p-5 flex-1 flex flex-col">
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-8 h-8 rounded-lg bg-emerald-100/85 dark:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 2.69l5.66 5.66a8 8 0 11-11.31 0z" />
                  </svg>
                </span>
                <h3 className="text-[15px] sm:text-base font-extrabold tracking-tight text-[#002b5c] dark:text-emerald-300 truncate">
                  Air Bulanan{effectiveYear ? ` (${effectiveYear})` : ""}
                </h3>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="px-2.5 py-0.5 rounded-full bg-emerald-100/85 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-xs font-bold">
                  m³
                </span>
                {hasMonthlyConsumption && (
                  <ChartExpandButton
                    onClick={() => setZoomChartId("d2-water")}
                    label="Perbesar grafik Air Bulanan"
                  />
                )}
              </div>
            </div>
            {hasMonthlyConsumption ? (
              <BigDataComboChart
                labels={monthShortLabels}
                tooltipTitleLabels={monthTooltipTitles}
                series={waterMonthlySeries}
                heightClassName="h-72 sm:h-80"
                disableHorizontalScroll
                compact
                showDataLabels={showDataLabels}
                barScaleMultiplier={1.22}
                leftMin={0}
                leftAxisFormatter={(v) => fmtInt(v)}
              />
            ) : (
              emptyMonthlyPrompt()
            )}
          </div>
        </section>
      </div>

      {/* ROW 3: Index Table + Index kWh Chart + Index MMBTu & m3 Chart — Responsive 1 / 2 / 3 cols */}
      <div className="grid grid-cols-1 lg:grid-cols-2 2xl:grid-cols-12 gap-4 items-stretch">
        {/* Bottom-Left: Index kWh, MMBTu & m3 Water per Bottle Table */}
        <section className="min-w-0 lg:col-span-2 2xl:col-span-4 overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-[0_4px_20px_rgba(15,23,42,0.04)] flex flex-col">
          <div className="h-1 w-full bg-gradient-to-r from-indigo-500 to-sky-500" />
          <div className="p-4 sm:p-5 flex-1 flex flex-col">
            <div className="flex items-center gap-2.5 mb-3">
              <span className="w-1 h-5 rounded-full bg-indigo-500" />
              <h3 className="text-[15px] sm:text-base font-extrabold tracking-tight text-[#002b5c] dark:text-slate-100">
                Index per Bottle
              </h3>
            </div>
            <div className="overflow-x-auto scrollbar-thin rounded-xl border border-slate-200/80 dark:border-slate-800 flex-1">
              <table className="w-full min-w-[440px] border-collapse text-right text-sm sm:text-[15px]">
                <thead>
                  <tr className="bg-slate-50/95 dark:bg-slate-800/90 text-xs uppercase tracking-wider text-slate-600 dark:text-slate-200 font-extrabold border-b border-slate-200/80 dark:border-slate-700">
                    <th className="px-2.5 py-2.5 text-center">Year</th>
                    <th className="px-2.5 py-2.5">Bottle</th>
                    <th className="px-2.5 py-2.5">kWh</th>
                    <th className="px-2.5 py-2.5">MMBTu</th>
                    <th className="px-2.5 py-2.5">m³</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                  {dataset.yearly.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-3 py-16 text-center font-sans text-xs sm:text-sm font-semibold text-slate-400">
                        {loading ? "Memuat..." : "Belum ada data"}
                      </td>
                    </tr>
                  ) : (
                    dataset.yearly.map((r) => {
                      const isSel = r.year === effectiveYear;
                      const isRecent = r.year >= 2024;
                      return (
                        <tr
                          key={r.year}
                          onClick={() => setSelectedYear(r.year)}
                          className={`cursor-pointer transition ${
                            isSel
                              ? "bg-sky-50/90 dark:bg-sky-950/40 font-extrabold shadow-[inset_3px_0_0_#0284c7]"
                              : "hover:bg-slate-50/80 dark:hover:bg-slate-800/40"
                          } ${isRecent ? "text-sky-700 dark:text-sky-300" : "text-slate-800 dark:text-slate-200"}`}
                        >
                          <td className="px-2.5 py-2 text-center font-extrabold">{r.year}</td>
                          <td className="px-2.5 py-2">{fmtInt(r.productionBottle)}</td>
                          <td className="px-2.5 py-2">{r.indexKwh.toFixed(3)}</td>
                          <td className="px-2.5 py-2">{r.indexMmbtu.toFixed(5)}</td>
                          <td className="px-2.5 py-2">{r.indexM3.toFixed(5)}</td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
                <tfoot>
                  <tr className="bg-sky-50/90 dark:bg-slate-800/95 text-[#002b5c] dark:text-white font-mono tabular-nums font-extrabold border-t-2 border-sky-200 dark:border-sky-800">
                    <td className="px-2.5 py-2.5 text-center font-sans text-xs uppercase tracking-wider">Total</td>
                    <td className="px-2.5 py-2.5">{hasDatabaseData ? fmtInt(grandTotal.bottle) : "-"}</td>
                    <td className="px-2.5 py-2.5">{hasDatabaseData ? grandTotal.indexKwh.toFixed(3) : "-"}</td>
                    <td className="px-2.5 py-2.5">{hasDatabaseData ? grandTotal.indexMmbtu.toFixed(5) : "-"}</td>
                    <td className="px-2.5 py-2.5">{hasDatabaseData ? grandTotal.indexM3.toFixed(5) : "-"}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        </section>

        {/* Bottom-Middle: Production Bottle vs index_kWh (Monthly) — fixed width, zero slider */}
        <section className="min-w-0 2xl:col-span-4 overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-[0_4px_20px_rgba(15,23,42,0.04)] hover:shadow-[0_8px_28px_rgba(15,23,42,0.07)] transition-shadow flex flex-col">
          <div className="h-1 w-full bg-gradient-to-r from-sky-400 to-cyan-500" />
          <div className="p-4 sm:p-5 flex-1 flex flex-col">
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-1 h-5 rounded-full bg-sky-500 shrink-0" />
                <h3 className="text-[15px] sm:text-base font-extrabold tracking-tight text-[#002b5c] dark:text-slate-100 truncate">
                  Index kWh / Botol{effectiveYear ? ` (${effectiveYear})` : ""}
                </h3>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="px-2.5 py-0.5 rounded-full bg-sky-100/85 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 text-xs font-bold">
                  kWh/btl
                </span>
                {hasMonthlyConsumption && (
                  <ChartExpandButton
                    onClick={() => setZoomChartId("d2-index-kwh")}
                    label="Perbesar grafik Index kWh / Botol"
                  />
                )}
              </div>
            </div>
            {hasMonthlyConsumption ? (
              <BigDataComboChart
                labels={monthShortLabels}
                tooltipTitleLabels={monthTooltipTitles}
                series={indexKwhSeries}
                fillHeight
                disableHorizontalScroll
                compact
                showDataLabels={showDataLabels}
                barScaleMultiplier={1.25}
                leftMin={0}
                leftMax={indexKwhMax}
                leftAxisFormatter={(v) => v.toFixed(3)}
              />
            ) : (
              emptyMonthlyPrompt()
            )}
          </div>
        </section>

        {/* Bottom-Right: Production Bottle vs Index_MMBTu & Index_m3 (Monthly) — fixed width, zero slider */}
        <section className="min-w-0 2xl:col-span-4 overflow-hidden rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-[0_4px_20px_rgba(15,23,42,0.04)] hover:shadow-[0_8px_28px_rgba(15,23,42,0.07)] transition-shadow flex flex-col">
          <div className="h-1 w-full bg-gradient-to-r from-teal-400 to-emerald-500" />
          <div className="p-4 sm:p-5 flex-1 flex flex-col">
            <div className="flex items-center justify-between gap-2 mb-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-1 h-5 rounded-full bg-teal-500 shrink-0" />
                <h3 className="text-[15px] sm:text-base font-extrabold tracking-tight text-[#002b5c] dark:text-slate-100 truncate">
                  Index MMBTu &amp; m³ / Botol{effectiveYear ? ` (${effectiveYear})` : ""}
                </h3>
              </div>
              {hasMonthlyConsumption && (
                <ChartExpandButton
                  onClick={() => setZoomChartId("d2-index-gw")}
                  label="Perbesar grafik Index MMBTu & m³ / Botol"
                />
              )}
            </div>
            {hasMonthlyConsumption ? (
              <BigDataComboChart
                labels={monthShortLabels}
                tooltipTitleLabels={monthTooltipTitles}
                series={indexGasWaterSeries}
                fillHeight
                disableHorizontalScroll
                compact
                showDataLabels={showDataLabels}
                barScaleMultiplier={1.3}
                leftMin={0}
                leftMax={indexGwMax}
                leftAxisFormatter={(v) => v.toFixed(4)}
              />
            ) : (
              emptyMonthlyPrompt()
            )}
          </div>
        </section>
      </div>

      <BigDataChartZoomModal
        chart={activeZoomChart}
        showDataLabels={showDataLabels}
        onToggleDataLabels={() => setShowDataLabels((prev) => !prev)}
        onClose={() => setZoomChartId(null)}
      />
    </div>
  );
}
