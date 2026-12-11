import { useCallback, useEffect, useMemo, useState } from "react";
import { getSocket } from "../../services/socket.service";
import { useTranslation } from "../../i18n/useTranslation";
import {
  ManualDataBadge,
  ReportEditIconLink,
  StaticApiBadge,
  WaterLiveBadge,
  WaterNoApiEmptyState,
  WaterSubNav
} from "../../components/water/WaterShared";
import { formatIdNum } from "../../data/waterMockupData";
import {
  fetchRawWaterOverview,
  fetchWaterEnpiSettings,
  type RawWaterLivePayload,
  type RawWaterOverviewPayload,
  type WaterEnpiSettings
} from "../../services/water.service";

const MONTH_LABELS_ID = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agt", "Sep", "Okt", "Nov", "Des"];
const MONTH_LABELS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function formatCalibrationDate(iso: string | null, isEn: boolean): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return "-";
  const [y, m, d] = iso.split("-").map(Number);
  const months = isEn ? MONTH_LABELS_EN : MONTH_LABELS_ID;
  return `${String(d).padStart(2, "0")} ${months[m - 1] || m} ${y}`;
}

export default function WaterEnpiEnb() {
  const { language } = useTranslation();
  const isEn = language === "en";

  const [settings, setSettings] = useState<WaterEnpiSettings | null>(null);
  const [rawOverview, setRawOverview] = useState<RawWaterOverviewPayload | null>(null);
  const [rawLive, setRawLive] = useState<RawWaterLivePayload | null>(null);
  const [wibClock, setWibClock] = useState<string>(() =>
    new Date().toLocaleString(isEn ? "en-GB" : "id-ID", {
      timeZone: "Asia/Jakarta",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false
    })
  );

  const loadSettings = useCallback(async () => {
    try {
      const cfg = await fetchWaterEnpiSettings();
      setSettings(cfg);
    } catch {
      // keep null
    }
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  useEffect(() => {
    const loadRaw = () => {
      fetchRawWaterOverview()
        .then((d) => {
          setRawOverview(d);
          if (d?.live) setRawLive(d.live);
        })
        .catch(() => {});
    };
    loadRaw();
    const iv = setInterval(loadRaw, 30_000);
    return () => clearInterval(iv);
  }, []);

  useEffect(() => {
    const socket = getSocket();
    const handleRawLive = (payload: RawWaterLivePayload) => {
      if (payload) setRawLive(payload);
    };
    const handleConnect = () => socket.emit("water:subscribe");
    socket.on("water:raw_live", handleRawLive);
    socket.on("connect", handleConnect);
    socket.emit("water:subscribe");
    return () => {
      socket.off("water:raw_live", handleRawLive);
      socket.off("connect", handleConnect);
    };
  }, []);

  useEffect(() => {
    const iv = setInterval(() => {
      setWibClock(
        new Date().toLocaleString(isEn ? "en-GB" : "id-ID", {
          timeZone: "Asia/Jakarta",
          day: "2-digit",
          month: "short",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: false
        })
      );
    }, 1000);
    return () => clearInterval(iv);
  }, [isEn]);

  const rawApiOnline = Boolean(rawLive?.online);
  const hasTodayProd = Boolean(rawOverview?.periods?.today?.hasData);
  const liveDw3ProdM3 = hasTodayProd ? rawOverview!.periods.today.dw3M3 : null;
  const dw3Status: "RUN" | "STOP" | "OFFLINE" = rawApiOnline
    ? rawLive?.dw3Running
      ? "RUN"
      : "STOP"
    : "OFFLINE";

  // Power Meter DW-3 API is not connected yet — NO dummy kWh or SEC
  const dw3EnergyKwh: number | null = null;
  const actualSec: number | null = null;

  const enbSec = settings?.enbSec ?? null;
  const targetSec = settings?.targetSec ?? null;

  // Instrument status — strictly real connectivity (DW-4 & Pressure Transmitter removed)
  const instrumentRows = useMemo(
    () => [
      {
        name: "Flow Meter DW-3",
        online: rawApiOnline && rawLive?.dw3FlowM3h !== null,
        status: rawApiOnline && rawLive?.dw3FlowM3h !== null ? "Online" : isEn ? "Disconnected" : "Tidak Tersambung",
        note: rawApiOnline && rawLive?.dw3FlowM3h !== null ? "Normal" : "No API"
      },
      {
        name: "Power Meter (DW-3)",
        online: false,
        status: isEn ? "Disconnected" : "Tidak Tersambung",
        note: "No API"
      },
      {
        name: "Level Transmitter (Tank-1/2 Fact-2)",
        online: rawApiOnline && rawLive?.levelTankRwPct !== null,
        status:
          rawApiOnline && rawLive?.levelTankRwPct !== null ? "Online" : isEn ? "Disconnected" : "Tidak Tersambung",
        note: rawApiOnline && rawLive?.levelTankRwPct !== null ? "Normal" : "No API"
      }
    ],
    [rawApiOnline, rawLive?.dw3FlowM3h, rawLive?.levelTankRwPct, isEn]
  );

  const onlineInstrumentCount = instrumentRows.filter((r) => r.online).length;
  const dataCompletenessPct = Number(((onlineInstrumentCount / instrumentRows.length) * 100).toFixed(1));

  const calibrationText = useMemo(() => {
    if (!settings?.meterCalibrationDate) return "-";
    const formatted = formatCalibrationDate(settings.meterCalibrationDate, isEn);
    return isEn ? `Last: ${formatted}` : `Terakhir: ${formatted}`;
  }, [settings?.meterCalibrationDate, isEn]);

  return (
    <div className="space-y-4 pb-6">
      <WaterSubNav active="enpi" />

      {/* ═══════════ HEADER BANNER ═══════════ */}
      <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-9 h-9 rounded-xl bg-emerald-500/12 border border-emerald-400/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 3v3m0 12v3m9-9h-3M6 12H3m15.364 6.364l-2.121-2.121M8.757 8.757L6.636 6.636m11.728 0l-2.121 2.121M8.757 15.243l-2.121 2.121" />
              </svg>
            </span>
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-slate-100 tracking-tight truncate">
                {isEn ? "EnPI / EnB — WATER ENERGY PERFORMANCE" : "EnPI / EnB — KINERJA ENERGI AIR BAKU"}
              </h1>
              <p className="text-[11px] sm:text-xs font-medium text-slate-500 dark:text-slate-400">
                {isEn
                  ? "Specific Energy Consumption (SEC), ISO 50001 Baseline (EnB), Target SEC & Deep Well DW-3 Instrumentation Status"
                  : "Specific Energy Consumption (SEC), Energy Baseline (EnB), Target SEC & Status Instrumen Deep Well DW-3"}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <WaterLiveBadge online={rawApiOnline} compact />
            <StaticApiBadge compact label={isEn ? "PM-DW3 No API" : "Power Meter No API"} />
            <ManualDataBadge compact />
            <ReportEditIconLink
              to="/air/laporan#enpi-config"
              label={isEn ? "Edit EnB / Target" : "Edit EnB / Target"}
            />
          </div>
        </div>
      </div>

      {/* ═══════════ ROW 1: 5 TOP KPI CARDS (REAL DATA + USER INPUT ONLY) ═══════════ */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3">
        {/* KPI 1: EnPI Aktual (SEC) — Requires Power Meter API */}
        <div className="rounded-2xl border border-rose-300/60 dark:border-rose-900/50 bg-white dark:bg-slate-900 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 truncate">
              {isEn ? "Actual EnPI (SEC)" : "EnPI Aktual (SEC)"}
            </span>
            <span className="w-2 h-2 rounded-full bg-rose-500 shrink-0" />
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-rose-500/10 text-rose-500 flex items-center justify-center shrink-0">
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 14l3-3m5 2a8 8 0 10-16 0" />
                <circle cx="12" cy="14" r="1.5" fill="currentColor" />
              </svg>
            </span>
            <div className="text-xl font-extrabold font-mono text-slate-400 leading-tight">
              {actualSec !== null ? `${formatIdNum(actualSec, 3)} kWh/m³` : "—"}
            </div>
          </div>
          <div className="mt-2 text-[10px] font-extrabold text-rose-600 dark:text-rose-400">
            {isEn ? "Power Meter API Disconnected" : "API Power Meter Tidak Tersambung"}
          </div>
        </div>

        {/* KPI 2: Energy Baseline (EnB) — USER INPUT FROM /air/laporan */}
        <div className="rounded-2xl border border-amber-300/80 dark:border-amber-700/50 bg-white dark:bg-slate-900 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 truncate">
              Energy Baseline (EnB)
            </span>
            <div className="flex items-center gap-1 shrink-0">
              <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
              <ReportEditIconLink
                to="/air/laporan#enpi-config"
                title={isEn ? "Input Energy Baseline (EnB) in Report page" : "Isi Energy Baseline (EnB) di halaman Laporan"}
              />
            </div>
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <circle cx="12" cy="12" r="8" />
                <circle cx="12" cy="12" r="3" />
                <path strokeLinecap="round" d="M12 2v3M12 19v3M2 12h3M19 12h3" />
              </svg>
            </span>
            <div className="text-xl font-extrabold font-mono text-amber-600 dark:text-amber-400 leading-tight">
              {enbSec !== null ? (
                <>
                  {formatIdNum(enbSec, 3)} <span className="text-xs font-bold">kWh/m³</span>
                </>
              ) : (
                "-"
              )}
            </div>
          </div>
          <div className="mt-2 text-[10.5px] font-semibold text-slate-500 dark:text-slate-400">
            {enbSec !== null
              ? isEn
                ? "Configured via Report"
                : "Diinput melalui Laporan"
              : isEn
                ? "Click edit icon to set in Report"
                : "Klik ikon edit untuk isi di Laporan"}
          </div>
        </div>

        {/* KPI 3: Target SEC — USER INPUT FROM /air/laporan */}
        <div className="rounded-2xl border border-cyan-300/80 dark:border-cyan-700/50 bg-white dark:bg-slate-900 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 truncate">Target SEC</span>
            <div className="flex items-center gap-1 shrink-0">
              <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
              <ReportEditIconLink
                to="/air/laporan#enpi-config"
                title={isEn ? "Input Target SEC in Report page" : "Isi Target SEC di halaman Laporan"}
              />
            </div>
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-cyan-500/12 text-cyan-600 dark:text-cyan-400 flex items-center justify-center shrink-0">
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <circle cx="12" cy="12" r="8" />
                <circle cx="12" cy="12" r="4" />
                <path strokeLinecap="round" d="M12 12l6-6" />
              </svg>
            </span>
            <div className="text-xl font-extrabold font-mono text-cyan-600 dark:text-cyan-400 leading-tight">
              {targetSec !== null ? (
                <>
                  {formatIdNum(targetSec, 3)} <span className="text-xs font-bold">kWh/m³</span>
                </>
              ) : (
                "-"
              )}
            </div>
          </div>
          <div className="mt-2 text-[10.5px] font-semibold text-slate-500 dark:text-slate-400">
            {targetSec !== null
              ? isEn
                ? "Configured via Report"
                : "Diinput melalui Laporan"
              : isEn
                ? "Click edit icon to set in Report"
                : "Klik ikon edit untuk isi di Laporan"}
          </div>
        </div>

        {/* KPI 4: Produksi Air Hari Ini (LIVE DW-3 from PostgreSQL) */}
        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 truncate">
              {isEn ? "Water Production Today" : "Produksi Air Hari Ini"}
            </span>
            <span className={`w-2 h-2 rounded-full shrink-0 ${hasTodayProd ? "bg-emerald-500 animate-pulse" : "bg-rose-500"}`} />
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-sky-500/12 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
              <svg className="w-4.5 h-4.5" fill="currentColor" viewBox="0 0 24 24">
                <path d="M12 2.69l5.66 5.66a8 8 0 11-11.31 0z" />
              </svg>
            </span>
            <div className="text-xl font-extrabold font-mono text-slate-900 dark:text-white leading-tight">
              {liveDw3ProdM3 !== null ? (
                <>
                  {formatIdNum(liveDw3ProdM3, 2)} <span className="text-xs font-bold">m³</span>
                </>
              ) : (
                <span className="text-slate-400">—</span>
              )}
            </div>
          </div>
          <div className="mt-2 text-[10.5px] font-mono font-semibold text-slate-500 dark:text-slate-400">
            {hasTodayProd ? "Deep Well 3 (DW-3) • LIVE" : "Belum ada data"}
          </div>
        </div>

        {/* KPI 5: Konsumsi Listrik Hari Ini — Power Meter API Not Connected */}
        <div className="rounded-2xl border border-rose-300/60 dark:border-rose-900/50 bg-white dark:bg-slate-900 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 truncate">
              {isEn ? "Electricity Usage Today" : "Konsumsi Listrik Hari Ini"}
            </span>
            <span className="w-2 h-2 rounded-full bg-rose-500 shrink-0" />
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-rose-500/10 text-rose-500 flex items-center justify-center shrink-0">
              <svg className="w-4.5 h-4.5" fill="currentColor" viewBox="0 0 24 24">
                <path d="M13 2L3 14h7l-1 8 10-12h-7l1-8z" />
              </svg>
            </span>
            <div className="text-xl font-extrabold font-mono text-slate-400 leading-tight">
              {dw3EnergyKwh !== null ? `${formatIdNum(dw3EnergyKwh, 1)} kWh` : "—"}
            </div>
          </div>
          <div className="mt-2 text-[10px] font-extrabold text-rose-600 dark:text-rose-400">
            {isEn ? "Power Meter API Disconnected" : "API Power Meter Tidak Tersambung"}
          </div>
        </div>
      </section>

      {/* ═══════════ ROW 2: DAILY 30D TREND + MONTHLY SEC COMPARISON CHARTS (NO POWER METER API YET) ═══════════ */}
      <section className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-stretch">
        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-slate-100 truncate">
              {isEn ? "Daily EnPI (SEC) Trend – Last 30 Days" : "Tren EnPI (SEC) Harian – 30 Hari Terakhir"}
            </h2>
            <StaticApiBadge compact />
          </div>
          <div className="p-3.5 flex-1">
            <div className="h-[265px] w-full">
              <WaterNoApiEmptyState
                title={isEn ? "Power Meter API Disconnected — No Data" : "API Power Meter Tidak Tersambung — Tidak Ada Data"}
                description={
                  isEn
                    ? "Daily SEC (kWh/m³) requires the Water Power Meter (PM-DW3) API to calculate energy per m³."
                    : "Perhitungan SEC harian (kWh/m³) membutuhkan API Power Meter Air (PM-DW3) yang saat ini belum tersambung."
                }
              />
            </div>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-slate-100 truncate">
              {isEn ? "Monthly SEC Comparison (kWh/m³)" : "Perbandingan SEC Bulanan (kWh/m³)"}
            </h2>
            <StaticApiBadge compact />
          </div>
          <div className="p-3.5 flex-1">
            <div className="h-[265px] w-full">
              <WaterNoApiEmptyState
                title={isEn ? "Power Meter API Disconnected — No Data" : "API Power Meter Tidak Tersambung — Tidak Ada Data"}
                description={
                  isEn
                    ? "Monthly SEC comparison will populate automatically once the Water Power Meter API is connected."
                    : "Perbandingan SEC bulanan akan terisi otomatis setelah API Power Meter Air (PM-DW3) dihubungkan."
                }
              />
            </div>
          </div>
        </div>
      </section>

      {/* ═══════════ ROW 3: BOTTOM 4 CARDS ═══════════ */}
      <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-12 gap-4 items-stretch">
        {/* Card 1 (3 cols): Kinerja Deep Well – SEC (DW-3 only, enlarged to fill card) */}
        <div className="xl:col-span-3 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-slate-100 truncate">
              {isEn ? "Deep Well SEC Performance" : "Kinerja Deep Well – SEC"}
            </h3>
            <StaticApiBadge compact label="PM No API" />
          </div>

          <div className="p-3.5 flex-1 flex flex-col justify-between gap-3">
            <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 px-3.5 py-2.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-8 h-8 rounded-lg bg-sky-500/10 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
                  <svg className="w-4.5 h-4.5" fill="currentColor" viewBox="0 0 24 24">
                    <path d="M12 2.69l5.66 5.66a8 8 0 11-11.31 0z" />
                  </svg>
                </span>
                <div className="min-w-0">
                  <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    {isEn ? "Active Source" : "Sumber Aktif"}
                  </div>
                  <div className="text-sm font-extrabold text-slate-900 dark:text-white leading-tight truncate">
                    Deep Well 3 (DW-3)
                  </div>
                </div>
              </div>
              <span
                className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold shrink-0 ${
                  dw3Status === "RUN"
                    ? "bg-emerald-500 text-white"
                    : dw3Status === "STOP"
                      ? "bg-slate-400 dark:bg-slate-700 text-white"
                      : "bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/35"
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    dw3Status === "RUN"
                      ? "bg-white animate-pulse"
                      : dw3Status === "STOP"
                        ? "bg-white"
                        : "bg-rose-500"
                  }`}
                />
                {dw3Status === "OFFLINE" ? "NO API" : dw3Status}
              </span>
            </div>

            <div className="flex-1 rounded-xl border border-dashed border-rose-300/80 dark:border-rose-800/60 bg-rose-50/40 dark:bg-rose-950/15 px-4 py-5 flex flex-col items-center justify-center text-center">
              <div className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                SEC (EnPI) — DW-3
              </div>
              <div className="mt-1.5 text-3xl sm:text-4xl font-extrabold font-mono text-slate-400 leading-none">
                —
              </div>
              <div className="mt-2 text-[10.5px] font-bold text-rose-600 dark:text-rose-400">
                {isEn ? "Power Meter API Disconnected" : "API Power Meter Tidak Tersambung"}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="rounded-xl border border-sky-300/70 dark:border-sky-800/60 bg-sky-50/70 dark:bg-sky-950/30 px-3 py-2.5">
                <div className="text-[10.5px] font-bold text-sky-600 dark:text-sky-400">
                  {isEn ? "Water Production" : "Produksi Air"}
                </div>
                <div className="mt-1 font-mono text-base sm:text-lg font-extrabold text-slate-900 dark:text-white leading-tight">
                  {liveDw3ProdM3 !== null ? (
                    <>
                      {formatIdNum(liveDw3ProdM3, 2)}{" "}
                      <span className="text-xs font-bold text-slate-500 dark:text-slate-400">m³</span>
                    </>
                  ) : (
                    <span className="text-slate-400">—</span>
                  )}
                </div>
              </div>

              <div className="rounded-xl border border-rose-300/60 dark:border-rose-900/50 bg-rose-50/40 dark:bg-rose-950/15 px-3 py-2.5">
                <div className="text-[10.5px] font-bold text-rose-700 dark:text-rose-400">
                  {isEn ? "Energy Usage" : "Konsumsi Energi"}
                </div>
                <div className="mt-1 font-mono text-base sm:text-lg font-extrabold text-slate-400 leading-tight">
                  — <span className="text-[10px] font-sans font-bold text-rose-500">No API</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Card 2 (3 cols): Rumus & Perhitungan */}
        <div className="xl:col-span-3 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex items-center justify-between gap-2">
            <h3 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-slate-100 truncate">
              {isEn ? "Formulas & Calculation" : "Rumus & Perhitungan"}
            </h3>
          </div>

          <div className="p-3.5 flex-1 flex flex-col justify-center gap-3">
            <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 p-3 text-center">
              <div className="text-[11px] font-extrabold text-sky-600 dark:text-sky-400 mb-1.5">
                EnPI (SEC) =
              </div>
              <div className="inline-flex flex-col items-center font-mono text-[11px] font-bold text-slate-900 dark:text-slate-100">
                <span className="px-2 pb-1 border-b border-slate-300 dark:border-slate-500">
                  {isEn ? "Energy Consumption (kWh)" : "Konsumsi Energi (kWh)"}
                </span>
                <span className="px-2 pt-1">
                  {isEn ? "Water Production (m³)" : "Produksi Air (m³)"}
                </span>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 p-3 text-center">
              <div className="text-[11px] font-extrabold text-emerald-700 dark:text-emerald-400 mb-1.5">
                {isEn ? "Relative Saving (%) =" : "Penghematan Relatif (%) ="}
              </div>
              <div className="inline-flex items-center gap-2 font-mono text-[11px] font-bold text-slate-900 dark:text-slate-100">
                <div className="inline-flex flex-col items-center">
                  <span className="px-2 pb-1 border-b border-slate-300 dark:border-slate-500">
                    (EnB − EnPI)
                  </span>
                  <span className="px-2 pt-1">EnB</span>
                </div>
                <span>× 100%</span>
              </div>
            </div>
          </div>
        </div>

        {/* Card 3 (3 cols): Energy Baseline (EnB) — USER INPUT VIA /air/laporan */}
        <div className="xl:col-span-3 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-1.5">
            <h3 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-slate-100 truncate">
              Energy Baseline (EnB)
            </h3>
            <div className="flex items-center gap-1 shrink-0">
              <ManualDataBadge compact />
              <ReportEditIconLink
                to="/air/laporan#enpi-config"
                title={isEn ? "Edit Energy Baseline & Target SEC in Report" : "Edit Energy Baseline & Target SEC di Laporan"}
              />
            </div>
          </div>

          <div className="p-3 flex-1 flex flex-col justify-between text-[11px] divide-y divide-slate-100 dark:divide-slate-800/70">
            <div className="py-1.5 flex items-start justify-between gap-2">
              <span className="font-bold text-slate-500 dark:text-slate-400 shrink-0">
                {isEn ? "Baseline Period" : "Periode Baseline"}
              </span>
              <span className="font-semibold text-right text-slate-900 dark:text-slate-200">
                {settings?.baselinePeriod || "-"}
              </span>
            </div>
            <div className="py-1.5 flex items-start justify-between gap-2">
              <span className="font-bold text-slate-500 dark:text-slate-400 shrink-0">
                {isEn ? "Method" : "Metode Penetapan"}
              </span>
              <span className="font-semibold text-right text-slate-900 dark:text-slate-200">
                {settings?.baselineMethod || "-"}
              </span>
            </div>
            <div className="py-1.5 flex items-start justify-between gap-2">
              <span className="font-bold text-slate-500 dark:text-slate-400 shrink-0">
                {isEn ? "Relevant Variables" : "Variabel Relevan"}
              </span>
              <span className="font-medium text-right text-slate-900 dark:text-slate-300 leading-snug">
                {settings?.relevantVariables || "-"}
              </span>
            </div>
            <div className="py-1.5 flex items-center justify-between gap-2">
              <span className="font-bold text-slate-500 dark:text-slate-400 shrink-0">
                {isEn ? "EnB Value (SEC)" : "Nilai EnB (SEC)"}
              </span>
              <div className="flex items-center gap-1.5">
                <span className="font-mono font-extrabold text-amber-600 dark:text-amber-400">
                  {enbSec !== null ? `${formatIdNum(enbSec, 3)} kWh/m³` : "-"}
                </span>
                <ReportEditIconLink to="/air/laporan#enpi-config" />
              </div>
            </div>
            <div className="py-1.5 flex items-center justify-between gap-2">
              <span className="font-bold text-slate-500 dark:text-slate-400 shrink-0">Target SEC</span>
              <div className="flex items-center gap-1.5">
                <span className="font-mono font-extrabold text-cyan-600 dark:text-cyan-400">
                  {targetSec !== null ? `${formatIdNum(targetSec, 3)} kWh/m³` : "-"}
                </span>
                <ReportEditIconLink to="/air/laporan#enpi-config" />
              </div>
            </div>
            <div className="py-1.5 flex items-start justify-between gap-2">
              <span className="font-bold text-slate-500 dark:text-slate-400 shrink-0">
                {isEn ? "Review Notes" : "Catatan Review"}
              </span>
              <span className="font-medium text-right text-slate-500 dark:text-slate-400 leading-snug">
                {settings?.reviewNotes || "-"}
              </span>
            </div>
          </div>
        </div>

        {/* Card 4 (3 cols): Status Data & Instrumen (Real live status) */}
        <div className="xl:col-span-3 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-slate-100 truncate">
              {isEn ? "Data & Instrument Status" : "Status Data & Instrumen"}
            </h3>
            <WaterLiveBadge online={rawApiOnline} compact />
          </div>

          <div className="p-3 flex-1 flex flex-col justify-between gap-2.5">
            <div className="overflow-x-auto scrollbar-thin">
              <table className="w-full min-w-[250px] text-xs border-collapse">
                <thead>
                  <tr className="border-b border-slate-200/80 dark:border-slate-800 text-[10.5px] font-bold text-slate-500 dark:text-slate-400">
                    <th className="py-1.5 px-1.5 text-left">{isEn ? "Instrument / Data" : "Instrumen / Data"}</th>
                    <th className="py-1.5 px-1.5 text-center">Status</th>
                    <th className="py-1.5 px-1.5 text-right">{isEn ? "Note" : "Keterangan"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {instrumentRows.map((row) => (
                    <tr key={row.name} className="hover:bg-slate-50/70 dark:hover:bg-slate-900/50">
                      <td className="py-2 px-1.5 font-bold text-slate-900 dark:text-slate-200 whitespace-nowrap">
                        {row.name}
                      </td>
                      <td className="py-2 px-1.5 text-center whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                            row.online
                              ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                              : "bg-rose-500/10 text-rose-700 dark:text-rose-300 border border-rose-500/30"
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              row.online ? "bg-emerald-500 animate-pulse" : "bg-rose-500"
                            }`}
                          />
                          {row.status}
                        </span>
                      </td>
                      <td className="py-2 px-1.5 text-right font-semibold text-slate-500 dark:text-slate-300 whitespace-nowrap">
                        {row.note}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800 space-y-1.5 text-[11px]">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-slate-500 dark:text-slate-400">
                  {isEn ? "Data Timestamp" : "Timestamp Data"}
                </span>
                <span className="font-mono font-bold text-slate-900 dark:text-slate-200 text-right">
                  {wibClock}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-slate-500 dark:text-slate-400">
                  {isEn ? "Meter Calibration" : "Kalibrasi Meter"}
                </span>
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className="font-mono font-extrabold text-slate-900 dark:text-white truncate"
                    title={settings?.meterCalibrationNote || undefined}
                  >
                    {calibrationText}
                  </span>
                  <ReportEditIconLink
                    to="/air/laporan#enpi-config"
                    title={
                      isEn
                        ? "Input / update Meter Calibration date in Water Report"
                        : "Isi / ubah tanggal Kalibrasi Meter di halaman Laporan"
                    }
                  />
                </div>
              </div>

              {settings?.meterCalibrationNote && (
                <div className="text-[10px] text-right font-medium text-slate-500 dark:text-slate-400 truncate">
                  {settings.meterCalibrationNote}
                </div>
              )}

              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-slate-500 dark:text-slate-400">
                  {isEn ? "Data Completeness" : "Kelengkapan Data"}
                </span>
                <span
                  className={`px-2 py-0.5 rounded-md font-mono text-[10.5px] font-extrabold ${
                    onlineInstrumentCount === instrumentRows.length
                      ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                      : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                  }`}
                >
                  {formatIdNum(dataCompletenessPct, 1)} % ({onlineInstrumentCount}/{instrumentRows.length})
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
