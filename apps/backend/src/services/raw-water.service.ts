import { getPostgresPool } from "../database/postgres";
import { logger } from "../config/logger.config";
import { getSocketServer } from "./socket.manager";

// =============================================================================
// Live Ignition Raw Water Poller & PostgreSQL Flow-Integration Service
// Source API: http://10.3.164.3:8088/system/webdev/Utility_Dashboard/raw_water
// Tags:
//   - LevelTank_RW         : 0..1 fraction -> % of Factory 2 Raw Water Storage (Tank-1 & Tank-2, 2×50.000 L = 100.000 L)
//   - DW3_FlowRate_RW_F2   : m³/h instantaneous flow rate of Deep Well 3 (DW-3)
//   - RWU3_Flow_Rate       : m³/h instantaneous flow rate of Factory 1 (RWU3 / Tank-3)
//   - DW3_TotalFlow_RW_F2  : raw register (stored for diagnostics; currently has Modbus word overlap)
//   - RWU3_Total_Flow      : raw register (stored for diagnostics; currently has Modbus word overlap)
// Total daily/monthly/yearly m³ volumes are integrated cleanly from FlowRate (m³/h × Δt)
// and stored in PostgreSQL (raw_water_telemetry_minute + hourly rollup raw_water_telemetry).
// =============================================================================

const RAW_WATER_CANDIDATE_URLS = [
  process.env.RAW_WATER_API_URL || "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/raw_water",
  "http://10.3.161.3:8088/system/webdev/Utility_Dashboard/raw_water"
];

const FACTORY2_COMBINED_TANK_CAPACITY_L = 100000; // Tank-1 (50.000 L) + Tank-2 (50.000 L)
const FACTORY2_SINGLE_TANK_CAPACITY_L = 50000;
const POLL_INTERVAL_MS = 3000;
const ROLLUP_INTERVAL_MS = 5 * 60 * 1000;

export interface RawWaterLivePayload {
  online: boolean;
  ts: number;
  wibTimestamp: string;
  sourceUrl: string;
  levelTankRwPct: number | null;
  /** Factory 2 combined storage volume (Tank-1 + Tank-2 = 100.000 L) from LevelTank_RW */
  factory2TankVolumeL: number | null;
  /** Factory 2 Tank-1 estimated volume (50.000 L) from LevelTank_RW */
  tank1VolumeL: number | null;
  /** Factory 2 Tank-2 estimated volume (50.000 L) from LevelTank_RW */
  tank2VolumeL: number | null;
  /** Factory 1 Tank-3 has no level sensor API (always null) */
  tank3VolumeL: number | null;
  dw3FlowM3h: number | null;
  dw3FlowLpm: number | null;
  dw3Running: boolean;
  rwu3FlowM3h: number | null;
  rwu3FlowLpm: number | null;
  dw3TotalFlowRaw: number | null;
  rwu3TotalFlowRaw: number | null;
}

export interface RawWaterPeriodTotals {
  dw3M3: number;
  factory1M3: number;
  factory2M3: number;
  hasData: boolean;
}

export interface RawWaterDailyBucket {
  date: string;
  dayLabel: string;
  dw3M3: number;
  factory1M3: number;
  factory2M3: number;
  hasData: boolean;
}

export interface RawWaterMonthlyBucket {
  month: string; // YYYY-MM
  monthIndex: number; // 0..11
  dw3M3: number;
  factory1M3: number;
  factory2M3: number;
  hasData: boolean;
}

export interface RawWaterOverviewPayload {
  live: RawWaterLivePayload;
  periods: {
    today: RawWaterPeriodTotals;
    yesterday: RawWaterPeriodTotals;
    thisMonth: RawWaterPeriodTotals;
    lastMonth: RawWaterPeriodTotals;
    thisYear: RawWaterPeriodTotals;
  };
  trend24h: {
    labels: string[];
    dw3FlowM3h: (number | null)[];
    dw3VolumeM3: (number | null)[];
    sampleMinutes: number[];
    latestMinute: (number | null)[];
    currentWibHour: number;
    hasData: boolean;
  };
  monthlyDaily: {
    month: string;
    daysInMonth: number;
    days: RawWaterDailyBucket[];
    totalMonthM3: number;
    hasData: boolean;
  };
  ytdMonthly: {
    year: string;
    months: RawWaterMonthlyBucket[];
    totalYtdM3: number;
    factory1YtdM3: number;
    factory2YtdM3: number;
    hasData: boolean;
  };
}

let cachedWorkingUrl = RAW_WATER_CANDIDATE_URLS[0];
let lastPollSuccessMs: number | null = null;
let pollerTimer: NodeJS.Timeout | null = null;
let rollupTimer: NodeJS.Timeout | null = null;
let isPolling = false;

let latestLivePayload: RawWaterLivePayload = {
  online: false,
  ts: Date.now(),
  wibTimestamp: formatWibNaiveTimestamp(new Date()),
  sourceUrl: cachedWorkingUrl,
  levelTankRwPct: null,
  factory2TankVolumeL: null,
  tank1VolumeL: null,
  tank2VolumeL: null,
  tank3VolumeL: null,
  dw3FlowM3h: null,
  dw3FlowLpm: null,
  dw3Running: false,
  rwu3FlowM3h: null,
  rwu3FlowLpm: null,
  dw3TotalFlowRaw: null,
  rwu3TotalFlowRaw: null
};

function toNum(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function getWibDateObj(date: Date): Date {
  return new Date(date.getTime() + 7 * 60 * 60 * 1000);
}

function formatWibNaiveTimestamp(date: Date): string {
  const wib = getWibDateObj(date);
  const y = wib.getUTCFullYear();
  const m = String(wib.getUTCMonth() + 1).padStart(2, "0");
  const d = String(wib.getUTCDate()).padStart(2, "0");
  const hh = String(wib.getUTCHours()).padStart(2, "0");
  const mi = String(wib.getUTCMinutes()).padStart(2, "0");
  const ss = String(wib.getUTCSeconds()).padStart(2, "0");
  return `${y}-${m}-${d} ${hh}:${mi}:${ss}`;
}

function formatWibMinuteBucket(date: Date): string {
  const wib = getWibDateObj(date);
  const y = wib.getUTCFullYear();
  const m = String(wib.getUTCMonth() + 1).padStart(2, "0");
  const d = String(wib.getUTCDate()).padStart(2, "0");
  const hh = String(wib.getUTCHours()).padStart(2, "0");
  const mi = String(wib.getUTCMinutes()).padStart(2, "0");
  return `${y}-${m}-${d} ${hh}:${mi}:00`;
}

function getWibDateParts(date = new Date()) {
  const wib = getWibDateObj(date);
  const y = wib.getUTCFullYear();
  const m = wib.getUTCMonth() + 1;
  const d = wib.getUTCDate();
  const pad = (n: number) => String(n).padStart(2, "0");

  const todayIso = `${y}-${pad(m)}-${pad(d)}`;
  const yestWib = new Date(wib.getTime() - 86400 * 1000);
  const yesterdayIso = `${yestWib.getUTCFullYear()}-${pad(yestWib.getUTCMonth() + 1)}-${pad(yestWib.getUTCDate())}`;

  const thisMonthStart = `${y}-${pad(m)}-01`;
  const prevMonthYear = m === 1 ? y - 1 : y;
  const prevMonthNum = m === 1 ? 12 : m - 1;
  const lastMonthStart = `${prevMonthYear}-${pad(prevMonthNum)}-01`;
  const lastMonthEndDay = new Date(Date.UTC(prevMonthYear, prevMonthNum, 0)).getUTCDate();
  const lastMonthEnd = `${prevMonthYear}-${pad(prevMonthNum)}-${pad(lastMonthEndDay)}`;
  const yearStart = `${y}-01-01`;

  return {
    todayIso,
    yesterdayIso,
    thisMonthStart,
    lastMonthStart,
    lastMonthEnd,
    yearStart
  };
}

async function fetchRawWaterEndpoint(): Promise<{ data: any; url: string } | null> {
  const candidates = [
    cachedWorkingUrl,
    ...RAW_WATER_CANDIDATE_URLS.filter((u) => u !== cachedWorkingUrl)
  ];

  for (const url of candidates) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { Accept: "application/json" }
      });
      clearTimeout(timeout);
      if (!res.ok) continue;
      const json = await res.json();
      if (json && typeof json === "object") {
        cachedWorkingUrl = url;
        return { data: json, url };
      }
    } catch {
      clearTimeout(timeout);
    }
  }
  return null;
}

async function pollRawWaterOnce(): Promise<void> {
  if (isPolling) return;
  isPolling = true;

  try {
    const fetched = await fetchRawWaterEndpoint();
    const now = new Date();
    const nowMs = now.getTime();

    if (!fetched) {
      latestLivePayload = {
        ...latestLivePayload,
        online: false,
        ts: nowMs,
        wibTimestamp: formatWibNaiveTimestamp(now)
      };
      getSocketServer()?.emit("water:raw_live", latestLivePayload);
      return;
    }

    const raw = fetched.data;
    const levelFrac = toNum(raw.LevelTank_RW);
    // LevelTank_RW is ratio 0..1 -> convert cleanly to 0..100% for Factory 2 storage (Tank-1 & Tank-2)
    const levelPct =
      levelFrac !== null
        ? Number(Math.min(100, Math.max(0, levelFrac <= 1.5 ? levelFrac * 100 : levelFrac)).toFixed(1))
        : null;
    const factory2TankVolumeL =
      levelPct !== null ? Math.round((levelPct / 100) * FACTORY2_COMBINED_TANK_CAPACITY_L) : null;
    const tank1VolumeL =
      levelPct !== null ? Math.round((levelPct / 100) * FACTORY2_SINGLE_TANK_CAPACITY_L) : null;
    const tank2VolumeL = tank1VolumeL;

    const dw3FlowM3hRaw = toNum(raw.DW3_FlowRate_RW_F2);
    const dw3FlowM3h = dw3FlowM3hRaw !== null ? Math.max(0, Number(dw3FlowM3hRaw.toFixed(3))) : null;
    const dw3FlowLpm = dw3FlowM3h !== null ? Number(((dw3FlowM3h * 1000) / 60).toFixed(1)) : null;

    const rwu3FlowM3hRaw = toNum(raw.RWU3_Flow_Rate);
    const rwu3FlowM3h = rwu3FlowM3hRaw !== null ? Math.max(0, Number(rwu3FlowM3hRaw.toFixed(3))) : null;
    const rwu3FlowLpm = rwu3FlowM3h !== null ? Number(((rwu3FlowM3h * 1000) / 60).toFixed(1)) : null;

    const dw3TotalFlowRaw = toNum(raw.DW3_TotalFlow_RW_F2);
    const rwu3TotalFlowRaw = toNum(raw.RWU3_Total_Flow);

    // Compute accurate volume increment from FlowRate (m³/h × Δt_hours), clamped to max 30s to prevent restart spikes
    const dtSec =
      lastPollSuccessMs !== null ? Math.min(30, Math.max(0.5, (nowMs - lastPollSuccessMs) / 1000)) : POLL_INTERVAL_MS / 1000;
    lastPollSuccessMs = nowMs;

    const dw3DeltaM3 = dw3FlowM3h !== null && dw3FlowM3h > 0 ? Number(((dw3FlowM3h * dtSec) / 3600).toFixed(5)) : 0;
    const rwu3DeltaM3 = rwu3FlowM3h !== null && rwu3FlowM3h > 0 ? Number(((rwu3FlowM3h * dtSec) / 3600).toFixed(5)) : 0;

    latestLivePayload = {
      online: true,
      ts: nowMs,
      wibTimestamp: formatWibNaiveTimestamp(now),
      sourceUrl: fetched.url,
      levelTankRwPct: levelPct,
      factory2TankVolumeL,
      tank1VolumeL,
      tank2VolumeL,
      tank3VolumeL: null,
      dw3FlowM3h,
      dw3FlowLpm,
      dw3Running: dw3FlowM3h !== null && dw3FlowM3h > 0.1,
      rwu3FlowM3h,
      rwu3FlowLpm,
      dw3TotalFlowRaw,
      rwu3TotalFlowRaw
    };

    getSocketServer()?.emit("water:raw_live", latestLivePayload);

    // Persist into PostgreSQL minute bucket (upsert & accumulate integrated volume)
    try {
      const pool = getPostgresPool();
      const minuteBucket = formatWibMinuteBucket(now);
      await pool.query(
        `INSERT INTO raw_water_telemetry_minute (
           t_stamp,
           level_tank_rw_pct,
           dw3_flow_m3h,
           rwu3_flow_m3h,
           dw3_volume_m3,
           rwu3_volume_m3,
           dw3_total_flow_raw,
           rwu3_total_flow_raw,
           samples_count,
           updated_at
         )
         VALUES ($1::timestamp, $2, $3, $4, $5, $6, $7, $8, 1, NOW())
         ON CONFLICT (t_stamp)
         DO UPDATE SET
           level_tank_rw_pct = COALESCE(EXCLUDED.level_tank_rw_pct, raw_water_telemetry_minute.level_tank_rw_pct),
           dw3_flow_m3h = CASE
             WHEN EXCLUDED.dw3_flow_m3h IS NOT NULL THEN
               ROUND(
                 ((COALESCE(raw_water_telemetry_minute.dw3_flow_m3h, 0) * raw_water_telemetry_minute.samples_count) + EXCLUDED.dw3_flow_m3h)
                 / (raw_water_telemetry_minute.samples_count + 1),
                 3
               )
             ELSE raw_water_telemetry_minute.dw3_flow_m3h
           END,
           rwu3_flow_m3h = CASE
             WHEN EXCLUDED.rwu3_flow_m3h IS NOT NULL THEN
               ROUND(
                 ((COALESCE(raw_water_telemetry_minute.rwu3_flow_m3h, 0) * raw_water_telemetry_minute.samples_count) + EXCLUDED.rwu3_flow_m3h)
                 / (raw_water_telemetry_minute.samples_count + 1),
                 3
               )
             ELSE raw_water_telemetry_minute.rwu3_flow_m3h
           END,
           dw3_volume_m3 = raw_water_telemetry_minute.dw3_volume_m3 + EXCLUDED.dw3_volume_m3,
           rwu3_volume_m3 = raw_water_telemetry_minute.rwu3_volume_m3 + EXCLUDED.rwu3_volume_m3,
           dw3_total_flow_raw = COALESCE(EXCLUDED.dw3_total_flow_raw, raw_water_telemetry_minute.dw3_total_flow_raw),
           rwu3_total_flow_raw = COALESCE(EXCLUDED.rwu3_total_flow_raw, raw_water_telemetry_minute.rwu3_total_flow_raw),
           samples_count = raw_water_telemetry_minute.samples_count + 1,
           updated_at = NOW()`,
        [
          minuteBucket,
          levelPct,
          dw3FlowM3h,
          rwu3FlowM3h,
          dw3DeltaM3,
          rwu3DeltaM3,
          dw3TotalFlowRaw,
          rwu3TotalFlowRaw
        ]
      );
    } catch (dbErr: any) {
      logger.warn({ err: dbErr?.message }, "raw_water minute insert skipped");
    }
  } finally {
    isPolling = false;
  }
}

export async function rollupRawWaterHourly(): Promise<void> {
  try {
    const pool = getPostgresPool();
    await pool.query(`
      INSERT INTO raw_water_telemetry (
        t_stamp,
        level_tank_rw_pct,
        dw3_flow_avg_m3h,
        rwu3_flow_avg_m3h,
        dw3_volume_m3,
        rwu3_volume_m3,
        updated_at
      )
      SELECT
        date_trunc('hour', t_stamp) AS hr,
        ROUND(AVG(level_tank_rw_pct)::numeric, 2),
        ROUND(AVG(dw3_flow_m3h)::numeric, 3),
        ROUND(AVG(rwu3_flow_m3h)::numeric, 3),
        ROUND(SUM(dw3_volume_m3)::numeric, 4),
        ROUND(SUM(rwu3_volume_m3)::numeric, 4),
        NOW()
      FROM raw_water_telemetry_minute
      GROUP BY date_trunc('hour', t_stamp)
      ON CONFLICT (t_stamp)
      DO UPDATE SET
        level_tank_rw_pct = EXCLUDED.level_tank_rw_pct,
        dw3_flow_avg_m3h = EXCLUDED.dw3_flow_avg_m3h,
        rwu3_flow_avg_m3h = EXCLUDED.rwu3_flow_avg_m3h,
        dw3_volume_m3 = EXCLUDED.dw3_volume_m3,
        rwu3_volume_m3 = EXCLUDED.rwu3_volume_m3,
        updated_at = NOW();
    `);

    // Retain 45 days of minute-level granularity (hourly rollup retains forever)
    await pool.query(`
      DELETE FROM raw_water_telemetry_minute
      WHERE t_stamp < (NOW() AT TIME ZONE 'Asia/Jakarta') - INTERVAL '45 days';
    `);
  } catch (err: any) {
    logger.warn({ err: err?.message }, "raw_water hourly rollup note");
  }
}

export function startRawWaterPoller(): void {
  if (pollerTimer) return;
  logger.info({ url: cachedWorkingUrl, intervalMs: POLL_INTERVAL_MS }, "Starting Ignition raw_water poller");
  void pollRawWaterOnce();
  pollerTimer = setInterval(() => {
    void pollRawWaterOnce();
  }, POLL_INTERVAL_MS);

  void rollupRawWaterHourly();
  rollupTimer = setInterval(() => {
    void rollupRawWaterHourly();
  }, ROLLUP_INTERVAL_MS);
}

export function getLatestRawWaterLive(): RawWaterLivePayload {
  return latestLivePayload;
}

function buildPeriod(dw3: number, rwu3: number, rowCount: number): RawWaterPeriodTotals {
  const dw3M3 = Number(Math.max(0, dw3).toFixed(2));
  const factory1M3 = Number(Math.max(0, rwu3).toFixed(2));
  const factory2M3 = Number(Math.max(0, dw3M3 - factory1M3).toFixed(2));
  return {
    dw3M3,
    factory1M3,
    factory2M3,
    hasData: rowCount > 0
  };
}

export async function getRawWaterOverviewAnalytics(
  monthParam?: string,
  yearParam?: string
): Promise<RawWaterOverviewPayload> {
  const pool = getPostgresPool();
  const { todayIso, yesterdayIso, thisMonthStart, lastMonthStart, lastMonthEnd, yearStart } = getWibDateParts();

  const targetMonth =
    monthParam && /^\d{4}-\d{2}$/.test(monthParam) ? monthParam : thisMonthStart.slice(0, 7);
  const targetYear =
    yearParam && /^\d{4}$/.test(yearParam) ? yearParam : yearStart.slice(0, 4);

  const [tmY, tmM] = targetMonth.split("-").map(Number);
  const daysInTargetMonth = new Date(Date.UTC(tmY, tmM, 0)).getUTCDate();
  const targetMonthStart = `${targetMonth}-01 00:00:00`;
  const targetMonthEnd = `${targetMonth}-${String(daysInTargetMonth).padStart(2, "0")} 23:59:59`;
  const targetYearStart = `${targetYear}-01-01 00:00:00`;
  const targetYearEnd = `${targetYear}-12-31 23:59:59`;

  // Query minute table for today/yesterday/24h hourly trend, and combined hourly+minute (deduped by hour) for month/year/daily/ytd
  const [todayRes, yestRes, hourly24Res, monthRes, lastMonthRes, yearRes, dailyByMonthRes, monthlyByYearRes] = await Promise.all([
    pool.query(
      `SELECT
         COUNT(*)::int AS cnt,
         COALESCE(SUM(dw3_volume_m3), 0)::float AS dw3_m3,
         COALESCE(SUM(rwu3_volume_m3), 0)::float AS rwu3_m3
       FROM raw_water_telemetry_minute
       WHERE t_stamp >= $1::timestamp AND t_stamp < ($1::date + INTERVAL '1 day')::timestamp`,
      [`${todayIso} 00:00:00`]
    ),
    pool.query(
      `SELECT
         COUNT(*)::int AS cnt,
         COALESCE(SUM(dw3_volume_m3), 0)::float AS dw3_m3,
         COALESCE(SUM(rwu3_volume_m3), 0)::float AS rwu3_m3
       FROM raw_water_telemetry_minute
       WHERE t_stamp >= $1::timestamp AND t_stamp < ($1::date + INTERVAL '1 day')::timestamp`,
      [`${yesterdayIso} 00:00:00`]
    ),
    pool.query(
      `SELECT
         EXTRACT(HOUR FROM t_stamp)::int AS hr,
         COUNT(*)::int AS mins,
         MAX(EXTRACT(MINUTE FROM t_stamp))::int AS max_min,
         COALESCE(AVG(dw3_flow_m3h), 0)::float AS avg_flow_m3h,
         COALESCE(SUM(dw3_volume_m3), 0)::float AS vol_m3
       FROM raw_water_telemetry_minute
       WHERE t_stamp >= $1::timestamp AND t_stamp < ($1::date + INTERVAL '1 day')::timestamp
       GROUP BY EXTRACT(HOUR FROM t_stamp)::int
       ORDER BY hr ASC`,
      [`${todayIso} 00:00:00`]
    ),
    pool.query(
      `WITH combined AS (
         SELECT date_trunc('hour', t_stamp) AS hr, SUM(dw3_volume_m3) AS dw3_v, SUM(rwu3_volume_m3) AS rwu3_v
         FROM raw_water_telemetry_minute
         WHERE t_stamp >= $1::timestamp
         GROUP BY 1
         UNION ALL
         SELECT t_stamp AS hr, dw3_volume_m3 AS dw3_v, rwu3_volume_m3 AS rwu3_v
         FROM raw_water_telemetry
         WHERE t_stamp >= $1::timestamp
           AND t_stamp NOT IN (SELECT DISTINCT date_trunc('hour', t_stamp) FROM raw_water_telemetry_minute WHERE t_stamp >= $1::timestamp)
       )
       SELECT COUNT(*)::int AS cnt, COALESCE(SUM(dw3_v), 0)::float AS dw3_m3, COALESCE(SUM(rwu3_v), 0)::float AS rwu3_m3
       FROM combined`,
      [`${thisMonthStart} 00:00:00`]
    ),
    pool.query(
      `WITH combined AS (
         SELECT date_trunc('hour', t_stamp) AS hr, SUM(dw3_volume_m3) AS dw3_v, SUM(rwu3_volume_m3) AS rwu3_v
         FROM raw_water_telemetry_minute
         WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp
         GROUP BY 1
         UNION ALL
         SELECT t_stamp AS hr, dw3_volume_m3 AS dw3_v, rwu3_volume_m3 AS rwu3_v
         FROM raw_water_telemetry
         WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp
           AND t_stamp NOT IN (
             SELECT DISTINCT date_trunc('hour', t_stamp) FROM raw_water_telemetry_minute
             WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp
           )
       )
       SELECT COUNT(*)::int AS cnt, COALESCE(SUM(dw3_v), 0)::float AS dw3_m3, COALESCE(SUM(rwu3_v), 0)::float AS rwu3_m3
       FROM combined`,
      [`${lastMonthStart} 00:00:00`, `${lastMonthEnd} 23:59:59`]
    ),
    pool.query(
      `WITH combined AS (
         SELECT date_trunc('hour', t_stamp) AS hr, SUM(dw3_volume_m3) AS dw3_v, SUM(rwu3_volume_m3) AS rwu3_v
         FROM raw_water_telemetry_minute
         WHERE t_stamp >= $1::timestamp
         GROUP BY 1
         UNION ALL
         SELECT t_stamp AS hr, dw3_volume_m3 AS dw3_v, rwu3_volume_m3 AS rwu3_v
         FROM raw_water_telemetry
         WHERE t_stamp >= $1::timestamp
           AND t_stamp NOT IN (SELECT DISTINCT date_trunc('hour', t_stamp) FROM raw_water_telemetry_minute WHERE t_stamp >= $1::timestamp)
       )
       SELECT COUNT(*)::int AS cnt, COALESCE(SUM(dw3_v), 0)::float AS dw3_m3, COALESCE(SUM(rwu3_v), 0)::float AS rwu3_m3
       FROM combined`,
      [`${yearStart} 00:00:00`]
    ),
    pool.query(
      `WITH combined AS (
         SELECT date_trunc('hour', t_stamp) AS hr, SUM(dw3_volume_m3) AS dw3_v, SUM(rwu3_volume_m3) AS rwu3_v
         FROM raw_water_telemetry_minute
         WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp
         GROUP BY 1
         UNION ALL
         SELECT t_stamp AS hr, dw3_volume_m3 AS dw3_v, rwu3_volume_m3 AS rwu3_v
         FROM raw_water_telemetry
         WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp
           AND t_stamp NOT IN (
             SELECT DISTINCT date_trunc('hour', t_stamp) FROM raw_water_telemetry_minute
             WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp
           )
       )
       SELECT
         EXTRACT(DAY FROM hr)::int AS dy,
         COUNT(*)::int AS cnt,
         COALESCE(SUM(dw3_v), 0)::float AS dw3_m3,
         COALESCE(SUM(rwu3_v), 0)::float AS rwu3_m3
       FROM combined
       GROUP BY EXTRACT(DAY FROM hr)::int
       ORDER BY dy ASC`,
      [targetMonthStart, targetMonthEnd]
    ),
    pool.query(
      `WITH combined AS (
         SELECT date_trunc('hour', t_stamp) AS hr, SUM(dw3_volume_m3) AS dw3_v, SUM(rwu3_volume_m3) AS rwu3_v
         FROM raw_water_telemetry_minute
         WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp
         GROUP BY 1
         UNION ALL
         SELECT t_stamp AS hr, dw3_volume_m3 AS dw3_v, rwu3_volume_m3 AS rwu3_v
         FROM raw_water_telemetry
         WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp
           AND t_stamp NOT IN (
             SELECT DISTINCT date_trunc('hour', t_stamp) FROM raw_water_telemetry_minute
             WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp
           )
       )
       SELECT
         EXTRACT(MONTH FROM hr)::int AS mo,
         COUNT(*)::int AS cnt,
         COALESCE(SUM(dw3_v), 0)::float AS dw3_m3,
         COALESCE(SUM(rwu3_v), 0)::float AS rwu3_m3
       FROM combined
       GROUP BY EXTRACT(MONTH FROM hr)::int
       ORDER BY mo ASC`,
      [targetYearStart, targetYearEnd]
    )
  ]);

  const currentWibHour = getWibDateObj(new Date()).getUTCHours();
  const labels = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, "0")}:00`);
  const dw3FlowM3h: (number | null)[] = Array.from({ length: 24 }, () => null);
  const dw3VolumeM3: (number | null)[] = Array.from({ length: 24 }, () => null);
  const sampleMinutes: number[] = Array.from({ length: 24 }, () => 0);
  const latestMinute: (number | null)[] = Array.from({ length: 24 }, () => null);
  let hasTrendData = false;

  for (const r of hourly24Res.rows) {
    const hr = Number(r.hr);
    const mins = Number(r.mins || 0);
    if (hr >= 0 && hr <= 23 && hr <= currentWibHour && mins > 0) {
      hasTrendData = true;
      dw3FlowM3h[hr] = Number(Number(r.avg_flow_m3h || 0).toFixed(2));
      dw3VolumeM3[hr] = Number(Number(r.vol_m3 || 0).toFixed(2));
      sampleMinutes[hr] = mins;
      latestMinute[hr] = r.max_min !== null && r.max_min !== undefined ? Number(r.max_min) : null;
    }
  }

  // Build calendar days for targetMonth
  const dayMap = new Map<number, { dw3: number; rwu3: number; cnt: number }>();
  for (const r of dailyByMonthRes.rows) {
    dayMap.set(Number(r.dy), {
      dw3: Number(r.dw3_m3 || 0),
      rwu3: Number(r.rwu3_m3 || 0),
      cnt: Number(r.cnt || 0)
    });
  }
  const days: RawWaterDailyBucket[] = [];
  let totalTargetMonthM3 = 0;
  let hasMonthlyDailyData = false;
  for (let d = 1; d <= daysInTargetMonth; d++) {
    const rec = dayMap.get(d);
    const dw3 = rec ? Number(Math.max(0, rec.dw3).toFixed(2)) : 0;
    const f1 = rec ? Number(Math.max(0, rec.rwu3).toFixed(2)) : 0;
    const f2 = Number(Math.max(0, dw3 - f1).toFixed(2));
    const has = Boolean(rec && rec.cnt > 0);
    if (has) {
      hasMonthlyDailyData = true;
      totalTargetMonthM3 += dw3;
    }
    const dd = String(d).padStart(2, "0");
    days.push({
      date: `${targetMonth}-${dd}`,
      dayLabel: dd,
      dw3M3: dw3,
      factory1M3: f1,
      factory2M3: f2,
      hasData: has
    });
  }

  // Build 12 monthly buckets (Jan–Dec) for targetYear
  const monthMap = new Map<number, { dw3: number; rwu3: number; cnt: number }>();
  for (const r of monthlyByYearRes.rows) {
    monthMap.set(Number(r.mo), {
      dw3: Number(r.dw3_m3 || 0),
      rwu3: Number(r.rwu3_m3 || 0),
      cnt: Number(r.cnt || 0)
    });
  }
  const months: RawWaterMonthlyBucket[] = [];
  let totalTargetYtdM3 = 0;
  let f1TargetYtdM3 = 0;
  let f2TargetYtdM3 = 0;
  let hasYtdData = false;
  for (let mo = 1; mo <= 12; mo++) {
    const rec = monthMap.get(mo);
    const dw3 = rec ? Number(Math.max(0, rec.dw3).toFixed(2)) : 0;
    const f1 = rec ? Number(Math.max(0, rec.rwu3).toFixed(2)) : 0;
    const f2 = Number(Math.max(0, dw3 - f1).toFixed(2));
    const has = Boolean(rec && rec.cnt > 0);
    if (has) {
      hasYtdData = true;
      totalTargetYtdM3 += dw3;
      f1TargetYtdM3 += f1;
      f2TargetYtdM3 += f2;
    }
    months.push({
      month: `${targetYear}-${String(mo).padStart(2, "0")}`,
      monthIndex: mo - 1,
      dw3M3: dw3,
      factory1M3: f1,
      factory2M3: f2,
      hasData: has
    });
  }

  return {
    live: latestLivePayload,
    periods: {
      today: buildPeriod(todayRes.rows[0]?.dw3_m3 ?? 0, todayRes.rows[0]?.rwu3_m3 ?? 0, todayRes.rows[0]?.cnt ?? 0),
      yesterday: buildPeriod(yestRes.rows[0]?.dw3_m3 ?? 0, yestRes.rows[0]?.rwu3_m3 ?? 0, yestRes.rows[0]?.cnt ?? 0),
      thisMonth: buildPeriod(monthRes.rows[0]?.dw3_m3 ?? 0, monthRes.rows[0]?.rwu3_m3 ?? 0, monthRes.rows[0]?.cnt ?? 0),
      lastMonth: buildPeriod(lastMonthRes.rows[0]?.dw3_m3 ?? 0, lastMonthRes.rows[0]?.rwu3_m3 ?? 0, lastMonthRes.rows[0]?.cnt ?? 0),
      thisYear: buildPeriod(yearRes.rows[0]?.dw3_m3 ?? 0, yearRes.rows[0]?.rwu3_m3 ?? 0, yearRes.rows[0]?.cnt ?? 0)
    },
    trend24h: {
      labels,
      dw3FlowM3h,
      dw3VolumeM3,
      sampleMinutes,
      latestMinute,
      currentWibHour,
      hasData: hasTrendData
    },
    monthlyDaily: {
      month: targetMonth,
      daysInMonth: daysInTargetMonth,
      days,
      totalMonthM3: Number(totalTargetMonthM3.toFixed(2)),
      hasData: hasMonthlyDailyData
    },
    ytdMonthly: {
      year: targetYear,
      months,
      totalYtdM3: Number(totalTargetYtdM3.toFixed(2)),
      factory1YtdM3: Number(f1TargetYtdM3.toFixed(2)),
      factory2YtdM3: Number(f2TargetYtdM3.toFixed(2)),
      hasData: hasYtdData
    }
  };
}
