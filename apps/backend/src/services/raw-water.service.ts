import fs from "fs";
import path from "path";
import { getPostgresPool } from "../database/postgres";
import { logger } from "../config/logger.config";
import { getSocketServer } from "./socket.manager";
import { getSyncedNow } from "../core/scheduler";
import {
  getWaterPm293AnalyticsBundle,
  type WaterPm293Summary
} from "./water-pm293.service";
import {
  buildWebdevRequest,
  isWebdevUnauthorizedResponse
} from "../config/webdev-tokens.config";

// =============================================================================
// Live Ignition Raw Water Poller (Stable 1-Second Cadence) & Pure-Raw Telemetry
// Source API: http://10.3.164.3:8088/system/webdev/Utility_Dashboard/raw_water
// Pure 5 Endpoint Tags stored in PostgreSQL (NO derived volume/samples_count/updated_at columns):
//   1. LevelTank_RW         -> level_tank_rw_pct   (0..1 fraction -> % of Factory 2 Tank-1/2 = 100.000 L)
//   2. DW3_FlowRate_RW_F2   -> dw3_flow_m3h        (m³/h instantaneous flow rate for Factory 2)
//   3. RWU3_Flow_Rate       -> rwu3_flow_m3h       (m³/h instantaneous flow rate for Factory 1)
//   4. DW3_TotalFlow_RW_F2  -> dw3_total_flow_raw  (raw endpoint register)
//   5. RWU3_Total_Flow      -> rwu3_total_flow_raw (raw endpoint register)
//
// Physical Mass Balance (verified with LevelTank_RW & PM293):
//   - Factory 2 consumption = integrated DW3_FlowRate_RW_F2 (dw3_flow_m3h)
//   - Factory 1 consumption = integrated RWU3_Flow_Rate (rwu3_flow_m3h)
//   - Total Deep Well 3 consumption/production = Factory 1 + Factory 2
//
// Polling & Consistency Design:
//   - Drift-compensated recursive 1-second polling loop (single-flight, zero timer overlap)
//   - Synchronized WIB clock via scheduler's getSyncedNow()
//   - In-memory 60-second minute accumulator computes exact 1s average per minute (60 samples/min)
//   - Completed hourly rows in raw_water_telemetry store SUM(flow_m3h)/60.0 so full 60-min hours
//     equal AVG(flow_m3h) AND partial hours match minute volume 100.000% identically forever
//     (zero shift even after 45-day minute table retention purge)
// =============================================================================

const RAW_WATER_CANDIDATE_URLS = [
  process.env.RAW_WATER_API_URL || "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/raw_water",
  "http://10.3.161.3:8088/system/webdev/Utility_Dashboard/raw_water"
];

const FACTORY2_COMBINED_TANK_CAPACITY_L = 100000; // Tank-1 (50.000 L) + Tank-2 (50.000 L)
const FACTORY2_SINGLE_TANK_CAPACITY_L = 50000;
const POLL_INTERVAL_MS = 1000;
const MINUTE_LIVE_CHECKPOINT_MS = 15_000;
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
  tank3VolumeL: null;
  dw3FlowM3h: number | null;
  dw3FlowLpm: number | null;
  dw3Running: boolean;
  rwu3FlowM3h: number | null;
  rwu3FlowLpm: number | null;
  dw3TotalFlowRaw: number | null;
  rwu3TotalFlowRaw: number | null;
  /** Exact 1-second accumulated Factory 2 volume today (m³) from Σ(Q_i * Δt_i / 3600) */
  todayFactory2M3?: number | null;
  /** Exact 1-second accumulated WFIU3 / Factory 1 volume today (m³) from Σ(Q_i * Δt_i / 3600) */
  todayFactory1M3?: number | null;
  /** Exact 1-second accumulated total DW-3 volume today (Factory 2 + WFIU3, m³) */
  todayTotalM3?: number | null;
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

export interface RawWaterEnpiDailyPoint {
  date: string; // YYYY-MM-DD
  label: string; // DD/MM
  waterM3: number | null;
  energyKwh: number | null;
  sec: number | null; // kWh/m³
  hasData: boolean;
}

export interface RawWaterEnpiMonthlyPoint {
  month: string; // YYYY-MM
  monthIndex: number; // 0..11
  waterM3: number | null;
  energyKwh: number | null;
  sec: number | null; // kWh/m³
  hasData: boolean;
}

export interface RawWaterOverviewPayload {
  live: RawWaterLivePayload;
  pm293: WaterPm293Summary;
  enpi: {
    todaySec: number | null;
    thisMonthSec: number | null;
    daily30d: RawWaterEnpiDailyPoint[];
    monthly12m: RawWaterEnpiMonthlyPoint[];
  };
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
    factory1FlowM3h?: (number | null)[];
    factory2FlowM3h?: (number | null)[];
    factory1VolumeM3?: (number | null)[];
    factory2VolumeM3?: (number | null)[];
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

interface InMemoryMinuteAccumulator {
  bucket: string; // "YYYY-MM-DD HH:MM:00"
  dateIso: string; // "YYYY-MM-DD"
  hour: number;
  minute: number;
  levelSum: number;
  levelCnt: number;
  dw3FlowSum: number;
  dw3FlowCnt: number;
  rwu3FlowSum: number;
  rwu3FlowCnt: number;
  dw3TotalRaw: number | null;
  rwu3TotalRaw: number | null;
  dw3PartialM3: number;
  rwu3PartialM3: number;
  lastSampleMs: number;
  lastFlushedMs: number;
}

let cachedWorkingUrl = RAW_WATER_CANDIDATE_URLS[0];
let pollerStarted = false;
let pollerTimeout: NodeJS.Timeout | null = null;
let rollupInterval: NodeJS.Timeout | null = null;
let isPolling = false;
let lastPollSuccessMs = 0;
let lastKnownWibHour = -1;
let currentMinuteAcc: InMemoryMinuteAccumulator | null = null;

// Continuous per-second integration state across minute boundaries (zero lost edge seconds, zero offline drift)
let lastFlowSampleWallMs = 0;
let lastDw3FlowM3h = 0;
let lastRwu3FlowM3h = 0;
let todayCompletedF2M3 = 0;
let todayCompletedRwu3M3 = 0;
let todayBaseDateIso = "";
let todayBaseInitDone = false;
let todayBaseInitPromise: Promise<void> | null = null;

// [TEMP-FLOW-AUDIT-1S] Read-only 1-second audit ring buffer & daily CSV log (for manual 5-cycle verification; safe to remove anytime)
interface RawWaterAudit1sRow {
  wibTimestamp: string;
  tsMs: number;
  dateIso: string;
  dtSec: number;
  isFlowing: number;
  dw3CycleNo: number;
  rwu3CycleNo: number;
  dw3FlowM3h: number;
  dw3DeltaM3: number;
  dw3TodayM3: number | null;
  rwu3FlowM3h: number;
  rwu3DeltaM3: number;
  rwu3TodayM3: number | null;
  totalTodayM3: number | null;
  levelTankRwPct: number | null;
  dw3TotalFlowRaw: number | null;
  rwu3TotalFlowRaw: number | null;
}

const TEMP_AUDIT_MAX_ROWS = 21_600; // 6 hours of 1s ticks in memory (~2 MB RAM)
const TEMP_AUDIT_DIR = path.resolve(__dirname, "../../data/raw-water-audit");
const TEMP_AUDIT_CSV_HEADER =
  "wib_timestamp,dt_sec,is_flowing,dw3_cycle_no,rwu3_cycle_no,dw3_flow_m3h,dw3_delta_m3,dw3_today_m3,rwu3_flow_m3h,rwu3_delta_m3,rwu3_today_m3,total_today_m3,level_tank_rw_pct,dw3_total_flow_raw,rwu3_total_flow_raw\n";
const tempAuditRing: RawWaterAudit1sRow[] = [];
let tempAuditLastCleanupDate = "";
const tempDw3Cycle = { active: false, cycleNo: 0, completed: 0, onSec: 0, offSec: 0 };
const tempRwu3Cycle = { active: false, cycleNo: 0, completed: 0, onSec: 0, offSec: 0 };

function formatWibTimestampWithMs(date: Date): string {
  const wib = new Date(date.getTime() + 7 * 60 * 60 * 1000);
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  return (
    `${wib.getUTCFullYear()}-${pad(wib.getUTCMonth() + 1)}-${pad(wib.getUTCDate())} ` +
    `${pad(wib.getUTCHours())}:${pad(wib.getUTCMinutes())}:${pad(wib.getUTCSeconds())}.${pad(wib.getUTCMilliseconds(), 3)}`
  );
}

function advanceTempAuditCycle(
  st: { active: boolean; cycleNo: number; completed: number; onSec: number; offSec: number },
  flow: number,
  dtSec: number
): number {
  const step = dtSec > 0 ? dtSec : 1;
  if (flow > 0.1) {
    if (!st.active) {
      st.active = true;
      st.cycleNo += 1;
      st.onSec = 0;
      st.offSec = 0;
    } else {
      st.offSec = 0;
    }
    st.onSec += step;
  } else if (st.active) {
    st.offSec += step;
    if (st.offSec >= 15) {
      if (st.onSec >= 5) st.completed += 1;
      st.active = false;
      st.offSec = 0;
    }
  }
  return st.active ? st.cycleNo : 0;
}

function serializeTempAuditRow(r: RawWaterAudit1sRow): string {
  return [
    r.wibTimestamp,
    r.dtSec.toFixed(4),
    r.isFlowing,
    r.dw3CycleNo,
    r.rwu3CycleNo,
    r.dw3FlowM3h.toFixed(4),
    r.dw3DeltaM3.toFixed(6),
    r.dw3TodayM3 !== null ? r.dw3TodayM3.toFixed(6) : "",
    r.rwu3FlowM3h.toFixed(4),
    r.rwu3DeltaM3.toFixed(6),
    r.rwu3TodayM3 !== null ? r.rwu3TodayM3.toFixed(6) : "",
    r.totalTodayM3 !== null ? r.totalTodayM3.toFixed(6) : "",
    r.levelTankRwPct !== null ? r.levelTankRwPct.toFixed(2) : "",
    r.dw3TotalFlowRaw !== null ? r.dw3TotalFlowRaw : "",
    r.rwu3TotalFlowRaw !== null ? r.rwu3TotalFlowRaw : ""
  ].join(",") + "\n";
}

function recordTempAudit1sSample(sample: RawWaterAudit1sRow): void {
  // Strictly read-only observer: never alters poller state, calculations, or PostgreSQL
  try {
    tempAuditRing.push(sample);
    if (tempAuditRing.length > TEMP_AUDIT_MAX_ROWS) {
      tempAuditRing.splice(0, tempAuditRing.length - TEMP_AUDIT_MAX_ROWS);
    }

    fs.mkdirSync(TEMP_AUDIT_DIR, { recursive: true });
    const filePath = path.join(TEMP_AUDIT_DIR, `server_raw_water_1s_${sample.dateIso}.csv`);
    if (!fs.existsSync(filePath)) {
      fs.writeFileSync(filePath, TEMP_AUDIT_CSV_HEADER, "utf8");
    }
    fs.appendFile(filePath, serializeTempAuditRow(sample), "utf8", () => {});

    // Auto-prune temporary audit CSV files older than 3 days (once per WIB day)
    if (tempAuditLastCleanupDate !== sample.dateIso) {
      tempAuditLastCleanupDate = sample.dateIso;
      const cutoffMs = Date.now() - 3 * 86400 * 1000;
      fs.readdir(TEMP_AUDIT_DIR, (err, files) => {
        if (err || !files) return;
        for (const f of files) {
          if (!f.startsWith("server_raw_water_1s_") || !f.endsWith(".csv")) continue;
          const full = path.join(TEMP_AUDIT_DIR, f);
          fs.stat(full, (sErr, st) => {
            if (!sErr && st && st.mtimeMs < cutoffMs) {
              fs.unlink(full, () => {});
            }
          });
        }
      });
    }
  } catch {
    // Non-fatal: audit log must never disrupt polling
  }
}

export function getRawWaterAudit1sStatus() {
  const first = tempAuditRing[0] ?? null;
  const last = tempAuditRing[tempAuditRing.length - 1] ?? null;
  let flowingSamples = 0;
  for (const r of tempAuditRing) {
    if (r.isFlowing) flowingSamples += 1;
  }
  return {
    inMemorySamples: tempAuditRing.length,
    flowingSamples,
    dw3CyclesStarted: tempDw3Cycle.cycleNo,
    dw3CyclesCompleted: tempDw3Cycle.completed,
    rwu3CyclesStarted: tempRwu3Cycle.cycleNo,
    rwu3CyclesCompleted: tempRwu3Cycle.completed,
    startedAtWib: first?.wibTimestamp ?? null,
    latestAtWib: last?.wibTimestamp ?? null
  };
}

export function getRawWaterAudit1sCsv(options?: {
  dateIso?: string;
  onlyFlowing?: boolean;
  lastMinutes?: number;
}): { filename: string; csv: string; rowCount: number } {
  const targetDate =
    options?.dateIso && /^\d{4}-\d{2}-\d{2}$/.test(options.dateIso)
      ? options.dateIso
      : getWibDateParts(getSyncedNow()).todayIso;
  const onlyFlowing = Boolean(options?.onlyFlowing);
  const lastMinutes =
    options?.lastMinutes && Number.isFinite(options.lastMinutes) && options.lastMinutes > 0
      ? Math.min(1440, Math.floor(options.lastMinutes))
      : null;

  const filePath = path.join(TEMP_AUDIT_DIR, `server_raw_water_1s_${targetDate}.csv`);
  const cutoffTsWib =
    lastMinutes !== null
      ? formatWibTimestampWithMs(new Date(getSyncedNow().getTime() - lastMinutes * 60 * 1000))
      : null;

  let lines: string[] = [];
  if (fs.existsSync(filePath)) {
    try {
      const raw = fs.readFileSync(filePath, "utf8");
      const split = raw.split(/\r?\n/);
      for (let i = 1; i < split.length; i++) {
        const ln = split[i];
        if (!ln) continue;
        const cols = ln.split(",");
        if (onlyFlowing && cols[2] !== "1") continue;
        if (cutoffTsWib && cols[0] < cutoffTsWib) continue;
        lines.push(ln);
      }
    } catch {
      lines = [];
    }
  } else {
    for (const r of tempAuditRing) {
      if (r.dateIso !== targetDate) continue;
      if (onlyFlowing && !r.isFlowing) continue;
      if (cutoffTsWib && r.wibTimestamp < cutoffTsWib) continue;
      lines.push(serializeTempAuditRow(r).trimEnd());
    }
  }

  const suffix = onlyFlowing ? "_flowing" : "";
  return {
    filename: `server_raw_water_1s_${targetDate}${suffix}.csv`,
    csv: TEMP_AUDIT_CSV_HEADER + (lines.length ? lines.join("\n") + "\n" : ""),
    rowCount: lines.length
  };
}
// [/TEMP-FLOW-AUDIT-1S]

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
  rwu3TotalFlowRaw: null,
  todayFactory2M3: null,
  todayFactory1M3: null,
  todayTotalM3: null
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

function formatWibMinuteBucket(date: Date): { bucket: string; dateIso: string; hour: number; minute: number } {
  const wib = getWibDateObj(date);
  const y = wib.getUTCFullYear();
  const m = String(wib.getUTCMonth() + 1).padStart(2, "0");
  const d = String(wib.getUTCDate()).padStart(2, "0");
  const hh = String(wib.getUTCHours()).padStart(2, "0");
  const mi = String(wib.getUTCMinutes()).padStart(2, "0");
  return {
    bucket: `${y}-${m}-${d} ${hh}:${mi}:00`,
    dateIso: `${y}-${m}-${d}`,
    hour: wib.getUTCHours(),
    minute: wib.getUTCMinutes()
  };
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

  const d29Wib = new Date(wib.getTime() - 29 * 86400 * 1000);
  const last30StartIso = `${d29Wib.getUTCFullYear()}-${pad(d29Wib.getUTCMonth() + 1)}-${pad(d29Wib.getUTCDate())}`;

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
    last30StartIso,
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
    const timeout = setTimeout(() => controller.abort(), 1200);
    try {
      const req = buildWebdevRequest(url, {
        extraHeaders: { Accept: "application/json" }
      });
      const res = await fetch(req.url, {
        signal: controller.signal,
        headers: req.headers
      });
      clearTimeout(timeout);
      if (!res.ok) continue;
      const json = await res.json();
      if (isWebdevUnauthorizedResponse(res.status, json)) {
        logger.warn(`Raw water API unauthorized for ${url}`);
        continue;
      }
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

async function refreshTodayCompletedVolumeFromDb(
  dateIso: string,
  currentBucket: string,
  seedCurrentMinuteIfMissing = false
): Promise<{ curMinF2M3: number; curMinRwu3M3: number }> {
  let curMinF2M3 = 0;
  let curMinRwu3M3 = 0;
  try {
    const pool = getPostgresPool();
    const [sumRes, curRes] = await Promise.all([
      pool.query(
        `SELECT
           COALESCE(SUM(COALESCE(dw3_flow_m3h, 0) / 60.0), 0)::float AS f2_m3,
           COALESCE(SUM(COALESCE(rwu3_flow_m3h, 0) / 60.0), 0)::float AS rwu3_m3
         FROM raw_water_telemetry_minute
         WHERE t_stamp >= $1::timestamp
           AND t_stamp < $2::timestamp`,
        [`${dateIso} 00:00:00`, currentBucket]
      ),
      seedCurrentMinuteIfMissing
        ? pool.query(
            `SELECT dw3_flow_m3h::float AS dw3_flow_m3h, rwu3_flow_m3h::float AS rwu3_flow_m3h
             FROM raw_water_telemetry_minute
             WHERE t_stamp = $1::timestamp
             LIMIT 1`,
            [currentBucket]
          )
        : Promise.resolve({ rows: [] as any[] })
    ]);

    // Guard against stale async DB reads overwriting a newer minute that already rolled over
    if (currentMinuteAcc && currentMinuteAcc.bucket !== currentBucket) {
      return { curMinF2M3: 0, curMinRwu3M3: 0 };
    }

    todayCompletedF2M3 = Math.max(0, Number(sumRes.rows[0]?.f2_m3 ?? 0));
    todayCompletedRwu3M3 = Math.max(0, Number(sumRes.rows[0]?.rwu3_m3 ?? 0));
    todayBaseDateIso = dateIso;
    todayBaseInitDone = true;

    if (seedCurrentMinuteIfMissing && curRes.rows[0]) {
      curMinF2M3 = Math.max(0, Number(curRes.rows[0].dw3_flow_m3h ?? 0) / 60.0);
      curMinRwu3M3 = Math.max(0, Number(curRes.rows[0].rwu3_flow_m3h ?? 0) / 60.0);
    }
  } catch {
    // Non-fatal: keep last known in-memory base
  }
  return { curMinF2M3, curMinRwu3M3 };
}

async function persistMinuteAccumulator(acc: InMemoryMinuteAccumulator): Promise<boolean> {
  const hasDw3 = acc.dw3FlowCnt > 0 || acc.dw3PartialM3 > 0;
  const hasRwu3 = acc.rwu3FlowCnt > 0 || acc.rwu3PartialM3 > 0;
  if (acc.levelCnt === 0 && !hasDw3 && !hasRwu3) return false;

  const avgLevel = acc.levelCnt > 0 ? Number((acc.levelSum / acc.levelCnt).toFixed(2)) : null;
  // Store exact per-second integrated volume expressed on a 60-minute m³/h basis:
  //   dw3_flow_m3h = (Σ Q_i * Δt_i / 3600) * 60 = Σ Q_i * Δt_i / 60
  // This guarantees:
  //   1) For full 60s minutes, dw3_flow_m3h === exact time-weighted average flow rate in m³/h
  //   2) For ANY minute (full OR partial after restart/outage), SQL (dw3_flow_m3h / 60.0) === EXACT Σ(Q_i * Δt_i / 3600) m³
  //      with ZERO doubling/inflation and ZERO drift!
  const effectiveDw3Flow = hasDw3 ? Number(Math.max(0, acc.dw3PartialM3 * 60).toFixed(3)) : null;
  const effectiveRwu3Flow = hasRwu3 ? Number(Math.max(0, acc.rwu3PartialM3 * 60).toFixed(3)) : null;

  try {
    const pool = getPostgresPool();
    await pool.query(
      `INSERT INTO raw_water_telemetry_minute (
         t_stamp,
         level_tank_rw_pct,
         dw3_flow_m3h,
         rwu3_flow_m3h,
         dw3_total_flow_raw,
         rwu3_total_flow_raw
       )
       VALUES ($1::timestamp, $2, $3, $4, $5, $6)
       ON CONFLICT (t_stamp)
       DO UPDATE SET
         level_tank_rw_pct = COALESCE(EXCLUDED.level_tank_rw_pct, raw_water_telemetry_minute.level_tank_rw_pct),
         dw3_flow_m3h = COALESCE(EXCLUDED.dw3_flow_m3h, raw_water_telemetry_minute.dw3_flow_m3h),
         rwu3_flow_m3h = COALESCE(EXCLUDED.rwu3_flow_m3h, raw_water_telemetry_minute.rwu3_flow_m3h),
         dw3_total_flow_raw = COALESCE(EXCLUDED.dw3_total_flow_raw, raw_water_telemetry_minute.dw3_total_flow_raw),
         rwu3_total_flow_raw = COALESCE(EXCLUDED.rwu3_total_flow_raw, raw_water_telemetry_minute.rwu3_total_flow_raw)`,
      [
        acc.bucket,
        avgLevel,
        effectiveDw3Flow,
        effectiveRwu3Flow,
        acc.dw3TotalRaw,
        acc.rwu3TotalRaw
      ]
    );
    return true;
  } catch (dbErr: any) {
    logger.warn({ err: dbErr?.message }, "raw_water minute upsert skipped");
    return false;
  }
}

async function pollRawWaterOnce(): Promise<void> {
  if (isPolling) return;
  isPolling = true;

  try {
    const fetched = await fetchRawWaterEndpoint();
    const now = getSyncedNow();
    const nowMs = now.getTime();
    const wallMs = Date.now();
    const minInfo = formatWibMinuteBucket(now);

    // Trigger clean hourly rollup 10s after hour rollover so :59:00 minute row is already committed
    if (lastKnownWibHour !== -1 && lastKnownWibHour !== minInfo.hour) {
      lastKnownWibHour = minInfo.hour;
      setTimeout(() => {
        void rollupRawWaterHourly();
      }, 10_000);
    } else if (lastKnownWibHour === -1) {
      lastKnownWibHour = minInfo.hour;
    }

    if (!fetched) {
      // Anti-jitter: tolerate transient <3.5s single-packet drop before flipping offline
      if (wallMs - lastPollSuccessMs > 3500) {
        // Reset continuous sample clock so offline outages NEVER fabricate phantom volume on reconnect
        lastFlowSampleWallMs = 0;
        latestLivePayload = {
          ...latestLivePayload,
          online: false,
          dw3Running: false,
          ts: nowMs,
          wibTimestamp: formatWibNaiveTimestamp(now)
        };
      } else {
        latestLivePayload = {
          ...latestLivePayload,
          ts: nowMs,
          wibTimestamp: formatWibNaiveTimestamp(now)
        };
      }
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

    lastPollSuccessMs = wallMs;

    // Seed completed today base + any pre-restart volume for the current minute on first boot
    let seededCurrentMin = { curMinF2M3: 0, curMinRwu3M3: 0 };
    if (!todayBaseInitDone) {
      if (!todayBaseInitPromise) {
        const shouldSeedCurrentMin = !currentMinuteAcc;
        todayBaseInitPromise = refreshTodayCompletedVolumeFromDb(
          minInfo.dateIso,
          minInfo.bucket,
          shouldSeedCurrentMin
        )
          .then((res) => {
            seededCurrentMin = res;
          })
          .finally(() => {
            todayBaseInitPromise = null;
          });
      }
      await todayBaseInitPromise;
    }

    // Continuous elapsed seconds since last valid flow sample.
    // On the initial anchor sample (lastFlowSampleWallMs === 0) or after an outage gap (> 5s),
    // dtSec = 0 so we establish the anchor timestamp without inventing phantom pre-start volume.
    const rawDtSec = lastFlowSampleWallMs > 0 ? (wallMs - lastFlowSampleWallMs) / 1000 : 0;
    const dtSec = rawDtSec > 0 && rawDtSec <= 5.0 ? rawDtSec : 0;
    const prevDw3 = lastFlowSampleWallMs > 0 && rawDtSec <= 5.0 ? lastDw3FlowM3h : (dw3FlowM3h ?? 0);
    const prevRwu3 = lastFlowSampleWallMs > 0 && rawDtSec <= 5.0 ? lastRwu3FlowM3h : (rwu3FlowM3h ?? 0);

    // Update in-memory 1-minute accumulator using exact trapezoidal integration:
    //   ΔV = ((Q_prev + Q_curr) / 2) × Δt / 3600  (m³)
    // Across a minute rollover (:00.000), linearly interpolate Q_boundary so:
    //   prevPart + newPart === exact trapezoidal integral over the full Δt with zero lost seconds.
    let finishedMinuteToFlush: InMemoryMinuteAccumulator | null = null;
    if (!currentMinuteAcc) {
      currentMinuteAcc = {
        bucket: minInfo.bucket,
        dateIso: minInfo.dateIso,
        hour: minInfo.hour,
        minute: minInfo.minute,
        levelSum: 0,
        levelCnt: 0,
        dw3FlowSum: 0,
        dw3FlowCnt: 0,
        rwu3FlowSum: 0,
        rwu3FlowCnt: 0,
        dw3TotalRaw: dw3TotalFlowRaw,
        rwu3TotalRaw: rwu3TotalFlowRaw,
        dw3PartialM3: seededCurrentMin.curMinF2M3,
        rwu3PartialM3: seededCurrentMin.curMinRwu3M3,
        lastSampleMs: wallMs,
        lastFlushedMs: 0
      };
      if (levelPct !== null) {
        currentMinuteAcc.levelSum += levelPct;
        currentMinuteAcc.levelCnt += 1;
      }
      if (dw3FlowM3h !== null) {
        currentMinuteAcc.dw3FlowSum += dw3FlowM3h;
        currentMinuteAcc.dw3FlowCnt += 1;
        if (dtSec > 0) currentMinuteAcc.dw3PartialM3 += (((prevDw3 + dw3FlowM3h) / 2) * dtSec) / 3600;
      }
      if (rwu3FlowM3h !== null) {
        currentMinuteAcc.rwu3FlowSum += rwu3FlowM3h;
        currentMinuteAcc.rwu3FlowCnt += 1;
        if (dtSec > 0) currentMinuteAcc.rwu3PartialM3 += (((prevRwu3 + rwu3FlowM3h) / 2) * dtSec) / 3600;
      }
    } else if (currentMinuteAcc.bucket !== minInfo.bucket) {
      // Split elapsed dtSec cleanly across the exact :00 minute boundary (exact conservation of volume)
      const secIntoNewMinute = dtSec > 0 ? Math.min(dtSec, Math.max(0, (nowMs % 60_000) / 1000)) : 0;
      const secInPrevMinute = dtSec > 0 ? Math.max(0, dtSec - secIntoNewMinute) : 0;
      const fracPrev = dtSec > 0 ? secInPrevMinute / dtSec : 0;

      let newMinDw3M3 = 0;
      let newMinRwu3M3 = 0;
      if (dtSec > 0) {
        const currDw3 = dw3FlowM3h ?? 0;
        const currRwu3 = rwu3FlowM3h ?? 0;
        const boundaryDw3 = prevDw3 + (currDw3 - prevDw3) * fracPrev;
        const boundaryRwu3 = prevRwu3 + (currRwu3 - prevRwu3) * fracPrev;
        if (secInPrevMinute > 0) {
          currentMinuteAcc.dw3PartialM3 += (((prevDw3 + boundaryDw3) / 2) * secInPrevMinute) / 3600;
          currentMinuteAcc.rwu3PartialM3 += (((prevRwu3 + boundaryRwu3) / 2) * secInPrevMinute) / 3600;
        }
        if (secIntoNewMinute > 0) {
          newMinDw3M3 = (((boundaryDw3 + currDw3) / 2) * secIntoNewMinute) / 3600;
          newMinRwu3M3 = (((boundaryRwu3 + currRwu3) / 2) * secIntoNewMinute) / 3600;
        }
      }

      finishedMinuteToFlush = currentMinuteAcc;

      // Fold completed minute seamlessly into in-memory today totals (or reset on WIB midnight rollover)
      if (todayBaseDateIso === minInfo.dateIso && finishedMinuteToFlush.dateIso === minInfo.dateIso) {
        todayCompletedF2M3 += Math.max(0, finishedMinuteToFlush.dw3PartialM3);
        todayCompletedRwu3M3 += Math.max(0, finishedMinuteToFlush.rwu3PartialM3);
      } else if (todayBaseDateIso !== minInfo.dateIso) {
        todayCompletedF2M3 = 0;
        todayCompletedRwu3M3 = 0;
        todayBaseDateIso = minInfo.dateIso;
      }

      currentMinuteAcc = {
        bucket: minInfo.bucket,
        dateIso: minInfo.dateIso,
        hour: minInfo.hour,
        minute: minInfo.minute,
        levelSum: levelPct !== null ? levelPct : 0,
        levelCnt: levelPct !== null ? 1 : 0,
        dw3FlowSum: dw3FlowM3h !== null ? dw3FlowM3h : 0,
        dw3FlowCnt: dw3FlowM3h !== null ? 1 : 0,
        rwu3FlowSum: rwu3FlowM3h !== null ? rwu3FlowM3h : 0,
        rwu3FlowCnt: rwu3FlowM3h !== null ? 1 : 0,
        dw3TotalRaw: dw3TotalFlowRaw,
        rwu3TotalRaw: rwu3TotalFlowRaw,
        dw3PartialM3: newMinDw3M3,
        rwu3PartialM3: newMinRwu3M3,
        lastSampleMs: wallMs,
        lastFlushedMs: 0
      };
    } else {
      // Same minute: exact per-second trapezoidal accumulation ΔV = ((Q_prev + Q_curr)/2) × Δt / 3600
      currentMinuteAcc.lastSampleMs = wallMs;
      if (levelPct !== null) {
        currentMinuteAcc.levelSum += levelPct;
        currentMinuteAcc.levelCnt += 1;
      }
      if (dw3FlowM3h !== null) {
        currentMinuteAcc.dw3FlowSum += dw3FlowM3h;
        currentMinuteAcc.dw3FlowCnt += 1;
        if (dtSec > 0) currentMinuteAcc.dw3PartialM3 += (((prevDw3 + dw3FlowM3h) / 2) * dtSec) / 3600;
      }
      if (rwu3FlowM3h !== null) {
        currentMinuteAcc.rwu3FlowSum += rwu3FlowM3h;
        currentMinuteAcc.rwu3FlowCnt += 1;
        if (dtSec > 0) currentMinuteAcc.rwu3PartialM3 += (((prevRwu3 + rwu3FlowM3h) / 2) * dtSec) / 3600;
      }
      if (dw3TotalFlowRaw !== null) currentMinuteAcc.dw3TotalRaw = dw3TotalFlowRaw;
      if (rwu3TotalFlowRaw !== null) currentMinuteAcc.rwu3TotalRaw = rwu3TotalFlowRaw;
    }

    lastFlowSampleWallMs = wallMs;
    lastDw3FlowM3h = dw3FlowM3h ?? 0;
    lastRwu3FlowM3h = rwu3FlowM3h ?? 0;

    // Live 1-second accumulated volumes today (exact sum of completed minutes + live per-second partial minute)
    const liveF2Today = todayBaseInitDone
      ? Number(Math.max(0, todayCompletedF2M3 + currentMinuteAcc.dw3PartialM3).toFixed(2))
      : null;
    const liveF1Today = todayBaseInitDone
      ? Number(Math.max(0, todayCompletedRwu3M3 + currentMinuteAcc.rwu3PartialM3).toFixed(2))
      : null;
    const liveTotalToday =
      liveF2Today !== null && liveF1Today !== null
        ? Number((liveF2Today + liveF1Today).toFixed(2))
        : null;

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
      rwu3TotalFlowRaw,
      todayFactory2M3: liveF2Today,
      todayFactory1M3: liveF1Today,
      todayTotalM3: liveTotalToday
    };

    // Emit crisp 1-second live telemetry + live per-second accumulated volume to all subscribed clients
    getSocketServer()?.emit("water:raw_live", latestLivePayload);

    // [TEMP-FLOW-AUDIT-1S] Record exact read-only 1s snapshot for manual 5-cycle verification
    {
      const currDw3Num = dw3FlowM3h ?? 0;
      const currRwu3Num = rwu3FlowM3h ?? 0;
      const tickDw3Delta = dtSec > 0 ? (((prevDw3 + currDw3Num) / 2) * dtSec) / 3600 : 0;
      const tickRwu3Delta = dtSec > 0 ? (((prevRwu3 + currRwu3Num) / 2) * dtSec) / 3600 : 0;
      const exactF2Today = todayBaseInitDone
        ? Math.max(0, todayCompletedF2M3 + currentMinuteAcc.dw3PartialM3)
        : null;
      const exactF1Today = todayBaseInitDone
        ? Math.max(0, todayCompletedRwu3M3 + currentMinuteAcc.rwu3PartialM3)
        : null;
      recordTempAudit1sSample({
        wibTimestamp: formatWibTimestampWithMs(now),
        tsMs: nowMs,
        dateIso: minInfo.dateIso,
        dtSec,
        isFlowing: currDw3Num > 0.1 || currRwu3Num > 0.1 ? 1 : 0,
        dw3CycleNo: advanceTempAuditCycle(tempDw3Cycle, currDw3Num, dtSec),
        rwu3CycleNo: advanceTempAuditCycle(tempRwu3Cycle, currRwu3Num, dtSec),
        dw3FlowM3h: currDw3Num,
        dw3DeltaM3: tickDw3Delta,
        dw3TodayM3: exactF2Today,
        rwu3FlowM3h: currRwu3Num,
        rwu3DeltaM3: tickRwu3Delta,
        rwu3TodayM3: exactF1Today,
        totalTodayM3: exactF2Today !== null && exactF1Today !== null ? exactF2Today + exactF1Today : null,
        levelTankRwPct: levelPct,
        dw3TotalFlowRaw,
        rwu3TotalFlowRaw
      });
    }
    // [/TEMP-FLOW-AUDIT-1S]

    // Non-blocking DB persistence: finalize finished minute immediately & reconcile today base from DB
    if (finishedMinuteToFlush) {
      const targetDate = minInfo.dateIso;
      const targetBucket = minInfo.bucket;
      void persistMinuteAccumulator(finishedMinuteToFlush).then((ok) => {
        if (ok && currentMinuteAcc?.bucket === targetBucket) {
          void refreshTodayCompletedVolumeFromDb(targetDate, targetBucket, false);
        }
      });
    }
    if (currentMinuteAcc.lastFlushedMs === 0 || wallMs - currentMinuteAcc.lastFlushedMs >= MINUTE_LIVE_CHECKPOINT_MS) {
      currentMinuteAcc.lastFlushedMs = wallMs;
      void persistMinuteAccumulator({ ...currentMinuteAcc });
    }
  } finally {
    isPolling = false;
  }
}

export async function rollupRawWaterHourly(): Promise<void> {
  try {
    const pool = getPostgresPool();
    const syncedNow = getSyncedNow();
    const curHourInfo = formatWibMinuteBucket(syncedNow);
    const currentHourStart = `${curHourInfo.dateIso} ${String(curHourInfo.hour).padStart(2, "0")}:00:00`;

    // For completed hours (< currentHourStart), store SUM(flow_m3h) / 60.0 (= exact 60-min average & exact recorded m³ volume)
    // so full 60-min hours equal AVG(flow_m3h) AND partial hours remain 100.000% consistent with minute queries forever.
    // For the live ongoing hour (= currentHourStart), store live AVG(flow_m3h) until the hour completes.
    await pool.query(
      `
      INSERT INTO raw_water_telemetry (
        t_stamp,
        level_tank_rw_pct,
        dw3_flow_avg_m3h,
        rwu3_flow_avg_m3h,
        dw3_total_flow_raw,
        rwu3_total_flow_raw
      )
      SELECT
        date_trunc('hour', t_stamp) AS hr,
        ROUND(AVG(level_tank_rw_pct)::numeric, 2),
        CASE
          WHEN date_trunc('hour', t_stamp) < $1::timestamp
            THEN ROUND((SUM(COALESCE(dw3_flow_m3h, 0)) / 60.0)::numeric, 3)
          ELSE ROUND(AVG(dw3_flow_m3h)::numeric, 3)
        END,
        CASE
          WHEN date_trunc('hour', t_stamp) < $1::timestamp
            THEN ROUND((SUM(COALESCE(rwu3_flow_m3h, 0)) / 60.0)::numeric, 3)
          ELSE ROUND(AVG(rwu3_flow_m3h)::numeric, 3)
        END,
        (ARRAY_AGG(dw3_total_flow_raw ORDER BY t_stamp DESC) FILTER (WHERE dw3_total_flow_raw IS NOT NULL))[1],
        (ARRAY_AGG(rwu3_total_flow_raw ORDER BY t_stamp DESC) FILTER (WHERE rwu3_total_flow_raw IS NOT NULL))[1]
      FROM raw_water_telemetry_minute
      GROUP BY date_trunc('hour', t_stamp)
      ON CONFLICT (t_stamp)
      DO UPDATE SET
        level_tank_rw_pct = EXCLUDED.level_tank_rw_pct,
        dw3_flow_avg_m3h = EXCLUDED.dw3_flow_avg_m3h,
        rwu3_flow_avg_m3h = EXCLUDED.rwu3_flow_avg_m3h,
        dw3_total_flow_raw = EXCLUDED.dw3_total_flow_raw,
        rwu3_total_flow_raw = EXCLUDED.rwu3_total_flow_raw
      WHERE raw_water_telemetry.level_tank_rw_pct IS DISTINCT FROM EXCLUDED.level_tank_rw_pct
         OR raw_water_telemetry.dw3_flow_avg_m3h IS DISTINCT FROM EXCLUDED.dw3_flow_avg_m3h
         OR raw_water_telemetry.rwu3_flow_avg_m3h IS DISTINCT FROM EXCLUDED.rwu3_flow_avg_m3h
         OR raw_water_telemetry.dw3_total_flow_raw IS DISTINCT FROM EXCLUDED.dw3_total_flow_raw
         OR raw_water_telemetry.rwu3_total_flow_raw IS DISTINCT FROM EXCLUDED.rwu3_total_flow_raw;
      `,
      [currentHourStart]
    );

    // Retain 45 days of minute-level granularity (hourly rollup retains forever with identical volume)
    await pool.query(`
      DELETE FROM raw_water_telemetry_minute
      WHERE t_stamp < (NOW() AT TIME ZONE 'Asia/Jakarta') - INTERVAL '45 days';
    `);
  } catch (err: any) {
    logger.warn({ err: err?.message }, "raw_water hourly rollup note");
  }
}

export function startRawWaterPoller(): void {
  if (pollerStarted) return;
  pollerStarted = true;
  logger.info({ url: cachedWorkingUrl, intervalMs: POLL_INTERVAL_MS }, "Starting Ignition raw_water 1s poller");

  const runTick = async () => {
    const tickStart = Date.now();
    try {
      await pollRawWaterOnce();
    } catch (err: any) {
      logger.warn({ err: err?.message }, "raw_water 1s poll tick error");
    } finally {
      if (pollerStarted) {
        const elapsed = Date.now() - tickStart;
        const nextDelay = Math.max(100, POLL_INTERVAL_MS - elapsed);
        pollerTimeout = setTimeout(runTick, nextDelay);
      }
    }
  };

  pollerTimeout = setTimeout(runTick, 150);

  void rollupRawWaterHourly();
  rollupInterval = setInterval(() => {
    void rollupRawWaterHourly();
  }, ROLLUP_INTERVAL_MS);
}

export function stopRawWaterPoller(): void {
  pollerStarted = false;
  if (pollerTimeout) {
    clearTimeout(pollerTimeout);
    pollerTimeout = null;
  }
  if (rollupInterval) {
    clearInterval(rollupInterval);
    rollupInterval = null;
  }
}

export function getLatestRawWaterLive(): RawWaterLivePayload {
  return latestLivePayload;
}

/**
 * Physical mapping confirmed by plant sensors (LevelTank_RW & PM293):
 *   - factory2M3 = DW3_FlowRate_RW_F2 (Factory 2 flowmeter)
 *   - factory1M3 = RWU3_Flow_Rate     (Factory 1 flowmeter)
 *   - dw3M3      = Total Deep Well 3 consumption/production (Factory 1 + Factory 2)
 */
function buildPeriod(dw3F2: number, rwu3F1: number, rowCount: number): RawWaterPeriodTotals {
  const factory2M3 = Number(Math.max(0, dw3F2).toFixed(2));
  const factory1M3 = Number(Math.max(0, rwu3F1).toFixed(2));
  const dw3M3 = Number((factory1M3 + factory2M3).toFixed(2));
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
  const syncedNow = getSyncedNow();
  const minInfo = formatWibMinuteBucket(syncedNow);
  const {
    todayIso,
    yesterdayIso,
    last30StartIso,
    thisMonthStart,
    lastMonthStart,
    lastMonthEnd,
    yearStart
  } = getWibDateParts(syncedNow);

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

  // Exact in-memory partial volume for the current in-progress minute (prevents 1-minute overshoot while ticking live)
  const liveAccMatchesCurrent =
    currentMinuteAcc &&
    currentMinuteAcc.bucket === minInfo.bucket &&
    (currentMinuteAcc.dw3FlowCnt > 0 ||
      currentMinuteAcc.rwu3FlowCnt > 0 ||
      currentMinuteAcc.dw3PartialM3 > 0 ||
      currentMinuteAcc.rwu3PartialM3 > 0);
  const livePartialDw3 = liveAccMatchesCurrent ? Math.max(0, currentMinuteAcc!.dw3PartialM3) : 0;
  const livePartialRwu3 = liveAccMatchesCurrent ? Math.max(0, currentMinuteAcc!.rwu3PartialM3) : 0;
  const livePartialHasRow = Boolean(liveAccMatchesCurrent);

  // Exclude in-progress minute from SQL SUM(flow/60) and add exact in-memory partial volume instead.
  // Completed minutes: volume_m3 = flow_m3h / 60.0 (mathematically exact integral of 1s-averaged flow over 1 min).
  // Historical hours (>45d, only in raw_water_telemetry): volume_m3 = flow_avg_m3h * 1.0.
  const [
    todayRes,
    yestRes,
    hourly24Res,
    monthRes,
    lastMonthRes,
    yearRes,
    dailyByMonthRes,
    monthlyByYearRes,
    daily30dRes,
    pm293Bundle
  ] = await Promise.all([
    pool.query(
      `SELECT
         COUNT(*)::int AS cnt,
         COALESCE(SUM(COALESCE(dw3_flow_m3h, 0) / 60.0), 0)::float AS dw3_m3,
         COALESCE(SUM(COALESCE(rwu3_flow_m3h, 0) / 60.0), 0)::float AS rwu3_m3
       FROM raw_water_telemetry_minute
       WHERE t_stamp >= $1::timestamp
         AND t_stamp < LEAST(($1::date + INTERVAL '1 day')::timestamp, $2::timestamp)`,
      [`${todayIso} 00:00:00`, minInfo.bucket]
    ),
    pool.query(
      `SELECT
         COUNT(*)::int AS cnt,
         COALESCE(SUM(COALESCE(dw3_flow_m3h, 0) / 60.0), 0)::float AS dw3_m3,
         COALESCE(SUM(COALESCE(rwu3_flow_m3h, 0) / 60.0), 0)::float AS rwu3_m3
       FROM raw_water_telemetry_minute
       WHERE t_stamp >= $1::timestamp AND t_stamp < ($1::date + INTERVAL '1 day')::timestamp`,
      [`${yesterdayIso} 00:00:00`]
    ),
    pool.query(
      `SELECT
         EXTRACT(HOUR FROM t_stamp)::int AS hr,
         COUNT(*)::int AS mins,
         MAX(EXTRACT(MINUTE FROM t_stamp))::int AS max_min,
         COALESCE(AVG(dw3_flow_m3h), 0)::float AS avg_f2_flow_m3h,
         COALESCE(AVG(rwu3_flow_m3h), 0)::float AS avg_f1_flow_m3h,
         COALESCE(SUM(COALESCE(dw3_flow_m3h, 0) / 60.0), 0)::float AS vol_f2_m3,
         COALESCE(SUM(COALESCE(rwu3_flow_m3h, 0) / 60.0), 0)::float AS vol_f1_m3
       FROM raw_water_telemetry_minute
       WHERE t_stamp >= $1::timestamp
         AND t_stamp < LEAST(($1::date + INTERVAL '1 day')::timestamp, $2::timestamp)
       GROUP BY EXTRACT(HOUR FROM t_stamp)::int
       ORDER BY hr ASC`,
      [`${todayIso} 00:00:00`, minInfo.bucket]
    ),
    pool.query(
      `WITH combined AS (
         SELECT date_trunc('hour', t_stamp) AS hr,
                SUM(COALESCE(dw3_flow_m3h, 0) / 60.0) AS dw3_v,
                SUM(COALESCE(rwu3_flow_m3h, 0) / 60.0) AS rwu3_v
         FROM raw_water_telemetry_minute
         WHERE t_stamp >= $1::timestamp AND t_stamp < $2::timestamp
         GROUP BY 1
         UNION ALL
         SELECT t_stamp AS hr,
                COALESCE(dw3_flow_avg_m3h, 0) AS dw3_v,
                COALESCE(rwu3_flow_avg_m3h, 0) AS rwu3_v
         FROM raw_water_telemetry
         WHERE t_stamp >= $1::timestamp
           AND t_stamp < date_trunc('hour', $2::timestamp)
           AND t_stamp NOT IN (
             SELECT DISTINCT date_trunc('hour', t_stamp)
             FROM raw_water_telemetry_minute
             WHERE t_stamp >= $1::timestamp AND t_stamp < $2::timestamp
           )
       )
       SELECT COUNT(*)::int AS cnt, COALESCE(SUM(dw3_v), 0)::float AS dw3_m3, COALESCE(SUM(rwu3_v), 0)::float AS rwu3_m3
       FROM combined`,
      [`${thisMonthStart} 00:00:00`, minInfo.bucket]
    ),
    pool.query(
      `WITH combined AS (
         SELECT date_trunc('hour', t_stamp) AS hr,
                SUM(COALESCE(dw3_flow_m3h, 0) / 60.0) AS dw3_v,
                SUM(COALESCE(rwu3_flow_m3h, 0) / 60.0) AS rwu3_v
         FROM raw_water_telemetry_minute
         WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp
         GROUP BY 1
         UNION ALL
         SELECT t_stamp AS hr,
                COALESCE(dw3_flow_avg_m3h, 0) AS dw3_v,
                COALESCE(rwu3_flow_avg_m3h, 0) AS rwu3_v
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
         SELECT date_trunc('hour', t_stamp) AS hr,
                SUM(COALESCE(dw3_flow_m3h, 0) / 60.0) AS dw3_v,
                SUM(COALESCE(rwu3_flow_m3h, 0) / 60.0) AS rwu3_v
         FROM raw_water_telemetry_minute
         WHERE t_stamp >= $1::timestamp AND t_stamp < $2::timestamp
         GROUP BY 1
         UNION ALL
         SELECT t_stamp AS hr,
                COALESCE(dw3_flow_avg_m3h, 0) AS dw3_v,
                COALESCE(rwu3_flow_avg_m3h, 0) AS rwu3_v
         FROM raw_water_telemetry
         WHERE t_stamp >= $1::timestamp
           AND t_stamp < date_trunc('hour', $2::timestamp)
           AND t_stamp NOT IN (
             SELECT DISTINCT date_trunc('hour', t_stamp)
             FROM raw_water_telemetry_minute
             WHERE t_stamp >= $1::timestamp AND t_stamp < $2::timestamp
           )
       )
       SELECT COUNT(*)::int AS cnt, COALESCE(SUM(dw3_v), 0)::float AS dw3_m3, COALESCE(SUM(rwu3_v), 0)::float AS rwu3_m3
       FROM combined`,
      [`${yearStart} 00:00:00`, minInfo.bucket]
    ),
    pool.query(
      `WITH combined AS (
         SELECT date_trunc('hour', t_stamp) AS hr,
                SUM(COALESCE(dw3_flow_m3h, 0) / 60.0) AS dw3_v,
                SUM(COALESCE(rwu3_flow_m3h, 0) / 60.0) AS rwu3_v
         FROM raw_water_telemetry_minute
         WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp AND t_stamp < $3::timestamp
         GROUP BY 1
         UNION ALL
         SELECT t_stamp AS hr,
                COALESCE(dw3_flow_avg_m3h, 0) AS dw3_v,
                COALESCE(rwu3_flow_avg_m3h, 0) AS rwu3_v
         FROM raw_water_telemetry
         WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp AND t_stamp < date_trunc('hour', $3::timestamp)
           AND t_stamp NOT IN (
             SELECT DISTINCT date_trunc('hour', t_stamp) FROM raw_water_telemetry_minute
             WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp AND t_stamp < $3::timestamp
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
      [targetMonthStart, targetMonthEnd, minInfo.bucket]
    ),
    pool.query(
      `WITH combined AS (
         SELECT date_trunc('hour', t_stamp) AS hr,
                SUM(COALESCE(dw3_flow_m3h, 0) / 60.0) AS dw3_v,
                SUM(COALESCE(rwu3_flow_m3h, 0) / 60.0) AS rwu3_v
         FROM raw_water_telemetry_minute
         WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp AND t_stamp < $3::timestamp
         GROUP BY 1
         UNION ALL
         SELECT t_stamp AS hr,
                COALESCE(dw3_flow_avg_m3h, 0) AS dw3_v,
                COALESCE(rwu3_flow_avg_m3h, 0) AS rwu3_v
         FROM raw_water_telemetry
         WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp AND t_stamp < date_trunc('hour', $3::timestamp)
           AND t_stamp NOT IN (
             SELECT DISTINCT date_trunc('hour', t_stamp) FROM raw_water_telemetry_minute
             WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp AND t_stamp < $3::timestamp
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
      [targetYearStart, targetYearEnd, minInfo.bucket]
    ),
    pool.query(
      `WITH combined AS (
         SELECT date_trunc('hour', t_stamp) AS hr,
                SUM((COALESCE(dw3_flow_m3h, 0) + COALESCE(rwu3_flow_m3h, 0)) / 60.0) AS total_v
         FROM raw_water_telemetry_minute
         WHERE t_stamp >= $1::timestamp AND t_stamp < $2::timestamp
         GROUP BY 1
         UNION ALL
         SELECT t_stamp AS hr,
                COALESCE(dw3_flow_avg_m3h, 0) + COALESCE(rwu3_flow_avg_m3h, 0) AS total_v
         FROM raw_water_telemetry
         WHERE t_stamp >= $1::timestamp AND t_stamp < date_trunc('hour', $2::timestamp)
           AND t_stamp NOT IN (
             SELECT DISTINCT date_trunc('hour', t_stamp)
             FROM raw_water_telemetry_minute
             WHERE t_stamp >= $1::timestamp AND t_stamp < $2::timestamp
           )
       )
       SELECT
         to_char(hr, 'YYYY-MM-DD HH24') AS hr_key,
         to_char(hr, 'YYYY-MM-DD') AS dt,
         EXTRACT(MONTH FROM hr)::int AS mo,
         COALESCE(SUM(total_v), 0)::float AS dw3_m3
       FROM combined
       GROUP BY 1, 2, 3
       ORDER BY 1 ASC`,
      [`${(last30StartIso < `${targetYear}-01-01` ? last30StartIso : `${targetYear}-01-01`)} 00:00:00`, minInfo.bucket]
    ),
    getWaterPm293AnalyticsBundle(targetYear)
  ]);

  const currentWibHour = minInfo.hour;
  const labels = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, "0")}:00`);
  const dw3FlowM3h: (number | null)[] = Array.from({ length: 24 }, () => null);
  const dw3VolumeM3: (number | null)[] = Array.from({ length: 24 }, () => null);
  const factory1FlowM3h: (number | null)[] = Array.from({ length: 24 }, () => null);
  const factory2FlowM3h: (number | null)[] = Array.from({ length: 24 }, () => null);
  const factory1VolumeM3: (number | null)[] = Array.from({ length: 24 }, () => null);
  const factory2VolumeM3: (number | null)[] = Array.from({ length: 24 }, () => null);
  const sampleMinutes: number[] = Array.from({ length: 24 }, () => 0);
  const latestMinute: (number | null)[] = Array.from({ length: 24 }, () => null);
  let hasTrendData = false;

  for (const r of hourly24Res.rows) {
    const hr = Number(r.hr);
    const mins = Number(r.mins || 0);
    if (hr >= 0 && hr <= 23 && hr <= currentWibHour && mins > 0) {
      hasTrendData = true;
      const f2Flow = Number(r.avg_f2_flow_m3h || 0);
      const f1Flow = Number(r.avg_f1_flow_m3h || 0);
      const f2Vol = Number(r.vol_f2_m3 || 0);
      const f1Vol = Number(r.vol_f1_m3 || 0);
      factory2FlowM3h[hr] = Number(f2Flow.toFixed(2));
      factory1FlowM3h[hr] = Number(f1Flow.toFixed(2));
      dw3FlowM3h[hr] = Number((f2Flow + f1Flow).toFixed(2));
      factory2VolumeM3[hr] = Number(f2Vol.toFixed(2));
      factory1VolumeM3[hr] = Number(f1Vol.toFixed(2));
      dw3VolumeM3[hr] = Number((f2Vol + f1Vol).toFixed(2));
      sampleMinutes[hr] = mins;
      latestMinute[hr] = r.max_min !== null && r.max_min !== undefined ? Number(r.max_min) : null;
    }
  }

  // Fold live in-progress minute into current hour slot
  if (liveAccMatchesCurrent && currentWibHour >= 0 && currentWibHour <= 23) {
    hasTrendData = true;
    const prevMins = sampleMinutes[currentWibHour] || 0;
    const prevF2Flow = factory2FlowM3h[currentWibHour] ?? 0;
    const prevF1Flow = factory1FlowM3h[currentWibHour] ?? 0;
    const prevF2Vol = factory2VolumeM3[currentWibHour] ?? 0;
    const prevF1Vol = factory1VolumeM3[currentWibHour] ?? 0;
    const curMinF2Flow =
      currentMinuteAcc!.dw3FlowCnt > 0 ? currentMinuteAcc!.dw3FlowSum / currentMinuteAcc!.dw3FlowCnt : 0;
    const curMinF1Flow =
      currentMinuteAcc!.rwu3FlowCnt > 0 ? currentMinuteAcc!.rwu3FlowSum / currentMinuteAcc!.rwu3FlowCnt : 0;
    const nextF2Flow = (prevF2Flow * prevMins + curMinF2Flow) / (prevMins + 1);
    const nextF1Flow = (prevF1Flow * prevMins + curMinF1Flow) / (prevMins + 1);
    const nextF2Vol = prevF2Vol + livePartialDw3;
    const nextF1Vol = prevF1Vol + livePartialRwu3;
    factory2FlowM3h[currentWibHour] = Number(nextF2Flow.toFixed(2));
    factory1FlowM3h[currentWibHour] = Number(nextF1Flow.toFixed(2));
    dw3FlowM3h[currentWibHour] = Number((nextF2Flow + nextF1Flow).toFixed(2));
    factory2VolumeM3[currentWibHour] = Number(nextF2Vol.toFixed(2));
    factory1VolumeM3[currentWibHour] = Number(nextF1Vol.toFixed(2));
    dw3VolumeM3[currentWibHour] = Number((nextF2Vol + nextF1Vol).toFixed(2));
    sampleMinutes[currentWibHour] = prevMins + 1;
    latestMinute[currentWibHour] = minInfo.minute;
  }

  // Build period totals incorporating live in-progress partial minute
  const todayPeriod = buildPeriod(
    Number(todayRes.rows[0]?.dw3_m3 ?? 0) + livePartialDw3,
    Number(todayRes.rows[0]?.rwu3_m3 ?? 0) + livePartialRwu3,
    Number(todayRes.rows[0]?.cnt ?? 0) + (livePartialHasRow ? 1 : 0)
  );
  const yesterdayPeriod = buildPeriod(
    Number(yestRes.rows[0]?.dw3_m3 ?? 0),
    Number(yestRes.rows[0]?.rwu3_m3 ?? 0),
    Number(yestRes.rows[0]?.cnt ?? 0)
  );
  const thisMonthPeriod = buildPeriod(
    Number(monthRes.rows[0]?.dw3_m3 ?? 0) + livePartialDw3,
    Number(monthRes.rows[0]?.rwu3_m3 ?? 0) + livePartialRwu3,
    Number(monthRes.rows[0]?.cnt ?? 0) + (livePartialHasRow ? 1 : 0)
  );
  const lastMonthPeriod = buildPeriod(
    Number(lastMonthRes.rows[0]?.dw3_m3 ?? 0),
    Number(lastMonthRes.rows[0]?.rwu3_m3 ?? 0),
    Number(lastMonthRes.rows[0]?.cnt ?? 0)
  );
  const thisYearPeriod = buildPeriod(
    Number(yearRes.rows[0]?.dw3_m3 ?? 0) + livePartialDw3,
    Number(yearRes.rows[0]?.rwu3_m3 ?? 0) + livePartialRwu3,
    Number(yearRes.rows[0]?.cnt ?? 0) + (livePartialHasRow ? 1 : 0)
  );

  // Build calendar days for targetMonth
  const dayMap = new Map<number, { dw3: number; rwu3: number; cnt: number }>();
  for (const r of dailyByMonthRes.rows) {
    dayMap.set(Number(r.dy), {
      dw3: Number(r.dw3_m3 || 0),
      rwu3: Number(r.rwu3_m3 || 0),
      cnt: Number(r.cnt || 0)
    });
  }
  if (livePartialHasRow && targetMonth === todayIso.slice(0, 7)) {
    const todayDay = Number(todayIso.slice(8, 10));
    const existing = dayMap.get(todayDay) || { dw3: 0, rwu3: 0, cnt: 0 };
    dayMap.set(todayDay, {
      dw3: existing.dw3 + livePartialDw3,
      rwu3: existing.rwu3 + livePartialRwu3,
      cnt: existing.cnt + 1
    });
  }

  const days: RawWaterDailyBucket[] = [];
  let totalTargetMonthM3 = 0;
  let hasMonthlyDailyData = false;
  for (let d = 1; d <= daysInTargetMonth; d++) {
    const rec = dayMap.get(d);
    const f2 = rec ? Number(Math.max(0, rec.dw3).toFixed(2)) : 0;
    const f1 = rec ? Number(Math.max(0, rec.rwu3).toFixed(2)) : 0;
    const dw3 = Number((f1 + f2).toFixed(2));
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
  if (livePartialHasRow && targetYear === todayIso.slice(0, 4)) {
    const todayMo = Number(todayIso.slice(5, 7));
    const existing = monthMap.get(todayMo) || { dw3: 0, rwu3: 0, cnt: 0 };
    monthMap.set(todayMo, {
      dw3: existing.dw3 + livePartialDw3,
      rwu3: existing.rwu3 + livePartialRwu3,
      cnt: existing.cnt + 1
    });
  }

  const months: RawWaterMonthlyBucket[] = [];
  let totalTargetYtdM3 = 0;
  let f1TargetYtdM3 = 0;
  let f2TargetYtdM3 = 0;
  let hasYtdData = false;
  for (let mo = 1; mo <= 12; mo++) {
    const rec = monthMap.get(mo);
    const f2 = rec ? Number(Math.max(0, rec.dw3).toFixed(2)) : 0;
    const f1 = rec ? Number(Math.max(0, rec.rwu3).toFixed(2)) : 0;
    const dw3 = Number((f1 + f2).toFixed(2));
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

  // Build EnPI (SEC = kWh / m³) strictly over MATCHED overlapping hours where BOTH PM293 & raw water recorded data
  // Total water supplied by Deep Well 3 pump = Factory 2 (DW3_FlowRate_RW_F2) + Factory 1 (RWU3_Flow_Rate)
  const waterByHourKey = new Map<string, number>();
  for (const r of daily30dRes.rows) {
    waterByHourKey.set(String(r.hr_key), Number(r.dw3_m3 || 0));
  }
  const currentHrKey = `${todayIso} ${String(currentWibHour).padStart(2, "0")}`;
  if (livePartialHasRow) {
    waterByHourKey.set(currentHrKey, (waterByHourKey.get(currentHrKey) ?? 0) + livePartialDw3 + livePartialRwu3);
  }

  // If PM293 started mid-hour (e.g. 2026-12-14 07:38), align water for that boundary hour strictly to t_stamp >= firstRecordedMinuteTs
  if (pm293Bundle.firstRecordedMinuteTs) {
    const firstHrKey = pm293Bundle.firstRecordedMinuteTs.slice(0, 13);
    const firstHrEnd = `${firstHrKey}:59:59`;
    try {
      const boundaryRes = await pool.query(
        `SELECT COALESCE(SUM((COALESCE(dw3_flow_m3h, 0) + COALESCE(rwu3_flow_m3h, 0)) / 60.0), 0)::float AS dw3_m3
         FROM raw_water_telemetry_minute
         WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp`,
        [pm293Bundle.firstRecordedMinuteTs, firstHrEnd]
      );
      if (waterByHourKey.has(firstHrKey)) {
        waterByHourKey.set(firstHrKey, Number(boundaryRes.rows[0]?.dw3_m3 || 0));
      }
    } catch {
      // keep full-hour water if boundary query fails
    }
  }

  const matchedDailyTotals = new Map<string, { waterM3: number; energyKwh: number }>();
  const matchedMonthlyTotals = new Map<number, { waterM3: number; energyKwh: number }>();
  const matchedThisMonth = { waterM3: 0, energyKwh: 0 };
  const matchedToday = { waterM3: 0, energyKwh: 0 };
  const thisMonthPrefix = thisMonthStart.slice(0, 7);

  for (const [hrKey, kwhVal] of pm293Bundle.hourlyKwhMap.entries()) {
    const wVal = waterByHourKey.get(hrKey);
    if (wVal === undefined) continue;
    const dt = hrKey.slice(0, 10);
    const moPrefix = hrKey.slice(0, 7);

    const dCur = matchedDailyTotals.get(dt) || { waterM3: 0, energyKwh: 0 };
    dCur.waterM3 += wVal;
    dCur.energyKwh += kwhVal;
    matchedDailyTotals.set(dt, dCur);

    if (dt.startsWith(`${targetYear}-`)) {
      const mo = Number(dt.slice(5, 7));
      const mCur = matchedMonthlyTotals.get(mo) || { waterM3: 0, energyKwh: 0 };
      mCur.waterM3 += wVal;
      mCur.energyKwh += kwhVal;
      matchedMonthlyTotals.set(mo, mCur);
    }
    if (moPrefix === thisMonthPrefix) {
      matchedThisMonth.waterM3 += wVal;
      matchedThisMonth.energyKwh += kwhVal;
    }
    if (dt === todayIso) {
      matchedToday.waterM3 += wVal;
      matchedToday.energyKwh += kwhVal;
    }
  }

  const wibTodayMidnight = new Date(`${todayIso}T00:00:00Z`).getTime();
  const daily30d: RawWaterEnpiDailyPoint[] = [];
  for (let offset = 29; offset >= 0; offset--) {
    const dt = new Date(wibTodayMidnight - offset * 86400 * 1000);
    const iso = dt.toISOString().slice(0, 10);
    const lbl = `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
    const matched = matchedDailyTotals.get(iso);
    const waterM3 = matched && matched.waterM3 > 0 ? Number(matched.waterM3.toFixed(2)) : null;
    const energyKwh = matched && matched.energyKwh > 0 ? Number(matched.energyKwh.toFixed(2)) : null;
    const sec =
      waterM3 !== null && waterM3 > 0.1 && energyKwh !== null && energyKwh > 0
        ? Number((energyKwh / waterM3).toFixed(3))
        : null;
    daily30d.push({
      date: iso,
      label: lbl,
      waterM3,
      energyKwh,
      sec,
      hasData: sec !== null
    });
  }

  const monthly12m: RawWaterEnpiMonthlyPoint[] = [];
  for (let mo = 1; mo <= 12; mo++) {
    const matched = matchedMonthlyTotals.get(mo);
    const waterM3 = matched && matched.waterM3 > 0 ? Number(matched.waterM3.toFixed(2)) : null;
    const energyKwh = matched && matched.energyKwh > 0 ? Number(matched.energyKwh.toFixed(2)) : null;
    const sec =
      waterM3 !== null && waterM3 > 0.1 && energyKwh !== null && energyKwh > 0
        ? Number((energyKwh / waterM3).toFixed(3))
        : null;
    monthly12m.push({
      month: `${targetYear}-${String(mo).padStart(2, "0")}`,
      monthIndex: mo - 1,
      waterM3,
      energyKwh,
      sec,
      hasData: sec !== null
    });
  }

  const todaySec =
    matchedToday.waterM3 > 0.1 && matchedToday.energyKwh > 0
      ? Number((matchedToday.energyKwh / matchedToday.waterM3).toFixed(3))
      : null;

  const thisMonthSec =
    matchedThisMonth.waterM3 > 0.1 && matchedThisMonth.energyKwh > 0
      ? Number((matchedThisMonth.energyKwh / matchedThisMonth.waterM3).toFixed(3))
      : null;

  return {
    live: latestLivePayload,
    pm293: pm293Bundle.summary,
    enpi: {
      todaySec,
      thisMonthSec,
      daily30d,
      monthly12m
    },
    periods: {
      today: todayPeriod,
      yesterday: yesterdayPeriod,
      thisMonth: thisMonthPeriod,
      lastMonth: lastMonthPeriod,
      thisYear: thisYearPeriod
    },
    trend24h: {
      labels,
      dw3FlowM3h,
      dw3VolumeM3,
      factory1FlowM3h,
      factory2FlowM3h,
      factory1VolumeM3,
      factory2VolumeM3,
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
