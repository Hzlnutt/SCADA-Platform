import { getPostgresPool } from "../database/postgres";
import { getSocketServer } from "./socket.manager";
import { getTariffForDate, type ElectricityTariff } from "../modules/analytics/electricity.analytics";

// =============================================================================
// Deep Well DW-3 Power Meter (PM293 on Ignition electric_ew22) Service
// - Receives 1-second live PM293 updates directly from scheduler.ts (ZERO duplicate HTTP calls, ZERO polling conflict)
// - Physics-verified W/VA/VAR -> kW/kVA/kVAR unit normalization (raw DB tables remain untouched)
// - Standar A hourly cumulative active_energy deltas + configured WBP/LWBP tariff costing
// - Feeds Water Overview (/air), Water Energy (/air/energy), and Water EnPI/EnB (/air/enpi)
// =============================================================================

export const WATER_PM293_ID = "PM293";
const DEFAULT_WBP_RATE = 1553.67;
const DEFAULT_LWBP_RATE = 1035.78;
const SQRT3 = Math.sqrt(3);

export interface WaterPm293LivePayload {
  pmId: string;
  groupId: string;
  online: boolean;
  ts: number;
  wibTimestamp: string;
  pumpRunning: boolean;
  powerUnitScale: number; // 0.001 if raw endpoint sends W/VA/VAR, 1 if kW/kVA/kVAR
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
  active_power_total: number | null; // Normalized kW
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
  currentWibDate: string;
  currentWibHour: number;
}

// Weidmuller PM293 on Ignition electric_ew22 sends power registers in W / VA / VAR (scale 0.001 -> kW/kVA/kVAR).
// Automatically re-verified against sqrt(3) * Vll * Iavg whenever pump is running so future Ignition scaling changes adapt seamlessly.
let detectedPm293PowerScale = 0.001;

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

/**
 * Resolves W/VA/VAR -> kW/kVA/kVAR scale factor for PM293 using 3-phase electrical physics:
 *   S_est (kVA) = sqrt(3) * V_LL * I_avg / 1000
 * If reported apparent or active power is > 100x S_est while pump is loaded (I_avg >= 5A),
 * register is definitively in Watts/VA/VAR (scale = 0.001).
 * If reported power matches S_est within 5x while loaded, register is already in kW/kVA/kVAR (scale = 1).
 */
export function resolvePm293PowerScale(params: {
  rawActive: number | null;
  rawApparent: number | null;
  voltLl: number | null;
  currentAvg: number | null;
}): number {
  const { rawActive, rawApparent, voltLl, currentAvg } = params;
  if (voltLl !== null && voltLl >= 100 && currentAvg !== null && currentAvg >= 5) {
    const estKva = (SQRT3 * voltLl * currentAvg) / 1000;
    const refVal = Math.max(Math.abs(rawApparent ?? 0), Math.abs(rawActive ?? 0));
    if (estKva > 0.5 && refVal > 0.1) {
      if (refVal > estKva * 100) {
        detectedPm293PowerScale = 0.001;
        return 0.001;
      }
      if (refVal < estKva * 5) {
        detectedPm293PowerScale = 1;
        return 1;
      }
    }
  }
  // High absolute magnitude fallback (a DW-3 pump is ~25-35 kW, never > 500 kW)
  if ((rawActive !== null && Math.abs(rawActive) > 500) || (rawApparent !== null && Math.abs(rawApparent) > 500)) {
    detectedPm293PowerScale = 0.001;
    return 0.001;
  }
  return detectedPm293PowerScale;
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

  const scale = resolvePm293PowerScale({
    rawActive,
    rawApparent,
    voltLl,
    currentAvg
  });

  const activePowerKw = rawActive !== null ? Number((rawActive * scale).toFixed(3)) : null;
  const reactivePowerKvar = rawReactive !== null ? Number((rawReactive * scale).toFixed(3)) : null;
  const apparentPowerKva = rawApparent !== null ? Number((rawApparent * scale).toFixed(3)) : null;

  const hasAnyValidReading =
    voltLl !== null ||
    currentAvg !== null ||
    activePowerKw !== null ||
    toNum(rec?.active_energy) !== null;

  const online = Boolean(isOnline && hasAnyValidReading);
  const pumpRunning = Boolean(
    online && ((activePowerKw !== null && activePowerKw >= 0.5) || (currentAvg !== null && currentAvg >= 1.5))
  );

  return {
    pmId: WATER_PM293_ID,
    groupId: "ew22",
    online,
    ts: nowMs,
    wibTimestamp: formatWibStamp(tsDate),
    pumpRunning,
    powerUnitScale: scale,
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
  powerUnitScale: 0.001,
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

  getSocketServer()?.emit("water:pm293_live", latestWaterPm293Live);
}

export function getLatestWaterPm293Live(): WaterPm293LivePayload {
  return latestWaterPm293Live;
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
    const scale = resolvePm293PowerScale({
      rawActive: toNum(r.max_p_raw) ?? avgPRaw,
      rawApparent: toNum(r.max_s_raw),
      voltLl: toNum(r.avg_vll),
      currentAvg: toNum(r.avg_i)
    });
    const avgKw = avgPRaw !== null ? Number((avgPRaw * scale).toFixed(2)) : null;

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
        live = normalizePm293RawRecord(latestDb.rows[0], new Date());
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
 * Full payload for Water Energy & Power Quality (/air/energy) page — 100% live & DB-accurate PM293 data.
 */
export async function getWaterEnergyOverview(): Promise<WaterEnergyOverviewPayload> {
  const pool = getPostgresPool();
  const cal = getWibCalendar(new Date());
  const nowMs = Date.now();
  const min24hWib = formatWibStamp(new Date(nowMs - 24 * 3600 * 1000));
  const maxNowWib = formatWibStamp(new Date(nowMs));

  const [{ summary }, todayHourlyRows, minute24hRes] = await Promise.all([
    getWaterPm293AnalyticsBundle(String(cal.y)),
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

  const minute24h: WaterPm293MinutePoint[] = minute24hRes.rows.map((r: any) => {
    const rawP = toNum(r.active_power_total);
    const rawS = toNum(r.apparent_power_total);
    const vll = toNum(r.volt_ll);
    const iAvg = avgValid([toNum(r.current_a), toNum(r.current_b), toNum(r.current_c)]);
    const scale = resolvePm293PowerScale({ rawActive: rawP, rawApparent: rawS, voltLl: vll, currentAvg: iAvg });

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
      active_power_total: rawP !== null ? Number((rawP * scale).toFixed(2)) : null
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
    currentWibDate: cal.todayIso,
    currentWibHour: cal.hr
  };
}
