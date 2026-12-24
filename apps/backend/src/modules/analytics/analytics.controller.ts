import { NextFunction, Request, Response } from "express";
import { getAnalyticsSummary } from "./analytics.service";
import { getElectricityAnalytics, getTariffForDate, ElectricityTariff } from "./electricity.analytics";
import { getWaterAnalytics } from "./water.analytics";
import { getGasAnalytics } from "./gas.analytics";
import { getSolarAnalytics, getLatestSolarLiveState } from "./solar.analytics";
import { getPltsWeatherForAnalytics } from "../../services/plts-weather.service";
import { getMongoDb } from "../../database/mongo";
import { GLOBAL_CONFIG_COLLECTION } from "../../database/collections";
import { getPostgresPool } from "../../database/postgres";
import { defaultGasConfig, defaultWaterConfig } from "../config/config.controller";
import {
  getOrLockUsdCostSnapshot,
  getUsdIdrRateForMonth
} from "../../services/exchange-rate.service";
import { calculateWaterCost } from "../../utils/water";
import { getElectricityExportData, generateElectricityExcelWorkbook } from "./electricity.export";
import { getIncomingHourlyTrend, getLatestIncomingTelemetry, getLatestEwGroupTelemetry, getLatestEwLiveRecords, getSyncedNow, getWibDateTime, getLatestElectricityOverviewLive, getLatestPowerDistributionLive, getCoolingVibrationTrend3s } from "../../core/scheduler";
import { computeGasMmbtu } from "../../utils/gasFormula";
import { getIncomingTrend1hFromDb } from "./electricity.analytics";
import { buildMaskedReportColumnSql, getReportCategoryParams, ReportTelemetryColumn } from "./report-parameter-cutoffs";
import {
  getAllEquipmentRunningHoursDetailedMap,
  getAllEquipmentRunningHoursMap,
  getWibCalendarParts,
  queryEquipmentMonthlyRunHours
} from "../telemetry/running-hours.service";
import { getMachineProcessDurations } from "../telemetry/process-duration.service";

export const getAnalyticsSummaryHandler = async (
  _req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const data = await getAnalyticsSummary();
    res.json({ data });
  } catch (err) {
    next(err);
  }
};

// In-memory cache & promise deduplicator for electricity analytics (30s TTL)
const electricityAnalyticsCache = new Map<string, { data: any; expiresAt: number }>();
const electricityAnalyticsInflight = new Map<string, Promise<any>>();

// In-memory cache & promise deduplicator for solar analytics (30s TTL)
const solarAnalyticsCache = new Map<string, { data: any; expiresAt: number }>();
const solarAnalyticsInflight = new Map<string, Promise<any>>();

export const clearElectricityAnalyticsCache = () => {
  electricityAnalyticsCache.clear();
  equipmentBatchCache.clear();
};

export const clearSolarAnalyticsCache = () => {
  solarAnalyticsCache.clear();
};

export const getElectricityAnalyticsHandler = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const deviceId = (req.query.deviceId as string) || "Cubicle_PLN_PM8000";
    const from = req.query.from as string | undefined;
    const to = req.query.to as string | undefined;
    const year = req.query.year ? Number(req.query.year) : undefined;
    const force = req.query.force === "true";

    let wbpRate = 1553.67;
    let lwbpRate = 1035.78;
    let pvRate = 549;
    try {
      const pgRes = await getPostgresPool().query("SELECT value FROM global_configs WHERE key = 'utility' LIMIT 1");
      const pgCfg = pgRes.rows[0]?.value;
      if (pgCfg) {
        if (typeof pgCfg.wbpRate === "number" && pgCfg.wbpRate > 0) wbpRate = pgCfg.wbpRate;
        if (typeof pgCfg.lwbpRate === "number" && pgCfg.lwbpRate > 0) lwbpRate = pgCfg.lwbpRate;
        if (typeof pgCfg.pvRate === "number" && pgCfg.pvRate > 0) pvRate = pgCfg.pvRate;
      } else {
        const db = getMongoDb();
        if (db && typeof db.collection === "function") {
          const config = await db.collection(GLOBAL_CONFIG_COLLECTION).findOne({ key: "utility" });
          if (config) {
            if (config.wbpRate) wbpRate = config.wbpRate;
            if (config.lwbpRate) lwbpRate = config.lwbpRate;
            if (config.pvRate) pvRate = config.pvRate;
          }
        }
      }
    } catch {}

    const cacheKey = `${deviceId}_${from || ""}_${to || ""}_${year || ""}_${lwbpRate}_${wbpRate}_${pvRate}`;
    const now = Date.now();
    if (force) {
      electricityAnalyticsCache.delete(cacheKey);
      if (deviceId.toLowerCase() === "all") {
        clearElectricityAnalyticsCache();
        clearSolarAnalyticsCache();
      }
    }
    const cached = electricityAnalyticsCache.get(cacheKey);
    if (!force && cached && cached.expiresAt > now) {
      const liveIncoming = getLatestIncomingTelemetry(deviceId);
      if (liveIncoming?.pqData) {
        return res.json({ data: { ...cached.data, pqData: liveIncoming.pqData } });
      }
      return res.json({ data: cached.data });
    }

    if (electricityAnalyticsInflight.has(cacheKey)) {
      const data = await electricityAnalyticsInflight.get(cacheKey);
      const livePq = getLatestIncomingTelemetry(deviceId);
      if (livePq && livePq.pqData) {
        return res.json({
          data: {
            ...data,
            pqData: livePq.pqData
          }
        });
      }
      return res.json({ data });
    }

    const queryPromise = (async () => {
      try {
        const data = await getElectricityAnalytics(deviceId, from, to, lwbpRate, wbpRate, year);
        const todayStr = getWibDateTime(new Date()).dateStr;
        const todayWibYear = parseInt(todayStr.slice(0, 4), 10);
        const isHistorical = Boolean((to && to < todayStr) || (year && year < todayWibYear));
        const ttl = isHistorical ? 300000 : 30000;
        electricityAnalyticsCache.set(cacheKey, { data, expiresAt: Date.now() + ttl });
        return data;
      } finally {
        electricityAnalyticsInflight.delete(cacheKey);
      }
    })();

    electricityAnalyticsInflight.set(cacheKey, queryPromise);
    const data = await queryPromise;
    const livePq = getLatestIncomingTelemetry(deviceId);
    if (livePq && livePq.pqData) {
      return res.json({
        data: {
          ...data,
          pqData: livePq.pqData
        }
      });
    }
    res.json({ data });
  } catch (err) {
    next(err);
  }
};

export const getWaterAnalyticsHandler = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const deviceId = req.query.deviceId as string | undefined;
    const from = req.query.from as string | undefined;
    const to = req.query.to as string | undefined;
    const year = req.query.year ? Number(req.query.year) : undefined;

    const data = await getWaterAnalytics(deviceId, from, to, year);
    res.json({ data });
  } catch (err) {
    next(err);
  }
};

export const getGasAnalyticsHandler = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const deviceId = req.query.deviceId as string | undefined;
    const from = req.query.from as string | undefined;
    const to = req.query.to as string | undefined;
    const year = req.query.year ? Number(req.query.year) : undefined;

    const data = await getGasAnalytics(deviceId, from, to, year);
    res.json({ data });
  } catch (err) {
    next(err);
  }
};

export const getSolarAnalyticsHandler = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const from = req.query.from as string | undefined;
    const to = req.query.to as string | undefined;
    const year = req.query.year ? Number(req.query.year) : undefined;
    const force = req.query.force === "true";

    const cacheKey = `${from || ""}_${to || ""}_${year || ""}`;
    const now = Date.now();
    if (force) {
      solarAnalyticsCache.delete(cacheKey);
    }
    const cached = solarAnalyticsCache.get(cacheKey);
    if (!force && cached && cached.expiresAt > now) {
      return res.json({ data: cached.data });
    }

    if (solarAnalyticsInflight.has(cacheKey)) {
      const data = await solarAnalyticsInflight.get(cacheKey);
      return res.json({ data });
    }

    const queryPromise = (async () => {
      try {
        const data = await getSolarAnalytics(from, to, year);
        const todayStr = getWibDateTime(new Date()).dateStr;
        const todayWibYear = parseInt(todayStr.slice(0, 4), 10);
        const isHistorical = Boolean((to && to < todayStr) || (year && year < todayWibYear));
        const ttl = isHistorical ? 300000 : 30000;
        solarAnalyticsCache.set(cacheKey, { data, expiresAt: Date.now() + ttl });
        return data;
      } finally {
        solarAnalyticsInflight.delete(cacheKey);
      }
    })();

    solarAnalyticsInflight.set(cacheKey, queryPromise);
    const data = await queryPromise;
    res.json({ data });
  } catch (err) {
    next(err);
  }
};

export const getSolarWeatherHandler = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const todayStr = getWibDateTime(new Date()).dateStr;
    const targetDate = (req.query.date as string | undefined) || (req.query.from as string | undefined) || todayStr;
    const fromDate = req.query.from as string | undefined;
    const toDate = req.query.to as string | undefined;
    const year = req.query.year ? Number(req.query.year) : undefined;
    const data = await getPltsWeatherForAnalytics({ targetDate, fromDate, toDate, year });
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.json({ data });
  } catch (err) {
    next(err);
  }
};

export const getSolarLatestHandler = async (
  _req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const live = getLatestSolarLiveState();
    if (live && live.poi1 && live.poi2) {
      return res.json({ data: live });
    }
    const pool = getPostgresPool();
    const dbRes = await pool.query(`
      SELECT DISTINCT ON (poi_id) poi_id, t_stamp, active_power, power_factor, volt_ab, total_kwh, status
      FROM electric_plts_telemetry
      ORDER BY poi_id, t_stamp DESC
    `);
    const p1 = dbRes.rows.find((r: any) => r.poi_id === "POI_1");
    const p2 = dbRes.rows.find((r: any) => r.poi_id === "POI_2");
    const p1Online = Boolean(p1?.status);
    const p2Online = Boolean(p2?.status);
    const fallbackLive = {
      t_stamp: dbRes.rows[0]?.t_stamp || new Date(),
      poi1: {
        status: p1Online,
        activePower: p1Online && p1?.active_power !== null && p1?.active_power !== undefined ? Number(p1.active_power) : 0,
        powerFactor: p1Online && p1?.power_factor !== null && p1?.power_factor !== undefined ? Number(p1.power_factor) : null,
        voltAb: p1Online && p1?.volt_ab !== null && p1?.volt_ab !== undefined ? Number(p1.volt_ab) : null,
        totalKwh: p1?.total_kwh !== null && p1?.total_kwh !== undefined ? Number(p1.total_kwh) : null,
      },
      poi2: {
        status: p2Online,
        activePower: p2Online && p2?.active_power !== null && p2?.active_power !== undefined ? Number(p2.active_power) : 0,
        powerFactor: p2Online && p2?.power_factor !== null && p2?.power_factor !== undefined ? Number(p2.power_factor) : null,
        voltAb: p2Online && p2?.volt_ab !== null && p2?.volt_ab !== undefined ? Number(p2.volt_ab) : null,
        totalKwh: p2?.total_kwh !== null && p2?.total_kwh !== undefined ? Number(p2.total_kwh) : null,
      },
      online: p1Online || p2Online,
      status: p1Online || p2Online
    };
    res.json({ data: fallbackLive });
  } catch (err) {
    next(err);
  }
};


export const getRunningHoursHandler = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const detailed = req.query.detailed === "1" || req.query.detailed === "true";
    const unitId = typeof req.query.unitId === "string" && req.query.unitId.trim()
      ? req.query.unitId.trim()
      : undefined;
    if (detailed) {
      const detailedMap = await getAllEquipmentRunningHoursDetailedMap(unitId);
      return res.json({ data: detailedMap, serverNowMs: Date.now() });
    }
    const runningHoursMap = await getAllEquipmentRunningHoursMap();
    res.json({ data: runningHoursMap });
  } catch (err) {
    next(err);
  }
};

export const getRunningHoursDailyHandler = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const tagId = String(req.query.tagId || "").trim();
    if (!tagId) {
      return res.status(400).json({ error: "Query parameter 'tagId' is required." });
    }
    const rawMonth = String(req.query.month || "").trim();
    const targetMonth = /^\d{4}-\d{2}$/.test(rawMonth) ? rawMonth : getWibCalendarParts().monthIso;
    const data = await queryEquipmentMonthlyRunHours(tagId, targetMonth);
    res.json({ data });
  } catch (err) {
    next(err);
  }
};

export const getBillingAnalyticsHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const fromMonth = req.query.from as string; // "YYYY-MM"
    const toMonth = req.query.to as string; // "YYYY-MM"

    if (!fromMonth || !toMonth) {
      return res.status(400).json({ error: "Parameters 'from' and 'to' in YYYY-MM format are required." });
    }

    let waterConfig = defaultWaterConfig;
    let gasUsdMmbtu = defaultGasConfig.usdPerMmbtu;
    let gasGhvBtuScf = defaultGasConfig.ghvBtuScf;
    try {
      const poolCfg = getPostgresPool();
      const pgRes = await poolCfg.query("SELECT value FROM global_configs WHERE key = 'utility' LIMIT 1");
      const pgCfg = pgRes.rows[0]?.value;
      if (pgCfg?.waterConfig) {
        waterConfig = pgCfg.waterConfig;
      }
      if (typeof pgCfg?.gasConfig?.usdPerMmbtu === "number") {
        gasUsdMmbtu = pgCfg.gasConfig.usdPerMmbtu;
      }
      if (typeof pgCfg?.gasConfig?.ghvBtuScf === "number" && pgCfg.gasConfig.ghvBtuScf > 0) {
        gasGhvBtuScf = pgCfg.gasConfig.ghvBtuScf;
      }
      if (typeof pgCfg?.gasConfig?.usdPerMmbtu !== "number") {
        const db = getMongoDb();
        if (db && typeof db.collection === "function") {
          const config = await db.collection(GLOBAL_CONFIG_COLLECTION).findOne({ key: "utility" });
          if (config?.waterConfig) waterConfig = config.waterConfig;
          if (typeof config?.gasConfig?.usdPerMmbtu === "number") {
            gasUsdMmbtu = config.gasConfig.usdPerMmbtu;
          }
          if (typeof config?.gasConfig?.ghvBtuScf === "number" && config.gasConfig.ghvBtuScf > 0) {
            gasGhvBtuScf = config.gasConfig.ghvBtuScf;
          }
        }
      }
    } catch {}

    // Convert fromMonth and toMonth to full dates (in WIB context, represented as UTC/naive strings for query)
    const fromStr = `${fromMonth}-01 00:00:00.000`;
    const [toYear, toMonthNum] = toMonth.split("-").map(Number);
    const lastDay = new Date(toYear, toMonthNum, 0).getDate();
    const toStr = `${toMonth}-${String(lastDay).padStart(2, "0")} 23:59:59.999`;

    // 1. Fetch Electricity analytics
    const elecResult = await getElectricityAnalytics("Cubicle_PLN_PM8000", `${fromMonth}-01`, `${toMonth}-${String(lastDay).padStart(2, "0")}`);
    const elecMonths = elecResult.summary.perMonthSummary;

    // 2. Fetch Water telemetry and calculate monthly consumption
    const pool = getPostgresPool();
    const waterRes = await pool.query(`
      SELECT t_stamp AS ts, water_m3::float AS value, id_device
      FROM water_telemetry
      WHERE t_stamp >= $1 AND t_stamp <= $2
      ORDER BY id_device, t_stamp ASC
    `, [fromStr, toStr]);

    const waterMonthlyMap = new Map<string, number>();
    const recordsByDevice = new Map<string, { ts: Date; value: number }[]>();
    for (const r of waterRes.rows) {
      if (!recordsByDevice.has(r.id_device)) {
        recordsByDevice.set(r.id_device, []);
      }
      recordsByDevice.get(r.id_device)!.push({ ts: r.ts, value: r.value });
    }

    for (const [_, devRecords] of recordsByDevice) {
      for (let i = 1; i < devRecords.length; i++) {
        const prev = devRecords[i - 1];
        const curr = devRecords[i];
        let diff = curr.value - prev.value;
        if (diff < 0) diff = 0;

        // WIB timezone month string (GMT+7)
        const wibTime = new Date(prev.ts.getTime() + 7 * 60 * 60 * 1000);
        const y = wibTime.getUTCFullYear();
        const m = String(wibTime.getUTCMonth() + 1).padStart(2, "0");
        const monthStr = `${y}-${m}`;

        waterMonthlyMap.set(monthStr, (waterMonthlyMap.get(monthStr) || 0) + diff);
      }
    }

    // 3. Build monthly bills
    const startYear = parseInt(fromMonth.split("-")[0]);
    const startM = parseInt(fromMonth.split("-")[1]);
    const endYear = parseInt(toMonth.split("-")[0]);
    const endM = parseInt(toMonth.split("-")[1]);

    const bills = [];
    const currentCursor = new Date(startYear, startM - 1, 1);
    const endCursor = new Date(endYear, endM - 1, 1);

    while (currentCursor <= endCursor) {
      const y = currentCursor.getFullYear();
      const m = String(currentCursor.getMonth() + 1).padStart(2, "0");
      const monthKey = `${y}-${m}`;

      // Electricity
      const elecMatch = elecMonths.find(e => e.month === monthKey);
      const elecKwh = elecMatch ? elecMatch.totalKwh : 0;
      const elecCost = elecMatch ? elecMatch.totalCost : 0;

      // Water
      const waterM3 = waterMonthlyMap.get(monthKey) || 0;
      const waterCost = calculateWaterCost(waterM3, waterConfig);

      // Gas (USD -> IDR locked permanently per historical month using that month's real historical USD/IDR rate!)
      const gasSm3 = elecKwh / 7;
      const { rate: monthUsdIdrRate, isPastMonth } = await getUsdIdrRateForMonth(monthKey);
      const rawGasCostUsd = computeGasMmbtu(gasSm3, gasGhvBtuScf) * gasUsdMmbtu;
      const rawGasCostIdr = rawGasCostUsd * monthUsdIdrRate;

      const gasSnap = await getOrLockUsdCostSnapshot({
        periodType: "month",
        periodKey: monthKey,
        utilityType: "gas_billing",
        deviceId: "ALL",
        consumptionQty: gasSm3,
        consumptionUnit: "Sm3",
        usdUnitRate: gasUsdMmbtu,
        usdIdrRate: monthUsdIdrRate,
        costUsd: rawGasCostUsd,
        costIdr: rawGasCostIdr,
        isPastPeriod: isPastMonth
      });

      const gasCostUsd = gasSnap.costUsd;
      const gasCostIdr = gasSnap.costIdr;
      const totalCost = elecCost + waterCost + gasCostIdr;

      bills.push({
        month: monthKey,
        electricity: { kwh: Number(elecKwh.toFixed(0)), cost: Number(elecCost.toFixed(0)) },
        water: { m3: Number(waterM3.toFixed(1)), cost: Number(waterCost.toFixed(0)) },
        gas: {
          sm3: Number(gasSm3.toFixed(1)),
          cost: Number(gasCostIdr.toFixed(0)),
          costUsd: Number(gasCostUsd.toFixed(2)),
          usdIdrRate: Number(gasSnap.usdIdrRate.toFixed(2)),
          usdUnitRate: Number(gasSnap.usdUnitRate.toFixed(2)),
          rateLocked: gasSnap.isLocked
        },
        totalCost: Number(totalCost.toFixed(0))
      });

      currentCursor.setMonth(currentCursor.getMonth() + 1);
    }

    // 4. Calculate yearly accumulations
    const yearlyMap = new Map<number, { electricity: number; water: number; gas: number; total: number }>();
    for (const bill of bills) {
      const year = parseInt(bill.month.split("-")[0]);
      if (!yearlyMap.has(year)) {
        yearlyMap.set(year, { electricity: 0, water: 0, gas: 0, total: 0 });
      }
      const accum = yearlyMap.get(year)!;
      accum.electricity += bill.electricity.cost;
      accum.water += bill.water.cost;
      accum.gas += bill.gas.cost;
      accum.total += bill.totalCost;
    }

    const yearlyAccumulations = Array.from(yearlyMap.entries()).map(([year, values]) => ({
      year,
      electricityCost: values.electricity,
      waterCost: values.water,
      gasCost: values.gas,
      totalCost: values.total
    })).sort((a, b) => a.year - b.year);

    res.json({
      data: {
        bills: bills.reverse(), // latest first
        yearlyAccumulations
      }
    });

  } catch (err) {
    next(err);
  }
};

const pmLatestDbFallbackCache = new Map<string, { rows: any[]; expiresAt: number }>();

export const getPowerMetersLatestHandler = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const group = ((req.query.group as string) || "ew23").toLowerCase();
    const live = getLatestEwLiveRecords(group);
    const pool = getPostgresPool();
    const now = Date.now();

    let dbRows: any[];
    const cachedDb = pmLatestDbFallbackCache.get(group);
    if (cachedDb && cachedDb.expiresAt > now) {
      dbRows = cachedDb.rows;
    } else {
      const dbRes = await pool.query(`
        WITH combined AS (
          SELECT * FROM electric_pm_telemetry_minute WHERE ($1 = 'all' OR LOWER(group_id) = $1)
          UNION ALL
          SELECT * FROM electric_pm_telemetry WHERE ($1 = 'all' OR LOWER(group_id) = $1)
        )
        SELECT DISTINCT ON (pm_id) *
        FROM combined
        ORDER BY pm_id, t_stamp DESC
      `, [group]);
      dbRows = dbRes.rows;
      pmLatestDbFallbackCache.set(group, { rows: dbRows, expiresAt: now + 30000 });
    }

    let data = [...dbRows];
    if (live && live.length > 0) {
      const mergedMap = new Map<string, any>();
      for (const row of data) {
        if (row?.pm_id) mergedMap.set(String(row.pm_id).toUpperCase(), row);
      }
      for (const liveRow of live) {
        if (liveRow?.pm_id) mergedMap.set(String(liveRow.pm_id).toUpperCase(), liveRow);
      }
      data = Array.from(mergedMap.values());
    }

    // For ew23 or all, ensure the 3 incoming cubicles (PLN, WF1, WF2) are included if not present in the PM array
    if (group === "ew23" || group === "all") {
      const existingPmIds = new Set(data.map((r: any) => String(r.pm_id).toUpperCase()));

      // 1. Incoming Cubicle PLN
      if (!existingPmIds.has("PM410") && !existingPmIds.has("PM8000") && !existingPmIds.has("CUBICLE_PLN_PM8000")) {
        try {
          let plnRes = await pool.query(`SELECT * FROM electric_pln_telemetry_minute ORDER BY t_stamp DESC LIMIT 1`);
          if (plnRes.rows.length === 0) {
            plnRes = await pool.query(`SELECT * FROM electric_pln_telemetry ORDER BY t_stamp DESC LIMIT 1`);
          }
          if (plnRes.rows.length > 0) {
            const pln = plnRes.rows[0];
            const isPlnOnline = pln.status_pm8000 !== null ? !!pln.status_pm8000 : true;
            data.push({
              id: 410,
              t_stamp: pln.t_stamp,
              group_id: "ew23",
              pm_id: "PM410",
              status: pln.status_pm8000 !== null ? !!pln.status_pm8000 : true,
              volt_ab: pln.volt_ab !== null && pln.volt_ab !== undefined ? Number(pln.volt_ab) : null,
              volt_bc: pln.volt_bc !== null && pln.volt_bc !== undefined ? Number(pln.volt_bc) : null,
              volt_ca: pln.volt_ca !== null && pln.volt_ca !== undefined ? Number(pln.volt_ca) : null,
              volt_ll: pln.volt_ll !== null && pln.volt_ll !== undefined ? Number(pln.volt_ll) : null,
              current_a: pln.current_a !== null && pln.current_a !== undefined ? Number(pln.current_a) : null,
              current_b: pln.current_b !== null && pln.current_b !== undefined ? Number(pln.current_b) : null,
              current_c: pln.current_c !== null && pln.current_c !== undefined ? Number(pln.current_c) : null,
              frequency: pln.frequency !== null && pln.frequency !== undefined ? Number(pln.frequency) : null,
              active_power_total: pln.active_power !== null && pln.active_power !== undefined ? (Math.abs(Number(pln.active_power)) > 10000 ? Number(pln.active_power) / 1000.0 : Number(pln.active_power)) : null,
              reactive_power_total: pln.reactive_power_total !== null && pln.reactive_power_total !== undefined ? (Math.abs(Number(pln.reactive_power_total)) > 10000 ? Number(pln.reactive_power_total) / 1000.0 : Number(pln.reactive_power_total)) : null,
              apparent_power_total: pln.apparent_power_total !== null && pln.apparent_power_total !== undefined ? (Math.abs(Number(pln.apparent_power_total)) > 10000 ? Number(pln.apparent_power_total) / 1000.0 : Number(pln.apparent_power_total)) : null,
              power_factor: pln.power_factor !== null && pln.power_factor !== undefined ? Math.abs(Number(pln.power_factor)) : null,
              voltage_unbalance: pln.voltage_unbalance !== null && pln.voltage_unbalance !== undefined ? Number(pln.voltage_unbalance) : null,
              current_unbalance: pln.current_unbalance !== null && pln.current_unbalance !== undefined ? Number(pln.current_unbalance) : null,
              thd_volt_a: pln.thd_volt_a !== null && pln.thd_volt_a !== undefined ? Number(pln.thd_volt_a) : null,
              thd_volt_b: pln.thd_volt_b !== null && pln.thd_volt_b !== undefined ? Number(pln.thd_volt_b) : null,
              thd_volt_c: pln.thd_volt_c !== null && pln.thd_volt_c !== undefined ? Number(pln.thd_volt_c) : null,
              thd_current_a: pln.thd_current_a !== null && pln.thd_current_a !== undefined ? Number(pln.thd_current_a) : null,
              thd_current_b: pln.thd_current_b !== null && pln.thd_current_b !== undefined ? Number(pln.thd_current_b) : null,
              thd_current_c: pln.thd_current_c !== null && pln.thd_current_c !== undefined ? Number(pln.thd_current_c) : null,
              active_energy: pln.active_energy !== null && pln.active_energy !== undefined ? Number(pln.active_energy) : null
            });
          }
        } catch {}
      }

      // 2. Incoming Cubicle WF1
      if (!existingPmIds.has("PM411") && !existingPmIds.has("PM5560") && !existingPmIds.has("PM5560_WF1") && !existingPmIds.has("FEEDER_WF1_PM5560")) {
        try {
          const wf1Res = await pool.query(`
            SELECT * FROM (
              SELECT * FROM electric_wf1_telemetry_minute
              UNION ALL
              SELECT * FROM electric_wf1_telemetry
            ) combined
            ORDER BY t_stamp DESC LIMIT 1
          `);
          if (wf1Res.rows.length > 0) {
            const wf1 = wf1Res.rows[0];
            const isWf1Online = wf1.status_pm5500 !== null ? !!wf1.status_pm5500 : true;
            data.push({
              id: 411,
              t_stamp: wf1.t_stamp,
              group_id: "ew23",
              pm_id: "PM411",
              status: wf1.status_pm5500 !== null ? !!wf1.status_pm5500 : true,
              volt_ab: wf1.volt_ab !== null && wf1.volt_ab !== undefined ? Number(wf1.volt_ab) : null,
              volt_bc: wf1.volt_bc !== null && wf1.volt_bc !== undefined ? Number(wf1.volt_bc) : null,
              volt_ca: wf1.volt_ca !== null && wf1.volt_ca !== undefined ? Number(wf1.volt_ca) : null,
              volt_ll: wf1.volt_ll !== null && wf1.volt_ll !== undefined ? Number(wf1.volt_ll) : null,
              current_a: wf1.current_a !== null && wf1.current_a !== undefined ? Number(wf1.current_a) : null,
              current_b: wf1.current_b !== null && wf1.current_b !== undefined ? Number(wf1.current_b) : null,
              current_c: wf1.current_c !== null && wf1.current_c !== undefined ? Number(wf1.current_c) : null,
              frequency: wf1.frequency !== null && wf1.frequency !== undefined ? Number(wf1.frequency) : null,
              active_power_total: wf1.active_power_total !== null && wf1.active_power_total !== undefined ? Number(wf1.active_power_total) : null,
              reactive_power_total: wf1.reactive_power_total !== null && wf1.reactive_power_total !== undefined ? Number(wf1.reactive_power_total) : null,
              apparent_power_total: wf1.apparent_power_total !== null && wf1.apparent_power_total !== undefined ? Number(wf1.apparent_power_total) : null,
              power_factor: wf1.power_factor !== null && wf1.power_factor !== undefined ? Math.abs(Number(wf1.power_factor)) : null,
              voltage_unbalance: wf1.voltage_unbalance !== null && wf1.voltage_unbalance !== undefined ? Number(wf1.voltage_unbalance) : null,
              current_unbalance: wf1.current_unbalance !== null && wf1.current_unbalance !== undefined ? Number(wf1.current_unbalance) : null,
              thd_volt_a: wf1.thd_volt_a !== null && wf1.thd_volt_a !== undefined ? Number(wf1.thd_volt_a) : null,
              thd_volt_b: wf1.thd_volt_b !== null && wf1.thd_volt_b !== undefined ? Number(wf1.thd_volt_b) : null,
              thd_volt_c: wf1.thd_volt_c !== null && wf1.thd_volt_c !== undefined ? Number(wf1.thd_volt_c) : null,
              thd_current_a: wf1.thd_current_a !== null && wf1.thd_current_a !== undefined ? Number(wf1.thd_current_a) : null,
              thd_current_b: wf1.thd_current_b !== null && wf1.thd_current_b !== undefined ? Number(wf1.thd_current_b) : null,
              thd_current_c: wf1.thd_current_c !== null && wf1.thd_current_c !== undefined ? Number(wf1.thd_current_c) : null,
              active_energy: wf1.active_energy !== null && wf1.active_energy !== undefined ? Number(wf1.active_energy) : null
            });
          }
        } catch {}
      }

      // 3. Incoming Cubicle WF2
      if (!existingPmIds.has("PM412") && !existingPmIds.has("PM5560_WF2") && !existingPmIds.has("PM5500") && !existingPmIds.has("FEEDER_WF2_PM5500")) {
        try {
          const wf2Res = await pool.query(`
            SELECT * FROM (
              SELECT * FROM electric_wf2_telemetry_minute
              UNION ALL
              SELECT * FROM electric_wf2_telemetry
            ) combined
            ORDER BY t_stamp DESC LIMIT 1
          `);
          if (wf2Res.rows.length > 0) {
            const wf2 = wf2Res.rows[0];
            const isWf2Online = wf2.status_pm5500 !== null ? !!wf2.status_pm5500 : true;
            data.push({
              id: 412,
              t_stamp: wf2.t_stamp,
              group_id: "ew23",
              pm_id: "PM412",
              status: wf2.status_pm5500 !== null ? !!wf2.status_pm5500 : true,
              volt_ab: wf2.volt_ab !== null && wf2.volt_ab !== undefined ? Number(wf2.volt_ab) : null,
              volt_bc: wf2.volt_bc !== null && wf2.volt_bc !== undefined ? Number(wf2.volt_bc) : null,
              volt_ca: wf2.volt_ca !== null && wf2.volt_ca !== undefined ? Number(wf2.volt_ca) : null,
              volt_ll: wf2.volt_ll !== null && wf2.volt_ll !== undefined ? Number(wf2.volt_ll) : null,
              current_a: wf2.current_a !== null && wf2.current_a !== undefined ? Number(wf2.current_a) : null,
              current_b: wf2.current_b !== null && wf2.current_b !== undefined ? Number(wf2.current_b) : null,
              current_c: wf2.current_c !== null && wf2.current_c !== undefined ? Number(wf2.current_c) : null,
              frequency: wf2.frequency !== null && wf2.frequency !== undefined ? Number(wf2.frequency) : null,
              active_power_total: wf2.active_power_total !== null && wf2.active_power_total !== undefined ? Number(wf2.active_power_total) : null,
              reactive_power_total: wf2.reactive_power_total !== null && wf2.reactive_power_total !== undefined ? Number(wf2.reactive_power_total) : null,
              apparent_power_total: wf2.apparent_power_total !== null && wf2.apparent_power_total !== undefined ? Number(wf2.apparent_power_total) : null,
              power_factor: wf2.power_factor !== null && wf2.power_factor !== undefined ? Math.abs(Number(wf2.power_factor)) : null,
              voltage_unbalance: wf2.voltage_unbalance !== null && wf2.voltage_unbalance !== undefined ? Number(wf2.voltage_unbalance) : null,
              current_unbalance: wf2.current_unbalance !== null && wf2.current_unbalance !== undefined ? Number(wf2.current_unbalance) : null,
              thd_volt_a: wf2.thd_volt_a !== null && wf2.thd_volt_a !== undefined ? Number(wf2.thd_volt_a) : null,
              thd_volt_b: wf2.thd_volt_b !== null && wf2.thd_volt_b !== undefined ? Number(wf2.thd_volt_b) : null,
              thd_volt_c: wf2.thd_volt_c !== null && wf2.thd_volt_c !== undefined ? Number(wf2.thd_volt_c) : null,
              thd_current_a: wf2.thd_current_a !== null && wf2.thd_current_a !== undefined ? Number(wf2.thd_current_a) : null,
              thd_current_b: wf2.thd_current_b !== null && wf2.thd_current_b !== undefined ? Number(wf2.thd_current_b) : null,
              thd_current_c: wf2.thd_current_c !== null && wf2.thd_current_c !== undefined ? Number(wf2.thd_current_c) : null,
              active_energy: wf2.active_energy !== null && wf2.active_energy !== undefined ? Number(wf2.active_energy) : null
            });
          }
        } catch {}
      }
    }
    // Overlay 1-second real-time in-memory records from Ignition API polling so 1s HTTP requests always get live data
    const liveRecords = getLatestEwGroupTelemetry(group);
    if (liveRecords.length > 0) {
      const mergedMap = new Map<string, any>();
      for (const row of data) {
        if (row?.pm_id) {
          mergedMap.set(String(row.pm_id).toUpperCase().trim(), row);
        }
      }
      for (const liveRec of liveRecords) {
        if (!liveRec?.pm_id) continue;
        const upId = String(liveRec.pm_id).toUpperCase().trim();
        const existing = mergedMap.get(upId);
        // If live record has real measurements or no existing DB row, overlay live values
        const hasLiveMeasure =
          liveRec.volt_ab !== null ||
          liveRec.volt_ll !== null ||
          liveRec.active_power_total !== null ||
          liveRec.current_a !== null ||
          liveRec.active_energy !== null;
        if (hasLiveMeasure || !existing) {
          mergedMap.set(upId, existing ? { ...existing, ...liveRec } : liveRec);
        }
      }
      data = Array.from(mergedMap.values());
    }
    const pmOrder: Record<string, number> = {
      PM318: 10, PM319: 20, PM320: 30, PM321: 40, PM322: 50,
      PM323: 60, PM324: 70, PM325: 80, PM327: 90, PM337: 100,
      PM201: 201, PM202: 202, PM203: 203, PM205: 205, PM206: 206,
      PM207: 207, PM208: 208, PM209: 209, PM210: 210, PM211: 211,
      PM212: 212, PM213: 213, PM214: 214, PM215: 215, PM226: 226,
      PM229: 229, PM271: 271, PM272: 272, PM273: 273, PM274: 274,
      PM288: 288, PM291: 291, PM292: 292, PM293: 293,
      PM410: 410, PM8000: 410, CUBICLE_PLN_PM8000: 410,
      PM411: 411, PM5560: 411, PM5560_WF1: 411, FEEDER_WF1_PM5560: 411,
      PM412: 412, PM5560_WF2: 412, PM5500: 412, FEEDER_WF2_PM5500: 412
    };
    data.sort((a: any, b: any) => {
      const normA = String(a.pm_id).toUpperCase().trim();
      const normB = String(b.pm_id).toUpperCase().trim();
      const idxA = pmOrder[normA] ?? (parseInt(normA.replace(/\D/g, "") || "9999", 10) + 1000);
      const idxB = pmOrder[normB] ?? (parseInt(normB.replace(/\D/g, "") || "9999", 10) + 1000);
      return idxA - idxB;
    });

    res.json({ data });
  } catch (err) {
    next(err);
  }
};

export const getPowerMeterHistoryHandler = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    let rawPmId = (req.params.pmId || "").toUpperCase().trim();
    const trafoAliasMap: Record<string, string> = {
      "MDP-1.1": "PM139",
      "F1-MDP-1.1": "PM139",
      "F1_MDP11": "PM139",
      "MDP-1.2": "PM136",
      "F1-MDP-1.2": "PM136",
      "F1_MDP12": "PM136",
      "MDP-2": "PM135",
      "F1-MDP-2": "PM135",
      "F1_MDP2": "PM135",
      "MDP-3": "PM133",
      "F1-MDP-3": "PM133",
      "F1_MDP3": "PM133",
      "PUTR-1": "PM201",
      "F2-PUTR-1": "PM201",
      "F2_PUTR1": "PM201",
      "PUTR-2": "PM202",
      "F2-PUTR-2": "PM202",
      "F2_PUTR2": "PM202",
      "PUTR-NEW": "PM327",
      "F2-PUTR-NEW": "PM327",
      "F2_PUTRNEW": "PM327",
    };
    const pmId = trafoAliasMap[rawPmId] || rawPmId;
    const syncedNow = getSyncedNow();
    const wibNow = getWibDateTime(syncedNow);
    const todayWibStr = wibNow.dateStr;
    const targetDate = (req.query.date as string) || todayWibStr;
    const isToday = targetDate === todayWibStr;

    // Use client's local laptop hour if provided, else default to server's Jakarta hour
    const clientHour = req.query.hour !== undefined ? parseInt(req.query.hour as string, 10) : undefined;
    const currentHour = isToday
      ? (Number.isInteger(clientHour) && clientHour! >= 0 && clientHour! <= 23 ? clientHour! : wibNow.hour)
      : 23;

    const pool = getPostgresPool();
    const isRolling = req.query.rolling === "true";
    if (isRolling) {
      let target3sPmId = pmId.toUpperCase();
      if (target3sPmId === "PM8000" || target3sPmId === "CUBICLE_PLN_PM8000") target3sPmId = "PM410";
      if (target3sPmId === "PM5560" || target3sPmId === "PM5560_WF1" || target3sPmId === "FEEDER_WF1_PM5560") target3sPmId = "PM411";
      if (target3sPmId === "PM5560_WF2" || target3sPmId === "PM5500" || target3sPmId === "FEEDER_WF2_PM5500") target3sPmId = "PM412";

      // Bound upper timestamp strictly to real current WIB time (never allow future timestamps from clock-skewed servers)
      const clientTsParam = Number(req.query._t);
      const effectiveNowMs =
        Number.isFinite(clientTsParam) && Math.abs(clientTsParam - syncedNow.getTime()) < 300000
          ? Math.min(syncedNow.getTime(), clientTsParam)
          : syncedNow.getTime();
      const maxWibStr = getWibDateTime(new Date(effectiveNowMs)).tStampStr;
      const minWibStr = getWibDateTime(new Date(effectiveNowMs - 24 * 3600 * 1000)).tStampStr;

      const rollingDbRes = await pool.query(`
        SELECT
          to_char(t_stamp, 'HH24:MI:SS') as time,
          to_char(t_stamp, 'HH24:MI:SS') as label,
          (extract(epoch from (t_stamp AT TIME ZONE 'Asia/Jakarta')) * 1000)::bigint as ts,
          extract(hour from t_stamp)::int as hour,
          status,
          volt_ab::numeric(12,2) as volt_ab,
          volt_bc::numeric(12,2) as volt_bc,
          volt_ca::numeric(12,2) as volt_ca,
          volt_an::numeric(12,2) as volt_rn,
          volt_bn::numeric(12,2) as volt_sn,
          volt_cn::numeric(12,2) as volt_tn,
          volt_ln::numeric(12,2) as volt_ln,
          active_power_total::numeric(12,2) as active_power_total,
          current_a::numeric(12,2) as current_a,
          current_b::numeric(12,2) as current_b,
          current_c::numeric(12,2) as current_c,
          NULL::numeric(12,2) as current_total,
          power_factor::numeric(12,3) as power_factor,
          t_stamp
        FROM electric_trafo_rolling_3s
        WHERE UPPER(pm_id) = $1
          AND t_stamp >= $2::timestamp
          AND t_stamp <= $3::timestamp
          AND status IS NOT FALSE
          AND (volt_ab IS NULL OR volt_ab > 50)
          AND (volt_bc IS NULL OR volt_bc > 50)
          AND (volt_ca IS NULL OR volt_ca > 50)
        ORDER BY t_stamp ASC
      `, [target3sPmId, minWibStr, maxWibStr]);

      if (req.query.compact === "true") {
        const tuples = rollingDbRes.rows
          .filter((r: any) => r.status !== false
            && (r.volt_ab === null || Number(r.volt_ab) > 50)
            && (r.volt_bc === null || Number(r.volt_bc) > 50)
            && (r.volt_ca === null || Number(r.volt_ca) > 50))
          .map((r: any) => [
            Number(r.ts),
            r.volt_ab !== null ? Number(r.volt_ab) : 0,
            r.volt_bc !== null ? Number(r.volt_bc) : 0,
            r.volt_ca !== null ? Number(r.volt_ca) : 0,
            r.active_power_total !== null ? Number(r.active_power_total) : 0,
            r.current_a !== null ? Number(r.current_a) : 0,
            r.current_b !== null ? Number(r.current_b) : 0,
            r.current_c !== null ? Number(r.current_c) : 0,
            r.volt_rn !== null && r.volt_rn !== undefined ? Number(r.volt_rn) : null,
            r.volt_sn !== null && r.volt_sn !== undefined ? Number(r.volt_sn) : null,
            r.volt_tn !== null && r.volt_tn !== undefined ? Number(r.volt_tn) : null,
            r.volt_ln !== null && r.volt_ln !== undefined ? Number(r.volt_ln) : null
          ]);
        return res.json({
          targetDate,
          currentHour,
          rolling: true,
          compact: true,
          tuples
        });
      }

      return res.json({
        targetDate,
        currentHour,
        rolling: true,
        data: rollingDbRes.rows
      });
    }

    // Minute-resolution history from electric_pm_telemetry_minute (supports rolling ?hours=1..48 or full day ?date=YYYY-MM-DD)
    if (String(req.query.resolution || "").toLowerCase() === "minute") {
      const hoursParam = req.query.hours !== undefined ? Number(req.query.hours) : NaN;
      const useRollingHours = Number.isFinite(hoursParam) && hoursParam > 0 && hoursParam <= 48;

      const clientTsParam = Number(req.query._t);
      const effectiveNowMs =
        Number.isFinite(clientTsParam) && Math.abs(clientTsParam - syncedNow.getTime()) < 300000
          ? Math.min(syncedNow.getTime(), clientTsParam)
          : syncedNow.getTime();
      const maxWibStr = useRollingHours
        ? getWibDateTime(new Date(effectiveNowMs)).tStampStr
        : `${targetDate} 23:59:59`;
      const minWibStr = useRollingHours
        ? getWibDateTime(new Date(effectiveNowMs - hoursParam * 3600 * 1000)).tStampStr
        : `${targetDate} 00:00:00`;

      const minuteDbRes = await pool.query(`
        SELECT
          to_char(t_stamp, 'YYYY-MM-DD') as date,
          to_char(t_stamp, 'HH24:MI') as label,
          (extract(epoch from (t_stamp AT TIME ZONE 'Asia/Jakarta')) * 1000)::bigint as ts,
          volt_ab::numeric(10,2) as volt_ab,
          volt_bc::numeric(10,2) as volt_bc,
          volt_ca::numeric(10,2) as volt_ca,
          volt_an::numeric(10,2) as volt_rn,
          volt_bn::numeric(10,2) as volt_sn,
          volt_cn::numeric(10,2) as volt_tn,
          active_power_total::numeric(10,2) as active_power_total
        FROM electric_pm_telemetry_minute
        WHERE pm_id = $1
          AND t_stamp >= $2::timestamp
          AND t_stamp <= $3::timestamp
          AND status IS NOT FALSE
        ORDER BY t_stamp ASC
      `, [pmId, minWibStr, maxWibStr]);

      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      return res.json({
        targetDate,
        currentHour,
        resolution: "minute",
        hours: useRollingHours ? hoursParam : null,
        data: minuteDbRes.rows
      });
    }

    let dbRes;

    // Handle Incoming Cubicles (PLN, WF1, WF2)
    if (pmId === "PM410" || pmId === "PM8000" || pmId === "CUBICLE_PLN_PM8000") {
      dbRes = await pool.query(`
        WITH pln_hourly AS (
          SELECT 
            EXTRACT(HOUR FROM t_stamp)::int as hour,
            AVG(active_power)::numeric(12,2) as active_power_total,
            AVG(current_a)::numeric(12,2) as current_a,
            AVG(current_b)::numeric(12,2) as current_b,
            AVG(current_c)::numeric(12,2) as current_c,
            NULL::numeric(12,2) as current_total,
            AVG(volt_ab)::numeric(12,2) as volt_ab,
            AVG(volt_bc)::numeric(12,2) as volt_bc,
            AVG(volt_ca)::numeric(12,2) as volt_ca,
            AVG(volt_an)::numeric(12,2) as volt_rn,
            AVG(volt_bn)::numeric(12,2) as volt_sn,
            AVG(volt_cn)::numeric(12,2) as volt_tn,
            AVG(volt_ln)::numeric(12,2) as volt_ln,
            AVG(power_factor)::numeric(12,3) as power_factor,
            MAX(active_energy)::numeric(14,2) as active_energy,
            MAX(t_stamp) as t_stamp
          FROM electric_pln_telemetry
          WHERE DATE(t_stamp) = $1::date
          GROUP BY EXTRACT(HOUR FROM t_stamp)
        ),
        pln_minute AS (
          SELECT 
            EXTRACT(HOUR FROM t_stamp)::int as hour,
            AVG(active_power)::numeric(12,2) as active_power_total,
            AVG(current_a)::numeric(12,2) as current_a,
            AVG(current_b)::numeric(12,2) as current_b,
            AVG(current_c)::numeric(12,2) as current_c,
            NULL::numeric(12,2) as current_total,
            AVG(volt_ab)::numeric(12,2) as volt_ab,
            AVG(volt_bc)::numeric(12,2) as volt_bc,
            AVG(volt_ca)::numeric(12,2) as volt_ca,
            AVG(volt_an)::numeric(12,2) as volt_rn,
            AVG(volt_bn)::numeric(12,2) as volt_sn,
            AVG(volt_cn)::numeric(12,2) as volt_tn,
            AVG(volt_ln)::numeric(12,2) as volt_ln,
            AVG(power_factor)::numeric(12,3) as power_factor,
            MAX(active_energy)::numeric(14,2) as active_energy,
            MAX(t_stamp) as t_stamp
          FROM electric_pln_telemetry_minute
          WHERE DATE(t_stamp) = $1::date
          GROUP BY EXTRACT(HOUR FROM t_stamp)
        )
        SELECT 
          s.hour,
          to_char(s.hour, 'FM00') || ':00' as label,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.active_power_total, h.active_power_total)
            ELSE COALESCE(h.active_power_total, m.active_power_total)
          END as active_power_total,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.current_a, h.current_a)
            ELSE COALESCE(h.current_a, m.current_a)
          END as current_a,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.current_b, h.current_b)
            ELSE COALESCE(h.current_b, m.current_b)
          END as current_b,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.current_c, h.current_c)
            ELSE COALESCE(h.current_c, m.current_c)
          END as current_c,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.current_total, h.current_total)
            ELSE COALESCE(h.current_total, m.current_total)
          END as current_total,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.volt_ab, h.volt_ab)
            ELSE COALESCE(h.volt_ab, m.volt_ab)
          END as volt_ab,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.volt_bc, h.volt_bc)
            ELSE COALESCE(h.volt_bc, m.volt_bc)
          END as volt_bc,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.volt_ca, h.volt_ca)
            ELSE COALESCE(h.volt_ca, m.volt_ca)
          END as volt_ca,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.volt_rn, h.volt_rn)
            ELSE COALESCE(h.volt_rn, m.volt_rn)
          END as volt_rn,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.volt_sn, h.volt_sn)
            ELSE COALESCE(h.volt_sn, m.volt_sn)
          END as volt_sn,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.volt_tn, h.volt_tn)
            ELSE COALESCE(h.volt_tn, m.volt_tn)
          END as volt_tn,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.power_factor, h.power_factor)
            ELSE COALESCE(h.power_factor, m.power_factor)
          END as power_factor,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.active_energy, h.active_energy)
            ELSE COALESCE(h.active_energy, m.active_energy)
          END as active_energy,
          CASE 
            WHEN s.hour > $2 THEN NULL
            ELSE COALESCE(m.t_stamp, h.t_stamp)
          END as t_stamp
        FROM generate_series(0, 23) as s(hour)
        LEFT JOIN pln_hourly h ON h.hour = s.hour
        LEFT JOIN pln_minute m ON m.hour = s.hour
        ORDER BY s.hour ASC;
      `, [targetDate, currentHour]);
    } else if (pmId === "PM411" || pmId === "PM5560" || pmId === "PM5560_WF1" || pmId === "FEEDER_WF1_PM5560") {
      dbRes = await pool.query(`
        WITH wf1_hourly AS (
          SELECT 
            EXTRACT(HOUR FROM t_stamp)::int as hour,
            AVG(active_power_total)::numeric(12,2) as active_power_total,
            AVG(current_a)::numeric(12,2) as current_a,
            AVG(current_b)::numeric(12,2) as current_b,
            AVG(current_c)::numeric(12,2) as current_c,
            NULL::numeric(12,2) as current_total,
            AVG(volt_ab)::numeric(12,2) as volt_ab,
            AVG(volt_bc)::numeric(12,2) as volt_bc,
            AVG(volt_ca)::numeric(12,2) as volt_ca,
            AVG(volt_an)::numeric(12,2) as volt_rn,
            AVG(volt_bn)::numeric(12,2) as volt_sn,
            AVG(volt_cn)::numeric(12,2) as volt_tn,
            AVG(volt_ln)::numeric(12,2) as volt_ln,
            AVG(power_factor)::numeric(12,3) as power_factor,
            MAX(active_energy)::numeric(14,2) as active_energy,
            MAX(t_stamp) as t_stamp
          FROM electric_wf1_telemetry
          WHERE DATE(t_stamp) = $1::date
          GROUP BY EXTRACT(HOUR FROM t_stamp)
        ),
        wf1_minute AS (
          SELECT 
            EXTRACT(HOUR FROM t_stamp)::int as hour,
            AVG(active_power_total)::numeric(12,2) as active_power_total,
            AVG(current_a)::numeric(12,2) as current_a,
            AVG(current_b)::numeric(12,2) as current_b,
            AVG(current_c)::numeric(12,2) as current_c,
            NULL::numeric(12,2) as current_total,
            AVG(volt_ab)::numeric(12,2) as volt_ab,
            AVG(volt_bc)::numeric(12,2) as volt_bc,
            AVG(volt_ca)::numeric(12,2) as volt_ca,
            AVG(volt_an)::numeric(12,2) as volt_rn,
            AVG(volt_bn)::numeric(12,2) as volt_sn,
            AVG(volt_cn)::numeric(12,2) as volt_tn,
            AVG(volt_ln)::numeric(12,2) as volt_ln,
            AVG(power_factor)::numeric(12,3) as power_factor,
            MAX(active_energy)::numeric(14,2) as active_energy,
            MAX(t_stamp) as t_stamp
          FROM electric_wf1_telemetry_minute
          WHERE DATE(t_stamp) = $1::date
          GROUP BY EXTRACT(HOUR FROM t_stamp)
        )
        SELECT 
          s.hour,
          to_char(s.hour, 'FM00') || ':00' as label,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.active_power_total, h.active_power_total)
            ELSE COALESCE(h.active_power_total, m.active_power_total)
          END as active_power_total,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.current_a, h.current_a)
            ELSE COALESCE(h.current_a, m.current_a)
          END as current_a,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.current_b, h.current_b)
            ELSE COALESCE(h.current_b, m.current_b)
          END as current_b,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.current_c, h.current_c)
            ELSE COALESCE(h.current_c, m.current_c)
          END as current_c,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.current_total, h.current_total)
            ELSE COALESCE(h.current_total, m.current_total)
          END as current_total,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.volt_ab, h.volt_ab)
            ELSE COALESCE(h.volt_ab, m.volt_ab)
          END as volt_ab,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.volt_bc, h.volt_bc)
            ELSE COALESCE(h.volt_bc, m.volt_bc)
          END as volt_bc,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.volt_ca, h.volt_ca)
            ELSE COALESCE(h.volt_ca, m.volt_ca)
          END as volt_ca,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.volt_rn, h.volt_rn)
            ELSE COALESCE(h.volt_rn, m.volt_rn)
          END as volt_rn,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.volt_sn, h.volt_sn)
            ELSE COALESCE(h.volt_sn, m.volt_sn)
          END as volt_sn,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.volt_tn, h.volt_tn)
            ELSE COALESCE(h.volt_tn, m.volt_tn)
          END as volt_tn,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.power_factor, h.power_factor)
            ELSE COALESCE(h.power_factor, m.power_factor)
          END as power_factor,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.active_energy, h.active_energy)
            ELSE COALESCE(h.active_energy, m.active_energy)
          END as active_energy,
          CASE 
            WHEN s.hour > $2 THEN NULL
            ELSE COALESCE(m.t_stamp, h.t_stamp)
          END as t_stamp
        FROM generate_series(0, 23) as s(hour)
        LEFT JOIN wf1_hourly h ON h.hour = s.hour
        LEFT JOIN wf1_minute m ON m.hour = s.hour
        ORDER BY s.hour ASC;
      `, [targetDate, currentHour]);
    } else if (pmId === "PM412" || pmId === "PM5560_WF2" || pmId === "PM5500" || pmId === "FEEDER_WF2_PM5500") {
      dbRes = await pool.query(`
        WITH wf2_hourly AS (
          SELECT 
            EXTRACT(HOUR FROM t_stamp)::int as hour,
            AVG(active_power_total)::numeric(12,2) as active_power_total,
            AVG(current_a)::numeric(12,2) as current_a,
            AVG(current_b)::numeric(12,2) as current_b,
            AVG(current_c)::numeric(12,2) as current_c,
            NULL::numeric(12,2) as current_total,
            AVG(volt_ab)::numeric(12,2) as volt_ab,
            AVG(volt_bc)::numeric(12,2) as volt_bc,
            AVG(volt_ca)::numeric(12,2) as volt_ca,
            AVG(volt_an)::numeric(12,2) as volt_rn,
            AVG(volt_bn)::numeric(12,2) as volt_sn,
            AVG(volt_cn)::numeric(12,2) as volt_tn,
            AVG(volt_ln)::numeric(12,2) as volt_ln,
            AVG(power_factor)::numeric(12,3) as power_factor,
            MAX(active_energy)::numeric(14,2) as active_energy,
            MAX(t_stamp) as t_stamp
          FROM electric_wf2_telemetry
          WHERE DATE(t_stamp) = $1::date
          GROUP BY EXTRACT(HOUR FROM t_stamp)
        ),
        wf2_minute AS (
          SELECT 
            EXTRACT(HOUR FROM t_stamp)::int as hour,
            AVG(active_power_total)::numeric(12,2) as active_power_total,
            AVG(current_a)::numeric(12,2) as current_a,
            AVG(current_b)::numeric(12,2) as current_b,
            AVG(current_c)::numeric(12,2) as current_c,
            NULL::numeric(12,2) as current_total,
            AVG(volt_ab)::numeric(12,2) as volt_ab,
            AVG(volt_bc)::numeric(12,2) as volt_bc,
            AVG(volt_ca)::numeric(12,2) as volt_ca,
            AVG(volt_an)::numeric(12,2) as volt_rn,
            AVG(volt_bn)::numeric(12,2) as volt_sn,
            AVG(volt_cn)::numeric(12,2) as volt_tn,
            AVG(volt_ln)::numeric(12,2) as volt_ln,
            AVG(power_factor)::numeric(12,3) as power_factor,
            MAX(active_energy)::numeric(14,2) as active_energy,
            MAX(t_stamp) as t_stamp
          FROM electric_wf2_telemetry_minute
          WHERE DATE(t_stamp) = $1::date
          GROUP BY EXTRACT(HOUR FROM t_stamp)
        )
        SELECT 
          s.hour,
          to_char(s.hour, 'FM00') || ':00' as label,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.active_power_total, h.active_power_total)
            ELSE COALESCE(h.active_power_total, m.active_power_total)
          END as active_power_total,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.current_a, h.current_a)
            ELSE COALESCE(h.current_a, m.current_a)
          END as current_a,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.current_b, h.current_b)
            ELSE COALESCE(h.current_b, m.current_b)
          END as current_b,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.current_c, h.current_c)
            ELSE COALESCE(h.current_c, m.current_c)
          END as current_c,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.current_total, h.current_total)
            ELSE COALESCE(h.current_total, m.current_total)
          END as current_total,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.volt_ab, h.volt_ab)
            ELSE COALESCE(h.volt_ab, m.volt_ab)
          END as volt_ab,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.volt_bc, h.volt_bc)
            ELSE COALESCE(h.volt_bc, m.volt_bc)
          END as volt_bc,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.volt_ca, h.volt_ca)
            ELSE COALESCE(h.volt_ca, m.volt_ca)
          END as volt_ca,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.volt_rn, h.volt_rn)
            ELSE COALESCE(h.volt_rn, m.volt_rn)
          END as volt_rn,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.volt_sn, h.volt_sn)
            ELSE COALESCE(h.volt_sn, m.volt_sn)
          END as volt_sn,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.volt_tn, h.volt_tn)
            ELSE COALESCE(h.volt_tn, m.volt_tn)
          END as volt_tn,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.power_factor, h.power_factor)
            ELSE COALESCE(h.power_factor, m.power_factor)
          END as power_factor,
          CASE 
            WHEN s.hour > $2 THEN NULL
            WHEN s.hour = $2 THEN COALESCE(m.active_energy, h.active_energy)
            ELSE COALESCE(h.active_energy, m.active_energy)
          END as active_energy,
          CASE 
            WHEN s.hour > $2 THEN NULL
            ELSE COALESCE(m.t_stamp, h.t_stamp)
          END as t_stamp
        FROM generate_series(0, 23) as s(hour)
        LEFT JOIN wf2_hourly h ON h.hour = s.hour
        LEFT JOIN wf2_minute m ON m.hour = s.hour
        ORDER BY s.hour ASC;
      `, [targetDate, currentHour]);
    } else {
      // Standard Sub-Distribution PM meter (EW23, EW22, EW21)
      dbRes = await pool.query(`
        WITH pm_hourly AS (
          SELECT 
            EXTRACT(HOUR FROM t_stamp)::int as hour,
            AVG(active_power_total)::numeric(12,2) as active_power_total,
            AVG(current_a)::numeric(12,2) as current_a,
            AVG(current_b)::numeric(12,2) as current_b,
            AVG(current_c)::numeric(12,2) as current_c,
            NULL::numeric(12,2) as current_total,
            AVG(volt_ab)::numeric(12,2) as volt_ab,
            AVG(volt_bc)::numeric(12,2) as volt_bc,
            AVG(volt_ca)::numeric(12,2) as volt_ca,
            AVG(volt_an)::numeric(12,2) as volt_rn,
            AVG(volt_bn)::numeric(12,2) as volt_sn,
            AVG(volt_cn)::numeric(12,2) as volt_tn,
            AVG(volt_ln)::numeric(12,2) as volt_ln,
            AVG(power_factor)::numeric(12,3) as power_factor,
            MAX(active_energy)::numeric(14,2) as active_energy,
            MAX(t_stamp) as t_stamp
          FROM electric_pm_telemetry
          WHERE pm_id = $1
            AND t_stamp >= $2::date
            AND t_stamp < ($2::date + INTERVAL '1 day')
          GROUP BY EXTRACT(HOUR FROM t_stamp)
        ),
        pm_minute AS (
          SELECT 
            EXTRACT(HOUR FROM t_stamp)::int as hour,
            AVG(active_power_total)::numeric(12,2) as active_power_total,
            AVG(current_a)::numeric(12,2) as current_a,
            AVG(current_b)::numeric(12,2) as current_b,
            AVG(current_c)::numeric(12,2) as current_c,
            NULL::numeric(12,2) as current_total,
            AVG(volt_ab)::numeric(12,2) as volt_ab,
            AVG(volt_bc)::numeric(12,2) as volt_bc,
            AVG(volt_ca)::numeric(12,2) as volt_ca,
            AVG(volt_an)::numeric(12,2) as volt_rn,
            AVG(volt_bn)::numeric(12,2) as volt_sn,
            AVG(volt_cn)::numeric(12,2) as volt_tn,
            AVG(volt_ln)::numeric(12,2) as volt_ln,
            AVG(power_factor)::numeric(12,3) as power_factor,
            MAX(active_energy)::numeric(14,2) as active_energy,
            MAX(t_stamp) as t_stamp
          FROM electric_pm_telemetry_minute
          WHERE pm_id = $1
            AND t_stamp >= $2::date
            AND t_stamp < ($2::date + INTERVAL '1 day')
          GROUP BY EXTRACT(HOUR FROM t_stamp)
        )
        SELECT 
          s.hour,
          to_char(s.hour, 'FM00') || ':00' as label,
          CASE 
            WHEN s.hour > $3 THEN NULL
            WHEN s.hour = $3 THEN COALESCE(m.active_power_total, h.active_power_total)
            ELSE COALESCE(h.active_power_total, m.active_power_total)
          END as active_power_total,
          CASE 
            WHEN s.hour > $3 THEN NULL
            WHEN s.hour = $3 THEN COALESCE(m.current_a, h.current_a)
            ELSE COALESCE(h.current_a, m.current_a)
          END as current_a,
          CASE 
            WHEN s.hour > $3 THEN NULL
            WHEN s.hour = $3 THEN COALESCE(m.current_b, h.current_b)
            ELSE COALESCE(h.current_b, m.current_b)
          END as current_b,
          CASE 
            WHEN s.hour > $3 THEN NULL
            WHEN s.hour = $3 THEN COALESCE(m.current_c, h.current_c)
            ELSE COALESCE(h.current_c, m.current_c)
          END as current_c,
          CASE 
            WHEN s.hour > $3 THEN NULL
            WHEN s.hour = $3 THEN COALESCE(m.current_total, h.current_total)
            ELSE COALESCE(h.current_total, m.current_total)
          END as current_total,
          CASE 
            WHEN s.hour > $3 THEN NULL
            WHEN s.hour = $3 THEN COALESCE(m.volt_ab, h.volt_ab)
            ELSE COALESCE(h.volt_ab, m.volt_ab)
          END as volt_ab,
          CASE 
            WHEN s.hour > $3 THEN NULL
            WHEN s.hour = $3 THEN COALESCE(m.volt_bc, h.volt_bc)
            ELSE COALESCE(h.volt_bc, m.volt_bc)
          END as volt_bc,
          CASE 
            WHEN s.hour > $3 THEN NULL
            WHEN s.hour = $3 THEN COALESCE(m.volt_ca, h.volt_ca)
            ELSE COALESCE(h.volt_ca, m.volt_ca)
          END as volt_ca,
          CASE 
            WHEN s.hour > $3 THEN NULL
            WHEN s.hour = $3 THEN COALESCE(m.volt_rn, h.volt_rn)
            ELSE COALESCE(h.volt_rn, m.volt_rn)
          END as volt_rn,
          CASE 
            WHEN s.hour > $3 THEN NULL
            WHEN s.hour = $3 THEN COALESCE(m.volt_sn, h.volt_sn)
            ELSE COALESCE(h.volt_sn, m.volt_sn)
          END as volt_sn,
          CASE 
            WHEN s.hour > $3 THEN NULL
            WHEN s.hour = $3 THEN COALESCE(m.volt_tn, h.volt_tn)
            ELSE COALESCE(h.volt_tn, m.volt_tn)
          END as volt_tn,
          CASE 
            WHEN s.hour > $3 THEN NULL
            WHEN s.hour = $3 THEN COALESCE(m.power_factor, h.power_factor)
            ELSE COALESCE(h.power_factor, m.power_factor)
          END as power_factor,
          CASE 
            WHEN s.hour > $3 THEN NULL
            WHEN s.hour = $3 THEN COALESCE(m.active_energy, h.active_energy)
            ELSE COALESCE(h.active_energy, m.active_energy)
          END as active_energy,
          CASE 
            WHEN s.hour > $3 THEN NULL
            ELSE COALESCE(m.t_stamp, h.t_stamp)
          END as t_stamp
        FROM generate_series(0, 23) as s(hour)
        LEFT JOIN pm_hourly h ON h.hour = s.hour
        LEFT JOIN pm_minute m ON m.hour = s.hour
        ORDER BY s.hour ASC;
      `, [pmId, targetDate, currentHour]);
    }

    const rows = dbRes.rows;
    if (isToday) {
      let targetLivePmId = pmId.toUpperCase();
      if (targetLivePmId === "PM8000" || targetLivePmId === "CUBICLE_PLN_PM8000") targetLivePmId = "PM410";
      if (targetLivePmId === "PM5560" || targetLivePmId === "PM5560_WF1" || targetLivePmId === "FEEDER_WF1_PM5560") targetLivePmId = "PM411";
      if (targetLivePmId === "PM5560_WF2" || targetLivePmId === "PM5500" || targetLivePmId === "FEEDER_WF2_PM5500") targetLivePmId = "PM412";

      const liveAll = getLatestEwGroupTelemetry("all");
      const liveRec = liveAll.find((r) => String(r.pm_id || "").toUpperCase().trim() === targetLivePmId);
      if (liveRec) {
        const curSlot = rows.find((r: any) => Number(r.hour) === currentHour);
        if (curSlot) {
          if (liveRec.active_power_total !== null && liveRec.active_power_total !== undefined) {
            curSlot.active_power_total = Number(liveRec.active_power_total).toFixed(2);
          }
          if (liveRec.current_a !== null && liveRec.current_a !== undefined) {
            curSlot.current_a = Number(liveRec.current_a).toFixed(2);
          }
          if (liveRec.current_b !== null && liveRec.current_b !== undefined) {
            curSlot.current_b = Number(liveRec.current_b).toFixed(2);
          }
          if (liveRec.current_c !== null && liveRec.current_c !== undefined) {
            curSlot.current_c = Number(liveRec.current_c).toFixed(2);
          }
          if (liveRec.volt_ab !== null && liveRec.volt_ab !== undefined) {
            curSlot.volt_ab = Number(liveRec.volt_ab).toFixed(2);
          }
          if (liveRec.volt_bc !== null && liveRec.volt_bc !== undefined) {
            curSlot.volt_bc = Number(liveRec.volt_bc).toFixed(2);
          }
          if (liveRec.volt_ca !== null && liveRec.volt_ca !== undefined) {
            curSlot.volt_ca = Number(liveRec.volt_ca).toFixed(2);
          }
          if (liveRec.volt_an !== null && liveRec.volt_an !== undefined) {
            curSlot.volt_rn = Number(liveRec.volt_an).toFixed(2);
          }
          if (liveRec.volt_bn !== null && liveRec.volt_bn !== undefined) {
            curSlot.volt_sn = Number(liveRec.volt_bn).toFixed(2);
          }
          if (liveRec.volt_cn !== null && liveRec.volt_cn !== undefined) {
            curSlot.volt_tn = Number(liveRec.volt_cn).toFixed(2);
          }
          if (liveRec.power_factor !== null && liveRec.power_factor !== undefined) {
            curSlot.power_factor = Number(Math.abs(Number(liveRec.power_factor))).toFixed(3);
          }
          if (liveRec.active_energy !== null && liveRec.active_energy !== undefined) {
            curSlot.active_energy = Number(liveRec.active_energy).toFixed(2);
          }
          curSlot.t_stamp = liveRec.t_stamp || syncedNow;
        }
      }
    }

    res.json({
      targetDate,
      currentHour,
      data: rows
    });
  } catch (err) {
    next(err);
  }
};

export const getElectricityReportHandler = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const category = ((req.query.category as string) || "energy").toLowerCase();
    const factory = ((req.query.factory as string) || "all").toLowerCase();
    const tag = (req.query.tag as string) || "f1-mdp-3";
    const machine = (req.query.machine as string) || "all";
    const granularity = ((req.query.granularity as string) || "hour").toLowerCase();
    const normDate = (d: string) => {
      const m = (d || "").trim().match(/^(\d{2})[\/\-](\d{2})[\/\-](\d{4})$/);
      return m ? `${m[3]}-${m[2]}-${m[1]}` : (d || "").trim();
    };
    const startDate = normDate(req.query.startDate as string) || new Date().toISOString().slice(0, 10);
    const endDate = normDate(req.query.endDate as string) || startDate;

    const pool = getPostgresPool();

    // Map tag to candidate PM IDs or tables
    const tagMap: Record<string, { pmId?: string; group?: string; label?: string; table?: string }> = {
      // Legacy panel aliases
      "f1-mdp-1.1": { group: "ew21", pmId: "PM139", label: "F1 MDP-1.1", table: "electric_wf1_telemetry" },
      "f1-mdp-1.2": { group: "ew21", pmId: "PM136", label: "F1 MDP-1.2", table: "electric_wf1_telemetry" },
      "f1-mdp-2": { group: "ew21", pmId: "PM135", label: "F1 MDP-2", table: "electric_wf1_telemetry" },
      "f1-mdp-3": { group: "ew21", pmId: "PM133", label: "F1 MDP3", table: "electric_wf1_telemetry" },
      "f2-putr-1": { group: "ew22", pmId: "PM201", label: "F2 PUTR-1", table: "electric_wf2_telemetry" },
      "f2-putr-2": { group: "ew22", pmId: "PM202", label: "F2 PUTR-2", table: "electric_wf2_telemetry" },
      "f2-putr-new": { group: "ew23", pmId: "PM327", label: "F2 PUTR-NEW", table: "electric_wf2_telemetry" },

      // Factory 1 (ew21)
      "pm132": { pmId: "PM132", group: "ew21", label: "F1 MAIN SUPPLY QC OFFICE & LAB" },
      "pm133": { pmId: "PM133", group: "ew21", label: "F1 MDP3" },
      "pm134": { pmId: "PM134", group: "ew21", label: "F1 WH 4 PENERANGAN" },
      "pm135": { pmId: "PM135", group: "ew21", label: "F1 MDP-2" },
      "pm136": { pmId: "PM136", group: "ew21", label: "F1 MDP-1.2" },
      "pm138": { pmId: "PM138", group: "ew21", label: "F1 FULL COOLING WF1-U3" },
      "pm139": { pmId: "PM139", group: "ew21", label: "F1 MDP-1.1" },
      "pm140": { pmId: "PM140", group: "ew21", label: "F1 COMPRESSED AIR ZT-55" },
      "pm151": { pmId: "PM151", group: "ew21", label: "F1 HVAC OFFICE ATAS" },
      "pm152": { pmId: "PM152", group: "ew21", label: "F1 COOLING TOWER PUMP WF1-U3" },
      "pm153": { pmId: "PM153", group: "ew21", label: "F1 HVAC-QC" },
      "pm154": { pmId: "PM154", group: "ew21", label: "F1 LIGHTING WH 1" },
      "pm175": { pmId: "PM175", group: "ew21", label: "F1 ST3" },
      "pm176": { pmId: "PM176", group: "ew21", label: "F1 QC LAB" },
      "pm177": { pmId: "PM177", group: "ew21", label: "F1 CHILLER PREP DAIKIN BARAT" },
      "pm178": { pmId: "PM178", group: "ew21", label: "F1 CHILLER PREP DAIKIN TIMUR" },
      "pm179": { pmId: "PM179", group: "ew21", label: "F1 HVAC WH-3" },
      "pm180": { pmId: "PM180", group: "ew21", label: "F1 CHILLER BP WF1-U3" },
      "pm181": { pmId: "PM181", group: "ew21", label: "F1 COOLING TOWER FAN WF1-U3" },
      "pm182": { pmId: "PM182", group: "ew21", label: "F1 COMPRESSED AIR ZT-30.1&2" },
      "pm183": { pmId: "PM183", group: "ew21", label: "F1 COMPRESSED AIR ALE-30" },
      "pm184": { pmId: "PM184", group: "ew21", label: "F1 BOILER 4" },
      "pm185": { pmId: "PM185", group: "ew21", label: "F1 HVAC WF1U3" },

      // Factory 2 (ew22)
      "pm201": { pmId: "PM201", group: "ew22", label: "F2 PUTR-1" },
      "pm202": { pmId: "PM202", group: "ew22", label: "F2 PUTR-2" },
      "pm203": { pmId: "PM203", group: "ew22", label: "F2 HEATER WF2U2" },
      "pm205": { pmId: "PM205", group: "ew22", label: "F2 AHU WF2UI" },
      "pm206": { pmId: "PM206", group: "ew22", label: "F2 COOLING FASE-1" },
      "pm207": { pmId: "PM207", group: "ew22", label: "F2 WH 6" },
      "pm208": { pmId: "PM208", group: "ew22", label: "F2 WH 5" },
      "pm209": { pmId: "PM209", group: "ew22", label: "F2 CHILLER - WF2U2" },
      "pm210": { pmId: "PM210", group: "ew22", label: "F2 MAIN CRITICAL PANEL" },
      "pm211": { pmId: "PM211", group: "ew22", label: "F2 PANEL OTOKLAF WF2U1" },
      "pm212": { pmId: "PM212", group: "ew22", label: "F2 PANEL OTOKLAF WF2U2" },
      "pm213": { pmId: "PM213", group: "ew22", label: "F2 BOILER-5" },
      "pm214": { pmId: "PM214", group: "ew22", label: "F2 COMPRESSED AIR ATLAS" },
      "pm215": { pmId: "PM215", group: "ew22", label: "F2 COOLING CRITICAL" },
      "pm226": { pmId: "PM226", group: "ew22", label: "F2 WH-7" },
      "pm229": { pmId: "PM229", group: "ew22", label: "F2 KOBELCO ALE-250" },
      "pm271": { pmId: "PM271", group: "ew22", label: "F2 CHILLER RTAC 250 (RO&HVAC)" },
      "pm272": { pmId: "PM272", group: "ew22", label: "F2 CHILLER RTAC 170 (RO)" },
      "pm273": { pmId: "PM273", group: "ew22", label: "RETURN SAMPLE QC" },
      "pm274": { pmId: "PM274", group: "ew22", label: "F2 CHILLER RTAC 100 (BP)" },
      "pm288": { pmId: "PM288", group: "ew22", label: "F2 Penerangan PD" },
      "pm291": { pmId: "PM291", group: "ew22", label: "F2 WH-4" },
      "pm292": { pmId: "PM292", group: "ew22", label: "F2 CHILLER RTAC 185" },
      "pm293": { pmId: "PM293", group: "ew22", label: "F2 PM293 DW-3" },

      // Factory 2 (ew23)
      "pm318": { pmId: "PM318", group: "ew23", label: "F2 COOLING FASE-2" },
      "pm319": { pmId: "PM319", group: "ew23", label: "F2 CHILLER RTAC-27S (PREP)" },
      "pm320": { pmId: "PM320", group: "ew23", label: "F2 WT-DU-PSG" },
      "pm321": { pmId: "PM321", group: "ew23", label: "F2 AHU-1 - WF2U2" },
      "pm322": { pmId: "PM322", group: "ew23", label: "F2 AHU-2 - WF2U2" },
      "pm323": { pmId: "PM323", group: "ew23", label: "F2 PW GENERATION - RO" },
      "pm324": { pmId: "PM324", group: "ew23", label: "F2 COOLING TOWER CT-PUMP" },
      "pm325": { pmId: "PM325", group: "ew23", label: "F2 COOLING TOWER CT-FAN" },
      "pm327": { pmId: "PM327", group: "ew23", label: "F2 PUTR-NEW" },
      "pm337": { pmId: "PM337", group: "ew23", label: "F2 MCC BP 7" },

      // Cubicles
      "pm410": { pmId: "PM410", group: "ew23", label: "incoming cubicle pln", table: "electric_pln_telemetry" },
      "pm411": { pmId: "PM411", group: "ew23", label: "incoming cubicle WF1", table: "electric_wf1_telemetry" },
      "pm412": { pmId: "PM412", group: "ew23", label: "incoming cubicle WF2", table: "electric_wf2_telemetry" }
    };

    const mapping = tagMap[tag.toLowerCase()] || {};
    // If machine param is a PM ID (e.g. "PM181"), target that PM specifically
    const machinePm = (machine && machine !== "all" && tagMap[machine.toLowerCase()]) ? tagMap[machine.toLowerCase()].pmId : null;
    const targetPmId = machinePm || mapping.pmId || (tag.toUpperCase().startsWith("PM") ? tag.toUpperCase() : null);
    const targetGroup = mapping.group || (targetPmId && tagMap[targetPmId.toLowerCase()] ? tagMap[targetPmId.toLowerCase()].group : null);
    const targetTable = mapping.table || (factory === "f2" || targetGroup === "ew22" || targetGroup === "ew23" ? "electric_wf2_telemetry" : "electric_wf1_telemetry");

    // Select date trunc granularity: 'hour', 'day', 'month'
    const truncUnit = granularity === "month" ? "month" : granularity === "day" ? "day" : "hour";
    const toCharFmt = truncUnit === "month" ? "YYYY-MM" : truncUnit === "day" ? "YYYY-MM-DD" : "YYYY-MM-DD HH24:MI:SS";
    const orderClausePm = `ORDER BY date_trunc('${truncUnit}', h_bucket) ASC`;
    const orderClauseFeeder = `ORDER BY date_trunc('${truncUnit}', h_bucket) ASC`;

    const isPlnDecimalThd = targetPmId === "PM410" || targetTable === "electric_pln_telemetry";
    const normalizeThd = (val: any): number | null => {
      if (val === null || val === undefined || isNaN(Number(val))) return null;
      const num = Number(val);
      if (isPlnDecimalThd) {
        if (num < 0) return 0;
        if (num > 100) return null;
        if (num > 0 && num < 1.0) {
          // PM8000 PLN sends THD as decimal ratio (e.g. 0.0244 -> 2.44%)
          return +(num * 100).toFixed(2);
        }
      }
      // For electric_pm tables: pass through raw actual DB value without clamping or filtering
      return +num.toFixed(2);
    };

    // 1. Query electric_pm_telemetry / minute with exact timestamp deduplication (no double-counting :00:00)
    //    and pure raw actual values (zero sanitization/clamping/interpolation) + Standar A cumulative energy delta.
    //    Pre-fix fake register windows (see report-parameter-cutoffs.ts) are masked to NULL at display/query
    //    time ONLY — PostgreSQL rows are never altered.
    const isExplicitCubicle = ["pm410", "pm411", "pm412", "incoming cubicle wf1", "incoming cubicle wf2", "incoming cubicle pln"].includes(tag.toLowerCase());
    const categoryParams = getReportCategoryParams(category);
    const maskCol = (col: ReportTelemetryColumn) =>
      buildMaskedReportColumnSql(col, {
        pmColExpr: "pm_id_u",
        tsColExpr: "t_stamp",
        targetPmId
      });

    // Per-parameter valid min/max timestamp SQL snippets for the active report category
    const hourlyParamMinMaxSql = categoryParams
      .map(
        (p) =>
          `MIN(t_stamp) FILTER (WHERE ${p.dbCol} IS NOT NULL) AS min_ts_${p.key},\n              MAX(t_stamp) FILTER (WHERE ${p.dbCol} IS NOT NULL) AS max_ts_${p.key}`
      )
      .join(",\n              ");
    const leadParamMinSql = categoryParams
      .map(
        (p) =>
          `LEAD(min_ts_${p.key}) OVER (PARTITION BY pm_id_u ORDER BY h_bucket) AS next_min_ts_${p.key}`
      )
      .join(",\n              ");
    const slotParamRangeSql = categoryParams
      .map(
        (p) =>
          `min_ts_${p.key} AS slot_start_${p.key},\n              CASE\n                WHEN min_ts_${p.key} IS NULL THEN NULL\n                WHEN next_min_ts_${p.key} IS NOT NULL AND next_bucket = h_bucket + INTERVAL '1 hour' AND next_min_ts_${p.key} = h_bucket + INTERVAL '1 hour'\n                  THEN GREATEST(max_ts_${p.key}, h_bucket + INTERVAL '59 minutes')\n                ELSE max_ts_${p.key}\n              END AS slot_end_${p.key}`
      )
      .join(",\n              ");
    const finalParamMinMaxSql = categoryParams
      .map(
        (p) =>
          `to_char(MIN(slot_start_${p.key}), 'YYYY-MM-DD HH24:MI') AS min_ts_${p.key},\n            to_char(MAX(slot_end_${p.key}), 'YYYY-MM-DD HH24:MI') AS max_ts_${p.key}`
      )
      .join(",\n            ");

    let queryRows: any[] = [];
    let isFromPmTable = false;
    if (!(isExplicitCubicle && (!machine || machine === "all"))) {
      try {
        const pmSql = `
          WITH raw_pm_union AS (
            SELECT 2 AS src_prio, UPPER(pm_id) AS pm_id_u, t_stamp, volt_ab, volt_bc, volt_ca, volt_ll,
                   volt_an, volt_bn, volt_cn, volt_ln,
                   current_a, current_b, current_c, current_unbalance,
                   active_power_total, reactive_power_total, apparent_power_total,
                   power_factor, frequency,
                   thd_volt_a, thd_volt_b, thd_volt_c,
                   thd_current_a, thd_current_b, thd_current_c,
                   active_energy::float AS active_energy,
                   kvarh::numeric AS kvarh,
                   kvah::numeric AS kvah
            FROM electric_pm_telemetry
            WHERE (($1 != '%' AND pm_id ILIKE $1) OR ($1 = '%' AND group_id ILIKE $2))
              AND t_stamp >= $3::timestamp AND t_stamp <= (($4 || ' 23:59:59')::timestamp + INTERVAL '2 hours')
              AND (volt_ab IS NOT NULL OR volt_ll IS NOT NULL OR current_a IS NOT NULL OR active_power_total IS NOT NULL OR active_energy IS NOT NULL OR kvarh IS NOT NULL OR kvah IS NOT NULL)
            UNION ALL
            SELECT 1 AS src_prio, UPPER(pm_id) AS pm_id_u, t_stamp, volt_ab, volt_bc, volt_ca, volt_ll,
                   volt_an, volt_bn, volt_cn, volt_ln,
                   current_a, current_b, current_c, current_unbalance,
                   active_power_total, reactive_power_total, apparent_power_total,
                   power_factor, frequency,
                   thd_volt_a, thd_volt_b, thd_volt_c,
                   thd_current_a, thd_current_b, thd_current_c,
                   active_energy::float AS active_energy,
                   kvarh::numeric AS kvarh,
                   kvah::numeric AS kvah
            FROM electric_pm_telemetry_minute
            WHERE (($1 != '%' AND pm_id ILIKE $1) OR ($1 = '%' AND group_id ILIKE $2))
              AND t_stamp >= $3::timestamp AND t_stamp <= (($4 || ' 23:59:59')::timestamp + INTERVAL '2 hours')
              AND (volt_ab IS NOT NULL OR volt_ll IS NOT NULL OR current_a IS NOT NULL OR active_power_total IS NOT NULL OR active_energy IS NOT NULL OR kvarh IS NOT NULL OR kvah IS NOT NULL)
          ),
          raw_pm_dedup AS (
            SELECT DISTINCT ON (pm_id_u, t_stamp) *
            FROM raw_pm_union
            ORDER BY pm_id_u, t_stamp ASC, src_prio ASC
          ),
          hour_source_check AS (
            SELECT
              pm_id_u,
              date_trunc('hour', t_stamp) AS h_bucket,
              BOOL_OR(src_prio = 2 AND t_stamp = date_trunc('hour', t_stamp)) AS has_hourly_row,
              BOOL_OR(src_prio = 1 AND t_stamp = date_trunc('hour', t_stamp)) AS has_minute_start
            FROM raw_pm_dedup
            GROUP BY pm_id_u, date_trunc('hour', t_stamp)
          ),
          raw_pm_aligned AS (
            SELECT d.*
            FROM raw_pm_dedup d
            JOIN hour_source_check c
              ON c.pm_id_u = d.pm_id_u AND c.h_bucket = date_trunc('hour', d.t_stamp)
            WHERE NOT (c.has_hourly_row AND NOT c.has_minute_start AND d.src_prio = 1)
          ),
          raw_pm AS (
            SELECT
              src_prio,
              pm_id_u,
              t_stamp,
              ${maskCol("volt_ab")},
              ${maskCol("volt_bc")},
              ${maskCol("volt_ca")},
              ${maskCol("volt_ll")},
              ${maskCol("volt_an")},
              ${maskCol("volt_bn")},
              ${maskCol("volt_cn")},
              ${maskCol("volt_ln")},
              ${maskCol("current_a")},
              ${maskCol("current_b")},
              ${maskCol("current_c")},
              ${maskCol("current_unbalance")},
              ${maskCol("active_power_total")},
              ${maskCol("reactive_power_total")},
              ${maskCol("apparent_power_total")},
              ${maskCol("power_factor")},
              ${maskCol("frequency")},
              ${maskCol("thd_volt_a")},
              ${maskCol("thd_volt_b")},
              ${maskCol("thd_volt_c")},
              ${maskCol("thd_current_a")},
              ${maskCol("thd_current_b")},
              ${maskCol("thd_current_c")},
              ${maskCol("active_energy")},
              ${maskCol("kvarh")},
              ${maskCol("kvah")}
            FROM raw_pm_aligned
          ),
          hourly_dedup AS (
            SELECT
              pm_id_u,
              date_trunc('hour', t_stamp) as h_bucket,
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
              AVG(current_unbalance) as current_unbalance,
              AVG(thd_volt_a) as thd_volt_a,
              AVG(thd_volt_b) as thd_volt_b,
              AVG(thd_volt_c) as thd_volt_c,
              AVG(thd_current_a) as thd_current_a,
              AVG(thd_current_b) as thd_current_b,
              AVG(thd_current_c) as thd_current_c,
              AVG(active_power_total) as kw,
              AVG(reactive_power_total) as kvar,
              AVG(apparent_power_total) as kva,
              AVG(power_factor) as pf,
              AVG(frequency) as freq,
              (ARRAY_AGG(active_energy ORDER BY t_stamp ASC) FILTER (WHERE active_energy IS NOT NULL))[1] as first_e,
              (ARRAY_AGG(active_energy ORDER BY t_stamp DESC) FILTER (WHERE active_energy IS NOT NULL))[1] as last_e,
              (ARRAY_AGG(kvarh ORDER BY t_stamp ASC) FILTER (WHERE kvarh IS NOT NULL))[1] as first_kvarh,
              (ARRAY_AGG(kvarh ORDER BY t_stamp DESC) FILTER (WHERE kvarh IS NOT NULL))[1] as last_kvarh,
              (ARRAY_AGG(kvah ORDER BY t_stamp ASC) FILTER (WHERE kvah IS NOT NULL))[1] as first_kvah,
              (ARRAY_AGG(kvah ORDER BY t_stamp DESC) FILTER (WHERE kvah IS NOT NULL))[1] as last_kvah,
              MIN(t_stamp) as h_min_ts,
              MAX(t_stamp) as h_max_ts,
              ${hourlyParamMinMaxSql}
            FROM raw_pm
            GROUP BY pm_id_u, date_trunc('hour', t_stamp)
          ),
          hourly_with_lead AS (
            SELECT
              *,
              LEAD(first_e) OVER (PARTITION BY pm_id_u ORDER BY h_bucket) as next_first_e,
              LEAD(first_kvarh) OVER (PARTITION BY pm_id_u ORDER BY h_bucket) as next_first_kvarh,
              LEAD(first_kvah) OVER (PARTITION BY pm_id_u ORDER BY h_bucket) as next_first_kvah,
              LEAD(h_bucket) OVER (PARTITION BY pm_id_u ORDER BY h_bucket) as next_bucket,
              ${leadParamMinSql}
            FROM hourly_dedup
          ),
          hourly_energy AS (
            SELECT
              h_bucket,
              h_min_ts as slot_start,
              CASE
                WHEN next_bucket = h_bucket + INTERVAL '1 hour'
                  THEN GREATEST(h_max_ts, h_bucket + INTERVAL '59 minutes')
                ELSE h_max_ts
              END as slot_end,
              ${slotParamRangeSql},
              volt_ab, volt_bc, volt_ca, volt_ll,
              volt_an, volt_bn, volt_cn, volt_ln,
              current_a, current_b, current_c, current_unbalance,
              thd_volt_a, thd_volt_b, thd_volt_c,
              thd_current_a, thd_current_b, thd_current_c,
              kw, kvar, kva, pf, freq,
              CASE
                WHEN first_e IS NULL THEN NULL
                WHEN next_first_e IS NOT NULL AND next_bucket = h_bucket + INTERVAL '1 hour'
                  THEN (next_first_e - first_e)
                WHEN last_e IS NOT NULL
                  THEN (last_e - first_e)
                ELSE NULL
              END as h_kwh,
              CASE
                WHEN first_kvarh IS NULL THEN NULL
                WHEN next_first_kvarh IS NOT NULL AND next_bucket = h_bucket + INTERVAL '1 hour'
                  THEN (next_first_kvarh - first_kvarh)
                WHEN last_kvarh IS NOT NULL
                  THEN (last_kvarh - first_kvarh)
                ELSE NULL
              END as h_kvarh,
              CASE
                WHEN first_kvah IS NULL THEN NULL
                WHEN next_first_kvah IS NOT NULL AND next_bucket = h_bucket + INTERVAL '1 hour'
                  THEN (next_first_kvah - first_kvah)
                WHEN last_kvah IS NOT NULL
                  THEN (last_kvah - first_kvah)
                ELSE NULL
              END as h_kvah
            FROM hourly_with_lead
            WHERE h_bucket >= $3::timestamp
              AND h_bucket <= ($4 || ' 23:59:59')::timestamp
          )
          SELECT
            to_char(date_trunc('${truncUnit}', h_bucket), '${toCharFmt}') AS date_str,
            to_char(MIN(slot_start), 'YYYY-MM-DD HH24:MI') AS actual_min_ts,
            to_char(MAX(slot_end), 'YYYY-MM-DD HH24:MI') AS actual_max_ts,
            ROUND(AVG(volt_an)::numeric, 2) AS vr,
            ROUND(AVG(volt_bn)::numeric, 2) AS vs,
            ROUND(AVG(volt_cn)::numeric, 2) AS vt,
            ROUND(AVG(volt_ab)::numeric, 2) AS vrs,
            ROUND(AVG(volt_bc)::numeric, 2) AS vst,
            ROUND(AVG(volt_ca)::numeric, 2) AS vtr,
            ROUND(AVG(volt_ll)::numeric, 2) AS vll_avg,
            ROUND(AVG(volt_ln)::numeric, 2) AS vln_avg,
            AVG(current_a) AS ir, AVG(current_b) AS is_val, AVG(current_c) AS it, AVG(current_unbalance) AS in_val,
            AVG(thd_volt_a) AS thdv_r,
            AVG(thd_volt_b) AS thdv_s,
            AVG(thd_volt_c) AS thdv_t,
            AVG(thd_current_a) AS thdi_r,
            AVG(thd_current_b) AS thdi_s,
            AVG(thd_current_c) AS thdi_t,
            ROUND(AVG(kw)::numeric, 2) AS kw,
            ROUND(AVG(kvar)::numeric, 2) AS kvar,
            ROUND(AVG(kva)::numeric, 2) AS kva,
            AVG(pf) AS pf,
            AVG(freq) AS freq,
            ROUND(SUM(h_kwh)::numeric, 2) AS kwh,
            ROUND(SUM(h_kvarh)::numeric, 2) AS kvarh,
            ROUND(SUM(h_kvah)::numeric, 2) AS kvah,
            ${finalParamMinMaxSql},
            COUNT(*) as sample_count
          FROM hourly_energy
          GROUP BY date_trunc('${truncUnit}', h_bucket)
          ${orderClausePm}
        `;
        const pmRes = await pool.query(pmSql, [targetPmId || "%", targetGroup || "%", `${startDate} 00:00:00`, endDate]);
        if (pmRes.rows.length > 0) {
          queryRows = pmRes.rows;
          isFromPmTable = true;
        }
      } catch (e) {
        // Fallback
      }
    }

    // 2. Query feeder table ONLY if the requested item is explicitly a cubicle / incoming feeder AND no sub-machine was specified.
    // Strictly NEVER substitute feeder transformer data for missing PM or machine data.
    if (queryRows.length === 0 && isExplicitCubicle && (!machine || machine === "all")) {
      try {
        const isPlnTable = targetTable === "electric_pln_telemetry";
        const activePowerCol = isPlnTable ? "active_power" : "active_power_total";
        const voltAnExpr = isPlnTable ? "NULL::float AS volt_an" : "volt_an";
        const voltBnExpr = isPlnTable ? "NULL::float AS volt_bn" : "volt_bn";
        const voltCnExpr = isPlnTable ? "NULL::float AS volt_cn" : "volt_cn";

        const feederSql = `
          WITH raw_feeder_union AS (
            SELECT 2 AS src_prio, t_stamp, volt_ab, volt_bc, volt_ca, volt_ll,
                   ${voltAnExpr}, ${voltBnExpr}, ${voltCnExpr},
                   current_a, current_b, current_c, current_unbalance,
                   ${activePowerCol} AS active_power_total,
                   reactive_power_total,
                   apparent_power_total,
                   power_factor, frequency,
                   CASE WHEN thd_volt_a >= 0 AND thd_volt_a <= 100 THEN thd_volt_a ELSE NULL END AS thd_volt_a,
                   CASE WHEN thd_volt_b >= 0 AND thd_volt_b <= 100 THEN thd_volt_b ELSE NULL END AS thd_volt_b,
                   CASE WHEN thd_volt_c >= 0 AND thd_volt_c <= 100 THEN thd_volt_c ELSE NULL END AS thd_volt_c,
                   CASE WHEN thd_current_a >= 0 AND thd_current_a <= 100 THEN thd_current_a ELSE NULL END AS thd_current_a,
                   CASE WHEN thd_current_b >= 0 AND thd_current_b <= 100 THEN thd_current_b ELSE NULL END AS thd_current_b,
                   CASE WHEN thd_current_c >= 0 AND thd_current_c <= 100 THEN thd_current_c ELSE NULL END AS thd_current_c,
                   CASE WHEN active_energy > 0 THEN active_energy::float ELSE NULL END AS active_energy,
                   CASE WHEN kvarh > 0 THEN kvarh::numeric ELSE NULL END AS kvarh,
                   CASE WHEN kvah > 0 THEN kvah::numeric ELSE NULL END AS kvah
            FROM ${targetTable}
            WHERE t_stamp >= $1::timestamp AND t_stamp <= (($2 || ' 23:59:59')::timestamp + INTERVAL '2 hours')
            UNION ALL
            SELECT 1 AS src_prio, t_stamp, volt_ab, volt_bc, volt_ca, volt_ll,
                   ${voltAnExpr}, ${voltBnExpr}, ${voltCnExpr},
                   current_a, current_b, current_c, current_unbalance,
                   ${activePowerCol} AS active_power_total,
                   reactive_power_total,
                   apparent_power_total,
                   power_factor, frequency,
                   CASE WHEN thd_volt_a >= 0 AND thd_volt_a <= 100 THEN thd_volt_a ELSE NULL END AS thd_volt_a,
                   CASE WHEN thd_volt_b >= 0 AND thd_volt_b <= 100 THEN thd_volt_b ELSE NULL END AS thd_volt_b,
                   CASE WHEN thd_volt_c >= 0 AND thd_volt_c <= 100 THEN thd_volt_c ELSE NULL END AS thd_volt_c,
                   CASE WHEN thd_current_a >= 0 AND thd_current_a <= 100 THEN thd_current_a ELSE NULL END AS thd_current_a,
                   CASE WHEN thd_current_b >= 0 AND thd_current_b <= 100 THEN thd_current_b ELSE NULL END AS thd_current_b,
                   CASE WHEN thd_current_c >= 0 AND thd_current_c <= 100 THEN thd_current_c ELSE NULL END AS thd_current_c,
                   CASE WHEN active_energy > 0 THEN active_energy::float ELSE NULL END AS active_energy,
                   CASE WHEN kvarh > 0 THEN kvarh::numeric ELSE NULL END AS kvarh,
                   CASE WHEN kvah > 0 THEN kvah::numeric ELSE NULL END AS kvah
            FROM ${targetTable}_minute
            WHERE t_stamp >= $1::timestamp AND t_stamp <= (($2 || ' 23:59:59')::timestamp + INTERVAL '2 hours')
          ),
          raw_feeder_dedup AS (
            SELECT DISTINCT ON (t_stamp) *
            FROM raw_feeder_union
            ORDER BY t_stamp ASC, src_prio ASC
          ),
          feeder_hour_source_check AS (
            SELECT
              date_trunc('hour', t_stamp) AS h_bucket,
              BOOL_OR(src_prio = 2 AND t_stamp = date_trunc('hour', t_stamp)) AS has_hourly_row,
              BOOL_OR(src_prio = 1 AND t_stamp = date_trunc('hour', t_stamp)) AS has_minute_start
            FROM raw_feeder_dedup
            GROUP BY date_trunc('hour', t_stamp)
          ),
          raw_feeder AS (
            SELECT d.*
            FROM raw_feeder_dedup d
            JOIN feeder_hour_source_check c
              ON c.h_bucket = date_trunc('hour', d.t_stamp)
            WHERE NOT (c.has_hourly_row AND NOT c.has_minute_start AND d.src_prio = 1)
          ),
          hourly_feeder AS (
            SELECT
              date_trunc('hour', t_stamp) as h_bucket,
              AVG(volt_an) as vr,
              AVG(volt_bn) as vs,
              AVG(volt_cn) as vt,
              AVG(volt_ab) as volt_ab,
              AVG(volt_bc) as volt_bc,
              AVG(volt_ca) as volt_ca,
              AVG(CASE WHEN volt_ll > 50 THEN volt_ll ELSE NULL END) as volt_ll,
              AVG(current_a) as current_a,
              AVG(current_b) as current_b,
              AVG(current_c) as current_c,
              AVG(current_unbalance) as current_unbalance,
              AVG(thd_volt_a) as thd_volt_a,
              AVG(thd_volt_b) as thd_volt_b,
              AVG(thd_volt_c) as thd_volt_c,
              AVG(thd_current_a) as thd_current_a,
              AVG(thd_current_b) as thd_current_b,
              AVG(thd_current_c) as thd_current_c,
              AVG(CASE WHEN ABS(active_power_total) > 50000000 THEN NULL WHEN ABS(active_power_total) > 10000 THEN active_power_total / 1000.0 ELSE active_power_total END) as kw,
              AVG(CASE WHEN ABS(reactive_power_total) > 50000000 THEN NULL WHEN ABS(reactive_power_total) > 10000 THEN reactive_power_total / 1000.0 ELSE reactive_power_total END) as kvar,
              AVG(CASE WHEN ABS(apparent_power_total) > 50000000 THEN NULL WHEN ABS(apparent_power_total) > 10000 THEN apparent_power_total / 1000.0 ELSE apparent_power_total END) as kva,
              AVG(CASE WHEN power_factor IS NOT NULL AND ABS(power_factor) <= 1.0 AND power_factor != 0 THEN ABS(power_factor) ELSE NULL END) as pf,
              AVG(frequency) as freq,
              (ARRAY_AGG(active_energy ORDER BY t_stamp ASC) FILTER (WHERE active_energy IS NOT NULL AND active_energy > 0))[1] as first_e,
              (ARRAY_AGG(active_energy ORDER BY t_stamp DESC) FILTER (WHERE active_energy IS NOT NULL AND active_energy > 0))[1] as last_e,
              (ARRAY_AGG(kvarh ORDER BY t_stamp ASC) FILTER (WHERE kvarh IS NOT NULL AND kvarh > 0))[1] as first_kvarh,
              (ARRAY_AGG(kvarh ORDER BY t_stamp DESC) FILTER (WHERE kvarh IS NOT NULL AND kvarh > 0))[1] as last_kvarh,
              (ARRAY_AGG(kvah ORDER BY t_stamp ASC) FILTER (WHERE kvah IS NOT NULL AND kvah > 0))[1] as first_kvah,
              (ARRAY_AGG(kvah ORDER BY t_stamp DESC) FILTER (WHERE kvah IS NOT NULL AND kvah > 0))[1] as last_kvah,
              MIN(t_stamp) as h_min_ts,
              MAX(t_stamp) as h_max_ts
            FROM raw_feeder
            GROUP BY date_trunc('hour', t_stamp)
          ),
          hourly_feeder_lead AS (
            SELECT
              *,
              LEAD(first_e) OVER (ORDER BY h_bucket) as next_first_e,
              LEAD(first_kvarh) OVER (ORDER BY h_bucket) as next_first_kvarh,
              LEAD(first_kvah) OVER (ORDER BY h_bucket) as next_first_kvah,
              LEAD(h_bucket) OVER (ORDER BY h_bucket) as next_bucket
            FROM hourly_feeder
          ),
          hourly_energy_feeder AS (
            SELECT
              h_bucket,
              h_min_ts as slot_start,
              CASE
                WHEN next_bucket = h_bucket + INTERVAL '1 hour'
                  THEN GREATEST(h_max_ts, h_bucket + INTERVAL '59 minutes')
                ELSE h_max_ts
              END as slot_end,
              vr, vs, vt,
              volt_ab, volt_bc, volt_ca, volt_ll,
              current_a, current_b, current_c, current_unbalance,
              thd_volt_a, thd_volt_b, thd_volt_c,
              thd_current_a, thd_current_b, thd_current_c,
              kw, kvar, kva, pf, freq,
              CASE
                WHEN first_e IS NOT NULL AND next_first_e IS NOT NULL
                     AND next_bucket = h_bucket + INTERVAL '1 hour'
                     AND (next_first_e - first_e) >= 0 AND (next_first_e - first_e) < 50000
                  THEN (next_first_e - first_e)
                WHEN first_e IS NOT NULL AND next_first_e IS NOT NULL
                     AND next_bucket > h_bucket + INTERVAL '1 hour'
                     AND next_bucket <= h_bucket + INTERVAL '6 hours'
                     AND (next_first_e - first_e) >= 0 AND (next_first_e - first_e) < 50000
                  THEN (next_first_e - first_e) / GREATEST(1, EXTRACT(EPOCH FROM (next_bucket - h_bucket)) / 3600.0)
                WHEN first_e IS NOT NULL AND last_e IS NOT NULL
                     AND (last_e - first_e) >= 0 AND (last_e - first_e) < 50000
                  THEN (last_e - first_e)
                ELSE 0
              END as h_kwh,
              CASE
                WHEN first_kvarh IS NULL THEN NULL
                WHEN next_first_kvarh IS NOT NULL
                     AND next_bucket = h_bucket + INTERVAL '1 hour'
                     AND (next_first_kvarh - first_kvarh) >= 0 AND (next_first_kvarh - first_kvarh) < 50000
                  THEN (next_first_kvarh - first_kvarh)
                WHEN next_first_kvarh IS NOT NULL
                     AND next_bucket > h_bucket + INTERVAL '1 hour'
                     AND next_bucket <= h_bucket + INTERVAL '6 hours'
                     AND (next_first_kvarh - first_kvarh) >= 0 AND (next_first_kvarh - first_kvarh) < 50000
                  THEN (next_first_kvarh - first_kvarh) / GREATEST(1.0::numeric, (EXTRACT(EPOCH FROM (next_bucket - h_bucket)) / 3600.0)::numeric)
                WHEN last_kvarh IS NOT NULL
                     AND (last_kvarh - first_kvarh) >= 0 AND (last_kvarh - first_kvarh) < 50000
                  THEN (last_kvarh - first_kvarh)
                ELSE 0::numeric
              END as h_kvarh,
              CASE
                WHEN first_kvah IS NULL THEN NULL
                WHEN next_first_kvah IS NOT NULL
                     AND next_bucket = h_bucket + INTERVAL '1 hour'
                     AND (next_first_kvah - first_kvah) >= 0 AND (next_first_kvah - first_kvah) < 50000
                  THEN (next_first_kvah - first_kvah)
                WHEN next_first_kvah IS NOT NULL
                     AND next_bucket > h_bucket + INTERVAL '1 hour'
                     AND next_bucket <= h_bucket + INTERVAL '6 hours'
                     AND (next_first_kvah - first_kvah) >= 0 AND (next_first_kvah - first_kvah) < 50000
                  THEN (next_first_kvah - first_kvah) / GREATEST(1.0::numeric, (EXTRACT(EPOCH FROM (next_bucket - h_bucket)) / 3600.0)::numeric)
                WHEN last_kvah IS NOT NULL
                     AND (last_kvah - first_kvah) >= 0 AND (last_kvah - first_kvah) < 50000
                  THEN (last_kvah - first_kvah)
                ELSE 0::numeric
              END as h_kvah
            FROM hourly_feeder_lead
            WHERE h_bucket >= $1::timestamp
              AND h_bucket <= ($2 || ' 23:59:59')::timestamp
          )
          SELECT
            to_char(date_trunc('${truncUnit}', h_bucket), '${toCharFmt}') AS date_str,
            to_char(MIN(slot_start), 'YYYY-MM-DD HH24:MI') AS actual_min_ts,
            to_char(MAX(slot_end), 'YYYY-MM-DD HH24:MI') AS actual_max_ts,
            ROUND(AVG(vr)::numeric, 2) AS vr,
            ROUND(AVG(vs)::numeric, 2) AS vs,
            ROUND(AVG(vt)::numeric, 2) AS vt,
            ROUND(AVG(volt_ab)::numeric, 2) AS vrs,
            ROUND(AVG(volt_bc)::numeric, 2) AS vst,
            ROUND(AVG(volt_ca)::numeric, 2) AS vtr,
            ROUND(AVG(volt_ll)::numeric, 2) AS vll_avg,
            ROUND(AVG((vr + vs + vt) / 3.0)::numeric, 2) AS vln_avg,
            AVG(current_a) AS ir, AVG(current_b) AS is_val, AVG(current_c) AS it, AVG(current_unbalance) AS in_val,
            AVG(thd_volt_a) AS thdv_r, AVG(thd_volt_b) AS thdv_s, AVG(thd_volt_c) AS thdv_t,
            AVG(thd_current_a) AS thdi_r, AVG(thd_current_b) AS thdi_s, AVG(thd_current_c) AS thdi_t,
            ROUND(AVG(kw)::numeric, 2) AS kw,
            ROUND(AVG(kvar)::numeric, 2) AS kvar,
            ROUND(AVG(kva)::numeric, 2) AS kva,
            AVG(pf) AS pf,
            AVG(freq) AS freq,
            ROUND(SUM(h_kwh)::numeric, 2) AS kwh,
            ROUND(SUM(h_kvarh)::numeric, 2) AS kvarh,
            ROUND(SUM(h_kvah)::numeric, 2) AS kvah,
            COUNT(*) as sample_count
          FROM hourly_energy_feeder
          GROUP BY date_trunc('${truncUnit}', h_bucket)
          ${orderClauseFeeder}
        `;
        const feederRes = await pool.query(feederSql, [`${startDate} 00:00:00`, endDate]);
        queryRows = feederRes.rows;
      } catch (e) {
        // Fallback
      }
    }

    // Transform query rows into the report row format
    const pmInfo = targetPmId ? tagMap[targetPmId.toLowerCase()] : mapping;
    const tagLabel = pmInfo?.label 
      ? (machine && machine !== "all" && machine.toUpperCase() !== targetPmId && !pmInfo.label.includes(machine) ? `${pmInfo.label} - ${machine}` : pmInfo.label)
      : (machine && machine !== "all" ? `${tag.toUpperCase()} - ${machine}` : tag.toUpperCase());

    const buildTimestampRange = (dateStr: string, actualMinTs?: string | null, actualMaxTs?: string | null): string => {
      const trimmed = String(dateStr || "").trim();
      const minStr = typeof actualMinTs === "string" ? actualMinTs.trim() : "";
      const maxStr = typeof actualMaxTs === "string" ? actualMaxTs.trim() : "";
      const minMatch = minStr.match(/^(\d{4}-\d{2}-(\d{2}))\s+(\d{2}:\d{2})$/);
      const maxMatch = maxStr.match(/^(\d{4}-\d{2}-(\d{2}))\s+(\d{2}:\d{2})$/);

      const hourlyMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}):(\d{2})(?::\d{2})?$/);
      if (hourlyMatch) {
        if (minMatch && maxMatch) {
          return `${minMatch[3]} - ${maxMatch[3]}`;
        }
        const hh = hourlyMatch[2];
        return `${hh}:00 - ${hh}:59`;
      }
      if (truncUnit === "day" || /^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
        if (minMatch && maxMatch) {
          return `${minMatch[3]} - ${maxMatch[3]}`;
        }
        return "00:00 - 23:59";
      }
      const monthlyMatch = trimmed.match(/^(\d{4})-(\d{2})$/);
      if (monthlyMatch) {
        const lastDay = String(new Date(Number(monthlyMatch[1]), Number(monthlyMatch[2]), 0).getDate()).padStart(2, "0");
        if (minMatch && maxMatch) {
          const minDay = minMatch[2];
          const maxDay = maxMatch[2];
          const minHm = minMatch[3];
          const maxHm = maxMatch[3];
          if (minDay === "01" && maxDay === lastDay && minHm === "00:00" && maxHm === "23:59") {
            return `01-${lastDay} (00:00 - 23:59)`;
          }
          if (minDay === maxDay) {
            return `${minDay} (${minHm} - ${maxHm})`;
          }
          return `${minDay} (${minHm}) - ${maxDay} (${maxHm})`;
        }
        return `01-${lastDay} (00:00 - 23:59)`;
      }
      return "-";
    };

    const result = queryRows
      .map((r: any) => {
        const dateStr = r.date_str || "";

        const kwVal = r.kw !== null ? Number(r.kw) : null;
        const kvarVal = r.kvar !== null ? Number(r.kvar) : null;
        const kvaVal = r.kva !== null ? Number(r.kva) : null;
        const kwhVal = r.kwh !== null ? Number(r.kwh) : null;
        const kvarhVal = r.kvarh !== null ? Number(r.kvarh) : null;
        const kvahVal = r.kvah !== null ? Number(r.kvah) : null;

        const rowObj: Record<string, any> = {
          date: dateStr,
          timestamp: buildTimestampRange(dateStr, r.actual_min_ts, r.actual_max_ts),
          tag: tagLabel,
          // Energy tab
          kwh: kwhVal !== null ? +kwhVal.toFixed(2) : null,
          kvarh: kvarhVal !== null ? +kvarhVal.toFixed(2) : null,
          kvah: kvahVal !== null ? +kvahVal.toFixed(2) : null,
          // Tegangan tab: 380V and 230V - purely raw telemetry, 2 exact decimals
          vr: r.vr !== null ? +Number(r.vr).toFixed(2) : null,
          vs: r.vs !== null ? +Number(r.vs).toFixed(2) : null,
          vt: r.vt !== null ? +Number(r.vt).toFixed(2) : null,
          vrs: r.vrs !== null ? +Number(r.vrs).toFixed(2) : null,
          vst: r.vst !== null ? +Number(r.vst).toFixed(2) : null,
          vtr: r.vtr !== null ? +Number(r.vtr).toFixed(2) : null,
          vll_avg: r.vll_avg !== null ? +Number(r.vll_avg).toFixed(2) : null,
          vln_avg: r.vln_avg !== null ? +Number(r.vln_avg).toFixed(2) : null,
          // Ampere tab: 2 exact decimals
          ir: r.ir !== null ? +Number(r.ir).toFixed(2) : null,
          is: r.is_val !== null ? +Number(r.is_val).toFixed(2) : null,
          it: r.it !== null ? +Number(r.it).toFixed(2) : null,
          in: r.in_val !== null ? +Number(r.in_val).toFixed(2) : null,
          // THD tab: Normalized percentages
          thdv_r: normalizeThd(r.thdv_r),
          thdv_s: normalizeThd(r.thdv_s),
          thdv_t: normalizeThd(r.thdv_t),
          thdi_r: normalizeThd(r.thdi_r),
          thdi_s: normalizeThd(r.thdi_s),
          thdi_t: normalizeThd(r.thdi_t),
          // Daya tab: 2 exact decimals for kW/kVAR/kVA/Freq, 3 exact decimals for PF
          kw: kwVal !== null ? +kwVal.toFixed(2) : null,
          kvar: kvarVal !== null ? +kvarVal.toFixed(2) : null,
          kva: kvaVal !== null ? +kvaVal.toFixed(2) : null,
          pf: r.pf !== null ? +Number(r.pf).toFixed(3) : null,
          freq: r.freq !== null ? +Number(r.freq).toFixed(2) : null,
        };

        if (isFromPmTable && categoryParams.length > 0) {
          const activeEntries: { key: string; label: string; minTs: string; maxTs: string; range: string }[] = [];
          for (const p of categoryParams) {
            const val = rowObj[p.key];
            const pMin = typeof r[`min_ts_${p.key}`] === "string" ? r[`min_ts_${p.key}`].trim() : "";
            const pMax = typeof r[`max_ts_${p.key}`] === "string" ? r[`max_ts_${p.key}`].trim() : "";
            if (val !== null && val !== undefined && pMin && pMax) {
              activeEntries.push({
                key: p.key,
                label: p.label,
                minTs: pMin,
                maxTs: pMax,
                range: buildTimestampRange(dateStr, pMin, pMax)
              });
            }
          }

          // Omit rows where ALL parameters of the active category are null (e.g. pre-fix masked day with no valid values)
          if (activeEntries.length === 0) {
            return null;
          }

          // Use the active category's actual valid min..max window for the row TIMESTAMP
          let catMinTs = activeEntries[0].minTs;
          let catMaxTs = activeEntries[0].maxTs;
          for (const e of activeEntries) {
            if (e.minTs < catMinTs) catMinTs = e.minTs;
            if (e.maxTs > catMaxTs) catMaxTs = e.maxTs;
          }
          const categoryTimestamp = buildTimestampRange(dateStr, catMinTs, catMaxTs);
          rowObj.timestamp = categoryTimestamp;

          // Attach per-parameter breakdown ONLY when active parameters have differing time ranges
          const distinctRanges = new Set(activeEntries.map((e) => e.range));
          if (distinctRanges.size > 1) {
            rowObj.paramTimestamps = activeEntries.map((e) => ({
              key: e.key,
              label: e.label,
              range: e.range,
              isPartial: e.range !== categoryTimestamp
            }));
          }
        }

        return rowObj;
      })
      .filter((row): row is Record<string, any> => row !== null);

    res.json({ data: result });
  } catch (err) {
    next(err);
  }
};

export const getElectricityExportDataHandler = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const from = (req.query.from as string) || new Date().toISOString().slice(0, 10);
    const to = (req.query.to as string) || from;
    const resolution = (req.query.resolution as "hour" | "day" | "week" | "month" | "year") || "hour";
    const sheets = (req.query.sheets as string) || "all";

    const data = await getElectricityExportData({
      from,
      to,
      resolution,
      sheets
    });

    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const getElectricityExportExcelHandler = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const from = (req.query.from as string) || new Date().toISOString().slice(0, 10);
    const to = (req.query.to as string) || from;
    const resolution = (req.query.resolution as "hour" | "day" | "week" | "month" | "year") || "hour";
    const sheetsParam = (req.query.sheets as string) || "all";

    const data = await getElectricityExportData({
      from,
      to,
      resolution,
      sheets: sheetsParam
    });

    const selectedSheets = new Set(
      sheetsParam === "all" || !sheetsParam
        ? ["overview", "pln", "wf1", "wf2", "solar", "subdistribution"]
        : sheetsParam.split(",").map((s) => s.trim().toLowerCase())
    );

    const buffer = await generateElectricityExcelWorkbook(data, selectedSheets);

    const fileName = `Laporan_Kelistrikan_Widatra_${resolution}_${from}_ke_${to}.xlsx`;
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
    res.setHeader("Content-Length", buffer.length);
    res.send(buffer);
  } catch (err) {
    next(err);
  }
};

export const getElectricityExportPreviewHandler = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const from = (req.query.from as string) || new Date().toISOString().slice(0, 10);
    const to = (req.query.to as string) || from;
    const resolution = (req.query.resolution as "hour" | "day" | "week" | "month" | "year") || "hour";

    const data = await getElectricityExportData({
      from,
      to,
      resolution,
      sheets: "all"
    });

    res.json({
      status: "success",
      data: {
        metadata: data.metadata,
        summary: data.summary,
        rows: data.rows.slice(0, 200),
        totalRows: data.rows.length
      }
    });
  } catch (err) {
    next(err);
  }
};

export const EQUIPMENT_NAME_TO_PM: Record<string, string> = {
  // Cooling Tower (7)
  "cooling tower pump wf1-u3": "PM152",
  "f1 cooling tower pump wf1-u3": "PM152",
  "cooling tower fan wf1-u3": "PM181",
  "f1 cooling tower fan wf1-u3": "PM181",
  "cooling fase-1 wf2": "PM206",
  "f2 cooling fase-1": "PM206",
  "cooling critical wf2": "PM215",
  "f2 cooling critical": "PM215",
  "cooling fase-2 wf2": "PM318",
  "f2 cooling fase-2": "PM318",
  "cooling tower ct-pump wf2": "PM324",
  "f2 cooling tower ct-pump": "PM324",
  "cooling tower ct-fan wf2": "PM325",
  "f2 cooling tower ct-fan": "PM325",

  // Boiler (2)
  "boiler 4 wf1": "PM184",
  "f1 boiler 4": "PM184",
  "boiler-5 wf2": "PM213",
  "f2 boiler-5": "PM213",

  // Compressed Air (5)
  "compressed air zt-55 wf1": "PM140",
  "f1 compressed air zt-55": "PM140",
  "compressed air zt-30.1&2 wf1": "PM182",
  "f1 compressed air zt-30.1&2": "PM182",
  "compressed air ale-30 wf1": "PM183",
  "f1 compressed air ale-30": "PM183",
  "compressed air atlas wf2": "PM214",
  "f2 compressed air atlas": "PM214",
  "kobelco ale-250 wf2": "PM229",
  "f2 kobelco ale-250": "PM229",

  // Chiller (8)
  "chiller prep daikin barat wf1": "PM177",
  "f1 chiller prep daikin barat": "PM177",
  "chiller prep daikin timur wf1": "PM178",
  "f1 chiller prep daikin timur": "PM178",
  "chiller bp wf1-u3": "PM180",
  "f1 chiller bp wf1-u3": "PM180",
  "chiller - wf2u2": "PM209",
  "f2 chiller - wf2u2": "PM209",
  "chiller rtac 250 (ro & hvac) wf2": "PM271",
  "f2 chiller rtac 250 (ro&hvac)": "PM271",
  "f2 chiller rtac 250 (ro & hvac)": "PM271",
  "chiller rtac 170 (ro) wf2": "PM272",
  "f2 chiller rtac 170 (ro)": "PM272",
  "chiller rtac 100 (bp) wf2": "PM274",
  "f2 chiller rtac 100 (bp)": "PM274",
  "chiller rtac-275 (prep) wf2": "PM319",
  "f2 chiller rtac-275 (prep)": "PM319",

  // HVAC Warehouse & Penerangan (8)
  "wh 4 penerangan wf1": "PM134",
  "f1 wh 4 penerangan": "PM134",
  "lighting wh 1 wf1": "PM154",
  "f1 lighting wh 1": "PM154",
  "hvac office atas wf1": "PM151",
  "f1 hvac office atas": "PM151",
  "hvac wh-3 wf1": "PM179",
  "f1 hvac wh-3": "PM179",
  "wh 6 wf2": "PM207",
  "f2 wh 6": "PM207",
  "wh 5 wf2": "PM208",
  "f2 wh 5": "PM208",
  "wh-7 wf2": "PM226",
  "f2 wh-7": "PM226",
  "penerangan pd wf2": "PM288",
  "f2 penerangan pd": "PM288",

  // HVAC QC & Produksi (9)
  "full cooling wf1-u3": "PM138",
  "f1 full cooling wf1-u3": "PM138",
  "hvac-qc wf1": "PM153",
  "f1 hvac-qc": "PM153",
  "hvac wf1u3": "PM185",
  "f1 hvac wf1u3": "PM185",
  "heater wf2u2": "PM203",
  "f2 heater wf2u2": "PM203",
  "ahu wf2ui": "PM205",
  "f2 ahu wf2ui": "PM205",
  "return sample qc wf2": "PM273",
  "return sample qc": "PM273",
  "ahu-1 - wf2u2": "PM321",
  "f2 ahu-1 - wf2u2": "PM321",
  "ahu-2 - wf2u2": "PM322",
  "f2 ahu-2 - wf2u2": "PM322",
  "main supply qc office & lab wf1": "PM132",
  "f1 main supply qc office & lab": "PM132",

  // Panel Distribusi & Water Treatment / Process (15)
  "mdp3 wf1": "PM133",
  "f1 mdp3": "PM133",
  "mdp-2 wf1": "PM135",
  "f1 mdp-2": "PM135",
  "mdp-1.2 wf1": "PM136",
  "f1 mdp-1.2": "PM136",
  "mdp-1.1 wf1": "PM139",
  "f1 mdp-1.1": "PM139",
  "st3 wf1": "PM175",
  "f1 st3": "PM175",
  "qc lab wf1": "PM176",
  "f1 qc lab": "PM176",
  "putr-1 wf2": "PM201",
  "f2 putr-1": "PM201",
  "putr-2 wf2": "PM202",
  "f2 putr-2": "PM202",
  "main critical panel wf2": "PM210",
  "f2 main critical panel": "PM210",
  "panel otoklaf wf2u1": "PM211",
  "f2 panel otoklaf wf2u1": "PM211",
  "panel otoklaf wf2u2": "PM212",
  "f2 panel otoklaf wf2u2": "PM212",
  "wt-du-psg wf2": "PM320",
  "f2 wt-du-psg": "PM320",
  "pw generation - ro wf2": "PM323",
  "f2 pw generation - ro": "PM323",
  "putr-new wf2": "PM327",
  "f2 putr-new": "PM327",
  "mcc bp 7 wf2": "PM337",
  "f2 mcc bp 7": "PM337",

  // Incoming Cubicles (3)
  "incoming cubicle pln (pm8000)": "PM410",
  "incoming cubicle pln": "PM410",
  "incoming cubicle wf1 (pm5560)": "PM411",
  "incoming cubicle wf1": "PM411",
  "incoming cubicle wf2 (pm5560)": "PM412",
  "incoming cubicle wf2": "PM412"
};

export const PM_DEFAULT_LABELS: Record<string, string> = {
  PM132: "Main Supply QC Office & Lab WF1",
  PM133: "MDP3 WF1",
  PM134: "WH 4 Penerangan WF1",
  PM135: "MDP-2 WF1",
  PM136: "MDP-1.2 WF1",
  PM138: "Full Cooling WF1-U3",
  PM139: "MDP-1.1 WF1",
  PM140: "Compressed Air ZT-55 WF1",
  PM151: "HVAC Office Atas WF1",
  PM152: "Cooling Tower Pump WF1-U3",
  PM153: "HVAC-QC WF1",
  PM154: "Lighting WH 1 WF1",
  PM175: "ST3 WF1",
  PM176: "QC Lab WF1",
  PM177: "Chiller Prep Daikin Barat WF1",
  PM178: "Chiller Prep Daikin Timur WF1",
  PM179: "HVAC WH-3 WF1",
  PM180: "Chiller BP WF1-U3",
  PM181: "Cooling Tower Fan WF1-U3",
  PM182: "Compressed Air ZT-30.1&2 WF1",
  PM183: "Compressed Air ALE-30 WF1",
  PM184: "Boiler 4 WF1",
  PM185: "HVAC WF1U3",
  PM201: "PUTR-1 WF2",
  PM202: "PUTR-2 WF2",
  PM203: "Heater WF2U2",
  PM205: "AHU WF2UI",
  PM206: "Cooling Fase-1 WF2",
  PM207: "WH 6 WF2",
  PM208: "WH 5 WF2",
  PM209: "Chiller - WF2U2",
  PM210: "Main Critical Panel WF2",
  PM211: "Panel Otoklaf WF2U1",
  PM212: "Panel Otoklaf WF2U2",
  PM213: "Boiler-5 WF2",
  PM214: "Compressed Air Atlas WF2",
  PM215: "Cooling Critical WF2",
  PM226: "WH-7 WF2",
  PM229: "Kobelco ALE-250 WF2",
  PM271: "Chiller RTAC 250 (RO & HVAC) WF2",
  PM272: "Chiller RTAC 170 (RO) WF2",
  PM273: "Return Sample QC WF2",
  PM274: "Chiller RTAC 100 (BP) WF2",
  PM288: "Penerangan PD WF2",
  PM318: "Cooling Fase-2 WF2",
  PM319: "Chiller RTAC-275 (Prep) WF2",
  PM320: "WT-DU-PSG WF2",
  PM321: "AHU-1 - WF2U2",
  PM322: "AHU-2 - WF2U2",
  PM323: "PW Generation - RO WF2",
  PM324: "Cooling Tower CT-Pump WF2",
  PM325: "Cooling Tower CT-Fan WF2",
  PM327: "PUTR-NEW WF2",
  PM337: "MCC BP 7 WF2",
  PM410: "Incoming Cubicle PLN (PM8000)",
  PM411: "Incoming Cubicle WF1 (PM5560)",
  PM412: "Incoming Cubicle WF2 (PM5560)"
};

// In-memory cache & promise deduplicator for equipment monthly batch computation (30s TTL)
const equipmentBatchCache = new Map<string, { data: any; expiresAt: number }>();
const equipmentBatchInflight = new Map<string, Promise<any>>();

/**
 * Core engine to compute factual monthly daily electricity consumption for all equipment units
 */
export async function computeEquipmentMonthlyBatch(
  currentMonth: string,
  comparisonMonth: string,
  force: boolean = false
): Promise<{
  currentMonth: string;
  comparisonMonth: string;
  daysInCurrent: number;
  daysInComparison: number;
  data: Record<string, {
    pmId: string;
    label: string;
    current: number[];
    previous: number[];
    currentRanges: (string | null)[];
    previousRanges: (string | null)[];
    currTotalKwh: number;
    prevTotalKwh: number;
    hasData: boolean;
  }>;
}> {
  const cacheKey = `${currentMonth}_${comparisonMonth}`;
  const now = Date.now();
  if (force) {
    equipmentBatchCache.delete(cacheKey);
  }
  const cached = equipmentBatchCache.get(cacheKey);
  if (!force && cached && cached.expiresAt > now) {
    return cached.data;
  }

  if (equipmentBatchInflight.has(cacheKey)) {
    return equipmentBatchInflight.get(cacheKey)!;
  }

  const queryPromise = (async () => {
    try {
      const result = await doComputeEquipmentMonthlyBatch(currentMonth, comparisonMonth);
      equipmentBatchCache.set(cacheKey, { data: result, expiresAt: Date.now() + 30000 });
      return result;
    } finally {
      equipmentBatchInflight.delete(cacheKey);
    }
  })();

  equipmentBatchInflight.set(cacheKey, queryPromise);
  return queryPromise;
}

interface PmSeriesPoint {
  tsMs: number;
  val: number | null;
  power: number | null;
  status: boolean;
}

/**
 * Compute exact consumption delta (kWh) between two valid cumulative register snapshots directly from PostgreSQL.
 * All 59 Power Meters now report cumulative active_energy directly in kWh (no MWh scaling or 65.535 modulo distortion).
 * Only rejects extreme hardware register corruption spikes (e.g. > 50,000 kWh in a single step or physically impossible jumps).
 */
function computePmStepDiff(
  prev: PmSeriesPoint,
  curr: PmSeriesPoint
): { diff: number; rejectedSpike: boolean } {
  const pVal = prev.val;
  const cVal = curr.val;
  if (pVal === null || cVal === null || pVal <= 0 || cVal <= 0) {
    return { diff: 0, rejectedSpike: false };
  }

  const dtMs = curr.tsMs - prev.tsMs;
  if (dtMs <= 0 || dtMs > 168 * 3600 * 1000) {
    return { diff: 0, rejectedSpike: false };
  }
  const dtH = dtMs / 3600000;

  const rawDiff = cVal - pVal;
  if (rawDiff <= 0) {
    return { diff: 0, rejectedSpike: false };
  }

  // Guard against extreme Modbus/eWON register corruption bounces (e.g. PM140 ±912M kWh jumps)
  if (rawDiff > Math.max(50000, dtH * 5000)) {
    return { diff: 0, rejectedSpike: true };
  }

  const pKw = prev.power !== null && prev.power >= 0 && prev.power < 20000 ? prev.power : null;
  const cKw = curr.power !== null && curr.power >= 0 && curr.power < 20000 ? curr.power : null;
  const maxKw = pKw !== null && cKw !== null ? Math.max(pKw, cKw) : (pKw ?? cKw ?? null);
  if (maxKw !== null && rawDiff > Math.max(5000, maxKw * dtH * 15 + 500)) {
    return { diff: 0, rejectedSpike: true };
  }

  return { diff: rawDiff, rejectedSpike: false };
}

function getWibMonthAndDay(tsMs: number): { monthKey: string; day: number } {
  const wibTime = new Date(tsMs + 7 * 60 * 60 * 1000);
  const y = wibTime.getUTCFullYear();
  const m = String(wibTime.getUTCMonth() + 1).padStart(2, "0");
  return { monthKey: `${y}-${m}`, day: wibTime.getUTCDate() };
}

type DailyTimeBounds = { minMs: number; maxMs: number };

function getWibDayStartMs(year: number, month: number, day: number): number {
  return Date.UTC(year, month - 1, day, 0, 0, 0) - 7 * 60 * 60 * 1000;
}

function formatWibHm(tsMs: number): string {
  const wib = new Date(tsMs + 7 * 60 * 60 * 1000);
  const hh = String(wib.getUTCHours()).padStart(2, "0");
  const mm = String(wib.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function formatWibDayReadingRange(
  year: number,
  month: number,
  day: number,
  bounds: DailyTimeBounds | null
): string | null {
  if (!bounds || !Number.isFinite(bounds.minMs) || !Number.isFinite(bounds.maxMs) || bounds.maxMs <= bounds.minMs) {
    return null;
  }
  const dayStartMs = getWibDayStartMs(year, month, day);
  const dayEndMs = dayStartMs + 24 * 60 * 60 * 1000;
  const clampedMin = Math.max(dayStartMs, bounds.minMs);
  const clampedMax = Math.min(dayEndMs, bounds.maxMs);
  if (clampedMax <= clampedMin) return null;

  const startHm = formatWibHm(clampedMin);
  const isFullDayEnd = clampedMax >= dayEndMs;
  const endHm = isFullDayEnd ? "23:59" : formatWibHm(clampedMax);

  const totalMins = Math.max(1, Math.round((clampedMax - clampedMin) / 60000));
  const hrs = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  const durText =
    hrs > 0 && mins > 0
      ? `${hrs} jam ${mins} mnt`
      : hrs > 0
      ? `${hrs} jam`
      : `${mins} mnt`;

  return `${startHm} - ${endHm} WIB (${durText})`;
}

async function doComputeEquipmentMonthlyBatch(
  currentMonth: string,
  comparisonMonth: string
) {
  const pool = getPostgresPool();
  const months = [currentMonth, comparisonMonth].sort();
  const earlierMonth = months[0];
  const laterMonth = months[1];

  const [lYear, lMonth] = laterMonth.split("-").map(Number);
  const lDays = new Date(lYear, lMonth, 0).getDate();
  const pad = (n: number) => String(n).padStart(2, "0");

  // Interval [T, T+1h) is attributed to T (prev.ts), so query starts cleanly at 00:00:00 of day 1
  // and extends 2h past last day 23:59:59 to include the closing 00:00 boundary of the next month
  const fromQueryVal = `${earlierMonth}-01 00:00:00`;
  const toBaseMs = new Date(`${laterMonth}-${pad(lDays)}T23:59:59+07:00`).getTime();
  const toQueryVal = getWibDateTime(new Date(toBaseMs + 2 * 60 * 60 * 1000)).tStampStr;

  const syncedNow = getSyncedNow();
  const currentMonthStr = getWibDateTime(syncedNow).dateStr.slice(0, 7);
  const minProgressiveFromStr = getWibDateTime(new Date(syncedNow.getTime() - 3 * 60 * 60 * 1000)).tStampStr;

  // 1. Fetch hourly main-table telemetry (including cubicles from their dedicated tables)
  const pmSql = `
    SELECT DISTINCT ON (UPPER(pm_id), date_trunc('hour', t_stamp))
      UPPER(pm_id) as pm_id,
      to_char(t_stamp, 'YYYY-MM-DD"T"HH24:MI:SS"+07:00"') as t_stamp,
      active_energy::float as value,
      active_power_total::float as power,
      status
    FROM electric_pm_telemetry
    WHERE t_stamp >= $1 AND t_stamp <= $2
      AND UPPER(pm_id) NOT IN ('PM410', 'PM411', 'PM412')
      AND active_energy IS NOT NULL AND active_energy > 0
    ORDER BY UPPER(pm_id), date_trunc('hour', t_stamp) ASC, t_stamp ASC
  `;

  const [pmRes, plnRes, wf1Res, wf2Res] = await Promise.all([
    pool.query(pmSql, [fromQueryVal, toQueryVal]),
    pool.query(`
      SELECT DISTINCT ON (date_trunc('hour', t_stamp))
        'PM410' as pm_id,
        to_char(t_stamp, 'YYYY-MM-DD"T"HH24:MI:SS"+07:00"') as t_stamp,
        active_energy::float as value,
        (active_power::float / 1000.0) as power,
        status_pm8000 as status
      FROM electric_pln_telemetry
      WHERE t_stamp >= $1 AND t_stamp <= $2
        AND active_energy IS NOT NULL AND active_energy > 0
      ORDER BY date_trunc('hour', t_stamp) ASC, t_stamp ASC
    `, [fromQueryVal, toQueryVal]),
    pool.query(`
      SELECT DISTINCT ON (date_trunc('hour', t_stamp))
        'PM411' as pm_id,
        to_char(t_stamp, 'YYYY-MM-DD"T"HH24:MI:SS"+07:00"') as t_stamp,
        active_energy::float as value,
        active_power_total::float as power,
        status_pm5500 as status
      FROM electric_wf1_telemetry
      WHERE t_stamp >= $1 AND t_stamp <= $2
        AND active_energy IS NOT NULL AND active_energy > 0
      ORDER BY date_trunc('hour', t_stamp) ASC, t_stamp ASC
    `, [fromQueryVal, toQueryVal]),
    pool.query(`
      SELECT DISTINCT ON (date_trunc('hour', t_stamp))
        'PM412' as pm_id,
        to_char(t_stamp, 'YYYY-MM-DD"T"HH24:MI:SS"+07:00"') as t_stamp,
        active_energy::float as value,
        active_power_total::float as power,
        status_pm5500 as status
      FROM electric_wf2_telemetry
      WHERE t_stamp >= $1 AND t_stamp <= $2
        AND active_energy IS NOT NULL AND active_energy > 0
      ORDER BY date_trunc('hour', t_stamp) ASC, t_stamp ASC
    `, [fromQueryVal, toQueryVal])
  ]);

  // 2. Fetch recent 3h minute telemetry ONLY when the active current month is requested
  //    (for smooth running-hour progressive updates without full-month minute table scans)
  let pmMinRows: any[] = [];
  const needProgressive = currentMonth === currentMonthStr || comparisonMonth === currentMonthStr;
  if (needProgressive) {
    try {
      const minRes = await Promise.all([
        pool.query(`
          SELECT UPPER(pm_id) as pm_id,
                 to_char(t_stamp, 'YYYY-MM-DD"T"HH24:MI:SS"+07:00"') as t_stamp,
                 active_energy::float as value,
                 active_power_total::float as power,
                 status
          FROM electric_pm_telemetry_minute
          WHERE t_stamp >= $1 AND t_stamp <= $2
            AND UPPER(pm_id) NOT IN ('PM410', 'PM411', 'PM412')
            AND active_energy IS NOT NULL AND active_energy > 0
          ORDER BY UPPER(pm_id), t_stamp ASC
        `, [minProgressiveFromStr, toQueryVal]),
        pool.query(`SELECT 'PM410' as pm_id, to_char(t_stamp, 'YYYY-MM-DD"T"HH24:MI:SS"+07:00"') as t_stamp, active_energy::float as value, (active_power::float / 1000.0) as power, status_pm8000 as status FROM electric_pln_telemetry_minute WHERE t_stamp >= $1 AND active_energy IS NOT NULL AND active_energy > 0 ORDER BY t_stamp ASC`, [minProgressiveFromStr]),
        pool.query(`SELECT 'PM411' as pm_id, to_char(t_stamp, 'YYYY-MM-DD"T"HH24:MI:SS"+07:00"') as t_stamp, active_energy::float as value, active_power_total::float as power, status_pm5500 as status FROM electric_wf1_telemetry_minute WHERE t_stamp >= $1 AND active_energy IS NOT NULL AND active_energy > 0 ORDER BY t_stamp ASC`, [minProgressiveFromStr]),
        pool.query(`SELECT 'PM412' as pm_id, to_char(t_stamp, 'YYYY-MM-DD"T"HH24:MI:SS"+07:00"') as t_stamp, active_energy::float as value, active_power_total::float as power, status_pm5500 as status FROM electric_wf2_telemetry_minute WHERE t_stamp >= $1 AND active_energy IS NOT NULL AND active_energy > 0 ORDER BY t_stamp ASC`, [minProgressiveFromStr])
      ]);
      pmMinRows = minRes.flatMap(r => r.rows);
    } catch (e: any) {
      console.warn("Minute table query fallback warning:", e.message);
    }
  }

  // Group hourly and minute records cleanly by pm_id
  const pmHourlyRecords = new Map<string, PmSeriesPoint[]>();
  const pmMinuteRecords = new Map<string, PmSeriesPoint[]>();

  const toSeriesPoint = (row: any): PmSeriesPoint => {
    const tsMs = new Date(row.t_stamp).getTime();
    const rawVal = row.value !== null && row.value !== undefined ? Number(row.value) : null;
    const statusOk = row.status !== false;
    return {
      tsMs,
      val: statusOk && rawVal !== null && Number.isFinite(rawVal) && rawVal > 0 ? rawVal : null,
      power: row.power !== null && row.power !== undefined ? Number(row.power) : null,
      status: statusOk
    };
  };

  for (const r of [...pmRes.rows, ...plnRes.rows, ...wf1Res.rows, ...wf2Res.rows]) {
    const id = r.pm_id;
    if (!pmHourlyRecords.has(id)) pmHourlyRecords.set(id, []);
    pmHourlyRecords.get(id)!.push(toSeriesPoint(r));
  }

  for (const r of pmMinRows) {
    const id = r.pm_id;
    if (!pmMinuteRecords.has(id)) pmMinuteRecords.set(id, []);
    pmMinuteRecords.get(id)!.push(toSeriesPoint(r));
  }

  // Prepare output containers for all standard and custom configured PMs
  const [currY, currM] = currentMonth.split("-").map(Number);
  const [compY, compM] = comparisonMonth.split("-").map(Number);
  const daysInCurr = new Date(currY, currM, 0).getDate();
  const daysInComp = new Date(compY, compM, 0).getDate();

  const results: Record<string, {
    pmId: string;
    label: string;
    current: number[];
    previous: number[];
    currentRanges: (string | null)[];
    previousRanges: (string | null)[];
    currTotalKwh: number;
    prevTotalKwh: number;
    hasData: boolean;
  }> = {};

  for (const pmId of Object.keys(PM_DEFAULT_LABELS)) {
    results[pmId] = {
      pmId,
      label: PM_DEFAULT_LABELS[pmId] || pmId,
      current: new Array(daysInCurr).fill(0),
      previous: new Array(daysInComp).fill(0),
      currentRanges: new Array(daysInCurr).fill(null),
      previousRanges: new Array(daysInComp).fill(null),
      currTotalKwh: 0,
      prevTotalKwh: 0,
      hasData: false
    };
  }

  try {
    const customConfigRes = await pool.query(`
      SELECT config_key, label, value FROM electricity_config WHERE config_type IN ('pm_registry', 'equipment_display')
    `);
    for (const row of customConfigRes.rows) {
      const val = row.value || {};
      const pmId = String(val.pm_id || row.config_key).toUpperCase();
      if (!results[pmId]) {
        results[pmId] = {
          pmId,
          label: row.label || pmId,
          current: new Array(daysInCurr).fill(0),
          previous: new Array(daysInComp).fill(0),
          currentRanges: new Array(daysInCurr).fill(null),
          previousRanges: new Array(daysInComp).fill(null),
          currTotalKwh: 0,
          prevTotalKwh: 0,
          hasData: false
        };
      }
    }
  } catch {}

  const recordReadingWindow = (
    currBoundsArr: (DailyTimeBounds | null)[],
    compBoundsArr: (DailyTimeBounds | null)[],
    startTsMs: number,
    endTsMs: number
  ) => {
    if (endTsMs <= startTsMs || endTsMs - startTsMs > 168 * 3600000) return;
    let cursor = startTsMs;
    while (cursor < endTsMs) {
      const { monthKey, day } = getWibMonthAndDay(cursor);
      const [y, m] = monthKey.split("-").map(Number);
      const nextMidnightMs = getWibDayStartMs(y, m, day) + 24 * 60 * 60 * 1000;
      const segEnd = Math.min(endTsMs, nextMidnightMs);
      if (segEnd > cursor) {
        if (monthKey === currentMonth && day >= 1 && day <= daysInCurr) {
          const prevB = currBoundsArr[day - 1];
          currBoundsArr[day - 1] = prevB
            ? { minMs: Math.min(prevB.minMs, cursor), maxMs: Math.max(prevB.maxMs, segEnd) }
            : { minMs: cursor, maxMs: segEnd };
        } else if (monthKey === comparisonMonth && day >= 1 && day <= daysInComp) {
          const prevB = compBoundsArr[day - 1];
          compBoundsArr[day - 1] = prevB
            ? { minMs: Math.min(prevB.minMs, cursor), maxMs: Math.max(prevB.maxMs, segEnd) }
            : { minMs: cursor, maxMs: segEnd };
        }
      }
      cursor = segEnd;
    }
  };

  const addDailyDiff = (currDaily: number[], compDaily: number[], startTsMs: number, endTsMs: number, diff: number) => {
    if (diff <= 0) return;
    const dtHours = Math.round((endTsMs - startTsMs) / 3600000);
    // For multi-hour intervals (e.g. reconnect after brief disconnect or crossing midnight),
    // distribute proportionally across each hourly slot while preserving 100% of total DB kWh
    if (dtHours >= 2 && dtHours <= 168) {
      const slotDiff = diff / dtHours;
      for (let step = 0; step < dtHours; step++) {
        const { monthKey, day } = getWibMonthAndDay(startTsMs + step * 3600000);
        if (monthKey === currentMonth && day >= 1 && day <= daysInCurr) {
          currDaily[day - 1] += slotDiff;
        } else if (monthKey === comparisonMonth && day >= 1 && day <= daysInComp) {
          compDaily[day - 1] += slotDiff;
        }
      }
      return;
    }
    const { monthKey, day } = getWibMonthAndDay(startTsMs);
    if (monthKey === currentMonth && day >= 1 && day <= daysInCurr) {
      currDaily[day - 1] += diff;
    } else if (monthKey === comparisonMonth && day >= 1 && day <= daysInComp) {
      compDaily[day - 1] += diff;
    }
  };

  const allActivePms = new Set<string>([...pmHourlyRecords.keys(), ...pmMinuteRecords.keys()]);
  for (const pmId of allActivePms) {
    const hRecords = (pmHourlyRecords.get(pmId) || []).sort((a, b) => a.tsMs - b.tsMs);
    const mRecords = (pmMinuteRecords.get(pmId) || []).sort((a, b) => a.tsMs - b.tsMs);

    const currDaily = new Array(daysInCurr).fill(0);
    const compDaily = new Array(daysInComp).fill(0);
    const currBounds: (DailyTimeBounds | null)[] = new Array(daysInCurr).fill(null);
    const compBounds: (DailyTimeBounds | null)[] = new Array(daysInComp).fill(null);

    // Completed hourly intervals: exact DB cumulative delta with transient corruption spike rejection
    let lastValidHourly: PmSeriesPoint | null = null;
    for (const curr of hRecords) {
      if (curr.val === null || curr.val <= 0) continue;
      if (lastValidHourly !== null) {
        const { diff, rejectedSpike } = computePmStepDiff(lastValidHourly, curr);
        if (rejectedSpike) continue;
        if (lastValidHourly.val !== null && curr.val >= lastValidHourly.val) {
          recordReadingWindow(currBounds, compBounds, lastValidHourly.tsMs, curr.tsMs);
        }
        addDailyDiff(currDaily, compDaily, lastValidHourly.tsMs, curr.tsMs, diff);
      }
      lastValidHourly = curr;
    }

    // Running-hour progressive accumulation from the last completed hourly point via minute telemetry
    if (needProgressive && mRecords.length > 0) {
      const validMins = mRecords.filter(m => m.val !== null && m.val > 0);
      const startFromTs = lastValidHourly ? lastValidHourly.tsMs : 0;
      const tailMins = validMins.filter(m => m.tsMs > startFromTs);
      let prevMin = lastValidHourly ?? (tailMins.length > 0 ? tailMins[0] : null);
      const startIdx = lastValidHourly ? 0 : 1;

      if (prevMin) {
        for (let i = startIdx; i < tailMins.length; i++) {
          const mr = tailMins[i];
          const { diff: stepDiff, rejectedSpike } = computePmStepDiff(prevMin, mr);
          if (rejectedSpike) continue;
          if (prevMin.val !== null && mr.val !== null && mr.val < prevMin.val) continue;
          recordReadingWindow(currBounds, compBounds, prevMin.tsMs, mr.tsMs);
          addDailyDiff(currDaily, compDaily, prevMin.tsMs, mr.tsMs, stepDiff);
          prevMin = mr;
        }
      }
    }

    const currentRounded = currDaily.map(v => Math.round(v * 1000) / 1000);
    const compRounded = compDaily.map(v => Math.round(v * 1000) / 1000);
    const currentRanges = currBounds.map((b, idx) => formatWibDayReadingRange(currY, currM, idx + 1, b));
    const previousRanges = compBounds.map((b, idx) => formatWibDayReadingRange(compY, compM, idx + 1, b));
    const currTotal = Math.round(currentRounded.reduce((a, b) => a + b, 0) * 1000) / 1000;
    const compTotal = Math.round(compRounded.reduce((a, b) => a + b, 0) * 1000) / 1000;
    const label = results[pmId]?.label || PM_DEFAULT_LABELS[pmId] || pmId;

    results[pmId] = {
      pmId,
      label,
      current: currentRounded,
      previous: compRounded,
      currentRanges,
      previousRanges,
      currTotalKwh: currTotal,
      prevTotalKwh: compTotal,
      hasData: currTotal > 0 || compTotal > 0
    };
  }

  // Populate alias keys for convenient lookup by name or seriesKey
  for (const [alias, pmId] of Object.entries(EQUIPMENT_NAME_TO_PM)) {
    if (results[pmId]) {
      results[alias] = results[pmId];
    }
  }

  // Also map custom equipment alias keys
  try {
    const customConfigRes = await pool.query(`
      SELECT config_key, label, value FROM electricity_config WHERE config_type IN ('pm_registry', 'equipment_display')
    `);
    for (const row of customConfigRes.rows) {
      const val = row.value || {};
      const pmId = String(val.pm_id || row.config_key).toUpperCase();
      if (results[pmId]) {
        if (row.label) results[row.label.toLowerCase()] = results[pmId];
        if (val.seriesKey) results[String(val.seriesKey).toLowerCase()] = results[pmId];
      }
    }
  } catch {}

  return {
    currentMonth,
    comparisonMonth,
    daysInCurrent: daysInCurr,
    daysInComparison: daysInComp,
    data: results
  };
}

/**
 * Batch endpoint for all 57 equipment units monthly daily analytics
 * GET /analytics/electricity/equipment-monthly-batch?currentMonth=YYYY-MM&comparisonMonth=YYYY-MM
 */
export const getEquipmentMonthlyBatchAnalyticsHandler = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const defaultWibMonth = getWibDateTime(getSyncedNow()).dateStr.slice(0, 7);
    const currentMonth = (req.query.currentMonth as string) || defaultWibMonth; // YYYY-MM
    const force = req.query.force === "true";
    let comparisonMonth = req.query.comparisonMonth as string | undefined;
    if (!comparisonMonth) {
      const [currY, currM] = currentMonth.split("-").map(Number);
      const prevDate = new Date(currY, currM - 2, 1);
      comparisonMonth = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, "0")}`;
    }

    const batchData = await computeEquipmentMonthlyBatch(currentMonth, comparisonMonth, force);
    res.json({
      success: true,
      ...batchData
    });
  } catch (err) {
    next(err);
  }
};

/**
 * Single equipment monthly daily analytics endpoint
 * GET /analytics/electricity/equipment-monthly?pmId=...&machine=...&currentMonth=YYYY-MM&comparisonMonth=YYYY-MM
 */
export const getEquipmentMonthlyAnalyticsHandler = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const rawPmId = req.query.pmId as string | undefined;
    const configKey = req.query.configKey as string | undefined;
    const machine = req.query.machine as string | undefined;
    const defaultWibMonth = getWibDateTime(getSyncedNow()).dateStr.slice(0, 7);
    const currentMonth = (req.query.currentMonth as string) || defaultWibMonth; // YYYY-MM
    
    // Comparison month defaults to previous month
    let comparisonMonth = req.query.comparisonMonth as string | undefined;
    if (!comparisonMonth) {
      const [currY, currM] = currentMonth.split("-").map(Number);
      const prevDate = new Date(currY, currM - 2, 1);
      comparisonMonth = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, "0")}`;
    }

    const pool = getPostgresPool();
    let targetPmId: string | null = null;
    let targetLabel: string = machine || rawPmId || configKey || "Equipment";

    // 1. If explicit pmId provided
    if (rawPmId && rawPmId.trim()) {
      targetPmId = rawPmId.trim().toUpperCase();
    }

    // 2. Machine lookup
    if (!targetPmId && machine) {
      const normMachine = machine.toLowerCase().trim();
      targetPmId = EQUIPMENT_NAME_TO_PM[normMachine] || null;
      if (!targetPmId) {
        try {
          const cfgRes = await pool.query(`SELECT config_key, label, value FROM electricity_config WHERE LOWER(label) = LOWER($1) LIMIT 1`, [machine.trim()]);
          if (cfgRes.rows.length > 0) {
            const val = cfgRes.rows[0].value || {};
            targetPmId = (val.pm_id || val.json_key || cfgRes.rows[0].config_key).toUpperCase();
            targetLabel = cfgRes.rows[0].label || targetLabel;
          }
        } catch {}
      }
    }

    // 3. Look up configKey if pmId not resolved
    if (!targetPmId && configKey) {
      try {
        const cfgRes = await pool.query(`SELECT config_key, label, value FROM electricity_config WHERE config_key = $1 LIMIT 1`, [configKey]);
        if (cfgRes.rows.length > 0) {
          const val = cfgRes.rows[0].value || {};
          targetPmId = (val.pm_id || val.json_key || cfgRes.rows[0].config_key).toUpperCase();
          targetLabel = cfgRes.rows[0].label || targetLabel;
        }
      } catch {}
    }

    if (!targetPmId) {
      targetPmId = (rawPmId || configKey || machine || "UNKNOWN").toUpperCase().replace(/[^A-Z0-9_]/g, "");
    }

    if (PM_DEFAULT_LABELS[targetPmId]) {
      targetLabel = PM_DEFAULT_LABELS[targetPmId];
    }

    const force = req.query.force === "true";
    const batchData = await computeEquipmentMonthlyBatch(currentMonth, comparisonMonth, force);
    const itemData = batchData.data[targetPmId] || {
      pmId: targetPmId,
      label: targetLabel,
      current: new Array(batchData.daysInCurrent).fill(0),
      previous: new Array(batchData.daysInComparison).fill(0),
      currentRanges: new Array(batchData.daysInCurrent).fill(null),
      previousRanges: new Array(batchData.daysInComparison).fill(null),
      currTotalKwh: 0,
      prevTotalKwh: 0,
      hasData: false
    };

    res.json({
      pmId: targetPmId,
      label: itemData.label || targetLabel,
      currentMonth: {
        month: currentMonth,
        daysInMonth: batchData.daysInCurrent,
        totalKwh: itemData.currTotalKwh,
        daily: itemData.current,
        dailyRanges: itemData.currentRanges || [],
        hasData: itemData.currTotalKwh > 0
      },
      comparisonMonth: {
        month: comparisonMonth,
        daysInMonth: batchData.daysInComparison,
        totalKwh: itemData.prevTotalKwh,
        daily: itemData.previous,
        dailyRanges: itemData.previousRanges || [],
        hasData: itemData.prevTotalKwh > 0
      },
      hasData: itemData.hasData
    });
  } catch (err) {
    next(err);
  }
};

export const getIncomingHourlyTrendHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { deviceId } = req.query;
    const dev = typeof deviceId === "string" ? deviceId : "Cubicle_PLN_PM8000";
    const dbPoints = await getIncomingTrend1hFromDb(dev);
    const memTrend = getIncomingHourlyTrend(dev);
    const memPoints = memTrend?.points || [];

    // Merge DB points and live memory points seamlessly so real-time stream is never truncated
    const bucketMap = new Map<number, any>();
    for (const p of dbPoints) {
      if (p.ts) {
        const bucket = Math.round(Number(p.ts) / 3000) * 3000;
        bucketMap.set(bucket, p);
      }
    }
    for (const p of memPoints) {
      if (p.ts) {
        const bucket = Math.round(Number(p.ts) / 3000) * 3000;
        bucketMap.set(bucket, p);
      }
    }
    const points = Array.from(bucketMap.values()).sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0));
    const wib = getWibDateTime(new Date());
    const telemetry = getLatestIncomingTelemetry(dev);
    res.json({ success: true, data: { hour: wib.hour, points, telemetry } });
  } catch (err) {
    next(err);
  }
};

export const getElectricityLiveHandler = async (
  _req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const live = getLatestElectricityOverviewLive();
    res.json({ success: true, data: live });
  } catch (err) {
    next(err);
  }
};

let coldStartDistCache: { data: any; expiresAt: number } | null = null;

const MAIN_TRAFO_PM_IDS = ["PM139", "PM136", "PM135", "PM133", "PM201", "PM202", "PM327"] as const;
const MAX_SINGLE_TRAFO_KW = 2500; // Largest main trafo is 2,000 kVA; guards against resets / pre-fix jumps

interface MainTrafoCumulativeBaseline {
  pmId: string;
  sinceTs: string;
  lastHourlyTs: string;
  lastHourlyMs: number;
  lastHourlyAe: number;
  latestMinuteAe: number | null;
  completedKwh: number;
  completedLwbpKwh: number;
  completedWbpKwh: number;
  completedCost: number;
}

interface MainTrafoCumulativeCache {
  expiresAt: number;
  tariffs: ElectricityTariff[];
  byPm: Map<string, MainTrafoCumulativeBaseline>;
}

export interface MainTrafoCumulativeItem {
  totalKwh: number;
  lwbpKwh: number;
  wbpKwh: number;
  estimatedCost: number;
  sinceTs: string;
}

let mainTrafoCumulativeCache: MainTrafoCumulativeCache | null = null;
let mainTrafoCumulativeInflight: Promise<MainTrafoCumulativeCache | null> | null = null;

async function getMainTrafoCumulativeCache(): Promise<MainTrafoCumulativeCache | null> {
  const now = Date.now();
  if (mainTrafoCumulativeCache && mainTrafoCumulativeCache.expiresAt > now) {
    return mainTrafoCumulativeCache;
  }
  if (mainTrafoCumulativeInflight) {
    return mainTrafoCumulativeInflight;
  }

  mainTrafoCumulativeInflight = (async () => {
    try {
      const pool = getPostgresPool();
      const [cfgRes, hourlyRes, latestMinRes] = await Promise.all([
        pool.query("SELECT value FROM global_configs WHERE key = 'utility' LIMIT 1").catch(() => ({ rows: [] as any[] })),
        pool.query(
          `
          SELECT DISTINCT ON (UPPER(pm_id), date_trunc('hour', t_stamp))
            UPPER(pm_id) AS pm_id,
            to_char(t_stamp, 'YYYY-MM-DD HH24:MI:SS') AS ts_str,
            active_energy::float AS ae
          FROM electric_pm_telemetry
          WHERE UPPER(pm_id) = ANY($1::text[])
            AND active_energy IS NOT NULL AND active_energy > 0
            AND (status IS TRUE OR status IS NULL)
          ORDER BY UPPER(pm_id), date_trunc('hour', t_stamp) ASC, t_stamp ASC
          `,
          [Array.from(MAIN_TRAFO_PM_IDS)]
        ),
        pool.query(
          `
          SELECT DISTINCT ON (UPPER(pm_id))
            UPPER(pm_id) AS pm_id,
            active_energy::float AS ae
          FROM electric_pm_telemetry_minute
          WHERE UPPER(pm_id) = ANY($1::text[])
            AND active_energy IS NOT NULL AND active_energy > 0
            AND (status IS TRUE OR status IS NULL)
          ORDER BY UPPER(pm_id), t_stamp DESC
          `,
          [Array.from(MAIN_TRAFO_PM_IDS)]
        ).catch(() => ({ rows: [] as any[] }))
      ]);

      const configDoc = cfgRes.rows[0]?.value;
      const baseWbpRate = typeof configDoc?.wbpRate === "number" && configDoc.wbpRate > 0 ? configDoc.wbpRate : 1553.67;
      const baseLwbpRate = typeof configDoc?.lwbpRate === "number" && configDoc.lwbpRate > 0 ? configDoc.lwbpRate : 1035.78;
      const tariffs: ElectricityTariff[] =
        Array.isArray(configDoc?.electricityTariffs) && configDoc.electricityTariffs.length > 0
          ? configDoc.electricityTariffs
          : [{ validFrom: "2026-01", wbpRate: baseWbpRate, lwbpRate: baseLwbpRate }];

      const latestMinByPm = new Map<string, number>();
      for (const r of latestMinRes.rows) {
        const ae = Number(r.ae);
        if (r.pm_id && Number.isFinite(ae) && ae > 0) {
          latestMinByPm.set(String(r.pm_id).toUpperCase(), ae);
        }
      }

      const rowsByPm = new Map<string, { tsStr: string; tsMs: number; ae: number }[]>();
      for (const r of hourlyRes.rows) {
        const pmId = String(r.pm_id || "").toUpperCase();
        const tsStr = String(r.ts_str || "").split(".")[0];
        const ae = Number(r.ae);
        if (!pmId || !tsStr || !Number.isFinite(ae) || ae <= 0) continue;
        const tsMs = Date.parse(tsStr.replace(" ", "T") + "+07:00");
        if (!Number.isFinite(tsMs)) continue;
        const list = rowsByPm.get(pmId) || [];
        list.push({ tsStr, tsMs, ae });
        rowsByPm.set(pmId, list);
      }

      const byPm = new Map<string, MainTrafoCumulativeBaseline>();
      for (const pmId of MAIN_TRAFO_PM_IDS) {
        const rows = rowsByPm.get(pmId);
        if (!rows || rows.length === 0) continue;
        rows.sort((a, b) => a.tsMs - b.tsMs);

        let completedKwh = 0;
        let completedLwbpKwh = 0;
        let completedWbpKwh = 0;
        let completedCost = 0;

        for (let i = 1; i < rows.length; i++) {
          const prev = rows[i - 1];
          const curr = rows[i];
          const dtMs = curr.tsMs - prev.tsMs;
          if (dtMs <= 0) continue;
          const dtHours = Math.max(1, Math.round(dtMs / 3600_000));
          const diff = curr.ae - prev.ae;
          if (diff <= 0) continue;
          const avgKw = diff / dtHours;
          if (avgKw > MAX_SINGLE_TRAFO_KW) continue; // Ignore meter resets / unfixed register jumps

          // Attribute consumption hour-by-hour (Standar A: Meter(T+1) - Meter(T) belongs to hour T)
          // so WBP (17:00-21:59 WIB) vs LWBP tariff split is exact even across brief disconnects.
          const perHourKwh = diff / dtHours;
          for (let step = 0; step < dtHours; step++) {
            const slotWib = getWibDateTime(new Date(prev.tsMs + step * 3600_000));
            const tariff = getTariffForDate(slotWib.dateStr, tariffs);
            const isWbp = slotWib.hour >= 17 && slotWib.hour <= 21;
            completedKwh += perHourKwh;
            if (isWbp) {
              completedWbpKwh += perHourKwh;
              completedCost += perHourKwh * tariff.wbpRate;
            } else {
              completedLwbpKwh += perHourKwh;
              completedCost += perHourKwh * tariff.lwbpRate;
            }
          }
        }

        const first = rows[0];
        const last = rows[rows.length - 1];
        byPm.set(pmId, {
          pmId,
          sinceTs: first.tsStr,
          lastHourlyTs: last.tsStr,
          lastHourlyMs: last.tsMs,
          lastHourlyAe: last.ae,
          latestMinuteAe: latestMinByPm.get(pmId) ?? null,
          completedKwh,
          completedLwbpKwh,
          completedWbpKwh,
          completedCost,
        });
      }

      const nextCache: MainTrafoCumulativeCache = {
        expiresAt: Date.now() + 5 * 60_000,
        tariffs,
        byPm,
      };
      mainTrafoCumulativeCache = nextCache;
      return nextCache;
    } catch (err) {
      console.warn("[getMainTrafoCumulativeCache] Failed to compute main trafo cumulative consumption:", err);
      return mainTrafoCumulativeCache;
    } finally {
      mainTrafoCumulativeInflight = null;
    }
  })();

  return mainTrafoCumulativeInflight;
}

function buildMainTrafoCumulativePayload(
  cache: MainTrafoCumulativeCache | null,
  powerMeters: any[] | null | undefined
): Record<string, MainTrafoCumulativeItem> {
  const result: Record<string, MainTrafoCumulativeItem> = {};
  if (!cache || cache.byPm.size === 0) return result;

  const liveAeByPm = new Map<string, number>();
  if (Array.isArray(powerMeters)) {
    for (const pm of powerMeters) {
      const id = String(pm?.pm_id || "").toUpperCase();
      if (!id || pm?.status === false) continue;
      const ae = Number(pm?.active_energy);
      if (Number.isFinite(ae) && ae > 0) {
        liveAeByPm.set(id, ae);
      }
    }
  }

  const nowMs = Date.now();
  const nowWib = getWibDateTime(new Date(nowMs));
  const isLiveWbp = nowWib.hour >= 17 && nowWib.hour <= 21;
  const liveTariff = getTariffForDate(nowWib.dateStr, cache.tariffs);
  const liveRate = isLiveWbp ? liveTariff.wbpRate : liveTariff.lwbpRate;

  for (const [pmId, base] of cache.byPm.entries()) {
    const candidateAe = liveAeByPm.get(pmId) ?? base.latestMinuteAe ?? base.lastHourlyAe;
    const elapsedHours = Math.max(1, Math.min(24, Math.ceil((nowMs - base.lastHourlyMs) / 3600_000)));
    const rawExtra = candidateAe - base.lastHourlyAe;
    const liveExtraKwh = rawExtra > 0 && rawExtra <= MAX_SINGLE_TRAFO_KW * elapsedHours ? rawExtra : 0;

    const totalKwh = Number((base.completedKwh + liveExtraKwh).toFixed(1));
    const lwbpKwh = Number((base.completedLwbpKwh + (isLiveWbp ? 0 : liveExtraKwh)).toFixed(1));
    const wbpKwh = Number((base.completedWbpKwh + (isLiveWbp ? liveExtraKwh : 0)).toFixed(1));
    const estimatedCost = Math.round(base.completedCost + liveExtraKwh * liveRate);

    result[pmId] = {
      totalKwh,
      lwbpKwh,
      wbpKwh,
      estimatedCost,
      sinceTs: base.sinceTs,
    };
  }

  return result;
}

/**
 * Single atomic 1-second live snapshot endpoint for Power Distribution (/listrik/distribusi).
 * Reads exclusively from the scheduler's atomic in-memory snapshot (0 DB queries, <2ms latency),
 * eliminating race conditions and flickering between separate HTTP polls and WebSocket events.
 */
export const getPowerDistributionLiveHandler = async (
  _req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    const liveSnapshot = getLatestPowerDistributionLive();
    const trafoCache = await getMainTrafoCumulativeCache();
    if (liveSnapshot) {
      const trafoCumulative = buildMainTrafoCumulativePayload(trafoCache, liveSnapshot.powerMeters);
      return res.json({ success: true, data: { ...liveSnapshot, trafoCumulative } });
    }

    // Cold-start fallback only during the very first second after backend boot before scheduler commits snapshot #1
    const now = Date.now();
    if (coldStartDistCache && coldStartDistCache.expiresAt > now) {
      const trafoCumulative = buildMainTrafoCumulativePayload(trafoCache, coldStartDistCache.data?.powerMeters);
      return res.json({ success: true, data: { ...coldStartDistCache.data, trafoCumulative } });
    }

    const pool = getPostgresPool();
    const [plnRes, wf1Res, wf2Res, pltsRes, pmRes] = await Promise.all([
      pool.query(`SELECT status_pm8000, active_power, power_factor, volt_ll, volt_ab FROM electric_pln_telemetry_minute ORDER BY t_stamp DESC LIMIT 1`),
      pool.query(`SELECT status_pm5500, active_power_total, power_factor, volt_ll, volt_ab FROM electric_wf1_telemetry_minute ORDER BY t_stamp DESC LIMIT 1`),
      pool.query(`SELECT status_pm5500, active_power_total, power_factor, volt_ll, volt_ab FROM electric_wf2_telemetry_minute ORDER BY t_stamp DESC LIMIT 1`),
      pool.query(`SELECT DISTINCT ON (poi_id) poi_id, status, active_power, power_factor FROM electric_plts_telemetry ORDER BY poi_id, t_stamp DESC`),
      pool.query(`SELECT DISTINCT ON (pm_id) * FROM electric_pm_telemetry_minute ORDER BY pm_id, t_stamp DESC`)
    ]);

    const normKw = (v: any): number | null => {
      if (v === null || v === undefined || !Number.isFinite(Number(v))) return null;
      const n = Number(v);
      return Number((Math.abs(n) > 10000 ? n / 1000.0 : n).toFixed(1));
    };

    const plnRow = plnRes.rows[0];
    const wf1Row = wf1Res.rows[0];
    const wf2Row = wf2Res.rows[0];
    const p1 = pltsRes.rows.find((r: any) => r.poi_id === "POI_1");
    const p2 = pltsRes.rows.find((r: any) => r.poi_id === "POI_2");

    const coldData = {
      bootId: 0,
      seq: 0,
      serverTs: now,
      t_stamp: new Date(now),
      incoming: {
        pln: {
          status: plnRow ? (plnRow.status_pm8000 !== null ? Boolean(plnRow.status_pm8000) : true) : null,
          activePower: plnRow ? normKw(plnRow.active_power) : null,
          pf: plnRow?.power_factor !== null && plnRow?.power_factor !== undefined ? Number(plnRow.power_factor) : null,
          voltage: plnRow ? (plnRow.volt_ll !== null ? Number(plnRow.volt_ll) : (plnRow.volt_ab !== null ? Number(plnRow.volt_ab) : null)) : null
        },
        wf1: {
          status: wf1Row ? (wf1Row.status_pm5500 !== null ? Boolean(wf1Row.status_pm5500) : true) : null,
          activePower: wf1Row ? normKw(wf1Row.active_power_total) : null,
          pf: wf1Row?.power_factor !== null && wf1Row?.power_factor !== undefined ? Number(wf1Row.power_factor) : null,
          voltage: wf1Row ? (wf1Row.volt_ll !== null ? Number(wf1Row.volt_ll) : (wf1Row.volt_ab !== null ? Number(wf1Row.volt_ab) : null)) : null
        },
        wf2: {
          status: wf2Row ? (wf2Row.status_pm5500 !== null ? Boolean(wf2Row.status_pm5500) : true) : null,
          activePower: wf2Row ? normKw(wf2Row.active_power_total) : null,
          pf: wf2Row?.power_factor !== null && wf2Row?.power_factor !== undefined ? Number(wf2Row.power_factor) : null,
          voltage: wf2Row ? (wf2Row.volt_ll !== null ? Number(wf2Row.volt_ll) : (wf2Row.volt_ab !== null ? Number(wf2Row.volt_ab) : null)) : null
        }
      },
      solar: {
        online: Boolean(p1?.status || p2?.status),
        poi1: {
          status: p1 ? Boolean(p1.status) : null,
          activePower: p1?.status && p1?.active_power !== null ? Number(p1.active_power) : null,
          powerFactor: p1?.status && p1?.power_factor !== null ? Number(p1.power_factor) : null
        },
        poi2: {
          status: p2 ? Boolean(p2.status) : null,
          activePower: p2?.status && p2?.active_power !== null ? Number(p2.active_power) : null,
          powerFactor: p2?.status && p2?.power_factor !== null ? Number(p2.power_factor) : null
        }
      },
      powerMeters: pmRes.rows,
      trafoCumulative: buildMainTrafoCumulativePayload(trafoCache, pmRes.rows)
    };

    coldStartDistCache = { data: coldData, expiresAt: now + 3000 };
    return res.json({ success: true, data: coldData });
  } catch (err) {
    next(err);
  }
};

export const getCoolingVibrationTrend3sHandler = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const deviceId = typeof req.query.deviceId === "string" && req.query.deviceId.trim()
      ? req.query.deviceId.trim()
      : "cooling-water-1";
    const equipmentRaw = typeof req.query.equipment === "string"
      ? req.query.equipment.trim().toLowerCase()
      : "";

    if (equipmentRaw === "p11" || equipmentRaw === "p3") {
      const points = await getCoolingVibrationTrend3s(deviceId, equipmentRaw);
      return res.json({
        success: true,
        data: {
          deviceId,
          equipment: equipmentRaw,
          intervalSec: 3,
          windowSec: 3600,
          points
        }
      });
    }

    const [p11, p3] = await Promise.all([
      getCoolingVibrationTrend3s(deviceId, "p11"),
      getCoolingVibrationTrend3s(deviceId, "p3")
    ]);

    return res.json({
      success: true,
      data: {
        deviceId,
        intervalSec: 3,
        windowSec: 3600,
        p11,
        p3
      }
    });
  } catch (err) {
    next(err);
  }
};

export const getProcessDurationsHandler = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const unitId =
      typeof req.query.unitId === "string" && req.query.unitId.trim()
        ? req.query.unitId.trim()
        : "cooling-water-1";
    const machineCode =
      typeof req.query.machineCode === "string" && req.query.machineCode.trim()
        ? req.query.machineCode.trim().toUpperCase()
        : "ST-3";
    const limitRaw = Number(req.query.limit);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 1000) : 300;

    const data = await getMachineProcessDurations(unitId, machineCode, limit);
    return res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};



