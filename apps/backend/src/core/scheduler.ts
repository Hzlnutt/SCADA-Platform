import { env } from "../config/env.config";
import { buildWebdevRequest, isWebdevUnauthorizedResponse } from "../config/webdev-tokens.config";
import { logger } from "../config/logger.config";
import {
  rollupHistorianHour,
  rollupTelemetryMinute
} from "../modules/historian/historian.rollup";
import { getPostgresPool } from "../database/postgres";
import { getSocketServer, TELEMETRY_ALL_ROOM, telemetryTagRoom, updateTelemetryCache } from "../services/socket.manager";
import {
  fetchPowerFactor,
  setLatestPowerFactor
} from "../modules/analytics/electricity.analytics";
import { setLatestSolarLiveState, getLatestSolarLiveState, SolarLiveState } from "../modules/analytics/solar.analytics";
import { clearElectricityAnalyticsCache, clearSolarAnalyticsCache } from "../modules/analytics/analytics.controller";
import {
  isKnownCatalogPm,
  refreshDynamicPmCatalog,
  resolvePmMeta
} from "../modules/pm-health/pm-health.catalog";
import { updateAndBroadcastWaterPm293Live } from "../services/water-pm293.service";
import {
  extractJumoBatchNumberFromRaw,
  parseJumoPiecesAndLot,
  recordMachineProcessTick
} from "../modules/telemetry/process-duration.service";
import {
  GAS_PB_BAR,
  GAS_TB_C,
  GAS_K_COEFF,
  GAS_M3_TO_SCF,
  DEFAULT_GAS_GHV,
  computeGasKFactor,
  computeGasCorrectionFactor,
  computeGasMmbtuPerVb,
  computeGasMmbtu
} from "../utils/gasFormula";

export {
  GAS_PB_BAR,
  GAS_TB_C,
  GAS_K_COEFF,
  GAS_M3_TO_SCF,
  DEFAULT_GAS_GHV,
  computeGasKFactor,
  computeGasCorrectionFactor,
  computeGasMmbtuPerVb,
  computeGasMmbtu
};


import { recordEquipmentRunTick } from "../modules/telemetry/running-hours.service";
import { ingestTelemetry } from "../modules/telemetry/telemetry.service";
import { ingestAlarmEvents } from "../modules/alarms/alarms.service";
import { publishAlarmEvents } from "../services/alarms.publisher";

let lastElectricitySignature: string | null = null;
let pollingInterval: NodeJS.Timeout | null = null;
let pfPollingInterval: NodeJS.Timeout | null = null;

let incomingElectricityPollingInterval: NodeJS.Timeout | null = null;
let incomingElectricityRollupInterval: NodeJS.Timeout | null = null;
let isElectricityRollupRunning = false;
let hasCompletedInitialHourlyAvgSync = false;
// Historical pre-fix PM register windows ended on 2026-12-05 12:56 WIB;
// never mutate pre-2026-12-06 rows in PostgreSQL during hourly-average finalization.
const HOURLY_AVG_FINALIZE_MIN_TS = "2026-12-06 00:00:00";

export interface HvacRetainLiveState {
  PLC1_AHU1_Utl: {
    Connected?: boolean;
    ACT_RTx_1A?: number;
    ACT_RHx_1A?: number;
    ACT_RTx_1B?: number;
    ACT_RHx_1B?: number;
    ACT_RATx_1?: number;
    ACT_RAHx_1?: number;
    ACT_SF01_CAP?: number;
    ACT_SF01_SPD?: number;
    ACT_SF01_CUR?: number;
    ACT_EH01_CAP?: number;
    xIND_RUN_SF01?: boolean;
    xIND_RUN_EH01?: boolean;
    xIND_RUN_HF01?: boolean;
    xIND_RUN_HP?: boolean;
  };
  PLC2_AHU2: {
    Connected?: boolean;
    ACT_RTx_2A?: number;
    ACT_RHx_2A?: number;
    ACT_RTx_2B?: number;
    ACT_RHx_2B?: number;
    ACT_RATx_2?: number;
    ACT_RAHx_2?: number;
    ACT_SF02_CAP?: number;
    ACT_SF02A_SPD?: number;
    ACT_SF02B_SPD?: number;
    ACT_SF02B_CUR?: number;
    ACT_EH02_CAP?: number;
    xIND_RUN_SF02A?: boolean;
    xIND_RUN_SF02B?: boolean;
    xIND_RUN_EH02?: boolean;
    xIND_RUN_CU02A?: boolean;
    xIND_RUN_CU02B?: boolean;
    xIND_RUN_HF02?: boolean;
  };
  PLC2_AHU3: {
    Connected?: boolean;
    ACT_RTx_3A?: number;
    ACT_RTx_3B?: number;
  };
  t_stamp?: Date | string;
}

let latestHvacRetainLiveState: HvacRetainLiveState = {
  PLC1_AHU1_Utl: {
    Connected: true,
    ACT_RTx_1A: 40.46875,
    xIND_RUN_EH01: true,
    ACT_RTx_1B: 40.40625,
    ACT_SF01_CAP: 90,
    ACT_RHx_1B: 74.875,
    ACT_RHx_1A: 76.8125,
    ACT_EH01_CAP: 30,
    xIND_RUN_HP: true,
    ACT_SF01_CUR: 1.87649989128113,
    xIND_RUN_SF01: true,
    ACT_SF01_SPD: 1839.82495117188,
    ACT_RATx_1: 40.0625,
    xIND_RUN_HF01: true,
    ACT_RAHx_1: 75.75
  },
  PLC2_AHU2: {
    Connected: true,
    ACT_RTx_2B: 29.84375,
    xIND_RUN_EH02: false,
    ACT_RTx_2A: 28.71875,
    ACT_RHx_2A: 76.1875,
    ACT_RHx_2B: 70.125,
    ACT_SF02A_SPD: 1828.7099609375,
    ACT_SF02_CAP: 90,
    ACT_SF02B_SPD: 1846.26000976563,
    xIND_RUN_SF02A: true,
    ACT_RATx_2: 30.1625003814697,
    xIND_RUN_SF02B: true,
    ACT_RAHx_2: 68.1374969482422,
    xIND_RUN_CU02A: true,
    ACT_SF02B_CUR: 1.5387499332428,
    ACT_EH02_CAP: 0,
    xIND_RUN_CU02B: true
  },
  PLC2_AHU3: {
    Connected: true,
    ACT_RTx_3A: 26.25,
    ACT_RTx_3B: 27.5625
  },
  t_stamp: new Date()
};

export const getHvacRetainLiveState = (): HvacRetainLiveState => latestHvacRetainLiveState;


// Reject IEEE-754 32-bit float sentinel / overflow values (e.g., Schneider PM5xxx FLT_MAX ±3.4028235e+38 on no-load/invalid register)
export const sanitizeIeeeFloat = (raw: any): number | null => {
  if (raw === undefined || raw === null || raw === "") return null;
  const num = Number(raw);
  if (!Number.isFinite(num) || Math.abs(num) >= 1e20) return null;
  return num;
};

export const normalizePowerFactor = (raw: any): number | null => {
  if (raw === undefined || raw === null || raw === "") return null;
  let val = Number(raw);
  // Rejection of IEEE-754 FLT_MAX sentinel / register overflow / corrupted values
  if (!Number.isFinite(val) || Math.abs(val) > 2.0) return null;
  // Schneider 4-quadrant IEC 62053 Capacitive (Quadrant 2/4) decode:
  // In capacitive mode (leading), PM registers store (2.0 - PF) or (-2.0 + PF)
  if (val > 1.0 && val <= 2.0) val = 2.0 - val;
  else if (val < -1.0 && val >= -2.0) val = -2.0 - val;
  // Standard signed load/generator convention to scalar magnitude:
  val = Math.abs(val);
  if (val > 1.0) val = 1.0;
  return +val.toFixed(3);
};

export const parseStatusBool = (val: any): boolean | null => {
  if (val === undefined || val === null) return null;
  if (typeof val === "boolean") return val;
  if (typeof val === "number") return val === 1;
  if (typeof val === "string") {
    const s = val.trim().toLowerCase();
    if (s === "true" || s === "1" || s === "online" || s === "connected") return true;
    if (s === "false" || s === "0" || s === "offline" || s === "mati" || s === "disconnected") return false;
  }
  return null;
};

const pickRawFiniteNum = (obj: any, keys: string[], regexFallback?: RegExp): number | null => {
  if (!obj || typeof obj !== "object") return null;
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== "") {
      const n = Number(obj[k]);
      if (Number.isFinite(n)) return n;
    }
  }
  if (regexFallback) {
    for (const k of Object.keys(obj)) {
      if (regexFallback.test(k) && obj[k] !== undefined && obj[k] !== null && obj[k] !== "") {
        const n = Number(obj[k]);
        if (Number.isFinite(n)) return n;
      }
    }
  }
  return null;
};

const KVARH_KEY_CANDIDATES = [
  "KVARH", "kvarh", "KVarh", "Kvarh",
  "ReactiveEnergy", "Reactive_Energy", "Total_Reactive_Energy", "Total_KVARH"
];
const KVARH_KEY_REGEX = /^(total_)?(kvarh|reactive_?energy)(_|$)/i;

const KVAH_KEY_CANDIDATES = [
  "KVAH", "kvah", "KVAh", "Kvah",
  "ApparentEnergy", "Apparent_Energy", "Total_Apparent_Energy", "Total_KVAH"
];
const KVAH_KEY_REGEX = /^(total_)?(kvah|apparent_?energy)(_|$)/i;

const parsePlnApi = (data: any, ts: Date) => {
  const rawStatus = data.Status_PM8000 ?? data.status_pm8000 ?? data.Status_PLN ?? data.Status;
  const isOnline = parseStatusBool(rawStatus);
  const rawActiveEnergy = data.ActiveEnergy !== undefined && data.ActiveEnergy !== null && data.ActiveEnergy !== "" && Number.isFinite(Number(data.ActiveEnergy))
    ? Number(data.ActiveEnergy)
    : null;
  const rawKvarh = pickRawFiniteNum(data, KVARH_KEY_CANDIDATES, KVARH_KEY_REGEX);
  const rawKvah = pickRawFiniteNum(data, KVAH_KEY_CANDIDATES, KVAH_KEY_REGEX);
  const rawExportPln = data.Export_PLN ?? data.export_pln ?? data.ExportPLN ?? data.Export_Pln;
  const exportPln = (rawExportPln !== undefined && rawExportPln !== null && !isNaN(Number(rawExportPln)))
    ? Number(rawExportPln)
    : null;

  const rawPeak = data.Peak_Demand_W ?? data.Peak_Demand_w ?? data.PeakDemand_W ?? data.peak_demand_w ?? data.Peak_Demand ?? data.peak_demand;
  const peakDemand = (rawPeak !== undefined && rawPeak !== null && !isNaN(Number(rawPeak)))
    ? Number(rawPeak) / 1000.0 // Konversi Watt ke kW
    : null;

  return {
    t_stamp: ts,
    status_pm8000: isOnline,
    volt_ab: typeof data.VoltAB === "number" ? data.VoltAB : null,
    volt_bc: typeof data.VoltBC === "number" ? data.VoltBC : null,
    volt_ca: typeof data.VoltCA === "number" ? data.VoltCA : null,
    volt_ll: typeof data.Volt_LL === "number" ? data.Volt_LL : null,
    current_a: typeof data.Current_A === "number" ? data.Current_A : null,
    current_b: typeof data.Current_B === "number" ? data.Current_B : null,
    current_c: typeof data.Current_C === "number" ? data.Current_C : null,
    frequency: typeof data.Frequency === "number" ? data.Frequency : null,
    active_power: typeof data.Active_Power === "number" ? data.Active_Power : null,
    reactive_power_total: typeof data.Reactive_Power_Total === "number" ? data.Reactive_Power_Total : null,
    apparent_power_total: typeof data.Apparent_Power_Total === "number" ? data.Apparent_Power_Total : null,
    power_factor: normalizePowerFactor(data.Power_Factor),
    voltage_unbalance: typeof data.Volatage_Unbalance === "number" ? data.Volatage_Unbalance : null,
    current_unbalance: typeof data.Current_Umbalance === "number" ? data.Current_Umbalance : null,
    thd_volt_a: typeof data.THD_Volt_A === "number" ? data.THD_Volt_A : null,
    thd_volt_b: typeof data.THD_Volt_B === "number" ? data.THD_Volt_B : null,
    thd_volt_c: typeof data.THD_Volt_C === "number" ? data.THD_Volt_C : null,
    thd_current_a: typeof data.THD_Current_A === "number" ? data.THD_Current_A : null,
    thd_current_b: typeof data.THD_Current_B === "number" ? data.THD_Current_B : null,
    thd_current_c: typeof data.THD_Current_C === "number" ? data.THD_Current_C : null,
    active_energy: rawActiveEnergy,
    kvarh: rawKvarh,
    kvah: rawKvah,
    peak_demand: peakDemand,
    export_pln: exportPln,
  };
};

const parseWfApi = (data: any, ts: Date) => {
  const rawStatus = data.Status_PM5500_WF1 ?? data.Status_PM5500_WF2 ?? data.Status_PM5560 ?? data.Status_PM5500 ?? data.Status;
  const isOnline = parseStatusBool(rawStatus);
  const rawActiveEnergy = data.ActiveEnergy !== undefined && data.ActiveEnergy !== null && data.ActiveEnergy !== "" && Number.isFinite(Number(data.ActiveEnergy))
    ? Number(data.ActiveEnergy)
    : null;
  const rawKvarh = pickRawFiniteNum(data, KVARH_KEY_CANDIDATES, KVARH_KEY_REGEX);
  const rawKvah = pickRawFiniteNum(data, KVAH_KEY_CANDIDATES, KVAH_KEY_REGEX);

  return {
    t_stamp: ts,
    status_pm5500: isOnline,
    volt_ab: typeof data.VoltAB === "number" ? data.VoltAB : null,
    volt_bc: typeof data.VoltBC === "number" ? data.VoltBC : null,
    volt_ca: typeof data.VoltCA === "number" ? data.VoltCA : null,
    volt_ll: typeof data.Volt_LL === "number" ? data.Volt_LL : null,
    current_a: typeof data.Current_A === "number" ? data.Current_A : null,
    current_b: typeof data.Current_B === "number" ? data.Current_B : null,
    current_c: typeof data.Current_C === "number" ? data.Current_C : null,
    frequency: typeof data.Frequency === "number" ? data.Frequency : null,
    active_power_total: typeof data.Active_Power_Total === "number" ? data.Active_Power_Total : null,
    reactive_power_total: typeof data.Reactive_Power_Total === "number" ? data.Reactive_Power_Total : null,
    apparent_power_total: typeof data.Apparent_Power_Total === "number" ? data.Apparent_Power_Total : null,
    power_factor: normalizePowerFactor(data.Power_Factor),
    voltage_unbalance: typeof data.Volatage_Unbalance === "number" ? data.Volatage_Unbalance : null,
    current_unbalance: typeof data.Current_Umbalance === "number" ? data.Current_Umbalance : null,
    thd_volt_a: typeof data.THD_Volt_A === "number" ? data.THD_Volt_A : null,
    thd_volt_b: typeof data.THD_Volt_B === "number" ? data.THD_Volt_B : null,
    thd_volt_c: typeof data.THD_Volt_C === "number" ? data.THD_Volt_C : null,
    thd_current_a: typeof data.THD_Current_A === "number" ? data.THD_Current_A : null,
    thd_current_b: typeof data.THD_Current_B === "number" ? data.THD_Current_B : null,
    thd_current_c: typeof data.THD_Current_C === "number" ? data.THD_Current_C : null,
    active_energy: rawActiveEnergy,
    kvarh: rawKvarh,
    kvah: rawKvah,
  };
};

const getNullPlnRecord = (ts: Date) => ({
  t_stamp: ts,
  status_pm8000: false as boolean | null,
  volt_ab: null as number | null, volt_bc: null as number | null, volt_ca: null as number | null, volt_ll: null as number | null,
  current_a: null as number | null, current_b: null as number | null, current_c: null as number | null,
  frequency: null as number | null, active_power: 0 as number | null, reactive_power_total: 0 as number | null,
  apparent_power_total: 0 as number | null, power_factor: null as number | null, voltage_unbalance: null as number | null,
  current_unbalance: null as number | null, thd_volt_a: null as number | null, thd_volt_b: null as number | null,
  thd_volt_c: null as number | null, thd_current_a: null as number | null, thd_current_b: null as number | null,
  thd_current_c: null as number | null, active_energy: null as number | null, kvarh: null as number | null, kvah: null as number | null, peak_demand: null as number | null, export_pln: null as number | null
});

const getNullWfRecord = (ts: Date) => ({
  t_stamp: ts,
  status_pm5500: false as boolean | null,
  volt_ab: null as number | null, volt_bc: null as number | null, volt_ca: null as number | null, volt_ll: null as number | null,
  current_a: null as number | null, current_b: null as number | null, current_c: null as number | null,
  frequency: null as number | null, active_power_total: 0 as number | null, reactive_power_total: 0 as number | null,
  apparent_power_total: 0 as number | null, power_factor: null as number | null, voltage_unbalance: null as number | null,
  current_unbalance: null as number | null, thd_volt_a: null as number | null, thd_volt_b: null as number | null,
  thd_volt_c: null as number | null, thd_current_a: null as number | null, thd_current_b: null as number | null,
  thd_current_c: null as number | null, active_energy: null as number | null, kvarh: null as number | null, kvah: null as number | null
});

const EW_GROUP_PMS: Record<string, string[]> = {
  // Factory 1 (ew21): PM132 - PM185
  ew21: [
    "PM132", "PM133", "PM134", "PM135", "PM136", "PM138", "PM139", "PM140",
    "PM151", "PM152", "PM153", "PM154",
    "PM175", "PM176", "PM177", "PM178", "PM179", "PM180", "PM181", "PM182", "PM183", "PM184", "PM185"
  ],
  // Factory 2 (ew22): PM201 - PM288
  ew22: [
    "PM201", "PM202", "PM203", "PM205", "PM206", "PM207", "PM208", "PM209",
    "PM210", "PM211", "PM212", "PM213", "PM214", "PM215",
    "PM226", "PM229", "PM271", "PM272", "PM273", "PM274", "PM288",
    "PM291", "PM292", "PM293"
  ],
  // Factory 2 & Incoming (ew23): PM318 - PM337 + Cubicles 410, 411, 412
  ew23: [
    "PM318", "PM319", "PM320", "PM321", "PM322", "PM323", "PM324", "PM325", "PM327", "PM337",
    "PM410", "PM411", "PM412"
  ]
};

const getNullEwRecords = (ts: Date, groupId: string): ElectricPmRecord[] => {
  const basePms = EW_GROUP_PMS[groupId] || [];
  const normGroup = groupId.toLowerCase();
  const dynamicPms = cachedDynamicCustomPms
    .filter((c) => c.group_id?.toLowerCase() === normGroup)
    .map((c) => c.pm_id.toUpperCase());
  const pms = Array.from(new Set([...basePms, ...dynamicPms]));
  return pms.map(pm_id => ({
    t_stamp: ts,
    group_id: groupId,
    pm_id,
    status: false,
    volt_ab: null, volt_bc: null, volt_ca: null, volt_ll: null,
    volt_an: null, volt_bn: null, volt_cn: null, volt_ln: null,
    current_a: null, current_b: null, current_c: null,
    frequency: null, active_power_total: null, reactive_power_total: null,
    apparent_power_total: null, power_factor: null, voltage_unbalance: null,
    current_unbalance: null, thd_volt_a: null, thd_volt_b: null,
    thd_volt_c: null, thd_current_a: null, thd_current_b: null,
    thd_current_c: null, active_energy: null, kvarh: null, kvah: null
  }));
};

let serverClockOffsetMs = 0;
let lastClockCalibrationMs = 0;

export const getSyncedNow = (): Date => {
  return new Date(Date.now() + serverClockOffsetMs);
};

export const calibrateServerClockOffset = async (): Promise<void> => {
  const urls = [
    "https://www.google.com",
    "https://cloudflare.com",
    "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_pln"
  ];
  for (const url of urls) {
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 2000);
      const t0 = Date.now();
      const req = buildWebdevRequest(url);
      const res = await fetch(req.url, { method: "HEAD", headers: req.headers, signal: controller.signal }).catch(() =>
        fetch(req.url, { headers: req.headers, signal: controller.signal })
      );
      const t1 = Date.now();
      clearTimeout(timeoutId);
      const dateHeader = res?.headers?.get("date");
      if (dateHeader) {
        const remoteMs = Date.parse(dateHeader);
        if (Number.isFinite(remoteMs)) {
          const midLocalMs = Math.round((t0 + t1) / 2);
          const diffMs = remoteMs - midLocalMs;
          // Apply offset if system clock is skewed by more than 5 seconds (e.g. +69s on utility.widatra.com)
          serverClockOffsetMs = Math.abs(diffMs) > 5000 ? diffMs : 0;
          lastClockCalibrationMs = Date.now();
          return;
        }
      }
    } catch {
      // Try next time source
    }
  }
};

export const formatMinuteString = (d: Date = getSyncedNow()): string => {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  });
  const parts = formatter.formatToParts(d);
  const getPart = (type: string) => parts.find(p => p.type === type)?.value || "00";
  const yr = getPart("year");
  const mo = getPart("month");
  const dy = getPart("day");
  const hr = getPart("hour");
  const mi = getPart("minute");
  return `${yr}-${mo}-${dy} ${hr}:${mi}:00`;
};

export const getWibDateTime = (d: Date = getSyncedNow()) => {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  });
  const parts = formatter.formatToParts(d);
  const getPart = (type: string) => parts.find(p => p.type === type)?.value || "00";
  const yr = getPart("year");
  const mo = getPart("month");
  const dy = getPart("day");
  const hr = parseInt(getPart("hour"), 10) % 24;
  const mi = parseInt(getPart("minute"), 10);
  const sc = parseInt(getPart("second"), 10);
  const pad = (n: number) => String(n).padStart(2, "0");

  const timeStr = `${pad(hr)}:${pad(mi)}:${pad(sc)}`;
  const dateStr = `${yr}-${mo}-${dy}`;
  const tStampStr = `${yr}-${mo}-${dy} ${timeStr}`;

  return {
    year: parseInt(yr, 10),
    month: parseInt(mo, 10),
    day: parseInt(dy, 10),
    hour: hr,
    minute: mi,
    second: sc,
    timeStr,
    dateStr,
    tStampStr
  };
};

const insertPlnMinuteTelemetry = async (payload: any, minuteTs: Date) => {
  const pool = getPostgresPool();
  const isExactHour = minuteTs.getMinutes() === 0;

  // 1. Simpan data aktual murni dari API ke tabel per menit electric_pln_telemetry_minute
  await pool.query(`
    INSERT INTO electric_pln_telemetry_minute (
      t_stamp, status_pm8000, volt_ab, volt_bc, volt_ca, volt_ll,
      current_a, current_b, current_c, frequency, active_power,
      reactive_power_total, apparent_power_total, power_factor,
      voltage_unbalance, current_unbalance, thd_volt_a, thd_volt_b, thd_volt_c,
      thd_current_a, thd_current_b, thd_current_c, active_energy, kvarh, kvah, export_pln, peak_demand
    ) VALUES (
      $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
      $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27
    )
    ON CONFLICT (t_stamp) DO UPDATE SET
      status_pm8000 = EXCLUDED.status_pm8000,
      volt_ab = EXCLUDED.volt_ab,
      volt_bc = EXCLUDED.volt_bc,
      volt_ca = EXCLUDED.volt_ca,
      volt_ll = EXCLUDED.volt_ll,
      current_a = EXCLUDED.current_a,
      current_b = EXCLUDED.current_b,
      current_c = EXCLUDED.current_c,
      frequency = EXCLUDED.frequency,
      active_power = EXCLUDED.active_power,
      reactive_power_total = EXCLUDED.reactive_power_total,
      apparent_power_total = EXCLUDED.apparent_power_total,
      power_factor = EXCLUDED.power_factor,
      voltage_unbalance = EXCLUDED.voltage_unbalance,
      current_unbalance = EXCLUDED.current_unbalance,
      thd_volt_a = EXCLUDED.thd_volt_a,
      thd_volt_b = EXCLUDED.thd_volt_b,
      thd_volt_c = EXCLUDED.thd_volt_c,
      thd_current_a = EXCLUDED.thd_current_a,
      thd_current_b = EXCLUDED.thd_current_b,
      thd_current_c = EXCLUDED.thd_current_c,
      active_energy = EXCLUDED.active_energy,
      kvarh = EXCLUDED.kvarh,
      kvah = EXCLUDED.kvah,
      export_pln = EXCLUDED.export_pln,
      peak_demand = EXCLUDED.peak_demand;
  `, [
    minuteTs, payload.status_pm8000, payload.volt_ab, payload.volt_bc, payload.volt_ca, payload.volt_ll,
    payload.current_a, payload.current_b, payload.current_c, payload.frequency, payload.active_power,
    payload.reactive_power_total, payload.apparent_power_total, payload.power_factor,
    payload.voltage_unbalance, payload.current_unbalance, payload.thd_volt_a, payload.thd_volt_b, payload.thd_volt_c,
    payload.thd_current_a, payload.thd_current_b, payload.thd_current_c, payload.active_energy,
    payload.kvarh ?? null, payload.kvah ?? null, payload.export_pln, payload.peak_demand
  ]).catch((err) => {
    logger.warn(`Failed to insert PLN minute telemetry: ${err.message}`);
  });

  // 2. Pada jam tepat (:00:00), simpan juga data aktual murni yang sama ke tabel per jam electric_pln_telemetry secara atomik
  if (isExactHour) {
    try {
      await pool.query(`
        INSERT INTO electric_pln_telemetry (
          t_stamp, status_pm8000, volt_ab, volt_bc, volt_ca, volt_ll,
          current_a, current_b, current_c, frequency, active_power,
          reactive_power_total, apparent_power_total, power_factor,
          voltage_unbalance, current_unbalance, thd_volt_a, thd_volt_b, thd_volt_c,
          thd_current_a, thd_current_b, thd_current_c, active_energy, kvarh, kvah,
          export_pln, peak_demand
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27
        )
        ON CONFLICT (t_stamp) DO UPDATE SET
          status_pm8000 = EXCLUDED.status_pm8000,
          volt_ab = EXCLUDED.volt_ab,
          volt_bc = EXCLUDED.volt_bc,
          volt_ca = EXCLUDED.volt_ca,
          volt_ll = EXCLUDED.volt_ll,
          current_a = EXCLUDED.current_a,
          current_b = EXCLUDED.current_b,
          current_c = EXCLUDED.current_c,
          frequency = EXCLUDED.frequency,
          active_power = EXCLUDED.active_power,
          reactive_power_total = EXCLUDED.reactive_power_total,
          apparent_power_total = EXCLUDED.apparent_power_total,
          power_factor = EXCLUDED.power_factor,
          voltage_unbalance = EXCLUDED.voltage_unbalance,
          current_unbalance = EXCLUDED.current_unbalance,
          thd_volt_a = EXCLUDED.thd_volt_a,
          thd_volt_b = EXCLUDED.thd_volt_b,
          thd_volt_c = EXCLUDED.thd_volt_c,
          thd_current_a = EXCLUDED.thd_current_a,
          thd_current_b = EXCLUDED.thd_current_b,
          thd_current_c = EXCLUDED.thd_current_c,
          active_energy = COALESCE(NULLIF(electric_pln_telemetry.active_energy, 0), EXCLUDED.active_energy),
          kvarh = COALESCE(electric_pln_telemetry.kvarh, EXCLUDED.kvarh),
          kvah = COALESCE(electric_pln_telemetry.kvah, EXCLUDED.kvah),
          export_pln = EXCLUDED.export_pln,
          peak_demand = EXCLUDED.peak_demand
        WHERE electric_pln_telemetry.active_energy IS NULL
           OR electric_pln_telemetry.active_energy <= 0
           OR electric_pln_telemetry.kvarh IS NULL
           OR electric_pln_telemetry.kvah IS NULL
      `, [
        minuteTs, payload.status_pm8000, payload.volt_ab, payload.volt_bc, payload.volt_ca, payload.volt_ll,
        payload.current_a, payload.current_b, payload.current_c, payload.frequency, payload.active_power,
        payload.reactive_power_total, payload.apparent_power_total, payload.power_factor,
        payload.voltage_unbalance, payload.current_unbalance, payload.thd_volt_a, payload.thd_volt_b, payload.thd_volt_c,
        payload.thd_current_a, payload.thd_current_b, payload.thd_current_c, payload.active_energy,
        payload.kvarh ?? null, payload.kvah ?? null, payload.export_pln, payload.peak_demand
      ]);
    } catch (err: any) {
      logger.warn(`Failed to save hourly PLN telemetry to main table: ${err.message}`);
    }
  }
};

const insertWfMinuteTelemetry = async (table: "electric_wf1_telemetry_minute" | "electric_wf2_telemetry_minute", payload: any, minuteTs: Date) => {
  const pool = getPostgresPool();
  const isExactHour = minuteTs.getMinutes() === 0;
  const mainTable = table === "electric_wf1_telemetry_minute" ? "electric_wf1_telemetry" : "electric_wf2_telemetry";

  // 1. Simpan data aktual murni dari API ke tabel per menit
  await pool.query(`
    INSERT INTO ${table} (
      t_stamp, status_pm5500, volt_ab, volt_bc, volt_ca, volt_ll,
      current_a, current_b, current_c, frequency, active_power_total,
      reactive_power_total, apparent_power_total, power_factor,
      voltage_unbalance, current_unbalance, thd_volt_a, thd_volt_b, thd_volt_c,
      thd_current_a, thd_current_b, thd_current_c, active_energy, kvarh, kvah
    ) VALUES (
      $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
      $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25
    )
    ON CONFLICT (t_stamp) DO UPDATE SET
      status_pm5500 = EXCLUDED.status_pm5500,
      volt_ab = EXCLUDED.volt_ab,
      volt_bc = EXCLUDED.volt_bc,
      volt_ca = EXCLUDED.volt_ca,
      volt_ll = EXCLUDED.volt_ll,
      current_a = EXCLUDED.current_a,
      current_b = EXCLUDED.current_b,
      current_c = EXCLUDED.current_c,
      frequency = EXCLUDED.frequency,
      active_power_total = EXCLUDED.active_power_total,
      reactive_power_total = EXCLUDED.reactive_power_total,
      apparent_power_total = EXCLUDED.apparent_power_total,
      power_factor = EXCLUDED.power_factor,
      voltage_unbalance = EXCLUDED.voltage_unbalance,
      current_unbalance = EXCLUDED.current_unbalance,
      thd_volt_a = EXCLUDED.thd_volt_a,
      thd_volt_b = EXCLUDED.thd_volt_b,
      thd_volt_c = EXCLUDED.thd_volt_c,
      thd_current_a = EXCLUDED.thd_current_a,
      thd_current_b = EXCLUDED.thd_current_b,
      thd_current_c = EXCLUDED.thd_current_c,
      active_energy = EXCLUDED.active_energy,
      kvarh = EXCLUDED.kvarh,
      kvah = EXCLUDED.kvah;
  `, [
    minuteTs, payload.status_pm5500, payload.volt_ab, payload.volt_bc, payload.volt_ca, payload.volt_ll,
    payload.current_a, payload.current_b, payload.current_c, payload.frequency, payload.active_power_total,
    payload.reactive_power_total, payload.apparent_power_total, payload.power_factor,
    payload.voltage_unbalance, payload.current_unbalance, payload.thd_volt_a, payload.thd_volt_b, payload.thd_volt_c,
    payload.thd_current_a, payload.thd_current_b, payload.thd_current_c, payload.active_energy,
    payload.kvarh ?? null, payload.kvah ?? null
  ]).catch((err) => {
    logger.warn(`Failed to insert WF minute telemetry to ${table}: ${err.message}`);
  });

  // 2. Pada jam tepat (:00:00), simpan juga data aktual murni yang sama ke tabel per jam secara atomik
  if (isExactHour) {
    try {
      await pool.query(`
        INSERT INTO ${mainTable} (
          t_stamp, status_pm5500, volt_ab, volt_bc, volt_ca, volt_ll,
          current_a, current_b, current_c, frequency, active_power_total,
          reactive_power_total, apparent_power_total, power_factor,
          voltage_unbalance, current_unbalance, thd_volt_a, thd_volt_b, thd_volt_c,
          thd_current_a, thd_current_b, thd_current_c, active_energy, kvarh, kvah
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25
        )
        ON CONFLICT (t_stamp) DO UPDATE SET
          status_pm5500 = EXCLUDED.status_pm5500,
          volt_ab = EXCLUDED.volt_ab,
          volt_bc = EXCLUDED.volt_bc,
          volt_ca = EXCLUDED.volt_ca,
          volt_ll = EXCLUDED.volt_ll,
          current_a = EXCLUDED.current_a,
          current_b = EXCLUDED.current_b,
          current_c = EXCLUDED.current_c,
          frequency = EXCLUDED.frequency,
          active_power_total = EXCLUDED.active_power_total,
          reactive_power_total = EXCLUDED.reactive_power_total,
          apparent_power_total = EXCLUDED.apparent_power_total,
          power_factor = EXCLUDED.power_factor,
          voltage_unbalance = EXCLUDED.voltage_unbalance,
          current_unbalance = EXCLUDED.current_unbalance,
          thd_volt_a = EXCLUDED.thd_volt_a,
          thd_volt_b = EXCLUDED.thd_volt_b,
          thd_volt_c = EXCLUDED.thd_volt_c,
          thd_current_a = EXCLUDED.thd_current_a,
          thd_current_b = EXCLUDED.thd_current_b,
          thd_current_c = EXCLUDED.thd_current_c,
          active_energy = COALESCE(NULLIF(${mainTable}.active_energy, 0), EXCLUDED.active_energy),
          kvarh = COALESCE(${mainTable}.kvarh, EXCLUDED.kvarh),
          kvah = COALESCE(${mainTable}.kvah, EXCLUDED.kvah)
        WHERE ${mainTable}.active_energy IS NULL
           OR ${mainTable}.active_energy <= 0
           OR ${mainTable}.kvarh IS NULL
           OR ${mainTable}.kvah IS NULL
      `, [
        minuteTs, payload.status_pm5500, payload.volt_ab, payload.volt_bc, payload.volt_ca, payload.volt_ll,
        payload.current_a, payload.current_b, payload.current_c, payload.frequency, payload.active_power_total,
        payload.reactive_power_total, payload.apparent_power_total, payload.power_factor,
        payload.voltage_unbalance, payload.current_unbalance, payload.thd_volt_a, payload.thd_volt_b, payload.thd_volt_c,
        payload.thd_current_a, payload.thd_current_b, payload.thd_current_c, payload.active_energy,
        payload.kvarh ?? null, payload.kvah ?? null
      ]);
    } catch (err: any) {
      logger.warn(`Failed to save hourly WF telemetry to ${mainTable}: ${err.message}`);
    }
  }
};

export interface ElectricPltsRecord {
  t_stamp: Date;
  poi_id: string;
  status: boolean | null;
  volt_ab: number | null;
  volt_bc: number | null;
  volt_ca: number | null;
  volt_an: number | null;
  volt_bn: number | null;
  volt_cn: number | null;
  frequency: number | null;
  active_power: number | null;
  peak_demand?: number | null;
  total_kwh: number | null;
  total_kvarh: number | null;
  power_factor?: number | null;
}

const getNullPltsRecords = (ts: Date): ElectricPltsRecord[] => [
  {
    t_stamp: ts,
    poi_id: "POI_1",
    status: false,
    volt_ab: null,
    volt_bc: null,
    volt_ca: null,
    volt_an: null,
    volt_bn: null,
    volt_cn: null,
    frequency: null,
    active_power: null,
    peak_demand: null,
    total_kwh: null,
    total_kvarh: null,
    power_factor: null
  },
  {
    t_stamp: ts,
    poi_id: "POI_2",
    status: false,
    volt_ab: null,
    volt_bc: null,
    volt_ca: null,
    volt_an: null,
    volt_bn: null,
    volt_cn: null,
    frequency: null,
    active_power: null,
    peak_demand: null,
    total_kwh: null,
    total_kvarh: null,
    power_factor: null
  }
];

export const parsePltsApiRecords = (data: any, ts: Date): ElectricPltsRecord[] => {
  const result: ElectricPltsRecord[] = [];
  if (!data || typeof data !== "object") return result;

  const parsePoi = (poiObj: any, poiId: "POI_1" | "POI_2") => {
    if (!poiObj) return;
    const num = poiId === "POI_1" ? "1" : "2";
    const status = parseStatusBool(poiObj[`Status_POI_${num}`]) ?? true;
    const volt_ab = status && poiObj[`Volt_AB_POI_${num}`] !== undefined && poiObj[`Volt_AB_POI_${num}`] !== null && !isNaN(Number(poiObj[`Volt_AB_POI_${num}`])) ? Number(poiObj[`Volt_AB_POI_${num}`]) : null;
    const volt_bc = status && poiObj[`Volt_BC_POI_${num}`] !== undefined && poiObj[`Volt_BC_POI_${num}`] !== null && !isNaN(Number(poiObj[`Volt_BC_POI_${num}`])) ? Number(poiObj[`Volt_BC_POI_${num}`]) : null;
    const volt_ca = status && poiObj[`Volt_CA_POI_${num}`] !== undefined && poiObj[`Volt_CA_POI_${num}`] !== null && !isNaN(Number(poiObj[`Volt_CA_POI_${num}`])) ? Number(poiObj[`Volt_CA_POI_${num}`]) : null;
    const volt_an = status && poiObj[`Volt_AN_POI_${num}`] !== undefined && poiObj[`Volt_AN_POI_${num}`] !== null && !isNaN(Number(poiObj[`Volt_AN_POI_${num}`])) ? Number(poiObj[`Volt_AN_POI_${num}`]) : null;
    const volt_bn = status && poiObj[`Volt_BN_POI_${num}`] !== undefined && poiObj[`Volt_BN_POI_${num}`] !== null && !isNaN(Number(poiObj[`Volt_BN_POI_${num}`])) ? Number(poiObj[`Volt_BN_POI_${num}`]) : null;
    const volt_cn = status && poiObj[`Volt_CN_POI_${num}`] !== undefined && poiObj[`Volt_CN_POI_${num}`] !== null && !isNaN(Number(poiObj[`Volt_CN_POI_${num}`])) ? Number(poiObj[`Volt_CN_POI_${num}`]) : null;
    const frequency = status && poiObj[`Frequency_POI_${num}`] !== undefined && poiObj[`Frequency_POI_${num}`] !== null && !isNaN(Number(poiObj[`Frequency_POI_${num}`])) ? Number(poiObj[`Frequency_POI_${num}`]) : null;
    let active_power = status && poiObj[`Scale_Total_KW_POI_${num}`] !== undefined && poiObj[`Scale_Total_KW_POI_${num}`] !== null && !isNaN(Number(poiObj[`Scale_Total_KW_POI_${num}`])) ? Number(poiObj[`Scale_Total_KW_POI_${num}`]) : 0;
    if (active_power < 0.001 && active_power > 0) active_power = 0;
    const rawPeak = poiObj[`Peak_Demand_ScaleKw_POI_${num}`] ?? poiObj[`Peak_Demand_ScaleKW_POI_${num}`];
    const peak_demand = status && rawPeak !== undefined && rawPeak !== null && !isNaN(Number(rawPeak)) ? Number(rawPeak) : 0;
    const total_kwh = Number(poiObj[`Total_KWH_POI_${num}`]) || 0;
    const total_kvarh = Number(poiObj[`Total_KVARH_POI_${num}`]) || 0;

    const rawPf = poiObj[`PFO_POI_${num}`] ?? poiObj[`PF0_POI_${num}`] ?? poiObj[`Power_Factor_POI_${num}`] ?? poiObj[`PF_POI_${num}`] ?? poiObj[`PowerFactor_POI_${num}`] ?? poiObj[`CosPhi_POI_${num}`];
    let power_factor: number | null = status ? normalizePowerFactor(rawPf) : null;

    result.push({
      t_stamp: ts,
      poi_id: poiId,
      status,
      volt_ab,
      volt_bc,
      volt_ca,
      volt_an,
      volt_bn,
      volt_cn,
      frequency,
      active_power,
      peak_demand,
      total_kwh,
      total_kvarh,
      power_factor
    });
  };

  if (data.POI_1) parsePoi(data.POI_1, "POI_1");
  if (data.POI_2) parsePoi(data.POI_2, "POI_2");

  return result;
};

const insertPltsMinuteTelemetry = async (records: ElectricPltsRecord[], minuteTs: Date) => {
  const pool = getPostgresPool();
  const isExactHour = minuteTs.getMinutes() === 0;

  for (const r of records) {
    try {
      // 1. Simpan data aktual murni dari API ke tabel per menit electric_plts_telemetry_minute
      await pool.query(`
        INSERT INTO electric_plts_telemetry_minute (
          t_stamp, poi_id, status, volt_ab, volt_bc, volt_ca, volt_an, volt_bn, volt_cn,
          frequency, active_power, total_kwh, total_kvarh, power_factor, peak_demand
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
        ON CONFLICT (t_stamp, poi_id) DO UPDATE SET
          status = EXCLUDED.status,
          volt_ab = EXCLUDED.volt_ab,
          volt_bc = EXCLUDED.volt_bc,
          volt_ca = EXCLUDED.volt_ca,
          volt_an = EXCLUDED.volt_an,
          volt_bn = EXCLUDED.volt_bn,
          volt_cn = EXCLUDED.volt_cn,
          frequency = EXCLUDED.frequency,
          active_power = EXCLUDED.active_power,
          total_kwh = EXCLUDED.total_kwh,
          total_kvarh = EXCLUDED.total_kvarh,
          power_factor = EXCLUDED.power_factor,
          peak_demand = EXCLUDED.peak_demand;
      `, [
        minuteTs, r.poi_id, r.status, r.volt_ab, r.volt_bc, r.volt_ca, r.volt_an, r.volt_bn, r.volt_cn,
        r.frequency, r.active_power ?? null, r.total_kwh ?? null, r.total_kvarh ?? null,
        r.power_factor ?? null, r.peak_demand ?? null
      ]);

      // 2. Pada jam tepat (:00:00), simpan juga data aktual murni yang sama ke tabel per jam electric_plts_telemetry secara atomik
      if (isExactHour) {
        await pool.query(`
          INSERT INTO electric_plts_telemetry (
            t_stamp, poi_id, status, volt_ab, volt_bc, volt_ca, volt_an, volt_bn, volt_cn,
            frequency, active_power, total_kwh, total_kvarh, power_factor, peak_demand
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
          ON CONFLICT (t_stamp, poi_id) DO UPDATE SET
            status = EXCLUDED.status,
            volt_ab = EXCLUDED.volt_ab,
            volt_bc = EXCLUDED.volt_bc,
            volt_ca = EXCLUDED.volt_ca,
            volt_an = EXCLUDED.volt_an,
            volt_bn = EXCLUDED.volt_bn,
            volt_cn = EXCLUDED.volt_cn,
            frequency = EXCLUDED.frequency,
            active_power = EXCLUDED.active_power,
            total_kwh = EXCLUDED.total_kwh,
            total_kvarh = EXCLUDED.total_kvarh,
            power_factor = EXCLUDED.power_factor,
            peak_demand = EXCLUDED.peak_demand
          WHERE electric_plts_telemetry.total_kwh IS NULL OR electric_plts_telemetry.total_kwh <= 0
        `, [
          minuteTs, r.poi_id, r.status, r.volt_ab, r.volt_bc, r.volt_ca, r.volt_an, r.volt_bn, r.volt_cn,
          r.frequency, r.active_power ?? null, r.total_kwh ?? null, r.total_kvarh ?? null,
          r.power_factor ?? null, r.peak_demand ?? null
        ]);
      }
    } catch (err: any) {
      logger.warn(`Failed to insert PLTS telemetry for ${r.poi_id}: ${err.message}`);
    }
  }
};

export interface ElectricPmRecord {
  t_stamp: Date;
  group_id: string;
  pm_id: string;
  status: boolean | null;
  volt_ab: number | null;
  volt_bc: number | null;
  volt_ca: number | null;
  volt_ll: number | null;
  volt_an?: number | null;
  volt_bn?: number | null;
  volt_cn?: number | null;
  volt_ln?: number | null;
  current_a: number | null;
  current_b: number | null;
  current_c: number | null;
  frequency: number | null;
  active_power_total: number | null;
  reactive_power_total: number | null;
  apparent_power_total: number | null;
  power_factor: number | null;
  voltage_unbalance: number | null;
  current_unbalance: number | null;
  thd_volt_a: number | null;
  thd_volt_b: number | null;
  thd_volt_c: number | null;
  thd_current_a: number | null;
  thd_current_b: number | null;
  thd_current_c: number | null;
  active_energy: number | null;
  kvarh?: number | null;
  kvah?: number | null;
}

export const parseEwApi = (data: any, ts: Date, groupId: string): ElectricPmRecord[] => {
  if (!data) return [];
  const records: ElectricPmRecord[] = [];

  const extractPm = (rawKey: string, obj: any): ElectricPmRecord => {
    // Determine standardized PM ID e.g. "PM327"
    let pmId = rawKey.toUpperCase();
    if (!pmId.startsWith("PM")) {
      const match = rawKey.match(/(\d+)/);
      pmId = match ? `PM${match[1]}` : rawKey;
    }
    const cleanNum = pmId.replace(/\D/g, "");

    const getVal = (prefixList: string[], regexFallback?: RegExp): number | null => {
      for (const p of prefixList) {
        // Direct key
        if (obj[p] !== undefined && obj[p] !== null && obj[p] !== "") {
          return sanitizeIeeeFloat(obj[p]);
        }
        // With PM suffix e.g. Active_Power_Total_PM327, Active_Power_Total_pm327, Active_Power_Total_327
        const candidateKeys = [
          `${p}_${pmId}`,
          `${p}_${pmId.toLowerCase()}`,
          `${p}_pm${cleanNum}`,
          `${p}_PM${cleanNum}`,
          `${p}_${cleanNum}`,
          `${p}__${pmId}`,
          `${p}__pm${cleanNum}`
        ];
        for (const ck of candidateKeys) {
          if (obj[ck] !== undefined && obj[ck] !== null && obj[ck] !== "") {
            return sanitizeIeeeFloat(obj[ck]);
          }
        }
      }
      if (regexFallback) {
        for (const k of Object.keys(obj)) {
          if (regexFallback.test(k) && obj[k] !== undefined && obj[k] !== null && obj[k] !== "") {
            const num = sanitizeIeeeFloat(obj[k]);
            if (num !== null) return num;
          }
        }
      }
      return null;
    };

    const getStatus = (): boolean | null => {
      const statusCandidates = [
        `Status_${pmId}`,
        `Status_${pmId.toLowerCase()}`,
        `Status_PM5500_WF1_${pmId}`,
        `Status_PM5500_WF1_${pmId.toLowerCase()}`,
        `Status__${pmId}`,
        `Status_pm${cleanNum}`,
        `Status_PM${cleanNum}`,
        "Status",
        "status"
      ];
      for (const sk of statusCandidates) {
        if (obj[sk] !== undefined && obj[sk] !== null) {
          const parsed = parseStatusBool(obj[sk]);
          if (parsed !== null) return parsed;
        }
      }

      return null;
    };

    const pmStatus = getStatus();

    // Pass actual endpoint values through while filtering IEEE-754 FLT_MAX sentinels & decoding 4-quadrant Schneider PF
    return {
      t_stamp: ts,
      group_id: groupId,
      pm_id: pmId,
      status: pmStatus,
      volt_ab: getVal(["VoltAB", "Volt_AB"]),
      volt_bc: getVal(["VoltBC", "Volt_BC"]),
      volt_ca: getVal(["VoltCA", "Volt_CA"]),
      volt_ll: getVal(["Volt_LL", "VoltLL"]),
      volt_an: getVal(["VoltAN", "Volt_AN"]),
      volt_bn: getVal(["VoltBN", "Volt_BN"]),
      volt_cn: getVal(["VoltCN", "Volt_CN"]),
      volt_ln: getVal(["VoltLN", "Volt_LN"]),
      current_a: getVal(["Current_A", "CurrentA"]),
      current_b: getVal(["Current_B", "CurrentB"]),
      current_c: getVal(["Current_C", "CurrentC"]),
      frequency: getVal(["Frequency", "Freq"]),
      active_power_total: getVal(["Active_Power_Total", "Active_Power", "ActivePower", "KW", "kW", "kw", "Power", "Power_Total"]),
      reactive_power_total: getVal(["Reactive_Power_Total", "Reactive_Power"]),
      apparent_power_total: getVal(["Apparent_Power_Total", "Apparent_Power"]),
      power_factor: normalizePowerFactor(getVal(["Power_Factor", "PF"])),
      voltage_unbalance: getVal(["Volatage_Unbalance", "Voltage_Unbalance"]),
      current_unbalance: getVal(["Current_Umbalance", "Current_Unbalance"]),
      thd_volt_a: getVal(["THD_Volt_A"]),
      thd_volt_b: getVal(["THD_Volt_B"]),
      thd_volt_c: getVal(["THD_Volt_C"]),
      thd_current_a: getVal(["THD_Current_A"]),
      thd_current_b: getVal(["THD_Current_B"]),
      thd_current_c: getVal(["THD_Current_C"]),
      active_energy: getVal(["ActiveEnergy", "Active_Energy", "Total_Active_Energy", "Energy_Active_Total", "KWh", "kWh", "kwh"]),
      kvarh: getVal(KVARH_KEY_CANDIDATES, KVARH_KEY_REGEX),
      kvah: getVal(KVAH_KEY_CANDIDATES, KVAH_KEY_REGEX)
    };
  };

  if (Array.isArray(data)) {
    for (const item of data) {
      if (!item || typeof item !== "object") continue;
      // Find PM ID from keys
      const keys = Object.keys(item);
      let detectedPm = "PM_UNKNOWN";
      for (const k of keys) {
        const cleaned = k.replace(/PM(?:5500|5560|8000)(?:_WF[12])?_/gi, "");
        const m = cleaned.match(/(?:PM|pm)_?(\d+[A-Z0-9]*)/i);
        if (m) {
          detectedPm = `PM${m[1].toUpperCase()}`;
          break;
        }
      }
      if (detectedPm !== "PM_UNKNOWN") {
        records.push(extractPm(detectedPm, item));
      }
    }
  } else if (typeof data === "object") {
    for (const [key, val] of Object.entries(data)) {
      if (val && typeof val === "object" && !Array.isArray(val)) {
        records.push(extractPm(key, val));
      } else {
        // Flat object (legacy)
        const cleaned = key.replace(/PM(?:5500|5560|8000)(?:_WF[12])?_/gi, "");
        const m = cleaned.match(/(?:PM|pm)_?(\d+[A-Z0-9]*)/i);
        if (m) {
          const pmKey = `PM${m[1].toUpperCase()}`;
          let existing = records.find(r => r.pm_id === pmKey);
          if (!existing) {
            existing = extractPm(pmKey, data);
            records.push(existing);
          }
        }
      }
    }
  }

  const pmOrder: Record<string, number> = {
    // EW21 (Factory 1)
    PM132: 132, PM133: 133, PM134: 134, PM135: 135, PM136: 136, PM138: 138, PM139: 139, PM140: 140,
    PM151: 151, PM152: 152, PM153: 153, PM154: 154, PM175: 175, PM176: 176, PM177: 177, PM178: 178,
    PM179: 179, PM180: 180, PM181: 181, PM182: 182, PM183: 183, PM184: 184, PM185: 185,
    // EW22 (Factory 2)
    PM201: 201, PM202: 202, PM203: 203, PM205: 205, PM206: 206,
    PM207: 207, PM208: 208, PM209: 209, PM210: 210, PM211: 211,
    PM212: 212, PM213: 213, PM214: 214, PM215: 215, PM226: 226,
    PM229: 229, PM271: 271, PM272: 272, PM273: 273, PM274: 274,
    PM288: 288, PM291: 291, PM292: 292, PM293: 293,
    // EW23 (Factory 2 Sub)
    PM318: 318, PM319: 319, PM320: 320, PM321: 321, PM322: 322,
    PM323: 323, PM324: 324, PM325: 325, PM327: 327, PM337: 337,
    // Incoming Cubicles
    PM410: 410, PM8000: 410, CUBICLE_PLN_PM8000: 410,
    PM411: 411, PM5560: 411, PM5560_WF1: 411, FEEDER_WF1_PM5560: 411,
    PM412: 412, PM5560_WF2: 412, PM5500: 412, FEEDER_WF2_PM5500: 412
  };
  records.sort((a, b) => {
    const normA = String(a.pm_id).toUpperCase().trim();
    const normB = String(b.pm_id).toUpperCase().trim();
    const idxA = pmOrder[normA] ?? (parseInt(normA.replace(/\D/g, "") || "9999", 10) + 1000);
    const idxB = pmOrder[normB] ?? (parseInt(normB.replace(/\D/g, "") || "9999", 10) + 1000);
    return idxA - idxB;
  });

  return records;
};

const insertPmMinuteTelemetryBatch = async (records: ElectricPmRecord[], minuteTs: Date) => {
  // Persist every registered PM record as-is (including all-null / offline rows)
  // so minute & hourly polling stays 100% consistent with PLN/WF1/WF2/PLTS/HVAC and reflects exact endpoint payloads.
  const dedupMap = new Map<string, ElectricPmRecord>();
  for (const r of records) {
    if (!r || !r.pm_id) continue;
    dedupMap.set(String(r.pm_id).toUpperCase().trim(), r);
  }
  const validRecords = Array.from(dedupMap.values());
  if (!validRecords.length) return;
  const pool = getPostgresPool();
  try {
    const valueClauses: string[] = [];
    const params: any[] = [];
    let paramIdx = 1;

    for (const r of validRecords) {
      valueClauses.push(
        `($${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++}, $${paramIdx++})`
      );
      params.push(
        minuteTs, r.group_id, r.pm_id, r.status, r.volt_ab, r.volt_bc, r.volt_ca, r.volt_ll,
        r.volt_an ?? null, r.volt_bn ?? null, r.volt_cn ?? null, r.volt_ln ?? null,
        r.current_a, r.current_b, r.current_c, r.frequency, r.active_power_total,
        r.reactive_power_total, r.apparent_power_total, r.power_factor,
        r.voltage_unbalance, r.current_unbalance, r.thd_volt_a, r.thd_volt_b, r.thd_volt_c,
        r.thd_current_a, r.thd_current_b, r.thd_current_c, r.active_energy,
        r.kvarh ?? null, r.kvah ?? null
      );
    }

    // 1. Simpan data aktual murni dari API ke tabel per menit electric_pm_telemetry_minute
    await pool.query(`
      INSERT INTO electric_pm_telemetry_minute (
        t_stamp, group_id, pm_id, status, volt_ab, volt_bc, volt_ca, volt_ll,
        volt_an, volt_bn, volt_cn, volt_ln,
        current_a, current_b, current_c, frequency, active_power_total,
        reactive_power_total, apparent_power_total, power_factor,
        voltage_unbalance, current_unbalance, thd_volt_a, thd_volt_b, thd_volt_c,
        thd_current_a, thd_current_b, thd_current_c, active_energy, kvarh, kvah
      ) VALUES ${valueClauses.join(", ")}
      ON CONFLICT (t_stamp, pm_id) DO UPDATE SET
        group_id = EXCLUDED.group_id,
        status = EXCLUDED.status,
        volt_ab = EXCLUDED.volt_ab,
        volt_bc = EXCLUDED.volt_bc,
        volt_ca = EXCLUDED.volt_ca,
        volt_ll = EXCLUDED.volt_ll,
        volt_an = EXCLUDED.volt_an,
        volt_bn = EXCLUDED.volt_bn,
        volt_cn = EXCLUDED.volt_cn,
        volt_ln = EXCLUDED.volt_ln,
        current_a = EXCLUDED.current_a,
        current_b = EXCLUDED.current_b,
        current_c = EXCLUDED.current_c,
        frequency = EXCLUDED.frequency,
        active_power_total = EXCLUDED.active_power_total,
        reactive_power_total = EXCLUDED.reactive_power_total,
        apparent_power_total = EXCLUDED.apparent_power_total,
        power_factor = EXCLUDED.power_factor,
        voltage_unbalance = EXCLUDED.voltage_unbalance,
        current_unbalance = EXCLUDED.current_unbalance,
        thd_volt_a = EXCLUDED.thd_volt_a,
        thd_volt_b = EXCLUDED.thd_volt_b,
        thd_volt_c = EXCLUDED.thd_volt_c,
        thd_current_a = EXCLUDED.thd_current_a,
        thd_current_b = EXCLUDED.thd_current_b,
        thd_current_c = EXCLUDED.thd_current_c,
        active_energy = EXCLUDED.active_energy,
        kvarh = EXCLUDED.kvarh,
        kvah = EXCLUDED.kvah;
    `, params);

    // 2. Pada jam tepat (:00:00), simpan juga data aktual murni yang sama ke tabel per jam electric_pm_telemetry secara atomik
    if (minuteTs.getMinutes() === 0) {
      await pool.query(`
        INSERT INTO electric_pm_telemetry (
          t_stamp, group_id, pm_id, status, volt_ab, volt_bc, volt_ca, volt_ll,
          volt_an, volt_bn, volt_cn, volt_ln,
          current_a, current_b, current_c, frequency, active_power_total,
          reactive_power_total, apparent_power_total, power_factor,
          voltage_unbalance, current_unbalance, thd_volt_a, thd_volt_b, thd_volt_c,
          thd_current_a, thd_current_b, thd_current_c, active_energy, kvarh, kvah
        ) VALUES ${valueClauses.join(", ")}
        ON CONFLICT (t_stamp, pm_id) DO UPDATE SET
          group_id = EXCLUDED.group_id,
          status = EXCLUDED.status,
          volt_ab = EXCLUDED.volt_ab,
          volt_bc = EXCLUDED.volt_bc,
          volt_ca = EXCLUDED.volt_ca,
          volt_ll = EXCLUDED.volt_ll,
          volt_an = EXCLUDED.volt_an,
          volt_bn = EXCLUDED.volt_bn,
          volt_cn = EXCLUDED.volt_cn,
          volt_ln = EXCLUDED.volt_ln,
          current_a = EXCLUDED.current_a,
          current_b = EXCLUDED.current_b,
          current_c = EXCLUDED.current_c,
          frequency = EXCLUDED.frequency,
          active_power_total = EXCLUDED.active_power_total,
          reactive_power_total = EXCLUDED.reactive_power_total,
          apparent_power_total = EXCLUDED.apparent_power_total,
          power_factor = EXCLUDED.power_factor,
          voltage_unbalance = EXCLUDED.voltage_unbalance,
          current_unbalance = EXCLUDED.current_unbalance,
          thd_volt_a = EXCLUDED.thd_volt_a,
          thd_volt_b = EXCLUDED.thd_volt_b,
          thd_volt_c = EXCLUDED.thd_volt_c,
          thd_current_a = EXCLUDED.thd_current_a,
          thd_current_b = EXCLUDED.thd_current_b,
          thd_current_c = EXCLUDED.thd_current_c,
          active_energy = COALESCE(NULLIF(electric_pm_telemetry.active_energy, 0), EXCLUDED.active_energy),
          kvarh = COALESCE(electric_pm_telemetry.kvarh, EXCLUDED.kvarh),
          kvah = COALESCE(electric_pm_telemetry.kvah, EXCLUDED.kvah)
        WHERE electric_pm_telemetry.active_energy IS NULL
           OR electric_pm_telemetry.active_energy <= 0
           OR electric_pm_telemetry.kvarh IS NULL
           OR electric_pm_telemetry.kvah IS NULL
      `, params).catch((err: any) => {
        logger.warn(`Failed to save hourly PM telemetry batch: ${err.message}`);
      });
    }
  } catch (err: any) {
    logger.warn(`Failed to insert PM minute telemetry batch: ${err.message}`);
  }
};

const latestEwGroupTelemetry: Record<string, { data: ElectricPmRecord[]; ts: number }> = {};
const latestPmRecordsMap = new Map<string, ElectricPmRecord>();

export const updateLatestPmRecords = (records: ElectricPmRecord[]) => {
  for (const r of records) {
    if (r && r.pm_id) {
      latestPmRecordsMap.set(String(r.pm_id).toUpperCase(), { ...r });
    }
  }
};

export const getLatestEwLiveRecords = (group: string = "all"): ElectricPmRecord[] | null => {
  if (latestPmRecordsMap.size === 0) return null;
  const g = group.toLowerCase();
  const all = Array.from(latestPmRecordsMap.values());
  if (g === "all") {
    return all;
  }
  return all.filter((r) => r.group_id?.toLowerCase() === g);
};

function hasAnyNumericPmReading(rec: ElectricPmRecord | undefined | null): boolean {
  if (!rec) return false;
  const fields: Array<number | null | undefined> = [
    rec.active_energy,
    rec.kvarh,
    rec.kvah,
    rec.active_power_total,
    rec.reactive_power_total,
    rec.apparent_power_total,
    rec.volt_ll,
    rec.volt_ab,
    rec.volt_bc,
    rec.volt_ca,
    rec.current_a,
    rec.current_b,
    rec.current_c,
    rec.frequency,
    rec.power_factor
  ];
  return fields.some((v) => typeof v === "number" && Number.isFinite(v));
}

/**
 * Extracts raw, UNSANITIZED parameter values directly from an Ignition WebDev JSON payload
 * for a specific Power Meter so the PM Crosscheck tool sees:
 *  - exact raw numeric values (including wrong scales or corrupted floats like 4.85e+18 / 2.09 V)
 *  - exact keys present with `null` values (e.g. `Current_B_PM140: null`, `Status_PM206: null`)
 *  - exact keys completely absent from Ignition JSON (e.g. missing `KVARH` / `KVAH`)
 */
function extractRawIgnitionPmParams(
  rawPayload: any,
  normId: string
): {
  values: Record<string, number | null>;
  rawTexts: Record<string, string>;
  rawTotalKeyCount: number;
} | null {
  if (!rawPayload || typeof rawPayload !== "object") return null;

  // Locate the sub-object belonging to normId (supports nested `{ PM140: {...} }`, array, or flat incoming endpoint)
  let pmObj: Record<string, any> | null = null;
  if (Array.isArray(rawPayload)) {
    for (const item of rawPayload) {
      if (!item || typeof item !== "object") continue;
      for (const k of Object.keys(item)) {
        const cleaned = k.replace(/PM(?:5500|5560|8000)(?:_WF[12])?_/gi, "");
        const m = cleaned.match(/(?:PM|pm)_?(\d+[A-Z0-9]*)/i);
        if (m && `PM${m[1].toUpperCase()}` === normId) {
          pmObj = item;
          break;
        }
      }
      if (pmObj) break;
    }
  } else {
    for (const [k, v] of Object.entries(rawPayload)) {
      if (v && typeof v === "object" && !Array.isArray(v)) {
        let candidateId = k.toUpperCase().trim();
        if (!candidateId.startsWith("PM")) {
          const m = k.match(/(\d+)/);
          if (m) candidateId = `PM${m[1]}`;
        }
        if (candidateId === normId) {
          pmObj = v as Record<string, any>;
          break;
        }
      }
    }
    if (!pmObj) {
      // Flat endpoint payload (e.g., electric_pln, electric_wf1, electric_wf2, or legacy flat object)
      pmObj = rawPayload as Record<string, any>;
    }
  }

  if (!pmObj) return null;
  const objKeys = Object.keys(pmObj);
  if (objKeys.length === 0) return null;

  const cleanNum = normId.replace(/\D/g, "");
  const findKey = (prefixes: string[], regexFallback?: RegExp): string | null => {
    for (const p of prefixes) {
      if (Object.prototype.hasOwnProperty.call(pmObj, p)) return p;
      const candidates = [
        `${p}_${normId}`,
        `${p}_${normId.toLowerCase()}`,
        `${p}_pm${cleanNum}`,
        `${p}_PM${cleanNum}`,
        `${p}_${cleanNum}`,
        `${p}__${normId}`,
        `${p}__pm${cleanNum}`
      ];
      for (const ck of candidates) {
        if (Object.prototype.hasOwnProperty.call(pmObj, ck)) return ck;
      }
    }
    if (regexFallback) {
      for (const k of objKeys) {
        if (regexFallback.test(k)) return k;
      }
    }
    return null;
  };

  const specs: Array<{ key: string; prefixes: string[]; regex?: RegExp; isStatus?: boolean }> = [
    {
      key: "status",
      prefixes: [
        "Status",
        "status",
        "Status_PM8000",
        "Status_PM5500",
        "Status_PM5560",
        "Status_PM5500_WF1",
        "Status_PM5500_WF2"
      ],
      regex: /^status(_|$)/i,
      isStatus: true
    },
    {
      key: "active_energy",
      prefixes: ["ActiveEnergy", "Active_Energy", "Total_Active_Energy", "Energy_Active_Total", "KWh", "kWh", "kwh"]
    },
    { key: "kvarh", prefixes: KVARH_KEY_CANDIDATES, regex: KVARH_KEY_REGEX },
    { key: "kvah", prefixes: KVAH_KEY_CANDIDATES, regex: KVAH_KEY_REGEX },
    {
      key: "active_power_total",
      prefixes: ["Active_Power_Total", "Active_Power", "ActivePower", "KW", "kW", "kw", "Power_Total", "Power"]
    },
    { key: "reactive_power_total", prefixes: ["Reactive_Power_Total", "Reactive_Power"] },
    { key: "apparent_power_total", prefixes: ["Apparent_Power_Total", "Apparent_Power"] },
    { key: "power_factor", prefixes: ["Power_Factor", "PF"] },
    { key: "volt_ab", prefixes: ["VoltAB", "Volt_AB"] },
    { key: "volt_bc", prefixes: ["VoltBC", "Volt_BC"] },
    { key: "volt_ca", prefixes: ["VoltCA", "Volt_CA"] },
    { key: "volt_ll", prefixes: ["Volt_LL", "VoltLL"] },
    { key: "volt_an", prefixes: ["VoltAN", "Volt_AN"] },
    { key: "volt_bn", prefixes: ["VoltBN", "Volt_BN"] },
    { key: "volt_cn", prefixes: ["VoltCN", "Volt_CN"] },
    { key: "volt_ln", prefixes: ["VoltLN", "Volt_LN"] },
    { key: "current_a", prefixes: ["Current_A", "CurrentA"] },
    { key: "current_b", prefixes: ["Current_B", "CurrentB"] },
    { key: "current_c", prefixes: ["Current_C", "CurrentC"] },
    { key: "frequency", prefixes: ["Frequency", "Freq"] },
    { key: "voltage_unbalance", prefixes: ["Volatage_Unbalance", "Voltage_Unbalance"] },
    { key: "current_unbalance", prefixes: ["Current_Umbalance", "Current_Unbalance"] },
    { key: "thd_volt_a", prefixes: ["THD_Volt_A"] },
    { key: "thd_volt_b", prefixes: ["THD_Volt_B"] },
    { key: "thd_volt_c", prefixes: ["THD_Volt_C"] },
    { key: "thd_current_a", prefixes: ["THD_Current_A"] },
    { key: "thd_current_b", prefixes: ["THD_Current_B"] },
    { key: "thd_current_c", prefixes: ["THD_Current_C"] }
  ];

  const values: Record<string, number | null> = {};
  const rawTexts: Record<string, string> = {};

  for (const sp of specs) {
    const matchedKey = findKey(sp.prefixes, sp.regex);
    if (!matchedKey) continue;
    const rawVal = pmObj[matchedKey];
    if (rawVal === null || rawVal === undefined || rawVal === "") {
      values[sp.key] = null;
      rawTexts[sp.key] = `${matchedKey}: null`;
      continue;
    }
    if (sp.isStatus) {
      const b = parseStatusBool(rawVal);
      if (b === null) {
        values[sp.key] = null;
        rawTexts[sp.key] = `${matchedKey}: ${String(rawVal)}`;
      } else {
        values[sp.key] = b ? 1 : 0;
        rawTexts[sp.key] = `${matchedKey}: ${String(rawVal)}`;
      }
      continue;
    }
    const num = Number(rawVal);
    if (Number.isFinite(num)) {
      values[sp.key] = num;
      rawTexts[sp.key] = `${matchedKey}: ${String(rawVal)}`;
    } else {
      values[sp.key] = null;
      rawTexts[sp.key] = `${matchedKey}: ${String(rawVal)}`;
    }
  }

  return { values, rawTexts, rawTotalKeyCount: objKeys.length };
}

/**
 * On-demand live fetch of a single Power Meter directly from the real-time WebDev HTTP Endpoint
 * at this exact second (used by PM Crosscheck "Tarik Value Endpoint Saat Ini"), falling back to
 * the 1-second live in-memory scheduler cache if the direct request times out.
 */
export const fetchLivePmEndpointSnapshot = async (
  pmId: string,
  groupHint?: string
): Promise<{
  record: ElectricPmRecord;
  origin: "live_endpoint_http" | "live_endpoint_cache";
  endpointName: string;
  rawValues?: Record<string, number | null>;
  rawTexts?: Record<string, string>;
  rawTotalKeyCount?: number | null;
} | null> => {
  const normId = String(pmId || "").trim().toUpperCase();
  if (!normId) return null;

  // Determine which WebDev group endpoint owns this PM
  let resolvedGroup = (groupHint || "").trim().toLowerCase();
  if (!resolvedGroup || !EW_GROUP_PMS[resolvedGroup]) {
    for (const [grp, ids] of Object.entries(EW_GROUP_PMS)) {
      if (ids.includes(normId)) {
        resolvedGroup = grp;
        break;
      }
    }
  }
  if (!resolvedGroup || !EW_GROUP_PMS[resolvedGroup]) {
    const dynMatch = cachedDynamicCustomPms.find(
      (c) => c.pm_id.toUpperCase() === normId || c.pm_id.toUpperCase().replace(/^PM_(\d+)$/, "PM$1") === normId
    );
    if (dynMatch && (dynMatch.group_id === "ew21" || dynMatch.group_id === "ew22" || dynMatch.group_id === "ew23")) {
      resolvedGroup = dynMatch.group_id;
    } else {
      const metaGrp = resolvePmMeta(normId).groupId?.toLowerCase();
      if (metaGrp === "ew21" || metaGrp === "ew22" || metaGrp === "ew23") {
        resolvedGroup = metaGrp;
      }
    }
  }

  const ts = getSyncedNow();

  // 1. Direct real-time HTTP fetch from Ignition WebDev endpoint right now
  if (resolvedGroup === "ew21" || resolvedGroup === "ew22" || resolvedGroup === "ew23") {
    const endpointName = `electric_${resolvedGroup}`;
    try {
      const raw = await fetchApiData(endpointName);
      if (raw) {
        const parsed = parseEwApi(raw, ts, resolvedGroup);
        const found = parsed.find((r) => r.pm_id.toUpperCase() === normId);
        const rawInspected = extractRawIgnitionPmParams(raw, normId);
        if (found && (hasAnyNumericPmReading(found) || (rawInspected && Object.keys(rawInspected.values).length > 0))) {
          return {
            record: found,
            origin: "live_endpoint_http",
            endpointName,
            rawValues: rawInspected?.values,
            rawTexts: rawInspected?.rawTexts,
            rawTotalKeyCount: rawInspected?.rawTotalKeyCount ?? null
          };
        }
      }
    } catch {
      // Fallback to incoming specific endpoints or live memory cache below
    }
  }

  // 1b. Direct fetch for Incoming Cubicles (PM410 = PLN, PM411 = WF1, PM412 = WF2)
  if (normId === "PM410" || normId === "PM411" || normId === "PM412") {
    const incomingEp = normId === "PM410" ? "electric_pln" : normId === "PM411" ? "electric_wf1" : "electric_wf2";
    try {
      const raw = await fetchApiData(incomingEp);
      if (raw) {
        const p: any = normId === "PM410" ? parsePlnApi(raw, ts) : parseWfApi(raw, ts);
        const rec: ElectricPmRecord = {
          t_stamp: ts,
          group_id: "ew23",
          pm_id: normId,
          status: normId === "PM410" ? p.status_pm8000 : p.status_pm5500,
          volt_ab: p.volt_ab ?? null,
          volt_bc: p.volt_bc ?? null,
          volt_ca: p.volt_ca ?? null,
          volt_ll: p.volt_ll ?? null,
          volt_an: p.volt_an ?? null,
          volt_bn: p.volt_bn ?? null,
          volt_cn: p.volt_cn ?? null,
          volt_ln: p.volt_ln ?? null,
          current_a: p.current_a ?? null,
          current_b: p.current_b ?? null,
          current_c: p.current_c ?? null,
          frequency: p.frequency ?? null,
          active_power_total: (normId === "PM410" ? p.active_power : p.active_power_total) ?? null,
          reactive_power_total: p.reactive_power_total ?? null,
          apparent_power_total: p.apparent_power_total ?? null,
          power_factor: p.power_factor ?? null,
          voltage_unbalance: p.voltage_unbalance ?? null,
          current_unbalance: p.current_unbalance ?? null,
          thd_volt_a: p.thd_volt_a ?? null,
          thd_volt_b: p.thd_volt_b ?? null,
          thd_volt_c: p.thd_volt_c ?? null,
          thd_current_a: p.thd_current_a ?? null,
          thd_current_b: p.thd_current_b ?? null,
          thd_current_c: p.thd_current_c ?? null,
          active_energy: p.active_energy ?? null,
          kvarh: p.kvarh ?? null,
          kvah: p.kvah ?? null
        };
        const rawInspected = extractRawIgnitionPmParams(raw, normId);
        if (hasAnyNumericPmReading(rec)) {
          return {
            record: rec,
            origin: "live_endpoint_http",
            endpointName: incomingEp,
            rawValues: rawInspected?.values,
            rawTexts: rawInspected?.rawTexts,
            rawTotalKeyCount: rawInspected?.rawTotalKeyCount ?? null
          };
        }
      }
    } catch {
      // Fall through to live cache
    }
  }

  // 2. Fallback: 1-second live in-memory cache populated by the scheduler
  const cached = latestPmRecordsMap.get(normId);
  if (cached && hasAnyNumericPmReading(cached)) {
    return {
      record: { ...cached },
      origin: "live_endpoint_cache",
      endpointName: cached.group_id ? `electric_${cached.group_id}` : "live_cache"
    };
  }

  return null;
};

export const getLatestEwGroupTelemetry = (groupId: string): ElectricPmRecord[] => {
  const g = groupId.toLowerCase();
  const now = Date.now();
  if (g === "all") {
    const combined: ElectricPmRecord[] = [];
    for (const key of ["ew21", "ew22", "ew23", "custom_pm"]) {
      const entry = latestEwGroupTelemetry[key];
      if (entry && now - entry.ts < 15000) {
        combined.push(...entry.data);
      }
    }
    return combined;
  }
  const res: ElectricPmRecord[] = [];
  const mainEntry = latestEwGroupTelemetry[g];
  if (mainEntry && now - mainEntry.ts < 15000) {
    res.push(...mainEntry.data);
  }
  const customEntry = latestEwGroupTelemetry["custom_pm"];
  if (customEntry && now - customEntry.ts < 15000) {
    for (const r of customEntry.data) {
      if ((r.group_id || "").toLowerCase() === g) {
        res.push(r);
      }
    }
  }
  return res;
};

const broadcastEwLiveTelemetry = (groupId: string, records: ElectricPmRecord[]) => {
  const syncedTs = getSyncedNow();
  updateLatestPmRecords(records);
  latestEwGroupTelemetry[groupId.toLowerCase()] = {
    data: records,
    ts: Date.now()
  };

  if (groupId.toLowerCase() === "ew22") {
    updateAndBroadcastWaterPm293Live(records, syncedTs);
  }

  const io = getSocketServer();
  if (!io) return;

  io.emit(`electricity:${groupId}_live`, {
    groupId,
    t_stamp: syncedTs,
    data: records
  });
  io.emit("electricity:pm_live_update", {
    groupId,
    t_stamp: syncedTs,
    data: records
  });
};

const fetchJsonWithTimeout = async (url: string, timeoutMs: number = 2000): Promise<any> => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  const req = buildWebdevRequest(url);
  try {
    const res = await fetch(req.url, { headers: req.headers, signal: controller.signal });
    clearTimeout(timeoutId);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (isWebdevUnauthorizedResponse(res.status, data)) {
      throw new Error("Unauthorized (WebDev token invalid or missing)");
    }
    return data;
  } catch (err) {
    clearTimeout(timeoutId);
    throw err;
  }
};

export interface IncomingTrend5sPoint {
  time: string;
  hour: number;
  voltage: number;
  vR: number;
  vS: number;
  vT: number;
  activePower: number;
  pR: number;
  pS: number;
  pT: number;
  ts?: number;
}

const incomingHourlyTrends: Record<string, IncomingTrend5sPoint[]> = {
  Cubicle_PLN_PM8000: [],
  Feeder_WF1_PM5560: [],
  Feeder_WF2_PM5500: []
};

const lastTrendHour: Record<string, number> = {
  Cubicle_PLN_PM8000: -1,
  Feeder_WF1_PM5560: -1,
  Feeder_WF2_PM5500: -1
};

const lastRecordedSlot5s: Record<string, string> = {
  Cubicle_PLN_PM8000: "",
  Feeder_WF1_PM5560: "",
  Feeder_WF2_PM5500: ""
};

const latestIncomingTelemetry: Record<string, { data: any; ts: number }> = {};

export const getLatestIncomingTelemetry = (deviceId: string) => {
  const item = latestIncomingTelemetry[deviceId];
  if (item && Date.now() - item.ts < 15000) {
    return item.data;
  }
  return null;
};

export const getIncomingHourlyTrend = (deviceId: string) => {
  const currentHour = getWibDateTime(new Date()).hour;
  return {
    hour: currentHour,
    points: incomingHourlyTrends[deviceId] || []
  };
};

const recordIncomingTrend3s = async (
  deviceId: string,
  data: {
    voltage: number;
    vR: number;
    vS: number;
    vT: number;
    activePower: number;
    pR: number;
    pS: number;
    pT: number;
    currentA?: number;
    currentB?: number;
    currentC?: number;
  }
) => {
  if (!incomingHourlyTrends[deviceId]) return;
  const now = new Date();
  const slot3sMs = Math.floor(now.getTime() / 3000) * 3000;
  const slotDate = new Date(slot3sMs);
  const wib = getWibDateTime(slotDate);
  const currentHour = wib.hour;

  // Record strictly once per 3-second slot without skipping slots
  if (lastRecordedSlot5s[deviceId] !== wib.tStampStr) {
    lastRecordedSlot5s[deviceId] = wib.tStampStr;
    lastTrendHour[deviceId] = currentHour;

    const timeStr = wib.timeStr;
    const point: IncomingTrend5sPoint = {
      time: timeStr,
      hour: currentHour,
      voltage: Number(data.voltage.toFixed(3)),
      vR: Number(data.vR.toFixed(3)),
      vS: Number(data.vS.toFixed(3)),
      vT: Number(data.vT.toFixed(3)),
      activePower: Math.abs(Number(data.activePower.toFixed(1))),
      pR: Math.abs(Number(data.pR.toFixed(1))),
      pS: Math.abs(Number(data.pS.toFixed(1))),
      pT: Math.abs(Number(data.pT.toFixed(1))),
      ts: slot3sMs
    };

    const pool = getPostgresPool();

    // Maintain continuous 1-hour rolling window in memory: discard points older than 3600 seconds
    const oneHourAgoMs = slot3sMs - 3600 * 1000;
    incomingHourlyTrends[deviceId] = (incomingHourlyTrends[deviceId] || []).filter(
      (p) => (p.ts || 0) >= oneHourAgoMs && p.time !== timeStr
    );
    incomingHourlyTrends[deviceId].push(point);
    if (incomingHourlyTrends[deviceId].length > 1200) {
      incomingHourlyTrends[deviceId].shift();
    }

    // Strictly keep only the latest 1 hour (3600 seconds) in electric_incoming_trend_5s and prevent duplicate rows
    const purgeDate = new Date(slot3sMs - 3600 * 1000);
    const purgeWib = getWibDateTime(purgeDate);

    try {
      await pool.query(
        `DELETE FROM electric_incoming_trend_5s WHERE (device_id = $1 AND t_stamp = $2) OR t_stamp < $3`,
        [deviceId, wib.tStampStr, purgeWib.tStampStr]
      );
      await pool.query(`
        INSERT INTO electric_incoming_trend_5s (
          device_id, t_stamp, hour, volt_ll, volt_ab, volt_bc, volt_ca,
          active_power, current_a, current_b, current_c
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11
        )
      `, [
        deviceId,
        wib.tStampStr,
        currentHour,
        point.voltage,
        point.vR,
        point.vS,
        point.vT,
        point.activePower,
        data.currentA ?? null,
        data.currentB ?? null,
        data.currentC ?? null
      ]);
    } catch (err: any) {
      logger.warn(`Failed to insert 3s trend to electric_incoming_trend_5s for ${deviceId}: ${err.message}`);
    }

    const io = getSocketServer();
    if (io) {
      io.emit("electricity:trend_3s", {
        deviceId,
        point,
        hour: currentHour,
        isHourChange: false
      });
    }
  }
};

const broadcastLiveTelemetry = (deviceId: string, pgPq: any) => {
  const io = getSocketServer();
  if (!io) return;

  const isPln = deviceId === "Cubicle_PLN_PM8000";
  const statusVal = isPln
    ? (pgPq.status_pm8000 ?? pgPq.status)
    : (pgPq.status_pm5500 ?? pgPq.status_pm5500_wf1 ?? pgPq.status_pm5500_wf2 ?? pgPq.status_pm5560 ?? pgPq.status);
  const isConnected = statusVal !== null && statusVal !== undefined ? Boolean(statusVal) : true;
  if (!isConnected) {
    broadcastLiveTelemetryOffline(deviceId);
    return;
  }
  const rawActive = pgPq.active_power !== undefined ? pgPq.active_power : pgPq.active_power_total;
  const activePowerVal = rawActive !== null ? (Math.abs(Number(rawActive)) > 10000 ? Number(rawActive) / 1000.0 : Number(rawActive)) : 0;
  const reactivePowerVal = pgPq.reactive_power_total !== null ? (Number(pgPq.reactive_power_total) > 10000 ? Number(pgPq.reactive_power_total) / 1000.0 : Number(pgPq.reactive_power_total)) : 0;
  const apparentPowerVal = pgPq.apparent_power_total !== null ? (Number(pgPq.apparent_power_total) > 10000 ? Number(pgPq.apparent_power_total) / 1000.0 : Number(pgPq.apparent_power_total)) : 0;
  const pfVal = pgPq.power_factor !== null && pgPq.power_factor !== undefined ? Number(pgPq.power_factor) : null;
  const freqVal = pgPq.frequency !== null ? Number(pgPq.frequency) : 50.0;
  const voltLAvg = pgPq.volt_ll !== null ? (Number(pgPq.volt_ll) > 1000 ? Number(pgPq.volt_ll) / 1000.0 : Number(pgPq.volt_ll)) : 20.0;
  const voltABVal = pgPq.volt_ab !== null ? (Number(pgPq.volt_ab) > 1000 ? Number(pgPq.volt_ab) / 1000.0 : Number(pgPq.volt_ab)) : 20.0;
  const voltBCVal = pgPq.volt_bc !== null ? (Number(pgPq.volt_bc) > 1000 ? Number(pgPq.volt_bc) / 1000.0 : Number(pgPq.volt_bc)) : 20.0;
  const voltCAVal = pgPq.volt_ca !== null ? (Number(pgPq.volt_ca) > 1000 ? Number(pgPq.volt_ca) / 1000.0 : Number(pgPq.volt_ca)) : 20.0;
  const currentAVal = pgPq.current_a !== null ? Number(pgPq.current_a) : 0;
  const currentBVal = pgPq.current_b !== null ? Number(pgPq.current_b) : 0;
  const currentCVal = pgPq.current_c !== null ? Number(pgPq.current_c) : 0;
  
  let vUnbVal = 0;
  const rawVUnb = pgPq.voltage_unbalance !== null ? Number(pgPq.voltage_unbalance) : null;
  if (rawVUnb !== null) {
    if (isPln) {
      vUnbVal = rawVUnb < 0.1 ? rawVUnb * 100.0 : rawVUnb;
    } else {
      // For Feeder_WF1_PM5560 and Feeder_WF2_PM5500, PM5500/5560 outputs percentage directly (e.g. 0.51%)
      vUnbVal = rawVUnb < 0.05 ? rawVUnb * 100.0 : rawVUnb;
    }
  }
  let iUnbVal = 0;
  const rawIUnb = pgPq.current_unbalance !== null ? Number(pgPq.current_unbalance) : null;
  if (rawIUnb !== null) {
    if (isPln) {
      iUnbVal = rawIUnb < 0.1 ? rawIUnb * 100.0 : rawIUnb;
    } else {
      iUnbVal = rawIUnb < 0.05 ? rawIUnb * 100.0 : rawIUnb;
    }
  }

  let thdVR = 0, thdVS = 0, thdVT = 0;
  const rawThdVA = pgPq.thd_volt_a !== null ? Number(pgPq.thd_volt_a) : null;
  const rawThdVB = pgPq.thd_volt_b !== null ? Number(pgPq.thd_volt_b) : null;
  const rawThdVC = pgPq.thd_volt_c !== null ? Number(pgPq.thd_volt_c) : null;
  if (rawThdVA !== null) thdVR = rawThdVA < 1.0 ? rawThdVA * 100.0 : rawThdVA;
  if (rawThdVB !== null) thdVS = rawThdVB < 1.0 ? rawThdVB * 100.0 : rawThdVB;
  if (rawThdVC !== null) thdVT = rawThdVC < 1.0 ? rawThdVC * 100.0 : rawThdVC;
  const thdVVVal = (thdVR + thdVS + thdVT) / 3.0;

  let thdIR = 0, thdIS = 0, thdIT = 0;
  const rawThdIA = pgPq.thd_current_a !== null ? Number(pgPq.thd_current_a) : null;
  const rawThdIB = pgPq.thd_current_b !== null ? Number(pgPq.thd_current_b) : null;
  const rawThdIC = pgPq.thd_current_c !== null ? Number(pgPq.thd_current_c) : null;
  if (rawThdIA !== null) thdIR = rawThdIA < 1.0 ? rawThdIA * 100.0 : rawThdIA;
  if (rawThdIB !== null) thdIS = rawThdIB < 1.0 ? rawThdIB * 100.0 : rawThdIB;
  if (rawThdIC !== null) thdIT = rawThdIC < 1.0 ? rawThdIC * 100.0 : rawThdIC;
  const thdIIVal = (thdIR + thdIS + thdIT) / 3.0;

  // In 20 kV medium voltage system, phase voltages correspond directly to 20 kV line voltage readings
  const vln1 = voltABVal;
  const vln2 = voltBCVal;
  const vln3 = voltCAVal;

  const telemetryPqData = {
    activePower: Number(activePowerVal.toFixed(1)),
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
    voltage: Number(voltLAvg.toFixed(2)),
    status: isConnected,
    peakDemand: (pgPq.peak_demand !== undefined && pgPq.peak_demand !== null) ? Number(Number(pgPq.peak_demand).toFixed(2)) : null,
    exportPln: (pgPq.export_pln !== undefined && pgPq.export_pln !== null) ? Number(Number(pgPq.export_pln).toFixed(3)) : null
  };

  latestIncomingTelemetry[deviceId] = {
    data: {
      ...pgPq,
      ...telemetryPqData,
      pqData: telemetryPqData
    },
    ts: Date.now()
  };

  const iTotal = currentAVal + currentBVal + currentCVal;
  const pR = iTotal > 0 ? (activePowerVal * (currentAVal / iTotal)) : (activePowerVal / 3.0);
  const pS = iTotal > 0 ? (activePowerVal * (currentBVal / iTotal)) : (activePowerVal / 3.0);
  const pT = iTotal > 0 ? (activePowerVal * (currentCVal / iTotal)) : (activePowerVal / 3.0);

  recordIncomingTrend3s(deviceId, {
    voltage: voltLAvg > 0 ? voltLAvg : voltABVal,
    vR: voltABVal,
    vS: voltBCVal,
    vT: voltCAVal,
    activePower: activePowerVal,
    pR,
    pS,
    pT,
    currentA: currentAVal,
    currentB: currentBVal,
    currentC: currentCVal
  });

  io.emit("electricity:live_update", {
    deviceId,
    status: isConnected,
    online: isConnected,
    pqData: telemetryPqData
  });
};
const broadcastLiveTelemetryOffline = (deviceId: string) => {
  const prevEnergy = latestIncomingTelemetry[deviceId]?.data?.totalKwh
    ?? latestIncomingTelemetry[deviceId]?.data?.activeEnergy
    ?? latestIncomingTelemetry[deviceId]?.data?.active_energy
    ?? null;
  const prevExport = latestIncomingTelemetry[deviceId]?.data?.exportPln
    ?? latestIncomingTelemetry[deviceId]?.data?.export_pln
    ?? null;

  const offlinePqData = {
    activePower: 0,
    reactivePower: 0,
    apparentPower: 0,
    pf: null,
    pfStatus: "offline",
    freq: null,
    vUnb: null,
    iUnb: null,
    thdV: null,
    thdI: null,
    vll1: null,
    vll2: null,
    vll3: null,
    vln1: null,
    vln2: null,
    vln3: null,
    current1: null,
    current2: null,
    current3: null,
    vR: null,
    vS: null,
    vT: null,
    iR: null,
    iS: null,
    iT: null,
    thdV_R: null,
    thdV_S: null,
    thdV_T: null,
    thdI_R: null,
    thdI_S: null,
    thdI_T: null,
    voltage: null,
    status: false,
    status_pm8000: false,
    status_pm5500: false,
    peakDemand: null,
    totalKwh: prevEnergy,
    activeEnergy: prevEnergy,
    active_energy: prevEnergy,
    exportPln: prevExport,
    export_pln: prevExport
  };

  latestIncomingTelemetry[deviceId] = {
    data: {
      online: false,
      error: "Sensor Offline / Tidak Merespons",
      ...offlinePqData,
      pqData: offlinePqData
    },
    ts: Date.now()
  };

  // Record 0 in 3-second FIFO trend so incoming charts drop to 0 rather than staying stuck or jumping
  recordIncomingTrend3s(deviceId, {
    voltage: 0,
    vR: 0,
    vS: 0,
    vT: 0,
    activePower: 0,
    pR: 0,
    pS: 0,
    pT: 0,
    currentA: 0,
    currentB: 0,
    currentC: 0
  });

  const io = getSocketServer();
  if (!io) return;
  io.emit("electricity:live_update", {
    deviceId,
    status: false,
    online: false,
    error: "Sensor Offline / Tidak Merespons",
    pqData: offlinePqData
  });
};

let lastElectricityMinuteStr = "";
let lastElectricityHour = -1;

const parseSolarApi = (data: any, ts: Date): SolarLiveState => {
  const p1 = data?.POI_1 || {};
  const p2 = data?.POI_2 || {};
  const poi1Status = parseStatusBool(p1.Status_POI_1) ?? false;
  const poi2Status = parseStatusBool(p2.Status_POI_2) ?? false;
  const rawPeak1 = p1.Peak_Demand_ScaleKw_POI_1 ?? p1.Peak_Demand_ScaleKW_POI_1;
  const rawPeak2 = p2.Peak_Demand_ScaleKw_POI_2 ?? p2.Peak_Demand_ScaleKW_POI_2;
  const rawPf1 = p1.PFO_POI_1 ?? p1.PF0_POI_1 ?? p1.Power_Factor_POI_1 ?? p1.PF_POI_1 ?? p1.PowerFactor_POI_1 ?? p1.CosPhi_POI_1;
  const pf1 = poi1Status ? normalizePowerFactor(rawPf1) : null;
  const p1Kw = poi1Status
    ? (typeof p1.Scale_Total_KW_POI_1 === "number" ? p1.Scale_Total_KW_POI_1 : (Number(p1.Scale_Total_KW_POI_1) || 0))
    : 0;

  const rawPf2 = p2.PFO_POI_2 ?? p2.PF0_POI_2 ?? p2.Power_Factor_POI_2 ?? p2.PF_POI_2 ?? p2.PowerFactor_POI_2 ?? p2.CosPhi_POI_2;
  const pf2 = poi2Status ? normalizePowerFactor(rawPf2) : null;
  const p2Kw = poi2Status
    ? (typeof p2.Scale_Total_KW_POI_2 === "number" ? p2.Scale_Total_KW_POI_2 : (Number(p2.Scale_Total_KW_POI_2) || 0))
    : 0;

  const poi1 = {
    status: poi1Status,
    activePower: p1Kw,
    peakDemand: poi1Status && rawPeak1 !== undefined && rawPeak1 !== null ? (Number(rawPeak1) || 0) : 0,
    totalKwh: typeof p1.Total_KWH_POI_1 === "number" ? p1.Total_KWH_POI_1 : (Number(p1.Total_KWH_POI_1) || 0),
    totalKvarh: typeof p1.Total_KVARH_POI_1 === "number" ? p1.Total_KVARH_POI_1 : (Number(p1.Total_KVARH_POI_1) || 0),
    frequency: poi1Status && p1.Frequency_POI_1 !== undefined && p1.Frequency_POI_1 !== null ? Number(p1.Frequency_POI_1) : null,
    voltAb: poi1Status && p1.Volt_AB_POI_1 !== undefined && p1.Volt_AB_POI_1 !== null ? Number(p1.Volt_AB_POI_1) : null,
    voltBc: poi1Status && p1.Volt_BC_POI_1 !== undefined && p1.Volt_BC_POI_1 !== null ? Number(p1.Volt_BC_POI_1) : null,
    voltCa: poi1Status && p1.Volt_CA_POI_1 !== undefined && p1.Volt_CA_POI_1 !== null ? Number(p1.Volt_CA_POI_1) : null,
    voltAn: poi1Status && p1.Volt_AN_POI_1 !== undefined && p1.Volt_AN_POI_1 !== null ? Number(p1.Volt_AN_POI_1) : null,
    voltBn: poi1Status && p1.Volt_BN_POI_1 !== undefined && p1.Volt_BN_POI_1 !== null ? Number(p1.Volt_BN_POI_1) : null,
    voltCn: poi1Status && p1.Volt_CN_POI_1 !== undefined && p1.Volt_CN_POI_1 !== null ? Number(p1.Volt_CN_POI_1) : null,
    powerFactor: pf1,
  };
  const poi2 = {
    status: poi2Status,
    activePower: p2Kw,
    peakDemand: poi2Status && rawPeak2 !== undefined && rawPeak2 !== null ? (Number(rawPeak2) || 0) : 0,
    totalKwh: typeof p2.Total_KWH_POI_2 === "number" ? p2.Total_KWH_POI_2 : (Number(p2.Total_KWH_POI_2) || 0),
    totalKvarh: typeof p2.Total_KVARH_POI_2 === "number" ? p2.Total_KVARH_POI_2 : (Number(p2.Total_KVARH_POI_2) || 0),
    frequency: poi2Status && p2.Frequency_POI_2 !== undefined && p2.Frequency_POI_2 !== null ? Number(p2.Frequency_POI_2) : null,
    voltAb: poi2Status && p2.Volt_AB_POI_2 !== undefined && p2.Volt_AB_POI_2 !== null ? Number(p2.Volt_AB_POI_2) : null,
    voltBc: poi2Status && p2.Volt_BC_POI_2 !== undefined && p2.Volt_BC_POI_2 !== null ? Number(p2.Volt_BC_POI_2) : null,
    voltCa: poi2Status && p2.Volt_CA_POI_2 !== undefined && p2.Volt_CA_POI_2 !== null ? Number(p2.Volt_CA_POI_2) : null,
    voltAn: poi2Status && p2.Volt_AN_POI_2 !== undefined && p2.Volt_AN_POI_2 !== null ? Number(p2.Volt_AN_POI_2) : null,
    voltBn: poi2Status && p2.Volt_BN_POI_2 !== undefined && p2.Volt_BN_POI_2 !== null ? Number(p2.Volt_BN_POI_2) : null,
    voltCn: poi2Status && p2.Volt_CN_POI_2 !== undefined && p2.Volt_CN_POI_2 !== null ? Number(p2.Volt_CN_POI_2) : null,
    powerFactor: pf2,
  };
  return {
    t_stamp: ts,
    online: poi1Status || poi2Status,
    status: poi1Status || poi2Status,
    poi1,
    poi2,
    totalKwh: poi1.totalKwh + poi2.totalKwh
  };
};

let cachedWorkingBaseUrl = "http://10.3.164.3:8088";
const CANDIDATE_BASES = [
  "http://10.3.164.3:8088",
  "http://10.3.161.3:8088"
];
const baseFailureCooldown: Record<string, number> = {};

export const getWorkingBaseUrl = () => cachedWorkingBaseUrl;
export const latestRawApiData: Record<string, { data: any; ts: number }> = {};

export interface PowerDistributionIncomingItem {
  status: boolean | null;
  activePower: number | null;
  pf: number | null;
  voltage: number | null;
}

export interface PowerDistributionLiveSnapshot {
  bootId: number;
  seq: number;
  serverTs: number;
  t_stamp: Date;
  incoming: {
    pln: PowerDistributionIncomingItem;
    wf1: PowerDistributionIncomingItem;
    wf2: PowerDistributionIncomingItem;
  };
  solar: {
    online: boolean | null;
    poi1: {
      status: boolean | null;
      activePower: number | null;
      powerFactor: number | null;
    };
    poi2: {
      status: boolean | null;
      activePower: number | null;
      powerFactor: number | null;
    };
  };
  powerMeters: ElectricPmRecord[];
}

const DISTRIBUTION_SERVER_BOOT_ID = Date.now();
let distributionLiveSeq = 0;
let latestDistributionLiveSnapshot: PowerDistributionLiveSnapshot | null = null;

export const getLatestPowerDistributionLive = (): PowerDistributionLiveSnapshot | null => {
  return latestDistributionLiveSnapshot;
};

const commitPowerDistributionLiveSnapshot = (ts: Date) => {
  const pln = getLatestIncomingTelemetry("Cubicle_PLN_PM8000");
  const wf1 = getLatestIncomingTelemetry("Feeder_WF1_PM5560");
  const wf2 = getLatestIncomingTelemetry("Feeder_WF2_PM5500");
  const solar = getLatestSolarLiveState();
  const powerMeters = getLatestEwLiveRecords("all") || [];

  const toIncomingItem = (tel: any): PowerDistributionIncomingItem => {
    if (!tel) {
      return { status: null, activePower: null, pf: null, voltage: null };
    }
    const pq = tel.pqData || tel;
    const isOnline =
      typeof tel.online === "boolean"
        ? tel.online
        : typeof tel.status === "boolean"
        ? tel.status
        : typeof pq.status === "boolean"
        ? pq.status
        : pq.pfStatus === "offline"
        ? false
        : null;
    const activePower =
      isOnline === false
        ? null
        : pq.activePower !== undefined && pq.activePower !== null && Number.isFinite(Number(pq.activePower))
        ? Number(Number(pq.activePower).toFixed(1))
        : null;
    const pf =
      isOnline === false
        ? null
        : pq.pf !== undefined && pq.pf !== null && Number.isFinite(Number(pq.pf))
        ? Number(pq.pf)
        : null;
    const rawVolt = pq.vll1 ?? pq.voltage;
    const voltage =
      isOnline === false
        ? null
        : rawVolt !== undefined && rawVolt !== null && Number.isFinite(Number(rawVolt))
        ? Number(rawVolt)
        : null;
    return { status: isOnline, activePower, pf, voltage };
  };

  distributionLiveSeq += 1;
  latestDistributionLiveSnapshot = {
    bootId: DISTRIBUTION_SERVER_BOOT_ID,
    seq: distributionLiveSeq,
    serverTs: Date.now(),
    t_stamp: ts,
    incoming: {
      pln: toIncomingItem(pln),
      wf1: toIncomingItem(wf1),
      wf2: toIncomingItem(wf2),
    },
    solar: {
      online: solar ? Boolean(solar.online) : null,
      poi1: {
        status: solar?.poi1 ? Boolean(solar.poi1.status) : null,
        activePower:
          solar?.poi1?.status === false
            ? null
            : solar?.poi1?.activePower !== undefined && solar?.poi1?.activePower !== null
            ? Number(solar.poi1.activePower)
            : null,
        powerFactor:
          solar?.poi1?.status === false
            ? null
            : solar?.poi1?.powerFactor !== undefined && solar?.poi1?.powerFactor !== null
            ? Number(solar.poi1.powerFactor)
            : null,
      },
      poi2: {
        status: solar?.poi2 ? Boolean(solar.poi2.status) : null,
        activePower:
          solar?.poi2?.status === false
            ? null
            : solar?.poi2?.activePower !== undefined && solar?.poi2?.activePower !== null
            ? Number(solar.poi2.activePower)
            : null,
        powerFactor:
          solar?.poi2?.status === false
            ? null
            : solar?.poi2?.powerFactor !== undefined && solar?.poi2?.powerFactor !== null
            ? Number(solar.poi2.powerFactor)
            : null,
      },
    },
    powerMeters: powerMeters.map((r) => ({ ...r })),
  };
};

export const getLatestElectricityOverviewLive = () => {
  const plnTelemetry = getLatestIncomingTelemetry("Cubicle_PLN_PM8000");
  const wf1Telemetry = getLatestIncomingTelemetry("Feeder_WF1_PM5560");
  const wf2Telemetry = getLatestIncomingTelemetry("Feeder_WF2_PM5500");
  const solarLive = getLatestSolarLiveState();

  const nowTs = Date.now();
  const plnEntry = latestRawApiData["electric_pln"];
  const plnRaw = plnEntry && (nowTs - plnEntry.ts < 4000) ? plnEntry.data : null;

  const wf1Entry = latestRawApiData["electric_wf1"];
  const wf1Raw = wf1Entry && (nowTs - wf1Entry.ts < 4000) ? wf1Entry.data : null;

  const wf2Entry = latestRawApiData["electric_wf2"];
  const wf2Raw = wf2Entry && (nowTs - wf2Entry.ts < 4000) ? wf2Entry.data : null;

  const pltsEntry = latestRawApiData["electric_plts"];
  const pltsRaw = pltsEntry && (nowTs - pltsEntry.ts < 4000) ? pltsEntry.data : null;

  const ew21Raw = latestRawApiData["electric_ew21"]?.data || null;
  const ew22Raw = latestRawApiData["electric_ew22"]?.data || null;
  const ew23Raw = latestRawApiData["electric_ew23"]?.data || null;

  // Status checks from raw API endpoints & telemetry:
  const isPlnOnline = plnRaw 
    ? (plnRaw.Status_PM8000 !== false && plnRaw.status_pm8000 !== false) 
    : (plnTelemetry?.status !== false && plnTelemetry?.online !== false);

  const isWf1Online = wf1Raw 
    ? (wf1Raw.Status_PM5500_WF1 !== false && wf1Raw.Status_PM5560 !== false && wf1Raw.Status_PM5500 !== false) 
    : (wf1Telemetry?.status !== false && wf1Telemetry?.online !== false);

  const isWf2Online = wf2Raw 
    ? (wf2Raw.Status_PM5500_WF2 !== false && wf2Raw.Status_PM5500_WF1 !== false && wf2Raw.Status_PM5500 !== false) 
    : (wf2Telemetry?.status !== false && wf2Telemetry?.online !== false);

  const poi1Online = pltsRaw?.POI_1 
    ? Boolean(pltsRaw.POI_1.Status_POI_1) 
    : (solarLive?.poi1?.status !== false);

  const poi2Online = pltsRaw?.POI_2 
    ? Boolean(pltsRaw.POI_2.Status_POI_2) 
    : (solarLive?.poi2?.status !== false);

  const isSolarOnline = poi1Online || poi2Online;

  const plnKw = plnTelemetry?.activePower ?? (plnRaw?.Active_Power ? (Number(plnRaw.Active_Power) > 10000 ? Number(plnRaw.Active_Power) / 1000.0 : Number(plnRaw.Active_Power)) : null);

  const wf1Kw = wf1Telemetry?.activePower ?? (wf1Raw?.Active_Power_Total ? Number(wf1Raw.Active_Power_Total) : null);

  const wf2Kw = wf2Telemetry?.activePower ?? (wf2Raw?.Active_Power_Total ? Number(wf2Raw.Active_Power_Total) : null);

  const poi1Kw = pltsRaw?.POI_1?.Scale_Total_KW_POI_1 !== undefined ? Number(pltsRaw.POI_1.Scale_Total_KW_POI_1) : (solarLive?.poi1?.activePower ?? null);

  const poi2Kw = pltsRaw?.POI_2?.Scale_Total_KW_POI_2 !== undefined ? Number(pltsRaw.POI_2.Scale_Total_KW_POI_2) : (solarLive?.poi2?.activePower ?? null);

  const totalSolarKw = (poi1Kw !== null || poi2Kw !== null)
    ? ((poi1Kw ?? 0) + (poi2Kw ?? 0)) 
    : null;

  const rawPlnPeak = plnRaw ? (plnRaw.Peak_Demand_W ?? plnRaw.Peak_Demand_w ?? plnRaw.PeakDemand_W ?? plnRaw.peak_demand_w ?? plnRaw.Peak_Demand ?? plnRaw.peak_demand) : null;
  const plnPeakKw = (rawPlnPeak !== null && rawPlnPeak !== undefined && !isNaN(Number(rawPlnPeak)))
    ? (Number(rawPlnPeak) > 10000 ? Number(rawPlnPeak) / 1000.0 : Number(rawPlnPeak))
    : (plnTelemetry?.peakDemand !== undefined && plnTelemetry?.peakDemand !== null ? Number(plnTelemetry.peakDemand) : null);

  return {
    t_stamp: new Date(),
    pln: {
      online: isPlnOnline,
      activePower: plnKw,
      powerFactor: isPlnOnline ? (plnTelemetry?.pf ?? (plnRaw?.Power_Factor !== undefined ? Math.abs(Number(plnRaw.Power_Factor)) : null)) : null,
      peakDemand: isPlnOnline ? plnPeakKw : null,
      raw: plnRaw
    },
    wf1: {
      online: isWf1Online,
      activePower: wf1Kw,
      powerFactor: isWf1Online ? (wf1Telemetry?.pf ?? (wf1Raw?.Power_Factor !== undefined ? Math.abs(Number(wf1Raw.Power_Factor)) : null)) : null,
      raw: wf1Raw
    },
    wf2: {
      online: isWf2Online,
      activePower: wf2Kw,
      powerFactor: isWf2Online ? (wf2Telemetry?.pf ?? (wf2Raw?.Power_Factor !== undefined ? Math.abs(Number(wf2Raw.Power_Factor)) : null)) : null,
      raw: wf2Raw
    },
    solar: {
      online: isSolarOnline,
      totalKw: totalSolarKw,
      poi1: {
        online: poi1Online,
        activePower: poi1Kw,
        peakDemand: poi1Online ? ((pltsRaw?.POI_1?.Peak_Demand_ScaleKw_POI_1 ?? pltsRaw?.POI_1?.Peak_Demand_ScaleKW_POI_1) !== undefined && (pltsRaw?.POI_1?.Peak_Demand_ScaleKw_POI_1 ?? pltsRaw?.POI_1?.Peak_Demand_ScaleKW_POI_1) !== null ? Number(pltsRaw.POI_1.Peak_Demand_ScaleKw_POI_1 ?? pltsRaw.POI_1.Peak_Demand_ScaleKW_POI_1) : (solarLive?.poi1?.peakDemand ?? null)) : null,
        totalKwh: pltsRaw?.POI_1?.Total_KWH_POI_1 !== undefined ? Number(pltsRaw.POI_1.Total_KWH_POI_1) : (solarLive?.poi1?.totalKwh ?? null)
      },
      poi2: {
        online: poi2Online,
        activePower: poi2Kw,
        peakDemand: poi2Online ? ((pltsRaw?.POI_2?.Peak_Demand_ScaleKw_POI_2 ?? pltsRaw?.POI_2?.Peak_Demand_ScaleKW_POI_2) !== undefined && (pltsRaw?.POI_2?.Peak_Demand_ScaleKw_POI_2 ?? pltsRaw?.POI_2?.Peak_Demand_ScaleKW_POI_2) !== null ? Number(pltsRaw.POI_2.Peak_Demand_ScaleKw_POI_2 ?? pltsRaw.POI_2.Peak_Demand_ScaleKW_POI_2) : (solarLive?.poi2?.peakDemand ?? null)) : null,
        totalKwh: pltsRaw?.POI_2?.Total_KWH_POI_2 !== undefined ? Number(pltsRaw.POI_2.Total_KWH_POI_2) : (solarLive?.poi2?.totalKwh ?? null)
      },
      raw: pltsRaw
    },
    rawEndpoints: {
      electric_pln: plnRaw,
      electric_wf1: wf1Raw,
      electric_wf2: wf2Raw,
      electric_plts: pltsRaw,
      electric_ew21: ew21Raw,
      electric_ew22: ew22Raw,
      electric_ew23: ew23Raw
    }
  };
};

const fetchApiData = async (endpoint: string) => {
  if (endpoint.startsWith("http://") || endpoint.startsWith("https://")) {
    return await fetchJsonWithTimeout(endpoint, 1200).catch(() => null);
  }
  const now = Date.now();
  // Try available bases, prioritizing healthy non-cooldown bases
  const orderedBases = [cachedWorkingBaseUrl, ...CANDIDATE_BASES.filter((b) => b !== cachedWorkingBaseUrl)]
    .sort((a, b) => {
      const aCool = (baseFailureCooldown[a] && now < baseFailureCooldown[a]) ? 1 : 0;
      const bCool = (baseFailureCooldown[b] && now < baseFailureCooldown[b]) ? 1 : 0;
      return aCool - bCool;
    });

  for (const base of orderedBases) {
    try {
      const res = await fetchJsonWithTimeout(`${base}/system/webdev/Utility_Dashboard/${endpoint}`, 1200);
      if (res) {
        cachedWorkingBaseUrl = base;
        delete baseFailureCooldown[base];
        return res;
      }
    } catch {
      baseFailureCooldown[base] = Date.now() + 30000;
    }
  }
  return null;
};

export const fetchEwEndpointRaw = async (
  groupId: "ew21" | "ew22" | "ew23"
): Promise<{ raw: any | null; source: "live_http" | "live_cache" | "unreachable" }> => {
  const endpoint = `electric_${groupId}`;
  try {
    const live = await fetchApiData(endpoint);
    if (live && typeof live === "object") {
      latestRawApiData[endpoint] = { data: live, ts: Date.now() };
      return { raw: live, source: "live_http" };
    }
  } catch {
    // Fall back to recent in-memory raw cache below
  }
  const cached = latestRawApiData[endpoint];
  if (cached?.data && Date.now() - cached.ts < 120_000) {
    return { raw: cached.data, source: "live_cache" };
  }
  return { raw: null, source: "unreachable" };
};

export const discoverAllEwEndpointsRaw = async (): Promise<
  Array<{
    groupId: "ew21" | "ew22" | "ew23";
    endpoint: string;
    label: string;
    suggestedFactory: "Factory 1" | "Factory 2";
    reachable: boolean;
    source: "live_http" | "live_cache" | "unreachable";
    raw: any | null;
  }>
> => {
  const defs: Array<{
    groupId: "ew21" | "ew22" | "ew23";
    endpoint: string;
    label: string;
    suggestedFactory: "Factory 1" | "Factory 2";
  }> = [
    { groupId: "ew21", endpoint: "electric_ew21", label: "EW21 (Factory 1)", suggestedFactory: "Factory 1" },
    { groupId: "ew22", endpoint: "electric_ew22", label: "EW22 (Factory 2)", suggestedFactory: "Factory 2" },
    { groupId: "ew23", endpoint: "electric_ew23", label: "EW23 (Factory 2 / Incoming)", suggestedFactory: "Factory 2" }
  ];
  return Promise.all(
    defs.map(async (d) => {
      const { raw, source } = await fetchEwEndpointRaw(d.groupId);
      return {
        ...d,
        reachable: raw !== null,
        source,
        raw
      };
    })
  );
};

export interface DynamicCustomPm {
  id: number;
  config_key: string;
  label: string;
  endpoint_url: string;
  json_key?: string;
  pm_id: string;
  group_id: string;
}

let cachedDynamicCustomPms: DynamicCustomPm[] = [];
let lastDynamicPmFetch = 0;

export const refreshDynamicCustomPmSources = async (): Promise<void> => {
  const pool = getPostgresPool();
  try {
    const res = await pool.query(`
      SELECT id, config_key, label, value
      FROM electricity_config
      WHERE enabled = true
        AND value->>'endpoint_url' IS NOT NULL
        AND length(trim(value->>'endpoint_url')) > 0
    `);
    const list: DynamicCustomPm[] = [];

    for (const r of res.rows) {
      const val = r.value || {};
      const endpoint = String(val.endpoint_url || "").trim();
      const rawPmId = String(val.pm_id || val.json_key || r.config_key).toUpperCase().replace(/[^A-Z0-9_]/g, "");
      const normalizedPmId = (rawPmId.startsWith("PM") ? rawPmId : `PM${rawPmId}`).replace(/^PM_(\d+)$/, "PM$1");
      const dept = String(val.department || "Utility").toLowerCase();
      const epLower = endpoint.toLowerCase();
      const groupId = epLower.includes("electric_ew21")
        ? "ew21"
        : epLower.includes("electric_ew22")
          ? "ew22"
          : epLower.includes("electric_ew23")
            ? "ew23"
            : dept === "hvac"
              ? "hvac"
              : dept === "utility"
                ? "utility"
                : "custom";

      list.push({
        id: r.id,
        config_key: r.config_key,
        label: r.label,
        endpoint_url: endpoint,
        json_key: val.json_key ? String(val.json_key).trim() : undefined,
        pm_id: normalizedPmId,
        group_id: groupId
      });
    }
    cachedDynamicCustomPms = list;
    lastDynamicPmFetch = Date.now();
    await refreshDynamicPmCatalog().catch(() => {});
  } catch (err: any) {
    logger.warn(`Failed to refresh dynamic custom PM sources: ${err.message}`);
  }
};

const isRegisteredPmInSystem = (pmId: string): boolean => {
  const up = String(pmId || "").toUpperCase().trim();
  const norm = up.replace(/^PM_(\d+)$/, "PM$1");
  if (isKnownCatalogPm(up) || isKnownCatalogPm(norm)) return true;
  for (const grp of Object.values(EW_GROUP_PMS)) {
    if (grp.includes(up) || grp.includes(norm)) return true;
  }
  for (const c of cachedDynamicCustomPms) {
    const cUp = c.pm_id.toUpperCase();
    const cNorm = cUp.replace(/^PM_(\d+)$/, "PM$1");
    if (cUp === up || cNorm === norm) return true;
  }
  return false;
};

const insertHvacMinuteTelemetry = async (retainLive: HvacRetainLiveState, minuteTs: Date) => {
  const pool = getPostgresPool();

  const calcAvg = (a: any, b: any): number | null => {
    const numA = (typeof a === "number" && !isNaN(a)) ? a : (typeof a === "string" && a.trim() !== "" && !isNaN(Number(a)) ? Number(a) : null);
    const numB = (typeof b === "number" && !isNaN(b)) ? b : (typeof b === "string" && b.trim() !== "" && !isNaN(Number(b)) ? Number(b) : null);
    if (numA !== null && numB !== null) return Number(((numA + numB) / 2).toFixed(3));
    if (numA !== null) return Number(numA.toFixed(3));
    if (numB !== null) return Number(numB.toFixed(3));
    return null;
  };

  const toNum = (v: any): number | null => {
    if (typeof v === "number" && !isNaN(v)) return Number(v.toFixed(3));
    if (typeof v === "string" && v.trim() !== "" && !isNaN(Number(v))) return Number(Number(v).toFixed(3));
    return null;
  };

  const toBool = (v: any): boolean | null => {
    if (typeof v === "boolean") return v;
    if (v === 1 || v === "1" || v === "true") return true;
    if (v === 0 || v === "0" || v === "false") return false;
    return null;
  };

  const p1 = retainLive.PLC1_AHU1_Utl || {};
  const p2 = retainLive.PLC2_AHU2 || {};
  const p3 = retainLive.PLC2_AHU3 || {};

  const rows = [
    // AHU-01
    {
      id_device: "ahu-01",
      temp_a: toNum(p1.ACT_RTx_1A),
      temp_b: toNum(p1.ACT_RTx_1B),
      avg_temp: calcAvg(p1.ACT_RTx_1A, p1.ACT_RTx_1B),
      humidity_a: toNum(p1.ACT_RHx_1A),
      humidity_b: toNum(p1.ACT_RHx_1B),
      avg_humidity: calcAvg(p1.ACT_RHx_1A, p1.ACT_RHx_1B),
      return_air_temp: toNum(p1.ACT_RATx_1),
      return_air_humidity: toNum(p1.ACT_RAHx_1),
      fan_capacity: toNum(p1.ACT_SF01_CAP),
      fan_speed: toNum(p1.ACT_SF01_SPD),
      fan_speed_b: null,
      fan_current: toNum(p1.ACT_SF01_CUR),
      heater_capacity: toNum(p1.ACT_EH01_CAP),
      status_fan: toBool(p1.xIND_RUN_SF01),
      status_fan_b: null,
      status_heater: toBool(p1.xIND_RUN_EH01),
      status_humidifier: toBool(p1.xIND_RUN_HF01),
      status_heat_pump: toBool(p1.xIND_RUN_HP),
      status_cu_a: null,
      status_cu_b: null,
      connected: p1.Connected ?? false,
    },
    // AHU-02
    {
      id_device: "ahu-02",
      temp_a: toNum(p2.ACT_RTx_2A),
      temp_b: toNum(p2.ACT_RTx_2B),
      avg_temp: calcAvg(p2.ACT_RTx_2A, p2.ACT_RTx_2B),
      humidity_a: toNum(p2.ACT_RHx_2A),
      humidity_b: toNum(p2.ACT_RHx_2B),
      avg_humidity: calcAvg(p2.ACT_RHx_2A, p2.ACT_RHx_2B),
      return_air_temp: toNum(p2.ACT_RATx_2),
      return_air_humidity: toNum(p2.ACT_RAHx_2),
      fan_capacity: toNum(p2.ACT_SF02_CAP),
      fan_speed: toNum(p2.ACT_SF02A_SPD),
      fan_speed_b: toNum(p2.ACT_SF02B_SPD),
      fan_current: toNum(p2.ACT_SF02B_CUR),
      heater_capacity: toNum(p2.ACT_EH02_CAP),
      status_fan: toBool(p2.xIND_RUN_SF02A),
      status_fan_b: toBool(p2.xIND_RUN_SF02B),
      status_heater: toBool(p2.xIND_RUN_EH02),
      status_humidifier: toBool(p2.xIND_RUN_HF02),
      status_heat_pump: null,
      status_cu_a: toBool(p2.xIND_RUN_CU02A),
      status_cu_b: toBool(p2.xIND_RUN_CU02B),
      connected: p2.Connected ?? false,
    },
    // AHU-03
    {
      id_device: "ahu-03",
      temp_a: toNum(p3.ACT_RTx_3A),
      temp_b: toNum(p3.ACT_RTx_3B),
      avg_temp: calcAvg(p3.ACT_RTx_3A, p3.ACT_RTx_3B),
      humidity_a: null,
      humidity_b: null,
      avg_humidity: null,
      return_air_temp: null,
      return_air_humidity: null,
      fan_capacity: null,
      fan_speed: null,
      fan_speed_b: null,
      fan_current: null,
      heater_capacity: null,
      status_fan: null,
      status_fan_b: null,
      status_heater: null,
      status_humidifier: null,
      status_heat_pump: null,
      status_cu_a: null,
      status_cu_b: null,
      connected: p3.Connected ?? false,
    }
  ];

  for (const r of rows) {
    try {
      await pool.query(`
        INSERT INTO hvac_telemetry_minute (
          t_stamp, id_device, temp_a, temp_b, avg_temp, humidity_a, humidity_b, avg_humidity,
          return_air_temp, return_air_humidity, fan_capacity, fan_speed, fan_speed_b, fan_current,
          heater_capacity, status_fan, status_fan_b, status_heater, status_humidifier,
          status_heat_pump, status_cu_a, status_cu_b, connected
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8,
          $9, $10, $11, $12, $13, $14,
          $15, $16, $17, $18, $19,
          $20, $21, $22, $23
        )
      `, [
        minuteTs, r.id_device, r.temp_a, r.temp_b, r.avg_temp, r.humidity_a, r.humidity_b, r.avg_humidity,
        r.return_air_temp, r.return_air_humidity, r.fan_capacity, r.fan_speed, r.fan_speed_b, r.fan_current,
        r.heater_capacity, r.status_fan, r.status_fan_b, r.status_heater, r.status_humidifier,
        r.status_heat_pump, r.status_cu_a, r.status_cu_b, r.connected
      ]);
    } catch (err: any) {
      logger.warn(`Failed to insert HVAC minute row for ${r.id_device}: ${err.message}`);
    }
  }
};

let lastTrafo3sTimestampStr = "";
let overviewBroadcastInterval: NodeJS.Timeout | null = null;

export const startOverviewBroadcastHeartbeat = () => {
  if (overviewBroadcastInterval) return;
  overviewBroadcastInterval = setInterval(() => {
    const ioServer = getSocketServer();
    if (ioServer) {
      ioServer.emit("electricity:overview_live", getLatestElectricityOverviewLive());
    }
  }, 1000);
};

export const startIncomingElectricityPolling = () => {
  startOverviewBroadcastHeartbeat();
  if (incomingElectricityPollingInterval) return;

  // Ensure 3-second rolling 24h table exists for distribution transformers
  getPostgresPool().query(`
    CREATE TABLE IF NOT EXISTS electric_trafo_rolling_3s (
      pm_id VARCHAR(32) NOT NULL,
      t_stamp TIMESTAMP WITHOUT TIME ZONE NOT NULL,
      status BOOLEAN DEFAULT true,
      volt_ab NUMERIC,
      volt_bc NUMERIC,
      volt_ca NUMERIC,
      active_power_total NUMERIC,
      current_a NUMERIC,
      current_b NUMERIC,
      current_c NUMERIC,
      power_factor NUMERIC,
      PRIMARY KEY (pm_id, t_stamp)
    );
    CREATE INDEX IF NOT EXISTS idx_trafo_rolling_3s_ts ON electric_trafo_rolling_3s (t_stamp);
    ALTER TABLE electric_trafo_rolling_3s ADD COLUMN IF NOT EXISTS status BOOLEAN DEFAULT true;
  `).catch((err: any) => {
    logger.warn(`Failed to ensure electric_trafo_rolling_3s table: ${err.message}`);
  });

  calibrateServerClockOffset().catch(() => {});

  const poll = async () => {
    const startTime = Date.now();
    if (startTime - lastClockCalibrationMs > 10 * 60 * 1000) {
      calibrateServerClockOffset().catch(() => {});
    }
    const ts = getSyncedNow();
    const currentMinuteStr = formatMinuteString(ts);
    const isNewMinute = currentMinuteStr !== lastElectricityMinuteStr;
    if (isNewMinute) {
      lastElectricityMinuteStr = currentMinuteStr;
    }
    const minuteTs = new Date(currentMinuteStr);

    const currentHour = getWibDateTime(ts).hour;
    const isHourChange = lastElectricityHour !== -1 && lastElectricityHour !== currentHour;
    if (isHourChange) {
      lastElectricityHour = currentHour;
      // Wait 10s after hour boundary so any in-flight :59:00 minute insert is committed before finalizing completed-hour averages
      setTimeout(() => {
        runElectricityRollupAndCleanup().catch((err) => {
          logger.error({ err: err.message }, "Hourly electricity rollup failed on hour change");
        });
      }, 10_000);
      runCoolingTowerRollupAndCleanup().catch((err) => {
        logger.error({ err: err.message }, "Hourly cooling tower rollup failed on hour change");
      });
      runHvacRollupAndCleanup().catch((err) => {
        logger.error({ err: err.message }, "Hourly HVAC rollup failed on hour change");
      });
      runBoiler5RollupAndCleanup().catch((err) => {
        logger.error({ err: err.message }, "Hourly Boiler-5 rollup failed on hour change");
      });
    } else if (lastElectricityHour === -1) {
      lastElectricityHour = currentHour;
    }

    let lastPlnRec: ElectricPmRecord | null = null;
    let lastWf1Rec: ElectricPmRecord | null = null;
    let lastWf2Rec: ElectricPmRecord | null = null;

    // Fetch all endpoints concurrently for real-time 1-second cadence
    const [
      plnRaw,
      wf1Raw,
      wf2Raw,
      pltsRaw,
      ew23Raw,
      ew21Raw,
      ew22Raw,
      plc1Data,
      plc2_2Data,
      plc2_3Data,
      boiler5Raw
    ] = await Promise.all([
      fetchApiData("electric_pln").catch(() => null),
      fetchApiData("electric_wf1").catch(() => null),
      fetchApiData("electric_wf2").catch(() => null),
      fetchApiData("electric_plts").catch(() => null),
      fetchApiData("electric_ew23").catch(() => null),
      fetchApiData("electric_ew21").catch(() => null),
      fetchApiData("electric_ew22").catch(() => null),
      fetchApiData("hvac_retain_plc1").catch(() => null),
      fetchApiData("hvac_retain_plc2_2").catch(() => null),
      fetchApiData("hvac_retain_plc2_3").catch(() => null),
      fetchApiData("boiler").catch(() => null),
    ]);

    if (plnRaw) latestRawApiData["electric_pln"] = { data: plnRaw, ts: Date.now() };
    if (wf1Raw) latestRawApiData["electric_wf1"] = { data: wf1Raw, ts: Date.now() };
    if (wf2Raw) latestRawApiData["electric_wf2"] = { data: wf2Raw, ts: Date.now() };
    if (pltsRaw) latestRawApiData["electric_plts"] = { data: pltsRaw, ts: Date.now() };
    if (ew23Raw) latestRawApiData["electric_ew23"] = { data: ew23Raw, ts: Date.now() };
    if (ew21Raw) latestRawApiData["electric_ew21"] = { data: ew21Raw, ts: Date.now() };
    if (ew22Raw) latestRawApiData["electric_ew22"] = { data: ew22Raw, ts: Date.now() };
    if (boiler5Raw) {
      latestRawApiData["boiler"] = { data: boiler5Raw, ts: Date.now() };
    }

    const nowTs = Date.now();
    // Anti-jitter: if 1 transient packet drops, gracefully use last known payload (<3500ms) before declaring outage
    const plnRawToUse = plnRaw || (latestRawApiData["electric_pln"]?.data && nowTs - latestRawApiData["electric_pln"].ts < 3500 ? latestRawApiData["electric_pln"].data : null);
    const wf1RawToUse = wf1Raw || (latestRawApiData["electric_wf1"]?.data && nowTs - latestRawApiData["electric_wf1"].ts < 3500 ? latestRawApiData["electric_wf1"].data : null);
    const wf2RawToUse = wf2Raw || (latestRawApiData["electric_wf2"]?.data && nowTs - latestRawApiData["electric_wf2"].ts < 3500 ? latestRawApiData["electric_wf2"].data : null);
    const pltsRawToUse = pltsRaw || (latestRawApiData["electric_plts"]?.data && nowTs - latestRawApiData["electric_plts"].ts < 3500 ? latestRawApiData["electric_plts"].data : null);
    const ew23RawToUse = ew23Raw || (latestRawApiData["electric_ew23"]?.data && nowTs - latestRawApiData["electric_ew23"].ts < 3500 ? latestRawApiData["electric_ew23"].data : null);
    const ew21RawToUse = ew21Raw || (latestRawApiData["electric_ew21"]?.data && nowTs - latestRawApiData["electric_ew21"].ts < 3500 ? latestRawApiData["electric_ew21"].data : null);
    const ew22RawToUse = ew22Raw || (latestRawApiData["electric_ew22"]?.data && nowTs - latestRawApiData["electric_ew22"].ts < 3500 ? latestRawApiData["electric_ew22"].data : null);
    const boiler5RawToUse = boiler5Raw || (latestRawApiData["boiler"]?.data && nowTs - latestRawApiData["boiler"].ts < 3500 ? latestRawApiData["boiler"].data : null);

    // Broadcast Boiler-5 live state via Socket.IO every 1s
    updateAndBroadcastBoiler5Live(boiler5RawToUse, nowTs);

    if (isNewMinute && boiler5RawToUse) {
      insertBoiler5MinuteTelemetry(boiler5RawToUse, minuteTs).catch((err) => {
        logger.warn({ err: err.message }, "Failed to insert Boiler-5 minute telemetry");
      });
    }

    // 1. Process PLN
    let plnParsed: ReturnType<typeof parsePlnApi> | ReturnType<typeof getNullPlnRecord> = getNullPlnRecord(ts);
    if (plnRawToUse) {
      try {
        const parsed = parsePlnApi(plnRawToUse, ts);
        if (parsed) plnParsed = parsed;
      } catch (err: any) {
        logger.warn(`Incoming PLN parsing failed: ${err.message}`);
      }
    }

    const isOnline = plnParsed.status_pm8000 !== false;
    if (!plnRawToUse) {
      broadcastLiveTelemetryOffline("Cubicle_PLN_PM8000");
      setLatestPowerFactor(null, "offline");
      const io = getSocketServer();
      if (io) {
        io.emit("power_factor:status", { value: null, status: "offline" });
      }
    } else {
      broadcastLiveTelemetry("Cubicle_PLN_PM8000", plnParsed);
      const pfVal = plnParsed.power_factor !== null ? Math.abs(Number(plnParsed.power_factor)) : null;
      setLatestPowerFactor(pfVal, isOnline ? "connected" : "offline");
      const io = getSocketServer();
      if (io) {
        io.emit("power_factor:status", { value: pfVal, status: isOnline ? "connected" : "offline" });
      }
    }

    if (isNewMinute) {
      await insertPlnMinuteTelemetry(plnParsed, minuteTs);
    }
    const toKw = (v: number | null) =>
      v === null ? null : (Math.abs(v) > 10000 ? v / 1000.0 : v);
    lastPlnRec = {
      t_stamp: ts,
      group_id: "ew23",
      pm_id: "PM410",
      status: plnParsed.status_pm8000 !== null ? !!plnParsed.status_pm8000 : false,
      volt_ab: plnParsed.volt_ab,
      volt_bc: plnParsed.volt_bc,
      volt_ca: plnParsed.volt_ca,
      volt_ll: plnParsed.volt_ll,
      current_a: plnParsed.current_a,
      current_b: plnParsed.current_b,
      current_c: plnParsed.current_c,
      frequency: plnParsed.frequency,
      active_power_total: toKw(plnParsed.active_power),
      reactive_power_total: toKw(plnParsed.reactive_power_total),
      apparent_power_total: toKw(plnParsed.apparent_power_total),
      power_factor: plnParsed.power_factor,
      voltage_unbalance: plnParsed.voltage_unbalance,
      current_unbalance: plnParsed.current_unbalance,
      thd_volt_a: plnParsed.thd_volt_a,
      thd_volt_b: plnParsed.thd_volt_b,
      thd_volt_c: plnParsed.thd_volt_c,
      thd_current_a: plnParsed.thd_current_a,
      thd_current_b: plnParsed.thd_current_b,
      thd_current_c: plnParsed.thd_current_c,
      active_energy: plnParsed.active_energy,
      kvarh: plnParsed.kvarh ?? null,
      kvah: plnParsed.kvah ?? null
    };

    // 2. Process WF1
    let wf1Parsed: ReturnType<typeof parseWfApi> | ReturnType<typeof getNullWfRecord> = getNullWfRecord(ts);
    if (wf1RawToUse) {
      try {
        const parsed = parseWfApi(wf1RawToUse, ts);
        if (parsed) wf1Parsed = parsed;
      } catch (err: any) {
        logger.warn(`Incoming WF1 parsing failed: ${err.message}`);
      }
    }
    if (!wf1RawToUse) {
      broadcastLiveTelemetryOffline("Feeder_WF1_PM5560");
    } else {
      broadcastLiveTelemetry("Feeder_WF1_PM5560", wf1Parsed);
    }

    if (isNewMinute) {
      await insertWfMinuteTelemetry("electric_wf1_telemetry_minute", wf1Parsed, minuteTs);
    }

    lastWf1Rec = {
      t_stamp: ts,
      group_id: "ew23",
      pm_id: "PM411",
      status: wf1Parsed.status_pm5500 !== null ? !!wf1Parsed.status_pm5500 : false,
      volt_ab: wf1Parsed.volt_ab,
      volt_bc: wf1Parsed.volt_bc,
      volt_ca: wf1Parsed.volt_ca,
      volt_ll: wf1Parsed.volt_ll,
      current_a: wf1Parsed.current_a,
      current_b: wf1Parsed.current_b,
      current_c: wf1Parsed.current_c,
      frequency: wf1Parsed.frequency,
      active_power_total: wf1Parsed.active_power_total,
      reactive_power_total: wf1Parsed.reactive_power_total,
      apparent_power_total: wf1Parsed.apparent_power_total,
      power_factor: wf1Parsed.power_factor,
      voltage_unbalance: wf1Parsed.voltage_unbalance,
      current_unbalance: wf1Parsed.current_unbalance,
      thd_volt_a: wf1Parsed.thd_volt_a,
      thd_volt_b: wf1Parsed.thd_volt_b,
      thd_volt_c: wf1Parsed.thd_volt_c,
      thd_current_a: wf1Parsed.thd_current_a,
      thd_current_b: wf1Parsed.thd_current_b,
      thd_current_c: wf1Parsed.thd_current_c,
      active_energy: wf1Parsed.active_energy,
      kvarh: wf1Parsed.kvarh ?? null,
      kvah: wf1Parsed.kvah ?? null
    };

    // 3. Process WF2
    let wf2Parsed: ReturnType<typeof parseWfApi> | ReturnType<typeof getNullWfRecord> = getNullWfRecord(ts);
    if (wf2RawToUse) {
      try {
        const parsed = parseWfApi(wf2RawToUse, ts);
        if (parsed) wf2Parsed = parsed;
      } catch (err: any) {
        logger.warn(`Incoming WF2 parsing failed: ${err.message}`);
      }
    }
    if (!wf2RawToUse) {
      broadcastLiveTelemetryOffline("Feeder_WF2_PM5500");
    } else {
      broadcastLiveTelemetry("Feeder_WF2_PM5500", wf2Parsed);
    }

    if (isNewMinute) {
      await insertWfMinuteTelemetry("electric_wf2_telemetry_minute", wf2Parsed, minuteTs);
    }

    lastWf2Rec = {
      t_stamp: ts,
      group_id: "ew23",
      pm_id: "PM412",
      status: wf2Parsed.status_pm5500 !== null ? !!wf2Parsed.status_pm5500 : false,
      volt_ab: wf2Parsed.volt_ab,
      volt_bc: wf2Parsed.volt_bc,
      volt_ca: wf2Parsed.volt_ca,
      volt_ll: wf2Parsed.volt_ll,
      current_a: wf2Parsed.current_a,
      current_b: wf2Parsed.current_b,
      current_c: wf2Parsed.current_c,
      frequency: wf2Parsed.frequency,
      active_power_total: wf2Parsed.active_power_total,
      reactive_power_total: wf2Parsed.reactive_power_total,
      apparent_power_total: wf2Parsed.apparent_power_total,
      power_factor: wf2Parsed.power_factor,
      voltage_unbalance: wf2Parsed.voltage_unbalance,
      current_unbalance: wf2Parsed.current_unbalance,
      thd_volt_a: wf2Parsed.thd_volt_a,
      thd_volt_b: wf2Parsed.thd_volt_b,
      thd_volt_c: wf2Parsed.thd_volt_c,
      thd_current_a: wf2Parsed.thd_current_a,
      thd_current_b: wf2Parsed.thd_current_b,
      thd_current_c: wf2Parsed.thd_current_c,
      active_energy: wf2Parsed.active_energy,
      kvarh: wf2Parsed.kvarh ?? null,
      kvah: wf2Parsed.kvah ?? null
    };

    // 4. Process PLTS (Solar POI 1 & POI 2)
    let pltsParsed: SolarLiveState | null = null;
    let pltsRecords: ElectricPltsRecord[] = [];
    if (pltsRawToUse) {
      try {
        pltsParsed = parseSolarApi(pltsRawToUse, ts);
        pltsRecords = parsePltsApiRecords(pltsRawToUse, ts);
      } catch (err: any) {
        logger.warn(`Incoming PLTS parsing failed: ${err.message}`);
      }
    }

    if (!pltsParsed || pltsRecords.length === 0) {
      pltsRecords = getNullPltsRecords(ts);
      pltsParsed = {
        t_stamp: ts,
        online: false,
        status: false,
        poi1: { status: false, activePower: null, peakDemand: null, totalKwh: null, totalKvarh: null, frequency: null, voltAb: null, voltBc: null, voltCa: null, voltAn: null, voltBn: null, voltCn: null, powerFactor: null },
        poi2: { status: false, activePower: null, peakDemand: null, totalKwh: null, totalKvarh: null, frequency: null, voltAb: null, voltBc: null, voltCa: null, voltAn: null, voltBn: null, voltCn: null, powerFactor: null },
        totalKwh: null
      };
      broadcastLiveTelemetryOffline("Solar_POI1");
      broadcastLiveTelemetryOffline("Solar_POI2");
    } else {
      const poi1 = pltsRecords.find((p) => p.poi_id === "POI_1");
      const poi2 = pltsRecords.find((p) => p.poi_id === "POI_2");
      if (poi1) broadcastLiveTelemetry("Solar_POI1", poi1);
      if (poi2) broadcastLiveTelemetry("Solar_POI2", poi2);
    }

    setLatestSolarLiveState(pltsParsed);
    const io = getSocketServer();
    if (io) {
      io.emit("electricity:solar_live", pltsParsed);
      io.emit("solar:live_update", pltsParsed);
      io.emit("electricity:plts_live", { data: pltsRecords, t_stamp: ts, online: Boolean(pltsRaw), status: Boolean(pltsRaw) });
    }

    if (isNewMinute && pltsRecords.length > 0) {
      await insertPltsMinuteTelemetry(pltsRecords, minuteTs);
    }

    if (Date.now() - lastDynamicPmFetch > 30000 || (cachedDynamicCustomPms.length === 0 && lastDynamicPmFetch === 0)) {
      await refreshDynamicCustomPmSources().catch(() => {});
    }

    // 5. Process EW23 (Sub-distribution Power Meters)
    let ew23Parsed: ElectricPmRecord[] = [];
    if (ew23RawToUse) {
      try {
        ew23Parsed = parseEwApi(ew23RawToUse, ts, "ew23").filter((r) => isRegisteredPmInSystem(r.pm_id));
      } catch (err: any) {
        logger.warn(`Incoming EW23 polling failed: ${err.message}`);
      }
    }

    if (ew23Parsed.length === 0) {
      ew23Parsed = getNullEwRecords(ts, "ew23");
    }

    // Ensure the 3 incoming cubicles are merged into the list if not already present in the EW23 JSON payload
    const existing = new Set(ew23Parsed.map((p) => p.pm_id.toUpperCase()));
    if (!existing.has("PM410") && !existing.has("PM8000") && lastPlnRec) {
      ew23Parsed.push(lastPlnRec);
    }
    if (!existing.has("PM411") && !existing.has("PM5560") && !existing.has("PM5560_WF1") && lastWf1Rec) {
      ew23Parsed.push(lastWf1Rec);
    }
    if (!existing.has("PM412") && !existing.has("PM5560_WF2") && !existing.has("PM5500") && lastWf2Rec) {
      ew23Parsed.push(lastWf2Rec);
    }

    if (isNewMinute) {
      await insertPmMinuteTelemetryBatch(ew23Parsed, minuteTs);
    }
    broadcastEwLiveTelemetry("ew23", ew23Parsed);

    // 6. Process EW21
    let ew21Parsed: ElectricPmRecord[] = [];
    if (ew21RawToUse) {
      try {
        ew21Parsed = parseEwApi(ew21RawToUse, ts, "ew21").filter((r) => isRegisteredPmInSystem(r.pm_id));
      } catch (err: any) {
        logger.warn(`Incoming EW21 polling failed: ${err.message}`);
      }
    }

    if (ew21Parsed.length === 0) {
      ew21Parsed = getNullEwRecords(ts, "ew21");
    }

    if (isNewMinute) {
      await insertPmMinuteTelemetryBatch(ew21Parsed, minuteTs);
    }
    broadcastEwLiveTelemetry("ew21", ew21Parsed);

    // 7. Process EW22
    let ew22Parsed: ElectricPmRecord[] = [];
    if (ew22RawToUse) {
      try {
        ew22Parsed = parseEwApi(ew22RawToUse, ts, "ew22").filter((r) => isRegisteredPmInSystem(r.pm_id));
      } catch (err: any) {
        logger.warn(`Incoming EW22 polling failed: ${err.message}`);
      }
    }

    if (ew22Parsed.length === 0) {
      ew22Parsed = getNullEwRecords(ts, "ew22");
    }

    if (isNewMinute) {
      await insertPmMinuteTelemetryBatch(ew22Parsed, minuteTs);
    }
    broadcastEwLiveTelemetry("ew22", ew22Parsed);

    // 7a. Persist 3-second rolling 24-hour FIFO telemetry for Distribution Transformers
    const wibTrafo = getWibDateTime(ts);
    if (wibTrafo.tStampStr !== lastTrafo3sTimestampStr) {
      lastTrafo3sTimestampStr = wibTrafo.tStampStr;
      const trafoTargetIds = new Set([
        "PM139", "PM136", "PM135", "PM133", "PM201", "PM202", "PM327",
        "PM410", "PM411", "PM412"
      ]);
      const allParsedForTrafo = [...ew23Parsed, ...ew21Parsed, ...ew22Parsed];
      const trafoRowsToInsert: ElectricPmRecord[] = [];
      const seenTrafoIds = new Set<string>();
      for (const rec of allParsedForTrafo) {
        const upId = (rec.pm_id || "").toUpperCase();
        if (trafoTargetIds.has(upId) && !seenTrafoIds.has(upId)) {
          // Guard against transient Modbus timeout dropouts & partial packet resync
          const isValidOnline = rec.status !== false
            && (rec.volt_ab === null || rec.volt_ab > 50)
            && (rec.volt_bc === null || rec.volt_bc > 50)
            && (rec.volt_ca === null || rec.volt_ca > 50);
          if (isValidOnline && (rec.volt_ab !== null || rec.active_power_total !== null || rec.current_a !== null)) {
            seenTrafoIds.add(upId);
            trafoRowsToInsert.push(rec);
          }
        }
      }
      if (trafoRowsToInsert.length > 0) {
        const vals: any[] = [];
        const placeholders: string[] = [];
        let pIdx = 1;
        for (const r of trafoRowsToInsert) {
          placeholders.push(
            "($" + (pIdx++) + ", $" + (pIdx++) + ", $" + (pIdx++) + ", $" + (pIdx++) + ", $" + (pIdx++) +
            ", $" + (pIdx++) + ", $" + (pIdx++) + ", $" + (pIdx++) + ", $" + (pIdx++) + ", $" + (pIdx++) +
            ", $" + (pIdx++) + ", $" + (pIdx++) + ", $" + (pIdx++) + ", $" + (pIdx++) + ", $" + (pIdx++) + ")"
          );
          vals.push(
            r.pm_id.toUpperCase(),
            wibTrafo.tStampStr,
            r.status !== false,
            r.volt_ab !== null ? r.volt_ab : null,
            r.volt_bc !== null ? r.volt_bc : null,
            r.volt_ca !== null ? r.volt_ca : null,
            r.active_power_total !== null ? Number(r.active_power_total) : null,
            r.current_a !== null ? r.current_a : null,
            r.current_b !== null ? r.current_b : null,
            r.current_c !== null ? r.current_c : null,
            r.power_factor !== null ? Number(r.power_factor) : null,
            r.volt_an !== null && r.volt_an !== undefined ? Number(r.volt_an) : null,
            r.volt_bn !== null && r.volt_bn !== undefined ? Number(r.volt_bn) : null,
            r.volt_cn !== null && r.volt_cn !== undefined ? Number(r.volt_cn) : null,
            r.volt_ln !== null && r.volt_ln !== undefined ? Number(r.volt_ln) : null
          );
        }
        const purgeTrafoDate = new Date(ts.getTime() - (24 * 3600 + 300) * 1000);
        const purgeTrafoWib = getWibDateTime(purgeTrafoDate);
        const savedTsMs = Math.floor(ts.getTime() / 1000) * 1000;
        getPostgresPool().query(`
          INSERT INTO electric_trafo_rolling_3s (
            pm_id, t_stamp, status, volt_ab, volt_bc, volt_ca,
            active_power_total, current_a, current_b, current_c, power_factor,
            volt_an, volt_bn, volt_cn, volt_ln
          ) VALUES ${placeholders.join(", ")}
          ON CONFLICT (pm_id, t_stamp) DO UPDATE SET
            status = EXCLUDED.status,
            volt_ab = EXCLUDED.volt_ab,
            volt_bc = EXCLUDED.volt_bc,
            volt_ca = EXCLUDED.volt_ca,
            active_power_total = EXCLUDED.active_power_total,
            current_a = EXCLUDED.current_a,
            current_b = EXCLUDED.current_b,
            current_c = EXCLUDED.current_c,
            power_factor = EXCLUDED.power_factor,
            volt_an = EXCLUDED.volt_an,
            volt_bn = EXCLUDED.volt_bn,
            volt_cn = EXCLUDED.volt_cn,
            volt_ln = EXCLUDED.volt_ln
        `, vals).then(() => {
          if (io) {
            io.emit("electricity:trafo_3s_saved", {
              ts: savedTsMs,
              t_stamp: wibTrafo.tStampStr,
              data: trafoRowsToInsert.map((r) => ({
                pm_id: r.pm_id.toUpperCase(),
                ts: savedTsMs,
                t_stamp: wibTrafo.tStampStr,
                status: r.status !== false,
                volt_ab: r.volt_ab,
                volt_bc: r.volt_bc,
                volt_ca: r.volt_ca,
                active_power_total: r.active_power_total !== null ? Number(r.active_power_total) : null,
                current_a: r.current_a,
                current_b: r.current_b,
                current_c: r.current_c,
                power_factor: r.power_factor !== null ? Number(r.power_factor) : null,
                volt_an: r.volt_an !== null && r.volt_an !== undefined ? Number(r.volt_an) : null,
                volt_bn: r.volt_bn !== null && r.volt_bn !== undefined ? Number(r.volt_bn) : null,
                volt_cn: r.volt_cn !== null && r.volt_cn !== undefined ? Number(r.volt_cn) : null,
                volt_ln: r.volt_ln !== null && r.volt_ln !== undefined ? Number(r.volt_ln) : null
              }))
            });
          }
          return getPostgresPool().query(
            `DELETE FROM electric_trafo_rolling_3s WHERE t_stamp < $1`,
            [purgeTrafoWib.tStampStr]
          );
        }).catch((err: any) => {
          logger.warn(`Failed to insert/cleanup 3s trafo rolling batch: ${err.message}`);
        });
      }
    }

    // 7b. Process Dynamic Custom Power Meters (User Configured PMs)
    if (Date.now() - lastDynamicPmFetch > 30000 || (cachedDynamicCustomPms.length === 0 && lastDynamicPmFetch === 0)) {
      await refreshDynamicCustomPmSources().catch(() => {});
    }

    if (cachedDynamicCustomPms.length > 0) {
      try {
        const customRecords: ElectricPmRecord[] = [];
        const coreEndpointSet = new Set(["electric_pln", "electric_wf1", "electric_wf2", "electric_plts", "electric_ew23", "electric_ew21", "electric_ew22"]);
        const distinctCustomUrls = [...new Set(cachedDynamicCustomPms.map(p => p.endpoint_url).filter(u => !coreEndpointSet.has(u)))];

        const customFetchResults = await Promise.all(
          distinctCustomUrls.map(async ep => {
            try {
              const data = await fetchApiData(ep);
              return { ep, data };
            } catch {
              return { ep, data: null };
            }
          })
        );
        const customDataMap = new Map(customFetchResults.map(r => [r.ep, r.data]));

        const coreDataMap = new Map<string, any>([
          ["electric_ew21", ew21Raw],
          ["electric_ew22", ew22Raw],
          ["electric_ew23", ew23Raw],
          ["electric_pln", plnRaw],
          ["electric_wf1", wf1Raw],
          ["electric_wf2", wf2Raw]
        ]);

        const alreadyProcessedInEw = new Set(
          [...ew21Parsed, ...ew22Parsed, ...ew23Parsed].map((r) => r.pm_id.toUpperCase().replace(/^PM_(\d+)$/, "PM$1"))
        );

        for (const customPm of cachedDynamicCustomPms) {
          const normCustomId = customPm.pm_id.toUpperCase().replace(/^PM_(\d+)$/, "PM$1");
          if (alreadyProcessedInEw.has(normCustomId)) continue;
          const raw = customDataMap.get(customPm.endpoint_url) ?? coreDataMap.get(customPm.endpoint_url);
          if (!raw) continue;

          let rec: ElectricPmRecord | null = null;
          if (Array.isArray(raw)) {
            const parsedArr = parseEwApi(raw, ts, customPm.group_id);
            rec = parsedArr.find(p => p.pm_id.toUpperCase() === customPm.pm_id.toUpperCase()) || null;
          } else if (typeof raw === "object") {
            const pmKey = customPm.pm_id.toUpperCase();
            const subObj = (customPm.json_key && raw[customPm.json_key] && typeof raw[customPm.json_key] === "object")
              ? raw[customPm.json_key]
              : (raw[pmKey] && typeof raw[pmKey] === "object")
                ? raw[pmKey]
                : (raw[customPm.pm_id] && typeof raw[customPm.pm_id] === "object")
                  ? raw[customPm.pm_id]
                  : raw;

            const getNum = (fields: string[]): number | null => {
              for (const f of fields) {
                if (subObj[f] !== undefined && subObj[f] !== null) {
                  const n = Number(subObj[f]);
                  if (!isNaN(n)) return n;
                }
                const suffixed = `${f}_${pmKey}`;
                if (subObj[suffixed] !== undefined && subObj[suffixed] !== null) {
                  const n = Number(subObj[suffixed]);
                  if (!isNaN(n)) return n;
                }
              }
              return null;
            };

            const cleanNum = pmKey.replace(/\D/g, "");
            const getStatus = (): boolean | null => {
              const statusCandidates = [
                `Status_${pmKey}`,
                `Status_${pmKey.toLowerCase()}`,
                `Status_PM5500_WF1_${pmKey}`,
                `Status_PM5500_WF1_${pmKey.toLowerCase()}`,
                `Status__${pmKey}`,
                `Status_pm${cleanNum}`,
                `Status_PM${cleanNum}`,
                "Status",
                "status"
              ];
              for (const sk of statusCandidates) {
                if (subObj[sk] !== undefined && subObj[sk] !== null) {
                  const val = subObj[sk];
                  if (typeof val === "boolean") return val;
                  const num = Number(val);
                  if (!isNaN(num)) return num === 1;
                  return val === "1" || String(val).toLowerCase() === "true";
                }
              }
              return null;
            };

            const isOnline = getStatus();
            const rawActiveEnergy = getNum(["Active_Energy", "ActiveEnergy", "Energy", "total_kwh", "kWh", "Total_kWh"]);
            const rawKvarh = getNum(KVARH_KEY_CANDIDATES);
            const rawKvah = getNum(KVAH_KEY_CANDIDATES);
            const directVal = customPm.json_key && typeof subObj[customPm.json_key] === "number" ? subObj[customPm.json_key] : null;
            const activePower = directVal ?? getNum(["Active_Power_Total", "Active_Power", "Power", "kW", "ActivePower", "Scale_Total_KW"]);
            const activeEnergy = (rawActiveEnergy !== null && Number.isFinite(rawActiveEnergy))
              ? rawActiveEnergy
              : null;
            const kvarh = (rawKvarh !== null && Number.isFinite(rawKvarh)) ? rawKvarh : null;
            const kvah = (rawKvah !== null && Number.isFinite(rawKvah)) ? rawKvah : null;

            rec = {
              t_stamp: ts,
              group_id: customPm.group_id,
              pm_id: customPm.pm_id,
              status: isOnline,
              volt_ab: getNum(["Volt_AB", "VoltAB", "VR", "V_AB"]),
              volt_bc: getNum(["Volt_BC", "VoltBC", "VS", "V_BC"]),
              volt_ca: getNum(["Volt_CA", "VoltCA", "VT", "V_CA"]),
              volt_ll: getNum(["Volt_LL", "VoltLL", "VLL"]),
              current_a: getNum(["Current_A", "CurrentA", "IR", "I_A"]),
              current_b: getNum(["Current_B", "CurrentB", "IS", "I_B"]),
              current_c: getNum(["Current_C", "CurrentC", "IT", "I_C"]),
              frequency: getNum(["Frequency", "Freq", "Hz"]),
              active_power_total: activePower,
              reactive_power_total: getNum(["Reactive_Power_Total", "Reactive_Power", "kVAR"]),
              apparent_power_total: getNum(["Apparent_Power_Total", "Apparent_Power", "kVA"]),
              power_factor: normalizePowerFactor(getNum(["Power_Factor", "PF"])),
              voltage_unbalance: getNum(["Voltage_Unbalance"]),
              current_unbalance: getNum(["Current_Unbalance"]),
              thd_volt_a: getNum(["THD_Volt_A"]),
              thd_volt_b: getNum(["THD_Volt_B"]),
              thd_volt_c: getNum(["THD_Volt_C"]),
              thd_current_a: getNum(["THD_Current_A"]),
              thd_current_b: getNum(["THD_Current_B"]),
              thd_current_c: getNum(["THD_Current_C"]),
              active_energy: activeEnergy,
              kvarh,
              kvah
            };
          }

          if (rec) {
            customRecords.push(rec);
          }
        }

        if (customRecords.length > 0) {
          if (isNewMinute) {
            await insertPmMinuteTelemetryBatch(customRecords, minuteTs);
          }
          updateLatestPmRecords(customRecords);
          broadcastEwLiveTelemetry("custom_pm", customRecords);
        }
      } catch (err: any) {
        logger.warn(`Failed to process dynamic custom PM telemetry: ${err.message}`);
      }
    }

    // Commit atomic 1-second snapshot for Power Distribution (/analytics/electricity/distribution-live)
    commitPowerDistributionLiveSnapshot(ts);

    // 8. Process HVAC Retained Sample PLCs (PLC1_AHU1_Utl, PLC2_AHU2, PLC2_AHU3)
    try {
      const parseConnected = (raw: any, subKey: string): boolean => {
        if (!raw) return false;
        if (typeof raw.Connected === "boolean") return raw.Connected;
        if (raw[subKey] && typeof raw[subKey].Connected === "boolean") return raw[subKey].Connected;
        return true;
      };

      const conn1 = parseConnected(plc1Data, "PLC1_AHU1_Utl");
      const conn2 = parseConnected(plc2_2Data, "PLC2_AHU2");
      const conn3 = parseConnected(plc2_3Data, "PLC2_AHU3");

      const retainLive: HvacRetainLiveState = {
        PLC1_AHU1_Utl: conn1 && plc1Data ? {
          ...(plc1Data?.PLC1_AHU1_Utl || (typeof plc1Data === "object" ? plc1Data : {}) || {}),
          Connected: true
        } : { Connected: false },
        PLC2_AHU2: conn2 && plc2_2Data ? {
          ...(plc2_2Data?.PLC2_AHU2 || (typeof plc2_2Data === "object" ? plc2_2Data : {}) || {}),
          Connected: true
        } : { Connected: false },
        PLC2_AHU3: conn3 && plc2_3Data ? {
          ...(plc2_3Data?.PLC2_AHU3 || (typeof plc2_3Data === "object" ? plc2_3Data : {}) || {}),
          Connected: true
        } : { Connected: false },
        t_stamp: ts
      };
      latestHvacRetainLiveState = retainLive;

      if (io) {
        io.emit("hvac:retain_live", retainLive);
        io.emit("hvac:live_update", retainLive);
      }

      if (isNewMinute) {
        await insertHvacMinuteTelemetry(retainLive, minuteTs);
        if (io) {
          io.emit("hvac:minute_update", { t_stamp: currentMinuteStr });
          io.emit("cooling_tower:minute_update", { t_stamp: currentMinuteStr });
        }
      }
    } catch (err: any) {
      logger.warn(`HVAC Retained Sample polling failed: ${err.message}`);
    }

    if (isNewMinute) {
      clearElectricityAnalyticsCache();
      clearSolarAnalyticsCache();
      if (io) {
        io.emit("historian:minute_update", {
          unitId: "electricity",
          t_stamp: currentMinuteStr
        });
        io.emit("electricity:update");
        io.emit("solar:update");
      }
    }

    // Ingestion loop for live data stream
    const elapsed = Date.now() - startTime;
    const nextDelay = Math.max(100, 1000 - elapsed);
    if (incomingElectricityPollingInterval) {
      incomingElectricityPollingInterval = setTimeout(poll, nextDelay) as any;
    }
  };

  incomingElectricityPollingInterval = setTimeout(poll, 100) as any;
};

const rollupMonthlyForMonth = async (yearMonth: string) => {
  const pool = getPostgresPool();
  const startStr = `${yearMonth}-01 00:00:00`;
  const [year, month] = yearMonth.split("-").map(Number);
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;
  const endStr = `${nextYear}-${nextMonth.toString().padStart(2, "0")}-01 00:00:00`;

  // 1. PLN Rollup
  const plnAgg = await pool.query(`
    SELECT 
      MIN(active_energy) as energy_start,
      MAX(active_energy) as energy_end,
      MAX(active_power) as active_power_peak,
      AVG(volt_ll) as volt_ll_avg,
      AVG((current_a + current_b + current_c) / 3.0) as current_avg,
      AVG(CASE WHEN power_factor IS NOT NULL AND ABS(power_factor) <= 1.0 THEN ABS(power_factor) ELSE NULL END) as power_factor_avg,
      MIN(CASE WHEN power_factor IS NOT NULL AND ABS(power_factor) <= 1.0 THEN ABS(power_factor) ELSE NULL END) as power_factor_min,
      AVG(frequency) as frequency_avg
    FROM electric_pln_telemetry
    WHERE t_stamp >= $1 AND t_stamp < $2
  `, [startStr, endStr]);

  if (plnAgg.rows[0] && plnAgg.rows[0].energy_start !== null) {
    const r = plnAgg.rows[0];
    const kwh_consumed = Number(r.energy_end) - Number(r.energy_start);
    await pool.query(`
      INSERT INTO electric_pln_monthly (
        year_month, energy_start, energy_end, kwh_consumed, active_power_peak,
        volt_ll_avg, current_avg, power_factor_avg, power_factor_min, frequency_avg, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())
      ON CONFLICT (year_month) DO UPDATE SET
        energy_start = EXCLUDED.energy_start,
        energy_end = EXCLUDED.energy_end,
        kwh_consumed = EXCLUDED.kwh_consumed,
        active_power_peak = EXCLUDED.active_power_peak,
        volt_ll_avg = EXCLUDED.volt_ll_avg,
        current_avg = EXCLUDED.current_avg,
        power_factor_avg = EXCLUDED.power_factor_avg,
        power_factor_min = EXCLUDED.power_factor_min,
        frequency_avg = EXCLUDED.frequency_avg,
        updated_at = NOW()
    `, [
      yearMonth, r.energy_start, r.energy_end, kwh_consumed, r.active_power_peak,
      r.volt_ll_avg, r.current_avg, r.power_factor_avg, r.power_factor_min, r.frequency_avg
    ]);
  }

  // 2. WF1 Rollup
  const wf1Agg = await pool.query(`
    SELECT 
      MIN(active_energy) as energy_start,
      MAX(active_energy) as energy_end,
      MAX(active_power_total) as active_power_peak,
      AVG(volt_ll) as volt_ll_avg,
      AVG((current_a + current_b + current_c) / 3.0) as current_avg,
      AVG(CASE WHEN power_factor IS NOT NULL AND ABS(power_factor) <= 1.0 THEN ABS(power_factor) ELSE NULL END) as power_factor_avg,
      MIN(CASE WHEN power_factor IS NOT NULL AND ABS(power_factor) <= 1.0 THEN ABS(power_factor) ELSE NULL END) as power_factor_min,
      AVG(frequency) as frequency_avg
    FROM electric_wf1_telemetry
    WHERE t_stamp >= $1 AND t_stamp < $2
  `, [startStr, endStr]);

  if (wf1Agg.rows[0] && wf1Agg.rows[0].energy_start !== null) {
    const r = wf1Agg.rows[0];
    const kwh_consumed = Number(r.energy_end) - Number(r.energy_start);
    await pool.query(`
      INSERT INTO electric_wf1_monthly (
        year_month, energy_start, energy_end, kwh_consumed, active_power_peak,
        volt_ll_avg, current_avg, power_factor_avg, power_factor_min, frequency_avg, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())
      ON CONFLICT (year_month) DO UPDATE SET
        energy_start = EXCLUDED.energy_start,
        energy_end = EXCLUDED.energy_end,
        kwh_consumed = EXCLUDED.kwh_consumed,
        active_power_peak = EXCLUDED.active_power_peak,
        volt_ll_avg = EXCLUDED.volt_ll_avg,
        current_avg = EXCLUDED.current_avg,
        power_factor_avg = EXCLUDED.power_factor_avg,
        power_factor_min = EXCLUDED.power_factor_min,
        frequency_avg = EXCLUDED.frequency_avg,
        updated_at = NOW()
    `, [
      yearMonth, r.energy_start, r.energy_end, kwh_consumed, r.active_power_peak,
      r.volt_ll_avg, r.current_avg, r.power_factor_avg, r.power_factor_min, r.frequency_avg
    ]);
  }

  // 3. WF2 Rollup
  const wf2Agg = await pool.query(`
    SELECT 
      MIN(active_energy) as energy_start,
      MAX(active_energy) as energy_end,
      MAX(active_power_total) as active_power_peak,
      AVG(volt_ll) as volt_ll_avg,
      AVG((current_a + current_b + current_c) / 3.0) as current_avg,
      AVG(CASE WHEN power_factor IS NOT NULL AND ABS(power_factor) <= 1.0 THEN ABS(power_factor) ELSE NULL END) as power_factor_avg,
      MIN(CASE WHEN power_factor IS NOT NULL AND ABS(power_factor) <= 1.0 THEN ABS(power_factor) ELSE NULL END) as power_factor_min,
      AVG(frequency) as frequency_avg
    FROM electric_wf2_telemetry
    WHERE t_stamp >= $1 AND t_stamp < $2
  `, [startStr, endStr]);

  if (wf2Agg.rows[0] && wf2Agg.rows[0].energy_start !== null) {
    const r = wf2Agg.rows[0];
    const kwh_consumed = Number(r.energy_end) - Number(r.energy_start);
    await pool.query(`
      INSERT INTO electric_wf2_monthly (
        year_month, energy_start, energy_end, kwh_consumed, active_power_peak,
        volt_ll_avg, current_avg, power_factor_avg, power_factor_min, frequency_avg, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())
      ON CONFLICT (year_month) DO UPDATE SET
        energy_start = EXCLUDED.energy_start,
        energy_end = EXCLUDED.energy_end,
        kwh_consumed = EXCLUDED.kwh_consumed,
        active_power_peak = EXCLUDED.active_power_peak,
        volt_ll_avg = EXCLUDED.volt_ll_avg,
        current_avg = EXCLUDED.current_avg,
        power_factor_avg = EXCLUDED.power_factor_avg,
        power_factor_min = EXCLUDED.power_factor_min,
        frequency_avg = EXCLUDED.frequency_avg,
        updated_at = NOW()
    `, [
      yearMonth, r.energy_start, r.energy_end, kwh_consumed, r.active_power_peak,
      r.volt_ll_avg, r.current_avg, r.power_factor_avg, r.power_factor_min, r.frequency_avg
    ]);
  }
};

const backfillMissingWfHours = async (
  pool: ReturnType<typeof getPostgresPool>,
  minuteTable: "electric_wf1_telemetry_minute" | "electric_wf2_telemetry_minute",
  mainTable: "electric_wf1_telemetry" | "electric_wf2_telemetry"
) => {
  const buckets = await pool.query(`
    SELECT 
      to_char(date_trunc('hour', t_stamp), 'YYYY-MM-DD HH24:00:00') as hour_bucket_str
    FROM ${minuteTable} m
    WHERE t_stamp < date_trunc('hour', NOW() AT TIME ZONE 'Asia/Jakarta')
      AND NOT EXISTS (
        SELECT 1 FROM ${mainTable} p WHERE p.t_stamp = date_trunc('hour', m.t_stamp)
      )
    GROUP BY hour_bucket_str
    ORDER BY hour_bucket_str ASC;
  `);

  for (const b of buckets.rows) {
    const hourStartStr = b.hour_bucket_str;
    if (!hourStartStr) continue;

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const aggRes = await client.query(`
        SELECT 
          AVG(volt_ab) as volt_ab,
          AVG(volt_bc) as volt_bc,
          AVG(volt_ca) as volt_ca,
          AVG(volt_ll) as volt_ll,
          AVG(current_a) as current_a,
          AVG(current_b) as current_b,
          AVG(current_c) as current_c,
          AVG(frequency) as frequency,
          AVG(active_power_total) as active_power_total,
          AVG(reactive_power_total) as reactive_power_total,
          AVG(apparent_power_total) as apparent_power_total,
          COALESCE(
            (SELECT power_factor FROM ${mainTable} WHERE t_stamp = $1::timestamp),
            (ARRAY_AGG(power_factor ORDER BY t_stamp ASC) FILTER (WHERE power_factor IS NOT NULL))[1],
            AVG(power_factor)
          ) as power_factor,
          AVG(voltage_unbalance) as voltage_unbalance,
          AVG(current_unbalance) as current_unbalance,
          AVG(thd_volt_a) as thd_volt_a,
          AVG(thd_volt_b) as thd_volt_b,
          AVG(thd_volt_c) as thd_volt_c,
          AVG(thd_current_a) as thd_current_a,
          AVG(thd_current_b) as thd_current_b,
          AVG(thd_current_c) as thd_current_c,
          COALESCE(
            (SELECT active_energy FROM ${mainTable} WHERE t_stamp = $1::timestamp AND active_energy > 0),
            (ARRAY_AGG(active_energy ORDER BY t_stamp ASC) FILTER (WHERE active_energy IS NOT NULL AND active_energy > 0))[1],
            MIN(active_energy)
          ) as active_energy,
          COALESCE(
            (SELECT kvarh FROM ${mainTable} WHERE t_stamp = $1::timestamp AND kvarh IS NOT NULL),
            (ARRAY_AGG(kvarh ORDER BY t_stamp ASC) FILTER (WHERE kvarh IS NOT NULL AND kvarh > 0))[1],
            (ARRAY_AGG(kvarh ORDER BY t_stamp ASC) FILTER (WHERE kvarh IS NOT NULL))[1]
          ) as kvarh,
          COALESCE(
            (SELECT kvah FROM ${mainTable} WHERE t_stamp = $1::timestamp AND kvah IS NOT NULL),
            (ARRAY_AGG(kvah ORDER BY t_stamp ASC) FILTER (WHERE kvah IS NOT NULL AND kvah > 0))[1],
            (ARRAY_AGG(kvah ORDER BY t_stamp ASC) FILTER (WHERE kvah IS NOT NULL))[1]
          ) as kvah,
          bool_or(status_pm5500) as status_pm5500
        FROM ${minuteTable}
        WHERE t_stamp >= $1 AND t_stamp < $1::timestamp + INTERVAL '1 hour'
      `, [hourStartStr]);

      const r = aggRes.rows[0];
      if (r && (r.volt_ab !== null || r.active_power_total !== null || r.active_energy !== null)) {
        await client.query(`
          INSERT INTO ${mainTable} (
            t_stamp, status_pm5500, volt_ab, volt_bc, volt_ca, volt_ll,
            current_a, current_b, current_c, frequency, active_power_total,
            reactive_power_total, apparent_power_total, power_factor,
            voltage_unbalance, current_unbalance, thd_volt_a, thd_volt_b, thd_volt_c,
            thd_current_a, thd_current_b, thd_current_c, active_energy, kvarh, kvah
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25
          )
          ON CONFLICT (t_stamp) DO UPDATE SET
            status_pm5500 = EXCLUDED.status_pm5500,
            volt_ab = EXCLUDED.volt_ab,
            volt_bc = EXCLUDED.volt_bc,
            volt_ca = EXCLUDED.volt_ca,
            volt_ll = EXCLUDED.volt_ll,
            current_a = EXCLUDED.current_a,
            current_b = EXCLUDED.current_b,
            current_c = EXCLUDED.current_c,
            frequency = EXCLUDED.frequency,
            active_power_total = EXCLUDED.active_power_total,
            reactive_power_total = EXCLUDED.reactive_power_total,
            apparent_power_total = EXCLUDED.apparent_power_total,
            power_factor = EXCLUDED.power_factor,
            voltage_unbalance = EXCLUDED.voltage_unbalance,
            current_unbalance = EXCLUDED.current_unbalance,
            thd_volt_a = EXCLUDED.thd_volt_a,
            thd_volt_b = EXCLUDED.thd_volt_b,
            thd_volt_c = EXCLUDED.thd_volt_c,
            thd_current_a = EXCLUDED.thd_current_a,
            thd_current_b = EXCLUDED.thd_current_b,
            thd_current_c = EXCLUDED.thd_current_c,
            active_energy = COALESCE(NULLIF(${mainTable}.active_energy, 0), EXCLUDED.active_energy),
            kvarh = COALESCE(${mainTable}.kvarh, EXCLUDED.kvarh),
            kvah = COALESCE(${mainTable}.kvah, EXCLUDED.kvah)
          WHERE ${mainTable}.active_energy IS NULL
             OR ${mainTable}.active_energy <= 0
             OR ${mainTable}.kvarh IS NULL
             OR ${mainTable}.kvah IS NULL
        `, [
          hourStartStr, r.status_pm5500 ?? false, r.volt_ab, r.volt_bc, r.volt_ca, r.volt_ll,
          r.current_a, r.current_b, r.current_c, r.frequency, r.active_power_total,
          r.reactive_power_total, r.apparent_power_total, r.power_factor,
          r.voltage_unbalance, r.current_unbalance, r.thd_volt_a, r.thd_volt_b, r.thd_volt_c,
          r.thd_current_a, r.thd_current_b, r.thd_current_c, r.active_energy,
          r.kvarh ?? null, r.kvah ?? null
        ]);
      }

      await client.query("COMMIT");
    } catch (err: any) {
      await client.query("ROLLBACK");
      logger.error({ err: err.message, hour: hourStartStr, mainTable }, "Failed to backfill missing WF hourly telemetry");
    } finally {
      client.release();
    }
  }
};

/**
 * Finalizes non-cumulative (instantaneous) telemetry columns in the permanent hourly tables
 * using the exact arithmetic mean (`AVG`) of all valid finite minute rows inside each COMPLETED
 * hour (`[HH:00:00, HH+1:00:00)`).
 *
 * Strict safety & conflict-free invariants:
 * 1. NEVER modifies cumulative energy registers (`active_energy`, `kvarh`, `kvah`, `export_pln`, `peak_demand`) —
 *    Standar A start-of-interval (`:00:00`) readings remain 100% frozen.
 * 2. NEVER touches the active running hour (`t_stamp < date_trunc('hour', NOW() AT TIME ZONE 'Asia/Jakarta')`).
 * 3. NEVER touches historical pre-fix rows (`t_stamp >= HOURLY_AVG_FINALIZE_MIN_TS`).
 * 4. Requires minute coverage from `:00:00` with `COUNT(*) >= 2` so a partially-purged minute tail
 *    can never overwrite an already-finalized hourly average.
 * 5. Idempotent via `IS DISTINCT FROM` + deterministic `ROUND(..., 4/5)` so finalized hours touch 0 rows on repeat runs.
 */
const finalizeCompletedHourlyAverages = async (
  pool: ReturnType<typeof getPostgresPool>,
  fullWindow: boolean
) => {
  const lowerExpr = fullWindow
    ? `'${HOURLY_AVG_FINALIZE_MIN_TS}'::timestamp`
    : `GREATEST('${HOURLY_AVG_FINALIZE_MIN_TS}'::timestamp, date_trunc('hour', NOW() AT TIME ZONE 'Asia/Jakarta') - INTERVAL '3 hours')`;
  const upperExpr = `date_trunc('hour', NOW() AT TIME ZONE 'Asia/Jakarta')`;

  const avgNum = (col: string, decimals = 6) =>
    `ROUND(AVG(${col}) FILTER (WHERE ${col} IS NOT NULL AND ${col} != 'NaN'::numeric)::numeric, ${decimals})`;
  const avgFeederThd = (col: string) =>
    `ROUND(AVG(${col}) FILTER (WHERE ${col} IS NOT NULL AND ${col} != 'NaN'::numeric AND ${col} >= 0 AND ${col} <= 100)::numeric, 6)`;
  const avgFeederVll = () =>
    `ROUND(AVG(volt_ll) FILTER (WHERE volt_ll IS NOT NULL AND volt_ll != 'NaN'::numeric AND volt_ll > 50)::numeric, 6)`;
  const avgFeederPf = () =>
    `ROUND(AVG(ABS(power_factor)) FILTER (WHERE power_factor IS NOT NULL AND power_factor != 'NaN'::numeric AND ABS(power_factor) <= 1.0 AND power_factor != 0)::numeric, 6)`;

  // 1. All 59 Power Meters (electric_pm_telemetry_minute -> electric_pm_telemetry)
  await pool.query(`
    WITH minute_avg AS (
      SELECT
        date_trunc('hour', t_stamp) AS h_bucket,
        pm_id,
        ${avgNum("volt_ab")} AS volt_ab,
        ${avgNum("volt_bc")} AS volt_bc,
        ${avgNum("volt_ca")} AS volt_ca,
        ${avgNum("volt_ll")} AS volt_ll,
        ${avgNum("volt_an")} AS volt_an,
        ${avgNum("volt_bn")} AS volt_bn,
        ${avgNum("volt_cn")} AS volt_cn,
        ${avgNum("volt_ln")} AS volt_ln,
        ${avgNum("current_a")} AS current_a,
        ${avgNum("current_b")} AS current_b,
        ${avgNum("current_c")} AS current_c,
        ${avgNum("frequency")} AS frequency,
        ${avgNum("active_power_total")} AS active_power_total,
        ${avgNum("reactive_power_total")} AS reactive_power_total,
        ${avgNum("apparent_power_total")} AS apparent_power_total,
        ${avgNum("power_factor", 5)} AS power_factor,
        ${avgNum("voltage_unbalance")} AS voltage_unbalance,
        ${avgNum("current_unbalance")} AS current_unbalance,
        ${avgNum("thd_volt_a")} AS thd_volt_a,
        ${avgNum("thd_volt_b")} AS thd_volt_b,
        ${avgNum("thd_volt_c")} AS thd_volt_c,
        ${avgNum("thd_current_a")} AS thd_current_a,
        ${avgNum("thd_current_b")} AS thd_current_b,
        ${avgNum("thd_current_c")} AS thd_current_c
      FROM electric_pm_telemetry_minute
      WHERE t_stamp >= ${lowerExpr}
        AND t_stamp < ${upperExpr}
        AND (volt_ab IS NOT NULL OR volt_ll IS NOT NULL OR current_a IS NOT NULL OR active_power_total IS NOT NULL OR active_energy IS NOT NULL)
      GROUP BY date_trunc('hour', t_stamp), pm_id
      HAVING COUNT(*) >= 2
        AND MIN(t_stamp) = date_trunc('hour', MIN(t_stamp))
    )
    UPDATE electric_pm_telemetry p
    SET
      volt_ab = COALESCE(a.volt_ab, p.volt_ab),
      volt_bc = COALESCE(a.volt_bc, p.volt_bc),
      volt_ca = COALESCE(a.volt_ca, p.volt_ca),
      volt_ll = COALESCE(a.volt_ll, p.volt_ll),
      volt_an = COALESCE(a.volt_an, p.volt_an),
      volt_bn = COALESCE(a.volt_bn, p.volt_bn),
      volt_cn = COALESCE(a.volt_cn, p.volt_cn),
      volt_ln = COALESCE(a.volt_ln, p.volt_ln),
      current_a = COALESCE(a.current_a, p.current_a),
      current_b = COALESCE(a.current_b, p.current_b),
      current_c = COALESCE(a.current_c, p.current_c),
      frequency = COALESCE(a.frequency, p.frequency),
      active_power_total = COALESCE(a.active_power_total, p.active_power_total),
      reactive_power_total = COALESCE(a.reactive_power_total, p.reactive_power_total),
      apparent_power_total = COALESCE(a.apparent_power_total, p.apparent_power_total),
      power_factor = COALESCE(a.power_factor, p.power_factor),
      voltage_unbalance = COALESCE(a.voltage_unbalance, p.voltage_unbalance),
      current_unbalance = COALESCE(a.current_unbalance, p.current_unbalance),
      thd_volt_a = COALESCE(a.thd_volt_a, p.thd_volt_a),
      thd_volt_b = COALESCE(a.thd_volt_b, p.thd_volt_b),
      thd_volt_c = COALESCE(a.thd_volt_c, p.thd_volt_c),
      thd_current_a = COALESCE(a.thd_current_a, p.thd_current_a),
      thd_current_b = COALESCE(a.thd_current_b, p.thd_current_b),
      thd_current_c = COALESCE(a.thd_current_c, p.thd_current_c)
    FROM minute_avg a
    WHERE p.t_stamp = a.h_bucket
      AND p.pm_id = a.pm_id
      AND (
        p.volt_ab IS DISTINCT FROM COALESCE(a.volt_ab, p.volt_ab) OR
        p.volt_bc IS DISTINCT FROM COALESCE(a.volt_bc, p.volt_bc) OR
        p.volt_ca IS DISTINCT FROM COALESCE(a.volt_ca, p.volt_ca) OR
        p.volt_ll IS DISTINCT FROM COALESCE(a.volt_ll, p.volt_ll) OR
        p.volt_an IS DISTINCT FROM COALESCE(a.volt_an, p.volt_an) OR
        p.volt_bn IS DISTINCT FROM COALESCE(a.volt_bn, p.volt_bn) OR
        p.volt_cn IS DISTINCT FROM COALESCE(a.volt_cn, p.volt_cn) OR
        p.volt_ln IS DISTINCT FROM COALESCE(a.volt_ln, p.volt_ln) OR
        p.current_a IS DISTINCT FROM COALESCE(a.current_a, p.current_a) OR
        p.current_b IS DISTINCT FROM COALESCE(a.current_b, p.current_b) OR
        p.current_c IS DISTINCT FROM COALESCE(a.current_c, p.current_c) OR
        p.frequency IS DISTINCT FROM COALESCE(a.frequency, p.frequency) OR
        p.active_power_total IS DISTINCT FROM COALESCE(a.active_power_total, p.active_power_total) OR
        p.reactive_power_total IS DISTINCT FROM COALESCE(a.reactive_power_total, p.reactive_power_total) OR
        p.apparent_power_total IS DISTINCT FROM COALESCE(a.apparent_power_total, p.apparent_power_total) OR
        p.power_factor IS DISTINCT FROM COALESCE(a.power_factor, p.power_factor) OR
        p.voltage_unbalance IS DISTINCT FROM COALESCE(a.voltage_unbalance, p.voltage_unbalance) OR
        p.current_unbalance IS DISTINCT FROM COALESCE(a.current_unbalance, p.current_unbalance) OR
        p.thd_volt_a IS DISTINCT FROM COALESCE(a.thd_volt_a, p.thd_volt_a) OR
        p.thd_volt_b IS DISTINCT FROM COALESCE(a.thd_volt_b, p.thd_volt_b) OR
        p.thd_volt_c IS DISTINCT FROM COALESCE(a.thd_volt_c, p.thd_volt_c) OR
        p.thd_current_a IS DISTINCT FROM COALESCE(a.thd_current_a, p.thd_current_a) OR
        p.thd_current_b IS DISTINCT FROM COALESCE(a.thd_current_b, p.thd_current_b) OR
        p.thd_current_c IS DISTINCT FROM COALESCE(a.thd_current_c, p.thd_current_c)
      );
  `);

  // 2. Incoming PLN Cubicle (electric_pln_telemetry_minute -> electric_pln_telemetry)
  await pool.query(`
    WITH minute_avg AS (
      SELECT
        date_trunc('hour', t_stamp) AS h_bucket,
        ${avgNum("volt_ab")} AS volt_ab,
        ${avgNum("volt_bc")} AS volt_bc,
        ${avgNum("volt_ca")} AS volt_ca,
        ${avgFeederVll()} AS volt_ll,
        ${avgNum("current_a")} AS current_a,
        ${avgNum("current_b")} AS current_b,
        ${avgNum("current_c")} AS current_c,
        ${avgNum("frequency")} AS frequency,
        ${avgNum("active_power")} AS active_power,
        ${avgNum("reactive_power_total")} AS reactive_power_total,
        ${avgNum("apparent_power_total")} AS apparent_power_total,
        ${avgFeederPf()} AS power_factor,
        ${avgNum("voltage_unbalance")} AS voltage_unbalance,
        ${avgNum("current_unbalance")} AS current_unbalance,
        ${avgFeederThd("thd_volt_a")} AS thd_volt_a,
        ${avgFeederThd("thd_volt_b")} AS thd_volt_b,
        ${avgFeederThd("thd_volt_c")} AS thd_volt_c,
        ${avgFeederThd("thd_current_a")} AS thd_current_a,
        ${avgFeederThd("thd_current_b")} AS thd_current_b,
        ${avgFeederThd("thd_current_c")} AS thd_current_c
      FROM electric_pln_telemetry_minute
      WHERE t_stamp >= ${lowerExpr}
        AND t_stamp < ${upperExpr}
      GROUP BY date_trunc('hour', t_stamp)
      HAVING COUNT(*) >= 2
        AND MIN(t_stamp) = date_trunc('hour', MIN(t_stamp))
    )
    UPDATE electric_pln_telemetry p
    SET
      volt_ab = COALESCE(a.volt_ab, p.volt_ab),
      volt_bc = COALESCE(a.volt_bc, p.volt_bc),
      volt_ca = COALESCE(a.volt_ca, p.volt_ca),
      volt_ll = COALESCE(a.volt_ll, p.volt_ll),
      current_a = COALESCE(a.current_a, p.current_a),
      current_b = COALESCE(a.current_b, p.current_b),
      current_c = COALESCE(a.current_c, p.current_c),
      frequency = COALESCE(a.frequency, p.frequency),
      active_power = COALESCE(a.active_power, p.active_power),
      reactive_power_total = COALESCE(a.reactive_power_total, p.reactive_power_total),
      apparent_power_total = COALESCE(a.apparent_power_total, p.apparent_power_total),
      power_factor = COALESCE(a.power_factor, p.power_factor),
      voltage_unbalance = COALESCE(a.voltage_unbalance, p.voltage_unbalance),
      current_unbalance = COALESCE(a.current_unbalance, p.current_unbalance),
      thd_volt_a = COALESCE(a.thd_volt_a, p.thd_volt_a),
      thd_volt_b = COALESCE(a.thd_volt_b, p.thd_volt_b),
      thd_volt_c = COALESCE(a.thd_volt_c, p.thd_volt_c),
      thd_current_a = COALESCE(a.thd_current_a, p.thd_current_a),
      thd_current_b = COALESCE(a.thd_current_b, p.thd_current_b),
      thd_current_c = COALESCE(a.thd_current_c, p.thd_current_c)
    FROM minute_avg a
    WHERE p.t_stamp = a.h_bucket
      AND (
        p.volt_ab IS DISTINCT FROM COALESCE(a.volt_ab, p.volt_ab) OR
        p.volt_bc IS DISTINCT FROM COALESCE(a.volt_bc, p.volt_bc) OR
        p.volt_ca IS DISTINCT FROM COALESCE(a.volt_ca, p.volt_ca) OR
        p.volt_ll IS DISTINCT FROM COALESCE(a.volt_ll, p.volt_ll) OR
        p.current_a IS DISTINCT FROM COALESCE(a.current_a, p.current_a) OR
        p.current_b IS DISTINCT FROM COALESCE(a.current_b, p.current_b) OR
        p.current_c IS DISTINCT FROM COALESCE(a.current_c, p.current_c) OR
        p.frequency IS DISTINCT FROM COALESCE(a.frequency, p.frequency) OR
        p.active_power IS DISTINCT FROM COALESCE(a.active_power, p.active_power) OR
        p.reactive_power_total IS DISTINCT FROM COALESCE(a.reactive_power_total, p.reactive_power_total) OR
        p.apparent_power_total IS DISTINCT FROM COALESCE(a.apparent_power_total, p.apparent_power_total) OR
        p.power_factor IS DISTINCT FROM COALESCE(a.power_factor, p.power_factor) OR
        p.voltage_unbalance IS DISTINCT FROM COALESCE(a.voltage_unbalance, p.voltage_unbalance) OR
        p.current_unbalance IS DISTINCT FROM COALESCE(a.current_unbalance, p.current_unbalance) OR
        p.thd_volt_a IS DISTINCT FROM COALESCE(a.thd_volt_a, p.thd_volt_a) OR
        p.thd_volt_b IS DISTINCT FROM COALESCE(a.thd_volt_b, p.thd_volt_b) OR
        p.thd_volt_c IS DISTINCT FROM COALESCE(a.thd_volt_c, p.thd_volt_c) OR
        p.thd_current_a IS DISTINCT FROM COALESCE(a.thd_current_a, p.thd_current_a) OR
        p.thd_current_b IS DISTINCT FROM COALESCE(a.thd_current_b, p.thd_current_b) OR
        p.thd_current_c IS DISTINCT FROM COALESCE(a.thd_current_c, p.thd_current_c)
      );
  `);

  // 3. Incoming WF1 & WF2 Cubicles (electric_wf1/wf2_telemetry_minute -> electric_wf1/wf2_telemetry)
  for (const [minTbl, mainTbl] of [
    ["electric_wf1_telemetry_minute", "electric_wf1_telemetry"],
    ["electric_wf2_telemetry_minute", "electric_wf2_telemetry"]
  ] as const) {
    await pool.query(`
      WITH minute_avg AS (
        SELECT
          date_trunc('hour', t_stamp) AS h_bucket,
          ${avgNum("volt_ab")} AS volt_ab,
          ${avgNum("volt_bc")} AS volt_bc,
          ${avgNum("volt_ca")} AS volt_ca,
          ${avgFeederVll()} AS volt_ll,
          ${avgNum("volt_an")} AS volt_an,
          ${avgNum("volt_bn")} AS volt_bn,
          ${avgNum("volt_cn")} AS volt_cn,
          ${avgNum("volt_ln")} AS volt_ln,
          ${avgNum("current_a")} AS current_a,
          ${avgNum("current_b")} AS current_b,
          ${avgNum("current_c")} AS current_c,
          ${avgNum("frequency")} AS frequency,
          ${avgNum("active_power_total")} AS active_power_total,
          ${avgNum("reactive_power_total")} AS reactive_power_total,
          ${avgNum("apparent_power_total")} AS apparent_power_total,
          ${avgFeederPf()} AS power_factor,
          ${avgNum("voltage_unbalance")} AS voltage_unbalance,
          ${avgNum("current_unbalance")} AS current_unbalance,
          ${avgFeederThd("thd_volt_a")} AS thd_volt_a,
          ${avgFeederThd("thd_volt_b")} AS thd_volt_b,
          ${avgFeederThd("thd_volt_c")} AS thd_volt_c,
          ${avgFeederThd("thd_current_a")} AS thd_current_a,
          ${avgFeederThd("thd_current_b")} AS thd_current_b,
          ${avgFeederThd("thd_current_c")} AS thd_current_c
        FROM ${minTbl}
        WHERE t_stamp >= ${lowerExpr}
          AND t_stamp < ${upperExpr}
        GROUP BY date_trunc('hour', t_stamp)
        HAVING COUNT(*) >= 2
          AND MIN(t_stamp) = date_trunc('hour', MIN(t_stamp))
      )
      UPDATE ${mainTbl} p
      SET
        volt_ab = COALESCE(a.volt_ab, p.volt_ab),
        volt_bc = COALESCE(a.volt_bc, p.volt_bc),
        volt_ca = COALESCE(a.volt_ca, p.volt_ca),
        volt_ll = COALESCE(a.volt_ll, p.volt_ll),
        volt_an = COALESCE(a.volt_an, p.volt_an),
        volt_bn = COALESCE(a.volt_bn, p.volt_bn),
        volt_cn = COALESCE(a.volt_cn, p.volt_cn),
        volt_ln = COALESCE(a.volt_ln, p.volt_ln),
        current_a = COALESCE(a.current_a, p.current_a),
        current_b = COALESCE(a.current_b, p.current_b),
        current_c = COALESCE(a.current_c, p.current_c),
        frequency = COALESCE(a.frequency, p.frequency),
        active_power_total = COALESCE(a.active_power_total, p.active_power_total),
        reactive_power_total = COALESCE(a.reactive_power_total, p.reactive_power_total),
        apparent_power_total = COALESCE(a.apparent_power_total, p.apparent_power_total),
        power_factor = COALESCE(a.power_factor, p.power_factor),
        voltage_unbalance = COALESCE(a.voltage_unbalance, p.voltage_unbalance),
        current_unbalance = COALESCE(a.current_unbalance, p.current_unbalance),
        thd_volt_a = COALESCE(a.thd_volt_a, p.thd_volt_a),
        thd_volt_b = COALESCE(a.thd_volt_b, p.thd_volt_b),
        thd_volt_c = COALESCE(a.thd_volt_c, p.thd_volt_c),
        thd_current_a = COALESCE(a.thd_current_a, p.thd_current_a),
        thd_current_b = COALESCE(a.thd_current_b, p.thd_current_b),
        thd_current_c = COALESCE(a.thd_current_c, p.thd_current_c)
      FROM minute_avg a
      WHERE p.t_stamp = a.h_bucket
        AND (
          p.volt_ab IS DISTINCT FROM COALESCE(a.volt_ab, p.volt_ab) OR
          p.volt_bc IS DISTINCT FROM COALESCE(a.volt_bc, p.volt_bc) OR
          p.volt_ca IS DISTINCT FROM COALESCE(a.volt_ca, p.volt_ca) OR
          p.volt_ll IS DISTINCT FROM COALESCE(a.volt_ll, p.volt_ll) OR
          p.volt_an IS DISTINCT FROM COALESCE(a.volt_an, p.volt_an) OR
          p.volt_bn IS DISTINCT FROM COALESCE(a.volt_bn, p.volt_bn) OR
          p.volt_cn IS DISTINCT FROM COALESCE(a.volt_cn, p.volt_cn) OR
          p.volt_ln IS DISTINCT FROM COALESCE(a.volt_ln, p.volt_ln) OR
          p.current_a IS DISTINCT FROM COALESCE(a.current_a, p.current_a) OR
          p.current_b IS DISTINCT FROM COALESCE(a.current_b, p.current_b) OR
          p.current_c IS DISTINCT FROM COALESCE(a.current_c, p.current_c) OR
          p.frequency IS DISTINCT FROM COALESCE(a.frequency, p.frequency) OR
          p.active_power_total IS DISTINCT FROM COALESCE(a.active_power_total, p.active_power_total) OR
          p.reactive_power_total IS DISTINCT FROM COALESCE(a.reactive_power_total, p.reactive_power_total) OR
          p.apparent_power_total IS DISTINCT FROM COALESCE(a.apparent_power_total, p.apparent_power_total) OR
          p.power_factor IS DISTINCT FROM COALESCE(a.power_factor, p.power_factor) OR
          p.voltage_unbalance IS DISTINCT FROM COALESCE(a.voltage_unbalance, p.voltage_unbalance) OR
          p.current_unbalance IS DISTINCT FROM COALESCE(a.current_unbalance, p.current_unbalance) OR
          p.thd_volt_a IS DISTINCT FROM COALESCE(a.thd_volt_a, p.thd_volt_a) OR
          p.thd_volt_b IS DISTINCT FROM COALESCE(a.thd_volt_b, p.thd_volt_b) OR
          p.thd_volt_c IS DISTINCT FROM COALESCE(a.thd_volt_c, p.thd_volt_c) OR
          p.thd_current_a IS DISTINCT FROM COALESCE(a.thd_current_a, p.thd_current_a) OR
          p.thd_current_b IS DISTINCT FROM COALESCE(a.thd_current_b, p.thd_current_b) OR
          p.thd_current_c IS DISTINCT FROM COALESCE(a.thd_current_c, p.thd_current_c)
        );
    `);
  }
};

export const runElectricityRollupAndCleanup = async () => {
  if (isElectricityRollupRunning) return;
  isElectricityRollupRunning = true;
  const pool = getPostgresPool();
  try {
    // 1. Backfill completed hours from electric_pln_telemetry_minute ONLY IF missing from electric_pln_telemetry
    const plnBuckets = await pool.query(`
      SELECT 
        to_char(date_trunc('hour', t_stamp), 'YYYY-MM-DD HH24:00:00') as hour_bucket_str
      FROM electric_pln_telemetry_minute m
      WHERE t_stamp < date_trunc('hour', NOW() AT TIME ZONE 'Asia/Jakarta')
        AND NOT EXISTS (
          SELECT 1 FROM electric_pln_telemetry p WHERE p.t_stamp = date_trunc('hour', m.t_stamp)
        )
      GROUP BY hour_bucket_str
      ORDER BY hour_bucket_str ASC;
    `);

    for (const b of plnBuckets.rows) {
      const hourStartStr = b.hour_bucket_str;
      if (!hourStartStr) continue;

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const aggRes = await client.query(`
          SELECT 
            AVG(volt_ab) as volt_ab,
            AVG(volt_bc) as volt_bc,
            AVG(volt_ca) as volt_ca,
            AVG(volt_ll) as volt_ll,
            AVG(current_a) as current_a,
            AVG(current_b) as current_b,
            AVG(current_c) as current_c,
            AVG(frequency) as frequency,
            AVG(active_power) as active_power,
            AVG(reactive_power_total) as reactive_power_total,
            AVG(apparent_power_total) as apparent_power_total,
            COALESCE(
              (SELECT power_factor FROM electric_pln_telemetry WHERE t_stamp = $1::timestamp),
              (ARRAY_AGG(power_factor ORDER BY t_stamp ASC) FILTER (WHERE power_factor IS NOT NULL))[1]
            ) as power_factor,
            AVG(voltage_unbalance) as voltage_unbalance,
            AVG(current_unbalance) as current_unbalance,
            AVG(thd_volt_a) as thd_volt_a,
            AVG(thd_volt_b) as thd_volt_b,
            AVG(thd_volt_c) as thd_volt_c,
            AVG(thd_current_a) as thd_current_a,
            AVG(thd_current_b) as thd_current_b,
            AVG(thd_current_c) as thd_current_c,
            COALESCE(
              (SELECT active_energy FROM electric_pln_telemetry WHERE t_stamp = $1::timestamp AND active_energy > 0),
              (ARRAY_AGG(active_energy ORDER BY t_stamp ASC) FILTER (WHERE active_energy IS NOT NULL AND active_energy > 0))[1],
              MIN(active_energy)
            ) as active_energy,
            COALESCE(
              (SELECT kvarh FROM electric_pln_telemetry WHERE t_stamp = $1::timestamp AND kvarh IS NOT NULL),
              (ARRAY_AGG(kvarh ORDER BY t_stamp ASC) FILTER (WHERE kvarh IS NOT NULL AND kvarh > 0))[1],
              (ARRAY_AGG(kvarh ORDER BY t_stamp ASC) FILTER (WHERE kvarh IS NOT NULL))[1]
            ) as kvarh,
            COALESCE(
              (SELECT kvah FROM electric_pln_telemetry WHERE t_stamp = $1::timestamp AND kvah IS NOT NULL),
              (ARRAY_AGG(kvah ORDER BY t_stamp ASC) FILTER (WHERE kvah IS NOT NULL AND kvah > 0))[1],
              (ARRAY_AGG(kvah ORDER BY t_stamp ASC) FILTER (WHERE kvah IS NOT NULL))[1]
            ) as kvah,
            bool_or(status_pm8000) as status_pm8000,
            COALESCE(
              (SELECT export_pln FROM electric_pln_telemetry WHERE t_stamp = $1::timestamp),
              (ARRAY_AGG(export_pln ORDER BY t_stamp ASC) FILTER (WHERE export_pln IS NOT NULL))[1],
              MIN(export_pln)
            ) as export_pln
          FROM electric_pln_telemetry_minute
          WHERE t_stamp >= $1 AND t_stamp < $1::timestamp + INTERVAL '1 hour'
        `, [hourStartStr]);

        const r = aggRes.rows[0];
        if (r && (r.volt_ab !== null || r.active_power !== null || r.active_energy !== null)) {
          const preservedExportPln = r.export_pln !== undefined && r.export_pln !== null ? r.export_pln : null;
          await client.query(`
            INSERT INTO electric_pln_telemetry (
              t_stamp, status_pm8000, volt_ab, volt_bc, volt_ca, volt_ll,
              current_a, current_b, current_c, frequency, active_power,
              reactive_power_total, apparent_power_total, power_factor,
              voltage_unbalance, current_unbalance, thd_volt_a, thd_volt_b, thd_volt_c,
              thd_current_a, thd_current_b, thd_current_c, active_energy, kvarh, kvah,
              export_pln
            ) VALUES (
              $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26
            )
            ON CONFLICT (t_stamp) DO UPDATE SET
              status_pm8000 = EXCLUDED.status_pm8000,
              volt_ab = EXCLUDED.volt_ab,
              volt_bc = EXCLUDED.volt_bc,
              volt_ca = EXCLUDED.volt_ca,
              volt_ll = EXCLUDED.volt_ll,
              current_a = EXCLUDED.current_a,
              current_b = EXCLUDED.current_b,
              current_c = EXCLUDED.current_c,
              frequency = EXCLUDED.frequency,
              active_power = EXCLUDED.active_power,
              reactive_power_total = EXCLUDED.reactive_power_total,
              apparent_power_total = EXCLUDED.apparent_power_total,
              power_factor = EXCLUDED.power_factor,
              voltage_unbalance = EXCLUDED.voltage_unbalance,
              current_unbalance = EXCLUDED.current_unbalance,
              thd_volt_a = EXCLUDED.thd_volt_a,
              thd_volt_b = EXCLUDED.thd_volt_b,
              thd_volt_c = EXCLUDED.thd_volt_c,
              thd_current_a = EXCLUDED.thd_current_a,
              thd_current_b = EXCLUDED.thd_current_b,
              thd_current_c = EXCLUDED.thd_current_c,
              active_energy = COALESCE(NULLIF(electric_pln_telemetry.active_energy, 0), EXCLUDED.active_energy),
              kvarh = COALESCE(electric_pln_telemetry.kvarh, EXCLUDED.kvarh),
              kvah = COALESCE(electric_pln_telemetry.kvah, EXCLUDED.kvah),
              export_pln = EXCLUDED.export_pln
            WHERE electric_pln_telemetry.active_energy IS NULL
               OR electric_pln_telemetry.active_energy <= 0
               OR electric_pln_telemetry.kvarh IS NULL
               OR electric_pln_telemetry.kvah IS NULL
          `, [
            hourStartStr, r.status_pm8000 ?? false, r.volt_ab, r.volt_bc, r.volt_ca, r.volt_ll,
            r.current_a, r.current_b, r.current_c, r.frequency, r.active_power,
            r.reactive_power_total, r.apparent_power_total, r.power_factor,
            r.voltage_unbalance, r.current_unbalance, r.thd_volt_a, r.thd_volt_b, r.thd_volt_c,
            r.thd_current_a, r.thd_current_b, r.thd_current_c, r.active_energy,
            r.kvarh ?? null, r.kvah ?? null, preservedExportPln
          ]);
        }

        await client.query("COMMIT");
      } catch (err: any) {
        await client.query("ROLLBACK");
        logger.error({ err: err.message, hour: hourStartStr }, "Failed to backfill missing PLN hourly telemetry");
      } finally {
        client.release();
      }
    }

    // PLN hourly records are kept 100% pure from electric_pln_telemetry
    // 2 & 3. Backfill completed hours from electric_wf1/wf2_telemetry_minute ONLY IF missing from main table
    await backfillMissingWfHours(pool, "electric_wf1_telemetry_minute", "electric_wf1_telemetry");
    await backfillMissingWfHours(pool, "electric_wf2_telemetry_minute", "electric_wf2_telemetry");

    // 4. Backfill completed hours from electric_pm_telemetry_minute ONLY IF missing from electric_pm_telemetry
    const pmBuckets = await pool.query(`
      SELECT 
        to_char(date_trunc('hour', t_stamp), 'YYYY-MM-DD HH24:00:00') as hour_bucket_str
      FROM electric_pm_telemetry_minute m
      WHERE t_stamp < date_trunc('hour', NOW() AT TIME ZONE 'Asia/Jakarta')
        AND NOT EXISTS (
          SELECT 1 FROM electric_pm_telemetry p WHERE p.t_stamp = date_trunc('hour', m.t_stamp) AND p.group_id = m.group_id AND p.pm_id = m.pm_id
        )
      GROUP BY hour_bucket_str
      ORDER BY hour_bucket_str ASC;
    `);

    for (const b of pmBuckets.rows) {
      const hourStartStr = b.hour_bucket_str;
      if (!hourStartStr) continue;

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const aggRes = await client.query(`
          SELECT 
            group_id,
            pm_id,
            bool_or(status) as status,
            AVG(volt_ab) as volt_ab,
            AVG(volt_bc) as volt_bc,
            AVG(volt_ca) as volt_ca,
            AVG(volt_ll) as volt_ll,
            AVG(volt_an) as volt_an,
            AVG(volt_bn) as volt_bn,
            AVG(volt_cn) as volt_cn,
            AVG(volt_ln) as volt_ln,
            AVG(current_a) as current_a,
            AVG(current_b) as current_b,
            AVG(current_c) as current_c,
            AVG(frequency) FILTER (WHERE frequency IS NOT NULL AND ABS(frequency) < 1e20) as frequency,
            AVG(active_power_total) FILTER (WHERE active_power_total IS NOT NULL AND ABS(active_power_total) < 1e20) as active_power_total,
            AVG(reactive_power_total) FILTER (WHERE reactive_power_total IS NOT NULL AND ABS(reactive_power_total) < 1e20) as reactive_power_total,
            AVG(apparent_power_total) FILTER (WHERE apparent_power_total IS NOT NULL AND ABS(apparent_power_total) < 1e20) as apparent_power_total,
            ROUND(AVG(
              CASE
                WHEN ABS(power_factor) > 2.0 THEN NULL
                WHEN power_factor > 1.0 THEN 2.0 - power_factor
                WHEN power_factor < -1.0 THEN ABS(-2.0 - power_factor)
                ELSE ABS(power_factor)
              END
            ) FILTER (WHERE power_factor IS NOT NULL AND power_factor != 'NaN'::numeric AND ABS(power_factor) <= 2.0)::numeric, 3) as power_factor,
            AVG(voltage_unbalance) FILTER (WHERE voltage_unbalance IS NOT NULL AND ABS(voltage_unbalance) < 1e20) as voltage_unbalance,
            AVG(current_unbalance) FILTER (WHERE current_unbalance IS NOT NULL AND ABS(current_unbalance) < 1e20) as current_unbalance,
            AVG(thd_volt_a) FILTER (WHERE thd_volt_a IS NOT NULL AND ABS(thd_volt_a) < 1e20) as thd_volt_a,
            AVG(thd_volt_b) FILTER (WHERE thd_volt_b IS NOT NULL AND ABS(thd_volt_b) < 1e20) as thd_volt_b,
            AVG(thd_volt_c) FILTER (WHERE thd_volt_c IS NOT NULL AND ABS(thd_volt_c) < 1e20) as thd_volt_c,
            AVG(thd_current_a) FILTER (WHERE thd_current_a IS NOT NULL AND ABS(thd_current_a) < 1e20) as thd_current_a,
            AVG(thd_current_b) FILTER (WHERE thd_current_b IS NOT NULL AND ABS(thd_current_b) < 1e20) as thd_current_b,
            AVG(thd_current_c) FILTER (WHERE thd_current_c IS NOT NULL AND ABS(thd_current_c) < 1e20) as thd_current_c,
            (ARRAY_AGG(active_energy ORDER BY t_stamp ASC) FILTER (WHERE active_energy IS NOT NULL))[1] as active_energy,
            (ARRAY_AGG(kvarh ORDER BY t_stamp ASC) FILTER (WHERE kvarh IS NOT NULL))[1] as kvarh,
            (ARRAY_AGG(kvah ORDER BY t_stamp ASC) FILTER (WHERE kvah IS NOT NULL))[1] as kvah
          FROM electric_pm_telemetry_minute
          WHERE t_stamp >= $1 AND t_stamp < $1::timestamp + INTERVAL '1 hour'
          GROUP BY group_id, pm_id
        `, [hourStartStr]);

        for (const r of aggRes.rows) {
          await client.query(`
            INSERT INTO electric_pm_telemetry (
              t_stamp, group_id, pm_id, status, volt_ab, volt_bc, volt_ca, volt_ll,
              volt_an, volt_bn, volt_cn, volt_ln,
              current_a, current_b, current_c, frequency, active_power_total,
              reactive_power_total, apparent_power_total, power_factor,
              voltage_unbalance, current_unbalance, thd_volt_a, thd_volt_b, thd_volt_c,
              thd_current_a, thd_current_b, thd_current_c, active_energy, kvarh, kvah
            ) VALUES (
              $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31
            )
            ON CONFLICT (t_stamp, pm_id) DO UPDATE SET
              group_id = EXCLUDED.group_id,
              status = EXCLUDED.status,
              volt_ab = EXCLUDED.volt_ab,
              volt_bc = EXCLUDED.volt_bc,
              volt_ca = EXCLUDED.volt_ca,
              volt_ll = EXCLUDED.volt_ll,
              volt_an = EXCLUDED.volt_an,
              volt_bn = EXCLUDED.volt_bn,
              volt_cn = EXCLUDED.volt_cn,
              volt_ln = EXCLUDED.volt_ln,
              current_a = EXCLUDED.current_a,
              current_b = EXCLUDED.current_b,
              current_c = EXCLUDED.current_c,
              frequency = EXCLUDED.frequency,
              active_power_total = EXCLUDED.active_power_total,
              reactive_power_total = EXCLUDED.reactive_power_total,
              apparent_power_total = EXCLUDED.apparent_power_total,
              power_factor = EXCLUDED.power_factor,
              voltage_unbalance = EXCLUDED.voltage_unbalance,
              current_unbalance = EXCLUDED.current_unbalance,
              thd_volt_a = EXCLUDED.thd_volt_a,
              thd_volt_b = EXCLUDED.thd_volt_b,
              thd_volt_c = EXCLUDED.thd_volt_c,
              thd_current_a = EXCLUDED.thd_current_a,
              thd_current_b = EXCLUDED.thd_current_b,
              thd_current_c = EXCLUDED.thd_current_c,
              active_energy = COALESCE(NULLIF(electric_pm_telemetry.active_energy, 0), EXCLUDED.active_energy),
              kvarh = COALESCE(electric_pm_telemetry.kvarh, EXCLUDED.kvarh),
              kvah = COALESCE(electric_pm_telemetry.kvah, EXCLUDED.kvah)
            WHERE electric_pm_telemetry.active_energy IS NULL
               OR electric_pm_telemetry.active_energy <= 0
               OR electric_pm_telemetry.kvarh IS NULL
               OR electric_pm_telemetry.kvah IS NULL
          `, [
            hourStartStr, r.group_id, r.pm_id, r.status, r.volt_ab, r.volt_bc, r.volt_ca, r.volt_ll,
            r.volt_an, r.volt_bn, r.volt_cn, r.volt_ln,
            r.current_a, r.current_b, r.current_c, r.frequency, r.active_power_total,
            r.reactive_power_total, r.apparent_power_total, r.power_factor,
            r.voltage_unbalance, r.current_unbalance, r.thd_volt_a, r.thd_volt_b, r.thd_volt_c,
            r.thd_current_a, r.thd_current_b, r.thd_current_c, r.active_energy,
            r.kvarh ?? null, r.kvah ?? null
          ]);
        }

        await client.query("COMMIT");
      } catch (err: any) {
        await client.query("ROLLBACK");
        logger.error({ err: err.message, hour: hourStartStr }, "Failed to backfill missing PM hourly telemetry");
      } finally {
        client.release();
      }
    }

    // 5. Backfill completed hours from electric_plts_telemetry_minute ONLY IF missing from electric_plts_telemetry
    const pltsBuckets = await pool.query(`
      SELECT 
        to_char(date_trunc('hour', t_stamp), 'YYYY-MM-DD HH24:00:00') as hour_bucket_str
      FROM electric_plts_telemetry_minute m
      WHERE t_stamp < date_trunc('hour', NOW() AT TIME ZONE 'Asia/Jakarta')
        AND NOT EXISTS (
          SELECT 1 FROM electric_plts_telemetry p WHERE p.t_stamp = date_trunc('hour', m.t_stamp) AND p.poi_id = m.poi_id
        )
      GROUP BY hour_bucket_str
      ORDER BY hour_bucket_str ASC;
    `);

    for (const b of pltsBuckets.rows) {
      const hourStartStr = b.hour_bucket_str;
      if (!hourStartStr) continue;

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const aggRes = await client.query(`
          SELECT 
            poi_id,
            bool_or(status) as status,
            AVG(volt_ab) as volt_ab,
            AVG(volt_bc) as volt_bc,
            AVG(volt_ca) as volt_ca,
            AVG(volt_an) as volt_an,
            AVG(volt_bn) as volt_bn,
            AVG(volt_cn) as volt_cn,
            AVG(frequency) as frequency,
            AVG(active_power) as active_power,
            COALESCE(
              (SELECT total_kwh FROM electric_plts_telemetry WHERE t_stamp = $1::timestamp AND poi_id = electric_plts_telemetry_minute.poi_id AND total_kwh > 0),
              (ARRAY_AGG(total_kwh ORDER BY t_stamp ASC) FILTER (WHERE total_kwh IS NOT NULL AND total_kwh > 0))[1],
              MIN(total_kwh)
            ) as total_kwh,
            COALESCE(
              (SELECT total_kvarh FROM electric_plts_telemetry WHERE t_stamp = $1::timestamp AND poi_id = electric_plts_telemetry_minute.poi_id AND total_kvarh > 0),
              (ARRAY_AGG(total_kvarh ORDER BY t_stamp ASC) FILTER (WHERE total_kvarh IS NOT NULL AND total_kvarh > 0))[1],
              MIN(total_kvarh)
            ) as total_kvarh,
            COALESCE(
              (SELECT power_factor FROM electric_plts_telemetry WHERE t_stamp = $1::timestamp AND poi_id = electric_plts_telemetry_minute.poi_id),
              (ARRAY_AGG(power_factor ORDER BY t_stamp ASC) FILTER (WHERE power_factor IS NOT NULL))[1]
            ) as power_factor
          FROM electric_plts_telemetry_minute
          WHERE t_stamp >= $1 AND t_stamp < $1::timestamp + INTERVAL '1 hour'
          GROUP BY poi_id
        `, [hourStartStr]);

        for (const r of aggRes.rows) {
          await client.query(`
            INSERT INTO electric_plts_telemetry (
              t_stamp, poi_id, status, volt_ab, volt_bc, volt_ca, volt_an, volt_bn, volt_cn, frequency, active_power, total_kwh, total_kvarh, power_factor
            ) VALUES (
              $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14
            )
            ON CONFLICT (t_stamp, poi_id) DO UPDATE SET
              status = EXCLUDED.status,
              volt_ab = EXCLUDED.volt_ab,
              volt_bc = EXCLUDED.volt_bc,
              volt_ca = EXCLUDED.volt_ca,
              volt_an = EXCLUDED.volt_an,
              volt_bn = EXCLUDED.volt_bn,
              volt_cn = EXCLUDED.volt_cn,
              frequency = EXCLUDED.frequency,
              active_power = EXCLUDED.active_power,
              total_kwh = EXCLUDED.total_kwh,
              total_kvarh = EXCLUDED.total_kvarh,
              power_factor = EXCLUDED.power_factor
            WHERE electric_plts_telemetry.total_kwh IS NULL OR electric_plts_telemetry.total_kwh <= 0
          `, [
            hourStartStr, r.poi_id, r.status, r.volt_ab, r.volt_bc, r.volt_ca, r.volt_an, r.volt_bn, r.volt_cn, r.frequency, r.active_power, r.total_kwh, r.total_kvarh, r.power_factor
          ]);
        }

        await client.query("COMMIT");
      } catch (err: any) {
        await client.query("ROLLBACK");
        logger.error({ err: err.message, hour: hourStartStr }, "Failed to backfill missing PLTS hourly telemetry");
      } finally {
        client.release();
      }
    }

    // 5b. Finalize completed-hour non-cumulative averages from valid minute data BEFORE retention purge
    //     so values remain 100% consistent after 7-day minute tables are pruned (energy columns untouched).
    try {
      await finalizeCompletedHourlyAverages(pool, !hasCompletedInitialHourlyAvgSync);
      hasCompletedInitialHourlyAvgSync = true;
    } catch (avgErr: any) {
      logger.error({ err: avgErr.message }, "Failed to finalize completed hourly averages from minute tables");
    }

    // 5c. Auto-heal any newly reconnected disconnect gaps directly in PostgreSQL hourly cumulative registers
    //     (100% energy-conserving and strictly idempotent — touches 0 rows when no catch-up spike exists).
    try {
      const { repairDisconnectedCumulativeTelemetry } = await import("../services/disconnect-backfill.service");
      await repairDisconnectedCumulativeTelemetry(pool);
    } catch (repairErr: any) {
      logger.warn({ err: repairErr.message }, "Post-disconnect cumulative energy auto-backfill skipped");
    }

    // 6. Safely retain minute tables for 7 FULL WIB days (clean midnight boundary so hours are never cut in half).
    //    Only purge once initial completed-hour average finalization has succeeded.
    if (hasCompletedInitialHourlyAvgSync) {
      await pool.query(`
        DELETE FROM electric_pln_telemetry_minute WHERE t_stamp < date_trunc('day', (NOW() AT TIME ZONE 'Asia/Jakarta') - INTERVAL '7 days');
        DELETE FROM electric_wf1_telemetry_minute WHERE t_stamp < date_trunc('day', (NOW() AT TIME ZONE 'Asia/Jakarta') - INTERVAL '7 days');
        DELETE FROM electric_wf2_telemetry_minute WHERE t_stamp < date_trunc('day', (NOW() AT TIME ZONE 'Asia/Jakarta') - INTERVAL '7 days');
        DELETE FROM electric_pm_telemetry_minute WHERE t_stamp < date_trunc('day', (NOW() AT TIME ZONE 'Asia/Jakarta') - INTERVAL '7 days');
        DELETE FROM electric_plts_telemetry_minute WHERE t_stamp < date_trunc('day', (NOW() AT TIME ZONE 'Asia/Jakarta') - INTERVAL '7 days');
      `);
    }

    // 7. Monthly Rollup (always computed in WIB so 00:00-06:59 WIB on the 1st uses the correct month)
    const wibNowRollup = getWibDateTime(new Date());
    const yearMonth = wibNowRollup.dateStr.slice(0, 7);
    await rollupMonthlyForMonth(yearMonth);

    const [curYr, curMo] = yearMonth.split("-").map(Number);
    const prevMonthUtc = new Date(Date.UTC(curYr, curMo - 2, 1));
    const prevYearMonth = `${prevMonthUtc.getUTCFullYear()}-${String(prevMonthUtc.getUTCMonth() + 1).padStart(2, "0")}`;
    await rollupMonthlyForMonth(prevYearMonth);

    logger.info("Electricity hourly backfill and minute retention cleanup completed successfully");
  } catch (err: any) {
    logger.error({ err: err.message }, "Electricity hourly rollup job failed");
  } finally {
    isElectricityRollupRunning = false;
  }
};

export const runCoolingTowerRollupAndCleanup = async () => {
  const pool = getPostgresPool();
  try {
    // 1. Find all completed hours in the past from the temporary table (cooling_tower_telemetry_minute)
    const findRes = await pool.query(`
      SELECT 
        to_char(date_trunc('hour', t_stamp), 'YYYY-MM-DD HH24:00:00') as hour_bucket_str
      FROM cooling_tower_telemetry_minute
      WHERE t_stamp < date_trunc('hour', NOW() AT TIME ZONE 'Asia/Jakarta')
      GROUP BY hour_bucket_str
      ORDER BY hour_bucket_str ASC;
    `);

    const buckets = findRes.rows;
    if (buckets.length > 0) {
      logger.info(`[CoolingTowerRollup] Found ${buckets.length} completed hour buckets in temporary table to roll up to main table`);

      for (const b of buckets) {
        const hourStartStr = b.hour_bucket_str;
        if (!hourStartStr) {
          continue;
        }

        const client = await pool.connect();
        try {
          await client.query("BEGIN");

          // 1. Calculate averages for this hour from the temporary table
          const avgRes = await client.query(`
            SELECT 
              AVG(return_temp) as avg_return,
              AVG(supply_temp) as avg_supply,
              AVG(st3_return_temp) as avg_st3,
              AVG(flow) as avg_flow,
              AVG(tds) as avg_tds,
              AVG(ph) as avg_ph,
              AVG(humidity) as avg_humidity,
              AVG(ambient_temp) as avg_ambient_temp,
              AVG(ambient_illuminance) as avg_ambient_illuminance,
              AVG(p11_vib_x_speed) as avg_p11_vib_x_speed,
              AVG(p11_vib_y_speed) as avg_p11_vib_y_speed,
              AVG(p11_vib_z_speed) as avg_p11_vib_z_speed,
              AVG(p11_vib_peak_speed) as avg_p11_vib_peak_speed,
              AVG(p11_vib_x_accel) as avg_p11_vib_x_accel,
              AVG(p11_vib_y_accel) as avg_p11_vib_y_accel,
              AVG(p11_vib_z_accel) as avg_p11_vib_z_accel,
              AVG(p11_vib_x_disp) as avg_p11_vib_x_disp,
              AVG(p11_vib_y_disp) as avg_p11_vib_y_disp,
              AVG(p11_vib_z_disp) as avg_p11_vib_z_disp,
              AVG(p11_temp) as avg_p11_temp,
              AVG(p3_vib_x_speed) as avg_p3_vib_x_speed,
              AVG(p3_vib_y_speed) as avg_p3_vib_y_speed,
              AVG(p3_vib_z_speed) as avg_p3_vib_z_speed,
              AVG(p3_vib_peak_speed) as avg_p3_vib_peak_speed,
              AVG(p3_vib_x_accel) as avg_p3_vib_x_accel,
              AVG(p3_vib_y_accel) as avg_p3_vib_y_accel,
              AVG(p3_vib_z_accel) as avg_p3_vib_z_accel,
              AVG(p3_vib_x_disp) as avg_p3_vib_x_disp,
              AVG(p3_vib_y_disp) as avg_p3_vib_y_disp,
              AVG(p3_vib_z_disp) as avg_p3_vib_z_disp,
              AVG(p3_temp) as avg_p3_temp,
              AVG(makeup_vol) as avg_makeup_vol,
              AVG(makeup_tds) as avg_makeup_tds,
              AVG(blowdown_vol) as avg_blowdown_vol,
              AVG(makeup_ph) as avg_makeup_ph
            FROM cooling_tower_telemetry_minute
            WHERE t_stamp >= $1 AND t_stamp < $1::timestamp + INTERVAL '1 hour'
          `, [hourStartStr]);

          const avgs = avgRes.rows[0];
          const toFixed3 = (v: any) => (v !== null && v !== undefined && Number.isFinite(Number(v)) ? Number(Number(v).toFixed(3)) : null);
          const avgReturn = toFixed3(avgs?.avg_return);
          const avgSupply = toFixed3(avgs?.avg_supply);
          const avgSt3 = toFixed3(avgs?.avg_st3);
          const avgFlow = toFixed3(avgs?.avg_flow);
          const avgTds = toFixed3(avgs?.avg_tds);
          const avgPh = toFixed3(avgs?.avg_ph);
          const avgHumidity = toFixed3(avgs?.avg_humidity);
          const avgAmbientTemp = toFixed3(avgs?.avg_ambient_temp);
          const avgAmbientIlluminance = toFixed3(avgs?.avg_ambient_illuminance);
          const avgP11VibXSpeed = toFixed3(avgs?.avg_p11_vib_x_speed);
          const avgP11VibYSpeed = toFixed3(avgs?.avg_p11_vib_y_speed);
          const avgP11VibZSpeed = toFixed3(avgs?.avg_p11_vib_z_speed);
          const avgP11VibPeakSpeed = toFixed3(avgs?.avg_p11_vib_peak_speed);
          const avgP11VibXAccel = toFixed3(avgs?.avg_p11_vib_x_accel);
          const avgP11VibYAccel = toFixed3(avgs?.avg_p11_vib_y_accel);
          const avgP11VibZAccel = toFixed3(avgs?.avg_p11_vib_z_accel);
          const avgP11VibXDisp = toFixed3(avgs?.avg_p11_vib_x_disp);
          const avgP11VibYDisp = toFixed3(avgs?.avg_p11_vib_y_disp);
          const avgP11VibZDisp = toFixed3(avgs?.avg_p11_vib_z_disp);
          const avgP11Temp = toFixed3(avgs?.avg_p11_temp);
          const avgP3VibXSpeed = toFixed3(avgs?.avg_p3_vib_x_speed);
          const avgP3VibYSpeed = toFixed3(avgs?.avg_p3_vib_y_speed);
          const avgP3VibZSpeed = toFixed3(avgs?.avg_p3_vib_z_speed);
          const avgP3VibPeakSpeed = toFixed3(avgs?.avg_p3_vib_peak_speed);
          const avgP3VibXAccel = toFixed3(avgs?.avg_p3_vib_x_accel);
          const avgP3VibYAccel = toFixed3(avgs?.avg_p3_vib_y_accel);
          const avgP3VibZAccel = toFixed3(avgs?.avg_p3_vib_z_accel);
          const avgP3VibXDisp = toFixed3(avgs?.avg_p3_vib_x_disp);
          const avgP3VibYDisp = toFixed3(avgs?.avg_p3_vib_y_disp);
          const avgP3VibZDisp = toFixed3(avgs?.avg_p3_vib_z_disp);
          const avgP3Temp = toFixed3(avgs?.avg_p3_temp);
          const avgMakeupVol = toFixed3(avgs?.avg_makeup_vol);
          const avgMakeupTds = toFixed3(avgs?.avg_makeup_tds);
          const avgBlowdownVol = toFixed3(avgs?.avg_blowdown_vol);
          const avgMakeupPh = toFixed3(avgs?.avg_makeup_ph);

          // 2. Always update or insert hourly row
          if (avgs) {
            const existingRow = await client.query(`
              SELECT id FROM cooling_tower_telemetry
              WHERE t_stamp = $1 AND id_device = $2
            `, [hourStartStr, "cooling-water-1"]);

            if (existingRow.rows.length > 0) {
              await client.query(`
                UPDATE cooling_tower_telemetry
                SET return_temp = COALESCE($1, return_temp), 
                    supply_temp = COALESCE($2, supply_temp), 
                    st3_return_temp = COALESCE($3, st3_return_temp),
                    flow = COALESCE($4, flow),
                    tds = COALESCE($5, tds),
                    ph = COALESCE($6, ph),
                    humidity = COALESCE($7, humidity),
                    ambient_temp = COALESCE($8, ambient_temp),
                    makeup_vol = COALESCE($9, makeup_vol),
                    makeup_tds = COALESCE($10, makeup_tds),
                    blowdown_vol = COALESCE($11, blowdown_vol),
                    makeup_ph = COALESCE($12, makeup_ph),
                    ambient_illuminance = COALESCE($13, ambient_illuminance),
                    p11_vib_x_speed = COALESCE($14, p11_vib_x_speed),
                    p11_vib_y_speed = COALESCE($15, p11_vib_y_speed),
                    p11_vib_z_speed = COALESCE($16, p11_vib_z_speed),
                    p11_vib_peak_speed = COALESCE($17, p11_vib_peak_speed),
                    p11_vib_x_accel = COALESCE($18, p11_vib_x_accel),
                    p11_vib_y_accel = COALESCE($19, p11_vib_y_accel),
                    p11_vib_z_accel = COALESCE($20, p11_vib_z_accel),
                    p11_vib_x_disp = COALESCE($21, p11_vib_x_disp),
                    p11_vib_y_disp = COALESCE($22, p11_vib_y_disp),
                    p11_vib_z_disp = COALESCE($23, p11_vib_z_disp),
                    p11_temp = COALESCE($24, p11_temp),
                    p3_vib_x_speed = COALESCE($25, p3_vib_x_speed),
                    p3_vib_y_speed = COALESCE($26, p3_vib_y_speed),
                    p3_vib_z_speed = COALESCE($27, p3_vib_z_speed),
                    p3_vib_peak_speed = COALESCE($28, p3_vib_peak_speed),
                    p3_vib_x_accel = COALESCE($29, p3_vib_x_accel),
                    p3_vib_y_accel = COALESCE($30, p3_vib_y_accel),
                    p3_vib_z_accel = COALESCE($31, p3_vib_z_accel),
                    p3_vib_x_disp = COALESCE($32, p3_vib_x_disp),
                    p3_vib_y_disp = COALESCE($33, p3_vib_y_disp),
                    p3_vib_z_disp = COALESCE($34, p3_vib_z_disp),
                    p3_temp = COALESCE($35, p3_temp)
                WHERE id = $36
              `, [
                avgReturn, avgSupply, avgSt3, avgFlow, avgTds, avgPh, avgHumidity,
                avgAmbientTemp, avgMakeupVol, avgMakeupTds, avgBlowdownVol, avgMakeupPh,
                avgAmbientIlluminance,
                avgP11VibXSpeed, avgP11VibYSpeed, avgP11VibZSpeed, avgP11VibPeakSpeed,
                avgP11VibXAccel, avgP11VibYAccel, avgP11VibZAccel,
                avgP11VibXDisp, avgP11VibYDisp, avgP11VibZDisp, avgP11Temp,
                avgP3VibXSpeed, avgP3VibYSpeed, avgP3VibZSpeed, avgP3VibPeakSpeed,
                avgP3VibXAccel, avgP3VibYAccel, avgP3VibZAccel,
                avgP3VibXDisp, avgP3VibYDisp, avgP3VibZDisp, avgP3Temp,
                existingRow.rows[0].id
              ]);
            } else {
              await client.query(`
                INSERT INTO cooling_tower_telemetry (
                  t_stamp, return_temp, supply_temp, st3_return_temp,
                  flow, tds, ph, humidity, ambient_temp, makeup_vol,
                  makeup_tds, blowdown_vol, makeup_ph,
                  ambient_illuminance,
                  p11_vib_x_speed, p11_vib_y_speed, p11_vib_z_speed, p11_vib_peak_speed,
                  p11_vib_x_accel, p11_vib_y_accel, p11_vib_z_accel,
                  p11_vib_x_disp, p11_vib_y_disp, p11_vib_z_disp, p11_temp,
                  p3_vib_x_speed, p3_vib_y_speed, p3_vib_z_speed, p3_vib_peak_speed,
                  p3_vib_x_accel, p3_vib_y_accel, p3_vib_z_accel,
                  p3_vib_x_disp, p3_vib_y_disp, p3_vib_z_disp, p3_temp,
                  id_device
                ) VALUES (
                  $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
                  $11, $12, $13, $14, $15, $16, $17, $18, $19, $20,
                  $21, $22, $23, $24, $25, $26, $27, $28, $29, $30,
                  $31, $32, $33, $34, $35, $36, $37
                )
              `, [
                hourStartStr, avgReturn, avgSupply, avgSt3,
                avgFlow, avgTds, avgPh, avgHumidity, avgAmbientTemp, avgMakeupVol,
                avgMakeupTds, avgBlowdownVol, avgMakeupPh,
                avgAmbientIlluminance,
                avgP11VibXSpeed, avgP11VibYSpeed, avgP11VibZSpeed, avgP11VibPeakSpeed,
                avgP11VibXAccel, avgP11VibYAccel, avgP11VibZAccel,
                avgP11VibXDisp, avgP11VibYDisp, avgP11VibZDisp, avgP11Temp,
                avgP3VibXSpeed, avgP3VibYSpeed, avgP3VibZSpeed, avgP3VibPeakSpeed,
                avgP3VibXAccel, avgP3VibYAccel, avgP3VibZAccel,
                avgP3VibXDisp, avgP3VibYDisp, avgP3VibZDisp, avgP3Temp,
                "cooling-water-1"
              ]);
            }
          }

          // 3. Delete all raw minute rows in this hour range from temporary table
          await client.query(`
            DELETE FROM cooling_tower_telemetry_minute
            WHERE t_stamp >= $1 AND t_stamp < $1::timestamp + INTERVAL '1 hour'
          `, [hourStartStr]);

          await client.query("COMMIT");
          logger.info(`[CoolingTowerRollup] Successfully processed hour ${hourStartStr}: return=${avgReturn}, supply=${avgSupply}, st3=${avgSt3}`);
        } catch (err: any) {
          await client.query("ROLLBACK");
          logger.error({ err: err.message, hour: hourStartStr }, "Failed to roll up cooling tower hour");
        } finally {
          client.release();
        }
      }
    }

    // Also clean up any legacy duplicate rows in main table if present
    const legacyRes = await pool.query(`
      SELECT 
        to_char(date_trunc('hour', t_stamp), 'YYYY-MM-DD HH24:00:00') as hour_bucket_str
      FROM cooling_tower_telemetry
      WHERE t_stamp < date_trunc('hour', NOW() AT TIME ZONE 'Asia/Jakarta')
      GROUP BY hour_bucket_str
      HAVING COUNT(*) > 1;
    `);

    for (const b of legacyRes.rows) {
      const hourStartStr = b.hour_bucket_str;
      if (!hourStartStr) continue;

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const avgRes = await client.query(`
          SELECT 
            AVG(return_temp) as avg_return,
            AVG(supply_temp) as avg_supply,
            AVG(st3_return_temp) as avg_st3
          FROM cooling_tower_telemetry
          WHERE t_stamp >= $1 AND t_stamp < $1::timestamp + INTERVAL '1 hour'
        `, [hourStartStr]);
        const avgs = avgRes.rows[0];
        const avgReturn = avgs && avgs.avg_return !== null ? Number(Number(avgs.avg_return).toFixed(3)) : null;
        const avgSupply = avgs && avgs.avg_supply !== null ? Number(Number(avgs.avg_supply).toFixed(3)) : null;
        const avgSt3 = avgs && avgs.avg_st3 !== null ? Number(Number(avgs.avg_st3).toFixed(3)) : null;

        await client.query(`
          DELETE FROM cooling_tower_telemetry
          WHERE t_stamp >= $1 AND t_stamp < $1::timestamp + INTERVAL '1 hour'
        `, [hourStartStr]);

        if (avgReturn !== null || avgSupply !== null || avgSt3 !== null) {
          await client.query(`
            INSERT INTO cooling_tower_telemetry (t_stamp, return_temp, supply_temp, st3_return_temp, id_device)
            VALUES ($1, $2, $3, $4, $5)
          `, [hourStartStr, avgReturn, avgSupply, avgSt3, "cooling-water-1"]);
        }
        await client.query("COMMIT");
      } catch (e: any) {
        await client.query("ROLLBACK");
      } finally {
        client.release();
      }
    }
  } catch (err: any) {
    logger.error({ err: err.message }, "Error during cooling tower rollup check");
  }
};

export const runHvacRollupAndCleanup = async () => {
  const pool = getPostgresPool();
  try {
    const findRes = await pool.query(`
      SELECT 
        to_char(date_trunc('hour', t_stamp), 'YYYY-MM-DD HH24:00:00') as hour_bucket_str,
        id_device
      FROM hvac_telemetry_minute
      WHERE t_stamp < date_trunc('hour', NOW() AT TIME ZONE 'Asia/Jakarta')
      GROUP BY hour_bucket_str, id_device
      ORDER BY hour_bucket_str ASC;
    `);

    const buckets = findRes.rows;
    if (buckets.length > 0) {
      logger.info(`[HvacRollup] Found ${buckets.length} completed hour device buckets to roll up`);

      for (const b of buckets) {
        const hourStartStr = b.hour_bucket_str;
        const deviceId = b.id_device;
        if (!hourStartStr || !deviceId) continue;

        const client = await pool.connect();
        try {
          await client.query("BEGIN");

          const avgRes = await client.query(`
            SELECT 
              AVG(temp_a) as avg_temp_a,
              AVG(temp_b) as avg_temp_b,
              AVG(avg_temp) as avg_avg_temp,
              AVG(humidity_a) as avg_humidity_a,
              AVG(humidity_b) as avg_humidity_b,
              AVG(avg_humidity) as avg_avg_humidity,
              AVG(return_air_temp) as avg_return_air_temp,
              AVG(return_air_humidity) as avg_return_air_humidity,
              AVG(fan_capacity) as avg_fan_capacity,
              AVG(fan_speed) as avg_fan_speed,
              AVG(fan_speed_b) as avg_fan_speed_b,
              AVG(fan_current) as avg_fan_current,
              AVG(heater_capacity) as avg_heater_capacity,
              BOOL_OR(status_fan) as status_fan,
              BOOL_OR(status_fan_b) as status_fan_b,
              BOOL_OR(status_heater) as status_heater,
              BOOL_OR(status_humidifier) as status_humidifier,
              BOOL_OR(status_heat_pump) as status_heat_pump,
              BOOL_OR(status_cu_a) as status_cu_a,
              BOOL_OR(status_cu_b) as status_cu_b,
              BOOL_OR(connected) as connected
            FROM hvac_telemetry_minute
            WHERE t_stamp >= $1 AND t_stamp < $1::timestamp + INTERVAL '1 hour' AND id_device = $2
          `, [hourStartStr, deviceId]);

          const row = avgRes.rows[0];
          if (row) {
            const num = (v: any) => (v !== null && v !== undefined && !isNaN(Number(v))) ? Number(Number(v).toFixed(3)) : null;

            await client.query(`
              INSERT INTO hvac_telemetry (
                t_stamp, id_device, temp_a, temp_b, avg_temp, humidity_a, humidity_b, avg_humidity,
                return_air_temp, return_air_humidity, fan_capacity, fan_speed, fan_speed_b, fan_current,
                heater_capacity, status_fan, status_fan_b, status_heater, status_humidifier,
                status_heat_pump, status_cu_a, status_cu_b, connected
              ) VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8,
                $9, $10, $11, $12, $13, $14,
                $15, $16, $17, $18, $19,
                $20, $21, $22, $23
              )
              ON CONFLICT (id_device, t_stamp) DO UPDATE SET
                temp_a = EXCLUDED.temp_a,
                temp_b = EXCLUDED.temp_b,
                avg_temp = EXCLUDED.avg_temp,
                humidity_a = EXCLUDED.humidity_a,
                humidity_b = EXCLUDED.humidity_b,
                avg_humidity = EXCLUDED.avg_humidity,
                return_air_temp = EXCLUDED.return_air_temp,
                return_air_humidity = EXCLUDED.return_air_humidity,
                fan_capacity = EXCLUDED.fan_capacity,
                fan_speed = EXCLUDED.fan_speed,
                fan_speed_b = EXCLUDED.fan_speed_b,
                fan_current = EXCLUDED.fan_current,
                heater_capacity = EXCLUDED.heater_capacity,
                status_fan = EXCLUDED.status_fan,
                status_fan_b = EXCLUDED.status_fan_b,
                status_heater = EXCLUDED.status_heater,
                status_humidifier = EXCLUDED.status_humidifier,
                status_heat_pump = EXCLUDED.status_heat_pump,
                status_cu_a = EXCLUDED.status_cu_a,
                status_cu_b = EXCLUDED.status_cu_b,
                connected = EXCLUDED.connected
            `, [
              hourStartStr, deviceId,
              num(row.avg_temp_a), num(row.avg_temp_b), num(row.avg_avg_temp),
              num(row.avg_humidity_a), num(row.avg_humidity_b), num(row.avg_avg_humidity),
              num(row.avg_return_air_temp), num(row.avg_return_air_humidity),
              num(row.avg_fan_capacity), num(row.avg_fan_speed), num(row.avg_fan_speed_b), num(row.avg_fan_current),
              num(row.avg_heater_capacity),
              row.status_fan ?? false, row.status_fan_b ?? false, row.status_heater ?? false,
              row.status_humidifier ?? false, row.status_heat_pump ?? false,
              row.status_cu_a ?? false, row.status_cu_b ?? false,
              row.connected ?? false
            ]);
          }

          // Delete raw minute rows in this completed hour
          await client.query(`
            DELETE FROM hvac_telemetry_minute
            WHERE t_stamp >= $1 AND t_stamp < $1::timestamp + INTERVAL '1 hour' AND id_device = $2
          `, [hourStartStr, deviceId]);

          await client.query("COMMIT");
          logger.info(`[HvacRollup] Processed hour ${hourStartStr} for ${deviceId}`);
        } catch (err: any) {
          await client.query("ROLLBACK");
          logger.error({ err: err.message, hour: hourStartStr, deviceId }, "Failed to roll up HVAC hour");
        } finally {
          client.release();
        }
      }
    }
  } catch (err: any) {
    logger.error({ err: err.message }, "Error during HVAC rollup check");
  }
};

export interface Boiler5LivePayload {
  online: boolean;
  ts: number;
  gasKFactor: number;
  gasCorrectionFactor: number;
  pressureGas: number | null;
  tempGas: number | null;
  gasFlowRateNm3h: number;
  boiler5VbTotal: number | null;
  boiler4GasRateNm3h: number;
  boiler4VbTotal: number | null;
  data: any | null;
}

// Gas formula constants & helpers (GAS_PB_BAR, GAS_TB_C, GAS_K_COEFF, GAS_M3_TO_SCF, DEFAULT_GAS_GHV,
// computeGasKFactor, computeGasCorrectionFactor, computeGasMmbtuPerVb, computeGasMmbtu) are imported
// and re-exported from ../utils/gasFormula to avoid circular dependencies.

const boiler5GasSamples: { ts: number; val: number }[] = [];
const boiler4GasSamples: { ts: number; val: number }[] = [];
let boiler5SamplesSeeded = false;
let latestBoiler5LivePayload: Boiler5LivePayload = {
  online: false,
  ts: Date.now(),
  gasKFactor: 1,
  gasCorrectionFactor: 1,
  pressureGas: null,
  tempGas: null,
  gasFlowRateNm3h: 0,
  boiler5VbTotal: null,
  boiler4GasRateNm3h: 0,
  boiler4VbTotal: null,
  data: null
};

export const getLatestBoiler5Live = (): Boiler5LivePayload => latestBoiler5LivePayload;

const seedBoiler5GasSamplesFromDb = async () => {
  if (boiler5SamplesSeeded) return;
  boiler5SamplesSeeded = true;
  try {
    const pool = getPostgresPool();
    const res = await pool.query(`
      SELECT t_stamp, flowmeter_gas, flowmeter_gas_4
      FROM boiler5_telemetry_minute
      WHERE t_stamp >= (NOW() AT TIME ZONE 'Asia/Jakarta') - INTERVAL '10 minutes'
      ORDER BY t_stamp ASC
      LIMIT 15
    `);
    for (const r of res.rows) {
      const ts = new Date(r.t_stamp).getTime();
      if (isNaN(ts)) continue;
      if (r.flowmeter_gas !== null && r.flowmeter_gas !== undefined) {
        const v5 = Number(r.flowmeter_gas);
        if (!isNaN(v5)) boiler5GasSamples.push({ ts, val: v5 });
      }
      if (r.flowmeter_gas_4 !== null && r.flowmeter_gas_4 !== undefined) {
        const v4 = Number(r.flowmeter_gas_4);
        if (!isNaN(v4)) boiler4GasSamples.push({ ts, val: v4 });
      }
    }
  } catch {
    // Table may not have historical rows yet
  }
};

const computeWindowRate = (
  samples: { ts: number; val: number }[],
  currentVal: number | null,
  isActive: boolean,
  factor: number,
  nowMs: number
): number => {
  if (currentVal !== null) {
    const last = samples[samples.length - 1];
    if (!last || last.val !== currentVal || nowMs - last.ts >= 10000) {
      samples.push({ ts: nowMs, val: currentVal });
    }
  }

  while (samples.length > 0 && nowMs - samples[0].ts > 5 * 60 * 1000) {
    samples.shift();
  }

  if (!isActive || currentVal === null) return 0;

  let ref = samples.find((s) => nowMs - s.ts >= 5000 && s.val < currentVal);
  if (!ref) {
    ref = samples.find((s) => nowMs - s.ts >= 5000);
  }
  if (!ref) return 0;

  const diff = currentVal - ref.val;
  const dtHours = (nowMs - ref.ts) / 3600000;
  if (diff <= 0 || dtHours <= 0) return 0;

  return Number(((diff / dtHours) * factor).toFixed(1));
};

const updateAndBroadcastBoiler5Live = (data: any | null, nowMs: number) => {
  if (!boiler5SamplesSeeded) {
    void seedBoiler5GasSamplesFromDb();
  }

  const pGas =
    data && typeof data.PressureGas_5 === "number" && !isNaN(data.PressureGas_5)
      ? data.PressureGas_5
      : null;
  const tGas =
    data && typeof data.TempGas_5 === "number" && !isNaN(data.TempGas_5)
      ? data.TempGas_5
      : null;
  const kFactor = computeGasKFactor(pGas);
  const factor = computeGasCorrectionFactor(pGas, tGas);

  const rawFlow5 =
    data && typeof (data.flowmeterGas_5 ?? data.flowmeterGas) === "number"
      ? Number(data.flowmeterGas_5 ?? data.flowmeterGas)
      : null;
  const rawFlow4 =
    data && typeof data.FlowmeterGas_4 === "number"
      ? Number(data.FlowmeterGas_4)
      : null;

  const b5Trouble = Boolean(data?.burnerTrouble_5 ?? data?.burnerTrouble);
  const b5Active =
    !b5Trouble &&
    (Boolean(data?.burnerOn_5 ?? data?.burnerOn) ||
      String(data?.statusBurner_5 ?? data?.statusBurner ?? "")
        .toLowerCase()
        .includes("production"));
  const b4Active = Boolean(data?.Ignition_Gas_B4) || Boolean(data?.Burner_Motor_B4);

  const gasFlowRateNm3h = data
    ? computeWindowRate(boiler5GasSamples, rawFlow5, b5Active, factor, nowMs)
    : 0;
  const boiler4GasRateNm3h = data
    ? computeWindowRate(boiler4GasSamples, rawFlow4, b4Active, factor, nowMs)
    : 0;

  const boiler5VbTotal =
    rawFlow5 !== null ? Number((rawFlow5 * factor).toFixed(2)) : null;
  const boiler4VbTotal =
    rawFlow4 !== null ? Number((rawFlow4 * factor).toFixed(2)) : null;

  latestBoiler5LivePayload = {
    online: data !== null,
    ts: nowMs,
    gasKFactor: kFactor,
    gasCorrectionFactor: factor,
    pressureGas: pGas,
    tempGas: tGas,
    gasFlowRateNm3h,
    boiler5VbTotal,
    boiler4GasRateNm3h,
    boiler4VbTotal,
    data
  };
  const io = getSocketServer();
  if (io) {
    io.emit("boiler5:live", latestBoiler5LivePayload);
  }
};

export const insertBoiler5MinuteTelemetry = async (data: any, minuteTs: Date) => {
  if (!data || typeof data !== "object") return;
  const pool = getPostgresPool();
  const toNum = (v: any): number | null =>
    v !== undefined && v !== null && v !== "" && !isNaN(Number(v)) ? Number(v) : null;
  const toBool = (v: any): boolean | null =>
    v === undefined || v === null ? null : Boolean(v);
  const toStr = (v: any): string | null =>
    v !== undefined && v !== null ? String(v).slice(0, 50) : null;

  const flow5 = toNum(data.flowmeterGas_5 ?? data.flowmeterGas);
  const flow4 = toNum(data.FlowmeterGas_4);
  const pGas = toNum(data.PressureGas_5);
  const tGas = toNum(data.TempGas_5);
  const factor = computeGasCorrectionFactor(pGas, tGas);
  const vbGas5 = flow5 !== null ? Number((flow5 * factor).toFixed(3)) : null;
  const vbGas4 = flow4 !== null ? Number((flow4 * factor).toFixed(3)) : null;

  await pool.query(
    `
      INSERT INTO boiler5_telemetry_minute (
        t_stamp,
        flowmeter_gas, flowmeter_gas_view, gas_total,
        boiler_pressure, header_pressure, boiler_level,
        press_steam_b5, temp_steam_b5, flow_steam_b5, total_steam_b5,
        status_burner, burner_on, burner_trouble, burner_running_hour, boiler_running_hour,
        deaerator_level, deaerator_temp, conductivity, oxygen, pump1, pump2,
        motor_temp, vib_x_accel, vib_z_accel, vib_x_rms, vib_z_rms,
        temp_wt, press_wt, flow_wt, total_wt,
        temp_st4, press_st4, press_steam_st4, flow_st4, total_st4,
        temp_st5, press_st5, press_steam_st5, flow_st5, total_st5,
        temp_hot_loop, press_hot_loop, flow_hot_loop, total_hot_loop,
        pressure_gas_5, temp_gas_5, gas_correction_factor, vb_gas_5,
        flowmeter_gas_4, vb_gas_4, burner_motor_b4, ignition_gas_b4, feed_pump2_4
      ) VALUES (
        $1,
        $2, $3, $4,
        $5, $6, $7,
        $8, $9, $10, $11,
        $12, $13, $14, $15, $16,
        $17, $18, $19, $20, $21, $22,
        $23, $24, $25, $26, $27,
        $28, $29, $30, $31,
        $32, $33, $34, $35, $36,
        $37, $38, $39, $40, $41,
        $42, $43, $44, $45,
        $46, $47, $48, $49,
        $50, $51, $52, $53, $54
      )
      ON CONFLICT (t_stamp) DO UPDATE SET
        flowmeter_gas = EXCLUDED.flowmeter_gas,
        flowmeter_gas_view = EXCLUDED.flowmeter_gas_view,
        gas_total = EXCLUDED.gas_total,
        boiler_pressure = EXCLUDED.boiler_pressure,
        header_pressure = EXCLUDED.header_pressure,
        boiler_level = EXCLUDED.boiler_level,
        press_steam_b5 = EXCLUDED.press_steam_b5,
        temp_steam_b5 = EXCLUDED.temp_steam_b5,
        flow_steam_b5 = EXCLUDED.flow_steam_b5,
        total_steam_b5 = EXCLUDED.total_steam_b5,
        status_burner = EXCLUDED.status_burner,
        burner_on = EXCLUDED.burner_on,
        burner_trouble = EXCLUDED.burner_trouble,
        burner_running_hour = EXCLUDED.burner_running_hour,
        boiler_running_hour = EXCLUDED.boiler_running_hour,
        deaerator_level = EXCLUDED.deaerator_level,
        deaerator_temp = EXCLUDED.deaerator_temp,
        conductivity = EXCLUDED.conductivity,
        oxygen = EXCLUDED.oxygen,
        pump1 = EXCLUDED.pump1,
        pump2 = EXCLUDED.pump2,
        motor_temp = EXCLUDED.motor_temp,
        vib_x_accel = EXCLUDED.vib_x_accel,
        vib_z_accel = EXCLUDED.vib_z_accel,
        vib_x_rms = EXCLUDED.vib_x_rms,
        vib_z_rms = EXCLUDED.vib_z_rms,
        temp_wt = EXCLUDED.temp_wt,
        press_wt = EXCLUDED.press_wt,
        flow_wt = EXCLUDED.flow_wt,
        total_wt = EXCLUDED.total_wt,
        temp_st4 = EXCLUDED.temp_st4,
        press_st4 = EXCLUDED.press_st4,
        press_steam_st4 = EXCLUDED.press_steam_st4,
        flow_st4 = EXCLUDED.flow_st4,
        total_st4 = EXCLUDED.total_st4,
        temp_st5 = EXCLUDED.temp_st5,
        press_st5 = EXCLUDED.press_st5,
        press_steam_st5 = EXCLUDED.press_steam_st5,
        flow_st5 = EXCLUDED.flow_st5,
        total_st5 = EXCLUDED.total_st5,
        temp_hot_loop = EXCLUDED.temp_hot_loop,
        press_hot_loop = EXCLUDED.press_hot_loop,
        flow_hot_loop = EXCLUDED.flow_hot_loop,
        total_hot_loop = EXCLUDED.total_hot_loop,
        pressure_gas_5 = EXCLUDED.pressure_gas_5,
        temp_gas_5 = EXCLUDED.temp_gas_5,
        gas_correction_factor = EXCLUDED.gas_correction_factor,
        vb_gas_5 = EXCLUDED.vb_gas_5,
        flowmeter_gas_4 = EXCLUDED.flowmeter_gas_4,
        vb_gas_4 = EXCLUDED.vb_gas_4,
        burner_motor_b4 = EXCLUDED.burner_motor_b4,
        ignition_gas_b4 = EXCLUDED.ignition_gas_b4,
        feed_pump2_4 = EXCLUDED.feed_pump2_4
    `,
    [
      minuteTs,
      flow5, toNum(data.flowmeterGasView ?? data.flowmeterGas_5), toNum(data.gasTotal ?? data.flowmeterGas_5),
      toNum(data.boilerPressure_5 ?? data.boilerPressure), toNum(data.headerPressure_5 ?? data.headerPressure), toNum(data.boilerLevel_5 ?? data.boilerLevel),
      toNum(data.pressSteamB5_5 ?? data.pressSteamB5), toNum(data.tempSteamB5_5 ?? data.tempSteamB5), toNum(data.flowSteamB5_5 ?? data.flowSteamB5), toNum(data.totalSteamB5_5 ?? data.totalSteamB5),
      toStr(data.statusBurner_5 ?? data.statusBurner), toBool(data.burnerOn_5 ?? data.burnerOn), toBool(data.burnerTrouble_5 ?? data.burnerTrouble), toNum(data.burnerRunningHour_5 ?? data.burnerRunningHour), toNum(data.boilerRunningHour_5 ?? data.boilerRunningHour),
      toNum(data.deaeratorLevel_5 ?? data.deaeratorLevel), toNum(data.deaeratorTemp_5 ?? data.deaeratorTemp), toNum(data.conductivity5 ?? data.conductivity), toNum(data.oxygen_5 ?? data.oxygen), toBool(data.pump1_5 ?? data.pump1), toBool(data.pump2_5 ?? data.pump2),
      toNum(data.motorTemp_5 ?? data.motorTemp), toNum(data.vibXAccel_5 ?? data.vibXAccel), toNum(data.vibZAccel_5 ?? data.vibZAccel), toNum(data.vibXRMS_5 ?? data.vibXRMS), toNum(data.vibZRMS_5 ?? data.vibZRMS),
      toNum(data.tempWT_5 ?? data.tempWT), toNum(data.pressWT_5 ?? data.pressWT), toNum(data.flowWT_5 ?? data.flowWT), toNum(data.totalWT_5 ?? data.totalWT),
      toNum(data.tempST4_5 ?? data.tempST4), toNum(data.pressST4_5 ?? data.pressST4), toNum(data.pressSteamST4_5 ?? data.pressSteamST4), toNum(data.flowST4_5 ?? data.flowST4), toNum(data.totalST4_5 ?? data.totalST4),
      toNum(data.tempST5_5 ?? data.tempST5), toNum(data.pressST5_5 ?? data.pressST5), toNum(data.pressSteamST5_5 ?? data.pressSteamST5), toNum(data.flowST5_5 ?? data.flowST5), toNum(data.totalST5_5 ?? data.totalST5),
      toNum(data.tempHotLoop_5 ?? data.tempHotLoop), toNum(data.pressHotLoop_5 ?? data.pressHotLoop), toNum(data.flowHotLoop_5 ?? data.flowHotLoop), toNum(data.totalHotLoop_5 ?? data.totalHotLoop),
      pGas, tGas, factor, vbGas5,
      flow4, vbGas4, toBool(data.Burner_Motor_B4), toBool(data.Ignition_Gas_B4), toBool(data.Feed_Pump2_4)
    ]
  );
};

export const runBoiler5RollupAndCleanup = async () => {
  const pool = getPostgresPool();
  try {
    const findRes = await pool.query(`
      SELECT
        to_char(date_trunc('hour', t_stamp), 'YYYY-MM-DD HH24:00:00') as hour_bucket_str
      FROM boiler5_telemetry_minute
      WHERE t_stamp < date_trunc('hour', NOW() AT TIME ZONE 'Asia/Jakarta')
      GROUP BY hour_bucket_str
      ORDER BY hour_bucket_str ASC;
    `);

    for (const b of findRes.rows) {
      const hourStartStr = b.hour_bucket_str;
      if (!hourStartStr) continue;

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const aggRes = await client.query(
          `
            SELECT
              MAX(flowmeter_gas) AS flowmeter_gas,
              MAX(flowmeter_gas_view) AS flowmeter_gas_view,
              MAX(gas_total) AS gas_total,
              AVG(boiler_pressure) AS boiler_pressure,
              AVG(header_pressure) AS header_pressure,
              AVG(boiler_level) AS boiler_level,
              AVG(press_steam_b5) AS press_steam_b5,
              AVG(temp_steam_b5) AS temp_steam_b5,
              AVG(flow_steam_b5) AS flow_steam_b5,
              MAX(total_steam_b5) AS total_steam_b5,
              (ARRAY_AGG(status_burner ORDER BY t_stamp DESC) FILTER (WHERE status_burner IS NOT NULL))[1] AS status_burner,
              BOOL_OR(burner_on) AS burner_on,
              BOOL_OR(burner_trouble) AS burner_trouble,
              MAX(burner_running_hour) AS burner_running_hour,
              MAX(boiler_running_hour) AS boiler_running_hour,
              AVG(deaerator_level) AS deaerator_level,
              AVG(deaerator_temp) AS deaerator_temp,
              AVG(conductivity) AS conductivity,
              AVG(oxygen) AS oxygen,
              BOOL_OR(pump1) AS pump1,
              BOOL_OR(pump2) AS pump2,
              AVG(motor_temp) AS motor_temp,
              AVG(vib_x_accel) AS vib_x_accel,
              AVG(vib_z_accel) AS vib_z_accel,
              AVG(vib_x_rms) AS vib_x_rms,
              AVG(vib_z_rms) AS vib_z_rms,
              AVG(temp_wt) AS temp_wt,
              AVG(press_wt) AS press_wt,
              AVG(flow_wt) AS flow_wt,
              MAX(total_wt) AS total_wt,
              AVG(temp_st4) AS temp_st4,
              AVG(press_st4) AS press_st4,
              AVG(press_steam_st4) AS press_steam_st4,
              AVG(flow_st4) AS flow_st4,
              MAX(total_st4) AS total_st4,
              AVG(temp_st5) AS temp_st5,
              AVG(press_st5) AS press_st5,
              AVG(press_steam_st5) AS press_steam_st5,
              AVG(flow_st5) AS flow_st5,
              MAX(total_st5) AS total_st5,
              AVG(temp_hot_loop) AS temp_hot_loop,
              AVG(press_hot_loop) AS press_hot_loop,
              AVG(flow_hot_loop) AS flow_hot_loop,
              MAX(total_hot_loop) AS total_hot_loop,
              AVG(pressure_gas_5) AS pressure_gas_5,
              AVG(temp_gas_5) AS temp_gas_5,
              AVG(gas_correction_factor) AS gas_correction_factor,
              MAX(vb_gas_5) AS vb_gas_5,
              MAX(flowmeter_gas_4) AS flowmeter_gas_4,
              MAX(vb_gas_4) AS vb_gas_4,
              BOOL_OR(burner_motor_b4) AS burner_motor_b4,
              BOOL_OR(ignition_gas_b4) AS ignition_gas_b4,
              BOOL_OR(feed_pump2_4) AS feed_pump2_4
            FROM boiler5_telemetry_minute
            WHERE t_stamp >= $1 AND t_stamp < $1::timestamp + INTERVAL '1 hour'
          `,
          [hourStartStr]
        );

        const row = aggRes.rows[0];
        if (row) {
          const num = (v: any, dec = 3) =>
            v !== null && v !== undefined && !isNaN(Number(v)) ? Number(Number(v).toFixed(dec)) : null;

          await client.query(
            `
              INSERT INTO boiler5_telemetry (
                t_stamp,
                flowmeter_gas, flowmeter_gas_view, gas_total,
                boiler_pressure, header_pressure, boiler_level,
                press_steam_b5, temp_steam_b5, flow_steam_b5, total_steam_b5,
                status_burner, burner_on, burner_trouble, burner_running_hour, boiler_running_hour,
                deaerator_level, deaerator_temp, conductivity, oxygen, pump1, pump2,
                motor_temp, vib_x_accel, vib_z_accel, vib_x_rms, vib_z_rms,
                temp_wt, press_wt, flow_wt, total_wt,
                temp_st4, press_st4, press_steam_st4, flow_st4, total_st4,
                temp_st5, press_st5, press_steam_st5, flow_st5, total_st5,
                temp_hot_loop, press_hot_loop, flow_hot_loop, total_hot_loop,
                pressure_gas_5, temp_gas_5, gas_correction_factor, vb_gas_5,
                flowmeter_gas_4, vb_gas_4, burner_motor_b4, ignition_gas_b4, feed_pump2_4
              ) VALUES (
                $1,
                $2, $3, $4,
                $5, $6, $7,
                $8, $9, $10, $11,
                $12, $13, $14, $15, $16,
                $17, $18, $19, $20, $21, $22,
                $23, $24, $25, $26, $27,
                $28, $29, $30, $31,
                $32, $33, $34, $35, $36,
                $37, $38, $39, $40, $41,
                $42, $43, $44, $45,
                $46, $47, $48, $49,
                $50, $51, $52, $53, $54
              )
              ON CONFLICT (t_stamp) DO UPDATE SET
                flowmeter_gas = EXCLUDED.flowmeter_gas,
                flowmeter_gas_view = EXCLUDED.flowmeter_gas_view,
                gas_total = EXCLUDED.gas_total,
                boiler_pressure = EXCLUDED.boiler_pressure,
                header_pressure = EXCLUDED.header_pressure,
                boiler_level = EXCLUDED.boiler_level,
                press_steam_b5 = EXCLUDED.press_steam_b5,
                temp_steam_b5 = EXCLUDED.temp_steam_b5,
                flow_steam_b5 = EXCLUDED.flow_steam_b5,
                total_steam_b5 = EXCLUDED.total_steam_b5,
                status_burner = EXCLUDED.status_burner,
                burner_on = EXCLUDED.burner_on,
                burner_trouble = EXCLUDED.burner_trouble,
                burner_running_hour = EXCLUDED.burner_running_hour,
                boiler_running_hour = EXCLUDED.boiler_running_hour,
                deaerator_level = EXCLUDED.deaerator_level,
                deaerator_temp = EXCLUDED.deaerator_temp,
                conductivity = EXCLUDED.conductivity,
                oxygen = EXCLUDED.oxygen,
                pump1 = EXCLUDED.pump1,
                pump2 = EXCLUDED.pump2,
                motor_temp = EXCLUDED.motor_temp,
                vib_x_accel = EXCLUDED.vib_x_accel,
                vib_z_accel = EXCLUDED.vib_z_accel,
                vib_x_rms = EXCLUDED.vib_x_rms,
                vib_z_rms = EXCLUDED.vib_z_rms,
                temp_wt = EXCLUDED.temp_wt,
                press_wt = EXCLUDED.press_wt,
                flow_wt = EXCLUDED.flow_wt,
                total_wt = EXCLUDED.total_wt,
                temp_st4 = EXCLUDED.temp_st4,
                press_st4 = EXCLUDED.press_st4,
                press_steam_st4 = EXCLUDED.press_steam_st4,
                flow_st4 = EXCLUDED.flow_st4,
                total_st4 = EXCLUDED.total_st4,
                temp_st5 = EXCLUDED.temp_st5,
                press_st5 = EXCLUDED.press_st5,
                press_steam_st5 = EXCLUDED.press_steam_st5,
                flow_st5 = EXCLUDED.flow_st5,
                total_st5 = EXCLUDED.total_st5,
                temp_hot_loop = EXCLUDED.temp_hot_loop,
                press_hot_loop = EXCLUDED.press_hot_loop,
                flow_hot_loop = EXCLUDED.flow_hot_loop,
                total_hot_loop = EXCLUDED.total_hot_loop,
                pressure_gas_5 = EXCLUDED.pressure_gas_5,
                temp_gas_5 = EXCLUDED.temp_gas_5,
                gas_correction_factor = EXCLUDED.gas_correction_factor,
                vb_gas_5 = EXCLUDED.vb_gas_5,
                flowmeter_gas_4 = EXCLUDED.flowmeter_gas_4,
                vb_gas_4 = EXCLUDED.vb_gas_4,
                burner_motor_b4 = EXCLUDED.burner_motor_b4,
                ignition_gas_b4 = EXCLUDED.ignition_gas_b4,
                feed_pump2_4 = EXCLUDED.feed_pump2_4
            `,
            [
              hourStartStr,
              num(row.flowmeter_gas), num(row.flowmeter_gas_view), num(row.gas_total),
              num(row.boiler_pressure), num(row.header_pressure), num(row.boiler_level),
              num(row.press_steam_b5), num(row.temp_steam_b5), num(row.flow_steam_b5), num(row.total_steam_b5),
              row.status_burner ?? null, row.burner_on ?? false, row.burner_trouble ?? false, num(row.burner_running_hour, 2), num(row.boiler_running_hour, 2),
              num(row.deaerator_level), num(row.deaerator_temp), num(row.conductivity), num(row.oxygen), row.pump1 ?? false, row.pump2 ?? false,
              num(row.motor_temp), num(row.vib_x_accel), num(row.vib_z_accel), num(row.vib_x_rms), num(row.vib_z_rms),
              num(row.temp_wt), num(row.press_wt), num(row.flow_wt), num(row.total_wt),
              num(row.temp_st4), num(row.press_st4), num(row.press_steam_st4), num(row.flow_st4), num(row.total_st4),
              num(row.temp_st5), num(row.press_st5), num(row.press_steam_st5), num(row.flow_st5), num(row.total_st5),
              num(row.temp_hot_loop), num(row.press_hot_loop), num(row.flow_hot_loop), num(row.total_hot_loop),
              num(row.pressure_gas_5, 4), num(row.temp_gas_5, 4), num(row.gas_correction_factor, 6), num(row.vb_gas_5),
              num(row.flowmeter_gas_4), num(row.vb_gas_4), row.burner_motor_b4 ?? false, row.ignition_gas_b4 ?? false, row.feed_pump2_4 ?? false
            ]
          );
        }

        await client.query("COMMIT");
      } catch (err: any) {
        await client.query("ROLLBACK");
        logger.error({ err: err.message, hour: hourStartStr }, "Failed to roll up Boiler-5 hour");
      } finally {
        client.release();
      }
    }

    // Retain 7 days of minute-level Boiler-5 data for high-resolution trends
    await pool.query(`DELETE FROM boiler5_telemetry_minute WHERE t_stamp < (NOW() AT TIME ZONE 'Asia/Jakarta') - INTERVAL '7 days';`);
  } catch (err: any) {
    logger.error({ err: err.message }, "Error during Boiler-5 rollup check");
  }
};


export const startPostgresPolling = () => {
  if (pollingInterval) return;

  const poll = async () => {
    try {
      const pool = getPostgresPool();
      const res = await pool.query(`
        SELECT 
          (SELECT MAX(t_stamp) FROM electric_pln_telemetry_minute) as max_pln_ts,
          (SELECT MAX(t_stamp) FROM electric_plts_telemetry_minute) as max_plts_ts,
          (SELECT MAX(t_stamp) FROM electric_wf1_telemetry_minute) as max_wf1_ts,
          (SELECT MAX(t_stamp) FROM electric_wf2_telemetry_minute) as max_wf2_ts;
      `);
      const row = res.rows[0];
      const plnTs = row?.max_pln_ts ? new Date(row.max_pln_ts).getTime() : 0;
      const pltsTs = row?.max_plts_ts ? new Date(row.max_plts_ts).getTime() : 0;
      const wf1Ts = row?.max_wf1_ts ? new Date(row.max_wf1_ts).getTime() : 0;
      const wf2Ts = row?.max_wf2_ts ? new Date(row.max_wf2_ts).getTime() : 0;
      const currentSignature = `${plnTs}_${pltsTs}_${wf1Ts}_${wf2Ts}`;

      if (lastElectricitySignature === null) {
        lastElectricitySignature = currentSignature;
      } else if (currentSignature !== lastElectricitySignature) {
        lastElectricitySignature = currentSignature;
        clearElectricityAnalyticsCache();
        clearSolarAnalyticsCache();
        const io = getSocketServer();
        if (io) {
          io.emit("electricity:update");
          io.emit("solar:update");
          io.emit("historian:minute_update", { unitId: "electricity" });
          logger.info("Detected new telemetry in Postgres, broadcasting electricity:update & solar:update");
        }
      }
    } catch (err) {
      logger.error({ err }, "Postgres polling failed");
    }
  };

  // Initial poll
  poll();
  // Fallback poll every 15 seconds for external database changes (primary updates are 100% event-driven via isNewMinute)
  pollingInterval = setInterval(poll, 15000);
};

export const startPowerFactorPolling = () => {
  if (pfPollingInterval) return;

  const poll = async () => {
    // If incoming electricity polling is already active, it updates power factor directly in lockstep every 1 second
    if (incomingElectricityPollingInterval) return;

    try {
      const val = await fetchPowerFactor();
      const io = getSocketServer();
      
      if (val !== null) {
        setLatestPowerFactor(val, "connected");
        if (io) {
          io.emit("power_factor:status", { value: val, status: "connected" });
        }
        logger.info({ value: val }, "Power factor API online");
      } else {
        setLatestPowerFactor(null, "offline");
        if (io) {
          io.emit("power_factor:status", { value: null, status: "offline" });
        }
        logger.warn("Power factor API offline");
      }
    } catch (err: any) {
      setLatestPowerFactor(null, "offline");
      const io = getSocketServer();
      if (io) {
        io.emit("power_factor:status", { value: null, status: "offline" });
      }
      logger.error({ err }, "Power factor polling failed");
    }
  };

  // Initial poll
  poll();
  // Poll every 1 second for live power factor status
  pfPollingInterval = setInterval(poll, 1000);
};

let coolingPollingTimer: NodeJS.Timeout | null = null;
let coolingPollingStarted = false;
const COOLING_POLL_INTERVAL_MS = 1000;
const COOLING_MINUTE_CHECKPOINT_MS = 15_000;

const DEFAULT_TAG_KEY_TO_API_JSON_KEY: Record<string, string> = {
  "cooling-water/supply_temp": "Scaled_Temp_Tank_Colling3_Supp",
  "cooling-water/return_temp": "Scaled_Temp_Tank_Colling3_Return",
  "cooling-water/st3_return_temp": "Scaled_Temp_ST3_Return",
  "cooling-water/eq_temp_st03_supply": "Scaled_Temp_ST3_Supply",
  "cooling-water/eq_press_du03": "Scaled_Press_DUU3",
  "cooling-water/eq_press_bp03": "Scaled_Press_BP",
  "cooling-water/eq_press_prep03": "Scaled_Press_PrepU3",
  "cooling-water/eq_press_st03": "Scaled_Press_ST3",
  "cooling-water/eq_press_washing": "Scaled_Press_Washing",
  "cooling-water/eq_temp_du03": "Scaled_Temp_DU",
  "cooling-water/eq_temp_prep03": "Scaled_Tempt_Prep3_Return",
  "cooling-water/eq_temp_washing": "Scaled_Temp_Washing",
  "cooling-water/basin_lvl": "Scaled_Level_tank_cooling3",
  "cooling-water/fan_status_1": "Status_Fan_CT1",
  "cooling-water/fan_status_2": "Status_Fan_CT2",
  "cooling-water/fan_status_3": "Status_Fan_CT3",
  "cooling-water/motor_status_1": "Status_MTR_CT_P1",
  "cooling-water/motor_status_2": "Status_MTR_CT_P2",
  "cooling-water/motor_status_3": "Status_MTR_CT_P11",
  "cooling-water/eq_status_du03": "Status_MTR_DU45",
  "cooling-water/eq_status_bp03": "Status_MTR_BP",
  "cooling-water/eq_status_prep03": "Status_MTR_Prep3",
  "cooling-water/eq_status_st03": "Status_MTR_ST3_P3",
  "cooling-water/eq_status_washing": "Status_MTR_Washing",
  "cooling-water/st3_heating": "Status_Machine__Heating_ST3",
  "cooling-water/st3_cooling": "Status_Machine__Cooling_ST3",
  "cooling-water/st3_steril": "Status_Machine__Steril_ST3",
  "cooling-water/jumo_pieces": "Jumo_Pieces",
  "cooling-water/pressure_1": "Scaled_Press_CT_P1",
  "cooling-water/pressure_2": "Scaled_Press_CT_P2",
  "cooling-water/pressure_3": "Scaled_Press_CT3_P11",
  // Ambient sensors (cooling3 Ignition WebDev API)
  "cooling-water/ambient_temp": "7_Ambi_Temp0",
  "cooling-water/ambient_humidity": "7_Ambi_Humy0",
  "cooling-water/ambient_illuminance": "7_Ambi_Iluminance0",
  // Vibration & bearing temp sensors — CT-3 Motor (MTR-3 / P11)
  "cooling-water/ct3_vibra_motor": "1_P11_X_Speed0_Scale",
  "cooling-water/p11_vib_x_speed": "1_P11_X_Speed0_Scale",
  "cooling-water/p11_vib_y_speed": "1_P11_Y_Speed0_Scale",
  "cooling-water/p11_vib_z_speed": "1_P11_Z_Speed0_Scale",
  "cooling-water/p11_vib_x_accel": "1_P11_X_Acceleration0_Scale",
  "cooling-water/p11_vib_y_accel": "1_P11_Y_Acceleration0_Scale",
  "cooling-water/p11_vib_z_accel": "1_P11_Z_Acceleration0_Scale",
  "cooling-water/p11_vib_x_disp": "1_P11_X_Displacement0_Scale",
  "cooling-water/p11_vib_y_disp": "1_P11_Y_Displacement0_Scale",
  "cooling-water/p11_vib_z_disp": "1_P11_Z_Displacement0_Scale",
  "cooling-water/p11_temp": "1_P11_Temperature0_Scale",
  // Vibration & bearing temp sensors — ST-3 Motor (MTR-7 / P3)
  "cooling-water/eq_vib_st03": "1_P3_X_Speed0_Scale",
  "cooling-water/p3_vib_x_speed": "1_P3_X_Speed0_Scale",
  "cooling-water/p3_vib_y_speed": "1_P3_Y_Speed0_Scale",
  "cooling-water/p3_vib_z_speed": "1_P3_Z_Speed0_Scale",
  "cooling-water/p3_vib_x_accel": "1_P3_X_Acceleration0_Scale",
  "cooling-water/p3_vib_y_accel": "1_P3_Y_Acceleration0_Scale",
  "cooling-water/p3_vib_z_accel": "1_P3_Z_Acceleration0_Scale",
  "cooling-water/p3_vib_x_disp": "1_P3_X_Displacement0_Scale",
  "cooling-water/p3_vib_y_disp": "1_P3_Y_Displacement0_Scale",
  "cooling-water/p3_vib_z_disp": "1_P3_Z_Displacement0_Scale",
  "cooling-water/p3_temp": "1_P3_Temperature0_Scale"
};

let cachedCoolingConfigs: {
  tagToUrlMap: Record<string, string>;
  tagToJsonKeyMap: Record<string, string>;
  ts: number;
} | null = null;

interface CoolingMinuteAccumulator {
  minuteStr: string;
  sums: Record<string, number>;
  counts: Record<string, number>;
  lastFlushedMs: number;
}

const COOLING_MINUTE_FIELDS = [
  "return_temp",
  "supply_temp",
  "st3_return_temp",
  "flow",
  "tds",
  "ph",
  "humidity",
  "ambient_temp",
  "ambient_illuminance",
  "p11_vib_x_speed",
  "p11_vib_y_speed",
  "p11_vib_z_speed",
  "p11_vib_peak_speed",
  "p11_vib_x_accel",
  "p11_vib_y_accel",
  "p11_vib_z_accel",
  "p11_vib_x_disp",
  "p11_vib_y_disp",
  "p11_vib_z_disp",
  "p11_temp",
  "p3_vib_x_speed",
  "p3_vib_y_speed",
  "p3_vib_z_speed",
  "p3_vib_peak_speed",
  "p3_vib_x_accel",
  "p3_vib_y_accel",
  "p3_vib_z_accel",
  "p3_vib_x_disp",
  "p3_vib_y_disp",
  "p3_vib_z_disp",
  "p3_temp",
  "makeup_vol",
  "makeup_tds",
  "blowdown_vol",
  "press_ct_p1",
  "press_ct_p2",
  "press_ct3_p11",
  "scaled_level_tank_cooling3"
] as const;

let coolingMinuteAcc: CoolingMinuteAccumulator | null = null;
let coolingPollInFlight = false;

export interface CoolingVibrationTrend3sPoint {
  ts: number;
  timeLabel: string;
  x: number | null;
  y: number | null;
  z: number | null;
  peak: number | null;
  xAccel: number | null;
  yAccel: number | null;
  zAccel: number | null;
  xDisp: number | null;
  yDisp: number | null;
  zDisp: number | null;
  temp: number | null;
}

interface CoolingVibrationMetricsInput {
  xSpeed: number | null;
  ySpeed: number | null;
  zSpeed: number | null;
  peakSpeed: number | null;
  xAccel: number | null;
  yAccel: number | null;
  zAccel: number | null;
  xDisp: number | null;
  yDisp: number | null;
  zDisp: number | null;
  temp: number | null;
}

const COOLING_VIB_WINDOW_MS = 3600 * 1000; // Strict 1-hour FIFO sliding window
const COOLING_VIB_MAX_POINTS = 1200; // 3600s / 3s = 1,200 slots max
const coolingVibrationTrend3sCache: Record<string, CoolingVibrationTrend3sPoint[]> = {};
const lastCoolingVibSlot3s: Record<string, string> = {};
let coolingVibWriteInFlight = false;

const buildCoolingVibPoint = (
  slot3sMs: number,
  timeLabel: string,
  m: CoolingVibrationMetricsInput | null
): CoolingVibrationTrend3sPoint | null => {
  if (!m) return null;
  if (m.xSpeed === null && m.ySpeed === null && m.zSpeed === null && m.peakSpeed === null) {
    return null;
  }
  return {
    ts: slot3sMs,
    timeLabel,
    x: m.xSpeed,
    y: m.ySpeed,
    z: m.zSpeed,
    peak: m.peakSpeed,
    xAccel: m.xAccel,
    yAccel: m.yAccel,
    zAccel: m.zAccel,
    xDisp: m.xDisp,
    yDisp: m.yDisp,
    zDisp: m.zDisp,
    temp: m.temp
  };
};

const pushCoolingVibCachePoint = (
  deviceId: string,
  equipmentKey: string,
  point: CoolingVibrationTrend3sPoint,
  slot3sMs: number
) => {
  const key = `${deviceId}:${equipmentKey}`;
  const cutoffMs = slot3sMs - COOLING_VIB_WINDOW_MS;
  const existing = (coolingVibrationTrend3sCache[key] || []).filter(
    (p) => p.ts >= cutoffMs && p.ts !== slot3sMs
  );
  existing.push(point);
  if (existing.length > COOLING_VIB_MAX_POINTS) {
    existing.splice(0, existing.length - COOLING_VIB_MAX_POINTS);
  }
  coolingVibrationTrend3sCache[key] = existing;
};

const recordCoolingVibrationTrend3s = async (
  deviceId: string,
  ts: Date,
  p11: CoolingVibrationMetricsInput | null,
  p3: CoolingVibrationMetricsInput | null
) => {
  const slot3sMs = Math.floor(ts.getTime() / 3000) * 3000;
  const wib = getWibDateTime(new Date(slot3sMs));

  // Record strictly once per 3-second slot (zero duplicates, zero conflict with 1s poller)
  if (lastCoolingVibSlot3s[deviceId] === wib.tStampStr) return;
  lastCoolingVibSlot3s[deviceId] = wib.tStampStr;

  const p11Point = buildCoolingVibPoint(slot3sMs, wib.timeStr, p11);
  const p3Point = buildCoolingVibPoint(slot3sMs, wib.timeStr, p3);
  if (!p11Point && !p3Point) return;

  if (p11Point) pushCoolingVibCachePoint(deviceId, "p11", p11Point, slot3sMs);
  if (p3Point) pushCoolingVibCachePoint(deviceId, "p3", p3Point, slot3sMs);

  // Broadcast live 3s vibration tick immediately to connected clients
  const io = getSocketServer();
  if (io) {
    io.emit("cooling_tower:vibration_3s", {
      deviceId,
      ts: slot3sMs,
      timeLabel: wib.timeStr,
      p11: p11Point,
      p3: p3Point
    });
  }

  // Persist to PostgreSQL with single-flight guard + 1-hour FIFO purge
  if (coolingVibWriteInFlight) return;
  coolingVibWriteInFlight = true;
  try {
    const pool = getPostgresPool();
    const purgeWib = getWibDateTime(new Date(slot3sMs - COOLING_VIB_WINDOW_MS));
    const entries: Array<{ eqKey: string; pt: CoolingVibrationTrend3sPoint }> = [];
    if (p11Point) entries.push({ eqKey: "p11", pt: p11Point });
    if (p3Point) entries.push({ eqKey: "p3", pt: p3Point });

    for (const { eqKey, pt } of entries) {
      await pool.query(
        `INSERT INTO cooling_vibration_trend_3s (
          device_id, equipment_key, t_stamp,
          x_speed, y_speed, z_speed, peak_speed,
          x_accel, y_accel, z_accel,
          x_disp, y_disp, z_disp, temp
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
        ON CONFLICT (device_id, equipment_key, t_stamp) DO UPDATE SET
          x_speed = EXCLUDED.x_speed,
          y_speed = EXCLUDED.y_speed,
          z_speed = EXCLUDED.z_speed,
          peak_speed = EXCLUDED.peak_speed,
          x_accel = EXCLUDED.x_accel,
          y_accel = EXCLUDED.y_accel,
          z_accel = EXCLUDED.z_accel,
          x_disp = EXCLUDED.x_disp,
          y_disp = EXCLUDED.y_disp,
          z_disp = EXCLUDED.z_disp,
          temp = EXCLUDED.temp`,
        [
          deviceId,
          eqKey,
          wib.tStampStr,
          pt.x,
          pt.y,
          pt.z,
          pt.peak,
          pt.xAccel,
          pt.yAccel,
          pt.zAccel,
          pt.xDisp,
          pt.yDisp,
          pt.zDisp,
          pt.temp
        ]
      );
    }

    await pool.query(
      `DELETE FROM cooling_vibration_trend_3s WHERE device_id = $1 AND t_stamp < $2`,
      [deviceId, purgeWib.tStampStr]
    );
  } catch (err: any) {
    logger.warn({ err: err?.message }, "Failed to persist 3s cooling vibration trend to postgres");
  } finally {
    coolingVibWriteInFlight = false;
  }
};

export const getCoolingVibrationTrend3s = async (
  deviceId: string,
  equipmentKey: string
): Promise<CoolingVibrationTrend3sPoint[]> => {
  const pool = getPostgresPool();
  const nowMs = getSyncedNow().getTime();
  const oneHourAgoMs = nowMs - COOLING_VIB_WINDOW_MS;
  const oneHourAgoWib = getWibDateTime(new Date(oneHourAgoMs));
  const bucketMap = new Map<number, CoolingVibrationTrend3sPoint>();

  const toNum = (v: any): number | null => {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? Number(n.toFixed(2)) : null;
  };

  try {
    // Background FIFO cleanup to guarantee table strictly holds latest 1 hour
    pool.query(
      `DELETE FROM cooling_vibration_trend_3s WHERE device_id = $1 AND t_stamp < $2`,
      [deviceId, oneHourAgoWib.tStampStr]
    ).catch(() => {});

    const res = await pool.query(
      `SELECT
         ROUND(EXTRACT(EPOCH FROM (t_stamp AT TIME ZONE 'Asia/Jakarta')) * 1000) AS ts_ms,
         to_char(t_stamp, 'HH24:MI:SS') AS time_str,
         x_speed, y_speed, z_speed, peak_speed,
         x_accel, y_accel, z_accel,
         x_disp, y_disp, z_disp, temp
       FROM cooling_vibration_trend_3s
       WHERE device_id = $1
         AND equipment_key = $2
         AND t_stamp >= $3
       ORDER BY t_stamp ASC`,
      [deviceId, equipmentKey, oneHourAgoWib.tStampStr]
    );

    for (const row of res.rows) {
      const rawTs = Number(row.ts_ms);
      if (!Number.isFinite(rawTs)) continue;
      const bucketTs = Math.floor(rawTs / 3000) * 3000;
      bucketMap.set(bucketTs, {
        ts: bucketTs,
        timeLabel: String(row.time_str || getWibDateTime(new Date(bucketTs)).timeStr),
        x: toNum(row.x_speed),
        y: toNum(row.y_speed),
        z: toNum(row.z_speed),
        peak: toNum(row.peak_speed),
        xAccel: toNum(row.x_accel),
        yAccel: toNum(row.y_accel),
        zAccel: toNum(row.z_accel),
        xDisp: toNum(row.x_disp),
        yDisp: toNum(row.y_disp),
        zDisp: toNum(row.z_disp),
        temp: toNum(row.temp)
      });
    }
  } catch (err: any) {
    logger.warn({ err: err?.message }, `Failed to query cooling_vibration_trend_3s for ${deviceId}/${equipmentKey}`);
  }

  // Merge fresh in-memory 3s points (covers the latest tick if DB write is still in-flight)
  const memPoints = coolingVibrationTrend3sCache[`${deviceId}:${equipmentKey}`] || [];
  for (const pt of memPoints) {
    if (pt.ts >= oneHourAgoMs) {
      const bucketTs = Math.floor(pt.ts / 3000) * 3000;
      bucketMap.set(bucketTs, pt);
    }
  }

  const sorted = Array.from(bucketMap.values())
    .filter((p) => p.ts >= oneHourAgoMs)
    .sort((a, b) => a.ts - b.ts);

  return sorted.length > COOLING_VIB_MAX_POINTS
    ? sorted.slice(sorted.length - COOLING_VIB_MAX_POINTS)
    : sorted;
};

const persistCoolingMinuteAcc = async (
  acc: CoolingMinuteAccumulator,
  emitMinuteEvent: boolean
) => {
  const pool = getPostgresPool();
  const avgOf = (field: string): number | null => {
    const c = acc.counts[field] || 0;
    if (c <= 0) return null;
    return Number((acc.sums[field] / c).toFixed(3));
  };

  const hasAny = COOLING_MINUTE_FIELDS.some((f) => (acc.counts[f] || 0) > 0);
  if (!hasAny) return;

  const minuteTs = new Date(acc.minuteStr);
  const colValues = COOLING_MINUTE_FIELDS.map((f) => avgOf(f));

  try {
    await pool.query(
      `INSERT INTO cooling_tower_telemetry_minute (
        t_stamp, id_device, ${COOLING_MINUTE_FIELDS.join(", ")}
      ) VALUES (
        $1, $2, ${COOLING_MINUTE_FIELDS.map((_, idx) => `$${idx + 3}`).join(", ")}
      )
      ON CONFLICT (t_stamp, id_device) DO UPDATE SET
        ${COOLING_MINUTE_FIELDS.map((f) => `${f} = COALESCE(EXCLUDED.${f}, cooling_tower_telemetry_minute.${f})`).join(", ")}`,
      [minuteTs, "cooling-water-1", ...colValues]
    );

    if (emitMinuteEvent) {
      const io = getSocketServer();
      if (io) {
        io.emit("historian:minute_update", {
          unitId: "cooling-water-1",
          t_stamp: acc.minuteStr,
          deviceId: "cooling-water-1"
        });
      }
    }
  } catch (err: any) {
    logger.warn({ err: err?.message }, "Failed to upsert minute cooling tower telemetry to postgres");
  }
};

export const startCoolingTowerPolling = () => {
  if (coolingPollingStarted) return;
  coolingPollingStarted = true;

  const poll = async () => {
    if (coolingPollInFlight) return;
    coolingPollInFlight = true;
    try {
      const pool = getPostgresPool();
      const now = Date.now();
      
      let tagToUrlMap: Record<string, string> = {};
      let tagToJsonKeyMap: Record<string, string> = {};
      const defaultUrl = "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/cooling3";

      // Cache configs for 60s to avoid querying PostgreSQL every poll tick
      if (cachedCoolingConfigs && now - cachedCoolingConfigs.ts < 60000) {
        tagToUrlMap = { ...cachedCoolingConfigs.tagToUrlMap };
        tagToJsonKeyMap = { ...cachedCoolingConfigs.tagToJsonKeyMap };
      } else {
        try {
          const listRes = await pool.query(
            "SELECT value FROM global_configs WHERE key IN ($1, $2)", 
            ["api_sources_list_cooling-water-1", "api_sources_list_cooling-water_1"]
          );
          listRes.rows.forEach((r) => {
            const list = r.value;
            if (Array.isArray(list)) {
              list.forEach((row: any) => {
                if (row.tagKey) {
                  let ep = String(row.url || row.endpoint || "").trim();
                  let jk = String(row.jsonKey || "").trim();
                  tagToUrlMap[row.tagKey] = ep;
                  tagToJsonKeyMap[row.tagKey] = jk;
                }
              });
            }
          });

          // Fill default fallbacks for any keys not configured OR still empty ("") in global_configs
          Object.keys(DEFAULT_TAG_KEY_TO_API_JSON_KEY).forEach((tagKey) => {
            if (!tagToUrlMap[tagKey] || !tagToJsonKeyMap[tagKey]) {
              tagToUrlMap[tagKey] = tagToUrlMap[tagKey] || defaultUrl;
              tagToJsonKeyMap[tagKey] = tagToJsonKeyMap[tagKey] || DEFAULT_TAG_KEY_TO_API_JSON_KEY[tagKey];
            }
          });

          cachedCoolingConfigs = { tagToUrlMap, tagToJsonKeyMap, ts: now };
        } catch (e) {
          Object.keys(DEFAULT_TAG_KEY_TO_API_JSON_KEY).forEach((tagKey) => {
            tagToUrlMap[tagKey] = defaultUrl;
            tagToJsonKeyMap[tagKey] = DEFAULT_TAG_KEY_TO_API_JSON_KEY[tagKey];
          });
          logger.warn("Failed to load custom API sources list from global_configs; using defaults");
        }
      }

      // Poll unique URLs (single-flight per 1s tick, zero overlap)
      const uniqueUrls = Array.from(
        new Set(
          Object.values(tagToUrlMap).filter(url => typeof url === "string" && url.trim().length > 0)
        )
      );

      const urlDataMap: Record<string, any> = {};
      await Promise.all(
        uniqueUrls.map(async (url) => {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 1500);
          try {
            const req = buildWebdevRequest(url, { extraHeaders: { Accept: "application/json" } });
            const fetchRes = await fetch(req.url, {
              headers: req.headers,
              signal: controller.signal
            });
            clearTimeout(timeoutId);
            if (fetchRes.ok) {
              const json = await fetchRes.json();
              if (isWebdevUnauthorizedResponse(fetchRes.status, json)) {
                logger.warn(`Scheduler unauthorized for URL ${url}`);
              } else {
                urlDataMap[url] = json;
              }
            }
          } catch (err) {
            clearTimeout(timeoutId);
            logger.warn(`Scheduler failed to poll URL ${url}: ${err instanceof Error ? err.message : String(err)}`);
          }
        })
      );

      const ts = getSyncedNow();
      const wallMs = Date.now();
      const io = getSocketServer();

      const getVal = (tagId: string): any => {
        const url = tagToUrlMap[tagId];
        if (!url) return undefined;
        const data = urlDataMap[url];
        if (!data) return undefined;
        
        const jsonKey = tagToJsonKeyMap[tagId];
        if (!jsonKey) return undefined;
        
        let jk = jsonKey;
        if (jk === "Scaled_Temp_Tank_Cooling3_Supp") jk = "Scaled_Temp_Tank_Colling3_Supp";
        if (jk === "Scaled_Temp_Tank_Cooling3_Return") jk = "Scaled_Temp_Tank_Colling3_Return";
        if (jk === "Status_Fan_C11" && data[jk] === undefined && data["Status_Fan_CT1"] !== undefined) {
          jk = "Status_Fan_CT1";
        }
        
        return data[jk];
      };

      const toFiniteNum = (v: any): number | null => {
        if (v === undefined || v === null || v === "") return null;
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
      };

      const getNumVal = (tagId: string, decimals = 3): number | null => {
        const n = toFiniteNum(getVal(tagId));
        return n !== null ? Number(n.toFixed(decimals)) : null;
      };

      const getStatusVal = (tagId: string): number | null => {
        const v = getVal(tagId);
        if (v === undefined || v === null) return null;
        return v ? 1 : 0;
      };

      const maxFinite = (vals: (number | null)[]): number | null => {
        const valid = vals.filter((v): v is number => v !== null && Number.isFinite(v));
        if (valid.length === 0) return null;
        return Number(Math.max(...valid).toFixed(2));
      };

      const retVal = getNumVal("cooling-water/return_temp", 3);
      const suppVal = getNumVal("cooling-water/supply_temp", 3);
      const deltaVal = (retVal !== null && suppVal !== null)
        ? Number((retVal - suppVal).toFixed(2))
        : null;

      // Ambient sensor readings (7_Ambi_Temp0, 7_Ambi_Humy0, 7_Ambi_Iluminance0)
      const ambientTempVal = getNumVal("cooling-water/ambient_temp", 2);
      const ambientHumidityVal = getNumVal("cooling-water/ambient_humidity", 2);
      const ambientIlluminanceVal = getNumVal("cooling-water/ambient_illuminance", 1);

      // CT-3 Motor (MTR-3 / P11) 3-axis vibration & bearing temperature
      const p11XSpeed = getNumVal("cooling-water/p11_vib_x_speed", 2);
      const p11YSpeed = getNumVal("cooling-water/p11_vib_y_speed", 2);
      const p11ZSpeed = getNumVal("cooling-water/p11_vib_z_speed", 2);
      const p11PeakSpeed = maxFinite([p11XSpeed, p11YSpeed, p11ZSpeed]);
      const p11XAccel = getNumVal("cooling-water/p11_vib_x_accel", 2);
      const p11YAccel = getNumVal("cooling-water/p11_vib_y_accel", 2);
      const p11ZAccel = getNumVal("cooling-water/p11_vib_z_accel", 2);
      const p11XDisp = getNumVal("cooling-water/p11_vib_x_disp", 2);
      const p11YDisp = getNumVal("cooling-water/p11_vib_y_disp", 2);
      const p11ZDisp = getNumVal("cooling-water/p11_vib_z_disp", 2);
      const p11Temp = getNumVal("cooling-water/p11_temp", 2);

      // ST-3 Motor (MTR-7 / P3) 3-axis vibration & bearing temperature
      const p3XSpeed = getNumVal("cooling-water/p3_vib_x_speed", 2);
      const p3YSpeed = getNumVal("cooling-water/p3_vib_y_speed", 2);
      const p3ZSpeed = getNumVal("cooling-water/p3_vib_z_speed", 2);
      const p3PeakSpeed = maxFinite([p3XSpeed, p3YSpeed, p3ZSpeed]);
      const p3XAccel = getNumVal("cooling-water/p3_vib_x_accel", 2);
      const p3YAccel = getNumVal("cooling-water/p3_vib_y_accel", 2);
      const p3ZAccel = getNumVal("cooling-water/p3_vib_z_accel", 2);
      const p3XDisp = getNumVal("cooling-water/p3_vib_x_disp", 2);
      const p3YDisp = getNumVal("cooling-water/p3_vib_y_disp", 2);
      const p3ZDisp = getNumVal("cooling-water/p3_vib_z_disp", 2);
      const p3Temp = getNumVal("cooling-water/p3_temp", 2);

      // Map API fields to telemetry tag points
      const pointsMapping = [
        { tagId: "cooling-water/fan_status_1", value: getStatusVal("cooling-water/fan_status_1"), unit: "status" },
        { tagId: "cooling-water/fan_status_2", value: getStatusVal("cooling-water/fan_status_2"), unit: "status" },
        { tagId: "cooling-water/fan_status_3", value: getStatusVal("cooling-water/fan_status_3"), unit: "status" },
        { tagId: "cooling-water/motor_status_1", value: getStatusVal("cooling-water/motor_status_1"), unit: "status" },
        { tagId: "cooling-water/motor_status_2", value: getStatusVal("cooling-water/motor_status_2"), unit: "status" },
        { tagId: "cooling-water/motor_status_3", value: getStatusVal("cooling-water/motor_status_3"), unit: "status" },
        { tagId: "cooling-water/pressure_1", value: getVal("cooling-water/pressure_1") ?? null, unit: "bar" },
        { tagId: "cooling-water/pressure_2", value: getVal("cooling-water/pressure_2") ?? null, unit: "bar" },
        { tagId: "cooling-water/pressure_3", value: getVal("cooling-water/pressure_3") ?? null, unit: "bar" },
        { tagId: "cooling-water/basin_lvl", value: getVal("cooling-water/basin_lvl") ?? null, unit: "%" },
        { tagId: "cooling-water/eq_status_du03", value: getStatusVal("cooling-water/eq_status_du03"), unit: "status" },
        { tagId: "cooling-water/eq_press_du03", value: getVal("cooling-water/eq_press_du03") ?? null, unit: "bar" },
        { tagId: "cooling-water/eq_status_bp03", value: getStatusVal("cooling-water/eq_status_bp03"), unit: "status" },
        { tagId: "cooling-water/eq_press_bp03", value: getVal("cooling-water/eq_press_bp03") ?? null, unit: "bar" },
        { tagId: "cooling-water/eq_status_prep03", value: getStatusVal("cooling-water/eq_status_prep03"), unit: "status" },
        { tagId: "cooling-water/eq_press_prep03", value: getVal("cooling-water/eq_press_prep03") ?? null, unit: "bar" },
        { tagId: "cooling-water/eq_status_st03", value: getStatusVal("cooling-water/eq_status_st03"), unit: "status" },
        { tagId: "cooling-water/eq_press_st03", value: getVal("cooling-water/eq_press_st03") ?? null, unit: "bar" },
        { tagId: "cooling-water/eq_status_washing", value: getStatusVal("cooling-water/eq_status_washing"), unit: "status" },
        { tagId: "cooling-water/eq_press_washing", value: getVal("cooling-water/eq_press_washing") ?? null, unit: "bar" },
        { tagId: "cooling-water/supply_temp", value: suppVal, unit: "C" },
        { tagId: "cooling-water/return_temp", value: retVal, unit: "C" },
        { tagId: "cooling-water/st3_return_temp", value: getVal("cooling-water/st3_return_temp") ?? null, unit: "C" },
        { tagId: "cooling-water/eq_temp_du03", value: getVal("cooling-water/eq_temp_du03") ?? null, unit: "C" },
        { tagId: "cooling-water/eq_temp_prep03", value: getVal("cooling-water/eq_temp_prep03") ?? null, unit: "C" },
        { tagId: "cooling-water/eq_temp_washing", value: getVal("cooling-water/eq_temp_washing") ?? null, unit: "C" },
        { tagId: "cooling-water/eq_temp_st03_supply", value: getVal("cooling-water/eq_temp_st03_supply") ?? null, unit: "C" },
        { tagId: "cooling-water/st3_heating", value: getStatusVal("cooling-water/st3_heating"), unit: "status" },
        { tagId: "cooling-water/st3_cooling", value: getStatusVal("cooling-water/st3_cooling"), unit: "status" },
        { tagId: "cooling-water/st3_steril", value: getStatusVal("cooling-water/st3_steril"), unit: "status" },
        { tagId: "cooling-water/jumo_pieces", value: getVal("cooling-water/jumo_pieces") || "", unit: "" },
        { tagId: "cooling-water/delta_temp", value: deltaVal, unit: "C" },

        // Ambient Sensors (7_Ambi_*)
        { tagId: "cooling-water/ambient_temp", value: ambientTempVal, unit: "C" },
        { tagId: "cooling-water/ambient_humidity", value: ambientHumidityVal, unit: "%" },
        { tagId: "cooling-water/ambient_illuminance", value: ambientIlluminanceVal, unit: "lux" },

        // Vibration & Motor Temp Sensors — CT-3 Motor (MTR-3 / P11)
        { tagId: "cooling-water/ct3_vibra_motor", value: p11PeakSpeed, unit: "mm/s" },
        { tagId: "cooling-water/p11_vib_peak_speed", value: p11PeakSpeed, unit: "mm/s" },
        { tagId: "cooling-water/p11_vib_x_speed", value: p11XSpeed, unit: "mm/s" },
        { tagId: "cooling-water/p11_vib_y_speed", value: p11YSpeed, unit: "mm/s" },
        { tagId: "cooling-water/p11_vib_z_speed", value: p11ZSpeed, unit: "mm/s" },
        { tagId: "cooling-water/p11_vib_x_accel", value: p11XAccel, unit: "m/s2" },
        { tagId: "cooling-water/p11_vib_y_accel", value: p11YAccel, unit: "m/s2" },
        { tagId: "cooling-water/p11_vib_z_accel", value: p11ZAccel, unit: "m/s2" },
        { tagId: "cooling-water/p11_vib_x_disp", value: p11XDisp, unit: "um" },
        { tagId: "cooling-water/p11_vib_y_disp", value: p11YDisp, unit: "um" },
        { tagId: "cooling-water/p11_vib_z_disp", value: p11ZDisp, unit: "um" },
        { tagId: "cooling-water/p11_temp", value: p11Temp, unit: "C" },

        // Vibration & Motor Temp Sensors — ST-3 Motor (MTR-7 / P3)
        { tagId: "cooling-water/eq_vib_st03", value: p3PeakSpeed, unit: "mm/s" },
        { tagId: "cooling-water/p3_vib_peak_speed", value: p3PeakSpeed, unit: "mm/s" },
        { tagId: "cooling-water/p3_vib_x_speed", value: p3XSpeed, unit: "mm/s" },
        { tagId: "cooling-water/p3_vib_y_speed", value: p3YSpeed, unit: "mm/s" },
        { tagId: "cooling-water/p3_vib_z_speed", value: p3ZSpeed, unit: "mm/s" },
        { tagId: "cooling-water/p3_vib_x_accel", value: p3XAccel, unit: "m/s2" },
        { tagId: "cooling-water/p3_vib_y_accel", value: p3YAccel, unit: "m/s2" },
        { tagId: "cooling-water/p3_vib_z_accel", value: p3ZAccel, unit: "m/s2" },
        { tagId: "cooling-water/p3_vib_x_disp", value: p3XDisp, unit: "um" },
        { tagId: "cooling-water/p3_vib_y_disp", value: p3YDisp, unit: "um" },
        { tagId: "cooling-water/p3_vib_z_disp", value: p3ZDisp, unit: "um" },
        { tagId: "cooling-water/p3_temp", value: p3Temp, unit: "C" },

        // Makeup & Chemical
        { tagId: "cooling-water/makeup_wtr_tds", value: getVal("cooling-water/makeup_wtr_tds") ?? null, unit: "uS/cm" },
        { tagId: "cooling-water/makeup_wtr_ph", value: getVal("cooling-water/makeup_wtr_ph") ?? null, unit: "pH" },
        { tagId: "cooling-water/makeup_wtr_flow", value: getVal("cooling-water/makeup_wtr_flow") ?? null, unit: "m3/h" },
        { tagId: "cooling-water/makeup_wtr_vol", value: getVal("cooling-water/makeup_wtr_vol") ?? null, unit: "L" },
        { tagId: "cooling-water/cooling_tank_tds", value: getVal("cooling-water/cooling_tank_tds") ?? null, unit: "uS/cm" },
        { tagId: "cooling-water/cooling_tank_ph", value: getVal("cooling-water/cooling_tank_ph") ?? null, unit: "pH" },
        { tagId: "cooling-water/ct_efficiency", value: getVal("cooling-water/ct_efficiency") ?? null, unit: "%" },
        { tagId: "cooling-water/total_energy", value: getVal("cooling-water/total_energy") ?? null, unit: "kWh" },
        { tagId: "cooling-water/chemical_357_pump", value: getStatusVal("cooling-water/chemical_357_pump"), unit: "status" },
        { tagId: "cooling-water/chemical_357_lvl", value: getVal("cooling-water/chemical_357_lvl") ?? null, unit: "%" },
        { tagId: "cooling-water/chemical_357_vol", value: getVal("cooling-water/chemical_357_vol") ?? null, unit: "L" },
        { tagId: "cooling-water/chemical_327_pump", value: getStatusVal("cooling-water/chemical_327_pump"), unit: "status" },
        { tagId: "cooling-water/chemical_327_lvl", value: getVal("cooling-water/chemical_327_lvl") ?? null, unit: "%" },
        { tagId: "cooling-water/chemical_327_vol", value: getVal("cooling-water/chemical_327_vol") ?? null, unit: "L" },
        { tagId: "cooling-water/blowdown_status", value: getStatusVal("cooling-water/blowdown_status"), unit: "status" },
        { tagId: "cooling-water/blowdown_flow", value: getVal("cooling-water/blowdown_flow") ?? null, unit: "L/h" },
        { tagId: "cooling-water/blowdown_vol", value: getVal("cooling-water/blowdown_vol") ?? null, unit: "m3" }
      ];

      const points = pointsMapping.map((p) => ({
        ts: ts.toISOString(),
        value: p.value,
        quality: (p.value !== null && p.value !== undefined ? "good" : "bad") as "good" | "bad",
        meta: {
          tagId: p.tagId,
          deviceId: "cooling-water-1",
          unit: "cooling-water-1",
          area: "Utilities",
          source: "ignition-api"
        }
      }));

      // Accumulate 1-second valid samples per minute and persist exact minute averages into cooling_tower_telemetry_minute
      const currentMinuteStr = formatMinuteString(ts);
      const sampleRow: Record<string, number | null> = {
        return_temp: retVal,
        supply_temp: suppVal,
        st3_return_temp: getNumVal("cooling-water/st3_return_temp", 3),
        flow: getNumVal("cooling-water/makeup_wtr_flow", 3),
        tds: getNumVal("cooling-water/cooling_tank_tds", 3),
        ph: getNumVal("cooling-water/cooling_tank_ph", 3),
        humidity: ambientHumidityVal,
        ambient_temp: ambientTempVal,
        ambient_illuminance: ambientIlluminanceVal,
        p11_vib_x_speed: p11XSpeed,
        p11_vib_y_speed: p11YSpeed,
        p11_vib_z_speed: p11ZSpeed,
        p11_vib_peak_speed: p11PeakSpeed,
        p11_vib_x_accel: p11XAccel,
        p11_vib_y_accel: p11YAccel,
        p11_vib_z_accel: p11ZAccel,
        p11_vib_x_disp: p11XDisp,
        p11_vib_y_disp: p11YDisp,
        p11_vib_z_disp: p11ZDisp,
        p11_temp: p11Temp,
        p3_vib_x_speed: p3XSpeed,
        p3_vib_y_speed: p3YSpeed,
        p3_vib_z_speed: p3ZSpeed,
        p3_vib_peak_speed: p3PeakSpeed,
        p3_vib_x_accel: p3XAccel,
        p3_vib_y_accel: p3YAccel,
        p3_vib_z_accel: p3ZAccel,
        p3_vib_x_disp: p3XDisp,
        p3_vib_y_disp: p3YDisp,
        p3_vib_z_disp: p3ZDisp,
        p3_temp: p3Temp,
        makeup_vol: getNumVal("cooling-water/makeup_wtr_vol", 3),
        makeup_tds: getNumVal("cooling-water/makeup_wtr_tds", 3),
        blowdown_vol: getNumVal("cooling-water/blowdown_vol", 3),
        press_ct_p1: getNumVal("cooling-water/pressure_1", 3),
        press_ct_p2: getNumVal("cooling-water/pressure_2", 3),
        press_ct3_p11: getNumVal("cooling-water/pressure_3", 3),
        scaled_level_tank_cooling3: getNumVal("cooling-water/basin_lvl", 2)
      };

      let finishedCoolingMinute: CoolingMinuteAccumulator | null = null;
      if (!coolingMinuteAcc) {
        coolingMinuteAcc = { minuteStr: currentMinuteStr, sums: {}, counts: {}, lastFlushedMs: 0 };
      } else if (coolingMinuteAcc.minuteStr !== currentMinuteStr) {
        finishedCoolingMinute = coolingMinuteAcc;
        coolingMinuteAcc = { minuteStr: currentMinuteStr, sums: {}, counts: {}, lastFlushedMs: 0 };
      }

      for (const field of COOLING_MINUTE_FIELDS) {
        const val = sampleRow[field];
        if (val !== null && Number.isFinite(val)) {
          coolingMinuteAcc.sums[field] = (coolingMinuteAcc.sums[field] || 0) + val;
          coolingMinuteAcc.counts[field] = (coolingMinuteAcc.counts[field] || 0) + 1;
        }
      }

      if (finishedCoolingMinute) {
        void persistCoolingMinuteAcc(finishedCoolingMinute, true);
      }
      if (
        coolingMinuteAcc.lastFlushedMs === 0 ||
        wallMs - coolingMinuteAcc.lastFlushedMs >= COOLING_MINUTE_CHECKPOINT_MS
      ) {
        coolingMinuteAcc.lastFlushedMs = wallMs;
        const snapshot: CoolingMinuteAccumulator = {
          minuteStr: coolingMinuteAcc.minuteStr,
          sums: { ...coolingMinuteAcc.sums },
          counts: { ...coolingMinuteAcc.counts },
          lastFlushedMs: wallMs
        };
        void persistCoolingMinuteAcc(snapshot, false);
      }

      // Update in-memory cache
      updateTelemetryCache(points);

      evaluateSensorRulesForPoints(points).catch((err) => {
        logger.error({ err }, "Failed to evaluate sensor rules for polled points");
      });

      // Update unified equipment_run_sessions (strict online check, offline grace, zero race conditions)
      const statusPoints = points.filter(
        (p) => p.meta.tagId.includes("status") || p.meta.tagId.endsWith("_pump")
      );
      for (const p of statusPoints) {
        const isOnline = p.quality === "good" && p.value !== null && p.value !== undefined;
        const isRunning = isOnline && (p.value === 1 || p.value === true);
        recordEquipmentRunTick({
          tagId: p.meta.tagId,
          unitId: "cooling-water-1",
          category: "cooling_tower",
          isOnline,
          isRunning,
          timestamp: ts,
          source: "live_poll",
          offlineGraceMs: 10_000,
          maxTickGapMs: 20_000
        });
      }

      // Emit directly via WebSocket
      const hasAnyData = Object.keys(urlDataMap).length > 0;

      // Record 24/7 ST-3 Process Duration (HEATING / STERIL / COOLING / STANDBY) + Jumo Batch/Pieces/LOT in PostgreSQL
      const st3HeatingVal = getStatusVal("cooling-water/st3_heating");
      const st3CoolingVal = getStatusVal("cooling-water/st3_cooling");
      const st3SterilVal = getStatusVal("cooling-water/st3_steril");
      const isSt3Online =
        hasAnyData && (st3HeatingVal !== null || st3CoolingVal !== null || st3SterilVal !== null);
      const st3Phase =
        st3HeatingVal === 1
          ? "HEATING"
          : st3CoolingVal === 1
            ? "COOLING"
            : st3SterilVal === 1
              ? "STERIL"
              : "STANDBY";
      const { jumoPieces: st3JumoPieces, lot: st3Lot } = parseJumoPiecesAndLot(
        getVal("cooling-water/jumo_pieces")
      );
      const st3JumoBatchNumber = extractJumoBatchNumberFromRaw(urlDataMap[defaultUrl]);

      recordMachineProcessTick({
        unitId: "cooling-water-1",
        machineCode: "ST-3",
        isOnline: isSt3Online,
        phase: st3Phase,
        jumoBatchNumber: st3JumoBatchNumber,
        jumoPieces: st3JumoPieces,
        lot: st3Lot,
        timestamp: ts,
        source: "live_1s",
        offlineGraceMs: 10_000,
        maxTickGapMs: 20_000
      });

      if (hasAnyData) {
        const p11VibMetrics: CoolingVibrationMetricsInput = {
          xSpeed: p11XSpeed,
          ySpeed: p11YSpeed,
          zSpeed: p11ZSpeed,
          peakSpeed: p11PeakSpeed,
          xAccel: p11XAccel,
          yAccel: p11YAccel,
          zAccel: p11ZAccel,
          xDisp: p11XDisp,
          yDisp: p11YDisp,
          zDisp: p11ZDisp,
          temp: p11Temp
        };
        const p3VibMetrics: CoolingVibrationMetricsInput = {
          xSpeed: p3XSpeed,
          ySpeed: p3YSpeed,
          zSpeed: p3ZSpeed,
          peakSpeed: p3PeakSpeed,
          xAccel: p3XAccel,
          yAccel: p3YAccel,
          zAccel: p3ZAccel,
          xDisp: p3XDisp,
          yDisp: p3YDisp,
          zDisp: p3ZDisp,
          temp: p3Temp
        };

        // Persist & emit 3-second 1-hour FIFO vibration trend (PostgreSQL + Socket.IO)
        void recordCoolingVibrationTrend3s("cooling-water-1", ts, p11VibMetrics, p3VibMetrics);

        if (io) {
          io.to(TELEMETRY_ALL_ROOM).emit("telemetry:update", { points });
          points.forEach((point) => {
            io.to(telemetryTagRoom(point.meta.tagId)).emit("telemetry:update", { points: [point] });
          });

          // Emit raw + structured ambient & 3-axis vibration data for Cooling WF1-U3 clients
          io.emit("cooling_tower:update", {
            deviceId: "cooling-water-1",
            ts: ts.toISOString(),
            status: "connected",
            raw: urlDataMap[defaultUrl] || null,
            ambient: {
              temp: ambientTempVal,
              humidity: ambientHumidityVal,
              illuminance: ambientIlluminanceVal
            },
            vibration: {
              p11: p11VibMetrics,
              p3: p3VibMetrics
            }
          });
        }
      } else {
        const io = getSocketServer();
        if (io) {
          io.emit("cooling_tower:update", {
            deviceId: "cooling-water-1",
            ts: new Date().toISOString(),
            status: "offline",
            raw: null
          });
        }
      }
    } catch (err: any) {
      recordMachineProcessTick({
        unitId: "cooling-water-1",
        machineCode: "ST-3",
        isOnline: false,
        phase: "STANDBY",
        timestamp: getSyncedNow(),
        source: "live_1s",
        offlineGraceMs: 10_000,
        maxTickGapMs: 20_000
      });
      const io = getSocketServer();
      if (io) {
        io.emit("cooling_tower:update", {
          deviceId: "cooling-water-1",
          ts: new Date().toISOString(),
          status: "offline",
          raw: null
        });
      }
      logger.error({ err }, "Cooling tower API polling failed");
    } finally {
      coolingPollInFlight = false;
    }
  };

  // Drift-compensated single-flight 1-second recursive loop (zero overlap, consistent cadence)
  const runTick = async () => {
    const tickStart = Date.now();
    try {
      await poll();
    } finally {
      if (coolingPollingStarted) {
        const elapsed = Date.now() - tickStart;
        const nextDelay = Math.max(100, COOLING_POLL_INTERVAL_MS - elapsed);
        coolingPollingTimer = setTimeout(runTick, nextDelay);
      }
    }
  };

  coolingPollingTimer = setTimeout(runTick, 150);
};

let waterPollingInterval: NodeJS.Timeout | null = null;
let lastWaterTs: Date | null = null;

export const startWaterPolling = () => {
  if (waterPollingInterval) return;

  const poll = async () => {
    try {
      const pool = getPostgresPool();
      const res = await pool.query("SELECT MAX(t_stamp) AS max_ts FROM water_telemetry;");
      const maxTs = res.rows[0]?.max_ts;

      if (maxTs) {
        const currentDateObj = new Date(maxTs);
        if (lastWaterTs === null) {
          lastWaterTs = currentDateObj;
        } else if (currentDateObj.getTime() !== lastWaterTs.getTime()) {
          lastWaterTs = currentDateObj;
          const io = getSocketServer();
          if (io) {
            io.emit("water:update");
            logger.info("Detected new water telemetry in Postgres, broadcasting water:update");
          }
        }
      } else if (lastWaterTs !== null) {
        lastWaterTs = null;
        const io = getSocketServer();
        if (io) {
          io.emit("water:update");
          logger.info("Detected water telemetry cleared in Postgres, broadcasting water:update");
        }
      }
    } catch (err) {
      logger.error({ err }, "Water Postgres polling failed");
    }
  };

  // Initial poll
  poll();
  // Poll every 10 seconds (water data comes in hourly, no need for faster)
  waterPollingInterval = setInterval(poll, 10000);
};

let gasPollingInterval: NodeJS.Timeout | null = null;
let lastGasTs: Date | null = null;

export const startGasPolling = () => {
  if (gasPollingInterval) return;

  const poll = async () => {
    try {
      const pool = getPostgresPool();
      const res = await pool.query("SELECT MAX(t_stamp) AS max_ts FROM gas_telemetry;");
      const maxTs = res.rows[0]?.max_ts;

      if (maxTs) {
        const currentDateObj = new Date(maxTs);
        if (lastGasTs === null) {
          lastGasTs = currentDateObj;
        } else if (currentDateObj.getTime() !== lastGasTs.getTime()) {
          lastGasTs = currentDateObj;
          const io = getSocketServer();
          if (io) {
            io.emit("gas:update");
            logger.info("Detected new gas telemetry in Postgres, broadcasting gas:update");
          }
        }
      } else if (lastGasTs !== null) {
        lastGasTs = null;
        const io = getSocketServer();
        if (io) {
          io.emit("gas:update");
          logger.info("Detected gas telemetry cleared in Postgres, broadcasting gas:update");
        }
      }
    } catch (err) {
      logger.error({ err }, "Gas Postgres polling failed");
    }
  };

  // Initial poll
  poll();
  // Poll every 10 seconds
  gasPollingInterval = setInterval(poll, 10000);
};

export const startScheduler = () => {
  const minuteIntervalMs = env.rollupIntervalMs;
  const hourlyIntervalMs = env.rollupHourlyIntervalMs;

  rollupTelemetryMinute().catch((err) => {
    logger.error({ err }, "minute rollup failed");
  });

  rollupHistorianHour().catch((err) => {
    logger.error({ err }, "hourly rollup failed");
  });

  startPostgresPolling();
  startPowerFactorPolling();
  startCoolingTowerPolling();
  startWaterPolling();
  startGasPolling();
  startIncomingElectricityPolling();

  // Start Warehouse 7 1-second real-time API poller & hourly PostgreSQL recorder
  try {
    const { startWarehouse7Polling } = require("../services/warehouse7.service");
    startWarehouse7Polling();
  } catch (err) {
    logger.warn({ err }, "Failed to start Warehouse 7 polling");
  }

  // Start PLTS Weather per-minute recorder (Sidomukti, Pandaan, Pasuruan -7.6447, 112.6939)
  try {
    const { startPltsWeatherPolling } = require("../services/plts-weather.service");
    startPltsWeatherPolling();
  } catch (err) {
    logger.warn({ err }, "Failed to start PLTS weather polling");
  }

  // Start Live & Historical USD/IDR Exchange Rate poller (open.er-api + frankfurter.dev backfill)
  try {
    const { startExchangeRatePolling } = require("../services/exchange-rate.service");
    startExchangeRatePolling();
  } catch (err) {
    logger.warn({ err }, "Failed to start USD/IDR exchange rate polling");
  }

  // Initial rollup and cleanup on start
  runElectricityRollupAndCleanup().catch((err) => {
    logger.error({ err }, "Initial electricity rollup/cleanup failed");
  });
  runCoolingTowerRollupAndCleanup().catch((err) => {
    logger.error({ err }, "Initial cooling tower rollup/cleanup failed");
  });
  runHvacRollupAndCleanup().catch((err) => {
    logger.error({ err }, "Initial HVAC rollup/cleanup failed");
  });
  runBoiler5RollupAndCleanup().catch((err) => {
    logger.error({ err }, "Initial Boiler-5 rollup/cleanup failed");
  });

  // Periodic cooling tower rollup (runs every 5 minutes to roll up completed hours)
  setInterval(() => {
    runCoolingTowerRollupAndCleanup().catch((err) => {
      logger.error({ err }, "Periodic cooling tower rollup/cleanup failed");
    });
  }, 5 * 60 * 1000);

  // Periodic electricity rollup (runs every 5 minutes to roll up completed hours)
  setInterval(() => {
    runElectricityRollupAndCleanup().catch((err) => {
      logger.error({ err }, "Periodic electricity rollup/cleanup failed");
    });
  }, 5 * 60 * 1000);

  // Periodic HVAC rollup (runs every 5 minutes to roll up completed hours)
  setInterval(() => {
    runHvacRollupAndCleanup().catch((err) => {
      logger.error({ err }, "Periodic HVAC rollup/cleanup failed");
    });
  }, 5 * 60 * 1000);

  // Periodic Boiler-5 rollup (runs every 5 minutes to roll up completed hours)
  setInterval(() => {
    runBoiler5RollupAndCleanup().catch((err) => {
      logger.error({ err }, "Periodic Boiler-5 rollup/cleanup failed");
    });
  }, 5 * 60 * 1000);

  setInterval(() => {
    rollupTelemetryMinute().catch((err) => {
      logger.error({ err }, "minute rollup failed");
    });
  }, minuteIntervalMs);

  setInterval(() => {
    rollupHistorianHour().catch((err) => {
      logger.error({ err }, "hourly rollup failed");
    });
  }, hourlyIntervalMs);

  logger.info({ minuteIntervalMs, hourlyIntervalMs }, "scheduler started");
};
let cachedSensorRules: { rules: any[]; ts: number } | null = null;

export const evaluateSensorRulesForPoints = async (points: any[]) => {
  const pool = getPostgresPool();
  try {
    const now = Date.now();
    let rules: any[] = [];

    if (cachedSensorRules && now - cachedSensorRules.ts < 60000) {
      rules = cachedSensorRules.rules;
    } else {
      const rulesRes = await pool.query(
        `SELECT unit_id, tag_key, tag_name, low_limit, baseline, high_limit, unit, enable_alert, suppress_alert, direction 
         FROM sensor_rules
         WHERE unit_id LIKE 'cooling-water%'`
      );
      rules = rulesRes.rows;
      cachedSensorRules = { rules, ts: now };
    }

    const activeEvents: any[] = [];

    for (const rule of rules) {
      const isAlertEnabled = rule.enable_alert && !rule.suppress_alert;
      const point = points.find(p => p.meta.tagId === rule.tag_key);
      const hasValidValue = point && typeof point.value === "number";

      let status: "active" | "cleared" = "cleared";
      let severity: "medium" | "high" = "medium";
      let msg = "";

      if (isAlertEnabled && hasValidValue) {
        const value = point.value;
        const alarm = rule.high_limit ? parseFloat(rule.high_limit) : null;
        const direction = (rule.direction || "above").toLowerCase();

        if (direction === "above") {
          if (alarm !== null && value >= alarm) {
            status = "active";
            severity = "high";
            msg = `[${rule.tag_name}] exceeds Alarm Limit of ${alarm} ${rule.unit || ""} (Current: ${value.toFixed(1)} ${rule.unit || ""})`;
          }
        } else {
          if (alarm !== null && value <= alarm) {
            status = "active";
            severity = "high";
            msg = `[${rule.tag_name}] is below Alarm Limit of ${alarm} ${rule.unit || ""} (Current: ${value.toFixed(1)} ${rule.unit || ""})`;
          }
        }
      }

      const alarmKey = `pid-threshold:${rule.unit_id}:${rule.tag_key}`;

      if (status === "active") {
        activeEvents.push({
          alarmKey,
          tagId: rule.tag_key,
          deviceId: (point && point.meta && point.meta.deviceId) || "plc-sim",
          unit: rule.unit_id,
          area: (point && point.meta && point.meta.area) || "Utilities",
          message: msg,
          severity,
          status: "active"
        });
      }
    }

    if (activeEvents.length > 0) {
      const res = await ingestAlarmEvents(activeEvents);
      publishAlarmEvents(res.events);
    }
  } catch (err) {
    logger.error({ err }, "Failed to evaluate sensor rules for points");
  }
};
