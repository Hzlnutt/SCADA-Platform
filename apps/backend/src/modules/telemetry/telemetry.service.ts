import { getMongoDb } from "../../database/mongo";
import { getPostgresPool } from "../../database/postgres";
import { TELEMETRY_COLLECTION } from "../../database/collections";
import type { TelemetryPointInput } from "./telemetry.validation";
import { recordEquipmentRunTick } from "./running-hours.service";
import { getUsdIdrRateForDate } from "../../services/exchange-rate.service";
import { defaultGasConfig } from "../config/config.controller";
import { computeGasMmbtu } from "../../utils/gasFormula";

type RangeQuery = {
  tagId: string;
  from?: Date;
  to?: Date;
  limit: number;
};

export type TelemetryDoc = {
  ts: Date;
  value: number | string | boolean;
  quality: "good" | "bad" | "uncertain";
  meta: {
    tagId: string;
    deviceId?: string;
    unit?: string;
    area?: string;
    source: string;
  };
};

export const ingestTelemetry = async (points: TelemetryPointInput[]) => {
  const db = getMongoDb();
  const collection = db.collection(TELEMETRY_COLLECTION);

  const docs: TelemetryDoc[] = points.map((point) => {
    const meta = {
      tagId: point.tagId,
      ...(point.deviceId ? { deviceId: point.deviceId } : {}),
      ...(point.unit ? { unit: point.unit } : {}),
      ...(point.area ? { area: point.area } : {}),
      source: "ignition"
    };

    return {
      ts: point.ts ?? new Date(),
      value: point.value,
      quality: point.quality ?? "good",
      meta
    };
  });

  const result = await collection.insertMany(docs, { ordered: false });

  // PostgreSQL Sync for electricity PM8000
  const plnPoints = points.filter(p => p.deviceId === "Cubicle_PLN_PM8000");
  if (plnPoints.length > 0) {
    try {
      const pool = getPostgresPool();
    } catch (err: any) {
      console.error("Failed to sync telemetry to PostgreSQL:", err.message);
    }
  }

  // PostgreSQL Sync for water telemetry
  const waterPoints = points.filter(
    (p) =>
      p.tagId === "utility/water" ||
      p.tagId.includes("/water_m3") ||
      p.tagId.endsWith("/total_flow")
  );
  if (waterPoints.length > 0) {
    try {
      const pool = getPostgresPool();
      for (const p of waterPoints) {
        const water_m3 = Number(p.value);
        if (!isNaN(water_m3)) {
          const ts = p.ts ? new Date(p.ts) : new Date();
          const deviceId = p.deviceId || "unknown";
          const water_kwh = water_m3 * 0.4;
          await pool.query(
            `INSERT INTO water_telemetry (t_stamp, water_m3, water_kwh, id_device) VALUES ($1, $2, $3, $4)`,
            [ts, water_m3, water_kwh, deviceId]
          );
          console.log(`Successfully synced water_m3 (${water_m3}) and water_kwh (${water_kwh}) to PostgreSQL`);
        }
      }
    } catch (err: any) {
      console.error("Failed to sync water telemetry to PostgreSQL:", err.message);
    }
  }

  // PostgreSQL Sync for gas telemetry
  const gasPoints = points.filter(
    (p) =>
      p.tagId === "utility/gas" ||
      p.tagId.includes("/gas_sm3") ||
      p.tagId.endsWith("/gas_flow")
  );
  if (gasPoints.length > 0) {
    try {
      const pool = getPostgresPool();
      // Load active USD/MMBTU gas tariff & monthly GHV from PostgreSQL global_configs
      let activeUsdPerMmbtu = defaultGasConfig.usdPerMmbtu;
      let activeGhvBtuScf = defaultGasConfig.ghvBtuScf;
      try {
        const cfgRes = await pool.query("SELECT value FROM global_configs WHERE key = 'utility' LIMIT 1");
        const cfgUsd = cfgRes.rows[0]?.value?.gasConfig?.usdPerMmbtu;
        const cfgGhv = cfgRes.rows[0]?.value?.gasConfig?.ghvBtuScf;
        if (typeof cfgUsd === "number" && Number.isFinite(cfgUsd) && cfgUsd >= 0) {
          activeUsdPerMmbtu = cfgUsd;
        }
        if (typeof cfgGhv === "number" && Number.isFinite(cfgGhv) && cfgGhv > 0) {
          activeGhvBtuScf = cfgGhv;
        }
      } catch {
        // fallback to defaultGasConfig
      }

      for (const p of gasPoints) {
        const gas_sm3 = Number(p.value);
        if (!isNaN(gas_sm3)) {
          const ts = p.ts ? new Date(p.ts) : new Date();
          const deviceId = p.deviceId || "unknown";

          // Compute WIB calendar date for historical USD/IDR lookup
          const wibMs = ts.getTime() + 7 * 60 * 60 * 1000;
          const wibDate = new Date(wibMs);
          const dateIso = `${wibDate.getUTCFullYear()}-${String(wibDate.getUTCMonth() + 1).padStart(2, "0")}-${String(wibDate.getUTCDate()).padStart(2, "0")}`;

          // Snapshot exact USD/IDR exchange rate and interval cost at record time (immutable historical pricing)
          const usdIdrRate = await getUsdIdrRateForDate(dateIso);
          const prevRes = await pool.query(
            `SELECT gas_sm3::float AS prev_sm3 FROM gas_telemetry
             WHERE id_device = $1 AND t_stamp <= $2
             ORDER BY t_stamp DESC LIMIT 1`,
            [deviceId, ts]
          );
          const prevSm3 = prevRes.rows[0]?.prev_sm3;
          const diffSm3 =
            typeof prevSm3 === "number" && Number.isFinite(prevSm3) && gas_sm3 >= prevSm3
              ? gas_sm3 - prevSm3
              : 0;
          const costUsd = Number((computeGasMmbtu(diffSm3, activeGhvBtuScf) * activeUsdPerMmbtu).toFixed(4));
          const costIdr = Number((costUsd * usdIdrRate).toFixed(2));

          await pool.query(
            `INSERT INTO gas_telemetry (t_stamp, gas_sm3, id_device, usd_per_mmbtu, usd_idr_rate, cost_usd, cost_idr)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [ts, gas_sm3, deviceId, activeUsdPerMmbtu, usdIdrRate, costUsd, costIdr]
          );
          console.log(
            `Successfully synced gas_sm3 (${gas_sm3}) to PostgreSQL with locked FX Rp ${usdIdrRate}/USD`
          );
        }
      }
    } catch (err: any) {
      console.error("Failed to sync gas telemetry to PostgreSQL:", err.message);
    }
  }





  // Update unified equipment_run_sessions for status points (strict online/quality validation)
  const statusPoints = points.filter((p) => p.tagId && (p.tagId.includes("status") || p.tagId.endsWith("_pump")));
  for (const p of statusPoints) {
    const isOnline = p.quality !== "bad" && p.value !== null && p.value !== undefined && p.value !== "";
    const isRunning =
      isOnline && (p.value === 1 || p.value === true || String(p.value).toLowerCase() === "on");
    const ts = p.ts ? new Date(p.ts) : new Date();
    recordEquipmentRunTick({
      tagId: p.tagId,
      unitId: p.unit || p.deviceId,
      isOnline,
      isRunning,
      timestamp: ts,
      source: "ingest",
      offlineGraceMs: 30_000,
      maxTickGapMs: 90_000
    });
  }

  return { inserted: result.insertedCount, docs };
};

export const getLatestTelemetry = async (tagId: string) => {
  const db = getMongoDb();
  const collection = db.collection(TELEMETRY_COLLECTION);

  return collection
    .find({ "meta.tagId": tagId })
    .sort({ ts: -1 })
    .limit(1)
    .next();
};

export const getLatestTelemetryByTags = async (tagIds: string[]) => {
  if (tagIds.length === 0) {
    return [];
  }

  const db = getMongoDb();
  const collection = db.collection<TelemetryDoc>(TELEMETRY_COLLECTION);

  return collection
    .aggregate<TelemetryDoc>([
      { $match: { "meta.tagId": { $in: tagIds } } },
      { $sort: { ts: -1 } },
      {
        $group: {
          _id: "$meta.tagId",
          doc: { $first: "$$ROOT" }
        }
      },
      { $replaceRoot: { newRoot: "$doc" } }
    ])
    .toArray();
};

export const queryTelemetryRange = async (query: RangeQuery) => {
  const db = getMongoDb();
  const collection = db.collection(TELEMETRY_COLLECTION);

  const filter: Record<string, unknown> = {
    "meta.tagId": query.tagId
  };

  if (query.from || query.to) {
    filter.ts = {
      ...(query.from ? { $gte: query.from } : {}),
      ...(query.to ? { $lte: query.to } : {})
    };
  }

  return collection
    .find(filter)
    .sort({ ts: 1 })
    .limit(query.limit)
    .toArray();
};
