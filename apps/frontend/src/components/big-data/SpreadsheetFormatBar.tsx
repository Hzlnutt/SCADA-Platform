import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export const SPREADSHEET_FONT_SIZES = [11, 12, 13, 14, 15, 16, 18, 20, 22, 24] as const;

const FILL_SWATCHES = [
  "#fef08a", "#fde047", "#fed7aa", "#fecaca", "#fbcfe8", "#e9d5ff", "#bfdbfe", "#bae6fd",
  "#bbf7d0", "#d9f99d", "#e2e8f0", "#ffffff", "#f59e0b", "#ef4444", "#2563eb", "#16a34a"
];

const TEXT_SWATCHES = [
  "#0f172a", "#334155", "#64748b", "#ffffff", "#dc2626", "#991b1b", "#ea580c", "#b45309",
  "#16a34a", "#047857", "#0284c7", "#1d4ed8", "#1e3a8a", "#7c3aed", "#db2777", "#0f766e"
];

export function readStoredFontSize(key: string, fallback: number): number {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = Number(window.localStorage.getItem(key));
    if (Number.isFinite(raw) && raw >= 11 && raw <= 24) return Math.round(raw);
  } catch {
    // ignore storage errors
  }
  return fallback;
}

export function saveStoredFontSize(key: string, size: number): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, String(size));
  } catch {
    // ignore storage errors
  }
}

interface SpreadsheetFormatBarProps {
  fontSize: number;
  onChangeFontSize: (nextSize: number) => void;
  editingEnabled: boolean;
  hasSelection: boolean;
  isActiveBold: boolean;
  onApplyFillColor: (hex: string | null) => void;
  onApplyTextColor: (hex: string | null) => void;
  onToggleBold: () => void;
  onClearFormat: () => void;
  canMerge?: boolean;
  isSelectionMerged?: boolean;
  onToggleMerge?: () => void;
}

/**
 * Compact Excel-like formatting strip:
 * - Font size stepper/selector (always available so text & cell geometry auto-scale cleanly)
 * - Fill color, text color, bold, merge/unmerge, and reset format (active when Editing is unlocked)
 */
export function SpreadsheetFormatBar({
  fontSize,
  onChangeFontSize,
  editingEnabled,
  hasSelection,
  isActiveBold,
  onApplyFillColor,
  onApplyTextColor,
  onToggleBold,
  onClearFormat,
  canMerge,
  isSelectionMerged,
  onToggleMerge
}: SpreadsheetFormatBarProps) {
  const [openMenu, setOpenMenu] = useState<"fill" | "text" | null>(null);
  const [lastBg, setLastBg] = useState<string>("#fef08a");
  const [lastFg, setLastFg] = useState<string>("#dc2626");
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenMenu(null);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [openMenu]);

  useEffect(() => {
    if (!editingEnabled) setOpenMenu(null);
  }, [editingEnabled]);

  const stepFont = (dir: -1 | 1) => {
    const idx = SPREADSHEET_FONT_SIZES.findIndex((s) => s >= fontSize);
    const cur = idx === -1 ? SPREADSHEET_FONT_SIZES.length - 1 : idx;
    const nextIdx = Math.max(0, Math.min(SPREADSHEET_FONT_SIZES.length - 1, cur + dir));
    onChangeFontSize(SPREADSHEET_FONT_SIZES[nextIdx]);
  };

  return (
    <div ref={rootRef} className="flex flex-wrap items-center gap-1.5">
      {/* Font Size Control (A- | 14 | A+) */}
      <div
        className="inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 overflow-hidden"
        title="Ukuran Teks"
      >
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => stepFont(-1)}
          disabled={fontSize <= SPREADSHEET_FONT_SIZES[0]}
          aria-label="Perkecil teks"
          className="px-2 py-1 text-xs font-extrabold text-slate-700 dark:text-slate-200 hover:bg-sky-100 dark:hover:bg-slate-700 disabled:opacity-35 transition cursor-pointer"
        >
          A−
        </button>
        <select
          aria-label="Ukuran teks"
          value={fontSize}
          onChange={(e) => onChangeFontSize(Number(e.target.value))}
          className="px-1.5 py-1 bg-white dark:bg-slate-900 border-x border-slate-200 dark:border-slate-700 font-mono text-xs font-extrabold text-slate-900 dark:text-white focus:outline-none cursor-pointer"
        >
          {SPREADSHEET_FONT_SIZES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => stepFont(1)}
          disabled={fontSize >= SPREADSHEET_FONT_SIZES[SPREADSHEET_FONT_SIZES.length - 1]}
          aria-label="Perbesar teks"
          className="px-2 py-1 text-xs font-extrabold text-slate-700 dark:text-slate-200 hover:bg-sky-100 dark:hover:bg-slate-700 disabled:opacity-35 transition cursor-pointer"
        >
          A+
        </button>
      </div>

      {editingEnabled && (
        <>
          <span className="h-5 w-px bg-slate-200 dark:bg-slate-700 mx-0.5 hidden sm:inline-block" />

          {/* Bold Toggle */}
          <button
            type="button"
            disabled={!hasSelection}
            title="Bold"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onToggleBold}
            className={`w-7 h-7 rounded-lg border text-xs font-black flex items-center justify-center transition disabled:opacity-40 cursor-pointer ${
              isActiveBold
                ? "bg-sky-600 border-sky-600 text-white shadow-sm"
                : "bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 hover:bg-sky-100 dark:hover:bg-slate-700"
            }`}
          >
            B
          </button>

          {/* Fill Color (Warna Sel) */}
          <div className="relative inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800">
            <button
              type="button"
              disabled={!hasSelection}
              title="Warna Sel"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onApplyFillColor(lastBg)}
              className="px-2 py-1 flex flex-col items-center justify-center hover:bg-sky-100 dark:hover:bg-slate-700 rounded-l-lg disabled:opacity-40 transition cursor-pointer"
            >
              <svg className="w-3.5 h-3.5 text-slate-700 dark:text-slate-200" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1">
                <path strokeLinecap="round" strokeLinejoin="round" d="M19 11l-8-8-8.6 8.6a2 2 0 000 2.8l5.2 5.2c.8.8 2 .8 2.8 0L19 11zM5 2l5 5M2 13h15" />
                <path strokeLinecap="round" strokeLinejoin="round" d="M22 20a2 2 0 11-4 0c0-1.6 1.7-2.4 2-4 .3 1.6 2 2.4 2 4z" />
              </svg>
              <span
                className="w-4 h-1 rounded-sm mt-0.5 border border-slate-400/50"
                style={{ backgroundColor: lastBg }}
              />
            </button>
            <button
              type="button"
              disabled={!hasSelection}
              aria-label="Pilih warna sel"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setOpenMenu((m) => (m === "fill" ? null : "fill"))}
              className="px-1 py-1.5 border-l border-slate-200 dark:border-slate-700 hover:bg-sky-100 dark:hover:bg-slate-700 rounded-r-lg text-slate-600 dark:text-slate-300 disabled:opacity-40 transition cursor-pointer"
            >
              <svg className="w-3 h-3" viewBox="0 0 20 20" fill="currentColor">
                <path fillRule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z" clipRule="evenodd" />
              </svg>
            </button>

            {openMenu === "fill" && (
              <div className="absolute left-0 sm:left-auto sm:right-0 top-full mt-1.5 z-50 w-52 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-2.5 shadow-xl space-y-2">
                <div className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Warna Sel
                </div>
                <div className="grid grid-cols-8 gap-1">
                  {FILL_SWATCHES.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      title={hex}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setLastBg(hex);
                        onApplyFillColor(hex);
                        setOpenMenu(null);
                      }}
                      className="w-5 h-5 rounded border border-slate-300 dark:border-slate-600 hover:scale-110 transition-transform cursor-pointer"
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>
                <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-100 dark:border-slate-800">
                  <label className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer">
                    <input
                      type="color"
                      value={lastBg}
                      onChange={(e) => {
                        setLastBg(e.target.value);
                        onApplyFillColor(e.target.value);
                      }}
                      className="w-5 h-5 p-0 border-0 rounded cursor-pointer bg-transparent"
                    />
                    <span>Custom</span>
                  </label>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      onApplyFillColor(null);
                      setOpenMenu(null);
                    }}
                    className="px-2 py-0.5 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    Tanpa Warna
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Text Color (Warna Teks) */}
          <div className="relative inline-flex items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800">
            <button
              type="button"
              disabled={!hasSelection}
              title="Warna Teks"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onApplyTextColor(lastFg)}
              className="px-2 py-1 flex flex-col items-center justify-center hover:bg-sky-100 dark:hover:bg-slate-700 rounded-l-lg disabled:opacity-40 transition cursor-pointer"
            >
              <span className="text-[13px] leading-[14px] font-black text-slate-800 dark:text-slate-100">
                A
              </span>
              <span
                className="w-4 h-1 rounded-sm mt-0.5 border border-slate-400/50"
                style={{ backgroundColor: lastFg }}
              />
            </button>
            <button
              type="button"
              disabled={!hasSelection}
              aria-label="Pilih warna teks"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setOpenMenu((m) => (m === "text" ? null : "text"))}
              className="px-1 py-1.5 border-l border-slate-200 dark:border-slate-700 hover:bg-sky-100 dark:hover:bg-slate-700 rounded-r-lg text-slate-600 dark:text-slate-300 disabled:opacity-40 transition cursor-pointer"
            >
              <svg className="w-3 h-3" viewBox="0 0 20 20" fill="currentColor">
                <path fillRule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z" clipRule="evenodd" />
              </svg>
            </button>

            {openMenu === "text" && (
              <div className="absolute left-0 sm:left-auto sm:right-0 top-full mt-1.5 z-50 w-52 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-2.5 shadow-xl space-y-2">
                <div className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Warna Teks
                </div>
                <div className="grid grid-cols-8 gap-1">
                  {TEXT_SWATCHES.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      title={hex}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setLastFg(hex);
                        onApplyTextColor(hex);
                        setOpenMenu(null);
                      }}
                      className="w-5 h-5 rounded border border-slate-300 dark:border-slate-600 hover:scale-110 transition-transform cursor-pointer"
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>
                <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-100 dark:border-slate-800">
                  <label className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer">
                    <input
                      type="color"
                      value={lastFg}
                      onChange={(e) => {
                        setLastFg(e.target.value);
                        onApplyTextColor(e.target.value);
                      }}
                      className="w-5 h-5 p-0 border-0 rounded cursor-pointer bg-transparent"
                    />
                    <span>Custom</span>
                  </label>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      onApplyTextColor(null);
                      setOpenMenu(null);
                    }}
                    className="px-2 py-0.5 rounded-md border border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    Default
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Merge & Center / Unmerge Cells */}
          {onToggleMerge && (
            <button
              type="button"
              disabled={!canMerge && !isSelectionMerged}
              title={isSelectionMerged ? "Unmerge Sel" : "Merge & Center (gabungkan sel terpilih)"}
              onMouseDown={(e) => e.preventDefault()}
              onClick={onToggleMerge}
              className={`h-7 px-2 rounded-lg border text-xs font-bold inline-flex items-center gap-1.5 transition disabled:opacity-40 cursor-pointer ${
                isSelectionMerged
                  ? "bg-sky-600 border-sky-600 text-white shadow-sm hover:bg-sky-700"
                  : "bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-sky-100 hover:border-sky-300 dark:hover:bg-slate-700"
              }`}
            >
              <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1">
                <rect x="3" y="4" width="18" height="16" rx="2" />
                {isSelectionMerged ? (
                  <>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16M9 12H6m0 0l1.8-1.8M6 12l1.8 1.8M15 12h3m0 0l-1.8-1.8M18 12l-1.8 1.8" />
                  </>
                ) : (
                  <>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M7 12h3.5m0 0L8.8 10.3M10.5 12l-1.7 1.7M17 12h-3.5m0 0l1.7-1.7M13.5 12l1.7 1.7" />
                  </>
                )}
              </svg>
              <span className="hidden sm:inline">{isSelectionMerged ? "Unmerge" : "Merge"}</span>
            </button>
          )}

          {/* Clear Format */}
          <button
            type="button"
            disabled={!hasSelection}
            title="Reset Format"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onClearFormat}
            className="w-7 h-7 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-rose-50 hover:border-rose-300 hover:text-rose-700 dark:hover:bg-slate-700 flex items-center justify-center disabled:opacity-40 transition cursor-pointer"
          >
            <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1">
              <path strokeLinecap="round" strokeLinejoin="round" d="M20 20H7L3 16a2 2 0 010-2.8L13.2 3a2 2 0 012.8 0l5 5a2 2 0 010 2.8L12 20" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M6.5 9.5l8 8" />
            </svg>
          </button>
        </>
      )}
    </div>
  );
}

interface ContextMenuProps {
  menu: { x: number; y: number; canDeleteRows: boolean; rowCount: number } | null;
  onClose: () => void;
  onClearValues: () => void;
  onClearFormat: () => void;
  onDeleteRows: () => void;
  canMerge?: boolean;
  isSelectionMerged?: boolean;
  onToggleMerge?: () => void;
}

/**
 * Lightweight Excel-style right-click context menu replacing the removed AKSI/Hapus column.
 */
export function SpreadsheetContextMenu({
  menu,
  onClose,
  onClearValues,
  onClearFormat,
  onDeleteRows,
  canMerge,
  isSelectionMerged,
  onToggleMerge
}: ContextMenuProps) {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const onScroll = () => onClose();
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [menu, onClose]);

  if (!menu || typeof document === "undefined") return null;

  const left = Math.min(menu.x, window.innerWidth - 190);
  const top = Math.min(menu.y, window.innerHeight - 140);

  return createPortal(
    <div
      ref={ref}
      className="fixed z-[9999] w-44 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 py-1 shadow-xl text-xs font-bold"
      style={{ left: Math.max(8, left), top: Math.max(8, top) }}
    >
      {onToggleMerge && (canMerge || isSelectionMerged) && (
        <button
          type="button"
          onClick={() => {
            onToggleMerge();
            onClose();
          }}
          className="w-full px-3 py-2 text-left text-sky-700 dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-slate-800 cursor-pointer"
        >
          {isSelectionMerged ? "Unmerge Sel" : "Merge & Center"}
        </button>
      )}
      <button
        type="button"
        onClick={() => {
          onClearValues();
          onClose();
        }}
        className="w-full px-3 py-2 text-left text-slate-700 dark:text-slate-200 hover:bg-sky-50 dark:hover:bg-slate-800 cursor-pointer"
      >
        Kosongkan Sel
      </button>
      <button
        type="button"
        onClick={() => {
          onClearFormat();
          onClose();
        }}
        className="w-full px-3 py-2 text-left text-slate-700 dark:text-slate-200 hover:bg-sky-50 dark:hover:bg-slate-800 cursor-pointer"
      >
        Reset Warna
      </button>
      {menu.canDeleteRows && (
        <>
          <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
          <button
            type="button"
            onClick={() => {
              onDeleteRows();
              onClose();
            }}
            className="w-full px-3 py-2 text-left text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
          >
            Hapus Baris{menu.rowCount > 1 ? ` (${menu.rowCount})` : ""}
          </button>
        </>
      )}
    </div>,
    document.body
  );
}
