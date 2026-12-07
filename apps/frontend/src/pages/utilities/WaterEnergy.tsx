import { useCallback, useEffect, useMemo, useState } from "react";
import { useConfigStore } from "../../store/config.store";
import { useSystemStore } from "../../store/system.store";
import { useTranslation } from "../../i18n/useTranslation";
import { StaticApiBadge, WaterSubNav } from "../../components/water/WaterShared";
import Warehouse7ChartZoomModal from "../../components/warehouse/Warehouse7ChartZoomModal";
import Warehouse7VoltageTrendChart, {
  type Wh7VoltagePoint
} from "../../components/warehouse/Warehouse7VoltageTrendChart";
import Warehouse7RealtimeKwChart, {
  type Wh7RealtimeKwPoint
} from "../../components/warehouse/Warehouse7RealtimeKwChart";
import Warehouse7EnergyBarChart, {
  type Wh7HourlyEnergyBarPoint
} from "../../components/warehouse/Warehouse7EnergyBarChart";

// =============================================================================
// Water Energy & Power Quality Page — Exact Layout Match with WH-7 Energy
// Currently populated with deterministic static preview values (StaticApiBadge)
// until the dedicated Water Power Meter API / endpoint is connected.
// =============================================================================

type RealtimeWindowKey = "1h" | "6h" | "24h";
type ExpandedChartKey = "voltage" | "realtime_kw" | "energy_bar" | null;

// Static preview snapshot structured identically to WH-7 PM226 snapshot
const WATER_PM_PREVIEW = {
  voltAb: 387.1,
  voltBc: 390.0,
  voltCa: 381.8,
  voltLl: 386.3,
  voltAn: 223.5,
  voltBn: 225.2,
  voltCn: 220.4,
  voltLn: 223.0,
  currentA: 29.4,
  currentB: 30.2,
  currentC: 28.9,
  activePowerKw: 18.6,
  reactivePowerKvar: 10.9,
  apparentPowerKva: 21.6,
  powerFactor: 0.86,
  frequency: 50.03,
  thdVoltA: 2.1,
  thdVoltB: 2.3,
  thdVoltC: 2.0,
  thdCurrentA: 4.1,
  thdCurrentB: 4.3,
  thdCurrentC: 3.9,
  voltageUnbalance: 0.24,
  currentUnbalance: 2.18,
  todayKwh: 392.4,
  monthKwh: 11842.6
};

function formatNum(val: number | null, digits = 1): string {
  if (val === null || !Number.isFinite(val)) return "—";
  return val.toLocaleString("id-ID", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  });
}

function getWibNowParts() {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value || "00";
  const yr = Number(get("year"));
  const mo = Number(get("month"));
  const dy = get("day");
  const hr = Number(get("hour")) % 24;
  const mi = Number(get("minute"));
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    dateStr: `${yr}-${pad(mo)}-${dy}`,
    hour: hr,
    minute: mi
  };
}

function formatWibTimeLabel(tsMs: number): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).formatToParts(new Date(tsMs));
  const get = (type: string) => parts.find((p) => p.type === type)?.value || "00";
  const hr = String(Number(get("hour")) % 24).padStart(2, "0");
  return `${hr}:${get("minute")}`;
}

function formatWibFullLabel(tsMs: number): string {
  const d = new Date(tsMs);
  const datePart = d.toLocaleDateString("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "short",
    year: "numeric"
  });
  return `${datePart} • ${formatWibTimeLabel(tsMs)}:00 WIB`;
}

export default function WaterEnergy() {
  const { language } = useTranslation();
  const isEn = language === "en";
  const theme = useSystemStore((s) => s.theme);
  const { wbpRate, lwbpRate, fetchRates } = useConfigStore();
  const isDark = theme === "dark";

  // UI Toggles & Zoom Modal (identical to WH-7 Energy)
  const [tableVoltMode, setTableVoltMode] = useState<"ll" | "ln">("ll");
  const [chartVoltMode, setChartVoltMode] = useState<"ll" | "ln">("ll");
  const [rtWindow, setRtWindow] = useState<RealtimeWindowKey>("1h");
  const [energyBarMode, setEnergyBarMode] = useState<"hourly" | "cumulative">("hourly");
  const [expandedChart, setExpandedChart] = useState<ExpandedChartKey>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  // Live WIB Clock
  const [wibClock, setWibClock] = useState<string>(() =>
    new Date().toLocaleString(isEn ? "en-US" : "id-ID", {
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

  useEffect(() => {
    fetchRates().catch(() => {});
  }, [fetchRates]);

  useEffect(() => {
    const updateClock = () => {
      setWibClock(
        new Date().toLocaleString(isEn ? "en-US" : "id-ID", {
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
    };
    updateClock();
    const timer = setInterval(updateClock, 1000);
    return () => clearInterval(timer);
  }, [isEn]);

  const handleManualRefresh = useCallback(() => {
    setIsRefreshing(true);
    setTimeout(() => setIsRefreshing(false), 350);
  }, []);

  const effLwbp = typeof lwbpRate === "number" && lwbpRate > 0 ? lwbpRate : 1035.78;
  const effWbp = typeof wbpRate === "number" && wbpRate > 0 ? wbpRate : 1553.67;

  const todayCostRp = useMemo(
    () => Math.round(WATER_PM_PREVIEW.todayKwh * (effLwbp * 0.79 + effWbp * 0.21)),
    [effLwbp, effWbp]
  );
  const monthCostRp = useMemo(
    () => Math.round(WATER_PM_PREVIEW.monthKwh * (effLwbp * 0.79 + effWbp * 0.21)),
    [effLwbp, effWbp]
  );

  const currentAvg = Number(
    ((WATER_PM_PREVIEW.currentA + WATER_PM_PREVIEW.currentB + WATER_PM_PREVIEW.currentC) / 3).toFixed(1)
  );
  const thdiAvg = Number(
    ((WATER_PM_PREVIEW.thdCurrentA + WATER_PM_PREVIEW.thdCurrentB + WATER_PM_PREVIEW.thdCurrentC) / 3).toFixed(2)
  );
  const thdvAvg = Number(
    ((WATER_PM_PREVIEW.thdVoltA + WATER_PM_PREVIEW.thdVoltB + WATER_PM_PREVIEW.thdVoltC) / 3).toFixed(2)
  );

  // Power Quality Standards Table (Exact WH-7 structure: THDi, THDv, TDD, Voltage Unbalance, Current Unbalance)
  const pqStandardsRows = useMemo(() => {
    const apiUnavailable = isEn ? "API Unavailable" : "API Belum Tersedia";
    const fmtBreakdown = (a: number, b: number, c: number) =>
      `R ${formatNum(a, 1)}% • S ${formatNum(b, 1)}% • T ${formatNum(c, 1)}%`;

    return [
      {
        key: "thdi",
        label: isEn ? "THDi (Current)" : "THDi (Arus)",
        subLabel: fmtBreakdown(
          WATER_PM_PREVIEW.thdCurrentA,
          WATER_PM_PREVIEW.thdCurrentB,
          WATER_PM_PREVIEW.thdCurrentC
        ),
        value: thdiAvg,
        standardText: "≤ 5 % (IEEE 519)",
        limit: 5,
        available: true
      },
      {
        key: "thdv",
        label: isEn ? "THDv (Voltage)" : "THDv (Tegangan)",
        subLabel: fmtBreakdown(
          WATER_PM_PREVIEW.thdVoltA,
          WATER_PM_PREVIEW.thdVoltB,
          WATER_PM_PREVIEW.thdVoltC
        ),
        value: thdvAvg,
        standardText: "≤ 5 % (IEEE 519)",
        limit: 5,
        available: true
      },
      {
        key: "tdd",
        label: "TDD",
        subLabel: apiUnavailable,
        value: null as number | null,
        standardText: "≤ 8 % (IEEE 519)",
        limit: 8,
        available: false
      },
      {
        key: "v_unbalance",
        label: isEn ? "Voltage Unbalance" : "Unbalance Tegangan",
        subLabel: null as string | null,
        value: WATER_PM_PREVIEW.voltageUnbalance,
        standardText: "≤ 2 % (PUIL/IEC)",
        limit: 2,
        available: true
      },
      {
        key: "i_unbalance",
        label: isEn ? "Current Unbalance" : "Unbalance Arus",
        subLabel: null as string | null,
        value: WATER_PM_PREVIEW.currentUnbalance,
        standardText: "≤ 10 % (IEC)",
        limit: 10,
        available: true
      }
    ];
  }, [thdiAvg, thdvAvg, isEn]);

  const pqComplianceSummary = useMemo(() => {
    const liveRows = pqStandardsRows.filter((r) => r.available && r.value !== null);
    const passCount = liveRows.filter((r) => (r.value as number) <= r.limit).length;
    return { passCount, totalLive: liveRows.length };
  }, [pqStandardsRows]);

  // Chart 1: Fixed 24h Voltage Trend (00:00 – 23:59 in 15-min slots up to current WIB slot)
  const voltagePoints24h = useMemo<Wh7VoltagePoint[]>(() => {
    const wib = getWibNowParts();
    const currentSlotIdx = wib.hour * 4 + Math.floor(wib.minute / 15);
    const isLl = chartVoltMode === "ll";
    const base1 = isLl ? WATER_PM_PREVIEW.voltAb : WATER_PM_PREVIEW.voltAn;
    const base2 = isLl ? WATER_PM_PREVIEW.voltBc : WATER_PM_PREVIEW.voltBn;
    const base3 = isLl ? WATER_PM_PREVIEW.voltCa : WATER_PM_PREVIEW.voltCn;
    const amp = isLl ? 2.8 : 1.6;

    const slots: Wh7VoltagePoint[] = [];
    for (let idx = 0; idx <= 96; idx++) {
      const isEnd = idx === 96;
      const hr = isEnd ? 23 : Math.floor(idx / 4);
      const mi = isEnd ? 59 : (idx % 4) * 15;
      const lbl = `${String(hr).padStart(2, "0")}:${String(mi).padStart(2, "0")}`;
      const hasData = idx <= currentSlotIdx;
      const wave = Math.sin(idx * 0.24) * amp + Math.cos(idx * 0.55) * (amp * 0.4);
      slots.push({
        label: lbl,
        fullLabel: `${wib.dateStr} • ${lbl} WIB`,
        v1: hasData ? Number((base1 + wave).toFixed(2)) : null,
        v2: hasData ? Number((base2 + wave * 0.92).toFixed(2)) : null,
        v3: hasData ? Number((base3 + wave * 1.05).toFixed(2)) : null
      });
    }
    return slots;
  }, [chartVoltMode]);

  // Chart 2: Windowed Realtime kW Points (1H / 6H / 24H)
  const realtimeKwPoints = useMemo<Wh7RealtimeKwPoint[]>(() => {
    const nowMs = Date.now();
    const stepMin = rtWindow === "1h" ? 2 : rtWindow === "6h" ? 10 : 30;
    const totalPoints = rtWindow === "1h" ? 30 : rtWindow === "6h" ? 36 : 48;
    const points: Wh7RealtimeKwPoint[] = [];

    for (let i = totalPoints - 1; i >= 0; i--) {
      const ts = nowMs - i * stepMin * 60 * 1000;
      const wave = Math.sin(i * 0.35) * 0.7 + Math.cos(i * 0.17) * 0.45;
      const kw = i === 0 ? WATER_PM_PREVIEW.activePowerKw : Number((WATER_PM_PREVIEW.activePowerKw + wave).toFixed(2));
      points.push({
        ts,
        label: formatWibTimeLabel(ts),
        fullLabel: formatWibFullLabel(ts),
        kw
      });
    }
    return points;
  }, [rtWindow]);

  // Chart 3: Fixed 24h Energy Bar Chart (00:00 – 23:00, Hourly & Cumulative kWh)
  const energyBarPoints24h = useMemo<Wh7HourlyEnergyBarPoint[]>(() => {
    const wib = getWibNowParts();
    let runningCum = 0;
    const result: Wh7HourlyEnergyBarPoint[] = [];

    for (let hr = 0; hr < 24; hr++) {
      const lbl = `${String(hr).padStart(2, "0")}:00`;
      const isFuture = hr > wib.hour;
      const isWbp = hr >= 17 && hr <= 21;
      const hourlyBase = 17.6 + Math.sin(hr * 0.45) * 1.4 + (hr >= 7 && hr <= 16 ? 1.2 : 0);
      const kwhRaw = !isFuture ? Number(hourlyBase.toFixed(1)) : null;
      if (kwhRaw !== null) runningCum += kwhRaw;

      const avgKw = !isFuture ? Number((hourlyBase * 0.98).toFixed(1)) : null;
      const costRp = kwhRaw !== null ? kwhRaw * (isWbp ? effWbp : effLwbp) : null;

      result.push({
        hour: hr,
        label: lbl,
        fullLabel: `${wib.dateStr} • ${lbl} – ${String(hr).padStart(2, "0")}:59 WIB`,
        hourlyKwh: kwhRaw,
        cumulativeKwh: !isFuture ? Number(runningCum.toFixed(1)) : null,
        avgKw,
        costRp,
        isWbp,
        isCurrentHour: hr === wib.hour
      });
    }
    return result;
  }, [effLwbp, effWbp]);

  const pfColorCls =
    WATER_PM_PREVIEW.powerFactor >= 0.95
      ? "text-emerald-600 dark:text-emerald-400"
      : WATER_PM_PREVIEW.powerFactor >= 0.85
        ? "text-amber-600 dark:text-amber-400"
        : "text-rose-600 dark:text-rose-400";

  const renderExpandButton = (chartKey: Exclude<ExpandedChartKey, null>) => (
    <button
      type="button"
      onClick={() => setExpandedChart(chartKey)}
      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10.5px] font-bold bg-[#f4f9ff] hover:bg-[#e8f3ff] dark:bg-slate-800 dark:hover:bg-slate-700 text-[#1f6fb5] dark:text-sky-300 border border-[#acd3ff]/80 dark:border-slate-700 transition cursor-pointer shrink-0"
      title={isEn ? "Expand chart" : "Perbesar grafik"}
    >
      <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.3">
        <path strokeLinecap="round" strokeLinejoin="round" d="M4 8V4h4M20 8V4h-4M4 16v4h4M20 16v4h-4" />
      </svg>
      <span>{isEn ? "Expand" : "Perbesar"}</span>
    </button>
  );

  const renderVoltModeToggle = (mode: "ll" | "ln", onChange: (next: "ll" | "ln") => void) => (
    <div className="inline-flex items-center rounded-lg bg-[#f4f9ff] dark:bg-slate-900 border border-[#acd3ff]/80 dark:border-slate-700 p-0.5 shrink-0">
      <button
        type="button"
        onClick={() => onChange("ll")}
        className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold transition cursor-pointer ${
          mode === "ll"
            ? "bg-[#1f6fb5] text-white shadow-sm"
            : "text-[#47729f] dark:text-slate-400 hover:text-[#002b5c] dark:hover:text-slate-200"
        }`}
      >
        380V (L-L)
      </button>
      <button
        type="button"
        onClick={() => onChange("ln")}
        className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold transition cursor-pointer ${
          mode === "ln"
            ? "bg-[#1f6fb5] text-white shadow-sm"
            : "text-[#47729f] dark:text-slate-400 hover:text-[#002b5c] dark:hover:text-slate-200"
        }`}
      >
        220V (L-N)
      </button>
    </div>
  );

  const renderRtWindowToggle = () => (
    <div className="inline-flex items-center rounded-lg bg-[#f4f9ff] dark:bg-slate-900 border border-[#acd3ff]/80 dark:border-slate-700 p-0.5 shrink-0">
      {(["1h", "6h", "24h"] as RealtimeWindowKey[]).map((key) => {
        const label =
          key === "1h" ? (isEn ? "1H" : "1J") : key === "6h" ? (isEn ? "6H" : "6J") : isEn ? "24H" : "24J";
        return (
          <button
            key={key}
            type="button"
            onClick={() => setRtWindow(key)}
            className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold transition cursor-pointer ${
              rtWindow === key
                ? "bg-emerald-600 text-white shadow-sm"
                : "text-[#47729f] dark:text-slate-400 hover:text-[#002b5c] dark:hover:text-slate-200"
            }`}
          >
            {label}
          </button>
        );
      })}
    </div>
  );

  const renderEnergyBarToggle = () => (
    <div className="inline-flex items-center rounded-lg bg-[#f4f9ff] dark:bg-slate-900 border border-[#acd3ff]/80 dark:border-slate-700 p-0.5 shrink-0">
      <button
        type="button"
        onClick={() => setEnergyBarMode("hourly")}
        className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold transition cursor-pointer ${
          energyBarMode === "hourly"
            ? "bg-[#1f6fb5] text-white shadow-sm"
            : "text-[#47729f] dark:text-slate-400 hover:text-[#002b5c] dark:hover:text-slate-200"
        }`}
      >
        {isEn ? "Hourly" : "Per Jam"}
      </button>
      <button
        type="button"
        onClick={() => setEnergyBarMode("cumulative")}
        className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold transition cursor-pointer ${
          energyBarMode === "cumulative"
            ? "bg-[#1f6fb5] text-white shadow-sm"
            : "text-[#47729f] dark:text-slate-400 hover:text-[#002b5c] dark:hover:text-slate-200"
        }`}
      >
        {isEn ? "Cumulative" : "Kumulatif"}
      </button>
    </div>
  );

  const pqTableRows = useMemo(() => {
    const isLl = tableVoltMode === "ll";
    const vR = isLl ? WATER_PM_PREVIEW.voltAb : WATER_PM_PREVIEW.voltAn;
    const vS = isLl ? WATER_PM_PREVIEW.voltBc : WATER_PM_PREVIEW.voltBn;
    const vT = isLl ? WATER_PM_PREVIEW.voltCa : WATER_PM_PREVIEW.voltCn;
    const vAvg = isLl ? WATER_PM_PREVIEW.voltLl : WATER_PM_PREVIEW.voltLn;

    return [
      {
        key: "voltage",
        label: isLl ? "Voltage L-L (V)" : "Voltage L-N (V)",
        r: formatNum(vR, 1),
        s: formatNum(vS, 1),
        t: formatNum(vT, 1),
        avg: formatNum(vAvg, 1),
        highlight: null as "emerald" | "pf" | null
      },
      {
        key: "current",
        label: "Current (A)",
        r: formatNum(WATER_PM_PREVIEW.currentA, 1),
        s: formatNum(WATER_PM_PREVIEW.currentB, 1),
        t: formatNum(WATER_PM_PREVIEW.currentC, 1),
        avg: formatNum(currentAvg, 1),
        highlight: null
      },
      {
        key: "active_power",
        label: "Active Power (kW)",
        r: "—",
        s: "—",
        t: "—",
        avg: formatNum(WATER_PM_PREVIEW.activePowerKw, 1),
        highlight: "emerald" as const
      },
      {
        key: "reactive_power",
        label: "Reactive Power (kVAR)",
        r: "—",
        s: "—",
        t: "—",
        avg: formatNum(WATER_PM_PREVIEW.reactivePowerKvar, 1),
        highlight: null
      },
      {
        key: "apparent_power",
        label: "Apparent Power (kVA)",
        r: "—",
        s: "—",
        t: "—",
        avg: formatNum(WATER_PM_PREVIEW.apparentPowerKva, 1),
        highlight: null
      },
      {
        key: "power_factor",
        label: "Power Factor (PF)",
        r: "—",
        s: "—",
        t: "—",
        avg: formatNum(WATER_PM_PREVIEW.powerFactor, 2),
        highlight: "pf" as const
      },
      {
        key: "frequency",
        label: "Frequency (Hz)",
        r: formatNum(WATER_PM_PREVIEW.frequency, 2),
        s: formatNum(WATER_PM_PREVIEW.frequency, 2),
        t: formatNum(WATER_PM_PREVIEW.frequency, 2),
        avg: formatNum(WATER_PM_PREVIEW.frequency, 2),
        highlight: null
      }
    ];
  }, [currentAvg, tableVoltMode]);

  return (
    <div className="space-y-4 pb-6">
      <WaterSubNav active="energy" />

      {/* Row 0: Header Banner (Exact WH-7 Energy Design) */}
      <div className="rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 px-4 py-3 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm sm:text-base font-extrabold text-[#002b5c] dark:text-slate-100 tracking-tight">
              {isEn
                ? "Power Quality & Energy Monitoring — Water System (Deep Well)"
                : "Monitoring Kualitas Daya & Energi — Sistem Air (Deep Well)"}
            </h2>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-[#e8f3ff] dark:bg-sky-500/15 text-[#1f6fb5] dark:text-sky-300 border border-[#acd3ff] dark:border-sky-500/30 font-mono">
              PM-DW3 • Water Utility
            </span>
          </div>
          <p className="text-[11px] font-medium text-[#47729f] dark:text-slate-400 mt-0.5">
            {isEn
              ? "Real-time power quality parameters, IEEE 519 / IEC standard compliance, and 24-hour load & energy telemetry."
              : "Parameter kualitas daya real-time, kepatuhan standar IEEE 519 / IEC, serta tren beban & konsumsi energi 24 jam."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <StaticApiBadge />

          <span className="px-2.5 py-1 rounded-lg text-[11px] font-mono font-bold text-[#002b5c] dark:text-slate-200 bg-[#f4f9ff] dark:bg-slate-900 border border-[#acd3ff]/70 dark:border-slate-800">
            {wibClock} WIB
          </span>

          <button
            type="button"
            onClick={handleManualRefresh}
            disabled={isRefreshing}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-[#1f6fb5] hover:bg-[#175a96] text-white transition cursor-pointer disabled:opacity-60"
          >
            <svg
              className={`w-3.5 h-3.5 ${isRefreshing ? "animate-spin" : ""}`}
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth="2.4"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
              />
            </svg>
            <span>{isEn ? "Refresh" : "Muat Ulang"}</span>
          </button>
        </div>
      </div>

      {/* Row 1: Exact 6 KPI Cards matching WH-7 Energy */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
        {/* 1. Active Power */}
        <div className="rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 p-3.5 shadow-sm flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-amber-500/10 border border-amber-500/25 flex items-center justify-center shrink-0">
            <svg className="w-5 h-5 text-amber-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
            </svg>
          </div>
          <div className="min-w-0">
            <div className="text-[10.5px] font-bold uppercase tracking-wide text-[#47729f] dark:text-slate-400 truncate">
              {isEn ? "Active Power" : "Daya Aktif"}
            </div>
            <div className="text-lg sm:text-xl font-extrabold font-mono text-[#002b5c] dark:text-white truncate">
              {formatNum(WATER_PM_PREVIEW.activePowerKw, 1)}{" "}
              <span className="text-xs font-bold text-[#47729f] dark:text-slate-400">kW</span>
            </div>
          </div>
        </div>

        {/* 2. Today's Energy */}
        <div className="rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 p-3.5 shadow-sm flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-sky-500/10 border border-sky-500/25 flex items-center justify-center shrink-0">
            <svg className="w-5 h-5 text-sky-600 dark:text-sky-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 7v10c0 2.21 3.582 4 8 4s8-1.79 8-4V7M4 7c0 2.21 3.582 4 8 4s8-1.79 8-4M4 7c0-2.21 3.582-4 8-4s8 1.79 8 4" />
            </svg>
          </div>
          <div className="min-w-0">
            <div className="text-[10.5px] font-bold uppercase tracking-wide text-[#47729f] dark:text-slate-400 truncate">
              {isEn ? "Today's Energy" : "Energi Hari Ini"}
            </div>
            <div className="text-lg sm:text-xl font-extrabold font-mono text-[#002b5c] dark:text-white truncate">
              {formatNum(WATER_PM_PREVIEW.todayKwh, 1)}{" "}
              <span className="text-xs font-bold text-[#47729f] dark:text-slate-400">kWh</span>
            </div>
          </div>
        </div>

        {/* 3. Monthly Energy */}
        <div className="rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 p-3.5 shadow-sm flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-indigo-500/10 border border-indigo-500/25 flex items-center justify-center shrink-0">
            <svg className="w-5 h-5 text-indigo-600 dark:text-indigo-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
              <path strokeLinecap="round" strokeLinejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
            </svg>
          </div>
          <div className="min-w-0">
            <div className="text-[10.5px] font-bold uppercase tracking-wide text-[#47729f] dark:text-slate-400 truncate">
              {isEn ? "Monthly Energy" : "Energi Bulan Ini"}
            </div>
            <div className="text-lg sm:text-xl font-extrabold font-mono text-[#002b5c] dark:text-white truncate">
              {formatNum(WATER_PM_PREVIEW.monthKwh, 1)}{" "}
              <span className="text-xs font-bold text-[#47729f] dark:text-slate-400">kWh</span>
            </div>
          </div>
        </div>

        {/* 4. Power Factor (Avg) */}
        <div className="rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 p-3.5 shadow-sm flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-teal-500/10 border border-teal-500/25 flex items-center justify-center shrink-0">
            <svg className="w-5 h-5 text-teal-600 dark:text-teal-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
            </svg>
          </div>
          <div className="min-w-0">
            <div className="text-[10.5px] font-bold uppercase tracking-wide text-[#47729f] dark:text-slate-400 truncate">
              Power Factor (Avg)
            </div>
            <div className={`text-lg sm:text-xl font-extrabold font-mono truncate ${pfColorCls}`}>
              {formatNum(WATER_PM_PREVIEW.powerFactor, 2)}
            </div>
          </div>
        </div>

        {/* 5. Today's Cost */}
        <div className="rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 p-3.5 shadow-sm flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-center shrink-0">
            <svg className="w-5 h-5 text-emerald-600 dark:text-emerald-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
          </div>
          <div className="min-w-0">
            <div className="text-[10.5px] font-bold uppercase tracking-wide text-[#47729f] dark:text-slate-400 truncate">
              {isEn ? "Today's Cost" : "Biaya Energi Hari Ini"}
            </div>
            <div className="text-base sm:text-lg font-extrabold font-mono text-emerald-700 dark:text-emerald-400 truncate">
              Rp {todayCostRp.toLocaleString("id-ID")}
            </div>
          </div>
        </div>

        {/* 6. Monthly Energy Cost */}
        <div className="rounded-2xl bg-white dark:bg-slate-950 border border-emerald-500/35 dark:border-emerald-800/70 p-3.5 shadow-sm flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0">
            <svg className="w-5 h-5 text-emerald-600 dark:text-emerald-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
              <path strokeLinecap="round" strokeLinejoin="round" d="M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2m2 4h10a2 2 0 002-2v-6a2 2 0 00-2-2H9a2 2 0 00-2 2v6a2 2 0 002 2zm7-5a2 2 0 11-4 0 2 2 0 014 0z" />
            </svg>
          </div>
          <div className="min-w-0">
            <div className="text-[10.5px] font-bold uppercase tracking-wide text-[#47729f] dark:text-slate-400 truncate">
              {isEn ? "Monthly Energy Cost" : "Biaya Energi Bulan Ini"}
            </div>
            <div className="text-base sm:text-lg font-extrabold font-mono text-emerald-700 dark:text-emerald-400 truncate">
              Rp {monthCostRp.toLocaleString("id-ID")}
            </div>
          </div>
        </div>
      </div>

      {/* Row 2: Power Quality Parameters – Incoming MDP & Power Quality Summary (vs Standard) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* Card A: Power Quality Parameters */}
        <div className="xl:col-span-7 rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f4f9ff]/70 dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-7 h-7 rounded-lg bg-[#1f6fb5]/10 text-[#1f6fb5] dark:text-sky-400 flex items-center justify-center shrink-0">
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
              </div>
              <div className="min-w-0">
                <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                  {isEn
                    ? "Power Quality Parameters – Incoming MDP (Water / DW-3)"
                    : "Parameter Power Quality – Incoming MDP (Air / DW-3)"}
                </h3>
              </div>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <StaticApiBadge compact />
              {renderVoltModeToggle(tableVoltMode, setTableVoltMode)}
            </div>
          </div>

          <div className="p-3 sm:p-4 flex-1 flex flex-col justify-between">
            <div className="overflow-x-auto scrollbar-thin">
              <table className="w-full min-w-[520px] text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[#acd3ff]/60 dark:border-slate-800 text-[10.5px] uppercase tracking-wider text-[#47729f] dark:text-slate-400">
                    <th className="py-2 pr-3 font-extrabold">Parameter</th>
                    <th className="py-2 px-3 font-extrabold text-right">
                      {tableVoltMode === "ll" ? "R / R-S" : "R / R-N"}
                    </th>
                    <th className="py-2 px-3 font-extrabold text-right">
                      {tableVoltMode === "ll" ? "S / S-T" : "S / S-N"}
                    </th>
                    <th className="py-2 px-3 font-extrabold text-right">
                      {tableVoltMode === "ll" ? "T / T-R" : "T / T-N"}
                    </th>
                    <th className="py-2 pl-3 font-extrabold text-right">Avg / Result</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {pqTableRows.map((row) => {
                    const pfBadgeCls =
                      WATER_PM_PREVIEW.powerFactor >= 0.95
                        ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30"
                        : WATER_PM_PREVIEW.powerFactor >= 0.85
                          ? "bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30"
                          : "bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30";

                    return (
                      <tr
                        key={row.key}
                        className="hover:bg-[#f4f9ff]/60 dark:hover:bg-slate-900/50 transition-colors"
                      >
                        <td className="py-2.5 pr-3 font-bold text-[#002b5c] dark:text-slate-200 whitespace-nowrap">
                          {row.label}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-semibold text-slate-700 dark:text-slate-300">
                          {row.r}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-semibold text-slate-700 dark:text-slate-300">
                          {row.s}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-semibold text-slate-700 dark:text-slate-300">
                          {row.t}
                        </td>
                        <td className="py-2.5 pl-3 text-right font-mono font-extrabold">
                          {row.highlight === "emerald" ? (
                            <span className="inline-block px-2.5 py-0.5 rounded-md bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                              {row.avg}
                            </span>
                          ) : row.highlight === "pf" ? (
                            <span className={`inline-block px-2.5 py-0.5 rounded-md ${pfBadgeCls}`}>
                              {row.avg}
                            </span>
                          ) : (
                            <span className="text-[#002b5c] dark:text-white">{row.avg}</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <p className="mt-2.5 text-[10.5px] font-medium text-[#47729f] dark:text-slate-500">
              {isEn
                ? "* Active, Reactive, Apparent Power & PF are reported as 3-phase totals (per-phase registers unavailable)."
                : "* Daya Aktif, Reaktif, Semu & PF dikirim sebagai total 3-fasa (register per-fasa tidak tersedia)."}
            </p>
          </div>
        </div>

        {/* Card B: Power Quality Summary (vs Standard) */}
        <div className="xl:col-span-5 rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f4f9ff]/70 dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-7 h-7 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
                </svg>
              </div>
              <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                {isEn ? "Power Quality Summary (vs Standard)" : "Ringkasan Kualitas Daya (vs Standar)"}
              </h3>
            </div>

            <span
              className={`px-2.5 py-0.5 rounded-full text-[10.5px] font-extrabold border shrink-0 ${
                pqComplianceSummary.passCount === pqComplianceSummary.totalLive
                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                  : "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30"
              }`}
            >
              {pqComplianceSummary.passCount}/{pqComplianceSummary.totalLive}{" "}
              {isEn ? "Compliant" : "Sesuai"}
            </span>
          </div>

          <div className="p-3 sm:p-4 flex-1 flex flex-col justify-between">
            <div className="overflow-x-auto scrollbar-thin">
              <table className="w-full min-w-[430px] text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[#acd3ff]/60 dark:border-slate-800 text-[10.5px] uppercase tracking-wider text-[#47729f] dark:text-slate-400">
                    <th className="py-2 pr-2 font-extrabold">Parameter</th>
                    <th className="py-2 px-2 font-extrabold text-right">
                      {isEn ? "Value (Avg)" : "Nilai (Avg)"}
                    </th>
                    <th className="py-2 px-2 font-extrabold">
                      {isEn ? "Standard" : "Standar / Acuan"}
                    </th>
                    <th className="py-2 pl-2 font-extrabold text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {pqStandardsRows.map((row) => {
                    const hasValue = row.available && row.value !== null && Number.isFinite(row.value);
                    const isPass = hasValue && (row.value as number) <= row.limit;

                    return (
                      <tr
                        key={row.key}
                        className="hover:bg-[#f4f9ff]/60 dark:hover:bg-slate-900/50 transition-colors"
                      >
                        <td className="py-3 pr-2">
                          <div className="font-bold text-[#002b5c] dark:text-slate-200 whitespace-nowrap">
                            {row.label}
                          </div>
                          {row.subLabel && (
                            <div className="text-[10px] font-mono text-[#47729f] dark:text-slate-500 mt-0.5 whitespace-nowrap">
                              {row.subLabel}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-2 text-right font-mono font-extrabold whitespace-nowrap">
                          {hasValue ? (
                            <span
                              className={
                                isPass
                                  ? "text-emerald-600 dark:text-emerald-400"
                                  : "text-amber-600 dark:text-amber-400"
                              }
                            >
                              {formatNum(row.value, 2)} %
                            </span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-3 px-2 font-semibold text-[#47729f] dark:text-slate-400 whitespace-nowrap">
                          {row.standardText}
                        </td>
                        <td className="py-3 pl-2 text-right whitespace-nowrap">
                          {!row.available ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                              {isEn ? "API Unavailable" : "API Belum Tersedia"}
                            </span>
                          ) : isPass ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10.5px] font-extrabold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                              <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.8">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                              </svg>
                              {isEn ? "Pass" : "Sesuai"}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10.5px] font-extrabold bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30">
                              <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.6">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v2m0 4h.01M10.29 3.86l-7.5 13A1 1 0 003.65 18h16.7a1 1 0 00.86-1.5l-7.5-13a1 1 0 00-1.72 0z" />
                              </svg>
                              {isEn ? "Exceeds" : "Melebihi"}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <p className="mt-2.5 text-[10.5px] font-medium text-[#47729f] dark:text-slate-500">
              {isEn
                ? "* Evaluated in real time against IEEE 519 & PUIL/IEC power quality limits."
                : "* Dievaluasi real-time berdasarkan batas standar kualitas daya IEEE 519 & PUIL/IEC."}
            </p>
          </div>
        </div>
      </div>

      {/* Row 3: Exact 3 Chart Cards (Voltage 24h | Realtime kW | Power & Energy 24h Bar) */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Chart 1: Voltage Trend (24 Hours) */}
        <div className="rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f4f9ff]/70 dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <svg className="w-4 h-4 text-[#1f6fb5] dark:text-sky-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M7 12l3-3 3 3 4-4M8 21l4-4 4 4M3 4h18M4 4h16v12a1 1 0 01-1 1H5a1 1 0 01-1-1V4z" />
              </svg>
              <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                {isEn ? "Voltage Trend (24 Hours)" : "Tren Tegangan (24 Jam)"}
              </h3>
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              {renderVoltModeToggle(chartVoltMode, setChartVoltMode)}
              {renderExpandButton("voltage")}
            </div>
          </div>

          <div className="p-3.5 flex-1">
            <Warehouse7VoltageTrendChart
              points={voltagePoints24h}
              mode={chartVoltMode}
              isDark={isDark}
              loading={false}
              language={language}
            />
          </div>
        </div>

        {/* Chart 2: Realtime kW Chart */}
        <div className="rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f4f9ff]/70 dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0" />
              <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                {isEn ? "Realtime kW Chart" : "Grafik kW Realtime"}
              </h3>
              <span className="px-2 py-0.5 rounded-md text-[10.5px] font-mono font-extrabold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 shrink-0">
                {formatNum(WATER_PM_PREVIEW.activePowerKw, 1)} kW
              </span>
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              {renderRtWindowToggle()}
              {renderExpandButton("realtime_kw")}
            </div>
          </div>

          <div className="p-3.5 flex-1">
            <Warehouse7RealtimeKwChart
              points={realtimeKwPoints}
              windowKey={rtWindow}
              isDark={isDark}
              loading={false}
              language={language}
            />
          </div>
        </div>

        {/* Chart 3: Power & Energy Trend (24 Hours) */}
        <div className="rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f4f9ff]/70 dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <svg className="w-4 h-4 text-[#1f6fb5] dark:text-sky-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
              </svg>
              <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                {isEn ? "Power & Energy Trend (24 Hours)" : "Tren Daya & Energi (24 Jam)"}
              </h3>
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              {renderEnergyBarToggle()}
              {renderExpandButton("energy_bar")}
            </div>
          </div>

          <div className="p-3.5 flex-1">
            <Warehouse7EnergyBarChart
              points={energyBarPoints24h}
              barMode={energyBarMode}
              isDark={isDark}
              loading={false}
              language={language}
            />
          </div>
        </div>
      </div>

      {/* Full-Screen Chart Zoom Modals (Exact WH-7 Experience) */}
      <Warehouse7ChartZoomModal
        open={expandedChart === "voltage"}
        onClose={() => setExpandedChart(null)}
        title={isEn ? "Voltage Trend (24 Hours)" : "Tren Tegangan (24 Jam)"}
        badge={`PM-DW3 • ${chartVoltMode === "ll" ? "380V (L-L)" : "220V (L-N)"}`}
        rangeLabel={isEn ? "Range: Today (00:00 – 23:59 WIB)" : "Rentang: Hari Ini (00:00 – 23:59 WIB)"}
        metaText={isEn ? "15-minute resolution preview" : "Resolusi 15 menit (preview)"}
        headerExtra={renderVoltModeToggle(chartVoltMode, setChartVoltMode)}
        language={language}
      >
        <Warehouse7VoltageTrendChart
          points={voltagePoints24h}
          mode={chartVoltMode}
          isDark={isDark}
          loading={false}
          language={language}
          fillHeight
        />
      </Warehouse7ChartZoomModal>

      <Warehouse7ChartZoomModal
        open={expandedChart === "realtime_kw"}
        onClose={() => setExpandedChart(null)}
        title={isEn ? "Realtime Active Power (kW)" : "Grafik kW Realtime"}
        badge={`PM-DW3 • ${formatNum(WATER_PM_PREVIEW.activePowerKw, 1)} kW`}
        rangeLabel={
          rtWindow === "1h"
            ? isEn
              ? "Window: Last 1 Hour (Rolling)"
              : "Rentang: 1 Jam Terakhir (Rolling)"
            : rtWindow === "6h"
              ? isEn
                ? "Window: Last 6 Hours (Rolling)"
                : "Rentang: 6 Jam Terakhir (Rolling)"
              : isEn
                ? "Window: Last 24 Hours (Rolling)"
                : "Rentang: 24 Jam Terakhir (Rolling)"
        }
        metaText={isEn ? "Static preview until Water Power Meter API is wired" : "Preview statis hingga API Power Meter Air dihubungkan"}
        headerExtra={renderRtWindowToggle()}
        language={language}
      >
        <Warehouse7RealtimeKwChart
          points={realtimeKwPoints}
          windowKey={rtWindow}
          isDark={isDark}
          loading={false}
          language={language}
          fillHeight
        />
      </Warehouse7ChartZoomModal>

      <Warehouse7ChartZoomModal
        open={expandedChart === "energy_bar"}
        onClose={() => setExpandedChart(null)}
        title={isEn ? "Power & Energy Trend (24 Hours)" : "Tren Daya & Energi (24 Jam)"}
        badge={energyBarMode === "hourly" ? (isEn ? "Hourly kWh" : "Energi per Jam") : isEn ? "Cumulative kWh" : "Energi Kumulatif"}
        rangeLabel={isEn ? "Range: Today (00:00 – 23:00 WIB)" : "Rentang: Hari Ini (00:00 – 23:00 WIB)"}
        metaText={`${isEn ? "Today Total" : "Total Hari Ini"}: ${formatNum(WATER_PM_PREVIEW.todayKwh, 1)} kWh`}
        headerExtra={renderEnergyBarToggle()}
        language={language}
      >
        <Warehouse7EnergyBarChart
          points={energyBarPoints24h}
          barMode={energyBarMode}
          isDark={isDark}
          loading={false}
          language={language}
          fillHeight
        />
      </Warehouse7ChartZoomModal>
    </div>
  );
}
