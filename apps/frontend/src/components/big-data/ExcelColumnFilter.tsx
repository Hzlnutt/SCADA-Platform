import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { BigDataCellStyle } from "../../data/bigDataDashboard1";
import { useSystemStore } from "../../store/system.store";

export const EXCEL_BLANK_TOKEN = "__EXCEL_BLANK__";

export type ExcelColumnKind = "number" | "text" | "month";

export type NumberFilterOp = "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "between";
export type TextFilterOp = "eq" | "neq" | "contains" | "not_contains" | "starts_with" | "ends_with";

export interface ExcelColorFilter {
  mode: "bg" | "fg";
  /** Hex color (`#rrggbb`) or `"__NONE__"` for No Fill / Automatic text */
  color: string;
}

export interface ExcelConditionFilter {
  kind: "number" | "text";
  op: NumberFilterOp | TextFilterOp;
  val1: string;
  val2?: string;
}

export interface ExcelColumnFilterRule {
  /** If defined, ONLY rows whose display token is in this Set pass. `undefined` means all values allowed. */
  selectedValues?: Set<string>;
  colorFilter?: ExcelColorFilter | null;
  condition?: ExcelConditionFilter | null;
}

export interface ExcelSortState {
  colId: string;
  direction: "asc" | "desc";
  /** Optional "Sort by Color" — rows matching this color float to the top */
  colorPriority?: ExcelColorFilter | null;
}

export interface ExcelColumnCellInfo {
  /** Formatted string matching what the user sees in the cell (or "" when blank) */
  display: string;
  /** True when the cell is empty / null / undefined / "-" blank */
  isBlank: boolean;
  /** Numeric value when column is numeric (or month index 1..12 for month column) */
  numVal: number | null;
  /** Custom style applied to this cell (for Filter by Color / Sort by Color) */
  style?: BigDataCellStyle;
}

const MONTH_ORDER: Record<string, number> = {
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12
};

export function isColumnRuleActive(rule: ExcelColumnFilterRule | undefined): boolean {
  if (!rule) return false;
  return Boolean(rule.selectedValues !== undefined || rule.colorFilter || rule.condition);
}

export function countActiveColumnFilters(
  filters: Record<string, ExcelColumnFilterRule>
): number {
  let n = 0;
  for (const rule of Object.values(filters)) {
    if (isColumnRuleActive(rule)) n++;
  }
  return n;
}

function normalizeColor(c: string | undefined): string {
  return c ? c.trim().toLowerCase() : "__NONE__";
}

function getValueToken(info: ExcelColumnCellInfo): string {
  return info.isBlank ? EXCEL_BLANK_TOKEN : info.display;
}

export function matchesColumnFilter(
  info: ExcelColumnCellInfo,
  rule: ExcelColumnFilterRule | undefined
): boolean {
  if (!rule) return true;

  // 1. Value checklist filter
  if (rule.selectedValues !== undefined) {
    const token = getValueToken(info);
    if (!rule.selectedValues.has(token)) return false;
  }

  // 2. Color filter
  if (rule.colorFilter) {
    const actual =
      rule.colorFilter.mode === "bg"
        ? normalizeColor(info.style?.bg)
        : normalizeColor(info.style?.fg);
    if (actual !== rule.colorFilter.color) return false;
  }

  // 3. Number / Text condition filter
  if (rule.condition) {
    const cond = rule.condition;
    if (cond.kind === "number") {
      if (info.numVal === null || !Number.isFinite(info.numVal)) return false;
      const n1 = Number(cond.val1.replace(/,/g, "").trim());
      if (!Number.isFinite(n1)) return true;
      const v = info.numVal;
      switch (cond.op as NumberFilterOp) {
        case "eq":
          return Math.abs(v - n1) < 1e-9;
        case "neq":
          return Math.abs(v - n1) >= 1e-9;
        case "gt":
          return v > n1;
        case "gte":
          return v >= n1;
        case "lt":
          return v < n1;
        case "lte":
          return v <= n1;
        case "between": {
          const n2 = Number((cond.val2 ?? "").replace(/,/g, "").trim());
          if (!Number.isFinite(n2)) return v >= n1;
          const lo = Math.min(n1, n2);
          const hi = Math.max(n1, n2);
          return v >= lo && v <= hi;
        }
      }
    } else {
      const hay = info.isBlank ? "" : info.display.toLowerCase();
      const needle = cond.val1.trim().toLowerCase();
      if (!needle) return true;
      switch (cond.op as TextFilterOp) {
        case "eq":
          return hay === needle;
        case "neq":
          return hay !== needle;
        case "contains":
          return hay.includes(needle);
        case "not_contains":
          return !hay.includes(needle);
        case "starts_with":
          return hay.startsWith(needle);
        case "ends_with":
          return hay.endsWith(needle);
      }
    }
  }

  return true;
}

export function applyExcelFiltersAndSort<T>(
  rows: T[],
  filters: Record<string, ExcelColumnFilterRule>,
  sort: ExcelSortState | null,
  getCellInfo: (row: T, colId: string) => ExcelColumnCellInfo,
  getColKind: (colId: string) => ExcelColumnKind
): T[] {
  const activeEntries = Object.entries(filters).filter(([, r]) => isColumnRuleActive(r));
  let result =
    activeEntries.length === 0
      ? [...rows]
      : rows.filter((row) =>
          activeEntries.every(([colId, rule]) => matchesColumnFilter(getCellInfo(row, colId), rule))
        );

  if (sort) {
    const dir = sort.direction === "asc" ? 1 : -1;
    const kind = getColKind(sort.colId);
    result = [...result].sort((a, b) => {
      const ia = getCellInfo(a, sort.colId);
      const ib = getCellInfo(b, sort.colId);

      // Optional Sort by Color floats matching color rows to the top
      if (sort.colorPriority) {
        const ca =
          sort.colorPriority.mode === "bg"
            ? normalizeColor(ia.style?.bg)
            : normalizeColor(ia.style?.fg);
        const cb =
          sort.colorPriority.mode === "bg"
            ? normalizeColor(ib.style?.bg)
            : normalizeColor(ib.style?.fg);
        const ma = ca === sort.colorPriority.color ? 0 : 1;
        const mb = cb === sort.colorPriority.color ? 0 : 1;
        if (ma !== mb) return ma - mb;
      }

      // Like Excel, blanks always sort to the bottom regardless of asc/desc
      if (ia.isBlank && ib.isBlank) return 0;
      if (ia.isBlank) return 1;
      if (ib.isBlank) return -1;

      if (kind === "month") {
        const ma = ia.numVal ?? MONTH_ORDER[ia.display.toLowerCase()] ?? 99;
        const mb = ib.numVal ?? MONTH_ORDER[ib.display.toLowerCase()] ?? 99;
        if (ma !== mb) return (ma - mb) * dir;
      } else if (kind === "number" && ia.numVal !== null && ib.numVal !== null) {
        if (ia.numVal !== ib.numVal) return (ia.numVal - ib.numVal) * dir;
      }

      return ia.display.localeCompare(ib.display, "en", { numeric: true, sensitivity: "base" }) * dir;
    });
  }

  return result;
}

export interface ExcelFilterButtonProps {
  active: boolean;
  sortDirection?: "asc" | "desc" | null;
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  title?: string;
}

/**
 * Compact Excel-style AutoFilter dropdown trigger pinned on the right side of a column header.
 */
export function ExcelHeaderFilterButton({
  active,
  sortDirection,
  onClick,
  title = "Filter & Sort"
}: ExcelFilterButtonProps) {
  return (
    <button
      type="button"
      title={title}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onClick(e);
      }}
      className={`inline-flex items-center justify-center w-[17px] h-[17px] rounded-[3px] border transition shrink-0 cursor-pointer ${
        active || sortDirection
          ? "bg-sky-600 border-sky-700 text-white shadow-sm"
          : "bg-white/85 dark:bg-slate-800/85 border-slate-400/70 dark:border-slate-600 text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-700 hover:border-sky-500"
      }`}
    >
      {active ? (
        <svg className="w-2.5 h-2.5" viewBox="0 0 16 16" fill="currentColor">
          <path d="M1.5 2.5h13l-5 5.6V13l-3-1.4V8.1l-5-5.6z" />
        </svg>
      ) : sortDirection === "asc" ? (
        <svg className="w-2.5 h-2.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.4">
          <path strokeLinecap="round" strokeLinejoin="round" d="M8 13V3m0 0l-3.5 3.5M8 3l3.5 3.5" />
        </svg>
      ) : sortDirection === "desc" ? (
        <svg className="w-2.5 h-2.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.4">
          <path strokeLinecap="round" strokeLinejoin="round" d="M8 3v10m0 0l-3.5-3.5M8 13l3.5-3.5" />
        </svg>
      ) : (
        <svg className="w-2.5 h-2.5" viewBox="0 0 16 16" fill="currentColor">
          <path d="M4 6l4 4.5L12 6H4z" />
        </svg>
      )}
    </button>
  );
}

export interface ExcelFilterPopoverAnchor {
  colId: string;
  colLabel: string;
  colKind: ExcelColumnKind;
  rect: { left: number; bottom: number; right: number; top: number };
}

interface ExcelColumnFilterPopoverProps {
  anchor: ExcelFilterPopoverAnchor | null;
  /** Cell values for this column across all rows passing OTHER active filters */
  cellInfos: ExcelColumnCellInfo[];
  currentRule: ExcelColumnFilterRule | undefined;
  currentSort: ExcelSortState | null;
  onApplyRule: (colId: string, nextRule: ExcelColumnFilterRule | null) => void;
  onApplySort: (nextSort: ExcelSortState | null) => void;
  onClose: () => void;
}

const NUMBER_OPS: Array<{ value: NumberFilterOp; label: string }> = [
  { value: "eq", label: "Equals (=)" },
  { value: "neq", label: "Does Not Equal (≠)" },
  { value: "gt", label: "Greater Than (>)" },
  { value: "gte", label: "Greater Than Or Equal (≥)" },
  { value: "lt", label: "Less Than (<)" },
  { value: "lte", label: "Less Than Or Equal (≤)" },
  { value: "between", label: "Between" }
];

const TEXT_OPS: Array<{ value: TextFilterOp; label: string }> = [
  { value: "contains", label: "Contains" },
  { value: "not_contains", label: "Does Not Contain" },
  { value: "eq", label: "Equals" },
  { value: "neq", label: "Does Not Equal" },
  { value: "starts_with", label: "Begins With" },
  { value: "ends_with", label: "Ends With" }
];

export function ExcelColumnFilterPopover({
  anchor,
  cellInfos,
  currentRule,
  currentSort,
  onApplyRule,
  onApplySort,
  onClose
}: ExcelColumnFilterPopoverProps) {
  const theme = useSystemStore((s) => s.theme);
  const isDark = theme === "dark";
  const panelRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const selectAllRef = useRef<HTMLInputElement | null>(null);

  const [search, setSearch] = useState("");
  const [showColorMenu, setShowColorMenu] = useState(false);
  const [showSortColorMenu, setShowSortColorMenu] = useState(false);
  const [showConditionMenu, setShowConditionMenu] = useState(false);

  // Build sorted unique options & color palette from candidate rows
  const { uniqueOptions, hasBlanks, blankCount, bgColors, fgColors } = useMemo(() => {
    const map = new Map<string, { token: string; label: string; sortNum: number | null; count: number }>();
    let blanks = 0;
    const bgs = new Set<string>();
    const fgs = new Set<string>();
    let hasNoBg = false;
    let hasNoFg = false;

    for (const info of cellInfos) {
      if (info.style?.bg) bgs.add(info.style.bg.toLowerCase());
      else hasNoBg = true;
      if (info.style?.fg) fgs.add(info.style.fg.toLowerCase());
      else hasNoFg = true;

      if (info.isBlank) {
        blanks++;
        continue;
      }
      const existing = map.get(info.display);
      if (existing) {
        existing.count++;
      } else {
        const sortNum =
          anchor?.colKind === "month"
            ? info.numVal ?? MONTH_ORDER[info.display.toLowerCase()] ?? 99
            : info.numVal;
        map.set(info.display, {
          token: info.display,
          label: info.display,
          sortNum,
          count: 1
        });
      }
    }

    const opts = Array.from(map.values()).sort((a, b) => {
      if (a.sortNum !== null && b.sortNum !== null && a.sortNum !== b.sortNum) {
        return a.sortNum - b.sortNum;
      }
      return a.label.localeCompare(b.label, "en", { numeric: true, sensitivity: "base" });
    });

    const bgList = Array.from(bgs);
    if (bgList.length > 0 && hasNoBg) bgList.push("__NONE__");
    const fgList = Array.from(fgs);
    if (fgList.length > 0 && hasNoFg) fgList.push("__NONE__");

    return {
      uniqueOptions: opts,
      hasBlanks: blanks > 0,
      blankCount: blanks,
      bgColors: bgList,
      fgColors: fgList
    };
  }, [cellInfos, anchor?.colKind]);

  const allTokens = useMemo(() => {
    const arr = uniqueOptions.map((o) => o.token);
    if (hasBlanks) arr.push(EXCEL_BLANK_TOKEN);
    return arr;
  }, [uniqueOptions, hasBlanks]);

  // Local staged selection inside the popover (committed on OK)
  const [draftSelected, setDraftSelected] = useState<Set<string>>(new Set());
  const [draftColorFilter, setDraftColorFilter] = useState<ExcelColorFilter | null>(null);
  const [draftCondEnabled, setDraftCondEnabled] = useState(false);
  const [draftCondOp, setDraftCondOp] = useState<NumberFilterOp | TextFilterOp>("gt");
  const [draftCondVal1, setDraftCondVal1] = useState("");
  const [draftCondVal2, setDraftCondVal2] = useState("");

  useEffect(() => {
    if (!anchor) return;
    setSearch("");
    setShowColorMenu(Boolean(currentRule?.colorFilter));
    setShowSortColorMenu(false);
    setShowConditionMenu(Boolean(currentRule?.condition));

    if (currentRule?.selectedValues !== undefined) {
      setDraftSelected(new Set(currentRule.selectedValues));
    } else {
      setDraftSelected(new Set(allTokens));
    }
    setDraftColorFilter(currentRule?.colorFilter ?? null);
    if (currentRule?.condition) {
      setDraftCondEnabled(true);
      setDraftCondOp(currentRule.condition.op);
      setDraftCondVal1(currentRule.condition.val1);
      setDraftCondVal2(currentRule.condition.val2 ?? "");
    } else {
      setDraftCondEnabled(false);
      setDraftCondOp(anchor.colKind === "number" ? "gt" : "contains");
      setDraftCondVal1("");
      setDraftCondVal2("");
    }
    requestAnimationFrame(() => searchInputRef.current?.focus());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchor?.colId, anchor?.rect.left, anchor?.rect.bottom]);

  // Close on Escape or outside mousedown
  useEffect(() => {
    if (!anchor) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    const onDown = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("mousedown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("mousedown", onDown, true);
    };
  }, [anchor, onClose]);

  const filteredOptions = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list: Array<{ token: string; label: string; count: number }> = [];
    for (const o of uniqueOptions) {
      if (!q || o.label.toLowerCase().includes(q)) list.push(o);
    }
    if (hasBlanks && (!q || "(blanks)".includes(q) || "kosong".includes(q))) {
      list.push({ token: EXCEL_BLANK_TOKEN, label: "(Blanks)", count: blankCount });
    }
    return list;
  }, [uniqueOptions, hasBlanks, blankCount, search]);

  const checkedInFiltered = useMemo(() => {
    let c = 0;
    for (const item of filteredOptions) {
      if (draftSelected.has(item.token)) c++;
    }
    return c;
  }, [filteredOptions, draftSelected]);

  const allFilteredChecked = filteredOptions.length > 0 && checkedInFiltered === filteredOptions.length;
  const someFilteredChecked = checkedInFiltered > 0 && checkedInFiltered < filteredOptions.length;

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someFilteredChecked;
    }
  }, [someFilteredChecked]);

  if (!anchor) return null;

  const isNumericCol = anchor.colKind === "number";
  const hasAnyColors = bgColors.length > 0 || fgColors.length > 0;
  const isThisColFiltered = isColumnRuleActive(currentRule);
  const isSortedAsc =
    currentSort?.colId === anchor.colId && currentSort.direction === "asc" && !currentSort.colorPriority;
  const isSortedDesc =
    currentSort?.colId === anchor.colId && currentSort.direction === "desc" && !currentSort.colorPriority;

  // Viewport-clamped popover coordinates
  const popW = 286;
  const estH = 440;
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 720;
  let left = anchor.rect.right - popW;
  if (left < 10) left = Math.max(10, anchor.rect.left);
  if (left + popW > vw - 10) left = Math.max(10, vw - popW - 10);

  let top = anchor.rect.bottom + 4;
  if (top + estH > vh - 12 && anchor.rect.top > 240) {
    top = Math.max(12, anchor.rect.top - estH - 4);
  }
  const maxH = Math.max(240, vh - top - 12);

  const toggleSelectAll = () => {
    const next = new Set(draftSelected);
    if (allFilteredChecked) {
      for (const item of filteredOptions) next.delete(item.token);
    } else {
      for (const item of filteredOptions) next.add(item.token);
    }
    setDraftSelected(next);
  };

  const toggleItem = (token: string) => {
    const next = new Set(draftSelected);
    if (next.has(token)) next.delete(token);
    else next.add(token);
    setDraftSelected(next);
  };

  const handleOk = () => {
    // If user typed a Search query and hit OK while matching subset is checked, restrict to visible checked items (exact Excel behavior)
    const effectiveSet = new Set<string>();
    const q = search.trim();
    if (q) {
      for (const item of filteredOptions) {
        if (draftSelected.has(item.token)) effectiveSet.add(item.token);
      }
    } else {
      for (const tok of allTokens) {
        if (draftSelected.has(tok)) effectiveSet.add(tok);
      }
    }

    const allChecked = effectiveSet.size === allTokens.length;
    const cond: ExcelConditionFilter | null =
      draftCondEnabled && draftCondVal1.trim() !== ""
        ? {
            kind: isNumericCol ? "number" : "text",
            op: draftCondOp,
            val1: draftCondVal1.trim(),
            val2: draftCondOp === "between" ? draftCondVal2.trim() : undefined
          }
        : null;

    if (allChecked && !draftColorFilter && !cond) {
      onApplyRule(anchor.colId, null);
    } else {
      onApplyRule(anchor.colId, {
        selectedValues: allChecked ? undefined : effectiveSet,
        colorFilter: draftColorFilter,
        condition: cond
      });
    }
    onClose();
  };

  const handleClearThisColumn = () => {
    onApplyRule(anchor.colId, null);
    if (currentSort?.colId === anchor.colId) {
      onApplySort(null);
    }
    onClose();
  };

  const handleSort = (direction: "asc" | "desc", colorPriority?: ExcelColorFilter | null) => {
    if (!colorPriority && currentSort?.colId === anchor.colId && currentSort.direction === direction && !currentSort.colorPriority) {
      onApplySort(null);
    } else {
      onApplySort({ colId: anchor.colId, direction, colorPriority: colorPriority ?? null });
    }
    onClose();
  };

  const bgSurface = isDark ? "#1e293b" : "#ffffff";
  const borderCol = isDark ? "#475569" : "#cbd5e1";
  const textMain = isDark ? "#f1f5f9" : "#0f172a";
  const textMuted = isDark ? "#94a3b8" : "#64748b";
  const dividerCol = isDark ? "rgba(71, 85, 105, 0.75)" : "#e2e8f0";
  const listBg = isDark ? "#0f172a" : "#ffffff";
  const itemHoverCls = isDark ? "hover:bg-slate-700/80" : "hover:bg-sky-50";

  return createPortal(
    <div
      ref={panelRef}
      style={{
        position: "fixed",
        left: `${Math.round(left)}px`,
        top: `${Math.round(top)}px`,
        width: `${popW}px`,
        maxHeight: `${Math.round(maxH)}px`,
        zIndex: 9999,
        backgroundColor: bgSurface,
        border: `1px solid ${borderCol}`,
        color: textMain,
        boxShadow: isDark
          ? "0 18px 40px rgba(2, 6, 23, 0.72)"
          : "0 14px 36px rgba(15, 23, 42, 0.18)"
      }}
      className="rounded-xl flex flex-col overflow-hidden text-[13px] font-sans select-none"
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onClose();
          return;
        }
        e.stopPropagation();
      }}
    >
      {/* Header indicator */}
      <div
        style={{ borderBottom: `1px solid ${dividerCol}` }}
        className="px-3 py-2 flex items-center justify-between gap-2 bg-slate-50 dark:bg-slate-800/80"
      >
        <span className="font-bold text-xs truncate text-[#002b5c] dark:text-sky-300" title={anchor.colLabel}>
          {anchor.colLabel}
        </span>
        <button
          type="button"
          onClick={onClose}
          className="text-slate-400 hover:text-slate-700 dark:hover:text-white text-sm leading-none px-1 cursor-pointer"
        >
          ✕
        </button>
      </div>

      {/* Scrollable menu body */}
      <div className="overflow-y-auto scrollbar-thin flex-1 p-1.5 space-y-0.5">
        {/* Sort Smallest to Largest / A to Z */}
        <button
          type="button"
          onClick={() => handleSort("asc")}
          className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-left transition cursor-pointer ${
            isSortedAsc
              ? "bg-sky-100/90 dark:bg-sky-500/20 text-sky-800 dark:text-sky-200 font-bold"
              : itemHoverCls
          }`}
        >
          <span className="w-5 text-center font-extrabold text-[11px] text-sky-600 dark:text-sky-400">
            {isNumericCol ? "1→9" : "A→Z"}
          </span>
          <span className="flex-1 truncate">
            {isNumericCol ? "Sort Smallest to Largest" : "Sort A to Z"}
          </span>
          {isSortedAsc && <span className="text-sky-600 dark:text-sky-300 text-xs">✓</span>}
        </button>

        {/* Sort Largest to Smallest / Z to A */}
        <button
          type="button"
          onClick={() => handleSort("desc")}
          className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-left transition cursor-pointer ${
            isSortedDesc
              ? "bg-sky-100/90 dark:bg-sky-500/20 text-sky-800 dark:text-sky-200 font-bold"
              : itemHoverCls
          }`}
        >
          <span className="w-5 text-center font-extrabold text-[11px] text-sky-600 dark:text-sky-400">
            {isNumericCol ? "9→1" : "Z→A"}
          </span>
          <span className="flex-1 truncate">
            {isNumericCol ? "Sort Largest to Smallest" : "Sort Z to A"}
          </span>
          {isSortedDesc && <span className="text-sky-600 dark:text-sky-300 text-xs">✓</span>}
        </button>

        {/* Sort by Color */}
        <button
          type="button"
          disabled={!hasAnyColors}
          onClick={() => setShowSortColorMenu((v) => !v)}
          className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-left transition ${
            hasAnyColors
              ? `cursor-pointer ${itemHoverCls}`
              : "opacity-45 cursor-not-allowed"
          }`}
        >
          <span className="flex items-center gap-2.5">
            <span className="w-5 text-center text-xs">🎨</span>
            <span>Sort by Color</span>
          </span>
          <span className="text-[10px]" style={{ color: textMuted }}>
            {showSortColorMenu ? "▾" : "▸"}
          </span>
        </button>

        {showSortColorMenu && hasAnyColors && (
          <div className="mx-2 mb-1 p-2 rounded-lg bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 space-y-1.5">
            {bgColors.length > 0 && (
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider mb-1" style={{ color: textMuted }}>
                  Cell Color
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {bgColors.map((c) => (
                    <button
                      key={`sbg-${c}`}
                      type="button"
                      title={c === "__NONE__" ? "No Fill" : c}
                      onClick={() => handleSort("asc", { mode: "bg", color: c })}
                      className="w-6 h-5 rounded border border-slate-300 dark:border-slate-600 flex items-center justify-center text-[9px] font-bold cursor-pointer hover:scale-110 transition"
                      style={{ backgroundColor: c === "__NONE__" ? listBg : c }}
                    >
                      {c === "__NONE__" ? "∅" : ""}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {fgColors.length > 0 && (
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider mb-1" style={{ color: textMuted }}>
                  Font Color
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {fgColors.map((c) => (
                    <button
                      key={`sfg-${c}`}
                      type="button"
                      title={c === "__NONE__" ? "Automatic" : c}
                      onClick={() => handleSort("asc", { mode: "fg", color: c })}
                      className="w-6 h-5 rounded border border-slate-300 dark:border-slate-600 flex items-center justify-center text-[11px] font-extrabold cursor-pointer hover:scale-110 transition"
                      style={{ backgroundColor: listBg, color: c === "__NONE__" ? textMain : c }}
                    >
                      A
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        <div style={{ borderTop: `1px solid ${dividerCol}` }} className="my-1" />

        {/* Clear Filter From "{ColName}" */}
        <button
          type="button"
          disabled={!isThisColFiltered && currentSort?.colId !== anchor.colId}
          onClick={handleClearThisColumn}
          className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-left transition ${
            isThisColFiltered || currentSort?.colId === anchor.colId
              ? "cursor-pointer text-rose-600 dark:text-rose-400 font-semibold hover:bg-rose-50 dark:hover:bg-rose-950/30"
              : "opacity-45 cursor-not-allowed"
          }`}
        >
          <span className="w-5 text-center text-xs">✕</span>
          <span className="truncate">Clear Filter From &quot;{anchor.colLabel}&quot;</span>
        </button>

        {/* Filter by Color */}
        <button
          type="button"
          disabled={!hasAnyColors}
          onClick={() => setShowColorMenu((v) => !v)}
          className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-left transition ${
            hasAnyColors
              ? `cursor-pointer ${draftColorFilter ? "bg-sky-50 dark:bg-sky-900/30 font-semibold text-sky-700 dark:text-sky-300" : itemHoverCls}`
              : "opacity-45 cursor-not-allowed"
          }`}
        >
          <span className="flex items-center gap-2.5">
            <span className="w-5 text-center text-xs">🖍</span>
            <span>Filter by Color</span>
          </span>
          <span className="text-[10px]" style={{ color: textMuted }}>
            {showColorMenu ? "▾" : "▸"}
          </span>
        </button>

        {showColorMenu && hasAnyColors && (
          <div className="mx-2 mb-1 p-2 rounded-lg bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 space-y-1.5">
            {bgColors.length > 0 && (
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider mb-1" style={{ color: textMuted }}>
                  Filter by Cell Color
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {bgColors.map((c) => {
                    const active = draftColorFilter?.mode === "bg" && draftColorFilter.color === c;
                    return (
                      <button
                        key={`fbg-${c}`}
                        type="button"
                        title={c === "__NONE__" ? "No Fill" : c}
                        onClick={() =>
                          setDraftColorFilter(active ? null : { mode: "bg", color: c })
                        }
                        className={`w-6 h-5 rounded border flex items-center justify-center text-[9px] font-bold cursor-pointer transition ${
                          active ? "ring-2 ring-sky-500 border-sky-600 scale-110" : "border-slate-300 dark:border-slate-600"
                        }`}
                        style={{ backgroundColor: c === "__NONE__" ? listBg : c }}
                      >
                        {c === "__NONE__" ? "∅" : ""}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            {fgColors.length > 0 && (
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider mb-1" style={{ color: textMuted }}>
                  Filter by Font Color
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {fgColors.map((c) => {
                    const active = draftColorFilter?.mode === "fg" && draftColorFilter.color === c;
                    return (
                      <button
                        key={`ffg-${c}`}
                        type="button"
                        title={c === "__NONE__" ? "Automatic" : c}
                        onClick={() =>
                          setDraftColorFilter(active ? null : { mode: "fg", color: c })
                        }
                        className={`w-6 h-5 rounded border flex items-center justify-center text-[11px] font-extrabold cursor-pointer transition ${
                          active ? "ring-2 ring-sky-500 border-sky-600 scale-110" : "border-slate-300 dark:border-slate-600"
                        }`}
                        style={{ backgroundColor: listBg, color: c === "__NONE__" ? textMain : c }}
                      >
                        A
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Number Filters / Text Filters */}
        <button
          type="button"
          onClick={() => setShowConditionMenu((v) => !v)}
          className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-left transition cursor-pointer ${
            draftCondEnabled && draftCondVal1.trim()
              ? "bg-sky-50 dark:bg-sky-900/30 font-semibold text-sky-700 dark:text-sky-300"
              : itemHoverCls
          }`}
        >
          <span className="flex items-center gap-2.5">
            <span className="w-5 text-center text-xs font-bold">{isNumericCol ? "#" : "Aa"}</span>
            <span>{isNumericCol ? "Number Filters" : "Text Filters"}</span>
          </span>
          <span className="text-[10px]" style={{ color: textMuted }}>
            {showConditionMenu ? "▾" : "▸"}
          </span>
        </button>

        {showConditionMenu && (
          <div className="mx-2 mb-1 p-2 rounded-lg bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-700 space-y-1.5">
            <select
              value={draftCondOp}
              onChange={(e) => {
                setDraftCondOp(e.target.value as NumberFilterOp | TextFilterOp);
                setDraftCondEnabled(true);
              }}
              className="w-full px-2 py-1 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-xs font-semibold focus:outline-none focus:ring-1 focus:ring-sky-500"
            >
              {(isNumericCol ? NUMBER_OPS : TEXT_OPS).map((op) => (
                <option key={op.value} value={op.value}>
                  {op.label}
                </option>
              ))}
            </select>
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                placeholder={isNumericCol ? "Nilai..." : "Teks..."}
                value={draftCondVal1}
                onChange={(e) => {
                  setDraftCondVal1(e.target.value);
                  setDraftCondEnabled(e.target.value.trim().length > 0);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleOk();
                }}
                className="w-full px-2 py-1 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-xs focus:outline-none focus:ring-1 focus:ring-sky-500"
              />
              {isNumericCol && draftCondOp === "between" && (
                <input
                  type="text"
                  placeholder="s/d..."
                  value={draftCondVal2}
                  onChange={(e) => {
                    setDraftCondVal2(e.target.value);
                    setDraftCondEnabled(draftCondVal1.trim().length > 0);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleOk();
                  }}
                  className="w-full px-2 py-1 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-xs focus:outline-none focus:ring-1 focus:ring-sky-500"
                />
              )}
            </div>
            {draftCondEnabled && (
              <button
                type="button"
                onClick={() => {
                  setDraftCondEnabled(false);
                  setDraftCondVal1("");
                  setDraftCondVal2("");
                }}
                className="text-[11px] font-semibold text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
              >
                Hapus kondisi
              </button>
            )}
          </div>
        )}

        <div style={{ borderTop: `1px solid ${dividerCol}` }} className="my-1" />

        {/* Search box (matches Excel Search input) */}
        <div className="px-1 pt-0.5 pb-1">
          <div className="relative">
            <input
              ref={searchInputRef}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleOk();
              }}
              placeholder="Search"
              className="w-full pl-2.5 pr-7 py-1.5 rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs focus:outline-none focus:border-sky-500 focus:ring-1 focus:ring-sky-500"
            />
            {search ? (
              <button
                type="button"
                onClick={() => setSearch("")}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 text-xs px-0.5 cursor-pointer"
              >
                ✕
              </button>
            ) : (
              <svg
                className="w-3.5 h-3.5 absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
              >
                <circle cx="11" cy="11" r="7" />
                <path strokeLinecap="round" d="M20 20l-3.5-3.5" />
              </svg>
            )}
          </div>
        </div>

        {/* Checklist box (white inset list matching Excel screenshot) */}
        <div className="px-1 pb-1">
          <div
            style={{ backgroundColor: listBg, border: `1px solid ${borderCol}` }}
            className="rounded-md max-h-[175px] overflow-y-auto scrollbar-thin p-1.5 space-y-0.5"
          >
            {/* (Select All) */}
            <label className="flex items-center gap-2 px-1.5 py-1 rounded hover:bg-sky-50 dark:hover:bg-slate-800 cursor-pointer font-semibold text-xs">
              <input
                ref={selectAllRef}
                type="checkbox"
                checked={allFilteredChecked}
                onChange={toggleSelectAll}
                className="rounded border-slate-400 text-sky-600 focus:ring-sky-500 cursor-pointer"
              />
              <span>{search.trim() ? "(Select All Search Results)" : "(Select All)"}</span>
            </label>

            {filteredOptions.length === 0 ? (
              <div className="px-2 py-3 text-center text-xs" style={{ color: textMuted }}>
                Tidak ada kecocokan
              </div>
            ) : (
              filteredOptions.map((item) => (
                <label
                  key={item.token}
                  className="flex items-center justify-between gap-2 px-1.5 py-0.5 rounded hover:bg-sky-50 dark:hover:bg-slate-800 cursor-pointer text-xs"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <input
                      type="checkbox"
                      checked={draftSelected.has(item.token)}
                      onChange={() => toggleItem(item.token)}
                      className="rounded border-slate-400 text-sky-600 focus:ring-sky-500 cursor-pointer shrink-0"
                    />
                    <span className="truncate font-mono tabular-nums">{item.label}</span>
                  </span>
                  <span className="text-[10px] tabular-nums shrink-0" style={{ color: textMuted }}>
                    {item.count}
                  </span>
                </label>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Footer OK / Cancel buttons (exact Excel layout) */}
      <div
        style={{ borderTop: `1px solid ${dividerCol}` }}
        className="px-3 py-2 flex items-center justify-end gap-2 bg-slate-50 dark:bg-slate-800/80"
      >
        <button
          type="button"
          onClick={handleOk}
          className="px-4 py-1 rounded-md bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold shadow-sm transition cursor-pointer"
        >
          OK
        </button>
        <button
          type="button"
          onClick={onClose}
          className="px-3.5 py-1 rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold transition cursor-pointer"
        >
          Cancel
        </button>
      </div>
    </div>,
    document.body
  );
}
