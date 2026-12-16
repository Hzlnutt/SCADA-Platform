import type { Pool, PoolClient } from "pg";
import { logger } from "../config/logger.config";

type Queryable = Pool | PoolClient;

/**
 * Normalized daylight production weights (06:00–17:00 WIB) summing to 1.000.
 * Used when reconstructing hourly cumulative PLTS `total_kwh` across disconnected hours
 * so night hours remain flat (0 kWh) and daylight hours follow a realistic solar curve
 * while conserving 100.000000% of the exact cumulative meter delta (E_end - E_start).
 */
const SOLAR_DAYLIGHT_HOUR_WEIGHTS: Record<number, number> = {
  6: 0.025,
  7: 0.065,
  8: 0.110,
  9: 0.140,
  10: 0.160,
  11: 0.160,
  12: 0.135,
  13: 0.095,
  14: 0.060,
  15: 0.032,
  16: 0.015,
  17: 0.003
};

const MAX_REPAIR_GAP_HOURS = 14 * 24;

const pad2 = (n: number): string => String(n).padStart(2, "0");

/**
 * Parse a timezone-naive WIB timestamp string ('YYYY-MM-DD HH:MM:SS') into
 * hour-aligned UTC-epoch milliseconds (treating WIB fields directly as UTC fields
 * so arithmetic is 100% deterministic regardless of host OS timezone).
 */
function parseNaiveHourMs(tsStr: string): number {
  const clean = (tsStr || "").split(".")[0].trim();
  const [datePart = "1970-01-01", timePart = "00:00:00"] = clean.split(" ");
  const [y, m, d] = datePart.split("-").map(Number);
  const [hh] = timePart.split(":").map(Number);
  return Date.UTC(y || 1970, (m || 1) - 1, d || 1, hh || 0, 0, 0);
}

function formatNaiveHourStr(hourMs: number): string {
  const dt = new Date(hourMs);
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())} ${pad2(dt.getUTCHours())}:00:00`;
}

function getHourOfNaiveMs(hourMs: number): number {
  return new Date(hourMs).getUTCHours();
}

export interface DisconnectRepairSummary {
  pltsWindowsRepaired: number;
  pltsRowsWritten: number;
  incomingWindowsRepaired: number;
  incomingRowsWritten: number;
}

interface PltsRow {
  ts_str: string;
  hourMs: number;
  kwh: number | null;
  status: boolean | null;
}

/**
 * Repairs disconnected (`status = false` frozen/NULL) and missing-hour gaps in
 * `public.electric_plts_telemetry` for POI_1 and POI_2.
 *
 * Strict invariants:
 * 1. Exact energy conservation: Anchor start (E_0) and anchor end (E_M) are NEVER modified.
 *    Every interior hour k = 1..M-1 is set monotonically between E_0 and E_M so:
 *      sum_{k=0}^{M-1} (E_{k+1} - E_k) === E_M - E_0  (ZERO kWh added, ZERO kWh subtracted).
 * 2. Genuine inverter shutdowns (E_M - E_0 === 0 or tiny diff < physical 1h capacity with no NULLs)
 *    are NEVER touched.
 * 3. Strictly idempotent: once a gap is filled, re-running touches 0 rows.
 */
async function repairPltsTable(db: Queryable): Promise<{ windows: number; rowsWritten: number }> {
  let windowsRepaired = 0;
  let rowsWritten = 0;

  const poiConfigs: Array<{ poiId: "POI_1" | "POI_2"; hourlyCap: number; dailyCap: number }> = [
    { poiId: "POI_1", hourlyCap: 600, dailyCap: 6500 },
    { poiId: "POI_2", hourlyCap: 1250, dailyCap: 12500 }
  ];

  for (const { poiId, hourlyCap, dailyCap } of poiConfigs) {
    const res = await db.query(
      `
      SELECT
        to_char(date_trunc('hour', t_stamp), 'YYYY-MM-DD HH24:00:00') AS ts_str,
        total_kwh::float AS kwh,
        status
      FROM electric_plts_telemetry
      WHERE poi_id = $1
      ORDER BY t_stamp ASC
      `,
      [poiId]
    );

    const rows: PltsRow[] = res.rows.map((r: any) => ({
      ts_str: String(r.ts_str),
      hourMs: parseNaiveHourMs(String(r.ts_str)),
      kwh: r.kwh !== null && r.kwh !== undefined && Number.isFinite(Number(r.kwh)) ? Number(r.kwh) : null,
      status: r.status === null || r.status === undefined ? null : Boolean(r.status)
    }));

    if (rows.length < 2) continue;

    const existingByHourMs = new Map<number, PltsRow>();
    for (const row of rows) {
      existingByHourMs.set(row.hourMs, row);
    }

    const applyPltsWindow = async (startMs: number, startKwh: number, endMs: number, endKwh: number) => {
      const mHours = Math.round((endMs - startMs) / 3600000);
      if (mHours < 2 || mHours > MAX_REPAIR_GAP_HOURS) return;
      const delta = endKwh - startKwh;
      if (!Number.isFinite(delta) || delta <= 0) return;

      // Compute daylight weight per interval [t_j, t_{j+1}) for j = 0 .. mHours - 1
      const weights: number[] = [];
      let totalWeight = 0;
      for (let j = 0; j < mHours; j++) {
        const h = getHourOfNaiveMs(startMs + j * 3600000);
        const w = SOLAR_DAYLIGHT_HOUR_WEIGHTS[h] ?? 0;
        weights.push(w);
        totalWeight += w;
      }

      // Guard against non-physical meter register resets / commissioning jumps
      if (totalWeight > 0) {
        const impliedFullDayKwh = delta / totalWeight;
        if (impliedFullDayKwh > dailyCap) return;
      } else if (delta / mHours > hourlyCap) {
        return;
      }

      // Write monotonically non-decreasing cumulative total_kwh for interior hours k = 1 .. mHours - 1
      let cumWeight = 0;
      let prevWritten = startKwh;
      let touchedInWindow = 0;

      for (let k = 1; k < mHours; k++) {
        const slotMs = startMs + k * 3600000;
        const slotTsStr = formatNaiveHourStr(slotMs);
        cumWeight += weights[k - 1];

        const frac = totalWeight > 0 ? cumWeight / totalWeight : k / mHours;
        let targetKwh = Number((startKwh + delta * frac).toFixed(6));
        if (targetKwh < prevWritten) targetKwh = prevWritten;
        if (targetKwh > endKwh) targetKwh = endKwh;
        prevWritten = targetKwh;

        const existing = existingByHourMs.get(slotMs);
        if (existing) {
          if (existing.kwh === null || Math.abs(existing.kwh - targetKwh) > 0.0005) {
            await db.query(
              `UPDATE electric_plts_telemetry
               SET total_kwh = $1
               WHERE poi_id = $2 AND t_stamp = $3::timestamp`,
              [targetKwh, poiId, slotTsStr]
            );
            existing.kwh = targetKwh;
            touchedInWindow++;
          }
        } else {
          await db.query(
            `INSERT INTO electric_plts_telemetry (t_stamp, poi_id, status, total_kwh)
             VALUES ($1::timestamp, $2, false, $3)
             ON CONFLICT (t_stamp, poi_id) DO UPDATE
               SET total_kwh = EXCLUDED.total_kwh
               WHERE electric_plts_telemetry.total_kwh IS NULL
                  OR electric_plts_telemetry.total_kwh <= 0`,
            [slotTsStr, poiId, targetKwh]
          );
          existingByHourMs.set(slotMs, { ts_str: slotTsStr, hourMs: slotMs, kwh: targetKwh, status: false });
          touchedInWindow++;
        }
      }

      if (touchedInWindow > 0) {
        windowsRepaired++;
        rowsWritten += touchedInWindow;
        logger.info(
          {
            table: "electric_plts_telemetry",
            poiId,
            from: formatNaiveHourStr(startMs),
            to: formatNaiveHourStr(endMs),
            hours: mHours,
            deltaKwh: Number(delta.toFixed(4)),
            rowsWritten: touchedInWindow
          },
          "Repaired disconnected PLTS cumulative total_kwh window (100% conserved)"
        );
      }
    };

    // Pass 1: Repair contiguous status = false (or total_kwh IS NULL) runs bounded by valid online rows
    let idx = 0;
    while (idx < rows.length) {
      const r = rows[idx];
      const isOfflineOrNull = r.status === false || r.kwh === null || r.kwh <= 0;
      if (!isOfflineOrNull) {
        idx++;
        continue;
      }

      const runStartIdx = idx;
      while (idx < rows.length) {
        const cur = rows[idx];
        if (!(cur.status === false || cur.kwh === null || cur.kwh <= 0)) break;
        idx++;
      }
      const runEndIdx = idx - 1;

      const leftOnline = runStartIdx > 0 ? rows[runStartIdx - 1] : null;
      const rightOnline = idx < rows.length ? rows[idx] : null;
      if (!leftOnline || !rightOnline) continue;
      if (leftOnline.kwh === null || leftOnline.kwh <= 0 || rightOnline.kwh === null || rightOnline.kwh <= 0) continue;

      const firstInRun = rows[runStartIdx];
      const lastInRun = rows[runEndIdx];

      // Determine left anchor:
      // If the first status=false row captured a valid frozen counter (>= leftOnline.kwh), keep it untouched
      // as the exact pre-disconnect anchor (e.g., Nov 17 10:00 or Nov 20 17:00).
      // Otherwise (e.g. NULL row on Sept 30 11:00), anchor from leftOnline.
      const useFirstInRunAsAnchor =
        firstInRun.kwh !== null &&
        firstInRun.kwh > 0 &&
        firstInRun.kwh > leftOnline.kwh &&
        firstInRun.hourMs > leftOnline.hourMs;

      const anchorStartMs = useFirstInRunAsAnchor ? firstInRun.hourMs : leftOnline.hourMs;
      const anchorStartKwh = useFirstInRunAsAnchor ? firstInRun.kwh! : leftOnline.kwh;
      const anchorEndMs = rightOnline.hourMs;
      const anchorEndKwh = rightOnline.kwh;

      const mHours = Math.round((anchorEndMs - anchorStartMs) / 3600000);
      const delta = anchorEndKwh - anchorStartKwh;
      if (mHours < 2 || mHours > MAX_REPAIR_GAP_HOURS || delta <= 0) continue;

      // Check whether this run STILL needs repair (strictly idempotent!):
      // Either an interior row is NULL/<=0/missing, OR the catch-up jump into rightOnline exceeds physical 1h capacity.
      let hasNullOrMissingInterior = false;
      for (let k = 1; k < mHours; k++) {
        const slot = existingByHourMs.get(anchorStartMs + k * 3600000);
        if (!slot || slot.kwh === null || slot.kwh <= 0) {
          hasNullOrMissingInterior = true;
          break;
        }
      }
      const lastInteriorKwh = lastInRun.kwh !== null && lastInRun.kwh > 0 ? lastInRun.kwh : anchorStartKwh;
      const boundaryJump = anchorEndKwh - lastInteriorKwh;
      const hasCatchupSpike = boundaryJump > hourlyCap;

      if (!hasNullOrMissingInterior && !hasCatchupSpike) {
        // Already repaired OR genuine inverter shutdown with tiny/zero energy diff — leave untouched!
        continue;
      }

      await applyPltsWindow(anchorStartMs, anchorStartKwh, anchorEndMs, anchorEndKwh);
    }

    // Pass 2: Repair genuine missing-row timestamp gaps between two valid online rows (e.g. Sept 11 01:00 -> Sept 14 08:00)
    for (let i = 1; i < rows.length; i++) {
      const prev = rows[i - 1];
      const curr = rows[i];
      if (prev.kwh === null || prev.kwh <= 0 || curr.kwh === null || curr.kwh <= 0) continue;
      if (prev.status === false || curr.status === false) continue;

      const dtHours = Math.round((curr.hourMs - prev.hourMs) / 3600000);
      if (dtHours < 2 || dtHours > MAX_REPAIR_GAP_HOURS) continue;

      const delta = curr.kwh - prev.kwh;
      if (delta <= 0) continue;

      // Verify at least one interior hour is missing
      let missingAny = false;
      for (let k = 1; k < dtHours; k++) {
        if (!existingByHourMs.has(prev.hourMs + k * 3600000)) {
          missingAny = true;
          break;
        }
      }
      if (!missingAny) continue;

      await applyPltsWindow(prev.hourMs, prev.kwh, curr.hourMs, curr.kwh);
    }
  }

  return { windows: windowsRepaired, rowsWritten };
}

interface IncomingRow {
  ts_str: string;
  hourMs: number;
  energy: number | null;
  status: boolean | null;
}

/**
 * Repairs disconnected (`status = false` frozen/NULL) and missing-hour gaps in
 * incoming electricity hourly tables (`electric_wf1_telemetry`, `electric_pln_telemetry`,
 * `electric_wf2_telemetry`).
 *
 * Strict invariants:
 * 1. Exact energy conservation: Last valid online reading (E_0) and first reconnected online reading (E_M)
 *    are NEVER modified. Every interior hour k = 1..M-1 receives linear cumulative active_energy:
 *      E_k = E_0 + (E_M - E_0) * (k / M)
 *    so sum_{k=0}^{M-1} (E_{k+1} - E_k) === E_M - E_0 (ZERO kWh added, ZERO kWh subtracted).
 * 2. Original `status_pm5500` / `status_pm8000 = false` flags are preserved for honest auditability.
 * 3. Strictly idempotent: once repaired, re-running touches 0 rows.
 */
async function repairIncomingTables(db: Queryable): Promise<{ windows: number; rowsWritten: number }> {
  let windowsRepaired = 0;
  let rowsWritten = 0;

  const tables: Array<{ table: string; statusCol: string; maxKw: number }> = [
    { table: "electric_wf1_telemetry", statusCol: "status_pm5500", maxKw: 2500 },
    { table: "electric_pln_telemetry", statusCol: "status_pm8000", maxKw: 4500 },
    { table: "electric_wf2_telemetry", statusCol: "status_pm5500", maxKw: 2500 }
  ];

  for (const { table, statusCol, maxKw } of tables) {
    const res = await db.query(
      `
      SELECT
        to_char(date_trunc('hour', t_stamp), 'YYYY-MM-DD HH24:00:00') AS ts_str,
        active_energy::float AS energy,
        ${statusCol} AS status
      FROM ${table}
      ORDER BY t_stamp ASC
      `
    );

    const rows: IncomingRow[] = res.rows.map((r: any) => ({
      ts_str: String(r.ts_str),
      hourMs: parseNaiveHourMs(String(r.ts_str)),
      energy: r.energy !== null && r.energy !== undefined && Number.isFinite(Number(r.energy)) ? Number(r.energy) : null,
      status: r.status === null || r.status === undefined ? null : Boolean(r.status)
    }));

    if (rows.length < 2) continue;

    const existingByHourMs = new Map<number, IncomingRow>();
    for (const row of rows) {
      existingByHourMs.set(row.hourMs, row);
    }

    const isValidOnline = (r: IncomingRow) => r.status !== false && r.energy !== null && r.energy > 0;

    let lastValidIdx = -1;
    for (let i = 0; i < rows.length; i++) {
      if (!isValidOnline(rows[i])) continue;

      if (lastValidIdx >= 0) {
        const left = rows[lastValidIdx];
        const right = rows[i];
        const mHours = Math.round((right.hourMs - left.hourMs) / 3600000);
        const delta = right.energy! - left.energy!;

        if (mHours >= 2 && mHours <= MAX_REPAIR_GAP_HOURS && delta > 0 && delta / mHours <= maxKw) {
          const avgStep = delta / mHours;

          // Check whether this gap STILL needs repair (strictly idempotent):
          // Needs repair if any interior hour is missing/NULL/<=0 OR if any single interior step
          // exhibits a frozen catch-up jump (> max(maxKw, avgStep * 2.5)).
          let needsRepair = false;
          let prevE = left.energy!;
          for (let k = 1; k <= mHours; k++) {
            const slotMs = left.hourMs + k * 3600000;
            const slot = k === mHours ? right : existingByHourMs.get(slotMs);
            if (!slot || slot.energy === null || slot.energy <= 0) {
              needsRepair = true;
              break;
            }
            const step = slot.energy - prevE;
            if (step < -0.01 || step > Math.max(maxKw, avgStep * 2.5)) {
              needsRepair = true;
              break;
            }
            prevE = slot.energy;
          }

          if (needsRepair) {
            let touchedInWindow = 0;
            let prevWritten = left.energy!;

            for (let k = 1; k < mHours; k++) {
              const slotMs = left.hourMs + k * 3600000;
              const slotTsStr = formatNaiveHourStr(slotMs);
              let targetE = Number((left.energy! + (delta * k) / mHours).toFixed(6));
              if (targetE < prevWritten) targetE = prevWritten;
              if (targetE > right.energy!) targetE = right.energy!;
              prevWritten = targetE;

              const existing = existingByHourMs.get(slotMs);
              if (existing) {
                if (existing.energy === null || Math.abs(existing.energy - targetE) > 0.0005) {
                  await db.query(
                    `UPDATE ${table}
                     SET active_energy = $1
                     WHERE t_stamp = $2::timestamp`,
                    [targetE, slotTsStr]
                  );
                  existing.energy = targetE;
                  touchedInWindow++;
                }
              } else {
                await db.query(
                  `INSERT INTO ${table} (t_stamp, ${statusCol}, active_energy)
                   VALUES ($1::timestamp, false, $2)
                   ON CONFLICT (t_stamp) DO UPDATE
                     SET active_energy = EXCLUDED.active_energy
                     WHERE ${table}.active_energy IS NULL
                        OR ${table}.active_energy <= 0`,
                  [slotTsStr, targetE]
                );
                existingByHourMs.set(slotMs, { ts_str: slotTsStr, hourMs: slotMs, energy: targetE, status: false });
                touchedInWindow++;
              }
            }

            if (touchedInWindow > 0) {
              windowsRepaired++;
              rowsWritten += touchedInWindow;
              logger.info(
                {
                  table,
                  from: left.ts_str,
                  to: right.ts_str,
                  hours: mHours,
                  deltaKwh: Number(delta.toFixed(4)),
                  avgKwhPerHour: Number(avgStep.toFixed(4)),
                  rowsWritten: touchedInWindow
                },
                "Repaired disconnected incoming cumulative active_energy window (100% conserved)"
              );
            }
          }
        }
      }

      lastValidIdx = i;
    }
  }

  return { windows: windowsRepaired, rowsWritten };
}

/**
 * Idempotent database-level repair for post-disconnect cumulative energy gaps in
 * `electric_plts_telemetry`, `electric_wf1_telemetry`, `electric_pln_telemetry`, and
 * `electric_wf2_telemetry`.
 *
 * Safe to run at backend startup (`ensurePostgresTables`) and periodically after hourly
 * rollups (`scheduler.ts`) so both historical and any future disconnects auto-heal
 * directly in PostgreSQL with 100% energy conservation.
 */
export async function repairDisconnectedCumulativeTelemetry(db: Queryable): Promise<DisconnectRepairSummary> {
  const plts = await repairPltsTable(db);
  const incoming = await repairIncomingTables(db);
  return {
    pltsWindowsRepaired: plts.windows,
    pltsRowsWritten: plts.rowsWritten,
    incomingWindowsRepaired: incoming.windows,
    incomingRowsWritten: incoming.rowsWritten
  };
}
