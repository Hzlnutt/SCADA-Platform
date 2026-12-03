import { useState, useEffect } from "react";
import { useAlarmStore } from "../../store/alarm.store";
import { useSystemStore } from "../../store/system.store";
import { useAuthStore } from "../../store/auth.store";
import { useCurrencyStore, type LiveUsdIdrData } from "../../store/currency.store";
import { getSocket } from "../../services/socket.service";
import { useTranslation } from "../../i18n/useTranslation";
import { UserMenu } from "./UserMenu";
import { NetworkSignalIndicator } from "./NetworkSignalIndicator";

export const Topbar = () => {
  const { t, language, setLanguage } = useTranslation();
  const socketStatus = useSystemStore((state) => state.socketStatus);
  const theme = useSystemStore((state) => state.theme);
  const toggleTheme = useSystemStore((state) => state.toggleTheme);
  const toggleMobileSidebar = useSystemStore((state) => state.toggleMobileSidebar);
  const fullName = useAuthStore((state) => state.user?.name ?? "User");
  const activeAlarms = useAlarmStore(
    (state) => state.activeList.filter((alarm) => alarm.status !== "ack").length
  );
  const statusLabel = socketStatus === "connected" ? t("topbar.realtimeOnline") : t("topbar.realtimeOffline");
  const usdToIdr = useCurrencyStore((state) => state.rate);
  const fxPreviousRate = useCurrencyStore((state) => state.previousRate);
  const fxChange = useCurrencyStore((state) => state.change);
  const fxChangePercent = useCurrencyStore((state) => state.changePercent);
  const fxDirection = useCurrencyStore((state) => state.direction);
  const fxRateDate = useCurrencyStore((state) => state.rateDate);
  const fxSource = useCurrencyStore((state) => state.source);
  const fxIsRealtime = useCurrencyStore((state) => state.isRealtime);
  const fxMarketTime = useCurrencyStore((state) => state.marketTime);
  const fetchUsdIdr = useCurrencyStore((state) => state.fetchUsdIdr);
  const setLivePayload = useCurrencyStore((state) => state.setLivePayload);
  const [timeStr, setTimeStr] = useState("");

  useEffect(() => {
    const updateTime = () => {
      const now = new Date();
      const locale = language === "id" ? "id-ID" : "en-US";
      const optionsDate: Intl.DateTimeFormatOptions = { weekday: "short", year: "numeric", month: "short", day: "numeric" };
      const dateString = now.toLocaleDateString(locale, optionsDate);
      const timeString = now.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
      setTimeStr(`${dateString} | ${timeString}`);
    };
    updateTime();
    const interval = setInterval(updateTime, 1000);
    return () => clearInterval(interval);
  }, [language]);

  useEffect(() => {
    void fetchUsdIdr();
    const socket = getSocket();
    const handleLiveFx = (payload: LiveUsdIdrData) => {
      setLivePayload(payload);
    };
    socket.on("currency:usd_idr", handleLiveFx);

    // 1-minute safety poll when tab is visible in case Socket.IO reconnects
    const iv = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void fetchUsdIdr();
      }
    }, 60 * 1000);

    return () => {
      socket.off("currency:usd_idr", handleLiveFx);
      window.clearInterval(iv);
    };
  }, [fetchUsdIdr, setLivePayload]);

  const fxMarketTimeWib = (() => {
    if (!fxMarketTime) return fxRateDate || "";
    const d = new Date(fxMarketTime);
    if (Number.isNaN(d.getTime())) return fxRateDate || "";
    return `${d.toLocaleTimeString("id-ID", {
      timeZone: "Asia/Jakarta",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    })} WIB`;
  })();

  const fxTooltip =
    usdToIdr !== null
      ? language === "en"
        ? `${fxIsRealtime ? "Real-Time" : "Daily"} USD/IDR: Rp ${usdToIdr.toLocaleString("id-ID", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${
            fxPreviousRate !== null
              ? ` (${fxChange >= 0 ? "+" : ""}${fxChange.toLocaleString("id-ID", { maximumFractionDigits: 2 })} / ${fxChangePercent >= 0 ? "+" : ""}${fxChangePercent.toFixed(2)}% vs prev)`
              : ""
          }${fxMarketTimeWib ? ` • ${fxMarketTimeWib}` : ""}${fxSource ? ` • ${fxSource}` : ""}`
        : `Kurs ${fxIsRealtime ? "Real-Time" : "Harian"} USD/IDR: Rp ${usdToIdr.toLocaleString("id-ID", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${
            fxPreviousRate !== null
              ? ` (${fxChange >= 0 ? "+" : ""}${fxChange.toLocaleString("id-ID", { maximumFractionDigits: 2 })} / ${fxChangePercent >= 0 ? "+" : ""}${fxChangePercent.toFixed(2)}% vs kemarin)`
              : ""
          }${fxMarketTimeWib ? ` • ${fxMarketTimeWib}` : ""}${fxSource ? ` • ${fxSource}` : ""}`
      : language === "en"
        ? "Loading real-time USD/IDR exchange rate..."
        : "Memuat kurs real-time USD/IDR...";

  const displayName = fullName
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .join(" ");

  return (
    <div className="sticky top-0 z-20 flex flex-col gap-3 border-b border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-900 px-3.5 sm:px-5 py-3 lg:flex-row lg:items-center lg:justify-between lg:px-6 transition-colors duration-300">
      {/* Title & Hamburger Row */}
      <div className="flex items-center justify-between gap-3 min-w-0">
        <div className="flex items-center gap-2.5 min-w-0">
          {/* Hamburger toggle button for Mobile/Tablet drawer */}
          <button
            type="button"
            onClick={toggleMobileSidebar}
            className="lg:hidden flex items-center justify-center p-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[#002b5c] dark:text-sky-400 hover:bg-slate-100 dark:hover:bg-slate-700 transition cursor-pointer shrink-0"
            aria-label="Buka Menu SCADA"
            title="Buka Navigasi Lengkap"
          >
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="3" y1="12" x2="21" y2="12" />
              <line x1="3" y1="6" x2="21" y2="6" />
              <line x1="3" y1="18" x2="21" y2="18" />
            </svg>
          </button>

          <div className="min-w-0">
            <div className="text-base sm:text-lg font-semibold text-[#002b5c] dark:text-slate-100 truncate">
              {t("topbar.greeting")}, {displayName}!
            </div>
            <div className="truncate text-xs sm:text-sm font-semibold text-[#002b5c] dark:text-slate-200">
              {t("topbar.systemTitle")}
            </div>
          </div>
        </div>

        {/* Small Screen User Avatar Quick Link + Network Signal (Far Right) */}
        <div className="lg:hidden shrink-0 flex items-center gap-2">
          <UserMenu />
          <NetworkSignalIndicator />
        </div>
      </div>

      {/* Badges and Quick Controls Row */}
      <div className="flex flex-wrap items-center justify-start sm:justify-end gap-2 text-xs">
        {/* Gateway connection status */}
        <div className="flex items-center gap-1.5 text-[#1f6fb5] dark:text-sky-400 font-semibold text-[11px] sm:text-xs">
          <span
            className={[
              "h-2 w-2 rounded-full",
              socketStatus === "connected" ? "bg-[#2fa981]" : "bg-[#b42318]"
            ].join(" ")}
          />
          {statusLabel}
        </div>

        <div
          className={[
            "rounded-full border px-2.5 py-1 text-[11px] font-medium hidden sm:inline-flex",
            socketStatus === "connected"
              ? "border-[#9ed9c1] dark:border-emerald-800/40 bg-[#dff4ea] dark:bg-emerald-950/20 text-[#087f5b] dark:text-emerald-400"
              : "border-[#f5aa99] dark:border-rose-800/40 bg-[#ffe6df] dark:bg-rose-950/20 text-[#b42318] dark:text-rose-400"
          ].join(" ")}
        >
          {socketStatus === "connected" ? t("topbar.gatewayConnected") : t("topbar.gatewayOffline")}
        </div>

        {/* Alarm counter */}
        <div className="rounded-full border border-[#acd3ff] dark:border-slate-700 bg-[#e8f3ff] dark:bg-slate-800 px-2.5 py-1 text-[#003b75] dark:text-slate-300 font-medium text-[11px]">
          {activeAlarms} {t("topbar.activeAlarms")}
        </div>

        {/* Currency Widget */}
        <div
          title={fxTooltip}
          className="rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 px-2.5 py-1 text-slate-700 dark:text-slate-300 font-medium flex items-center gap-1.5 text-[11px]"
        >
          {usdToIdr !== null && fxIsRealtime && (
            <span className="inline-flex items-center gap-1 text-[9px] font-extrabold tracking-wider text-emerald-600 dark:text-emerald-400">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
              LIVE
            </span>
          )}
          <span className="text-slate-400">USD/IDR</span>
          <span className="font-mono text-blue-600 dark:text-sky-400">
            {usdToIdr !== null
              ? `Rp ${usdToIdr.toLocaleString("id-ID", { maximumFractionDigits: 0 })}`
              : "…"}
          </span>
          {usdToIdr !== null && (
            <span
              className={`text-[9px] font-bold ${
                fxDirection === "up"
                  ? "text-emerald-500"
                  : fxDirection === "down"
                    ? "text-rose-500"
                    : "text-slate-400"
              }`}
            >
              {fxDirection === "up" ? "▲" : fxDirection === "down" ? "▼" : "•"}
            </span>
          )}
        </div>

        {/* Language Toggle: ID / EN */}
        <div className="flex items-center rounded-full border border-slate-200 dark:border-slate-700 bg-slate-100/80 dark:bg-slate-800 p-0.5 text-xs font-bold shadow-xs">
          <button
            type="button"
            onClick={() => setLanguage("id")}
            className={`px-2 py-0.5 rounded-full transition-all flex items-center gap-1 cursor-pointer text-[11px] ${
              language === "id"
                ? "bg-sky-500 text-white shadow-xs font-extrabold"
                : "text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
            }`}
            title="Bahasa Indonesia"
          >
            <span className="text-xs leading-none">🇮🇩</span>
            <span>ID</span>
          </button>
          <button
            type="button"
            onClick={() => setLanguage("en")}
            className={`px-2 py-0.5 rounded-full transition-all flex items-center gap-1 cursor-pointer text-[11px] ${
              language === "en"
                ? "bg-sky-500 text-white shadow-xs font-extrabold"
                : "text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
            }`}
            title="English"
          >
            <span className="text-xs leading-none">🇬🇧</span>
            <span>EN</span>
          </button>
        </div>

        {/* Dark Mode Toggle */}
        <button
          type="button"
          onClick={toggleTheme}
          className="rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 p-1.5 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 transition cursor-pointer"
          aria-label="Toggle theme"
        >
          {theme === "light" ? (
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="5" /><line x1="12" y1="1" x2="12" y2="3" /><line x1="12" y1="21" x2="12" y2="23" /><line x1="4.22" y1="4.22" x2="5.64" y2="5.64" /><line x1="18.36" y1="18.36" x2="19.78" y2="19.78" /><line x1="1" y1="12" x2="3" y2="12" /><line x1="21" y1="12" x2="23" y2="12" /><line x1="4.22" y1="19.78" x2="5.64" y2="18.36" /><line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
            </svg>
          )}
        </button>

        {/* Realtime clock display */}
        <div className="rounded-full bg-[#1f6fb5] dark:bg-sky-950/40 border border-[#1f6fb5] dark:border-sky-800/40 px-2.5 sm:px-3 py-1 font-medium text-white dark:text-sky-400 font-mono text-[10px] sm:text-xs">
          {timeStr}
        </div>

        {/* Large screen User Menu */}
        <div className="hidden lg:block">
          <UserMenu />
        </div>

        {/* Internet / Network Signal Quality Indicator (Far Right on Desktop) */}
        <div className="hidden lg:flex items-center">
          <NetworkSignalIndicator />
        </div>
      </div>
    </div>
  );
};
