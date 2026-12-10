import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PageHeader } from "../../components/ui/PageHeader";
import { BigDataSubNav } from "../../components/big-data/BigDataSubNav";
import { BigDataUnlockModal } from "../../components/big-data/BigDataModals";
import {
  readStoredFontSize,
  saveStoredFontSize,
  SpreadsheetContextMenu,
  SpreadsheetFormatBar
} from "../../components/big-data/SpreadsheetFormatBar";
import {
  ExcelColumnFilterPopover,
  ExcelHeaderFilterButton,
  applyExcelFiltersAndSort,
  countActiveColumnFilters,
  isColumnRuleActive,
  type ExcelColumnCellInfo,
  type ExcelColumnFilterRule,
  type ExcelColumnKind,
  type ExcelFilterPopoverAnchor,
  type ExcelSortState
} from "../../components/big-data/ExcelColumnFilter";
import {
  downloadStyledBigDataExcelApi,
  fetchProgramCepApi,
  flushProgramCepBatchKeepalive,
  importProgramCepApi,
  parseProgramCepExcelFile,
  saveProgramCepBatchApi,
  type BigDataCellStyle,
  type BigDataCellStylesMap,
  type BigDataCepItem
} from "../../data/bigDataDashboard1";
import { useAuthStore } from "../../store/auth.store";
import {
  trackBigDataSave,
  useBigDataEditStore,
  waitForPendingBigDataSaves
} from "../../store/bigDataEdit.store";
import { isSeniorUnitHeadOrAdmin } from "../../utils/roles";
import {
  copyTextSafe,
  extractClipboardMatrix,
  extractClipboardMerges,
  formatTsvMatrix,
  isExternalEditableTarget,
  resolvePasteDimensions,
  type ClipboardMergeSpan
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
  styles: BigDataCellStylesMap;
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
  baseWidth: number;
  isFlex?: boolean;
  multiline?: boolean;
  align?: "left" | "center";
}> = [
  { field: "year", label: "Tahun", baseWidth: 96, align: "center" },
  { field: "machine", label: "Mesin", baseWidth: 220, multiline: true, align: "left" },
  { field: "beforeText", label: "Before", baseWidth: 260, isFlex: true, multiline: true, align: "left" },
  { field: "afterText", label: "After", baseWidth: 280, isFlex: true, multiline: true, align: "left" },
  { field: "resultText", label: "Hasil", baseWidth: 230, multiline: true, align: "center" }
];

function cloneStylesMap(styles: BigDataCellStylesMap | undefined): BigDataCellStylesMap {
  const out: BigDataCellStylesMap = {};
  if (!styles) return out;
  for (const [k, v] of Object.entries(styles)) {
    if (
      v &&
      (v.bg ||
        v.fg ||
        v.bold ||
        (typeof v.rowSpan === "number" && v.rowSpan > 1) ||
        (typeof v.colSpan === "number" && v.colSpan > 1) ||
        v.merged)
    ) {
      out[k] = { ...v };
    }
  }
  return out;
}

function mergeCellStyle(
  existing: BigDataCellStylesMap,
  field: string,
  patch: { bg?: string | null; fg?: string | null; bold?: boolean | null } | null
): BigDataCellStylesMap {
  const next = cloneStylesMap(existing);
  const cur: BigDataCellStyle = { ...(next[field] ?? {}) };
  if (patch === null) {
    // Reset visual colors/bold while preserving cell merge metadata (rowSpan / colSpan / merged)
    delete cur.bg;
    delete cur.fg;
    delete cur.bold;
  } else {
    if (patch.bg !== undefined) {
      if (patch.bg) cur.bg = patch.bg;
      else delete cur.bg;
    }
    if (patch.fg !== undefined) {
      if (patch.fg) cur.fg = patch.fg;
      else delete cur.fg;
    }
    if (patch.bold !== undefined) {
      if (patch.bold) cur.bold = true;
      else delete cur.bold;
    }
  }
  if (
    cur.bg ||
    cur.fg ||
    cur.bold ||
    (typeof cur.rowSpan === "number" && cur.rowSpan > 1) ||
    (typeof cur.colSpan === "number" && cur.colSpan > 1) ||
    cur.merged
  ) {
    next[field] = cur;
  } else {
    delete next[field];
  }
  return next;
}

function stripMergeMeta(styles: BigDataCellStylesMap, field: string): BigDataCellStylesMap {
  const next = cloneStylesMap(styles);
  const cur = next[field];
  if (!cur) return next;
  delete cur.rowSpan;
  delete cur.colSpan;
  delete cur.merged;
  if (cur.bg || cur.fg || cur.bold) next[field] = cur;
  else delete next[field];
  return next;
}

function setMergeMeta(
  styles: BigDataCellStylesMap,
  field: string,
  meta: { rowSpan?: number; colSpan?: number; merged?: boolean }
): BigDataCellStylesMap {
  const next = cloneStylesMap(styles);
  const cur: BigDataCellStyle = { ...(next[field] ?? {}) };
  delete cur.rowSpan;
  delete cur.colSpan;
  delete cur.merged;
  if (meta.rowSpan && meta.rowSpan > 1) cur.rowSpan = meta.rowSpan;
  if (meta.colSpan && meta.colSpan > 1) cur.colSpan = meta.colSpan;
  if (meta.merged && !cur.rowSpan && !cur.colSpan) cur.merged = true;
  if (cur.bg || cur.fg || cur.bold || cur.rowSpan || cur.colSpan || cur.merged) {
    next[field] = cur;
  } else {
    delete next[field];
  }
  return next;
}

function cepRowHasStyle(r: CepGridRow): boolean {
  return Boolean(r.styles && Object.keys(r.styles).length > 0);
}

function toCepGridRow(item: BigDataCepItem): CepGridRow {
  return {
    uid: `db_${item.id}`,
    id: item.id,
    dirty: false,
    year: item.year,
    machine: item.machine ?? "",
    beforeText: item.beforeText ?? "",
    afterText: item.afterText ?? "",
    resultText: item.resultText ?? "",
    styles: cloneStylesMap(item.cellStyles)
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
    resultText: "",
    styles: {}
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

interface CepBatchOp {
  template: CepGridRow;
  ops: Array<{ field: CepField; val: string }>;
  styleOps?: Array<{ field: CepField; patch: { bg?: string | null; fg?: string | null; bold?: boolean | null } | null }>;
}

function applyCepOps(
  prev: CepGridRow[],
  opsByUid: Map<string, CepBatchOp>,
  seqRef: React.MutableRefObject<number>
): CepGridRow[] {
  const applyEntry = (base: CepGridRow, entry: CepBatchOp): CepGridRow => {
    let next = entry.ops.reduce((acc, op) => applyCepField(acc, op.field, op.val), base);
    if (entry.styleOps && entry.styleOps.length > 0) {
      let styles = cloneStylesMap(next.styles);
      for (const sop of entry.styleOps) {
        styles = mergeCellStyle(styles, sop.field, sop.patch);
      }
      next = { ...next, styles, dirty: true, isAuto: false };
    }
    return next;
  };

  const updated: CepGridRow[] = [];
  const handled = new Set<string>();

  for (const row of prev) {
    const entry = opsByUid.get(row.uid);
    if (!entry) {
      updated.push(row);
      continue;
    }
    handled.add(row.uid);
    const next = applyEntry(row, entry);
    if (next.id === null && !cepRowHasData(next) && !cepRowHasStyle(next)) {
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
      isAuto: false,
      styles: cloneStylesMap(entry.template.styles)
    };
    const next = applyEntry(materialized, entry);
    if (cepRowHasData(next) || cepRowHasStyle(next)) {
      updated.push(next);
    }
  }

  return updated;
}

const CEP_FONT_SIZE_KEY = "widatra_bigdata_cep_font_px";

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

  const [, setServerItems] = useState<BigDataCepItem[]>([]);
  const [rows, setRows] = useState<CepGridRow[]>([]);
  const [deletedIds, setDeletedIds] = useState<number[]>([]);
  const [undoStack, setUndoStack] = useState<CepGridRow[][]>([]);

  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [saveStatus, setSaveStatus] = useState<"idle" | "pending" | "saving" | "saved" | "error">("idle");
  const [importing, setImporting] = useState<boolean>(false);
  const [exporting, setExporting] = useState<boolean>(false);
  const [unlockModalOpen, setUnlockModalOpen] = useState<boolean>(false);
  const [filterYear, setFilterYear] = useState<string>("all");
  const [search, setSearch] = useState<string>("");
  const [columnFilters, setColumnFilters] = useState<Record<string, ExcelColumnFilterRule>>({});
  const [columnSort, setColumnSort] = useState<ExcelSortState | null>(null);
  const [filterPopover, setFilterPopover] = useState<ExcelFilterPopoverAnchor | null>(null);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [fontSize, setFontSize] = useState<number>(() => readStoredFontSize(CEP_FONT_SIZE_KEY, 15));
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    canDeleteRows: boolean;
    rowCount: number;
  } | null>(null);

  // Autosave sequencing refs (prevents duplicate INSERTs across rapid typing & unmount flushes)
  const isMountedRef = useRef<boolean>(true);
  const editRevRef = useRef<number>(0);
  const inFlightRef = useRef<boolean>(false);
  const inFlightRevRef = useRef<number>(-1);
  const lastFlushedRevRef = useRef<number>(-1);
  const activeSavePromiseRef = useRef<Promise<Record<string, number>> | null>(null);
  const assignedIdsRef = useRef<Record<string, number>>({});
  const rerunAfterFlightRef = useRef<boolean>(false);
  const lockAfterFlightRef = useRef<boolean>(false);

  const handleChangeFontSize = useCallback((next: number) => {
    const clamped = Math.max(11, Math.min(24, Math.round(next)));
    setFontSize(clamped);
    saveStoredFontSize(CEP_FONT_SIZE_KEY, clamped);
  }, []);

  const sizing = useMemo(() => {
    const scale = fontSize / 15;
    return {
      scale,
      cellPadY: Math.max(6, Math.round(fontSize * 0.6)),
      cellPadX: Math.max(8, Math.round(fontSize * 0.85)),
      headerFontSize: Math.max(12, Math.round(fontSize * 0.96)),
      handleSize: Math.max(9, Math.round(fontSize * 0.65)),
      tableMinW: Math.round(960 * scale)
    };
  }, [fontSize]);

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
        const cleaned = (savedDraft.rows as CepGridRow[])
          .map((r) => ({ ...r, styles: cloneStylesMap(r.styles) }))
          .filter((r) => !r.isAuto && (r.id !== null || cepRowHasData(r) || cepRowHasStyle(r)));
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
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    waitForPendingBigDataSaves()
      .then(() => fetchProgramCepApi())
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
      setContextMenu(null);
      setSaveStatus("idle");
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

  const activeColumnFilterCount = useMemo(
    () => countActiveColumnFilters(columnFilters),
    [columnFilters]
  );

  const getCepCellInfoForFilter = useCallback((row: CepGridRow, colId: string): ExcelColumnCellInfo => {
    const field = colId as CepField;
    const raw = getCepCellStr(row, field).trim();
    const isBlank = raw === "";
    const numVal = field === "year" && row.year !== null && Number.isFinite(row.year) ? row.year : null;
    return {
      display: raw,
      isBlank,
      numVal,
      style: row.styles?.[field]
    };
  }, []);

  const getCepColKind = useCallback((colId: string): ExcelColumnKind => {
    return colId === "year" ? "number" : "text";
  }, []);

  const handleApplyColumnFilter = useCallback(
    (colId: string, nextRule: ExcelColumnFilterRule | null) => {
      setColumnFilters((prev) => {
        const copy = { ...prev };
        if (!nextRule || !isColumnRuleActive(nextRule)) delete copy[colId];
        else copy[colId] = nextRule;
        return copy;
      });
      setAnchor(null);
      setFocusCell(null);
      setEditingCell(null);
    },
    []
  );

  const handleApplyColumnSort = useCallback((nextSort: ExcelSortState | null) => {
    setColumnSort(nextSort);
    setAnchor(null);
    setFocusCell(null);
    setEditingCell(null);
  }, []);

  const handleResetAllFilters = useCallback(() => {
    setColumnFilters({});
    setColumnSort(null);
    setFilterPopover(null);
    setAnchor(null);
    setFocusCell(null);
    setEditingCell(null);
  }, []);

  const baseCepFilteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    // Propagate merged year down to covered sub-rows strictly for year-filter grouping
    const effectiveYears = new Array<number | null>(rows.length).fill(null);
    let activeMergedYear: number | null = null;
    let remainingMergedYearRows = 0;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const yStyle = r.styles?.year;
      if (yStyle?.rowSpan && yStyle.rowSpan > 1) {
        activeMergedYear = r.year;
        remainingMergedYearRows = yStyle.rowSpan - 1;
        effectiveYears[i] = r.year;
      } else if (remainingMergedYearRows > 0 && yStyle?.merged) {
        effectiveYears[i] = activeMergedYear;
        remainingMergedYearRows--;
      } else {
        activeMergedYear = null;
        remainingMergedYearRows = 0;
        effectiveYears[i] = r.year;
      }
    }

    return rows.filter((row, idx) => {
      const effYear = effectiveYears[idx];
      if (filterYear !== "all") {
        if (filterYear === "none") {
          if (effYear !== null) return false;
        } else if (effYear !== Number(filterYear)) {
          return false;
        }
      }
      if (!q) return true;
      return (
        String(effYear ?? "").includes(q) ||
        row.machine.toLowerCase().includes(q) ||
        row.beforeText.toLowerCase().includes(q) ||
        row.afterText.toLowerCase().includes(q) ||
        row.resultText.toLowerCase().includes(q)
      );
    });
  }, [rows, filterYear, search]);

  const popoverCellInfos = useMemo<ExcelColumnCellInfo[]>(() => {
    if (!filterPopover) return [];
    const otherFilters: Record<string, ExcelColumnFilterRule> = {};
    for (const [k, v] of Object.entries(columnFilters)) {
      if (k !== filterPopover.colId && isColumnRuleActive(v)) otherFilters[k] = v;
    }
    const candidates = applyExcelFiltersAndSort(
      baseCepFilteredRows,
      otherFilters,
      null,
      getCepCellInfoForFilter,
      getCepColKind
    );
    return candidates.map((r) => getCepCellInfoForFilter(r, filterPopover.colId));
  }, [filterPopover, baseCepFilteredRows, columnFilters, getCepCellInfoForFilter, getCepColKind]);

  // Automatic spare blank rows when unlocked (zero manual "+ Tambah Baris" needed)
  const visibleRows = useMemo<CepGridRow[]>(() => {
    const filtered = applyExcelFiltersAndSort(
      baseCepFilteredRows,
      columnFilters,
      columnSort,
      getCepCellInfoForFilter,
      getCepColKind
    );

    if (!isUnlocked || search.trim() || activeColumnFilterCount > 0) return filtered;

    const defaultYr =
      filterYear !== "all" && filterYear !== "none" ? Number(filterYear) : null;
    const spareCount = filtered.length === 0 ? 10 : Math.max(4, 10 - filtered.length);
    const extras = Array.from({ length: spareCount }, (_, i) => createAutoCepRow(i, defaultYr));
    return [...filtered, ...extras];
  }, [
    baseCepFilteredRows,
    columnFilters,
    columnSort,
    getCepCellInfoForFilter,
    getCepColKind,
    isUnlocked,
    search,
    activeColumnFilterCount,
    filterYear
  ]);

  const realVisibleCount = useMemo(
    () => visibleRows.filter((r) => !r.isAuto).length,
    [visibleRows]
  );

  // Vertical merges render whenever rows are in their natural spreadsheet order (unfiltered & unsorted)
  const allowVerticalMerges =
    activeColumnFilterCount === 0 && columnSort === null && !search.trim();

  // Precompute safe rendered rowSpan / colSpan and covered cells over visibleRows × CEP_COLS
  const mergeLayout = useMemo(() => {
    const spans = new Map<string, { rowSpan: number; colSpan: number }>();
    const coveredBy = new Map<string, { r: number; c: number }>();

    for (let r = 0; r < visibleRows.length; r++) {
      const row = visibleRows[r];
      for (let c = 0; c < CEP_COLS.length; c++) {
        const key = `${r}:${c}`;
        if (coveredBy.has(key)) continue;
        const st = row.styles?.[CEP_COLS[c].field];
        const wantRs =
          allowVerticalMerges && typeof st?.rowSpan === "number" && st.rowSpan > 1
            ? Math.min(Math.round(st.rowSpan), visibleRows.length - r)
            : 1;
        const wantCs =
          typeof st?.colSpan === "number" && st.colSpan > 1
            ? Math.min(Math.round(st.colSpan), CEP_COLS.length - c)
            : 1;
        if (wantRs <= 1 && wantCs <= 1) continue;

        let effRs = wantRs;
        let effCs = wantCs;
        // Shrink safely if another merge already claimed part of this box
        outer: for (let rr = r; rr < r + effRs; rr++) {
          for (let cc = c; cc < c + effCs; cc++) {
            if (rr === r && cc === c) continue;
            if (coveredBy.has(`${rr}:${cc}`)) {
              if (rr === r) effCs = cc - c;
              else effRs = rr - r;
              break outer;
            }
          }
        }
        if (effRs <= 1 && effCs <= 1) continue;

        spans.set(key, { rowSpan: effRs, colSpan: effCs });
        for (let rr = r; rr < r + effRs; rr++) {
          for (let cc = c; cc < c + effCs; cc++) {
            if (rr === r && cc === c) continue;
            coveredBy.set(`${rr}:${cc}`, { r, c });
          }
        }
      }
    }
    return { spans, coveredBy };
  }, [visibleRows, allowVerticalMerges]);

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
    editRevRef.current += 1;
    setUndoStack((prev) => [...prev.slice(-39), snap.map((r) => ({ ...r, styles: cloneStylesMap(r.styles) }))]);
  }, []);

  const handleUndo = useCallback(() => {
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const targetSnap = prev[prev.length - 1];
      editRevRef.current += 1;
      setRows((current) => {
        const curByUid = new Map(current.map((r) => [r.uid, r]));
        const snapUids = new Set(targetSnap.map((r) => r.uid));

        // Any already-persisted row absent from snapshot must be deleted in DB
        const toDelete: number[] = [];
        for (const cr of current) {
          const resolvedId = cr.id ?? assignedIdsRef.current[cr.uid] ?? null;
          if (resolvedId !== null && !snapUids.has(cr.uid)) {
            toDelete.push(resolvedId);
          }
        }
        if (toDelete.length > 0) {
          setDeletedIds((prevDel) => {
            const next = [...prevDel];
            for (const id of toDelete) {
              if (!next.includes(id)) next.push(id);
            }
            return next;
          });
        }

        const rowSig = (r: CepGridRow) =>
          JSON.stringify([r.year, r.machine, r.beforeText, r.afterText, r.resultText, r.styles]);

        const restoredIds = new Set<number>();
        const restored = targetSnap.map((sr) => {
          const existing = curByUid.get(sr.uid);
          const resolvedId = existing?.id ?? sr.id ?? assignedIdsRef.current[sr.uid] ?? null;
          if (resolvedId !== null) restoredIds.add(resolvedId);
          const changed = !existing || rowSig(existing) !== rowSig(sr);
          return {
            ...sr,
            id: resolvedId,
            styles: cloneStylesMap(sr.styles),
            dirty: sr.dirty || changed
          };
        });
        if (restoredIds.size > 0) {
          setDeletedIds((prevDel) => prevDel.filter((id) => !restoredIds.has(id)));
        }
        return restored;
      });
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
      const opsByUid = new Map<string, CepBatchOp>();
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
    (rawMatrix: string[][], overrideStart?: CellCoord, rawMerges?: ClipboardMergeSpan[]) => {
      if (!isUnlocked || rawMatrix.length === 0) return;

      const startR = overrideStart ? overrideStart.r : (selectionRange?.r1 ?? 0);
      const startC = overrideStart ? overrideStart.c : (selectionRange?.c1 ?? 0);
      const selRows = overrideStart || !selectionRange ? 1 : selectionRange.r2 - selectionRange.r1 + 1;
      const selCols = overrideStart || !selectionRange ? 1 : selectionRange.c2 - selectionRange.c1 + 1;

      // Skip accidental Excel header row ("Tahun | Mesin | ...")
      let matrix = rawMatrix;
      let headerOffset = 0;
      if (
        matrix.length > 1 &&
        startC === 0 &&
        matrix[0][0]?.trim().toLowerCase() === "tahun" &&
        matrix[0][1]?.trim().toLowerCase() === "mesin"
      ) {
        matrix = matrix.slice(1);
        headerOffset = 1;
      }

      if (matrix.length === 0) return;
      const srcRows = matrix.length;
      const srcCols = Math.max(...matrix.map((r) => r.length), 1);
      const { targetRows, targetCols } = resolvePasteDimensions(srcRows, srcCols, selRows, selCols);

      const defaultYr =
        filterYear !== "all" && filterYear !== "none" ? Number(filterYear) : null;

      const working = rows.map((r) => ({ ...r, styles: cloneStylesMap(r.styles) }));
      const byUid = new Map<string, CepGridRow>();
      for (const r of working) byUid.set(r.uid, r);

      let touchedAny = false;
      let touchedOtherYear = false;
      const activeFilterYr = filterYear !== "all" && filterYear !== "none" ? Number(filterYear) : null;
      const targetUidsByDr: Array<string | null> = new Array(targetRows).fill(null);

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
            resultText: "",
            styles: {}
          };
          isNew = true;
        }

        let updated = { ...target, styles: cloneStylesMap(target.styles) };
        for (let dc = 0; dc < targetCols; dc++) {
          const col = CEP_COLS[startC + dc];
          if (!col) break;
          const cellVal = srcRow[dc % srcCols] ?? "";
          updated = applyCepField(updated, col.field, cellVal);
          updated.styles = stripMergeMeta(updated.styles, col.field);
        }

        if (isNew) {
          if (cepRowHasData(updated) || cepRowHasStyle(updated)) {
            working.push(updated);
            byUid.set(updated.uid, updated);
            targetUidsByDr[dr] = updated.uid;
            touchedAny = true;
          }
        } else {
          const idx = working.findIndex((r) => r.uid === target!.uid);
          if (idx >= 0) {
            working[idx] = updated;
            byUid.set(updated.uid, updated);
            targetUidsByDr[dr] = updated.uid;
            touchedAny = true;
          }
        }

        if (activeFilterYr !== null && updated.year !== activeFilterYr) {
          touchedOtherYear = true;
        }
      }

      // Preserve Excel HTML clipboard merges (`rowspan` / `colspan`) automatically when pasted directly from Excel
      if (rawMerges && rawMerges.length > 0 && targetRows === srcRows) {
        for (const m of rawMerges) {
          const mr = m.r - headerOffset;
          if (mr < 0 || mr >= targetRows) continue;
          const mc = startC + m.c;
          if (mc < 0 || mc >= CEP_COLS.length) continue;
          const effRs = Math.min(m.rowSpan, targetRows - mr);
          const effCs = Math.min(m.colSpan, CEP_COLS.length - mc);
          if (effRs <= 1 && effCs <= 1) continue;

          const masterUid = targetUidsByDr[mr];
          if (!masterUid) continue;
          const masterIdx = working.findIndex((r) => r.uid === masterUid);
          if (masterIdx < 0) continue;

          working[masterIdx] = {
            ...working[masterIdx],
            dirty: true,
            isAuto: false,
            styles: setMergeMeta(working[masterIdx].styles, CEP_COLS[mc].field, {
              rowSpan: effRs > 1 ? effRs : undefined,
              colSpan: effCs > 1 ? effCs : undefined
            })
          };

          for (let dr = mr; dr < mr + effRs; dr++) {
            const subUid = targetUidsByDr[dr];
            if (!subUid) continue;
            const subIdx = working.findIndex((r) => r.uid === subUid);
            if (subIdx < 0) continue;
            let subRow = { ...working[subIdx], styles: cloneStylesMap(working[subIdx].styles) };
            for (let cc = mc; cc < mc + effCs; cc++) {
              if (dr === mr && cc === mc) continue;
              const f = CEP_COLS[cc].field;
              subRow = applyCepField(subRow, f, "");
              subRow.styles = setMergeMeta(subRow.styles, f, { merged: true });
            }
            working[subIdx] = subRow;
          }
          touchedAny = true;
        }
      }

      if (!touchedAny) return;
      pushUndo(rows);
      setRows(working.filter((r) => r.id !== null || cepRowHasData(r) || cepRowHasStyle(r)));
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

  const applyStyleToSelection = useCallback(
    (patch: { bg?: string | null; fg?: string | null; bold?: boolean | null } | null) => {
      if (!isUnlocked || !selectionRange) return;
      const opsByUid = new Map<string, CepBatchOp>();
      for (let r = selectionRange.r1; r <= selectionRange.r2; r++) {
        const row = visibleRows[r];
        if (!row) continue;
        for (let c = selectionRange.c1; c <= selectionRange.c2; c++) {
          const col = CEP_COLS[c];
          if (!col) continue;
          const entry = opsByUid.get(row.uid) ?? { template: row, ops: [], styleOps: [] };
          entry.styleOps!.push({ field: col.field, patch });
          opsByUid.set(row.uid, entry);
        }
      }
      if (opsByUid.size > 0) {
        pushUndo(rows);
        setRows((prev) => applyCepOps(prev, opsByUid, seqRef));
      }
      focusProxy();
    },
    [isUnlocked, selectionRange, visibleRows, rows, pushUndo, focusProxy]
  );

  const isActiveBold = useMemo(() => {
    if (!anchor) return false;
    const row = visibleRows[anchor.r];
    const col = CEP_COLS[anchor.c];
    if (!row || !col) return false;
    return Boolean(row.styles?.[col.field]?.bold);
  }, [anchor, visibleRows]);

  const handleToggleBold = useCallback(() => {
    applyStyleToSelection({ bold: !isActiveBold });
  }, [applyStyleToSelection, isActiveBold]);

  // Detect whether current selection contains any merged cell or spans >= 2 cells
  const { canMergeSelection, isSelectionMerged } = useMemo(() => {
    if (!isUnlocked || !selectionRange) {
      return { canMergeSelection: false, isSelectionMerged: false };
    }
    const { r1, r2, c1, c2 } = selectionRange;
    let hasMerged = false;
    for (let r = r1; r <= r2 && !hasMerged; r++) {
      for (let c = c1; c <= c2; c++) {
        const key = `${r}:${c}`;
        if (mergeLayout.spans.has(key) || mergeLayout.coveredBy.has(key)) {
          hasMerged = true;
          break;
        }
        const st = visibleRows[r]?.styles?.[CEP_COLS[c]?.field];
        if (st && ((st.rowSpan && st.rowSpan > 1) || (st.colSpan && st.colSpan > 1) || st.merged)) {
          hasMerged = true;
          break;
        }
      }
    }
    const multiCell = r2 > r1 || c2 > c1;
    return { canMergeSelection: multiCell, isSelectionMerged: hasMerged };
  }, [isUnlocked, selectionRange, mergeLayout, visibleRows]);

  const handleToggleMerge = useCallback(() => {
    if (!isUnlocked || !selectionRange) return;
    const { r1, r2, c1, c2 } = selectionRange;

    if (!isSelectionMerged && r2 > r1 && !allowVerticalMerges) {
      setFeedback({ type: "error", text: "Matikan filter/sort terlebih dahulu untuk merge vertikal." });
      return;
    }

    const working = rows.map((r) => ({ ...r, styles: cloneStylesMap(r.styles) }));
    const uidToIdx = new Map<string, number>();
    working.forEach((r, idx) => uidToIdx.set(r.uid, idx));

    const ensureRowIndex = (vIdx: number): number => {
      const vRow = visibleRows[vIdx];
      if (!vRow) return -1;
      const existingIdx = uidToIdx.get(vRow.uid);
      if (existingIdx !== undefined) return existingIdx;
      const materialized: CepGridRow = {
        ...vRow,
        uid: `new_${seqRef.current++}`,
        id: null,
        dirty: true,
        isAuto: false,
        styles: cloneStylesMap(vRow.styles)
      };
      const newIdx = working.length;
      working.push(materialized);
      uidToIdx.set(vRow.uid, newIdx);
      uidToIdx.set(materialized.uid, newIdx);
      return newIdx;
    };

    const unmergeIntersecting = (topR: number, botR: number, leftC: number, rightC: number) => {
      // Collect all merge groups intersecting the target box
      const masters = new Set<string>();
      for (let r = topR; r <= botR; r++) {
        for (let c = leftC; c <= rightC; c++) {
          const k = `${r}:${c}`;
          const cov = mergeLayout.coveredBy.get(k);
          if (cov) {
            masters.add(`${cov.r}:${cov.c}`);
          } else if (mergeLayout.spans.has(k)) {
            masters.add(k);
          } else {
            // Also clear any raw merge flags on cells directly inside range (e.g. while filtered)
            const wIdx = uidToIdx.get(visibleRows[r]?.uid ?? "");
            if (wIdx !== undefined && CEP_COLS[c]) {
              working[wIdx] = {
                ...working[wIdx],
                dirty: true,
                styles: stripMergeMeta(working[wIdx].styles, CEP_COLS[c].field)
              };
            }
          }
        }
      }

      for (const mKey of masters) {
        const [mr, mc] = mKey.split(":").map(Number);
        const span = mergeLayout.spans.get(mKey);
        const rs = span?.rowSpan ?? 1;
        const cs = span?.colSpan ?? 1;
        for (let rr = mr; rr < mr + rs; rr++) {
          const wIdx = uidToIdx.get(visibleRows[rr]?.uid ?? "");
          if (wIdx === undefined) continue;
          let nextStyles = cloneStylesMap(working[wIdx].styles);
          for (let cc = mc; cc < mc + cs; cc++) {
            const col = CEP_COLS[cc];
            if (col) nextStyles = stripMergeMeta(nextStyles, col.field);
          }
          working[wIdx] = { ...working[wIdx], dirty: true, styles: nextStyles };
        }
      }
    };

    if (isSelectionMerged) {
      unmergeIntersecting(r1, r2, c1, c2);
      pushUndo(rows);
      setRows(working);
      setAnchor({ r: r1, c: c1 });
      setFocusCell({ r: r1, c: c1 });
      focusProxy();
      return;
    }

    if (!canMergeSelection) return;

    // Clear any partial merges touching the target rectangle first
    unmergeIntersecting(r1, r2, c1, c2);

    // Find first non-empty value inside selection (top-left priority, matching Excel Merge & Center)
    const masterCol = CEP_COLS[c1];
    let keptVal = "";
    for (let r = r1; r <= r2 && !keptVal; r++) {
      const vRow = visibleRows[r];
      if (!vRow) continue;
      for (let c = c1; c <= c2; c++) {
        const f = CEP_COLS[c].field;
        const val = getCepCellStr(vRow, f).trim();
        if (val) {
          if (masterCol.field === "year") {
            const n = Number(val);
            if (Number.isFinite(n) && n >= 2000 && n <= 2100) {
              keptVal = String(Math.round(n));
              break;
            }
          } else {
            keptVal = val;
            break;
          }
        }
      }
    }

    const rowSpan = r2 - r1 + 1;
    const colSpan = c2 - c1 + 1;

    for (let r = r1; r <= r2; r++) {
      const wIdx = ensureRowIndex(r);
      if (wIdx < 0) continue;
      let rowCopy = { ...working[wIdx], styles: cloneStylesMap(working[wIdx].styles) };
      for (let c = c1; c <= c2; c++) {
        const f = CEP_COLS[c].field;
        if (r === r1 && c === c1) {
          rowCopy = applyCepField(rowCopy, f, keptVal);
          rowCopy.styles = setMergeMeta(rowCopy.styles, f, {
            rowSpan: rowSpan > 1 ? rowSpan : undefined,
            colSpan: colSpan > 1 ? colSpan : undefined
          });
        } else {
          rowCopy = applyCepField(rowCopy, f, "");
          rowCopy.styles = setMergeMeta(rowCopy.styles, f, { merged: true });
        }
      }
      working[wIdx] = rowCopy;
    }

    pushUndo(rows);
    setRows(working);
    setAnchor({ r: r1, c: c1 });
    setFocusCell({ r: r2, c: c2 });
    focusProxy();
  }, [
    isUnlocked,
    selectionRange,
    isSelectionMerged,
    canMergeSelection,
    allowVerticalMerges,
    rows,
    visibleRows,
    mergeLayout,
    pushUndo,
    focusProxy
  ]);

  const clearSelectedValues = useCallback(() => {
    if (!isUnlocked || !selectionRange) return;
    const opsByUid = new Map<string, CepBatchOp>();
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
    focusProxy();
  }, [isUnlocked, selectionRange, visibleRows, rows, pushUndo, focusProxy]);

  const deleteSelectedRows = useCallback(() => {
    if (!isUnlocked || !selectionRange) return;
    const targets: CepGridRow[] = [];
    for (let r = selectionRange.r1; r <= selectionRange.r2; r++) {
      const row = visibleRows[r];
      if (row && !row.isAuto) targets.push(row);
    }
    if (targets.length === 0) return;
    const targetUids = new Set(targets.map((t) => t.uid));
    pushUndo(rows);
    setRows((prev) => {
      // Unmerge any vertical spans that cross deleted rows so remaining rows stay valid
      const next = prev.map((r) => ({ ...r, styles: cloneStylesMap(r.styles) }));
      for (let i = 0; i < next.length; i++) {
        for (const col of CEP_COLS) {
          const rs = next[i].styles?.[col.field]?.rowSpan ?? 1;
          if (rs > 1) {
            let touchesDeleted = false;
            for (let k = i; k < Math.min(next.length, i + rs); k++) {
              if (targetUids.has(next[k].uid)) {
                touchesDeleted = true;
                break;
              }
            }
            if (touchesDeleted) {
              for (let k = i; k < Math.min(next.length, i + rs); k++) {
                next[k] = {
                  ...next[k],
                  dirty: true,
                  styles: stripMergeMeta(next[k].styles, col.field)
                };
              }
            }
          }
        }
      }
      return next.filter((r) => !targetUids.has(r.uid));
    });
    const dbIds = targets.map((t) => t.id).filter((id): id is number => id !== null);
    if (dbIds.length > 0) {
      setDeletedIds((prev) => {
        const next = [...prev];
        for (const id of dbIds) {
          if (!next.includes(id)) next.push(id);
        }
        return next;
      });
    }
    setEditingCell(null);
    focusProxy();
  }, [isUnlocked, selectionRange, visibleRows, rows, pushUndo, focusProxy]);

  // Finalize drag selection or multi-cell fill-handle copy-down
  useEffect(() => {
    if (!isSelectingRange && !fillSourceRange) return;
    const onUp = () => {
      if (fillSourceRange && fillPreviewRange) {
        const srcHeight = fillSourceRange.r2 - fillSourceRange.r1 + 1;
        const opsByUid = new Map<string, CepBatchOp>();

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
            const entry = opsByUid.get(targetRow.uid) ?? { template: targetRow, ops: [], styleOps: [] };
            entry.ops.push({ field: col.field, val: getCepCellStr(srcRow, col.field) });
            const srcStyle = srcRow.styles?.[col.field];
            if (srcStyle) {
              entry.styleOps!.push({
                field: col.field,
                patch: { bg: srcStyle.bg ?? null, fg: srcStyle.fg ?? null, bold: srcStyle.bold ?? null }
              });
            }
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
      const opsByUid = new Map<string, CepBatchOp>();

      for (let r = range.r2 + 1; r <= endRow; r++) {
        const target = visibleRows[r];
        if (!target) continue;
        const sr = range.r1 + ((r - range.r1) % srcHeight);
        const srcRow = visibleRows[sr];
        if (!srcRow) continue;
        for (let c = range.c1; c <= range.c2; c++) {
          const col = CEP_COLS[c];
          if (!col) continue;
          const entry = opsByUid.get(target.uid) ?? { template: target, ops: [], styleOps: [] };
          entry.ops.push({ field: col.field, val: getCepCellStr(srcRow, col.field) });
          const srcStyle = srcRow.styles?.[col.field];
          if (srcStyle) {
            entry.styleOps!.push({
              field: col.field,
              patch: { bg: srcStyle.bg ?? null, fg: srcStyle.fg ?? null, bold: srcStyle.bold ?? null }
            });
          }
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
      const pastedMerges = extractClipboardMerges(e.clipboardData);
      applyPastedMatrix(matrix, undefined, pastedMerges);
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

      if (isCtrl && lowerKey === "b") {
        e.preventDefault();
        handleToggleBold();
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
        clearSelectedValues();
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
    handleToggleBold,
    clearSelectedValues,
    startEditing,
    applyPastedMatrix,
    buildSelectedTsv
  ]);

  const latestStateRef = useRef({
    isUnlocked,
    loading,
    rows,
    deletedIds,
    editingCell,
    draftVal,
    visibleRows
  });
  latestStateRef.current = {
    isUnlocked,
    loading,
    rows,
    deletedIds,
    editingCell,
    draftVal,
    visibleRows
  };

  const buildCepBatchPayload = useCallback(
    (includeActiveEditor: boolean, extraAssigned?: Record<string, number>) => {
      const snap = latestStateRef.current;
      let working = snap.rows;
      let committedInline = false;

      if (includeActiveEditor && snap.editingCell) {
        const target = snap.visibleRows[snap.editingCell.r];
        const col = CEP_COLS[snap.editingCell.c];
        if (target && col && snap.draftVal !== getCepCellStr(target, col.field)) {
          const opsByUid = new Map<string, CepBatchOp>();
          opsByUid.set(target.uid, { template: target, ops: [{ field: col.field, val: snap.draftVal }] });
          working = applyCepOps(working, opsByUid, seqRef);
          committedInline = true;
        }
      }

      const idLookup = { ...assignedIdsRef.current, ...(extraAssigned ?? {}) };
      const dirtyItems = working
        .map((r, idx) => ({ row: r, sortOrder: idx + 1 }))
        .filter(
          ({ row }) =>
            !row.isAuto &&
            row.dirty &&
            (row.id !== null ||
              idLookup[row.uid] !== undefined ||
              cepRowHasText(row) ||
              cepRowHasStyle(row))
        );

      const apiItems = dirtyItems.map(({ row, sortOrder }) => ({
        id: row.id ?? idLookup[row.uid] ?? null,
        clientUid: row.uid,
        year: row.year,
        machine: row.machine.trim(),
        beforeText: row.beforeText.trim(),
        afterText: row.afterText.trim(),
        resultText: row.resultText.trim(),
        sortOrder,
        cellStyles: row.styles
      }));

      return {
        working,
        committedInline,
        apiItems,
        sentUids: new Set(dirtyItems.map(({ row }) => row.uid)),
        sentDeletedIds: [...snap.deletedIds]
      };
    },
    []
  );

  const persistChanges = useCallback(
    async (lockAfterSave: boolean, isAutoSave = false) => {
      if (lockAfterSave) lockAfterFlightRef.current = true;

      if (inFlightRef.current) {
        rerunAfterFlightRef.current = true;
        return;
      }

      const includeInline = !isAutoSave || lockAfterSave;
      const built = buildCepBatchPayload(includeInline);

      if (includeInline && latestStateRef.current.editingCell && isMountedRef.current) {
        if (built.committedInline) {
          editRevRef.current += 1;
          setRows(built.working);
        }
        skipBlurRef.current = true;
        setEditingCell(null);
      }

      if (built.apiItems.length === 0 && built.sentDeletedIds.length === 0) {
        if (lockAfterFlightRef.current) {
          lockAfterFlightRef.current = false;
          lockEditing();
        }
        return;
      }

      const revAtStart = editRevRef.current;
      inFlightRef.current = true;
      inFlightRevRef.current = revAtStart;

      if (isMountedRef.current) {
        setSaveStatus("saving");
        if (!isAutoSave) setSaving(true);
      }

      const runPromise = (async (): Promise<Record<string, number>> => {
        try {
          const res = await saveProgramCepBatchApi({
            items: built.apiItems,
            deletedIds: built.sentDeletedIds,
            isAutoSave
          });

          const newAssigned = res.assignedIds ?? {};
          assignedIdsRef.current = { ...assignedIdsRef.current, ...newAssigned };

          if (!isMountedRef.current) {
            setCepDraft(null);
            return assignedIdsRef.current;
          }

          setServerItems(res.items);

          if (built.sentDeletedIds.length > 0) {
            const delSet = new Set(built.sentDeletedIds);
            setDeletedIds((prev) => prev.filter((id) => !delSet.has(id)));
          }

          if (editRevRef.current === revAtStart) {
            setRows((prev) =>
              prev.map((row) => {
                const assignedId = newAssigned[row.uid];
                const nextId = row.id ?? assignedId ?? null;
                return built.sentUids.has(row.uid) ? { ...row, id: nextId, dirty: false } : row;
              })
            );
            setCepDraft(null);
            setSaveStatus("saved");
            setFeedback((prev) => (prev?.type === "error" ? null : prev));
          } else {
            // Attach newly assigned DB IDs immediately so follow-up save UPDATEs instead of duplicating
            if (Object.keys(newAssigned).length > 0) {
              setRows((prev) =>
                prev.map((row) =>
                  row.id === null && newAssigned[row.uid] !== undefined
                    ? { ...row, id: newAssigned[row.uid] }
                    : row
                )
              );
            }
            rerunAfterFlightRef.current = true;
          }
          return assignedIdsRef.current;
        } catch (err: any) {
          lockAfterFlightRef.current = false;
          if (isMountedRef.current) {
            setSaveStatus("error");
            setFeedback({ type: "error", text: err?.message || "Gagal menyimpan." });
          }
          return assignedIdsRef.current;
        } finally {
          inFlightRef.current = false;
          inFlightRevRef.current = -1;
          activeSavePromiseRef.current = null;
          if (isMountedRef.current) setSaving(false);

          if (rerunAfterFlightRef.current && isMountedRef.current && latestStateRef.current.isUnlocked) {
            rerunAfterFlightRef.current = false;
            const shouldLock = lockAfterFlightRef.current;
            void persistChanges(shouldLock, true);
          } else if (lockAfterFlightRef.current) {
            lockAfterFlightRef.current = false;
            if (isMountedRef.current) lockEditing();
          }
        }
      })();

      activeSavePromiseRef.current = trackBigDataSave(runPromise);
      await activeSavePromiseRef.current;
    },
    [buildCepBatchPayload, lockEditing, setCepDraft]
  );

  // Automatic debounced save (1s after any edit, paste, color change, delete, or undo)
  useEffect(() => {
    if (!isUnlocked || loading || dirtyCount === 0) return;
    setSaveStatus((prev) => (prev === "saving" ? "saving" : "pending"));
    const timer = window.setTimeout(() => {
      void persistChanges(false, true);
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [isUnlocked, loading, dirtyCount, rows, deletedIds, persistChanges]);

  // Auto-save on tab hide, close, or route unmount (chained after any in-flight INSERT so IDs match!)
  useEffect(() => {
    const flushOnLeave = () => {
      const snap = latestStateRef.current;
      if (!snap.isUnlocked || snap.loading) return;
      const built = buildCepBatchPayload(true);
      if (built.apiItems.length === 0 && built.sentDeletedIds.length === 0) return;
      if (
        (inFlightRef.current && inFlightRevRef.current === editRevRef.current && !built.committedInline) ||
        (lastFlushedRevRef.current === editRevRef.current && !built.committedInline)
      ) {
        return;
      }
      lastFlushedRevRef.current = editRevRef.current;
      const prevFlight = activeSavePromiseRef.current;
      const p = prevFlight
        ? prevFlight.then((resolvedIds) => {
            const patched = built.apiItems.map((it) => ({
              ...it,
              id: it.id ?? resolvedIds[it.clientUid] ?? null
            }));
            return flushProgramCepBatchKeepalive({ items: patched, deletedIds: built.sentDeletedIds });
          })
        : flushProgramCepBatchKeepalive({ items: built.apiItems, deletedIds: built.sentDeletedIds });
      trackBigDataSave(p);
      setCepDraft(null);
    };

    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        const snap = latestStateRef.current;
        if (snap.isUnlocked && !snap.loading) {
          void persistChanges(false, true);
        }
      }
    };

    const onPageHide = () => {
      flushOnLeave();
    };

    window.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      flushOnLeave();
    };
  }, [buildCepBatchPayload, persistChanges, setCepDraft]);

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
          applyPastedMatrix(matrix, undefined, extractClipboardMerges(e.clipboardData));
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

                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void persistChanges(true, false)}
                    className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-[13px] font-extrabold shadow-sm disabled:opacity-50 transition cursor-pointer"
                  >
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
                    </svg>
                    <span>{saving ? "Menyimpan..." : "Done"}</span>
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
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm sm:text-base font-extrabold uppercase tracking-wide text-slate-800 dark:text-slate-100">
              PROGRAM CEP
            </h3>
            {baseCepFilteredRows.length > 0 && (
              <span className="font-mono text-xs sm:text-sm font-bold text-slate-500 dark:text-slate-400">
                {activeColumnFilterCount > 0
                  ? `(${realVisibleCount} / ${baseCepFilteredRows.length})`
                  : `(${realVisibleCount})`}
              </span>
            )}
            {(activeColumnFilterCount > 0 || columnSort !== null) && (
              <button
                type="button"
                onClick={handleResetAllFilters}
                className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border border-sky-500/35 bg-sky-100/85 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 text-xs font-bold hover:bg-sky-200/80 dark:hover:bg-sky-500/25 transition cursor-pointer"
              >
                <span>
                  {activeColumnFilterCount > 0 ? `Filter (${activeColumnFilterCount})` : "Sort aktif"}
                </span>
                <span>· Reset ✕</span>
              </button>
            )}
            {isUnlocked && (
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-[11px] font-extrabold ${
                  saveStatus === "error"
                    ? "bg-rose-500/15 border-rose-500/35 text-rose-700 dark:text-rose-300"
                    : saveStatus === "saving" || saveStatus === "pending"
                      ? "bg-sky-500/15 border-sky-500/35 text-sky-700 dark:text-sky-300"
                      : "bg-emerald-500/15 border-emerald-500/35 text-emerald-700 dark:text-emerald-300"
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    saveStatus === "error"
                      ? "bg-rose-500"
                      : saveStatus === "saving" || saveStatus === "pending"
                        ? "bg-sky-500 animate-pulse"
                        : "bg-emerald-500"
                  }`}
                />
                {saveStatus === "error"
                  ? "Gagal simpan"
                  : saveStatus === "saving" || saveStatus === "pending"
                    ? "Menyimpan..."
                    : saveStatus === "saved"
                      ? "Tersimpan"
                      : "Auto-save"}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isUnlocked && selectedCellCount > 1 && (
              <span className="font-mono text-xs font-bold text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800 px-2 py-1 rounded-lg">
                {selectedCellCount} sel
              </span>
            )}
            {isUnlocked && undoStack.length > 0 && (
              <button
                type="button"
                onClick={handleUndo}
                title="Undo (Ctrl+Z)"
                className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                ↺ Undo
              </button>
            )}
            <SpreadsheetFormatBar
              fontSize={fontSize}
              onChangeFontSize={handleChangeFontSize}
              editingEnabled={isUnlocked}
              hasSelection={selectionRange !== null}
              isActiveBold={isActiveBold}
              onApplyFillColor={(hex) => applyStyleToSelection({ bg: hex })}
              onApplyTextColor={(hex) => applyStyleToSelection({ fg: hex })}
              onToggleBold={handleToggleBold}
              onClearFormat={() => applyStyleToSelection(null)}
              canMerge={canMergeSelection}
              isSelectionMerged={isSelectionMerged}
              onToggleMerge={handleToggleMerge}
            />
          </div>
        </div>

        <div
          className={`overflow-x-auto scrollbar-thin rounded-xl border border-slate-300 dark:border-slate-700 ${
            isUnlocked ? "select-none" : ""
          }`}
        >
          <table
            className="isolate w-full border-collapse text-left"
            style={{ minWidth: `${sizing.tableMinW}px`, fontSize: `${fontSize}px`, lineHeight: 1.45 }}
          >
            <thead>
              <tr
                className="bg-[#f4b084] dark:bg-amber-900/70 text-slate-950 dark:text-amber-50 font-extrabold text-center"
                style={{ fontSize: `${sizing.headerFontSize}px` }}
              >
                {CEP_COLS.map((col) => {
                  const w = Math.round(col.baseWidth * sizing.scale);
                  const isFiltered = isColumnRuleActive(columnFilters[col.field]);
                  const sortDir = columnSort?.colId === col.field ? columnSort.direction : null;
                  return (
                    <th
                      key={col.field}
                      style={{
                        padding: `${sizing.cellPadY}px ${sizing.cellPadX}px`,
                        minWidth: `${w}px`,
                        ...(col.isFlex ? {} : { width: `${w}px` })
                      }}
                      className="border border-slate-400/80 dark:border-slate-600"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex-1 text-center">{col.label}</span>
                        <ExcelHeaderFilterButton
                          active={isFiltered}
                          sortDirection={sortDir}
                          title={`Filter & Sort "${col.label}"`}
                          onClick={(e) => {
                            const rect = e.currentTarget.getBoundingClientRect();
                            setFilterPopover((prev) =>
                              prev?.colId === col.field
                                ? null
                                : {
                                    colId: col.field,
                                    colLabel: col.label,
                                    colKind: getCepColKind(col.field),
                                    rect: {
                                      left: rect.left,
                                      right: rect.right,
                                      top: rect.top,
                                      bottom: rect.bottom
                                    }
                                  }
                            );
                          }}
                        />
                      </div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="text-slate-800 dark:text-slate-200">
              {loading ? (
                <tr>
                  <td colSpan={CEP_COLS.length} className="p-10 text-center text-slate-400 font-semibold">
                    Memuat...
                  </td>
                </tr>
              ) : visibleRows.length === 0 ? (
                <tr>
                  <td colSpan={CEP_COLS.length} className="p-10 text-center text-slate-400 font-semibold">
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
                      const cellKey = `${rIdx}:${cIdx}`;
                      if (mergeLayout.coveredBy.has(cellKey)) return null;
                      const spanInfo = mergeLayout.spans.get(cellKey);
                      const effRowSpan = spanInfo?.rowSpan ?? 1;
                      const effColSpan = spanInfo?.colSpan ?? 1;
                      const cellR2 = rIdx + effRowSpan - 1;
                      const cellC2 = cIdx + effColSpan - 1;

                      const isAnchor =
                        isUnlocked &&
                        anchor !== null &&
                        anchor.r >= rIdx &&
                        anchor.r <= cellR2 &&
                        anchor.c >= cIdx &&
                        anchor.c <= cellC2;
                      const isEditing = isUnlocked && editingCell?.r === rIdx && editingCell?.c === cIdx;
                      const isInRange =
                        isUnlocked &&
                        selectionRange !== null &&
                        selectionRange.r1 <= cellR2 &&
                        selectionRange.r2 >= rIdx &&
                        selectionRange.c1 <= cellC2 &&
                        selectionRange.c2 >= cIdx;
                      const isInFill =
                        isUnlocked &&
                        fillPreviewRange !== null &&
                        fillPreviewRange.c1 <= cellC2 &&
                        fillPreviewRange.c2 >= cIdx &&
                        fillPreviewRange.r1 <= cellR2 &&
                        fillPreviewRange.r2 >= rIdx &&
                        !(
                          fillSourceRange &&
                          rIdx >= fillSourceRange.r1 &&
                          cellR2 <= fillSourceRange.r2 &&
                          cIdx >= fillSourceRange.c1 &&
                          cellC2 <= fillSourceRange.c2
                        );
                      const showHandle =
                        isUnlocked &&
                        !isEditing &&
                        selectionRange !== null &&
                        selectionRange.r2 >= rIdx &&
                        selectionRange.r2 <= cellR2 &&
                        selectionRange.c2 >= cIdx &&
                        selectionRange.c2 <= cellC2;

                      const displayVal = getCepCellStr(row, col.field);
                      const customStyle = row.styles?.[col.field];
                      const isMergedCell = effRowSpan > 1 || effColSpan > 1;
                      const cellStyle =
                        col.field === "year"
                          ? "font-mono font-extrabold text-center text-slate-900 dark:text-white whitespace-nowrap"
                          : col.field === "machine"
                            ? `font-bold text-slate-900 dark:text-slate-100 whitespace-pre-line leading-snug ${isMergedCell ? "text-center" : ""}`
                            : col.field === "resultText"
                              ? "text-center font-semibold text-emerald-700 dark:text-emerald-300 whitespace-pre-line leading-snug"
                              : `text-slate-700 dark:text-slate-200 whitespace-pre-line leading-relaxed ${effColSpan > 1 ? "text-center" : ""}`;

                      const rangeBorderCls = isInRange
                        ? [
                            rIdx <= selectionRange!.r1 ? "!border-t-sky-600" : "",
                            cellR2 >= selectionRange!.r2 ? "!border-b-sky-600" : "",
                            cIdx <= selectionRange!.c1 ? "!border-l-sky-600" : "",
                            cellC2 >= selectionRange!.c2 ? "!border-r-sky-600" : ""
                          ].join(" ")
                        : "";

                      const overlayShadows: string[] = [];
                      if (isInFill) {
                        overlayShadows.push("inset 0 0 0 9999px rgba(14, 165, 233, 0.28)");
                      } else if (isAnchor) {
                        overlayShadows.push("inset 0 0 0 2px #0284c7");
                        overlayShadows.push("inset 0 0 0 9999px rgba(14, 165, 233, 0.16)");
                      } else if (isInRange) {
                        overlayShadows.push("inset 0 0 0 9999px rgba(14, 165, 233, 0.16)");
                      }

                      const w = Math.round(col.baseWidth * sizing.scale);
                      const tdInlineStyle: React.CSSProperties = {
                        padding: isEditing ? "4px" : `${sizing.cellPadY}px ${sizing.cellPadX}px`,
                        minWidth: `${w}px`,
                        ...(col.isFlex || effColSpan > 1 ? {} : { width: `${w}px` }),
                        ...(customStyle?.bg ? { backgroundColor: customStyle.bg } : {}),
                        ...(customStyle?.fg ? { color: customStyle.fg } : {}),
                        ...(customStyle?.bold ? { fontWeight: 800 } : {}),
                        ...(overlayShadows.length > 0 ? { boxShadow: overlayShadows.join(", ") } : {})
                      };

                      const useClassSelectionBg = !customStyle?.bg;

                      return (
                        <td
                          key={col.field}
                          rowSpan={effRowSpan > 1 ? effRowSpan : undefined}
                          colSpan={effColSpan > 1 ? effColSpan : undefined}
                          style={tdInlineStyle}
                          onMouseDown={(e) => {
                            if (!isUnlocked || isEditing || e.button !== 0) return;
                            e.preventDefault();
                            setContextMenu(null);
                            if (editingCell) {
                              skipBlurRef.current = true;
                              commitEditor(editingCell, draftVal);
                            }
                            if (e.shiftKey && anchor) setFocusCell({ r: cellR2, c: cellC2 });
                            else {
                              setAnchor({ r: rIdx, c: cIdx });
                              setFocusCell({ r: cellR2, c: cellC2 });
                              setIsSelectingRange(true);
                            }
                            focusProxy();
                          }}
                          onContextMenu={(e) => {
                            if (!isUnlocked || isEditing) return;
                            e.preventDefault();
                            let activeRange = selectionRange;
                            const inside =
                              activeRange !== null &&
                              activeRange.r1 <= cellR2 &&
                              activeRange.r2 >= rIdx &&
                              activeRange.c1 <= cellC2 &&
                              activeRange.c2 >= cIdx;
                            if (!inside) {
                              setAnchor({ r: rIdx, c: cIdx });
                              setFocusCell({ r: cellR2, c: cellC2 });
                              activeRange = { r1: rIdx, r2: cellR2, c1: cIdx, c2: cellC2 };
                            }
                            let deletable = 0;
                            for (let rr = activeRange!.r1; rr <= activeRange!.r2; rr++) {
                              if (visibleRows[rr] && !visibleRows[rr].isAuto) deletable++;
                            }
                            setContextMenu({
                              x: e.clientX,
                              y: e.clientY,
                              canDeleteRows: deletable > 0,
                              rowCount: deletable
                            });
                          }}
                          onMouseEnter={() => {
                            if (!isUnlocked) return;
                            if (fillSourceRange) setFillTarget({ r: cellR2, c: cellC2 });
                            else if (isSelectingRange) setFocusCell({ r: cellR2, c: cellC2 });
                          }}
                          onDoubleClick={() => {
                            if (!isUnlocked) return;
                            startEditing({ r: rIdx, c: cIdx });
                          }}
                          className={`relative align-middle ${
                            isEditing ? "z-[6]" : isAnchor || showHandle ? "z-[5]" : ""
                          } border border-slate-300/85 dark:border-slate-700 ${cellStyle} ${
                            isUnlocked ? "cursor-cell" : ""
                          } ${rangeBorderCls} ${
                            isInFill
                              ? `${useClassSelectionBg ? "!bg-sky-200/70 dark:!bg-sky-800/50" : ""} outline-dashed outline-1 outline-sky-600 -outline-offset-1`
                              : isAnchor && useClassSelectionBg
                                ? "!bg-sky-100/80 dark:!bg-sky-900/40"
                                : isInRange && useClassSelectionBg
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
                                    applyPastedMatrix(matrix, { r: rIdx, c: cIdx }, extractClipboardMerges(e.clipboardData));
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
                                style={{ fontSize: `${fontSize}px` }}
                                className="w-full rounded-lg border-2 border-sky-600 bg-white dark:bg-slate-800 px-2.5 py-1.5 font-normal text-left text-slate-900 dark:text-white focus:outline-none select-text"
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
                                    applyPastedMatrix(matrix, { r: rIdx, c: cIdx }, extractClipboardMerges(e.clipboardData));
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
                                style={{ fontSize: `${fontSize}px` }}
                                className="w-full rounded-lg border-2 border-sky-600 bg-white dark:bg-slate-800 px-2 py-1.5 font-mono font-bold text-center text-slate-900 dark:text-white focus:outline-none select-text"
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
                              style={{
                                width: `${sizing.handleSize}px`,
                                height: `${sizing.handleSize}px`,
                                right: `${-Math.floor(sizing.handleSize / 2)}px`,
                                bottom: `${-Math.floor(sizing.handleSize / 2)}px`
                              }}
                              className="absolute z-[2] bg-sky-600 border border-white rounded-[1px] cursor-crosshair shadow-sm hover:scale-125 transition-transform"
                            />
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <SpreadsheetContextMenu
        menu={contextMenu}
        onClose={() => setContextMenu(null)}
        onClearValues={clearSelectedValues}
        onClearFormat={() => applyStyleToSelection(null)}
        onDeleteRows={deleteSelectedRows}
        canMerge={canMergeSelection}
        isSelectionMerged={isSelectionMerged}
        onToggleMerge={handleToggleMerge}
      />

      <ExcelColumnFilterPopover
        anchor={filterPopover}
        cellInfos={popoverCellInfos}
        currentRule={filterPopover ? columnFilters[filterPopover.colId] : undefined}
        currentSort={columnSort}
        onApplyRule={handleApplyColumnFilter}
        onApplySort={handleApplyColumnSort}
        onClose={() => setFilterPopover(null)}
      />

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
