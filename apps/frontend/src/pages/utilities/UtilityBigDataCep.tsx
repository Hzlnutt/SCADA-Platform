import { useEffect, useMemo, useRef, useState } from "react";
import { PageHeader } from "../../components/ui/PageHeader";
import { BigDataSubNav } from "../../components/big-data/BigDataSubNav";
import { BigDataCepModal } from "../../components/big-data/BigDataModals";
import {
  deleteProgramCepApi,
  downloadStyledBigDataExcelApi,
  fetchProgramCepApi,
  importProgramCepApi,
  parseProgramCepExcelFile,
  type BigDataCepItem
} from "../../data/bigDataDashboard1";
import { useAuthStore } from "../../store/auth.store";
import { isSeniorUnitHeadOrAdmin } from "../../utils/roles";

export default function UtilityBigDataCep() {
  const role = useAuthStore((s) => s.user?.role ?? "user");
  const canEdit = isSeniorUnitHeadOrAdmin(role);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [items, setItems] = useState<BigDataCepItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [importing, setImporting] = useState<boolean>(false);
  const [exporting, setExporting] = useState<boolean>(false);
  const [filterYear, setFilterYear] = useState<string>("all");
  const [search, setSearch] = useState<string>("");
  const [modalState, setModalState] = useState<{ open: boolean; editing: BigDataCepItem | null }>({
    open: false,
    editing: null
  });
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetchProgramCepApi()
      .then((rows) => {
        if (active) setItems(rows);
      })
      .catch((err: any) => {
        if (!active) return;
        setItems([]);
        setFeedback({
          type: "error",
          text: err?.message || "Gagal memuat data Program CEP dari database."
        });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const availableYears = useMemo(() => {
    const s = new Set<number>();
    for (const row of items) {
      if (row.year !== null && Number.isFinite(row.year)) s.add(row.year);
    }
    return Array.from(s).sort((a, b) => a - b);
  }, [items]);

  const visibleItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((row) => {
      if (filterYear !== "all") {
        if (filterYear === "none") {
          if (row.year !== null) return false;
        } else if (row.year !== Number(filterYear)) {
          return false;
        }
      }
      if (!q) return true;
      return (
        String(row.year ?? "").includes(q) ||
        row.machine.toLowerCase().includes(q) ||
        row.beforeText.toLowerCase().includes(q) ||
        row.afterText.toLowerCase().includes(q) ||
        row.resultText.toLowerCase().includes(q)
      );
    });
  }, [items, filterYear, search]);

  const handleImportExcel = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      setImporting(true);
      setFeedback(null);
      const parsed = await parseProgramCepExcelFile(file);
      if (parsed.items.length === 0) {
        setFeedback({
          type: "error",
          text: `Tidak ditemukan baris valid pada "${file.name}". Pastikan terdapat sheet "PROGRAM CEP" dengan kolom Tahun, Mesin, Before, After, dan Hasil.`
        });
        return;
      }
      const res = await importProgramCepApi({
        filename: file.name,
        items: parsed.items
      });
      setItems(res.items);
      setFeedback({
        type: "success",
        text: `Berhasil import ${res.importedCount} baris Program CEP dari "${file.name}" (sheet: ${parsed.sheetName}) ke database.`
      });
    } catch (err: any) {
      setFeedback({
        type: "error",
        text: err?.message || "Gagal mengimpor file Excel Program CEP."
      });
    } finally {
      setImporting(false);
    }
  };

  const handleDelete = async (item: BigDataCepItem) => {
    if (!window.confirm(`Hapus Program CEP "${item.machine}"${item.year ? ` (${item.year})` : ""}?`)) {
      return;
    }
    try {
      const next = await deleteProgramCepApi(item.id);
      setItems(next);
      setFeedback({
        type: "success",
        text: `Program CEP "${item.machine}" berhasil dihapus dari database.`
      });
    } catch (err: any) {
      setFeedback({
        type: "error",
        text: err?.message || "Gagal menghapus data Program CEP."
      });
    }
  };

  const handleExportExcel = async () => {
    try {
      setExporting(true);
      await downloadStyledBigDataExcelApi(
        filterYear !== "all" && filterYear !== "none" ? Number(filterYear) : undefined
      );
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
        <PageHeader
          title="Big Data Konsumsi Utilitas"
          description="Program CEP — Catatan Program Efisiensi Energi & Utilitas (Before, After & Hasil)"
        />

        <div className="flex flex-wrap items-center gap-2 pt-1">
          {canEdit && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xls,.csv"
                className="hidden"
                onChange={(e) => void handleImportExcel(e)}
              />
              <button
                type="button"
                onClick={() => setModalState({ open: true, editing: null })}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-[13px] font-bold shadow-sm transition cursor-pointer"
              >
                <span>+ Tambah Program CEP</span>
              </button>
              <button
                type="button"
                disabled={importing}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-[13px] font-bold shadow-sm disabled:opacity-50 transition cursor-pointer"
              >
                <span>{importing ? "Mengimpor..." : "Import Excel (.xlsx)"}</span>
              </button>
            </>
          )}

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

      {/* Uniform Navigation Tabs + Filter Bar */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <BigDataSubNav active="program-cep" canEditBigData={canEdit} />

        <div className="flex flex-wrap items-center gap-2.5">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari mesin / before / after / hasil..."
            className="w-56 max-w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2 text-xs sm:text-sm font-medium text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500/40"
          />

          <label
            htmlFor="cep-year-filter"
            className="text-xs sm:text-[13px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400"
          >
            Tahun:
          </label>
          <select
            id="cep-year-filter"
            value={filterYear}
            onChange={(e) => setFilterYear(e.target.value)}
            className="rounded-xl border border-sky-300 dark:border-sky-700 bg-sky-50/70 dark:bg-slate-800 px-3.5 py-2 font-mono text-sm font-extrabold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500/40 cursor-pointer"
          >
            <option value="all">Semua ({items.length})</option>
            {availableYears.map((yr) => (
              <option key={yr} value={String(yr)}>
                {yr} ({items.filter((i) => i.year === yr).length})
              </option>
            ))}
            {items.some((i) => i.year === null) && (
              <option value="none">Tanpa Tahun ({items.filter((i) => i.year === null).length})</option>
            )}
          </select>
        </div>
      </section>

      {/* Main PROGRAM CEP Table (Matching Excel Sheet PROGRAM CEP Layout) */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm sm:text-base font-extrabold uppercase tracking-wide text-slate-800 dark:text-slate-100">
            Daftar <span className="text-amber-600 dark:text-amber-400">PROGRAM CEP</span> ({visibleItems.length} item)
          </h3>
          {!canEdit && (
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              Mode baca (penambahan &amp; perubahan khusus Senior Unit Head &amp; Admin)
            </span>
          )}
        </div>

        <div className="overflow-x-auto scrollbar-thin rounded-xl border border-slate-300 dark:border-slate-700">
          <table className="w-full min-w-[880px] border-collapse text-left text-[13px] sm:text-sm">
            <thead>
              <tr className="bg-[#f4b084] dark:bg-amber-900/70 text-slate-950 dark:text-amber-50 font-extrabold text-center border-b border-slate-400 dark:border-slate-600">
                <th className="w-[84px] px-3 py-3 border-r border-slate-400/70 dark:border-slate-600">Tahun</th>
                <th className="w-[210px] px-3.5 py-3 border-r border-slate-400/70 dark:border-slate-600">Mesin</th>
                <th className="px-4 py-3 border-r border-slate-400/70 dark:border-slate-600">Before</th>
                <th className="px-4 py-3 border-r border-slate-400/70 dark:border-slate-600">After</th>
                <th className="w-[230px] px-3.5 py-3 border-r border-slate-400/70 dark:border-slate-600 last:border-r-0">Hasil</th>
                {canEdit && <th className="w-[122px] px-3 py-3">Aksi</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-slate-800 dark:text-slate-200">
              {loading ? (
                <tr>
                  <td colSpan={canEdit ? 6 : 5} className="p-10 text-center text-slate-500 dark:text-slate-400 font-semibold">
                    Memuat data Program CEP dari database...
                  </td>
                </tr>
              ) : visibleItems.length === 0 ? (
                <tr>
                  <td colSpan={canEdit ? 6 : 5} className="p-10 text-center text-slate-500 dark:text-slate-400 space-y-2">
                    <div className="font-bold text-slate-700 dark:text-slate-200">
                      {items.length === 0
                        ? "Belum ada data Program CEP di database."
                        : "Tidak ada data Program CEP yang cocok dengan filter."}
                    </div>
                    {items.length === 0 && canEdit && (
                      <div className="text-xs sm:text-sm">
                        Klik <strong>+ Tambah Program CEP</strong> untuk input manual atau <strong>Import Excel (.xlsx)</strong> dari sheet <code>PROGRAM CEP</code>.
                      </div>
                    )}
                  </td>
                </tr>
              ) : (
                visibleItems.map((row) => (
                  <tr
                    key={row.id}
                    className="align-middle hover:bg-sky-50/50 dark:hover:bg-slate-800/40 transition"
                  >
                    <td className="px-3 py-3 text-center font-mono font-extrabold text-slate-900 dark:text-white border-r border-slate-200 dark:border-slate-800 whitespace-nowrap">
                      {row.year ?? "-"}
                    </td>
                    <td className="px-3.5 py-3 font-bold text-slate-900 dark:text-slate-100 border-r border-slate-200 dark:border-slate-800 whitespace-pre-line leading-snug">
                      {row.machine}
                    </td>
                    <td className="px-4 py-3 text-slate-700 dark:text-slate-200 border-r border-slate-200 dark:border-slate-800 whitespace-pre-line leading-relaxed">
                      {row.beforeText || <span className="text-slate-400">-</span>}
                    </td>
                    <td className="px-4 py-3 text-slate-700 dark:text-slate-200 border-r border-slate-200 dark:border-slate-800 whitespace-pre-line leading-relaxed">
                      {row.afterText || <span className="text-slate-400">-</span>}
                    </td>
                    <td className="px-3.5 py-3 text-center font-semibold text-emerald-700 dark:text-emerald-300 border-r border-slate-200 dark:border-slate-800 last:border-r-0 whitespace-pre-line leading-snug">
                      {row.resultText || <span className="text-slate-400 font-normal">-</span>}
                    </td>
                    {canEdit && (
                      <td className="px-2.5 py-2.5 text-center whitespace-nowrap space-x-1.5">
                        <button
                          type="button"
                          onClick={() => setModalState({ open: true, editing: row })}
                          className="px-2.5 py-1 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 text-sky-700 dark:text-sky-300 text-xs font-bold transition cursor-pointer"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDelete(row)}
                          className="px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 dark:text-rose-300 text-xs font-bold transition cursor-pointer"
                        >
                          Hapus
                        </button>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {canEdit && (
        <BigDataCepModal
          open={modalState.open}
          editing={modalState.editing}
          onClose={() => setModalState({ open: false, editing: null })}
          onSaved={(nextItems, msg) => {
            setItems(nextItems);
            setFeedback({ type: "success", text: msg });
          }}
        />
      )}
    </div>
  );
}
