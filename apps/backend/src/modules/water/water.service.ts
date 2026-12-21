import { getPostgresPool } from "../../database/postgres";

export interface WaterDistLineMeta {
  lineKey: string;
  label: string;
  shortLabel: string;
  group: "factory2" | "factory1";
  sortOrder: number;
}

export const WATER_DIST_LINES: WaterDistLineMeta[] = [
  // Group 1: Factory 2 (Main Manifold — 8 lines, excluding Factory-1 pipeline node)
  { lineKey: "f2_multimedia", label: "Multimedia", shortLabel: "Multimedia", group: "factory2", sortOrder: 1 },
  { lineKey: "f2_hydrant", label: "Hydrant (Fact-2)", shortLabel: "Hydrant", group: "factory2", sortOrder: 2 },
  { lineKey: "f2_sanitari_1", label: "Sanitari-1 (Fact-2)", shortLabel: "Sanitari-1", group: "factory2", sortOrder: 3 },
  { lineKey: "f2_sanitari_2", label: "Sanitari-2 (Fact-2)", shortLabel: "Sanitari-2", group: "factory2", sortOrder: 4 },
  { lineKey: "f2_softener_1", label: "Softener-1", shortLabel: "Softener-1", group: "factory2", sortOrder: 5 },
  { lineKey: "f2_softener_2", label: "Softener-2", shortLabel: "Softener-2", group: "factory2", sortOrder: 6 },
  { lineKey: "f2_csr", label: "CSR", shortLabel: "CSR", group: "factory2", sortOrder: 7 },
  { lineKey: "f2_rw_1_3", label: "RW-1.3", shortLabel: "RW-1.3", group: "factory2", sortOrder: 8 },
  // Group 2: Factory 1 (Sub-Lines after Flowmeter — 7 lines)
  { lineKey: "f1_wfiu1", label: "WFIU1", shortLabel: "WFIU1", group: "factory1", sortOrder: 9 },
  { lineKey: "f1_wfiu2", label: "WFIU2", shortLabel: "WFIU2", group: "factory1", sortOrder: 10 },
  { lineKey: "f1_wfiu3", label: "WFIU3", shortLabel: "WFIU3", group: "factory1", sortOrder: 11 },
  { lineKey: "f1_sanitari_1", label: "Sanitari-1 (Fact-1)", shortLabel: "Sanitari-1", group: "factory1", sortOrder: 12 },
  { lineKey: "f1_sanitari_2", label: "Sanitari-2 (Fact-1)", shortLabel: "Sanitari-2", group: "factory1", sortOrder: 13 },
  { lineKey: "f1_hydrant", label: "Hydrant (Fact-1)", shortLabel: "Hydrant", group: "factory1", sortOrder: 14 },
  { lineKey: "f1_rw_2", label: "RW-2", shortLabel: "RW-2", group: "factory1", sortOrder: 15 }
];

const VALID_LINE_KEYS = new Set(WATER_DIST_LINES.map((l) => l.lineKey));
const LINE_META_MAP = new Map(WATER_DIST_LINES.map((l) => [l.lineKey, l]));

export function getWibTodayIso(): string {
  const now = new Date();
  const wibMs = now.getTime() + 7 * 60 * 60 * 1000;
  return new Date(wibMs).toISOString().slice(0, 10);
}

export function isValidIsoDate(s: unknown): s is string {
  return typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s.trim());
}

export function isValidYearMonth(s: unknown): s is string {
  return typeof s === "string" && /^\d{4}-\d{2}$/.test(s.trim());
}

export function isValidYear(s: unknown): s is string {
  return typeof s === "string" && /^\d{4}$/.test(s.trim());
}

function toNullableNum(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return null;
  return Number(n.toFixed(3));
}

export interface DailyLineEntry {
  lineKey: string;
  label: string;
  shortLabel: string;
  group: "factory2" | "factory1";
  flowLpm: number | null;
  flowM3h: number | null;
  consumptionM3: number | null;
  pctTotal: number | null;
  notes: string | null;
  enteredBy: string | null;
  updatedAt: string | null;
}

export interface DailyReportPayload {
  date: string;
  hasAnyInput: boolean;
  filledCount: number;
  totalConsumptionM3: number | null;
  factory2ConsumptionM3: number | null;
  factory1ConsumptionM3: number | null;
  totalFlowLpm: number | null;
  totalFlowM3h: number | null;
  entries: DailyLineEntry[];
}

export interface DailyEntryInput {
  lineKey: string;
  flowLpm?: number | null;
  flowM3h?: number | null;
  consumptionM3?: number | null;
  notes?: string | null;
}

export async function getWaterDistributionDaily(dateIso: string): Promise<DailyReportPayload> {
  const pool = getPostgresPool();
  const res = await pool.query(
    `SELECT
       line_key,
       flow_lpm,
       flow_m3h,
       consumption_m3,
       notes,
       entered_by,
       updated_at
     FROM water_distribution_daily_logs
     WHERE log_date = $1::date`,
    [dateIso]
  );

  const rowMap = new Map<string, any>();
  for (const row of res.rows) {
    rowMap.set(row.line_key, row);
  }

  let totalConsumption = 0;
  let hasConsumption = false;
  let f2Consumption = 0;
  let hasF2 = false;
  let f1Consumption = 0;
  let hasF1 = false;
  let totalFlowLpm = 0;
  let hasFlowLpm = false;
  let totalFlowM3h = 0;
  let hasFlowM3h = false;
  let filledCount = 0;

  const rawEntries = WATER_DIST_LINES.map((meta) => {
    const r = rowMap.get(meta.lineKey);
    const flowLpm = r && r.flow_lpm !== null ? Number(r.flow_lpm) : null;
    const flowM3h = r && r.flow_m3h !== null ? Number(r.flow_m3h) : null;
    const consumptionM3 = r && r.consumption_m3 !== null ? Number(r.consumption_m3) : null;
    const notes = r?.notes ?? null;
    const enteredBy = r?.entered_by ?? null;
    const updatedAt = r?.updated_at ? new Date(r.updated_at).toISOString() : null;

    if (consumptionM3 !== null) {
      hasConsumption = true;
      totalConsumption += consumptionM3;
      if (meta.group === "factory2") {
        hasF2 = true;
        f2Consumption += consumptionM3;
      } else {
        hasF1 = true;
        f1Consumption += consumptionM3;
      }
    }
    if (flowLpm !== null) {
      hasFlowLpm = true;
      totalFlowLpm += flowLpm;
    }
    if (flowM3h !== null) {
      hasFlowM3h = true;
      totalFlowM3h += flowM3h;
    }
    if (consumptionM3 !== null || flowLpm !== null || flowM3h !== null) {
      filledCount += 1;
    }

    return {
      lineKey: meta.lineKey,
      label: meta.label,
      shortLabel: meta.shortLabel,
      group: meta.group,
      flowLpm,
      flowM3h,
      consumptionM3,
      pctTotal: null as number | null,
      notes,
      enteredBy,
      updatedAt
    };
  });

  const entries: DailyLineEntry[] = rawEntries.map((item) => ({
    ...item,
    pctTotal:
      item.consumptionM3 !== null && totalConsumption > 0
        ? Number(((item.consumptionM3 / totalConsumption) * 100).toFixed(2))
        : null
  }));

  return {
    date: dateIso,
    hasAnyInput: filledCount > 0,
    filledCount,
    totalConsumptionM3: hasConsumption ? Number(totalConsumption.toFixed(3)) : null,
    factory2ConsumptionM3: hasF2 ? Number(f2Consumption.toFixed(3)) : null,
    factory1ConsumptionM3: hasF1 ? Number(f1Consumption.toFixed(3)) : null,
    totalFlowLpm: hasFlowLpm ? Number(totalFlowLpm.toFixed(3)) : null,
    totalFlowM3h: hasFlowM3h ? Number(totalFlowM3h.toFixed(3)) : null,
    entries
  };
}

export async function upsertWaterDistributionDaily(
  dateIso: string,
  entries: DailyEntryInput[],
  enteredBy: string
): Promise<DailyReportPayload> {
  const pool = getPostgresPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    for (const entry of entries) {
      if (!entry || !VALID_LINE_KEYS.has(entry.lineKey)) continue;

      const consumptionM3 = toNullableNum(entry.consumptionM3);
      const flowLpm = toNullableNum(entry.flowLpm);
      const flowM3h = toNullableNum(entry.flowM3h);
      const notes =
        typeof entry.notes === "string" && entry.notes.trim().length > 0
          ? entry.notes.trim().slice(0, 300)
          : null;

      if (consumptionM3 === null && flowLpm === null && flowM3h === null && notes === null) {
        await client.query(
          `DELETE FROM water_distribution_daily_logs
           WHERE log_date = $1::date AND line_key = $2`,
          [dateIso, entry.lineKey]
        );
      } else {
        await client.query(
          `INSERT INTO water_distribution_daily_logs
             (log_date, line_key, flow_lpm, flow_m3h, consumption_m3, notes, entered_by, updated_at)
           VALUES ($1::date, $2, $3, $4, $5, $6, $7, NOW())
           ON CONFLICT (log_date, line_key)
           DO UPDATE SET
             flow_lpm = EXCLUDED.flow_lpm,
             flow_m3h = EXCLUDED.flow_m3h,
             consumption_m3 = EXCLUDED.consumption_m3,
             notes = EXCLUDED.notes,
             entered_by = EXCLUDED.entered_by,
             updated_at = NOW()`,
          [dateIso, entry.lineKey, flowLpm, flowM3h, consumptionM3, notes, enteredBy]
        );
      }
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  return getWaterDistributionDaily(dateIso);
}

export async function deleteWaterDistributionDaily(dateIso: string): Promise<void> {
  const pool = getPostgresPool();
  await pool.query(
    `DELETE FROM water_distribution_daily_logs WHERE log_date = $1::date`,
    [dateIso]
  );
}

export interface MonthlyDailyTrendPoint {
  date: string;
  day: number;
  dayLabel: string;
  totalM3: number | null;
  factory2M3: number | null;
  factory1M3: number | null;
  byLine: Record<string, number | null>;
}

export interface YtdMonthlyBucket {
  month: string; // YYYY-MM
  monthIndex: number; // 1..12
  totalM3: number;
  factory2M3: number;
  factory1M3: number;
  hasData: boolean;
}

export interface YtdLineBreakdown {
  lineKey: string;
  label: string;
  shortLabel: string;
  group: "factory2" | "factory1";
  totalM3: number | null;
  sharePct: number | null;
}

export interface WaterDistributionSummaryPayload {
  date: string;
  month: string;
  year: string;
  today: DailyReportPayload;
  monthlyDailyTrend: {
    month: string;
    daysInMonth: number;
    hasAnyData: boolean;
    totalMonthM3: number | null;
    days: MonthlyDailyTrendPoint[];
    byLine: YtdLineBreakdown[];
  };
  ytd: {
    year: string;
    hasAnyData: boolean;
    totalYtdM3: number | null;
    factory2YtdM3: number | null;
    factory1YtdM3: number | null;
    selectedMonthTotalM3: number | null;
    monthlyTotals: YtdMonthlyBucket[];
    byLine: YtdLineBreakdown[];
  };
}

export async function getWaterDistributionSummary(params: {
  dateIso: string;
  monthIso: string;
  yearStr: string;
}): Promise<WaterDistributionSummaryPayload> {
  const { dateIso, monthIso, yearStr } = params;
  const pool = getPostgresPool();

  const [today, monthRowsRes, ytdMonthRes, ytdLineRes] = await Promise.all([
    getWaterDistributionDaily(dateIso),
    pool.query(
      `SELECT
         TO_CHAR(log_date, 'YYYY-MM-DD') AS log_date_str,
         EXTRACT(DAY FROM log_date)::int AS day_num,
         line_key,
         consumption_m3
       FROM water_distribution_daily_logs
       WHERE TO_CHAR(log_date, 'YYYY-MM') = $1
         AND consumption_m3 IS NOT NULL
       ORDER BY log_date ASC`,
      [monthIso]
    ),
    pool.query(
      `SELECT
         EXTRACT(MONTH FROM log_date)::int AS month_num,
         line_key,
         SUM(consumption_m3)::numeric AS total_m3
       FROM water_distribution_daily_logs
       WHERE EXTRACT(YEAR FROM log_date)::int = $1
         AND consumption_m3 IS NOT NULL
       GROUP BY month_num, line_key
       ORDER BY month_num ASC`,
      [Number(yearStr)]
    ),
    pool.query(
      `SELECT
         line_key,
         SUM(consumption_m3)::numeric AS total_m3
       FROM water_distribution_daily_logs
       WHERE EXTRACT(YEAR FROM log_date)::int = $1
         AND consumption_m3 IS NOT NULL
       GROUP BY line_key`,
      [Number(yearStr)]
    )
  ]);

  // Build daily points for the full calendar month (1..daysInMonth)
  const [mYear, mNum] = monthIso.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(mYear, mNum, 0)).getUTCDate();

  const dayMap = new Map<
    number,
    { total: number; f2: number; f1: number; hasData: boolean; hasF2: boolean; hasF1: boolean; byLine: Record<string, number | null> }
  >();

  let monthTotalSum = 0;
  let monthHasAnyData = false;
  const monthLineMap = new Map<string, number>();

  for (const r of monthRowsRes.rows) {
    const dayNum = Number(r.day_num);
    const lineKey = String(r.line_key);
    const val = Number(r.consumption_m3);
    if (!Number.isFinite(val)) continue;
    const meta = LINE_META_MAP.get(lineKey);
    if (!meta) continue;

    monthHasAnyData = true;
    monthTotalSum += val;
    monthLineMap.set(lineKey, (monthLineMap.get(lineKey) ?? 0) + val);

    let bucket = dayMap.get(dayNum);
    if (!bucket) {
      bucket = { total: 0, f2: 0, f1: 0, hasData: false, hasF2: false, hasF1: false, byLine: {} };
      dayMap.set(dayNum, bucket);
    }
    bucket.hasData = true;
    bucket.total += val;
    bucket.byLine[lineKey] = Number(val.toFixed(3));
    if (meta.group === "factory2") {
      bucket.hasF2 = true;
      bucket.f2 += val;
    } else {
      bucket.hasF1 = true;
      bucket.f1 += val;
    }
  }

  const days: MonthlyDailyTrendPoint[] = [];
  for (let d = 1; d <= daysInMonth; d++) {
    const dd = String(d).padStart(2, "0");
    const bucket = dayMap.get(d);
    const byLine: Record<string, number | null> = {};
    for (const meta of WATER_DIST_LINES) {
      byLine[meta.lineKey] = bucket?.byLine[meta.lineKey] ?? null;
    }
    days.push({
      date: `${monthIso}-${dd}`,
      day: d,
      dayLabel: dd,
      totalM3: bucket?.hasData ? Number(bucket.total.toFixed(3)) : null,
      factory2M3: bucket?.hasF2 ? Number(bucket.f2.toFixed(3)) : null,
      factory1M3: bucket?.hasF1 ? Number(bucket.f1.toFixed(3)) : null,
      byLine
    });
  }

  // Build 12 monthly buckets for YTD
  const monthlyTotals: YtdMonthlyBucket[] = Array.from({ length: 12 }, (_, idx) => {
    const m = idx + 1;
    return {
      month: `${yearStr}-${String(m).padStart(2, "0")}`,
      monthIndex: m,
      totalM3: 0,
      factory2M3: 0,
      factory1M3: 0,
      hasData: false
    };
  });

  let ytdTotal = 0;
  let ytdHasData = false;
  let ytdF2 = 0;
  let ytdHasF2 = false;
  let ytdF1 = 0;
  let ytdHasF1 = false;

  for (const r of ytdMonthRes.rows) {
    const mIdx = Number(r.month_num);
    const lineKey = String(r.line_key);
    const val = Number(r.total_m3);
    if (!Number.isFinite(val) || mIdx < 1 || mIdx > 12) continue;
    const meta = LINE_META_MAP.get(lineKey);
    if (!meta) continue;

    const bucket = monthlyTotals[mIdx - 1];
    bucket.hasData = true;
    bucket.totalM3 = Number((bucket.totalM3 + val).toFixed(3));
    if (meta.group === "factory2") {
      bucket.factory2M3 = Number((bucket.factory2M3 + val).toFixed(3));
      ytdF2 += val;
      ytdHasF2 = true;
    } else {
      bucket.factory1M3 = Number((bucket.factory1M3 + val).toFixed(3));
      ytdF1 += val;
      ytdHasF1 = true;
    }
    ytdTotal += val;
    ytdHasData = true;
  }

  const ytdLineMap = new Map<string, number>();
  for (const r of ytdLineRes.rows) {
    const val = Number(r.total_m3);
    if (Number.isFinite(val)) {
      ytdLineMap.set(String(r.line_key), Number(val.toFixed(3)));
    }
  }

  const byLine: YtdLineBreakdown[] = WATER_DIST_LINES.map((meta) => {
    const val = ytdLineMap.has(meta.lineKey) ? ytdLineMap.get(meta.lineKey)! : null;
    const sharePct =
      val !== null && ytdTotal > 0 ? Number(((val / ytdTotal) * 100).toFixed(2)) : null;
    return {
      lineKey: meta.lineKey,
      label: meta.label,
      shortLabel: meta.shortLabel,
      group: meta.group,
      totalM3: val,
      sharePct
    };
  });

  const monthlyByLine: YtdLineBreakdown[] = WATER_DIST_LINES.map((meta) => {
    const val = monthLineMap.has(meta.lineKey) ? Number(monthLineMap.get(meta.lineKey)!.toFixed(3)) : null;
    const sharePct =
      val !== null && monthTotalSum > 0 ? Number(((val / monthTotalSum) * 100).toFixed(2)) : null;
    return {
      lineKey: meta.lineKey,
      label: meta.label,
      shortLabel: meta.shortLabel,
      group: meta.group,
      totalM3: val,
      sharePct
    };
  });

  return {
    date: dateIso,
    month: monthIso,
    year: yearStr,
    today,
    monthlyDailyTrend: {
      month: monthIso,
      daysInMonth,
      hasAnyData: monthHasAnyData,
      totalMonthM3: monthHasAnyData ? Number(monthTotalSum.toFixed(3)) : null,
      days,
      byLine: monthlyByLine
    },
    ytd: {
      year: yearStr,
      hasAnyData: ytdHasData,
      totalYtdM3: ytdHasData ? Number(ytdTotal.toFixed(3)) : null,
      factory2YtdM3: ytdHasF2 ? Number(ytdF2.toFixed(3)) : null,
      factory1YtdM3: ytdHasF1 ? Number(ytdF1.toFixed(3)) : null,
      selectedMonthTotalM3: monthHasAnyData ? Number(monthTotalSum.toFixed(3)) : null,
      monthlyTotals,
      byLine
    }
  };
}

export interface HistoryDateSummary {
  date: string;
  filledCount: number;
  factory2M3: number | null;
  factory1M3: number | null;
  totalM3: number | null;
  enteredBy: string | null;
  updatedAt: string | null;
}

export async function listWaterDistributionHistory(monthIso?: string): Promise<HistoryDateSummary[]> {
  const pool = getPostgresPool();
  const params: any[] = [];
  let whereSql = "";
  if (monthIso && isValidYearMonth(monthIso)) {
    params.push(monthIso);
    whereSql = `WHERE TO_CHAR(log_date, 'YYYY-MM') = $1`;
  }

  const res = await pool.query(
    `SELECT
       TO_CHAR(log_date, 'YYYY-MM-DD') AS log_date_str,
       COUNT(*)::int AS filled_count,
       SUM(CASE WHEN line_key LIKE 'f2_%' THEN consumption_m3 ELSE NULL END)::numeric AS f2_m3,
       SUM(CASE WHEN line_key LIKE 'f1_%' THEN consumption_m3 ELSE NULL END)::numeric AS f1_m3,
       SUM(consumption_m3)::numeric AS total_m3,
       MAX(entered_by) AS entered_by,
       MAX(updated_at) AS updated_at
     FROM water_distribution_daily_logs
     ${whereSql}
     GROUP BY log_date
     ORDER BY log_date DESC
     LIMIT 120`,
    params
  );

  return res.rows.map((r) => ({
    date: r.log_date_str,
    filledCount: Number(r.filled_count || 0),
    factory2M3: r.f2_m3 !== null ? Number(Number(r.f2_m3).toFixed(3)) : null,
    factory1M3: r.f1_m3 !== null ? Number(Number(r.f1_m3).toFixed(3)) : null,
    totalM3: r.total_m3 !== null ? Number(Number(r.total_m3).toFixed(3)) : null,
    enteredBy: r.entered_by ?? null,
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : null
  }));
}

// =============================================================================
// Water EnPI / EnB & Meter Calibration Manual Configuration (PostgreSQL)
// =============================================================================

export interface WaterEnpiSettings {
  enbSec: number | null;
  targetSec: number | null;
  baselinePeriod: string;
  baselineMethod: string;
  relevantVariables: string;
  reviewNotes: string;
  meterCalibrationDate: string | null;
  meterCalibrationNote: string | null;
  updatedBy: string | null;
  updatedAt: string | null;
}

export interface WaterEnpiSettingsInput {
  enbSec?: number | null;
  targetSec?: number | null;
  baselinePeriod?: string | null;
  baselineMethod?: string | null;
  relevantVariables?: string | null;
  reviewNotes?: string | null;
  meterCalibrationDate?: string | null;
  meterCalibrationNote?: string | null;
}

const DEFAULT_ENPI_META = {
  baselinePeriod: "Jan – Des 2025 (12 bulan)",
  baselineMethod: "Rata-rata tertimbang (SEC)",
  relevantVariables: "Jam operasi pompa, tekanan discharge, groundwater level, volume produksi",
  reviewNotes: "Dievaluasi minimal 1 kali/tahun atau bila ada perubahan signifikan."
};

function toNullableSec(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Number(n.toFixed(4));
}

function toCleanText(v: unknown, maxLen: number): string | null {
  if (typeof v !== "string") return null;
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed.slice(0, maxLen) : null;
}

export async function getWaterEnpiSettings(): Promise<WaterEnpiSettings> {
  const pool = getPostgresPool();
  const res = await pool.query(
    `SELECT
       enb_sec,
       target_sec,
       baseline_period,
       baseline_method,
       relevant_variables,
       review_notes,
       TO_CHAR(meter_calibration_date, 'YYYY-MM-DD') AS meter_calibration_date_str,
       meter_calibration_note,
       updated_by,
       updated_at
     FROM water_enpi_settings
     WHERE id = 1`
  );

  const row = res.rows[0];
  if (!row) {
    return {
      enbSec: null,
      targetSec: null,
      baselinePeriod: DEFAULT_ENPI_META.baselinePeriod,
      baselineMethod: DEFAULT_ENPI_META.baselineMethod,
      relevantVariables: DEFAULT_ENPI_META.relevantVariables,
      reviewNotes: DEFAULT_ENPI_META.reviewNotes,
      meterCalibrationDate: null,
      meterCalibrationNote: null,
      updatedBy: null,
      updatedAt: null
    };
  }

  return {
    enbSec: row.enb_sec !== null ? Number(row.enb_sec) : null,
    targetSec: row.target_sec !== null ? Number(row.target_sec) : null,
    baselinePeriod: row.baseline_period || DEFAULT_ENPI_META.baselinePeriod,
    baselineMethod: row.baseline_method || DEFAULT_ENPI_META.baselineMethod,
    relevantVariables: row.relevant_variables || DEFAULT_ENPI_META.relevantVariables,
    reviewNotes: row.review_notes || DEFAULT_ENPI_META.reviewNotes,
    meterCalibrationDate: row.meter_calibration_date_str || null,
    meterCalibrationNote: row.meter_calibration_note || null,
    updatedBy: row.updated_by || null,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null
  };
}

export async function upsertWaterEnpiSettings(
  input: WaterEnpiSettingsInput,
  updatedBy: string
): Promise<WaterEnpiSettings> {
  const pool = getPostgresPool();
  const enbSec = toNullableSec(input.enbSec);
  const targetSec = toNullableSec(input.targetSec);
  const baselinePeriod = toCleanText(input.baselinePeriod, 120) ?? DEFAULT_ENPI_META.baselinePeriod;
  const baselineMethod = toCleanText(input.baselineMethod, 160) ?? DEFAULT_ENPI_META.baselineMethod;
  const relevantVariables = toCleanText(input.relevantVariables, 400) ?? DEFAULT_ENPI_META.relevantVariables;
  const reviewNotes = toCleanText(input.reviewNotes, 400) ?? DEFAULT_ENPI_META.reviewNotes;
  const meterCalibrationDate = isValidIsoDate(input.meterCalibrationDate)
    ? input.meterCalibrationDate.trim()
    : null;
  const meterCalibrationNote = toCleanText(input.meterCalibrationNote, 255);

  await pool.query(
    `INSERT INTO water_enpi_settings (
       id, enb_sec, target_sec, baseline_period, baseline_method,
       relevant_variables, review_notes, meter_calibration_date,
       meter_calibration_note, updated_by, updated_at
     ) VALUES (1, $1, $2, $3, $4, $5, $6, $7::date, $8, $9, NOW())
     ON CONFLICT (id)
     DO UPDATE SET
       enb_sec = EXCLUDED.enb_sec,
       target_sec = EXCLUDED.target_sec,
       baseline_period = EXCLUDED.baseline_period,
       baseline_method = EXCLUDED.baseline_method,
       relevant_variables = EXCLUDED.relevant_variables,
       review_notes = EXCLUDED.review_notes,
       meter_calibration_date = EXCLUDED.meter_calibration_date,
       meter_calibration_note = EXCLUDED.meter_calibration_note,
       updated_by = EXCLUDED.updated_by,
       updated_at = NOW()`,
    [
      enbSec,
      targetSec,
      baselinePeriod,
      baselineMethod,
      relevantVariables,
      reviewNotes,
      meterCalibrationDate,
      meterCalibrationNote,
      updatedBy
    ]
  );

  return getWaterEnpiSettings();
}
