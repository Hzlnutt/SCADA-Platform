import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  PltsWeatherSvgIcon,
  getPltsWeatherMeta,
  type PltsWeatherKey,
  type PltsWeatherPayload
} from "../../components/electricity/pltsWeatherChart";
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

interface Wh7AhuUnitCardData {
  id: string;
  name: string;
  positionId: string;
  positionEn: string;
  airflow: string;
  isOn: boolean | null;
  temperature: number | null;
  cu1On: boolean | null;
  cu2On: boolean | null;
}

const DEFAULT_WH7_AHU_UNITS: Wh7AhuUnitCardData[] = [
  { id: "ahu-01", name: "AHU-01", positionId: "Sisi Barat • Jalur Utara", positionEn: "West Wall • North Duct", airflow: "8.000 CFM", isOn: null, temperature: null, cu1On: null, cu2On: null },
  { id: "ahu-02", name: "AHU-02", positionId: "Sisi Barat • Jalur Tengah", positionEn: "West Wall • Center Duct", airflow: "8.000 CFM", isOn: null, temperature: null, cu1On: null, cu2On: null },
  { id: "ahu-03", name: "AHU-03", positionId: "Sisi Barat • Jalur Selatan", positionEn: "West Wall • South Duct", airflow: "8.000 CFM", isOn: null, temperature: null, cu1On: null, cu2On: null },
  { id: "ahu-04", name: "AHU-04", positionId: "Sisi Utara • Jalur Selatan", positionEn: "North Wall • South Duct", airflow: "8.000 CFM", isOn: null, temperature: null, cu1On: null, cu2On: null },
  { id: "ahu-05", name: "AHU-05", positionId: "Sisi Utara • Jalur Tengah", positionEn: "North Wall • Center Duct", airflow: "8.000 CFM", isOn: null, temperature: null, cu1On: null, cu2On: null },
  { id: "ahu-06", name: "AHU-06", positionId: "Sisi Utara • Jalur Utara", positionEn: "North Wall • North Duct", airflow: "8.000 CFM", isOn: null, temperature: null, cu1On: null, cu2On: null }
];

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
  const [pltsWeather, setPltsWeather] = useState<PltsWeatherPayload | null>(null);
  const [weatherLoading, setWeatherLoading] = useState<boolean>(true);
  const [weatherError, setWeatherError] = useState<boolean>(false);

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
  const [monthCostRp, setMonthCostRp] = useState<number | null>(null);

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
      const todayStr = getTodayDateStr();
      const res = await getJson<{ success: boolean; data: Warehouse7TrendPayload }>(
        `/warehouse/wh7/trend?filter=custom&start=${encodeURIComponent(todayStr)}&end=${encodeURIComponent(todayStr)}&deviceMode=all`
      );
      if (res?.data) setTrend24h(res.data);
    } catch {
      // zero dummy fallback
    }
  }, []);

  // Live factory outdoor weather & temperature from the same Weather API used by PV/PLTS chart
  const fetchLiveWeather = useCallback(async (isInitial = false) => {
    if (isInitial) setWeatherLoading(true);
    try {
      const todayStr = getTodayDateStr();
      const qs = new URLSearchParams({
        date: todayStr,
        from: todayStr,
        to: todayStr
      });
      const res = await getJson<{ data?: PltsWeatherPayload }>(`/analytics/solar/weather?${qs.toString()}`);
      if (res?.data) {
        setPltsWeather(res.data);
        setWeatherError(false);
      }
    } catch {
      setWeatherError(true);
    } finally {
      setWeatherLoading(false);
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
      const monthReportParams = new URLSearchParams({
        category: "energy",
        factory: "f2",
        tag: "pm226",
        machine: "PM226",
        granularity: "hour",
        startDate: `${currMonth}-01`,
        endDate: todayStr
      });
      const monthParams = new URLSearchParams({
        machine: "F2 WH-7",
        pmId: "PM226",
        configKey: "pm226",
        currentMonth: currMonth,
        comparisonMonth: prevMonth
      });

      const [todayRes, monthReportRes, monthRes] = await Promise.all([
        getJson<{ data: Array<{ timestamp?: string; kwh: number | null }> }>(
          `/analytics/electricity/report?${todayParams.toString()}`
        ).catch(() => null),
        getJson<{ data: Array<{ timestamp?: string; kwh: number | null }> }>(
          `/analytics/electricity/report?${monthReportParams.toString()}`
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

      let calcMonthKwh: number | null = null;
      if (monthRes?.currentMonth?.daily && Array.isArray(monthRes.currentMonth.daily)) {
        const mTotal = monthRes.currentMonth.daily.reduce(
          (acc, v) => acc + (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0),
          0
        );
        calcMonthKwh = Number(mTotal.toFixed(1));
        setMonthKwh(calcMonthKwh);
      }

      if (monthReportRes && Array.isArray(monthReportRes.data)) {
        let mSumCost = 0;
        let mHasAny = false;
        for (const row of monthReportRes.data) {
          const val = row?.kwh !== null && row?.kwh !== undefined ? Number(row.kwh) : 0;
          if (Number.isFinite(val) && val > 0) {
            mHasAny = true;
            const hrMatch = /(\d{2}):/.exec(String(row.timestamp || ""));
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
    } catch {
      // non-fatal
    }
  }, [lwbpRate, wbpRate]);

  // Subscriptions & Polling Intervals
  useEffect(() => {
    fetchOverview();
    fetchPm226Live();

    const socket = getSocket();

    const handleWh7Live = (payload: Wh7OverviewResponse) => {
      if (payload) setOverview(payload);
    };

    const handleWh7Alarm = async (payload: { alarms?: WarehouseAlarmViolation[] }) => {
      if (!payload?.alarms || payload.alarms.length === 0) return;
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

    return () => {
      socket.off("warehouse:wh7_live", handleWh7Live);
      socket.off("warehouse:wh7_alarm", handleWh7Alarm);
      socket.off("electricity:ew22_live", handlePm226Socket);
      socket.off("electricity:pm_live_update", handlePm226Socket);
      clearInterval(overviewTimer);
      clearInterval(pmTimer);
    };
  }, [fetchOverview, fetchPm226Live, language]);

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
    fetchLiveWeather(true);
    const iv = setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        fetchLiveWeather(false);
      }
    }, 60000);
    return () => clearInterval(iv);
  }, [fetchLiveWeather]);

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

  // HVAC Operational State derived strictly from PM226 active power (> 2 kW = RUNNING, <= 2 kW = MATI/OFF)
  const hvacState = useMemo<"running" | "off" | "offline">(() => {
    if (pm226Live.status === false) return "offline";
    if (pm226Live.activePowerKw !== null && pm226Live.activePowerKw > 2) return "running";
    return "off";
  }, [pm226Live.status, pm226Live.activePowerKw]);

  const hvacStatusLabel =
    hvacState === "running"
      ? "RUNNING"
      : hvacState === "offline"
      ? language === "en"
        ? "PM OFFLINE"
        : "PM OFF / MATI"
      : pm226Live.loaded
      ? language === "en"
        ? "OFF"
        : "MATI"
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

  // Live Outdoor Weather badge derived strictly from /analytics/solar/weather (PLTS Weather API)
  const liveWeatherDisplay = useMemo<{
    weatherKey: PltsWeatherKey;
    label: string;
    temperatureC: number | null;
    tooltip: string;
  } | null>(() => {
    if (!pltsWeather) return null;
    const locName = pltsWeather.location?.name || "Sidomukti, Pandaan";
    if (pltsWeather.current) {
      const cur = pltsWeather.current;
      const parts: string[] = [
        `${language === "en" ? "Outdoor Weather" : "Cuaca Luar"} (${locName}): ${cur.label}`
      ];
      if (cur.temperatureC !== null) parts.push(`${language === "en" ? "Temp" : "Suhu"} ${formatNumId(cur.temperatureC, 1)}°C`);
      if (cur.humidityPct !== null) parts.push(`RH ${Math.round(cur.humidityPct)}%`);
      if (cur.cloudPct !== null) parts.push(`${language === "en" ? "Cloud" : "Awan"} ${Math.round(cur.cloudPct)}%`);
      if (cur.windSpeedKmh !== null) parts.push(`${language === "en" ? "Wind" : "Angin"} ${formatNumId(cur.windSpeedKmh, 1)} km/j`);
      return {
        weatherKey: cur.weatherKey,
        label: cur.label,
        temperatureC: cur.temperatureC,
        tooltip: parts.join(" • ")
      };
    }
    const wibHour = Number(
      new Date().toLocaleString("en-GB", { timeZone: "Asia/Jakarta", hour: "2-digit", hour12: false })
    );
    const hrPt = Number.isFinite(wibHour) ? pltsWeather.hourly?.[wibHour] : null;
    if (hrPt) {
      return {
        weatherKey: hrPt.dominantWeatherKey,
        label: hrPt.dominantLabel,
        temperatureC: hrPt.avgTempC,
        tooltip: `${language === "en" ? "Outdoor Weather" : "Cuaca Luar"} (${locName}): ${hrPt.dominantLabel}${
          hrPt.avgTempC !== null ? ` • ${formatNumId(hrPt.avgTempC, 1)}°C` : ""
        }`
      };
    }
    return null;
  }, [pltsWeather, language]);

  // 6 AHU Units state (ready for direct PLC API mapping when connected)
  const ahuUnits = useMemo<Wh7AhuUnitCardData[]>(() => DEFAULT_WH7_AHU_UNITS, []);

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
            {/* Live Outdoor Weather & Ambient Temperature from PV/PLTS Weather API */}
            {liveWeatherDisplay ? (() => {
              const meta = getPltsWeatherMeta(liveWeatherDisplay.weatherKey);
              return (
                <div
                  title={liveWeatherDisplay.tooltip}
                  className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs font-bold shadow-xs ${meta.pillClass}`}
                >
                  <PltsWeatherSvgIcon weatherKey={liveWeatherDisplay.weatherKey} className="w-4 h-4 shrink-0" />
                  <span className="hidden sm:inline">{liveWeatherDisplay.label}</span>
                  {liveWeatherDisplay.temperatureC !== null && (
                    <span className="font-mono font-extrabold text-[13px]">
                      {formatNumId(liveWeatherDisplay.temperatureC, 1)} °C
                    </span>
                  )}
                </div>
              );
            })() : weatherLoading ? (
              <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300 text-xs font-bold animate-pulse">
                <svg className="w-3.5 h-3.5 animate-spin shrink-0" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" />
                  <path className="opacity-80" fill="currentColor" d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z" />
                </svg>
                <span>{language === "en" ? "Loading weather..." : "Memuat cuaca..."}</span>
              </div>
            ) : null}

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

      {/* ═══════════ ROW 1: 4 SYMMETRICAL EXECUTIVE KPI CARDS ═══════════ */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 items-stretch">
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
          <div className="mt-2.5 text-2xl sm:text-[26px] font-extrabold font-mono text-[#002b5c] dark:text-slate-100 leading-none">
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

        {/* KPI 2: Status HVAC (derived from PM226) */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-4 shadow-sm flex flex-col justify-between h-full transition hover:border-[#1f6fb5] dark:hover:border-sky-500">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#47729f] dark:text-slate-400">
              {language === "en" ? "HVAC Status" : "Status HVAC"}
            </span>
            <span
              className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                hvacState === "running"
                  ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
                  : "bg-rose-500/12 text-rose-600 dark:text-rose-400"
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
            className={`mt-2.5 text-2xl sm:text-[26px] font-extrabold font-mono leading-none ${
              hvacState === "running"
                ? "text-emerald-600 dark:text-emerald-400"
                : "text-rose-600 dark:text-rose-400"
            }`}
          >
            {hvacStatusLabel}
          </div>
          <div className="mt-2.5 text-[11px] font-bold text-[#47729f] dark:text-slate-400 truncate">
            {language === "en"
              ? "6 AHU Units • PM226 (> 2 kW = Running)"
              : "6 Unit AHU • PM226 (> 2 kW = Running)"}
          </div>
        </div>

        {/* KPI 3: kW Realtime (PM226 Live Active Power) */}
        <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-4 shadow-sm flex flex-col justify-between h-full transition hover:border-[#1f6fb5] dark:hover:border-sky-500">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#47729f] dark:text-slate-400">
              {language === "en" ? "Realtime Power (kW)" : "kW Realtime"}
            </span>
            <span className="w-7 h-7 rounded-lg bg-amber-500/12 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
              </svg>
            </span>
          </div>
          <div className="mt-2.5 leading-none">
            {pm226Live.status === false ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-rose-500/15 border border-rose-500/30 text-sm font-mono font-extrabold text-rose-600 dark:text-rose-400">
                <span className="w-2 h-2 rounded-full bg-rose-500" />
                PM OFF / MATI
              </span>
            ) : (
              <span className="text-2xl sm:text-[26px] font-extrabold font-mono text-[#1f6fb5] dark:text-sky-400">
                {pm226Live.activePowerKw !== null ? `${formatNumId(pm226Live.activePowerKw, 1)} kW` : "— kW"}
              </span>
            )}
          </div>
          <div className="mt-2.5 flex items-center justify-between gap-2 text-[11px] font-bold text-[#47729f] dark:text-slate-400">
            <span className="truncate">PM226 (F2 WH-7)</span>
            {pm226Live.status !== false && pm226Live.powerFactor !== null && (
              <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#e8f3ff] dark:bg-sky-950/50 text-[#1f6fb5] dark:text-sky-300 shrink-0">
                PF {pm226Live.powerFactor.toFixed(3)}
              </span>
            )}
          </div>
        </div>

        {/* KPI 4: Kepatuhan Temperatur */}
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
            className={`mt-2.5 text-2xl sm:text-[26px] font-extrabold font-mono leading-none ${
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
            {language === "en" ? "Today 00:00–23:59 (SOP)" : "Hari Ini 00:00–23:59 (SOP)"}
          </div>
        </div>
      </div>

      {/* ═══════════ MAIN GRID: LEFT/CENTER (FLOOR PLAN + TEMP + TREND + ENERGY) & FULL-HEIGHT RIGHT (SISTEM HVAC 6 AHU) ═══════════ */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* Left + Middle Columns (9/12): Top Sub-Row + Bottom Sub-Row */}
        <div className="xl:col-span-9 flex flex-col gap-4">
          {/* Top Sub-Row: Floor Plan (6) + Data Temperatur Ruangan (3) */}
          <div className="grid grid-cols-1 lg:grid-cols-9 gap-4 items-stretch">
            {/* Interactive WH-7 Floor Plan */}
            <div className="lg:col-span-6">
              <Warehouse7FloorPlan
                devices={devices}
                isDark={isDark}
                selectedDeviceId={selectedDeviceId}
                onSelectDevice={setSelectedDeviceId}
                hvacState={hvacState === "off" ? "offline" : hvacState}
                minTemp={minTemp}
                maxTemp={maxTemp}
                language={language}
              />
            </div>

            {/* Data Temperatur Ruangan */}
            <div className="lg:col-span-3 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm flex flex-col h-full overflow-hidden">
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
                {/* Expanded Sensor Value Cards Filling Vertical Space Cleanly */}
                <div
                  className={`flex-1 flex flex-col gap-2.5 ${
                    devices.length > 4 ? "max-h-[300px] overflow-y-auto scrollbar-thin pr-0.5" : ""
                  }`}
                >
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
                      const accentBar =
                        dev.status === "critical"
                          ? "border-l-4 border-l-rose-500"
                          : dev.status === "warning"
                          ? "border-l-4 border-l-amber-500"
                          : dev.status === "normal"
                          ? "border-l-4 border-l-emerald-500"
                          : "border-l-4 border-l-slate-400";
                      const badgeCls =
                        dev.status === "critical"
                          ? "bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/25"
                          : dev.status === "warning"
                          ? "bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/25"
                          : dev.status === "normal"
                          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25"
                          : "bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border border-slate-300/60 dark:border-slate-700";
                      const statusTxt =
                        dev.status === "critical"
                          ? language === "en"
                            ? "CRITICAL"
                            : "KRITIS"
                          : dev.status === "warning"
                          ? language === "en"
                            ? "WARNING"
                            : "WASPADA"
                          : dev.status === "normal"
                          ? "NORMAL"
                          : "OFFLINE";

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
                          className={`flex-1 flex flex-col justify-between rounded-xl border p-3.5 cursor-pointer transition-all ${accentBar} ${
                            isSel
                              ? "bg-[#e8f3ff] dark:bg-sky-950/45 border-[#1f6fb5] dark:border-sky-400 ring-1 ring-[#1f6fb5]/30"
                              : "bg-[#f4f9ff] dark:bg-slate-900/80 border-[#acd3ff]/70 dark:border-slate-800 hover:border-[#1f6fb5] dark:hover:border-sky-500"
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${dotColor}`} />
                              <div className="min-w-0">
                                <div className="text-sm font-extrabold text-[#002b5c] dark:text-slate-100 leading-tight truncate">
                                  {dev.shortLocation}
                                </div>
                                <div className="text-[11px] font-semibold text-[#47729f] dark:text-slate-400 truncate mt-0.5">
                                  {dev.sensorTag ? `${dev.sensorTag} • #${dev.deviceId}` : `#${dev.deviceId}`}
                                </div>
                              </div>
                            </div>
                            <span className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold tracking-wide shrink-0 ${badgeCls}`}>
                              {statusTxt}
                            </span>
                          </div>

                          <div className="mt-3 flex items-end justify-between gap-2">
                            <div>
                              <div className="text-[10px] font-bold uppercase tracking-wider text-[#47729f] dark:text-slate-400">
                                {language === "en" ? "Temperature" : "Temperatur"}
                              </div>
                              <div
                                className={`text-2xl sm:text-3xl font-extrabold font-mono leading-none mt-1 ${
                                  dev.status === "critical"
                                    ? "text-rose-600 dark:text-rose-400"
                                    : "text-[#002b5c] dark:text-slate-100"
                                }`}
                              >
                                {dev.suhu !== null ? `${formatNumId(dev.suhu, 1)} °C` : "— °C"}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })
                  ) : (
                    <div className="flex-1 rounded-xl border border-dashed border-[#acd3ff] dark:border-slate-800 flex items-center justify-center p-6 text-center text-xs font-semibold text-[#47729f] dark:text-slate-400">
                      {language === "en" ? "No sensor data received" : "Belum ada data sensor masuk"}
                    </div>
                  )}
                </div>

                {/* Bottom Summary Strip: Rata-rata | Maksimum | Minimum */}
                <div className="pt-3 border-t border-[#acd3ff]/50 dark:border-slate-800 grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-xl bg-[#f4f9ff] dark:bg-slate-900 border border-[#acd3ff]/60 dark:border-slate-800 py-2.5 px-2">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[#47729f] dark:text-slate-400">
                      {language === "en" ? "Average" : "Rata-rata"}
                    </div>
                    <div className="text-base font-extrabold font-mono text-[#002b5c] dark:text-slate-100 mt-0.5">
                      {roomTempStats.avg !== null ? `${formatNumId(roomTempStats.avg, 1)} °C` : "—"}
                    </div>
                  </div>
                  <div className="rounded-xl bg-[#f4f9ff] dark:bg-slate-900 border border-[#acd3ff]/60 dark:border-slate-800 py-2.5 px-2">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[#47729f] dark:text-slate-400">
                      {language === "en" ? "Maximum" : "Maksimum"}
                    </div>
                    <div className="text-base font-extrabold font-mono text-rose-600 dark:text-rose-400 mt-0.5">
                      {roomTempStats.max !== null ? `${formatNumId(roomTempStats.max, 1)} °C` : "—"}
                    </div>
                  </div>
                  <div className="rounded-xl bg-[#f4f9ff] dark:bg-slate-900 border border-[#acd3ff]/60 dark:border-slate-800 py-2.5 px-2">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[#47729f] dark:text-slate-400">
                      {language === "en" ? "Minimum" : "Minimum"}
                    </div>
                    <div className="text-base font-extrabold font-mono text-[#1f6fb5] dark:text-sky-400 mt-0.5">
                      {roomTempStats.min !== null ? `${formatNumId(roomTempStats.min, 1)} °C` : "—"}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Bottom Sub-Row: Simplified 24h Trend Chart (6) + Konsumsi Energi WH-7 PM226 (3) */}
          <div className="grid grid-cols-1 lg:grid-cols-9 gap-4 items-stretch flex-1">
            {/* Simplified 24h Temperature Trend Chart */}
            <div className="lg:col-span-6">
              <Warehouse7SimpleTrendChart
                trend={trend24h}
                weather={pltsWeather}
                weatherLoading={weatherLoading}
                weatherError={weatherError}
                onRetryWeather={() => fetchLiveWeather(true)}
                selectedDeviceId={selectedDeviceId}
                isDark={isDark}
                minTemp={minTemp}
                maxTemp={maxTemp}
                language={language}
              />
            </div>

            {/* Konsumsi Energi HVAC WH-7 (PM226 Real-Time) */}
            <div className="lg:col-span-3 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm flex flex-col h-full overflow-hidden">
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

              <div className="p-3.5 flex-1 flex flex-col justify-between gap-2.5">
                {/* Row 1: Daya Aktif (kW) */}
                <div className="flex-1 rounded-xl bg-[#f4f9ff] dark:bg-slate-900/80 border border-[#acd3ff]/70 dark:border-slate-800 px-3.5 py-2.5 flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#47729f] dark:text-slate-400">
                    {language === "en" ? "Active Power" : "Daya Aktif (kW)"}
                  </span>
                  {pm226Live.status === false ? (
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-rose-500/15 text-rose-600 dark:text-rose-400 text-xs font-mono font-extrabold">
                      <span className="w-2 h-2 rounded-full bg-rose-500" />
                      PM OFF / MATI
                    </span>
                  ) : (
                    <span className="text-base sm:text-lg font-extrabold font-mono text-[#1f6fb5] dark:text-sky-400">
                      {pm226Live.activePowerKw !== null ? `${formatNumId(pm226Live.activePowerKw, 1)} kW` : "— kW"}
                    </span>
                  )}
                </div>

                {/* Row 2: Energi Hari Ini */}
                <div className="flex-1 rounded-xl bg-[#f4f9ff] dark:bg-slate-900/80 border border-[#acd3ff]/70 dark:border-slate-800 px-3.5 py-2.5 flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#47729f] dark:text-slate-400">
                    {language === "en" ? "Today's Energy" : "Energi Hari Ini"}
                  </span>
                  <span className="text-base sm:text-lg font-extrabold font-mono text-[#002b5c] dark:text-slate-100">
                    {todayKwh !== null ? `${formatNumId(todayKwh, 1)} kWh` : "— kWh"}
                  </span>
                </div>

                {/* Row 3: Energi Bulan Ini */}
                <div className="flex-1 rounded-xl bg-[#f4f9ff] dark:bg-slate-900/80 border border-[#acd3ff]/70 dark:border-slate-800 px-3.5 py-2.5 flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#47729f] dark:text-slate-400">
                    {language === "en" ? "Monthly Energy" : "Energi Bulan Ini"}
                  </span>
                  <span className="text-base sm:text-lg font-extrabold font-mono text-emerald-600 dark:text-emerald-400">
                    {monthKwh !== null ? `${formatNumId(monthKwh, 1)} kWh` : "— kWh"}
                  </span>
                </div>

                {/* Row 4: Faktor Daya (PF) */}
                <div className="flex-1 rounded-xl bg-[#f4f9ff] dark:bg-slate-900/80 border border-[#acd3ff]/70 dark:border-slate-800 px-3.5 py-2.5 flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#47729f] dark:text-slate-400">
                    {language === "en" ? "Power Factor (PF)" : "Faktor Daya (PF)"}
                  </span>
                  {pm226Live.status === false ? (
                    <span className="text-sm font-mono font-extrabold text-rose-500">OFF</span>
                  ) : (
                    <span className="text-base sm:text-lg font-extrabold font-mono text-[#002b5c] dark:text-slate-100">
                      {pm226Live.powerFactor !== null ? pm226Live.powerFactor.toFixed(3) : "—"}
                    </span>
                  )}
                </div>

                {/* Row 5: Biaya Energi Hari Ini & Biaya Energi Bulan Ini (Side-by-side) */}
                <div className="flex-1 grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div className="rounded-xl bg-emerald-500/10 dark:bg-emerald-950/30 border border-emerald-500/30 px-3 py-2 flex flex-col justify-center gap-0.5 min-w-0">
                    <span className="text-[10.5px] font-bold text-emerald-800 dark:text-emerald-300 truncate">
                      {language === "en" ? "Today's Cost" : "Biaya Hari Ini"}
                    </span>
                    <span className="text-sm sm:text-[15px] font-extrabold font-mono text-emerald-700 dark:text-emerald-300 truncate">
                      {todayCostRp !== null ? formatCurrencyRp(todayCostRp) : "—"}
                    </span>
                  </div>
                  <div className="rounded-xl bg-teal-500/10 dark:bg-teal-950/30 border border-teal-500/30 px-3 py-2 flex flex-col justify-center gap-0.5 min-w-0">
                    <span className="text-[10.5px] font-bold text-teal-800 dark:text-teal-300 truncate">
                      {language === "en" ? "Monthly Cost" : "Biaya Bulan Ini"}
                    </span>
                    <span className="text-sm sm:text-[15px] font-extrabold font-mono text-teal-700 dark:text-teal-300 truncate">
                      {monthCostRp !== null ? formatCurrencyRp(monthCostRp) : "—"}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Right Full-Height Column (3/12): Sistem HVAC (6 Individual AHU Cards, Stretched to Bottom) */}
        <div className="xl:col-span-3 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm flex flex-col h-full overflow-hidden">
          <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 flex items-center justify-between gap-2 bg-[#f8fbff] dark:bg-slate-900/50">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-7 h-7 rounded-lg bg-[#1f6fb5]/12 text-[#1f6fb5] dark:text-sky-400 border border-[#acd3ff] dark:border-sky-800/50 flex items-center justify-center shrink-0">
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
                  <circle cx="12" cy="12" r="3" />
                </svg>
              </span>
              <div className="min-w-0">
                <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                  {language === "en" ? "HVAC System (6 AHU)" : "Sistem HVAC (6 AHU)"}
                </h3>
                <p className="text-[10px] font-semibold text-[#47729f] dark:text-slate-400 truncate">
                  6 × 8.000 CFM · ESP 200 Pa
                </p>
              </div>
            </div>

            {/* Overall Dual Status Capsule (ON/OFF + PM226 kW) */}
            <div className="inline-flex items-center rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-950 overflow-hidden shrink-0">
              <span
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 text-[9.5px] font-extrabold ${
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
              <span className="h-3.5 w-px bg-[#acd3ff]/70 dark:bg-slate-700" />
              <span
                className={`px-1.5 py-0.5 text-[10px] font-mono font-extrabold whitespace-nowrap ${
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
          </div>

          <div className="p-3.5 flex-1 flex flex-col gap-2.5">
            {/* Subtle PLC Integration Note */}
            <div className="px-2.5 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/20 flex items-center justify-between gap-2 text-[10px] font-bold text-amber-700 dark:text-amber-300">
              <span>{language === "en" ? "Per-AHU PLC Telemetry" : "Telemetri PLC per Unit AHU"}</span>
              <span className="px-1.5 py-0.2 rounded bg-amber-500/15 text-[9.5px] font-extrabold shrink-0">
                {apiUnavailableLabel}
              </span>
            </div>

            {/* 6 Individual AHU Cards (AHU-01 .. AHU-06) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-1 gap-2.5 flex-1">
              {ahuUnits.map((ahu) => {
                const ahuOn = ahu.isOn === true;
                const cu1On = ahu.cu1On === true;
                const cu2On = ahu.cu2On === true;

                return (
                  <div
                    key={ahu.id}
                    className={`rounded-xl border p-2.5 flex flex-col justify-between transition-all ${
                      ahuOn
                        ? "bg-emerald-500/5 dark:bg-emerald-950/15 border-emerald-500/35"
                        : "bg-[#f8fbff] dark:bg-slate-900/70 border-[#acd3ff]/70 dark:border-slate-800 hover:border-[#1f6fb5]/60 dark:hover:border-sky-600/60"
                    }`}
                  >
                    {/* Card Top Row: AHU Name + Location (Left) & Main AHU ON/OFF Badge (Right) */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              ahuOn ? "bg-emerald-500 animate-pulse" : "bg-rose-500"
                            }`}
                          />
                          <span className="text-xs font-extrabold text-[#002b5c] dark:text-slate-100 leading-tight">
                            {ahu.name}
                          </span>
                        </div>
                        <div className="text-[10px] font-semibold text-[#47729f] dark:text-slate-400 truncate pl-3.5">
                          {language === "en" ? ahu.positionEn : ahu.positionId}
                        </div>
                      </div>

                      <span
                        title={ahu.isOn === null ? apiUnavailableLabel : undefined}
                        className={`inline-flex items-center justify-center gap-1 min-w-[50px] px-2 py-0.5 rounded-md text-[10px] font-extrabold border shrink-0 ${
                          ahuOn
                            ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                            : "bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/25"
                        }`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            ahuOn ? "bg-emerald-500 animate-pulse" : "bg-rose-500"
                          }`}
                        />
                        {ahuOn ? "ON" : "OFF"}
                      </span>
                    </div>

                    {/* Card Bottom Row: 3 Symmetrical Sub-Indicators (Temperature | CU-1 | CU-2) */}
                    <div className="mt-2 pt-2 border-t border-[#acd3ff]/40 dark:border-slate-800/90 grid grid-cols-3 gap-1.5">
                      {/* Temperature */}
                      <div
                        title={ahu.temperature === null ? apiUnavailableLabel : undefined}
                        className="rounded-lg bg-white dark:bg-slate-950/90 border border-[#acd3ff]/50 dark:border-slate-800 px-2 py-1 text-center"
                      >
                        <div className="text-[9px] font-bold uppercase tracking-wider text-[#47729f] dark:text-slate-400">
                          Temp
                        </div>
                        <div className="text-[11px] font-mono font-extrabold text-[#002b5c] dark:text-slate-100 mt-0.5">
                          {ahu.temperature !== null ? `${formatNumId(ahu.temperature, 1)} °C` : "— °C"}
                        </div>
                      </div>

                      {/* CU-1 Status ON/OFF */}
                      <div
                        title={ahu.cu1On === null ? apiUnavailableLabel : undefined}
                        className="rounded-lg bg-white dark:bg-slate-950/90 border border-[#acd3ff]/50 dark:border-slate-800 px-2 py-1 text-center"
                      >
                        <div className="text-[9px] font-bold uppercase tracking-wider text-[#47729f] dark:text-slate-400">
                          CU-1
                        </div>
                        <div className="mt-0.5">
                          <span
                            className={`inline-flex items-center gap-1 px-1.5 py-0.2 rounded text-[9.5px] font-extrabold ${
                              cu1On
                                ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                : "bg-rose-500/12 text-rose-700 dark:text-rose-300"
                            }`}
                          >
                            <span className={`w-1.5 h-1.5 rounded-full ${cu1On ? "bg-emerald-500" : "bg-rose-500"}`} />
                            {cu1On ? "ON" : "OFF"}
                          </span>
                        </div>
                      </div>

                      {/* CU-2 Status ON/OFF */}
                      <div
                        title={ahu.cu2On === null ? apiUnavailableLabel : undefined}
                        className="rounded-lg bg-white dark:bg-slate-950/90 border border-[#acd3ff]/50 dark:border-slate-800 px-2 py-1 text-center"
                      >
                        <div className="text-[9px] font-bold uppercase tracking-wider text-[#47729f] dark:text-slate-400">
                          CU-2
                        </div>
                        <div className="mt-0.5">
                          <span
                            className={`inline-flex items-center gap-1 px-1.5 py-0.2 rounded text-[9.5px] font-extrabold ${
                              cu2On
                                ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                : "bg-rose-500/12 text-rose-700 dark:text-rose-300"
                            }`}
                          >
                            <span className={`w-1.5 h-1.5 rounded-full ${cu2On ? "bg-emerald-500" : "bg-rose-500"}`} />
                            {cu2On ? "ON" : "OFF"}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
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
    </div>
  );
}
