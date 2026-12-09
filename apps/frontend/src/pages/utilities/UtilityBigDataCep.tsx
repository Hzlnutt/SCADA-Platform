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
import {
  copyTextSafe,
  extractClipboardMatrix,
  formatTsvMatrix,
  isExternalEditableTarget,
  resolvePasteDimensions
} from "../../utils/excelClipboard";

type CepField = "year" | "machine" | "beforeText" | "afterText" | "resultText";

interface CepGridRow {
  uid: string;
  id: number | null;
  dirty: boolean;
  isAuto?: boolean;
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

interface CellRange {
  r1: number;
  r2: number;
  c1: number;
  c2: number;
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

function createAutoCepRow(index: number, defaultYear: number | null): CepGridRow {
  return {
    uid: `auto_cep_${index}`,
    id: null,
    dirty: false,
    isAuto: true,
    year: defaultYear,
    machine: "",
    beforeText: "",
    afterText: "",
    resultText: ""
  };
}

function cepRowHasData(r: CepGridRow): boolean {
  return Boolean(
    r.year !== null ||
      r.machine.trim() ||
      r.beforeText.trim() ||
      r.afterText.trim() ||
      r.resultText.trim()
  );
}

function cepRowHasText(r: CepGridRow): boolean {
  return Boolean(
    r.machine.trim() ||
      r.beforeText.trim() ||
      r.afterText.trim() ||
      r.resultText.trim()
  );
}

function getCepCellStr(row: CepGridRow, field: CepField): string {
  if (field === "year") return row.year !== null && Number.isFinite(row.year) ? String(row.year) : "";
  return row[field] ?? "";
}

function applyCepField(row: CepGridRow, field: CepField, raw: string): CepGridRow {
  if (field === "year") {
    const trimmed = raw.replace(/[\u00A0\u200B\uFEFF]/g, " ").trim();
    if (!trimmed || trimmed === "-") return { ...row, year: null, dirty: true, isAuto: false };
    const n = Number(trimmed);
    if (Number.isFinite(n) && n >= 2000 && n <= 2100) {
      return { ...row, year: Math.round(n), dirty: true, isAuto: false };
    }
    return row;
  }
  return { ...row, [field]: raw, dirty: true, isAuto: false };
}

function applyCepOps(
  prev: CepGridRow[],
  opsByUid: Map<string, { template: CepGridRow; ops: Array<{ field: CepField; val: string }> }>,
  seqRef: React.MutableRefObject<number>
): CepGridRow[] {
  const updated: CepGridRow[] = [];
  const handled = new Set<string>();

  for (const row of prev) {
    const entry = opsByUid.get(row.uid);
    if (!entry) {
      updated.push(row);
      continue;
    }
    handled.add(row.uid);
    const next = entry.ops.reduce((acc, op) => applyCepField(acc, op.field, op.val), row);
    if (next.id === null && !cepRowHasData(next)) {
      continue;
    }
    updated.push(next);
  }

  for (const [uid, entry] of opsByUid.entries()) {
    if (handled.has(uid)) continue;
    const materialized: CepGridRow = {
      ...entry.template,
      uid: `new_${seqRef.current++}`,
      id: null,
      dirty: true,
      isAuto: false
    };
    const next = entry.ops.reduce((acc, op) => applyCepField(acc, op.field, op.val), materialized);
    if (cepRowHasData(next)) {
      updated.push(next);
    }
  }

  return updated;
}

export default function UtilityBigDataCep() {
  const role = useAuthStore((s) => s.user?.role ?? "user");
  const canEdit = isSeniorUnitHeadOrAdmin(role);

  const editingEnabled = useBigDataEditStore((s) => s.editingEnabled);
  const unlockEditing = useBigDataEditStore((s) => s.unlock);
  const lockEditing = useBigDataEditStore((s) => s.lock);
  const setCepDraft = useBigDataEditStore((s) => s.setCepDraft);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const clipboardProxyRef = useRef<HTMLTextAreaElement | null>(null);
  const editorRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const skipBlurRef = useRef<boolean>(false);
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
  const [fillSourceRange, setFillSourceRange] = useState<CellRange | null>(null);
  const [fillTarget, setFillTarget] = useState<CellCoord | null>(null);

  const focusProxy = useCallback(() => {
    const el = clipboardProxyRef.current;
    if (el && document.activeElement !== el) {
      el.focus({ preventScroll: true });
    }
  }, []);

  const hydrate = useCallback(
    (items: BigDataCepItem[], preserveActiveDraft = false) => {
      setServerItems(items);
      const savedDraft = preserveActiveDraft ? useBigDataEditStore.getState().cepDraft : null;
      if (preserveActiveDraft && useBigDataEditStore.getState().editingEnabled && savedDraft) {
        const cleaned = (savedDraft.rows as CepGridRow[]).filter(
          (r) => !r.isAuto && (r.id !== null || cepRowHasData(r))
        );
        setRows(cleaned);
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
        setFeedback({ type: "error", text: err?.message || "Gagal memuat data." });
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
    () => rows.filter((r) => !r.isAuto && r.dirty && (r.id !== null || cepRowHasText(r))).length + deletedIds.length,
    [rows, deletedIds]
  );

  useEffect(() => {
    if (!isUnlocked || loading) return;
    if (rows.some((r) => r.dirty) || deletedIds.length > 0) {
      setCepDraft({ rows, deletedIds });
    } else {
      setCepDraft(null);
    }
  }, [isUnlocked, loading, rows, deletedIds, setCepDraft]);

  useEffect(() => {
    if (!isUnlocked) {
      setEditingCell(null);
      setAnchor(null);
      setFocusCell(null);
      setFillSourceRange(null);
      setFillTarget(null);
    }
  }, [isUnlocked]);

  useEffect(() => {
    if (editingCell && editorRef.current) {
      editorRef.current.focus();
    }
  }, [editingCell]);

  useEffect(() => {
    if (!feedback || feedback.type !== "success") return;
    const t = window.setTimeout(() => setFeedback(null), 3500);
    return () => window.clearTimeout(t);
  }, [feedback]);

  const availableYears = useMemo(() => {
    const s = new Set<number>();
    for (const r of rows) {
      if (r.year !== null && Number.isFinite(r.year)) s.add(r.year);
    }
    return Array.from(s).sort((a, b) => a - b);
  }, [rows]);

  // Automatic spare blank rows when unlocked (zero manual "+ Tambah Baris" needed)
  const visibleRows = useMemo<CepGridRow[]>(() => {
    const q = search.trim().toLowerCase();
    const filtered = rows.filter((row) => {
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

    if (!isUnlocked || q) return filtered;

    const defaultYr =
      filterYear !== "all" && filterYear !== "none" ? Number(filterYear) : null;
    const spareCount = filtered.length === 0 ? 10 : Math.max(4, 10 - filtered.length);
    const extras = Array.from({ length: spareCount }, (_, i) => createAutoCepRow(i, defaultYr));
    return [...filtered, ...extras];
  }, [rows, filterYear, search, isUnlocked]);

  const realVisibleCount = useMemo(
    () => visibleRows.filter((r) => !r.isAuto).length,
    [visibleRows]
  );

  const selectionRange = useMemo<CellRange | null>(() => {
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
    if (!fillSourceRange || !fillTarget) return null;
    const vDist =
      fillTarget.r > fillSourceRange.r2
        ? fillTarget.r - fillSourceRange.r2
        : fillTarget.r < fillSourceRange.r1
          ? fillSourceRange.r1 - fillTarget.r
          : 0;
    if (vDist === 0) return null;
    return {
      r1: Math.min(fillSourceRange.r1, fillTarget.r),
      r2: Math.max(fillSourceRange.r2, fillTarget.r),
      c1: fillSourceRange.c1,
      c2: fillSourceRange.c2
    };
  }, [fillSourceRange, fillTarget]);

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
      const opsByUid = new Map<string, { template: CepGridRow; ops: Array<{ field: CepField; val: string }> }>();
      opsByUid.set(target.uid, { template: target, ops: [{ field: col.field, val }] });
      setRows((prev) => applyCepOps(prev, opsByUid, seqRef));
    },
    [visibleRows, rows, pushUndo]
  );

  const buildSelectedTsv = useCallback((): string | null => {
    if (!selectionRange) return null;
    const matrix: string[][] = [];
    for (let r = selectionRange.r1; r <= selectionRange.r2; r++) {
      const row = visibleRows[r];
      if (!row) continue;
      const vals: string[] = [];
      for (let c = selectionRange.c1; c <= selectionRange.c2; c++) {
        vals.push(getCepCellStr(row, CEP_COLS[c].field));
      }
      matrix.push(vals);
    }
    return matrix.length > 0 ? formatTsvMatrix(matrix) : null;
  }, [selectionRange, visibleRows]);

  const applyPastedMatrix = useCallback(
    (rawMatrix: string[][], overrideStart?: CellCoord) => {
      if (!isUnlocked || rawMatrix.length === 0) return;

      const startR = overrideStart ? overrideStart.r : (selectionRange?.r1 ?? 0);
      const startC = overrideStart ? overrideStart.c : (selectionRange?.c1 ?? 0);
      const selRows = overrideStart || !selectionRange ? 1 : selectionRange.r2 - selectionRange.r1 + 1;
      const selCols = overrideStart || !selectionRange ? 1 : selectionRange.c2 - selectionRange.c1 + 1;

      // Skip accidental Excel header row ("Tahun | Mesin | ...")
      let matrix = rawMatrix;
      if (
        matrix.length > 1 &&
        startC === 0 &&
        matrix[0][0]?.trim().toLowerCase() === "tahun" &&
        matrix[0][1]?.trim().toLowerCase() === "mesin"
      ) {
        matrix = matrix.slice(1);
      }

      if (matrix.length === 0) return;
      const srcRows = matrix.length;
      const srcCols = Math.max(...matrix.map((r) => r.length), 1);
      const { targetRows, targetCols } = resolvePasteDimensions(srcRows, srcCols, selRows, selCols);

      const defaultYr =
        filterYear !== "all" && filterYear !== "none" ? Number(filterYear) : null;

      const working = rows.map((r) => ({ ...r }));
      const byUid = new Map<string, CepGridRow>();
      for (const r of working) byUid.set(r.uid, r);

      let touchedAny = false;
      let touchedOtherYear = false;
      const activeFilterYr = filterYear !== "all" && filterYear !== "none" ? Number(filterYear) : null;

      for (let dr = 0; dr < targetRows; dr++) {
        const srcRow = matrix[dr % srcRows] ?? [];
        const vRow = visibleRows[startR + dr];
        let target: CepGridRow | undefined = vRow ? byUid.get(vRow.uid) : undefined;
        let isNew = false;

        if (!target) {
          target = {
            uid: `new_${seqRef.current++}`,
            id: null,
            dirty: true,
            isAuto: false,
            year: vRow?.year ?? defaultYr,
            machine: "",
            beforeText: "",
            afterText: "",
            resultText: ""
          };
          isNew = true;
        }

        let updated = target;
        for (let dc = 0; dc < targetCols; dc++) {
          const col = CEP_COLS[startC + dc];
          if (!col) break;
          const cellVal = srcRow[dc % srcCols] ?? "";
          updated = applyCepField(updated, col.field, cellVal);
        }

        if (isNew) {
          if (cepRowHasData(updated)) {
            working.push(updated);
            byUid.set(updated.uid, updated);
            touchedAny = true;
          }
        } else {
          const idx = working.findIndex((r) => r.uid === target!.uid);
          if (idx >= 0) {
            working[idx] = updated;
            byUid.set(updated.uid, updated);
            touchedAny = true;
          }
        }

        if (activeFilterYr !== null && updated.year !== activeFilterYr) {
          touchedOtherYear = true;
        }
      }

      if (!touchedAny) return;
      pushUndo(rows);
      setRows(working.filter((r) => r.id !== null || cepRowHasData(r)));
      if (touchedOtherYear) setFilterYear("all");
      if (search.trim()) setSearch("");
      setAnchor({ r: startR, c: startC });
      setFocusCell({
        r: startR + targetRows - 1,
        c: Math.min(CEP_COLS.length - 1, startC + targetCols - 1)
      });
    },
    [isUnlocked, selectionRange, filterYear, rows, visibleRows, search, pushUndo]
  );

  // Finalize drag selection or multi-cell fill-handle copy-down
  useEffect(() => {
    if (!isSelectingRange && !fillSourceRange) return;
    const onUp = () => {
      if (fillSourceRange && fillPreviewRange) {
        const srcHeight = fillSourceRange.r2 - fillSourceRange.r1 + 1;
        const opsByUid = new Map<string, { template: CepGridRow; ops: Array<{ field: CepField; val: string }> }>();

        for (let r = fillPreviewRange.r1; r <= fillPreviewRange.r2; r++) {
          if (r >= fillSourceRange.r1 && r <= fillSourceRange.r2) continue;
          const targetRow = visibleRows[r];
          if (!targetRow) continue;
          const sr = fillSourceRange.r1 + (((r - fillSourceRange.r1) % srcHeight) + srcHeight) % srcHeight;
          const srcRow = visibleRows[sr];
          if (!srcRow) continue;
          for (let c = fillPreviewRange.c1; c <= fillPreviewRange.c2; c++) {
            const col = CEP_COLS[c];
            if (!col) continue;
            const entry = opsByUid.get(targetRow.uid) ?? { template: targetRow, ops: [] };
            entry.ops.push({ field: col.field, val: getCepCellStr(srcRow, col.field) });
            opsByUid.set(targetRow.uid, entry);
          }
        }

        if (opsByUid.size > 0) {
          pushUndo(rows);
          setRows((prev) => applyCepOps(prev, opsByUid, seqRef));
          setAnchor({ r: fillPreviewRange.r1, c: fillPreviewRange.c1 });
          setFocusCell({ r: fillPreviewRange.r2, c: fillPreviewRange.c2 });
        }
      }
      setIsSelectingRange(false);
      setFillSourceRange(null);
      setFillTarget(null);
      focusProxy();
    };
    window.addEventListener("mouseup", onUp);
    return () => window.removeEventListener("mouseup", onUp);
  }, [isSelectingRange, fillSourceRange, fillPreviewRange, visibleRows, rows, pushUndo, focusProxy]);

  const handleAutoFillDownToEnd = useCallback(
    (range: CellRange) => {
      let endRow = -1;
      for (let i = visibleRows.length - 1; i >= 0; i--) {
        if (!visibleRows[i].isAuto) {
          endRow = i;
          break;
        }
      }
      if (endRow <= range.r2) endRow = visibleRows.length - 1;
      if (range.r2 >= endRow) return;

      const srcHeight = range.r2 - range.r1 + 1;
      const opsByUid = new Map<string, { template: CepGridRow; ops: Array<{ field: CepField; val: string }> }>();

      for (let r = range.r2 + 1; r <= endRow; r++) {
        const target = visibleRows[r];
        if (!target) continue;
        const sr = range.r1 + ((r - range.r1) % srcHeight);
        const srcRow = visibleRows[sr];
        if (!srcRow) continue;
        for (let c = range.c1; c <= range.c2; c++) {
          const col = CEP_COLS[c];
          if (!col) continue;
          const entry = opsByUid.get(target.uid) ?? { template: target, ops: [] };
          entry.ops.push({ field: col.field, val: getCepCellStr(srcRow, col.field) });
          opsByUid.set(target.uid, entry);
        }
      }
      if (opsByUid.size > 0) {
        pushUndo(rows);
        setRows((prev) => applyCepOps(prev, opsByUid, seqRef));
        setAnchor({ r: range.r1, c: range.c1 });
        setFocusCell({ r: endRow, c: range.c2 });
      }
    },
    [visibleRows, rows, pushUndo]
  );

  const startEditing = useCallback(
    (coord: CellCoord, initial?: string) => {
      if (!isUnlocked) return;
      const target = visibleRows[coord.r];
      const col = CEP_COLS[coord.c];
      if (!target || !col) return;
      skipBlurRef.current = false;
      setAnchor(coord);
      setFocusCell(coord);
      setEditingCell(coord);
      setDraftVal(initial !== undefined ? initial : getCepCellStr(target, col.field));
    },
    [isUnlocked, visibleRows]
  );

  // Global window keyboard + copy + paste listeners
  useEffect(() => {
    if (!isUnlocked || editingCell) return;

    const onPaste = (e: ClipboardEvent) => {
      if (e.defaultPrevented) return;
      if (isExternalEditableTarget(e.target, clipboardProxyRef.current)) return;
      const matrix = extractClipboardMatrix(e.clipboardData);
      if (matrix.length === 0) return;
      e.preventDefault();
      applyPastedMatrix(matrix);
    };

    const onCopy = (e: ClipboardEvent) => {
      if (e.defaultPrevented) return;
      if (isExternalEditableTarget(e.target, clipboardProxyRef.current)) return;
      const tsv = buildSelectedTsv();
      if (tsv === null) return;
      e.preventDefault();
      if (e.clipboardData) {
        e.clipboardData.setData("text/plain", tsv);
      } else {
        void copyTextSafe(tsv);
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (isExternalEditableTarget(e.target, clipboardProxyRef.current)) return;
      if (!anchor) return;
      const isCtrl = e.ctrlKey || e.metaKey;
      const lowerKey = e.key.toLowerCase();

      if (isCtrl && (lowerKey === "v" || lowerKey === "c")) return;

      if (isCtrl && lowerKey === "z") {
        e.preventDefault();
        handleUndo();
        return;
      }

      if (isCtrl && lowerKey === "a" && visibleRows.length > 0) {
        e.preventDefault();
        setAnchor({ r: 0, c: 0 });
        setFocusCell({ r: visibleRows.length - 1, c: CEP_COLS.length - 1 });
        return;
      }

      if (isCtrl && lowerKey === "d" && selectionRange && selectionRange.r2 > selectionRange.r1) {
        e.preventDefault();
        const topRow = visibleRows[selectionRange.r1];
        if (!topRow) return;
        const opsByUid = new Map<string, { template: CepGridRow; ops: Array<{ field: CepField; val: string }> }>();
        for (let c = selectionRange.c1; c <= selectionRange.c2; c++) {
          const field = CEP_COLS[c].field;
          const val = getCepCellStr(topRow, field);
          for (let r = selectionRange.r1 + 1; r <= selectionRange.r2; r++) {
            const target = visibleRows[r];
            if (!target) continue;
            const entry = opsByUid.get(target.uid) ?? { template: target, ops: [] };
            entry.ops.push({ field, val });
            opsByUid.set(target.uid, entry);
          }
        }
        if (opsByUid.size > 0) {
          pushUndo(rows);
          setRows((prev) => applyCepOps(prev, opsByUid, seqRef));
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

      if (e.key === "Tab") {
        e.preventDefault();
        const dir = e.shiftKey ? -1 : 1;
        let nc = anchor.c + dir;
        let nr = anchor.r;
        if (nc >= CEP_COLS.length) {
          nc = 0;
          nr = Math.min(visibleRows.length - 1, nr + 1);
        } else if (nc < 0) {
          nc = CEP_COLS.length - 1;
          nr = Math.max(0, nr - 1);
        }
        setAnchor({ r: nr, c: nc });
        setFocusCell({ r: nr, c: nc });
        return;
      }

      if (e.key === "Enter" || e.key === "F2") {
        e.preventDefault();
        startEditing(anchor);
        return;
      }

      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        if (!selectionRange) return;
        const opsByUid = new Map<string, { template: CepGridRow; ops: Array<{ field: CepField; val: string }> }>();
        for (let r = selectionRange.r1; r <= selectionRange.r2; r++) {
          const target = visibleRows[r];
          if (!target || target.isAuto) continue;
          for (let c = selectionRange.c1; c <= selectionRange.c2; c++) {
            const entry = opsByUid.get(target.uid) ?? { template: target, ops: [] };
            entry.ops.push({ field: CEP_COLS[c].field, val: "" });
            opsByUid.set(target.uid, entry);
          }
        }
        if (opsByUid.size > 0) {
          pushUndo(rows);
          setRows((prev) => applyCepOps(prev, opsByUid, seqRef));
        }
        return;
      }

      // Direct typing starts inline editing immediately
      if (!isCtrl && !e.altKey && e.key.length === 1) {
        const col = CEP_COLS[anchor.c];
        if (col?.field === "year" && !/[0-9]/.test(e.key)) return;
        e.preventDefault();
        startEditing(anchor, e.key);
      }
    };

    window.addEventListener("paste", onPaste);
    window.addEventListener("copy", onCopy);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("copy", onCopy);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [
    isUnlocked,
    editingCell,
    anchor,
    focusCell,
    selectionRange,
    visibleRows,
    rows,
    pushUndo,
    handleUndo,
    startEditing,
    applyPastedMatrix,
    buildSelectedTsv
  ]);

  const handleDeleteRow = (row: CepGridRow) => {
    if (row.isAuto) return;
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
        const opsByUid = new Map<string, { template: CepGridRow; ops: Array<{ field: CepField; val: string }> }>();
        opsByUid.set(target.uid, { template: target, ops: [{ field: col.field, val: draftVal }] });
        working = applyCepOps(working, opsByUid, seqRef);
        setRows(working);
      }
      skipBlurRef.current = true;
      setEditingCell(null);
    }

    const dirtyItems = working
      .map((r, idx) => ({ row: r, sortOrder: idx + 1 }))
      .filter(({ row }) => !row.isAuto && row.dirty && cepRowHasText(row));

    if (dirtyItems.length === 0 && deletedIds.length === 0) {
      if (lockAfterSave) {
        hydrate(serverItems);
        lockEditing();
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
      const parts: string[] = [];
      if (res.savedCount > 0) parts.push(`${res.savedCount} disimpan`);
      if (res.deletedCount > 0) parts.push(`${res.deletedCount} dihapus`);
      setFeedback({ type: "success", text: `Tersimpan (${parts.join(", ")}).` });
    } catch (err: any) {
      setFeedback({ type: "error", text: err?.message || "Gagal menyimpan." });
    } finally {
      setSaving(false);
    }
  };

  const handleCancelAndLock = () => {
    if (dirtyCount > 0 && !window.confirm(`Buang ${dirtyCount} perubahan belum disimpan?`)) {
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
        setFeedback({ type: "error", text: `Data tidak ditemukan pada "${file.name}".` });
        return;
      }
      const res = await importProgramCepApi({
        filename: file.name,
        items: parsed.items
      });
      hydrate(res.items);
      setFeedback({ type: "success", text: `Import selesai (${res.importedCount} baris).` });
    } catch (err: any) {
      setFeedback({ type: "error", text: err?.message || "Gagal import Excel." });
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
      setFeedback({ type: "error", text: err?.message || "Gagal export Excel." });
    } finally {
      setExporting(false);
    }
  };

  const selectedCellCount = selectionRange
    ? (selectionRange.r2 - selectionRange.r1 + 1) * (selectionRange.c2 - selectionRange.c1 + 1)
    : 0;

  return (
    <div className="space-y-4">
      {/* Off-screen focus proxy textarea for reliable Excel paste/copy */}
      <textarea
        ref={clipboardProxyRef}
        aria-hidden="true"
        tabIndex={-1}
        inputMode="none"
        value=""
        onChange={() => {}}
        onPaste={(e) => {
          if (!isUnlocked || editingCell) return;
          const matrix = extractClipboardMatrix(e.clipboardData);
          if (matrix.length === 0) return;
          e.preventDefault();
          applyPastedMatrix(matrix);
        }}
        onCopy={(e) => {
          if (!isUnlocked || editingCell) return;
          const tsv = buildSelectedTsv();
          if (tsv === null) return;
          e.preventDefault();
          e.clipboardData.setData("text/plain", tsv);
        }}
        style={{
          position: "fixed",
          top: 0,
          left: 0,
          width: 1,
          height: 1,
          opacity: 0,
          pointerEvents: "none",
          zIndex: -1
        }}
      />

      {/* Header + Action Controls */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageHeader title="Big Data Konsumsi Utilitas" />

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
                    <span>{importing ? "Mengimpor..." : "Import Excel"}</span>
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
          className={`rounded-xl border px-3.5 py-2 text-xs sm:text-sm font-semibold flex items-center justify-between gap-2 ${
            feedback.type === "success"
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              : "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300"
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} aria-label="Tutup" className="font-extrabold cursor-pointer px-1">
            ×
          </button>
        </div>
      )}

      {/* Uniform Navigation Tabs + Filter Bar */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <BigDataSubNav active="program-cep" canEditBigData={canEdit} />

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari..."
            className="w-44 sm:w-52 max-w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-1.5 text-xs sm:text-sm font-medium text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500/40"
          />

          <label
            htmlFor="cep-year-filter"
            className="text-xs font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400"
          >
            Tahun
          </label>
          <select
            id="cep-year-filter"
            value={filterYear}
            onChange={(e) => setFilterYear(e.target.value)}
            className="rounded-xl border border-sky-300 dark:border-sky-700 bg-sky-50/70 dark:bg-slate-800 px-3.5 py-1.5 font-mono text-sm font-extrabold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500/40 cursor-pointer"
          >
            <option value="all">Semua{rows.length > 0 ? ` (${rows.length})` : ""}</option>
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
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-4 shadow-sm space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-extrabold uppercase tracking-wide text-slate-800 dark:text-slate-100">
              PROGRAM CEP
            </h3>
            {realVisibleCount > 0 && (
              <span className="font-mono text-xs font-bold text-slate-500 dark:text-slate-400">
                ({realVisibleCount})
              </span>
            )}
            {isUnlocked && (
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-[11px] font-extrabold text-emerald-700 dark:text-emerald-300">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                Editing{dirtyCount > 0 ? ` • ${dirtyCount}` : ""}
              </span>
            )}
          </div>

          {isUnlocked && (
            <div className="flex items-center gap-2">
              {selectedCellCount > 1 && (
                <span className="font-mono text-xs font-bold text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800 px-2.5 py-1 rounded-lg">
                  {selectedCellCount} sel
                </span>
              )}
              {undoStack.length > 0 && (
                <button
                  type="button"
                  onClick={handleUndo}
                  title="Undo (Ctrl+Z)"
                  className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  ↺ Undo
                </button>
              )}
            </div>
          )}
        </div>

        <div
          className={`overflow-x-auto scrollbar-thin rounded-xl border border-slate-300 dark:border-slate-700 ${
            isUnlocked ? "select-none" : ""
          }`}
        >
          <table className="w-full min-w-[880px] border-collapse text-left text-[13px] sm:text-sm">
            <thead>
              <tr className="bg-[#f4b084] dark:bg-amber-900/70 text-slate-950 dark:text-amber-50 font-extrabold text-center">
                {CEP_COLS.map((col) => (
                  <th
                    key={col.field}
                    className={`${col.widthClass} px-3.5 py-2.5 border border-slate-400/80 dark:border-slate-600`}
                  >
                    {col.label}
                  </th>
                ))}
                {isUnlocked && (
                  <th className="w-[82px] px-2.5 py-2.5 border border-slate-400/80 dark:border-slate-600">
                    Hapus
                  </th>
                )}
              </tr>
            </thead>
            <tbody className="text-slate-800 dark:text-slate-200">
              {loading ? (
                <tr>
                  <td colSpan={CEP_COLS.length + (isUnlocked ? 1 : 0)} className="p-10 text-center text-slate-400 font-semibold">
                    Memuat...
                  </td>
                </tr>
              ) : visibleRows.length === 0 ? (
                <tr>
                  <td colSpan={CEP_COLS.length + (isUnlocked ? 1 : 0)} className="p-10 text-center text-slate-400 font-semibold">
                    Belum ada data
                  </td>
                </tr>
              ) : (
                visibleRows.map((row, rIdx) => (
                  <tr
                    key={row.uid}
                    className={`align-middle transition ${
                      row.isAuto
                        ? "bg-white dark:bg-slate-900"
                        : row.dirty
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
                        cIdx >= fillPreviewRange.c1 &&
                        cIdx <= fillPreviewRange.c2 &&
                        rIdx >= fillPreviewRange.r1 &&
                        rIdx <= fillPreviewRange.r2 &&
                        !(
                          fillSourceRange &&
                          rIdx >= fillSourceRange.r1 &&
                          rIdx <= fillSourceRange.r2 &&
                          cIdx >= fillSourceRange.c1 &&
                          cIdx <= fillSourceRange.c2
                        );
                      const showHandle =
                        isUnlocked &&
                        !isEditing &&
                        selectionRange !== null &&
                        selectionRange.r2 === rIdx &&
                        selectionRange.c2 === cIdx;

                      const displayVal = getCepCellStr(row, col.field);
                      const cellStyle =
                        col.field === "year"
                          ? "font-mono font-extrabold text-center text-slate-900 dark:text-white whitespace-nowrap"
                          : col.field === "machine"
                            ? "font-bold text-slate-900 dark:text-slate-100 whitespace-pre-line leading-snug"
                            : col.field === "resultText"
                              ? "text-center font-semibold text-emerald-700 dark:text-emerald-300 whitespace-pre-line leading-snug"
                              : "text-slate-700 dark:text-slate-200 whitespace-pre-line leading-relaxed";

                      const rangeBorderCls = isInRange
                        ? [
                            rIdx === selectionRange!.r1 ? "!border-t-sky-600" : "",
                            rIdx === selectionRange!.r2 ? "!border-b-sky-600" : "",
                            cIdx === selectionRange!.c1 ? "!border-l-sky-600" : "",
                            cIdx === selectionRange!.c2 ? "!border-r-sky-600" : ""
                          ].join(" ")
                        : "";

                      return (
                        <td
                          key={col.field}
                          onMouseDown={(e) => {
                            if (!isUnlocked || isEditing || e.button !== 0) return;
                            e.preventDefault();
                            if (editingCell) {
                              skipBlurRef.current = true;
                              commitEditor(editingCell, draftVal);
                            }
                            if (e.shiftKey && anchor) setFocusCell({ r: rIdx, c: cIdx });
                            else {
                              setAnchor({ r: rIdx, c: cIdx });
                              setFocusCell({ r: rIdx, c: cIdx });
                              setIsSelectingRange(true);
                            }
                            focusProxy();
                          }}
                          onMouseEnter={() => {
                            if (!isUnlocked) return;
                            if (fillSourceRange) setFillTarget({ r: rIdx, c: cIdx });
                            else if (isSelectingRange) setFocusCell({ r: rIdx, c: cIdx });
                          }}
                          onDoubleClick={() => {
                            if (!isUnlocked) return;
                            startEditing({ r: rIdx, c: cIdx });
                          }}
                          className={`relative border border-slate-300/85 dark:border-slate-700 ${
                            isEditing ? "p-1" : "px-3 py-2.5"
                          } ${cellStyle} ${isUnlocked ? "cursor-cell" : ""} ${rangeBorderCls} ${
                            isInFill
                              ? "!bg-sky-200/70 dark:!bg-sky-800/50 outline-dashed outline-1 outline-sky-600 -outline-offset-1"
                              : isAnchor
                                ? "!bg-sky-100/80 dark:!bg-sky-900/40 ring-2 ring-inset ring-sky-600"
                                : isInRange
                                  ? "!bg-sky-100/55 dark:!bg-sky-900/25"
                                  : ""
                          }`}
                        >
                          {isEditing ? (
                            col.multiline ? (
                              <textarea
                                ref={(el) => {
                                  editorRef.current = el;
                                }}
                                rows={Math.max(2, displayVal.split("\n").length + 1)}
                                value={draftVal}
                                onChange={(e) => setDraftVal(e.target.value)}
                                onPaste={(e) => {
                                  const matrix = extractClipboardMatrix(e.clipboardData);
                                  if (matrix.length > 1 || (matrix[0]?.length ?? 0) > 1) {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    skipBlurRef.current = true;
                                    setEditingCell(null);
                                    applyPastedMatrix(matrix, { r: rIdx, c: cIdx });
                                    focusProxy();
                                  }
                                }}
                                onBlur={() => {
                                  if (skipBlurRef.current) {
                                    skipBlurRef.current = false;
                                    return;
                                  }
                                  commitEditor({ r: rIdx, c: cIdx }, draftVal);
                                }}
                                onKeyDown={(e) => {
                                  e.stopPropagation();
                                  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                                    e.preventDefault();
                                    skipBlurRef.current = true;
                                    commitEditor({ r: rIdx, c: cIdx }, draftVal);
                                    focusProxy();
                                  } else if (e.key === "Tab") {
                                    e.preventDefault();
                                    skipBlurRef.current = true;
                                    commitEditor({ r: rIdx, c: cIdx }, draftVal);
                                    const nextC = Math.max(0, Math.min(CEP_COLS.length - 1, cIdx + (e.shiftKey ? -1 : 1)));
                                    setAnchor({ r: rIdx, c: nextC });
                                    setFocusCell({ r: rIdx, c: nextC });
                                    focusProxy();
                                  } else if (e.key === "Escape") {
                                    e.preventDefault();
                                    skipBlurRef.current = true;
                                    setEditingCell(null);
                                    focusProxy();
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
                                onPaste={(e) => {
                                  const matrix = extractClipboardMatrix(e.clipboardData);
                                  if (matrix.length > 1 || (matrix[0]?.length ?? 0) > 1) {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    skipBlurRef.current = true;
                                    setEditingCell(null);
                                    applyPastedMatrix(matrix, { r: rIdx, c: cIdx });
                                    focusProxy();
                                  }
                                }}
                                onBlur={() => {
                                  if (skipBlurRef.current) {
                                    skipBlurRef.current = false;
                                    return;
                                  }
                                  commitEditor({ r: rIdx, c: cIdx }, draftVal);
                                }}
                                onKeyDown={(e) => {
                                  e.stopPropagation();
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    skipBlurRef.current = true;
                                    commitEditor({ r: rIdx, c: cIdx }, draftVal);
                                    const nextR = Math.max(0, Math.min(visibleRows.length - 1, rIdx + (e.shiftKey ? -1 : 1)));
                                    setAnchor({ r: nextR, c: cIdx });
                                    setFocusCell({ r: nextR, c: cIdx });
                                    focusProxy();
                                  } else if (e.key === "Tab") {
                                    e.preventDefault();
                                    skipBlurRef.current = true;
                                    commitEditor({ r: rIdx, c: cIdx }, draftVal);
                                    const nextC = Math.max(0, Math.min(CEP_COLS.length - 1, cIdx + (e.shiftKey ? -1 : 1)));
                                    setAnchor({ r: rIdx, c: nextC });
                                    setFocusCell({ r: rIdx, c: nextC });
                                    focusProxy();
                                  } else if (e.key === "Escape") {
                                    e.preventDefault();
                                    skipBlurRef.current = true;
                                    setEditingCell(null);
                                    focusProxy();
                                  }
                                }}
                                className="w-full rounded-lg border-2 border-sky-600 bg-white dark:bg-slate-800 px-2 py-1.5 font-mono text-sm font-bold text-center text-slate-900 dark:text-white focus:outline-none select-text"
                              />
                            )
                          ) : (
                            <>
                              {cIdx === 0 && !row.isAuto && row.dirty && (
                                <span
                                  title="Belum disimpan"
                                  className="inline-block w-1.5 h-1.5 rounded-full bg-amber-500 mr-1 align-middle"
                                />
                              )}
                              {displayVal || <span className="text-slate-300 dark:text-slate-600 font-normal">&nbsp;</span>}
                            </>
                          )}

                          {showHandle && selectionRange && (
                            <span
                              onMouseDown={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                setFillSourceRange(selectionRange);
                                setFillTarget({ r: rIdx, c: cIdx });
                              }}
                              onDoubleClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                handleAutoFillDownToEnd(selectionRange);
                              }}
                              className="absolute -right-[4px] -bottom-[4px] z-30 w-[9px] h-[9px] bg-sky-600 border border-white rounded-[1px] cursor-crosshair shadow-xs hover:scale-125 transition-transform"
                            />
                          )}
                        </td>
                      );
                    })}

                    {isUnlocked && (
                      <td className="border border-slate-300/85 dark:border-slate-700 px-2 py-2 text-center">
                        {!row.isAuto && (
                          <button
                            type="button"
                            onClick={() => handleDeleteRow(row)}
                            className="px-2 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 dark:text-rose-300 text-xs font-bold transition cursor-pointer"
                          >
                            Hapus
                          </button>
                        )}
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
          }}
        />
      )}
    </div>
  );
}
