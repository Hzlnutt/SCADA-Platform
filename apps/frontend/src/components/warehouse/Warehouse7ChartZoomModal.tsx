import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";

interface Warehouse7ChartZoomModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  badge?: string;
  rangeLabel?: string;
  metaText?: string;
  headerExtra?: ReactNode;
  footerLeft?: string;
  language: "id" | "en";
  children: ReactNode;
}

/**
 * Full-screen responsive zoom modal for Warehouse 7 charts,
 * styled consistently with the Electricity Voltage Record zoom modal.
 */
export default function Warehouse7ChartZoomModal({
  open,
  onClose,
  title,
  badge,
  rangeLabel,
  metaText,
  headerExtra,
  footerLeft,
  language,
  children
}: Warehouse7ChartZoomModalProps) {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, onClose]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[9990] m-0 flex items-center justify-center bg-slate-950/60 backdrop-blur-md p-3 sm:p-6 animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        className="relative w-[94vw] max-w-[1440px] h-[85vh] max-h-[90vh] bg-white dark:bg-slate-900 border border-[#acd3ff] dark:border-slate-800 rounded-2xl shadow-2xl flex flex-col gap-3 sm:gap-4 overflow-hidden p-4 sm:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3.5 shrink-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm sm:text-base font-extrabold text-[#002b5c] dark:text-white uppercase tracking-wide">
                {title}
              </h3>
              {badge && (
                <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-[#e8f3ff] dark:bg-sky-500/15 text-[#1f6fb5] dark:text-sky-300 border border-[#acd3ff] dark:border-sky-500/30 font-bold">
                  {badge}
                </span>
              )}
            </div>

            {(rangeLabel || metaText) && (
              <div className="flex flex-wrap items-center gap-2 mt-1.5">
                {rangeLabel && (
                  <span className="text-[11px] font-mono font-bold text-[#002b5c] dark:text-slate-200 bg-[#f4f9ff] dark:bg-slate-800 px-2.5 py-0.5 rounded-md border border-[#acd3ff]/70 dark:border-slate-700">
                    {rangeLabel}
                  </span>
                )}
                {metaText && (
                  <span className="text-[11px] font-semibold text-[#47729f] dark:text-slate-400">
                    {metaText}
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {headerExtra}
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold text-slate-600 dark:text-slate-300 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 rounded-lg transition cursor-pointer"
              title={language === "en" ? "Close Modal" : "Tutup Modal"}
            >
              <span>{language === "en" ? "Close" : "Tutup"}</span>
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.4">
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>

        {/* Modal Body: Full-height Expanded Chart */}
        <div className="relative w-full flex-1 min-h-0 flex flex-col">
          {children}
        </div>

        {/* Modal Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 dark:border-slate-800/80 pt-3 text-[11px] text-[#47729f] dark:text-slate-400 shrink-0">
          <span>
            {footerLeft ||
              (language === "en"
                ? "Warehouse 7 (WH-7) telemetry synchronized continuously from live API."
                : "Data telemetri Warehouse 7 (WH-7) tersinkronisasi secara kontinu dari API.")}
          </span>
          <span>
            {language === "en" ? "Press " : "Tekan "}
            <kbd className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[10px] border border-slate-200 dark:border-slate-700">
              ESC
            </kbd>
            {language === "en" ? " to close" : " untuk menutup"}
          </span>
        </div>
      </div>
    </div>,
    document.body
  );
}
