import { useEffect, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "../../i18n/useTranslation";

/**
 * Compact static/preview indicator pill for gas equipment without PLC sensors yet (PGN main meter, Boiler 3, Genset CAT)
 */
export function GasStaticBadge({ compact = false }: { compact?: boolean }) {
  const { language } = useTranslation();
  const isEn = language === "en";
  return (
    <span
      title={
        isEn
          ? "Static preview data — Sensor / Flowmeter API not connected yet"
          : "Data preview statis — API sensor / flowmeter belum terhubung"
      }
      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9.5px] font-extrabold tracking-wide bg-amber-500/12 text-amber-700 dark:text-amber-300 border border-amber-500/35 whitespace-nowrap shrink-0 select-none"
    >
      <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" />
      <span>
        {compact
          ? isEn
            ? "Static · No API"
            : "Statis · No API"
          : isEn
            ? "Static Preview · Partial API"
            : "Data Statis · Sebagian API"}
      </span>
    </span>
  );
}

/**
 * Compact live PLC / Hybrid indicator pill for Boiler 4, Boiler 5, Pressure/Temp Gas & Live USD/IDR FX
 */
export function GasLiveBadge({
  online,
  label,
  compact = false
}: {
  online: boolean;
  label?: string;
  compact?: boolean;
}) {
  const { language } = useTranslation();
  const isEn = language === "en";
  const text =
    label ||
    (online
      ? compact
        ? "LIVE · B4/B5"
        : isEn
          ? "LIVE · PLC B4/B5 + FX"
          : "LIVE · PLC B4/B5 + Kurs"
      : compact
        ? isEn
          ? "Hybrid · Preview"
          : "Hybrid · Preview"
        : isEn
          ? "Hybrid · PLC Standby (Preview)"
          : "Hybrid · PLC Standby (Preview)");

  return (
    <span
      title={
        online
          ? isEn
            ? "Connected to real-time PLC Boiler 4/5 Socket.IO stream & live USD/IDR exchange rate"
            : "Terhubung ke stream real-time PLC Boiler 4/5 & kurs USD/IDR live"
          : isEn
            ? "Waiting for PLC Boiler 4/5 live packets — displaying deterministic fallback values"
            : "Menunggu paket live PLC Boiler 4/5 — menampilkan nilai fallback sementara"
      }
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9.5px] font-extrabold tracking-wide border whitespace-nowrap shrink-0 select-none ${
        online
          ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/35"
          : "bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/35"
      }`}
    >
      <span
        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
          online ? "bg-emerald-500 animate-pulse" : "bg-amber-500"
        }`}
      />
      <span>{text}</span>
    </span>
  );
}

/**
 * Clean 2-tab sub-navigation strip for Utility Consumption -> Gas:
 * Overview (/gas) | Distribusi Gas (/gas/distribusi)
 */
export function GasSubNav({ active }: { active: "overview" | "distribution" }) {
  const { language } = useTranslation();
  const isEn = language === "en";

  const tabCls = (isActive: boolean) =>
    `px-3.5 py-2 rounded-t-lg text-xs font-extrabold tracking-wide transition-colors border-b-2 ${
      isActive
        ? "border-amber-500 dark:border-amber-400 text-[#002b5c] dark:text-amber-300 bg-amber-50/80 dark:bg-amber-950/35"
        : "border-transparent text-[#47729f] dark:text-slate-400 hover:text-[#002b5c] dark:hover:text-slate-200 hover:bg-slate-100/70 dark:hover:bg-slate-800/50"
    }`;

  return (
    <div className="mb-4 border-b border-[#acd3ff] dark:border-slate-800">
      <nav className="flex items-center gap-1.5 overflow-x-auto scrollbar-thin whitespace-nowrap py-1">
        <Link to="/gas" className={tabCls(active === "overview")}>
          {isEn ? "Overview (PGN & Boiler)" : "Overview (PGN & Boiler)"}
        </Link>
        <Link to="/gas/distribusi" className={tabCls(active === "distribution")}>
          {isEn ? "Gas Distribution" : "Distribusi Gas"}
        </Link>
      </nav>
    </div>
  );
}

/**
 * Consistent "Perbesar / Enlarge" button matching Water & WH-7 diagrams/charts
 */
export function GasZoomExpandButton({
  onClick,
  label
}: {
  onClick: () => void;
  label?: string;
}) {
  const { language } = useTranslation();
  const text = label || (language === "en" ? "Enlarge" : "Perbesar");
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10.5px] font-bold bg-[#e8f3ff] hover:bg-[#d6e9ff] dark:bg-sky-500/15 dark:hover:bg-sky-500/25 text-[#1f6fb5] dark:text-sky-300 border border-[#acd3ff] dark:border-sky-500/30 transition cursor-pointer shrink-0"
      title={text}
    >
      <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.3">
        <path strokeLinecap="round" strokeLinejoin="round" d="M4 8V4h4M20 8V4h-4M4 16v4h4M20 16v4h-4" />
      </svg>
      <span>{text}</span>
    </button>
  );
}

/**
 * Full-screen responsive zoom modal for Gas schematic diagram and trend chart
 */
export function GasZoomModal({
  open,
  onClose,
  title,
  subtitle,
  isLive = false,
  headerExtra,
  children
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  isLive?: boolean;
  headerExtra?: ReactNode;
  children: ReactNode;
}) {
  const { language } = useTranslation();
  const isEn = language === "en";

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

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-3 sm:p-6"
      onClick={onClose}
    >
      <div
        className="relative w-[94vw] max-w-[1440px] max-h-[90vh] bg-white dark:bg-slate-900 border border-[#acd3ff] dark:border-slate-800 rounded-2xl shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 sm:px-6 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/90 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm sm:text-base font-extrabold text-[#002b5c] dark:text-white uppercase tracking-wide">
                {title}
              </h3>
              <GasLiveBadge online={isLive} compact />
            </div>
            {subtitle && (
              <p className="text-[11px] font-medium text-[#47729f] dark:text-slate-400 mt-0.5">
                {subtitle}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {headerExtra}
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-extrabold bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition cursor-pointer"
            >
              <span>✕</span>
              <span>{isEn ? "Close" : "Tutup"}</span>
            </button>
          </div>
        </div>

        <div className="p-4 sm:p-6 overflow-y-auto flex-1 scrollbar-thin">{children}</div>
      </div>
    </div>
  );
}
