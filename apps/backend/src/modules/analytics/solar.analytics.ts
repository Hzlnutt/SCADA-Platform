import { getPostgresPool } from "../../database/postgres";
import { getTariffForDate, ElectricityTariff } from "./electricity.analytics";
import {
  getPltsWeatherForAnalytics,
  type PltsWeatherPayload
} from "../../services/plts-weather.service";

// Helper to format date string as YYYY-MM-DD for WIB
function getWibDateString(date: Date): string {
  const wibTime = new Date(date.getTime() + 7 * 60 * 60 * 1000);
  const y = wibTime.getUTCFullYear();
  const m = String(wibTime.getUTCMonth() + 1).padStart(2, "0");
  const d = String(wibTime.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatWibTimestamp(date: Date): string {
  const wibTime = new Date(date.getTime() + 7 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${wibTime.getUTCFullYear()}-${pad(wibTime.getUTCMonth() + 1)}-${pad(wibTime.getUTCDate())} ${pad(wibTime.getUTCHours())}:${pad(wibTime.getUTCMinutes())}:${pad(wibTime.getUTCSeconds())}`;
}

export interface SolarLiveItem {
  status: boolean;
  activePower?: number | null;
  peakDemand?: number | null;
  totalKwh?: number | null;
  totalKvarh?: number | null;
  frequency?: number | null;
  voltAb?: number | null;
  voltBc?: number | null;
  voltCa?: number | null;
  voltAn?: number | null;
  voltBn?: number | null;
  voltCn?: number | null;
  powerFactor?: number | null;
}

export interface SolarLiveState {
  t_stamp: Date | string;
  poi1: SolarLiveItem;
  poi2: SolarLiveItem;
  totalKwh?: number | null;
  online?: boolean;
  status?: boolean;
}

// In-memory cache for latest live reading
let latestSolarLiveState: SolarLiveState | null = null;

export const setLatestSolarLiveState = (state: SolarLiveState) => {
  latestSolarLiveState = state;
};

export const getLatestSolarLiveState = (): SolarLiveState | null => {
  return latestSolarLiveState;
};

export interface SolarAnalyticsResult {
  summary: {
    totalKwh: number;
    totalWbpKwh?: number;
    totalLwbpKwh?: number;
    todayKwh: number;
    todayWbpKwh?: number;
    todayLwbpKwh?: number;
    monthlyKwh: number;
    monthlyWbpKwh?: number;
    monthlyLwbpKwh?: number;
    poi1MonthlyKwh?: number;
    poi2MonthlyKwh?: number;
    yearlyKwh: number;
    estimasiBiaya: number;
    estimasiBiayaTerhindarPln?: number;
    todayCost: number;
    todayBiayaTerhindarPln?: number;
    todayBiayaPv?: number;
    todayPenghematan?: number;
    monthlyBiayaTerhindarPln?: number;
    monthlyBiayaPv?: number;
    monthlyPenghematan?: number;
    monthlySavingsRate?: number;
    savingsRate?: number;
    poi1TodayKwh: number;
    poi2TodayKwh: number;
    poi1TotalKwh: number;
    poi2TotalKwh: number;
    poi1PeakDemand: number;
    poi1PeakDemandTs?: string | null;
    poi2PeakDemand: number;
    poi2PeakDemandTs?: string | null;
    peakDemand: number;
    peakDemandTs?: string | null;
    rangePoi1PeakDemand?: number;
    rangePoi1PeakDemandTs?: string | null;
    rangePoi2PeakDemand?: number;
    rangePoi2PeakDemandTs?: string | null;
    rangePeakDemand?: number;
    rangePeakDemandTs?: string | null;
    rangePoi1Kwh?: number;
    rangePoi2Kwh?: number;
    solarRate?: number;
    lwbpRate?: number;
    wbpRate?: number;
    pvRate?: number;
    estimasiBiayaPv?: number;
    estimasiPenghematan?: number;
  };
  charts: {
    hourly: number[];
    hourlyPoi1: number[];
    hourlyPoi2: number[];
    daily: {
      day: string;
      poi1: number;
      poi2: number;
      total: number;
      wbp?: number;
      lwbp?: number;
      avoidedCost?: number;
      savings?: number;
    }[];
    monthly: { month: string; poi1: number; poi2: number; total: number; wbp?: number; lwbp?: number; avoidedCost?: number; savings?: number }[];
    currentHour?: number;
    progressiveMinute?: number | null;
  };
  live: SolarLiveState | null;
  weather?: PltsWeatherPayload;
}

export const getSolarAnalytics = async (
  fromStr?: string,
  toStr?: string,
  year?: number
): Promise<SolarAnalyticsResult> => {
  const pool = getPostgresPool();

  const todayStr = getWibDateString(new Date());
  const todayWibYear = parseInt(todayStr.slice(0, 4), 10);
  const selectedYear = year || (fromStr ? parseInt(fromStr.split("-")[0], 10) : todayWibYear);
  const currentMonthStr = todayStr.substring(0, 7);

  // Format local WIB timestamps for PostgreSQL timestamp without time zone strictly in UTC+7
  // (immune to server OS timezone UTC vs WIB). Include ±2h boundary margin for Standar A hourly diffs.
  const pad = (n: number) => String(n).padStart(2, "0");
  const fromDate = new Date(`${fromStr || `${selectedYear}-01-01`}T00:00:00+07:00`);
  const baselineDate = new Date(fromDate.getTime() - 2 * 60 * 60 * 1000);
  const fromQueryVal = formatWibTimestamp(baselineDate);

  const toDate = new Date(`${toStr || `${selectedYear}-12-31`}T23:59:59+07:00`);
  const toPlusDate = new Date(toDate.getTime() + 2 * 60 * 60 * 1000);
  const toQueryVal = formatWibTimestamp(toPlusDate);

  // Strict query boundaries for peak demand and metrics to prevent leaking into adjacent days
  const fromBase = fromStr ? `${fromStr} 00:00:00` : `${selectedYear}-01-01 00:00:00`;
  const toBase = toStr ? `${toStr} 23:59:59` : `${selectedYear}-12-31 23:59:59`;

  // Fetch electricity tariff for cost savings estimation (PostgreSQL global_configs)
  let configDoc: any = null;
  try {
    const pgRes = await pool.query("SELECT value FROM global_configs WHERE key = 'utility' LIMIT 1");
    configDoc = pgRes.rows[0]?.value;
  } catch {}

  const tariffs: ElectricityTariff[] = configDoc?.electricityTariffs && configDoc.electricityTariffs.length > 0
    ? configDoc.electricityTariffs
    : [{ validFrom: "2026-01", wbpRate: configDoc?.wbpRate || 1553.67, lwbpRate: configDoc?.lwbpRate || 1035.78 }];

  const currentTariff = getTariffForDate(todayStr, tariffs);
  const solarRate = currentTariff.lwbpRate;
  const pvRate = (typeof configDoc?.pvRate === "number" && configDoc.pvRate > 0) ? configDoc.pvRate : 549;

  let records: { ts_text: string; poi_1: number | null; poi_2: number | null; total: number | null }[] = [];
  try {
    const res = await pool.query(`
      SELECT 
        to_char(t_stamp, 'YYYY-MM-DD HH24:00:00') as ts_text,
        NULLIF(MAX(CASE WHEN poi_id = 'POI_1' THEN total_kwh END)::float, 0) as poi_1,
        NULLIF(MAX(CASE WHEN poi_id = 'POI_2' THEN total_kwh END)::float, 0) as poi_2,
        (COALESCE(NULLIF(MAX(CASE WHEN poi_id = 'POI_1' THEN total_kwh END), 0), 0) + 
         COALESCE(NULLIF(MAX(CASE WHEN poi_id = 'POI_2' THEN total_kwh END), 0), 0))::float as total
      FROM electric_plts_telemetry
      WHERE t_stamp >= $1 AND t_stamp <= $2
      GROUP BY ts_text
      ORDER BY ts_text ASC
    `, [fromQueryVal, toQueryVal]);
    records = res.rows;
  } catch (err) {
    console.warn("Failed to query electric_plts_telemetry:", err);
  }

  // Live state is retrieved for real-time summary indicators and latest delta
  const live = getLatestSolarLiveState();

  // Hourly maps: DateStr -> Array(24) computed directly from PostgreSQL cumulative total_kwh
  const hourlyMapPoi1 = new Map<string, number[]>();
  const hourlyMapPoi2 = new Map<string, number[]>();
  const hourlyMapTotal = new Map<string, number[]>();

  // Raw daily totals per date before range aggregation
  const rawDailyPoi1 = new Map<string, number>();
  const rawDailyPoi2 = new Map<string, number>();

  // Final in-range Daily maps: DateStr -> number
  const dailyMapPoi1 = new Map<string, number>();
  const dailyMapPoi2 = new Map<string, number>();
  const dailyMapTotal = new Map<string, number>();
  const dailyMapWbp = new Map<string, number>();
  const dailyMapLwbp = new Map<string, number>();

  // Monthly maps: MonthStr -> number
  const monthlyMapPoi1 = new Map<string, number>();
  const monthlyMapPoi2 = new Map<string, number>();
  const monthlyMapTotal = new Map<string, number>();
  const monthlyMapWbp = new Map<string, number>();
  const monthlyMapLwbp = new Map<string, number>();

  let totalKwh = 0;
  let totalWbpKwh = 0;
  let totalLwbpKwh = 0;

  let todayKwh = 0;
  let todayWbpKwh = 0;
  let todayLwbpKwh = 0;

  let monthlyKwh = 0;
  let monthlyWbpKwh = 0;
  let monthlyLwbpKwh = 0;

  let yearlyKwh = 0;

  let totalAvoidedCost = 0;
  let todayAvoidedCost = 0;
  let monthlyAvoidedCost = 0;

  let poi1TodayKwh = 0;
  let poi2TodayKwh = 0;
  let poi1PeakDemand = 0;
  let poi1PeakDemandTs: Date | null = null;
  let poi2PeakDemand = 0;
  let poi2PeakDemandTs: Date | null = null;

  for (let i = 1; i < records.length; i++) {
    const prev = records[i - 1];
    const curr = records[i];

    const prevDateObj = new Date(prev.ts_text);
    const currDateObj = new Date(curr.ts_text);
    const timeDiffMs = currDateObj.getTime() - prevDateObj.getTime();

    let diffPoi1 = 0;
    if (curr.poi_1 !== null && prev.poi_1 !== null && curr.poi_1 > 0 && prev.poi_1 > 0 && timeDiffMs <= 24 * 60 * 60 * 1000) {
      diffPoi1 = Math.max(0, curr.poi_1 - prev.poi_1);
    }

    let diffPoi2 = 0;
    if (curr.poi_2 !== null && prev.poi_2 !== null && curr.poi_2 > 0 && prev.poi_2 > 0 && timeDiffMs <= 24 * 60 * 60 * 1000) {
      diffPoi2 = Math.max(0, curr.poi_2 - prev.poi_2);
    }

    const diffTot = diffPoi1 + diffPoi2;

    // Sesuai kaidah metering SCADA: energi selisih (curr - prev) terjadi selama interval [prev, curr]
    // dan dicatat pada jam awal interval (prevHour & prevDateStr), misal: kWh jam 10:00 - kWh jam 09:00 = konsumsi jam 09:00
    const prevTs = prev.ts_text.split(".")[0];
    const [prevDateStr, prevTimeStr = "00:00:00"] = prevTs.split(" ");
    const prevHour = parseInt(prevTimeStr.split(":")[0], 10);

    const dateStr = prevDateStr;
    const targetHour = prevHour;

    rawDailyPoi1.set(dateStr, (rawDailyPoi1.get(dateStr) || 0) + diffPoi1);
    rawDailyPoi2.set(dateStr, (rawDailyPoi2.get(dateStr) || 0) + diffPoi2);

    if (!hourlyMapPoi1.has(dateStr)) hourlyMapPoi1.set(dateStr, Array.from({ length: 24 }, () => 0));
    if (!hourlyMapPoi2.has(dateStr)) hourlyMapPoi2.set(dateStr, Array.from({ length: 24 }, () => 0));
    if (!hourlyMapTotal.has(dateStr)) hourlyMapTotal.set(dateStr, Array.from({ length: 24 }, () => 0));

    if (targetHour >= 0 && targetHour < 24) {
      hourlyMapPoi1.get(dateStr)![targetHour] += diffPoi1;
      hourlyMapPoi2.get(dateStr)![targetHour] += diffPoi2;
      hourlyMapTotal.get(dateStr)![targetHour] += diffTot;
    }
  }

  // Aggregate final in-range daily, monthly, WBP/LWBP, and cost metrics directly from database hourly deltas
  const allNormalizedDates = Array.from(new Set([...rawDailyPoi1.keys(), ...rawDailyPoi2.keys()])).sort();
  for (const dateStr of allNormalizedDates) {
    const inRange = (!fromStr || dateStr >= fromStr) && (!toStr || dateStr <= toStr);
    if (!inRange) continue;

    const p1 = rawDailyPoi1.get(dateStr) || 0;
    const p2 = rawDailyPoi2.get(dateStr) || 0;
    const dayTot = p1 + p2;
    const monthStr = dateStr.substring(0, 7);
    const isToday = dateStr === todayStr;
    const isCurrentMonth = monthStr === currentMonthStr;
    const recordTariff = getTariffForDate(dateStr, tariffs);

    const dayHours = hourlyMapTotal.get(dateStr) || Array.from({ length: 24 }, () => 0);
    let dayWbp = 0;
    let dayLwbp = 0;
    for (let h = 0; h < 24; h++) {
      const hv = dayHours[h] || 0;
      if (h >= 17 && h <= 21) dayWbp += hv;
      else dayLwbp += hv;
    }
    // Guarantee exact reconciliation between daily total and WBP+LWBP
    const hourSum = dayWbp + dayLwbp;
    if (Math.abs(dayTot - hourSum) > 0.0001) {
      dayLwbp = Math.max(0, dayTot - dayWbp);
    }

    const dayAvoidedCost = (dayWbp * recordTariff.wbpRate) + (dayLwbp * recordTariff.lwbpRate);

    dailyMapPoi1.set(dateStr, p1);
    dailyMapPoi2.set(dateStr, p2);
    dailyMapTotal.set(dateStr, dayTot);
    dailyMapWbp.set(dateStr, dayWbp);
    dailyMapLwbp.set(dateStr, dayLwbp);

    monthlyMapPoi1.set(monthStr, (monthlyMapPoi1.get(monthStr) || 0) + p1);
    monthlyMapPoi2.set(monthStr, (monthlyMapPoi2.get(monthStr) || 0) + p2);
    monthlyMapTotal.set(monthStr, (monthlyMapTotal.get(monthStr) || 0) + dayTot);
    monthlyMapWbp.set(monthStr, (monthlyMapWbp.get(monthStr) || 0) + dayWbp);
    monthlyMapLwbp.set(monthStr, (monthlyMapLwbp.get(monthStr) || 0) + dayLwbp);

    totalWbpKwh += dayWbp;
    totalLwbpKwh += dayLwbp;
    totalAvoidedCost += dayAvoidedCost;
    totalKwh += dayTot;
    yearlyKwh += dayTot;

    if (isToday) {
      todayWbpKwh += dayWbp;
      todayLwbpKwh += dayLwbp;
      todayAvoidedCost += dayAvoidedCost;
      todayKwh += dayTot;
      poi1TodayKwh += p1;
      poi2TodayKwh += p2;
    }
    if (isCurrentMonth) {
      monthlyWbpKwh += dayWbp;
      monthlyLwbpKwh += dayLwbp;
      monthlyAvoidedCost += dayAvoidedCost;
      monthlyKwh += dayTot;
    }
  }

  // Add current ongoing hour's live generation to summary totals (without affecting completed hourly chart bars)
  let appliedDeltaPoi1 = 0;
  let appliedDeltaPoi2 = 0;
  let appliedDeltaTot = 0;

  if (live && records.length > 0) {
    const lastRec = records[records.length - 1];
    const lastTs = (lastRec.ts_text || "").split(".")[0];
    const [lastDateStr] = lastTs.split(" ");
    if (lastDateStr === todayStr) {
      const livePoi1 = (live.poi1?.status && typeof live.poi1.totalKwh === "number") ? live.poi1.totalKwh : null;
      const livePoi2 = (live.poi2?.status && typeof live.poi2.totalKwh === "number") ? live.poi2.totalKwh : null;

      let deltaPoi1 = 0;
      if (livePoi1 !== null && lastRec.poi_1 !== null && livePoi1 >= lastRec.poi_1) {
        deltaPoi1 = livePoi1 - lastRec.poi_1;
      }
      let deltaPoi2 = 0;
      if (livePoi2 !== null && lastRec.poi_2 !== null && livePoi2 >= lastRec.poi_2) {
        deltaPoi2 = livePoi2 - lastRec.poi_2;
      }
      const deltaTot = deltaPoi1 + deltaPoi2;
      if (deltaTot > 0) {
        appliedDeltaPoi1 = deltaPoi1;
        appliedDeltaPoi2 = deltaPoi2;
        appliedDeltaTot = deltaTot;
        totalKwh += deltaTot;
        todayKwh += deltaTot;
        yearlyKwh += deltaTot;
        monthlyKwh += deltaTot;
        poi1TodayKwh += deltaPoi1;
        poi2TodayKwh += deltaPoi2;

        const nowWib = new Date(new Date().getTime() + 7 * 60 * 60 * 1000);
        const currentWibHour = nowWib.getUTCHours();
        const isCurrentWbp = currentWibHour >= 17 && currentWibHour <= 21;
        const curTariff = getTariffForDate(todayStr, tariffs);
        const curAvoidedRate = isCurrentWbp ? curTariff.wbpRate : curTariff.lwbpRate;
        const deltaAvoided = deltaTot * curAvoidedRate;

        if (isCurrentWbp) {
          totalWbpKwh += deltaTot;
          todayWbpKwh += deltaTot;
          monthlyWbpKwh += deltaTot;
        } else {
          totalLwbpKwh += deltaTot;
          todayLwbpKwh += deltaTot;
          monthlyLwbpKwh += deltaTot;
        }
        totalAvoidedCost += deltaAvoided;
        todayAvoidedCost += deltaAvoided;
        monthlyAvoidedCost += deltaAvoided;
      }
    }
  }

  // Live API register
  if (live?.poi1?.peakDemand) {
    poi1PeakDemand = live.poi1.peakDemand;
    poi1PeakDemandTs = live.t_stamp ? new Date(live.t_stamp) : new Date();
  }
  if (live?.poi2?.peakDemand) {
    poi2PeakDemand = live.poi2.peakDemand;
    poi2PeakDemandTs = live.t_stamp ? new Date(live.t_stamp) : new Date();
  }

  const rangePoi1PeakDemand = poi1PeakDemand > 0 ? poi1PeakDemand : (live?.poi1?.peakDemand || 0);
  const rangePoi2PeakDemand = poi2PeakDemand > 0 ? poi2PeakDemand : (live?.poi2?.peakDemand || 0);
  const rangePeakDemand = rangePoi1PeakDemand + rangePoi2PeakDemand;
  const peakDemandTs: Date | null = poi2PeakDemand >= poi1PeakDemand ? (poi2PeakDemandTs || poi1PeakDemandTs) : (poi1PeakDemandTs || poi2PeakDemandTs);

  const isSingleDay = Boolean(fromStr && toStr && fromStr === toStr);
  const isTodayInRange = (!fromStr || todayStr >= fromStr) && (!toStr || todayStr <= toStr);

  let targetDate = isSingleDay ? fromStr! : (isTodayInRange ? todayStr : (toStr || todayStr));
  if (!hourlyMapTotal.has(targetDate)) {
    const dates = Array.from(hourlyMapTotal.keys())
      .filter(d => (!fromStr || d >= fromStr) && (!toStr || d <= toStr) && d <= todayStr)
      .sort();
    if (dates.length > 0) {
      targetDate = dates[dates.length - 1];
    }
  }

  const hourlyPoi1 = hourlyMapPoi1.get(targetDate) || Array.from({ length: 24 }, () => 0);
  const hourlyPoi2 = hourlyMapPoi2.get(targetDate) || Array.from({ length: 24 }, () => 0);
  const hourly = hourlyMapTotal.get(targetDate) || hourlyPoi1.map((v, i) => v + (hourlyPoi2[i] || 0));

  // Progressive real-time calculation for today's active current hour (sequential per-minute delta)
  const nowWib = new Date(new Date().getTime() + 7 * 60 * 60 * 1000);
  const currentWibHour = nowWib.getUTCHours();
  let lastProgressiveMinute: number | null = null;
  if (isTodayInRange) {
    const padHour = (n: number) => String(n).padStart(2, "0");
    const currentHourStart = `${todayStr} ${padHour(currentWibHour)}:00:00`;
    const currentHourStartMs = Date.parse(`${todayStr}T${padHour(currentWibHour)}:00:00+07:00`);
    const nextHourStart = formatWibTimestamp(new Date(currentHourStartMs + 60 * 60 * 1000));

    try {
      const minRowsRes = await pool.query(`
        SELECT t_stamp::text as ts_text, poi_id, total_kwh::float as val
        FROM electric_plts_telemetry_minute
        WHERE t_stamp >= $1 AND t_stamp < $2
          AND total_kwh IS NOT NULL
        ORDER BY t_stamp ASC
      `, [currentHourStart, nextHourStart]);

      let poi1Prog = 0;
      let poi2Prog = 0;
      const rows = minRowsRes.rows;

      const poi1Rows = rows.filter((r: any) => r.poi_id === "POI_1");
      if (poi1Rows.length >= 2) {
        for (let i = 1; i < poi1Rows.length; i++) {
          const pVal = poi1Rows[i - 1].val;
          const cVal = poi1Rows[i].val;
          if (pVal !== null && cVal !== null && pVal > 0 && cVal >= pVal) {
            poi1Prog += (cVal - pVal);
          }
        }
      }

      const poi2Rows = rows.filter((r: any) => r.poi_id === "POI_2");
      if (poi2Rows.length >= 2) {
        for (let i = 1; i < poi2Rows.length; i++) {
          const pVal = poi2Rows[i - 1].val;
          const cVal = poi2Rows[i].val;
          if (pVal !== null && cVal !== null && pVal > 0 && cVal >= pVal) {
            poi2Prog += (cVal - pVal);
          }
        }
      }

      if (rows.length >= 2) {
        const lastRow = rows[rows.length - 1];
        const lastTime = (lastRow.ts_text || "").split(" ")[1] || "";
        const lastMin = parseInt(lastTime.split(":")[1] || "0", 10);
        lastProgressiveMinute = lastMin;
      } else if (rows.length === 1) {
        const lastTime = (rows[0].ts_text || "").split(" ")[1] || "";
        const rowMin = parseInt(lastTime.split(":")[1] || "0", 10);
        lastProgressiveMinute = rowMin === 0 ? 0 : rowMin;
      }

      const totalProg = poi1Prog + poi2Prog;

      hourlyPoi1[currentWibHour] = poi1Prog;
      hourlyPoi2[currentWibHour] = poi2Prog;
      hourly[currentWibHour] = totalProg;

      // Proteksi transisi pergantian jam PLTS:
      if (currentWibHour > 0 && (!hourly[currentWibHour - 1] || hourly[currentWibHour - 1] === 0)) {
        const prevHourStart = `${todayStr} ${padHour(currentWibHour - 1)}:00:00`;
        const prevMinRes = await pool.query(`
          SELECT t_stamp::text as ts_text, poi_id, total_kwh::float as val
          FROM electric_plts_telemetry_minute
          WHERE t_stamp >= $1 AND t_stamp <= $2
            AND total_kwh IS NOT NULL
          ORDER BY t_stamp ASC
        `, [prevHourStart, currentHourStart]);
        const pRows = prevMinRes.rows;
        let prevPoi1 = 0;
        let prevPoi2 = 0;
        const pPoi1Rows = pRows.filter((r: any) => r.poi_id === "POI_1");
        if (pPoi1Rows.length >= 2) {
          for (let i = 1; i < pPoi1Rows.length; i++) {
            const pv = pPoi1Rows[i - 1].val;
            const cv = pPoi1Rows[i].val;
            if (pv !== null && cv !== null && pv > 0 && cv >= pv) prevPoi1 += (cv - pv);
          }
        }
        const pPoi2Rows = pRows.filter((r: any) => r.poi_id === "POI_2");
        if (pPoi2Rows.length >= 2) {
          for (let i = 1; i < pPoi2Rows.length; i++) {
            const pv = pPoi2Rows[i - 1].val;
            const cv = pPoi2Rows[i].val;
            if (pv !== null && cv !== null && pv > 0 && cv >= pv) prevPoi2 += (cv - pv);
          }
        }
        const prevTot = prevPoi1 + prevPoi2;
        if (prevTot > 0) {
          hourlyPoi1[currentWibHour - 1] = prevPoi1;
          hourlyPoi2[currentWibHour - 1] = prevPoi2;
          hourly[currentWibHour - 1] = prevTot;
        }
      }
    } catch {}

    // Ensure all future hours (> currentWibHour) are 0
    for (let h = currentWibHour + 1; h < 24; h++) {
      hourlyPoi1[h] = 0;
      hourlyPoi2[h] = 0;
      hourly[h] = 0;
    }
  }

  // Daily records
  const daily: {
    day: string;
    poi1: number;
    poi2: number;
    total: number;
    wbp: number;
    lwbp: number;
    avoidedCost: number;
    savings: number;
  }[] = [];
  if (fromStr && toStr) {
    const [sy, sm, sd] = fromStr.split("-").map(Number);
    const [ey, em, ed] = toStr.split("-").map(Number);
    const cur = new Date(Date.UTC(sy, sm - 1, sd));
    const endCur = new Date(Date.UTC(ey, em - 1, ed));
    while (cur <= endCur) {
      const dStr = `${cur.getUTCFullYear()}-${pad(cur.getUTCMonth() + 1)}-${pad(cur.getUTCDate())}`;
      let p1 = dailyMapPoi1.get(dStr) || 0;
      let p2 = dailyMapPoi2.get(dStr) || 0;
      let tot = dailyMapTotal.get(dStr) || (p1 + p2);
      if (dStr === todayStr && appliedDeltaTot > 0) {
        p1 += appliedDeltaPoi1;
        p2 += appliedDeltaPoi2;
        tot += appliedDeltaTot;
      }
      let dWbp = dailyMapWbp.get(dStr) || 0;
      let dLwbp = dailyMapLwbp.get(dStr) || 0;
      if (dStr === todayStr && appliedDeltaTot > 0) {
        const nowWib = new Date(new Date().getTime() + 7 * 60 * 60 * 1000);
        const currentWibHour = nowWib.getUTCHours();
        const isCurrentWbp = currentWibHour >= 17 && currentWibHour <= 21;
        if (isCurrentWbp) {
          dWbp += appliedDeltaTot;
        } else {
          dLwbp += appliedDeltaTot;
        }
      }
      if (dLwbp + dWbp < tot) {
        dLwbp = Math.max(0, tot - dWbp);
      }
      const dTariff = getTariffForDate(dStr, tariffs);
      const dAvoided = (dWbp * dTariff.wbpRate) + (dLwbp * dTariff.lwbpRate);
      const dPvCost = tot * pvRate;
      const dPoi1 = Number(p1.toFixed(2));
      const dPoi2 = Number(p2.toFixed(2));
      const dTot = Number((dPoi1 + dPoi2).toFixed(2));
      daily.push({ 
        day: dStr, 
        poi1: dPoi1, 
        poi2: dPoi2, 
        total: dTot,
        wbp: Number(dWbp.toFixed(2)),
        lwbp: Number(dLwbp.toFixed(2)),
        avoidedCost: Number(dAvoided.toFixed(2)),
        savings: Number(Math.max(0, dAvoided - dPvCost).toFixed(2))
      });
      cur.setUTCDate(cur.getUTCDate() + 1);
    }
  } else {
    const allDates = Array.from(new Set([...dailyMapPoi1.keys(), ...dailyMapPoi2.keys(), ...dailyMapTotal.keys()])).sort();
    allDates.forEach(day => {
      let p1 = dailyMapPoi1.get(day) || 0;
      let p2 = dailyMapPoi2.get(day) || 0;
      let tot = dailyMapTotal.get(day) || (p1 + p2);
      if (day === todayStr && appliedDeltaTot > 0) {
        p1 += appliedDeltaPoi1;
        p2 += appliedDeltaPoi2;
        tot += appliedDeltaTot;
      }
      let dWbp = dailyMapWbp.get(day) || 0;
      let dLwbp = dailyMapLwbp.get(day) || 0;
      if (day === todayStr && appliedDeltaTot > 0) {
        const nowWib = new Date(new Date().getTime() + 7 * 60 * 60 * 1000);
        const currentWibHour = nowWib.getUTCHours();
        const isCurrentWbp = currentWibHour >= 17 && currentWibHour <= 21;
        if (isCurrentWbp) {
          dWbp += appliedDeltaTot;
        } else {
          dLwbp += appliedDeltaTot;
        }
      }
      if (dLwbp + dWbp < tot) {
        dLwbp = Math.max(0, tot - dWbp);
      }
      const dTariff = getTariffForDate(day, tariffs);
      const dAvoided = (dWbp * dTariff.wbpRate) + (dLwbp * dTariff.lwbpRate);
      const dPvCost = tot * pvRate;
      const dPoi1 = Number(p1.toFixed(2));
      const dPoi2 = Number(p2.toFixed(2));
      const dTot = Number((dPoi1 + dPoi2).toFixed(2));
      daily.push({ 
        day, 
        poi1: dPoi1, 
        poi2: dPoi2, 
        total: dTot,
        wbp: Number(dWbp.toFixed(2)),
        lwbp: Number(dLwbp.toFixed(2)),
        avoidedCost: Number(dAvoided.toFixed(2)),
        savings: Number(Math.max(0, dAvoided - dPvCost).toFixed(2))
      });
    });
  }

  // Monthly records
  const monthly: { month: string; poi1: number; poi2: number; total: number; wbp: number; lwbp: number; avoidedCost: number; savings: number }[] = [];
  for (let m = 1; m <= 12; m++) {
    const mStr = `${selectedYear}-${String(m).padStart(2, "0")}`;
    let p1 = monthlyMapPoi1.get(mStr) || 0;
    let p2 = monthlyMapPoi2.get(mStr) || 0;
    let tot = monthlyMapTotal.get(mStr) || (p1 + p2);
    if (mStr === currentMonthStr && appliedDeltaTot > 0) {
      p1 += appliedDeltaPoi1;
      p2 += appliedDeltaPoi2;
      tot += appliedDeltaTot;
    }
    let mWbp = monthlyMapWbp.get(mStr) || 0;
    let mLwbp = monthlyMapLwbp.get(mStr) || 0;
    if (mStr === currentMonthStr && appliedDeltaTot > 0) {
      const nowWib = new Date(new Date().getTime() + 7 * 60 * 60 * 1000);
      const currentWibHour = nowWib.getUTCHours();
      const isCurrentWbp = currentWibHour >= 17 && currentWibHour <= 21;
      if (isCurrentWbp) {
        mWbp += appliedDeltaTot;
      } else {
        mLwbp += appliedDeltaTot;
      }
    }
    if (mLwbp + mWbp < tot) {
      mLwbp = Math.max(0, tot - mWbp);
    }
    const mTariff = getTariffForDate(`${mStr}-01`, tariffs);
    const mPoi1 = Number(p1.toFixed(2));
    const mPoi2 = Number(p2.toFixed(2));
    const mTot = Number((mPoi1 + mPoi2).toFixed(2));
    const mWbpFixed = Number(mWbp.toFixed(2));
    const mLwbpFixed = Number(Math.max(0, mTot - mWbpFixed).toFixed(2));
    const mAvoided = Number((Number((mWbpFixed * mTariff.wbpRate).toFixed(2)) + Number((mLwbpFixed * mTariff.lwbpRate).toFixed(2))).toFixed(2));
    const mPvCost = Number((mTot * pvRate).toFixed(2));
    monthly.push({ 
      month: mStr, 
      poi1: mPoi1, 
      poi2: mPoi2, 
      total: mTot,
      wbp: mWbpFixed,
      lwbp: mLwbpFixed,
      avoidedCost: mAvoided,
      savings: Number(Math.max(0, mAvoided - mPvCost).toFixed(2))
    });
  }

  // Residual rounding reconciliation: Ensure sum of daily chart bars for any month matches monthly totals 100%
  const monthsInDaily = Array.from(new Set(daily.map(d => d.day.substring(0, 7))));
  monthsInDaily.forEach(mStr => {
    const mRecord = monthly.find(m => m.month === mStr);
    if (!mRecord) return;
    const dailyItemsInMonth = daily.filter(d => d.day.startsWith(mStr) && (d.poi1 > 0 || d.poi2 > 0 || d.total > 0));
    if (dailyItemsInMonth.length === 0) return;

    const sumDailyPoi1 = Number(dailyItemsInMonth.reduce((acc, d) => acc + d.poi1, 0).toFixed(2));
    const sumDailyPoi2 = Number(dailyItemsInMonth.reduce((acc, d) => acc + d.poi2, 0).toFixed(2));

    const diffPoi1 = Number((mRecord.poi1 - sumDailyPoi1).toFixed(2));
    const diffPoi2 = Number((mRecord.poi2 - sumDailyPoi2).toFixed(2));

    // Reconcile residual fractions on the last active day of that month
    if (Math.abs(diffPoi1) > 0 || Math.abs(diffPoi2) > 0) {
      const lastDay = dailyItemsInMonth[dailyItemsInMonth.length - 1];
      if (Math.abs(diffPoi1) <= 0.05) {
        lastDay.poi1 = Number((lastDay.poi1 + diffPoi1).toFixed(2));
      }
      if (Math.abs(diffPoi2) <= 0.05) {
        lastDay.poi2 = Number((lastDay.poi2 + diffPoi2).toFixed(2));
      }
      lastDay.total = Number((lastDay.poi1 + lastDay.poi2).toFixed(2));
      lastDay.lwbp = Number(Math.max(0, lastDay.total - lastDay.wbp).toFixed(2));
      const dTariff = getTariffForDate(lastDay.day, tariffs);
      const dAvoided = Number((Number((lastDay.wbp * dTariff.wbpRate).toFixed(2)) + Number((lastDay.lwbp * dTariff.lwbpRate).toFixed(2))).toFixed(2));
      const dPvCost = Number((lastDay.total * pvRate).toFixed(2));
      lastDay.avoidedCost = dAvoided;
      lastDay.savings = Number(Math.max(0, dAvoided - dPvCost).toFixed(2));
    }

    // Reconcile monthly WBP + LWBP === total and compute avoidedCost / savings from 2-decimal kWh (Opsi 1)
    const mTariff = getTariffForDate(`${mStr}-01`, tariffs);
    mRecord.lwbp = Number(Math.max(0, mRecord.total - mRecord.wbp).toFixed(2));
    mRecord.avoidedCost = Number((Number((mRecord.wbp * mTariff.wbpRate).toFixed(2)) + Number((mRecord.lwbp * mTariff.lwbpRate).toFixed(2))).toFixed(2));
    const mPvCost = Number((mRecord.total * pvRate).toFixed(2));
    mRecord.savings = Number(Math.max(0, mRecord.avoidedCost - mPvCost).toFixed(2));
  });

  let curMonthPoi1 = monthlyMapPoi1.get(currentMonthStr) || 0;
  let curMonthPoi2 = monthlyMapPoi2.get(currentMonthStr) || 0;
  if (appliedDeltaTot > 0) {
    curMonthPoi1 += appliedDeltaPoi1;
    curMonthPoi2 += appliedDeltaPoi2;
  }
  const curMonthPoi1Fixed = Number(curMonthPoi1.toFixed(2));
  const curMonthPoi2Fixed = Number(curMonthPoi2.toFixed(2));
  const curMonthTotalFixed = Number((curMonthPoi1Fixed + curMonthPoi2Fixed).toFixed(2));

  const poi1TotalKwh = live?.poi1?.totalKwh ?? 0;
  const poi2TotalKwh = live?.poi2?.totalKwh ?? 0;

  // Standar Tagihan / Kalkulator (Opsi 1): biaya & penghematan dihitung dari kWh tampil 2 desimal
  const rangePoi1Fixed = Number(Array.from(dailyMapPoi1.values()).reduce((a, b) => a + b, 0).toFixed(2));
  const rangePoi2Fixed = Number(Array.from(dailyMapPoi2.values()).reduce((a, b) => a + b, 0).toFixed(2));
  const totalKwhFixed = Number(totalKwh.toFixed(2));
  const totalWbpKwhFixed = Number(totalWbpKwh.toFixed(2));
  const totalLwbpKwhFixed = Number(Math.max(0, totalKwhFixed - totalWbpKwhFixed).toFixed(2));

  const rangeStartTariff = getTariffForDate(fromStr || todayStr, tariffs);
  const rangeEndTariff = getTariffForDate(toStr || todayStr, tariffs);
  const hasSingleRangeTariff =
    tariffs.length <= 1 ||
    (rangeStartTariff.lwbpRate === rangeEndTariff.lwbpRate && rangeStartTariff.wbpRate === rangeEndTariff.wbpRate);

  const estimasiBiayaTerhindarPln = hasSingleRangeTariff
    ? Number((Number((totalLwbpKwhFixed * rangeEndTariff.lwbpRate).toFixed(2)) + Number((totalWbpKwhFixed * rangeEndTariff.wbpRate).toFixed(2))).toFixed(2))
    : Number(totalAvoidedCost.toFixed(2));
  const estimasiBiaya = estimasiBiayaTerhindarPln;
  const estimasiBiayaPv = Number((totalKwhFixed * pvRate).toFixed(2));
  const estimasiPenghematan = Number(Math.max(0, estimasiBiayaTerhindarPln - estimasiBiayaPv).toFixed(2));
  const savingsRate = Number((totalKwhFixed > 0 ? (estimasiPenghematan / totalKwhFixed) : Math.max(0, currentTariff.lwbpRate - pvRate)).toFixed(2));

  const curMonthRec = monthly.find(m => m.month === currentMonthStr);
  const monthlyBiayaTerhindarPln = curMonthRec ? curMonthRec.avoidedCost : Number(monthlyAvoidedCost.toFixed(2));
  const monthlyBiayaPv = curMonthRec ? Number((curMonthRec.total * pvRate).toFixed(2)) : Number((curMonthTotalFixed * pvRate).toFixed(2));
  const monthlyPenghematan = curMonthRec ? curMonthRec.savings : Number(Math.max(0, monthlyBiayaTerhindarPln - monthlyBiayaPv).toFixed(2));
  const monthlySavingsRate = Number((curMonthTotalFixed > 0 ? (monthlyPenghematan / curMonthTotalFixed) : Math.max(0, currentTariff.lwbpRate - pvRate)).toFixed(2));

  const todayKwhFixed = Number(todayKwh.toFixed(2));
  const todayWbpKwhFixed = Number(todayWbpKwh.toFixed(2));
  const todayLwbpKwhFixed = Number(Math.max(0, todayKwhFixed - todayWbpKwhFixed).toFixed(2));
  const todayBiayaTerhindarPln = Number((Number((todayLwbpKwhFixed * currentTariff.lwbpRate).toFixed(2)) + Number((todayWbpKwhFixed * currentTariff.wbpRate).toFixed(2))).toFixed(2));
  const todayBiayaPv = Number((todayKwhFixed * pvRate).toFixed(2));
  const todayCost = todayBiayaTerhindarPln;
  const todayPenghematan = Number(Math.max(0, todayBiayaTerhindarPln - todayBiayaPv).toFixed(2));

  // Fetch factory weather aligned with selected date/range (non-fatal if weather service unavailable)
  const weatherTargetDate = isSingleDay ? fromStr! : (isTodayInRange ? todayStr : targetDate);
  const weather = await getPltsWeatherForAnalytics({
    targetDate: weatherTargetDate,
    fromDate: fromStr,
    toDate: toStr,
    year: selectedYear
  }).catch(() => undefined);

  return {
    summary: {
      totalKwh: totalKwhFixed,
      totalWbpKwh: totalWbpKwhFixed,
      totalLwbpKwh: totalLwbpKwhFixed,
      todayKwh: todayKwhFixed,
      todayWbpKwh: todayWbpKwhFixed,
      todayLwbpKwh: todayLwbpKwhFixed,
      monthlyKwh: curMonthTotalFixed,
      monthlyWbpKwh: Number(monthlyWbpKwh.toFixed(2)),
      monthlyLwbpKwh: Number(monthlyLwbpKwh.toFixed(2)),
      poi1MonthlyKwh: curMonthPoi1Fixed,
      poi2MonthlyKwh: curMonthPoi2Fixed,
      yearlyKwh: Number(yearlyKwh.toFixed(2)),
      estimasiBiaya,
      estimasiBiayaTerhindarPln,
      estimasiBiayaPv,
      estimasiPenghematan,
      monthlyBiayaTerhindarPln,
      monthlyBiayaPv,
      monthlyPenghematan,
      monthlySavingsRate,
      todayCost,
      todayBiayaTerhindarPln,
      todayBiayaPv,
      todayPenghematan,
      savingsRate,
      poi1TodayKwh: Number(poi1TodayKwh.toFixed(2)),
      poi2TodayKwh: Number(poi2TodayKwh.toFixed(2)),
      poi1TotalKwh: Number(poi1TotalKwh.toFixed(2)),
      poi2TotalKwh: Number(poi2TotalKwh.toFixed(2)),
      poi1PeakDemand: Number(rangePoi1PeakDemand.toFixed(2)),
      poi1PeakDemandTs: poi1PeakDemandTs ? poi1PeakDemandTs.toISOString() : null,
      poi2PeakDemand: Number(rangePoi2PeakDemand.toFixed(2)),
      poi2PeakDemandTs: poi2PeakDemandTs ? poi2PeakDemandTs.toISOString() : null,
      peakDemand: Number(rangePeakDemand.toFixed(2)),
      peakDemandTs: peakDemandTs ? peakDemandTs.toISOString() : null,
      rangePoi1PeakDemand: Number(rangePoi1PeakDemand.toFixed(2)),
      rangePoi1PeakDemandTs: poi1PeakDemandTs ? poi1PeakDemandTs.toISOString() : null,
      rangePoi2PeakDemand: Number(rangePoi2PeakDemand.toFixed(2)),
      rangePoi2PeakDemandTs: poi2PeakDemandTs ? poi2PeakDemandTs.toISOString() : null,
      rangePeakDemand: Number(rangePeakDemand.toFixed(2)),
      rangePeakDemandTs: peakDemandTs ? peakDemandTs.toISOString() : null,
      rangePoi1Kwh: rangePoi1Fixed,
      rangePoi2Kwh: rangePoi2Fixed,
      solarRate: currentTariff.lwbpRate,
      lwbpRate: currentTariff.lwbpRate,
      wbpRate: currentTariff.wbpRate,
      pvRate
    },
    charts: {
      hourly,
      hourlyPoi1,
      hourlyPoi2,
      daily,
      monthly,
      currentHour: currentWibHour,
      progressiveMinute: lastProgressiveMinute
    },
    live,
    weather
  };
};
