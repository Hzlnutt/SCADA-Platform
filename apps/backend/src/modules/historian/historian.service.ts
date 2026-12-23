import { getMongoDb } from "../../database/mongo";
import { getPostgresPool } from "../../database/postgres";
import {
  HISTORIAN_COLLECTION,
  HISTORIAN_HOURLY_COLLECTION
} from "../../database/collections";
import type { HistorianPointInput } from "./historian.validation";

type RangeQuery = {
  tagId: string;
  from?: Date;
  to?: Date;
  resolution: "1m" | "1h";
  limit: number;
};

const getHistorianCollectionName = (resolution: RangeQuery["resolution"]) => {
  return resolution === "1h" ? HISTORIAN_HOURLY_COLLECTION : HISTORIAN_COLLECTION;
};

export const ingestHistorian = async (points: HistorianPointInput[]) => {
  const db = getMongoDb();
  const collection = db.collection(HISTORIAN_COLLECTION);

  const docs = points.map((point) => {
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
  return result.insertedCount;
};

export const getHistorianRangeFromPostgres = async (query: RangeQuery) => {
  const tagMappings: Record<string, { table: string; column: string; minuteTable?: string; idDevice?: string }> = {
    // Cooling Tower WF1-U3 (Current Configuration Keys)
    "cooling-water/return_temp": { table: "cooling_tower_telemetry", column: "return_temp", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/supply_temp": { table: "cooling_tower_telemetry", column: "supply_temp", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/st3_return_temp": { table: "cooling_tower_telemetry", column: "st3_return_temp", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/flow": { table: "cooling_tower_telemetry", column: "flow", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/tds": { table: "cooling_tower_telemetry", column: "tds", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/ph": { table: "cooling_tower_telemetry", column: "ph", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/humidity": { table: "cooling_tower_telemetry", column: "humidity", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/ambient_humidity": { table: "cooling_tower_telemetry", column: "humidity", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/ambient_temp": { table: "cooling_tower_telemetry", column: "ambient_temp", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/ambient_illuminance": { table: "cooling_tower_telemetry", column: "ambient_illuminance", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/ct3_vibra_motor": { table: "cooling_tower_telemetry", column: "p11_vib_peak_speed", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/p11_vib_peak_speed": { table: "cooling_tower_telemetry", column: "p11_vib_peak_speed", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/p11_vib_x_speed": { table: "cooling_tower_telemetry", column: "p11_vib_x_speed", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/p11_vib_y_speed": { table: "cooling_tower_telemetry", column: "p11_vib_y_speed", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/p11_vib_z_speed": { table: "cooling_tower_telemetry", column: "p11_vib_z_speed", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/p11_vib_x_accel": { table: "cooling_tower_telemetry", column: "p11_vib_x_accel", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/p11_vib_y_accel": { table: "cooling_tower_telemetry", column: "p11_vib_y_accel", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/p11_vib_z_accel": { table: "cooling_tower_telemetry", column: "p11_vib_z_accel", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/p11_vib_x_disp": { table: "cooling_tower_telemetry", column: "p11_vib_x_disp", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/p11_vib_y_disp": { table: "cooling_tower_telemetry", column: "p11_vib_y_disp", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/p11_vib_z_disp": { table: "cooling_tower_telemetry", column: "p11_vib_z_disp", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/p11_temp": { table: "cooling_tower_telemetry", column: "p11_temp", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/eq_vib_st03": { table: "cooling_tower_telemetry", column: "p3_vib_peak_speed", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/p3_vib_peak_speed": { table: "cooling_tower_telemetry", column: "p3_vib_peak_speed", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/p3_vib_x_speed": { table: "cooling_tower_telemetry", column: "p3_vib_x_speed", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/p3_vib_y_speed": { table: "cooling_tower_telemetry", column: "p3_vib_y_speed", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/p3_vib_z_speed": { table: "cooling_tower_telemetry", column: "p3_vib_z_speed", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/p3_vib_x_accel": { table: "cooling_tower_telemetry", column: "p3_vib_x_accel", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/p3_vib_y_accel": { table: "cooling_tower_telemetry", column: "p3_vib_y_accel", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/p3_vib_z_accel": { table: "cooling_tower_telemetry", column: "p3_vib_z_accel", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/p3_vib_x_disp": { table: "cooling_tower_telemetry", column: "p3_vib_x_disp", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/p3_vib_y_disp": { table: "cooling_tower_telemetry", column: "p3_vib_y_disp", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/p3_vib_z_disp": { table: "cooling_tower_telemetry", column: "p3_vib_z_disp", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/p3_temp": { table: "cooling_tower_telemetry", column: "p3_temp", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/makeup_vol": { table: "cooling_tower_telemetry", column: "makeup_vol", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/makeup_tds": { table: "cooling_tower_telemetry", column: "makeup_tds", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/blowdown_vol": { table: "cooling_tower_telemetry", column: "blowdown_vol", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling-water/makeup_ph": { table: "cooling_tower_telemetry", column: "makeup_ph", minuteTable: "cooling_tower_telemetry_minute" },

    // Cooling Tower WF1-U3 (Legacy)
    "cooling/return_temp": { table: "cooling_tower_telemetry", column: "return_temp", minuteTable: "cooling_tower_telemetry_minute" },
    "chiller/daikin_wf1u3_temp": { table: "cooling_tower_telemetry", column: "supply_temp", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling/flow": { table: "cooling_tower_telemetry", column: "flow", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling/tds": { table: "cooling_tower_telemetry", column: "tds", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling/ph": { table: "cooling_tower_telemetry", column: "ph", minuteTable: "cooling_tower_telemetry_minute" },
    "cooling/humidity": { table: "cooling_tower_telemetry", column: "humidity", minuteTable: "cooling_tower_telemetry_minute" },

    // Dashboard Utama
    "utility/electricity": { table: "electric_pln_telemetry", column: "active_energy", minuteTable: "electric_pln_telemetry_minute" },
    "utility/gas": { table: "gas_telemetry", column: "gas_sm3" },
    "utility/water": { table: "water_telemetry", column: "water_m3" },
    "utility/solar": { table: "electric_plts_telemetry", column: "total_kwh", minuteTable: "electric_plts_telemetry_minute" },

    // HVAC Retained Sample AHU-01
    "hvac/ahu-01/avg_temp": { table: "hvac_telemetry", column: "avg_temp", minuteTable: "hvac_telemetry_minute", idDevice: "ahu-01" },
    "hvac/ahu-01/temp_a": { table: "hvac_telemetry", column: "temp_a", minuteTable: "hvac_telemetry_minute", idDevice: "ahu-01" },
    "hvac/ahu-01/temp_b": { table: "hvac_telemetry", column: "temp_b", minuteTable: "hvac_telemetry_minute", idDevice: "ahu-01" },
    "hvac/ahu-01/avg_humidity": { table: "hvac_telemetry", column: "avg_humidity", minuteTable: "hvac_telemetry_minute", idDevice: "ahu-01" },
    "hvac/ahu-01/humidity_a": { table: "hvac_telemetry", column: "humidity_a", minuteTable: "hvac_telemetry_minute", idDevice: "ahu-01" },
    "hvac/ahu-01/humidity_b": { table: "hvac_telemetry", column: "humidity_b", minuteTable: "hvac_telemetry_minute", idDevice: "ahu-01" },
    "hvac/ahu-01/return_air_temp": { table: "hvac_telemetry", column: "return_air_temp", minuteTable: "hvac_telemetry_minute", idDevice: "ahu-01" },
    "hvac/ahu-01/return_air_humidity": { table: "hvac_telemetry", column: "return_air_humidity", minuteTable: "hvac_telemetry_minute", idDevice: "ahu-01" },
    "hvac/ahu-01/fan_speed": { table: "hvac_telemetry", column: "fan_speed", minuteTable: "hvac_telemetry_minute", idDevice: "ahu-01" },
    "hvac/ahu-01/fan_capacity": { table: "hvac_telemetry", column: "fan_capacity", minuteTable: "hvac_telemetry_minute", idDevice: "ahu-01" },
    "hvac/ahu-01/fan_current": { table: "hvac_telemetry", column: "fan_current", minuteTable: "hvac_telemetry_minute", idDevice: "ahu-01" },
    "hvac/ahu-01/heater_capacity": { table: "hvac_telemetry", column: "heater_capacity", minuteTable: "hvac_telemetry_minute", idDevice: "ahu-01" },

    // HVAC Retained Sample AHU-02
    "hvac/ahu-02/avg_temp": { table: "hvac_telemetry", column: "avg_temp", minuteTable: "hvac_telemetry_minute", idDevice: "ahu-02" },
    "hvac/ahu-02/temp_a": { table: "hvac_telemetry", column: "temp_a", minuteTable: "hvac_telemetry_minute", idDevice: "ahu-02" },
    "hvac/ahu-02/temp_b": { table: "hvac_telemetry", column: "temp_b", minuteTable: "hvac_telemetry_minute", idDevice: "ahu-02" },
    "hvac/ahu-02/avg_humidity": { table: "hvac_telemetry", column: "avg_humidity", minuteTable: "hvac_telemetry_minute", idDevice: "ahu-02" },
    "hvac/ahu-02/humidity_a": { table: "hvac_telemetry", column: "humidity_a", minuteTable: "hvac_telemetry_minute", idDevice: "ahu-02" },
    "hvac/ahu-02/humidity_b": { table: "hvac_telemetry", column: "humidity_b", minuteTable: "hvac_telemetry_minute", idDevice: "ahu-02" },
    "hvac/ahu-02/return_air_temp": { table: "hvac_telemetry", column: "return_air_temp", minuteTable: "hvac_telemetry_minute", idDevice: "ahu-02" },
    "hvac/ahu-02/return_air_humidity": { table: "hvac_telemetry", column: "return_air_humidity", minuteTable: "hvac_telemetry_minute", idDevice: "ahu-02" },
    "hvac/ahu-02/fan_speed_a": { table: "hvac_telemetry", column: "fan_speed", minuteTable: "hvac_telemetry_minute", idDevice: "ahu-02" },
    "hvac/ahu-02/fan_speed_b": { table: "hvac_telemetry", column: "fan_speed_b", minuteTable: "hvac_telemetry_minute", idDevice: "ahu-02" },
    "hvac/ahu-02/fan_capacity": { table: "hvac_telemetry", column: "fan_capacity", minuteTable: "hvac_telemetry_minute", idDevice: "ahu-02" },
    "hvac/ahu-02/fan_current": { table: "hvac_telemetry", column: "fan_current", minuteTable: "hvac_telemetry_minute", idDevice: "ahu-02" },
    "hvac/ahu-02/heater_capacity": { table: "hvac_telemetry", column: "heater_capacity", minuteTable: "hvac_telemetry_minute", idDevice: "ahu-02" },

    // HVAC Retained Sample AHU-03
    "hvac/ahu-03/avg_temp": { table: "hvac_telemetry", column: "avg_temp", minuteTable: "hvac_telemetry_minute", idDevice: "ahu-03" },
    "hvac/ahu-03/temp_a": { table: "hvac_telemetry", column: "temp_a", minuteTable: "hvac_telemetry_minute", idDevice: "ahu-03" },
    "hvac/ahu-03/temp_b": { table: "hvac_telemetry", column: "temp_b", minuteTable: "hvac_telemetry_minute", idDevice: "ahu-03" }
  };

  const mapping = tagMappings[query.tagId];
  if (!mapping) {
    throw new Error(`Unsupported tag for Postgres: ${query.tagId}`);
  }

  const pool = getPostgresPool();
  const client = await pool.connect();
  try {
    const params: any[] = [];
    const isMinute = query.resolution === "1m" && !!mapping.minuteTable;
    const targetTable = isMinute ? mapping.minuteTable : mapping.table;

    let queryText = `SELECT t_stamp AS ts, ${mapping.column}::float AS value FROM ${targetTable} WHERE ${mapping.column} IS NOT NULL`;
    if (mapping.idDevice) {
      queryText += ` AND id_device = '${mapping.idDevice}'`;
    }
    let paramIndex = 1;

    let fromStr: string | null = null;
    let toStr: string | null = null;

    if (query.from) {
      queryText += ` AND t_stamp >= $${paramIndex}`;
      const yr = query.from.getUTCFullYear();
      const mo = String(query.from.getUTCMonth() + 1).padStart(2, "0");
      const dy = String(query.from.getUTCDate()).padStart(2, "0");
      const hr = String(query.from.getUTCHours()).padStart(2, "0");
      const min = String(query.from.getUTCMinutes()).padStart(2, "0");
      const sec = String(query.from.getUTCSeconds()).padStart(2, "0");
      fromStr = `${yr}-${mo}-${dy} ${hr}:${min}:${sec}`;
      
      params.push(fromStr);
      paramIndex++;
    }
    if (query.to) {
      queryText += ` AND t_stamp <= $${paramIndex}`;
      const yr = query.to.getUTCFullYear();
      const mo = String(query.to.getUTCMonth() + 1).padStart(2, "0");
      const dy = String(query.to.getUTCDate()).padStart(2, "0");
      const hr = String(query.to.getUTCHours()).padStart(2, "0");
      const min = String(query.to.getUTCMinutes()).padStart(2, "0");
      const sec = String(query.to.getUTCSeconds()).padStart(2, "0");
      toStr = `${yr}-${mo}-${dy} ${hr}:${min}:${sec}`;

      params.push(toStr);
      paramIndex++;
    }

    queryText += ` ORDER BY t_stamp ASC LIMIT $${paramIndex}`;
    params.push(query.limit);

    const res = await client.query(queryText, params);
    const mainRows: { ts: Date; value: number }[] = res.rows.map(row => ({
      ts: row.ts instanceof Date ? row.ts : new Date(row.ts),
      value: Number(row.value)
    }));

    // Progressive real-time aggregation from minute table if available and in hourly resolution
    if (!isMinute && mapping.minuteTable) {
      try {
        const minParams: any[] = [];
        let minQuery = `
          SELECT 
            date_trunc('hour', t_stamp) AS ts,
            AVG(${mapping.column})::float AS value
          FROM ${mapping.minuteTable}
          WHERE ${mapping.column} IS NOT NULL
        `;
        if (mapping.idDevice) {
          minQuery += ` AND id_device = '${mapping.idDevice}'`;
        }
        let minParamIdx = 1;
        if (fromStr) {
          minQuery += ` AND t_stamp >= $${minParamIdx}`;
          minParams.push(fromStr);
          minParamIdx++;
        }
        if (toStr) {
          minQuery += ` AND t_stamp <= $${minParamIdx}`;
          minParams.push(toStr);
          minParamIdx++;
        }
        minQuery += ` GROUP BY date_trunc('hour', t_stamp) ORDER BY ts ASC`;

        const minRes = await client.query(minQuery, minParams);
        for (const r of minRes.rows) {
          const rDate = r.ts instanceof Date ? r.ts : new Date(r.ts);
          const existingIdx = mainRows.findIndex(
            (m) => m.ts.getTime() === rDate.getTime()
          );
          if (existingIdx === -1) {
            // Not in main table yet (e.g. current in-progress hour), append progressive average!
            mainRows.push({
              ts: rDate,
              value: Number(Number(r.value).toFixed(3))
            });
          }
        }
        // Sort merged rows chronologically
        mainRows.sort((a, b) => a.ts.getTime() - b.ts.getTime());
      } catch (minErr: any) {
        // If minute table query fails, fallback gracefully to main rows
      }
    }

    return mainRows.slice(0, query.limit).map(row => ({
      ts: row.ts,
      value: row.value,
      quality: "good",
      meta: {
        tagId: query.tagId
      }
    }));
  } finally {
    client.release();
  }
};

export const getHistorianRange = async (query: RangeQuery) => {
  const pgTags = [
    "cooling/return_temp",
    "utility/electricity",
    "utility/gas",
    "utility/water",
    "utility/solar",
    "chiller/daikin_wf1u3_temp",
    "cooling/flow",
    "cooling/tds",
    "cooling/ph",
    "cooling/humidity",
    "cooling-water/return_temp",
    "cooling-water/supply_temp",
    "cooling-water/st3_return_temp",
    "cooling-water/flow",
    "cooling-water/tds",
    "cooling-water/ph",
    "cooling-water/humidity",
    "cooling-water/ambient_humidity",
    "cooling-water/ambient_temp",
    "cooling-water/ambient_illuminance",
    "cooling-water/ct3_vibra_motor",
    "cooling-water/p11_vib_peak_speed",
    "cooling-water/p11_vib_x_speed",
    "cooling-water/p11_vib_y_speed",
    "cooling-water/p11_vib_z_speed",
    "cooling-water/p11_vib_x_accel",
    "cooling-water/p11_vib_y_accel",
    "cooling-water/p11_vib_z_accel",
    "cooling-water/p11_vib_x_disp",
    "cooling-water/p11_vib_y_disp",
    "cooling-water/p11_vib_z_disp",
    "cooling-water/p11_temp",
    "cooling-water/eq_vib_st03",
    "cooling-water/p3_vib_peak_speed",
    "cooling-water/p3_vib_x_speed",
    "cooling-water/p3_vib_y_speed",
    "cooling-water/p3_vib_z_speed",
    "cooling-water/p3_vib_x_accel",
    "cooling-water/p3_vib_y_accel",
    "cooling-water/p3_vib_z_accel",
    "cooling-water/p3_vib_x_disp",
    "cooling-water/p3_vib_y_disp",
    "cooling-water/p3_vib_z_disp",
    "cooling-water/p3_temp",
    "cooling-water/makeup_vol",
    "cooling-water/makeup_tds",
    "cooling-water/blowdown_vol",
    "cooling-water/makeup_ph"
  ];

  if (pgTags.includes(query.tagId) || query.tagId.startsWith("hvac/")) {
    try {
      return await getHistorianRangeFromPostgres(query);
    } catch (err) {
      console.warn("Postgres query failed, falling back to MongoDB:", err);
    }
  }

  const db = getMongoDb();
  const collection = db.collection(getHistorianCollectionName(query.resolution));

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
