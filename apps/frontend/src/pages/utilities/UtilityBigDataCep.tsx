import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PageHeader } from "../../components/ui/PageHeader";
import { BigDataSubNav } from "../../components/big-data/BigDataSubNav";
import { BigDataUnlockModal } from "../../components/big-data/BigDataModals";
import {
  downloadStyledBigDataExcelApi,
  fetchProgramCepApi,
  importProgramCepApi,
  parseProgramCepExcelFile,
  saveProgramCepBatchApi,
  type BigDataCepItem
} from "../../data/bigDataDashboard1";
import { useAuthStore } from "../../store/auth.store";
import { useBigDataEditStore } from "../../store/bigDataEdit.store";
import { isSeniorUnitHeadOrAdmin } from "../../utils/roles";

type CepField = "year" | "machine" | "beforeText" | "afterText" | "resultText";

interface CepGridRow {
  uid: string;
  id: number | null;
  dirty: boolean;
  year: number | null;
  machine: string;
  beforeText: string;
  afterText: string;
  resultText: string;
}

interface CellCoord {
  r: number;
  c: number;
}

const CEP_COLS: Array<{
  field: CepField;
  label: string;
  widthClass: string;
  multiline?: boolean;
  align?: "left" | "center";
}> = [
  { field: "year", label: "Tahun", widthClass: "w-[90px]", align: "center" },
  { field: "machine", label: "Mesin", widthClass: "w-[220px]", multiline: true, align: "left" },
  { field: "beforeText", label: "Before", widthClass: "min-w-[240px]", multiline: true, align: "left" },
  { field: "afterText", label: "After", widthClass: "min-w-[260px]", multiline: true, align: "left" },
  { field: "resultText", label: "Hasil", widthClass: "w-[230px]", multiline: true, align: "center" }
];

function toCepGridRow(item: BigDataCepItem): CepGridRow {
  return {
    uid: `db_${item.id}`,
    id: item.id,
    dirty: false,
    year: item.year,
    machine: item.machine ?? "",
    beforeText: item.beforeText ?? "",
    afterText: item.afterText ?? "",
    resultText: item.resultText ?? ""
  };
}

function getCepCellStr(row: CepGridRow, field: CepField): string {
  if (field === "year") return row.year !== null && Number.isFinite(row.year) ? String(row.year) : "";
  return row[field] ?? "";
}

function applyCepField(row: CepGridRow, field: CepField, raw: string): CepGridRow {
  if (field === "year") {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === "-") return { ...row, year: null, dirty: true };
    const n = Number(trimmed);
    if (Number.isFinite(n) && n >= 2000 && n <= 2100) {
      return { ...row, year: Math.round(n), dirty: true };
    }
    return row;
  }
  return { ...row, [field]: raw, dirty: true };
}

export default function UtilityBigDataCep() {
  const role = useAuthStore((s) => s.user?.role ?? "user");
  const canEdit = isSeniorUnitHeadOrAdmin(role);

  const editingEnabled = useBigDataEditStore((s) => s.editingEnabled);
  const unlockEditing = useBigDataEditStore((s) => s.unlock);
  const lockEditing = useBigDataEditStore((s) => s.lock);
  const setCepDraft = useBigDataEditStore((s) => s.setCepDraft);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const seqRef = useRef(1);

  const [serverItems, setServerItems] = useState<BigDataCepItem[]>([]);
  const [rows, setRows] = useState<CepGridRow[]>([]);
  const [deletedIds, setDeletedIds] = useState<number[]>([]);
  const [undoStack, setUndoStack] = useState<CepGridRow[][]>([]);

  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [importing, setImporting] = useState<boolean>(false);
  const [exporting, setExporting] = useState<boolean>(false);
  const [unlockModalOpen, setUnlockModalOpen] = useState<boolean>(false);
  const [filterYear, setFilterYear] = useState<string>("all");
  const [search, setSearch] = useState<string>("");
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const [anchor, setAnchor] = useState<CellCoord | null>(null);
  const [focusCell, setFocusCell] = useState<CellCoord | null>(null);
  const [editingCell, setEditingCell] = useState<CellCoord | null>(null);
  const [draftVal, setDraftVal] = useState<string>("");
  const [isSelectingRange, setIsSelectingRange] = useState(false);
  const [fillSource, setFillSource] = useState<CellCoord | null>(null);
  const [fillTarget, setFillTarget] = useState<CellCoord | null>(null);

  const hydrate = useCallback(
    (items: BigDataCepItem[], preserveActiveDraft = false) => {
      setServerItems(items);
      const savedDraft = preserveActiveDraft ? useBigDataEditStore.getState().cepDraft : null;
      if (preserveActiveDraft && useBigDataEditStore.getState().editingEnabled && savedDraft) {
        setRows(savedDraft.rows as CepGridRow[]);
        setDeletedIds(savedDraft.deletedIds);
      } else {
        setRows(items.map(toCepGridRow));
        setDeletedIds([]);
        setCepDraft(null);
      }
      setUndoStack([]);
      setEditingCell(null);
    },
    [setCepDraft]
  );

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetchProgramCepApi()
      .then((data) => {
        if (active) hydrate(data, true);
      })
      .catch((err: any) => {
        if (!active) return;
        hydrate([], true);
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
  }, [hydrate]);

  const isUnlocked = canEdit && editingEnabled;
  const dirtyCount = useMemo(
    () => rows.filter((r) => r.dirty).length + deletedIds.length,
    [rows, deletedIds]
  );

  useEffect(() => {
    if (!isUnlocked || loading) return;
    if (dirtyCount > 0) {
      setCepDraft({ rows, deletedIds });
    } else {
      setCepDraft(null);
    }
  }, [isUnlocked, loading, dirtyCount, rows, deletedIds, setCepDraft]);

  useEffect(() => {
    if (!isUnlocked) {
      setEditingCell(null);
      setAnchor(null);
      setFocusCell(null);
      setFillSource(null);
      setFillTarget(null);
    }
  }, [isUnlocked]);

  useEffect(() => {
    if (editingCell && editorRef.current) {
      editorRef.current.focus();
    }
  }, [editingCell]);

  const availableYears = useMemo(() => {
    const s = new Set<number>();
    for (const r of rows) {
      if (r.year !== null && Number.isFinite(r.year)) s.add(r.year);
    }
    return Array.from(s).sort((a, b) => a - b);
  }, [rows]);

  const visibleRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((row) => {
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
  }, [rows, filterYear, search]);

  const selectionRange = useMemo(() => {
    if (!anchor) return null;
    const end = focusCell ?? anchor;
    return {
      r1: Math.min(anchor.r, end.r),
      r2: Math.max(anchor.r, end.r),
      c1: Math.min(anchor.c, end.c),
      c2: Math.max(anchor.c, end.c)
    };
  }, [anchor, focusCell]);

  const fillPreviewRange = useMemo(() => {
    if (!fillSource || !fillTarget) return null;
    if (fillTarget.r === fillSource.r) return null;
    return {
      r1: Math.min(fillSource.r, fillTarget.r),
      r2: Math.max(fillSource.r, fillTarget.r),
      c: fillSource.c
    };
  }, [fillSource, fillTarget]);

  const pushUndo = useCallback((snap: CepGridRow[]) => {
    setUndoStack((prev) => [...prev.slice(-39), snap.map((r) => ({ ...r }))]);
  }, []);

  const handleUndo = useCallback(() => {
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      setRows(prev[prev.length - 1]);
      return prev.slice(0, -1);
    });
  }, []);

  const commitEditor = useCallback(
    (coord: CellCoord, val: string) => {
      const target = visibleRows[coord.r];
      const col = CEP_COLS[coord.c];
      setEditingCell(null);
      if (!target || !col) return;
      if (val === getCepCellStr(target, col.field)) return;
      pushUndo(rows);
      setRows((prev) => prev.map((r) => (r.uid === target.uid ? applyCepField(r, col.field, val) : r)));
    },
    [visibleRows, rows, pushUndo]
  );

  // Finalize drag selection or fill-handle copy-down
  useEffect(() => {
    if (!isSelectingRange && !fillSource) return;
    const onUp = () => {
      if (fillSource && fillPreviewRange) {
        const srcRow = visibleRows[fillSource.r];
        const col = CEP_COLS[fillSource.c];
        if (srcRow && col) {
          const srcStr = getCepCellStr(srcRow, col.field);
          const targetUids = new Set<string>();
          for (let r = fillPreviewRange.r1; r <= fillPreviewRange.r2; r++) {
            if (r === fillSource.r) continue;
            if (visibleRows[r]) targetUids.add(visibleRows[r].uid);
          }
          if (targetUids.size > 0) {
            pushUndo(rows);
            setRows((prev) =>
              prev.map((row) => (targetUids.has(row.uid) ? applyCepField(row, col.field, srcStr) : row))
            );
            setAnchor({ r: fillPreviewRange.r1, c: fillSource.c });
            setFocusCell({ r: fillPreviewRange.r2, c: fillSource.c });
          }
        }
      }
      setIsSelectingRange(false);
      setFillSource(null);
      setFillTarget(null);
    };
    window.addEventListener("mouseup", onUp);
    return () => window.removeEventListener("mouseup", onUp);
  }, [isSelectingRange, fillSource, fillPreviewRange, visibleRows, rows, pushUndo]);

  const handleAutoFillDownToEnd = (coord: CellCoord) => {
    const srcRow = visibleRows[coord.r];
    const col = CEP_COLS[coord.c];
    if (!srcRow || !col || coord.r >= visibleRows.length - 1) return;
    const srcStr = getCepCellStr(srcRow, col.field);
    const uids = new Set<string>();
    for (let r = coord.r + 1; r < visibleRows.length; r++) uids.add(visibleRows[r].uid);
    pushUndo(rows);
    setRows((prev) => prev.map((row) => (uids.has(row.uid) ? applyCepField(row, col.field, srcStr) : row)));
    setAnchor(coord);
    setFocusCell({ r: visibleRows.length - 1, c: coord.c });
  };

  const handleKeyDown = async (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!isUnlocked || editingCell || !anchor) return;
    const isCtrl = e.ctrlKey || e.metaKey;

    if (isCtrl && e.key.toLowerCase() === "z") {
      e.preventDefault();
      handleUndo();
      return;
    }

    if (isCtrl && e.key.toLowerCase() === "c" && selectionRange) {
      e.preventDefault();
      const lines: string[] = [];
      for (let r = selectionRange.r1; r <= selectionRange.r2; r++) {
        const row = visibleRows[r];
        if (!row) continue;
        const vals: string[] = [];
        for (let c = selectionRange.c1; c <= selectionRange.c2; c++) {
          const raw = getCepCellStr(row, CEP_COLS[c].field);
          vals.push(raw.includes("\n") || raw.includes("\t") ? `"${raw.replace(/"/g, '""')}"` : raw);
        }
        lines.push(vals.join("\t"));
      }
      try {
        await navigator.clipboard.writeText(lines.join("\n"));
      } catch {
        // ignore
      }
      return;
    }

    if (isCtrl && e.key.toLowerCase() === "d" && selectionRange && selectionRange.r2 > selectionRange.r1) {
      e.preventDefault();
      const topRow = visibleRows[selectionRange.r1];
      if (!topRow) return;
      const opsByUid = new Map<string, Array<{ field: CepField; val: string }>>();
      for (let c = selectionRange.c1; c <= selectionRange.c2; c++) {
        const field = CEP_COLS[c].field;
        const val = getCepCellStr(topRow, field);
        for (let r = selectionRange.r1 + 1; r <= selectionRange.r2; r++) {
          const target = visibleRows[r];
          if (!target) continue;
          const arr = opsByUid.get(target.uid) ?? [];
          arr.push({ field, val });
          opsByUid.set(target.uid, arr);
        }
      }
      if (opsByUid.size > 0) {
        pushUndo(rows);
        setRows((prev) =>
          prev.map((row) => {
            const ops = opsByUid.get(row.uid);
            return ops ? ops.reduce((acc, op) => applyCepField(acc, op.field, op.val), row) : row;
          })
        );
      }
      return;
    }

    if (e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const base = e.shiftKey ? (focusCell ?? anchor) : anchor;
      const nr = Math.max(0, Math.min(visibleRows.length - 1, base.r + (e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0)));
      const nc = Math.max(0, Math.min(CEP_COLS.length - 1, base.c + (e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0)));
      if (e.shiftKey) setFocusCell({ r: nr, c: nc });
      else {
        setAnchor({ r: nr, c: nc });
        setFocusCell({ r: nr, c: nc });
      }
      return;
    }

    if (e.key === "Enter" || e.key === "F2") {
      e.preventDefault();
      const target = visibleRows[anchor.r];
      if (!target) return;
      setEditingCell(anchor);
      setDraftVal(getCepCellStr(target, CEP_COLS[anchor.c].field));
      return;
    }

    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      if (!selectionRange) return;
      const opsByUid = new Map<string, CepField[]>();
      for (let r = selectionRange.r1; r <= selectionRange.r2; r++) {
        const target = visibleRows[r];
        if (!target) continue;
        for (let c = selectionRange.c1; c <= selectionRange.c2; c++) {
          const arr = opsByUid.get(target.uid) ?? [];
          arr.push(CEP_COLS[c].field);
          opsByUid.set(target.uid, arr);
        }
      }
      if (opsByUid.size > 0) {
        pushUndo(rows);
        setRows((prev) =>
          prev.map((row) => {
            const fields = opsByUid.get(row.uid);
            return fields ? fields.reduce((acc, f) => applyCepField(acc, f, ""), row) : row;
          })
        );
      }
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    if (!isUnlocked || editingCell || !anchor) return;
    const text = e.clipboardData.getData("text/plain");
    if (!text) return;
    e.preventDefault();
    const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n$/, "").split("\n");
    const matrix = lines.map((l) => l.split("\t"));
    const isSingle = matrix.length === 1 && matrix[0].length === 1;
    const opsByUid = new Map<string, Array<{ field: CepField; val: string }>>();

    if (isSingle && selectionRange) {
      for (let r = selectionRange.r1; r <= selectionRange.r2; r++) {
        const target = visibleRows[r];
        if (!target) continue;
        for (let c = selectionRange.c1; c <= selectionRange.c2; c++) {
          const arr = opsByUid.get(target.uid) ?? [];
          arr.push({ field: CEP_COLS[c].field, val: matrix[0][0] });
          opsByUid.set(target.uid, arr);
        }
      }
    } else {
      for (let dr = 0; dr < matrix.length; dr++) {
        const target = visibleRows[anchor.r + dr];
        if (!target) break;
        for (let dc = 0; dc < matrix[dr].length; dc++) {
          const col = CEP_COLS[anchor.c + dc];
          if (!col) break;
          const arr = opsByUid.get(target.uid) ?? [];
          arr.push({ field: col.field, val: matrix[dr][dc] });
          opsByUid.set(target.uid, arr);
        }
      }
    }
    if (opsByUid.size > 0) {
      pushUndo(rows);
      setRows((prev) =>
        prev.map((row) => {
          const ops = opsByUid.get(row.uid);
          return ops ? ops.reduce((acc, op) => applyCepField(acc, op.field, op.val), row) : row;
        })
      );
    }
  };

  const handleAddRow = () => {
    pushUndo(rows);
    const defaultYr =
      filterYear !== "all" && filterYear !== "none"
        ? Number(filterYear)
        : rows.length > 0 && rows[rows.length - 1].year
          ? rows[rows.length - 1].year
          : new Date().getFullYear();
    const created: CepGridRow = {
      uid: `new_${seqRef.current++}`,
      id: null,
      dirty: true,
      year: defaultYr,
      machine: "",
      beforeText: "",
      afterText: "",
      resultText: ""
    };
    setRows((prev) => [...prev, created]);
    setSearch("");
  };

  const handleDeleteRow = (row: CepGridRow) => {
    pushUndo(rows);
    setRows((prev) => prev.filter((r) => r.uid !== row.uid));
    if (row.id !== null) {
      setDeletedIds((prev) => (prev.includes(row.id!) ? prev : [...prev, row.id!]));
    }
    setEditingCell(null);
  };

  const persistChanges = async (lockAfterSave: boolean) => {
    let working = rows;
    if (editingCell) {
      const target = visibleRows[editingCell.r];
      const col = CEP_COLS[editingCell.c];
      if (target && col && draftVal !== getCepCellStr(target, col.field)) {
        working = working.map((r) => (r.uid === target.uid ? applyCepField(r, col.field, draftVal) : r));
        setRows(working);
      }
      setEditingCell(null);
    }

    const dirtyItems = working
      .map((r, idx) => ({ row: r, sortOrder: idx + 1 }))
      .filter(({ row }) => row.dirty && (row.machine.trim() || row.beforeText.trim() || row.afterText.trim() || row.resultText.trim()));

    if (dirtyItems.length === 0 && deletedIds.length === 0) {
      if (lockAfterSave) {
        hydrate(serverItems);
        lockEditing();
        setFeedback({ type: "success", text: "Mode edit dikunci kembali." });
      }
      return;
    }

    try {
      setSaving(true);
      setFeedback(null);
      const res = await saveProgramCepBatchApi({
        items: dirtyItems.map(({ row, sortOrder }) => ({
          id: row.id,
          year: row.year,
          machine: row.machine.trim() || "-",
          beforeText: row.beforeText.trim(),
          afterText: row.afterText.trim(),
          resultText: row.resultText.trim(),
          sortOrder
        })),
        deletedIds
      });
      hydrate(res.items);
      if (lockAfterSave) lockEditing();
      setFeedback({
        type: "success",
        text: `Perubahan Program CEP tersimpan (${res.savedCount} disimpan, ${res.deletedCount} dihapus).${lockAfterSave ? " Mode edit telah dikunci." : ""}`
      });
    } catch (err: any) {
      setFeedback({
        type: "error",
        text: err?.message || "Gagal menyimpan perubahan Program CEP ke database."
      });
    } finally {
      setSaving(false);
    }
  };

  const handleCancelAndLock = () => {
    if (dirtyCount > 0 && !window.confirm(`Buang ${dirtyCount} perubahan Program CEP yang belum disimpan dan kunci mode edit?`)) {
      return;
    }
    hydrate(serverItems);
    lockEditing();
  };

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
      hydrate(res.items);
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
              {!isUnlocked ? (
                <button
                  type="button"
                  onClick={() => setUnlockModalOpen(true)}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-[13px] font-extrabold shadow-sm transition cursor-pointer"
                >
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.3">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z" />
                  </svg>
                  <span>Enable Editing</span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={importing || saving}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-[13px] font-bold shadow-sm disabled:opacity-50 transition cursor-pointer"
                  >
                    <span>{importing ? "Mengimpor..." : "Import Excel (.xlsx)"}</span>
                  </button>

                  {dirtyCount > 0 && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void persistChanges(false)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl border border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 text-emerald-700 dark:text-emerald-300 text-[13px] font-bold disabled:opacity-50 transition cursor-pointer"
                    >
                      <span>{saving ? "Menyimpan..." : `Simpan (${dirtyCount})`}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void persistChanges(true)}
                    className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-[13px] font-extrabold shadow-sm disabled:opacity-50 transition cursor-pointer"
                  >
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
                    </svg>
                    <span>{saving ? "Menyimpan..." : "Done / Konfirmasi"}</span>
                  </button>

                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleCancelAndLock}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-rose-50 hover:border-rose-300 hover:text-rose-700 text-slate-700 dark:text-slate-200 text-[13px] font-bold transition cursor-pointer"
                  >
                    <span>Batal</span>
                  </button>
                </>
              )}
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
            <option value="all">Semua ({rows.length})</option>
            {availableYears.map((yr) => (
              <option key={yr} value={String(yr)}>
                {yr} ({rows.filter((i) => i.year === yr).length})
              </option>
            ))}
            {rows.some((i) => i.year === null) && (
              <option value="none">Tanpa Tahun ({rows.filter((i) => i.year === null).length})</option>
            )}
          </select>
        </div>
      </section>

      {/* Main Inline Excel-like PROGRAM CEP Table */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <h3 className="text-sm sm:text-base font-extrabold uppercase tracking-wide text-slate-800 dark:text-slate-100">
              Daftar <span className="text-amber-600 dark:text-amber-400">PROGRAM CEP</span> ({visibleRows.length} item)
            </h3>
            {canEdit &&
              (isUnlocked ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-[11px] font-extrabold text-emerald-700 dark:text-emerald-300">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                  Editing Aktif{dirtyCount > 0 ? ` • ${dirtyCount} belum disimpan` : ""}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                  Terkunci (Read-Only)
                </span>
              ))}
          </div>

          {isUnlocked ? (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleAddRow}
                className="px-3 py-1.5 rounded-lg border border-sky-300 bg-sky-50 hover:bg-sky-100 text-sky-800 dark:border-sky-700 dark:bg-sky-950/40 dark:text-sky-300 text-xs font-bold transition cursor-pointer"
              >
                + Tambah Baris
              </button>
              {undoStack.length > 0 && (
                <button
                  type="button"
                  onClick={handleUndo}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  ↺ Undo
                </button>
              )}
              <span className="text-xs text-slate-500 dark:text-slate-400">
                Klik 2× untuk edit • Tarik kotak biru untuk copy ke bawah • Ctrl+Enter selesai edit multi-baris
              </span>
            </div>
          ) : !canEdit ? (
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              Mode baca (perubahan khusus Senior Unit Head &amp; Admin)
            </span>
          ) : (
            <span className="text-xs text-slate-500 dark:text-slate-400">
              Klik Enable Editing untuk mengubah / menambah baris langsung di tabel
            </span>
          )}
        </div>

        <div
          ref={gridRef}
          tabIndex={isUnlocked ? 0 : -1}
          onKeyDown={(e) => void handleKeyDown(e)}
          onPaste={handlePaste}
          className={`overflow-x-auto scrollbar-thin rounded-xl border border-slate-300 dark:border-slate-700 focus:outline-none ${
            isUnlocked ? "select-none" : ""
          }`}
        >
          <table className="w-full min-w-[880px] border-collapse text-left text-[13px] sm:text-sm">
            <thead>
              <tr className="bg-[#f4b084] dark:bg-amber-900/70 text-slate-950 dark:text-amber-50 font-extrabold text-center border-b border-slate-400 dark:border-slate-600">
                {CEP_COLS.map((col) => (
                  <th
                    key={col.field}
                    className={`${col.widthClass} px-3.5 py-3 border-r border-slate-400/70 dark:border-slate-600 last:border-r-0`}
                  >
                    {col.label}
                  </th>
                ))}
                {isUnlocked && <th className="w-[82px] px-2.5 py-3">Hapus</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-slate-800 dark:text-slate-200">
              {loading ? (
                <tr>
                  <td colSpan={CEP_COLS.length + (isUnlocked ? 1 : 0)} className="p-10 text-center text-slate-500 dark:text-slate-400 font-semibold">
                    Memuat data Program CEP dari database...
                  </td>
                </tr>
              ) : visibleRows.length === 0 ? (
                <tr>
                  <td colSpan={CEP_COLS.length + (isUnlocked ? 1 : 0)} className="p-10 text-center text-slate-500 dark:text-slate-400 space-y-1.5">
                    <div className="font-bold text-slate-700 dark:text-slate-200">
                      {rows.length === 0
                        ? "Belum ada data Program CEP di database."
                        : "Tidak ada data Program CEP yang cocok dengan filter."}
                    </div>
                    {rows.length === 0 && canEdit && (
                      <div className="text-xs sm:text-sm">
                        {isUnlocked ? (
                          <>
                            Klik <strong>+ Tambah Baris</strong> untuk mengetik langsung di tabel atau{" "}
                            <strong>Import Excel (.xlsx)</strong>.
                          </>
                        ) : (
                          <>
                            Klik <strong>Enable Editing</strong> di kanan atas untuk mulai mengisi data langsung di tabel atau import Excel.
                          </>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              ) : (
                visibleRows.map((row, rIdx) => (
                  <tr
                    key={row.uid}
                    className={`align-middle transition ${
                      row.dirty
                        ? "bg-amber-50/40 dark:bg-amber-950/15"
                        : "hover:bg-sky-50/40 dark:hover:bg-slate-800/40"
                    }`}
                  >
                    {CEP_COLS.map((col, cIdx) => {
                      const isAnchor = isUnlocked && anchor?.r === rIdx && anchor?.c === cIdx;
                      const isEditing = isUnlocked && editingCell?.r === rIdx && editingCell?.c === cIdx;
                      const isInRange =
                        isUnlocked &&
                        selectionRange !== null &&
                        rIdx >= selectionRange.r1 &&
                        rIdx <= selectionRange.r2 &&
                        cIdx >= selectionRange.c1 &&
                        cIdx <= selectionRange.c2;
                      const isInFill =
                        isUnlocked &&
                        fillPreviewRange !== null &&
                        fillPreviewRange.c === cIdx &&
                        rIdx >= fillPreviewRange.r1 &&
                        rIdx <= fillPreviewRange.r2 &&
                        fillSource?.r !== rIdx;
                      const showHandle =
                        isUnlocked &&
                        !isEditing &&
                        selectionRange !== null &&
                        selectionRange.r1 === selectionRange.r2 &&
                        selectionRange.c1 === selectionRange.c2 &&
                        selectionRange.r1 === rIdx &&
                        selectionRange.c1 === cIdx;

                      const displayVal = getCepCellStr(row, col.field);
                      const cellStyle =
                        col.field === "year"
                          ? "font-mono font-extrabold text-center text-slate-900 dark:text-white whitespace-nowrap"
                          : col.field === "machine"
                            ? "font-bold text-slate-900 dark:text-slate-100 whitespace-pre-line leading-snug"
                            : col.field === "resultText"
                              ? "text-center font-semibold text-emerald-700 dark:text-emerald-300 whitespace-pre-line leading-snug"
                              : "text-slate-700 dark:text-slate-200 whitespace-pre-line leading-relaxed";

                      return (
                        <td
                          key={col.field}
                          onMouseDown={(e) => {
                            if (!isUnlocked || isEditing || e.button !== 0) return;
                            if (editingCell) commitEditor(editingCell, draftVal);
                            if (e.shiftKey && anchor) setFocusCell({ r: rIdx, c: cIdx });
                            else {
                              setAnchor({ r: rIdx, c: cIdx });
                              setFocusCell({ r: rIdx, c: cIdx });
                              setIsSelectingRange(true);
                            }
                            gridRef.current?.focus({ preventScroll: true });
                          }}
                          onMouseEnter={() => {
                            if (!isUnlocked) return;
                            if (fillSource) setFillTarget({ r: rIdx, c: cIdx });
                            else if (isSelectingRange) setFocusCell({ r: rIdx, c: cIdx });
                          }}
                          onDoubleClick={() => {
                            if (!isUnlocked) return;
                            setAnchor({ r: rIdx, c: cIdx });
                            setFocusCell({ r: rIdx, c: cIdx });
                            setEditingCell({ r: rIdx, c: cIdx });
                            setDraftVal(displayVal);
                          }}
                          className={`relative border-r border-slate-200 dark:border-slate-800 last:border-r-0 ${
                            isEditing ? "p-1" : "px-3.5 py-3"
                          } ${cellStyle} ${isUnlocked ? "cursor-cell" : ""} ${
                            isInFill
                              ? "!bg-sky-200/70 dark:!bg-sky-800/50 outline-dashed outline-1 outline-sky-600 -outline-offset-1"
                              : isAnchor
                                ? "!bg-sky-100/75 dark:!bg-sky-900/40 ring-2 ring-inset ring-sky-600"
                                : isInRange
                                  ? "!bg-sky-100/50 dark:!bg-sky-900/25"
                                  : ""
                          }`}
                        >
                          {isEditing ? (
                            col.multiline ? (
                              <textarea
                                ref={(el) => {
                                  editorRef.current = el;
                                }}
                                rows={Math.max(3, displayVal.split("\n").length + 1)}
                                value={draftVal}
                                onChange={(e) => setDraftVal(e.target.value)}
                                onBlur={() => commitEditor({ r: rIdx, c: cIdx }, draftVal)}
                                onKeyDown={(e) => {
                                  e.stopPropagation();
                                  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                                    e.preventDefault();
                                    commitEditor({ r: rIdx, c: cIdx }, draftVal);
                                    gridRef.current?.focus({ preventScroll: true });
                                  } else if (e.key === "Tab") {
                                    e.preventDefault();
                                    commitEditor({ r: rIdx, c: cIdx }, draftVal);
                                    const nextC = Math.max(0, Math.min(CEP_COLS.length - 1, cIdx + (e.shiftKey ? -1 : 1)));
                                    setAnchor({ r: rIdx, c: nextC });
                                    setFocusCell({ r: rIdx, c: nextC });
                                    gridRef.current?.focus({ preventScroll: true });
                                  } else if (e.key === "Escape") {
                                    e.preventDefault();
                                    setEditingCell(null);
                                    gridRef.current?.focus({ preventScroll: true });
                                  }
                                }}
                                className="w-full rounded-lg border-2 border-sky-600 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs sm:text-sm font-normal text-left text-slate-900 dark:text-white focus:outline-none select-text"
                              />
                            ) : (
                              <input
                                ref={(el) => {
                                  editorRef.current = el;
                                }}
                                type="text"
                                value={draftVal}
                                onChange={(e) => setDraftVal(e.target.value)}
                                onBlur={() => commitEditor({ r: rIdx, c: cIdx }, draftVal)}
                                onKeyDown={(e) => {
                                  e.stopPropagation();
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    commitEditor({ r: rIdx, c: cIdx }, draftVal);
                                    gridRef.current?.focus({ preventScroll: true });
                                  } else if (e.key === "Escape") {
                                    e.preventDefault();
                                    setEditingCell(null);
                                    gridRef.current?.focus({ preventScroll: true });
                                  }
                                }}
                                className="w-full rounded-lg border-2 border-sky-600 bg-white dark:bg-slate-800 px-2 py-1.5 font-mono text-sm font-bold text-center text-slate-900 dark:text-white focus:outline-none select-text"
                              />
                            )
                          ) : (
                            <>
                              {cIdx === 0 && row.dirty && (
                                <span
                                  title="Belum disimpan"
                                  className="inline-block w-1.5 h-1.5 rounded-full bg-amber-500 mr-1 align-middle"
                                />
                              )}
                              {displayVal || <span className="text-slate-400 font-normal">-</span>}
                            </>
                          )}

                          {showHandle && (
                            <span
                              title="Tarik ke bawah/atas untuk copy-paste nilai, atau klik 2× untuk isi sampai akhir"
                              onMouseDown={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                setFillSource({ r: rIdx, c: cIdx });
                                setFillTarget({ r: rIdx, c: cIdx });
                              }}
                              onDoubleClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                handleAutoFillDownToEnd({ r: rIdx, c: cIdx });
                              }}
                              className="absolute -right-[4px] -bottom-[4px] z-30 w-[9px] h-[9px] bg-sky-600 border border-white rounded-[1px] cursor-crosshair shadow-xs hover:scale-125 transition-transform"
                            />
                          )}
                        </td>
                      );
                    })}

                    {isUnlocked && (
                      <td className="px-2 py-2 text-center">
                        <button
                          type="button"
                          onClick={() => handleDeleteRow(row)}
                          className="px-2 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 dark:text-rose-300 text-xs font-bold transition cursor-pointer"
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
        <BigDataUnlockModal
          open={unlockModalOpen}
          onClose={() => setUnlockModalOpen(false)}
          onUnlocked={(actor) => {
            unlockEditing(actor);
            setFeedback({
              type: "success",
              text: "Mode edit aktif. Klik 2× sel untuk edit, tarik kotak biru pojok kanan bawah sel untuk copy ke bawah, lalu klik Done / Konfirmasi saat selesai."
            });
          }}
        />
      )}
    </div>
  );
}
