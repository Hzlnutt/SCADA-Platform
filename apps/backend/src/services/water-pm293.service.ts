import { getPostgresPool } from "../database/postgres";
import { getSocketServer } from "./socket.manager";
import { getTariffForDate, type ElectricityTariff } from "../modules/analytics/electricity.analytics";

// =============================================================================
// Deep Well DW-3 Power Meter (PM293 on Ignition electric_ew22) Service
// - Receives 1-second live PM293 updates directly from scheduler.ts (ZERO duplicate HTTP calls, ZERO polling conflict)
// - Pure raw actual pass-through from endpoint (ZERO slope / rescaling — unit scaling handled on endpoint side)
// - Standar A hourly cumulative active_energy deltas + configured WBP/LWBP tariff costing
// - Feeds Water Overview (/air), Water Energy (/air/energy), and Water EnPI/EnB (/air/enpi)
// =============================================================================

export const WATER_PM293_ID = "PM293";
export const WATER_DW3_PUMP_ID = "DW-3";
const DEFAULT_WBP_RATE = 1553.67;
const DEFAULT_LWBP_RATE = 1035.78;

export interface WaterPm293RunHoursLive {
  todaySeconds: number;
  todayHours: number;
  monthSeconds: number;
  monthHours: number;
  totalSeconds: number;
  totalHours: number;
  currentSessionSeconds: number;
  todayCycles: number;
  lastStartedAt: string | null;
  lastStoppedAt: string | null;
}

export interface WaterPm293DailyRunHoursPoint {
  date: string;
  dayLabel: string;
  fullLabel: string;
  runHours: number | null;
  runSeconds: number;
  cycles: number;
  energyKwh: number | null;
  isToday: boolean;
  hasData: boolean;
}

export interface WaterPm293MonthlyRunHours {
  month: string;
  daysInMonth: number;
  days: WaterPm293DailyRunHoursPoint[];
  totalMonthHours: number;
  totalMonthSeconds: number;
  totalMonthCycles: number;
  avgDailyHours: number | null;
  activeDaysCount: number;
  hasData: boolean;
}

export interface WaterPm293LivePayload {
  pmId: string;
  groupId: string;
  online: boolean;
  ts: number;
  wibTimestamp: string;
  pumpRunning: boolean;
  runHours?: WaterPm293RunHoursLive;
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
  currentAvg: number | null;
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
  activeEnergyKwh: number | null;
  kvah: number | null;
  kvarh: number | null;
}

export interface WaterPm293PeriodEnergy {
  kwh: number;
  wbpKwh: number;
  lwbpKwh: number;
  costRp: number;
  hasData: boolean;
}

export interface WaterPm293Summary {
  live: WaterPm293LivePayload;
  tariffs: {
    wbpRate: number;
    lwbpRate: number;
  };
  periods: {
    today: WaterPm293PeriodEnergy;
    yesterday: WaterPm293PeriodEnergy;
    thisMonth: WaterPm293PeriodEnergy;
    lastMonth: WaterPm293PeriodEnergy;
    thisYear: WaterPm293PeriodEnergy;
  };
}

export interface WaterPm293MinutePoint {
  date: string;
  ts: number;
  label: string;
  volt_ab: number | null;
  volt_bc: number | null;
  volt_ca: number | null;
  volt_rn: number | null;
  volt_sn: number | null;
  volt_tn: number | null;
  active_power_total: number | null; // Pure raw actual endpoint value
}

export interface WaterPm293HourlyBarPoint {
  hour: number;
  label: string;
  fullLabel: string;
  hourlyKwh: number | null;
  cumulativeKwh: number | null;
  avgKw: number | null;
  costRp: number | null;
  isWbp: boolean;
  isCurrentHour: boolean;
  voltAb: number | null;
  voltBc: number | null;
  voltCa: number | null;
  voltAn: number | null;
  voltBn: number | null;
  voltCn: number | null;
}

export interface WaterEnergyOverviewPayload {
  live: WaterPm293LivePayload;
  tariffs: {
    wbpRate: number;
    lwbpRate: number;
  };
  summary: {
    todayKwh: number | null;
    todayCostRp: number | null;
    monthKwh: number | null;
    monthCostRp: number | null;
    yesterdayKwh: number | null;
    yearKwh: number | null;
  };
  minute24h: WaterPm293MinutePoint[];
  hourly24h: WaterPm293HourlyBarPoint[];
  dailyRunHours: WaterPm293MonthlyRunHours;
  currentWibDate: string;
  currentWibHour: number;
}

function toNum(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function avgValid(vals: Array<number | null>): number | null {
  const valid = vals.filter((v): v is number => v !== null && Number.isFinite(v));
  if (valid.length === 0) return null;
  return valid.reduce((a, b) => a + b, 0) / valid.length;
}

function decodePf(raw: unknown): number | null {
  const n = toNum(raw);
  if (n === null) return null;
  if (n > 1 && n <= 2) return Number((2 - n).toFixed(3));
  if (n < -1 && n >= -2) return Number(Math.abs(-2 - n).toFixed(3));
  if (Math.abs(n) <= 1) return Number(Math.abs(n).toFixed(3));
  return null;
}

function getWibObj(date = new Date()): Date {
  return new Date(date.getTime() + 7 * 60 * 60 * 1000);
}

function formatWibStamp(date = new Date()): string {
  const w = getWibObj(date);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${w.getUTCFullYear()}-${pad(w.getUTCMonth() + 1)}-${pad(w.getUTCDate())} ${pad(w.getUTCHours())}:${pad(w.getUTCMinutes())}:${pad(w.getUTCSeconds())}`;
}

function getWibCalendar(date = new Date()) {
  const w = getWibObj(date);
  const y = w.getUTCFullYear();
  const m = w.getUTCMonth() + 1;
  const d = w.getUTCDate();
  const hr = w.getUTCHours();
  const pad = (n: number) => String(n).padStart(2, "0");

  const todayIso = `${y}-${pad(m)}-${pad(d)}`;
  const yestW = new Date(w.getTime() - 86400 * 1000);
  const yesterdayIso = `${yestW.getUTCFullYear()}-${pad(yestW.getUTCMonth() + 1)}-${pad(yestW.getUTCDate())}`;

  const thisMonthStart = `${y}-${pad(m)}-01`;
  const prevY = m === 1 ? y - 1 : y;
  const prevM = m === 1 ? 12 : m - 1;
  const lastMonthStart = `${prevY}-${pad(prevM)}-01`;
  const lastMonthEndDay = new Date(Date.UTC(prevY, prevM, 0)).getUTCDate();
  const lastMonthEnd = `${prevY}-${pad(prevM)}-${pad(lastMonthEndDay)}`;
  const yearStart = `${y}-01-01`;

  return { y, m, d, hr, todayIso, yesterdayIso, thisMonthStart, lastMonthStart, lastMonthEnd, yearStart };
}

export function normalizePm293RawRecord(rec: any, tsDate: Date = new Date()): WaterPm293LivePayload {
  const nowMs = tsDate.getTime();
  const isOnline = rec && rec.status !== false && rec.status !== 0 && rec.status !== "0";

  const voltAb = isOnline ? toNum(rec.volt_ab) : null;
  const voltBc = isOnline ? toNum(rec.volt_bc) : null;
  const voltCa = isOnline ? toNum(rec.volt_ca) : null;
  const voltLlRaw = isOnline ? toNum(rec.volt_ll) : null;
  const voltLl =
    voltLlRaw !== null && voltLlRaw >= 50
      ? Number(voltLlRaw.toFixed(2))
      : avgValid([voltAb, voltBc, voltCa]) !== null
        ? Number(avgValid([voltAb, voltBc, voltCa])!.toFixed(2))
        : null;

  const voltAn = isOnline ? toNum(rec.volt_an ?? rec.volt_rn) : null;
  const voltBn = isOnline ? toNum(rec.volt_bn ?? rec.volt_sn) : null;
  const voltCn = isOnline ? toNum(rec.volt_cn ?? rec.volt_tn) : null;
  const voltLnRaw = isOnline ? toNum(rec.volt_ln) : null;
  const voltLn =
    voltLnRaw !== null && voltLnRaw >= 30
      ? Number(voltLnRaw.toFixed(2))
      : avgValid([voltAn, voltBn, voltCn]) !== null
        ? Number(avgValid([voltAn, voltBn, voltCn])!.toFixed(2))
        : null;

  const currentA = isOnline ? toNum(rec.current_a) : null;
  const currentB = isOnline ? toNum(rec.current_b) : null;
  const currentC = isOnline ? toNum(rec.current_c) : null;
  const curAvgRaw = avgValid([currentA, currentB, currentC]);
  const currentAvg = curAvgRaw !== null ? Number(curAvgRaw.toFixed(2)) : null;

  const rawActive = isOnline ? toNum(rec.active_power_total) : null;
  const rawReactive = isOnline ? toNum(rec.reactive_power_total) : null;
  const rawApparent = isOnline ? toNum(rec.apparent_power_total) : null;

  // Pure raw actual pass-through directly from Ignition endpoint (no slope / no rescaling)
  const activePowerKw = rawActive !== null ? Number(rawActive.toFixed(3)) : null;
  const reactivePowerKvar = rawReactive !== null ? Number(rawReactive.toFixed(3)) : null;
  const apparentPowerKva = rawApparent !== null ? Number(rawApparent.toFixed(3)) : null;

  const hasAnyValidReading =
    voltLl !== null ||
    currentAvg !== null ||
    activePowerKw !== null ||
    toNum(rec?.active_energy) !== null;

  const online = Boolean(isOnline && hasAnyValidReading);
  const pumpRunning = Boolean(
    online &&
      (currentAvg !== null
        ? currentAvg >= 1.5
        : activePowerKw !== null && activePowerKw >= 0.5)
  );

  return {
    pmId: WATER_PM293_ID,
    groupId: "ew22",
    online,
    ts: nowMs,
    wibTimestamp: formatWibStamp(tsDate),
    pumpRunning,
    voltAb: voltAb !== null ? Number(voltAb.toFixed(2)) : null,
    voltBc: voltBc !== null ? Number(voltBc.toFixed(2)) : null,
    voltCa: voltCa !== null ? Number(voltCa.toFixed(2)) : null,
    voltLl,
    voltAn: voltAn !== null ? Number(voltAn.toFixed(2)) : null,
    voltBn: voltBn !== null ? Number(voltBn.toFixed(2)) : null,
    voltCn: voltCn !== null ? Number(voltCn.toFixed(2)) : null,
    voltLn,
    currentA: currentA !== null ? Number(currentA.toFixed(2)) : null,
    currentB: currentB !== null ? Number(currentB.toFixed(2)) : null,
    currentC: currentC !== null ? Number(currentC.toFixed(2)) : null,
    currentAvg,
    activePowerKw,
    reactivePowerKvar,
    apparentPowerKva,
    powerFactor: isOnline ? decodePf(rec.power_factor) : null,
    frequency: isOnline && toNum(rec.frequency) !== null ? Number(toNum(rec.frequency)!.toFixed(2)) : null,
    thdVoltA: isOnline && toNum(rec.thd_volt_a) !== null ? Number(toNum(rec.thd_volt_a)!.toFixed(2)) : null,
    thdVoltB: isOnline && toNum(rec.thd_volt_b) !== null ? Number(toNum(rec.thd_volt_b)!.toFixed(2)) : null,
    thdVoltC: isOnline && toNum(rec.thd_volt_c) !== null ? Number(toNum(rec.thd_volt_c)!.toFixed(2)) : null,
    thdCurrentA: isOnline && toNum(rec.thd_current_a) !== null ? Number(toNum(rec.thd_current_a)!.toFixed(2)) : null,
    thdCurrentB: isOnline && toNum(rec.thd_current_b) !== null ? Number(toNum(rec.thd_current_b)!.toFixed(2)) : null,
    thdCurrentC: isOnline && toNum(rec.thd_current_c) !== null ? Number(toNum(rec.thd_current_c)!.toFixed(2)) : null,
    voltageUnbalance:
      isOnline && toNum(rec.voltage_unbalance) !== null ? Number(toNum(rec.voltage_unbalance)!.toFixed(2)) : null,
    currentUnbalance:
      isOnline && toNum(rec.current_unbalance) !== null ? Number(toNum(rec.current_unbalance)!.toFixed(2)) : null,
    activeEnergyKwh: toNum(rec?.active_energy) !== null ? Number(toNum(rec.active_energy)!.toFixed(3)) : null,
    kvah: toNum(rec?.kvah) !== null ? Number(toNum(rec.kvah)!.toFixed(3)) : null,
    kvarh: toNum(rec?.kvarh) !== null ? Number(toNum(rec.kvarh)!.toFixed(3)) : null
  };
}

let latestWaterPm293Live: WaterPm293LivePayload = {
  pmId: WATER_PM293_ID,
  groupId: "ew22",
  online: false,
  ts: Date.now(),
  wibTimestamp: formatWibStamp(new Date()),
  pumpRunning: false,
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
  currentAvg: null,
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
  activeEnergyKwh: null,
  kvah: null,
  kvarh: null
};

let lastLiveSuccessMs = 0;

// =============================================================================
// DW-3 Pump Run Hours State-Transition Tracker (1-Second Accurate, Event-Sourced)
// - Triggered directly by PM293 live pumpRunning state (ON/RUN -> OFF/STOP)
// - Splits overnight sessions across WIB midnight boundaries down to the second
// - Checkpoints open sessions every 15s & resumes/closes cleanly across restarts
// - Idempotent startup backfill from electric_pm_telemetry_minute (no double count)
// =============================================================================

interface ActivePumpSession {
  dbId: number | null;
  startedAtMs: number;
  startedAtStr: string;
  lastOnlineRunMs: number;
  lastCheckpointAtMs: number;
  openingPromise: Promise<number | null> | null;
}

interface PendingResumeSession {
  dbId: number;
  startedAtMs: number;
  startedAtStr: string;
  lastCheckpointMs: number;
  durationSec: number;
}

let runHoursInitialized = false;
let runHoursInitPromise: Promise<void> | null = null;
let activePumpSession: ActivePumpSession | null = null;
let pendingResumeSession: PendingResumeSession | null = null;
let completedTodaySeconds = 0;
let completedMonthSeconds = 0;
let completedTotalSeconds = 0;
let completedTodayCycles = 0;
let lastKnownStartedAt: string | null = null;
let lastKnownStoppedAt: string | null = null;
let trackedBaseDateIso = "";
let trackedBaseMonthIso = "";
let baseRefreshInFlight = false;

function wibStampToEpochMs(stamp: string): number {
  const clean = String(stamp || "").trim().replace(" ", "T");
  if (!clean) return NaN;
  const iso = clean.includes("+") || clean.endsWith("Z") ? clean : `${clean}+07:00`;
  return new Date(iso).getTime();
}

function wibDayStartEpochMs(dateIso: string): number {
  return new Date(`${dateIso}T00:00:00+07:00`).getTime();
}

function wibMonthStartEpochMs(monthIso: string): number {
  return new Date(`${monthIso}-01T00:00:00+07:00`).getTime();
}

function computeOverlapSeconds(segStartMs: number, segEndMs: number, winStartMs: number, winEndMs: number): number {
  const s = Math.max(segStartMs, winStartMs);
  const e = Math.min(segEndMs, winEndMs);
  return e > s ? (e - s) / 1000 : 0;
}

function buildLiveRunHoursSnapshot(nowDate: Date = new Date()): WaterPm293RunHoursLive {
  const nowMs = nowDate.getTime();
  const cal = getWibCalendar(nowDate);
  const todayStartMs = wibDayStartEpochMs(cal.todayIso);
  const monthStartMs = wibMonthStartEpochMs(cal.thisMonthStart.slice(0, 7));

  const currentSessionSec = activePumpSession
    ? Math.max(0, (nowMs - activePumpSession.startedAtMs) / 1000)
    : 0;
  const activeTodaySec = activePumpSession
    ? Math.max(0, (nowMs - Math.max(activePumpSession.startedAtMs, todayStartMs)) / 1000)
    : 0;
  const activeMonthSec = activePumpSession
    ? Math.max(0, (nowMs - Math.max(activePumpSession.startedAtMs, monthStartMs)) / 1000)
    : 0;

  // If WIB date rolled over before DB refresh finishes, only active session overlap counts for the new day
  const baseTodaySec = trackedBaseDateIso === cal.todayIso ? completedTodaySeconds : 0;
  const baseTodayCycles = trackedBaseDateIso === cal.todayIso ? completedTodayCycles : 0;
  const baseMonthSec = trackedBaseMonthIso === cal.thisMonthStart.slice(0, 7) ? completedMonthSeconds : 0;

  const todaySec = Math.max(0, baseTodaySec + activeTodaySec);
  const monthSec = Math.max(0, baseMonthSec + activeMonthSec);
  const totalSec = Math.max(0, completedTotalSeconds + currentSessionSec);

  return {
    todaySeconds: Math.round(todaySec),
    todayHours: Number((todaySec / 3600).toFixed(2)),
    monthSeconds: Math.round(monthSec),
    monthHours: Number((monthSec / 3600).toFixed(2)),
    totalSeconds: Math.round(totalSec),
    totalHours: Number((totalSec / 3600).toFixed(2)),
    currentSessionSeconds: Math.round(currentSessionSec),
    todayCycles: baseTodayCycles + (activePumpSession ? 1 : 0),
    lastStartedAt: activePumpSession ? activePumpSession.startedAtStr : lastKnownStartedAt,
    lastStoppedAt: lastKnownStoppedAt
  };
}

/**
 * Recomputes completed (closed) run-hour totals from PostgreSQL `water_pump_run_sessions`
 * with exact WIB day/month boundary clipping.
 */
async function refreshCompletedRunHoursBase(nowDate: Date = new Date()): Promise<void> {
  if (baseRefreshInFlight) return;
  baseRefreshInFlight = true;
  try {
    const pool = getPostgresPool();
    const cal = getWibCalendar(nowDate);
    const todayIso = cal.todayIso;
    const monthIso = cal.thisMonthStart.slice(0, 7);
    const todayStartMs = wibDayStartEpochMs(todayIso);
    const todayEndMs = todayStartMs + 86400 * 1000;
    const monthStartMs = wibMonthStartEpochMs(monthIso);
    const nextMonthY = cal.m === 12 ? cal.y + 1 : cal.y;
    const nextMonthM = cal.m === 12 ? 1 : cal.m + 1;
    const monthEndMs = new Date(`${nextMonthY}-${String(nextMonthM).padStart(2, "0")}-01T00:00:00+07:00`).getTime();

    const res = await pool.query(
      `SELECT
         to_char(started_at, 'YYYY-MM-DD HH24:MI:SS') AS started_str,
         to_char(ended_at, 'YYYY-MM-DD HH24:MI:SS') AS ended_str,
         duration_seconds::float AS duration_seconds
       FROM water_pump_run_sessions
       WHERE pump_id = $1
         AND ended_at IS NOT NULL
       ORDER BY started_at ASC`,
      [WATER_DW3_PUMP_ID]
    );

    let sumToday = 0;
    let sumMonth = 0;
    let sumTotal = 0;
    let cyclesToday = 0;
    let latestStart: string | null = null;
    let latestStop: string | null = null;

    for (const r of res.rows) {
      const sMs = wibStampToEpochMs(r.started_str);
      const eMs = wibStampToEpochMs(r.ended_str);
      if (!Number.isFinite(sMs) || !Number.isFinite(eMs) || eMs <= sMs) continue;
      const dur = (eMs - sMs) / 1000;
      sumTotal += dur;

      const ovToday = computeOverlapSeconds(sMs, eMs, todayStartMs, todayEndMs);
      if (ovToday > 0) {
        sumToday += ovToday;
        cyclesToday += 1;
      }
      const ovMonth = computeOverlapSeconds(sMs, eMs, monthStartMs, monthEndMs);
      if (ovMonth > 0) {
        sumMonth += ovMonth;
      }

      latestStart = String(r.started_str);
      latestStop = String(r.ended_str);
    }

    completedTodaySeconds = sumToday;
    completedMonthSeconds = sumMonth;
    completedTotalSeconds = sumTotal;
    completedTodayCycles = cyclesToday;
    trackedBaseDateIso = todayIso;
    trackedBaseMonthIso = monthIso;
    if (latestStart) lastKnownStartedAt = latestStart;
    if (latestStop) lastKnownStoppedAt = latestStop;
  } catch {
    // non-fatal; keep last known base
  } finally {
    baseRefreshInFlight = false;
  }
}

/**
 * Idempotently backfills historical DW-3 ON->OFF sessions from `electric_pm_telemetry_minute`
 * strictly prior to the earliest existing `live_1s` session (zero overlap, zero double counting).
 */
async function backfillDw3SessionsFromMinuteTable(): Promise<void> {
  const pool = getPostgresPool();
  try {
    const earliestLiveRes = await pool.query(
      `SELECT to_char(MIN(started_at), 'YYYY-MM-DD HH24:MI:SS') AS min_live_start
       FROM water_pump_run_sessions
       WHERE pump_id = $1 AND source = 'live_1s'`,
      [WATER_DW3_PUMP_ID]
    );
    const earliestLiveStr: string | null = earliestLiveRes.rows[0]?.min_live_start || null;
    const earliestLiveMs = earliestLiveStr ? wibStampToEpochMs(earliestLiveStr) : null;

    const minRes = await pool.query(
      earliestLiveStr
        ? `SELECT
             to_char(t_stamp, 'YYYY-MM-DD HH24:MI:SS') AS ts_str,
             status,
             current_a::float AS current_a,
             current_b::float AS current_b,
             current_c::float AS current_c,
             active_power_total::float AS active_power_total
           FROM electric_pm_telemetry_minute
           WHERE UPPER(pm_id) = $1
             AND t_stamp < $2::timestamp
           ORDER BY t_stamp ASC`
        : `SELECT
             to_char(t_stamp, 'YYYY-MM-DD HH24:MI:SS') AS ts_str,
             status,
             current_a::float AS current_a,
             current_b::float AS current_b,
             current_c::float AS current_c,
             active_power_total::float AS active_power_total
           FROM electric_pm_telemetry_minute
           WHERE UPPER(pm_id) = $1
           ORDER BY t_stamp ASC`,
      earliestLiveStr ? [WATER_PM293_ID, earliestLiveStr] : [WATER_PM293_ID]
    );

    if (minRes.rows.length === 0) return;

    const reconstructed: Array<{ startStr: string; endStr: string; durSec: number }> = [];
    let runStartMs: number | null = null;
    let lastOnMs: number | null = null;

    const flushRun = () => {
      if (runStartMs === null || lastOnMs === null) return;
      let endMs = lastOnMs + 60_000;
      if (earliestLiveMs !== null && endMs > earliestLiveMs) {
        endMs = earliestLiveMs;
      }
      if (endMs > runStartMs) {
        const durSec = Number(((endMs - runStartMs) / 1000).toFixed(2));
        reconstructed.push({
          startStr: formatWibStamp(new Date(runStartMs)),
          endStr: formatWibStamp(new Date(endMs)),
          durSec
        });
      }
      runStartMs = null;
      lastOnMs = null;
    };

    for (const r of minRes.rows) {
      const tsMs = wibStampToEpochMs(r.ts_str);
      if (!Number.isFinite(tsMs)) continue;
      const isOnline = r.status !== false && r.status !== 0;
      const avgI = avgValid([toNum(r.current_a), toNum(r.current_b), toNum(r.current_c)]);
      const pKw = toNum(r.active_power_total);
      const isOn = Boolean(isOnline && (avgI !== null ? avgI >= 1.5 : pKw !== null && pKw >= 0.5));

      if (isOn) {
        if (runStartMs === null) {
          runStartMs = tsMs;
          lastOnMs = tsMs;
        } else if (lastOnMs !== null && tsMs - lastOnMs <= 95_000) {
          lastOnMs = tsMs;
        } else {
          flushRun();
          runStartMs = tsMs;
          lastOnMs = tsMs;
        }
      } else if (runStartMs !== null) {
        flushRun();
      }
    }
    flushRun();

    if (reconstructed.length === 0) return;

    for (const seg of reconstructed) {
      await pool.query(
        `INSERT INTO water_pump_run_sessions (pump_id, started_at, ended_at, duration_seconds, source)
         SELECT $1, $2::timestamp, $3::timestamp, $4, 'minute_backfill'
         WHERE NOT EXISTS (
           SELECT 1
           FROM water_pump_run_sessions existing
           WHERE existing.pump_id = $1
             AND existing.started_at < $3::timestamp
             AND COALESCE(existing.ended_at, NOW() AT TIME ZONE 'Asia/Jakarta') > $2::timestamp
         )`,
        [WATER_DW3_PUMP_ID, seg.startStr, seg.endStr, seg.durSec]
      );
    }
  } catch {
    // Non-fatal backfill guard
  }
}

/**
 * Initializes DW-3 Pump Run Hours tracker at backend startup:
 * 1. Recovers or cleanly closes any open session left over from a prior restart
 * 2. Backfills historical ON->OFF runs from `electric_pm_telemetry_minute` (idempotent)
 * 3. Loads exact completed totals into memory
 */
export async function initWaterPm293RunHoursTracker(): Promise<void> {
  if (runHoursInitialized) return;
  if (runHoursInitPromise) return runHoursInitPromise;

  runHoursInitPromise = (async () => {
    try {
      const pool = getPostgresPool();
      const openRes = await pool.query(
        `SELECT
           id,
           to_char(started_at, 'YYYY-MM-DD HH24:MI:SS') AS started_str,
           duration_seconds::float AS duration_seconds
         FROM water_pump_run_sessions
         WHERE pump_id = $1
           AND ended_at IS NULL
         ORDER BY started_at DESC`,
        [WATER_DW3_PUMP_ID]
      );

      const nowMs = Date.now();
      for (let idx = 0; idx < openRes.rows.length; idx++) {
        const row = openRes.rows[idx];
        const startedAtMs = wibStampToEpochMs(row.started_str);
        const durSec = Math.max(0, toNum(row.duration_seconds) ?? 0);
        const lastCheckpointMs = Number.isFinite(startedAtMs) ? startedAtMs + durSec * 1000 : nowMs;

        // Only consider resuming the newest open row if within 2 minutes of its last checkpoint
        if (idx === 0 && Number.isFinite(startedAtMs) && nowMs - lastCheckpointMs <= 120_000) {
          pendingResumeSession = {
            dbId: Number(row.id),
            startedAtMs,
            startedAtStr: String(row.started_str),
            lastCheckpointMs,
            durationSec: durSec
          };
        } else {
          const endMs = Math.max(startedAtMs + 1000, lastCheckpointMs);
          await pool.query(
            `UPDATE water_pump_run_sessions
             SET ended_at = $1::timestamp, duration_seconds = $2
             WHERE id = $3 AND ended_at IS NULL`,
            [formatWibStamp(new Date(endMs)), Number(((endMs - startedAtMs) / 1000).toFixed(2)), Number(row.id)]
          );
        }
      }

      await backfillDw3SessionsFromMinuteTable();
      await refreshCompletedRunHoursBase(new Date());
      runHoursInitialized = true;
    } catch {
      // Allow retry on next poll if DB wasn't ready yet
      runHoursInitPromise = null;
    }
  })();

  return runHoursInitPromise;
}

function closePendingResumeSessionInDb(pending: PendingResumeSession): void {
  const pool = getPostgresPool();
  const endMs = Math.max(pending.startedAtMs + 1000, pending.lastCheckpointMs);
  const endStr = formatWibStamp(new Date(endMs));
  const durSec = Number(((endMs - pending.startedAtMs) / 1000).toFixed(2));
  pool
    .query(
      `UPDATE water_pump_run_sessions
       SET ended_at = $1::timestamp, duration_seconds = $2
       WHERE id = $3 AND ended_at IS NULL`,
      [endStr, durSec, pending.dbId]
    )
    .then(() => refreshCompletedRunHoursBase(new Date()))
    .catch(() => {});
}

function trackDw3PumpRunHoursTick(isOnlineNow: boolean, isPumpRunningNow: boolean, syncedTs: Date): void {
  if (!runHoursInitialized && !runHoursInitPromise) {
    void initWaterPm293RunHoursTracker();
  }

  const nowMs = syncedTs.getTime();
  const cal = getWibCalendar(syncedTs);

  // Trigger clean DB refresh right after WIB midnight rollover
  if (runHoursInitialized && trackedBaseDateIso && trackedBaseDateIso !== cal.todayIso) {
    void refreshCompletedRunHoursBase(syncedTs);
  }

  // Handle seamless resume of a recent pre-restart open session on first online reading
  if (pendingResumeSession && isOnlineNow) {
    const pending = pendingResumeSession;
    pendingResumeSession = null;
    if (isPumpRunningNow && nowMs - pending.lastCheckpointMs <= 180_000) {
      activePumpSession = {
        dbId: pending.dbId,
        startedAtMs: pending.startedAtMs,
        startedAtStr: pending.startedAtStr,
        lastOnlineRunMs: nowMs,
        lastCheckpointAtMs: nowMs,
        openingPromise: null
      };
      lastKnownStartedAt = pending.startedAtStr;
      return;
    } else {
      closePendingResumeSessionInDb(pending);
    }
  }

  const effectiveRunning = Boolean(isOnlineNow && isPumpRunningNow);

  if (effectiveRunning) {
    if (!activePumpSession) {
      // Rising edge: STOP -> RUN (start new accurate 1-second session)
      const startedAtStr = formatWibStamp(syncedTs);
      const session: ActivePumpSession = {
        dbId: null,
        startedAtMs: nowMs,
        startedAtStr,
        lastOnlineRunMs: nowMs,
        lastCheckpointAtMs: nowMs,
        openingPromise: null
      };
      activePumpSession = session;
      lastKnownStartedAt = startedAtStr;

      const pool = getPostgresPool();
      session.openingPromise = pool
        .query(
          `INSERT INTO water_pump_run_sessions (pump_id, started_at, ended_at, duration_seconds, source)
           VALUES ($1, $2::timestamp, NULL, 0, 'live_1s')
           RETURNING id`,
          [WATER_DW3_PUMP_ID, startedAtStr]
        )
        .then((res) => {
          const id = res.rows[0]?.id ? Number(res.rows[0].id) : null;
          session.dbId = id;
          return id;
        })
        .catch(() => null);
    } else {
      // Ongoing RUN: update last seen online running timestamp & checkpoint every 15s
      activePumpSession.lastOnlineRunMs = nowMs;
      if (activePumpSession.dbId !== null && nowMs - activePumpSession.lastCheckpointAtMs >= 15_000) {
        activePumpSession.lastCheckpointAtMs = nowMs;
        const durSec = Number(Math.max(0, (nowMs - activePumpSession.startedAtMs) / 1000).toFixed(2));
        const sid = activePumpSession.dbId;
        getPostgresPool()
          .query(
            `UPDATE water_pump_run_sessions
             SET duration_seconds = $1
             WHERE id = $2 AND ended_at IS NULL`,
            [durSec, sid]
          )
          .catch(() => {});
      }
    }
  } else if (activePumpSession) {
    // Falling edge: RUN -> STOP (or offline > 3.5s) — close session accurately
    const closed = activePumpSession;
    activePumpSession = null;

    // If comms dropped offline, end at last confirmed online running second (never count offline time)
    const endMs = isOnlineNow ? nowMs : Math.max(closed.startedAtMs, closed.lastOnlineRunMs);
    const endStr = formatWibStamp(new Date(endMs));
    const durSec = Number(Math.max(0, (endMs - closed.startedAtMs) / 1000).toFixed(2));

    // Fold immediately into in-memory base accumulators so next 1s tick stays seamlessly monotonic
    const todayStartMs = wibDayStartEpochMs(cal.todayIso);
    const todayEndMs = todayStartMs + 86400 * 1000;
    const monthStartMs = wibMonthStartEpochMs(cal.thisMonthStart.slice(0, 7));
    const nextMonthY = cal.m === 12 ? cal.y + 1 : cal.y;
    const nextMonthM = cal.m === 12 ? 1 : cal.m + 1;
    const monthEndMs = new Date(`${nextMonthY}-${String(nextMonthM).padStart(2, "0")}-01T00:00:00+07:00`).getTime();

    if (trackedBaseDateIso === cal.todayIso) {
      const ovToday = computeOverlapSeconds(closed.startedAtMs, endMs, todayStartMs, todayEndMs);
      if (ovToday > 0) {
        completedTodaySeconds += ovToday;
        completedTodayCycles += 1;
      }
    }
    if (trackedBaseMonthIso === cal.thisMonthStart.slice(0, 7)) {
      completedMonthSeconds += computeOverlapSeconds(closed.startedAtMs, endMs, monthStartMs, monthEndMs);
    }
    completedTotalSeconds += durSec;
    lastKnownStoppedAt = endStr;

    const finalizeDb = async () => {
      try {
        const dbId = closed.dbId ?? (closed.openingPromise ? await closed.openingPromise : null);
        if (dbId !== null) {
          await getPostgresPool().query(
            `UPDATE water_pump_run_sessions
             SET ended_at = $1::timestamp, duration_seconds = $2
             WHERE id = $3`,
            [endStr, durSec, dbId]
          );
        }
        await refreshCompletedRunHoursBase(syncedTs);
      } catch {
        // non-fatal
      }
    };
    void finalizeDb();
  }
}

/**
 * Queries exact daily DW-3 Pump Run Hours for every calendar day of `targetMonthIso` (`YYYY-MM`),
 * splitting cross-midnight sessions to the second and merging live in-progress runtime for today.
 */
async function queryDw3MonthlyRunHours(
  targetMonthIso: string,
  dailyKwhMap: Map<string, number>
): Promise<WaterPm293MonthlyRunHours> {
  const pool = getPostgresPool();
  const nowDate = new Date();
  const nowMs = nowDate.getTime();
  const cal = getWibCalendar(nowDate);
  const [yrStr, moStr] = targetMonthIso.split("-");
  const yr = Number(yrStr);
  const mo = Number(moStr);
  const daysInMonth = new Date(Date.UTC(yr, mo, 0)).getUTCDate();
  const pad = (n: number) => String(n).padStart(2, "0");
  const monthStartStr = `${targetMonthIso}-01 00:00:00`;
  const monthEndStr = `${targetMonthIso}-${pad(daysInMonth)} 23:59:59`;
  const monthStartMs = wibDayStartEpochMs(`${targetMonthIso}-01`);
  const monthEndMs = wibDayStartEpochMs(`${targetMonthIso}-${pad(daysInMonth)}`) + 86400 * 1000;

  const [sessionsRes, coverageRes] = await Promise.all([
    pool.query(
      `SELECT
         id,
         to_char(started_at, 'YYYY-MM-DD HH24:MI:SS') AS started_str,
         to_char(ended_at, 'YYYY-MM-DD HH24:MI:SS') AS ended_str,
         duration_seconds::float AS duration_seconds
       FROM water_pump_run_sessions
       WHERE pump_id = $1
         AND started_at <= $3::timestamp
         AND COALESCE(ended_at, $4::timestamp) >= $2::timestamp
       ORDER BY started_at ASC`,
      [WATER_DW3_PUMP_ID, monthStartStr, monthEndStr, formatWibStamp(nowDate)]
    ),
    pool
      .query(
        `SELECT MIN(d) AS min_date FROM (
           SELECT MIN(started_at::date) AS d FROM water_pump_run_sessions WHERE pump_id = $1
           UNION ALL
           SELECT MIN(t_stamp::date) AS d FROM electric_pm_telemetry_minute WHERE UPPER(pm_id) = $2
         ) s`,
        [WATER_DW3_PUMP_ID, WATER_PM293_ID]
      )
      .catch(() => ({ rows: [{ min_date: null }] }))
  ]);

  let earliestCoverageIso: string | null = null;
  if (coverageRes.rows[0]?.min_date) {
    const raw = coverageRes.rows[0].min_date;
    earliestCoverageIso = raw instanceof Date ? raw.toISOString().slice(0, 10) : String(raw).slice(0, 10);
  }

  const daySeconds = new Array<number>(daysInMonth).fill(0);
  const dayCycles = new Array<number>(daysInMonth).fill(0);

  const accumulateSegment = (segStartMs: number, segEndMs: number) => {
    if (!Number.isFinite(segStartMs) || !Number.isFinite(segEndMs) || segEndMs <= segStartMs) return;
    const clippedStart = Math.max(segStartMs, monthStartMs);
    const clippedEnd = Math.min(segEndMs, monthEndMs);
    if (clippedEnd <= clippedStart) return;

    const firstDayIdx = Math.max(0, Math.floor((clippedStart - monthStartMs) / (86400 * 1000)));
    const lastDayIdx = Math.min(daysInMonth - 1, Math.floor((clippedEnd - 1 - monthStartMs) / (86400 * 1000)));
    for (let dIdx = firstDayIdx; dIdx <= lastDayIdx; dIdx++) {
      const dStart = monthStartMs + dIdx * 86400 * 1000;
      const dEnd = dStart + 86400 * 1000;
      const ov = computeOverlapSeconds(clippedStart, clippedEnd, dStart, dEnd);
      if (ov > 0) {
        daySeconds[dIdx] += ov;
        dayCycles[dIdx] += 1;
      }
    }
  };

  for (const r of sessionsRes.rows) {
    // Skip open DB row that matches our live in-memory active session (we fold exact live seconds below)
    if (!r.ended_str) {
      if (activePumpSession && (activePumpSession.dbId === Number(r.id) || activePumpSession.startedAtStr === r.started_str)) {
        continue;
      }
      const sMs = wibStampToEpochMs(r.started_str);
      const dur = Math.max(0, toNum(r.duration_seconds) ?? 0);
      accumulateSegment(sMs, sMs + dur * 1000);
      continue;
    }
    const sMs = wibStampToEpochMs(r.started_str);
    const eMs = wibStampToEpochMs(r.ended_str);
    accumulateSegment(sMs, eMs);
  }

  // Merge live ongoing session directly down to the exact current second
  if (activePumpSession) {
    accumulateSegment(activePumpSession.startedAtMs, nowMs);
  }

  const monthNamesId = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
  const moLabel = monthNamesId[mo - 1] || moStr;

  const days: WaterPm293DailyRunHoursPoint[] = [];
  let totalMonthSeconds = 0;
  let totalMonthCycles = 0;
  let activeDaysCount = 0;

  for (let d = 1; d <= daysInMonth; d++) {
    const dd = pad(d);
    const dateIso = `${targetMonthIso}-${dd}`;
    const isToday = dateIso === cal.todayIso;
    const isFuture = dateIso > cal.todayIso;
    const sec = daySeconds[d - 1];
    const cyc = dayCycles[d - 1];
    const isCovered =
      !isFuture &&
      (sec > 0 ||
        isToday ||
        (earliestCoverageIso !== null && dateIso >= earliestCoverageIso));

    const runHours = isCovered ? Number((sec / 3600).toFixed(2)) : null;
    if (isCovered) {
      totalMonthSeconds += sec;
      totalMonthCycles += cyc;
      activeDaysCount += 1;
    }

    days.push({
      date: dateIso,
      dayLabel: dd,
      fullLabel: `${dd} ${moLabel} ${yrStr}`,
      runHours,
      runSeconds: isCovered ? Math.round(sec) : 0,
      cycles: isCovered ? cyc : 0,
      energyKwh: isCovered && dailyKwhMap.has(dateIso) ? Number(dailyKwhMap.get(dateIso)!.toFixed(2)) : null,
      isToday,
      hasData: isCovered
    });
  }

  const totalMonthHours = Number((totalMonthSeconds / 3600).toFixed(2));
  const avgDailyHours = activeDaysCount > 0 ? Number((totalMonthHours / activeDaysCount).toFixed(2)) : null;

  return {
    month: targetMonthIso,
    daysInMonth,
    days,
    totalMonthHours,
    totalMonthSeconds: Math.round(totalMonthSeconds),
    totalMonthCycles,
    avgDailyHours,
    activeDaysCount,
    hasData: activeDaysCount > 0
  };
}

/**
 * Called directly by scheduler.ts on every 1-second EW22 poll cycle.
 * Keeps PM293 synchronized to the exact 1-second cadence with ZERO extra HTTP requests and ZERO conflicts.
 */
export function updateAndBroadcastWaterPm293Live(ew22Records: any[], syncedTs: Date): void {
  const pmRec = Array.isArray(ew22Records)
    ? ew22Records.find((r) => String(r?.pm_id || "").toUpperCase().trim() === WATER_PM293_ID)
    : null;

  const nowMs = syncedTs.getTime();
  if (pmRec) {
    const normalized = normalizePm293RawRecord(pmRec, syncedTs);
    if (normalized.online) {
      lastLiveSuccessMs = Date.now();
      latestWaterPm293Live = normalized;
    } else if (Date.now() - lastLiveSuccessMs > 3500) {
      latestWaterPm293Live = normalized;
    } else {
      latestWaterPm293Live = {
        ...latestWaterPm293Live,
        ts: nowMs,
        wibTimestamp: formatWibStamp(syncedTs)
      };
    }
  } else if (Date.now() - lastLiveSuccessMs > 3500) {
    latestWaterPm293Live = {
      ...latestWaterPm293Live,
      online: false,
      pumpRunning: false,
      ts: nowMs,
      wibTimestamp: formatWibStamp(syncedTs)
    };
  }

  // Trigger 1-second accurate DW-3 Pump Run Hours tracking from live status
  trackDw3PumpRunHoursTick(latestWaterPm293Live.online, latestWaterPm293Live.pumpRunning, syncedTs);
  latestWaterPm293Live = {
    ...latestWaterPm293Live,
    runHours: buildLiveRunHoursSnapshot(syncedTs)
  };

  getSocketServer()?.emit("water:pm293_live", latestWaterPm293Live);
}

export function getLatestWaterPm293Live(): WaterPm293LivePayload {
  return {
    ...latestWaterPm293Live,
    runHours: buildLiveRunHoursSnapshot(new Date())
  };
}

async function fetchConfiguredElectricityTariffs(): Promise<{
  wbpRate: number;
  lwbpRate: number;
  tariffs: ElectricityTariff[];
}> {
  try {
    const pool = getPostgresPool();
    const res = await pool.query(`SELECT value FROM global_configs WHERE key = 'utility' LIMIT 1`);
    const cfg = res.rows[0]?.value;
    if (cfg && typeof cfg === "object") {
      const wbpRate = Number(cfg.wbpRate) > 0 ? Number(cfg.wbpRate) : DEFAULT_WBP_RATE;
      const lwbpRate = Number(cfg.lwbpRate) > 0 ? Number(cfg.lwbpRate) : DEFAULT_LWBP_RATE;
      const tariffs: ElectricityTariff[] =
        Array.isArray(cfg.electricityTariffs) && cfg.electricityTariffs.length > 0
          ? cfg.electricityTariffs
          : [{ validFrom: "2026-01", wbpRate, lwbpRate }];
      return { wbpRate, lwbpRate, tariffs };
    }
  } catch {
    // fall through to defaults
  }
  return {
    wbpRate: DEFAULT_WBP_RATE,
    lwbpRate: DEFAULT_LWBP_RATE,
    tariffs: [{ validFrom: "2026-01", wbpRate: DEFAULT_WBP_RATE, lwbpRate: DEFAULT_LWBP_RATE }]
  };
}

interface Pm293HourlyRow {
  dateStr: string;
  monthStr: string;
  hour: number;
  kwh: number;
  avgKw: number | null;
  voltAb: number | null;
  voltBc: number | null;
  voltCa: number | null;
  voltAn: number | null;
  voltBn: number | null;
  voltCn: number | null;
  firstE: number | null;
  lastE: number | null;
}

/**
 * Fetches deduplicated Standar A hourly energy deltas (kWh) and normalized average kW for PM293
 * across [startTs, endTs] WIB from electric_pm_telemetry + electric_pm_telemetry_minute.
 * - Uses minute table priority at exact :00:00 overlap (no double-counting).
 * - Hourly kWh = next_hour_first_e - this_hour_first_e for consecutive hours, or last_e - first_e for the latest/open hour.
 * - For today's current in-progress hour, incorporates live PM293 activeEnergyKwh so totals stay real-time accurate.
 */
async function queryPm293HourlySeries(startIsoDate: string, endIsoDate: string): Promise<Pm293HourlyRow[]> {
  const pool = getPostgresPool();
  const cal = getWibCalendar(new Date());

  const res = await pool.query(
    `
    WITH raw_union AS (
      SELECT 2 AS src_prio, t_stamp,
             active_energy::float AS active_energy,
             active_power_total::float AS active_power_total,
             apparent_power_total::float AS apparent_power_total,
             volt_ab::float AS volt_ab, volt_bc::float AS volt_bc, volt_ca::float AS volt_ca, volt_ll::float AS volt_ll,
             volt_an::float AS volt_an, volt_bn::float AS volt_bn, volt_cn::float AS volt_cn,
             current_a::float AS current_a, current_b::float AS current_b, current_c::float AS current_c
      FROM electric_pm_telemetry
      WHERE UPPER(pm_id) = $1
        AND t_stamp >= $2::timestamp
        AND t_stamp <= ($3::timestamp + INTERVAL '2 hours')
        AND status IS NOT FALSE
        AND (active_energy IS NOT NULL OR active_power_total IS NOT NULL OR volt_ll IS NOT NULL)
      UNION ALL
      SELECT 1 AS src_prio, t_stamp,
             active_energy::float AS active_energy,
             active_power_total::float AS active_power_total,
             apparent_power_total::float AS apparent_power_total,
             volt_ab::float AS volt_ab, volt_bc::float AS volt_bc, volt_ca::float AS volt_ca, volt_ll::float AS volt_ll,
             volt_an::float AS volt_an, volt_bn::float AS volt_bn, volt_cn::float AS volt_cn,
             current_a::float AS current_a, current_b::float AS current_b, current_c::float AS current_c
      FROM electric_pm_telemetry_minute
      WHERE UPPER(pm_id) = $1
        AND t_stamp >= $2::timestamp
        AND t_stamp <= ($3::timestamp + INTERVAL '2 hours')
        AND status IS NOT FALSE
        AND (active_energy IS NOT NULL OR active_power_total IS NOT NULL OR volt_ll IS NOT NULL)
    ),
    dedup AS (
      SELECT DISTINCT ON (t_stamp) *
      FROM raw_union
      ORDER BY t_stamp ASC, src_prio ASC
    ),
    hourly AS (
      SELECT
        date_trunc('hour', t_stamp) AS h_bucket,
        to_char(date_trunc('hour', t_stamp), 'YYYY-MM-DD') AS date_str,
        to_char(date_trunc('hour', t_stamp), 'YYYY-MM') AS month_str,
        EXTRACT(HOUR FROM date_trunc('hour', t_stamp))::int AS hr,
        (ARRAY_AGG(active_energy ORDER BY t_stamp ASC) FILTER (WHERE active_energy IS NOT NULL AND active_energy > 0))[1] AS first_e,
        (ARRAY_AGG(active_energy ORDER BY t_stamp DESC) FILTER (WHERE active_energy IS NOT NULL AND active_energy > 0))[1] AS last_e,
        AVG(active_power_total) AS avg_p_raw,
        MAX(active_power_total) AS max_p_raw,
        MAX(apparent_power_total) AS max_s_raw,
        AVG(volt_ll) AS avg_vll,
        AVG((COALESCE(current_a, 0) + COALESCE(current_b, 0) + COALESCE(current_c, 0)) / 3.0) AS avg_i,
        AVG(volt_ab) AS volt_ab,
        AVG(volt_bc) AS volt_bc,
        AVG(volt_ca) AS volt_ca,
        AVG(volt_an) AS volt_an,
        AVG(volt_bn) AS volt_bn,
        AVG(volt_cn) AS volt_cn
      FROM dedup
      GROUP BY date_trunc('hour', t_stamp)
    ),
    with_lead AS (
      SELECT
        *,
        LEAD(first_e) OVER (ORDER BY h_bucket) AS next_first_e,
        LEAD(h_bucket) OVER (ORDER BY h_bucket) AS next_bucket
      FROM hourly
    )
    SELECT *
    FROM with_lead
    WHERE h_bucket >= $2::timestamp
      AND h_bucket <= $3::timestamp
    ORDER BY h_bucket ASC
    `,
    [WATER_PM293_ID, `${startIsoDate} 00:00:00`, `${endIsoDate} 23:59:59`]
  );

  const live = getLatestWaterPm293Live();
  const rows: Pm293HourlyRow[] = [];

  for (const r of res.rows) {
    const dateStr = String(r.date_str);
    const monthStr = String(r.month_str);
    const hr = Number(r.hr);
    const firstE = toNum(r.first_e);
    let lastE = toNum(r.last_e);
    const nextFirstE = toNum(r.next_first_e);

    // Check if next_bucket is strictly +1 hour
    const isConsecutiveNext =
      r.next_bucket && r.h_bucket && new Date(r.next_bucket).getTime() - new Date(r.h_bucket).getTime() === 3600 * 1000;

    // For current WIB hour, incorporate live counter reading if ahead of latest minute bucket
    const isCurrentHour = dateStr === cal.todayIso && hr === cal.hr;
    if (isCurrentHour && live.online && live.activeEnergyKwh !== null) {
      if (lastE === null || live.activeEnergyKwh > lastE) {
        lastE = live.activeEnergyKwh;
      }
    }

    let deltaKwh = 0;
    if (firstE !== null) {
      if (isConsecutiveNext && nextFirstE !== null && nextFirstE >= firstE && nextFirstE - firstE <= 150) {
        deltaKwh = nextFirstE - firstE;
      } else if (lastE !== null && lastE >= firstE && lastE - firstE <= 150) {
        deltaKwh = lastE - firstE;
      }
    }

    const avgPRaw = toNum(r.avg_p_raw);
    const avgKw = avgPRaw !== null ? Number(avgPRaw.toFixed(2)) : null;

    rows.push({
      dateStr,
      monthStr,
      hour: hr,
      kwh: Number(Math.max(0, deltaKwh).toFixed(3)),
      avgKw,
      voltAb: toNum(r.volt_ab) !== null ? Number(toNum(r.volt_ab)!.toFixed(2)) : null,
      voltBc: toNum(r.volt_bc) !== null ? Number(toNum(r.volt_bc)!.toFixed(2)) : null,
      voltCa: toNum(r.volt_ca) !== null ? Number(toNum(r.volt_ca)!.toFixed(2)) : null,
      voltAn: toNum(r.volt_an) !== null ? Number(toNum(r.volt_an)!.toFixed(2)) : null,
      voltBn: toNum(r.volt_bn) !== null ? Number(toNum(r.volt_bn)!.toFixed(2)) : null,
      voltCn: toNum(r.volt_cn) !== null ? Number(toNum(r.volt_cn)!.toFixed(2)) : null,
      firstE,
      lastE
    });
  }

  return rows;
}

function aggregateEnergyRows(
  rows: Pm293HourlyRow[],
  tariffs: ElectricityTariff[]
): WaterPm293PeriodEnergy {
  if (rows.length === 0) {
    return { kwh: 0, wbpKwh: 0, lwbpKwh: 0, costRp: 0, hasData: false };
  }
  let totalKwh = 0;
  let wbpKwh = 0;
  let lwbpKwh = 0;
  let totalCost = 0;
  for (const r of rows) {
    const rate = getTariffForDate(r.dateStr, tariffs);
    const isWbp = r.hour >= 17 && r.hour <= 21;
    totalKwh += r.kwh;
    if (isWbp) {
      wbpKwh += r.kwh;
      totalCost += r.kwh * rate.wbpRate;
    } else {
      lwbpKwh += r.kwh;
      totalCost += r.kwh * rate.lwbpRate;
    }
  }
  return {
    kwh: Number(totalKwh.toFixed(2)),
    wbpKwh: Number(wbpKwh.toFixed(2)),
    lwbpKwh: Number(lwbpKwh.toFixed(2)),
    costRp: Math.round(totalCost),
    hasData: true
  };
}

/**
 * Returns synchronized PM293 live snapshot, period energy/costs (Today/Yesterday/ThisMonth/LastMonth/ThisYear),
 * plus daily (last 30 days) and monthly (Jan-Dec) kWh maps for EnPI / SEC calculations.
 */
export async function getWaterPm293AnalyticsBundle(targetYearStr?: string): Promise<{
  summary: WaterPm293Summary;
  dailyKwhMap: Map<string, number>;
  monthlyKwhMap: Map<number, number>;
  hourlyKwhMap: Map<string, number>; // key: "YYYY-MM-DD HH"
  firstRecordedMinuteTs: string | null; // "YYYY-MM-DD HH:MM:SS" WIB
}> {
  const cal = getWibCalendar(new Date());
  const targetYear = targetYearStr && /^\d{4}$/.test(targetYearStr) ? targetYearStr : String(cal.y);

  // Earliest start needed: min(targetYear-01-01, lastMonthStart, today - 31 days)
  const d31 = new Date(getWibObj(new Date()).getTime() - 31 * 86400 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  const thirtyOneDaysAgo = `${d31.getUTCFullYear()}-${pad(d31.getUTCMonth() + 1)}-${pad(d31.getUTCDate())}`;
  const candidatesStart = [`${targetYear}-01-01`, cal.lastMonthStart, cal.yearStart, thirtyOneDaysAgo].sort();
  const minStart = candidatesStart[0];
  const maxEnd = targetYear > String(cal.y) ? `${targetYear}-12-31` : cal.todayIso;

  const [{ wbpRate, lwbpRate, tariffs }, hourlyRows, firstTsRes] = await Promise.all([
    fetchConfiguredElectricityTariffs(),
    queryPm293HourlySeries(minStart, maxEnd),
    getPostgresPool()
      .query(
        `SELECT to_char(MIN(t_stamp), 'YYYY-MM-DD HH24:MI:SS') AS min_ts
         FROM (
           SELECT MIN(t_stamp) AS t_stamp FROM electric_pm_telemetry_minute WHERE UPPER(pm_id) = $1 AND active_energy IS NOT NULL
           UNION ALL
           SELECT MIN(t_stamp) AS t_stamp FROM electric_pm_telemetry WHERE UPPER(pm_id) = $1 AND active_energy IS NOT NULL
         ) s`,
        [WATER_PM293_ID]
      )
      .catch(() => ({ rows: [{ min_ts: null }] }))
  ]);

  const firstRecordedMinuteTs: string | null = firstTsRes.rows[0]?.min_ts ? String(firstTsRes.rows[0].min_ts) : null;

  const todayRows = hourlyRows.filter((r) => r.dateStr === cal.todayIso);
  const yestRows = hourlyRows.filter((r) => r.dateStr === cal.yesterdayIso);
  const thisMonthPrefix = cal.thisMonthStart.slice(0, 7);
  const lastMonthPrefix = cal.lastMonthStart.slice(0, 7);
  const thisMonthRows = hourlyRows.filter((r) => r.monthStr === thisMonthPrefix);
  const lastMonthRows = hourlyRows.filter((r) => r.monthStr === lastMonthPrefix);
  const thisYearRows = hourlyRows.filter((r) => r.dateStr.startsWith(`${cal.y}-`));

  const dailyKwhMap = new Map<string, number>();
  const monthlyKwhMap = new Map<number, number>();
  const hourlyKwhMap = new Map<string, number>();
  for (const r of hourlyRows) {
    const hrKey = `${r.dateStr} ${String(r.hour).padStart(2, "0")}`;
    hourlyKwhMap.set(hrKey, Number(((hourlyKwhMap.get(hrKey) ?? 0) + r.kwh).toFixed(3)));
    dailyKwhMap.set(r.dateStr, Number(((dailyKwhMap.get(r.dateStr) ?? 0) + r.kwh).toFixed(3)));
    if (r.dateStr.startsWith(`${targetYear}-`)) {
      const mo = Number(r.monthStr.slice(5, 7));
      if (mo >= 1 && mo <= 12) {
        monthlyKwhMap.set(mo, Number(((monthlyKwhMap.get(mo) ?? 0) + r.kwh).toFixed(3)));
      }
    }
  }

  // Ensure live snapshot reflects DB if backend just restarted before first EW22 poll
  if (!runHoursInitialized) {
    await initWaterPm293RunHoursTracker();
  }
  let live = getLatestWaterPm293Live();
  if (!live.online && Date.now() - lastLiveSuccessMs > 15_000) {
    try {
      const pool = getPostgresPool();
      const latestDb = await pool.query(
        `SELECT * FROM electric_pm_telemetry_minute
         WHERE UPPER(pm_id) = $1
           AND t_stamp >= (NOW() AT TIME ZONE 'Asia/Jakarta') - INTERVAL '3 minutes'
         ORDER BY t_stamp DESC LIMIT 1`,
        [WATER_PM293_ID]
      );
      if (latestDb.rows[0]) {
        live = {
          ...normalizePm293RawRecord(latestDb.rows[0], new Date()),
          runHours: buildLiveRunHoursSnapshot(new Date())
        };
      }
    } catch {
      // ignore fallback error
    }
  }

  const todayTariff = getTariffForDate(cal.todayIso, tariffs);

  return {
    summary: {
      live,
      tariffs: {
        wbpRate: todayTariff.wbpRate || wbpRate,
        lwbpRate: todayTariff.lwbpRate || lwbpRate
      },
      periods: {
        today: aggregateEnergyRows(todayRows, tariffs),
        yesterday: aggregateEnergyRows(yestRows, tariffs),
        thisMonth: aggregateEnergyRows(thisMonthRows, tariffs),
        lastMonth: aggregateEnergyRows(lastMonthRows, tariffs),
        thisYear: aggregateEnergyRows(thisYearRows, tariffs)
      }
    },
    dailyKwhMap,
    monthlyKwhMap,
    hourlyKwhMap,
    firstRecordedMinuteTs
  };
}

/**
 * Full payload for Water Energy & Power Quality (/air/energy) page — 100% live & DB-accurate PM293 data,
 * including daily DW-3 pump run hours for the selected 1-month range.
 */
export async function getWaterEnergyOverview(targetMonthIso?: string): Promise<WaterEnergyOverviewPayload> {
  const pool = getPostgresPool();
  const cal = getWibCalendar(new Date());
  const resolvedMonth =
    targetMonthIso && /^\d{4}-\d{2}$/.test(targetMonthIso)
      ? targetMonthIso
      : cal.thisMonthStart.slice(0, 7);
  const resolvedYear = resolvedMonth.slice(0, 4);
  const nowMs = Date.now();
  const min24hWib = formatWibStamp(new Date(nowMs - 24 * 3600 * 1000));
  const maxNowWib = formatWibStamp(new Date(nowMs));

  const [{ summary, dailyKwhMap }, todayHourlyRows, minute24hRes] = await Promise.all([
    getWaterPm293AnalyticsBundle(resolvedYear),
    queryPm293HourlySeries(cal.todayIso, cal.todayIso),
    pool.query(
      `
      SELECT
        to_char(t_stamp, 'YYYY-MM-DD') AS date,
        to_char(t_stamp, 'HH24:MI') AS label,
        (extract(epoch from (t_stamp AT TIME ZONE 'Asia/Jakarta')) * 1000)::bigint AS ts,
        volt_ab::float AS volt_ab,
        volt_bc::float AS volt_bc,
        volt_ca::float AS volt_ca,
        volt_ll::float AS volt_ll,
        volt_an::float AS volt_rn,
        volt_bn::float AS volt_sn,
        volt_cn::float AS volt_tn,
        current_a::float AS current_a,
        current_b::float AS current_b,
        current_c::float AS current_c,
        active_power_total::float AS active_power_total,
        apparent_power_total::float AS apparent_power_total
      FROM electric_pm_telemetry_minute
      WHERE UPPER(pm_id) = $1
        AND t_stamp >= $2::timestamp
        AND t_stamp <= $3::timestamp
        AND status IS NOT FALSE
      ORDER BY t_stamp ASC
      `,
      [WATER_PM293_ID, min24hWib, maxNowWib]
    )
  ]);

  const dailyRunHours = await queryDw3MonthlyRunHours(resolvedMonth, dailyKwhMap);

  const minute24h: WaterPm293MinutePoint[] = minute24hRes.rows.map((r: any) => {
    const rawP = toNum(r.active_power_total);

    return {
      date: String(r.date),
      ts: Number(r.ts),
      label: String(r.label),
      volt_ab: toNum(r.volt_ab) !== null ? Number(toNum(r.volt_ab)!.toFixed(2)) : null,
      volt_bc: toNum(r.volt_bc) !== null ? Number(toNum(r.volt_bc)!.toFixed(2)) : null,
      volt_ca: toNum(r.volt_ca) !== null ? Number(toNum(r.volt_ca)!.toFixed(2)) : null,
      volt_rn: toNum(r.volt_rn) !== null ? Number(toNum(r.volt_rn)!.toFixed(2)) : null,
      volt_sn: toNum(r.volt_sn) !== null ? Number(toNum(r.volt_sn)!.toFixed(2)) : null,
      volt_tn: toNum(r.volt_tn) !== null ? Number(toNum(r.volt_tn)!.toFixed(2)) : null,
      active_power_total: rawP !== null ? Number(rawP.toFixed(2)) : null
    };
  });

  const byHour = new Map<number, Pm293HourlyRow>();
  for (const r of todayHourlyRows) {
    byHour.set(r.hour, r);
  }

  let runningCum = 0;
  const hourly24h: WaterPm293HourlyBarPoint[] = [];
  for (let hr = 0; hr < 24; hr++) {
    const lbl = `${String(hr).padStart(2, "0")}:00`;
    const isFuture = hr > cal.hr;
    const isWbp = hr >= 17 && hr <= 21;
    const rec = !isFuture ? byHour.get(hr) : undefined;
    const kwhVal = rec ? Number(rec.kwh.toFixed(2)) : null;
    if (kwhVal !== null && kwhVal > 0) {
      runningCum += kwhVal;
    }
    const rate = isWbp ? summary.tariffs.wbpRate : summary.tariffs.lwbpRate;
    const avgKw = !isFuture
      ? (rec?.avgKw ?? (hr === cal.hr && summary.live.online ? summary.live.activePowerKw : null))
      : null;

    hourly24h.push({
      hour: hr,
      label: lbl,
      fullLabel: `${cal.todayIso} • ${lbl} – ${String(hr).padStart(2, "0")}:59 WIB`,
      hourlyKwh: kwhVal,
      cumulativeKwh: !isFuture && (runningCum > 0 || kwhVal !== null) ? Number(runningCum.toFixed(2)) : null,
      avgKw,
      costRp: kwhVal !== null ? Math.round(kwhVal * rate) : null,
      isWbp,
      isCurrentHour: hr === cal.hr,
      voltAb: rec?.voltAb ?? null,
      voltBc: rec?.voltBc ?? null,
      voltCa: rec?.voltCa ?? null,
      voltAn: rec?.voltAn ?? null,
      voltBn: rec?.voltBn ?? null,
      voltCn: rec?.voltCn ?? null
    });
  }

  return {
    live: summary.live,
    tariffs: summary.tariffs,
    summary: {
      todayKwh: summary.periods.today.hasData ? summary.periods.today.kwh : null,
      todayCostRp: summary.periods.today.hasData ? summary.periods.today.costRp : null,
      monthKwh: summary.periods.thisMonth.hasData ? summary.periods.thisMonth.kwh : null,
      monthCostRp: summary.periods.thisMonth.hasData ? summary.periods.thisMonth.costRp : null,
      yesterdayKwh: summary.periods.yesterday.hasData ? summary.periods.yesterday.kwh : null,
      yearKwh: summary.periods.thisYear.hasData ? summary.periods.thisYear.kwh : null
    },
    minute24h,
    hourly24h,
    dailyRunHours,
    currentWibDate: cal.todayIso,
    currentWibHour: cal.hr
  };
}
