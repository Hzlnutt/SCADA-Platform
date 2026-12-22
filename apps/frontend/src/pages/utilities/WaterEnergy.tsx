import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getSocket } from "../../services/socket.service";
import { useSystemStore } from "../../store/system.store";
import { useTranslation } from "../../i18n/useTranslation";
import { WaterSubNav } from "../../components/water/WaterShared";
import {
  fetchWaterEnergyOverview,
  getWibMonthIso,
  type WaterEnergyOverviewPayload,
  type WaterPm293DailyRunHoursPoint,
  type WaterPm293LivePayload
} from "../../services/water.service";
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
import WaterPumpRunHoursChart, {
  formatRunSecondsHms
} from "../../components/water/WaterPumpRunHoursChart";

// =============================================================================
// Water Energy & Power Quality Page — LIVE 1-Second PM293 (F2 DW-3 on EW22)
// Exact Layout Match with WH-7 Energy + Uniform Modern SCADA Design
// - Real-time 1s Socket.IO stream (water:pm293_live) with ZERO polling conflict
// - Pure raw actual values directly from Ignition electric_ew22 endpoint (no slope / rescaling)
// - Standar A hourly active_energy deltas & configured WBP/LWBP tariff costing
// =============================================================================

type RealtimeWindowKey = "1h" | "6h" | "24h";
type ExpandedChartKey = "voltage" | "realtime_kw" | "energy_bar" | "run_hours" | null;

const WINDOW_HOURS_MAP: Record<RealtimeWindowKey, number> = {
  "1h": 1,
  "6h": 6,
  "24h": 24
};

function toNum(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function averageValid(values: Array<number | null>): number | null {
  const valid = values.filter((v): v is number => v !== null && Number.isFinite(v));
  if (valid.length === 0) return null;
  return valid.reduce((a, b) => a + b, 0) / valid.length;
}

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

function formatWibTimeLabel(tsMs: number, includeSeconds: boolean): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  }).formatToParts(new Date(tsMs));
  const get = (type: string) => parts.find((p) => p.type === type)?.value || "00";
  const hr = String(Number(get("hour")) % 24).padStart(2, "0");
  return includeSeconds ? `${hr}:${get("minute")}:${get("second")}` : `${hr}:${get("minute")}`;
}

function formatWibFullLabel(tsMs: number): string {
  const d = new Date(tsMs);
  const datePart = d.toLocaleDateString("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "short",
    year: "numeric"
  });
  return `${datePart} • ${formatWibTimeLabel(tsMs, true)} WIB`;
}

export default function WaterEnergy() {
  const { language } = useTranslation();
  const isEn = language === "en";
  const theme = useSystemStore((s) => s.theme);
  const isDark = theme === "dark";

  const [overview, setOverview] = useState<WaterEnergyOverviewPayload | null>(null);
  const [live, setLive] = useState<WaterPm293LivePayload | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const [rtLiveTail, setRtLiveTail] = useState<Wh7RealtimeKwPoint[]>([]);
  const lastLiveAppendMsRef = useRef<number>(0);

  const [tableVoltMode, setTableVoltMode] = useState<"ll" | "ln">("ll");
  const [chartVoltMode, setChartVoltMode] = useState<"ll" | "ln">("ll");
  const [rtWindow, setRtWindow] = useState<RealtimeWindowKey>("1h");
  const [energyBarMode, setEnergyBarMode] = useState<"hourly" | "cumulative">("hourly");
  const [runHoursMonth, setRunHoursMonth] = useState<string>(() => getWibMonthIso());
  const [expandedChart, setExpandedChart] = useState<ExpandedChartKey>(null);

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

  const appendLiveKwPoint = useCallback((kw: number | null) => {
    if (kw === null || !Number.isFinite(kw)) return;
    const nowMs = Date.now();
    if (nowMs - lastLiveAppendMsRef.current < 5000) return;
    lastLiveAppendMsRef.current = nowMs;
    const pt: Wh7RealtimeKwPoint = {
      ts: nowMs,
      label: formatWibTimeLabel(nowMs, true),
      fullLabel: formatWibFullLabel(nowMs),
      kw: Number(kw.toFixed(2))
    };
    setRtLiveTail((prev) => {
      const cutoff = nowMs - 10 * 60 * 1000;
      const filtered = prev.filter((p) => p.ts >= cutoff);
      const next = [...filtered, pt];
      return next.length > 24 ? next.slice(next.length - 24) : next;
    });
  }, []);

  const loadOverview = useCallback(async () => {
    try {
      const data = await fetchWaterEnergyOverview(runHoursMonth);
      setOverview(data);
      if (data?.live) {
        const incoming = data.live;
        setLive((prev) => (!prev || incoming.ts >= prev.ts ? incoming : prev));
        if (incoming.online && incoming.activePowerKw !== null) {
          appendLiveKwPoint(incoming.activePowerKw);
        }
      }
    } catch {
      // non-fatal
    } finally {
      setLoaded(true);
    }
  }, [appendLiveKwPoint, runHoursMonth]);

  useEffect(() => {
    void loadOverview();
    const iv = setInterval(() => {
      void loadOverview();
    }, 30_000);
    return () => clearInterval(iv);
  }, [loadOverview]);

  // Subscribe to crisp 1-second Socket.IO PM293 live stream from EW22
  useEffect(() => {
    const socket = getSocket();
    const handlePm293Live = (payload: WaterPm293LivePayload) => {
      if (!payload) return;
      setLive(payload);
      setLoaded(true);
      if (payload.online && payload.activePowerKw !== null) {
        appendLiveKwPoint(payload.activePowerKw);
      }
    };
    const handleConnect = () => socket.emit("water:subscribe");
    socket.on("water:pm293_live", handlePm293Live);
    socket.on("connect", handleConnect);
    socket.emit("water:subscribe");
    return () => {
      socket.off("water:pm293_live", handlePm293Live);
      socket.off("connect", handleConnect);
    };
  }, [appendLiveKwPoint]);

  const handleManualRefresh = useCallback(async () => {
    setIsRefreshing(true);
    await loadOverview();
    setIsRefreshing(false);
  }, [loadOverview]);

  const isOnline = Boolean(live?.online);
  const isOffline = loaded && !isOnline;

  const currentAvg = useMemo(
    () => (live?.currentAvg !== undefined ? live.currentAvg : averageValid([live?.currentA ?? null, live?.currentB ?? null, live?.currentC ?? null])),
    [live]
  );

  const thdiAvg = useMemo(
    () => averageValid([live?.thdCurrentA ?? null, live?.thdCurrentB ?? null, live?.thdCurrentC ?? null]),
    [live]
  );

  const thdvAvg = useMemo(
    () => averageValid([live?.thdVoltA ?? null, live?.thdVoltB ?? null, live?.thdVoltC ?? null]),
    [live]
  );

  const pqTableRows = useMemo(() => {
    const isLl = tableVoltMode === "ll";
    const vR = isLl ? (live?.voltAb ?? null) : (live?.voltAn ?? null);
    const vS = isLl ? (live?.voltBc ?? null) : (live?.voltBn ?? null);
    const vT = isLl ? (live?.voltCa ?? null) : (live?.voltCn ?? null);
    const vAvg = isLl ? (live?.voltLl ?? null) : (live?.voltLn ?? null);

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
        r: formatNum(live?.currentA ?? null, 1),
        s: formatNum(live?.currentB ?? null, 1),
        t: formatNum(live?.currentC ?? null, 1),
        avg: formatNum(currentAvg, 1),
        highlight: null
      },
      {
        key: "active_power",
        label: "Active Power (kW)",
        r: "—",
        s: "—",
        t: "—",
        avg: formatNum(live?.activePowerKw ?? null, 2),
        highlight: "emerald" as const
      },
      {
        key: "reactive_power",
        label: "Reactive Power (kVAR)",
        r: "—",
        s: "—",
        t: "—",
        avg: formatNum(live?.reactivePowerKvar ?? null, 2),
        highlight: null
      },
      {
        key: "apparent_power",
        label: "Apparent Power (kVA)",
        r: "—",
        s: "—",
        t: "—",
        avg: formatNum(live?.apparentPowerKva ?? null, 2),
        highlight: null
      },
      {
        key: "power_factor",
        label: "Power Factor (PF)",
        r: "—",
        s: "—",
        t: "—",
        avg:
          live?.powerFactor !== null && live?.powerFactor !== undefined
            ? !live.pumpRunning && live.powerFactor === 0
              ? "0,00 (Standby)"
              : formatNum(live.powerFactor, 2)
            : "—",
        highlight: "pf" as const
      },
      {
        key: "frequency",
        label: "Frequency (Hz)",
        r: formatNum(live?.frequency ?? null, 2),
        s: formatNum(live?.frequency ?? null, 2),
        t: formatNum(live?.frequency ?? null, 2),
        avg: formatNum(live?.frequency ?? null, 2),
        highlight: null
      }
    ];
  }, [live, currentAvg, tableVoltMode]);

  const pqStandardsRows = useMemo(() => {
    const apiUnavailable = isEn ? "API Unavailable" : "API Belum Tersedia";
    const fmtBreakdown = (a: number | null, b: number | null, c: number | null): string | null => {
      if (a === null && b === null && c === null) return null;
      return `R ${formatNum(a, 1)}% • S ${formatNum(b, 1)}% • T ${formatNum(c, 1)}%`;
    };
    return [
      {
        key: "thdi",
        label: isEn ? "THDi (Current)" : "THDi (Arus)",
        subLabel: fmtBreakdown(live?.thdCurrentA ?? null, live?.thdCurrentB ?? null, live?.thdCurrentC ?? null),
        value: thdiAvg,
        standardText: "≤ 5 % (IEEE 519)",
        limit: 5,
        available: true
      },
      {
        key: "thdv",
        label: isEn ? "THDv (Voltage)" : "THDv (Tegangan)",
        subLabel: fmtBreakdown(live?.thdVoltA ?? null, live?.thdVoltB ?? null, live?.thdVoltC ?? null),
        value: thdvAvg,
        standardText: "≤ 5 % (IEEE 519)",
        limit: 5,
        available: true
      },
      {
        key: "tdd",
        label: "TDD",
        subLabel: apiUnavailable,
        value: null,
        standardText: "≤ 8 % (IEEE 519)",
        limit: 8,
        available: false
      },
      {
        key: "v_unbalance",
        label: isEn ? "Voltage Unbalance" : "Unbalance Tegangan",
        subLabel: null,
        value: live?.voltageUnbalance ?? null,
        standardText: "≤ 2 % (PUIL/IEC)",
        limit: 2,
        available: true
      },
      {
        key: "i_unbalance",
        label: isEn ? "Current Unbalance" : "Unbalance Arus",
        subLabel: null,
        value: live?.currentUnbalance ?? null,
        standardText: "≤ 10 % (IEC)",
        limit: 10,
        available: true
      }
    ];
  }, [live, thdiAvg, thdvAvg, isEn]);

  const pqComplianceSummary = useMemo(() => {
    const liveRows = pqStandardsRows.filter((r) => r.available && r.value !== null);
    const passCount = liveRows.filter((r) => (r.value as number) <= r.limit).length;
    return { passCount, totalLive: liveRows.length };
  }, [pqStandardsRows]);

  // Chart 1: Fixed 24h Voltage Trend (00:00 – 23:59 in 15-min slots + live overlay)
  const voltagePoints24h = useMemo<Wh7VoltagePoint[]>(() => {
    const wib = getWibNowParts();
    const currentSlotIdx = wib.hour * 4 + Math.floor(wib.minute / 15);
    const buckets = new Map<number, { v1: number[]; v2: number[]; v3: number[] }>();

    for (const row of overview?.minute24h ?? []) {
      if (row.date && row.date !== wib.dateStr) continue;
      const m = /^(\d{2}):(\d{2})/.exec(String(row.label || ""));
      if (!m) continue;
      const hr = Number(m[1]);
      const mi = Number(m[2]);
      if (hr < 0 || hr > 23) continue;
      const slotIdx = hr * 4 + Math.floor(mi / 15);
      const a = toNum(chartVoltMode === "ll" ? row.volt_ab : row.volt_rn);
      const b = toNum(chartVoltMode === "ll" ? row.volt_bc : row.volt_sn);
      const c = toNum(chartVoltMode === "ll" ? row.volt_ca : row.volt_tn);
      if (a === null && b === null && c === null) continue;
      const entry = buckets.get(slotIdx) || { v1: [], v2: [], v3: [] };
      if (a !== null && a > 30) entry.v1.push(a);
      if (b !== null && b > 30) entry.v2.push(b);
      if (c !== null && c > 30) entry.v3.push(c);
      buckets.set(slotIdx, entry);
    }

    for (const hRow of overview?.hourly24h ?? []) {
      if (hRow.hour < 0 || hRow.hour > 23 || hRow.hour > wib.hour) continue;
      const baseSlot = hRow.hour * 4;
      if (!buckets.has(baseSlot)) {
        const a = toNum(chartVoltMode === "ll" ? hRow.voltAb : hRow.voltAn);
        const b = toNum(chartVoltMode === "ll" ? hRow.voltBc : hRow.voltBn);
        const c = toNum(chartVoltMode === "ll" ? hRow.voltCa : hRow.voltCn);
        if (a !== null || b !== null || c !== null) {
          buckets.set(baseSlot, {
            v1: a !== null && a > 30 ? [a] : [],
            v2: b !== null && b > 30 ? [b] : [],
            v3: c !== null && c > 30 ? [c] : []
          });
        }
      }
    }

    if (live?.online) {
      const la = chartVoltMode === "ll" ? live.voltAb : live.voltAn;
      const lb = chartVoltMode === "ll" ? live.voltBc : live.voltBn;
      const lc = chartVoltMode === "ll" ? live.voltCa : live.voltCn;
      if (la !== null || lb !== null || lc !== null) {
        buckets.set(currentSlotIdx, {
          v1: la !== null ? [la] : [],
          v2: lb !== null ? [lb] : [],
          v3: lc !== null ? [lc] : []
        });
      }
    }

    const avgArr = (arr: number[]): number | null =>
      arr.length > 0 ? Number((arr.reduce((s, x) => s + x, 0) / arr.length).toFixed(2)) : null;

    const slots: Wh7VoltagePoint[] = [];
    for (let idx = 0; idx <= 96; idx++) {
      const isEnd = idx === 96;
      const hr = isEnd ? 23 : Math.floor(idx / 4);
      const mi = isEnd ? 59 : (idx % 4) * 15;
      const lbl = `${String(hr).padStart(2, "0")}:${String(mi).padStart(2, "0")}`;
      const bucket = idx <= currentSlotIdx ? buckets.get(idx) : undefined;
      slots.push({
        label: lbl,
        fullLabel: `${wib.dateStr} • ${lbl} WIB`,
        v1: bucket ? avgArr(bucket.v1) : null,
        v2: bucket ? avgArr(bucket.v2) : null,
        v3: bucket ? avgArr(bucket.v3) : null
      });
    }
    return slots;
  }, [overview, chartVoltMode, live]);

  // Chart 2: Windowed Realtime kW Points (1H / 6H / 24H + live 1s Socket.IO tail)
  const realtimeKwPoints = useMemo<Wh7RealtimeKwPoint[]>(() => {
    const windowHours = WINDOW_HOURS_MAP[rtWindow];
    const windowMs = windowHours * 3600 * 1000;
    const nowMs = Date.now();
    const cutoff = nowMs - windowMs;
    const wibToday = getWibNowParts().dateStr;

    const bucketMin = rtWindow === "1h" ? 1 : rtWindow === "6h" ? 3 : 10;
    const bucketMs = bucketMin * 60 * 1000;
    const bucketMap = new Map<number, { sumKw: number; count: number; latestTs: number; dateStr?: string }>();

    for (const row of overview?.minute24h ?? []) {
      const ts = toNum(row.ts);
      const kw = toNum(row.active_power_total);
      if (ts === null || kw === null || ts < cutoff) continue;
      const bKey = Math.floor(ts / bucketMs) * bucketMs;
      const cur = bucketMap.get(bKey);
      if (cur) {
        cur.sumKw += kw;
        cur.count += 1;
        if (ts > cur.latestTs) {
          cur.latestTs = ts;
          cur.dateStr = row.date;
        }
      } else {
        bucketMap.set(bKey, { sumKw: kw, count: 1, latestTs: ts, dateStr: row.date });
      }
    }

    const sortedKeys = Array.from(bucketMap.keys()).sort((a, b) => a - b);
    const basePoints: Wh7RealtimeKwPoint[] = sortedKeys.map((bKey) => {
      const b = bucketMap.get(bKey)!;
      const timeLbl = formatWibTimeLabel(b.latestTs, false);
      let axisLabel = timeLbl;
      if (rtWindow === "24h" && b.dateStr && b.dateStr !== wibToday) {
        const [, mo, dy] = b.dateStr.split("-");
        axisLabel = `${dy}/${mo} ${timeLbl}`;
      }
      return {
        ts: b.latestTs,
        label: axisLabel,
        fullLabel: formatWibFullLabel(b.latestTs),
        kw: Number((b.sumKw / b.count).toFixed(2))
      };
    });

    const lastBaseTs = basePoints.length > 0 ? basePoints[basePoints.length - 1].ts : 0;
    const liveNew = rtLiveTail.filter((p) => p.ts >= cutoff && p.ts > lastBaseTs);
    let tailToAppend: Wh7RealtimeKwPoint[] = [];
    if (rtWindow === "1h") {
      tailToAppend = liveNew.slice(-10);
    } else if (liveNew.length > 0) {
      tailToAppend = [liveNew[liveNew.length - 1]];
    } else if (live?.online && live.activePowerKw !== null && nowMs > lastBaseTs) {
      tailToAppend = [
        {
          ts: nowMs,
          label: formatWibTimeLabel(nowMs, true),
          fullLabel: formatWibFullLabel(nowMs),
          kw: Number(live.activePowerKw.toFixed(2))
        }
      ];
    }

    const combined = [...basePoints, ...tailToAppend];
    if (combined.length === 0 && live?.online && live.activePowerKw !== null) {
      return [
        {
          ts: nowMs,
          label: formatWibTimeLabel(nowMs, true),
          fullLabel: formatWibFullLabel(nowMs),
          kw: Number(live.activePowerKw.toFixed(2))
        }
      ];
    }
    return combined;
  }, [overview?.minute24h, rtLiveTail, rtWindow, live?.online, live?.activePowerKw]);

  // Chart 3: Fixed 24h Energy Bar Chart (00:00 – 23:00, Hourly & Cumulative kWh)
  const energyBarPoints24h = useMemo<Wh7HourlyEnergyBarPoint[]>(() => {
    return (overview?.hourly24h ?? []).map((h) => ({
      hour: h.hour,
      label: h.label,
      fullLabel: h.fullLabel,
      hourlyKwh: h.hourlyKwh,
      cumulativeKwh: h.cumulativeKwh,
      avgKw: h.avgKw,
      costRp: h.costRp,
      isWbp: h.isWbp,
      isCurrentHour: h.isCurrentHour
    }));
  }, [overview?.hourly24h]);

  // Chart 4: Daily Run Hours (1-Month Range, live 1s Socket.IO overlay on today's bar)
  const dailyRunHoursModel = useMemo(() => {
    const base = overview?.dailyRunHours;
    if (!base) {
      return {
        points: [] as WaterPm293DailyRunHoursPoint[],
        totalMonthHours: 0,
        avgDailyHours: null as number | null,
        totalMonthCycles: 0
      };
    }
    const liveRh = live?.runHours;
    let totalSec = 0;
    let totalCycles = 0;
    let activeDays = 0;

    const points = base.days.map((d) => {
      if (d.isToday && liveRh) {
        const liveSec = liveRh.todaySeconds;
        const liveHrs = liveRh.todayHours;
        totalSec += liveSec;
        totalCycles += liveRh.todayCycles;
        activeDays += 1;
        return {
          ...d,
          runSeconds: liveSec,
          runHours: liveHrs,
          cycles: liveRh.todayCycles,
          hasData: true
        };
      }
      if (d.hasData && d.runHours !== null) {
        totalSec += d.runSeconds;
        totalCycles += d.cycles;
        activeDays += 1;
      }
      return d;
    });

    const totalMonthHours = Number((totalSec / 3600).toFixed(2));
    const avgDailyHours = activeDays > 0 ? Number((totalMonthHours / activeDays).toFixed(2)) : null;
    return {
      points,
      totalMonthHours,
      avgDailyHours,
      totalMonthCycles: totalCycles
    };
  }, [overview?.dailyRunHours, live?.runHours]);

  const liveRunHours = live?.runHours ?? overview?.live?.runHours ?? null;

  const pfVal = live?.powerFactor ?? null;
  const pfStandby = Boolean(live && !live.pumpRunning && pfVal === 0);
  const pfColorCls =
    pfVal === null
      ? "text-slate-400"
      : pfStandby
        ? "text-slate-500 dark:text-slate-400"
        : pfVal >= 0.9
          ? "text-emerald-600 dark:text-emerald-400"
          : pfVal >= 0.85
            ? "text-amber-600 dark:text-amber-400"
            : "text-rose-600 dark:text-rose-400";

  const todayKwh = overview?.summary?.todayKwh ?? null;
  const monthKwh = overview?.summary?.monthKwh ?? null;
  const todayCostRp = overview?.summary?.todayCostRp ?? null;
  const monthCostRp = overview?.summary?.monthCostRp ?? null;

  const renderExpandButton = (chartKey: Exclude<ExpandedChartKey, null>) => (
    <button
      type="button"
      onClick={() => setExpandedChart(chartKey)}
      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10.5px] font-bold bg-sky-50 hover:bg-sky-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-sky-700 dark:text-sky-300 border border-slate-200 dark:border-slate-700 transition cursor-pointer shrink-0"
      title={isEn ? "Expand chart" : "Perbesar grafik"}
    >
      <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.3">
        <path strokeLinecap="round" strokeLinejoin="round" d="M4 8V4h4M20 8V4h-4M4 16v4h4M20 16v4h-4" />
      </svg>
      <span>{isEn ? "Expand" : "Perbesar"}</span>
    </button>
  );

  const renderVoltModeToggle = (mode: "ll" | "ln", onChange: (next: "ll" | "ln") => void) => (
    <div className="inline-flex items-center rounded-lg bg-slate-50/80 dark:bg-slate-900 border border-slate-200/80 dark:border-slate-700 p-0.5 shrink-0">
      <button
        type="button"
        onClick={() => onChange("ll")}
        className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold transition cursor-pointer ${
          mode === "ll"
            ? "bg-sky-600 text-white shadow-sm"
            : "text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
        }`}
      >
        380V (L-L)
      </button>
      <button
        type="button"
        onClick={() => onChange("ln")}
        className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold transition cursor-pointer ${
          mode === "ln"
            ? "bg-sky-600 text-white shadow-sm"
            : "text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
        }`}
      >
        220V (L-N)
      </button>
    </div>
  );

  const renderRtWindowToggle = () => (
    <div className="inline-flex items-center rounded-lg bg-slate-50/80 dark:bg-slate-900 border border-slate-200/80 dark:border-slate-700 p-0.5 shrink-0">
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
                : "text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
            }`}
          >
            {label}
          </button>
        );
      })}
    </div>
  );

  const renderEnergyBarToggle = () => (
    <div className="inline-flex items-center rounded-lg bg-slate-50/80 dark:bg-slate-900 border border-slate-200/80 dark:border-slate-700 p-0.5 shrink-0">
      <button
        type="button"
        onClick={() => setEnergyBarMode("hourly")}
        className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold transition cursor-pointer ${
          energyBarMode === "hourly"
            ? "bg-sky-600 text-white shadow-sm"
            : "text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
        }`}
      >
        {isEn ? "Hourly" : "Per Jam"}
      </button>
      <button
        type="button"
        onClick={() => setEnergyBarMode("cumulative")}
        className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold transition cursor-pointer ${
          energyBarMode === "cumulative"
            ? "bg-sky-600 text-white shadow-sm"
            : "text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
        }`}
      >
        {isEn ? "Cumulative" : "Kumulatif"}
      </button>
    </div>
  );

  return (
    <div className="space-y-4 pb-6">
      <WaterSubNav active="energy" />

      {/* Row 0: Header Banner */}
      <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 px-4 py-3 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-slate-100 tracking-tight">
              {isEn
                ? "Power Quality & Energy Monitoring — Water System (Deep Well DW-3)"
                : "Monitoring Kualitas Daya & Energi — Sistem Air (Deep Well DW-3)"}
            </h2>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-sky-50 dark:bg-sky-500/15 text-sky-600 dark:text-sky-300 border border-slate-200/80 dark:border-sky-500/30 font-mono">
              PM293 • F2 DW-3 (EW22)
            </span>
          </div>
          <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mt-0.5">
            {isEn
              ? "Real-time 1s power quality parameters, IEEE 519 / IEC standard compliance, and 24-hour load & energy telemetry."
              : "Parameter kualitas daya real-time 1 detik, kepatuhan standar IEEE 519 / IEC, serta tren beban & konsumsi energi 24 jam."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-extrabold border ${
              isOnline
                ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                : isOffline
                  ? "bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/30"
                  : "bg-slate-100 dark:bg-slate-900 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700"
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                isOnline ? "bg-emerald-500 animate-pulse" : isOffline ? "bg-rose-500" : "bg-slate-400 animate-pulse"
              }`}
            />
            {isOnline ? "LIVE • PM293" : isOffline ? "OFFLINE • PM293" : isEn ? "Connecting..." : "Menghubungkan..."}
          </span>

          <span className="px-2.5 py-1 rounded-lg text-[11px] font-mono font-bold text-slate-900 dark:text-slate-200 bg-slate-50/80 dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800">
            {wibClock} WIB
          </span>

          <button
            type="button"
            onClick={handleManualRefresh}
            disabled={isRefreshing}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-sky-600 hover:bg-sky-700 text-white transition cursor-pointer disabled:opacity-60"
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

      {isOffline && (
        <div className="rounded-xl border border-rose-300/80 dark:border-rose-800/60 bg-rose-50/70 dark:bg-rose-950/25 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-rose-700 dark:text-rose-300">
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-rose-500 shrink-0" />
            <span>
              {isEn
                ? "Power Meter PM293 (EW22) live stream is currently offline — displaying last recorded DB totals."
                : "Koneksi live Power Meter PM293 (EW22) sedang offline — menampilkan total historis database terakhir."}
            </span>
          </div>
        </div>
      )}

      {/* Row 1: 6 Live KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
        {/* 1. Daya Aktif */}
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-3.5 shadow-sm flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-amber-500/10 border border-amber-500/25 flex items-center justify-center shrink-0">
            <svg className="w-5 h-5 text-amber-500" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
            </svg>
          </div>
          <div className="min-w-0">
            <div className="text-[10.5px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400 truncate">
              {isEn ? "Active Power" : "Daya Aktif"}
            </div>
            <div className="text-lg sm:text-xl font-extrabold font-mono text-slate-900 dark:text-white truncate">
              {formatNum(live?.activePowerKw ?? null, 2)}{" "}
              <span className="text-xs font-bold text-slate-500 dark:text-slate-400">kW</span>
            </div>
          </div>
        </div>

        {/* 2. Energi Hari Ini */}
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-3.5 shadow-sm flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-sky-500/10 border border-sky-500/25 flex items-center justify-center shrink-0">
            <svg className="w-5 h-5 text-sky-600 dark:text-sky-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 7v10c0 2.21 3.582 4 8 4s8-1.79 8-4V7M4 7c0 2.21 3.582 4 8 4s8-1.79 8-4M4 7c0-2.21 3.582-4 8-4s8 1.79 8 4" />
            </svg>
          </div>
          <div className="min-w-0">
            <div className="text-[10.5px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400 truncate">
              {isEn ? "Today's Energy" : "Energi Hari Ini"}
            </div>
            <div className="text-lg sm:text-xl font-extrabold font-mono text-slate-900 dark:text-white truncate">
              {formatNum(todayKwh, 2)}{" "}
              <span className="text-xs font-bold text-slate-500 dark:text-slate-400">kWh</span>
            </div>
          </div>
        </div>

        {/* 3. Energi Bulan Ini */}
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-3.5 shadow-sm flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-indigo-500/10 border border-indigo-500/25 flex items-center justify-center shrink-0">
            <svg className="w-5 h-5 text-indigo-600 dark:text-indigo-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
              <path strokeLinecap="round" strokeLinejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
            </svg>
          </div>
          <div className="min-w-0">
            <div className="text-[10.5px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400 truncate">
              {isEn ? "Monthly Energy" : "Energi Bulan Ini"}
            </div>
            <div className="text-lg sm:text-xl font-extrabold font-mono text-slate-900 dark:text-white truncate">
              {formatNum(monthKwh, 2)}{" "}
              <span className="text-xs font-bold text-slate-500 dark:text-slate-400">kWh</span>
            </div>
          </div>
        </div>

        {/* 4. Power Factor */}
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-3.5 shadow-sm flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-teal-500/10 border border-teal-500/25 flex items-center justify-center shrink-0">
            <svg className="w-5 h-5 text-teal-600 dark:text-teal-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
            </svg>
          </div>
          <div className="min-w-0">
            <div className="text-[10.5px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400 truncate">
              Power Factor (Avg)
            </div>
            <div className={`text-lg sm:text-xl font-extrabold font-mono truncate ${pfColorCls}`}>
              {formatNum(pfVal, 2)}
              {pfStandby && <span className="ml-1 text-[10px] font-sans font-bold text-slate-400">Standby</span>}
            </div>
          </div>
        </div>

        {/* 5. Biaya Energi Hari Ini */}
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 p-3.5 shadow-sm flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-center shrink-0">
            <svg className="w-5 h-5 text-emerald-600 dark:text-emerald-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
          </div>
          <div className="min-w-0">
            <div className="text-[10.5px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400 truncate">
              {isEn ? "Today's Cost" : "Biaya Energi Hari Ini"}
            </div>
            <div className="text-base sm:text-lg font-extrabold font-mono text-emerald-700 dark:text-emerald-400 truncate">
              {todayCostRp !== null ? `Rp ${todayCostRp.toLocaleString("id-ID")}` : "—"}
            </div>
          </div>
        </div>

        {/* 6. Biaya Energi Bulan Ini */}
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-emerald-500/35 dark:border-emerald-800/70 p-3.5 shadow-sm flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0">
            <svg className="w-5 h-5 text-emerald-600 dark:text-emerald-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
              <path strokeLinecap="round" strokeLinejoin="round" d="M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2m2 4h10a2 2 0 002-2v-6a2 2 0 00-2-2H9a2 2 0 00-2 2v6a2 2 0 002 2zm7-5a2 2 0 11-4 0 2 2 0 014 0z" />
            </svg>
          </div>
          <div className="min-w-0">
            <div className="text-[10.5px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400 truncate">
              {isEn ? "Monthly Energy Cost" : "Biaya Energi Bulan Ini"}
            </div>
            <div className="text-base sm:text-lg font-extrabold font-mono text-emerald-700 dark:text-emerald-400 truncate">
              {monthCostRp !== null ? `Rp ${monthCostRp.toLocaleString("id-ID")}` : "—"}
            </div>
          </div>
        </div>
      </div>

      {/* Row 2: Power Quality Parameters – Incoming MDP & Power Quality Summary (vs Standard) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* Card A: Power Quality Parameters */}
        <div className="xl:col-span-7 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-slate-100 truncate">
              {isEn
                ? "Power Quality Parameters – Panel DW-3 (PM293)"
                : "Parameter Power Quality – Panel DW-3 (PM293)"}
            </h3>
            {renderVoltModeToggle(tableVoltMode, setTableVoltMode)}
          </div>

          <div className="p-3 sm:p-4 flex-1 flex flex-col justify-between">
            <div className="overflow-x-auto scrollbar-thin">
              <table className="w-full min-w-[520px] text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-slate-200/80 dark:border-slate-800 text-[10.5px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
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
                      pfVal === null || pfStandby
                        ? "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
                        : pfVal >= 0.9
                          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30"
                          : pfVal >= 0.85
                            ? "bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30"
                            : "bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30";

                    return (
                      <tr key={row.key} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors">
                        <td className="py-2.5 pr-3 font-bold text-slate-900 dark:text-slate-200 whitespace-nowrap">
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
                            <span className="text-slate-900 dark:text-white">{row.avg}</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <p className="mt-2.5 text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
              {isEn
                ? "* Active, Reactive, Apparent Power & PF are read live every 1s from PM293 (EW22) as 3-phase totals."
                : "* Daya Aktif, Reaktif, Semu & PF dibaca live setiap 1 detik dari PM293 (EW22) sebagai total 3-fasa."}
            </p>
          </div>
        </div>

        {/* Card B: Power Quality Summary (vs Standard) */}
        <div className="xl:col-span-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-slate-100 truncate">
              {isEn ? "Power Quality Summary (vs Standard)" : "Ringkasan Kualitas Daya (vs Standar)"}
            </h3>
            {pqComplianceSummary.totalLive > 0 && (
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
            )}
          </div>

          <div className="p-3 sm:p-4 flex-1 flex flex-col justify-between">
            <div className="overflow-x-auto scrollbar-thin">
              <table className="w-full min-w-[430px] text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-slate-200/80 dark:border-slate-800 text-[10.5px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    <th className="py-2 pr-2 font-extrabold">Parameter</th>
                    <th className="py-2 px-2 font-extrabold text-right">
                      {isEn ? "Value (Avg)" : "Nilai (Avg)"}
                    </th>
                    <th className="py-2 px-2 font-extrabold">{isEn ? "Standard" : "Standar / Acuan"}</th>
                    <th className="py-2 pl-2 font-extrabold text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {pqStandardsRows.map((row) => {
                    const hasValue = row.available && row.value !== null && Number.isFinite(row.value);
                    const isPass = hasValue && (row.value as number) <= row.limit;

                    return (
                      <tr key={row.key} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors">
                        <td className="py-3 pr-2">
                          <div className="font-bold text-slate-900 dark:text-slate-200 whitespace-nowrap">
                            {row.label}
                          </div>
                          {row.subLabel && (
                            <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 mt-0.5 whitespace-nowrap">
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
                        <td className="py-3 px-2 font-semibold text-slate-500 dark:text-slate-400 whitespace-nowrap">
                          {row.standardText}
                        </td>
                        <td className="py-3 pl-2 text-right whitespace-nowrap">
                          {!row.available ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                              {isEn ? "API Unavailable" : "API Belum Tersedia"}
                            </span>
                          ) : !hasValue ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-500">
                              —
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

            <p className="mt-2.5 text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
              {isEn
                ? "* Evaluated in real time against IEEE 519 & PUIL/IEC power quality limits."
                : "* Dievaluasi real-time berdasarkan batas standar kualitas daya IEEE 519 & PUIL/IEC."}
            </p>
          </div>
        </div>
      </div>

      {/* Row 3: 4 Live Charts in 2x2 Grid (Top: Voltage 24h | Realtime kW • Bottom: Energy 24h | Daily Run Hours 1M) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Chart 1: Voltage Trend (24h) */}
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-slate-100 truncate">
              {isEn ? "Voltage Trend (24 Hours)" : "Tren Tegangan (24 Jam)"}
            </h3>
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
              loading={!loaded}
              language={language}
            />
          </div>
        </div>

        {/* Chart 2: Realtime kW Line Chart */}
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className={`w-2 h-2 rounded-full shrink-0 ${isOnline ? "bg-emerald-500 animate-pulse" : "bg-slate-400"}`} />
              <h3 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-slate-100 truncate">
                {isEn ? "Realtime kW Chart" : "Grafik kW Realtime"}
              </h3>
              {live?.activePowerKw !== null && live?.activePowerKw !== undefined && (
                <span className="px-2 py-0.5 rounded-md text-[10.5px] font-mono font-extrabold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 shrink-0">
                  {formatNum(live.activePowerKw, 2)} kW
                </span>
              )}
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
              loading={!loaded}
              language={language}
            />
          </div>
        </div>

        {/* Chart 3: Power & Energy Trend (24h Bar) */}
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-slate-100 truncate">
              {isEn ? "Power & Energy Trend (24 Hours)" : "Tren Daya & Energi (24 Jam)"}
            </h3>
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
              loading={!loaded}
              language={language}
            />
          </div>
        </div>

        {/* Chart 4: Daily Run Hours (1-Month Range, Real-Time 1s Accumulation) */}
        <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0 flex-wrap">
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  live?.pumpRunning ? "bg-emerald-500 animate-pulse" : isOnline ? "bg-teal-500" : "bg-slate-400"
                }`}
              />
              <h3 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-slate-100 truncate">
                {isEn ? "Run Hours per Day (1 Month)" : "Run Hours per Hari (1 Bulan)"}
              </h3>
              {liveRunHours && (
                <span
                  title={
                    isEn
                      ? `Today: ${formatRunSecondsHms(liveRunHours.todaySeconds, true)} (${liveRunHours.todayCycles} cycles)`
                      : `Hari ini: ${formatRunSecondsHms(liveRunHours.todaySeconds, false)} (${liveRunHours.todayCycles} siklus)`
                  }
                  className={`px-2 py-0.5 rounded-md text-[10.5px] font-mono font-extrabold border shrink-0 ${
                    live?.pumpRunning
                      ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                      : "bg-teal-500/12 text-teal-700 dark:text-teal-300 border-teal-500/30"
                  }`}
                >
                  {isEn ? "Today" : "Hari Ini"}: {formatRunSecondsHms(liveRunHours.todaySeconds, isEn)}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <input
                type="month"
                value={runHoursMonth}
                onChange={(e) => {
                  const val = e.target.value;
                  if (/^\d{4}-\d{2}$/.test(val)) setRunHoursMonth(val);
                }}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-0.5 text-[10.5px] font-mono font-bold text-slate-900 dark:text-white focus:border-teal-500 focus:outline-none"
              />
              {renderExpandButton("run_hours")}
            </div>
          </div>
          <div className="p-3.5 flex-1">
            <WaterPumpRunHoursChart
              points={dailyRunHoursModel.points}
              monthIso={runHoursMonth}
              pumpRunning={Boolean(live?.pumpRunning)}
              isDark={isDark}
              loading={!loaded}
              language={language}
              totalMonthHours={dailyRunHoursModel.totalMonthHours}
              avgDailyHours={dailyRunHoursModel.avgDailyHours}
              totalMonthCycles={dailyRunHoursModel.totalMonthCycles}
            />
          </div>
        </div>
      </div>

      {/* Full-Screen Chart Zoom Modals */}
      <Warehouse7ChartZoomModal
        open={expandedChart === "voltage"}
        onClose={() => setExpandedChart(null)}
        title={isEn ? "Voltage Trend (24 Hours)" : "Tren Tegangan (24 Jam)"}
        badge={`PM293 • ${chartVoltMode === "ll" ? "380V (L-L)" : "220V (L-N)"}`}
        rangeLabel={isEn ? "Range: Today (00:00 – 23:59 WIB)" : "Rentang: Hari Ini (00:00 – 23:59 WIB)"}
        metaText={isEn ? "15-minute resolution + 1s live overlay" : "Resolusi 15 menit + overlay live 1 detik"}
        headerExtra={renderVoltModeToggle(chartVoltMode, setChartVoltMode)}
        language={language}
      >
        <Warehouse7VoltageTrendChart
          points={voltagePoints24h}
          mode={chartVoltMode}
          isDark={isDark}
          loading={!loaded}
          language={language}
          fillHeight
        />
      </Warehouse7ChartZoomModal>

      <Warehouse7ChartZoomModal
        open={expandedChart === "realtime_kw"}
        onClose={() => setExpandedChart(null)}
        title={isEn ? "Realtime Active Power (kW)" : "Grafik kW Realtime"}
        badge={live?.activePowerKw !== null && live?.activePowerKw !== undefined ? `LIVE • ${formatNum(live.activePowerKw, 2)} kW` : "PM293 • LIVE"}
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
        metaText={isEn ? "Minute history + 1s Socket.IO stream (PM293)" : "Historis per menit + stream Socket.IO 1 detik (PM293)"}
        headerExtra={renderRtWindowToggle()}
        language={language}
      >
        <Warehouse7RealtimeKwChart
          points={realtimeKwPoints}
          windowKey={rtWindow}
          isDark={isDark}
          loading={!loaded}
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
        metaText={
          todayKwh !== null
            ? `${isEn ? "Today Total" : "Total Hari Ini"}: ${formatNum(todayKwh, 2)} kWh`
            : undefined
        }
        headerExtra={renderEnergyBarToggle()}
        language={language}
      >
        <Warehouse7EnergyBarChart
          points={energyBarPoints24h}
          barMode={energyBarMode}
          isDark={isDark}
          loading={!loaded}
          language={language}
          fillHeight
        />
      </Warehouse7ChartZoomModal>

      <Warehouse7ChartZoomModal
        open={expandedChart === "run_hours"}
        onClose={() => setExpandedChart(null)}
        title={isEn ? "DW-3 Pump Run Hours per Day (1 Month)" : "Run Hours Pompa DW-3 per Hari (1 Bulan)"}
        badge={
          live?.pumpRunning
            ? "DW-3 • LIVE RUN"
            : liveRunHours
              ? `Total ${formatNum(dailyRunHoursModel.totalMonthHours, 2)} ${isEn ? "h" : "jam"}`
              : "DW-3 • PM293"
        }
        rangeLabel={`${isEn ? "Month" : "Bulan"}: ${runHoursMonth} (WIB)`}
        metaText={
          liveRunHours
            ? `${isEn ? "Today" : "Hari Ini"}: ${formatNum(liveRunHours.todayHours, 2)} ${isEn ? "h" : "jam"} (${formatRunSecondsHms(liveRunHours.todaySeconds, isEn)}) • ${dailyRunHoursModel.totalMonthCycles} ${isEn ? "cycles/mo" : "siklus/bln"}`
            : undefined
        }
        headerExtra={
          <input
            type="month"
            value={runHoursMonth}
            onChange={(e) => {
              const val = e.target.value;
              if (/^\d{4}-\d{2}$/.test(val)) setRunHoursMonth(val);
            }}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1 text-[11px] font-mono font-bold text-slate-900 dark:text-white focus:border-teal-500 focus:outline-none"
          />
        }
        language={language}
      >
        <WaterPumpRunHoursChart
          points={dailyRunHoursModel.points}
          monthIso={runHoursMonth}
          pumpRunning={Boolean(live?.pumpRunning)}
          isDark={isDark}
          loading={!loaded}
          language={language}
          totalMonthHours={dailyRunHoursModel.totalMonthHours}
          avgDailyHours={dailyRunHoursModel.avgDailyHours}
          totalMonthCycles={dailyRunHoursModel.totalMonthCycles}
          fillHeight
        />
      </Warehouse7ChartZoomModal>
    </div>
  );
}
