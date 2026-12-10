import fs from "fs";
import path from "path";
import { getPostgresPool } from "../../database/postgres";
import { logger } from "../../config/logger.config";

const MONTH_NAMES_EN = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"
] as const;

function resolveBackupDir(): string {
  const fromEnv = process.env.BIG_DATA_BACKUP_DIR?.trim();
  if (fromEnv) return fromEnv;
  if (process.platform === "linux" && fs.existsSync("/data")) {
    return "/data/scada-backups/big-data";
  }
  return path.resolve(__dirname, "../../../data/big-data-backups");
}

const BACKUP_DIR = resolveBackupDir();
// Permanent retention: server backup snapshots are NEVER auto-deleted.

let ensuredOnce = false;
const AUTO_BACKUP_COOLDOWN_MS = 10 * 60 * 1000; // 10 minutes between automatic snapshots (deletes always snapshot)
let lastAutoBackupMs = 0;

async function ensureAutoSaveSnapshot(reason: string, performedBy: string, forceSnapshot: boolean): Promise<string | null> {
  const now = Date.now();
  if (!forceSnapshot && now - lastAutoBackupMs < AUTO_BACKUP_COOLDOWN_MS) {
    return null;
  }
  const snap = await createServerBackupSnapshot(reason, performedBy);
  lastAutoBackupMs = now;
  return snap.filename;
}

function toNum(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export interface CellStyleEntry {
  bg?: string;
  fg?: string;
  bold?: boolean;
  rowSpan?: number;
  colSpan?: number;
  merged?: boolean;
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const COL_KEY_RE = /^[a-zA-Z0-9_]{1,40}$/;

function sanitizeCellStyles(raw: unknown): Record<string, CellStyleEntry> {
  const out: Record<string, CellStyleEntry> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!COL_KEY_RE.test(k) || !v || typeof v !== "object" || Array.isArray(v)) continue;
    const rec = v as Record<string, unknown>;
    const entry: CellStyleEntry = {};
    if (typeof rec.bg === "string" && HEX_COLOR_RE.test(rec.bg.trim())) {
      entry.bg = rec.bg.trim().toLowerCase();
    }
    if (typeof rec.fg === "string" && HEX_COLOR_RE.test(rec.fg.trim())) {
      entry.fg = rec.fg.trim().toLowerCase();
    }
    if (rec.bold === true) {
      entry.bold = true;
    }
    if (typeof rec.rowSpan === "number" && Number.isFinite(rec.rowSpan)) {
      const rs = Math.round(rec.rowSpan);
      if (rs >= 2 && rs <= 50) entry.rowSpan = rs;
    }
    if (typeof rec.colSpan === "number" && Number.isFinite(rec.colSpan)) {
      const cs = Math.round(rec.colSpan);
      if (cs >= 2 && cs <= 20) entry.colSpan = cs;
    }
    if (rec.merged === true && !entry.rowSpan && !entry.colSpan) {
      entry.merged = true;
    }
    if (entry.bg || entry.fg || entry.bold || entry.rowSpan || entry.colSpan || entry.merged) {
      out[k] = entry;
    }
  }
  return out;
}

function ensureBackupDir(): void {
  if (!fs.existsSync(BACKUP_DIR)) {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
  }
}

function formatBackupStamp(d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export async function ensureBigDataTables(): Promise<void> {
  if (ensuredOnce) return;
  const pool = getPostgresPool();
  const client = await pool.connect();
  try {
    await client.query("SET lock_timeout = '3000ms'; SET statement_timeout = '15000ms';");

    await client.query(`
      CREATE TABLE IF NOT EXISTS big_data_utility_yearly (
        year INTEGER PRIMARY KEY,
        production_bottle NUMERIC NOT NULL DEFAULT 0,
        pln_kwh NUMERIC,
        pv_kwh NUMERIC,
        gas_mmbtu_pgn NUMERIC,
        gas_mmbtu_cng NUMERIC DEFAULT 0,
        water_total_m3 NUMERIC,
        pln_cost_idr NUMERIC NOT NULL DEFAULT 0,
        pv_cost_idr NUMERIC NOT NULL DEFAULT 0,
        gas_cost_idr NUMERIC NOT NULL DEFAULT 0,
        water_cost_idr NUMERIC NOT NULL DEFAULT 0,
        total_cost_idr NUMERIC NOT NULL DEFAULT 0,
        estimated_saving_cost_idr NUMERIC,
        ton_co2 NUMERIC,
        co2_pct NUMERIC,
        target_co2_pct NUMERIC NOT NULL DEFAULT 50,
        gj_electricity_per_bottle NUMERIC,
        gj_gas_per_bottle NUMERIC,
        total_gj_per_bottle NUMERIC,
        source VARCHAR(255) DEFAULT 'seed_baseline',
        updated_by VARCHAR(120) DEFAULT 'system',
        created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS big_data_utility_monthly (
        id SERIAL PRIMARY KEY,
        year INTEGER NOT NULL,
        month INTEGER NOT NULL CHECK (month >= 1 AND month <= 12),
        production_bottle NUMERIC,
        pln_kwh NUMERIC,
        pv_kwh NUMERIC,
        gas_mmbtu_pgn NUMERIC,
        gas_mmbtu_cng NUMERIC,
        water_m3_dw1 NUMERIC,
        water_m3_dw2 NUMERIC,
        water_m3_dw3 NUMERIC,
        water_m3_dw4 NUMERIC,
        water_total_m3 NUMERIC,
        pln_cost_idr NUMERIC,
        pv_cost_idr NUMERIC,
        gas_cost_idr NUMERIC,
        water_cost_idr NUMERIC,
        total_cost_idr NUMERIC,
        cost_per_bottle NUMERIC,
        cost_per_kwh_pln NUMERIC,
        cost_per_kwh_pv NUMERIC,
        cost_per_m3 NUMERIC,
        cost_per_mmbtu NUMERIC,
        estimated_saving_cost_idr NUMERIC,
        ton_co2 NUMERIC,
        extra_fields JSONB NOT NULL DEFAULT '{}'::jsonb,
        notes TEXT,
        source VARCHAR(255) DEFAULT 'seed_baseline',
        updated_by VARCHAR(120) DEFAULT 'system',
        created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT NOW(),
        CONSTRAINT uq_big_data_monthly_year_month UNIQUE (year, month)
      );

      ALTER TABLE big_data_utility_monthly
        ADD COLUMN IF NOT EXISTS extra_fields JSONB NOT NULL DEFAULT '{}'::jsonb;

      ALTER TABLE big_data_utility_monthly
        ADD COLUMN IF NOT EXISTS cell_styles JSONB NOT NULL DEFAULT '{}'::jsonb;

      CREATE INDEX IF NOT EXISTS idx_big_data_monthly_year ON big_data_utility_monthly (year, month);

      CREATE TABLE IF NOT EXISTS big_data_import_logs (
        id SERIAL PRIMARY KEY,
        action VARCHAR(40) NOT NULL,
        filename VARCHAR(255),
        sheet_name VARCHAR(120),
        yearly_count INTEGER NOT NULL DEFAULT 0,
        monthly_count INTEGER NOT NULL DEFAULT 0,
        backup_file VARCHAR(255),
        performed_by VARCHAR(120) DEFAULT 'system',
        created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS big_data_program_cep (
        id SERIAL PRIMARY KEY,
        year INTEGER,
        machine VARCHAR(255) NOT NULL,
        before_text TEXT NOT NULL DEFAULT '',
        after_text TEXT NOT NULL DEFAULT '',
        result_text TEXT NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 0,
        source VARCHAR(255) DEFAULT 'manual_input',
        updated_by VARCHAR(120) DEFAULT 'system',
        created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT NOW()
      );

      ALTER TABLE big_data_program_cep
        ADD COLUMN IF NOT EXISTS cell_styles JSONB NOT NULL DEFAULT '{}'::jsonb;

      CREATE INDEX IF NOT EXISTS idx_big_data_cep_year_sort ON big_data_program_cep (year, sort_order, id);
      CREATE INDEX IF NOT EXISTS idx_big_data_cep_sort_order ON big_data_program_cep (sort_order, id);
    `);

    // Strictly DB-driven: do NOT auto-seed hardcoded baseline data when tables are empty.
    ensuredOnce = true;
  } catch (err: any) {
    logger.warn({ err: err.message }, "ensureBigDataTables warning");
    throw err;
  } finally {
    await client.query("RESET lock_timeout; RESET statement_timeout;").catch(() => {});
    client.release();
  }
}

export interface BackupFileInfo {
  filename: string;
  sizeBytes: number;
  createdAt: string;
}

export function getBackupDirPath(): string {
  return BACKUP_DIR;
}

export function listServerBackups(): BackupFileInfo[] {
  try {
    ensureBackupDir();
    const files = fs
      .readdirSync(BACKUP_DIR)
      .filter((f) => f.endsWith(".json") && f.startsWith("bigdata_backup_"))
      .map((filename) => {
        const stat = fs.statSync(path.join(BACKUP_DIR, filename));
        return {
          filename,
          sizeBytes: stat.size,
          createdAt: stat.mtime.toISOString()
        };
      })
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return files;
  } catch {
    return [];
  }
}

export function getSafeBackupFilePath(filename: string): string | null {
  const base = path.basename(filename || "");
  if (!/^bigdata_backup_[a-zA-Z0-9_-]+\.json$/.test(base)) return null;
  const full = path.join(BACKUP_DIR, base);
  if (!fs.existsSync(full)) return null;
  return full;
}

export async function createServerBackupSnapshot(
  reason = "manual",
  performedBy = "system"
): Promise<{ filename: string; sizeBytes: number; yearlyCount: number; monthlyCount: number }> {
  await ensureBigDataTables();
  ensureBackupDir();
  const pool = getPostgresPool();

  const [yRes, mRes, cepRes] = await Promise.all([
    pool.query("SELECT * FROM big_data_utility_yearly ORDER BY year ASC"),
    pool.query("SELECT * FROM big_data_utility_monthly ORDER BY year ASC, month ASC"),
    pool.query("SELECT * FROM big_data_program_cep ORDER BY sort_order ASC, id ASC")
  ]);

  const safeReason = reason.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) || "auto";
  const filename = `bigdata_backup_${formatBackupStamp()}_${safeReason}.json`;
  const payload = {
    schemaVersion: 2,
    createdAt: new Date().toISOString(),
    reason: safeReason,
    performedBy,
    yearly: yRes.rows,
    monthly: mRes.rows,
    cepItems: cepRes.rows
  };

  const fullPath = path.join(BACKUP_DIR, filename);
  const content = JSON.stringify(payload, null, 2);
  fs.writeFileSync(fullPath, content, "utf-8");

  // Permanent retention policy: never auto-delete previous backup files.
  return {
    filename,
    sizeBytes: Buffer.byteLength(content, "utf-8"),
    yearlyCount: yRes.rows.length,
    monthlyCount: mRes.rows.length
  };
}

export async function getBigDataDashboardPayload() {
  await ensureBigDataTables();
  const pool = getPostgresPool();

  const [yRes, mRes, logRes, cepRes] = await Promise.all([
    pool.query("SELECT * FROM big_data_utility_yearly ORDER BY year ASC"),
    pool.query("SELECT * FROM big_data_utility_monthly ORDER BY year ASC, month ASC"),
    pool.query("SELECT * FROM big_data_import_logs ORDER BY id DESC LIMIT 15"),
    pool.query("SELECT * FROM big_data_program_cep ORDER BY sort_order ASC, id ASC")
  ]);

  const baseCo2Row =
    yRes.rows.find((r) => Number(r.year) === 2017 && (toNum(r.ton_co2) ?? 0) > 0) ??
    yRes.rows.find((r) => (toNum(r.ton_co2) ?? 0) > 0);
  const baselineCo2 = toNum(baseCo2Row?.ton_co2) ?? 0;

  const monthlyByYear: Record<number, any[]> = {};
  for (const raw of mRes.rows) {
    const yr = Number(raw.year);
    const mo = Number(raw.month);
    const bottle = toNum(raw.production_bottle);
    const plnKwh = toNum(raw.pln_kwh);
    const pvKwh = toNum(raw.pv_kwh);
    const totalKwh =
      plnKwh !== null || pvKwh !== null ? (plnKwh ?? 0) + (pvKwh ?? 0) : null;

    const gasPgn = toNum(raw.gas_mmbtu_pgn);
    const gasCng = toNum(raw.gas_mmbtu_cng);
    const totalMmbtu =
      gasPgn !== null || gasCng !== null ? +((gasPgn ?? 0) + (gasCng ?? 0)).toFixed(4) : null;

    const dw1 = toNum(raw.water_m3_dw1);
    const dw2 = toNum(raw.water_m3_dw2);
    const dw3 = toNum(raw.water_m3_dw3);
    const dw4 = toNum(raw.water_m3_dw4);
    const waterSum =
      dw1 !== null || dw2 !== null || dw3 !== null || dw4 !== null
        ? (dw1 ?? 0) + (dw2 ?? 0) + (dw3 ?? 0) + (dw4 ?? 0)
        : null;
    const waterTotal = toNum(raw.water_total_m3) ?? waterSum;

    const plnCost = toNum(raw.pln_cost_idr);
    const pvCost = toNum(raw.pv_cost_idr);
    const gasCost = toNum(raw.gas_cost_idr);
    const waterCost = toNum(raw.water_cost_idr);
    const totalCost =
      toNum(raw.total_cost_idr) ??
      (plnCost !== null || pvCost !== null || gasCost !== null || waterCost !== null
        ? (plnCost ?? 0) + (pvCost ?? 0) + (gasCost ?? 0) + (waterCost ?? 0)
        : null);

    const costPerBottle =
      toNum(raw.cost_per_bottle) ??
      (totalCost !== null && bottle && bottle > 0 ? +(totalCost / bottle).toFixed(2) : null);
    const costPerKwhPln =
      toNum(raw.cost_per_kwh_pln) ??
      (plnCost !== null && plnKwh && plnKwh > 0 ? +(plnCost / plnKwh).toFixed(2) : null);
    const costPerKwhPv =
      toNum(raw.cost_per_kwh_pv) ??
      (pvCost !== null && pvKwh && pvKwh > 0 ? +(pvCost / pvKwh).toFixed(2) : null);
    const costPerM3 =
      toNum(raw.cost_per_m3) ??
      (waterCost !== null && waterTotal && waterTotal > 0 ? +(waterCost / waterTotal).toFixed(2) : null);
    const costPerMmbtu =
      toNum(raw.cost_per_mmbtu) ??
      (gasCost !== null && totalMmbtu && totalMmbtu > 0 ? +(gasCost / totalMmbtu).toFixed(2) : null);

    const item = {
      year: yr,
      monthIndex: mo,
      monthLabel: MONTH_NAMES_EN[mo - 1] ?? `Month ${mo}`,
      productionBottle: bottle,
      plnKwh,
      pvKwh,
      totalKwh,
      gasMmbtuPgn: gasPgn,
      gasMmbtuCng: gasCng,
      gasMmbtu: totalMmbtu,
      waterM3Dw1: dw1,
      waterM3Dw2: dw2,
      waterM3Dw3: dw3,
      waterM3Dw4: dw4,
      waterM3: waterTotal,
      plnCostIdr: plnCost,
      pvCostIdr: pvCost,
      gasCostIdr: gasCost,
      waterCostIdr: waterCost,
      totalCostIdr: totalCost,
      costPerBottle,
      costPerKwhPln,
      costPerKwhPv,
      costPerM3,
      costPerMmbtu,
      indexKwh: totalKwh !== null && bottle && bottle > 0 ? +(totalKwh / bottle).toFixed(3) : null,
      indexMmbtu: totalMmbtu !== null && bottle && bottle > 0 ? +(totalMmbtu / bottle).toFixed(5) : null,
      indexM3: waterTotal !== null && bottle && bottle > 0 ? +(waterTotal / bottle).toFixed(5) : null,
      estimatedSavingCostIdr: toNum(raw.estimated_saving_cost_idr),
      tonCo2: toNum(raw.ton_co2),
      extraFields: raw.extra_fields && typeof raw.extra_fields === "object" ? raw.extra_fields : {},
      cellStyles: sanitizeCellStyles(raw.cell_styles),
      notes: raw.notes ?? null
    };

    if (!monthlyByYear[yr]) monthlyByYear[yr] = [];
    monthlyByYear[yr].push(item);
  }

  const yearly = yRes.rows.map((r) => {
    const year = Number(r.year);
    const bottles = toNum(r.production_bottle) ?? 0;
    const plnKwh = toNum(r.pln_kwh);
    const pvKwh = toNum(r.pv_kwh);
    const totalKwh = (plnKwh ?? 0) + (pvKwh ?? 0);
    const gasPgn = toNum(r.gas_mmbtu_pgn) ?? 0;
    const gasCng = toNum(r.gas_mmbtu_cng) ?? 0;
    const totalGas = gasPgn + gasCng;
    const waterM3 = toNum(r.water_total_m3);
    const plnCost = toNum(r.pln_cost_idr) ?? 0;
    const pvCost = toNum(r.pv_cost_idr) ?? 0;
    const gasCost = toNum(r.gas_cost_idr) ?? 0;
    const waterCost = toNum(r.water_cost_idr) ?? 0;
    const totalCost = toNum(r.total_cost_idr) ?? plnCost + pvCost + gasCost + waterCost;
    const tonCo2 = toNum(r.ton_co2) ?? 0;
    const co2Pct =
      toNum(r.co2_pct) ?? (baselineCo2 > 0 && tonCo2 > 0 ? Math.round((tonCo2 / baselineCo2) * 100) : 0);

    const gjElec =
      toNum(r.gj_electricity_per_bottle) ??
      (bottles > 0 && plnKwh !== null ? +((plnKwh * 0.0036) / bottles).toFixed(5) : 0);
    const gjGas =
      toNum(r.gj_gas_per_bottle) ??
      (bottles > 0 && totalGas > 0 ? +((totalGas * 1.055056) / bottles).toFixed(5) : 0);
    const gjTotal = toNum(r.total_gj_per_bottle) ?? +(gjElec + gjGas).toFixed(5);

    const monthlyRows = monthlyByYear[year] ?? [];
    const hasMonthlyCosts = monthlyRows.some((m) => m.costPerBottle !== null);
    const hasMonthlyConsumption = monthlyRows.some((m) => m.totalKwh !== null || m.gasMmbtu !== null || m.waterM3 !== null);

    return {
      year,
      productionBottle: bottles,
      totalCostIdr: totalCost,
      costPerBottle: bottles > 0 ? +(totalCost / bottles).toFixed(2) : 0,
      tonCo2,
      co2Pct,
      targetCo2Pct: toNum(r.target_co2_pct) ?? 50,
      gjElectricityPerBottle: gjElec,
      gjGasPerBottle: gjGas,
      totalGjPerBottle: gjTotal,
      plnKwh,
      pvKwh,
      totalKwh,
      plnCostIdr: plnCost,
      plnCostPerBottle: bottles > 0 ? +(plnCost / bottles).toFixed(2) : null,
      costPerKwhPln: plnKwh && plnKwh > 0 ? +(plnCost / plnKwh).toFixed(2) : null,
      gasMmbtuPgn: gasPgn,
      gasMmbtuCng: gasCng,
      gasMmbtu: totalGas,
      gasCostIdr: gasCost,
      gasCostPerBottle: bottles > 0 ? +(gasCost / bottles).toFixed(2) : null,
      costPerMmbtu: totalGas > 0 ? +(gasCost / totalGas).toFixed(2) : null,
      waterM3,
      waterCostIdr: waterCost,
      waterCostPerBottle: bottles > 0 ? +(waterCost / bottles).toFixed(2) : null,
      costPerM3: waterM3 && waterM3 > 0 ? +(waterCost / waterM3).toFixed(2) : null,
      pvCostIdr: pvCost > 0 ? pvCost : null,
      costPerKwhPv: pvKwh && pvKwh > 0 && pvCost > 0 ? +(pvCost / pvKwh).toFixed(2) : null,
      estimatedSavingCostIdr: toNum(r.estimated_saving_cost_idr),
      indexKwh: bottles > 0 ? +(totalKwh / bottles).toFixed(3) : 0,
      indexMmbtu: bottles > 0 ? +(totalGas / bottles).toFixed(5) : 0,
      indexM3: bottles > 0 && waterM3 !== null ? +(waterM3 / bottles).toFixed(5) : 0,
      hasMonthlyCosts,
      hasMonthlyConsumption
    };
  });

  const cepItems = cepRes.rows.map((c: any) => ({
    id: Number(c.id),
    year: c.year !== null && c.year !== undefined ? Number(c.year) : null,
    machine: String(c.machine ?? ""),
    beforeText: String(c.before_text ?? ""),
    afterText: String(c.after_text ?? ""),
    resultText: String(c.result_text ?? ""),
    sortOrder: Number(c.sort_order ?? 0),
    cellStyles: sanitizeCellStyles(c.cell_styles),
    source: c.source ?? null,
    updatedBy: c.updated_by ?? null,
    updatedAt: c.updated_at ? new Date(c.updated_at).toISOString() : null
  }));

  const lastLog = logRes.rows[0];
  return {
    sourceLabel: lastLog?.filename ? `${lastLog.filename}` : "PostgreSQL Big Data",
    storageMode: "postgresql" as const,
    importedAt: lastLog?.created_at ? new Date(lastLog.created_at).toISOString() : null,
    yearly,
    monthlyByYear,
    cepItems,
    importLogs: logRes.rows
  };
}

async function recalculateYearlyFromMonthly(
  client: any,
  year: number,
  performedBy: string,
  source: string
): Promise<void> {
  const agg = await client.query(
    `
    SELECT
      COUNT(*)::int AS cnt,
      SUM(production_bottle) AS bottle_sum,
      SUM(pln_kwh) AS pln_kwh_sum,
      SUM(pv_kwh) AS pv_kwh_sum,
      SUM(gas_mmbtu_pgn) AS pgn_sum,
      SUM(gas_mmbtu_cng) AS cng_sum,
      SUM(COALESCE(water_total_m3, COALESCE(water_m3_dw1,0)+COALESCE(water_m3_dw2,0)+COALESCE(water_m3_dw3,0)+COALESCE(water_m3_dw4,0))) AS water_sum,
      SUM(pln_cost_idr) AS pln_cost_sum,
      SUM(pv_cost_idr) AS pv_cost_sum,
      SUM(gas_cost_idr) AS gas_cost_sum,
      SUM(water_cost_idr) AS water_cost_sum,
      SUM(total_cost_idr) AS total_cost_sum,
      SUM(estimated_saving_cost_idr) AS saving_sum,
      SUM(ton_co2) AS co2_sum,
      COUNT(pln_kwh)::int AS pln_kwh_cnt,
      COUNT(pv_kwh)::int AS pv_kwh_cnt,
      COUNT(gas_mmbtu_pgn)::int AS pgn_cnt,
      COUNT(gas_mmbtu_cng)::int AS cng_cnt,
      COUNT(COALESCE(water_total_m3, water_m3_dw1, water_m3_dw2, water_m3_dw3, water_m3_dw4))::int AS water_cnt,
      COUNT(pln_cost_idr)::int AS pln_cost_cnt,
      COUNT(pv_cost_idr)::int AS pv_cost_cnt,
      COUNT(gas_cost_idr)::int AS gas_cost_cnt,
      COUNT(water_cost_idr)::int AS water_cost_cnt,
      COUNT(ton_co2)::int AS co2_cnt,
      COUNT(estimated_saving_cost_idr)::int AS saving_cnt
    FROM big_data_utility_monthly
    WHERE year = $1
    `,
    [year]
  );

  const a = agg.rows[0];
  if (!a || Number(a.cnt) === 0) {
    await client.query("DELETE FROM big_data_utility_yearly WHERE year = $1", [year]);
    return;
  }

  const existingRes = await client.query(
    "SELECT * FROM big_data_utility_yearly WHERE year = $1",
    [year]
  );
  const prev = existingRes.rows[0];
  const strictFromMonthly = source === "manual_input" || source === "manual_delete";

  const bottles = toNum(a.bottle_sum) ?? (strictFromMonthly ? 0 : toNum(prev?.production_bottle) ?? 0);
  const plnKwh = Number(a.pln_kwh_cnt) > 0 ? toNum(a.pln_kwh_sum) : strictFromMonthly ? null : toNum(prev?.pln_kwh);
  const pvKwhRaw = Number(a.pv_kwh_cnt) > 0 ? toNum(a.pv_kwh_sum) : strictFromMonthly ? null : toNum(prev?.pv_kwh);
  const pvKwh = pvKwhRaw && pvKwhRaw > 0 ? pvKwhRaw : null;
  const pgn = Number(a.pgn_cnt) > 0 ? toNum(a.pgn_sum) ?? 0 : strictFromMonthly ? 0 : toNum(prev?.gas_mmbtu_pgn) ?? 0;
  const cng = Number(a.cng_cnt) > 0 ? toNum(a.cng_sum) ?? 0 : strictFromMonthly ? 0 : toNum(prev?.gas_mmbtu_cng) ?? 0;
  const waterM3 = Number(a.water_cnt) > 0 ? toNum(a.water_sum) : strictFromMonthly ? null : toNum(prev?.water_total_m3);

  const plnCost = Number(a.pln_cost_cnt) > 0 ? toNum(a.pln_cost_sum) ?? 0 : strictFromMonthly ? 0 : toNum(prev?.pln_cost_idr) ?? 0;
  const pvCost = Number(a.pv_cost_cnt) > 0 ? toNum(a.pv_cost_sum) ?? 0 : strictFromMonthly ? 0 : toNum(prev?.pv_cost_idr) ?? 0;
  const gasCost = Number(a.gas_cost_cnt) > 0 ? toNum(a.gas_cost_sum) ?? 0 : strictFromMonthly ? 0 : toNum(prev?.gas_cost_idr) ?? 0;
  const waterCost = Number(a.water_cost_cnt) > 0 ? toNum(a.water_cost_sum) ?? 0 : strictFromMonthly ? 0 : toNum(prev?.water_cost_idr) ?? 0;

  const hasCostSum =
    Number(a.pln_cost_cnt) > 0 || Number(a.pv_cost_cnt) > 0 || Number(a.gas_cost_cnt) > 0 || Number(a.water_cost_cnt) > 0;
  const totalCost = hasCostSum
    ? plnCost + pvCost + gasCost + waterCost
    : toNum(a.total_cost_sum) ?? (strictFromMonthly ? 0 : toNum(prev?.total_cost_idr) ?? 0);

  const saving = Number(a.saving_cnt) > 0 ? toNum(a.saving_sum) : strictFromMonthly ? null : toNum(prev?.estimated_saving_cost_idr);
  const tonCo2 = Number(a.co2_cnt) > 0 ? toNum(a.co2_sum) : strictFromMonthly ? null : toNum(prev?.ton_co2);

  const totalGas = pgn + cng;
  const totalKwh = plnKwh !== null || pvKwh !== null ? (plnKwh ?? 0) + (pvKwh ?? 0) : null;
  const gjElec =
    bottles > 0 && totalKwh !== null
      ? +((totalKwh * 0.0036) / bottles).toFixed(5)
      : strictFromMonthly
        ? null
        : toNum(prev?.gj_electricity_per_bottle);
  const gjGas =
    bottles > 0 && totalGas > 0
      ? +((totalGas * 1.055056) / bottles).toFixed(5)
      : strictFromMonthly
        ? null
        : toNum(prev?.gj_gas_per_bottle);
  const gjTotal =
    gjElec !== null || gjGas !== null
      ? +((gjElec ?? 0) + (gjGas ?? 0)).toFixed(5)
      : strictFromMonthly
        ? null
        : toNum(prev?.total_gj_per_bottle);
  const nextCo2Pct = strictFromMonthly ? null : toNum(prev?.co2_pct);

  await client.query(
    `
    INSERT INTO big_data_utility_yearly (
      year, production_bottle, pln_kwh, pv_kwh, gas_mmbtu_pgn, gas_mmbtu_cng,
      water_total_m3, pln_cost_idr, pv_cost_idr, gas_cost_idr, water_cost_idr,
      total_cost_idr, estimated_saving_cost_idr, ton_co2, co2_pct, target_co2_pct,
      gj_electricity_per_bottle, gj_gas_per_bottle, total_gj_per_bottle, source, updated_by, updated_at
    ) VALUES (
      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,NOW()
    )
    ON CONFLICT (year) DO UPDATE SET
      production_bottle = EXCLUDED.production_bottle,
      pln_kwh = EXCLUDED.pln_kwh,
      pv_kwh = EXCLUDED.pv_kwh,
      gas_mmbtu_pgn = EXCLUDED.gas_mmbtu_pgn,
      gas_mmbtu_cng = EXCLUDED.gas_mmbtu_cng,
      water_total_m3 = EXCLUDED.water_total_m3,
      pln_cost_idr = EXCLUDED.pln_cost_idr,
      pv_cost_idr = EXCLUDED.pv_cost_idr,
      gas_cost_idr = EXCLUDED.gas_cost_idr,
      water_cost_idr = EXCLUDED.water_cost_idr,
      total_cost_idr = EXCLUDED.total_cost_idr,
      estimated_saving_cost_idr = EXCLUDED.estimated_saving_cost_idr,
      ton_co2 = EXCLUDED.ton_co2,
      co2_pct = EXCLUDED.co2_pct,
      gj_electricity_per_bottle = EXCLUDED.gj_electricity_per_bottle,
      gj_gas_per_bottle = EXCLUDED.gj_gas_per_bottle,
      total_gj_per_bottle = EXCLUDED.total_gj_per_bottle,
      source = EXCLUDED.source,
      updated_by = EXCLUDED.updated_by,
      updated_at = NOW()
    `,
    [
      year, bottles, plnKwh, pvKwh, pgn, cng,
      waterM3, plnCost, pvCost, gasCost, waterCost,
      totalCost, saving, tonCo2, nextCo2Pct, toNum(prev?.target_co2_pct) ?? 50,
      gjElec, gjGas, gjTotal, source, performedBy
    ]
  );
}

export async function upsertBigDataMonthlyRow(input: any, performedBy: string) {
  await ensureBigDataTables();
  const year = Math.round(Number(input.year));
  const month = Math.round(Number(input.month ?? input.monthIndex));
  if (!Number.isFinite(year) || year < 2000 || year > 2100) {
    throw new Error("Tahun tidak valid (harus 2000–2100)");
  }
  if (!Number.isFinite(month) || month < 1 || month > 12) {
    throw new Error("Bulan tidak valid (harus 1–12)");
  }

  const backup = await createServerBackupSnapshot("pre_manual_edit", performedBy);

  const dw1 = toNum(input.waterM3Dw1);
  const dw2 = toNum(input.waterM3Dw2);
  const dw3 = toNum(input.waterM3Dw3);
  const dw4 = toNum(input.waterM3Dw4);
  const dwSum =
    dw1 !== null || dw2 !== null || dw3 !== null || dw4 !== null
      ? (dw1 ?? 0) + (dw2 ?? 0) + (dw3 ?? 0) + (dw4 ?? 0)
      : null;
  const waterTotal = toNum(input.waterM3 ?? input.waterTotalM3) ?? dwSum;

  const plnCost = toNum(input.plnCostIdr);
  const pvCost = toNum(input.pvCostIdr);
  const gasCost = toNum(input.gasCostIdr);
  const waterCost = toNum(input.waterCostIdr);
  const totalCost =
    toNum(input.totalCostIdr) ??
    (plnCost !== null || pvCost !== null || gasCost !== null || waterCost !== null
      ? (plnCost ?? 0) + (pvCost ?? 0) + (gasCost ?? 0) + (waterCost ?? 0)
      : null);

  const bottle = toNum(input.productionBottle);
  const plnKwh = toNum(input.plnKwh);
  const pvKwh = toNum(input.pvKwh);
  const gasPgn = toNum(input.gasMmbtuPgn);
  const gasCng = toNum(input.gasMmbtuCng);
  const totalGas =
    gasPgn !== null || gasCng !== null ? (gasPgn ?? 0) + (gasCng ?? 0) : toNum(input.gasMmbtu);

  const pool = getPostgresPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `
      INSERT INTO big_data_utility_monthly (
        year, month, production_bottle, pln_kwh, pv_kwh, gas_mmbtu_pgn, gas_mmbtu_cng,
        water_m3_dw1, water_m3_dw2, water_m3_dw3, water_m3_dw4, water_total_m3,
        pln_cost_idr, pv_cost_idr, gas_cost_idr, water_cost_idr, total_cost_idr,
        cost_per_bottle, cost_per_kwh_pln, cost_per_kwh_pv, cost_per_m3, cost_per_mmbtu,
        estimated_saving_cost_idr, ton_co2, extra_fields, notes, source, updated_by, updated_at
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25::jsonb,$26,'manual_input',$27,NOW()
      )
      ON CONFLICT (year, month) DO UPDATE SET
        production_bottle = EXCLUDED.production_bottle,
        pln_kwh = EXCLUDED.pln_kwh,
        pv_kwh = EXCLUDED.pv_kwh,
        gas_mmbtu_pgn = EXCLUDED.gas_mmbtu_pgn,
        gas_mmbtu_cng = EXCLUDED.gas_mmbtu_cng,
        water_m3_dw1 = EXCLUDED.water_m3_dw1,
        water_m3_dw2 = EXCLUDED.water_m3_dw2,
        water_m3_dw3 = EXCLUDED.water_m3_dw3,
        water_m3_dw4 = EXCLUDED.water_m3_dw4,
        water_total_m3 = EXCLUDED.water_total_m3,
        pln_cost_idr = EXCLUDED.pln_cost_idr,
        pv_cost_idr = EXCLUDED.pv_cost_idr,
        gas_cost_idr = EXCLUDED.gas_cost_idr,
        water_cost_idr = EXCLUDED.water_cost_idr,
        total_cost_idr = EXCLUDED.total_cost_idr,
        cost_per_bottle = EXCLUDED.cost_per_bottle,
        cost_per_kwh_pln = EXCLUDED.cost_per_kwh_pln,
        cost_per_kwh_pv = EXCLUDED.cost_per_kwh_pv,
        cost_per_m3 = EXCLUDED.cost_per_m3,
        cost_per_mmbtu = EXCLUDED.cost_per_mmbtu,
        estimated_saving_cost_idr = EXCLUDED.estimated_saving_cost_idr,
        ton_co2 = EXCLUDED.ton_co2,
        extra_fields = COALESCE(big_data_utility_monthly.extra_fields, '{}'::jsonb) || EXCLUDED.extra_fields,
        notes = EXCLUDED.notes,
        source = 'manual_input',
        updated_by = EXCLUDED.updated_by,
        updated_at = NOW()
      `,
      [
        year,
        month,
        bottle,
        plnKwh,
        pvKwh,
        gasPgn ?? totalGas,
        gasCng ?? 0,
        dw1,
        dw2,
        dw3,
        dw4,
        waterTotal,
        plnCost,
        pvCost,
        gasCost,
        waterCost,
        totalCost,
        toNum(input.costPerBottle) ??
          (totalCost !== null && bottle && bottle > 0 ? +(totalCost / bottle).toFixed(2) : null),
        toNum(input.costPerKwhPln) ??
          (plnCost !== null && plnKwh && plnKwh > 0 ? +(plnCost / plnKwh).toFixed(2) : null),
        toNum(input.costPerKwhPv) ??
          (pvCost !== null && pvKwh && pvKwh > 0 ? +(pvCost / pvKwh).toFixed(2) : null),
        toNum(input.costPerM3) ??
          (waterCost !== null && waterTotal && waterTotal > 0 ? +(waterCost / waterTotal).toFixed(2) : null),
        toNum(input.costPerMmbtu) ??
          (gasCost !== null && totalGas && totalGas > 0 ? +(gasCost / totalGas).toFixed(2) : null),
        toNum(input.estimatedSavingCostIdr),
        toNum(input.tonCo2),
        JSON.stringify(input.extraFields && typeof input.extraFields === "object" ? input.extraFields : {}),
        typeof input.notes === "string" ? input.notes.slice(0, 500) : null,
        performedBy
      ]
    );

    if (input.recalculateYear !== false) {
      await recalculateYearlyFromMonthly(client, year, performedBy, "manual_input");
    }

    await client.query(
      `
      INSERT INTO big_data_import_logs (action, filename, sheet_name, yearly_count, monthly_count, backup_file, performed_by)
      VALUES ('manual_upsert', $1, NULL, 1, 1, $2, $3)
      `,
      [`${year}-${String(month).padStart(2, "0")}`, backup.filename, performedBy]
    );

    await client.query("COMMIT");
    return { backupFile: backup.filename, dashboard: await getBigDataDashboardPayload() };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function importBigDataBulk(
  payload: {
    filename?: string;
    sheetName?: string;
    replaceAll?: boolean;
    yearly?: any[];
    monthly?: any[];
    cepItems?: any[];
  },
  performedBy: string
) {
  await ensureBigDataTables();
  const yearlyRows = Array.isArray(payload.yearly) ? payload.yearly : [];
  const monthlyRows = Array.isArray(payload.monthly) ? payload.monthly : [];
  const cepRows = Array.isArray(payload.cepItems) ? payload.cepItems : [];

  if (yearlyRows.length === 0 && monthlyRows.length === 0 && cepRows.length === 0) {
    throw new Error("Tidak ada baris tahunan, bulanan, maupun Program CEP yang dikirim untuk di-import.");
  }

  const filename = (payload.filename || "excel_import.xlsx").slice(0, 250);
  const sheetName = (payload.sheetName || "INPUT DATA").slice(0, 120);
  const backup = await createServerBackupSnapshot("pre_excel_import", performedBy);

  const pool = getPostgresPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    if (payload.replaceAll) {
      await client.query("DELETE FROM big_data_utility_monthly");
      await client.query("DELETE FROM big_data_utility_yearly");
    }

    const touchedYearsFromMonthly = new Set<number>();

    for (const r of yearlyRows) {
      const year = Math.round(Number(r.year));
      if (!Number.isFinite(year) || year < 2000 || year > 2100) continue;

      const plnCost = toNum(r.plnCostIdr) ?? 0;
      const pvCost = toNum(r.pvCostIdr) ?? 0;
      const gasCost = toNum(r.gasCostIdr) ?? 0;
      const waterCost = toNum(r.waterCostIdr) ?? 0;
      const totalCost = toNum(r.totalCostIdr) ?? plnCost + pvCost + gasCost + waterCost;

      await client.query(
        `
        INSERT INTO big_data_utility_yearly (
          year, production_bottle, pln_kwh, pv_kwh, gas_mmbtu_pgn, gas_mmbtu_cng,
          water_total_m3, pln_cost_idr, pv_cost_idr, gas_cost_idr, water_cost_idr,
          total_cost_idr, estimated_saving_cost_idr, ton_co2, co2_pct, target_co2_pct,
          gj_electricity_per_bottle, gj_gas_per_bottle, total_gj_per_bottle, source, updated_by, updated_at
        ) VALUES (
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,NOW()
        )
        ON CONFLICT (year) DO UPDATE SET
          production_bottle = EXCLUDED.production_bottle,
          pln_kwh = COALESCE(EXCLUDED.pln_kwh, big_data_utility_yearly.pln_kwh),
          pv_kwh = COALESCE(EXCLUDED.pv_kwh, big_data_utility_yearly.pv_kwh),
          gas_mmbtu_pgn = COALESCE(EXCLUDED.gas_mmbtu_pgn, big_data_utility_yearly.gas_mmbtu_pgn),
          gas_mmbtu_cng = COALESCE(EXCLUDED.gas_mmbtu_cng, big_data_utility_yearly.gas_mmbtu_cng),
          water_total_m3 = COALESCE(EXCLUDED.water_total_m3, big_data_utility_yearly.water_total_m3),
          pln_cost_idr = EXCLUDED.pln_cost_idr,
          pv_cost_idr = EXCLUDED.pv_cost_idr,
          gas_cost_idr = EXCLUDED.gas_cost_idr,
          water_cost_idr = EXCLUDED.water_cost_idr,
          total_cost_idr = EXCLUDED.total_cost_idr,
          estimated_saving_cost_idr = COALESCE(EXCLUDED.estimated_saving_cost_idr, big_data_utility_yearly.estimated_saving_cost_idr),
          ton_co2 = COALESCE(EXCLUDED.ton_co2, big_data_utility_yearly.ton_co2),
          co2_pct = COALESCE(EXCLUDED.co2_pct, big_data_utility_yearly.co2_pct),
          target_co2_pct = EXCLUDED.target_co2_pct,
          gj_electricity_per_bottle = COALESCE(EXCLUDED.gj_electricity_per_bottle, big_data_utility_yearly.gj_electricity_per_bottle),
          gj_gas_per_bottle = COALESCE(EXCLUDED.gj_gas_per_bottle, big_data_utility_yearly.gj_gas_per_bottle),
          total_gj_per_bottle = COALESCE(EXCLUDED.total_gj_per_bottle, big_data_utility_yearly.total_gj_per_bottle),
          source = EXCLUDED.source,
          updated_by = EXCLUDED.updated_by,
          updated_at = NOW()
        `,
        [
          year,
          toNum(r.productionBottle) ?? 0,
          toNum(r.plnKwh),
          toNum(r.pvKwh),
          toNum(r.gasMmbtuPgn ?? r.gasMmbtu),
          toNum(r.gasMmbtuCng) ?? 0,
          toNum(r.waterM3),
          plnCost,
          pvCost,
          gasCost,
          waterCost,
          totalCost,
          toNum(r.estimatedSavingCostIdr),
          toNum(r.tonCo2),
          toNum(r.co2Pct),
          toNum(r.targetCo2Pct) ?? 50,
          toNum(r.gjElectricityPerBottle),
          toNum(r.gjGasPerBottle),
          toNum(r.totalGjPerBottle),
          filename,
          performedBy
        ]
      );
    }

    let monthlyUpserted = 0;
    for (const m of monthlyRows) {
      const year = Math.round(Number(m.year));
      const month = Math.round(Number(m.monthIndex ?? m.month));
      if (!Number.isFinite(year) || year < 2000 || year > 2100) continue;
      if (!Number.isFinite(month) || month < 1 || month > 12) continue;

      touchedYearsFromMonthly.add(year);
      monthlyUpserted++;

      await client.query(
        `
        INSERT INTO big_data_utility_monthly (
          year, month, production_bottle, pln_kwh, pv_kwh, gas_mmbtu_pgn, gas_mmbtu_cng,
          water_m3_dw1, water_m3_dw2, water_m3_dw3, water_m3_dw4, water_total_m3,
          pln_cost_idr, pv_cost_idr, gas_cost_idr, water_cost_idr, total_cost_idr,
          cost_per_bottle, cost_per_kwh_pln, cost_per_kwh_pv, cost_per_m3, cost_per_mmbtu,
          estimated_saving_cost_idr, ton_co2, extra_fields, notes, source, updated_by, updated_at
        ) VALUES (
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25::jsonb,$26,$27,$28,NOW()
        )
        ON CONFLICT (year, month) DO UPDATE SET
          production_bottle = COALESCE(EXCLUDED.production_bottle, big_data_utility_monthly.production_bottle),
          pln_kwh = COALESCE(EXCLUDED.pln_kwh, big_data_utility_monthly.pln_kwh),
          pv_kwh = COALESCE(EXCLUDED.pv_kwh, big_data_utility_monthly.pv_kwh),
          gas_mmbtu_pgn = COALESCE(EXCLUDED.gas_mmbtu_pgn, big_data_utility_monthly.gas_mmbtu_pgn),
          gas_mmbtu_cng = COALESCE(EXCLUDED.gas_mmbtu_cng, big_data_utility_monthly.gas_mmbtu_cng),
          water_m3_dw1 = COALESCE(EXCLUDED.water_m3_dw1, big_data_utility_monthly.water_m3_dw1),
          water_m3_dw2 = COALESCE(EXCLUDED.water_m3_dw2, big_data_utility_monthly.water_m3_dw2),
          water_m3_dw3 = COALESCE(EXCLUDED.water_m3_dw3, big_data_utility_monthly.water_m3_dw3),
          water_m3_dw4 = COALESCE(EXCLUDED.water_m3_dw4, big_data_utility_monthly.water_m3_dw4),
          water_total_m3 = COALESCE(EXCLUDED.water_total_m3, big_data_utility_monthly.water_total_m3),
          pln_cost_idr = COALESCE(EXCLUDED.pln_cost_idr, big_data_utility_monthly.pln_cost_idr),
          pv_cost_idr = COALESCE(EXCLUDED.pv_cost_idr, big_data_utility_monthly.pv_cost_idr),
          gas_cost_idr = COALESCE(EXCLUDED.gas_cost_idr, big_data_utility_monthly.gas_cost_idr),
          water_cost_idr = COALESCE(EXCLUDED.water_cost_idr, big_data_utility_monthly.water_cost_idr),
          total_cost_idr = COALESCE(EXCLUDED.total_cost_idr, big_data_utility_monthly.total_cost_idr),
          cost_per_bottle = COALESCE(EXCLUDED.cost_per_bottle, big_data_utility_monthly.cost_per_bottle),
          cost_per_kwh_pln = COALESCE(EXCLUDED.cost_per_kwh_pln, big_data_utility_monthly.cost_per_kwh_pln),
          cost_per_kwh_pv = COALESCE(EXCLUDED.cost_per_kwh_pv, big_data_utility_monthly.cost_per_kwh_pv),
          cost_per_m3 = COALESCE(EXCLUDED.cost_per_m3, big_data_utility_monthly.cost_per_m3),
          cost_per_mmbtu = COALESCE(EXCLUDED.cost_per_mmbtu, big_data_utility_monthly.cost_per_mmbtu),
          estimated_saving_cost_idr = COALESCE(EXCLUDED.estimated_saving_cost_idr, big_data_utility_monthly.estimated_saving_cost_idr),
          ton_co2 = COALESCE(EXCLUDED.ton_co2, big_data_utility_monthly.ton_co2),
          extra_fields = COALESCE(big_data_utility_monthly.extra_fields, '{}'::jsonb) || EXCLUDED.extra_fields,
          notes = COALESCE(EXCLUDED.notes, big_data_utility_monthly.notes),
          source = EXCLUDED.source,
          updated_by = EXCLUDED.updated_by,
          updated_at = NOW()
        `,
        [
          year,
          month,
          toNum(m.productionBottle),
          toNum(m.plnKwh),
          toNum(m.pvKwh),
          toNum(m.gasMmbtuPgn ?? m.gasMmbtu),
          toNum(m.gasMmbtuCng),
          toNum(m.waterM3Dw1),
          toNum(m.waterM3Dw2),
          toNum(m.waterM3Dw3),
          toNum(m.waterM3Dw4),
          toNum(m.waterM3),
          toNum(m.plnCostIdr),
          toNum(m.pvCostIdr),
          toNum(m.gasCostIdr),
          toNum(m.waterCostIdr),
          toNum(m.totalCostIdr),
          toNum(m.costPerBottle),
          toNum(m.costPerKwhPln),
          toNum(m.costPerKwhPv),
          toNum(m.costPerM3),
          toNum(m.costPerMmbtu),
          toNum(m.estimatedSavingCostIdr),
          toNum(m.tonCo2),
          JSON.stringify(m.extraFields && typeof m.extraFields === "object" ? m.extraFields : {}),
          typeof m.notes === "string" ? m.notes.slice(0, 500) : null,
          filename,
          performedBy
        ]
      );
    }

    // Automatically re-aggregate yearly summaries for every year updated from monthly rows
    for (const yr of touchedYearsFromMonthly) {
      await recalculateYearlyFromMonthly(client, yr, performedBy, filename);
    }

    // If the uploaded Excel workbook also included a "PROGRAM CEP" sheet, import those rows too
    let cepInserted = 0;
    if (cepRows.length > 0) {
      if (payload.replaceAll) {
        await client.query("DELETE FROM big_data_program_cep");
      }
      for (let i = 0; i < cepRows.length; i++) {
        const c = cepRows[i];
        const machine = String(c.machine ?? "").trim().slice(0, 255);
        const beforeText = String(c.beforeText ?? c.before_text ?? "").trim();
        const afterText = String(c.afterText ?? c.after_text ?? "").trim();
        const resultText = String(c.resultText ?? c.result_text ?? "").trim();
        const cleanStyles = sanitizeCellStyles(c.cellStyles ?? c.cell_styles);
        if (!machine && !beforeText && !afterText && !resultText && Object.keys(cleanStyles).length === 0) continue;
        const rawYr = toNum(c.year);
        const yrVal = rawYr !== null && rawYr >= 2000 && rawYr <= 2100 ? Math.round(rawYr) : null;
        await client.query(
          `
          INSERT INTO big_data_program_cep (year, machine, before_text, after_text, result_text, sort_order, cell_styles, source, updated_by, updated_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, NOW())
          `,
          [yrVal, machine, beforeText, afterText, resultText, Number(c.sortOrder ?? i + 1), JSON.stringify(cleanStyles), filename, performedBy]
        );
        cepInserted++;
      }
    }

    await client.query(
      `
      INSERT INTO big_data_import_logs (action, filename, sheet_name, yearly_count, monthly_count, backup_file, performed_by)
      VALUES ('excel_import', $1, $2, $3, $4, $5, $6)
      `,
      [filename, sheetName, yearlyRows.length || touchedYearsFromMonthly.size, monthlyUpserted, backup.filename, performedBy]
    );

    await client.query("COMMIT");
    return {
      backupFile: backup.filename,
      yearlyCount: yearlyRows.length || touchedYearsFromMonthly.size,
      monthlyCount: monthlyUpserted,
      cepCount: cepInserted,
      dashboard: await getBigDataDashboardPayload()
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function restoreFromBackupPayload(
  snapshot: { yearly?: any[]; monthly?: any[]; cepItems?: any[] },
  label: string,
  performedBy: string
) {
  await ensureBigDataTables();
  if (!Array.isArray(snapshot?.yearly)) {
    throw new Error("Format file backup tidak valid (properti yearly tidak ditemukan).");
  }

  const safetyBackup = await createServerBackupSnapshot("pre_restore", performedBy);
  const pool = getPostgresPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM big_data_utility_monthly");
    await client.query("DELETE FROM big_data_utility_yearly");

    for (const r of snapshot.yearly) {
      await client.query(
        `
        INSERT INTO big_data_utility_yearly (
          year, production_bottle, pln_kwh, pv_kwh, gas_mmbtu_pgn, gas_mmbtu_cng,
          water_total_m3, pln_cost_idr, pv_cost_idr, gas_cost_idr, water_cost_idr,
          total_cost_idr, estimated_saving_cost_idr, ton_co2, co2_pct, target_co2_pct,
          gj_electricity_per_bottle, gj_gas_per_bottle, total_gj_per_bottle, source, updated_by, updated_at
        ) VALUES (
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,NOW()
        )
        `,
        [
          Number(r.year), toNum(r.production_bottle) ?? 0, toNum(r.pln_kwh), toNum(r.pv_kwh),
          toNum(r.gas_mmbtu_pgn), toNum(r.gas_mmbtu_cng) ?? 0, toNum(r.water_total_m3),
          toNum(r.pln_cost_idr) ?? 0, toNum(r.pv_cost_idr) ?? 0, toNum(r.gas_cost_idr) ?? 0,
          toNum(r.water_cost_idr) ?? 0, toNum(r.total_cost_idr) ?? 0,
          toNum(r.estimated_saving_cost_idr), toNum(r.ton_co2), toNum(r.co2_pct),
          toNum(r.target_co2_pct) ?? 50, toNum(r.gj_electricity_per_bottle),
          toNum(r.gj_gas_per_bottle), toNum(r.total_gj_per_bottle),
          r.source ?? label, performedBy
        ]
      );
    }

    const monthlyArr = Array.isArray(snapshot.monthly) ? snapshot.monthly : [];
    for (const m of monthlyArr) {
      await client.query(
        `
        INSERT INTO big_data_utility_monthly (
          year, month, production_bottle, pln_kwh, pv_kwh, gas_mmbtu_pgn, gas_mmbtu_cng,
          water_m3_dw1, water_m3_dw2, water_m3_dw3, water_m3_dw4, water_total_m3,
          pln_cost_idr, pv_cost_idr, gas_cost_idr, water_cost_idr, total_cost_idr,
          cost_per_bottle, cost_per_kwh_pln, cost_per_kwh_pv, cost_per_m3, cost_per_mmbtu,
          estimated_saving_cost_idr, ton_co2, extra_fields, cell_styles, notes, source, updated_by, updated_at
        ) VALUES (
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25::jsonb,$26::jsonb,$27,$28,$29,NOW()
        )
        `,
        [
          Number(m.year), Number(m.month), toNum(m.production_bottle), toNum(m.pln_kwh),
          toNum(m.pv_kwh), toNum(m.gas_mmbtu_pgn), toNum(m.gas_mmbtu_cng),
          toNum(m.water_m3_dw1), toNum(m.water_m3_dw2), toNum(m.water_m3_dw3),
          toNum(m.water_m3_dw4), toNum(m.water_total_m3), toNum(m.pln_cost_idr),
          toNum(m.pv_cost_idr), toNum(m.gas_cost_idr), toNum(m.water_cost_idr),
          toNum(m.total_cost_idr), toNum(m.cost_per_bottle), toNum(m.cost_per_kwh_pln),
          toNum(m.cost_per_kwh_pv), toNum(m.cost_per_m3), toNum(m.cost_per_mmbtu),
          toNum(m.estimated_saving_cost_idr), toNum(m.ton_co2),
          JSON.stringify(m.extra_fields && typeof m.extra_fields === "object" ? m.extra_fields : {}),
          JSON.stringify(sanitizeCellStyles(m.cell_styles ?? m.cellStyles)),
          m.notes ?? null,
          m.source ?? label, performedBy
        ]
      );
    }

    if (Array.isArray(snapshot.cepItems)) {
      await client.query("DELETE FROM big_data_program_cep");
      for (let i = 0; i < snapshot.cepItems.length; i++) {
        const c = snapshot.cepItems[i];
        await client.query(
          `
          INSERT INTO big_data_program_cep (year, machine, before_text, after_text, result_text, sort_order, cell_styles, source, updated_by, updated_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, NOW())
          `,
          [
            toNum(c.year),
            String(c.machine ?? "-").slice(0, 255),
            String(c.before_text ?? c.beforeText ?? ""),
            String(c.after_text ?? c.afterText ?? ""),
            String(c.result_text ?? c.resultText ?? ""),
            Number(c.sort_order ?? c.sortOrder ?? i + 1),
            JSON.stringify(sanitizeCellStyles(c.cell_styles ?? c.cellStyles)),
            c.source ?? label,
            performedBy
          ]
        );
      }
    }

    await client.query(
      `
      INSERT INTO big_data_import_logs (action, filename, sheet_name, yearly_count, monthly_count, backup_file, performed_by)
      VALUES ('restore', $1, NULL, $2, $3, $4, $5)
      `,
      [label.slice(0, 250), snapshot.yearly.length, monthlyArr.length, safetyBackup.filename, performedBy]
    );

    await client.query("COMMIT");
    return { safetyBackup: safetyBackup.filename, dashboard: await getBigDataDashboardPayload() };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function deleteBigDataMonthlyRow(year: number, month: number, performedBy: string) {
  await ensureBigDataTables();
  if (!Number.isFinite(year) || year < 2000 || year > 2100 || !Number.isFinite(month) || month < 1 || month > 12) {
    throw new Error("Tahun atau bulan tidak valid.");
  }
  const backup = await createServerBackupSnapshot("pre_delete_row", performedBy);
  const pool = getPostgresPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM big_data_utility_monthly WHERE year = $1 AND month = $2", [year, month]);
    await recalculateYearlyFromMonthly(client, year, performedBy, "manual_delete");
    await client.query(
      `
      INSERT INTO big_data_import_logs (action, filename, sheet_name, yearly_count, monthly_count, backup_file, performed_by)
      VALUES ('delete_row', $1, NULL, 1, 1, $2, $3)
      `,
      [`${year}-${String(month).padStart(2, "0")}`, backup.filename, performedBy]
    );
    await client.query("COMMIT");
    return { backupFile: backup.filename, dashboard: await getBigDataDashboardPayload() };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// ── PROGRAM CEP CRUD (Cost Efficiency Program) ──

export async function listProgramCepItems() {
  await ensureBigDataTables();
  const pool = getPostgresPool();
  const res = await pool.query(
    "SELECT * FROM big_data_program_cep ORDER BY sort_order ASC, id ASC"
  );
  return res.rows.map((c: any) => ({
    id: Number(c.id),
    year: c.year !== null && c.year !== undefined ? Number(c.year) : null,
    machine: String(c.machine ?? ""),
    beforeText: String(c.before_text ?? ""),
    afterText: String(c.after_text ?? ""),
    resultText: String(c.result_text ?? ""),
    sortOrder: Number(c.sort_order ?? 0),
    cellStyles: sanitizeCellStyles(c.cell_styles),
    source: c.source ?? null,
    updatedBy: c.updated_by ?? null,
    updatedAt: c.updated_at ? new Date(c.updated_at).toISOString() : null
  }));
}

export async function createProgramCepItem(input: any, performedBy: string) {
  await ensureBigDataTables();
  const machine = String(input.machine ?? "").trim().slice(0, 255);
  if (!machine) {
    throw new Error("Nama mesin tidak valid (wajib diisi).");
  }
  const rawYr = toNum(input.year);
  if (rawYr !== null && (rawYr < 2000 || rawYr > 2100)) {
    throw new Error("Tahun tidak valid (harus 2000–2100).");
  }
  const year = rawYr !== null ? Math.round(rawYr) : null;
  const beforeText = String(input.beforeText ?? "").trim();
  const afterText = String(input.afterText ?? "").trim();
  const resultText = String(input.resultText ?? "").trim();

  await createServerBackupSnapshot("pre_cep_create", performedBy);
  const pool = getPostgresPool();
  const sortRes = await pool.query<{ next_sort: number }>(
    "SELECT COALESCE(MAX(sort_order), 0)::int + 1 AS next_sort FROM big_data_program_cep"
  );
  const sortOrder = toNum(input.sortOrder) ?? sortRes.rows[0]?.next_sort ?? 1;

  await pool.query(
    `
    INSERT INTO big_data_program_cep (year, machine, before_text, after_text, result_text, sort_order, source, updated_by, updated_at)
    VALUES ($1, $2, $3, $4, $5, $6, 'manual_input', $7, NOW())
    `,
    [year, machine, beforeText, afterText, resultText, Math.round(sortOrder), performedBy]
  );

  return { items: await listProgramCepItems() };
}

export async function updateProgramCepItem(id: number, input: any, performedBy: string) {
  await ensureBigDataTables();
  if (!Number.isFinite(id) || id <= 0) {
    throw new Error("ID Program CEP tidak valid.");
  }
  const machine = String(input.machine ?? "").trim().slice(0, 255);
  if (!machine) {
    throw new Error("Nama mesin tidak valid (wajib diisi).");
  }
  const rawYr = toNum(input.year);
  if (rawYr !== null && (rawYr < 2000 || rawYr > 2100)) {
    throw new Error("Tahun tidak valid (harus 2000–2100).");
  }
  const year = rawYr !== null ? Math.round(rawYr) : null;
  const beforeText = String(input.beforeText ?? "").trim();
  const afterText = String(input.afterText ?? "").trim();
  const resultText = String(input.resultText ?? "").trim();

  await createServerBackupSnapshot("pre_cep_update", performedBy);
  const pool = getPostgresPool();
  const res = await pool.query(
    `
    UPDATE big_data_program_cep
    SET year = $1,
        machine = $2,
        before_text = $3,
        after_text = $4,
        result_text = $5,
        source = 'manual_input',
        updated_by = $6,
        updated_at = NOW()
    WHERE id = $7
    RETURNING id
    `,
    [year, machine, beforeText, afterText, resultText, performedBy, id]
  );
  if (res.rowCount === 0) {
    throw new Error("Data Program CEP tidak ditemukan.");
  }
  return { items: await listProgramCepItems() };
}

export async function deleteProgramCepItem(id: number, performedBy: string) {
  await ensureBigDataTables();
  if (!Number.isFinite(id) || id <= 0) {
    throw new Error("ID Program CEP tidak valid.");
  }
  await createServerBackupSnapshot("pre_cep_delete", performedBy);
  const pool = getPostgresPool();
  await pool.query("DELETE FROM big_data_program_cep WHERE id = $1", [id]);
  return { items: await listProgramCepItems() };
}

export async function importProgramCepBulk(
  payload: { filename?: string; replaceAll?: boolean; items?: any[] },
  performedBy: string
) {
  await ensureBigDataTables();
  const rows = Array.isArray(payload.items) ? payload.items : [];
  if (rows.length === 0) {
    throw new Error("Tidak ada baris Program CEP yang ditemukan untuk di-import.");
  }
  const filename = (payload.filename || "program_cep_import.xlsx").slice(0, 250);
  await createServerBackupSnapshot("pre_cep_import", performedBy);

  const pool = getPostgresPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (payload.replaceAll) {
      await client.query("DELETE FROM big_data_program_cep");
    }
    const baseSortRes = await client.query<{ max_sort: number }>(
      "SELECT COALESCE(MAX(sort_order), 0)::int AS max_sort FROM big_data_program_cep"
    );
    let cursor = baseSortRes.rows[0]?.max_sort ?? 0;
    let count = 0;

    for (const r of rows) {
      const machine = String(r.machine ?? "").trim().slice(0, 255);
      const beforeText = String(r.beforeText ?? r.before_text ?? "").trim();
      const afterText = String(r.afterText ?? r.after_text ?? "").trim();
      const resultText = String(r.resultText ?? r.result_text ?? "").trim();
      const cleanStyles = sanitizeCellStyles(r.cellStyles ?? r.cell_styles);
      if (!machine && !beforeText && !afterText && !resultText && Object.keys(cleanStyles).length === 0) continue;
      const rawYr = toNum(r.year);
      const yr = rawYr !== null && rawYr >= 2000 && rawYr <= 2100 ? Math.round(rawYr) : null;
      cursor++;
      await client.query(
        `
        INSERT INTO big_data_program_cep (year, machine, before_text, after_text, result_text, sort_order, cell_styles, source, updated_by, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, NOW())
        `,
        [yr, machine, beforeText, afterText, resultText, cursor, JSON.stringify(cleanStyles), filename, performedBy]
      );
      count++;
    }

    await client.query("COMMIT");
    return { importedCount: count, items: await listProgramCepItems() };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Batch saves inline Excel-like spreadsheet changes in a single transaction + single permanent backup snapshot.
 * Explicitly overwrites edited columns (including null when user clears a cell) and deletes removed rows.
 */
export async function saveBigDataMonthlyBatch(
  payload: {
    rows?: any[];
    deletedKeys?: Array<{ year: number; month: number }>;
    isAutoSave?: boolean;
  },
  performedBy: string
) {
  await ensureBigDataTables();
  const rows = Array.isArray(payload.rows) ? payload.rows : [];
  const deletedKeys = Array.isArray(payload.deletedKeys) ? payload.deletedKeys : [];
  const isAutoSave = Boolean(payload.isAutoSave);

  if (rows.length === 0 && deletedKeys.length === 0) {
    return { savedCount: 0, deletedCount: 0, dashboard: await getBigDataDashboardPayload() };
  }

  // Always snapshot on explicit saves or any deletion; throttle rapid autosave snapshots (10 min cooldown)
  const backupFile = isAutoSave
    ? await ensureAutoSaveSnapshot("pre_autosave", performedBy, deletedKeys.length > 0)
    : (await createServerBackupSnapshot("pre_inline_save", performedBy)).filename;
  const pool = getPostgresPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const touchedYears = new Set<number>();
    let deletedCount = 0;

    for (const dk of deletedKeys) {
      const year = Math.round(Number(dk?.year));
      const month = Math.round(Number(dk?.month));
      if (!Number.isFinite(year) || year < 2000 || year > 2100) continue;
      if (!Number.isFinite(month) || month < 1 || month > 12) continue;
      const res = await client.query(
        "DELETE FROM big_data_utility_monthly WHERE year = $1 AND month = $2",
        [year, month]
      );
      if ((res.rowCount ?? 0) > 0) deletedCount++;
      touchedYears.add(year);
    }

    let savedCount = 0;
    for (const input of rows) {
      const year = Math.round(Number(input?.year));
      const month = Math.round(Number(input?.month ?? input?.monthIndex));
      if (!Number.isFinite(year) || year < 2000 || year > 2100) {
        throw new Error(`Tahun tidak valid (${input?.year}). Harus antara 2000–2100.`);
      }
      if (!Number.isFinite(month) || month < 1 || month > 12) {
        throw new Error(`Bulan tidak valid (${input?.month ?? input?.monthIndex}). Harus antara 1–12.`);
      }

      const dw1 = toNum(input.waterM3Dw1);
      const dw2 = toNum(input.waterM3Dw2);
      const dw3 = toNum(input.waterM3Dw3);
      const dw4 = toNum(input.waterM3Dw4);
      const dwSum =
        dw1 !== null || dw2 !== null || dw3 !== null || dw4 !== null
          ? (dw1 ?? 0) + (dw2 ?? 0) + (dw3 ?? 0) + (dw4 ?? 0)
          : null;
      const waterTotal = toNum(input.waterM3 ?? input.waterTotalM3) ?? dwSum;

      const plnCost = toNum(input.plnCostIdr);
      const pvCost = toNum(input.pvCostIdr);
      const gasCost = toNum(input.gasCostIdr);
      const waterCost = toNum(input.waterCostIdr);
      const totalCost =
        toNum(input.totalCostIdr) ??
        (plnCost !== null || pvCost !== null || gasCost !== null || waterCost !== null
          ? (plnCost ?? 0) + (pvCost ?? 0) + (gasCost ?? 0) + (waterCost ?? 0)
          : null);

      const bottle = toNum(input.productionBottle);
      const plnKwh = toNum(input.plnKwh);
      const pvKwh = toNum(input.pvKwh);
      const gasPgn = toNum(input.gasMmbtuPgn);
      const gasCng = toNum(input.gasMmbtuCng);
      const totalGas =
        gasPgn !== null || gasCng !== null ? (gasPgn ?? 0) + (gasCng ?? 0) : toNum(input.gasMmbtu);

      const cleanExtra: Record<string, number | null> = {};
      if (input.extraFields && typeof input.extraFields === "object") {
        for (const [k, v] of Object.entries(input.extraFields)) {
          const parsed = toNum(v);
          if (parsed !== null) cleanExtra[k] = parsed;
        }
      }
      const cleanStyles = sanitizeCellStyles(input.cellStyles);

      await client.query(
        `
        INSERT INTO big_data_utility_monthly (
          year, month, production_bottle, pln_kwh, pv_kwh, gas_mmbtu_pgn, gas_mmbtu_cng,
          water_m3_dw1, water_m3_dw2, water_m3_dw3, water_m3_dw4, water_total_m3,
          pln_cost_idr, pv_cost_idr, gas_cost_idr, water_cost_idr, total_cost_idr,
          cost_per_bottle, cost_per_kwh_pln, cost_per_kwh_pv, cost_per_m3, cost_per_mmbtu,
          estimated_saving_cost_idr, ton_co2, extra_fields, cell_styles, notes, source, updated_by, updated_at
        ) VALUES (
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25::jsonb,$26::jsonb,$27,'manual_input',$28,NOW()
        )
        ON CONFLICT (year, month) DO UPDATE SET
          production_bottle = EXCLUDED.production_bottle,
          pln_kwh = EXCLUDED.pln_kwh,
          pv_kwh = EXCLUDED.pv_kwh,
          gas_mmbtu_pgn = EXCLUDED.gas_mmbtu_pgn,
          gas_mmbtu_cng = EXCLUDED.gas_mmbtu_cng,
          water_m3_dw1 = EXCLUDED.water_m3_dw1,
          water_m3_dw2 = EXCLUDED.water_m3_dw2,
          water_m3_dw3 = EXCLUDED.water_m3_dw3,
          water_m3_dw4 = EXCLUDED.water_m3_dw4,
          water_total_m3 = EXCLUDED.water_total_m3,
          pln_cost_idr = EXCLUDED.pln_cost_idr,
          pv_cost_idr = EXCLUDED.pv_cost_idr,
          gas_cost_idr = EXCLUDED.gas_cost_idr,
          water_cost_idr = EXCLUDED.water_cost_idr,
          total_cost_idr = EXCLUDED.total_cost_idr,
          cost_per_bottle = EXCLUDED.cost_per_bottle,
          cost_per_kwh_pln = EXCLUDED.cost_per_kwh_pln,
          cost_per_kwh_pv = EXCLUDED.cost_per_kwh_pv,
          cost_per_m3 = EXCLUDED.cost_per_m3,
          cost_per_mmbtu = EXCLUDED.cost_per_mmbtu,
          estimated_saving_cost_idr = EXCLUDED.estimated_saving_cost_idr,
          ton_co2 = EXCLUDED.ton_co2,
          extra_fields = EXCLUDED.extra_fields,
          cell_styles = EXCLUDED.cell_styles,
          notes = EXCLUDED.notes,
          source = 'manual_input',
          updated_by = EXCLUDED.updated_by,
          updated_at = NOW()
        `,
        [
          year,
          month,
          bottle,
          plnKwh,
          pvKwh,
          gasPgn,
          gasCng,
          dw1,
          dw2,
          dw3,
          dw4,
          waterTotal,
          plnCost,
          pvCost,
          gasCost,
          waterCost,
          totalCost,
          toNum(input.costPerBottle) ??
            (totalCost !== null && bottle && bottle > 0 ? +(totalCost / bottle).toFixed(2) : null),
          toNum(input.costPerKwhPln) ??
            (plnCost !== null && plnKwh && plnKwh > 0 ? +(plnCost / plnKwh).toFixed(2) : null),
          toNum(input.costPerKwhPv) ??
            (pvCost !== null && pvKwh && pvKwh > 0 ? +(pvCost / pvKwh).toFixed(2) : null),
          toNum(input.costPerM3) ??
            (waterCost !== null && waterTotal && waterTotal > 0 ? +(waterCost / waterTotal).toFixed(2) : null),
          toNum(input.costPerMmbtu) ??
            (gasCost !== null && totalGas && totalGas > 0 ? +(gasCost / totalGas).toFixed(2) : null),
          toNum(input.estimatedSavingCostIdr),
          toNum(input.tonCo2),
          JSON.stringify(cleanExtra),
          JSON.stringify(cleanStyles),
          typeof input.notes === "string" ? input.notes.slice(0, 500) : null,
          performedBy
        ]
      );
      touchedYears.add(year);
      savedCount++;
    }

    for (const yr of touchedYears) {
      await recalculateYearlyFromMonthly(client, yr, performedBy, "manual_input");
    }

    const yearsSummary = Array.from(touchedYears).sort((a, b) => a - b).join(", ");
    if (!isAutoSave || backupFile !== null) {
      await client.query(
        `
        INSERT INTO big_data_import_logs (action, filename, sheet_name, yearly_count, monthly_count, backup_file, performed_by)
        VALUES ($1, $2, 'INPUT DATA', $3, $4, $5, $6)
        `,
        [
          isAutoSave ? "auto_save" : "inline_edit",
          `${isAutoSave ? "Auto-Save" : "Grid Edit"} (${yearsSummary || "-"})`,
          touchedYears.size,
          savedCount + deletedCount,
          backupFile,
          performedBy
        ]
      );
    } else {
      // Coalesce rapid autosave count onto the latest recent auto_save entry from the same user
      await client.query(
        `
        UPDATE big_data_import_logs
        SET filename = $1,
            yearly_count = GREATEST(yearly_count, $2),
            monthly_count = monthly_count + $3,
            created_at = NOW()
        WHERE id = (
          SELECT id FROM big_data_import_logs
          WHERE action = 'auto_save' AND performed_by = $4 AND created_at > NOW() - INTERVAL '10 minutes'
          ORDER BY id DESC LIMIT 1
        )
        `,
        [`Auto-Save (${yearsSummary || "-"})`, touchedYears.size, savedCount + deletedCount, performedBy]
      );
    }

    await client.query("COMMIT");
    return {
      savedCount,
      deletedCount,
      dashboard: await getBigDataDashboardPayload()
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Batch saves inline spreadsheet edits for Program CEP in a single transaction.
 */
export async function saveProgramCepBatch(
  payload: {
    items?: Array<{
      id?: number | null;
      clientUid?: string;
      year?: number | null;
      machine?: string;
      beforeText?: string;
      afterText?: string;
      resultText?: string;
      sortOrder?: number;
      cellStyles?: Record<string, CellStyleEntry>;
    }>;
    deletedIds?: number[];
    isAutoSave?: boolean;
  },
  performedBy: string
) {
  await ensureBigDataTables();
  const items = Array.isArray(payload.items) ? payload.items : [];
  const deletedIds = Array.isArray(payload.deletedIds) ? payload.deletedIds : [];
  const isAutoSave = Boolean(payload.isAutoSave);

  if (items.length === 0 && deletedIds.length === 0) {
    return { savedCount: 0, deletedCount: 0, assignedIds: {} as Record<string, number>, items: await listProgramCepItems() };
  }

  if (isAutoSave) {
    await ensureAutoSaveSnapshot("pre_cep_auto", performedBy, deletedIds.length > 0);
  } else {
    await createServerBackupSnapshot("pre_cep_batch", performedBy);
  }
  const pool = getPostgresPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    let deletedCount = 0;
    for (const rawId of deletedIds) {
      const id = Math.round(Number(rawId));
      if (!Number.isFinite(id) || id <= 0) continue;
      const res = await client.query("DELETE FROM big_data_program_cep WHERE id = $1", [id]);
      if ((res.rowCount ?? 0) > 0) deletedCount++;
    }

    let savedCount = 0;
    const assignedIds: Record<string, number> = {};
    for (let i = 0; i < items.length; i++) {
      const r = items[i];
      const machine = String(r.machine ?? "").trim().slice(0, 255);
      const beforeText = String(r.beforeText ?? "").trim();
      const afterText = String(r.afterText ?? "").trim();
      const resultText = String(r.resultText ?? "").trim();
      const cleanStyles = sanitizeCellStyles(r.cellStyles);
      if (!machine && !beforeText && !afterText && !resultText && Object.keys(cleanStyles).length === 0) continue;

      const rawYr = toNum(r.year);
      if (rawYr !== null && (rawYr < 2000 || rawYr > 2100)) {
        throw new Error(`Tahun Program CEP tidak valid (${r.year}).`);
      }
      const year = rawYr !== null ? Math.round(rawYr) : null;
      const sortOrder = Math.round(toNum(r.sortOrder) ?? i + 1);
      const id = r.id !== null && r.id !== undefined ? Math.round(Number(r.id)) : null;

      if (id && Number.isFinite(id) && id > 0) {
        await client.query(
          `
          UPDATE big_data_program_cep
          SET year = $1,
              machine = $2,
              before_text = $3,
              after_text = $4,
              result_text = $5,
              sort_order = $6,
              cell_styles = $7::jsonb,
              source = 'manual_input',
              updated_by = $8,
              updated_at = NOW()
          WHERE id = $9
          `,
          [year, machine, beforeText, afterText, resultText, sortOrder, JSON.stringify(cleanStyles), performedBy, id]
        );
      } else {
        const ins = await client.query<{ id: number }>(
          `
          INSERT INTO big_data_program_cep (year, machine, before_text, after_text, result_text, sort_order, cell_styles, source, updated_by, updated_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, 'manual_input', $8, NOW())
          RETURNING id
          `,
          [year, machine, beforeText, afterText, resultText, sortOrder, JSON.stringify(cleanStyles), performedBy]
        );
        const newId = Number(ins.rows[0]?.id);
        if (r.clientUid && typeof r.clientUid === "string" && Number.isFinite(newId) && newId > 0) {
          assignedIds[r.clientUid] = newId;
        }
      }
      savedCount++;
    }

    await client.query("COMMIT");
    return { savedCount, deletedCount, assignedIds, items: await listProgramCepItems() };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
