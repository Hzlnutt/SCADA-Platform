import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { useTranslation } from "../../i18n/useTranslation";

/**
 * Compact indicator pill showing that a gas sensor / flowmeter API is not connected and no data is available.
 */
export function GasStaticBadge({ compact = false, label }: { compact?: boolean; label?: string }) {
  const { language } = useTranslation();
  const isEn = language === "en";
  const text =
    label ||
    (compact
      ? isEn
        ? "API Disconnected"
        : "API Tidak Tersambung"
      : isEn
        ? "API Disconnected · No Data"
        : "API Tidak Tersambung · Tidak Ada Data");

  return (
    <span
      title={
        isEn
          ? "Gas sensor / flowmeter API is not connected — no telemetry data available"
          : "API sensor / flowmeter gas belum tersambung — tidak ada data telemetri"
      }
      className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 dark:bg-rose-500/10 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-500/30 whitespace-nowrap shrink-0 select-none"
    >
      <span className="w-1.5 h-1.5 rounded-full bg-rose-500 shrink-0" />
      <span>{text}</span>
    </span>
  );
}

/**
 * Clean centered empty-state panel shown inside gas charts/cards when PLC/Sensor API is disconnected or has no data.
 */
export function GasNoApiEmptyState({
  title,
  description,
  compact = false
}: {
  title?: string;
  description?: string;
  compact?: boolean;
}) {
  const { language } = useTranslation();
  const isEn = language === "en";
  const heading =
    title ||
    (isEn ? "API Not Connected — No Data" : "API Tidak Tersambung — Tidak Ada Data");
  const desc =
    description ||
    (isEn
      ? "Gas PLC / flowmeter API is disconnected or no historical telemetry is recorded yet."
      : "API PLC / flowmeter gas tidak tersambung atau belum ada data historis yang terekam.");

  return (
    <div
      className={`w-full h-full flex flex-col items-center justify-center text-center rounded-xl border border-dashed border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/35 ${
        compact ? "p-4 min-h-[160px]" : "p-6 min-h-[220px]"
      }`}
    >
      <div className="w-10 h-10 rounded-full bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 text-rose-600 dark:text-rose-400 flex items-center justify-center mb-2.5">
        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M18.364 5.636a9 9 0 010 12.728M5.636 18.364a9 9 0 010-12.728M3 3l18 18"
          />
        </svg>
      </div>
      <div className="text-sm font-bold text-slate-800 dark:text-slate-100">{heading}</div>
      <p className="mt-1 max-w-md text-xs font-medium text-slate-500 dark:text-slate-400">{desc}</p>
    </div>
  );
}

/**
 * Compact live PLC indicator pill for Boiler 4, Boiler 5, Pressure/Temp Gas & Live USD/IDR FX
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
          ? "PLC Offline"
          : "API Terputus"
        : isEn
          ? "PLC API Disconnected · No Data"
          : "API PLC Tidak Tersambung");

  return (
    <span
      title={
        online
          ? isEn
            ? "Connected to real-time PLC Boiler 4/5 Socket.IO stream & live USD/IDR exchange rate"
            : "Terhubung ke stream real-time PLC Boiler 4/5 & kurs USD/IDR live"
          : isEn
            ? "PLC Boiler 4/5 API is disconnected — no live telemetry available"
            : "API PLC Boiler 4/5 tidak tersambung — tidak ada data telemetri live"
      }
      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border whitespace-nowrap shrink-0 select-none ${
        online
          ? "bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/30"
          : "bg-rose-50 dark:bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-500/30"
      }`}
    >
      <span
        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
          online ? "bg-emerald-500 animate-pulse" : "bg-rose-500"
        }`}
      />
      <span>{text}</span>
    </span>
  );
}

/**
 * Uniform segmented navigation rail shared across all Gas pages (matches BigDataSubNav & WaterSubNav):
 * Overview (/gas) | Distribusi Gas (/gas/distribusi) | Config (/gas/config)
 */
export function GasSubNav({ active }: { active: "overview" | "distribution" | "config" }) {
  const { language } = useTranslation();
  const isEn = language === "en";

  const tabs: Array<{ id: "overview" | "distribution" | "config"; to: string; label: string }> = [
    { id: "overview", to: "/gas", label: isEn ? "Overview (PGN & Boiler)" : "Ikhtisar (PGN & Boiler)" },
    { id: "distribution", to: "/gas/distribusi", label: isEn ? "Gas Distribution" : "Distribusi Gas" },
    { id: "config", to: "/gas/config", label: "Config" }
  ];

  return (
    <div className="mb-1">
      <nav className="inline-flex max-w-full items-center gap-1 overflow-x-auto scrollbar-thin whitespace-nowrap rounded-xl border border-slate-200/80 dark:border-slate-700/80 bg-slate-100/90 dark:bg-slate-800/80 p-1">
        {tabs.map((tab) => {
          const isActive = tab.id === active;
          if (isActive) {
            return (
              <span
                key={tab.id}
                className="inline-flex items-center px-4 py-2 rounded-lg bg-sky-600 text-white text-sm font-bold shadow-[0_2px_10px_rgba(2,132,199,0.28)]"
              >
                {tab.label}
              </span>
            );
          }
          return (
            <Link
              key={tab.id}
              to={tab.to}
              className="inline-flex items-center px-4 py-2 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700/80 hover:text-sky-700 dark:hover:text-white hover:shadow-sm text-sm font-semibold transition"
            >
              {tab.label}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}

/**
 * Consistent "Perbesar / Enlarge" button matching BigData, Electricity & Water diagrams/charts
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
      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-white hover:bg-slate-50 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:border-sky-300 dark:hover:border-sky-600 transition cursor-pointer shrink-0 shadow-2xs"
      title={text}
    >
      <svg className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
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

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[9990] m-0 flex items-center justify-center bg-slate-950/60 backdrop-blur-md p-3 sm:p-6"
      onClick={onClose}
    >
      <div
        className="relative w-[94vw] max-w-[1440px] max-h-[90vh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 sm:px-6 py-4 border-b border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/90 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white tracking-tight">
                {title}
              </h3>
              <GasLiveBadge online={isLive} compact />
            </div>
            {subtitle && (
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mt-0.5">
                {subtitle}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {headerExtra}
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition cursor-pointer"
            >
              <span>✕</span>
              <span>{isEn ? "Close" : "Tutup"}</span>
            </button>
          </div>
        </div>

        <div className="p-4 sm:p-6 overflow-y-auto flex-1 scrollbar-thin">{children}</div>
      </div>
    </div>,
    document.body
  );
}
