import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { useTranslation } from "../../i18n/useTranslation";

/**
 * Compact indicator pill showing that a sensor / PLC API is not connected and no data is available.
 */
export function StaticApiBadge({ compact = false, label }: { compact?: boolean; label?: string }) {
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
          ? "Sensor / PLC API is not connected — no telemetry data available"
          : "API sensor / PLC belum tersambung — tidak ada data telemetri"
      }
      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9.5px] font-extrabold tracking-wide bg-rose-500/10 text-rose-700 dark:text-rose-300 border border-rose-500/35 whitespace-nowrap shrink-0 select-none"
    >
      <span className="w-1.5 h-1.5 rounded-full bg-rose-500 shrink-0" />
      <span>{text}</span>
    </span>
  );
}

/**
 * Clean centered empty-state panel shown inside charts / cards when sensor API is disconnected or has no data.
 */
export function WaterNoApiEmptyState({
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
      ? "Sensor / PLC endpoint for this chart is not connected yet."
      : "Endpoint API sensor / PLC untuk grafik ini belum terhubung.");

  return (
    <div
      className={`w-full h-full flex flex-col items-center justify-center text-center rounded-xl border border-dashed border-rose-300/80 dark:border-rose-800/60 bg-rose-50/40 dark:bg-rose-950/15 ${
        compact ? "p-4 min-h-[160px]" : "p-6 min-h-[220px]"
      }`}
    >
      <div className="w-10 h-10 rounded-full bg-rose-500/12 border border-rose-500/30 text-rose-600 dark:text-rose-400 flex items-center justify-center mb-2.5">
        <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M18.364 5.636a9 9 0 010 12.728M5.636 18.364a9 9 0 010-12.728M3 3l18 18"
          />
        </svg>
      </div>
      <div className="text-xs sm:text-sm font-extrabold text-rose-700 dark:text-rose-300">
        {heading}
      </div>
      <p className="mt-1 max-w-md text-[11px] font-medium text-[#47729f] dark:text-slate-400">
        {desc}
      </p>
    </div>
  );
}

/**
 * Compact live indicator pill for cards fed by real-time Ignition /raw_water API & PostgreSQL
 */
export function WaterLiveBadge({ online, compact = false }: { online: boolean; compact?: boolean }) {
  const { language } = useTranslation();
  const isEn = language === "en";
  return (
    <span
      title={
        online
          ? isEn
            ? "Connected to real-time Ignition Raw Water API & PostgreSQL integration"
            : "Terhubung ke API real-time Ignition Raw Water & penyimpanan PostgreSQL"
          : isEn
            ? "Raw Water API standby / reconnecting"
            : "API Raw Water standby / menghubungkan ulang"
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
      <span>
        {online
          ? compact
            ? "LIVE · API"
            : isEn
              ? "LIVE · Raw Water API"
              : "LIVE · Raw Water API"
          : compact
            ? "API Standby"
            : isEn
              ? "Raw Water API Standby"
              : "API Raw Water Standby"}
      </span>
    </span>
  );
}

/**
 * Compact badge indicating data comes from real PostgreSQL manual report inputs
 */
export function ManualDataBadge({ compact = false }: { compact?: boolean }) {
  const { language } = useTranslation();
  const isEn = language === "en";
  return (
    <span
      title={
        isEn
          ? "Real data from User Water Distribution Report (saved in PostgreSQL)"
          : "Data real dari input Laporan Distribusi Air user (tersimpan di PostgreSQL)"
      }
      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9.5px] font-extrabold tracking-wide bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/35 whitespace-nowrap shrink-0 select-none"
    >
      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
      <span>
        {compact
          ? isEn
            ? "User Report"
            : "Input Laporan"
          : isEn
            ? "Manual Report Data (Live DB)"
            : "Data Input Laporan (Live DB)"}
      </span>
    </span>
  );
}

/**
 * Compact pencil/edit icon link directing users straight to the Water Report input page
 */
export function ReportEditIconLink({
  to = "/air/laporan#enpi-config",
  title,
  label
}: {
  to?: string;
  title?: string;
  label?: string;
}) {
  const { language } = useTranslation();
  const isEn = language === "en";
  const tooltip = title || (isEn ? "Input / edit in Water Report page" : "Isi / edit di halaman Laporan Air");

  return (
    <Link
      to={to}
      title={tooltip}
      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-extrabold bg-[#e8f3ff] hover:bg-[#d3e8ff] dark:bg-sky-500/15 dark:hover:bg-sky-500/25 text-[#1f6fb5] dark:text-sky-300 border border-[#acd3ff] dark:border-sky-500/35 transition shrink-0"
    >
      <svg className="w-3 h-3 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M16.862 4.487a2.1 2.1 0 112.97 2.97L7.5 19.79 3 21l1.21-4.5L16.862 4.487z"
        />
      </svg>
      {label && <span>{label}</span>}
    </Link>
  );
}

/**
 * Clean 5-tab sub-navigation strip for Utility Consumption -> Water:
 * Overview (/air) | Distribusi Air (/air/distribusi) | EnPI/EnB (/air/enpi-enb) | Energy (/air/energy) | Laporan (/air/laporan)
 */
export function WaterSubNav({
  active
}: {
  active: "overview" | "distribution" | "enpi" | "energy" | "report";
}) {
  const { language } = useTranslation();
  const isEn = language === "en";

  const tabCls = (isActive: boolean) =>
    `px-3.5 py-2 rounded-t-lg text-xs font-extrabold tracking-wide transition-colors border-b-2 ${
      isActive
        ? "border-[#1f6fb5] dark:border-sky-400 text-[#002b5c] dark:text-sky-300 bg-[#e8f3ff]/70 dark:bg-sky-950/40"
        : "border-transparent text-[#47729f] dark:text-slate-400 hover:text-[#002b5c] dark:hover:text-slate-200 hover:bg-slate-100/70 dark:hover:bg-slate-800/50"
    }`;

  return (
    <div className="mb-4 border-b border-[#acd3ff] dark:border-slate-800">
      <nav className="flex items-center gap-1.5 overflow-x-auto scrollbar-thin whitespace-nowrap py-1">
        <Link to="/air" className={tabCls(active === "overview")}>
          Overview (Deep Well)
        </Link>
        <Link to="/air/distribusi" className={tabCls(active === "distribution")}>
          {isEn ? "Water Distribution" : "Distribusi Air"}
        </Link>
        <Link to="/air/enpi-enb" className={tabCls(active === "enpi")}>
          EnPI/EnB
        </Link>
        <Link to="/air/energy" className={tabCls(active === "energy")}>
          Energy
        </Link>
        <Link to="/air/laporan" className={tabCls(active === "report")}>
          {isEn ? "Report" : "Laporan"}
        </Link>
      </nav>
    </div>
  );
}

/**
 * Circular SVG progress gauge for Capaian Target Bulan Ini (e.g. 96,0%)
 */
export function TargetCircularGauge({
  percent,
  size = 54
}: {
  percent: number;
  size?: number;
}) {
  const clamped = Math.max(0, Math.min(100, percent));
  const stroke = 6;
  const r = (size - stroke) / 2;
  const circ = 2 * Math.PI * r;
  const offset = circ - (clamped / 100) * circ;

  return (
    <div className="relative inline-flex items-center justify-center shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth={stroke}
          className="text-slate-200 dark:text-slate-800"
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="#10b981"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={offset}
        />
      </svg>
      <span className="absolute text-[10.5px] font-extrabold font-mono text-[#002b5c] dark:text-slate-100">
        {percent.toLocaleString("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%
      </span>
    </div>
  );
}

/**
 * Industrial 3D-styled cylindrical tank SVG for Mockup 1 (Overview P&ID)
 */
export function CylindricalTankSvg({
  name,
  capacityL,
  levelPct,
  volumeL,
  large = false
}: {
  name: string;
  capacityL: number;
  levelPct: number | null;
  volumeL: number | null;
  large?: boolean;
}) {
  const hasLevel = levelPct !== null && Number.isFinite(levelPct);
  const w = large ? 124 : 104;
  const h = large ? 148 : 136;
  const bodyTop = 22;
  const bodyBottom = h - 18;
  const bodyH = bodyBottom - bodyTop;
  const fillH = hasLevel ? Math.max(8, (Math.min(100, Math.max(0, levelPct)) / 100) * bodyH) : 0;
  const fillY = bodyBottom - fillH;
  const rx = (w - 12) / 2;
  const cx = w / 2;
  const gradId = `tank-body-${name.replace(/\W+/g, "")}`;
  const waterGradId = `tank-water-${name.replace(/\W+/g, "")}`;

  return (
    <div className="flex flex-col items-center select-none">
      <div className="text-xs font-extrabold text-[#002b5c] dark:text-slate-100 leading-tight">{name}</div>
      <div className="text-[10.5px] font-mono font-bold text-[#47729f] dark:text-slate-400 mb-1">
        {capacityL.toLocaleString("id-ID")} L
      </div>
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="drop-shadow-sm">
        <defs>
          <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#94a3b8" stopOpacity="0.45" />
            <stop offset="35%" stopColor="#e2e8f0" stopOpacity="0.85" />
            <stop offset="70%" stopColor="#cbd5e1" stopOpacity="0.65" />
            <stop offset="100%" stopColor="#64748b" stopOpacity="0.55" />
          </linearGradient>
          <linearGradient id={waterGradId} x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#38bdf8" />
            <stop offset="55%" stopColor="#0284c7" />
            <stop offset="100%" stopColor="#0369a1" />
          </linearGradient>
        </defs>

        {/* Tank Outer Cylinder Body */}
        <rect
          x={6}
          y={bodyTop}
          width={w - 12}
          height={bodyH}
          fill={`url(#${gradId})`}
          stroke="#64748b"
          strokeOpacity="0.55"
          strokeWidth="1.5"
        />

        {hasLevel ? (
          <>
            {/* Water Fill Body */}
            <rect x={7} y={fillY} width={w - 14} height={fillH} fill={`url(#${waterGradId})`} opacity="0.9" />
            {/* Water Bottom Ellipse */}
            <ellipse cx={cx} cy={bodyBottom} rx={rx - 1} ry={10} fill="#0369a1" stroke="#0284c7" strokeWidth="1" />
            {/* Water Surface Meniscus */}
            <ellipse cx={cx} cy={fillY} rx={rx - 1} ry={9} fill="#7dd3fc" stroke="#e0f2fe" strokeWidth="1" opacity="0.95" />
          </>
        ) : (
          <ellipse cx={cx} cy={bodyBottom} rx={rx - 1} ry={10} fill="#cbd5e1" stroke="#94a3b8" strokeWidth="1" opacity="0.65" />
        )}

        {/* Tank Top Rim Ellipse */}
        <ellipse cx={cx} cy={bodyTop} rx={rx} ry={11} fill="#cbd5e1" stroke="#64748b" strokeWidth="1.5" opacity="0.88" />
        <ellipse cx={cx} cy={bodyTop} rx={rx - 6} ry={7} fill="#f1f5f9" opacity="0.65" />

        {/* Level Readout */}
        {hasLevel ? (
          <>
            <text
              x={cx}
              y={fillY + Math.min(fillH / 2 + 4, fillH - 18)}
              textAnchor="middle"
              fill="#ffffff"
              fontSize="16"
              fontWeight="800"
              fontFamily="ui-monospace, SFMono-Regular, monospace"
              style={{ textShadow: "0 1px 4px rgba(0,0,0,0.45)" }}
            >
              {levelPct.toLocaleString("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%
            </text>
            <text
              x={cx}
              y={fillY + Math.min(fillH / 2 + 19, fillH - 4)}
              textAnchor="middle"
              fill="#e0f2fe"
              fontSize="10"
              fontWeight="700"
              fontFamily="ui-monospace, SFMono-Regular, monospace"
            >
              ({(volumeL ?? 0).toLocaleString("id-ID")} L)
            </text>
          </>
        ) : (
          <>
            <text
              x={cx}
              y={bodyTop + bodyH / 2 - 2}
              textAnchor="middle"
              fill="#be123c"
              fontSize="15"
              fontWeight="800"
              fontFamily="ui-monospace, SFMono-Regular, monospace"
            >
              —
            </text>
            <text
              x={cx}
              y={bodyTop + bodyH / 2 + 14}
              textAnchor="middle"
              fill="#9f1239"
              fontSize="9"
              fontWeight="800"
              fontFamily="ui-sans-serif, system-ui, sans-serif"
            >
              No API
            </text>
          </>
        )}
      </svg>
    </div>
  );
}

/**
 * Consistent "Perbesar / Enlarge" button matching WH-7 & Electricity diagrams/charts
 */
export function ZoomExpandButton({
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
 * Full-screen responsive zoom modal for Water P&ID diagrams and charts.
 */
export function WaterZoomModal({
  open,
  onClose,
  title,
  subtitle,
  badge = "static",
  headerExtra,
  children
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  badge?: "static" | "manual" | "none";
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
        className="relative w-[94vw] max-w-[1440px] max-h-[90vh] bg-white dark:bg-slate-900 border border-[#acd3ff] dark:border-slate-800 rounded-2xl shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 sm:px-6 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/90 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm sm:text-base font-extrabold text-[#002b5c] dark:text-white uppercase tracking-wide">
                {title}
              </h3>
              {badge === "static" && <StaticApiBadge compact />}
              {badge === "manual" && <ManualDataBadge compact />}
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

        {/* Body */}
        <div className="p-4 sm:p-6 overflow-y-auto flex-1 scrollbar-thin">
          {children}
        </div>
      </div>
    </div>,
    document.body
  );
}

