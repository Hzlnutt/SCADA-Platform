import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { PageHeader } from "../../components/ui/PageHeader";
import { BigDataManualInputModal } from "../../components/big-data/BigDataModals";
import { BigDataSubNav } from "../../components/big-data/BigDataSubNav";
import {
  deleteMonthlyBigDataApi,
  downloadStyledBigDataExcelApi,
  EMPTY_BIG_DATA_DATASET,
  fetchBigDataDashboardApi,
  importBigDataToApi,
  parseBigDataExcelFile,
  type BigDataDataset,
  type BigDataMonthlyRow
} from "../../data/bigDataDashboard1";
import { useAuthStore } from "../../store/auth.store";
import { isSeniorUnitHeadOrAdmin } from "../../utils/roles";

type ColumnGroupKey = "all" | "pln" | "pv" | "gas" | "water" | "index_gj" | "cost_co2";

const COLUMN_GROUP_TABS: Array<{ id: ColumnGroupKey; label: string }> = [
  { id: "all", label: "Semua Kolom (Excel)" },
  { id: "pln", label: "Electricity PLN" },
  { id: "pv", label: "Electricity PV" },
  { id: "gas", label: "Natural Gas" },
  { id: "water", label: "Water (Deepwell)" },
  { id: "index_gj", label: "Index & GJ" },
  { id: "cost_co2", label: "Cost & Ton CO₂e" }
];

function fInt(v: number | null | undefined, dashZero = false): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "-";
  const r = Math.round(v);
  if (dashZero && r === 0) return "-";
  return r.toLocaleString("en-US");
}

function fDec(v: number | null | undefined, d = 2, dashZero = false): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "-";
  if (dashZero && v === 0) return "-";
  return v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
}

export default function UtilityBigDataInput() {
  const role = useAuthStore((s) => s.user?.role ?? "user");
  const canAccess = isSeniorUnitHeadOrAdmin(role);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [dataset, setDataset] = useState<BigDataDataset>(EMPTY_BIG_DATA_DATASET);
  const [loading, setLoading] = useState<boolean>(true);
  const [filterYear, setFilterYear] = useState<string>("all");
  const [colGroup, setColGroup] = useState<ColumnGroupKey>("all");
  const [showLogs, setShowLogs] = useState(false);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [manualModal, setManualModal] = useState<{ open: boolean; year: number; month: number }>({
    open: false,
    year: new Date().getFullYear(),
    month: 1
  });
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  useEffect(() => {
    if (!canAccess) return;
    let active = true;
    setLoading(true);
    fetchBigDataDashboardApi()
      .then((serverData) => {
        if (active) setDataset(serverData);
      })
      .catch((err: any) => {
        if (!active) return;
        setDataset(EMPTY_BIG_DATA_DATASET);
        setFeedback({
          type: "error",
          text: err?.message || "Gagal memuat data dari database PostgreSQL."
        });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [canAccess]);

  const allMonthlyRows = useMemo<BigDataMonthlyRow[]>(() => {
    return Object.values(dataset.monthlyByYear)
      .flat()
      .sort((a, b) => (a.year !== b.year ? a.year - b.year : a.monthIndex - b.monthIndex));
  }, [dataset.monthlyByYear]);

  const availableYears = useMemo(() => {
    const s = new Set<number>(dataset.yearly.map((y) => y.year));
    for (const m of allMonthlyRows) s.add(m.year);
    return Array.from(s).sort((a, b) => a - b);
  }, [dataset.yearly, allMonthlyRows]);

  const visibleRows = useMemo(() => {
    if (filterYear === "all") return allMonthlyRows;
    const yr = Number(filterYear);
    return allMonthlyRows.filter((r) => r.year === yr);
  }, [allMonthlyRows, filterYear]);

  // Strict Role Lock Screen for non-Admin & non-Senior Unit Head
  if (!canAccess) {
    return (
      <div className="space-y-5">
        <PageHeader
          title="Big Data Konsumsi Utilitas"
          description="Akses Terbatas — Halaman Input Data Big Data"
        />
        <div className="rounded-2xl border border-rose-200 dark:border-rose-900/50 bg-white dark:bg-slate-900 p-8 shadow-sm max-w-xl mx-auto text-center space-y-4">
          <div className="mx-auto w-14 h-14 rounded-2xl bg-rose-500/12 border border-rose-500/25 flex items-center justify-center text-rose-600 dark:text-rose-400">
            <svg className="w-7 h-7" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z" />
            </svg>
          </div>
          <h2 className="text-xl font-extrabold text-slate-900 dark:text-white">
            Akses Ditolak (Khusus Senior Unit Head &amp; Admin)
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Halaman <strong>Input Data</strong> dan Import Excel Big Data hanya dapat diakses oleh akun dengan role <strong>Senior Unit Head</strong> atau <strong>Admin</strong>. Anda tetap dapat melihat Dashboard 1, Dashboard 2, dan Program CEP.
          </p>
          <div className="flex flex-wrap justify-center gap-2 pt-2">
            <Link to="/big-data" className="px-4 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-sm font-bold transition">
              Buka Dashboard 1
            </Link>
            <Link to="/big-data/dashboard-2" className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-sm font-bold transition">
              Buka Dashboard 2
            </Link>
            <Link to="/big-data/program-cep" className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-sm font-bold transition">
              Buka Program CEP
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const showPln = colGroup === "all" || colGroup === "pln";
  const showPv = colGroup === "all" || colGroup === "pv";
  const showTotElec = colGroup === "all" || colGroup === "pln" || colGroup === "pv";
  const showGas = colGroup === "all" || colGroup === "gas";
  const showWater = colGroup === "all" || colGroup === "water";
  const showIndexGj = colGroup === "all" || colGroup === "index_gj";
  const showCostCo2 = colGroup === "all" || colGroup === "cost_co2";

  const handleUploadExcel = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      setImporting(true);
      setFeedback(null);
      const parsed = await parseBigDataExcelFile(file);
      if (parsed.importedMonths === 0 && parsed.parsedYearly.length === 0 && parsed.parsedCep.length === 0) {
        setFeedback({
          type: "error",
          text: `Tidak ditemukan data pada "${file.name}". Pastikan terdapat sheet "INPUT DATA" dengan kolom Year, Month_No/Month, Production_Bottle, Electricity_*, Gas_*, dan Water_*.`
        });
        return;
      }
      const saved = await importBigDataToApi({
        filename: file.name,
        sheetName: parsed.sheetName,
        yearly: parsed.parsedYearly,
        monthly: parsed.parsedMonthly,
        cepItems: parsed.parsedCep
      });
      setDataset(saved.dataset);
      const cepNote = saved.cepCount > 0 ? ` & ${saved.cepCount} baris Program CEP` : "";
      setFeedback({
        type: "success",
        text: `Berhasil import "${file.name}" (sheet: ${parsed.sheetName}) — ${saved.monthlyCount} baris bulanan, ${saved.yearlyCount} tahun${cepNote} tersimpan ke database. Dashboard 1 & 2 otomatis terbarui.`
      });
    } catch (err: any) {
      setFeedback({
        type: "error",
        text: `Gagal import Excel ke database: ${err?.message || "Format tidak dikenali atau backend tidak terhubung"}`
      });
    } finally {
      setImporting(false);
    }
  };

  const handleDeleteRow = async (year: number, monthIndex: number, monthLabel: string) => {
    if (!window.confirm(`Hapus data bulan ${monthLabel} ${year} dari database?`)) {
      return;
    }
    try {
      const res = await deleteMonthlyBigDataApi(year, monthIndex);
      setDataset(res.dataset);
      setFeedback({
        type: "success",
        text: `Baris ${monthLabel} ${year} dihapus dari database & total tahunan dihitung ulang.`
      });
    } catch (err: any) {
      setFeedback({
        type: "error",
        text: `Gagal menghapus baris: ${err?.message || "Error server"}`
      });
    }
  };

  const handleExportExcel = async () => {
    try {
      setExporting(true);
      await downloadStyledBigDataExcelApi(filterYear !== "all" ? Number(filterYear) : undefined);
    } catch (err: any) {
      setFeedback({
        type: "error",
        text: err?.message || "Gagal mengekspor file Excel."
      });
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header + Action Controls */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <PageHeader
            title="Big Data Konsumsi Utilitas"
            description="Input Data — Pusat Pengelolaan Database Excel (Khusus Senior Unit Head & Admin) • Sumber Tunggal Dashboard 1 & 2"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <input ref={fileInputRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={(e) => void handleUploadExcel(e)} />

          <button
            type="button"
            onClick={() =>
              setManualModal({
                open: true,
                year:
                  filterYear === "all"
                    ? availableYears[availableYears.length - 1] ?? new Date().getFullYear()
                    : Number(filterYear),
                month: 1
              })
            }
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-[13px] font-bold shadow-sm transition cursor-pointer"
          >
            <span>+ Input / Edit Bulan</span>
          </button>

          <button
            type="button"
            disabled={importing}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-[13px] font-bold shadow-sm disabled:opacity-50 transition cursor-pointer"
          >
            <span>{importing ? "Mengimpor Excel..." : "Import Excel (.xlsx)"}</span>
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

          <button
            type="button"
            onClick={() => setShowLogs((p) => !p)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-sky-50 hover:border-sky-300 hover:text-sky-800 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-[13px] font-bold transition cursor-pointer"
          >
            <span>{showLogs ? "Tutup Riwayat" : "Riwayat Import"}</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`rounded-2xl border px-4 py-3 text-sm font-semibold flex flex-wrap items-center justify-between gap-2 ${
            feedback.type === "success"
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              : "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300"
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} className="underline font-bold cursor-pointer">
            Tutup
          </button>
        </div>
      )}

      {/* Uniform Nav Tabs + Year Filter */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <BigDataSubNav active="input-data" canEditBigData={canAccess} />

          <div className="flex flex-wrap items-center gap-2.5">
            <label htmlFor="inputdata-year-filter" className="text-xs sm:text-[13px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Tahun:
            </label>
            <select
              id="inputdata-year-filter"
              value={filterYear}
              onChange={(e) => setFilterYear(e.target.value)}
              className="rounded-xl border border-sky-300 dark:border-sky-700 bg-sky-50/70 dark:bg-slate-800 px-3.5 py-2 font-mono text-sm font-extrabold text-slate-900 dark:text-white cursor-pointer"
            >
              <option value="all">Semua ({allMonthlyRows.length} bln)</option>
              {availableYears.map((yr) => (
                <option key={yr} value={String(yr)}>
                  {yr} ({(dataset.monthlyByYear[yr] ?? []).length} bln)
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* High-Contrast Column Group Filter Strip (safe from .scada-content bg-slate-900 override) */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-thin whitespace-nowrap py-0.5">
            {COLUMN_GROUP_TABS.map((t) => {
              const isSelected = colGroup === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setColGroup(t.id)}
                  className={`px-3.5 py-1.5 rounded-lg border text-xs sm:text-[13px] font-bold transition cursor-pointer ${
                    isSelected
                      ? "bg-sky-600 border-sky-600 text-white shadow-sm hover:bg-sky-700 hover:border-sky-700"
                      : "bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-sky-100 hover:border-sky-400 hover:text-sky-900 dark:hover:bg-slate-700 dark:hover:text-white"
                  }`}
                >
                  {t.label}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Optional Import / Audit History Panel */}
      {showLogs && (
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm space-y-2.5">
          <h3 className="text-sm font-extrabold uppercase tracking-wide text-slate-800 dark:text-slate-100">
            Riwayat Import Excel &amp; Perubahan Database (15 Terakhir)
          </h3>
          <div className="overflow-x-auto scrollbar-thin rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full min-w-[600px] border-collapse text-left text-xs sm:text-sm">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-bold border-b border-slate-200 dark:border-slate-700">
                  <th className="p-2.5">Waktu</th>
                  <th className="p-2.5">Aksi</th>
                  <th className="p-2.5">File / Periode</th>
                  <th className="p-2.5 text-right">Baris Bulanan</th>
                  <th className="p-2.5">User</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {(dataset.importLogs ?? []).length === 0 ? (
                  <tr>
                    <td colSpan={5} className="p-4 text-center text-slate-400 font-semibold">
                      Belum ada riwayat perubahan tercatat.
                    </td>
                  </tr>
                ) : (
                  (dataset.importLogs ?? []).map((log) => (
                    <tr key={log.id}>
                      <td className="p-2.5 font-mono text-xs">{new Date(log.created_at).toLocaleString("id-ID")}</td>
                      <td className="p-2.5 font-bold uppercase text-xs text-sky-700 dark:text-sky-300">{log.action}</td>
                      <td className="p-2.5 font-semibold">{log.filename || "-"}</td>
                      <td className="p-2.5 text-right font-mono">{log.monthly_count}</td>
                      <td className="p-2.5">{log.performed_by || "-"}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Main Excel-Style INPUT DATA Spreadsheet Table */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-extrabold text-slate-800 dark:text-slate-100">
            Tabel Master <span className="text-emerald-600 dark:text-emerald-400">INPUT DATA</span> ({visibleRows.length} baris bulanan)
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400">
            Geser tabel ke kanan untuk melihat seluruh grup kolom Excel • Kolom kiri terkunci (sticky)
          </div>
        </div>

        <div className="overflow-x-auto scrollbar-thin rounded-xl border border-slate-300 dark:border-slate-700 max-h-[68vh] overflow-y-auto">
          <table className="w-full border-collapse text-right text-xs font-mono tabular-nums whitespace-nowrap">
            <thead className="sticky top-0 z-20 font-sans">
              {/* Row 1: Grouped Colored Category Banners (Matching Excel INPUT DATA sheet) */}
              <tr className="text-center text-xs font-extrabold uppercase tracking-wider">
                <th colSpan={4} className="sticky left-0 z-30 bg-amber-400 text-slate-950 border border-slate-300 dark:border-slate-700 px-3 py-2">
                  Identitas &amp; Produksi
                </th>
                {showPln && (
                  <th colSpan={12} className="bg-sky-700 text-white border border-slate-300 dark:border-slate-700 px-3 py-2">
                    ELECTRICITY PLN
                  </th>
                )}
                {showPv && (
                  <th colSpan={10} className="bg-blue-800 text-white border border-slate-300 dark:border-slate-700 px-3 py-2">
                    ELECTRICITY PV (SOLAR)
                  </th>
                )}
                {showTotElec && (
                  <th colSpan={2} className="bg-indigo-800 text-white border border-slate-300 dark:border-slate-700 px-3 py-2">
                    TOTAL LISTRIK
                  </th>
                )}
                {showGas && (
                  <th colSpan={10} className="bg-amber-600 text-white border border-slate-300 dark:border-slate-700 px-3 py-2">
                    NATURAL GAS
                  </th>
                )}
                {showWater && (
                  <th colSpan={10} className="bg-emerald-700 text-white border border-slate-300 dark:border-slate-700 px-3 py-2">
                    WATER (DEEPWELL)
                  </th>
                )}
                {showIndexGj && (
                  <>
                    <th colSpan={3} className="bg-slate-500 text-white border border-slate-300 dark:border-slate-700 px-3 py-2">
                      INDEX
                    </th>
                    <th colSpan={7} className="bg-cyan-700 text-white border border-slate-300 dark:border-slate-700 px-3 py-2">
                      GJ (ENERGI)
                    </th>
                  </>
                )}
                {showCostCo2 && (
                  <>
                    <th colSpan={5} className="bg-amber-200 text-slate-900 border border-slate-300 dark:border-slate-700 px-3 py-2">
                      COST
                    </th>
                    <th colSpan={8} className="bg-emerald-200 text-slate-900 border border-slate-300 dark:border-slate-700 px-3 py-2">
                      Ton CO₂e &amp; PV Saving
                    </th>
                  </>
                )}
                <th className="bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-100 border border-slate-300 dark:border-slate-700 px-3 py-2">
                  Aksi
                </th>
              </tr>

              {/* Row 2: Exact Excel Column Headers */}
              <tr className="text-[11px] font-bold text-slate-900 dark:text-slate-100">
                <th className="sticky left-0 z-30 min-w-[58px] bg-amber-300 text-slate-950 border border-slate-300 px-2 py-2 text-center">Year</th>
                <th className="sticky left-[58px] z-30 min-w-[42px] bg-amber-300 text-slate-950 border border-slate-300 px-2 py-2 text-center">No</th>
                <th className="sticky left-[100px] z-30 min-w-[92px] bg-amber-300 text-slate-950 border border-slate-300 px-2 py-2 text-left">Month</th>
                <th className="sticky left-[192px] z-30 min-w-[118px] bg-amber-300 text-slate-950 border border-slate-300 px-2 py-2 text-right shadow-[2px_0_4px_rgba(0,0,0,0.08)]">Production_Bottle</th>

                {showPln && (
                  <>
                    <th className="bg-sky-100 dark:bg-sky-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">LWBP_kWh</th>
                    <th className="bg-sky-100 dark:bg-sky-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">WBP_kWh</th>
                    <th className="bg-red-600 text-white border border-slate-300 dark:border-slate-700 px-2.5 py-2">PLN_Total_kWh</th>
                    <th className="bg-sky-100 dark:bg-sky-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">PF_Penalty_kVArh</th>
                    <th className="bg-sky-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Tarif_LWBP</th>
                    <th className="bg-sky-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Tarif_WBP</th>
                    <th className="bg-sky-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Tarif_kVArh</th>
                    <th className="bg-sky-100 dark:bg-sky-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Cost_LWBP</th>
                    <th className="bg-sky-100 dark:bg-sky-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Cost_WBP</th>
                    <th className="bg-sky-100 dark:bg-sky-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Cost_PF</th>
                    <th className="bg-sky-100 dark:bg-sky-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Pajak_PPJ</th>
                    <th className="bg-red-600 text-white border border-slate-300 dark:border-slate-700 px-2.5 py-2">PLN_Cost_IDR</th>
                  </>
                )}

                {showPv && (
                  <>
                    <th className="bg-blue-100 dark:bg-blue-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">PV_POI1_kWh</th>
                    <th className="bg-blue-100 dark:bg-blue-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">PV_POI2_kWh</th>
                    <th className="bg-red-600 text-white border border-slate-300 dark:border-slate-700 px-2.5 py-2">PV_Total_kWh</th>
                    <th className="bg-lime-300 text-slate-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Lama (Jam)</th>
                    <th className="bg-blue-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Tarif_PV</th>
                    <th className="bg-blue-100 dark:bg-blue-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Cost_PV_POI1</th>
                    <th className="bg-blue-100 dark:bg-blue-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Cost_PV_POI2</th>
                    <th className="bg-blue-100 dark:bg-blue-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Total_PV_Cost</th>
                    <th className="bg-blue-100 dark:bg-blue-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">pph 2%</th>
                    <th className="bg-red-600 text-white border border-slate-300 dark:border-slate-700 px-2.5 py-2">PV_Cost_IDR</th>
                  </>
                )}

                {showTotElec && (
                  <>
                    <th className="bg-amber-700 text-white border border-slate-300 dark:border-slate-700 px-2.5 py-2">Total_kWh</th>
                    <th className="bg-sky-700 text-white border border-slate-300 dark:border-slate-700 px-2.5 py-2">Electricity_Total_Cost</th>
                  </>
                )}

                {showGas && (
                  <>
                    <th className="bg-amber-100 dark:bg-amber-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Gas_MMBTu_PGN</th>
                    <th className="bg-amber-100 dark:bg-amber-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Gas_MMBTu_CNG</th>
                    <th className="bg-red-600 text-white border border-slate-300 dark:border-slate-700 px-2.5 py-2">Gas_Total_MMBTu</th>
                    <th className="bg-amber-100 dark:bg-amber-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Penalty_PGN</th>
                    <th className="bg-amber-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Cost_$_PGN</th>
                    <th className="bg-amber-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Cost_$_Pen</th>
                    <th className="bg-amber-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Cost_$_CNG</th>
                    <th className="bg-amber-100 dark:bg-amber-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Gas_Cost_$</th>
                    <th className="bg-red-600 text-white border border-slate-300 dark:border-slate-700 px-2.5 py-2">Gas_Cost_IDR</th>
                    <th className="bg-amber-100 dark:bg-amber-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Kurs_USD_IDR</th>
                  </>
                )}

                {showWater && (
                  <>
                    <th className="bg-emerald-100 dark:bg-emerald-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Water_m3_DW1</th>
                    <th className="bg-emerald-100 dark:bg-emerald-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Water_m3_DW2</th>
                    <th className="bg-emerald-100 dark:bg-emerald-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Water_m3_DW3</th>
                    <th className="bg-emerald-100 dark:bg-emerald-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Water_m3_DW4</th>
                    <th className="bg-red-600 text-white border border-slate-300 dark:border-slate-700 px-2.5 py-2">Water_Total_m3</th>
                    <th className="bg-emerald-100 dark:bg-emerald-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Cost_DW1</th>
                    <th className="bg-emerald-100 dark:bg-emerald-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Cost_DW2</th>
                    <th className="bg-emerald-100 dark:bg-emerald-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Cost_DW3</th>
                    <th className="bg-emerald-100 dark:bg-emerald-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Cost_DW4</th>
                    <th className="bg-red-600 text-white border border-slate-300 dark:border-slate-700 px-2.5 py-2">Water_Cost_IDR</th>
                  </>
                )}

                {showIndexGj && (
                  <>
                    <th className="bg-sky-200 text-slate-900 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Idx_kWh/Btl</th>
                    <th className="bg-amber-200 text-slate-900 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Idx_MMBTu/Btl</th>
                    <th className="bg-emerald-200 text-slate-900 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Idx_m3/Btl</th>
                    <th className="bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Fak_Elec_GJ</th>
                    <th className="bg-sky-500 text-white border border-slate-300 dark:border-slate-700 px-2.5 py-2">GJ_Elec</th>
                    <th className="bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Fak_Gas_GJ</th>
                    <th className="bg-amber-300 text-slate-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">GJ_Gas</th>
                    <th className="bg-red-600 text-white border border-slate-300 dark:border-slate-700 px-2.5 py-2">GJ_Total</th>
                    <th className="bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 px-2.5 py-2">GJ/Bottle</th>
                    <th className="bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 px-2.5 py-2">GJ/Juta_Btl</th>
                  </>
                )}

                {showCostCo2 && (
                  <>
                    <th className="bg-sky-300 text-slate-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Cost_Elec/Btl</th>
                    <th className="bg-amber-200 text-slate-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Cost_Gas/Btl</th>
                    <th className="bg-emerald-300 text-slate-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Cost_Water/Btl</th>
                    <th className="bg-sky-200 text-slate-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Cost_Total/Btl</th>
                    <th className="bg-red-600 text-white border border-slate-300 dark:border-slate-700 px-2.5 py-2">Total_Cost_IDR</th>
                    <th className="bg-sky-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Fak_Em_Elec</th>
                    <th className="bg-sky-400 text-slate-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">tCO₂e_Elec</th>
                    <th className="bg-amber-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Fak_Em_Gas</th>
                    <th className="bg-amber-300 text-slate-950 border border-slate-300 dark:border-slate-700 px-2.5 py-2">tCO₂e_Gas</th>
                    <th className="bg-red-600 text-white border border-slate-300 dark:border-slate-700 px-2.5 py-2">Total_tCO2e</th>
                    <th className="bg-slate-200 text-slate-900 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Reduce_tCO₂</th>
                    <th className="bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 px-2.5 py-2">Tarif_Sav_PV</th>
                    <th className="bg-sky-500 text-white border border-slate-300 dark:border-slate-700 px-2.5 py-2">Est_Saving_PV</th>
                  </>
                )}

                <th className="bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 px-2.5 py-2 text-center">Edit / Hapus</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-slate-800 dark:text-slate-200">
              {loading ? (
                <tr>
                  <td colSpan={72} className="p-10 text-center font-sans text-sm font-semibold text-slate-500">
                    Memuat data bulanan dari database...
                  </td>
                </tr>
              ) : visibleRows.length === 0 ? (
                <tr>
                  <td colSpan={72} className="p-10 text-center font-sans text-sm font-semibold text-slate-500">
                    Belum ada data bulanan di database. Klik <strong>Import Excel (.xlsx)</strong> atau <strong>+ Input / Edit Bulan</strong> untuk mulai mengisi.
                  </td>
                </tr>
              ) : (
                visibleRows.map((m) => {
                  const ex = m.extraFields ?? {};
                  const b = m.productionBottle ?? 0;
                  const totKwh = m.totalKwh ?? ((m.plnKwh ?? 0) + (m.pvKwh ?? 0) || null);
                  const elecCost =
                    m.plnCostIdr !== null && m.plnCostIdr !== undefined || m.pvCostIdr !== null && m.pvCostIdr !== undefined
                      ? (m.plnCostIdr ?? 0) + (m.pvCostIdr ?? 0)
                      : null;
                  const totGas = m.gasMmbtu ?? null;
                  const fElecGj = ex.faktorElectricityGj ?? 0.0036;
                  const fGasGj = ex.factorGasGj ?? 1.055056;
                  const gjElec = totKwh !== null ? totKwh * fElecGj : null;
                  const gjGas = totGas !== null ? totGas * fGasGj : null;
                  const gjTot = gjElec !== null || gjGas !== null ? (gjElec ?? 0) + (gjGas ?? 0) : null;
                  const fEmElec = ex.factorEmisiElectricity ?? 0.00087;
                  const fEmGas = ex.factorEmisiGas ?? 0.0561;
                  const co2Elec = m.plnKwh !== null && m.plnKwh !== undefined ? m.plnKwh * fEmElec : null;
                  const co2Gas = totGas !== null ? totGas * fEmGas : null;
                  const co2Tot = m.tonCo2 ?? (co2Elec !== null || co2Gas !== null ? (co2Elec ?? 0) + (co2Gas ?? 0) : null);

                  return (
                    <tr key={`${m.year}-${m.monthIndex}`} className="hover:bg-sky-50/60 dark:hover:bg-slate-800/60">
                      <td className="sticky left-0 z-10 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-2 py-2 text-center font-extrabold">{m.year}</td>
                      <td className="sticky left-[58px] z-10 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-2 py-2 text-center">{m.monthIndex}</td>
                      <td className="sticky left-[100px] z-10 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-2 py-2 text-left font-sans font-semibold">{m.monthLabel}</td>
                      <td className="sticky left-[192px] z-10 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-2 py-2 font-bold shadow-[2px_0_4px_rgba(0,0,0,0.06)]">{fInt(m.productionBottle)}</td>

                      {showPln && (
                        <>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fInt(ex.plnLwbpKwh)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fInt(ex.plnWbpKwh)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2 font-bold bg-rose-50/40 dark:bg-rose-950/20">{fInt(m.plnKwh)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fInt(ex.pfPenaltyKvarh, true)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2 text-rose-600 dark:text-rose-400">{fDec(ex.tarifLwbp, 2)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2 text-rose-600 dark:text-rose-400">{fDec(ex.tarifWbp, 2)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2 text-rose-600 dark:text-rose-400">{fDec(ex.tarifKvarh, 2)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fInt(ex.costLwbp)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fInt(ex.costWbp)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fInt(ex.costPf, true)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fInt(ex.pajakPln)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2 font-bold bg-rose-50/40 dark:bg-rose-950/20">{fInt(m.plnCostIdr)}</td>
                        </>
                      )}

                      {showPv && (
                        <>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fInt(ex.pvPoi1Kwh, true)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fInt(ex.pvPoi2Kwh, true)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2 font-bold bg-rose-50/40 dark:bg-rose-950/20">{fInt(m.pvKwh, true)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fDec(ex.pvUsageHours, 1, true)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2 text-rose-600 dark:text-rose-400">{fInt(ex.tarifPv)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fInt(ex.costPvPoi1, true)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fInt(ex.costPvPoi2, true)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fInt(ex.totalPvCostBeforeTax, true)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fInt(ex.pvTaxIdr, true)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2 font-bold bg-rose-50/40 dark:bg-rose-950/20">{fInt(m.pvCostIdr, true)}</td>
                        </>
                      )}

                      {showTotElec && (
                        <>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2 font-bold">{fInt(totKwh)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2 font-bold">{fInt(elecCost)}</td>
                        </>
                      )}

                      {showGas && (
                        <>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fDec(m.gasMmbtuPgn, 2)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fDec(m.gasMmbtuCng, 2, true)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2 font-bold bg-rose-50/40 dark:bg-rose-950/20">{fDec(totGas, 2)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fDec(ex.penaltyMmbtuPgn, 2, true)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fDec(ex.costUsdMmbtuPgn, 2)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fDec(ex.costUsdPenaltyPgn, 2, true)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fDec(ex.costUsdMmbtuCng, 2, true)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fDec(ex.gasCostUsd, 2)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2 font-bold bg-rose-50/40 dark:bg-rose-950/20">{fInt(m.gasCostIdr)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fInt(ex.exchangeRateUsdToIdr)}</td>
                        </>
                      )}

                      {showWater && (
                        <>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fInt(m.waterM3Dw1, true)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fInt(m.waterM3Dw2, true)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fInt(m.waterM3Dw3, true)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fInt(m.waterM3Dw4, true)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2 font-bold bg-rose-50/40 dark:bg-rose-950/20">{fInt(m.waterM3)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fInt(ex.costDw1, true)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fInt(ex.costDw2, true)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fInt(ex.costDw3, true)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fInt(ex.costDw4, true)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2 font-bold bg-rose-50/40 dark:bg-rose-950/20">{fInt(m.waterCostIdr)}</td>
                        </>
                      )}

                      {showIndexGj && (
                        <>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fDec(m.indexKwh, 3)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fDec(m.indexMmbtu, 5)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fDec(m.indexM3, 5)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2 text-rose-600 dark:text-rose-400">{fDec(fElecGj, 4)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fDec(gjElec, 2)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2 text-rose-600 dark:text-rose-400">{fDec(fGasGj, 6)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fDec(gjGas, 2)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2 font-bold bg-rose-50/40 dark:bg-rose-950/20">{fDec(gjTot, 2)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{gjTot !== null && b > 0 ? fDec(gjTot / b, 5) : "-"}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{gjTot !== null && b > 0 ? fDec((gjTot / b) * 1e6, 2) : "-"}</td>
                        </>
                      )}

                      {showCostCo2 && (
                        <>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{elecCost !== null && b > 0 ? fDec(elecCost / b, 2) : "-"}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{m.gasCostIdr != null && b > 0 ? fDec(m.gasCostIdr / b, 2) : "-"}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{m.waterCostIdr != null && b > 0 ? fDec(m.waterCostIdr / b, 2) : "-"}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2 font-bold">{fDec(m.costPerBottle, 2)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2 font-bold bg-rose-50/40 dark:bg-rose-950/20">{fInt(m.totalCostIdr)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2 text-rose-600 dark:text-rose-400">{fDec(fEmElec, 5)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fDec(co2Elec, 2)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2 text-rose-600 dark:text-rose-400">{fDec(fEmGas, 4)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fDec(co2Gas, 2)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2 font-bold bg-rose-50/40 dark:bg-rose-950/20">{fDec(co2Tot, 2)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fDec(ex.reduceTonCo2, 2, true)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2 text-rose-600 dark:text-rose-400">{fDec(ex.tarifSavingPv, 2)}</td>
                          <td className="border border-slate-200 dark:border-slate-800 px-2.5 py-2">{fInt(m.estimatedSavingCostIdr, true)}</td>
                        </>
                      )}

                      <td className="border border-slate-200 dark:border-slate-800 px-2 py-1.5 text-center font-sans space-x-1">
                        <button
                          type="button"
                          onClick={() => setManualModal({ open: true, year: m.year, month: m.monthIndex })}
                          className="px-2 py-1 rounded-md bg-sky-500/12 text-sky-700 dark:text-sky-300 text-[11px] font-bold hover:bg-sky-500/25 cursor-pointer"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteRow(m.year, m.monthIndex, m.monthLabel)}
                          className="px-2 py-1 rounded-md bg-rose-500/12 text-rose-700 dark:text-rose-300 text-[11px] font-bold hover:bg-rose-500/25 cursor-pointer"
                        >
                          Hapus
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      <BigDataManualInputModal
        open={manualModal.open}
        defaultYear={manualModal.year}
        defaultMonth={manualModal.month}
        dataset={dataset}
        onClose={() => setManualModal((p) => ({ ...p, open: false }))}
        onSaved={(next, msg) => {
          setDataset(next);
          setFeedback({ type: "success", text: msg });
        }}
      />
    </div>
  );
}
