/**
 * Read-only display masking configuration for the Electricity Report (`/listrik/report`).
 *
 * IMPORTANT:
 * - This configuration NEVER modifies, updates, or deletes any row in PostgreSQL.
 * - It ONLY masks specific `(pm_id, parameter)` readings to `NULL` inside the
 *   report query (`getElectricityReportHandler`) for historical pre-fix periods where
 *   a Power Meter's Modbus register / data-type / scaling was still unfixed (producing
 *   raw IEEE-754 int32/int64 garbage, stuck 0.00, or unscaled VAR/VA values), so those
 *   fake values render as `-` in the web UI (and blank in Excel export) while keeping
 *   all valid parameters and all post-fix values 100% untouched.
 * - All timestamps are WIB (`timestamp without time zone`), matching `t_stamp` in
 *   `electric_pm_telemetry` and `electric_pm_telemetry_minute`.
 */

export type ReportTelemetryColumn =
  | "active_energy"
  | "kvarh"
  | "kvah"
  | "volt_ab"
  | "volt_bc"
  | "volt_ca"
  | "volt_ll"
  | "volt_an"
  | "volt_bn"
  | "volt_cn"
  | "volt_ln"
  | "current_a"
  | "current_b"
  | "current_c"
  | "current_unbalance"
  | "thd_volt_a"
  | "thd_volt_b"
  | "thd_volt_c"
  | "thd_current_a"
  | "thd_current_b"
  | "thd_current_c"
  | "active_power_total"
  | "reactive_power_total"
  | "apparent_power_total"
  | "power_factor"
  | "frequency";

export interface ReportParameterMaskWindow {
  /** Uppercase Power Meter ID (e.g. "PM179"). */
  pmId: string;
  /** Database columns in `electric_pm_telemetry(_minute)` that were fake before fix. */
  columns: readonly ReportTelemetryColumn[];
  /**
   * Optional inclusive start of the fake window (`YYYY-MM-DD HH:mm:ss` WIB).
   * When omitted, every reading strictly before `validFrom` is masked.
   * When set, only readings in `[badFrom, validFrom)` are masked so valid earlier
   * readings are preserved intact.
   */
  badFrom?: string;
  /**
   * Exclusive end of the fake window (`YYYY-MM-DD HH:mm:ss` WIB), equal to the exact
   * first verified post-fix telemetry timestamp in PostgreSQL.
   */
  validFrom: string;
  /** Concise audit note describing the pre-fix register issue. */
  reason: string;
}

const VALID_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const VALID_PM_ID_RE = /^PM\d+$/;

/**
 * Exhaustively audited pre-fix parameter mask windows across all 59 Power Meters.
 * Verified read-only against `electric_pm_telemetry` and `electric_pm_telemetry_minute`.
 */
export const ELECTRICITY_REPORT_MASK_WINDOWS: readonly ReportParameterMaskWindow[] = [
  // ─── 1. ENERGY (kWh, kVArh, kVAh) ───────────────────────────────────────────
  {
    pmId: "PM140",
    columns: ["active_energy"],
    validFrom: "2026-12-02 09:00:00",
    reason: "Raw IEEE-754 int32 (~1.14e9) before active_energy register fix at 2026-12-02 09:00"
  },
  {
    pmId: "PM151",
    columns: ["kvarh", "kvah"],
    validFrom: "2026-12-05 07:45:00",
    reason: "Raw IEEE-754 int32 (~1.20e9/1.21e9) before kVArh/kVAh register fix at 2026-12-05 07:45"
  },
  {
    pmId: "PM152",
    columns: ["kvarh", "kvah"],
    validFrom: "2026-12-05 07:48:00",
    reason: "Raw IEEE-754 int32 (~1.21e9/1.22e9) before kVArh/kVAh register fix at 2026-12-05 07:48"
  },
  {
    pmId: "PM153",
    columns: ["kvarh", "kvah"],
    validFrom: "2026-12-05 07:49:00",
    reason: "Raw IEEE-754 int32 (~1.21e9/1.22e9) before kVArh/kVAh register fix at 2026-12-05 07:49"
  },
  {
    pmId: "PM154",
    columns: ["kvarh", "kvah"],
    validFrom: "2026-12-05 08:00:00",
    reason: "kVArh int32 (~1.19e9) & kVAh stuck 0 before register fix at 2026-12-05 08:00"
  },
  {
    pmId: "PM175",
    columns: ["kvarh", "kvah"],
    validFrom: "2026-12-05 08:08:00",
    reason: "Raw IEEE-754 int32 (~1.21e9/1.22e9) before kVArh/kVAh register fix at 2026-12-05 08:08"
  },
  {
    pmId: "PM176",
    columns: ["kvarh", "kvah"],
    validFrom: "2026-12-05 08:12:00",
    reason: "Raw IEEE-754 int32 (~1.20e9/1.21e9) before kVArh/kVAh register fix at 2026-12-05 08:12"
  },
  {
    pmId: "PM177",
    columns: ["kvarh", "kvah"],
    validFrom: "2026-12-05 08:14:00",
    reason: "Raw IEEE-754 int32 (~1.22e9/1.22e9) before kVArh/kVAh register fix at 2026-12-05 08:14"
  },
  {
    pmId: "PM179",
    columns: ["kvarh", "kvah"],
    validFrom: "2026-12-05 08:51:00",
    reason: "Raw IEEE-754 int32 (~1.21e9/1.21e9) before kVArh/kVAh register fix at 2026-12-05 08:51"
  },
  {
    pmId: "PM180",
    columns: ["kvarh", "kvah"],
    validFrom: "2026-12-05 09:00:00",
    reason: "Raw IEEE-754 int32 (~1.21e9/1.22e9) before kVArh/kVAh register fix at 2026-12-05 09:00"
  },
  {
    pmId: "PM181",
    columns: ["kvarh", "kvah"],
    validFrom: "2026-12-05 09:12:00",
    reason: "Raw IEEE-754 int32 (~1.19e9/1.19e9) before kVArh/kVAh register fix at 2026-12-05 09:12"
  },
  {
    pmId: "PM182",
    columns: ["kvarh", "kvah"],
    validFrom: "2026-12-05 09:13:00",
    reason: "Raw IEEE-754 int32 (~1.20e9/1.21e9) before kVArh/kVAh register fix at 2026-12-05 09:13"
  },
  {
    pmId: "PM183",
    columns: ["kvarh", "kvah"],
    validFrom: "2026-12-05 09:15:00",
    reason: "Raw IEEE-754 int32 (~1.22e9/1.23e9) before kVArh/kVAh register fix at 2026-12-05 09:15"
  },
  {
    pmId: "PM184",
    columns: ["kvarh", "kvah"],
    validFrom: "2026-12-05 09:18:00",
    reason: "Raw IEEE-754 int32 (~1.20e9/1.21e9) before kVArh/kVAh register fix at 2026-12-05 09:18"
  },
  {
    pmId: "PM185",
    columns: ["kvarh", "kvah"],
    validFrom: "2026-12-05 09:23:00",
    reason: "Raw IEEE-754 int32 (~1.25e9/1.25e9) before kVArh/kVAh register fix at 2026-12-05 09:23"
  },

  // ─── 2. VOLTAGE / CURRENT / THD / POWER / FREQUENCY ─────────────────────────
  {
    pmId: "PM138",
    columns: ["current_a", "current_b"],
    validFrom: "2026-12-04 09:17:00",
    reason: "Phase R & S current stuck at 0.00A while Phase T ~84A before register fix at 2026-12-04 09:17"
  },
  {
    pmId: "PM138",
    columns: ["apparent_power_total"],
    validFrom: "2026-12-05 07:20:00",
    reason: "Apparent power (kVA) stuck at 0.00 while active power ~52 kW before register fix at 2026-12-05 07:20"
  },
  {
    pmId: "PM138",
    columns: ["reactive_power_total"],
    validFrom: "2026-12-05 07:22:00",
    reason: "Reactive power (kVAR) stuck at 0.00 while active power ~52 kW before register fix at 2026-12-05 07:22"
  },
  {
    pmId: "PM138",
    columns: ["thd_current_b"],
    validFrom: "2026-12-05 07:29:00",
    reason: "Phase S THDi stuck at 0.00% while Phase R/T ~22% before register fix at 2026-12-05 07:29"
  },
  {
    pmId: "PM140",
    columns: ["apparent_power_total"],
    validFrom: "2026-12-05 07:41:00",
    reason: "Apparent power (kVA) stuck at 0.00 while active power ~29 kW before register fix at 2026-12-05 07:41"
  },
  {
    pmId: "PM178",
    columns: ["volt_ll"],
    validFrom: "2026-12-05 08:45:00",
    reason: "Wrong register reading (~2-9V) before V L-L fix (~406V) at 2026-12-05 08:45"
  },
  {
    pmId: "PM180",
    columns: ["frequency"],
    badFrom: "2026-12-04 15:58:00",
    validFrom: "2026-12-05 09:00:00",
    reason: "Raw IEEE-754 int32 (~1.11e9) during 2026-12-04 15:58..2026-12-05 08:59 (preserves earlier valid 50Hz)"
  },
  {
    pmId: "PM212",
    columns: ["current_a", "current_c"],
    validFrom: "2026-12-05 10:06:00",
    reason: "Phase R & T current stuck at 0.00A while Phase S ~38A before register fix at 2026-12-05 10:06"
  },
  {
    pmId: "PM272",
    columns: ["volt_ca"],
    validFrom: "2026-12-05 10:12:00",
    reason: "Line voltage V T-R (volt_ca) stuck at 0.00V while Vrs/Vst ~387V before fix at 2026-12-05 10:12"
  },
  {
    pmId: "PM288",
    columns: ["volt_ll"],
    validFrom: "2026-12-05 10:30:00",
    reason: "Wrong register reading (~4.3V) before V L-L fix (~388V) at 2026-12-05 10:30"
  },
  {
    pmId: "PM291",
    columns: ["volt_ln"],
    validFrom: "2026-12-05 10:49:00",
    reason: "Initial 0.00V reading at 2026-12-05 10:48 immediately before V L-N register enable (~227V)"
  },
  {
    pmId: "PM291",
    columns: ["reactive_power_total"],
    badFrom: "2026-12-04 15:58:00",
    validFrom: "2026-12-05 10:53:00",
    reason: "Unscaled VAR (~18,500) during 2026-12-04 15:58..2026-12-05 10:52 (preserves earlier valid ~18.5 kVAR)"
  },
  {
    pmId: "PM291",
    columns: ["apparent_power_total"],
    badFrom: "2026-12-04 15:58:00",
    validFrom: "2026-12-05 10:54:00",
    reason: "Unscaled VA (~34,000) during 2026-12-04 15:58..2026-12-05 10:53 (preserves earlier valid ~33.9 kVA)"
  },
  {
    pmId: "PM337",
    columns: ["volt_an"],
    validFrom: "2026-12-04 08:32:00",
    reason: "Wrong register/int64 (~4.85e18V) before V R-N fix (~222V) at 2026-12-04 08:32"
  }
];

/**
 * Builds a safe SQL expression for `column` inside the deduplicated `raw_pm` CTE
 * that masks audited pre-fix fake values to `NULL` without modifying database data.
 *
 * When `targetPmId` is specified (the normal single-PM report query), only rules
 * matching that PM are emitted; untouched PMs incur zero SQL expression overhead.
 */
export function buildMaskedReportColumnSql(
  column: ReportTelemetryColumn,
  options?: {
    pmColExpr?: string;
    tsColExpr?: string;
    targetPmId?: string | null;
  }
): string {
  const pmColExpr = options?.pmColExpr ?? "pm_id_u";
  const tsColExpr = options?.tsColExpr ?? "t_stamp";
  const normalizedTarget = options?.targetPmId ? options.targetPmId.toUpperCase() : null;

  const matching = ELECTRICITY_REPORT_MASK_WINDOWS.filter((rule) => {
    if (!rule.columns.includes(column)) return false;
    if (normalizedTarget && normalizedTarget !== "%" && rule.pmId !== normalizedTarget) {
      return false;
    }
    return true;
  });

  if (matching.length === 0) {
    return column;
  }

  const conditions = matching.map((rule) => {
    if (!VALID_PM_ID_RE.test(rule.pmId) || !VALID_TIMESTAMP_RE.test(rule.validFrom)) {
      throw new Error(`Invalid report mask rule for ${rule.pmId}.${column}`);
    }
    if (rule.badFrom && !VALID_TIMESTAMP_RE.test(rule.badFrom)) {
      throw new Error(`Invalid report mask badFrom for ${rule.pmId}.${column}`);
    }
    const tsCond = rule.badFrom
      ? `${tsColExpr} >= '${rule.badFrom}'::timestamp AND ${tsColExpr} < '${rule.validFrom}'::timestamp`
      : `${tsColExpr} < '${rule.validFrom}'::timestamp`;
    return `(${pmColExpr} = '${rule.pmId}' AND ${tsCond})`;
  });

  return `CASE WHEN ${conditions.join(" OR ")} THEN NULL ELSE ${column} END AS ${column}`;
}

export interface ReportCategoryParamDef {
  /** Response JSON field key (e.g. "kwh", "vtr", "ir", "freq"). */
  key: string;
  /** Human-readable column header shown in the web report & tooltip. */
  label: string;
  /** Underlying DB column name in `electric_pm_telemetry(_minute)`. */
  dbCol: ReportTelemetryColumn;
}

const REPORT_CATEGORY_PARAMS: Record<string, readonly ReportCategoryParamDef[]> = {
  energy: [
    { key: "kwh", label: "KWH", dbCol: "active_energy" },
    { key: "kvarh", label: "KVARH", dbCol: "kvarh" },
    { key: "kvah", label: "KVAH", dbCol: "kvah" }
  ],
  tegangan_380: [
    { key: "vrs", label: "V R (380V)", dbCol: "volt_ab" },
    { key: "vst", label: "V S (380V)", dbCol: "volt_bc" },
    { key: "vtr", label: "V T (380V)", dbCol: "volt_ca" },
    { key: "vll_avg", label: "V L-L AVG", dbCol: "volt_ll" }
  ],
  tegangan_230: [
    { key: "vr", label: "V R-N (230V)", dbCol: "volt_an" },
    { key: "vs", label: "V S-N (230V)", dbCol: "volt_bn" },
    { key: "vt", label: "V T-N (230V)", dbCol: "volt_cn" },
    { key: "vln_avg", label: "V L-N AVG", dbCol: "volt_ln" }
  ],
  tegangan: [
    { key: "vrs", label: "V R (380V)", dbCol: "volt_ab" },
    { key: "vst", label: "V S (380V)", dbCol: "volt_bc" },
    { key: "vtr", label: "V T (380V)", dbCol: "volt_ca" },
    { key: "vll_avg", label: "V L-L AVG", dbCol: "volt_ll" },
    { key: "vr", label: "V R-N (230V)", dbCol: "volt_an" },
    { key: "vs", label: "V S-N (230V)", dbCol: "volt_bn" },
    { key: "vt", label: "V T-N (230V)", dbCol: "volt_cn" },
    { key: "vln_avg", label: "V L-N AVG", dbCol: "volt_ln" }
  ],
  ampere: [
    { key: "ir", label: "AR", dbCol: "current_a" },
    { key: "is", label: "AS", dbCol: "current_b" },
    { key: "it", label: "AT", dbCol: "current_c" }
  ],
  thd: [
    { key: "thdv_r", label: "THD VAN", dbCol: "thd_volt_a" },
    { key: "thdv_s", label: "THD VBN", dbCol: "thd_volt_b" },
    { key: "thdv_t", label: "THD VCN", dbCol: "thd_volt_c" },
    { key: "thdi_r", label: "THD AR", dbCol: "thd_current_a" },
    { key: "thdi_s", label: "THD AS", dbCol: "thd_current_b" },
    { key: "thdi_t", label: "THD AT", dbCol: "thd_current_c" }
  ],
  daya: [
    { key: "kw", label: "KW", dbCol: "active_power_total" },
    { key: "kvar", label: "KVAR", dbCol: "reactive_power_total" },
    { key: "kva", label: "KVA", dbCol: "apparent_power_total" },
    { key: "pf", label: "PF", dbCol: "power_factor" },
    { key: "freq", label: "FREQ", dbCol: "frequency" }
  ]
};

export function getReportCategoryParams(category: string): readonly ReportCategoryParamDef[] {
  const key = (category || "energy").toLowerCase().trim();
  return REPORT_CATEGORY_PARAMS[key] ?? REPORT_CATEGORY_PARAMS.energy;
}

