import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getJson } from "../../services/api.client";
import { getSocket } from "../../services/socket.service";
import { useConfigStore } from "../../store/config.store";
import { useSystemStore } from "../../store/system.store";
import { useTranslation } from "../../i18n/useTranslation";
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

interface Pm226Snapshot {
  status: boolean | null;
  voltAb: number | null;
  voltBc: number | null;
  voltCa: number | null;
  voltLl: number | null;
  voltAn: number | null;
  voltBn: number | null;
  voltCn: number | null;
  voltLn: number | null;
  currentA: number | null;
  currentB: number | null;
  currentC: number | null;
  activePowerKw: number | null;
  reactivePowerKvar: number | null;
  apparentPowerKva: number | null;
  powerFactor: number | null;
  frequency: number | null;
  thdVoltA: number | null;
  thdVoltB: number | null;
  thdVoltC: number | null;
  thdCurrentA: number | null;
  thdCurrentB: number | null;
  thdCurrentC: number | null;
  voltageUnbalance: number | null;
  currentUnbalance: number | null;
  activeEnergy: number | null;
  timestamp: string | null;
  loaded: boolean;
}

interface MinuteHistoryRow {
  date?: string;
  ts: number | string;
  time?: string;
  label: string;
  hour?: number;
  volt_ab: number | string | null;
  volt_bc: number | string | null;
  volt_ca: number | string | null;
  volt_rn: number | string | null;
  volt_sn: number | string | null;
  volt_tn: number | string | null;
  active_power_total: number | string | null;
}

interface HourlyHistoryRow {
  hour: number;
  label: string;
  active_power_total: number | string | null;
  volt_ab: number | string | null;
  volt_bc: number | string | null;
  volt_ca: number | string | null;
  volt_rn: number | string | null;
  volt_sn: number | string | null;
  volt_tn: number | string | null;
}

type RealtimeWindowKey = "1h" | "6h" | "24h";
type ExpandedChartKey = "voltage" | "realtime_kw" | "energy_bar" | null;

const INITIAL_PM226: Pm226Snapshot = {
  status: null,
  voltAb: null,
  voltBc: null,
  voltCa: null,
  voltLl: null,
  voltAn: null,
  voltBn: null,
  voltCn: null,
  voltLn: null,
  currentA: null,
  currentB: null,
  currentC: null,
  activePowerKw: null,
  reactivePowerKvar: null,
  apparentPowerKva: null,
  powerFactor: null,
  frequency: null,
  thdVoltA: null,
  thdVoltB: null,
  thdVoltC: null,
  thdCurrentA: null,
  thdCurrentB: null,
  thdCurrentC: null,
  voltageUnbalance: null,
  currentUnbalance: null,
  activeEnergy: null,
  timestamp: null,
  loaded: false
};

function toNum(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function decodePf(raw: unknown): number | null {
  const n = toNum(raw);
  if (n === null) return null;
  if (n > 1 && n <= 2) return Number((2 - n).toFixed(3));
  if (n < -1 && n >= -2) return Number(Math.abs(-2 - n).toFixed(3));
  if (Math.abs(n) <= 1) return Number(Math.abs(n).toFixed(3));
  return null;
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

function getWibNowParts(): {
  dateStr: string;
  monthStr: string;
  prevMonthStr: string;
  hour: number;
  minute: number;
  second: number;
  clockStr: string;
} {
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
  const sc = Number(get("second"));
  const pad = (n: number) => String(n).padStart(2, "0");

  const prevYr = mo === 1 ? yr - 1 : yr;
  const prevMo = mo === 1 ? 12 : mo - 1;

  return {
    dateStr: `${yr}-${pad(mo)}-${dy}`,
    monthStr: `${yr}-${pad(mo)}`,
    prevMonthStr: `${prevYr}-${pad(prevMo)}`,
    hour: hr,
    minute: mi,
    second: sc,
    clockStr: `${pad(hr)}:${pad(mi)}:${pad(sc)}`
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

function parsePm226Record(pm: any): Pm226Snapshot {
  const isOnline = pm.status !== undefined && pm.status !== null ? Boolean(pm.status) : null;
  const offline = isOnline === false;
  const voltAb = offline ? null : toNum(pm.volt_ab);
  const voltBc = offline ? null : toNum(pm.volt_bc);
  const voltCa = offline ? null : toNum(pm.volt_ca);
  const voltLlRaw = offline ? null : toNum(pm.volt_ll);
  const voltLl = voltLlRaw !== null && voltLlRaw >= 50 ? voltLlRaw : averageValid([voltAb, voltBc, voltCa]);

  const voltAn = offline ? null : toNum(pm.volt_an ?? pm.volt_rn);
  const voltBn = offline ? null : toNum(pm.volt_bn ?? pm.volt_sn);
  const voltCn = offline ? null : toNum(pm.volt_cn ?? pm.volt_tn);
  const voltLnRaw = offline ? null : toNum(pm.volt_ln);
  const voltLn = voltLnRaw !== null && voltLnRaw >= 30 ? voltLnRaw : averageValid([voltAn, voltBn, voltCn]);

  return {
    status: isOnline,
    voltAb,
    voltBc,
    voltCa,
    voltLl,
    voltAn,
    voltBn,
    voltCn,
    voltLn,
    currentA: offline ? null : toNum(pm.current_a),
    currentB: offline ? null : toNum(pm.current_b),
    currentC: offline ? null : toNum(pm.current_c),
    activePowerKw: offline ? null : toNum(pm.active_power_total),
    reactivePowerKvar: offline ? null : toNum(pm.reactive_power_total),
    apparentPowerKva: offline ? null : toNum(pm.apparent_power_total),
    powerFactor: offline ? null : decodePf(pm.power_factor),
    frequency: offline ? null : toNum(pm.frequency),
    thdVoltA: offline ? null : toNum(pm.thd_volt_a),
    thdVoltB: offline ? null : toNum(pm.thd_volt_b),
    thdVoltC: offline ? null : toNum(pm.thd_volt_c),
    thdCurrentA: offline ? null : toNum(pm.thd_current_a),
    thdCurrentB: offline ? null : toNum(pm.thd_current_b),
    thdCurrentC: offline ? null : toNum(pm.thd_current_c),
    voltageUnbalance: offline ? null : toNum(pm.voltage_unbalance),
    currentUnbalance: offline ? null : toNum(pm.current_unbalance),
    activeEnergy: toNum(pm.active_energy),
    timestamp: pm.t_stamp ? String(pm.t_stamp) : null,
    loaded: true
  };
}

const WINDOW_HOURS_MAP: Record<RealtimeWindowKey, number> = {
  "1h": 1,
  "6h": 6,
  "24h": 24
};

export default function Warehouse7Energy() {
  const { language } = useTranslation();
  const isEn = language === "en";
  const theme = useSystemStore((s) => s.theme);
  const { wbpRate, lwbpRate, fetchRates } = useConfigStore();
  const isDark = theme === "dark";

  // Live PM226 snapshot
  const [pm226, setPm226] = useState<Pm226Snapshot>(INITIAL_PM226);

  // Today's & Monthly Energy + Costs (from real electricity report & equipment-monthly APIs)
  const [todayKwh, setTodayKwh] = useState<number | null>(null);
  const [monthKwh, setMonthKwh] = useState<number | null>(null);
  const [todayCostRp, setTodayCostRp] = useState<number | null>(null);
  const [monthCostRp, setMonthCostRp] = useState<number | null>(null);
  const [hourlyReportMap, setHourlyReportMap] = useState<Record<number, number>>({});
  const [hourlyHistoryRows, setHourlyHistoryRows] = useState<HourlyHistoryRow[]>([]);

  // Last 24h minute-resolution rows (single fast indexed query feeds both 24h Voltage & 1H/6H/24H Realtime kW)
  const [minute24hRows, setMinute24hRows] = useState<MinuteHistoryRow[]>([]);
  const [voltageLoading, setVoltageLoading] = useState(true);
  const [energyLoading, setEnergyLoading] = useState(true);

  // Realtime kW line chart: instant 0ms window slicing over 24h minute history + live Socket.IO tail
  const [rtWindow, setRtWindow] = useState<RealtimeWindowKey>("1h");
  const [rtLiveTail, setRtLiveTail] = useState<Wh7RealtimeKwPoint[]>([]);
  const [rtLoading, setRtLoading] = useState(true);
  const lastLiveAppendMsRef = useRef<number>(0);

  // UI Toggles & Zoom Modal
  const [tableVoltMode, setTableVoltMode] = useState<"ll" | "ln">("ll");
  const [chartVoltMode, setChartVoltMode] = useState<"ll" | "ln">("ll");
  const [energyBarMode, setEnergyBarMode] = useState<"hourly" | "cumulative">("hourly");
  const [expandedChart, setExpandedChart] = useState<ExpandedChartKey>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  // Live WIB Clock
  const [wibClock, setWibClock] = useState<string>(() => {
    const now = new Date();
    return now.toLocaleString(isEn ? "en-US" : "id-ID", {
      timeZone: "Asia/Jakarta",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false
    });
  });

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

  const appendLiveKwPoint = useCallback((kw: number | null) => {
    if (kw === null || !Number.isFinite(kw)) return;
    const nowMs = Date.now();
    // Sample live Socket.IO points every 10s so 1H category X-axis stays cleanly proportional
    if (nowMs - lastLiveAppendMsRef.current < 10000) return;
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
      return next.length > 18 ? next.slice(next.length - 18) : next;
    });
  }, []);

  // 1. Live PM226 Snapshot
  const fetchPm226Live = useCallback(async () => {
    try {
      const res = await getJson<{ data: any[] }>(`/analytics/electricity/power-meters?group=ew22&_t=${Date.now()}`);
      if (Array.isArray(res?.data)) {
        const pm = res.data.find((p) => String(p?.pm_id || "").toUpperCase() === "PM226");
        if (pm) {
          const parsed = parsePm226Record(pm);
          setPm226(parsed);
          if (parsed.status !== false && parsed.activePowerKw !== null) {
            appendLiveKwPoint(parsed.activePowerKw);
          }
        }
      }
    } catch {
      // non-fatal
    }
  }, [appendLiveKwPoint]);

  // 2. Today's Minute Voltage + Hourly Energy & Monthly Totals
  const fetchDailyData = useCallback(async () => {
    const wib = getWibNowParts();
    const effLwbp = typeof lwbpRate === "number" && lwbpRate > 0 ? lwbpRate : 1035.78;
    const effWbp = typeof wbpRate === "number" && wbpRate > 0 ? wbpRate : 1553.67;

    const todayReportParams = new URLSearchParams({
      category: "energy",
      factory: "f2",
      tag: "pm226",
      machine: "PM226",
      granularity: "hour",
      startDate: wib.dateStr,
      endDate: wib.dateStr,
      _t: String(Date.now())
    });

    const monthReportParams = new URLSearchParams({
      category: "energy",
      factory: "f2",
      tag: "pm226",
      machine: "PM226",
      granularity: "hour",
      startDate: `${wib.monthStr}-01`,
      endDate: wib.dateStr,
      _t: String(Date.now())
    });

    const monthParams = new URLSearchParams({
      machine: "F2 WH-7",
      pmId: "PM226",
      configKey: "pm226",
      currentMonth: wib.monthStr,
      comparisonMonth: wib.prevMonthStr
    });

    const [minute24hRes, hourlyHistRes, todayReportRes, monthReportRes, monthRes] = await Promise.all([
      getJson<{ data?: MinuteHistoryRow[] }>(
        `/analytics/electricity/power-meters/PM226/history?resolution=minute&hours=24&_t=${Date.now()}`
      ).catch(() => null),
      getJson<{ data?: HourlyHistoryRow[] }>(
        `/analytics/electricity/power-meters/PM226/history?date=${encodeURIComponent(wib.dateStr)}&_t=${Date.now()}`
      ).catch(() => null),
      getJson<{ data?: Array<{ timestamp?: string; kwh: number | null }> }>(
        `/analytics/electricity/report?${todayReportParams.toString()}`
      ).catch(() => null),
      getJson<{ data?: Array<{ timestamp?: string; kwh: number | null }> }>(
        `/analytics/electricity/report?${monthReportParams.toString()}`
      ).catch(() => null),
      getJson<{ currentMonth?: { daily?: number[] } }>(
        `/analytics/electricity/equipment-monthly?${monthParams.toString()}`
      ).catch(() => null)
    ]);

    if (Array.isArray(minute24hRes?.data)) {
      setMinute24hRows(minute24hRes.data);
    }
    setVoltageLoading(false);
    setRtLoading(false);

    if (Array.isArray(hourlyHistRes?.data)) {
      setHourlyHistoryRows(hourlyHistRes.data);
    }

    if (Array.isArray(todayReportRes?.data)) {
      const hrMap: Record<number, number> = {};
      let sumKwh = 0;
      let sumCost = 0;
      let hasAny = false;
      for (const row of todayReportRes.data) {
        const val = toNum(row?.kwh);
        const hrMatch = /(\d{2}):/.exec(String(row?.timestamp || ""));
        const hr = hrMatch ? Number(hrMatch[1]) : -1;
        if (val !== null && val >= 0 && hr >= 0 && hr <= 23) {
          hrMap[hr] = Number(((hrMap[hr] ?? 0) + val).toFixed(2));
          if (val > 0) {
            hasAny = true;
            sumKwh += val;
            const isWbp = hr >= 17 && hr <= 21;
            sumCost += val * (isWbp ? effWbp : effLwbp);
          }
        }
      }
      setHourlyReportMap(hrMap);
      setTodayKwh(hasAny ? Number(sumKwh.toFixed(1)) : 0);
      setTodayCostRp(hasAny ? Math.round(sumCost) : 0);
    }
    setEnergyLoading(false);

    let calcMonthKwh: number | null = null;
    if (Array.isArray(monthRes?.currentMonth?.daily)) {
      const mTotal = monthRes.currentMonth.daily.reduce((acc, v) => {
        const n = toNum(v);
        return acc + (n !== null && n > 0 ? n : 0);
      }, 0);
      calcMonthKwh = Number(mTotal.toFixed(1));
      setMonthKwh(calcMonthKwh);
    }

    if (Array.isArray(monthReportRes?.data)) {
      let mSumCost = 0;
      let mHasAny = false;
      for (const row of monthReportRes.data) {
        const val = toNum(row?.kwh);
        if (val !== null && val > 0) {
          mHasAny = true;
          const hrMatch = /(\d{2}):/.exec(String(row?.timestamp || ""));
          const hr = hrMatch ? Number(hrMatch[1]) : 12;
          const isWbp = hr >= 17 && hr <= 21;
          mSumCost += val * (isWbp ? effWbp : effLwbp);
        }
      }
      if (mHasAny) {
        setMonthCostRp(Math.round(mSumCost));
      } else if (calcMonthKwh !== null) {
        setMonthCostRp(Math.round(calcMonthKwh * effLwbp));
      } else {
        setMonthCostRp(0);
      }
    } else if (calcMonthKwh !== null) {
      setMonthCostRp(Math.round(calcMonthKwh * effLwbp));
    }
  }, [lwbpRate, wbpRate]);

  // Subscriptions & Polling
  useEffect(() => {
    fetchPm226Live();
    const socket = getSocket();

    const handlePm226Socket = (payload: { groupId?: string; data?: any[] }) => {
      if (!payload || !Array.isArray(payload.data)) return;
      const pm = payload.data.find((p) => String(p?.pm_id || "").toUpperCase() === "PM226");
      if (!pm) return;
      const parsed = parsePm226Record(pm);
      setPm226(parsed);
      if (parsed.status !== false && parsed.activePowerKw !== null) {
        appendLiveKwPoint(parsed.activePowerKw);
      }
    };

    socket.on("electricity:ew22_live", handlePm226Socket);
    socket.on("electricity:pm_live_update", handlePm226Socket);

    const pmTimer = setInterval(fetchPm226Live, 3000);
    return () => {
      socket.off("electricity:ew22_live", handlePm226Socket);
      socket.off("electricity:pm_live_update", handlePm226Socket);
      clearInterval(pmTimer);
    };
  }, [fetchPm226Live, appendLiveKwPoint]);

  useEffect(() => {
    fetchDailyData();
    const iv = setInterval(fetchDailyData, 45000);
    return () => clearInterval(iv);
  }, [fetchDailyData]);

  const handleManualRefresh = useCallback(async () => {
    setIsRefreshing(true);
    await Promise.all([fetchPm226Live(), fetchDailyData()]);
    setIsRefreshing(false);
  }, [fetchPm226Live, fetchDailyData]);

  // Derived Power Quality Metrics (100% live from PM226)
  const currentAvg = useMemo(
    () => averageValid([pm226.currentA, pm226.currentB, pm226.currentC]),
    [pm226.currentA, pm226.currentB, pm226.currentC]
  );

  const thdiAvg = useMemo(
    () => averageValid([pm226.thdCurrentA, pm226.thdCurrentB, pm226.thdCurrentC]),
    [pm226.thdCurrentA, pm226.thdCurrentB, pm226.thdCurrentC]
  );

  const thdvAvg = useMemo(
    () => averageValid([pm226.thdVoltA, pm226.thdVoltB, pm226.thdVoltC]),
    [pm226.thdVoltA, pm226.thdVoltB, pm226.thdVoltC]
  );

  // Power Quality Standards Table (Flicker Pst & Plt removed; TDD kept as API Belum Tersedia)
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
        subLabel: fmtBreakdown(pm226.thdCurrentA, pm226.thdCurrentB, pm226.thdCurrentC),
        value: thdiAvg,
        standardText: "≤ 5 % (IEEE 519)",
        limit: 5,
        available: true
      },
      {
        key: "thdv",
        label: isEn ? "THDv (Voltage)" : "THDv (Tegangan)",
        subLabel: fmtBreakdown(pm226.thdVoltA, pm226.thdVoltB, pm226.thdVoltC),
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
        value: pm226.voltageUnbalance,
        standardText: "≤ 2 % (PUIL/IEC)",
        limit: 2,
        available: true
      },
      {
        key: "i_unbalance",
        label: isEn ? "Current Unbalance" : "Unbalance Arus",
        subLabel: null,
        value: pm226.currentUnbalance,
        standardText: "≤ 10 % (IEC)",
        limit: 10,
        available: true
      }
    ];
  }, [pm226, thdiAvg, thdvAvg, isEn]);

  const pqComplianceSummary = useMemo(() => {
    const liveRows = pqStandardsRows.filter((r) => r.available && r.value !== null);
    const passCount = liveRows.filter((r) => (r.value as number) <= r.limit).length;
    return { passCount, totalLive: liveRows.length };
  }, [pqStandardsRows]);

  // Chart 1: Fixed 24h Voltage Trend (00:00 – 23:59 in 15-min slots from today's minute telemetry + live overlay)
  const voltagePoints24h = useMemo<Wh7VoltagePoint[]>(() => {
    const wib = getWibNowParts();
    const currentSlotIdx = wib.hour * 4 + Math.floor(wib.minute / 15);
    const buckets = new Map<number, { v1: number[]; v2: number[]; v3: number[] }>();

    for (const row of minute24hRows) {
      if (row.date && row.date !== wib.dateStr) continue;
      const m = /^(\d{2}):(\d{2})/.exec(String(row.label || row.time || ""));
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

    // Fallback to hourly rows if minute table has any empty earlier hour
    for (const hRow of hourlyHistoryRows) {
      if (hRow.hour < 0 || hRow.hour > 23 || hRow.hour > wib.hour) continue;
      const baseSlot = hRow.hour * 4;
      if (!buckets.has(baseSlot)) {
        const a = toNum(chartVoltMode === "ll" ? hRow.volt_ab : hRow.volt_rn);
        const b = toNum(chartVoltMode === "ll" ? hRow.volt_bc : hRow.volt_sn);
        const c = toNum(chartVoltMode === "ll" ? hRow.volt_ca : hRow.volt_tn);
        if (a !== null || b !== null || c !== null) {
          buckets.set(baseSlot, {
            v1: a !== null && a > 30 ? [a] : [],
            v2: b !== null && b > 30 ? [b] : [],
            v3: c !== null && c > 30 ? [c] : []
          });
        }
      }
    }

    // Overlay current live voltage into current slot
    if (pm226.status !== false) {
      const la = chartVoltMode === "ll" ? pm226.voltAb : pm226.voltAn;
      const lb = chartVoltMode === "ll" ? pm226.voltBc : pm226.voltBn;
      const lc = chartVoltMode === "ll" ? pm226.voltCa : pm226.voltCn;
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
  }, [minute24hRows, hourlyHistoryRows, chartVoltMode, pm226]);

  // Chart 2: Instant 0ms Windowed Realtime kW Points (1H = 1-min + live tail | 6H = 3-min + live | 24H = 10-min + live)
  const realtimeKwPoints = useMemo<Wh7RealtimeKwPoint[]>(() => {
    const windowHours = WINDOW_HOURS_MAP[rtWindow];
    const windowMs = windowHours * 3600 * 1000;
    const nowMs = Date.now();
    const cutoff = nowMs - windowMs;
    const wibToday = getWibNowParts().dateStr;

    const bucketMin = rtWindow === "1h" ? 1 : rtWindow === "6h" ? 3 : 10;
    const bucketMs = bucketMin * 60 * 1000;
    const bucketMap = new Map<number, { sumKw: number; count: number; latestTs: number; dateStr?: string }>();

    for (const row of minute24hRows) {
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

    // On 1H keep up to 6 live 10s tail points; on 6H & 24H append only the single latest live point so axis stays evenly scaled
    const liveNew = rtLiveTail.filter((p) => p.ts >= cutoff && p.ts > lastBaseTs);
    let tailToAppend: Wh7RealtimeKwPoint[] = [];
    if (rtWindow === "1h") {
      tailToAppend = liveNew.slice(-6);
    } else if (liveNew.length > 0) {
      tailToAppend = [liveNew[liveNew.length - 1]];
    } else if (pm226.status !== false && pm226.activePowerKw !== null && nowMs > lastBaseTs) {
      tailToAppend = [
        {
          ts: nowMs,
          label: formatWibTimeLabel(nowMs, true),
          fullLabel: formatWibFullLabel(nowMs),
          kw: Number(pm226.activePowerKw.toFixed(2))
        }
      ];
    }

    const combined = [...basePoints, ...tailToAppend];
    if (combined.length === 0 && pm226.status !== false && pm226.activePowerKw !== null) {
      return [
        {
          ts: nowMs,
          label: formatWibTimeLabel(nowMs, true),
          fullLabel: formatWibFullLabel(nowMs),
          kw: Number(pm226.activePowerKw.toFixed(2))
        }
      ];
    }
    return combined;
  }, [minute24hRows, rtLiveTail, rtWindow, pm226.status, pm226.activePowerKw]);

  // Chart 3: Fixed 24h Energy Bar Chart (00:00 – 23:00, Hourly & Cumulative kWh)
  const energyBarPoints24h = useMemo<Wh7HourlyEnergyBarPoint[]>(() => {
    const wib = getWibNowParts();
    const effLwbp = typeof lwbpRate === "number" && lwbpRate > 0 ? lwbpRate : 1035.78;
    const effWbp = typeof wbpRate === "number" && wbpRate > 0 ? wbpRate : 1553.67;

    const avgKwByHour = new Map<number, number>();
    for (const r of hourlyHistoryRows) {
      const kw = toNum(r.active_power_total);
      if (kw !== null && r.hour >= 0 && r.hour <= 23) {
        avgKwByHour.set(r.hour, kw);
      }
    }

    let runningCum = 0;
    const result: Wh7HourlyEnergyBarPoint[] = [];
    for (let hr = 0; hr < 24; hr++) {
      const lbl = `${String(hr).padStart(2, "0")}:00`;
      const isFuture = hr > wib.hour;
      const isWbp = hr >= 17 && hr <= 21;
      const kwhRaw = !isFuture && hourlyReportMap[hr] !== undefined ? hourlyReportMap[hr] : null;
      if (kwhRaw !== null && kwhRaw > 0) {
        runningCum += kwhRaw;
      }
      const avgKw = !isFuture ? (avgKwByHour.get(hr) ?? (hr === wib.hour ? pm226.activePowerKw : null)) : null;
      const costRp = kwhRaw !== null ? kwhRaw * (isWbp ? effWbp : effLwbp) : null;

      result.push({
        hour: hr,
        label: lbl,
        fullLabel: `${wib.dateStr} • ${lbl} – ${String(hr).padStart(2, "0")}:59 WIB`,
        hourlyKwh: kwhRaw,
        cumulativeKwh: !isFuture && (runningCum > 0 || kwhRaw !== null) ? Number(runningCum.toFixed(1)) : null,
        avgKw,
        costRp,
        isWbp,
        isCurrentHour: hr === wib.hour
      });
    }
    return result;
  }, [hourlyReportMap, hourlyHistoryRows, lwbpRate, wbpRate, pm226.activePowerKw]);

  const isOnline = pm226.status === true;
  const isOffline = pm226.status === false;

  const pfColorCls =
    pm226.powerFactor === null
      ? "text-slate-400"
      : pm226.powerFactor >= 0.95
      ? "text-emerald-600 dark:text-emerald-400"
      : pm226.powerFactor >= 0.85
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

  const renderVoltModeToggle = (
    mode: "ll" | "ln",
    onChange: (next: "ll" | "ln") => void
  ) => (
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
    const vR = isLl ? pm226.voltAb : pm226.voltAn;
    const vS = isLl ? pm226.voltBc : pm226.voltBn;
    const vT = isLl ? pm226.voltCa : pm226.voltCn;
    const vAvg = isLl ? pm226.voltLl : pm226.voltLn;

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
        r: formatNum(pm226.currentA, 1),
        s: formatNum(pm226.currentB, 1),
        t: formatNum(pm226.currentC, 1),
        avg: formatNum(currentAvg, 1),
        highlight: null
      },
      {
        key: "active_power",
        label: "Active Power (kW)",
        r: "—",
        s: "—",
        t: "—",
        avg: formatNum(pm226.activePowerKw, 1),
        highlight: "emerald" as const
      },
      {
        key: "reactive_power",
        label: "Reactive Power (kVAR)",
        r: "—",
        s: "—",
        t: "—",
        avg: formatNum(pm226.reactivePowerKvar, 1),
        highlight: null
      },
      {
        key: "apparent_power",
        label: "Apparent Power (kVA)",
        r: "—",
        s: "—",
        t: "—",
        avg: formatNum(pm226.apparentPowerKva, 1),
        highlight: null
      },
      {
        key: "power_factor",
        label: "Power Factor (PF)",
        r: "—",
        s: "—",
        t: "—",
        avg: formatNum(pm226.powerFactor, 2),
        highlight: "pf" as const
      },
      {
        key: "frequency",
        label: "Frequency (Hz)",
        r: formatNum(pm226.frequency, 2),
        s: formatNum(pm226.frequency, 2),
        t: formatNum(pm226.frequency, 2),
        avg: formatNum(pm226.frequency, 2),
        highlight: null
      }
    ];
  }, [pm226, currentAvg, tableVoltMode]);

  return (
    <div className="space-y-4 pb-6">
      {/* Row 0: Header Banner & Live PM226 Status */}
      <div className="rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 px-4 py-3 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm sm:text-base font-extrabold text-[#002b5c] dark:text-slate-100 tracking-tight">
              {isEn
                ? "Power Quality & Energy Monitoring — Warehouse 7 (WH-7)"
                : "Monitoring Kualitas Daya & Energi — Warehouse 7 (WH-7)"}
            </h2>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-[#e8f3ff] dark:bg-sky-500/15 text-[#1f6fb5] dark:text-sky-300 border border-[#acd3ff] dark:border-sky-500/30 font-mono">
              PM226 • F2 WH-7
            </span>
          </div>
          <p className="text-[11px] font-medium text-[#47729f] dark:text-slate-400 mt-0.5">
            {isEn
              ? "Real-time power quality parameters, IEEE 519 / IEC standard compliance, and 24-hour load & energy telemetry."
              : "Parameter kualitas daya real-time, kepatuhan standar IEEE 519 / IEC, serta tren beban & konsumsi energi 24 jam."}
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
            {isOnline ? "LIVE • PM226" : isOffline ? "OFFLINE • PM226" : isEn ? "Connecting..." : "Menghubungkan..."}
          </span>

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

      {/* Row 1: 6 Live KPI Cards (Energy Intensity removed per user choice) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
        {/* 1. Daya Aktif */}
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
              {formatNum(pm226.activePowerKw, 1)}{" "}
              <span className="text-xs font-bold text-[#47729f] dark:text-slate-400">kW</span>
            </div>
          </div>
        </div>

        {/* 2. Energi Hari Ini */}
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
              {formatNum(todayKwh, 1)}{" "}
              <span className="text-xs font-bold text-[#47729f] dark:text-slate-400">kWh</span>
            </div>
          </div>
        </div>

        {/* 3. Energi Bulan Ini */}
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
              {formatNum(monthKwh, 1)}{" "}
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
              {formatNum(pm226.powerFactor, 2)}
            </div>
          </div>
        </div>

        {/* 5. Biaya Energi Hari Ini */}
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
              {todayCostRp !== null ? `Rp ${todayCostRp.toLocaleString("id-ID")}` : "—"}
            </div>
          </div>
        </div>

        {/* 6. Biaya Energi Bulan Ini */}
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
              {monthCostRp !== null ? `Rp ${monthCostRp.toLocaleString("id-ID")}` : "—"}
            </div>
          </div>
        </div>
      </div>

      {/* Row 2: Parameter Power Quality – Incoming MDP & Ringkasan Kualitas Daya (vs Standar) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* Card A: Parameter Power Quality - Incoming MDP */}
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
                    ? "Power Quality Parameters – Incoming MDP (WH-7)"
                    : "Parameter Power Quality – Incoming MDP (WH-7)"}
                </h3>
              </div>
            </div>

            {renderVoltModeToggle(tableVoltMode, setTableVoltMode)}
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
                      pm226.powerFactor === null
                        ? "bg-slate-100 dark:bg-slate-800 text-slate-500"
                        : pm226.powerFactor >= 0.95
                        ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30"
                        : pm226.powerFactor >= 0.85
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
                ? "* Active, Reactive, Apparent Power & PF are reported by PM226 as 3-phase totals (per-phase registers unavailable)."
                : "* Daya Aktif, Reaktif, Semu & PF dikirim PM226 sebagai total 3-fasa (register per-fasa tidak tersedia)."}
            </p>
          </div>
        </div>

        {/* Card B: Ringkasan Kualitas Daya (vs Standar) — Flicker Pst & Plt removed; TDD kept as API Belum Tersedia */}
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

            <p className="mt-2.5 text-[10.5px] font-medium text-[#47729f] dark:text-slate-500">
              {isEn
                ? "* Evaluated in real time against IEEE 519 & PUIL/IEC power quality limits."
                : "* Dievaluasi real-time berdasarkan batas standar kualitas daya IEEE 519 & PUIL/IEC."}
            </p>
          </div>
        </div>
      </div>

      {/* Row 3: 3 Chart Cards (Voltage 24h | Realtime kW Line | Energy 24h Bar) */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Chart 1: Tren Tegangan (24 Jam) */}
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
              loading={voltageLoading}
              language={language}
            />
          </div>
        </div>

        {/* Chart 2: Grafik kW Realtime (Line Chart — replaces Tren THDi 24 Jam) */}
        <div className="rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f4f9ff]/70 dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0" />
              <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                {isEn ? "Realtime kW Chart" : "Grafik kW Realtime"}
              </h3>
              {pm226.activePowerKw !== null && (
                <span className="px-2 py-0.5 rounded-md text-[10.5px] font-mono font-extrabold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 shrink-0">
                  {formatNum(pm226.activePowerKw, 1)} kW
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
              loading={rtLoading}
              language={language}
            />
          </div>
        </div>

        {/* Chart 3: Tren Daya & Energi (24 Jam) — Bar Chart ONLY with Hourly / Cumulative toggle */}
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
              loading={energyLoading}
              language={language}
            />
          </div>
        </div>
      </div>

      {/* Full-Screen Chart Zoom Modals */}
      <Warehouse7ChartZoomModal
        open={expandedChart === "voltage"}
        onClose={() => setExpandedChart(null)}
        title={isEn ? "Voltage Trend (24 Hours)" : "Tren Tegangan (24 Jam)"}
        badge={`PM226 • ${chartVoltMode === "ll" ? "380V (L-L)" : "220V (L-N)"}`}
        rangeLabel={isEn ? "Range: Today (00:00 – 23:59 WIB)" : "Rentang: Hari Ini (00:00 – 23:59 WIB)"}
        metaText={isEn ? "15-minute resolution + live overlay" : "Resolusi 15 menit + overlay real-time"}
        headerExtra={renderVoltModeToggle(chartVoltMode, setChartVoltMode)}
        language={language}
      >
        <Warehouse7VoltageTrendChart
          points={voltagePoints24h}
          mode={chartVoltMode}
          isDark={isDark}
          loading={voltageLoading}
          language={language}
          fillHeight
        />
      </Warehouse7ChartZoomModal>

      <Warehouse7ChartZoomModal
        open={expandedChart === "realtime_kw"}
        onClose={() => setExpandedChart(null)}
        title={isEn ? "Realtime Active Power (kW)" : "Grafik kW Realtime"}
        badge={pm226.activePowerKw !== null ? `LIVE • ${formatNum(pm226.activePowerKw, 1)} kW` : "PM226 • LIVE"}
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
        metaText={isEn ? "Minute history + live Socket.IO stream" : "Historis per menit + stream Socket.IO live"}
        headerExtra={renderRtWindowToggle()}
        language={language}
      >
        <Warehouse7RealtimeKwChart
          points={realtimeKwPoints}
          windowKey={rtWindow}
          isDark={isDark}
          loading={rtLoading}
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
            ? `${isEn ? "Today Total" : "Total Hari Ini"}: ${formatNum(todayKwh, 1)} kWh`
            : undefined
        }
        headerExtra={renderEnergyBarToggle()}
        language={language}
      >
        <Warehouse7EnergyBarChart
          points={energyBarPoints24h}
          barMode={energyBarMode}
          isDark={isDark}
          loading={energyLoading}
          language={language}
          fillHeight
        />
      </Warehouse7ChartZoomModal>
    </div>
  );
}
