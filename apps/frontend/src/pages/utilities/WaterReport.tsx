import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { useTranslation } from "../../i18n/useTranslation";
import { ManualDataBadge, WaterSubNav } from "../../components/water/WaterShared";
import {
  formatIdInt,
  formatIdNum,
  WATER_DIST_LINE_DEFS,
  type WaterDistLineDef
} from "../../data/waterMockupData";
import {
  deleteWaterDistributionDaily,
  fetchWaterDistributionDaily,
  fetchWaterDistributionHistory,
  fetchWaterEnpiSettings,
  getWibMonthIso,
  getWibTodayIso,
  saveWaterDistributionDaily,
  saveWaterEnpiSettings,
  type WaterDailyEntryInput,
  type WaterHistoryDateSummary
} from "../../services/water.service";

interface LineFormRow {
  consumptionM3: string;
  flowLpm: string;
  flowM3h: string;
  notes: string;
}

type FormStateMap = Record<string, LineFormRow>;

function buildEmptyForm(): FormStateMap {
  const map: FormStateMap = {};
  for (const def of WATER_DIST_LINE_DEFS) {
    map[def.lineKey] = { consumptionM3: "", flowLpm: "", flowM3h: "", notes: "" };
  }
  return map;
}

function parseOptionalNumber(raw: string): number | null {
  const trimmed = raw.trim().replace(",", ".");
  if (!trimmed) return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) return null;
  return Number(n.toFixed(3));
}

function shiftIsoDate(dateIso: string, deltaDays: number): string {
  const [y, m, d] = dateIso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

export default function WaterReport() {
  const { language } = useTranslation();
  const isEn = language === "en";
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const enpiSectionRef = useRef<HTMLDivElement | null>(null);
  const [highlightEnpi, setHighlightEnpi] = useState(false);

  const initialDate = useMemo(() => {
    const q = searchParams.get("date");
    return q && /^\d{4}-\d{2}-\d{2}$/.test(q) ? q : getWibTodayIso();
  }, [searchParams]);

  // ── EnPI / EnB & Meter Calibration State ─────────────────────────────────
  const [enbSecInput, setEnbSecInput] = useState<string>("");
  const [targetSecInput, setTargetSecInput] = useState<string>("");
  const [meterCalDateInput, setMeterCalDateInput] = useState<string>("");
  const [meterCalNoteInput, setMeterCalNoteInput] = useState<string>("");
  const [baselinePeriodInput, setBaselinePeriodInput] = useState<string>("Jan – Des 2025 (12 bulan)");
  const [baselineMethodInput, setBaselineMethodInput] = useState<string>("Rata-rata tertimbang (SEC)");
  const [relevantVarsInput, setRelevantVarsInput] = useState<string>(
    "Jam operasi pompa, tekanan discharge, groundwater level, volume produksi"
  );
  const [reviewNotesInput, setReviewNotesInput] = useState<string>(
    "Dievaluasi minimal 1 kali/tahun atau bila ada perubahan signifikan."
  );
  const [enpiUpdatedMeta, setEnpiUpdatedMeta] = useState<{ by: string | null; at: string | null } | null>(null);
  const [loadingEnpi, setLoadingEnpi] = useState<boolean>(false);
  const [savingEnpi, setSavingEnpi] = useState<boolean>(false);
  const [enpiFeedback, setEnpiFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const [selectedDate, setSelectedDate] = useState<string>(initialDate);
  const [historyMonth, setHistoryMonth] = useState<string>(initialDate.slice(0, 7) || getWibMonthIso());
  const [formState, setFormState] = useState<FormStateMap>(() => buildEmptyForm());
  const [showFlowCols, setShowFlowCols] = useState<boolean>(false);
  const [loadingDaily, setLoadingDaily] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [deleting, setDeleting] = useState<boolean>(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState<boolean>(false);
  const [lastSavedMeta, setLastSavedMeta] = useState<{ enteredBy: string | null; updatedAt: string | null } | null>(
    null
  );
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [historyRows, setHistoryRows] = useState<WaterHistoryDateSummary[]>([]);
  const [loadingHistory, setLoadingHistory] = useState<boolean>(false);

  const factory2Defs = useMemo(() => WATER_DIST_LINE_DEFS.filter((d) => d.group === "factory2"), []);
  const factory1Defs = useMemo(() => WATER_DIST_LINE_DEFS.filter((d) => d.group === "factory1"), []);

  const loadDailyData = useCallback(async (dateIso: string) => {
    setLoadingDaily(true);
    setFeedback(null);
    try {
      const payload = await fetchWaterDistributionDaily(dateIso);
      const next = buildEmptyForm();
      let hasAnyFlow = false;
      let latestBy: string | null = null;
      let latestAt: string | null = null;

      for (const entry of payload.entries) {
        if (!next[entry.lineKey]) continue;
        next[entry.lineKey] = {
          consumptionM3: entry.consumptionM3 !== null ? String(entry.consumptionM3) : "",
          flowLpm: entry.flowLpm !== null ? String(entry.flowLpm) : "",
          flowM3h: entry.flowM3h !== null ? String(entry.flowM3h) : "",
          notes: entry.notes ?? ""
        };
        if (entry.flowLpm !== null || entry.flowM3h !== null) {
          hasAnyFlow = true;
        }
        if (entry.updatedAt && (!latestAt || entry.updatedAt > latestAt)) {
          latestAt = entry.updatedAt;
          latestBy = entry.enteredBy;
        }
      }
      setFormState(next);
      if (hasAnyFlow) setShowFlowCols(true);
      setLastSavedMeta(latestAt ? { enteredBy: latestBy, updatedAt: latestAt } : null);
    } catch (err: any) {
      setFeedback({
        type: "error",
        text: err?.message || (isEn ? "Failed to load daily report data." : "Gagal memuat data laporan harian.")
      });
    } finally {
      setLoadingDaily(false);
    }
  }, [isEn]);

  const loadHistory = useCallback(async (monthIso: string) => {
    setLoadingHistory(true);
    try {
      const rows = await fetchWaterDistributionHistory(monthIso);
      setHistoryRows(rows);
    } catch {
      setHistoryRows([]);
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  useEffect(() => {
    void loadDailyData(selectedDate);
  }, [selectedDate, loadDailyData]);

  useEffect(() => {
    void loadHistory(historyMonth);
  }, [historyMonth, loadHistory]);

  const loadEnpiConfig = useCallback(async () => {
    setLoadingEnpi(true);
    try {
      const cfg = await fetchWaterEnpiSettings();
      setEnbSecInput(cfg.enbSec !== null ? String(cfg.enbSec) : "");
      setTargetSecInput(cfg.targetSec !== null ? String(cfg.targetSec) : "");
      setMeterCalDateInput(cfg.meterCalibrationDate ?? "");
      setMeterCalNoteInput(cfg.meterCalibrationNote ?? "");
      setBaselinePeriodInput(cfg.baselinePeriod || "Jan – Des 2025 (12 bulan)");
      setBaselineMethodInput(cfg.baselineMethod || "Rata-rata tertimbang (SEC)");
      setRelevantVarsInput(
        cfg.relevantVariables || "Jam operasi pompa, tekanan discharge, groundwater level, volume produksi"
      );
      setReviewNotesInput(
        cfg.reviewNotes || "Dievaluasi minimal 1 kali/tahun atau bila ada perubahan signifikan."
      );
      setEnpiUpdatedMeta(cfg.updatedAt ? { by: cfg.updatedBy, at: cfg.updatedAt } : null);
    } catch {
      // keep form defaults
    } finally {
      setLoadingEnpi(false);
    }
  }, []);

  useEffect(() => {
    void loadEnpiConfig();
  }, [loadEnpiConfig]);

  // Auto-scroll smoothly when navigated with #enpi-config from EnPI/EnB edit icon
  useEffect(() => {
    if (location.hash === "#enpi-config" && enpiSectionRef.current) {
      setTimeout(() => {
        enpiSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
        setHighlightEnpi(true);
        setTimeout(() => setHighlightEnpi(false), 2600);
      }, 150);
    }
  }, [location.hash]);

  const handleSaveEnpiConfig = async () => {
    setSavingEnpi(true);
    setEnpiFeedback(null);
    try {
      const parsePositive = (raw: string): number | null => {
        const cleaned = raw.trim().replace(",", ".");
        if (!cleaned) return null;
        const n = Number(cleaned);
        return Number.isFinite(n) && n > 0 ? Number(n.toFixed(4)) : null;
      };

      const saved = await saveWaterEnpiSettings({
        enbSec: parsePositive(enbSecInput),
        targetSec: parsePositive(targetSecInput),
        meterCalibrationDate: meterCalDateInput.trim() || null,
        meterCalibrationNote: meterCalNoteInput.trim() || null,
        baselinePeriod: baselinePeriodInput.trim() || null,
        baselineMethod: baselineMethodInput.trim() || null,
        relevantVariables: relevantVarsInput.trim() || null,
        reviewNotes: reviewNotesInput.trim() || null
      });

      setEnbSecInput(saved.enbSec !== null ? String(saved.enbSec) : "");
      setTargetSecInput(saved.targetSec !== null ? String(saved.targetSec) : "");
      setMeterCalDateInput(saved.meterCalibrationDate ?? "");
      setMeterCalNoteInput(saved.meterCalibrationNote ?? "");
      setEnpiUpdatedMeta(saved.updatedAt ? { by: saved.updatedBy, at: saved.updatedAt } : null);
      setEnpiFeedback({
        type: "success",
        text: isEn
          ? "Saved EnPI/EnB & Meter Calibration settings! Changes are live on the EnPI/EnB dashboard."
          : "Pengaturan EnPI/EnB & Kalibrasi Meter berhasil disimpan! Nilai langsung aktif di halaman EnPI/EnB."
      });
    } catch (err: any) {
      setEnpiFeedback({
        type: "error",
        text: err?.message || (isEn ? "Failed to save EnPI/EnB settings." : "Gagal menyimpan pengaturan EnPI/EnB.")
      });
    } finally {
      setSavingEnpi(false);
    }
  };

  const handleDateChange = (nextDate: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) return;
    setSelectedDate(nextDate);
    setHistoryMonth(nextDate.slice(0, 7));
    setSearchParams({ date: nextDate }, { replace: true });
  };

  const updateField = (lineKey: string, field: keyof LineFormRow, value: string) => {
    setFormState((prev) => ({
      ...prev,
      [lineKey]: {
        ...prev[lineKey],
        [field]: value
      }
    }));
  };

  // Real-time preview calculations (identical formula to backend & Distribution page)
  const liveCalc = useMemo(() => {
    let totalM3 = 0;
    let hasConsumption = false;
    let f2M3 = 0;
    let hasF2 = false;
    let f1M3 = 0;
    let hasF1 = false;
    let filledCount = 0;

    const perLine: Record<string, { val: number | null; pct: number | null }> = {};

    for (const def of WATER_DIST_LINE_DEFS) {
      const row = formState[def.lineKey];
      const val = parseOptionalNumber(row?.consumptionM3 ?? "");
      const flowLpm = parseOptionalNumber(row?.flowLpm ?? "");
      const flowM3h = parseOptionalNumber(row?.flowM3h ?? "");

      if (val !== null) {
        hasConsumption = true;
        totalM3 += val;
        if (def.group === "factory2") {
          hasF2 = true;
          f2M3 += val;
        } else {
          hasF1 = true;
          f1M3 += val;
        }
      }
      if (val !== null || flowLpm !== null || flowM3h !== null) {
        filledCount += 1;
      }
      perLine[def.lineKey] = { val, pct: null };
    }

    if (totalM3 > 0) {
      for (const def of WATER_DIST_LINE_DEFS) {
        const entry = perLine[def.lineKey];
        if (entry.val !== null) {
          entry.pct = Number(((entry.val / totalM3) * 100).toFixed(2));
        }
      }
    }

    return {
      totalM3: hasConsumption ? Number(totalM3.toFixed(3)) : null,
      f2M3: hasF2 ? Number(f2M3.toFixed(3)) : null,
      f1M3: hasF1 ? Number(f1M3.toFixed(3)) : null,
      filledCount,
      perLine
    };
  }, [formState]);

  const handleSave = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const entries: WaterDailyEntryInput[] = WATER_DIST_LINE_DEFS.map((def) => {
        const row = formState[def.lineKey];
        return {
          lineKey: def.lineKey,
          consumptionM3: parseOptionalNumber(row?.consumptionM3 ?? ""),
          flowLpm: parseOptionalNumber(row?.flowLpm ?? ""),
          flowM3h: parseOptionalNumber(row?.flowM3h ?? ""),
          notes: row?.notes?.trim() ? row.notes.trim() : null
        };
      });

      const saved = await saveWaterDistributionDaily(selectedDate, entries);
      let latestBy: string | null = null;
      let latestAt: string | null = null;
      for (const e of saved.entries) {
        if (e.updatedAt && (!latestAt || e.updatedAt > latestAt)) {
          latestAt = e.updatedAt;
          latestBy = e.enteredBy;
        }
      }
      setLastSavedMeta(latestAt ? { enteredBy: latestBy, updatedAt: latestAt } : null);
      setFeedback({
        type: "success",
        text: isEn
          ? `Saved water distribution report for ${selectedDate} (${saved.filledCount} lines recorded). Distribution dashboard updated automatically.`
          : `Laporan distribusi air tanggal ${selectedDate} berhasil disimpan (${saved.filledCount} jalur terisi). Halaman Distribusi Air otomatis terupdate.`
      });
      await loadHistory(historyMonth);
    } catch (err: any) {
      setFeedback({
        type: "error",
        text: err?.message || (isEn ? "Failed to save report." : "Gagal menyimpan laporan.")
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteDate = async () => {
    setDeleting(true);
    setFeedback(null);
    try {
      await deleteWaterDistributionDaily(selectedDate);
      setFormState(buildEmptyForm());
      setLastSavedMeta(null);
      setConfirmDeleteOpen(false);
      setFeedback({
        type: "success",
        text: isEn
          ? `Deleted all manual inputs for ${selectedDate}.`
          : `Seluruh data input tanggal ${selectedDate} telah dihapus.`
      });
      await loadHistory(historyMonth);
    } catch (err: any) {
      setFeedback({
        type: "error",
        text: err?.message || (isEn ? "Failed to delete date entries." : "Gagal menghapus data tanggal tersebut.")
      });
    } finally {
      setDeleting(false);
    }
  };

  const handleExportHistoryCsv = () => {
    if (historyRows.length === 0) return;
    const headers = [
      "Tanggal",
      "Jalur Terisi",
      "Factory 2 (m3)",
      "Factory 1 (m3)",
      "Total Konsumsi (m3)",
      "Diinput Oleh",
      "Terakhir Diperbarui"
    ];
    const lines = [
      headers.join(","),
      ...historyRows.map((r) =>
        [
          r.date,
          `${r.filledCount}/15`,
          r.factory2M3 !== null ? r.factory2M3 : "",
          r.factory1M3 !== null ? r.factory1M3 : "",
          r.totalM3 !== null ? r.totalM3 : "",
          `"${(r.enteredBy || "").replace(/"/g, '""')}"`,
          r.updatedAt ? new Date(r.updatedAt).toLocaleString("id-ID") : ""
        ].join(",")
      )
    ];
    const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `water-distribution-report-${historyMonth}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const renderGroupRows = (defs: WaterDistLineDef[], groupTitle: string, badgeTone: "sky" | "emerald") => (
    <>
      <tr className="bg-[#eef6ff]/90 dark:bg-slate-900/90">
        <td
          colSpan={showFlowCols ? 8 : 6}
          className="py-2 px-3 text-[11px] font-extrabold uppercase tracking-wider text-[#002b5c] dark:text-slate-200 border-y border-[#acd3ff]/70 dark:border-slate-800"
        >
          <span
            className={`inline-block w-2 h-2 rounded-full mr-2 ${
              badgeTone === "sky" ? "bg-[#1f6fb5]" : "bg-emerald-500"
            }`}
          />
          {groupTitle}
        </td>
      </tr>
      {defs.map((def) => {
        const row = formState[def.lineKey] ?? { consumptionM3: "", flowLpm: "", flowM3h: "", notes: "" };
        const calc = liveCalc.perLine[def.lineKey];
        const liters = calc?.val !== null && calc?.val !== undefined ? Math.round(calc.val * 1000) : null;

        return (
          <tr
            key={def.lineKey}
            className="border-b border-slate-100 dark:border-slate-800/70 hover:bg-[#f8fbff]/80 dark:hover:bg-slate-900/40"
          >
            <td className="py-2 px-2 text-center font-mono text-xs text-[#47729f] dark:text-slate-400">
              {def.no}
            </td>
            <td className="py-2 px-2.5 whitespace-nowrap">
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-xs shrink-0" style={{ backgroundColor: def.color }} />
                <span className="font-extrabold text-xs text-[#002b5c] dark:text-slate-100">{def.label}</span>
              </div>
            </td>
            <td className="py-2 px-2">
              <input
                type="number"
                min="0"
                step="any"
                inputMode="decimal"
                placeholder="-"
                value={row.consumptionM3}
                onChange={(e) => updateField(def.lineKey, "consumptionM3", e.target.value)}
                className="w-32 rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-right font-mono text-xs font-extrabold text-[#002b5c] dark:text-white focus:border-[#1f6fb5] focus:outline-none focus:ring-2 focus:ring-sky-400/30"
              />
            </td>
            <td className="py-2 px-2 text-right font-mono text-[11px] font-semibold text-[#47729f] dark:text-slate-400 whitespace-nowrap">
              {liters !== null ? `${formatIdInt(liters)} L` : "-"}
            </td>
            {showFlowCols && (
              <>
                <td className="py-2 px-2">
                  <input
                    type="number"
                    min="0"
                    step="any"
                    inputMode="decimal"
                    placeholder="-"
                    value={row.flowLpm}
                    onChange={(e) => updateField(def.lineKey, "flowLpm", e.target.value)}
                    className="w-24 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/80 px-2 py-1.5 text-right font-mono text-xs font-semibold text-[#002b5c] dark:text-slate-200 focus:border-[#1f6fb5] focus:outline-none"
                  />
                </td>
                <td className="py-2 px-2">
                  <input
                    type="number"
                    min="0"
                    step="any"
                    inputMode="decimal"
                    placeholder="-"
                    value={row.flowM3h}
                    onChange={(e) => updateField(def.lineKey, "flowM3h", e.target.value)}
                    className="w-24 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/80 px-2 py-1.5 text-right font-mono text-xs font-semibold text-[#002b5c] dark:text-slate-200 focus:border-[#1f6fb5] focus:outline-none"
                  />
                </td>
              </>
            )}
            <td className="py-2 px-2 text-right font-mono text-xs font-extrabold text-[#1f6fb5] dark:text-sky-400 whitespace-nowrap">
              {calc?.pct !== null && calc?.pct !== undefined ? `${formatIdNum(calc.pct, 1)}%` : "-"}
            </td>
            <td className="py-2 px-2">
              <input
                type="text"
                maxLength={200}
                placeholder={isEn ? "Optional note..." : "Catatan opsional..."}
                value={row.notes}
                onChange={(e) => updateField(def.lineKey, "notes", e.target.value)}
                className="w-full min-w-[140px] rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70 px-2.5 py-1.5 text-xs text-[#002b5c] dark:text-slate-200 focus:border-[#1f6fb5] focus:outline-none"
              />
            </td>
          </tr>
        );
      })}
    </>
  );

  return (
    <div className="space-y-4 pb-6">
      <WaterSubNav active="report" />

      {/* ═══════════ HEADER BANNER ═══════════ */}
      <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 px-4 py-3.5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-9 h-9 rounded-xl bg-emerald-500/12 border border-emerald-400/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
              </svg>
            </span>
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-extrabold text-[#002b5c] dark:text-slate-100 tracking-tight">
                {isEn ? "WATER DISTRIBUTION REPORT (INPUT)" : "LAPORAN KONSUMSI DISTRIBUSI AIR"}
              </h1>
              <p className="text-[11px] sm:text-xs font-medium text-[#47729f] dark:text-slate-400">
                {isEn
                  ? "Manual daily consumption entry per distribution line (populates the 'Distribution Consumption (Today)' card on Water Distribution)"
                  : "Input konsumsi harian per jalur distribusi air (mengisi tabel 'Konsumsi Distribusi (Hari Ini)' pada halaman Distribusi Air)"}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <ManualDataBadge />
            <Link
              to="/air/enpi-enb"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-extrabold bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:hover:bg-emerald-500/25 text-emerald-700 dark:text-emerald-300 border border-emerald-400/50 dark:border-emerald-500/35 transition"
            >
              <span>←</span>
              <span>{isEn ? "View EnPI/EnB" : "Lihat EnPI/EnB"}</span>
            </Link>
            <Link
              to="/air/distribusi"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-extrabold bg-[#e8f3ff] hover:bg-[#d6e9ff] dark:bg-sky-500/15 dark:hover:bg-sky-500/25 text-[#1f6fb5] dark:text-sky-300 border border-[#acd3ff] dark:border-sky-500/30 transition"
            >
              <span>←</span>
              <span>{isEn ? "View Water Distribution" : "Lihat Distribusi Air"}</span>
            </Link>
          </div>
        </div>
      </div>

      {/* ═══════════ LIVE PREVIEW KPI STRIP ═══════════ */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm">
          <div className="text-[11px] font-bold text-[#47729f] dark:text-slate-400">
            {isEn ? `Total Consumption (${selectedDate})` : `Total Konsumsi (${selectedDate})`}
          </div>
          <div className="mt-1 text-xl font-extrabold font-mono text-[#002b5c] dark:text-white">
            {liveCalc.totalM3 !== null ? `${formatIdNum(liveCalc.totalM3, 1)} m³` : "-"}
          </div>
          <div className="mt-0.5 text-[11px] font-mono font-bold text-emerald-600 dark:text-emerald-400">
            {liveCalc.totalM3 !== null ? `${formatIdInt(liveCalc.totalM3 * 1000)} L` : "-"}
          </div>
        </div>

        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm">
          <div className="text-[11px] font-bold text-[#47729f] dark:text-slate-400">
            {isEn ? "Factory 2 Subtotal (8 Lines)" : "Subtotal Factory 2 (8 Jalur)"}
          </div>
          <div className="mt-1 text-xl font-extrabold font-mono text-[#1f6fb5] dark:text-sky-400">
            {liveCalc.f2M3 !== null ? `${formatIdNum(liveCalc.f2M3, 1)} m³` : "-"}
          </div>
          <div className="mt-0.5 text-[10.5px] font-medium text-[#47729f] dark:text-slate-400">
            Multimedia, Hydrant, Sanitari, Softener, CSR, RW-1.3
          </div>
        </div>

        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm">
          <div className="text-[11px] font-bold text-[#47729f] dark:text-slate-400">
            {isEn ? "Factory 1 Subtotal (7 Lines)" : "Subtotal Factory 1 (7 Jalur)"}
          </div>
          <div className="mt-1 text-xl font-extrabold font-mono text-emerald-600 dark:text-emerald-400">
            {liveCalc.f1M3 !== null ? `${formatIdNum(liveCalc.f1M3, 1)} m³` : "-"}
          </div>
          <div className="mt-0.5 text-[10.5px] font-medium text-[#47729f] dark:text-slate-400">
            WFIU1-3, Sanitari F1, Hydrant F1, RW-2
          </div>
        </div>

        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-3.5 shadow-sm">
          <div className="text-[11px] font-bold text-[#47729f] dark:text-slate-400">
            {isEn ? "Lines Filled" : "Jalur Terisi"}
          </div>
          <div className="mt-1 text-xl font-extrabold font-mono text-[#002b5c] dark:text-white">
            {liveCalc.filledCount} <span className="text-xs font-bold text-[#47729f]">/ 15</span>
          </div>
          <div className="mt-0.5 text-[10.5px] font-medium text-[#47729f] dark:text-slate-400 truncate">
            {lastSavedMeta?.updatedAt
              ? `${isEn ? "Saved by" : "Disimpan"} ${lastSavedMeta.enteredBy || "-"}`
              : isEn
                ? "Empty cells display '-' on dashboard"
                : "Kolom kosong tampil '-' di dashboard"}
          </div>
        </div>
      </section>

      {/* ═══════════ INPUT FORM CARD ═══════════ */}
      <section className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden">
        {/* Toolbar */}
        <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-xs font-extrabold text-[#002b5c] dark:text-slate-200">
              {isEn ? "Report Date:" : "Tanggal Laporan:"}
            </label>
            <div className="inline-flex items-center gap-1">
              <button
                type="button"
                onClick={() => handleDateChange(shiftIsoDate(selectedDate, -1))}
                className="px-2 py-1.5 rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold text-[#002b5c] dark:text-slate-200 hover:bg-[#e8f3ff] dark:hover:bg-slate-800 cursor-pointer"
                title={isEn ? "Previous Day" : "Hari Sebelumnya"}
              >
                ‹
              </button>
              <input
                type="date"
                value={selectedDate}
                onChange={(e) => handleDateChange(e.target.value)}
                className="rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono font-bold text-[#002b5c] dark:text-white focus:border-[#1f6fb5] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => handleDateChange(shiftIsoDate(selectedDate, 1))}
                className="px-2 py-1.5 rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold text-[#002b5c] dark:text-slate-200 hover:bg-[#e8f3ff] dark:hover:bg-slate-800 cursor-pointer"
                title={isEn ? "Next Day" : "Hari Berikutnya"}
              >
                ›
              </button>
              <button
                type="button"
                onClick={() => handleDateChange(getWibTodayIso())}
                className="ml-1 px-2.5 py-1.5 rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold text-[#1f6fb5] dark:text-sky-400 hover:bg-[#e8f3ff] dark:hover:bg-slate-800 cursor-pointer"
              >
                {isEn ? "Today" : "Hari Ini"}
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold text-[#47729f] dark:text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={showFlowCols}
                onChange={(e) => setShowFlowCols(e.target.checked)}
                className="rounded accent-[#1f6fb5]"
              />
              <span>{isEn ? "Optional Flow (L/min & m³/h)" : "Kolom Flow Opsional (L/min & m³/h)"}</span>
            </label>

            <button
              type="button"
              onClick={() => setConfirmDeleteOpen(true)}
              disabled={saving || deleting || (!lastSavedMeta && liveCalc.filledCount === 0)}
              className="px-3 py-1.5 rounded-lg text-xs font-extrabold border border-rose-300 dark:border-rose-800/70 bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/30 dark:hover:bg-rose-950/60 text-rose-700 dark:text-rose-300 disabled:opacity-40 cursor-pointer transition"
            >
              {isEn ? "Clear Date" : "Hapus Tanggal Ini"}
            </button>

            <button
              type="button"
              onClick={handleSave}
              disabled={saving || loadingDaily}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-extrabold bg-[#1f6fb5] hover:bg-[#185a96] text-white shadow-xs disabled:opacity-50 cursor-pointer transition"
            >
              {saving ? (
                <span>{isEn ? "Saving..." : "Menyimpan..."}</span>
              ) : (
                <span>{isEn ? "Save Report" : "Simpan Laporan"}</span>
              )}
            </button>
          </div>
        </div>

        {/* Feedback Banner */}
        {feedback && (
          <div
            className={`px-4 py-2.5 text-xs font-bold border-b flex items-center justify-between gap-2 ${
              feedback.type === "success"
                ? "bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60"
                : "bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 border-rose-200 dark:border-rose-800/60"
            }`}
          >
            <span>{feedback.text}</span>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="opacity-70 hover:opacity-100 cursor-pointer"
            >
              ✕
            </button>
          </div>
        )}

        {/* Input Table */}
        <div className="p-3 sm:p-4">
          {loadingDaily ? (
            <div className="py-12 text-center text-xs font-bold text-[#47729f] dark:text-slate-400">
              {isEn ? "Loading report data..." : "Memuat data laporan..."}
            </div>
          ) : (
            <div className="overflow-x-auto scrollbar-thin">
              <table className="w-full min-w-[680px] text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[#acd3ff] dark:border-slate-800 text-[11px] font-extrabold text-[#47729f] dark:text-slate-400">
                    <th className="py-2.5 px-2 text-center w-10">No</th>
                    <th className="py-2.5 px-2.5">{isEn ? "Distribution Line" : "Jalur Distribusi"}</th>
                    <th className="py-2.5 px-2 text-left">
                      {isEn ? "Daily Consumption (m³)" : "Konsumsi Harian (m³)"}
                    </th>
                    <th className="py-2.5 px-2 text-right">{isEn ? "Liters (L)" : "Liter (L)"}</th>
                    {showFlowCols && (
                      <>
                        <th className="py-2.5 px-2 text-left">Flow (L/min)</th>
                        <th className="py-2.5 px-2 text-left">Flow (m³/h)</th>
                      </>
                    )}
                    <th className="py-2.5 px-2 text-right">% Total</th>
                    <th className="py-2.5 px-2">{isEn ? "Notes (Optional)" : "Catatan (Opsional)"}</th>
                  </tr>
                </thead>
                <tbody>
                  {renderGroupRows(
                    factory2Defs,
                    isEn
                      ? "Factory 2 — Main Distribution Lines (8 Lines incl. RW-1.3)"
                      : "Factory 2 — Jalur Distribusi Utama (8 Jalur termasuk RW-1.3)",
                    "sky"
                  )}
                  {renderGroupRows(
                    factory1Defs,
                    isEn
                      ? "Factory 1 — Sub-Distribution Lines after Flowmeter (7 Lines incl. RW-2)"
                      : "Factory 1 — Sub-Jalur setelah Flowmeter (7 Jalur termasuk RW-2)",
                    "emerald"
                  )}
                </tbody>
                <tfoot>
                  <tr className="bg-[#1f6fb5] dark:bg-sky-900/75 text-white font-extrabold">
                    <td colSpan={2} className="py-2.5 px-3 rounded-bl-lg">
                      {isEn ? "Total Distribution Consumption" : "Total Konsumsi Distribusi"}
                    </td>
                    <td className="py-2.5 px-2 font-mono text-sm">
                      {liveCalc.totalM3 !== null ? `${formatIdNum(liveCalc.totalM3, 1)} m³` : "-"}
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono">
                      {liveCalc.totalM3 !== null ? `${formatIdInt(liveCalc.totalM3 * 1000)} L` : "-"}
                    </td>
                    {showFlowCols && (
                      <>
                        <td className="py-2.5 px-2 text-center font-mono opacity-80">-</td>
                        <td className="py-2.5 px-2 text-center font-mono opacity-80">-</td>
                      </>
                    )}
                    <td className="py-2.5 px-2 text-right font-mono">
                      {liveCalc.totalM3 !== null && liveCalc.totalM3 > 0 ? "100,0%" : "-"}
                    </td>
                    <td className="py-2.5 px-2 rounded-br-lg text-[11px] font-semibold opacity-85">
                      {liveCalc.filledCount}/15 {isEn ? "lines filled" : "jalur terisi"}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}

          {/* Bottom Save CTA */}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100 dark:border-slate-800/70">
            <p className="text-[11px] font-medium text-[#47729f] dark:text-slate-400">
              {isEn
                ? "Tip: Leave unmeasured lines blank — they will automatically show '-' on Water Distribution while % Total recalculates from entered values."
                : "Tips: Kosongkan jalur yang belum ada pengukuran — otomatis tampil '-' di halaman Distribusi Air, sedangkan % Total dihitung otomatis dari jalur yang diisi."}
            </p>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving || loadingDaily}
              className="px-5 py-2 rounded-lg text-xs font-extrabold bg-[#1f6fb5] hover:bg-[#185a96] text-white shadow-sm disabled:opacity-50 cursor-pointer transition"
            >
              {saving
                ? isEn
                  ? "Saving..."
                  : "Menyimpan..."
                : isEn
                  ? `Save Report (${selectedDate})`
                  : `Simpan Laporan (${selectedDate})`}
            </button>
          </div>
        </div>
      </section>

      {/* ═══════════ NEW SECTION: INPUT PENGATURAN EnPI / EnB & KALIBRASI METER ═══════════ */}
      <div
        id="enpi-config"
        ref={enpiSectionRef}
        className={`rounded-xl border bg-white dark:bg-slate-950 shadow-sm overflow-hidden transition-all duration-300 scroll-mt-4 ${
          highlightEnpi
            ? "border-[#1f6fb5] ring-2 ring-sky-400/50 dark:border-sky-400"
            : "border-[#acd3ff] dark:border-slate-800"
        }`}
      >
        <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-8 h-8 rounded-lg bg-amber-500/15 border border-amber-400/40 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                <circle cx="12" cy="12" r="8" />
                <circle cx="12" cy="12" r="3" />
                <path strokeLinecap="round" d="M12 2v3M12 19v3M2 12h3M19 12h3" />
              </svg>
            </span>
            <div className="min-w-0">
              <h2 className="text-xs sm:text-sm font-extrabold uppercase tracking-wide text-[#002b5c] dark:text-slate-100">
                {isEn
                  ? "EnPI / EnB Baseline, Target SEC & Meter Calibration Input"
                  : "Input Energy Baseline (EnB), Target SEC & Kalibrasi Meter"}
              </h2>
              <p className="text-[11px] font-medium text-[#47729f] dark:text-slate-400">
                {isEn
                  ? "Values entered here directly populate the Energy Baseline (EnB), Target SEC, reference lines, and Meter Calibration fields on the EnPI/EnB sub-page."
                  : "Nilai yang diisi di sini otomatis tampil pada card Energy Baseline (EnB), Target SEC, garis acuan grafik, dan Kalibrasi Meter di sub-page EnPI/EnB."}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {enpiUpdatedMeta?.at && (
              <span className="text-[10.5px] font-semibold text-[#47729f] dark:text-slate-400">
                {isEn ? "Updated by" : "Diperbarui"}: <strong>{enpiUpdatedMeta.by || "-"}</strong>
              </span>
            )}
            <button
              type="button"
              onClick={handleSaveEnpiConfig}
              disabled={savingEnpi || loadingEnpi}
              className="px-4 py-1.5 rounded-lg text-xs font-extrabold bg-[#1f6fb5] hover:bg-[#185a96] text-white shadow-xs disabled:opacity-50 cursor-pointer transition"
            >
              {savingEnpi
                ? isEn
                  ? "Saving..."
                  : "Menyimpan..."
                : isEn
                  ? "Save EnPI/EnB Settings"
                  : "Simpan Pengaturan EnPI/EnB"}
            </button>
          </div>
        </div>

        {enpiFeedback && (
          <div
            className={`px-4 py-2.5 text-xs font-bold border-b flex items-center justify-between gap-2 ${
              enpiFeedback.type === "success"
                ? "bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800/60"
                : "bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-300 border-rose-200 dark:border-rose-800/60"
            }`}
          >
            <span>{enpiFeedback.text}</span>
            <button
              type="button"
              onClick={() => setEnpiFeedback(null)}
              className="opacity-70 hover:opacity-100 cursor-pointer"
            >
              ✕
            </button>
          </div>
        )}

        <div className="p-4 space-y-4">
          {loadingEnpi ? (
            <div className="py-8 text-center text-xs font-bold text-[#47729f] dark:text-slate-400">
              {isEn ? "Loading EnPI/EnB settings..." : "Memuat pengaturan EnPI/EnB..."}
            </div>
          ) : (
            <>
              {/* Primary 3 User Inputs: Energy Baseline (EnB), Target SEC, Kalibrasi Meter */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                <div className="rounded-xl border border-amber-300/80 dark:border-amber-700/50 bg-amber-50/45 dark:bg-amber-950/20 p-3">
                  <label className="block text-[11px] font-extrabold text-amber-800 dark:text-amber-300 mb-1">
                    Energy Baseline (EnB) <span className="font-mono font-bold">(kWh/m³)</span>
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.001"
                    inputMode="decimal"
                    placeholder="cth: 0.620"
                    value={enbSecInput}
                    onChange={(e) => setEnbSecInput(e.target.value)}
                    className="w-full rounded-lg border border-amber-300 dark:border-amber-700/70 bg-white dark:bg-slate-900 px-3 py-2 font-mono text-sm font-extrabold text-[#002b5c] dark:text-white focus:border-[#1f6fb5] focus:outline-none"
                  />
                  <p className="mt-1 text-[10px] font-medium text-[#47729f] dark:text-slate-400">
                    {isEn ? "Baseline reference line on EnPI charts" : "Garis acuan baseline (kuning) di grafik EnPI"}
                  </p>
                </div>

                <div className="rounded-xl border border-cyan-300/80 dark:border-cyan-700/50 bg-cyan-50/45 dark:bg-cyan-950/20 p-3">
                  <label className="block text-[11px] font-extrabold text-cyan-800 dark:text-cyan-300 mb-1">
                    Target SEC <span className="font-mono font-bold">(kWh/m³)</span>
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.001"
                    inputMode="decimal"
                    placeholder="cth: 0.560"
                    value={targetSecInput}
                    onChange={(e) => setTargetSecInput(e.target.value)}
                    className="w-full rounded-lg border border-cyan-300 dark:border-cyan-700/70 bg-white dark:bg-slate-900 px-3 py-2 font-mono text-sm font-extrabold text-[#002b5c] dark:text-white focus:border-[#1f6fb5] focus:outline-none"
                  />
                  <p className="mt-1 text-[10px] font-medium text-[#47729f] dark:text-slate-400">
                    {isEn ? "Target reference line on EnPI charts" : "Garis target SEC (biru) di grafik EnPI"}
                  </p>
                </div>

                <div className="rounded-xl border border-emerald-300/80 dark:border-emerald-700/50 bg-emerald-50/45 dark:bg-emerald-950/20 p-3">
                  <label className="block text-[11px] font-extrabold text-emerald-800 dark:text-emerald-300 mb-1">
                    {isEn ? "Last Meter Calibration Date" : "Tanggal Kalibrasi Meter Terakhir"}
                  </label>
                  <input
                    type="date"
                    value={meterCalDateInput}
                    onChange={(e) => setMeterCalDateInput(e.target.value)}
                    className="w-full rounded-lg border border-emerald-300 dark:border-emerald-700/70 bg-white dark:bg-slate-900 px-3 py-2 font-mono text-xs font-extrabold text-[#002b5c] dark:text-white focus:border-[#1f6fb5] focus:outline-none"
                  />
                  <p className="mt-1 text-[10px] font-medium text-[#47729f] dark:text-slate-400">
                    {isEn ? "Displayed in Status Data & Instrumen" : "Tampil pada card Status Data & Instrumen"}
                  </p>
                </div>

                <div className="rounded-xl border border-[#acd3ff]/80 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/50 p-3">
                  <label className="block text-[11px] font-extrabold text-[#002b5c] dark:text-slate-200 mb-1">
                    {isEn ? "Calibration Note / Cert No." : "Keterangan Kalibrasi (Opsional)"}
                  </label>
                  <input
                    type="text"
                    maxLength={200}
                    placeholder={isEn ? "e.g. Verified by Lab / Next Sep 2027" : "cth: Sertifikat Lab / Valid s/d Sep 2027"}
                    value={meterCalNoteInput}
                    onChange={(e) => setMeterCalNoteInput(e.target.value)}
                    className="w-full rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-[#002b5c] dark:text-white focus:border-[#1f6fb5] focus:outline-none"
                  />
                  <p className="mt-1 text-[10px] font-medium text-[#47729f] dark:text-slate-400">
                    {isEn ? "Optional certificate or technician note" : "Catatan tambahan kalibrasi meter"}
                  </p>
                </div>
              </div>

              {/* Additional EnB ISO 50001 Metadata Fields */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800/70">
                <div>
                  <label className="block text-[11px] font-bold text-[#47729f] dark:text-slate-400 mb-1">
                    {isEn ? "Baseline Period" : "Periode Baseline"}
                  </label>
                  <input
                    type="text"
                    maxLength={120}
                    value={baselinePeriodInput}
                    onChange={(e) => setBaselinePeriodInput(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-[#002b5c] dark:text-slate-100 focus:border-[#1f6fb5] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-[#47729f] dark:text-slate-400 mb-1">
                    {isEn ? "Determination Method" : "Metode Penetapan"}
                  </label>
                  <input
                    type="text"
                    maxLength={160}
                    value={baselineMethodInput}
                    onChange={(e) => setBaselineMethodInput(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-[#002b5c] dark:text-slate-100 focus:border-[#1f6fb5] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-[#47729f] dark:text-slate-400 mb-1">
                    {isEn ? "Relevant Variables / Normalization" : "Variabel Relevan / Normalisasi"}
                  </label>
                  <input
                    type="text"
                    maxLength={350}
                    value={relevantVarsInput}
                    onChange={(e) => setRelevantVarsInput(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-[#002b5c] dark:text-slate-100 focus:border-[#1f6fb5] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-[#47729f] dark:text-slate-400 mb-1">
                    {isEn ? "Review Notes" : "Catatan Review"}
                  </label>
                  <input
                    type="text"
                    maxLength={350}
                    value={reviewNotesInput}
                    onChange={(e) => setReviewNotesInput(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold text-[#002b5c] dark:text-slate-100 focus:border-[#1f6fb5] focus:outline-none"
                  />
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* ═══════════ MONTHLY REPORT HISTORY LOG ═══════════ */}
      <section className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden">
        <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-xs sm:text-sm font-extrabold uppercase tracking-wide text-[#002b5c] dark:text-slate-100">
              {isEn ? "Submitted Report History" : "Riwayat Laporan Tersimpan"}
            </h2>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#e8f3ff] dark:bg-slate-800 text-[#1f6fb5] dark:text-sky-300">
              {historyRows.length} {isEn ? "days" : "hari"}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="month"
              value={historyMonth}
              onChange={(e) => setHistoryMonth(e.target.value)}
              className="rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs font-mono font-bold text-[#002b5c] dark:text-white focus:border-[#1f6fb5] focus:outline-none"
            />
            <button
              type="button"
              onClick={handleExportHistoryCsv}
              disabled={historyRows.length === 0}
              className="px-3 py-1 rounded-lg text-xs font-extrabold border border-emerald-400/60 bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/40 dark:hover:bg-emerald-950/70 text-emerald-700 dark:text-emerald-300 disabled:opacity-40 cursor-pointer transition"
            >
              Export CSV
            </button>
          </div>
        </div>

        <div className="p-3 sm:p-4">
          {loadingHistory ? (
            <div className="py-8 text-center text-xs font-semibold text-[#47729f] dark:text-slate-400">
              {isEn ? "Loading history..." : "Memuat riwayat..."}
            </div>
          ) : historyRows.length === 0 ? (
            <div className="py-8 text-center text-xs font-semibold text-[#47729f] dark:text-slate-400">
              {isEn
                ? `No manual water distribution reports saved for ${historyMonth} yet.`
                : `Belum ada laporan konsumsi distribusi air yang tersimpan untuk bulan ${historyMonth}.`}
            </div>
          ) : (
            <div className="overflow-x-auto scrollbar-thin">
              <table className="w-full min-w-[640px] text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[#acd3ff]/60 dark:border-slate-800 text-[10.5px] font-bold text-[#47729f] dark:text-slate-400">
                    <th className="py-2 px-2.5">{isEn ? "Date" : "Tanggal"}</th>
                    <th className="py-2 px-2 text-center">{isEn ? "Lines Filled" : "Jalur Terisi"}</th>
                    <th className="py-2 px-2 text-right">Factory 2 (m³)</th>
                    <th className="py-2 px-2 text-right">Factory 1 (m³)</th>
                    <th className="py-2 px-2 text-right">{isEn ? "Total (m³)" : "Total (m³)"}</th>
                    <th className="py-2 px-2">{isEn ? "Entered By" : "Diinput Oleh"}</th>
                    <th className="py-2 px-2 text-right">{isEn ? "Action" : "Aksi"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {historyRows.map((row) => (
                    <tr
                      key={row.date}
                      className={`hover:bg-[#f8fbff] dark:hover:bg-slate-900/50 ${
                        row.date === selectedDate ? "bg-[#e8f3ff]/60 dark:bg-sky-950/30" : ""
                      }`}
                    >
                      <td className="py-2 px-2.5 font-mono font-extrabold text-[#002b5c] dark:text-slate-100 whitespace-nowrap">
                        {row.date}
                      </td>
                      <td className="py-2 px-2 text-center font-mono font-bold text-[#47729f] dark:text-slate-300">
                        {row.filledCount} / 15
                      </td>
                      <td className="py-2 px-2 text-right font-mono font-bold text-[#1f6fb5] dark:text-sky-400">
                        {row.factory2M3 !== null ? formatIdNum(row.factory2M3, 1) : "-"}
                      </td>
                      <td className="py-2 px-2 text-right font-mono font-bold text-emerald-600 dark:text-emerald-400">
                        {row.factory1M3 !== null ? formatIdNum(row.factory1M3, 1) : "-"}
                      </td>
                      <td className="py-2 px-2 text-right font-mono font-extrabold text-[#002b5c] dark:text-white">
                        {row.totalM3 !== null ? formatIdNum(row.totalM3, 1) : "-"}
                      </td>
                      <td className="py-2 px-2 text-[#47729f] dark:text-slate-300 whitespace-nowrap">
                        {row.enteredBy || "-"}
                      </td>
                      <td className="py-2 px-2 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => handleDateChange(row.date)}
                          className="px-2.5 py-1 rounded-md text-[11px] font-extrabold bg-[#e8f3ff] hover:bg-[#d6e9ff] dark:bg-sky-500/15 dark:hover:bg-sky-500/25 text-[#1f6fb5] dark:text-sky-300 cursor-pointer transition"
                        >
                          {row.date === selectedDate
                            ? isEn
                              ? "Editing"
                              : "Sedang Diedit"
                            : isEn
                              ? "Open / Edit"
                              : "Buka / Edit"}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {/* ═══════════ DELETE CONFIRMATION MODAL ═══════════ */}
      {confirmDeleteOpen && typeof document !== "undefined" && createPortal(
        <div
          className="fixed inset-0 z-[9990] m-0 flex items-center justify-center bg-slate-950/60 backdrop-blur-md p-3 sm:p-6"
          onClick={() => setConfirmDeleteOpen(false)}
        >
          <div
            className="relative w-[420px] max-w-full max-h-[90vh] overflow-y-auto rounded-2xl border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-900 p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-sm font-extrabold text-[#002b5c] dark:text-white">
              {isEn ? "Delete Report Entries?" : "Hapus Data Laporan?"}
            </h3>
            <p className="mt-2 text-xs text-[#47729f] dark:text-slate-300 leading-relaxed">
              {isEn
                ? `All manual distribution inputs for ${selectedDate} will be permanently deleted. Empty values will display as '-' on Water Distribution.`
                : `Seluruh data input distribusi air untuk tanggal ${selectedDate} akan dihapus permanen. Data yang kosong akan tampil '-' di halaman Distribusi Air.`}
            </p>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteOpen(false)}
                className="px-3.5 py-1.5 rounded-lg text-xs font-bold bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                {isEn ? "Cancel" : "Batal"}
              </button>
              <button
                type="button"
                onClick={handleDeleteDate}
                disabled={deleting}
                className="px-3.5 py-1.5 rounded-lg text-xs font-extrabold bg-rose-600 hover:bg-rose-700 text-white disabled:opacity-50 cursor-pointer"
              >
                {deleting ? (isEn ? "Deleting..." : "Menghapus...") : isEn ? "Yes, Delete" : "Ya, Hapus"}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
