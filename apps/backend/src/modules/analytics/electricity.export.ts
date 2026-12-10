import { getPostgresPool } from "../../database/postgres";
import { getMongoDb } from "../../database/mongo";
import { GLOBAL_CONFIG_COLLECTION } from "../../database/collections";
import ExcelJS from "exceljs";
import { ElectricityTariff, getTariffForDate } from "./electricity.analytics";
import { redistributePltsExportPoints } from "./solar.analytics";

export interface ElectricityExportParams {
  from: string; // YYYY-MM-DD
  to: string;   // YYYY-MM-DD
  resolution: "hour" | "day" | "week" | "month" | "year";
  sheets?: string; // comma-separated or "all"
}

export interface ElectricityExportItemSummary {
  no: number;
  name: string;
  itemName?: string;
  isSubFeeder?: boolean;
  lwbp: number;
  wbp: number;
  totalKwh: number;
  avgPowerFactor: number | null;
  estCost: number;
  estPenghematan: number;
  estNetCost: number;
}

export interface ElectricityExportDataRow {
  tgl_waktu: string;
  // PLN (Incoming)
  lwbp_pln: number;
  wbp_pln: number;
  total_pln: number;
  pf_pln: number | null;
  est_cost_pln: number;
  // Fact-1
  lwbp_wf1: number;
  wbp_wf1: number;
  total_wf1: number;
  pf_wf1: number | null;
  est_cost_wf1: number;
  // Fact-2
  lwbp_wf2: number;
  wbp_wf2: number;
  total_wf2: number;
  pf_wf2: number | null;
  est_cost_wf2: number;
  // PV Solar
  poi1_kwh: number;
  pf_poi1: number | null;
  poi2_kwh: number;
  pf_poi2: number | null;
  total_pv: number;
  est_cost_pv: number;
  // Financial
  est_saving: number;
  est_net_cost: number;
  // Power Factor (overall plant weighted average)
  pf: number | null;
}

export interface ElectricityExportResult {
  metadata: {
    from: string;
    to: string;
    resolution: string;
    exportedAt: string;
    company: string;
    totalRecords: number;
    lwbpRate: number;
    wbpRate: number;
    pvRate: number;
  };
  summary: {
    items: ElectricityExportItemSummary[];
    totalPlantLwbp: number;
    totalPlantWbp: number;
    totalPlantKwh: number;
    totalPlnKwh: number;
    totalSolarKwh: number;
    totalWf1Kwh: number;
    totalWf2Kwh: number;
    totalCost: number;
    totalPenghematan: number;
    totalNetCost: number;
    avgPowerFactor: number | null;
    solarSharePct?: number;
    totalPlnCost?: number;
    totalSolarCost?: number;
    totalSolarSavings?: number;
    maxPeakDemandKw?: number;
  };
  rows: ElectricityExportDataRow[];
  sheets: {
    overview?: any[];
    [key: string]: any[] | undefined;
  };
}

function parseWibTsToUtcMs(tsStr: string): number {
  const clean = (tsStr || "").split(".")[0].trim();
  const [dPart = "1970-01-01", tPart = "00:00:00"] = clean.split(" ");
  const [y, m, d] = dPart.split("-").map(Number);
  const [hh, mm = 0, ss = 0] = tPart.split(":").map(Number);
  return Date.UTC(y || 1970, (m || 1) - 1, d || 1, hh || 0, mm || 0, ss || 0);
}

function parseCleanPf(raw: any): number | null {
  if (raw === null || raw === undefined) return null;
  const num = Math.abs(Number(raw));
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.min(1.0, Number(num.toFixed(3)));
}

export async function getElectricityExportData(params: ElectricityExportParams): Promise<ElectricityExportResult> {
  const pool = getPostgresPool();
  const db = getMongoDb();
  const { from, to, resolution = "hour" } = params;

  const pad2 = (n: number) => String(n).padStart(2, "0");
  const nowWib = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const todayStr = `${nowWib.getUTCFullYear()}-${pad2(nowWib.getUTCMonth() + 1)}-${pad2(nowWib.getUTCDate())}`;
  const currentWibHour = nowWib.getUTCHours();

  const fromStr = `${from} 00:00:00`;
  const toStr = `${to} 23:59:59`;

  // 1. Load active utility tariffs from PostgreSQL global_configs (matching electricity.analytics.ts & solar.analytics.ts)
  let configDoc: any = null;
  try {
    const pgRes = await pool.query("SELECT value FROM global_configs WHERE key = 'utility' LIMIT 1");
    configDoc = pgRes.rows[0]?.value ?? null;
  } catch (err: any) {
    console.warn("Notice: Failed reading PostgreSQL utility tariff config for export:", err.message);
  }
  if (!configDoc && db) {
    try {
      configDoc = await db.collection(GLOBAL_CONFIG_COLLECTION).findOne({ key: "utility" });
    } catch (err: any) {
      console.warn("Notice: Using fallback tariffs for export:", err.message);
    }
  }

  const baseLwbpRate = typeof configDoc?.lwbpRate === "number" && configDoc.lwbpRate > 0 ? Number(configDoc.lwbpRate) : 1035.78;
  const baseWbpRate = typeof configDoc?.wbpRate === "number" && configDoc.wbpRate > 0 ? Number(configDoc.wbpRate) : 1553.67;
  const pvRate = typeof configDoc?.pvRate === "number" && configDoc.pvRate > 0 ? Number(configDoc.pvRate) : 549;
  const tariffs: ElectricityTariff[] =
    Array.isArray(configDoc?.electricityTariffs) && configDoc.electricityTariffs.length > 0
      ? configDoc.electricityTariffs
      : [{ validFrom: "2026-01", lwbpRate: baseLwbpRate, wbpRate: baseWbpRate }];

  const activeTariff = getTariffForDate(to || todayStr, tariffs);
  const lwbpRate = activeTariff.lwbpRate;
  const wbpRate = activeTariff.wbpRate;

  // 2. Query deduplicated hourly telemetry with ±14d boundary buffer so Standar A (Start-of-Interval)
  //    and multi-day post-disconnect redistribution match the dashboard 100% even across month boundaries.
  //    Exclude status=false disconnected frozen rows so cumulative reconnect spikes are distributed evenly.
  const [plnRes, wf1Res, wf2Res, pltsRes] = await Promise.all([
    pool.query(`
      SELECT DISTINCT ON (date_trunc('hour', t_stamp))
             to_char(t_stamp, 'YYYY-MM-DD HH24:MI:SS') as t_stamp_str,
             t_stamp, power_factor, active_energy::float as active_energy
      FROM electric_pln_telemetry
      WHERE t_stamp >= $1::timestamp - INTERVAL '14 days 2 hours'
        AND t_stamp <= LEAST((NOW() AT TIME ZONE 'Asia/Jakarta') + INTERVAL '2 hours', $2::timestamp + INTERVAL '14 days 2 hours')
        AND active_energy IS NOT NULL AND active_energy > 0
        AND (status_pm8000 IS TRUE OR status_pm8000 IS NULL)
      ORDER BY date_trunc('hour', t_stamp) ASC, t_stamp ASC
    `, [fromStr, toStr]),
    pool.query(`
      SELECT DISTINCT ON (date_trunc('hour', t_stamp))
             to_char(t_stamp, 'YYYY-MM-DD HH24:MI:SS') as t_stamp_str,
             t_stamp, power_factor, active_energy::float as active_energy
      FROM electric_wf1_telemetry
      WHERE t_stamp >= $1::timestamp - INTERVAL '14 days 2 hours'
        AND t_stamp <= LEAST((NOW() AT TIME ZONE 'Asia/Jakarta') + INTERVAL '2 hours', $2::timestamp + INTERVAL '14 days 2 hours')
        AND active_energy IS NOT NULL AND active_energy > 0
        AND (status_pm5500 IS TRUE OR status_pm5500 IS NULL)
      ORDER BY date_trunc('hour', t_stamp) ASC, t_stamp ASC
    `, [fromStr, toStr]),
    pool.query(`
      SELECT DISTINCT ON (date_trunc('hour', t_stamp))
             to_char(t_stamp, 'YYYY-MM-DD HH24:MI:SS') as t_stamp_str,
             t_stamp, power_factor, active_energy::float as active_energy
      FROM electric_wf2_telemetry
      WHERE t_stamp >= $1::timestamp - INTERVAL '14 days 2 hours'
        AND t_stamp <= LEAST((NOW() AT TIME ZONE 'Asia/Jakarta') + INTERVAL '2 hours', $2::timestamp + INTERVAL '14 days 2 hours')
        AND active_energy IS NOT NULL AND active_energy > 0
        AND (status_pm5500 IS TRUE OR status_pm5500 IS NULL)
      ORDER BY date_trunc('hour', t_stamp) ASC, t_stamp ASC
    `, [fromStr, toStr]),
    pool.query(`
      SELECT DISTINCT ON (poi_id, date_trunc('hour', t_stamp))
             to_char(date_trunc('hour', t_stamp), 'YYYY-MM-DD HH24:00:00') as t_stamp_str,
             date_trunc('hour', t_stamp) as t_stamp,
             poi_id, power_factor, total_kwh::float as active_energy
      FROM electric_plts_telemetry
      WHERE t_stamp >= $1::timestamp - INTERVAL '10 days 2 hours'
        AND t_stamp <= LEAST((NOW() AT TIME ZONE 'Asia/Jakarta') + INTERVAL '2 hours', $2::timestamp + INTERVAL '10 days 2 hours')
        AND total_kwh IS NOT NULL AND total_kwh > 0
      ORDER BY poi_id, date_trunc('hour', t_stamp) ASC, total_kwh DESC
    `, [fromStr, toStr])
  ]);

  const poi1Rows = pltsRes.rows.filter((r: any) => r.poi_id === "POI_1");
  const poi2Rows = pltsRes.rows.filter((r: any) => r.poi_id === "POI_2");

  interface HourlyPoint {
    timeStr: string;
    t_stamp: Date;
    lwbp: number;
    wbp: number;
    pf: number | null;
  }

  // Standar A (Start-of-Interval) across ALL 5 meters:
  // Meter(curr) - Meter(prev) belongs to prev's hourly slot (e.g. Meter(01:00) - Meter(00:00) = consumption of 00:00).
  // Never falls back to active_power (which is stored in Watts on electric_pln_telemetry).
  const computeHourlyPoints = (
    rows: any[],
    isSolar: boolean = false,
    applyDateFilter: boolean = true
  ): HourlyPoint[] => {
    const sorted = [...rows].sort((a, b) => (a.t_stamp_str || "").localeCompare(b.t_stamp_str || ""));
    const points: HourlyPoint[] = [];

    for (let i = 1; i < sorted.length; i++) {
      const curr = sorted[i];
      const prev = sorted[i - 1];
      const prevTimeStr = (prev.t_stamp_str || "").split(".")[0];
      const currTimeStr = (curr.t_stamp_str || "").split(".")[0];
      if (!prevTimeStr || !currTimeStr) continue;

      const currE = curr.active_energy !== null && curr.active_energy !== undefined ? Number(curr.active_energy) : null;
      const prevE = prev.active_energy !== null && prev.active_energy !== undefined ? Number(prev.active_energy) : null;
      if (currE === null || prevE === null || !Number.isFinite(currE) || !Number.isFinite(prevE) || currE <= 0 || prevE <= 0) {
        continue;
      }

      const [prevDateStr, prevClock = "00:00:00"] = prevTimeStr.split(" ");
      const [currDateStr, currClock = "00:00:00"] = currTimeStr.split(" ");
      const prevHour = parseInt(prevClock.split(":")[0], 10) || 0;
      const currHour = parseInt(currClock.split(":")[0], 10) || 0;
      const [py, pm, pd] = prevDateStr.split("-").map(Number);
      const [cy, cm, cd] = currDateStr.split("-").map(Number);
      const prevHourUtcMs = Date.UTC(py || 1970, (pm || 1) - 1, pd || 1, prevHour, 0, 0);
      const currHourUtcMs = Date.UTC(cy || 1970, (cm || 1) - 1, cd || 1, currHour, 0, 0);
      const dtMs = parseWibTsToUtcMs(currTimeStr) - parseWibTsToUtcMs(prevTimeStr);
      const dtHours = Math.max(1, Math.round((currHourUtcMs - prevHourUtcMs) / 3600000));

      let totalStepDiff = 0;
      let distributeSteps = 1;

      if (dtMs > 0) {
        if (isSolar) {
          if (dtMs <= 24 * 60 * 60 * 1000) {
            totalStepDiff = Math.max(0, currE - prevE);
          }
        } else if (dtMs <= 90 * 60 * 1000) {
          totalStepDiff = Math.max(0, currE - prevE);
          distributeSteps = 1;
        } else if (dtHours >= 2 && dtHours <= 14 * 24) {
          // Disconnect / missing-hour gap (up to 14 days): conserve 100% of meter delta evenly across gap hours
          const rawDiff = currE - prevE;
          if (rawDiff > 0 && rawDiff / dtHours <= 4500) {
            totalStepDiff = rawDiff;
            distributeSteps = dtHours;
          }
        }
      }

      const slotDiff = distributeSteps > 0 ? totalStepDiff / distributeSteps : 0;
      const prevPf = parseCleanPf(prev.power_factor);

      for (let step = 0; step < distributeSteps; step++) {
        const slotDt = new Date(prevHourUtcMs + step * 3600000);
        const slotDateStr = `${slotDt.getUTCFullYear()}-${pad2(slotDt.getUTCMonth() + 1)}-${pad2(slotDt.getUTCDate())}`;
        const slotHour = slotDt.getUTCHours();

        if (applyDateFilter && (slotDateStr < from || slotDateStr > to)) continue;

        const slotTimeStr = `${slotDateStr} ${pad2(slotHour)}:00:00`;
        const isWbp = slotHour >= 17 && slotHour <= 21;

        points.push({
          timeStr: slotTimeStr,
          t_stamp: new Date(`${slotDateStr}T${pad2(slotHour)}:00:00+07:00`),
          lwbp: isWbp ? 0 : slotDiff,
          wbp: isWbp ? slotDiff : 0,
          pf: step === 0 ? prevPf : null
        });
      }
    }

    return points;
  };

  let plnPoints = computeHourlyPoints(plnRes.rows, false, true);
  let wf1Points = computeHourlyPoints(wf1Res.rows, false, true);
  let wf2Points = computeHourlyPoints(wf2Res.rows, false, true);
  const rawPoi1Points = computeHourlyPoints(poi1Rows, true, false);
  const rawPoi2Points = computeHourlyPoints(poi2Rows, true, false);
  let poi1Points = redistributePltsExportPoints(rawPoi1Points, "poi1", todayStr).filter((p) => {
    const d = p.timeStr.substring(0, 10);
    return d >= from && d <= to;
  });
  let poi2Points = redistributePltsExportPoints(rawPoi2Points, "poi2", todayStr).filter((p) => {
    const d = p.timeStr.substring(0, 10);
    return d >= from && d <= to;
  });

  // 3. Progressive running-hour calculation for today (sequential minute deltas matching electricity.analytics.ts & solar.analytics.ts)
  const isTodayInRange = from <= todayStr && to >= todayStr;
  if (isTodayInRange) {
    const computeProgressiveSlot = async (
      minuteTable: string,
      hourlyTable: string,
      energyCol: string,
      slotHour: number,
      poiId?: string,
      inclusiveEnd: boolean = false
    ): Promise<HourlyPoint | null> => {
      if (slotHour < 0 || slotHour > 23) return null;
      const startStr = `${todayStr} ${pad2(slotHour)}:00:00`;
      const endDt = new Date(Date.UTC(
        parseInt(todayStr.slice(0, 4), 10),
        parseInt(todayStr.slice(5, 7), 10) - 1,
        parseInt(todayStr.slice(8, 10), 10),
        slotHour + 1, 0, 0
      ));
      const endStr = `${endDt.getUTCFullYear()}-${pad2(endDt.getUTCMonth() + 1)}-${pad2(endDt.getUTCDate())} ${pad2(endDt.getUTCHours())}:00:00`;
      const poiClause = poiId ? " AND poi_id = $3" : "";
      const paramsArr = poiId ? [startStr, endStr, poiId] : [startStr, endStr];
      const endOp = inclusiveEnd ? "<=" : "<";

      try {
        const minRes = await pool.query(`
          SELECT to_char(t_stamp, 'YYYY-MM-DD HH24:MI:SS') as ts_text,
                 ${energyCol}::float as val,
                 power_factor
          FROM ${minuteTable}
          WHERE t_stamp >= $1 AND t_stamp ${endOp} $2
            AND ${energyCol} IS NOT NULL AND ${energyCol} > 0
            ${poiClause}
          ORDER BY t_stamp ASC
        `, paramsArr);

        const rows = minRes.rows;
        let progKwh = 0;
        const pfVals: number[] = [];

        if (rows.length >= 2) {
          for (let i = 0; i < rows.length; i++) {
            const pfv = parseCleanPf(rows[i].power_factor);
            if (pfv !== null) pfVals.push(pfv);
            if (i > 0) {
              const pv = Number(rows[i - 1].val);
              const cv = Number(rows[i].val);
              if (pv > 0 && cv >= pv) {
                progKwh += cv - pv;
              }
            }
          }
        } else if (rows.length === 1 && Number(rows[0].val) > 0) {
          const pfv = parseCleanPf(rows[0].power_factor);
          if (pfv !== null) pfVals.push(pfv);
          const rowMin = parseInt(((rows[0].ts_text || "").split(" ")[1] || "00:00").split(":")[1] || "0", 10);
          if (rowMin > 0) {
            const baseParams = poiId ? [startStr, poiId] : [startStr];
            const basePoiClause = poiId ? " AND poi_id = $2" : "";
            const baseRes = await pool.query(`
              SELECT ${energyCol}::float as val
              FROM ${hourlyTable}
              WHERE t_stamp = $1 AND ${energyCol} IS NOT NULL AND ${energyCol} > 0 ${basePoiClause}
              LIMIT 1
            `, baseParams);
            const baseVal = baseRes.rows[0]?.val ? Number(baseRes.rows[0].val) : null;
            if (baseVal && Number(rows[0].val) >= baseVal) {
              progKwh = Number(rows[0].val) - baseVal;
            }
          }
        } else {
          return null;
        }

        const avgPf = pfVals.length > 0
          ? Math.min(1.0, Number((pfVals.reduce((a, b) => a + b, 0) / pfVals.length).toFixed(3)))
          : null;
        const isWbp = slotHour >= 17 && slotHour <= 21;
        return {
          timeStr: startStr,
          t_stamp: new Date(`${todayStr}T${pad2(slotHour)}:00:00+07:00`),
          lwbp: isWbp ? 0 : Math.max(0, progKwh),
          wbp: isWbp ? Math.max(0, progKwh) : 0,
          pf: avgPf
        };
      } catch {
        return null;
      }
    };

    const mergeProgressive = async (
      pts: HourlyPoint[],
      minuteTable: string,
      hourlyTable: string,
      energyCol: string,
      poiId?: string
    ): Promise<HourlyPoint[]> => {
      const result = [...pts];
      const hasSlot = (h: number) => result.some((p) => p.timeStr === `${todayStr} ${pad2(h)}:00:00`);

      // Transition protection for previous hour (H-1) if hourly snapshot hasn't closed yet
      if (currentWibHour > 0 && !hasSlot(currentWibHour - 1)) {
        const prevSlot = await computeProgressiveSlot(minuteTable, hourlyTable, energyCol, currentWibHour - 1, poiId, true);
        if (prevSlot && (prevSlot.lwbp + prevSlot.wbp > 0 || prevSlot.pf !== null)) {
          result.push(prevSlot);
        }
      }

      // Active running hour (H)
      const curSlotKey = `${todayStr} ${pad2(currentWibHour)}:00:00`;
      const curSlot = await computeProgressiveSlot(minuteTable, hourlyTable, energyCol, currentWibHour, poiId, false);
      if (curSlot) {
        const filtered = result.filter((p) => p.timeStr !== curSlotKey);
        filtered.push(curSlot);
        return filtered.sort((a, b) => a.timeStr.localeCompare(b.timeStr));
      }

      return result.sort((a, b) => a.timeStr.localeCompare(b.timeStr));
    };

    [plnPoints, wf1Points, wf2Points, poi1Points, poi2Points] = await Promise.all([
      mergeProgressive(plnPoints, "electric_pln_telemetry_minute", "electric_pln_telemetry", "active_energy"),
      mergeProgressive(wf1Points, "electric_wf1_telemetry_minute", "electric_wf1_telemetry", "active_energy"),
      mergeProgressive(wf2Points, "electric_wf2_telemetry_minute", "electric_wf2_telemetry", "active_energy"),
      mergeProgressive(poi1Points, "electric_plts_telemetry_minute", "electric_plts_telemetry", "total_kwh", "POI_1"),
      mergeProgressive(poi2Points, "electric_plts_telemetry_minute", "electric_plts_telemetry", "total_kwh", "POI_2")
    ]);
  }

  const formatBucketKey = (timeStr: string, res: ElectricityExportParams["resolution"]): string => {
    const dateStr = timeStr.substring(0, 10);
    const hourStr = timeStr.substring(11, 13);
    const y = dateStr.substring(0, 4);
    const m = dateStr.substring(5, 7);

    if (res === "hour") {
      return `${dateStr} ${hourStr}:00:00`;
    }
    if (res === "day") {
      return dateStr;
    }
    if (res === "week") {
      const [yearNum, monthNum, dayNum] = dateStr.split("-").map(Number);
      const dt = new Date(Date.UTC(yearNum, monthNum - 1, dayNum));
      const dayOfWeek = dt.getUTCDay() || 7;
      dt.setUTCDate(dt.getUTCDate() - dayOfWeek + 1);
      const my = dt.getUTCFullYear();
      const mm = pad2(dt.getUTCMonth() + 1);
      const md = pad2(dt.getUTCDate());
      return `${my}-${mm}-${md} (Minggu)`;
    }
    if (res === "month") {
      return `${y}-${m}`;
    }
    if (res === "year") {
      return `${y}`;
    }
    return `${dateStr} ${hourStr}:00:00`;
  };

  interface BucketAcc {
    lwbp: number;
    wbp: number;
    estCostRaw: number;
    estSavingRaw: number;
    avoidedCostRaw: number;
    pfWeightedSum: number;
    pfTotalKwh: number;
    pfList: number[];
  }

  const allBucketsMap = new Map<string, Map<string, BucketAcc>>();
  const seenTariffKeys = new Set<string>();

  const addPointsToBuckets = (points: HourlyPoint[], itemName: string, isSolar: boolean) => {
    for (const p of points) {
      const key = formatBucketKey(p.timeStr, resolution);
      if (!allBucketsMap.has(key)) {
        allBucketsMap.set(key, new Map());
      }
      const itemMap = allBucketsMap.get(key)!;
      if (!itemMap.has(itemName)) {
        itemMap.set(itemName, {
          lwbp: 0,
          wbp: 0,
          estCostRaw: 0,
          estSavingRaw: 0,
          avoidedCostRaw: 0,
          pfWeightedSum: 0,
          pfTotalKwh: 0,
          pfList: []
        });
      }
      const acc = itemMap.get(itemName)!;
      const kwh = p.lwbp + p.wbp;
      const pointDateStr = p.timeStr.substring(0, 10);
      const pointTariff = getTariffForDate(pointDateStr, tariffs);
      seenTariffKeys.add(`${pointTariff.lwbpRate}_${pointTariff.wbpRate}`);
      const avoidedPlnCost = p.lwbp * pointTariff.lwbpRate + p.wbp * pointTariff.wbpRate;

      acc.lwbp += p.lwbp;
      acc.wbp += p.wbp;
      acc.avoidedCostRaw += avoidedPlnCost;
      if (isSolar) {
        const pvCost = kwh * pvRate;
        acc.estCostRaw += pvCost;
        acc.estSavingRaw += Math.max(0, avoidedPlnCost - pvCost);
      } else {
        acc.estCostRaw += avoidedPlnCost;
      }

      if (p.pf !== null && p.pf !== undefined) {
        acc.pfWeightedSum += p.pf * kwh;
        acc.pfTotalKwh += kwh;
        acc.pfList.push(p.pf);
      }
    }
  };

  addPointsToBuckets(plnPoints, "Incoming PLN", false);
  addPointsToBuckets(wf1Points, "Fact-1", false);
  addPointsToBuckets(wf2Points, "Fact-2", false);
  addPointsToBuckets(poi1Points, "POI-1", true);
  addPointsToBuckets(poi2Points, "POI-2", true);

  const hasSingleTariff = seenTariffKeys.size <= 1;
  const sortedBucketKeys = Array.from(allBucketsMap.keys()).sort();

  const exportRows: ElectricityExportDataRow[] = [];

  const summaryMap: Record<string, {
    lwbp: number;
    wbp: number;
    pfWeightedSum: number;
    pfTotalKwh: number;
    pfList: number[];
    estCostRaw: number;
    estSavingRaw: number;
    avoidedCostRaw: number;
  }> = {
    "Incoming PLN": { lwbp: 0, wbp: 0, pfWeightedSum: 0, pfTotalKwh: 0, pfList: [], estCostRaw: 0, estSavingRaw: 0, avoidedCostRaw: 0 },
    "Fact-1": { lwbp: 0, wbp: 0, pfWeightedSum: 0, pfTotalKwh: 0, pfList: [], estCostRaw: 0, estSavingRaw: 0, avoidedCostRaw: 0 },
    "Fact-2": { lwbp: 0, wbp: 0, pfWeightedSum: 0, pfTotalKwh: 0, pfList: [], estCostRaw: 0, estSavingRaw: 0, avoidedCostRaw: 0 },
    "POI-1": { lwbp: 0, wbp: 0, pfWeightedSum: 0, pfTotalKwh: 0, pfList: [], estCostRaw: 0, estSavingRaw: 0, avoidedCostRaw: 0 },
    "POI-2": { lwbp: 0, wbp: 0, pfWeightedSum: 0, pfTotalKwh: 0, pfList: [], estCostRaw: 0, estSavingRaw: 0, avoidedCostRaw: 0 }
  };

  const ITEM_NAMES = ["Incoming PLN", "Fact-1", "Fact-2", "POI-1", "POI-2"] as const;
  const PLANT_SOURCE_ITEMS = ["Incoming PLN", "POI-1", "POI-2"] as const;

  for (const bKey of sortedBucketKeys) {
    const itemMap = allBucketsMap.get(bKey)!;

    const computeItem = (itemName: string) => {
      const acc = itemMap.get(itemName) || {
        lwbp: 0,
        wbp: 0,
        estCostRaw: 0,
        estSavingRaw: 0,
        avoidedCostRaw: 0,
        pfWeightedSum: 0,
        pfTotalKwh: 0,
        pfList: []
      };
      const lwbp = acc.lwbp;
      const wbp = acc.wbp;
      const totKwh = lwbp + wbp;

      let pf: number | null = null;
      if (acc.pfTotalKwh > 0) {
        pf = Math.min(1.0, Number((acc.pfWeightedSum / acc.pfTotalKwh).toFixed(3)));
      } else if (acc.pfList.length > 0) {
        pf = Math.min(1.0, Number((acc.pfList.reduce((a: number, b: number) => a + b, 0) / acc.pfList.length).toFixed(3)));
      }

      const estCost = Number(acc.estCostRaw.toFixed(2));
      const estPenghematan = Number(acc.estSavingRaw.toFixed(2));

      // Accumulate exact values into period summary
      const s = summaryMap[itemName];
      s.lwbp += lwbp;
      s.wbp += wbp;
      s.estCostRaw += acc.estCostRaw;
      s.estSavingRaw += acc.estSavingRaw;
      s.avoidedCostRaw += acc.avoidedCostRaw;
      if (acc.pfTotalKwh > 0) {
        s.pfWeightedSum += acc.pfWeightedSum;
        s.pfTotalKwh += acc.pfTotalKwh;
      }
      if (acc.pfList.length > 0) {
        s.pfList.push(...acc.pfList);
      }

      return {
        lwbp: Number(lwbp.toFixed(4)),
        wbp: Number(wbp.toFixed(4)),
        totKwh: Number(totKwh.toFixed(4)),
        pf,
        estCost,
        estPenghematan,
        estNetCost: estCost
      };
    };

    const pln = computeItem("Incoming PLN");
    const wf1 = computeItem("Fact-1");
    const wf2 = computeItem("Fact-2");
    const poi1 = computeItem("POI-1");
    const poi2 = computeItem("POI-2");

    const totalPv = Number((poi1.totKwh + poi2.totKwh).toFixed(4));
    const estCostPv = Number((poi1.estCost + poi2.estCost).toFixed(2));
    const estSaving = Number((poi1.estPenghematan + poi2.estPenghematan).toFixed(2));
    // Plant net energy cost = Incoming PLN + Solar PV (Fact-1 & Fact-2 are sub-feeders of Incoming PLN)
    const estNetCostRow = Number((pln.estCost + estCostPv).toFixed(2));

    // Weighted average PF across primary plant sources (Incoming PLN + POI-1 + POI-2)
    const primaryItems = [pln, poi1, poi2].filter((x) => x.pf !== null && x.pf !== undefined);
    const validPfKwhTotal = primaryItems.reduce((sum, x) => sum + x.totKwh, 0);
    const weightedPfSum = primaryItems.reduce((sum, x) => sum + (x.pf as number) * x.totKwh, 0);
    const avgPf = validPfKwhTotal > 0
      ? Math.min(1.0, Number((weightedPfSum / validPfKwhTotal).toFixed(3)))
      : primaryItems.length > 0
        ? Math.min(1.0, Number((primaryItems.reduce((sum, x) => sum + (x.pf as number), 0) / primaryItems.length).toFixed(3)))
        : null;

    exportRows.push({
      tgl_waktu: bKey,
      // PLN
      lwbp_pln: pln.lwbp,
      wbp_pln: pln.wbp,
      total_pln: pln.totKwh,
      pf_pln: pln.pf,
      est_cost_pln: pln.estCost,
      // Fact-1
      lwbp_wf1: wf1.lwbp,
      wbp_wf1: wf1.wbp,
      total_wf1: wf1.totKwh,
      pf_wf1: wf1.pf,
      est_cost_wf1: wf1.estCost,
      // Fact-2
      lwbp_wf2: wf2.lwbp,
      wbp_wf2: wf2.wbp,
      total_wf2: wf2.totKwh,
      pf_wf2: wf2.pf,
      est_cost_wf2: wf2.estCost,
      // Solar
      poi1_kwh: poi1.totKwh,
      pf_poi1: poi1.pf,
      poi2_kwh: poi2.totKwh,
      pf_poi2: poi2.pf,
      total_pv: totalPv,
      est_cost_pv: estCostPv,
      // Financial
      est_saving: estSaving,
      est_net_cost: estNetCostRow,
      pf: avgPf
    });
  }

  // Standar Tagihan / Kalkulator (Opsi 1):
  // Biaya dan penghematan per item dihitung dari angka kWh tampil 2 desimal (LWBP + WBP = Total kWh)
  // sehingga 100% cocok dengan kartu Dashboard Kelistrikan maupun pengecekan kalkulator manual tanpa selisih 1 sen.
  const summaryItems: ElectricityExportItemSummary[] = ITEM_NAMES.map((itemName, i) => {
    const s = summaryMap[itemName];
    const lwbp = Number(s.lwbp.toFixed(2));
    const wbp = Number(s.wbp.toFixed(2));
    const totalKwh = Number((lwbp + wbp).toFixed(2));
    let avgPf: number | null = null;
    if (s.pfTotalKwh > 0) {
      avgPf = Math.min(1.0, Number((s.pfWeightedSum / s.pfTotalKwh).toFixed(3)));
    } else if (s.pfList.length > 0) {
      avgPf = Math.min(1.0, Number((s.pfList.reduce((a, b) => a + b, 0) / s.pfList.length).toFixed(3)));
    }

    const isSolar = itemName === "POI-1" || itemName === "POI-2";
    let estCost = 0;
    let estPenghematan = 0;

    if (isSolar) {
      estCost = Number((totalKwh * pvRate).toFixed(2));
      const avoidedPln = hasSingleTariff
        ? Number((Number((lwbp * lwbpRate).toFixed(2)) + Number((wbp * wbpRate).toFixed(2))).toFixed(2))
        : Number(s.avoidedCostRaw.toFixed(2));
      estPenghematan = Number(Math.max(0, avoidedPln - estCost).toFixed(2));
    } else {
      estCost = hasSingleTariff
        ? Number((Number((lwbp * lwbpRate).toFixed(2)) + Number((wbp * wbpRate).toFixed(2))).toFixed(2))
        : Number(s.estCostRaw.toFixed(2));
    }

    return {
      no: i + 1,
      name: itemName,
      itemName: itemName,
      isSubFeeder: itemName === "Fact-1" || itemName === "Fact-2",
      lwbp,
      wbp,
      totalKwh,
      avgPowerFactor: avgPf,
      estCost,
      estPenghematan,
      estNetCost: estCost
    };
  });

  // Total Plant Consumption & Cost = Incoming PLN + POI-1 + POI-2
  // Dijumlahkan langsung dari summaryItems primer agar baris TOTAL selalu 100% cocok dengan penjumlahan baris tampil.
  const plnSummaryItem = summaryItems.find((x) => x.name === "Incoming PLN")!;
  const wf1SummaryItem = summaryItems.find((x) => x.name === "Fact-1")!;
  const wf2SummaryItem = summaryItems.find((x) => x.name === "Fact-2")!;
  const poi1SummaryItem = summaryItems.find((x) => x.name === "POI-1")!;
  const poi2SummaryItem = summaryItems.find((x) => x.name === "POI-2")!;
  const primarySummaryItems = [plnSummaryItem, poi1SummaryItem, poi2SummaryItem];

  const totalPlnKwh = plnSummaryItem.totalKwh;
  const totalWf1Kwh = wf1SummaryItem.totalKwh;
  const totalWf2Kwh = wf2SummaryItem.totalKwh;
  const totalSolarKwh = Number((poi1SummaryItem.totalKwh + poi2SummaryItem.totalKwh).toFixed(2));
  const totalPlantLwbp = Number(primarySummaryItems.reduce((acc, it) => acc + it.lwbp, 0).toFixed(2));
  const totalPlantWbp = Number(primarySummaryItems.reduce((acc, it) => acc + it.wbp, 0).toFixed(2));
  const totalPlantKwh = Number(primarySummaryItems.reduce((acc, it) => acc + it.totalKwh, 0).toFixed(2));

  const totalPlnCost = plnSummaryItem.estCost;
  const totalSolarCost = Number((poi1SummaryItem.estCost + poi2SummaryItem.estCost).toFixed(2));
  const totalCost = Number(primarySummaryItems.reduce((acc, it) => acc + it.estCost, 0).toFixed(2));
  const totalPenghematan = Number(primarySummaryItems.reduce((acc, it) => acc + it.estPenghematan, 0).toFixed(2));
  const totalNetCost = totalCost;

  // Energy-weighted overall plant Power Factor across Incoming PLN + POI-1 + POI-2
  const plantPfWeightedSum = PLANT_SOURCE_ITEMS.reduce((acc, name) => acc + summaryMap[name].pfWeightedSum, 0);
  const plantPfTotalKwh = PLANT_SOURCE_ITEMS.reduce((acc, name) => acc + summaryMap[name].pfTotalKwh, 0);
  const plantPfFallbackList = PLANT_SOURCE_ITEMS.flatMap((name) => summaryMap[name].pfList);
  const avgOverallPf = plantPfTotalKwh > 0
    ? Math.min(1.0, Number((plantPfWeightedSum / plantPfTotalKwh).toFixed(3)))
    : plantPfFallbackList.length > 0
      ? Math.min(1.0, Number((plantPfFallbackList.reduce((a, b) => a + b, 0) / plantPfFallbackList.length).toFixed(3)))
      : null;

  const solarSharePct = totalPlantKwh > 0 ? Number(((totalSolarKwh / totalPlantKwh) * 100).toFixed(2)) : 0;

  return {
    metadata: {
      from,
      to,
      resolution,
      exportedAt: new Date().toISOString(),
      company: "PT Widatra Bhakti",
      totalRecords: exportRows.length,
      lwbpRate,
      wbpRate,
      pvRate
    },
    summary: {
      items: summaryItems,
      totalPlantLwbp: Number(totalPlantLwbp.toFixed(2)),
      totalPlantWbp: Number(totalPlantWbp.toFixed(2)),
      totalPlantKwh: Number(totalPlantKwh.toFixed(2)),
      totalPlnKwh: Number(totalPlnKwh.toFixed(2)),
      totalSolarKwh: Number(totalSolarKwh.toFixed(2)),
      totalWf1Kwh: Number(totalWf1Kwh.toFixed(2)),
      totalWf2Kwh: Number(totalWf2Kwh.toFixed(2)),
      totalCost,
      totalPenghematan,
      totalNetCost,
      avgPowerFactor: avgOverallPf,
      solarSharePct,
      totalPlnCost,
      totalSolarCost,
      totalSolarSavings: totalPenghematan
    },
    rows: exportRows,
    sheets: {
      overview: exportRows
    }
  };
}

export async function generateElectricityExcelWorkbook(
  exportData: ElectricityExportResult,
  _selectedSheets?: Set<string>
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "PT Widatra Bhakti - SCADA Utility System";
  workbook.created = new Date();

  const { metadata, summary, rows } = exportData;

  const resMap: Record<string, string> = {
    hour: "Per Jam (Hourly)",
    day: "Per Hari (Daily)",
    week: "Per Minggu (Weekly)",
    month: "Per Bulan (Monthly)",
    year: "Per Tahun (Yearly)",
  };
  const resolutionLabel = resMap[metadata.resolution] || metadata.resolution;

  const expDate = new Date(metadata.exportedAt);
  const expTimeStr = expDate.toLocaleString("id-ID", { timeZone: "Asia/Jakarta" }) + " WIB";

  // ==========================================
  // SHEET 1: DASHBOARD UTAMA (EXECUTIVE SUMMARY)
  // ==========================================
  const wsDashboard = workbook.addWorksheet("Dashboard Utama", {
    views: [{ showGridLines: true }]
  });

  // Title Block
  wsDashboard.mergeCells("A1:H1");
  wsDashboard.getCell("A1").value = "PT WIDATRA BHAKTI - SCADA UTILITY SYSTEM";
  wsDashboard.getCell("A1").font = { name: "Arial", size: 14, bold: true, color: { argb: "FF1E3A8A" } };
  wsDashboard.getCell("A1").alignment = { vertical: "middle" };

  wsDashboard.mergeCells("A2:H2");
  wsDashboard.getCell("A2").value = "LAPORAN KELISTRIKAN & EFISIENSI ENERGI (EXECUTIVE DASHBOARD)";
  wsDashboard.getCell("A2").font = { name: "Arial", size: 10, bold: true, color: { argb: "FF475569" } };
  wsDashboard.getCell("A2").alignment = { vertical: "middle" };

  // Metadata Block
  wsDashboard.getCell("A4").value = "Periode:";
  wsDashboard.getCell("B4").value = `${metadata.from} s/d ${metadata.to}`;
  wsDashboard.getCell("D4").value = "Resolusi:";
  wsDashboard.getCell("E4").value = resolutionLabel;
  wsDashboard.getCell("G4").value = "Waktu Ekspor:";
  wsDashboard.getCell("H4").value = expTimeStr;

  const buildTariffExcelFmt = (rate: number): string => {
    const str = String(rate);
    const decPart = str.includes(".") ? str.split(".")[1] : "";
    if (!decPart) return '"Rp "#,##0"/kWh"';
    return `"Rp "#,##0.${"0".repeat(decPart.length)}"/kWh"`;
  };

  wsDashboard.getCell("A5").value = "Tarif LWBP:";
  wsDashboard.getCell("B5").value = metadata.lwbpRate;
  wsDashboard.getCell("B5").numFmt = buildTariffExcelFmt(metadata.lwbpRate);
  wsDashboard.getCell("D5").value = "Tarif WBP:";
  wsDashboard.getCell("E5").value = metadata.wbpRate;
  wsDashboard.getCell("E5").numFmt = buildTariffExcelFmt(metadata.wbpRate);
  wsDashboard.getCell("G5").value = "Tarif PV:";
  wsDashboard.getCell("H5").value = metadata.pvRate;
  wsDashboard.getCell("H5").numFmt = buildTariffExcelFmt(metadata.pvRate);

  for (const r of [4, 5]) {
    for (const c of ["A", "D", "G"]) {
      const cell = wsDashboard.getCell(`${c}${r}`);
      cell.font = { bold: true, color: { argb: "FF334155" } };
    }
  }

  // Section Header
  wsDashboard.getCell("A7").value = "RINGKASAN KONSUMSI & FINANSIAL PER ITEM";
  wsDashboard.getCell("A7").font = { name: "Arial", size: 11, bold: true, color: { argb: "FF0F172A" } };

  // Summary Table Headers
  const summaryHeaders = [
    "No", "Nama Item", "LWBP (kWh)", "WBP (kWh)", "Total (kWh)",
    "Power Factor Rata-rata", "Est Cost (Rp)", "Est Penghematan (Rp)"
  ];
  const sHeaderRow = wsDashboard.getRow(8);
  sHeaderRow.height = 24;
  summaryHeaders.forEach((h, i) => {
    const cell = sHeaderRow.getCell(i + 1);
    cell.value = h;
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E293B" } };
    cell.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 10 };
    cell.alignment = { vertical: "middle", horizontal: i >= 2 ? "right" : i === 0 ? "center" : "left" };
    cell.border = {
      top: { style: "thin", color: { argb: "FF0F172A" } },
      bottom: { style: "thin", color: { argb: "FF0F172A" } },
      left: { style: "thin", color: { argb: "FF334155" } },
      right: { style: "thin", color: { argb: "FF334155" } }
    };
  });

  // Summary Rows
  summary.items.forEach((item, idx) => {
    const rowNum = 9 + idx;
    const row = wsDashboard.getRow(rowNum);
    row.height = 20;

    row.getCell(1).value = item.no;
    row.getCell(2).value = item.isSubFeeder ? `${item.name} (Sub-Feeder PLN)` : item.name;
    row.getCell(3).value = item.lwbp;
    row.getCell(4).value = item.wbp;
    row.getCell(5).value = item.totalKwh;
    row.getCell(6).value = item.avgPowerFactor !== null ? item.avgPowerFactor : "-";
    row.getCell(7).value = item.estCost;
    row.getCell(8).value = item.estPenghematan;

    row.getCell(1).alignment = { horizontal: "center", vertical: "middle" };
    row.getCell(2).alignment = { horizontal: "left", vertical: "middle" };
    for (let c = 3; c <= 5; c++) {
      row.getCell(c).numFmt = "#,##0.00";
      row.getCell(c).alignment = { horizontal: "right", vertical: "middle" };
    }
    if (item.avgPowerFactor !== null) {
      row.getCell(6).numFmt = "0.000";
    }
    row.getCell(6).alignment = { horizontal: "right", vertical: "middle" };
    for (let c = 7; c <= 8; c++) {
      row.getCell(c).numFmt = '"Rp "#,##0.00';
      row.getCell(c).alignment = { horizontal: "right", vertical: "middle" };
    }

    const rowBg = item.isSubFeeder ? "FFF8FAFC" : idx % 2 === 1 ? "FFF8FAFC" : "FFFFFFFF";
    for (let c = 1; c <= 8; c++) {
      const cell = row.getCell(c);
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: rowBg } };
      if (item.isSubFeeder) {
        cell.font = { italic: true, color: { argb: "FF475569" } };
      }
      cell.border = {
        top: { style: "thin", color: { argb: "FFE2E8F0" } },
        bottom: { style: "thin", color: { argb: "FFE2E8F0" } },
        left: { style: "thin", color: { argb: "FFE2E8F0" } },
        right: { style: "thin", color: { argb: "FFE2E8F0" } }
      };
    }
  });

  // Summary Total Row (Incoming PLN + Solar PV only — Fact-1 & Fact-2 are sub-feeders of Incoming PLN)
  const totalRowNum = 9 + summary.items.length;
  const totRow = wsDashboard.getRow(totalRowNum);
  totRow.height = 22;

  totRow.getCell(1).value = "TOTAL";
  totRow.getCell(2).value = "Total Konsumsi Plant (PLN + PV)";
  totRow.getCell(3).value = summary.totalPlantLwbp;
  totRow.getCell(4).value = summary.totalPlantWbp;
  totRow.getCell(5).value = summary.totalPlantKwh;
  totRow.getCell(6).value = summary.avgPowerFactor !== null ? summary.avgPowerFactor : "-";
  totRow.getCell(7).value = summary.totalCost;
  totRow.getCell(8).value = summary.totalPenghematan;

  totRow.getCell(1).alignment = { horizontal: "center", vertical: "middle" };
  totRow.getCell(2).alignment = { horizontal: "left", vertical: "middle" };
  for (let c = 3; c <= 5; c++) {
    totRow.getCell(c).numFmt = "#,##0.00";
    totRow.getCell(c).alignment = { horizontal: "right", vertical: "middle" };
  }
  if (summary.avgPowerFactor !== null) {
    totRow.getCell(6).numFmt = "0.000";
  }
  totRow.getCell(6).alignment = { horizontal: "right", vertical: "middle" };
  for (let c = 7; c <= 8; c++) {
    totRow.getCell(c).numFmt = '"Rp "#,##0.00';
    totRow.getCell(c).alignment = { horizontal: "right", vertical: "middle" };
  }

  for (let c = 1; c <= 8; c++) {
    const cell = totRow.getCell(c);
    cell.font = { bold: true, size: 10, color: { argb: "FF0F172A" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F5F9" } };
    cell.border = {
      top: { style: "thin", color: { argb: "FF94A3B8" } },
      bottom: { style: "double", color: { argb: "FF475569" } },
      left: { style: "thin", color: { argb: "FFCBD5E1" } },
      right: { style: "thin", color: { argb: "FFCBD5E1" } }
    };
  }

  // Dashboard Notes
  wsDashboard.getCell(`A${totalRowNum + 2}`).value = "Catatan:";
  wsDashboard.getCell(`A${totalRowNum + 2}`).font = { bold: true, color: { argb: "FF475569" } };
  wsDashboard.getCell(`A${totalRowNum + 3}`).value = "1. Total Konsumsi Plant (PLN + PV) menjumlahkan Incoming PLN + POI-1 + POI-2. Fact-1 dan Fact-2 merupakan sub-feeder dari Incoming PLN sehingga tidak dijumlahkan ganda.";
  wsDashboard.getCell(`A${totalRowNum + 4}`).value = "2. Est Cost Solar PV (POI-1 & POI-2) dihitung menggunakan tarif kontrak PV (Rp/kWh). Est Penghematan = Biaya PLN terhindar (LWBP/WBP) - Biaya PV.";
  wsDashboard.getCell(`A${totalRowNum + 5}`).value = "3. Seluruh data time-series aktual dari database per jam / hari / bulan tersedia pada sheet 'Data Kelistrikan' (24 kolom).";

  wsDashboard.columns = [
    { width: 8 },  // No
    { width: 32 }, // Nama Item
    { width: 18 }, // LWBP
    { width: 18 }, // WBP
    { width: 22 }, // Total
    { width: 24 }, // PF
    { width: 22 }, // Cost
    { width: 24 }  // Penghematan
  ];

  // ==========================================
  // SHEET 2: DATA KELISTRIKAN (24 COLUMNS - GROUPED HEADERS WITH COLOR THEMES)
  // ==========================================
  const wsData = workbook.addWorksheet("Data Kelistrikan", {
    views: [{ showGridLines: true, state: "frozen", ySplit: 2 }]
  });

  // Merge Header Groups (Row 1)
  wsData.mergeCells("A1:A2");
  wsData.getCell("A1").value = "Tgl / Waktu";

  wsData.mergeCells("B1:F1");
  wsData.getCell("B1").value = "PLN (INCOMING)";

  wsData.mergeCells("G1:K1");
  wsData.getCell("G1").value = "FEEDER FACT-1";

  wsData.mergeCells("L1:P1");
  wsData.getCell("L1").value = "FEEDER FACT-2";

  wsData.mergeCells("Q1:V1");
  wsData.getCell("Q1").value = "SOLAR PV GENERATION";

  wsData.mergeCells("W1:X1");
  wsData.getCell("W1").value = "RINGKASAN FINANSIAL";

  const groupConfigs = [
    { cell: "A1", fill: "1E293B" }, // Slate
    { cell: "B1", fill: "1E40AF" }, // Blue
    { cell: "G1", fill: "0E7490" }, // Cyan
    { cell: "L1", fill: "0F766E" }, // Teal
    { cell: "Q1", fill: "047857" }, // Emerald
    { cell: "W1", fill: "6D28D9" }  // Violet
  ];

  for (const gc of groupConfigs) {
    const cell = wsData.getCell(gc.cell);
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF" + gc.fill } };
    cell.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 10 };
    cell.alignment = { vertical: "middle", horizontal: "center" };
    cell.border = {
      top: { style: "medium", color: { argb: "FF0F172A" } },
      bottom: { style: "thin", color: { argb: "FFFFFFFF" } },
      left: { style: "thin", color: { argb: "FFFFFFFF" } },
      right: { style: "thin", color: { argb: "FFFFFFFF" } }
    };
  }

  // Row 2: Sub-headers (24 columns)
  const subHeaders = [
    "", // A (merged with A1)
    "LWBP (kWh)", "WBP (kWh)", "Total (kWh)", "PF PLN", "Cost PLN (Rp)",
    "LWBP (kWh)", "WBP (kWh)", "Total (kWh)", "PF Fact-1", "Cost Fact-1 (Rp)",
    "LWBP (kWh)", "WBP (kWh)", "Total (kWh)", "PF Fact-2", "Cost Fact-2 (Rp)",
    "POI-1 (kWh)", "PF POI-1", "POI-2 (kWh)", "PF POI-2", "Total PV (kWh)", "Cost PV (Rp)",
    "Total Biaya PLN+PV (Rp)", "Penghematan (Rp)"
  ];

  const row2 = wsData.getRow(2);
  row2.height = 24;
  for (let c = 2; c <= 24; c++) {
    const cell = row2.getCell(c);
    cell.value = subHeaders[c - 1];

    let fill = "3B82F6"; // Blue
    if (c >= 7 && c <= 11) fill = "0891B2"; // Cyan
    else if (c >= 12 && c <= 16) fill = "0D9488"; // Teal
    else if (c >= 17 && c <= 22) fill = "059669"; // Emerald
    else if (c >= 23) fill = "7C3AED"; // Violet

    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF" + fill } };
    cell.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 9 };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    cell.border = {
      top: { style: "thin", color: { argb: "FFFFFFFF" } },
      bottom: { style: "medium", color: { argb: "FF0F172A" } },
      left: { style: "thin", color: { argb: "FFFFFFFF" } },
      right: { style: "thin", color: { argb: "FFFFFFFF" } }
    };
  }

  // Populate data rows
  rows.forEach((r, idx) => {
    const rowNum = 3 + idx;
    const row = wsData.getRow(rowNum);
    row.height = 19;

    const values = [
      r.tgl_waktu,
      // PLN
      r.lwbp_pln,
      r.wbp_pln,
      r.total_pln,
      r.pf_pln,
      r.est_cost_pln,
      // Fact-1
      r.lwbp_wf1,
      r.wbp_wf1,
      r.total_wf1,
      r.pf_wf1,
      r.est_cost_wf1,
      // Fact-2
      r.lwbp_wf2,
      r.wbp_wf2,
      r.total_wf2,
      r.pf_wf2,
      r.est_cost_wf2,
      // Solar
      r.poi1_kwh,
      r.pf_poi1,
      r.poi2_kwh,
      r.pf_poi2,
      r.total_pv,
      r.est_cost_pv,
      // Financial
      r.est_net_cost,
      r.est_saving
    ];

    const isEven = idx % 2 === 1;
    const rowBg = isEven ? "FFF8FAFC" : "FFFFFFFF";

    values.forEach((val, colIdx) => {
      const cell = row.getCell(colIdx + 1);
      cell.value = val;
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: rowBg } };
      cell.border = {
        top: { style: "thin", color: { argb: "FFE2E8F0" } },
        bottom: { style: "thin", color: { argb: "FFE2E8F0" } },
        left: { style: "thin", color: { argb: "FFE2E8F0" } },
        right: { style: "thin", color: { argb: "FFE2E8F0" } }
      };

      if (colIdx === 0) {
        cell.alignment = { horizontal: "center", vertical: "middle" };
      } else {
        const colNum = colIdx + 1;
        // PF columns: col 5, 10, 15, 18, 20
        const isPfCol = [5, 10, 15, 18, 20].includes(colNum);
        // Cost columns: col 6, 11, 16, 22, 23, 24
        const isCostCol = [6, 11, 16, 22, 23, 24].includes(colNum);

        if (isPfCol) {
          if (val !== null && val !== undefined && typeof val === "number") {
            cell.numFmt = "0.000";
          } else {
            cell.value = "-";
          }
          cell.alignment = { horizontal: "right", vertical: "middle" };
        } else if (isCostCol) {
          cell.numFmt = '"Rp "#,##0.00';
          cell.alignment = { horizontal: "right", vertical: "middle" };
        } else {
          // kWh energy columns
          cell.numFmt = "#,##0.00";
          cell.alignment = { horizontal: "right", vertical: "middle" };
        }
      }
    });
  });

  // Set column widths
  const colWidths = [
    21, // Tgl / Waktu
    14, 14, 15, 12, 17, // PLN
    14, 14, 15, 12, 17, // Fact-1
    14, 14, 15, 12, 17, // Fact-2
    14, 12, 14, 12, 15, 17, // Solar
    22, 20 // Finansial (Total Biaya PLN+PV & Penghematan)
  ];
  colWidths.forEach((w, i) => {
    wsData.getColumn(i + 1).width = w;
  });

  // Enable autofilter across all 24 data columns
  if (rows.length > 0) {
    wsData.autoFilter = {
      from: { row: 2, column: 1 },
      to: { row: rows.length + 2, column: 24 }
    };
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

