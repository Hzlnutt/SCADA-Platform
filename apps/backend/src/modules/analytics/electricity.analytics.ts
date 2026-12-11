import { getMongoDb } from "../../database/mongo";
import { getPostgresPool } from "../../database/postgres";
import { ELECTRICITY_RAW_COLLECTION, ELECTRICITY_1M_COLLECTION, ELECTRICITY_1H_COLLECTION, GLOBAL_CONFIG_COLLECTION } from "../../database/collections";
import { env } from "../../config/env.config";
import { getIncomingHourlyTrend, getLatestIncomingTelemetry, getWibDateTime, IncomingTrend5sPoint } from "../../core/scheduler";
import { getSolarAnalytics } from "./solar.analytics";

export interface ElectricityTariff {
  validFrom: string; // "YYYY-MM"
  wbpRate: number;
  lwbpRate: number;
}

export function getTariffForDate(dateStr: string, tariffs: ElectricityTariff[]): { wbpRate: number, lwbpRate: number } {
  if (!tariffs || tariffs.length === 0) {
    return { wbpRate: 1560.63, lwbpRate: 1114.74 };
  }
  const cleanDate = (dateStr || "").split(" ")[0].split("T")[0]; // YYYY-MM-DD or YYYY-MM
  const sorted = [...tariffs].sort((a, b) => b.validFrom.localeCompare(a.validFrom));
  
  const match = sorted.find(t => {
    if (t.validFrom.length === 7) {
      return t.validFrom <= cleanDate.substring(0, 7);
    }
    return t.validFrom <= cleanDate;
  });

  if (match) {
    return { wbpRate: match.wbpRate, lwbpRate: match.lwbpRate };
  }
  if (sorted.length > 0) {
    return { wbpRate: sorted[sorted.length - 1].wbpRate, lwbpRate: sorted[sorted.length - 1].lwbpRate };
  }
  return { wbpRate: 1560.63, lwbpRate: 1114.74 };
}

function parsePowerFactor(data: any): number | null {
  if (typeof data === "number") {
    return Math.abs(data);
  }
  if (typeof data === "string") {
    const parsed = parseFloat(data);
    if (!isNaN(parsed)) return Math.abs(parsed);
  }
  if (Array.isArray(data)) {
    for (const item of data) {
      const val = parsePowerFactor(item);
      if (val !== null) return val;
    }
  }
  if (data && typeof data === "object") {
    const keys = ["Power_Factor", "power_factor", "powerFactor", "PowerFactor", "PF", "pf", "value", "val"];
    for (const k of keys) {
      if (data[k] !== undefined && data[k] !== null) {
        const val = parseFloat(data[k]);
        if (!isNaN(val)) return Math.abs(val);
      }
    }
    for (const k of Object.keys(data)) {
      const lower = k.toLowerCase();
      if ((lower.includes("factor") || lower === "pf" || lower.endsWith("_pf")) && !lower.includes("active") && !lower.includes("reactive") && !lower.includes("apparent")) {
        const val = parseFloat(data[k]);
        if (!isNaN(val)) return Math.abs(val);
      }
    }
  }
  return null;
}

export let latestPowerFactorValue: number | null = null;
export let latestPowerFactorStatus: "connected" | "offline" = "offline";

export const setLatestPowerFactor = (val: number | null, status: "connected" | "offline") => {
  latestPowerFactorValue = val;
  latestPowerFactorStatus = status;
};

export async function fetchPowerFactor(): Promise<number | null> {
  if (!env.powerFactorApiUrl) return null;
  try {
    const headers: Record<string, string> = {
      "Cache-Control": "no-cache",
      "Pragma": "no-cache"
    };
    if (env.powerFactorApiUser && env.powerFactorApiPass) {
      headers["Authorization"] = "Basic " + Buffer.from(env.powerFactorApiUser + ":" + env.powerFactorApiPass).toString("base64");
    }
    
    let fetchUrl = env.powerFactorApiUrl;
    if (fetchUrl.includes("?")) {
      fetchUrl += `&_t=${Date.now()}`;
    } else {
      fetchUrl += `?_t=${Date.now()}`;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3000);
    
    const res = await fetch(fetchUrl, {
      headers,
      signal: controller.signal
    });
    clearTimeout(timeoutId);

    if (res.ok) {
      const text = await res.text();
      try {
        const data = JSON.parse(text);
        return parsePowerFactor(data);
      } catch {
        const parsed = parseFloat(text);
        if (!isNaN(parsed)) return Math.abs(parsed);
      }
    } else {
      console.warn(`Power Factor API request failed with status: ${res.status}`);
    }
  } catch (err: any) {
    console.warn(`Power Factor API request failed: ${err.message}`);
  }
  return null;
}

const incomingTrendCache = new Map<string, { points: IncomingTrend5sPoint[]; expiresAt: number }>();

export const getIncomingTrend1hFromDb = async (deviceId: string): Promise<IncomingTrend5sPoint[]> => {
  const cached = incomingTrendCache.get(deviceId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.points;
  }

  const pool = getPostgresPool();
  const now = new Date();
  const oneHourAgoDate = new Date(now.getTime() - 3600 * 1000);
  const oneHourAgoWib = getWibDateTime(oneHourAgoDate);

  try {
    // Also clean up any stale rows older than 1 hour so the table strictly holds the latest 1 hour
    pool.query(
      `DELETE FROM electric_incoming_trend_5s WHERE t_stamp < $1`,
      [oneHourAgoWib.tStampStr]
    ).catch(() => {});

    const res = await pool.query(`
      SELECT
        to_char(t_stamp, 'HH24:MI:SS') AS time_str,
        hour,
        volt_ll,
        volt_ab,
        volt_bc,
        volt_ca,
        active_power,
        current_a,
        current_b,
        current_c,
        t_stamp
      FROM (
        SELECT DISTINCT ON (t_stamp)
          t_stamp,
          hour,
          volt_ll,
          volt_ab,
          volt_bc,
          volt_ca,
          active_power,
          current_a,
          current_b,
          current_c
        FROM electric_incoming_trend_5s
        WHERE device_id = $1
          AND t_stamp >= $2
        ORDER BY t_stamp ASC, id DESC
      ) sub
      ORDER BY sub.t_stamp ASC
    `, [deviceId, oneHourAgoWib.tStampStr]);

    const bucketMap = new Map<number, IncomingTrend5sPoint>();
    for (const row of res.rows) {
      const rawTs = row.t_stamp instanceof Date ? row.t_stamp.getTime() : new Date(row.t_stamp).getTime();
      const bucketTs = Math.round(rawTs / 3000) * 3000;
      const wibBucket = getWibDateTime(new Date(bucketTs));
      const timeStr = wibBucket.timeStr;

      const vR = Number(row.volt_ab) || 0;
      const vS = Number(row.volt_bc) || 0;
      const vT = Number(row.volt_ca) || 0;
      const voltLL = Number(row.volt_ll) || 0;
      const voltage = voltLL > 0 ? voltLL : Number(((vR + vS + vT) / 3).toFixed(3));
      const activePower = Math.abs(Number(row.active_power) || 0);

      const iR = Number(row.current_a) || 0;
      const iS = Number(row.current_b) || 0;
      const iT = Number(row.current_c) || 0;
      const iTotal = iR + iS + iT;
      const pR = iTotal > 0 ? Number((activePower * (iR / iTotal)).toFixed(1)) : Number((activePower / 3.0).toFixed(1));
      const pS = iTotal > 0 ? Number((activePower * (iS / iTotal)).toFixed(1)) : Number((activePower / 3.0).toFixed(1));
      const pT = iTotal > 0 ? Number((activePower * (iT / iTotal)).toFixed(1)) : Number((activePower / 3.0).toFixed(1));

      bucketMap.set(bucketTs, {
        time: timeStr,
        hour: Number(row.hour),
        voltage: Number(voltage.toFixed(3)),
        vR: Number(vR.toFixed(3)),
        vS: Number(vS.toFixed(3)),
        vT: Number(vT.toFixed(3)),
        activePower: Number(activePower.toFixed(1)),
        pR: Math.abs(pR),
        pS: Math.abs(pS),
        pT: Math.abs(pT),
        ts: bucketTs
      });
    }

    const points = Array.from(bucketMap.values()).sort((a, b) => (a.ts || 0) - (b.ts || 0));
    incomingTrendCache.set(deviceId, { points, expiresAt: Date.now() + 2000 });
    return points;
  } catch (err: any) {
    console.warn(`[getIncomingTrend1hFromDb] Error fetching 5s trend for ${deviceId}:`, err.message);
    return [];
  }
};

export interface ElectricityAnalyticsResult {
  summary: {
    todayKwh: number;
    todayCost: number;
    monthlyMwh: number;
    monthlyCost: number;
    yearlyMwh: number;
    co2Emitted: number; // tons
    totalKwh: number;
    wbpKwh: number;
    lwbpKwh: number;
    wbpCost: number;
    lwbpCost: number;
    totalCost: number;
    todayWbpKwh: number;
    todayLwbpKwh: number;
    monthlyWbpKwh: number;
    monthlyLwbpKwh: number;
    peakDemand: number;
    peakDemandTs: string | null;
    wbpRate?: number;
    lwbpRate?: number;
    // Per-month summaries for period selector
    perMonthSummary: {
      month: string;
      totalKwh: number;
      wbpKwh: number;
      lwbpKwh: number;
      totalCost: number;
      wbpCost: number;
      lwbpCost: number;
      peakDemand: number;
      peakDemandTs?: string | null;
      loadFactor: number;
    }[];
  };
  charts: {
    hourly: number[];
    hourlyWbp: number[];
    hourlyLwbp: number[];
    prevHourly: number[];
    daily: { day: string; value: number; wbp: number; lwbp: number; isDistributed?: boolean; distributedNote?: string }[];
    monthly: { month: string; value: number; wbp: number; lwbp: number }[];
    breakdown: { label: string; value: number; color: string }[];
    voltage24h?: { hour: string; value: number }[];
    activePower24h?: { hour: string; value: number }[];
    hourlyTrend5s?: IncomingTrend5sPoint[];
    currentHour?: number;
    progressiveMinute?: number | null;
  };
  pqData: {
    activePower: number;
    activePowerTs: string | null;
    peakDemand?: number | null;
    reactivePower: number;
    apparentPower: number;
    pf: number | null;
    pfStatus: "connected" | "offline";
    freq: number;
    vUnb: number;
    iUnb: number;
    thdV: number;
    thdI: number;
    vll1: number;
    vll2: number;
    vll3: number;
    vln1: number;
    vln2: number;
    vln3: number;
    current1: number;
    current2: number;
    current3: number;
    vR: number;
    vS: number;
    vT: number;
    iR: number;
    iS: number;
    iT: number;
    thdV_R: number;
    thdV_S: number;
    thdV_T: number;
    thdI_R: number;
    thdI_S: number;
    thdI_T: number;
    voltage: number;
  };
}

// WIB Timezone helper (GMT+7)
function getWibHour(date: Date): number {
  const utcHour = date.getUTCHours();
  return (utcHour + 7) % 24;
}

function getWibDateString(date: Date): string {
  const wibTime = new Date(date.getTime() + 7 * 60 * 60 * 1000);
  const y = wibTime.getUTCFullYear();
  const m = String(wibTime.getUTCMonth() + 1).padStart(2, "0");
  const d = String(wibTime.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

const MONTH_SHORT_ID_ELEC = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];

function formatIncomingDistributedSpanNote(fromDay: string, toDay: string, spanDays: number): string {
  const [, fm, fd] = fromDay.split("-").map(Number);
  const [, tm, td] = toDay.split("-").map(Number);
  const fMon = MONTH_SHORT_ID_ELEC[Math.max(0, (fm || 1) - 1)] || "";
  const tMon = MONTH_SHORT_ID_ELEC[Math.max(0, (tm || 1) - 1)] || "";
  const rangeLabel = fm === tm ? `${fd}–${td} ${tMon}` : `${fd} ${fMon}–${td} ${tMon}`;
  return `Distribusi rata ${spanDays} hari (${rangeLabel}, pasca-disconnect)`;
}

/** Get number of days in a given month (1-indexed) of a given year */
function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

export const getElectricityAnalytics = async (
  deviceId: string,
  fromStr?: string,
  toStr?: string,
  lwbpRate: number = 1112,
  wbpRate: number = 1600,
  year?: number,
  includeTrends: boolean = false
): Promise<ElectricityAnalyticsResult> => {
  const todayStr = getWibDateString(new Date());

  if ((deviceId || "").toLowerCase() === "all") {
    const [pln, solar] = await Promise.all([
      getElectricityAnalytics("Cubicle_PLN_PM8000", fromStr, toStr, lwbpRate, wbpRate, year, includeTrends),
      getSolarAnalytics(fromStr, toStr, year)
    ]);

    // Merge daily records directly using synchronized solar analytics
    const dailyMap = new Map<string, { day: string; value: number; wbp: number; lwbp: number; pln: number; plnWbp: number; plnLwbp: number; poi1: number; poi2: number; pvWbp: number; pvLwbp: number; isDistributed?: boolean; distributedNote?: string }>();
    (pln.charts?.daily || []).forEach(d => {
      dailyMap.set(d.day, {
        day: d.day,
        value: d.value,
        wbp: d.wbp,
        lwbp: d.lwbp,
        pln: d.value,
        plnWbp: d.wbp || 0,
        plnLwbp: d.lwbp || 0,
        poi1: 0,
        poi2: 0,
        pvWbp: 0,
        pvLwbp: 0,
        ...(d.isDistributed ? { isDistributed: true, distributedNote: d.distributedNote } : {})
      });
    });
    (solar.charts?.daily || []).forEach(d => {
      const existing = dailyMap.get(d.day) || {
        day: d.day,
        value: 0,
        wbp: 0,
        lwbp: 0,
        pln: 0,
        plnWbp: 0,
        plnLwbp: 0,
        poi1: 0,
        poi2: 0,
        pvWbp: 0,
        pvLwbp: 0
      };
      existing.poi1 = d.poi1 || 0;
      existing.poi2 = d.poi2 || 0;
      existing.pvWbp = d.wbp || 0;
      existing.pvLwbp = d.lwbp || 0;
      existing.lwbp += (d.lwbp || 0);
      existing.wbp += (d.wbp || 0);
      existing.value += (d.total || (existing.poi1 + existing.poi2));
      if (d.isDistributed) {
        existing.isDistributed = true;
        existing.distributedNote = existing.distributedNote && d.distributedNote && existing.distributedNote !== d.distributedNote
          ? `PLN: ${existing.distributedNote} | PLTS: ${d.distributedNote}`
          : (d.distributedNote || existing.distributedNote);
      }
      dailyMap.set(d.day, existing);
    });
    const mergedDaily = Array.from(dailyMap.values()).sort((a, b) => a.day.localeCompare(b.day));

    // Merge monthly records
    const monthlyMap = new Map<string, { month: string; value: number; wbp: number; lwbp: number }>();
    (pln.charts?.monthly || []).forEach(m => {
      monthlyMap.set(m.month, { month: m.month, value: m.value, wbp: m.wbp, lwbp: m.lwbp });
    });
    (solar.charts?.monthly || []).forEach(m => {
      const existing = monthlyMap.get(m.month) || { month: m.month, value: 0, wbp: 0, lwbp: 0 };
      existing.value += (m.total || 0);
      existing.lwbp += (m.lwbp || 0);
      existing.wbp += (m.wbp || 0);
      monthlyMap.set(m.month, existing);
    });
    const mergedMonthly = Array.from(monthlyMap.values()).sort((a, b) => a.month.localeCompare(b.month));

    // Merge hourly records
    const hourlyLen = Math.max(pln.charts?.hourly?.length || 24, 24);
    const hourly = Array.from({ length: hourlyLen }, (_, i) => (pln.charts?.hourly?.[i] || 0) + (solar.charts?.hourly?.[i] || 0));
    const hourlyWbp = Array.from({ length: hourlyLen }, (_, i) => (pln.charts?.hourlyWbp?.[i] || 0) + ((i >= 17 && i <= 21) ? (solar.charts?.hourly?.[i] || 0) : 0));
    const hourlyLwbp = Array.from({ length: hourlyLen }, (_, i) => (pln.charts?.hourlyLwbp?.[i] || 0) + ((i < 17 || i > 21) ? (solar.charts?.hourly?.[i] || 0) : 0));
    const prevHourly = Array.from({ length: hourlyLen }, (_, i) => (pln.charts?.prevHourly?.[i] || 0));

    const totalKwh = pln.summary.totalKwh + solar.summary.totalKwh;
    const wbpKwh = pln.summary.wbpKwh + (solar.summary.totalWbpKwh || 0);
    const lwbpKwh = pln.summary.lwbpKwh + (solar.summary.totalLwbpKwh || 0);
    const todayWbpKwh = pln.summary.todayWbpKwh + (solar.summary.todayWbpKwh || 0);
    const todayLwbpKwh = pln.summary.todayLwbpKwh + (solar.summary.todayLwbpKwh || 0);
    const monthlyWbpKwh = pln.summary.monthlyWbpKwh + (solar.summary.monthlyWbpKwh || 0);
    const monthlyLwbpKwh = pln.summary.monthlyLwbpKwh + (solar.summary.monthlyLwbpKwh || 0);
    const peakDemand = pln.summary.peakDemand + (solar.summary.peakDemand || 0);

    // Per month summary
    const perMonthSummary = (pln.summary?.perMonthSummary || []).map(pm => {
      const s = solar.charts?.monthly?.find(x => x.month === pm.month);
      return {
        month: pm.month,
        totalKwh: pm.totalKwh + (s?.total || 0),
        wbpKwh: pm.wbpKwh + (s?.wbp || 0),
        lwbpKwh: pm.lwbpKwh + (s?.lwbp || 0),
        totalCost: pm.totalCost,
        wbpCost: pm.wbpCost,
        lwbpCost: pm.lwbpCost,
        peakDemand: pm.peakDemand,
        peakDemandTs: pm.peakDemandTs || null,
        loadFactor: pm.loadFactor
      };
    });

    return {
      summary: {
        todayKwh: pln.summary.todayKwh + solar.summary.todayKwh,
        todayCost: pln.summary.todayCost,
        monthlyMwh: Number(((monthlyWbpKwh + monthlyLwbpKwh) / 1000).toFixed(2)),
        monthlyCost: pln.summary.monthlyCost,
        yearlyMwh: Number((totalKwh / 1000).toFixed(2)),
        co2Emitted: Number((totalKwh * 0.00085).toFixed(2)),
        totalKwh,
        wbpKwh,
        lwbpKwh,
        wbpCost: pln.summary.wbpCost,
        lwbpCost: pln.summary.lwbpCost,
        totalCost: pln.summary.totalCost,
        todayWbpKwh,
        todayLwbpKwh,
        monthlyWbpKwh,
        monthlyLwbpKwh,
        peakDemand,
        peakDemandTs: pln.summary.peakDemandTs,
        wbpRate: pln.summary.wbpRate,
        lwbpRate: pln.summary.lwbpRate,
        perMonthSummary
      },
      charts: {
        hourly,
        hourlyWbp,
        hourlyLwbp,
        prevHourly,
        daily: mergedDaily as any,
        monthly: mergedMonthly,
        breakdown: [
          { label: "PLN Grid", value: pln.summary.totalKwh, color: "#3b82f6" },
          { label: "Solar POI-1", value: solar.summary.poi1TotalKwh || 0, color: "#06b6d4" },
          { label: "Solar POI-2", value: solar.summary.poi2TotalKwh || 0, color: "#10b981" }
        ],
        voltage24h: pln.charts.voltage24h,
        activePower24h: pln.charts.activePower24h,
        hourlyTrend5s: pln.charts.hourlyTrend5s,
        currentHour: pln.charts.currentHour,
        progressiveMinute: pln.charts.progressiveMinute ?? solar.charts?.progressiveMinute
      },
      pqData: pln.pqData
    };
  }

  let hourlyCollection: any = null;
  let telemetryCollection: any = null;
  try {
    const db = getMongoDb();
    if (db && typeof db.collection === "function") {
      hourlyCollection = db.collection(ELECTRICITY_1H_COLLECTION);
      telemetryCollection = db.collection(ELECTRICITY_RAW_COLLECTION);
    }
  } catch {}

  // If year is provided, use full year range; otherwise use from/to or default to current WIB year
  const todayWibYear = parseInt(todayStr.slice(0, 4), 10);
  const selectedYear = year || (fromStr ? parseInt(fromStr.split("-")[0], 10) : todayWibYear);
  const from = fromStr
    ? new Date(fromStr.includes("T") ? fromStr : `${fromStr}T00:00:00.000+07:00`)
    : new Date(`${selectedYear}-01-01T00:00:00.000+07:00`);
  const to = toStr
    ? new Date(toStr.includes("T") ? toStr : `${toStr}T23:59:59.999+07:00`)
    : new Date(`${selectedYear}-12-31T23:59:59.999+07:00`);

  // Helper to format date string as YYYY-MM-DD HH:mm:ss for PostgreSQL timestamp without time zone
  const fromBase = fromStr ? `${fromStr} 00:00:00` : `${selectedYear}-01-01 00:00:00`;
  const toBase = toStr ? `${toStr} 23:59:59` : `${selectedYear}-12-31 23:59:59`;

  // Fetch baseline starting 14 days + 2 hours before range and 14 days + 2 hours after range
  // so multi-day post-disconnect catch-up spikes crossing month boundaries are redistributed cleanly without loss.
  // CRITICAL: Always parse with explicit +07:00 and format via getWibDateTime() so server OS timezone
  // (UTC on Linux production vs WIB on Windows local) can NEVER truncate WIB timestamps!
  const fromDate = new Date(`${fromStr || `${selectedYear}-01-01`}T00:00:00+07:00`);
  const baselineDate = new Date(fromDate.getTime() - (14 * 24 + 2) * 60 * 60 * 1000);
  const fromQueryVal = getWibDateTime(baselineDate).tStampStr;

  const toDate = new Date(`${toStr || `${selectedYear}-12-31`}T23:59:59+07:00`);
  const nowCap = new Date(Date.now() + 2 * 60 * 60 * 1000);
  const toPlusCandidate = new Date(toDate.getTime() + (14 * 24 + 2) * 60 * 60 * 1000);
  const toPlusDate = toPlusCandidate < nowCap ? toPlusCandidate : nowCap;
  const toQueryVal = getWibDateTime(toPlusDate).tStampStr;

  // Select appropriate PostgreSQL table & status column based on device
  let tableName = "electric_pln_telemetry";
  let energyCol = "active_energy";
  let statusCol: string | null = "status_pm8000";
  let maxPhysicalKw = 4500;
  let poiFilter: string | null = null;

  const normDev = (deviceId || "").toLowerCase();

  // If requesting Solar POI-1 or POI-2, delegate directly to getSolarAnalytics for unified source of truth
  if (normDev.includes("poi1") || normDev.includes("poi_1") || normDev.includes("solar_poi1")) {
    const solar = await getSolarAnalytics(fromStr, toStr, year);
    const daily = (solar.charts?.daily || []).map(d => ({
      day: d.day,
      value: d.poi1 || 0,
      wbp: 0,
      lwbp: d.poi1 || 0,
      pln: 0,
      poi1: d.poi1 || 0,
      poi2: 0,
      pvWbp: 0,
      pvLwbp: d.poi1 || 0,
      ...(d.isDistributed ? { isDistributed: true, distributedNote: d.distributedNote } : {})
    }));
    const monthly = (solar.charts?.monthly || []).map(m => ({
      month: m.month,
      value: m.poi1 || 0,
      wbp: 0,
      lwbp: m.poi1 || 0
    }));
    const perMonthSummary = monthly.map(m => ({
      month: m.month,
      totalKwh: m.value,
      wbpKwh: 0,
      lwbpKwh: m.value,
      totalCost: Number((m.value * (solar.summary.pvRate || 549)).toFixed(2)),
      wbpCost: 0,
      lwbpCost: Number((m.value * (solar.summary.pvRate || 549)).toFixed(2)),
      peakDemand: solar.summary.rangePoi1PeakDemand || solar.summary.poi1PeakDemand || 0,
      peakDemandTs: solar.summary.rangePoi1PeakDemandTs || solar.summary.poi1PeakDemandTs || null,
      loadFactor: 0
    }));
    const curMonthStr = `${todayStr.slice(0, 7)}`;
    const curMonthSolar = monthly.find(m => m.month === curMonthStr);
    const monthlyKwh = curMonthSolar ? curMonthSolar.value : (solar.summary.poi1MonthlyKwh || 0);
    const monthlyCost = Number((monthlyKwh * (solar.summary.pvRate || 549)).toFixed(2));
    const totalKwh = Number((solar.summary.rangePoi1Kwh ?? solar.summary.poi1TotalKwh ?? 0));
    const totalCost = Number((totalKwh * (solar.summary.pvRate || 549)).toFixed(2));
    const todayKwh = Number(solar.summary.poi1TodayKwh || 0);
    const todayCost = Number((todayKwh * (solar.summary.pvRate || 549)).toFixed(2));

    return {
      summary: {
        todayKwh,
        todayCost,
        monthlyMwh: Number((monthlyKwh / 1000).toFixed(4)),
        monthlyCost,
        yearlyMwh: Number((totalKwh / 1000).toFixed(4)),
        co2Emitted: Number((totalKwh * 0.00085).toFixed(2)),
        totalKwh,
        wbpKwh: 0,
        lwbpKwh: totalKwh,
        wbpCost: 0,
        lwbpCost: totalCost,
        totalCost,
        todayWbpKwh: 0,
        todayLwbpKwh: todayKwh,
        monthlyWbpKwh: 0,
        monthlyLwbpKwh: monthlyKwh,
        peakDemand: solar.summary.rangePoi1PeakDemand || solar.summary.poi1PeakDemand || 0,
        peakDemandTs: solar.summary.rangePoi1PeakDemandTs || solar.summary.poi1PeakDemandTs || null,
        perMonthSummary,
        wbpRate: 0,
        lwbpRate: solar.summary.pvRate || 549
      },
      charts: {
        hourly: solar.charts?.hourlyPoi1 || [],
        hourlyWbp: Array(24).fill(0),
        hourlyLwbp: solar.charts?.hourlyPoi1 || [],
        prevHourly: Array(24).fill(0),
        daily: daily as any,
        monthly,
        breakdown: [
          { label: "Solar POI-1", value: totalKwh, color: "#06b6d4" }
        ],
        currentHour: solar.charts?.currentHour,
        progressiveMinute: solar.charts?.progressiveMinute
      },
      pqData: {
        activePower: solar.live?.poi1?.activePower || 0,
        activePowerTs: null,
        peakDemand: solar.summary.rangePoi1PeakDemand || solar.summary.poi1PeakDemand || null,
        reactivePower: 0,
        apparentPower: 0,
        pf: 1,
        pfStatus: "connected",
        freq: 50,
        vUnb: 0,
        iUnb: 0,
        thdV: 0,
        thdI: 0,
        vll1: 390,
        vll2: 390,
        vll3: 390,
        vln1: 225,
        vln2: 225,
        vln3: 225,
        current1: 0,
        current2: 0,
        current3: 0,
        vR: 225,
        vS: 225,
        vT: 225,
        iR: 0,
        iS: 0,
        iT: 0,
        thdV_R: 0,
        thdV_S: 0,
        thdV_T: 0,
        thdI_R: 0,
        thdI_S: 0,
        thdI_T: 0,
        voltage: 390
      }
    };
  }

  if (normDev.includes("poi2") || normDev.includes("poi_2") || normDev.includes("solar_poi2")) {
    const solar = await getSolarAnalytics(fromStr, toStr, year);
    const daily = (solar.charts?.daily || []).map(d => ({
      day: d.day,
      value: d.poi2 || 0,
      wbp: 0,
      lwbp: d.poi2 || 0,
      pln: 0,
      poi1: 0,
      poi2: d.poi2 || 0,
      pvWbp: 0,
      pvLwbp: d.poi2 || 0,
      ...(d.isDistributed ? { isDistributed: true, distributedNote: d.distributedNote } : {})
    }));
    const monthly = (solar.charts?.monthly || []).map(m => ({
      month: m.month,
      value: m.poi2 || 0,
      wbp: 0,
      lwbp: m.poi2 || 0
    }));
    const perMonthSummary = monthly.map(m => ({
      month: m.month,
      totalKwh: m.value,
      wbpKwh: 0,
      lwbpKwh: m.value,
      totalCost: Number((m.value * (solar.summary.pvRate || 549)).toFixed(2)),
      wbpCost: 0,
      lwbpCost: Number((m.value * (solar.summary.pvRate || 549)).toFixed(2)),
      peakDemand: solar.summary.rangePoi2PeakDemand || solar.summary.poi2PeakDemand || 0,
      peakDemandTs: solar.summary.rangePoi2PeakDemandTs || solar.summary.poi2PeakDemandTs || null,
      loadFactor: 0
    }));
    const curMonthStr = `${todayStr.slice(0, 7)}`;
    const curMonthSolar = monthly.find(m => m.month === curMonthStr);
    const monthlyKwh = curMonthSolar ? curMonthSolar.value : (solar.summary.poi2MonthlyKwh || 0);
    const monthlyCost = Number((monthlyKwh * (solar.summary.pvRate || 549)).toFixed(2));
    const totalKwh = Number((solar.summary.rangePoi2Kwh ?? solar.summary.poi2TotalKwh ?? 0));
    const totalCost = Number((totalKwh * (solar.summary.pvRate || 549)).toFixed(2));
    const todayKwh = Number(solar.summary.poi2TodayKwh || 0);
    const todayCost = Number((todayKwh * (solar.summary.pvRate || 549)).toFixed(2));

    return {
      summary: {
        todayKwh,
        todayCost,
        monthlyMwh: Number((monthlyKwh / 1000).toFixed(4)),
        monthlyCost,
        yearlyMwh: Number((totalKwh / 1000).toFixed(4)),
        co2Emitted: Number((totalKwh * 0.00085).toFixed(2)),
        totalKwh,
        wbpKwh: 0,
        lwbpKwh: totalKwh,
        wbpCost: 0,
        lwbpCost: totalCost,
        totalCost,
        todayWbpKwh: 0,
        todayLwbpKwh: todayKwh,
        monthlyWbpKwh: 0,
        monthlyLwbpKwh: monthlyKwh,
        peakDemand: solar.summary.rangePoi2PeakDemand || solar.summary.poi2PeakDemand || 0,
        peakDemandTs: solar.summary.rangePoi2PeakDemandTs || solar.summary.poi2PeakDemandTs || null,
        perMonthSummary,
        wbpRate: 0,
        lwbpRate: solar.summary.pvRate || 549
      },
      charts: {
        hourly: solar.charts?.hourlyPoi2 || [],
        hourlyWbp: Array(24).fill(0),
        hourlyLwbp: solar.charts?.hourlyPoi2 || [],
        prevHourly: Array(24).fill(0),
        daily: daily as any,
        monthly,
        breakdown: [
          { label: "Solar POI-2", value: totalKwh, color: "#10b981" }
        ],
        currentHour: solar.charts?.currentHour,
        progressiveMinute: solar.charts?.progressiveMinute
      },
      pqData: {
        activePower: solar.live?.poi2?.activePower || 0,
        activePowerTs: null,
        peakDemand: solar.summary.rangePoi2PeakDemand || solar.summary.poi2PeakDemand || null,
        reactivePower: 0,
        apparentPower: 0,
        pf: 1,
        pfStatus: "connected",
        freq: 50,
        vUnb: 0,
        iUnb: 0,
        thdV: 0,
        thdI: 0,
        vll1: 390,
        vll2: 390,
        vll3: 390,
        vln1: 225,
        vln2: 225,
        vln3: 225,
        current1: 0,
        current2: 0,
        current3: 0,
        vR: 225,
        vS: 225,
        vT: 225,
        iR: 0,
        iS: 0,
        iT: 0,
        thdV_R: 0,
        thdV_S: 0,
        thdV_T: 0,
        thdI_R: 0,
        thdI_S: 0,
        thdI_T: 0,
        voltage: 390
      }
    };
  }

  if (normDev.includes("wf1")) {
    tableName = "electric_wf1_telemetry";
    energyCol = "active_energy";
    statusCol = "status_pm5500";
    maxPhysicalKw = 2500;
  } else if (normDev.includes("wf2")) {
    tableName = "electric_wf2_telemetry";
    energyCol = "active_energy";
    statusCol = "status_pm5500";
    maxPhysicalKw = 2500;
  } else if (normDev.includes("pln") || normDev.includes("pm8000")) {
    tableName = "electric_pln_telemetry";
    energyCol = "active_energy";
    statusCol = "status_pm8000";
    maxPhysicalKw = 4500;
  } else {
    tableName = "electric_pln_telemetry";
    energyCol = "active_energy";
    statusCol = "status_pm8000";
    maxPhysicalKw = 4500;
  }

  // Always calculate using Active Energy Delivered of PLN (PM8000)
  const activeEnergyTag = "electricity/Cubicle_PLN_PM8000/active_energy";

  // 1. Fetch hourly values of active energy for the range (excluding disconnected status=false frozen rows)
  let hourlyRecords: { ts_text: string; value: number }[] = [];
  const pool = getPostgresPool();
  const statusFilterSql = statusCol ? `AND (${statusCol} IS TRUE OR ${statusCol} IS NULL)` : "";
  try {
    if (poiFilter) {
      const res = await pool.query(`
        SELECT DISTINCT ON (date_trunc('hour', t_stamp)) 
          t_stamp::text AS ts_text, 
          CASE WHEN ${energyCol} <= 0 THEN NULL ELSE ${energyCol}::float END AS value
        FROM ${tableName}
        WHERE t_stamp >= $1 AND t_stamp <= $2 AND poi_id = $3
          AND ${energyCol} IS NOT NULL AND ${energyCol} > 0
          ${statusFilterSql}
        ORDER BY date_trunc('hour', t_stamp), t_stamp ASC
      `, [fromQueryVal, toQueryVal, poiFilter]);
      hourlyRecords = res.rows;
    } else {
      const res = await pool.query(`
        SELECT DISTINCT ON (date_trunc('hour', t_stamp)) 
          t_stamp::text AS ts_text, 
          CASE WHEN ${energyCol} <= 0 THEN NULL ELSE ${energyCol}::float END AS value
        FROM ${tableName}
        WHERE t_stamp >= $1 AND t_stamp <= $2
          AND ${energyCol} IS NOT NULL AND ${energyCol} > 0
          ${statusFilterSql}
        ORDER BY date_trunc('hour', t_stamp), t_stamp ASC
      `, [fromQueryVal, toQueryVal]);
      hourlyRecords = res.rows;
    }
  } catch (err) {
    console.warn("PostgreSQL query failed for electricity analytics, falling back:", err);
  }

  // If still no records found in Postgres, fall back to MongoDB
  if (hourlyRecords.length === 0 && hourlyCollection) {
    const mongoRecords = await hourlyCollection
      .find({
        "meta.tagId": activeEnergyTag,
        ts: { $gte: baselineDate, $lte: to }
      })
      .sort({ ts: 1 })
      .toArray();
    
    hourlyRecords = mongoRecords.map((r: any) => ({
      ts: r.ts,
      ts_text: getWibDateString(r.ts) + " " + String(getWibHour(r.ts)).padStart(2, "0") + ":00:00",
      value: r.value
    }));
  }

  const currentMonthStr = todayStr.substring(0, 7);

  // Fetch electricity tariffs from config (PostgreSQL global_configs)
  let configDoc: any = null;
  try {
    const pgRes = await pool.query("SELECT value FROM global_configs WHERE key = 'utility' LIMIT 1");
    configDoc = pgRes.rows[0]?.value;
  } catch {}
  const configWbpRate = typeof configDoc?.wbpRate === "number" && configDoc.wbpRate > 0 ? configDoc.wbpRate : 1553.67;
  const configLwbpRate = typeof configDoc?.lwbpRate === "number" && configDoc.lwbpRate > 0 ? configDoc.lwbpRate : 1035.78;
  const tariffs: ElectricityTariff[] = configDoc?.electricityTariffs && configDoc.electricityTariffs.length > 0
    ? configDoc.electricityTariffs
    : [{ validFrom: "2026-01", wbpRate: configWbpRate, lwbpRate: configLwbpRate }];

  let wbpKwh = 0;
  let lwbpKwh = 0;
  let maxDiff = 0;
  let peakDemandTs: Date | null = null;

  let totalWbpCost = 0;
  let totalLwbpCost = 0;
  let todayWbpCost = 0;
  let todayLwbpCost = 0;
  let monthlyWbpCost = 0;
  let monthlyLwbpCost = 0;

  let todayWbpKwh = 0;
  let todayLwbpKwh = 0;
  let monthlyWbpKwh = 0;
  let monthlyLwbpKwh = 0;

  const dailyMap = new Map<string, number>();
  const dailyWbpMap = new Map<string, number>();
  const dailyLwbpMap = new Map<string, number>();
  const dailyDistributedNoteMap = new Map<string, string>();
  const monthlyMap = new Map<string, number>();
  const monthlyWbpMap = new Map<string, number>();
  const monthlyLwbpMap = new Map<string, number>();
  const monthlyPeakMap = new Map<string, number>();
  const monthlyPeakTsMap = new Map<string, Date>();

  const monthlyWbpCostMap = new Map<string, number>();
  const monthlyLwbpCostMap = new Map<string, number>();

  const dailyHourlyMap = new Map<string, number[]>();
  const dailyHourlyWbpMap = new Map<string, number[]>();
  const dailyHourlyLwbpMap = new Map<string, number[]>();

  const parseWibTsToUtcMs = (tsStr: string): number => {
    const clean = (tsStr || "").split(".")[0].trim();
    const [dPart = "1970-01-01", tPart = "00:00:00"] = clean.split(" ");
    const [y, m, d] = dPart.split("-").map(Number);
    const [hh, mm = 0, ss = 0] = tPart.split(":").map(Number);
    return Date.UTC(y || 1970, (m || 1) - 1, d || 1, hh || 0, mm || 0, ss || 0);
  };

  const hourlyRecordHourKeys = new Set<string>();
  for (const rec of hourlyRecords) {
    const cleanTs = (rec.ts_text || "").split(".")[0].trim();
    const [dPart, tPart = "00:00:00"] = cleanTs.split(" ");
    if (dPart && rec.value !== null && !isNaN(rec.value) && rec.value > 0) {
      hourlyRecordHourKeys.add(`${dPart} ${String(parseInt(tPart.split(":")[0], 10) || 0).padStart(2, "0")}`);
    }
  }

  for (let i = 1; i < hourlyRecords.length; i++) {
    const prevRecord = hourlyRecords[i - 1];
    const currRecord = hourlyRecords[i];
    const prevVal = prevRecord.value;
    const currVal = currRecord.value;

    const prevTsStr = (prevRecord.ts_text || "").split(".")[0];
    const currTsStr = (currRecord.ts_text || "").split(".")[0];
    const [prevDateStr, prevTimeStr = "00:00:00"] = prevTsStr.split(" ");
    const [currDateStr, currTimeStr = "00:00:00"] = currTsStr.split(" ");

    const prevHour = parseInt(prevTimeStr.split(":")[0], 10) || 0;
    const currHour = parseInt(currTimeStr.split(":")[0], 10) || 0;
    const [py, pm, pd] = prevDateStr.split("-").map(Number);
    const [cy, cm, cd] = currDateStr.split("-").map(Number);
    const prevHourUtcMs = Date.UTC(py || 1970, (pm || 1) - 1, pd || 1, prevHour, 0, 0);
    const currHourUtcMs = Date.UTC(cy || 1970, (cm || 1) - 1, cd || 1, currHour, 0, 0);
    const timeDiffMs = parseWibTsToUtcMs(currTsStr) - parseWibTsToUtcMs(prevTsStr);
    const dtHours = Math.max(1, Math.round((currHourUtcMs - prevHourUtcMs) / 3600000));

    let totalStepDiff = 0;
    let distributeSteps = 1;
    let isDisconnectRedistributed = false;
    let disconnectSpanNote: string | null = null;
    // Sesuai aturan: data sebelumnya dan data saat ini harus tidak 0 dan tidak null baru bisa dihitung selisihnya.
    // Jika terjadi disconnect (status=false atau baris NULL/hilang selama 2 jam s/d 14 hari),
    // total selisih kumulatif meter pasca-disconnect (currVal - prevVal) tetap dikonservasi 100% dan dibagi rata
    // per jam ke seluruh slot jam yang terputus (identik dengan logika pasca-disconnect PLTS PV),
    // dengan validasi batas daya fisik (avgHourlyKw <= maxPhysicalKw) agar reset meter tidak pernah masuk.
    const MAX_GAP_HOURS = 14 * 24;
    if (
      currVal !== null &&
      prevVal !== null &&
      !isNaN(currVal) &&
      !isNaN(prevVal) &&
      currVal > 0 &&
      prevVal > 0 &&
      timeDiffMs > 0
    ) {
      const rawDiff = currVal - prevVal;
      if (timeDiffMs <= 90 * 60 * 1000) {
        totalStepDiff = Math.max(0, rawDiff);
        distributeSteps = 1;
      } else if (dtHours >= 2 && dtHours <= MAX_GAP_HOURS && rawDiff > 0) {
        const avgHourlyKw = rawDiff / dtHours;
        if (avgHourlyKw <= maxPhysicalKw) {
          totalStepDiff = rawDiff;
          distributeSteps = dtHours;
          // Mark visually as post-disconnect equalized span for genuine multi-hour/multi-day disconnects
          const lastSlotDt = new Date(prevHourUtcMs + (dtHours - 1) * 3600000);
          const firstDayKey = `${prevDateStr}`;
          const lastDayKey = `${lastSlotDt.getUTCFullYear()}-${String(lastSlotDt.getUTCMonth() + 1).padStart(2, "0")}-${String(lastSlotDt.getUTCDate()).padStart(2, "0")}`;
          const spansMultiDay = firstDayKey !== lastDayKey;
          if (dtHours >= 8 || (spansMultiDay && dtHours >= 4)) {
            isDisconnectRedistributed = true;
            const spanDaysSet = new Set<string>();
            for (let s = 0; s < dtHours; s++) {
              const sd = new Date(prevHourUtcMs + s * 3600000);
              spanDaysSet.add(`${sd.getUTCFullYear()}-${String(sd.getUTCMonth() + 1).padStart(2, "0")}-${String(sd.getUTCDate()).padStart(2, "0")}`);
            }
            disconnectSpanNote = formatIncomingDistributedSpanNote(firstDayKey, lastDayKey, spanDaysSet.size);
          }
        }
      }
    }

    const slotDiff = distributeSteps > 0 ? totalStepDiff / distributeSteps : 0;

    // Standar A (Start-of-Interval):
    // Konsumsi selisih Meter(curr) - Meter(prev) dicatat pada jam awal interval (prevHour & prevDateStr)
    // Contoh: Meter(08:00) - Meter(07:00) = Konsumsi jam 07:00 (rentang 07:00:00 - 07:59:59)
    for (let step = 0; step < distributeSteps; step++) {
      const slotDt = new Date(prevHourUtcMs + step * 3600000);
      const dateStr = `${slotDt.getUTCFullYear()}-${String(slotDt.getUTCMonth() + 1).padStart(2, "0")}-${String(slotDt.getUTCDate()).padStart(2, "0")}`;
      const targetHour = slotDt.getUTCHours();
      const diff = slotDiff;
      const monthStr = dateStr.substring(0, 7);
      const isToday = dateStr === todayStr;
      const isCurrentMonth = monthStr === currentMonthStr;

      if (isDisconnectRedistributed && disconnectSpanNote && diff > 0 && !dailyDistributedNoteMap.has(dateStr)) {
        dailyDistributedNoteMap.set(dateStr, disconnectSpanNote);
      }

      // Check if current interval falls within the requested date range [fromStr, toStr]
      const inRange = (!fromStr || dateStr >= fromStr) && (!toStr || dateStr <= toStr);

      // Get matching tariff for this date
      const recordTariff = getTariffForDate(dateStr, tariffs);

      // WBP is 17:00 to 22:00 WIB (hours 17, 18, 19, 20, 21)
      const isWbp = targetHour >= 17 && targetHour <= 21;

      if (inRange) {
        if (isWbp) {
          const cost = diff * recordTariff.wbpRate;
          wbpKwh += diff;
          totalWbpCost += cost;
          if (isToday) {
            todayWbpKwh += diff;
            todayWbpCost += cost;
          }
          if (isCurrentMonth) {
            monthlyWbpKwh += diff;
            monthlyWbpCost += cost;
          }
          monthlyWbpCostMap.set(monthStr, (monthlyWbpCostMap.get(monthStr) || 0) + cost);
          dailyWbpMap.set(dateStr, (dailyWbpMap.get(dateStr) || 0) + diff);
        } else {
          const cost = diff * recordTariff.lwbpRate;
          lwbpKwh += diff;
          totalLwbpCost += cost;
          if (isToday) {
            todayLwbpKwh += diff;
            todayLwbpCost += cost;
          }
          if (isCurrentMonth) {
            monthlyLwbpKwh += diff;
            monthlyLwbpCost += cost;
          }
          monthlyLwbpCostMap.set(monthStr, (monthlyLwbpCostMap.get(monthStr) || 0) + cost);
          dailyLwbpMap.set(dateStr, (dailyLwbpMap.get(dateStr) || 0) + diff);
        }

        dailyMap.set(dateStr, (dailyMap.get(dateStr) || 0) + diff);

        // Group by Month (total + WBP/LWBP split)
        monthlyMap.set(monthStr, (monthlyMap.get(monthStr) || 0) + diff);
        if (isWbp) {
          monthlyWbpMap.set(monthStr, (monthlyWbpMap.get(monthStr) || 0) + diff);
        } else {
          monthlyLwbpMap.set(monthStr, (monthlyLwbpMap.get(monthStr) || 0) + diff);
        }

        // Track peak demand strictly from real measured hourly intervals (skip equalized disconnect slots)
        if (!isDisconnectRedistributed) {
          const slotIso = `${dateStr}T${String(targetHour).padStart(2, "0")}:00:00+07:00`;
          if (diff > maxDiff) {
            maxDiff = diff;
            peakDemandTs = new Date(slotIso);
          }
          const currentMonthPeak = monthlyPeakMap.get(monthStr) || 0;
          if (diff > currentMonthPeak) {
            monthlyPeakMap.set(monthStr, diff);
            monthlyPeakTsMap.set(monthStr, new Date(slotIso));
          }
        }
      }

      // Accumulate for daily hourly map (total + WBP/LWBP split)
      if (!dailyHourlyMap.has(dateStr)) {
        dailyHourlyMap.set(dateStr, Array.from({ length: 24 }, () => 0));
        dailyHourlyWbpMap.set(dateStr, Array.from({ length: 24 }, () => 0));
        dailyHourlyLwbpMap.set(dateStr, Array.from({ length: 24 }, () => 0));
      }
      const dayHours = dailyHourlyMap.get(dateStr)!;
      const dayWbpHours = dailyHourlyWbpMap.get(dateStr)!;
      const dayLwbpHours = dailyHourlyLwbpMap.get(dateStr)!;
      if (targetHour >= 0 && targetHour < 24) {
        dayHours[targetHour] += diff;
        if (isWbp) {
          dayWbpHours[targetHour] += diff;
        } else {
          dayLwbpHours[targetHour] += diff;
        }
      }
    }
  }

  const isSingleDay = Boolean(fromStr && toStr && fromStr === toStr);
  const isTodayInRange = (!fromStr || todayStr >= fromStr) && (!toStr || todayStr <= toStr);

  let latestWibDate = isSingleDay ? fromStr! : (isTodayInRange ? todayStr : (toStr || todayStr));
  if (!dailyHourlyMap.has(latestWibDate)) {
    const dates = Array.from(dailyHourlyMap.keys())
      .filter(d => (!fromStr || d >= fromStr) && (!toStr || d <= toStr) && d <= todayStr)
      .sort();
    if (dates.length > 0) {
      latestWibDate = dates[dates.length - 1];
    }
  }

  const hourlyValues = dailyHourlyMap.get(latestWibDate) || Array.from({ length: 24 }, () => 0);
  const hourlyWbpValues = dailyHourlyWbpMap.get(latestWibDate) || Array.from({ length: 24 }, () => 0);
  const hourlyLwbpValues = dailyHourlyLwbpMap.get(latestWibDate) || Array.from({ length: 24 }, () => 0);
  let lastProgressiveMinute: number | null = null;

  // Progressive real-time calculation for today's active current hour (if today is in the queried range)
  if (isTodayInRange) {
    const nowWib = new Date(Date.now() + 7 * 60 * 60 * 1000);
    const currentWibHour = nowWib.getUTCHours();
    const padHour = (n: number) => String(n).padStart(2, "0");
    const currentHourStart = `${todayStr} ${padHour(currentWibHour)}:00:00`;
    const currentHourStartMs = Date.parse(`${todayStr}T${padHour(currentWibHour)}:00:00+07:00`);
    const nextHourStart = getWibDateTime(new Date(currentHourStartMs + 60 * 60 * 1000)).tStampStr;

    try {
      const minuteTable = tableName === "electric_wf1_telemetry" ? "electric_wf1_telemetry_minute"
        : tableName === "electric_wf2_telemetry" ? "electric_wf2_telemetry_minute"
        : tableName === "electric_plts_telemetry" ? "electric_plts_telemetry_minute"
        : "electric_pln_telemetry_minute";

      const queryCol = tableName === "electric_plts_telemetry" ? "total_kwh" : "active_energy";
      const filterClause = poiFilter ? `AND poi_id = '${poiFilter}'` : "";

      // Sequential per-minute progressive calculation:
      // Konsumsi per menit dihitung selisih berurutan Meter(t) - Meter(t-1) dengan validasi delta wajar
      const minRowsRes = await pool.query(`
        SELECT t_stamp::text as ts_text, ${queryCol}::float as val
        FROM ${minuteTable}
        WHERE t_stamp >= $1 AND t_stamp < $2
          AND ${queryCol} IS NOT NULL AND ${queryCol} > 0
          ${statusFilterSql} ${filterClause}
        ORDER BY t_stamp ASC
      `, [currentHourStart, nextHourStart]);

      let progressiveKwh = 0;
      lastProgressiveMinute = 0;
      const rows = minRowsRes.rows;
      if (rows.length >= 2) {
        for (let i = 1; i < rows.length; i++) {
          const prevVal = rows[i - 1].val;
          const currVal = rows[i].val;
          if (prevVal !== null && currVal !== null && prevVal > 0 && currVal >= prevVal) {
            const delta = currVal - prevVal;
            progressiveKwh += delta;
          }
        }
        const lastRow = rows[rows.length - 1];
        const lastTime = (lastRow.ts_text || "").split(" ")[1] || "";
        const lastMin = parseInt(lastTime.split(":")[1] || "0", 10);
        // Sesuai kaidah aktual: data menit :01 s/d :00 menunjukkan durasi menit aktual yang terukur
        lastProgressiveMinute = lastMin;
      } else if (rows.length === 1 && rows[0].val > 0) {
        const lastTime = (rows[0].ts_text || "").split(" ")[1] || "";
        const rowMin = parseInt(lastTime.split(":")[1] || "0", 10);
        if (rowMin === 0) {
          // Record tepat di awal jam (:00:00), belum ada menit berjalan -> durasi 0 menit
          progressiveKwh = 0;
          lastProgressiveMinute = 0;
        } else {
          // Record di tengah jam tanpa record awal jam di tabel menit, ambil baseVal dari tabel jam
          const baseRes = await pool.query(`
            SELECT ${queryCol}::float as val FROM ${tableName}
            WHERE t_stamp = $1 ${statusFilterSql} ${filterClause} LIMIT 1
          `, [currentHourStart]);
          const baseVal = baseRes.rows[0]?.val;
          if (baseVal && rows[0].val >= baseVal) {
            progressiveKwh = rows[0].val - baseVal;
          }
          lastProgressiveMinute = rowMin;
        }
      }

      // Proteksi ketahanan jam selesai hari ini (0..H-1): jika ada jam selesai hari ini yang belum sempat
      // tertulis ke tabel hourly (misal saat transisi :59 -> :00 atau jeda rollup pasca-restart) namun data
      // menitnya lengkap di tabel _minute, hitung secara akurat tanpa pernah double-count jam yang sudah ada.
      const missingCompletedHours: number[] = [];
      for (let h = 0; h < currentWibHour; h++) {
        if (!hourlyValues[h] || hourlyValues[h] === 0) {
          const startKey = `${todayStr} ${padHour(h)}`;
          const endKey = `${todayStr} ${padHour(h + 1)}`;
          if (!hourlyRecordHourKeys.has(startKey) || !hourlyRecordHourKeys.has(endKey)) {
            missingCompletedHours.push(h);
          }
        }
      }
      if (missingCompletedHours.length > 0) {
        const minMissingH = missingCompletedHours[0];
        const maxMissingH = missingCompletedHours[missingCompletedHours.length - 1];
        const missingRangeStart = `${todayStr} ${padHour(minMissingH)}:00:00`;
        const missingRangeEnd = `${todayStr} ${padHour(maxMissingH + 1)}:00:00`;
        const prevMinRes = await pool.query(`
          SELECT t_stamp::text as ts_text, ${queryCol}::float as val
          FROM ${minuteTable}
          WHERE t_stamp >= $1 AND t_stamp <= $2
            AND ${queryCol} IS NOT NULL AND ${queryCol} > 0
            ${statusFilterSql} ${filterClause}
          ORDER BY t_stamp ASC
        `, [missingRangeStart, missingRangeEnd]);

        const minRowsAll = prevMinRes.rows;
        const currentTariff = getTariffForDate(todayStr, tariffs);
        for (const h of missingCompletedHours) {
          const hStart = `${todayStr} ${padHour(h)}:00:00`;
          const hEnd = `${todayStr} ${padHour(h + 1)}:00:00`;
          const pRows = minRowsAll.filter((r: any) => {
            const ts = (r.ts_text || "").split(".")[0];
            return ts >= hStart && ts <= hEnd;
          });
          if (pRows.length >= 2) {
            let prevHourKwh = 0;
            for (let i = 1; i < pRows.length; i++) {
              const pv = pRows[i - 1].val;
              const cv = pRows[i].val;
              if (pv !== null && cv !== null && pv > 0 && cv >= pv) {
                prevHourKwh += (cv - pv);
              }
            }
            if (prevHourKwh > 0 && prevHourKwh <= maxPhysicalKw) {
              hourlyValues[h] = prevHourKwh;
              const isPrevWbp = h >= 17 && h <= 21;
              const pCost = prevHourKwh * (isPrevWbp ? currentTariff.wbpRate : currentTariff.lwbpRate);
              if (isPrevWbp) {
                hourlyWbpValues[h] = prevHourKwh;
                todayWbpKwh += prevHourKwh;
                todayWbpCost += pCost;
                monthlyWbpKwh += prevHourKwh;
                monthlyWbpCost += pCost;
                wbpKwh += prevHourKwh;
                totalWbpCost += pCost;
                dailyWbpMap.set(todayStr, (dailyWbpMap.get(todayStr) || 0) + prevHourKwh);
                monthlyWbpMap.set(currentMonthStr, (monthlyWbpMap.get(currentMonthStr) || 0) + prevHourKwh);
                monthlyWbpCostMap.set(currentMonthStr, (monthlyWbpCostMap.get(currentMonthStr) || 0) + pCost);
              } else {
                hourlyLwbpValues[h] = prevHourKwh;
                todayLwbpKwh += prevHourKwh;
                todayLwbpCost += pCost;
                monthlyLwbpKwh += prevHourKwh;
                monthlyLwbpCost += pCost;
                lwbpKwh += prevHourKwh;
                totalLwbpCost += pCost;
                dailyLwbpMap.set(todayStr, (dailyLwbpMap.get(todayStr) || 0) + prevHourKwh);
                monthlyLwbpMap.set(currentMonthStr, (monthlyLwbpMap.get(currentMonthStr) || 0) + prevHourKwh);
                monthlyLwbpCostMap.set(currentMonthStr, (monthlyLwbpCostMap.get(currentMonthStr) || 0) + pCost);
              }
              dailyMap.set(todayStr, (dailyMap.get(todayStr) || 0) + prevHourKwh);
              monthlyMap.set(currentMonthStr, (monthlyMap.get(currentMonthStr) || 0) + prevHourKwh);
            }
          }
        }
      }

      progressiveKwh = Math.max(0, progressiveKwh);
      const isCurrentWbp = currentWibHour >= 17 && currentWibHour <= 21; // 17:00 to 22:00 WIB

      hourlyValues[currentWibHour] = progressiveKwh;
      if (progressiveKwh > 0) {
        const currentTariff = getTariffForDate(todayStr, tariffs);
        const progCost = progressiveKwh * (isCurrentWbp ? currentTariff.wbpRate : currentTariff.lwbpRate);

        if (isCurrentWbp) {
          hourlyWbpValues[currentWibHour] = progressiveKwh;
          hourlyLwbpValues[currentWibHour] = 0;
          todayWbpKwh += progressiveKwh;
          todayWbpCost += progCost;
          monthlyWbpKwh += progressiveKwh;
          monthlyWbpCost += progCost;
          wbpKwh += progressiveKwh;
          totalWbpCost += progCost;
          dailyWbpMap.set(todayStr, (dailyWbpMap.get(todayStr) || 0) + progressiveKwh);
          monthlyWbpMap.set(currentMonthStr, (monthlyWbpMap.get(currentMonthStr) || 0) + progressiveKwh);
          monthlyWbpCostMap.set(currentMonthStr, (monthlyWbpCostMap.get(currentMonthStr) || 0) + progCost);
        } else {
          hourlyLwbpValues[currentWibHour] = progressiveKwh;
          hourlyWbpValues[currentWibHour] = 0;
          todayLwbpKwh += progressiveKwh;
          todayLwbpCost += progCost;
          monthlyLwbpKwh += progressiveKwh;
          monthlyLwbpCost += progCost;
          lwbpKwh += progressiveKwh;
          totalLwbpCost += progCost;
          dailyLwbpMap.set(todayStr, (dailyLwbpMap.get(todayStr) || 0) + progressiveKwh);
          monthlyLwbpMap.set(currentMonthStr, (monthlyLwbpMap.get(currentMonthStr) || 0) + progressiveKwh);
          monthlyLwbpCostMap.set(currentMonthStr, (monthlyLwbpCostMap.get(currentMonthStr) || 0) + progCost);
        }
        dailyMap.set(todayStr, (dailyMap.get(todayStr) || 0) + progressiveKwh);
        monthlyMap.set(currentMonthStr, (monthlyMap.get(currentMonthStr) || 0) + progressiveKwh);
      }
    } catch {}

    // Ensure all future hours (> currentWibHour) are 0
    for (let h = currentWibHour + 1; h < 24; h++) {
      hourlyValues[h] = 0;
      hourlyWbpValues[h] = 0;
      hourlyLwbpValues[h] = 0;
    }
  }

  const yesterdayDate = new Date(new Date().getTime() - 24 * 60 * 60 * 1000);
  const yesterdayDateStr = getWibDateString(yesterdayDate);
  const dbPrevHourly = dailyHourlyMap.get(yesterdayDateStr);
  const prevHourlyValues = dbPrevHourly || Array.from({ length: 24 }, () => 0);

  const totalKwh = wbpKwh + lwbpKwh;
  const wbpCost = totalWbpCost;
  const lwbpCost = totalLwbpCost;
  const totalCost = totalWbpCost + totalLwbpCost;

  const todayCost = todayWbpCost + todayLwbpCost;
  const monthlyCost = monthlyWbpCost + monthlyLwbpCost;

  // Carbon coefficient: ~0.82 kg CO2 per kWh
  const co2Emitted = (totalKwh * 0.82) / 1000; // in tons

  // ===== ALWAYS populate all months in the queried range with 0 for missing =====
  const monthly: { month: string; value: number; wbp: number; lwbp: number }[] = [];
  const startDay = new Date(from);
  const endDay = new Date(to);

  // Timezone-safe year/month/day extraction using WIB date strings
  const startWibStr = getWibDateString(startDay);
  const endWibStr = getWibDateString(endDay);
  const [startY, startM, startD] = startWibStr.split("-").map(Number);
  const [endY, endM, endD] = endWibStr.split("-").map(Number);

  const currentMonthCursor = new Date(Date.UTC(startY, startM - 1, 1));
  const wibEndMonthCursor = new Date(Date.UTC(endY, endM - 1, 1));
  
  while (currentMonthCursor <= wibEndMonthCursor) {
    const y = currentMonthCursor.getUTCFullYear();
    const m = String(currentMonthCursor.getUTCMonth() + 1).padStart(2, "0");
    const monthKey = `${y}-${m}`;
    const val = monthlyMap.get(monthKey) || 0;
    const mWbp = monthlyWbpMap.get(monthKey) || 0;
    const mLwbp = monthlyLwbpMap.get(monthKey) || 0;
    
    monthly.push({ 
      month: monthKey, 
      value: val / 1000, 
      wbp: mWbp / 1000, 
      lwbp: mLwbp / 1000 
    });
    
    currentMonthCursor.setUTCMonth(currentMonthCursor.getUTCMonth() + 1);
  }

  // ===== ALWAYS populate all days in the queried range with 0 for missing =====
  const daily: { day: string; value: number; wbp: number; lwbp: number; isDistributed?: boolean; distributedNote?: string }[] = [];
  const wibStartCursor = new Date(Date.UTC(startY, startM - 1, startD));
  const wibEndCursor = new Date(Date.UTC(endY, endM - 1, endD));
  const currentCursor = new Date(wibStartCursor);

  while (currentCursor <= wibEndCursor) {
    const yr = currentCursor.getUTCFullYear();
    const mo = String(currentCursor.getUTCMonth() + 1).padStart(2, "0");
    const dy = String(currentCursor.getUTCDate()).padStart(2, "0");
    const dayKey = `${yr}-${mo}-${dy}`;

    const val = dailyMap.get(dayKey) || 0;
    const dWbp = dailyWbpMap.get(dayKey) || 0;
    const dLwbp = dailyLwbpMap.get(dayKey) || 0;
    const distNote = dailyDistributedNoteMap.get(dayKey);
    daily.push({
      day: dayKey,
      value: val,
      wbp: dWbp,
      lwbp: dLwbp,
      ...(distNote ? { isDistributed: true, distributedNote: distNote } : {})
    });
    
    currentCursor.setUTCDate(currentCursor.getUTCDate() + 1);
  }

  // ===== Per-Month Summary for period selector =====
  const perMonthSummary = monthly.map((m) => {
    const monthKey = m.month;
    const mTotalKwh = (monthlyMap.get(monthKey) || 0);
    const mWbpKwh = (monthlyWbpMap.get(monthKey) || 0);
    const mLwbpKwh = (monthlyLwbpMap.get(monthKey) || 0);

    const monthTariff = getTariffForDate(`${monthKey}-01`, tariffs);
    const actualWbpKwh = Number(mWbpKwh.toFixed(2));
    const actualLwbpKwh = Number(mLwbpKwh.toFixed(2));
    const actualTotalKwh = Number((actualWbpKwh + actualLwbpKwh).toFixed(2));

    const calculatedWbpCost = Number((actualWbpKwh * monthTariff.wbpRate).toFixed(2));
    const calculatedLwbpCost = Number((actualLwbpKwh * monthTariff.lwbpRate).toFixed(2));
    const calculatedTotalCost = Number((calculatedWbpCost + calculatedLwbpCost).toFixed(2));

    const mPeak = monthlyPeakMap.get(monthKey) || 0;
    const mPeakTs = monthlyPeakTsMap.get(monthKey);
    const [mYear, mMonth] = monthKey.split("-").map(Number);
    const mLoadFactor = mPeak > 0 ? (actualTotalKwh / (mPeak * 24 * daysInMonth(mYear, mMonth))) : 0;
    return {
      month: monthKey,
      totalKwh: actualTotalKwh,
      wbpKwh: actualWbpKwh,
      lwbpKwh: actualLwbpKwh,
      totalCost: calculatedTotalCost,
      wbpCost: calculatedWbpCost,
      lwbpCost: calculatedLwbpCost,
      peakDemand: Number(mPeak.toFixed(1)),
      peakDemandTs: mPeakTs ? mPeakTs.toISOString() : null,
      loadFactor: Number(mLoadFactor.toFixed(4))
    };
  });

  // Electricity breakdown
  const breakdown: { label: string; value: number; color: string }[] = [];
  if (deviceId === "Cubicle_PLN_PM8000") {
    breakdown.push(
      { label: "Feeder WF1 (PM5560)", value: 42, color: "#3b82f6" },
      { label: "Feeder WF2 (PM5500)", value: 38, color: "#f59e0b" },
      { label: "Utilities & Others", value: 20, color: "#10b981" }
    );
  } else if (deviceId === "Cubicle_WF1_PM5560") {
    breakdown.push(
      { label: "Chiller Plant", value: 45, color: "#3b82f6" },
      { label: "Water Treatment", value: 30, color: "#f59e0b" },
      { label: "Production Line 1", value: 25, color: "#10b981" }
    );
  } else {
    breakdown.push(
      { label: "Air Compressors", value: 50, color: "#3b82f6" },
      { label: "HVAC System", value: 35, color: "#f59e0b" },
      { label: "Production Line 2", value: 15, color: "#10b981" }
    );
  }

  // Latest Power Quality and Grid Telemetry (pqData)
  // Fetch latest active values from PostgreSQL raw tables if available
  let pgPq: any = getLatestIncomingTelemetry(deviceId);
  const pgPool = getPostgresPool();
  if (!pgPq) {
    try {
      if (deviceId === "Cubicle_PLN_PM8000") {
        const res = await pgPool.query(`SELECT * FROM electric_pln_telemetry_minute ORDER BY t_stamp DESC LIMIT 1`);
        if (res.rows.length > 0) {
          pgPq = res.rows[0];
        } else {
          const resHourly = await pgPool.query(`SELECT * FROM electric_pln_telemetry ORDER BY t_stamp DESC LIMIT 1`);
          if (resHourly.rows.length > 0) pgPq = resHourly.rows[0];
        }
      } else if (deviceId === "Feeder_WF1_PM5560") {
        const res = await pgPool.query(`SELECT * FROM electric_wf1_telemetry_minute ORDER BY t_stamp DESC LIMIT 1`);
        if (res.rows.length > 0) {
          pgPq = res.rows[0];
        } else {
          const resHourly = await pgPool.query(`SELECT * FROM electric_wf1_telemetry ORDER BY t_stamp DESC LIMIT 1`);
          if (resHourly.rows.length > 0) pgPq = resHourly.rows[0];
        }
      } else if (deviceId === "Feeder_WF2_PM5500") {
        const res = await pgPool.query(`SELECT * FROM electric_wf2_telemetry_minute ORDER BY t_stamp DESC LIMIT 1`);
        if (res.rows.length > 0) {
          pgPq = res.rows[0];
        } else {
          const resHourly = await pgPool.query(`SELECT * FROM electric_wf2_telemetry ORDER BY t_stamp DESC LIMIT 1`);
          if (resHourly.rows.length > 0) pgPq = resHourly.rows[0];
        }
      }
    } catch (err) {
      console.error("Failed to query latest telemetry from Postgres:", err);
    }
  }

  // Fallback default values
  const isPln = deviceId === "Cubicle_PLN_PM8000";
  const isWf1 = deviceId === "Feeder_WF1_PM5560";
  
  let activePowerVal = 0;
  let reactivePowerVal = 0;
  let apparentPowerVal = 0;
  let pfVal: number | null = null;
  let freqVal = 0;
  let voltLAvg = 0;
  let voltABVal = 0;
  let voltBCVal = 0;
  let voltCAVal = 0;
  let currentAVal = 0;
  let currentBVal = 0;
  let currentCVal = 0;
  let vUnbVal = 0;
  let iUnbVal = 0;
  let thdVVVal = 0;
  let thdIIVal = 0;
  let thdVR = 0, thdVS = 0, thdVT = 0;
  let thdIR = 0, thdIS = 0, thdIT = 0;
  let isConnected = false;
  let peakDemandVal: number | null = null;

  if (pgPq) {
    if (pgPq.peak_demand !== undefined && pgPq.peak_demand !== null) {
      peakDemandVal = Number(pgPq.peak_demand);
    } else if (pgPq.pqData?.peakDemand !== undefined && pgPq.pqData?.peakDemand !== null) {
      peakDemandVal = Number(pgPq.pqData.peakDemand);
    }
    const rawActive = pgPq.active_power !== undefined ? pgPq.active_power : pgPq.active_power_total;
    activePowerVal = rawActive !== null ? (Math.abs(Number(rawActive)) > 10000 ? Number(rawActive) / 1000.0 : Number(rawActive)) : 0;
    reactivePowerVal = pgPq.reactive_power_total !== null ? (Number(pgPq.reactive_power_total) > 10000 ? Number(pgPq.reactive_power_total) / 1000.0 : Number(pgPq.reactive_power_total)) : 0;
    apparentPowerVal = pgPq.apparent_power_total !== null ? (Number(pgPq.apparent_power_total) > 10000 ? Number(pgPq.apparent_power_total) / 1000.0 : Number(pgPq.apparent_power_total)) : 0;
    pfVal = pgPq.power_factor !== null && pgPq.power_factor !== undefined ? Number(pgPq.power_factor) : null;
    freqVal = pgPq.frequency !== null ? Number(pgPq.frequency) : freqVal;
    voltLAvg = pgPq.volt_ll !== null ? (Number(pgPq.volt_ll) > 1000 ? Number(pgPq.volt_ll) / 1000.0 : Number(pgPq.volt_ll)) : voltLAvg;
    voltABVal = pgPq.volt_ab !== null ? (Number(pgPq.volt_ab) > 1000 ? Number(pgPq.volt_ab) / 1000.0 : Number(pgPq.volt_ab)) : voltABVal;
    voltBCVal = pgPq.volt_bc !== null ? (Number(pgPq.volt_bc) > 1000 ? Number(pgPq.volt_bc) / 1000.0 : Number(pgPq.volt_bc)) : voltBCVal;
    voltCAVal = pgPq.volt_ca !== null ? (Number(pgPq.volt_ca) > 1000 ? Number(pgPq.volt_ca) / 1000.0 : Number(pgPq.volt_ca)) : voltCAVal;
    currentAVal = pgPq.current_a !== null ? Number(pgPq.current_a) : currentAVal;
    currentBVal = pgPq.current_b !== null ? Number(pgPq.current_b) : currentBVal;
    currentCVal = pgPq.current_c !== null ? Number(pgPq.current_c) : currentCVal;
    
    // Normalize unbalances if they are in decimal form (e.g. 0.0054 -> 0.54% for PLN, already in % for WF1/WF2)
    const isPln = deviceId === "Cubicle_PLN_PM8000";
    const rawVUnb = pgPq.voltage_unbalance !== null ? Number(pgPq.voltage_unbalance) : null;
    if (rawVUnb !== null) {
      if (isPln) {
        vUnbVal = rawVUnb < 0.1 ? rawVUnb * 100.0 : rawVUnb;
      } else {
        vUnbVal = rawVUnb < 0.05 ? rawVUnb * 100.0 : rawVUnb;
      }
    }
    const rawIUnb = pgPq.current_unbalance !== null ? Number(pgPq.current_unbalance) : null;
    if (rawIUnb !== null) {
      if (isPln) {
        iUnbVal = rawIUnb < 0.1 ? rawIUnb * 100.0 : rawIUnb;
      } else {
        iUnbVal = rawIUnb < 0.05 ? rawIUnb * 100.0 : rawIUnb;
      }
    }

    // Normalize THDs (e.g. 0.0187 -> 1.87%)
    const rawThdVA = pgPq.thd_volt_a !== null ? Number(pgPq.thd_volt_a) : null;
    const rawThdVB = pgPq.thd_volt_b !== null ? Number(pgPq.thd_volt_b) : null;
    const rawThdVC = pgPq.thd_volt_c !== null ? Number(pgPq.thd_volt_c) : null;
    if (rawThdVA !== null) thdVR = rawThdVA < 1.0 ? rawThdVA * 100.0 : rawThdVA;
    if (rawThdVB !== null) thdVS = rawThdVB < 1.0 ? rawThdVB * 100.0 : rawThdVB;
    if (rawThdVC !== null) thdVT = rawThdVC < 1.0 ? rawThdVC * 100.0 : rawThdVC;
    thdVVVal = (thdVR + thdVS + thdVT) / 3.0;

    const rawThdIA = pgPq.thd_current_a !== null ? Number(pgPq.thd_current_a) : null;
    const rawThdIB = pgPq.thd_current_b !== null ? Number(pgPq.thd_current_b) : null;
    const rawThdIC = pgPq.thd_current_c !== null ? Number(pgPq.thd_current_c) : null;
    if (rawThdIA !== null) thdIR = rawThdIA < 1.0 ? rawThdIA * 100.0 : rawThdIA;
    if (rawThdIB !== null) thdIS = rawThdIB < 1.0 ? rawThdIB * 100.0 : rawThdIB;
    if (rawThdIC !== null) thdIT = rawThdIC < 1.0 ? rawThdIC * 100.0 : rawThdIC;
    thdIIVal = (thdIR + thdIS + thdIT) / 3.0;

    const statusVal = deviceId === "Cubicle_PLN_PM8000"
      ? (pgPq.status_pm8000 !== undefined ? pgPq.status_pm8000 : (pgPq.status !== undefined ? pgPq.status : null))
      : (pgPq.status_pm5500 !== undefined ? pgPq.status_pm5500 : (pgPq.status !== undefined ? pgPq.status : null));
    const recordTime = pgPq.t_stamp ? new Date(pgPq.t_stamp).getTime() : Date.now();
    const isStale = (Date.now() - recordTime) > 60000; // 60 seconds stale threshold
    isConnected = (statusVal !== null ? (statusVal !== false && Boolean(statusVal)) : true) && !isStale;
  }

  const vln1 = voltABVal;
  const vln2 = voltBCVal;
  const vln3 = voltCAVal;

  const today = dailyMap.get(todayStr) || 0;
  const monthlyMwh = (monthlyMap.get(currentMonthStr) || 0) / 1000;
  const yearlyMwh = totalKwh / 1000;

  const voltageTrend: { hour: string; value: number }[] = [];
  const powerTrend: { hour: string; value: number }[] = [];

  const summaryTariff = getTariffForDate(toStr || todayStr, tariffs);
  const fromTariff = getTariffForDate(fromStr || todayStr, tariffs);
  const hasSingleSummaryTariff =
    tariffs.length <= 1 ||
    (fromTariff.lwbpRate === summaryTariff.lwbpRate && fromTariff.wbpRate === summaryTariff.wbpRate);

  const actualSummaryWbpKwh = Number(wbpKwh.toFixed(2));
  const actualSummaryLwbpKwh = Number(lwbpKwh.toFixed(2));
  const actualSummaryTotalKwh = Number((actualSummaryWbpKwh + actualSummaryLwbpKwh).toFixed(2));
  const calculatedSummaryWbpCost = hasSingleSummaryTariff
    ? Number((actualSummaryWbpKwh * summaryTariff.wbpRate).toFixed(2))
    : Number(totalWbpCost.toFixed(2));
  const calculatedSummaryLwbpCost = hasSingleSummaryTariff
    ? Number((actualSummaryLwbpKwh * summaryTariff.lwbpRate).toFixed(2))
    : Number(totalLwbpCost.toFixed(2));
  const calculatedSummaryTotalCost = Number((calculatedSummaryWbpCost + calculatedSummaryLwbpCost).toFixed(2));

  const todayTariff = getTariffForDate(todayStr, tariffs);
  const actualTodayWbpKwh = Number(todayWbpKwh.toFixed(2));
  const actualTodayLwbpKwh = Number(todayLwbpKwh.toFixed(2));
  const actualTodayKwh = Number((actualTodayWbpKwh + actualTodayLwbpKwh).toFixed(2));
  const calculatedTodayWbpCost = Number((actualTodayWbpKwh * todayTariff.wbpRate).toFixed(2));
  const calculatedTodayLwbpCost = Number((actualTodayLwbpKwh * todayTariff.lwbpRate).toFixed(2));
  const calculatedTodayCost = Number((calculatedTodayWbpCost + calculatedTodayLwbpCost).toFixed(2));

  return {
    summary: {
      todayKwh: actualTodayKwh,
      todayCost: calculatedTodayCost,
      monthlyMwh: Number((actualSummaryTotalKwh / 1000).toFixed(4)),
      monthlyCost: calculatedSummaryTotalCost,
      yearlyMwh: Number((actualSummaryTotalKwh / 1000).toFixed(4)),
      co2Emitted: Number(co2Emitted.toFixed(1)),
      totalKwh: actualSummaryTotalKwh,
      wbpKwh: actualSummaryWbpKwh,
      lwbpKwh: actualSummaryLwbpKwh,
      wbpCost: calculatedSummaryWbpCost,
      lwbpCost: calculatedSummaryLwbpCost,
      totalCost: calculatedSummaryTotalCost,
      todayWbpKwh: actualTodayWbpKwh,
      todayLwbpKwh: actualTodayLwbpKwh,
      monthlyWbpKwh: actualSummaryWbpKwh,
      monthlyLwbpKwh: actualSummaryLwbpKwh,
      peakDemand: Number(maxDiff.toFixed(1)),
      peakDemandTs: maxDiff > 0 && peakDemandTs ? peakDemandTs.toISOString() : null,
      perMonthSummary,
      wbpRate: summaryTariff.wbpRate,
      lwbpRate: summaryTariff.lwbpRate
    },
    charts: {
      hourly: hourlyValues,
      hourlyWbp: hourlyWbpValues,
      hourlyLwbp: hourlyLwbpValues,
      prevHourly: prevHourlyValues,
      daily,
      monthly,
      breakdown,
      voltage24h: voltageTrend,
      activePower24h: powerTrend,
      hourlyTrend5s: includeTrends ? await getIncomingTrend1hFromDb(deviceId) : [],
      currentHour: getWibDateTime(new Date()).hour,
      progressiveMinute: lastProgressiveMinute
    },
    pqData: {
      activePower: Number(activePowerVal.toFixed(1)),
      activePowerTs: maxDiff > 0 && peakDemandTs ? peakDemandTs.toISOString() : null,
      peakDemand: peakDemandVal !== null ? Number(peakDemandVal.toFixed(2)) : null,
      reactivePower: Number(reactivePowerVal.toFixed(1)),
      apparentPower: Number(apparentPowerVal.toFixed(1)),
      pf: pfVal !== null ? Number(pfVal.toFixed(3)) : null,
      pfStatus: isConnected ? "connected" : "offline",
      freq: Number(freqVal.toFixed(2)),
      vUnb: Number(vUnbVal.toFixed(2)),
      iUnb: Number(iUnbVal.toFixed(2)),
      thdV: Number(thdVVVal.toFixed(2)),
      thdI: Number(thdIIVal.toFixed(2)),
      vll1: Number(voltABVal.toFixed(2)),
      vll2: Number(voltBCVal.toFixed(2)),
      vll3: Number(voltCAVal.toFixed(2)),
      vln1: Number(vln1.toFixed(2)),
      vln2: Number(vln2.toFixed(2)),
      vln3: Number(vln3.toFixed(2)),
      current1: Number(currentAVal.toFixed(1)),
      current2: Number(currentBVal.toFixed(1)),
      current3: Number(currentCVal.toFixed(1)),
      vR: Number(vln1.toFixed(3)),
      vS: Number(vln2.toFixed(3)),
      vT: Number(vln3.toFixed(3)),
      iR: Number(currentAVal.toFixed(1)),
      iS: Number(currentBVal.toFixed(1)),
      iT: Number(currentCVal.toFixed(1)),
      thdV_R: Number(thdVR.toFixed(2)),
      thdV_S: Number(thdVS.toFixed(2)),
      thdV_T: Number(thdVT.toFixed(2)),
      thdI_R: Number(thdIR.toFixed(2)),
      thdI_S: Number(thdIS.toFixed(2)),
      thdI_T: Number(thdIT.toFixed(2)),
      voltage: Number(voltLAvg.toFixed(2))
    }
  };
};
