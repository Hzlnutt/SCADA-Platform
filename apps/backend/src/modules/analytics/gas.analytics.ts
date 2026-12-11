import { getPostgresPool } from "../../database/postgres";
import { getMongoDb } from "../../database/mongo";
import { GLOBAL_CONFIG_COLLECTION } from "../../database/collections";
import { defaultGasConfig } from "../config/config.controller";
import { computeGasMmbtu } from "../../utils/gasFormula";
import {
  getLatestUsdIdrRate,
  getOrLockUsdCostSnapshot,
  getUsdIdrRatesForDateRange
} from "../../services/exchange-rate.service";

// ─── WIB Timezone helpers (GMT+7) ───────────────────────────────────────────

function getWibDateString(date: Date): string {
  const wibTime = new Date(date.getTime() + 7 * 60 * 60 * 1000);
  const y = wibTime.getUTCFullYear();
  const m = String(wibTime.getUTCMonth() + 1).padStart(2, "0");
  const d = String(wibTime.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getWibHour(date: Date): number {
  const utcHour = date.getUTCHours();
  return (utcHour + 7) % 24;
}

function formatWibTimestamp(date: Date): string {
  const wibTime = new Date(date.getTime() + 7 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${wibTime.getUTCFullYear()}-${pad(wibTime.getUTCMonth() + 1)}-${pad(wibTime.getUTCDate())} ${pad(wibTime.getUTCHours())}:${pad(wibTime.getUTCMinutes())}:${pad(wibTime.getUTCSeconds())}`;
}

function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

// ─── Result types ───────────────────────────────────────────────────────────

export interface GasAnalyticsResult {
  summary: {
    todaySm3: number;
    monthlySm3: number;
    yearlySm3: number;
    totalSm3: number;
    peakHourlySm3: number;

    todayCostIdr: number;
    monthlyCostIdr: number;
    yearlyCostIdr: number;
    totalCostIdr: number;

    todayCostUsd: number;
    monthlyCostUsd: number;
    yearlyCostUsd: number;
    totalCostUsd: number;
    currentUsdIdrRate: number;

    perDeviceSummary: {
      deviceId: string;
      totalSm3: number;
      monthlySm3: number;
      todaySm3: number;
      totalCostIdr: number;
      totalCostUsd: number;
    }[];
  };
  charts: {
    hourly: number[];
    prevHourly: number[];
    daily: { day: string; value: number; costUsd?: number; costIdr?: number; usdIdrRate?: number }[];
    monthly: { month: string; value: number; costUsd?: number; costIdr?: number }[];
    perDeviceMonthly: {
      deviceId: string;
      monthly: { month: string; value: number }[];
    }[];
    perDeviceDaily: {
      deviceId: string;
      daily: { day: string; value: number }[];
    }[];
    perDeviceHourly: {
      deviceId: string;
      hourly: number[];
    }[];
  };
  devices: string[];
}

// ─── Main analytics function ────────────────────────────────────────────────

export const getGasAnalytics = async (
  deviceId?: string,
  fromStr?: string,
  toStr?: string,
  year?: number
): Promise<GasAnalyticsResult> => {
  const pool = getPostgresPool();

  // Load configuration from PostgreSQL global_configs first (fallback Mongo -> defaults)
  let gasTariff = defaultGasConfig.pricePerSm3;
  let gasUsdMmbtu = defaultGasConfig.usdPerMmbtu;
  let gasGhvBtuScf = defaultGasConfig.ghvBtuScf;
  try {
    const pgCfg = await pool.query("SELECT value FROM global_configs WHERE key = 'utility' LIMIT 1");
    const pgGasCfg = pgCfg.rows[0]?.value?.gasConfig;
    if (pgGasCfg) {
      gasTariff = pgGasCfg.pricePerSm3 ?? defaultGasConfig.pricePerSm3;
      gasUsdMmbtu = pgGasCfg.usdPerMmbtu ?? defaultGasConfig.usdPerMmbtu;
      if (typeof pgGasCfg.ghvBtuScf === "number" && Number.isFinite(pgGasCfg.ghvBtuScf) && pgGasCfg.ghvBtuScf > 0) {
        gasGhvBtuScf = pgGasCfg.ghvBtuScf;
      }
    } else {
      const db = getMongoDb();
      const config = await db.collection(GLOBAL_CONFIG_COLLECTION).findOne({ key: "utility" });
      if (config?.gasConfig) {
        gasTariff = config.gasConfig.pricePerSm3 ?? defaultGasConfig.pricePerSm3;
        gasUsdMmbtu = config.gasConfig.usdPerMmbtu ?? defaultGasConfig.usdPerMmbtu;
        if (typeof config.gasConfig.ghvBtuScf === "number" && Number.isFinite(config.gasConfig.ghvBtuScf) && config.gasConfig.ghvBtuScf > 0) {
          gasGhvBtuScf = config.gasConfig.ghvBtuScf;
        }
      }
    }
  } catch (e) {
    console.warn("Failed to load gas config, using defaults:", e);
  }

  const todayStrNow = getWibDateString(new Date());
  const selectedYear =
    year || (fromStr ? parseInt(fromStr.split("-")[0], 10) : parseInt(todayStrNow.slice(0, 4), 10));
  const from = fromStr
    ? new Date(fromStr.includes("T") ? fromStr : `${fromStr}T00:00:00.000+07:00`)
    : new Date(`${selectedYear}-01-01T00:00:00.000+07:00`);
  const to = toStr
    ? new Date(toStr.includes("T") ? toStr : `${toStr}T23:59:59.999+07:00`)
    : new Date(`${selectedYear}-12-31T23:59:59.999+07:00`);

  const liveFx = await getLatestUsdIdrRate().catch(() => ({ rate: 16200 }));
  const currentUsdIdrRate = liveFx.rate;
  const startIso = getWibDateString(from);
  const endIso = getWibDateString(to);
  const historicalFxMap = await getUsdIdrRatesForDateRange(startIso, endIso).catch(
    () => new Map<string, number>()
  );

  // Query gas_telemetry using explicit WIB timestamp strings (column is timestamp without time zone in WIB),
  // so binding on a UTC Linux server NEVER truncates 17:00-23:59 WIB!
  const fromQueryVal = formatWibTimestamp(from);
  const toQueryVal = formatWibTimestamp(to);
  let query = `
    SELECT
      t_stamp AS ts,
      gas_sm3::float AS value,
      id_device,
      usd_per_mmbtu::float AS usd_per_mmbtu,
      usd_idr_rate::float AS usd_idr_rate,
      cost_usd::float AS cost_usd,
      cost_idr::float AS cost_idr
    FROM gas_telemetry
    WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp
  `;
  const params: any[] = [fromQueryVal, toQueryVal];

  if (deviceId) {
    query += ` AND id_device = $3`;
    params.push(deviceId);
  }

  query += ` ORDER BY id_device, t_stamp ASC`;

  type GasTelemetryRow = {
    ts: Date;
    value: number;
    id_device: string;
    usd_per_mmbtu: number | null;
    usd_idr_rate: number | null;
    cost_usd: number | null;
    cost_idr: number | null;
  };

  let records: GasTelemetryRow[] = [];
  try {
    const res = await pool.query(query, params);
    records = res.rows.map((row) => ({
      ts: row.ts,
      value: row.value,
      id_device: row.id_device,
      usd_per_mmbtu: row.usd_per_mmbtu !== null && row.usd_per_mmbtu !== undefined ? Number(row.usd_per_mmbtu) : null,
      usd_idr_rate: row.usd_idr_rate !== null && row.usd_idr_rate !== undefined ? Number(row.usd_idr_rate) : null,
      cost_usd: row.cost_usd !== null && row.cost_usd !== undefined ? Number(row.cost_usd) : null,
      cost_idr: row.cost_idr !== null && row.cost_idr !== undefined ? Number(row.cost_idr) : null
    }));
  } catch (err) {
    console.warn("PostgreSQL query failed for gas analytics:", err);
  }

  // Get unique devices
  const deviceSet = new Set<string>();
  for (const r of records) {
    deviceSet.add(r.id_device);
  }
  const devices = Array.from(deviceSet).sort();

  // Group records by device
  const recordsByDevice = new Map<string, GasTelemetryRow[]>();
  for (const r of records) {
    if (!recordsByDevice.has(r.id_device)) {
      recordsByDevice.set(r.id_device, []);
    }
    recordsByDevice.get(r.id_device)!.push(r);
  }

  const todayStr = getWibDateString(new Date());
  const currentMonthStr = todayStr.substring(0, 7);

  // Totals across all devices
  const dailyMap = new Map<string, number>();
  const dailyCostUsdMap = new Map<string, number>();
  const dailyCostIdrMap = new Map<string, number>();
  const monthlyMap = new Map<string, number>();
  const monthlyCostUsdMap = new Map<string, number>();
  const monthlyCostIdrMap = new Map<string, number>();
  const dailyHourlyMap = new Map<string, number[]>();

  // Totals per device
  const perDeviceTotal = new Map<string, number>();
  const perDeviceToday = new Map<string, number>();
  const perDeviceCurrentMonth = new Map<string, number>();
  const perDeviceTotalCostUsd = new Map<string, number>();
  const perDeviceTotalCostIdr = new Map<string, number>();

  const perDeviceMonthly = new Map<string, Map<string, number>>();
  const perDeviceDaily = new Map<string, Map<string, number>>();
  const perDeviceHourly = new Map<string, Map<string, number[]>>();

  // Initialize maps per device
  for (const devId of devices) {
    perDeviceTotal.set(devId, 0);
    perDeviceToday.set(devId, 0);
    perDeviceCurrentMonth.set(devId, 0);
    perDeviceTotalCostUsd.set(devId, 0);
    perDeviceTotalCostIdr.set(devId, 0);
    perDeviceMonthly.set(devId, new Map<string, number>());
    perDeviceDaily.set(devId, new Map<string, number>());
    perDeviceHourly.set(devId, new Map<string, number[]>());
  }

  let totalSm3 = 0;
  let todaySm3 = 0;
  let monthlySm3 = 0;
  let yearlySm3 = 0;
  let peakHourlySm3 = 0;

  let totalCostUsd = 0;
  let totalCostIdr = 0;
  let todayCostUsd = 0;
  let todayCostIdr = 0;
  let monthlyCostUsd = 0;
  let monthlyCostIdr = 0;
  let yearlyCostUsd = 0;
  let yearlyCostIdr = 0;

  const sm3ToMmbtu = (vb: number) => computeGasMmbtu(vb, gasGhvBtuScf);

  // Process consumption diffs with IMMUTABLE historical USD tariff & USD/IDR FX locking
  for (const [devId, devRecords] of recordsByDevice) {
    const devMonthlyMap = perDeviceMonthly.get(devId)!;
    const devDailyMap = perDeviceDaily.get(devId)!;
    const devHourlyMap = perDeviceHourly.get(devId)!;

    for (let i = 1; i < devRecords.length; i++) {
      const prev = devRecords[i - 1];
      const curr = devRecords[i];

      let diff = curr.value - prev.value;
      if (diff < 0) {
        // Handle roll-over or reset
        diff = 0;
      }

      const dateStr = getWibDateString(prev.ts);
      const monthStr = dateStr.substring(0, 7);
      const hour = getWibHour(prev.ts);
      const isToday = dateStr === todayStr;
      const isCurrentMonth = monthStr === currentMonthStr;

      // Prefer locked historical cost & FX snapshot saved on the row; otherwise use that exact date's historical FX
      const hasLockedSnapshot =
        curr.cost_usd !== null &&
        curr.cost_idr !== null &&
        curr.usd_idr_rate !== null &&
        Number.isFinite(curr.cost_usd) &&
        Number.isFinite(curr.cost_idr);

      const dateFxRate = curr.usd_idr_rate ?? historicalFxMap.get(dateStr) ?? currentUsdIdrRate;
      const effectiveUsdRate = curr.usd_per_mmbtu ?? gasUsdMmbtu;
      const intervalCostUsd = hasLockedSnapshot ? curr.cost_usd! : sm3ToMmbtu(diff) * effectiveUsdRate;
      const intervalCostIdr = hasLockedSnapshot
        ? curr.cost_idr!
        : intervalCostUsd > 0
          ? intervalCostUsd * dateFxRate
          : diff * gasTariff;

      if (diff > peakHourlySm3) peakHourlySm3 = diff;

      totalSm3 += diff;
      yearlySm3 += diff;
      totalCostUsd += intervalCostUsd;
      totalCostIdr += intervalCostIdr;
      yearlyCostUsd += intervalCostUsd;
      yearlyCostIdr += intervalCostIdr;

      if (isToday) {
        todaySm3 += diff;
        todayCostUsd += intervalCostUsd;
        todayCostIdr += intervalCostIdr;
      }
      if (isCurrentMonth) {
        monthlySm3 += diff;
        monthlyCostUsd += intervalCostUsd;
        monthlyCostIdr += intervalCostIdr;
      }

      // Aggregations
      dailyMap.set(dateStr, (dailyMap.get(dateStr) || 0) + diff);
      dailyCostUsdMap.set(dateStr, (dailyCostUsdMap.get(dateStr) || 0) + intervalCostUsd);
      dailyCostIdrMap.set(dateStr, (dailyCostIdrMap.get(dateStr) || 0) + intervalCostIdr);
      monthlyMap.set(monthStr, (monthlyMap.get(monthStr) || 0) + diff);
      monthlyCostUsdMap.set(monthStr, (monthlyCostUsdMap.get(monthStr) || 0) + intervalCostUsd);
      monthlyCostIdrMap.set(monthStr, (monthlyCostIdrMap.get(monthStr) || 0) + intervalCostIdr);

      if (!dailyHourlyMap.has(dateStr)) {
        dailyHourlyMap.set(dateStr, Array.from({ length: 24 }, () => 0));
      }
      const dayHours = dailyHourlyMap.get(dateStr)!;
      if (hour >= 0 && hour < 24) {
        dayHours[hour] += diff;
      }

      // Device calculations
      perDeviceTotal.set(devId, (perDeviceTotal.get(devId) || 0) + diff);
      perDeviceTotalCostUsd.set(devId, (perDeviceTotalCostUsd.get(devId) || 0) + intervalCostUsd);
      perDeviceTotalCostIdr.set(devId, (perDeviceTotalCostIdr.get(devId) || 0) + intervalCostIdr);
      devMonthlyMap.set(monthStr, (devMonthlyMap.get(monthStr) || 0) + diff);
      devDailyMap.set(dateStr, (devDailyMap.get(dateStr) || 0) + diff);

      if (!devHourlyMap.has(dateStr)) {
        devHourlyMap.set(dateStr, Array.from({ length: 24 }, () => 0));
      }
      const devDayHours = devHourlyMap.get(dateStr)!;
      if (hour >= 0 && hour < 24) {
        devDayHours[hour] += diff;
      }

      if (isToday) {
        perDeviceToday.set(devId, (perDeviceToday.get(devId) || 0) + diff);
      }
      if (isCurrentMonth) {
        perDeviceCurrentMonth.set(devId, (perDeviceCurrentMonth.get(devId) || 0) + diff);
      }
    }
  }

  // Persist immutable daily snapshots for completed past days that recorded gas consumption
  if (!deviceId) {
    for (const [dKey, dSm3] of dailyMap.entries()) {
      if (dSm3 > 0) {
        const dUsd = dailyCostUsdMap.get(dKey) || 0;
        const dIdr = dailyCostIdrMap.get(dKey) || 0;
        const dFx = historicalFxMap.get(dKey) ?? currentUsdIdrRate;
        const snap = await getOrLockUsdCostSnapshot({
          periodType: "day",
          periodKey: dKey,
          utilityType: "gas",
          deviceId: "ALL",
          consumptionQty: dSm3,
          consumptionUnit: "Sm3",
          usdUnitRate: gasUsdMmbtu,
          usdIdrRate: dFx,
          costUsd: dUsd,
          costIdr: dIdr,
          isPastPeriod: dKey < todayStr
        }).catch(() => null);
        if (snap && snap.isLocked) {
          // Use locked historical snapshot values so past days NEVER drift if tariff changes later
          const deltaUsd = snap.costUsd - dUsd;
          const deltaIdr = snap.costIdr - dIdr;
          dailyCostUsdMap.set(dKey, snap.costUsd);
          dailyCostIdrMap.set(dKey, snap.costIdr);
          totalCostUsd += deltaUsd;
          totalCostIdr += deltaIdr;
          yearlyCostUsd += deltaUsd;
          yearlyCostIdr += deltaIdr;
          const mKey = dKey.substring(0, 7);
          monthlyCostUsdMap.set(mKey, (monthlyCostUsdMap.get(mKey) || 0) + deltaUsd);
          monthlyCostIdrMap.set(mKey, (monthlyCostIdrMap.get(mKey) || 0) + deltaIdr);
          if (mKey === currentMonthStr) {
            monthlyCostUsd += deltaUsd;
            monthlyCostIdr += deltaIdr;
          }
        }
      }
    }
  }

  // ── Build charts ──────────────────────────────────────────────────────────

  let latestWibDate =
    records.length > 0 ? getWibDateString(records[records.length - 1].ts) : todayStr;

  const hourlyValues = dailyHourlyMap.get(latestWibDate) || Array.from({ length: 24 }, () => 0);

  const yesterdayDate = new Date(new Date().getTime() - 24 * 60 * 60 * 1000);
  const yesterdayStr = getWibDateString(yesterdayDate);
  const prevHourlyValues = dailyHourlyMap.get(yesterdayStr) || Array.from({ length: 24 }, () => 0);

  const monthly: { month: string; value: number; costUsd?: number; costIdr?: number }[] = [];
  for (let m = 1; m <= 12; m++) {
    const monthKey = `${selectedYear}-${String(m).padStart(2, "0")}`;
    monthly.push({
      month: monthKey,
      value: monthlyMap.get(monthKey) || 0,
      costUsd: Number((monthlyCostUsdMap.get(monthKey) || 0).toFixed(2)),
      costIdr: Number((monthlyCostIdrMap.get(monthKey) || 0).toFixed(0))
    });
  }

  const daily: { day: string; value: number; costUsd?: number; costIdr?: number; usdIdrRate?: number }[] = [];
  for (let m = 1; m <= 12; m++) {
    const numDays = daysInMonth(selectedYear, m);
    for (let d = 1; d <= numDays; d++) {
      const dayKey = `${selectedYear}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      daily.push({
        day: dayKey,
        value: dailyMap.get(dayKey) || 0,
        costUsd: Number((dailyCostUsdMap.get(dayKey) || 0).toFixed(2)),
        costIdr: Number((dailyCostIdrMap.get(dayKey) || 0).toFixed(0)),
        usdIdrRate: historicalFxMap.get(dayKey)
      });
    }
  }

  const perDeviceMonthlyChart = devices.map((devId) => {
    const devMonthMap = perDeviceMonthly.get(devId)!;
    const devMonthly: { month: string; value: number }[] = [];
    for (let m = 1; m <= 12; m++) {
      const monthKey = `${selectedYear}-${String(m).padStart(2, "0")}`;
      devMonthly.push({
        month: monthKey,
        value: devMonthMap.get(monthKey) || 0
      });
    }
    return { deviceId: devId, monthly: devMonthly };
  });

  const perDeviceDailyChart = devices.map((devId) => {
    const devDayMap = perDeviceDaily.get(devId)!;
    const devDaily: { day: string; value: number }[] = [];
    for (let m = 1; m <= 12; m++) {
      const numDays = daysInMonth(selectedYear, m);
      for (let d = 1; d <= numDays; d++) {
        const dayKey = `${selectedYear}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
        devDaily.push({
          day: dayKey,
          value: devDayMap.get(dayKey) || 0
        });
      }
    }
    return { deviceId: devId, daily: devDaily };
  });

  const perDeviceHourlyChart = devices.map((devId) => {
    const devHourMap = perDeviceHourly.get(devId)!;
    const devHourly = devHourMap.get(latestWibDate) || Array.from({ length: 24 }, () => 0);
    return { deviceId: devId, hourly: devHourly };
  });

  const perDeviceSummary = devices.map((devId) => {
    const devTotal = perDeviceTotal.get(devId) || 0;
    const devMonth = perDeviceCurrentMonth.get(devId) || 0;
    const devToday = perDeviceToday.get(devId) || 0;
    return {
      deviceId: devId,
      totalSm3: Number(devTotal.toFixed(3)),
      monthlySm3: Number(devMonth.toFixed(3)),
      todaySm3: Number(devToday.toFixed(3)),
      totalCostIdr: Number((perDeviceTotalCostIdr.get(devId) || 0).toFixed(0)),
      totalCostUsd: Number((perDeviceTotalCostUsd.get(devId) || 0).toFixed(2))
    };
  });

  return {
    summary: {
      todaySm3: Number(todaySm3.toFixed(3)),
      monthlySm3: Number(monthlySm3.toFixed(3)),
      yearlySm3: Number(yearlySm3.toFixed(3)),
      totalSm3: Number(totalSm3.toFixed(3)),
      peakHourlySm3: Number(peakHourlySm3.toFixed(3)),

      todayCostIdr: Number(todayCostIdr.toFixed(0)),
      monthlyCostIdr: Number(monthlyCostIdr.toFixed(0)),
      yearlyCostIdr: Number(yearlyCostIdr.toFixed(0)),
      totalCostIdr: Number(totalCostIdr.toFixed(0)),

      todayCostUsd: Number(todayCostUsd.toFixed(2)),
      monthlyCostUsd: Number(monthlyCostUsd.toFixed(2)),
      yearlyCostUsd: Number(yearlyCostUsd.toFixed(2)),
      totalCostUsd: Number(totalCostUsd.toFixed(2)),
      currentUsdIdrRate,

      perDeviceSummary
    },
    charts: {
      hourly: hourlyValues,
      prevHourly: prevHourlyValues,
      daily,
      monthly,
      perDeviceMonthly: perDeviceMonthlyChart,
      perDeviceDaily: perDeviceDailyChart,
      perDeviceHourly: perDeviceHourlyChart
    },
    devices
  };
};
