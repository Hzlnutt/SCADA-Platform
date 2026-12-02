import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { getJson, putJson } from "../../services/api.client";
import { getSocket } from "../../services/socket.service";
import { useAuthStore } from "../../store/auth.store";
import { useConfigStore } from "../../store/config.store";
import { useSystemStore } from "../../store/system.store";
import { useTranslation } from "../../i18n/useTranslation";
import type { Warehouse7TrendPayload } from "../../components/warehouse/Warehouse7LineChart";
import Warehouse7FloorPlan from "../../components/warehouse/Warehouse7FloorPlan";
import Warehouse7SimpleTrendChart from "../../components/warehouse/Warehouse7SimpleTrendChart";
import Warehouse7AlarmToast, { type Warehouse7AlarmToastData } from "../../components/warehouse/Warehouse7AlarmToast";
import {
  requestWarehouseNotificationPermission,
  setWarehouseAlarmMuted,
  triggerWarehouseAlarmAudio,
  unlockWarehouseAudio,
  type WarehouseAlarmViolation
} from "../../utils/warehouseAlarmAudio";

interface Wh7Device {
  deviceId: string;
  nmBaris?: string;
  noRaking?: number | null;
  noComp?: number | null;
  shortLocation: string;
  fullLocation: string;
  sensorTag: string;
  suhu: number | null;
  humi: number | null;
  baterai: number | null;
  lastSeen: string | null;
  isOnline: boolean;
  status: "normal" | "warning" | "critical" | "offline";
  breachType: "high" | "low" | null;
}

interface Wh7OverviewResponse {
  unitId: string;
  configured: boolean;
  connected: boolean;
  connectionError: string | null;
  lastPollAt: string | null;
  avgTemp: number | null;
  avgHumi: number | null;
  deltaFromPrevious: number | null;
  onlineCount: number;
  totalDevices: number;
  limits: { minTemp: number; maxTemp: number };
  devices: Wh7Device[];
  activeAlarms: Array<{
    alarmKey: string;
    deviceId: string;
    location: string;
    suhu: number;
    threshold: number;
    direction: "high" | "low";
    message: string;
    ts: string;
  }>;
}

interface Pm226LiveState {
  status: boolean | null;
  activePowerKw: number | null;
  powerFactor: number | null;
  voltageLl: number | null;
  loaded: boolean;
}

interface AlarmHistoryItem {
  id: string;
  message: string;
  severity: string;
  status: string;
  lastTs: string;
}

const API_UNAVAILABLE_ID = "API Belum Tersedia";
const API_UNAVAILABLE_EN = "API Unavailable";

function getTodayDateStr(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function getCurrentMonthStr(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function getPrevMonthStr(): string {
  const d = new Date();
  const y = d.getMonth() === 0 ? d.getFullYear() - 1 : d.getFullYear();
  const m = d.getMonth() === 0 ? 12 : d.getMonth();
  return `${y}-${String(m).padStart(2, "0")}`;
}

function decodePf(val: number | null | undefined): number | null {
  if (val === null || val === undefined || isNaN(Number(val))) return null;
  let pf = Number(val);
  if (Math.abs(pf) > 2.0) return null;
  if (pf > 1.0 && pf <= 2.0) pf = 2.0 - pf;
  else if (pf < -1.0 && pf >= -2.0) pf = -2.0 - pf;
  pf = Math.abs(pf);
  if (pf > 1.0) pf = 1.0;
  return Number(pf.toFixed(3));
}

function formatNumId(val: number, decimals = 1): string {
  return (Number(val) || 0).toLocaleString("id-ID", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  });
}

function formatCurrencyRp(val: number): string {
  return `Rp ${Math.round(Number(val) || 0).toLocaleString("id-ID")}`;
}

function formatRelativeTime(iso: string | null, language: "id" | "en"): string {
  if (!iso) return "—";
  const ms = Date.now() - new Date(iso).getTime();
  if (isNaN(ms) || ms < 0) return language === "en" ? "Just now" : "Baru saja";
  const mins = Math.floor(ms / 60000);
  if (mins < 1) {
    const secs = Math.max(1, Math.floor(ms / 1000));
    return language === "en" ? `${secs}s ago` : `${secs} dtk lalu`;
  }
  if (mins < 60) return language === "en" ? `${mins}m ago` : `${mins} mnt lalu`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return language === "en" ? `${hrs}h ago` : `${hrs} jam lalu`;
  const days = Math.floor(hrs / 24);
  return language === "en" ? `${days}d ago` : `${days} hr lalu`;
}

function formatShortWibTimestamp(iso: string | null, language: "id" | "en"): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleString(language === "en" ? "en-US" : "id-ID", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });
}

function BatteryIndicator({ level }: { level: number | null }) {
  if (level === null || level === undefined) {
    return (
      <span className="inline-flex items-center gap-1.5 text-slate-400">
        <svg className="w-5 h-4" viewBox="0 0 24 14" fill="none" stroke="currentColor" strokeWidth="1.8">
          <rect x="1" y="2" width="19" height="10" rx="2" />
          <path d="M21 5v4" strokeLinecap="round" />
        </svg>
        <span>—</span>
      </span>
    );
  }

  const isLow = level < 20;
  const colorClass = isLow
    ? "text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-500/25 px-2 py-0.5 rounded-md font-extrabold"
    : "text-emerald-600 dark:text-emerald-400 font-bold";
  const fillWidth = Math.max(2, Math.min(15, Math.round((level / 100) * 15)));

  return (
    <span className={`inline-flex items-center gap-1.5 ${colorClass}`}>
      <svg className="w-5 h-4 shrink-0" viewBox="0 0 24 14" fill="none">
        <rect x="1" y="2" width="19" height="10" rx="2" stroke="currentColor" strokeWidth="1.8" />
        <path d="M21.5 5v4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        <rect x="3" y="4" width={fillWidth} height="6" rx="1" fill="currentColor" />
      </svg>
      <span className="font-mono">{level}%</span>
    </span>
  );
}

/**
 * Clean isometric technical SVG visual for the AHU Unit card
 */
function AhuUnitIllustration({
  isDark,
  state
}: {
  isDark: boolean;
  state: "running" | "standby" | "offline";
}) {
  const accent = state === "running" ? "#10b981" : state === "standby" ? "#f59e0b" : "#ef4444";
  const bodyFill = isDark ? "#1e293b" : "#eaf3fc";
  const bodyTop = isDark ? "#334155" : "#d4e8fb";
  const bodySide = isDark ? "#0f172a" : "#c4dff9";
  const stroke = isDark ? "#475569" : "#7cb2e8";

  return (
    <svg viewBox="0 0 180 86" className="w-full max-w-[165px] h-auto shrink-0" aria-hidden="true">
      {/* Main AHU Housing Box */}
      <polygon points="36,24 144,14 166,22 58,32" fill={bodyTop} stroke={stroke} strokeWidth="1.2" />
      <polygon points="58,32 166,22 166,64 58,74" fill={bodyFill} stroke={stroke} strokeWidth="1.2" />
      <polygon points="36,24 58,32 58,74 36,64" fill={bodySide} stroke={stroke} strokeWidth="1.2" />
      {/* Inlet Duct Collar */}
      <polygon points="14,38 36,34 36,56 14,58" fill={bodyTop} stroke={stroke} strokeWidth="1.2" />
      <line x1="20" y1="43" x2="32" y2="41" stroke={stroke} strokeWidth="1" />
      <line x1="20" y1="48" x2="32" y2="46" stroke={stroke} strokeWidth="1" />
      <line x1="20" y1="53" x2="32" y2="51" stroke={stroke} strokeWidth="1" />
      {/* Service Doors & Inspection Windows */}
      {[72, 102, 132].map((x, idx) => (
        <g key={x}>
          <rect
            x={x}
            y={35 - idx * 3}
            width="23"
            height="32"
            rx="2"
            fill={isDark ? "#0f172a" : "#ffffff"}
            stroke={stroke}
            strokeWidth="1"
          />
          <rect
            x={x + 5}
            y={41 - idx * 3}
            width="13"
            height="10"
            rx="1.5"
            fill={isDark ? "#1e3a5f" : "#dbeafe"}
            stroke={stroke}
            strokeWidth="0.8"
          />
          <circle cx={x + 19} cy={57 - idx * 3} r="1.4" fill={stroke} />
        </g>
      ))}
      {/* Fan Status Indicator Lamp */}
      <circle cx="47" cy="48" r="5" fill={accent} opacity="0.22" />
      <circle cx="47" cy="48" r="3" fill={accent} />
      {/* Base Skids */}
      <line x1="34" y1="67" x2="58" y2="77" stroke={stroke} strokeWidth="2.5" strokeLinecap="round" />
      <line x1="58" y1="77" x2="168" y2="67" stroke={stroke} strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}

export default function Warehouse7Dashboard() {
  const theme = useSystemStore((state) => state.theme);
  const isDark = theme === "dark";
  const userId = useAuthStore((state) => state.user?.id ?? "");
  const { wbpRate, lwbpRate, fetchRates } = useConfigStore();
  const { t, language } = useTranslation();

  const apiUnavailableLabel = language === "en" ? API_UNAVAILABLE_EN : API_UNAVAILABLE_ID;

  const [overview, setOverview] = useState<Wh7OverviewResponse | null>(null);
  const [trend24h, setTrend24h] = useState<Warehouse7TrendPayload | null>(null);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null);

  // PM226 (F2 WH-7) Real-time Power & Energy states
  const [pm226Live, setPm226Live] = useState<Pm226LiveState>({
    status: null,
    activePowerKw: null,
    powerFactor: null,
    voltageLl: null,
    loaded: false
  });
  const [todayKwh, setTodayKwh] = useState<number | null>(null);
  const [todayCostRp, setTodayCostRp] = useState<number | null>(null);
  const [monthKwh, setMonthKwh] = useState<number | null>(null);

  // Monthly Alarm Summary for WH-7
  const [monthAlarmCount, setMonthAlarmCount] = useState<number>(0);
  const [lastAlarmTs, setLastAlarmTs] = useState<string | null>(null);

  // Sensor Cards search & filter state
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<
    "all" | "critical" | "warning" | "offline" | "low_battery"
  >("all");

  // Per-account alarm audio/notification toggle
  const prefVersionRef = useRef(0);
  const [alarmEnabled, setAlarmEnabled] = useState<boolean>(() => {
    if (typeof window === "undefined" || !userId) return false;
    return window.localStorage.getItem(`scada.wh7.alarm_enabled.${userId}`) === "true";
  });
  const muted = !alarmEnabled;
  const [alarmToast, setAlarmToast] = useState<Warehouse7AlarmToastData | null>(null);

  // Ensure electricity tariffs are loaded for cost calculation
  useEffect(() => {
    fetchRates().catch(() => {});
  }, [fetchRates]);

  // Synchronize per-account alarm preference across refresh/relogin
  useEffect(() => {
    const versionAtStart = ++prefVersionRef.current;
    if (!userId) {
      setAlarmEnabled(false);
      setWarehouseAlarmMuted(true);
      return;
    }

    const cacheKey = `scada.wh7.alarm_enabled.${userId}`;
    const cachedEnabled =
      typeof window !== "undefined" && window.localStorage.getItem(cacheKey) === "true";
    setAlarmEnabled(cachedEnabled);
    setWarehouseAlarmMuted(!cachedEnabled);

    getJson<{ success: boolean; alarmEnabled: boolean }>("/warehouse/wh7/alarm-preference")
      .then((res) => {
        if (prefVersionRef.current !== versionAtStart) return;
        const dbEnabled = Boolean(res?.alarmEnabled);
        setAlarmEnabled(dbEnabled);
        setWarehouseAlarmMuted(!dbEnabled);
        if (typeof window !== "undefined") {
          window.localStorage.setItem(cacheKey, String(dbEnabled));
        }
      })
      .catch(() => {});
  }, [userId]);

  useEffect(() => {
    if (!alarmEnabled) return;
    const handleUnlock = () => {
      unlockWarehouseAudio();
    };
    window.addEventListener("pointerdown", handleUnlock, { once: true, passive: true });
    window.addEventListener("keydown", handleUnlock, { once: true, passive: true });
    return () => {
      window.removeEventListener("pointerdown", handleUnlock);
      window.removeEventListener("keydown", handleUnlock);
    };
  }, [alarmEnabled]);

  const [wibClock, setWibClock] = useState<string>(() =>
    new Date().toLocaleString(language === "en" ? "en-US" : "id-ID", {
      timeZone: "Asia/Jakarta",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    })
  );

  useEffect(() => {
    const updateClock = () => {
      setWibClock(
        new Date().toLocaleString(language === "en" ? "en-US" : "id-ID", {
          timeZone: "Asia/Jakarta",
          day: "2-digit",
          month: "short",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false
        })
      );
    };
    updateClock();
    const timer = setInterval(updateClock, 15000);
    return () => clearInterval(timer);
  }, [language]);

  // 1. Live Warehouse 7 Sensor Overview + 24h Trend
  const fetchOverview = useCallback(async () => {
    try {
      const res = await getJson<{ success: boolean; data: Wh7OverviewResponse }>("/warehouse/wh7/overview");
      if (res?.data) setOverview(res.data);
    } catch {
      // keep existing state cleanly
    }
  }, []);

  const fetchTrend24h = useCallback(async () => {
    try {
      const res = await getJson<{ success: boolean; data: Warehouse7TrendPayload }>(
        "/warehouse/wh7/trend?filter=1d&deviceMode=all"
      );
      if (res?.data) setTrend24h(res.data);
    } catch {
      // zero dummy fallback
    }
  }, []);

  // 2. Live PM226 Power Meter (Active Power kW, PF, Status)
  const fetchPm226Live = useCallback(async () => {
    try {
      const res = await getJson<{ data: any[] }>(`/analytics/electricity/power-meters?group=ew22&_t=${Date.now()}`);
      if (Array.isArray(res?.data)) {
        const pm = res.data.find((p) => String(p?.pm_id || "").toUpperCase() === "PM226");
        if (pm) {
          const isOnline = pm.status !== undefined && pm.status !== null ? Boolean(pm.status) : null;
          setPm226Live({
            status: isOnline,
            activePowerKw:
              isOnline === false
                ? null
                : pm.active_power_total !== null && pm.active_power_total !== undefined
                ? Number(Number(pm.active_power_total).toFixed(1))
                : null,
            powerFactor: isOnline === false ? null : decodePf(pm.power_factor),
            voltageLl:
              isOnline === false
                ? null
                : pm.volt_ll !== null && pm.volt_ll !== undefined
                ? Number(Number(pm.volt_ll).toFixed(1))
                : null,
            loaded: true
          });
        }
      }
    } catch {
      // non-fatal
    }
  }, []);

  // 3. PM226 Today Energy (kWh & Estimated Cost) + Current Month Energy (kWh)
  const fetchWh7Energy = useCallback(async () => {
    const todayStr = getTodayDateStr();
    const currMonth = getCurrentMonthStr();
    const prevMonth = getPrevMonthStr();
    const effLwbp = typeof lwbpRate === "number" && lwbpRate > 0 ? lwbpRate : 1035.78;
    const effWbp = typeof wbpRate === "number" && wbpRate > 0 ? wbpRate : 1553.67;

    try {
      const todayParams = new URLSearchParams({
        category: "energy",
        factory: "f2",
        tag: "pm226",
        machine: "PM226",
        granularity: "hour",
        startDate: todayStr,
        endDate: todayStr
      });
      const monthParams = new URLSearchParams({
        machine: "F2 WH-7",
        pmId: "PM226",
        configKey: "pm226",
        currentMonth: currMonth,
        comparisonMonth: prevMonth
      });

      const [todayRes, monthRes] = await Promise.all([
        getJson<{ data: Array<{ timestamp?: string; kwh: number | null }> }>(
          `/analytics/electricity/report?${todayParams.toString()}`
        ).catch(() => null),
        getJson<{ currentMonth?: { daily?: number[] } }>(
          `/analytics/electricity/equipment-monthly?${monthParams.toString()}`
        ).catch(() => null)
      ]);

      if (todayRes && Array.isArray(todayRes.data)) {
        let sumKwh = 0;
        let sumCost = 0;
        let hasAny = false;
        for (const row of todayRes.data) {
          const val = row?.kwh !== null && row?.kwh !== undefined ? Number(row.kwh) : 0;
          if (Number.isFinite(val) && val > 0) {
            hasAny = true;
            sumKwh += val;
            const hrMatch = /(\d{2}):/.exec(String(row.timestamp || ""));
            const hr = hrMatch ? Number(hrMatch[1]) : 12;
            const isWbp = hr >= 17 && hr <= 21;
            sumCost += val * (isWbp ? effWbp : effLwbp);
          }
        }
        setTodayKwh(hasAny ? Number(sumKwh.toFixed(1)) : 0);
        setTodayCostRp(hasAny ? Math.round(sumCost) : 0);
      }

      if (monthRes?.currentMonth?.daily && Array.isArray(monthRes.currentMonth.daily)) {
        const mTotal = monthRes.currentMonth.daily.reduce(
          (acc, v) => acc + (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0),
          0
        );
        setMonthKwh(Number(mTotal.toFixed(1)));
      }
    } catch {
      // non-fatal
    }
  }, [lwbpRate, wbpRate]);

  // 4. WH-7 Alarm History Summary (Monthly Count & Last Alarm Timestamp)
  const fetchAlarmSummary = useCallback(async () => {
    try {
      const res = await getJson<{ data: AlarmHistoryItem[] }>("/alarms/history?unit=hvac-wh-7&limit=300");
      if (Array.isArray(res?.data)) {
        const currMonthPrefix = getCurrentMonthStr();
        const monthlyRows = res.data.filter((item) => {
          if (!item?.lastTs) return false;
          const d = new Date(item.lastTs);
          if (isNaN(d.getTime())) return false;
          const wibStr = d.toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" }); // YYYY-MM-DD
          return wibStr.startsWith(currMonthPrefix);
        });
        setMonthAlarmCount(monthlyRows.length);
        setLastAlarmTs(res.data[0]?.lastTs || null);
      }
    } catch {
      // non-fatal
    }
  }, []);

  // Subscriptions & Polling Intervals
  useEffect(() => {
    fetchOverview();
    fetchPm226Live();
    fetchAlarmSummary();

    const socket = getSocket();

    const handleWh7Live = (payload: Wh7OverviewResponse) => {
      if (payload) setOverview(payload);
    };

    const handleWh7Alarm = async (payload: { alarms?: WarehouseAlarmViolation[] }) => {
      if (!payload?.alarms || payload.alarms.length === 0) return;
      fetchAlarmSummary();
      const res = await triggerWarehouseAlarmAudio(payload.alarms, language);
      if (res.played && res.message) {
        setAlarmToast({ id: Date.now(), title: res.title, message: res.message, durationMs: 12000 });
      }
    };

    const handlePm226Socket = (payload: { groupId?: string; data?: any[] }) => {
      if (!payload || !Array.isArray(payload.data)) return;
      const pm = payload.data.find((p) => String(p?.pm_id || "").toUpperCase() === "PM226");
      if (!pm) return;
      const isOnline = pm.status !== undefined && pm.status !== null ? Boolean(pm.status) : null;
      setPm226Live({
        status: isOnline,
        activePowerKw:
          isOnline === false
            ? null
            : pm.active_power_total !== null && pm.active_power_total !== undefined
            ? Number(Number(pm.active_power_total).toFixed(1))
            : null,
        powerFactor: isOnline === false ? null : decodePf(pm.power_factor),
        voltageLl:
          isOnline === false
            ? null
            : pm.volt_ll !== null && pm.volt_ll !== undefined
            ? Number(Number(pm.volt_ll).toFixed(1))
            : null,
        loaded: true
      });
    };

    socket.on("warehouse:wh7_live", handleWh7Live);
    socket.on("warehouse:wh7_alarm", handleWh7Alarm);
    socket.on("electricity:ew22_live", handlePm226Socket);
    socket.on("electricity:pm_live_update", handlePm226Socket);

    const overviewTimer = setInterval(fetchOverview, 5000);
    const pmTimer = setInterval(fetchPm226Live, 3000);
    const alarmTimer = setInterval(fetchAlarmSummary, 30000);

    return () => {
      socket.off("warehouse:wh7_live", handleWh7Live);
      socket.off("warehouse:wh7_alarm", handleWh7Alarm);
      socket.off("electricity:ew22_live", handlePm226Socket);
      socket.off("electricity:pm_live_update", handlePm226Socket);
      clearInterval(overviewTimer);
      clearInterval(pmTimer);
      clearInterval(alarmTimer);
    };
  }, [fetchOverview, fetchPm226Live, fetchAlarmSummary, language]);

  useEffect(() => {
    fetchTrend24h();
    const iv = setInterval(fetchTrend24h, 30000);
    return () => clearInterval(iv);
  }, [fetchTrend24h]);

  useEffect(() => {
    fetchWh7Energy();
    const iv = setInterval(fetchWh7Energy, 60000);
    return () => clearInterval(iv);
  }, [fetchWh7Energy]);

  useEffect(() => {
    if (!alarmEnabled || !overview?.activeAlarms || overview.activeAlarms.length === 0) return;
    triggerWarehouseAlarmAudio(overview.activeAlarms, language).then((res) => {
      if (res.played && res.message) {
        setAlarmToast({ id: Date.now(), title: res.title, message: res.message, durationMs: 12000 });
      }
    });
  }, [overview?.activeAlarms, alarmEnabled, language]);

  useEffect(() => {
    if (!alarmToast) return;
    const tId = setTimeout(() => setAlarmToast(null), 12000);
    return () => clearTimeout(tId);
  }, [alarmToast]);

  // Computed metrics
  const minTemp = overview?.limits?.minTemp ?? trend24h?.limits?.minTemp ?? 24;
  const maxTemp = overview?.limits?.maxTemp ?? trend24h?.limits?.maxTemp ?? 30;
  const devices = overview?.devices || [];
  const activeAlarms = overview?.activeAlarms || [];

  const counts = useMemo(
    () => ({
      all: devices.length,
      critical: devices.filter((d) => d.status === "critical").length,
      warning: devices.filter((d) => d.status === "warning").length,
      offline: devices.filter((d) => d.status === "offline" || !d.isOnline).length,
      lowBattery: devices.filter((d) => d.baterai !== null && d.baterai < 20).length
    }),
    [devices]
  );

  // Room temperature stats (live online devices)
  const roomTempStats = useMemo(() => {
    const temps = devices
      .filter((d) => d.isOnline && d.suhu !== null && Number.isFinite(d.suhu))
      .map((d) => d.suhu as number);
    if (temps.length === 0) {
      return {
        avg: overview?.avgTemp ?? null,
        max: null as number | null,
        min: null as number | null
      };
    }
    const avg = temps.reduce((a, b) => a + b, 0) / temps.length;
    return {
      avg: Number(avg.toFixed(1)),
      max: Math.max(...temps),
      min: Math.min(...temps)
    };
  }, [devices, overview?.avgTemp]);

  // Compliance % (24h trend readings within SOP limits, falling back to live sensors)
  const compliancePct = useMemo<number | null>(() => {
    const totalPts = trend24h?.stats?.totalPoints ?? 0;
    const exceedPts = trend24h?.stats?.exceedCount ?? 0;
    if (totalPts > 0) {
      return Number((((totalPts - exceedPts) / totalPts) * 100).toFixed(2));
    }
    const onlineDevs = devices.filter((d) => d.isOnline && d.suhu !== null);
    if (onlineDevs.length === 0) return null;
    const okCount = onlineDevs.filter((d) => d.status !== "critical").length;
    return Number(((okCount / onlineDevs.length) * 100).toFixed(2));
  }, [trend24h?.stats, devices]);

  const deviationCount24h = trend24h?.stats?.exceedCount ?? activeAlarms.length;

  // HVAC Operational State derived cleanly from PM226 active power & status
  const hvacState = useMemo<"running" | "standby" | "offline">(() => {
    if (pm226Live.status === false) return "offline";
    if (pm226Live.activePowerKw !== null && pm226Live.activePowerKw > 0.5) return "running";
    return "standby";
  }, [pm226Live.status, pm226Live.activePowerKw]);

  const hvacStatusLabel =
    hvacState === "running"
      ? "RUNNING"
      : hvacState === "offline"
      ? "PM OFF / MATI"
      : pm226Live.loaded
      ? "STANDBY"
      : "—";

  const avgTempHealth = useMemo<"normal" | "warning" | "critical" | "unknown">(() => {
    const v = roomTempStats.avg;
    if (v === null) return "unknown";
    if (v > maxTemp || v < minTemp) return "critical";
    if (v >= maxTemp - 0.5 || v <= minTemp + 0.5) return "warning";
    return "normal";
  }, [roomTempStats.avg, minTemp, maxTemp]);

  const systemHealthStatus = useMemo<"normal" | "warning" | "alarm">(() => {
    if (activeAlarms.length > 0 || counts.critical > 0) return "alarm";
    if (counts.warning > 0 || counts.offline > 0 || pm226Live.status === false) return "warning";
    return "normal";
  }, [activeAlarms.length, counts.critical, counts.warning, counts.offline, pm226Live.status]);

  const filteredDevices = useMemo(() => {
    return devices.filter((d) => {
      if (statusFilter === "critical" && d.status !== "critical") return false;
      if (statusFilter === "warning" && d.status !== "warning") return false;
      if (statusFilter === "offline" && d.status !== "offline" && d.isOnline) return false;
      if (statusFilter === "low_battery" && !(d.baterai !== null && d.baterai < 20)) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        return (
          d.deviceId.toLowerCase().includes(q) ||
          d.shortLocation.toLowerCase().includes(q) ||
          d.fullLocation.toLowerCase().includes(q) ||
          d.sensorTag.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [devices, statusFilter, searchQuery]);

  const handleToggleAlarm = async () => {
    const nextEnabled = !alarmEnabled;
    const prevEnabled = alarmEnabled;
    prefVersionRef.current += 1;

    setAlarmEnabled(nextEnabled);
    setWarehouseAlarmMuted(!nextEnabled);

    const cacheKey = userId ? `scada.wh7.alarm_enabled.${userId}` : "";
    if (cacheKey && typeof window !== "undefined") {
      window.localStorage.setItem(cacheKey, String(nextEnabled));
    }

    if (nextEnabled) {
      await unlockWarehouseAudio();
      await requestWarehouseNotificationPermission();
    }

    if (userId) {
      try {
        const res = await putJson<{ success: boolean; alarmEnabled: boolean }>(
          "/warehouse/wh7/alarm-preference",
          { alarmEnabled: nextEnabled }
        );
        const persisted = Boolean(res?.alarmEnabled ?? nextEnabled);
        setAlarmEnabled(persisted);
        setWarehouseAlarmMuted(!persisted);
        if (cacheKey && typeof window !== "undefined") {
          window.localStorage.setItem(cacheKey, String(persisted));
        }
      } catch {
        setAlarmEnabled(prevEnabled);
        setWarehouseAlarmMuted(!prevEnabled);
        if (cacheKey && typeof window !== "undefined") {
          window.localStorage.setItem(cacheKey, String(prevEnabled));
        }
      }
    }
  };

  return (
    <div className="space-y-4">
      {/* Floating Alarm Notification Toast */}
      <Warehouse7AlarmToast toast={alarmToast} onClose={() => setAlarmToast(null)} />

      {/* ═══════════ ROW 0: COMPACT SCADA HEADER TOOLBAR ═══════════ */}
      <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 px-4 py-3.5 shadow-sm transition-colors duration-300">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-[#1f6fb5]/10 border border-[#acd3ff] dark:border-sky-800/60 flex items-center justify-center text-[#1f6fb5] dark:text-sky-400 shrink-0">
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 9l9-6 9 6v11a1 1 0 01-1 1h-5v-6H9v6H4a1 1 0 01-1-1V9z" />
              </svg>
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base sm:text-lg font-extrabold text-[#002b5c] dark:text-slate-100 leading-tight">
                  {t("warehouse7.title", "Gudang 7")} (WH-7)
                </h2>
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-extrabold border ${
                    systemHealthStatus === "alarm"
                      ? "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30"
                      : systemHealthStatus === "warning"
                      ? "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30"
                      : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                  }`}
                >
                  <span
                    className={`w-2 h-2 rounded-full ${
                      systemHealthStatus === "alarm"
                        ? "bg-rose-500 animate-ping"
                        : systemHealthStatus === "warning"
                        ? "bg-amber-500"
                        : "bg-emerald-500 animate-pulse"
                    }`}
                  />
                  {systemHealthStatus === "alarm"
                    ? language === "en"
                      ? "Alarm Active"
                      : "Alarm Aktif"
                    : systemHealthStatus === "warning"
                    ? language === "en"
                      ? "Attention"
                      : "Perhatian"
                    : language === "en"
                    ? "System Normal"
                    : "Sistem Normal"}
                </span>
              </div>
              <p className="text-xs font-medium text-[#47729f] dark:text-slate-400 truncate mt-0.5">
                {language === "en"
                  ? "Finished Goods Warehouse • Environmental & Energy SCADA Monitoring"
                  : "Finished Goods Warehouse • Monitoring Kondisi Lingkungan & Energi"}
              </p>
              {(!overview?.configured || overview?.connectionError) && (
                <p className="text-xs font-semibold text-rose-600 dark:text-rose-400 mt-0.5">
                  {!overview?.configured
                    ? t("warehouse7.alarmNotConfigured", "API Belum Terkonfigurasi")
                    : `${t("warehouse7.apiError", "API Error")}: ${overview.connectionError}`}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border ${
                overview?.connected
                  ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                  : "bg-slate-100 dark:bg-slate-900 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-800"
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  overview?.connected ? "bg-emerald-500 animate-pulse" : "bg-slate-400"
                }`}
              />
              {overview?.onlineCount ?? 0}/{counts.all} {t("warehouse7.online", "Online")}
            </span>

            <span className="px-3 py-1.5 rounded-lg bg-[#f4f9ff] dark:bg-slate-900 border border-[#acd3ff]/70 dark:border-slate-800 text-xs text-[#002b5c] dark:text-slate-300 font-mono font-bold">
              {wibClock} WIB
            </span>

            <button
              type="button"
              onClick={handleToggleAlarm}
              className={`px-3 py-1.5 rounded-lg border text-xs font-bold transition cursor-pointer ${
                muted
                  ? "bg-slate-100 dark:bg-slate-900 text-slate-600 dark:text-slate-400 border-slate-300 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-800"
                  : "bg-[#e8f3ff] dark:bg-sky-950/40 text-[#1f6fb5] dark:text-sky-300 border-[#acd3ff] dark:border-sky-800 hover:bg-[#d8ebff]"
              }`}
            >
              {muted
                ? `🔇 ${t("warehouse7.enableAlarm", "Enable Alarm")}`
                : `🔊 ${t("warehouse7.disableAlarm", "Disable Alarm")}`}
            </button>
          </div>
        </div>
      </div>

      {/* Active Threshold Breach Alarm Banner */}
      {activeAlarms.length > 0 && (
        <div className="rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50/90 dark:bg-rose-950/50 p-4 shadow-sm">
          <div className="text-xs sm:text-sm font-extrabold uppercase tracking-wider text-rose-700 dark:text-rose-300 flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-rose-600 animate-ping" />
            {t("warehouse7.activeAlarmTitle", "ALARM SUHU GUDANG 7")} ({activeAlarms.length})
          </div>
          <ul className="mt-1.5 space-y-1 text-xs sm:text-sm text-rose-800 dark:text-rose-200 font-semibold">
            {activeAlarms.map((a) => (
              <li key={a.alarmKey}>• {a.message}</li>
            ))}
          </ul>
        </div>
      )}

      {/* ═══════════ ROW 1: 6 SYMMETRICAL EXECUTIVE KPI CARDS ═══════════ */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3.5 items-stretch">
        {/* KPI 1: Temperatur Rata-rata */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-4 shadow-sm flex flex-col justify-between h-full transition hover:border-[#1f6fb5] dark:hover:border-sky-500">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#47729f] dark:text-slate-400">
              {language === "en" ? "Avg Temperature" : "Temperatur Rata-rata"}
            </span>
            <span className="w-7 h-7 rounded-lg bg-[#1f6fb5]/10 text-[#1f6fb5] dark:text-sky-400 flex items-center justify-center shrink-0">
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M14 14.76V3.5a2.5 2.5 0 00-5 0v11.26a4.5 4.5 0 105 0z" />
              </svg>
            </span>
          </div>
          <div className="mt-2.5 text-2xl font-extrabold font-mono text-[#002b5c] dark:text-slate-100 leading-none">
            {roomTempStats.avg !== null ? `${formatNumId(roomTempStats.avg, 1)} °C` : "— °C"}
          </div>
          <div className="mt-2.5 flex items-center gap-1.5 flex-wrap">
            <span
              className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-extrabold ${
                avgTempHealth === "critical"
                  ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                  : avgTempHealth === "warning"
                  ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                  : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
              }`}
            >
              {avgTempHealth === "critical"
                ? language === "en"
                  ? "Out of SOP"
                  : "Di Luar SOP"
                : avgTempHealth === "warning"
                ? language === "en"
                  ? "Near Limit"
                  : "Mendekati Batas"
                : "Normal"}{" "}
              ({minTemp}–{maxTemp} °C)
            </span>
          </div>
        </div>

        {/* KPI 2: Kelembapan (RH) */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-4 shadow-sm flex flex-col justify-between h-full transition hover:border-[#1f6fb5] dark:hover:border-sky-500">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#47729f] dark:text-slate-400">
              {language === "en" ? "Humidity (RH)" : "Kelembapan (RH)"}
            </span>
            <span className="w-7 h-7 rounded-lg bg-sky-500/10 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 2.69l5.66 5.66a8 8 0 11-11.31 0z" />
              </svg>
            </span>
          </div>
          <div className="mt-2.5 text-2xl font-extrabold font-mono text-[#002b5c] dark:text-slate-100 leading-none">
            {overview?.avgHumi !== null && overview?.avgHumi !== undefined
              ? `${formatNumId(overview.avgHumi, 1)} %RH`
              : "— %RH"}
          </div>
          <div className="mt-2.5">
            {overview?.avgHumi !== null && overview?.avgHumi !== undefined ? (
              <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                Normal
              </span>
            ) : (
              <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-500/10 text-amber-600 dark:text-amber-400">
                {language === "en" ? "Waiting Sensor" : "Menunggu Sensor"}
              </span>
            )}
          </div>
        </div>

        {/* KPI 3: Status HVAC (derived from PM226) */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-4 shadow-sm flex flex-col justify-between h-full transition hover:border-[#1f6fb5] dark:hover:border-sky-500">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#47729f] dark:text-slate-400">
              {language === "en" ? "HVAC Status" : "Status HVAC"}
            </span>
            <span
              className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                hvacState === "running"
                  ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
                  : hvacState === "offline"
                  ? "bg-rose-500/12 text-rose-600 dark:text-rose-400"
                  : "bg-amber-500/12 text-amber-600 dark:text-amber-400"
              }`}
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M12 12c0-3 2.5-5.5 5-5.5S22 8.5 22 11c0 2-1.5 3-3.5 3H12zm0 0c0 3-2.5 5.5-5 5.5S2 15.5 2 13c0-2 1.5-3 3.5-3H12zm0 0c-3 0-5.5-2.5-5.5-5S8.5 2 11 2c2 0 3 1.5 3 3.5V12zm0 0c3 0 5.5 2.5 5.5 5s-2 5-4.5 5c-2 0-3-1.5-3-3.5V12z"
                />
              </svg>
            </span>
          </div>
          <div
            className={`mt-2.5 text-xl font-extrabold font-mono leading-none ${
              hvacState === "running"
                ? "text-emerald-600 dark:text-emerald-400"
                : hvacState === "offline"
                ? "text-rose-600 dark:text-rose-400"
                : "text-amber-600 dark:text-amber-400"
            }`}
          >
            {hvacStatusLabel}
          </div>
          <div className="mt-2.5 text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
            6 Unit AHU • PM226
          </div>
        </div>

        {/* KPI 4: Konsumsi Energi Hari Ini (PM226) */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-4 shadow-sm flex flex-col justify-between h-full transition hover:border-[#1f6fb5] dark:hover:border-sky-500">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#47729f] dark:text-slate-400">
              {language === "en" ? "Today's Energy" : "Energi Hari Ini"}
            </span>
            <span className="w-7 h-7 rounded-lg bg-amber-500/12 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
              </svg>
            </span>
          </div>
          <div className="mt-2.5 text-2xl font-extrabold font-mono text-[#002b5c] dark:text-slate-100 leading-none">
            {todayKwh !== null ? `${formatNumId(todayKwh, 1)} kWh` : "— kWh"}
          </div>
          <div className="mt-2.5 text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
            {todayCostRp !== null
              ? `${language === "en" ? "Est. Cost" : "Est. Biaya"}: ${formatCurrencyRp(todayCostRp)}`
              : "PM226 (F2 WH-7)"}
          </div>
        </div>

        {/* KPI 5: Jam Operasi HVAC (API Belum Tersedia) */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-4 shadow-sm flex flex-col justify-between h-full transition hover:border-[#1f6fb5] dark:hover:border-sky-500">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#47729f] dark:text-slate-400">
              {language === "en" ? "HVAC Run Hours" : "Jam Operasi HVAC"}
            </span>
            <span className="w-7 h-7 rounded-lg bg-[#1f6fb5]/10 text-[#1f6fb5] dark:text-sky-400 flex items-center justify-center shrink-0">
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </span>
          </div>
          <div className="mt-2.5">
            <span className="inline-flex items-center px-2.5 py-1 rounded-md text-xs font-extrabold bg-amber-500/12 text-amber-700 dark:text-amber-300 border border-amber-500/25">
              {apiUnavailableLabel}
            </span>
          </div>
          <div className="mt-2.5 text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
            {language === "en" ? "AHU Runtime Counter" : "Akumulasi Runtime AHU"}
          </div>
        </div>

        {/* KPI 6: Kepatuhan Temperatur */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-4 shadow-sm flex flex-col justify-between h-full transition hover:border-[#1f6fb5] dark:hover:border-sky-500">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#47729f] dark:text-slate-400">
              {language === "en" ? "Temp Compliance" : "Kepatuhan Suhu"}
            </span>
            <span className="w-7 h-7 rounded-lg bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
              </svg>
            </span>
          </div>
          <div
            className={`mt-2.5 text-2xl font-extrabold font-mono leading-none ${
              compliancePct === null
                ? "text-slate-400"
                : compliancePct >= 95
                ? "text-emerald-600 dark:text-emerald-400"
                : compliancePct >= 85
                ? "text-amber-600 dark:text-amber-400"
                : "text-rose-600 dark:text-rose-400"
            }`}
          >
            {compliancePct !== null ? `${formatNumId(compliancePct, 2)} %` : "— %"}
          </div>
          <div className="mt-2.5 text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
            {language === "en" ? "Last 24 Hours (SOP)" : "24 Jam Terakhir (SOP)"}
          </div>
        </div>
      </div>

      {/* ═══════════ ROW 2: FLOOR PLAN + ROOM TEMP DATA TABLE + HVAC SYSTEM (6 AHU) ═══════════ */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* Left (6 cols): Interactive WH-7 Floor Plan */}
        <div className="xl:col-span-6">
          <Warehouse7FloorPlan
            devices={devices}
            isDark={isDark}
            selectedDeviceId={selectedDeviceId}
            onSelectDevice={setSelectedDeviceId}
            hvacState={hvacState}
            minTemp={minTemp}
            maxTemp={maxTemp}
            language={language}
          />
        </div>

        {/* Middle (3 cols): Data Temperatur Ruangan */}
        <div className="xl:col-span-3 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm flex flex-col h-full overflow-hidden">
          <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 flex items-center justify-between gap-2 bg-[#f8fbff] dark:bg-slate-900/50">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-7 h-7 rounded-lg bg-[#1f6fb5]/12 text-[#1f6fb5] dark:text-sky-400 border border-[#acd3ff] dark:border-sky-800/50 flex items-center justify-center shrink-0">
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M14 14.76V3.5a2.5 2.5 0 00-5 0v11.26a4.5 4.5 0 105 0z" />
                </svg>
              </span>
              <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                {language === "en" ? "Room Temperature Data" : "Data Temperatur Ruangan"}
              </h3>
            </div>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-[#e8f3ff] dark:bg-sky-950/50 text-[#1f6fb5] dark:text-sky-300 border border-[#acd3ff] dark:border-sky-800/60 shrink-0">
              {devices.length} Sensor
            </span>
          </div>

          <div className="p-3.5 flex-1 flex flex-col justify-between gap-3">
            {/* Responsive Data Table */}
            <div className="overflow-x-auto scrollbar-thin">
              <table className="w-full min-w-[270px] text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[#acd3ff]/50 dark:border-slate-800 text-[10px] font-extrabold uppercase tracking-wider text-[#47729f] dark:text-slate-400">
                    <th className="py-2 pr-2">{language === "en" ? "Sensor / Zone" : "Sensor / Zona"}</th>
                    <th className="py-2 px-1.5 text-right">{language === "en" ? "Temp (°C)" : "Suhu (°C)"}</th>
                    <th className="py-2 px-1.5 text-right">RH (%)</th>
                    <th className="py-2 pl-1.5 text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {devices.length > 0 ? (
                    devices.map((dev) => {
                      const isSel = selectedDeviceId === dev.deviceId;
                      const dotColor =
                        dev.status === "critical"
                          ? "bg-rose-500"
                          : dev.status === "warning"
                          ? "bg-amber-500"
                          : dev.status === "normal"
                          ? "bg-emerald-500"
                          : "bg-slate-400";
                      const badgeCls =
                        dev.status === "critical"
                          ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                          : dev.status === "warning"
                          ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                          : dev.status === "normal"
                          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                          : "bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400";
                      const statusTxt =
                        dev.status === "critical"
                          ? language === "en"
                            ? "Critical"
                            : "Kritis"
                          : dev.status === "warning"
                          ? language === "en"
                            ? "Warning"
                            : "Waspada"
                          : dev.status === "normal"
                          ? "Normal"
                          : "Offline";

                      return (
                        <tr
                          key={dev.deviceId}
                          onClick={() =>
                            setSelectedDeviceId((prev) => (prev === dev.deviceId ? null : dev.deviceId))
                          }
                          className={`cursor-pointer transition-colors ${
                            isSel
                              ? "bg-[#e8f3ff] dark:bg-sky-950/40"
                              : "hover:bg-[#f4f9ff] dark:hover:bg-slate-900/60"
                          }`}
                        >
                          <td className="py-2.5 pr-2">
                            <div className="flex items-center gap-1.5">
                              <span className={`w-2 h-2 rounded-full shrink-0 ${dotColor}`} />
                              <div className="min-w-0">
                                <div className="font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                                  {dev.shortLocation}
                                </div>
                                <div className="text-[10px] font-semibold text-[#47729f] dark:text-slate-400 truncate">
                                  {dev.sensorTag || `#${dev.deviceId}`}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="py-2.5 px-1.5 text-right font-mono font-extrabold text-[#002b5c] dark:text-slate-100 whitespace-nowrap">
                            {dev.suhu !== null ? formatNumId(dev.suhu, 1) : "—"}
                          </td>
                          <td className="py-2.5 px-1.5 text-right font-mono font-bold text-[#47729f] dark:text-slate-300 whitespace-nowrap">
                            {dev.humi !== null ? formatNumId(dev.humi, 1) : "—"}
                          </td>
                          <td className="py-2.5 pl-1.5 text-right whitespace-nowrap">
                            <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-extrabold ${badgeCls}`}>
                              {statusTxt}
                            </span>
                          </td>
                        </tr>
                      );
                    })
                  ) : (
                    <tr>
                      <td colSpan={4} className="py-8 text-center text-xs text-[#47729f] dark:text-slate-400">
                        {language === "en" ? "No sensor data received" : "Belum ada data sensor masuk"}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Bottom Summary Strip: Rata-rata | Maksimum | Minimum */}
            <div className="mt-auto pt-3 border-t border-[#acd3ff]/50 dark:border-slate-800 grid grid-cols-3 gap-2 text-center">
              <div className="rounded-lg bg-[#f4f9ff] dark:bg-slate-900 border border-[#acd3ff]/50 dark:border-slate-800 py-2 px-1.5">
                <div className="text-[10px] font-bold text-[#47729f] dark:text-slate-400">
                  {language === "en" ? "Average" : "Rata-rata"}
                </div>
                <div className="text-sm font-extrabold font-mono text-[#002b5c] dark:text-slate-100 mt-0.5">
                  {roomTempStats.avg !== null ? `${formatNumId(roomTempStats.avg, 1)} °C` : "—"}
                </div>
              </div>
              <div className="rounded-lg bg-[#f4f9ff] dark:bg-slate-900 border border-[#acd3ff]/50 dark:border-slate-800 py-2 px-1.5">
                <div className="text-[10px] font-bold text-[#47729f] dark:text-slate-400">
                  {language === "en" ? "Maximum" : "Maksimum"}
                </div>
                <div className="text-sm font-extrabold font-mono text-rose-600 dark:text-rose-400 mt-0.5">
                  {roomTempStats.max !== null ? `${formatNumId(roomTempStats.max, 1)} °C` : "—"}
                </div>
              </div>
              <div className="rounded-lg bg-[#f4f9ff] dark:bg-slate-900 border border-[#acd3ff]/50 dark:border-slate-800 py-2 px-1.5">
                <div className="text-[10px] font-bold text-[#47729f] dark:text-slate-400">
                  {language === "en" ? "Minimum" : "Minimum"}
                </div>
                <div className="text-sm font-extrabold font-mono text-[#1f6fb5] dark:text-sky-400 mt-0.5">
                  {roomTempStats.min !== null ? `${formatNumId(roomTempStats.min, 1)} °C` : "—"}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Right (3 cols): Sistem HVAC (6 Unit AHU) */}
        <div className="xl:col-span-3 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm flex flex-col h-full overflow-hidden">
          <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 flex items-center justify-between gap-2 bg-[#f8fbff] dark:bg-slate-900/50">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-7 h-7 rounded-lg bg-[#1f6fb5]/12 text-[#1f6fb5] dark:text-sky-400 border border-[#acd3ff] dark:border-sky-800/50 flex items-center justify-center shrink-0">
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
                  <circle cx="12" cy="12" r="3" />
                </svg>
              </span>
              <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                {language === "en" ? "HVAC System (6 AHU)" : "Sistem HVAC (6 AHU)"}
              </h3>
            </div>
            <span className="text-[10px] font-bold text-[#47729f] dark:text-slate-400 shrink-0">
              8.000 CFM
            </span>
          </div>

          <div className="p-3.5 flex-1 flex flex-col justify-between gap-3">
            {/* AHU Visual + Dual Indicator (ON/OFF + Live Value) */}
            <div className="rounded-xl bg-[#f4f9ff] dark:bg-slate-900/80 border border-[#acd3ff]/60 dark:border-slate-800 px-3 py-2.5 flex items-center justify-between gap-2">
              <div className="w-[108px] shrink-0">
                <AhuUnitIllustration isDark={isDark} state={hvacState} />
              </div>
              <div className="flex flex-col items-end text-right min-w-0">
                {/* Dual Indicator Capsule: ON/OFF (left) + Value (right) */}
                <div className="inline-flex items-center rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-950 overflow-hidden shadow-xs">
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-1 text-[10px] font-extrabold tracking-wide ${
                      hvacState === "running"
                        ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                        : "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        hvacState === "running" ? "bg-emerald-500 animate-pulse" : "bg-rose-500"
                      }`}
                    />
                    {hvacState === "running" ? "ON" : "OFF"}
                  </span>
                  <span className="h-4 w-px bg-[#acd3ff]/70 dark:bg-slate-700" />
                  <span
                    className={`px-2 py-1 text-[11px] font-mono font-extrabold whitespace-nowrap ${
                      pm226Live.status === false
                        ? "text-rose-600 dark:text-rose-400"
                        : "text-[#002b5c] dark:text-slate-100"
                    }`}
                  >
                    {pm226Live.status === false
                      ? "PM OFF"
                      : pm226Live.activePowerKw !== null
                      ? `${formatNumId(pm226Live.activePowerKw, 1)} kW`
                      : "0,0 kW"}
                  </span>
                </div>
                <span className="text-[10px] font-bold text-[#47729f] dark:text-slate-400 mt-1.5 whitespace-nowrap">
                  6 × 8.000 CFM · 200 Pa
                </span>
                <span className="text-[9.5px] font-semibold text-slate-400 whitespace-nowrap">
                  {language === "en" ? "Status & Load via PM226" : "Status & Beban via PM226"}
                </span>
              </div>
            </div>

            {/* Structured Dual-Indicator Table: Parameter | ON/OFF | Value */}
            <div className="overflow-x-auto scrollbar-thin flex-1">
              <table className="w-full min-w-[270px] text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[#acd3ff]/50 dark:border-slate-800 text-[10px] font-extrabold uppercase tracking-wider text-[#47729f] dark:text-slate-400">
                    <th className="py-1.5 pr-1.5">{language === "en" ? "Parameter" : "Parameter"}</th>
                    <th className="py-1.5 px-1.5 text-center">On/Off</th>
                    <th className="py-1.5 pl-1.5 text-right">{language === "en" ? "Value" : "Nilai"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {[
                    {
                      key: "fan",
                      label: language === "en" ? "Fan & Load (PM226)" : "Fan & Beban (PM226)",
                      isOn: hvacState === "running",
                      valueText:
                        pm226Live.status === false
                          ? "PM OFF"
                          : pm226Live.activePowerKw !== null
                          ? `${formatNumId(pm226Live.activePowerKw, 1)} kW`
                          : "0,0 kW",
                      valueTone:
                        pm226Live.status === false
                          ? "rose"
                          : hvacState === "running"
                          ? "primary"
                          : "muted"
                    },
                    {
                      key: "sop",
                      label: language === "en" ? "SOP Temp Limit" : "Batas SOP Suhu",
                      isOn: Boolean(overview?.connected),
                      valueText: `${minTemp}–${maxTemp} °C`,
                      valueTone: "primary"
                    },
                    {
                      key: "supply",
                      label: language === "en" ? "Supply Air Temp" : "Supply Air Temp",
                      isOn: false,
                      valueText: apiUnavailableLabel,
                      valueTone: "amber"
                    },
                    {
                      key: "return",
                      label: language === "en" ? "Return Air Temp" : "Return Air Temp",
                      isOn: false,
                      valueText: apiUnavailableLabel,
                      valueTone: "amber"
                    },
                    {
                      key: "valve",
                      label: "Cooling Valve (CHW)",
                      isOn: false,
                      valueText: apiUnavailableLabel,
                      valueTone: "amber"
                    },
                    {
                      key: "filter",
                      label: language === "en" ? "Filter Diff. Press." : "Diff. Press. Filter",
                      isOn: false,
                      valueText: apiUnavailableLabel,
                      valueTone: "amber"
                    },
                    {
                      key: "system",
                      label: language === "en" ? "System Status" : "Status Sistem",
                      isOn: systemHealthStatus !== "alarm" && Boolean(overview?.connected),
                      valueText:
                        systemHealthStatus === "alarm"
                          ? language === "en"
                            ? "Alarm"
                            : "Alarm Aktif"
                          : systemHealthStatus === "warning"
                          ? language === "en"
                            ? "Attention"
                            : "Perhatian"
                          : "Normal",
                      valueTone:
                        systemHealthStatus === "alarm"
                          ? "rose"
                          : systemHealthStatus === "warning"
                          ? "amber"
                          : "emerald"
                    }
                  ].map((row) => (
                    <tr key={row.key} className="hover:bg-[#f4f9ff]/60 dark:hover:bg-slate-900/40 transition-colors">
                      <td className="py-1.5 pr-1.5 text-[11px] font-semibold text-[#47729f] dark:text-slate-400 whitespace-nowrap">
                        {row.label}
                      </td>
                      <td className="py-1.5 px-1.5 text-center whitespace-nowrap">
                        <span
                          className={`inline-flex items-center justify-center gap-1 min-w-[46px] px-1.5 py-0.5 rounded text-[9.5px] font-extrabold border ${
                            row.isOn
                              ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                              : "bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/25"
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              row.isOn ? "bg-emerald-500" : "bg-rose-500"
                            }`}
                          />
                          {row.isOn ? "ON" : "OFF"}
                        </span>
                      </td>
                      <td className="py-1.5 pl-1.5 text-right whitespace-nowrap">
                        {row.valueTone === "amber" ? (
                          <span className="inline-block px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-700 dark:text-amber-300 text-[9.5px] font-bold">
                            {row.valueText}
                          </span>
                        ) : row.valueTone === "emerald" ? (
                          <span className="inline-block px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-extrabold">
                            {row.valueText}
                          </span>
                        ) : row.valueTone === "rose" ? (
                          <span className="inline-block px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-700 dark:text-rose-300 text-[10px] font-mono font-extrabold">
                            {row.valueText}
                          </span>
                        ) : row.valueTone === "muted" ? (
                          <span className="font-mono font-bold text-[11px] text-slate-500 dark:text-slate-400">
                            {row.valueText}
                          </span>
                        ) : (
                          <span className="font-mono font-extrabold text-[11px] text-[#002b5c] dark:text-slate-100">
                            {row.valueText}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      {/* ═══════════ ROW 3: SIMPLE 24H TEMP TREND + ENERGY WH-7 (PM226) + ALARM & EVENT ═══════════ */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* Left (6 cols): Simplified 24h Temperature Trend Chart */}
        <div className="xl:col-span-6">
          <Warehouse7SimpleTrendChart
            trend={trend24h}
            selectedDeviceId={selectedDeviceId}
            isDark={isDark}
            minTemp={minTemp}
            maxTemp={maxTemp}
            language={language}
          />
        </div>

        {/* Middle (3 cols): Konsumsi Energi HVAC WH-7 (PM226 Real-Time) */}
        <div className="xl:col-span-3 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm flex flex-col h-full overflow-hidden">
          <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 flex items-center justify-between gap-2 bg-[#f8fbff] dark:bg-slate-900/50">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-7 h-7 rounded-lg bg-amber-500/12 text-amber-600 dark:text-amber-400 border border-amber-500/25 flex items-center justify-center shrink-0">
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
                </svg>
              </span>
              <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                {language === "en" ? "WH-7 HVAC Energy" : "Konsumsi Energi HVAC WH-7"}
              </h3>
            </div>
            <span className="px-2 py-0.5 rounded-md text-[10px] font-mono font-extrabold bg-[#e8f3ff] dark:bg-sky-950/50 text-[#1f6fb5] dark:text-sky-300 border border-[#acd3ff] dark:border-sky-800/60 shrink-0">
              PM226
            </span>
          </div>

          <div className="p-4 flex-1 flex flex-col justify-between gap-2.5">
            <div className="space-y-2.5">
              {/* Row 1: Daya Aktif (kW) */}
              <div className="rounded-lg bg-[#f4f9ff] dark:bg-slate-900/80 border border-[#acd3ff]/60 dark:border-slate-800 px-3 py-2.5 flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#47729f] dark:text-slate-400">
                  {language === "en" ? "Active Power" : "Daya Aktif (kW)"}
                </span>
                {pm226Live.status === false ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-500/15 text-rose-600 dark:text-rose-400 text-[11px] font-mono font-extrabold">
                    <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
                    PM OFF / MATI
                  </span>
                ) : (
                  <span className="text-sm font-extrabold font-mono text-[#1f6fb5] dark:text-sky-400">
                    {pm226Live.activePowerKw !== null ? `${formatNumId(pm226Live.activePowerKw, 1)} kW` : "— kW"}
                  </span>
                )}
              </div>

              {/* Row 2: Energi Hari Ini */}
              <div className="rounded-lg bg-[#f4f9ff] dark:bg-slate-900/80 border border-[#acd3ff]/60 dark:border-slate-800 px-3 py-2.5 flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#47729f] dark:text-slate-400">
                  {language === "en" ? "Today's Energy" : "Energi Hari Ini"}
                </span>
                <span className="text-sm font-extrabold font-mono text-[#002b5c] dark:text-slate-100">
                  {todayKwh !== null ? `${formatNumId(todayKwh, 1)} kWh` : "— kWh"}
                </span>
              </div>

              {/* Row 3: Energi Bulan Ini */}
              <div className="rounded-lg bg-[#f4f9ff] dark:bg-slate-900/80 border border-[#acd3ff]/60 dark:border-slate-800 px-3 py-2.5 flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#47729f] dark:text-slate-400">
                  {language === "en" ? "Monthly Energy" : "Energi Bulan Ini"}
                </span>
                <span className="text-sm font-extrabold font-mono text-emerald-600 dark:text-emerald-400">
                  {monthKwh !== null ? `${formatNumId(monthKwh, 1)} kWh` : "— kWh"}
                </span>
              </div>

              {/* Row 4: Faktor Daya (PF) */}
              <div className="rounded-lg bg-[#f4f9ff] dark:bg-slate-900/80 border border-[#acd3ff]/60 dark:border-slate-800 px-3 py-2.5 flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#47729f] dark:text-slate-400">
                  {language === "en" ? "Power Factor (PF)" : "Faktor Daya (PF)"}
                </span>
                {pm226Live.status === false ? (
                  <span className="text-xs font-mono font-extrabold text-rose-500">OFF</span>
                ) : (
                  <span className="text-sm font-extrabold font-mono text-[#002b5c] dark:text-slate-100">
                    {pm226Live.powerFactor !== null ? pm226Live.powerFactor.toFixed(3) : "—"}
                  </span>
                )}
              </div>

              {/* Row 5: Biaya Energi Hari Ini */}
              <div className="rounded-lg bg-emerald-500/10 dark:bg-emerald-950/30 border border-emerald-500/25 px-3 py-2.5 flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-emerald-800 dark:text-emerald-300">
                  {language === "en" ? "Today's Est. Cost" : "Biaya Energi Hari Ini"}
                </span>
                <span className="text-sm font-extrabold font-mono text-emerald-700 dark:text-emerald-300">
                  {todayCostRp !== null ? formatCurrencyRp(todayCostRp) : "—"}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Right (3 cols): Alarm & Event */}
        <div className="xl:col-span-3 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm flex flex-col h-full overflow-hidden">
          <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 flex items-center justify-between gap-2 bg-[#f8fbff] dark:bg-slate-900/50">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 ${
                  activeAlarms.length > 0
                    ? "bg-rose-500/12 text-rose-600 dark:text-rose-400 border-rose-500/30"
                    : "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 border-emerald-500/25"
                }`}
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9" />
                </svg>
              </span>
              <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                Alarm &amp; Event
              </h3>
            </div>
            <Link
              to="alarm"
              className="text-[11px] font-bold text-[#1f6fb5] dark:text-sky-400 hover:underline shrink-0"
            >
              {language === "en" ? "History →" : "Riwayat →"}
            </Link>
          </div>

          <div className="p-4 flex-1 flex flex-col justify-between gap-3">
            {/* Status Centerpiece */}
            {activeAlarms.length === 0 ? (
              <div className="flex-1 rounded-xl bg-emerald-500/8 dark:bg-emerald-950/25 border border-emerald-500/25 p-4 flex flex-col items-center justify-center text-center">
                <div className="w-12 h-12 rounded-full bg-emerald-500/15 border border-emerald-500/35 flex items-center justify-center text-emerald-600 dark:text-emerald-400 mb-2">
                  <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                  </svg>
                </div>
                <div className="text-sm font-extrabold text-emerald-700 dark:text-emerald-300">
                  {language === "en" ? "No Active Alarms" : "Tidak Ada Alarm Aktif"}
                </div>
                <p className="text-[11px] font-medium text-[#47729f] dark:text-slate-400 mt-0.5">
                  {language === "en"
                    ? "All monitored sensors within SOP limits"
                    : "Seluruh sensor terpantau dalam batas SOP"}
                </p>
              </div>
            ) : (
              <div className="flex-1 rounded-xl bg-rose-500/10 dark:bg-rose-950/35 border border-rose-500/30 p-3.5 flex flex-col justify-center">
                <div className="flex items-center gap-2 text-rose-700 dark:text-rose-300 font-extrabold text-xs uppercase">
                  <span className="w-2.5 h-2.5 rounded-full bg-rose-500 animate-ping" />
                  {activeAlarms.length} {language === "en" ? "Active Alarm(s)" : "Alarm Aktif"}
                </div>
                <ul className="mt-2 space-y-1 text-[11px] font-semibold text-rose-800 dark:text-rose-200 max-h-24 overflow-y-auto">
                  {activeAlarms.map((a) => (
                    <li key={a.alarmKey} className="leading-snug">
                      • {a.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Bottom Summary Rows */}
            <div className="mt-auto divide-y divide-slate-100 dark:divide-slate-800/80 text-xs">
              <div className="py-1.5 flex items-center justify-between gap-2">
                <span className="text-[#47729f] dark:text-slate-400 font-semibold">
                  {language === "en" ? "Temp Deviations (24h)" : "Deviasi Temperatur (24 Jam)"}
                </span>
                <span
                  className={`font-mono font-extrabold ${
                    deviationCount24h > 0 ? "text-rose-600 dark:text-rose-400" : "text-[#002b5c] dark:text-slate-100"
                  }`}
                >
                  {deviationCount24h}
                </span>
              </div>
              <div className="py-1.5 flex items-center justify-between gap-2">
                <span className="text-[#47729f] dark:text-slate-400 font-semibold">
                  {language === "en" ? "Total Alarms (This Month)" : "Total Alarm (Bulan Ini)"}
                </span>
                <span className="font-mono font-extrabold text-[#002b5c] dark:text-slate-100">
                  {monthAlarmCount}
                </span>
              </div>
              <div className="pt-1.5 flex items-center justify-between gap-2">
                <span className="text-[#47729f] dark:text-slate-400 font-semibold">
                  {language === "en" ? "Last Alarm" : "Alarm Terakhir"}
                </span>
                <span className="font-mono font-bold text-[11px] text-[#002b5c] dark:text-slate-200">
                  {formatShortWibTimestamp(lastAlarmTs, language)}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ═══════════ ROW 4: BOTTOM COMPLIANCE & OPERATIONAL INFO FOOTER ═══════════ */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* Compliance Pill Card */}
        <div className="lg:col-span-5 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 px-4 py-3 shadow-sm flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-9 h-9 rounded-xl bg-emerald-500/12 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.4">
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
              </svg>
            </span>
            <div className="min-w-0">
              <div className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100">
                {language === "en" ? "Compliance (Last 24 Hours)" : "Kepatuhan (Compliance) Hari Ini"}
              </div>
              <div className="text-[11px] font-semibold text-[#47729f] dark:text-slate-400">
                {language === "en"
                  ? `Temperature within SOP standard: ${minTemp} – ${maxTemp} °C`
                  : `Temperatur dalam standar SOP : ${minTemp} – ${maxTemp} °C`}
              </div>
            </div>
          </div>

          <span
            className={`px-3.5 py-1.5 rounded-lg font-mono text-base font-extrabold border shrink-0 ${
              compliancePct === null
                ? "bg-slate-100 dark:bg-slate-900 text-slate-500 border-slate-200 dark:border-slate-800"
                : compliancePct >= 95
                ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                : compliancePct >= 85
                ? "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30"
                : "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30"
            }`}
          >
            {compliancePct !== null ? `${formatNumId(compliancePct, 2)} %` : "— %"}
          </span>
        </div>

        {/* Operational Information Bar */}
        <div className="lg:col-span-7 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 px-4 py-3 shadow-sm flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
          <div className="flex items-center gap-2 font-extrabold text-[#002b5c] dark:text-slate-100 shrink-0">
            <span className="w-6 h-6 rounded-full bg-[#1f6fb5]/12 text-[#1f6fb5] dark:text-sky-400 flex items-center justify-center text-xs font-black">
              i
            </span>
            <span>{language === "en" ? "Operational Info" : "Informasi Operasional"}</span>
          </div>
          <span className="hidden sm:inline text-[#acd3ff] dark:text-slate-700">|</span>
          <span className="text-[#47729f] dark:text-slate-300 font-semibold">
            SOP: <strong className="text-[#002b5c] dark:text-white font-mono">{minTemp}–{maxTemp} °C</strong>
          </span>
          <span className="hidden sm:inline text-[#acd3ff] dark:text-slate-700">|</span>
          <span className="text-[#47729f] dark:text-slate-300 font-semibold">
            Sampling: <strong className="text-[#002b5c] dark:text-white">Real-time (1 dtk) / Log 1 jam</strong>
          </span>
          <span className="hidden sm:inline text-[#acd3ff] dark:text-slate-700">|</span>
          <span className="text-[#47729f] dark:text-slate-300 font-semibold">
            {language === "en" ? "Retention" : "Retensi Data"}:{" "}
            <strong className="text-[#002b5c] dark:text-white">
              {language === "en" ? "≥ product shelf-life + 1 yr" : "≥ umur produk + 1 tahun"}
            </strong>
          </span>
        </div>
      </div>

      {/* ═══════════ ROW 5: DETAIL PERANGKAT SENSOR (SEARCH, FILTER PILLS & CARDS) ═══════════ */}
      <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-4 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-xs sm:text-sm font-extrabold uppercase tracking-wider text-[#002b5c] dark:text-slate-100">
              {language === "en" ? "WH-7 Sensor Devices Detail" : "Detail Perangkat Sensor WH-7"}
            </h3>
            <p className="text-[11px] font-medium text-[#47729f] dark:text-slate-400">
              {language === "en"
                ? "Battery health, real-time temperature/RH, and last communication timestamp per sensor"
                : "Status baterai, pembacaan suhu/RH real-time, dan waktu komunikasi terakhir per sensor"}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t("warehouse7.searchPlaceholder", "Cari ID Perangkat atau Lokasi...")}
              className="w-full sm:w-64 px-3 py-1.5 rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-[#002b5c] dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-[#1f6fb5]"
            />

            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { id: "all", label: t("warehouse7.all", "Semua"), count: counts.all },
                { id: "critical", label: t("warehouse7.critical", "Kritis"), count: counts.critical },
                { id: "warning", label: t("warehouse7.warning", "Peringatan"), count: counts.warning },
                { id: "offline", label: t("warehouse7.offline", "Offline"), count: counts.offline },
                { id: "low_battery", label: t("warehouse7.lowBattery", "Baterai Lemah"), count: counts.lowBattery }
              ].map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setStatusFilter(pill.id as any)}
                  className={`px-3 py-1 rounded-full border text-xs font-bold transition inline-flex items-center gap-1.5 cursor-pointer ${
                    statusFilter === pill.id
                      ? "bg-[#1f6fb5] text-white border-[#1f6fb5] shadow-sm"
                      : "bg-white dark:bg-slate-900 text-[#47729f] dark:text-slate-300 border-[#acd3ff] dark:border-slate-800 hover:bg-[#1f6fb5]/10"
                  }`}
                >
                  <span>{pill.label}</span>
                  <span className="px-1.5 py-0.2 rounded-full bg-black/10 dark:bg-white/10 text-[10px]">
                    {pill.count}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>

        {filteredDevices.length > 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {filteredDevices.map((dev) => {
              const isSelected = selectedDeviceId === dev.deviceId;
              const borderAccent =
                dev.status === "critical"
                  ? "border-l-4 border-l-rose-500"
                  : dev.status === "warning"
                  ? "border-l-4 border-l-amber-500"
                  : dev.status === "normal"
                  ? "border-l-4 border-l-emerald-500"
                  : "border-l-4 border-l-slate-300 dark:border-l-slate-700";

              const badgeStyle =
                dev.status === "critical"
                  ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                  : dev.status === "warning"
                  ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                  : dev.status === "normal"
                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                  : "bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400";

              const localizedStatus =
                dev.status === "critical"
                  ? t("warehouse7.critical", "KRITIS")
                  : dev.status === "warning"
                  ? t("warehouse7.warning", "PERINGATAN")
                  : dev.status === "normal"
                  ? t("warehouse7.statusNormal", "NORMAL")
                  : t("warehouse7.offline", "OFFLINE");

              return (
                <div
                  key={dev.deviceId}
                  role="button"
                  tabIndex={0}
                  onClick={() =>
                    setSelectedDeviceId((prev) => (prev === dev.deviceId ? null : dev.deviceId))
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setSelectedDeviceId((prev) => (prev === dev.deviceId ? null : dev.deviceId));
                    }
                  }}
                  className={`group rounded-xl border bg-[#fafdff] dark:bg-slate-900/60 p-4 shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md hover:border-[#1f6fb5] dark:hover:border-sky-500 cursor-pointer flex flex-col justify-between ${borderAccent} ${
                    isSelected
                      ? "border-[#1f6fb5] ring-2 ring-[#1f6fb5]/30 dark:border-sky-400 dark:ring-sky-400/25"
                      : "border-[#acd3ff] dark:border-slate-800"
                  }`}
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-base font-extrabold text-[#002b5c] dark:text-slate-100 group-hover:text-[#1f6fb5] dark:group-hover:text-sky-400 transition-colors truncate">
                          {dev.shortLocation}
                        </div>
                        <div className="text-xs font-bold text-[#47729f] dark:text-slate-400 truncate">
                          {dev.sensorTag || dev.fullLocation}
                        </div>
                      </div>
                      <span className="text-[11px] font-mono font-bold text-[#1f6fb5] dark:text-sky-400 bg-[#e8f3ff] dark:bg-sky-950/50 border border-[#acd3ff] dark:border-sky-800/50 px-2 py-0.5 rounded shrink-0">
                        #{dev.deviceId}
                      </span>
                    </div>

                    <div className="mt-2 flex items-center justify-between gap-2">
                      <span className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-extrabold uppercase ${badgeStyle}`}>
                        {localizedStatus}
                      </span>
                      <span className="text-[10px] font-bold text-[#1f6fb5] dark:text-sky-400 opacity-0 group-hover:opacity-100 transition-opacity">
                        {isSelected
                          ? language === "en"
                            ? "Highlighted on map"
                            : "Disorot di denah"
                          : language === "en"
                          ? "Click to highlight"
                          : "Klik untuk sorot"}
                      </span>
                    </div>

                    <div className="mt-3 grid grid-cols-2 gap-2">
                      <div>
                        <div className="text-[10px] font-bold uppercase tracking-wider text-[#47729f] dark:text-slate-400">
                          {t("warehouse7.tempLabel", "SUHU")}
                        </div>
                        <div
                          className={`text-2xl font-extrabold font-mono mt-0.5 ${
                            dev.status === "critical"
                              ? "text-rose-600 dark:text-rose-400"
                              : "text-[#002b5c] dark:text-slate-100"
                          }`}
                        >
                          {dev.suhu !== null ? `${formatNumId(dev.suhu, 1)}°C` : "— °C"}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] font-bold uppercase tracking-wider text-[#47729f] dark:text-slate-400">
                          RH
                        </div>
                        <div className="text-xl font-extrabold font-mono mt-1 text-[#1f6fb5] dark:text-sky-400">
                          {dev.humi !== null ? `${formatNumId(dev.humi, 1)}%` : "— %"}
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="mt-3 pt-2.5 border-t border-[#acd3ff]/40 dark:border-slate-800 flex items-center justify-between text-xs text-[#47729f] dark:text-slate-400 font-semibold">
                    <BatteryIndicator level={dev.baterai} />
                    <span>{formatRelativeTime(dev.lastSeen, language)}</span>
                  </div>
                </div>
              );
            })}
          </div>
        ) : devices.length > 0 ? (
          <div className="rounded-xl border border-dashed border-[#acd3ff] dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/40 p-6 text-center space-y-2">
            <div className="text-sm font-extrabold text-[#002b5c] dark:text-slate-100">
              {t("warehouse7.notFoundTitle", "Not Found")}
            </div>
            <p className="text-xs text-[#47729f] dark:text-slate-400 max-w-md mx-auto">
              {t("warehouse7.notFoundDesc", "Tidak ada perangkat yang sesuai dengan filter atau pencarian saat ini.")}
            </p>
            <button
              type="button"
              onClick={() => {
                setStatusFilter("all");
                setSearchQuery("");
              }}
              className="mt-1 px-3.5 py-1.5 rounded-lg bg-[#1f6fb5] hover:bg-[#195a94] text-white text-xs font-bold transition shadow-sm cursor-pointer"
            >
              {t("warehouse7.resetFilterBtn", "Tampilkan Semua")}
            </button>
          </div>
        ) : (
          <div className="rounded-xl border border-dashed border-[#acd3ff] dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/40 p-6 text-center">
            <div className="text-sm font-bold text-[#002b5c] dark:text-slate-200">
              {t("warehouse7.noDevicesTitle", "Belum Ada Perangkat Warehouse 7")}
            </div>
            <p className="mt-1 text-xs text-[#47729f] dark:text-slate-400 max-w-md mx-auto">
              {t("warehouse7.noDevicesDesc", "Hubungkan API di tab Konfigurasi.")}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
