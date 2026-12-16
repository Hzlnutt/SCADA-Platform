import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bar, Line } from "react-chartjs-2";
import type { ChartData, ChartOptions } from "chart.js";
import "../../components/charts/chartjs";
import {
  createPltsExternalTooltipHandler,
  destroyPltsExternalTooltip
} from "../../components/electricity/pltsWeatherChart";
import { getSocket } from "../../services/socket.service";
import { useSystemStore } from "../../store/system.store";
import { useTranslation } from "../../i18n/useTranslation";
import {
  ManualDataBadge,
  ReportEditIconLink,
  StaticApiBadge,
  WaterLiveBadge,
  WaterNoApiEmptyState,
  WaterSubNav,
  WaterZoomModal,
  ZoomExpandButton
} from "../../components/water/WaterShared";
import { formatIdNum } from "../../data/waterMockupData";
import {
  fetchRawWaterOverview,
  fetchWaterEnpiSettings,
  type RawWaterLivePayload,
  type RawWaterOverviewPayload,
  type WaterEnpiSettings,
  type WaterPm293LivePayload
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
  const theme = useSystemStore((s) => s.theme);
  const isDark = theme === "dark";
  const isDarkRef = useRef(isDark);
  isDarkRef.current = isDark;

  const { language } = useTranslation();
  const isEn = language === "en";

  const externalTooltipHandler = useMemo(() => createPltsExternalTooltipHandler(isDarkRef), []);
  useEffect(() => () => destroyPltsExternalTooltip(), []);

  const [settings, setSettings] = useState<WaterEnpiSettings | null>(null);
  const [rawOverview, setRawOverview] = useState<RawWaterOverviewPayload | null>(null);
  const [rawLive, setRawLive] = useState<RawWaterLivePayload | null>(null);
  const [pm293Live, setPm293Live] = useState<WaterPm293LivePayload | null>(null);
  const [zoomChart, setZoomChart] = useState<"daily30" | "monthly12" | null>(null);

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
          if (d?.pm293?.live) setPm293Live(d.pm293.live);
        })
        .catch(() => {});
    };
    loadRaw();
    const iv = setInterval(loadRaw, 20_000);
    return () => clearInterval(iv);
  }, []);

  useEffect(() => {
    const socket = getSocket();
    const handleRawLive = (payload: RawWaterLivePayload) => {
      if (payload) setRawLive(payload);
    };
    const handlePm293Live = (payload: WaterPm293LivePayload) => {
      if (payload) setPm293Live(payload);
    };
    const handleConnect = () => socket.emit("water:subscribe");
    socket.on("water:raw_live", handleRawLive);
    socket.on("water:pm293_live", handlePm293Live);
    socket.on("connect", handleConnect);
    socket.emit("water:subscribe");
    return () => {
      socket.off("water:raw_live", handleRawLive);
      socket.off("water:pm293_live", handlePm293Live);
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
  const pm293Online = Boolean(pm293Live?.online);
  const hasTodayProd = Boolean(rawOverview?.periods?.today?.hasData);
  const hasTodayEnergy = Boolean(rawOverview?.pm293?.periods?.today?.hasData);

  const liveDw3ProdM3 = hasTodayProd ? rawOverview!.periods.today.dw3M3 : null;
  const dw3EnergyKwh = hasTodayEnergy ? rawOverview!.pm293!.periods.today.kwh : null;
  const actualSec = rawOverview?.enpi?.todaySec ?? null;
  const monthSec = rawOverview?.enpi?.thisMonthSec ?? null;

  const dw3Status: "RUN" | "STOP" | "OFFLINE" =
    rawApiOnline || pm293Online
      ? (rawApiOnline && rawLive?.dw3Running) || (pm293Online && pm293Live?.pumpRunning)
        ? "RUN"
        : "STOP"
      : "OFFLINE";

  const enbSec = settings?.enbSec ?? null;
  const targetSec = settings?.targetSec ?? null;

  const relativeSavingPct = useMemo(() => {
    if (actualSec === null || enbSec === null || enbSec <= 0) return null;
    return Number((((enbSec - actualSec) / enbSec) * 100).toFixed(1));
  }, [actualSec, enbSec]);

  const secToneClass = useMemo(() => {
    if (actualSec === null) return "text-slate-400";
    if (targetSec !== null && actualSec <= targetSec) return "text-emerald-600 dark:text-emerald-400";
    if (enbSec !== null && actualSec <= enbSec) return "text-sky-600 dark:text-sky-400";
    if (enbSec !== null && actualSec > enbSec) return "text-rose-600 dark:text-rose-400";
    return "text-emerald-600 dark:text-emerald-400";
  }, [actualSec, enbSec, targetSec]);

  // Daily 30d SEC Chart Data & Options
  const daily30dRows = rawOverview?.enpi?.daily30d ?? [];
  const hasDaily30dSec = useMemo(() => daily30dRows.some((r) => r.sec !== null), [daily30dRows]);

  const daily30ChartData = useMemo<ChartData<"line"> | null>(() => {
    if (!hasDaily30dSec) return null;
    const labels = daily30dRows.map((r) => r.label);
    const datasets: ChartData<"line">["datasets"] = [
      {
        label: isEn ? "Actual SEC (kWh/m³)" : "SEC Aktual (kWh/m³)",
        data: daily30dRows.map((r) => r.sec),
        borderColor: "#0284c7",
        backgroundColor: isDark ? "rgba(14, 165, 233, 0.16)" : "rgba(2, 132, 199, 0.12)",
        borderWidth: 2.5,
        pointRadius: 3.5,
        pointHoverRadius: 6,
        pointBackgroundColor: "#0284c7",
        pointBorderColor: isDark ? "#0f172a" : "#ffffff",
        pointBorderWidth: 1.5,
        tension: 0.28,
        spanGaps: false,
        fill: true
      }
    ];
    if (enbSec !== null) {
      datasets.push({
        label: "Baseline (EnB)",
        data: labels.map(() => enbSec),
        borderColor: "#d97706",
        borderWidth: 1.8,
        borderDash: [6, 4],
        pointRadius: 0,
        pointHoverRadius: 0,
        fill: false
      });
    }
    if (targetSec !== null) {
      datasets.push({
        label: "Target SEC",
        data: labels.map(() => targetSec),
        borderColor: "#0891b2",
        borderWidth: 1.8,
        borderDash: [4, 4],
        pointRadius: 0,
        pointHoverRadius: 0,
        fill: false
      });
    }
    return { labels, datasets };
  }, [hasDaily30dSec, daily30dRows, isDark, isEn, enbSec, targetSec]);

  const daily30ChartOptions = useMemo<ChartOptions<"line">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      layout: { padding: { top: 8 } },
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          position: "top",
          align: "end",
          labels: {
            boxWidth: 10,
            boxHeight: 10,
            usePointStyle: true,
            color: isDark ? "#cbd5e1" : "#334155",
            font: { size: 11, weight: "bold" }
          }
        },
        tooltip: {
          enabled: false,
          external: externalTooltipHandler,
          filter: (item) => item.raw !== null && item.raw !== undefined,
          callbacks: {
            title: (items) => {
              const idx = items[0]?.dataIndex;
              if (idx === undefined) return "";
              return daily30dRows[idx]?.date ?? items[0]?.label ?? "";
            },
            label: (ctx) => {
              if (ctx.raw === null || ctx.raw === undefined) return "";
              return `${ctx.dataset.label}: ${formatIdNum(Number(ctx.parsed.y ?? 0), 3)} kWh/m³`;
            },
            afterBody: (items) => {
              const idx = items[0]?.dataIndex;
              if (idx === undefined) return [];
              const row = daily30dRows[idx];
              if (!row) return [];
              const lines: string[] = [];
              if (row.energyKwh !== null || row.waterM3 !== null) {
                lines.push("────");
              }
              if (row.energyKwh !== null) {
                lines.push(`${isEn ? "PM293 Energy" : "Energi PM293"}: ${formatIdNum(row.energyKwh, 2)} kWh`);
              }
              if (row.waterM3 !== null) {
                lines.push(`${isEn ? "DW-3 Water" : "Produksi DW-3"}: ${formatIdNum(row.waterM3, 2)} m³`);
              }
              if (row.sec !== null && enbSec !== null && enbSec > 0) {
                const sav = ((enbSec - row.sec) / enbSec) * 100;
                lines.push(
                  `${isEn ? "vs EnB" : "vs EnB"}: ${sav >= 0 ? "+" : ""}${formatIdNum(sav, 1)}%`
                );
              }
              return lines;
            }
          }
        }
      },
      scales: {
        x: {
          grid: { color: isDark ? "rgba(51, 65, 85, 0.3)" : "rgba(148, 163, 184, 0.18)" },
          ticks: {
            color: isDark ? "#94a3b8" : "#64748b",
            font: { size: 10, weight: "bold" },
            maxRotation: 45,
            minRotation: 0
          }
        },
        y: {
          beginAtZero: true,
          grid: { color: isDark ? "rgba(51, 65, 85, 0.3)" : "rgba(148, 163, 184, 0.18)" },
          ticks: {
            color: isDark ? "#94a3b8" : "#64748b",
            font: { size: 11, weight: "bold" }
          },
          title: {
            display: true,
            text: "kWh/m³",
            color: isDark ? "#94a3b8" : "#64748b",
            font: { size: 11, weight: "bold" }
          }
        }
      }
    }),
    [isDark, isEn, externalTooltipHandler, daily30dRows, enbSec]
  );

  // Monthly 12m SEC Bar Chart Data & Options
  const monthly12mRows = rawOverview?.enpi?.monthly12m ?? [];
  const hasMonthly12mSec = useMemo(() => monthly12mRows.some((r) => r.sec !== null), [monthly12mRows]);

  const monthly12ChartData = useMemo<ChartData<"bar"> | null>(() => {
    if (!hasMonthly12mSec) return null;
    const mLabels = isEn ? MONTH_LABELS_EN : MONTH_LABELS_ID;
    return {
      labels: mLabels,
      datasets: [
        {
          label: isEn ? "Monthly SEC (kWh/m³)" : "SEC Bulanan (kWh/m³)",
          data: monthly12mRows.map((r) => r.sec),
          backgroundColor: monthly12mRows.map((r) => {
            if (r.sec === null) return "rgba(148, 163, 184, 0.25)";
            if (targetSec !== null && r.sec <= targetSec) return "#10b981";
            if (enbSec !== null && r.sec > enbSec) return "#f43f5e";
            return "#0284c7";
          }),
          borderRadius: 6,
          maxBarThickness: 32
        }
      ]
    };
  }, [hasMonthly12mSec, monthly12mRows, isEn, targetSec, enbSec]);

  const monthly12ChartOptions = useMemo<ChartOptions<"bar">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      layout: { padding: { top: 8 } },
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          position: "top",
          align: "end",
          labels: {
            boxWidth: 10,
            boxHeight: 10,
            color: isDark ? "#cbd5e1" : "#334155",
            font: { size: 11, weight: "bold" }
          }
        },
        tooltip: {
          enabled: false,
          external: externalTooltipHandler,
          filter: (item) => item.raw !== null && item.raw !== undefined,
          callbacks: {
            title: (items) => {
              const idx = items[0]?.dataIndex;
              if (idx === undefined) return "";
              const m = monthly12mRows[idx]?.month;
              return m ? `${items[0]?.label} (${m})` : items[0]?.label ?? "";
            },
            label: (ctx) => {
              if (ctx.raw === null || ctx.raw === undefined) return "";
              return `SEC: ${formatIdNum(Number(ctx.parsed.y ?? 0), 3)} kWh/m³`;
            },
            afterBody: (items) => {
              const idx = items[0]?.dataIndex;
              if (idx === undefined) return [];
              const row = monthly12mRows[idx];
              if (!row) return [];
              const lines: string[] = [];
              if (row.energyKwh !== null || row.waterM3 !== null) {
                lines.push("────");
              }
              if (row.energyKwh !== null) {
                lines.push(`${isEn ? "PM293 Energy" : "Energi PM293"}: ${formatIdNum(row.energyKwh, 2)} kWh`);
              }
              if (row.waterM3 !== null) {
                lines.push(`${isEn ? "DW-3 Water" : "Produksi DW-3"}: ${formatIdNum(row.waterM3, 2)} m³`);
              }
              if (enbSec !== null) {
                lines.push(`Baseline (EnB): ${formatIdNum(enbSec, 3)} kWh/m³`);
              }
              if (targetSec !== null) {
                lines.push(`Target SEC: ${formatIdNum(targetSec, 3)} kWh/m³`);
              }
              return lines;
            }
          }
        }
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: {
            color: isDark ? "#94a3b8" : "#64748b",
            font: { size: 11, weight: "bold" }
          }
        },
        y: {
          beginAtZero: true,
          grid: { color: isDark ? "rgba(51, 65, 85, 0.3)" : "rgba(148, 163, 184, 0.18)" },
          ticks: {
            color: isDark ? "#94a3b8" : "#64748b",
            font: { size: 11, weight: "bold" }
          },
          title: {
            display: true,
            text: "kWh/m³",
            color: isDark ? "#94a3b8" : "#64748b",
            font: { size: 11, weight: "bold" }
          }
        }
      }
    }),
    [isDark, isEn, externalTooltipHandler, monthly12mRows, enbSec, targetSec]
  );

  // Instrument status — strictly real connectivity
  const instrumentRows = useMemo(
    () => [
      {
        name: "Flow Meter DW-3",
        online: rawApiOnline && rawLive?.dw3FlowM3h !== null,
        status: rawApiOnline && rawLive?.dw3FlowM3h !== null ? "Online" : isEn ? "Disconnected" : "Tidak Tersambung",
        note: rawApiOnline && rawLive?.dw3FlowM3h !== null ? "Raw Water · 1s" : "No API"
      },
      {
        name: "Power Meter PM293 (DW-3)",
        online: pm293Online,
        status: pm293Online ? "Online" : isEn ? "Disconnected" : "Tidak Tersambung",
        note: pm293Online ? "EW22 · 1s" : "Offline"
      },
      {
        name: "Level Transmitter (Tank-1/2 Fact-2)",
        online: rawApiOnline && rawLive?.levelTankRwPct !== null,
        status:
          rawApiOnline && rawLive?.levelTankRwPct !== null ? "Online" : isEn ? "Disconnected" : "Tidak Tersambung",
        note: rawApiOnline && rawLive?.levelTankRwPct !== null ? "Normal" : "No API"
      }
    ],
    [rawApiOnline, pm293Online, rawLive?.dw3FlowM3h, rawLive?.levelTankRwPct, isEn]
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
                  ? "Specific Energy Consumption (SEC), ISO 50001 Baseline (EnB), Target SEC & Deep Well DW-3 (PM293) Status"
                  : "Specific Energy Consumption (SEC), Energy Baseline (EnB), Target SEC & Status Instrumen Deep Well DW-3 (PM293)"}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <WaterLiveBadge online={rawApiOnline} compact />
            {pm293Online ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/30 whitespace-nowrap shrink-0">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                LIVE · PM293
              </span>
            ) : (
              <StaticApiBadge compact label={isEn ? "PM293 Offline" : "PM293 Offline"} />
            )}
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
        {/* KPI 1: EnPI Aktual (SEC) — LIVE PM293 kWh / DW-3 m³ */}
        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 truncate">
              {isEn ? "Actual EnPI (SEC)" : "EnPI Aktual (SEC)"}
            </span>
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                actualSec !== null ? "bg-emerald-500 animate-pulse" : "bg-rose-500"
              }`}
            />
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 14l3-3m5 2a8 8 0 10-16 0" />
                <circle cx="12" cy="14" r="1.5" fill="currentColor" />
              </svg>
            </span>
            <div className={`text-xl font-extrabold font-mono leading-tight ${secToneClass}`}>
              {actualSec !== null ? (
                <>
                  {formatIdNum(actualSec, 3)} <span className="text-xs font-bold">kWh/m³</span>
                </>
              ) : (
                "—"
              )}
            </div>
          </div>
          <div className="mt-2 text-[10.5px] font-mono font-semibold text-slate-500 dark:text-slate-400">
            {relativeSavingPct !== null
              ? `${relativeSavingPct >= 0 ? (isEn ? "Saving" : "Hemat") : isEn ? "Above EnB" : "Di atas EnB"} ${Math.abs(relativeSavingPct).toLocaleString("id-ID", { maximumFractionDigits: 1 })}% vs EnB`
              : monthSec !== null
                ? `${isEn ? "MTD" : "Bulan ini"}: ${formatIdNum(monthSec, 3)} kWh/m³`
                : isEn
                  ? "Waiting for daily kWh & m³"
                  : "Menunggu data kWh & m³ hari ini"}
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
            {hasTodayProd ? "Deep Well 3 (DW-3) • LIVE 1s" : "Belum ada data"}
          </div>
        </div>

        {/* KPI 5: Konsumsi Listrik Hari Ini — LIVE PM293 (EW22) */}
        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-sm flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 truncate">
              {isEn ? "Electricity Usage Today" : "Konsumsi Listrik Hari Ini"}
            </span>
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                pm293Online || hasTodayEnergy ? "bg-emerald-500 animate-pulse" : "bg-rose-500"
              }`}
            />
          </div>
          <div className="mt-2 flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-lg bg-amber-500/12 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
              <svg className="w-4.5 h-4.5" fill="currentColor" viewBox="0 0 24 24">
                <path d="M13 2L3 14h7l-1 8 10-12h-7l1-8z" />
              </svg>
            </span>
            <div className="text-xl font-extrabold font-mono text-slate-900 dark:text-white leading-tight">
              {dw3EnergyKwh !== null ? (
                <>
                  {formatIdNum(dw3EnergyKwh, 2)} <span className="text-xs font-bold">kWh</span>
                </>
              ) : (
                <span className="text-slate-400">—</span>
              )}
            </div>
          </div>
          <div className="mt-2 text-[10.5px] font-mono font-semibold text-slate-500 dark:text-slate-400">
            {pm293Online && pm293Live?.activePowerKw !== null
              ? `PM293 (EW22) • ${formatIdNum(pm293Live.activePowerKw, 2)} kW`
              : hasTodayEnergy
                ? "PM293 (EW22) • DB Live"
                : isEn
                  ? "No PM293 data yet"
                  : "Belum ada data PM293"}
          </div>
        </div>
      </section>

      {/* ═══════════ ROW 2: DAILY 30D TREND + MONTHLY SEC COMPARISON CHARTS (LIVE PM293 + DW-3) ═══════════ */}
      <section className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-stretch">
        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-slate-100 truncate">
              {isEn ? "Daily EnPI (SEC) Trend – Last 30 Days" : "Tren EnPI (SEC) Harian – 30 Hari Terakhir"}
            </h2>
            <div className="flex items-center gap-1.5 shrink-0">
              <WaterLiveBadge online={hasDaily30dSec || pm293Online} compact />
              {hasDaily30dSec && <ZoomExpandButton onClick={() => setZoomChart("daily30")} />}
            </div>
          </div>
          <div className="p-3.5 flex-1">
            <div className="h-[265px] w-full">
              {daily30ChartData ? (
                <Line data={daily30ChartData} options={daily30ChartOptions} />
              ) : (
                <WaterNoApiEmptyState
                  title={isEn ? "No Daily SEC Data Yet" : "Belum Ada Data SEC Harian"}
                  description={
                    isEn
                      ? "Daily SEC (kWh/m³) appears automatically once both PM293 kWh and DW-3 m³ are recorded."
                      : "Grafik SEC harian (kWh/m³) akan terisi otomatis saat data energi PM293 dan produksi air DW-3 tersedia."
                  }
                />
              )}
            </div>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-slate-100 truncate">
              {isEn ? "Monthly SEC Comparison (kWh/m³)" : "Perbandingan SEC Bulanan (kWh/m³)"}
            </h2>
            <div className="flex items-center gap-1.5 shrink-0">
              <WaterLiveBadge online={hasMonthly12mSec || pm293Online} compact />
              {hasMonthly12mSec && <ZoomExpandButton onClick={() => setZoomChart("monthly12")} />}
            </div>
          </div>
          <div className="p-3.5 flex-1">
            <div className="h-[265px] w-full">
              {monthly12ChartData ? (
                <Bar data={monthly12ChartData} options={monthly12ChartOptions} />
              ) : (
                <WaterNoApiEmptyState
                  title={isEn ? "No Monthly SEC Data Yet" : "Belum Ada Data SEC Bulanan"}
                  description={
                    isEn
                      ? "Monthly SEC comparison populates automatically from PM293 kWh and DW-3 m³ totals."
                      : "Perbandingan SEC bulanan terisi otomatis dari total kWh PM293 dibagi produksi air DW-3."
                  }
                />
              )}
            </div>
          </div>
        </div>
      </section>

      {/* ═══════════ ROW 3: BOTTOM 4 CARDS ═══════════ */}
      <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-12 gap-4 items-stretch">
        {/* Card 1 (3 cols): Kinerja Deep Well – SEC */}
        <div className="xl:col-span-3 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-slate-100 truncate">
              {isEn ? "Deep Well SEC Performance" : "Kinerja Deep Well – SEC"}
            </h3>
            <WaterLiveBadge online={rawApiOnline && pm293Online} compact />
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

            <div className="flex-1 rounded-xl border border-emerald-200/80 dark:border-emerald-900/50 bg-emerald-50/40 dark:bg-emerald-950/15 px-4 py-5 flex flex-col items-center justify-center text-center">
              <div className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                SEC (EnPI) — DW-3
              </div>
              <div className={`mt-1.5 text-3xl sm:text-4xl font-extrabold font-mono leading-none ${secToneClass}`}>
                {actualSec !== null ? formatIdNum(actualSec, 3) : "—"}
              </div>
              <div className="mt-1.5 text-xs font-mono font-bold text-slate-500 dark:text-slate-400">
                kWh / m³
              </div>
              {relativeSavingPct !== null && (
                <div
                  className={`mt-2 px-2.5 py-0.5 rounded-full text-[10.5px] font-extrabold ${
                    relativeSavingPct >= 0
                      ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                      : "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                  }`}
                >
                  {relativeSavingPct >= 0
                    ? `${isEn ? "Saving" : "Hemat"} +${formatIdNum(relativeSavingPct, 1)}% vs EnB`
                    : `${formatIdNum(relativeSavingPct, 1)}% vs EnB`}
                </div>
              )}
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

              <div className="rounded-xl border border-amber-300/70 dark:border-amber-800/60 bg-amber-50/60 dark:bg-amber-950/25 px-3 py-2.5">
                <div className="text-[10.5px] font-bold text-amber-700 dark:text-amber-400">
                  {isEn ? "Energy Usage" : "Konsumsi Energi"}
                </div>
                <div className="mt-1 font-mono text-base sm:text-lg font-extrabold text-slate-900 dark:text-white leading-tight">
                  {dw3EnergyKwh !== null ? (
                    <>
                      {formatIdNum(dw3EnergyKwh, 2)}{" "}
                      <span className="text-xs font-bold text-slate-500 dark:text-slate-400">kWh</span>
                    </>
                  ) : (
                    <span className="text-slate-400">—</span>
                  )}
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
            <WaterLiveBadge online={rawApiOnline || pm293Online} compact />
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

      {/* Full-Screen Zoom Modal for Daily / Monthly SEC Charts */}
      <WaterZoomModal
        open={zoomChart !== null}
        onClose={() => setZoomChart(null)}
        badge="live"
        title={
          zoomChart === "daily30"
            ? isEn
              ? "Daily EnPI (SEC) Trend – Last 30 Days"
              : "Tren EnPI (SEC) Harian – 30 Hari Terakhir"
            : isEn
              ? "Monthly SEC Comparison (kWh/m³)"
              : "Perbandingan SEC Bulanan (kWh/m³)"
        }
        subtitle="SEC = Energi PM293 (kWh) ÷ Produksi Air DW-3 (m³)"
      >
        {zoomChart === "daily30" && daily30ChartData && (
          <div className="h-[62vh] min-h-[360px] w-full">
            <Line data={daily30ChartData} options={daily30ChartOptions} />
          </div>
        )}
        {zoomChart === "monthly12" && monthly12ChartData && (
          <div className="h-[62vh] min-h-[360px] w-full">
            <Bar data={monthly12ChartData} options={monthly12ChartOptions} />
          </div>
        )}
      </WaterZoomModal>
    </div>
  );
}
