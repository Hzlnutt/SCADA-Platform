import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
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
  type BigDataDataset,
  type BigDataMonthlyRow
} from "../../data/bigDataDashboard1";
import { useSystemStore } from "../../store/system.store";
import { useAuthStore } from "../../store/auth.store";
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

  const emptyMonthlyPrompt = (label: string) => (
    <div className="flex-1 min-h-[270px] rounded-xl border border-dashed border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950/50 flex flex-col items-center justify-center p-5 text-center gap-3">
      <p className="text-sm font-semibold text-slate-500 dark:text-slate-400 max-w-xs">
        Rincian bulanan {label}
        {effectiveYear ? (
          <>
            {" "}tahun <span className="font-mono font-extrabold">{effectiveYear}</span>
          </>
        ) : null}{" "}
        belum diisi di database.
      </p>
      {canEditBigData && (
        <Link
          to="/big-data/input-data"
          className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-xs font-bold transition"
        >
          Buka Halaman Input Data
        </Link>
      )}
    </div>
  );

  return (
    <div className="space-y-5">
      {/* Header + Read-Only Action Controls */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageHeader
          title="Big Data Konsumsi Utilitas"
          description={`Dashboard 2 — Ringkasan Konsumsi, Biaya, Sumber Utilitas & Indeks per Botol${yearRangeLabel ? ` (${yearRangeLabel})` : ""}`}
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

      {/* Single-Row Control Bar: Uniform Tabs + Year Dropdown */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <BigDataSubNav active="dashboard-2" canEditBigData={canEditBigData} />

        <div className="flex flex-wrap items-center gap-2.5">
          <label
            htmlFor="bigdata2-year-select"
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
              id="bigdata2-year-select"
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

      {loading ? (
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-12 text-center shadow-sm">
          <p className="text-sm font-semibold text-slate-500 dark:text-slate-400">
            Memuat data Big Data dari database...
          </p>
        </section>
      ) : !hasDatabaseData ? (
        <section className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-12 text-center shadow-sm space-y-3">
          <h3 className="text-base sm:text-lg font-extrabold text-slate-800 dark:text-slate-100">
            Belum Ada Data di Database
          </h3>
          <p className="text-sm text-slate-500 dark:text-slate-400 max-w-lg mx-auto">
            Dashboard 2 menampilkan data langsung dari database. Tambahkan data melalui input manual atau import file Excel Big Data di halaman <strong>Input Data</strong>.
          </p>
          {canEditBigData && (
            <div className="pt-2">
              <Link
                to="/big-data/input-data"
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-sm font-bold shadow-sm transition"
              >
                Buka Halaman Input Data
              </Link>
            </div>
          )}
        </section>
      ) : (
        <>

      {/* ROW 1: 3 Stacked KPI Cards (Left) + Full 2017–2026 Pivot Table (Right) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* 3 Stacked Big KPI Cards — flex-1 each so total height matches table flush */}
        <div className="xl:col-span-3 flex flex-col gap-3">
          <div className="flex-1 rounded-2xl border-2 border-sky-200 dark:border-sky-900/60 bg-gradient-to-br from-white to-sky-50/70 dark:from-slate-900 dark:to-sky-950/30 p-5 shadow-sm flex flex-col items-center justify-center text-center">
            <span className="text-xs sm:text-sm font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Bottle Finish Good ({effectiveYear ?? "-"})
            </span>
            <span className="mt-2 font-mono tabular-nums text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white">
              {fmtInt(activeYearRow?.productionBottle)}
            </span>
            <span className="mt-1 text-xs font-semibold text-sky-600 dark:text-sky-400">
              Botol Jadi
            </span>
          </div>

          <div className="flex-1 rounded-2xl border-2 border-amber-200 dark:border-amber-900/60 bg-gradient-to-br from-white to-amber-50/70 dark:from-slate-900 dark:to-amber-950/30 p-5 shadow-sm flex flex-col items-center justify-center text-center">
            <span className="text-xs sm:text-sm font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Cost - Total ({effectiveYear ?? "-"})
            </span>
            <span className="mt-2 font-mono tabular-nums text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white whitespace-nowrap">
              {fmtInt(activeYearRow?.totalCostIdr)}
            </span>
            <span className="mt-1 text-xs font-semibold text-amber-600 dark:text-amber-400">
              Total Biaya Utilitas (IDR)
            </span>
          </div>

          <div className="flex-1 rounded-2xl border-2 border-slate-200 dark:border-slate-700 bg-gradient-to-br from-white to-slate-50 dark:from-slate-900 dark:to-slate-800/60 p-5 shadow-sm flex flex-col items-center justify-center text-center">
            <span className="text-xs sm:text-sm font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Cost per Bottle ({effectiveYear ?? "-"})
            </span>
            <span className="mt-2 font-mono tabular-nums text-2xl sm:text-3xl font-extrabold text-rose-600 dark:text-rose-400">
              {fmtDec(activeYearRow?.costPerBottle, 2)}
            </span>
            <span className="mt-1 text-xs font-semibold text-slate-500 dark:text-slate-400">
              IDR / Botol
            </span>
          </div>
        </div>

        {/* Full 11-Column Yearly Pivot Table (2017–2026 + Grand Total) */}
        <section className="xl:col-span-9 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <h3 className="text-sm sm:text-base font-extrabold uppercase tracking-wide text-slate-800 dark:text-slate-100">
              Ringkasan Konsumsi &amp; Biaya Tahunan ({yearRangeLabel})
            </h3>
            <span className="text-xs font-semibold text-slate-400 dark:text-slate-500">
              Klik baris tahun untuk memilih filter
            </span>
          </div>
          <div className="overflow-x-auto scrollbar-thin rounded-xl border border-slate-200 dark:border-slate-800 flex-1">
            <table className="w-full min-w-[1060px] border-collapse text-right text-[13px]">
              <thead>
                <tr className="bg-sky-50 dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-extrabold border-b border-slate-200 dark:border-slate-700">
                  <th className="px-3 py-2.5 text-center">Year</th>
                  <th className="px-3 py-2.5">Production Bottle</th>
                  <th className="px-3 py-2.5">PLN_Total_kWh</th>
                  <th className="px-3 py-2.5">PV_Total_kWh</th>
                  <th className="px-3 py-2.5">Gas MMBTu_PGN</th>
                  <th className="px-3 py-2.5">Gas MMBTu_CNG</th>
                  <th className="px-3 py-2.5">Water Total_m3</th>
                  <th className="px-3 py-2.5">Electric PLN_Cost_IDR</th>
                  <th className="px-3 py-2.5">Electric PV_Cost_IDR</th>
                  <th className="px-3 py-2.5">Natural Gas_Cost_IDR</th>
                  <th className="px-3 py-2.5">DW Water_Cost_IDR</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                {dataset.yearly.map((r) => {
                  const isSel = r.year === effectiveYear;
                  const isRecent = r.year >= 2024;
                  return (
                    <tr
                      key={r.year}
                      onClick={() => setSelectedYear(r.year)}
                      className={`cursor-pointer transition ${
                        isSel
                          ? "bg-emerald-50 dark:bg-emerald-950/35 ring-1 ring-inset ring-emerald-400/50 font-extrabold"
                          : "hover:bg-slate-50 dark:hover:bg-slate-800/40"
                      } ${isRecent ? "text-sky-700 dark:text-sky-300" : "text-slate-800 dark:text-slate-200"}`}
                    >
                      <td className="px-3 py-2 text-center font-extrabold">{r.year}</td>
                      <td className="px-3 py-2">{fmtInt(r.productionBottle)}</td>
                      <td className="px-3 py-2">{fmtInt(r.plnKwh)}</td>
                      <td className="px-3 py-2">{r.pvKwh ? fmtInt(r.pvKwh) : "-"}</td>
                      <td className="px-3 py-2">{fmtInt(r.gasMmbtuPgn)}</td>
                      <td className="px-3 py-2">{fmtInt(r.gasMmbtuCng, true)}</td>
                      <td className="px-3 py-2">{fmtInt(r.waterM3)}</td>
                      <td className="px-3 py-2">{fmtInt(r.plnCostIdr)}</td>
                      <td className="px-3 py-2">{r.pvCostIdr ? fmtInt(r.pvCostIdr) : "-"}</td>
                      <td className="px-3 py-2">{fmtInt(r.gasCostIdr)}</td>
                      <td className="px-3 py-2">{fmtInt(r.waterCostIdr)}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="bg-slate-100 dark:bg-slate-800/90 text-slate-900 dark:text-white font-mono tabular-nums font-extrabold border-t-2 border-slate-300 dark:border-slate-600">
                  <td className="px-3 py-2.5 text-center font-sans">Grand Total</td>
                  <td className="px-3 py-2.5">{fmtInt(grandTotal.bottle)}</td>
                  <td className="px-3 py-2.5">{fmtInt(grandTotal.plnKwh)}</td>
                  <td className="px-3 py-2.5">{fmtInt(grandTotal.pvKwh, true)}</td>
                  <td className="px-3 py-2.5">{fmtInt(grandTotal.gasPgn)}</td>
                  <td className="px-3 py-2.5">{fmtInt(grandTotal.gasCng, true)}</td>
                  <td className="px-3 py-2.5">{fmtInt(grandTotal.waterM3)}</td>
                  <td className="px-3 py-2.5">{fmtInt(grandTotal.plnCost)}</td>
                  <td className="px-3 py-2.5">{fmtInt(grandTotal.pvCost, true)}</td>
                  <td className="px-3 py-2.5">{fmtInt(grandTotal.gasCost)}</td>
                  <td className="px-3 py-2.5">{fmtInt(grandTotal.waterCost)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </section>
      </div>

      {/* ROW 2: 3 Equal-Width Fixed Monthly Consumption Charts (Electricity | Gas | Water) — ZERO horizontal sliders */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4 items-stretch">
        {/* Electricity Monthly (Blue Border) */}
        <section className="min-w-0 rounded-2xl border-2 border-sky-400/70 dark:border-sky-600/60 bg-white dark:bg-slate-900 p-4 shadow-sm flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <div>
              <h3 className="text-sm sm:text-[15px] font-extrabold uppercase tracking-wide text-sky-800 dark:text-sky-300">
                Konsumsi Listrik Bulanan ({effectiveYear})
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                PLN kWh, Solar PV kWh &amp; Total kWh
              </p>
            </div>
            <span className="px-2.5 py-0.5 rounded-lg bg-sky-500/12 text-sky-700 dark:text-sky-300 font-mono text-xs font-bold">
              kWh
            </span>
          </div>
          {hasMonthlyConsumption ? (
            <BigDataComboChart
              labels={monthShortLabels}
              series={elecMonthlySeries}
              heightClassName="h-80"
              disableHorizontalScroll
              compact
              showDataLabels={showDataLabels}
              barScaleMultiplier={1.2}
              leftMin={0}
              leftAxisFormatter={(v) => (v === 0 ? "0" : `${(v / 1e6).toFixed(1)}M`)}
            />
          ) : (
            emptyMonthlyPrompt("Listrik")
          )}
        </section>

        {/* Gas Monthly (Amber Border) */}
        <section className="min-w-0 rounded-2xl border-2 border-amber-400/75 dark:border-amber-600/60 bg-white dark:bg-slate-900 p-4 shadow-sm flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <div>
              <h3 className="text-sm sm:text-[15px] font-extrabold uppercase tracking-wide text-amber-800 dark:text-amber-300">
                Konsumsi Gas Bulanan ({effectiveYear})
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Gas PGN, Gas CNG &amp; Total MMBTu
              </p>
            </div>
            <span className="px-2.5 py-0.5 rounded-lg bg-amber-500/12 text-amber-700 dark:text-amber-300 font-mono text-xs font-bold">
              MMBTu
            </span>
          </div>
          {hasMonthlyConsumption ? (
            <BigDataComboChart
              labels={monthShortLabels}
              series={gasMonthlySeries}
              heightClassName="h-80"
              disableHorizontalScroll
              compact
              showDataLabels={showDataLabels}
              barScaleMultiplier={1.25}
              leftMin={0}
              leftAxisFormatter={(v) => fmtInt(v)}
            />
          ) : (
            emptyMonthlyPrompt("Gas")
          )}
        </section>

        {/* Water Monthly (Emerald Border) */}
        <section className="min-w-0 rounded-2xl border-2 border-emerald-500/70 dark:border-emerald-600/60 bg-white dark:bg-slate-900 p-4 shadow-sm flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <div>
              <h3 className="text-sm sm:text-[15px] font-extrabold uppercase tracking-wide text-emerald-800 dark:text-emerald-300">
                Konsumsi Air Bulanan ({effectiveYear})
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                DW1, DW2, DW3, DW4 &amp; Total m³
              </p>
            </div>
            <span className="px-2.5 py-0.5 rounded-lg bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 font-mono text-xs font-bold">
              m³
            </span>
          </div>
          {hasMonthlyConsumption ? (
            <BigDataComboChart
              labels={monthShortLabels}
              series={waterMonthlySeries}
              heightClassName="h-80"
              disableHorizontalScroll
              compact
              showDataLabels={showDataLabels}
              barScaleMultiplier={1.22}
              leftMin={0}
              leftAxisFormatter={(v) => fmtInt(v)}
            />
          ) : (
            emptyMonthlyPrompt("Air")
          )}
        </section>
      </div>

      {/* ROW 3: Index Table (Left) + Index kWh Chart (Middle) + Index MMBTu & m3 Chart (Right) — items-stretch flush */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* Bottom-Left: Index kWh, MMBTu & m3 Water per Bottle Table */}
        <section className="xl:col-span-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm flex flex-col">
          <div className="rounded-xl bg-slate-700 dark:bg-slate-800 px-4 py-2.5 mb-3 text-center">
            <h3 className="text-sm sm:text-base font-extrabold text-white tracking-wide">
              Index kWh, MMBTu &amp; m³ Water per Bottle
            </h3>
          </div>
          <div className="overflow-x-auto scrollbar-thin rounded-xl border border-slate-200 dark:border-slate-800 flex-1">
            <table className="w-full min-w-[420px] border-collapse text-right text-[13px]">
              <thead>
                <tr className="bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-extrabold border-b border-slate-200 dark:border-slate-700">
                  <th className="px-2.5 py-2.5 text-center">Year</th>
                  <th className="px-2.5 py-2.5">Product Bottle</th>
                  <th className="px-2.5 py-2.5">index_kWh</th>
                  <th className="px-2.5 py-2.5">Index_MMBTu</th>
                  <th className="px-2.5 py-2.5">Index_m3</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 font-mono tabular-nums">
                {dataset.yearly.map((r) => {
                  const isSel = r.year === effectiveYear;
                  const isRecent = r.year >= 2024;
                  return (
                    <tr
                      key={r.year}
                      onClick={() => setSelectedYear(r.year)}
                      className={`cursor-pointer transition ${
                        isSel
                          ? "bg-emerald-50 dark:bg-emerald-950/35 ring-1 ring-inset ring-emerald-400/50 font-extrabold"
                          : "hover:bg-slate-50 dark:hover:bg-slate-800/40"
                      } ${isRecent ? "text-sky-700 dark:text-sky-300" : "text-slate-800 dark:text-slate-200"}`}
                    >
                      <td className="px-2.5 py-2 text-center font-extrabold">{r.year}</td>
                      <td className="px-2.5 py-2">{fmtInt(r.productionBottle)}</td>
                      <td className="px-2.5 py-2">{r.indexKwh.toFixed(3)}</td>
                      <td className="px-2.5 py-2">{r.indexMmbtu.toFixed(5)}</td>
                      <td className="px-2.5 py-2">{r.indexM3.toFixed(5)}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="bg-slate-100 dark:bg-slate-800/90 text-slate-900 dark:text-white font-mono tabular-nums font-extrabold border-t-2 border-slate-300 dark:border-slate-600">
                  <td className="px-2.5 py-2.5 text-center font-sans">Grand Total</td>
                  <td className="px-2.5 py-2.5">{fmtInt(grandTotal.bottle)}</td>
                  <td className="px-2.5 py-2.5">{grandTotal.indexKwh.toFixed(3)}</td>
                  <td className="px-2.5 py-2.5">{grandTotal.indexMmbtu.toFixed(5)}</td>
                  <td className="px-2.5 py-2.5">{grandTotal.indexM3.toFixed(5)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </section>

        {/* Bottom-Middle: Production Bottle vs index_kWh (Monthly) — fixed width, zero slider */}
        <section className="min-w-0 xl:col-span-4 rounded-2xl border-2 border-sky-300 dark:border-sky-800 bg-white dark:bg-slate-900 p-4 shadow-sm flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <div>
              <h3 className="text-sm sm:text-[15px] font-extrabold uppercase tracking-wide text-slate-800 dark:text-slate-100">
                Index kWh per Botol ({effectiveYear})
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Production Bottle vs index_kWh (Jan–Des)
              </p>
            </div>
            <span className="px-2.5 py-0.5 rounded-lg bg-sky-500/12 text-sky-700 dark:text-sky-300 font-mono text-xs font-bold">
              kWh/btl
            </span>
          </div>
          {hasMonthlyConsumption ? (
            <BigDataComboChart
              labels={monthLabels.map((m) => m.slice(0, 3))}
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
            emptyMonthlyPrompt("Index kWh")
          )}
        </section>

        {/* Bottom-Right: Production Bottle vs Index_MMBTu & Index_m3 (Monthly) — fixed width, zero slider */}
        <section className="min-w-0 xl:col-span-4 rounded-2xl border-2 border-teal-300 dark:border-teal-800 bg-white dark:bg-slate-900 p-4 shadow-sm flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <div>
              <h3 className="text-sm sm:text-[15px] font-extrabold uppercase tracking-wide text-slate-800 dark:text-slate-100">
                Index MMBTu &amp; m³ per Botol ({effectiveYear})
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Production Bottle vs Index_MMBTu &amp; Index_m3 (Jan–Des)
              </p>
            </div>
            <span className="px-2.5 py-0.5 rounded-lg bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 font-mono text-xs font-bold">
              Indeks
            </span>
          </div>
          {hasMonthlyConsumption ? (
            <BigDataComboChart
              labels={monthLabels.map((m) => m.slice(0, 3))}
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
            emptyMonthlyPrompt("Index MMBTu & m³")
          )}
        </section>
      </div>
        </>
      )}
    </div>
  );
}
