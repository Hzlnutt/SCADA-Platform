import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { PageHeader } from "../../components/ui/PageHeader";
import { BigDataUnlockModal } from "../../components/big-data/BigDataModals";
import { BigDataSubNav } from "../../components/big-data/BigDataSubNav";
import {
  readStoredFontSize,
  saveStoredFontSize,
  SpreadsheetContextMenu,
  SpreadsheetFormatBar
} from "../../components/big-data/SpreadsheetFormatBar";
import {
  ExcelColumnFilterPopover,
  ExcelHeaderFilterButton,
  applyExcelFiltersAndSort,
  countActiveColumnFilters,
  isColumnRuleActive,
  type ExcelColumnCellInfo,
  type ExcelColumnFilterRule,
  type ExcelColumnKind,
  type ExcelFilterPopoverAnchor,
  type ExcelSortState
} from "../../components/big-data/ExcelColumnFilter";
import {
  downloadStyledBigDataExcelApi,
  EMPTY_BIG_DATA_DATASET,
  fetchBigDataDashboardApi,
  flushMonthlyBatchKeepalive,
  importBigDataToApi,
  MONTH_NAMES_EN,
  parseBigDataExcelFile,
  saveMonthlyBatchBigDataApi,
  type BigDataCellStyle,
  type BigDataCellStylesMap,
  type BigDataDataset,
  type BigDataExtraFields,
  type BigDataMonthlyRow
} from "../../data/bigDataDashboard1";
import { useAuthStore } from "../../store/auth.store";
import {
  trackBigDataSave,
  useBigDataEditStore,
  waitForPendingBigDataSaves
} from "../../store/bigDataEdit.store";
import { useSystemStore } from "../../store/system.store";
import { isSeniorUnitHeadOrAdmin } from "../../utils/roles";
import {
  copyTextSafe,
  detectBatchNumberLocale,
  extractClipboardMatrix,
  formatTsvMatrix,
  isExternalEditableTarget,
  parseExcelNumber,
  parseMonthValue,
  resolvePasteDimensions
} from "../../utils/excelClipboard";

type ColumnGroupKey = "all" | "pln" | "pv" | "gas" | "water" | "index_gj" | "cost_co2";

const COLUMN_GROUP_TABS: Array<{ id: ColumnGroupKey; label: string }> = [
  { id: "all", label: "Semua Kolom" },
  { id: "pln", label: "Electricity PLN" },
  { id: "pv", label: "Electricity PV" },
  { id: "gas", label: "Natural Gas" },
  { id: "water", label: "Water" },
  { id: "index_gj", label: "Index & GJ" },
  { id: "cost_co2", label: "Cost & CO₂e" }
];

interface GridRow {
  uid: string;
  origKey: string | null; // "YYYY-M" if loaded from DB, null if newly added
  dirty: boolean;
  isAuto?: boolean; // virtual blank spreadsheet row (never saved until edited with data)
  year: number;
  monthIndex: number; // 1..12
  productionBottle: number | null;
  plnKwh: number | null;
  pvKwh: number | null;
  gasMmbtuPgn: number | null;
  gasMmbtuCng: number | null;
  waterM3Dw1: number | null;
  waterM3Dw2: number | null;
  waterM3Dw3: number | null;
  waterM3Dw4: number | null;
  waterM3: number | null;
  plnCostIdr: number | null;
  pvCostIdr: number | null;
  gasCostIdr: number | null;
  waterCostIdr: number | null;
  estimatedSavingCostIdr: number | null;
  tonCo2: number | null;
  extra: BigDataExtraFields;
  styles: BigDataCellStylesMap;
  notes: string | null;
}

type CellField =
  | "year"
  | "monthIndex"
  | "productionBottle"
  | "plnLwbpKwh"
  | "plnWbpKwh"
  | "plnKwh"
  | "pfPenaltyKvarh"
  | "tarifLwbp"
  | "tarifWbp"
  | "tarifKvarh"
  | "costLwbp"
  | "costWbp"
  | "costPf"
  | "pajakPln"
  | "plnCostIdr"
  | "pvPoi1Kwh"
  | "pvPoi2Kwh"
  | "pvKwh"
  | "pvUsageHours"
  | "tarifPv"
  | "costPvPoi1"
  | "costPvPoi2"
  | "totalPvCostBeforeTax"
  | "pvTaxIdr"
  | "pvCostIdr"
  | "gasMmbtuPgn"
  | "gasMmbtuCng"
  | "penaltyMmbtuPgn"
  | "costUsdMmbtuPgn"
  | "costUsdPenaltyPgn"
  | "costUsdMmbtuCng"
  | "gasCostUsd"
  | "gasCostIdr"
  | "exchangeRateUsdToIdr"
  | "waterM3Dw1"
  | "waterM3Dw2"
  | "waterM3Dw3"
  | "waterM3Dw4"
  | "waterM3"
  | "costDw1"
  | "costDw2"
  | "costDw3"
  | "costDw4"
  | "waterCostIdr"
  | "faktorElectricityGj"
  | "factorGasGj"
  | "factorEmisiElectricity"
  | "factorEmisiGas"
  | "tonCo2"
  | "reduceTonCo2"
  | "tarifSavingPv"
  | "estimatedSavingCostIdr";

/** Editable fields that also have auto-formula cascades from sibling columns. */
const AUTO_COMPUTED_EDITABLE_FIELDS = new Set<CellField>([
  "plnKwh",
  "costLwbp",
  "costWbp",
  "costPf",
  "plnCostIdr",
  "pvKwh",
  "costPvPoi1",
  "costPvPoi2",
  "totalPvCostBeforeTax",
  "pvCostIdr",
  "gasCostUsd",
  "gasCostIdr",
  "waterM3",
  "waterCostIdr",
  "tonCo2",
  "reduceTonCo2",
  "estimatedSavingCostIdr"
]);

type ColDef = {
  id: string;
  label: string;
  group: "id" | "pln" | "pv" | "tot_elec" | "gas" | "water" | "index" | "gj" | "cost" | "co2" | "saving";
  headerClass: string;
  cellClass?: string;
  editable?: boolean;
  field?: CellField;
  stickyLeftClass?: string;
  align?: "left" | "center" | "right";
  minWidthClass?: string;
  decimals?: number;
  dashZero?: boolean;
  isInteger?: boolean;
  compute?: (row: GridRow) => number | string | null;
};

interface CellCoord {
  r: number;
  c: number;
}

interface CellRange {
  r1: number;
  r2: number;
  c1: number;
  c2: number;
}

function fInt(v: number | null | undefined, dashZero = false): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "-";
  const r = Math.round(v);
  if (dashZero && r === 0) return "-";
  return r.toLocaleString("en-US");
}

function fDec(v: number | null | undefined, d = 2, dashZero = false): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "-";
  if (dashZero && v === 0) return "-";
  return v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
}

function cloneStylesMap(styles: BigDataCellStylesMap | undefined): BigDataCellStylesMap {
  const out: BigDataCellStylesMap = {};
  if (!styles) return out;
  for (const [k, v] of Object.entries(styles)) {
    if (v && (v.bg || v.fg || v.bold)) out[k] = { ...v };
  }
  return out;
}

function rowHasAnyStyle(r: GridRow): boolean {
  return Boolean(r.styles && Object.keys(r.styles).length > 0);
}

function mergeCellStyle(
  existing: BigDataCellStylesMap,
  colId: string,
  patch: { bg?: string | null; fg?: string | null; bold?: boolean | null } | null
): BigDataCellStylesMap {
  const next = cloneStylesMap(existing);
  if (patch === null) {
    delete next[colId];
    return next;
  }
  const cur: BigDataCellStyle = { ...(next[colId] ?? {}) };
  if (patch.bg !== undefined) {
    if (patch.bg) cur.bg = patch.bg;
    else delete cur.bg;
  }
  if (patch.fg !== undefined) {
    if (patch.fg) cur.fg = patch.fg;
    else delete cur.fg;
  }
  if (patch.bold !== undefined) {
    if (patch.bold) cur.bold = true;
    else delete cur.bold;
  }
  if (cur.bg || cur.fg || cur.bold) next[colId] = cur;
  else delete next[colId];
  return next;
}

function monthlyRowToGridRow(m: BigDataMonthlyRow): GridRow {
  const key = `${m.year}-${m.monthIndex}`;
  return {
    uid: `db_${key}`,
    origKey: key,
    dirty: false,
    year: m.year,
    monthIndex: m.monthIndex,
    productionBottle: m.productionBottle ?? null,
    plnKwh: m.plnKwh ?? null,
    pvKwh: m.pvKwh ?? null,
    gasMmbtuPgn: m.gasMmbtuPgn ?? null,
    gasMmbtuCng: m.gasMmbtuCng ?? null,
    waterM3Dw1: m.waterM3Dw1 ?? null,
    waterM3Dw2: m.waterM3Dw2 ?? null,
    waterM3Dw3: m.waterM3Dw3 ?? null,
    waterM3Dw4: m.waterM3Dw4 ?? null,
    waterM3: m.waterM3 ?? null,
    plnCostIdr: m.plnCostIdr ?? null,
    pvCostIdr: m.pvCostIdr ?? null,
    gasCostIdr: m.gasCostIdr ?? null,
    waterCostIdr: m.waterCostIdr ?? null,
    estimatedSavingCostIdr: m.estimatedSavingCostIdr ?? null,
    tonCo2: m.tonCo2 ?? null,
    extra: { ...(m.extraFields ?? {}) },
    styles: cloneStylesMap(m.cellStyles),
    notes: m.notes ?? null
  };
}

function createAutoBlankRow(year: number, monthIndex: number): GridRow {
  return {
    uid: `auto_${year}_${monthIndex}`,
    origKey: null,
    dirty: false,
    isAuto: true,
    year,
    monthIndex,
    productionBottle: null,
    plnKwh: null,
    pvKwh: null,
    gasMmbtuPgn: null,
    gasMmbtuCng: null,
    waterM3Dw1: null,
    waterM3Dw2: null,
    waterM3Dw3: null,
    waterM3Dw4: null,
    waterM3: null,
    plnCostIdr: null,
    pvCostIdr: null,
    gasCostIdr: null,
    waterCostIdr: null,
    estimatedSavingCostIdr: null,
    tonCo2: null,
    extra: {},
    styles: {},
    notes: null
  };
}

function rowHasAnyData(r: GridRow): boolean {
  if (
    r.productionBottle != null ||
    r.plnKwh != null ||
    r.pvKwh != null ||
    r.gasMmbtuPgn != null ||
    r.gasMmbtuCng != null ||
    r.waterM3Dw1 != null ||
    r.waterM3Dw2 != null ||
    r.waterM3Dw3 != null ||
    r.waterM3Dw4 != null ||
    r.waterM3 != null ||
    r.plnCostIdr != null ||
    r.pvCostIdr != null ||
    r.gasCostIdr != null ||
    r.waterCostIdr != null ||
    r.estimatedSavingCostIdr != null ||
    r.tonCo2 != null ||
    (r.notes != null && r.notes.trim() !== "")
  ) {
    return true;
  }
  for (const v of Object.values(r.extra)) {
    if (v != null) return true;
  }
  return false;
}

function sortRows(rows: GridRow[]): GridRow[] {
  return [...rows].sort((a, b) => (a.year !== b.year ? a.year - b.year : a.monthIndex - b.monthIndex));
}

function cloneGridRows(rows: GridRow[]): GridRow[] {
  return rows.map((r) => ({ ...r, extra: { ...r.extra }, styles: cloneStylesMap(r.styles) }));
}

function advanceYearMonth(year: number, month: number, used: Set<string>): { year: number; month: number } {
  let y = year;
  let m = month;
  for (let guard = 0; guard < 1200; guard++) {
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
    if (!used.has(`${y}-${m}`)) return { year: y, month: m };
  }
  return { year: y, month: m };
}

function getFieldVal(row: GridRow, field: CellField): number | null {
  switch (field) {
    case "year": return row.year;
    case "monthIndex": return row.monthIndex;
    case "productionBottle": return row.productionBottle;
    case "plnKwh": return row.plnKwh;
    case "pvKwh": return row.pvKwh;
    case "gasMmbtuPgn": return row.gasMmbtuPgn;
    case "gasMmbtuCng": return row.gasMmbtuCng;
    case "waterM3Dw1": return row.waterM3Dw1;
    case "waterM3Dw2": return row.waterM3Dw2;
    case "waterM3Dw3": return row.waterM3Dw3;
    case "waterM3Dw4": return row.waterM3Dw4;
    case "waterM3": return row.waterM3;
    case "plnCostIdr": return row.plnCostIdr;
    case "pvCostIdr": return row.pvCostIdr;
    case "gasCostIdr": return row.gasCostIdr;
    case "waterCostIdr": return row.waterCostIdr;
    case "estimatedSavingCostIdr": return row.estimatedSavingCostIdr;
    case "tonCo2": return row.tonCo2;
    default: return row.extra[field] ?? null;
  }
}

/**
 * Sets a single editable field on a GridRow and recalculates dependent Excel formulas automatically.
 */
function applyFieldUpdate(row: GridRow, field: CellField, value: number | null): GridRow {
  const next: GridRow = { ...row, extra: { ...row.extra }, dirty: true, isAuto: false };
  const ex = next.extra;

  switch (field) {
    case "year": {
      if (value !== null && value >= 2000 && value <= 2100) next.year = Math.round(value);
      return next;
    }
    case "monthIndex": {
      if (value !== null && value >= 1 && value <= 12) next.monthIndex = Math.round(value);
      return next;
    }
    case "productionBottle": next.productionBottle = value; break;
    case "plnKwh": next.plnKwh = value; break;
    case "pvKwh": next.pvKwh = value; break;
    case "gasMmbtuPgn": next.gasMmbtuPgn = value; break;
    case "gasMmbtuCng": next.gasMmbtuCng = value; break;
    case "waterM3Dw1": next.waterM3Dw1 = value; break;
    case "waterM3Dw2": next.waterM3Dw2 = value; break;
    case "waterM3Dw3": next.waterM3Dw3 = value; break;
    case "waterM3Dw4": next.waterM3Dw4 = value; break;
    case "waterM3": next.waterM3 = value; break;
    case "plnCostIdr": next.plnCostIdr = value; break;
    case "pvCostIdr": next.pvCostIdr = value; break;
    case "gasCostIdr": next.gasCostIdr = value; break;
    case "waterCostIdr": next.waterCostIdr = value; break;
    case "estimatedSavingCostIdr": next.estimatedSavingCostIdr = value; break;
    case "tonCo2": next.tonCo2 = value; break;
    default:
      ex[field] = value;
      break;
  }

  // Auto-formula cascade for ELECTRICITY PLN
  if (field === "plnLwbpKwh" || field === "plnWbpKwh") {
    next.plnKwh =
      ex.plnLwbpKwh != null || ex.plnWbpKwh != null
        ? (ex.plnLwbpKwh ?? 0) + (ex.plnWbpKwh ?? 0)
        : null;
  }
  if (field === "plnLwbpKwh" || field === "tarifLwbp") {
    if (ex.plnLwbpKwh != null && ex.tarifLwbp != null) {
      ex.costLwbp = +(ex.plnLwbpKwh * ex.tarifLwbp).toFixed(2);
    } else if (ex.plnLwbpKwh == null) {
      ex.costLwbp = null;
    }
  }
  if (field === "plnWbpKwh" || field === "tarifWbp") {
    if (ex.plnWbpKwh != null && ex.tarifWbp != null) {
      ex.costWbp = +(ex.plnWbpKwh * ex.tarifWbp).toFixed(2);
    } else if (ex.plnWbpKwh == null) {
      ex.costWbp = null;
    }
  }
  if (field === "pfPenaltyKvarh" || field === "tarifKvarh") {
    if (ex.pfPenaltyKvarh != null && ex.tarifKvarh != null) {
      ex.costPf = +(ex.pfPenaltyKvarh * ex.tarifKvarh).toFixed(2);
    } else if (ex.pfPenaltyKvarh == null) {
      ex.costPf = null;
    }
  }
  if (
    field === "plnLwbpKwh" ||
    field === "plnWbpKwh" ||
    field === "pfPenaltyKvarh" ||
    field === "tarifLwbp" ||
    field === "tarifWbp" ||
    field === "tarifKvarh" ||
    field === "costLwbp" ||
    field === "costWbp" ||
    field === "costPf" ||
    field === "pajakPln"
  ) {
    if (ex.costLwbp != null || ex.costWbp != null || ex.costPf != null || ex.pajakPln != null) {
      next.plnCostIdr = Math.round(
        (ex.costLwbp ?? 0) + (ex.costWbp ?? 0) + (ex.costPf ?? 0) + (ex.pajakPln ?? 0)
      );
    } else if (field === "costLwbp" || field === "costWbp" || field === "costPf" || field === "pajakPln") {
      next.plnCostIdr = null;
    }
  }

  // Auto-formula cascade for ELECTRICITY PV
  if (field === "pvPoi1Kwh" || field === "pvPoi2Kwh") {
    next.pvKwh =
      ex.pvPoi1Kwh != null || ex.pvPoi2Kwh != null
        ? (ex.pvPoi1Kwh ?? 0) + (ex.pvPoi2Kwh ?? 0)
        : null;
  }
  if (field === "pvPoi1Kwh" || field === "tarifPv") {
    if (ex.pvPoi1Kwh != null && ex.tarifPv != null) {
      ex.costPvPoi1 = Math.round(ex.pvPoi1Kwh * ex.tarifPv);
    } else if (ex.pvPoi1Kwh == null) {
      ex.costPvPoi1 = null;
    }
  }
  if (field === "pvPoi2Kwh" || field === "tarifPv") {
    if (ex.pvPoi2Kwh != null && ex.tarifPv != null) {
      ex.costPvPoi2 = Math.round(ex.pvPoi2Kwh * ex.tarifPv);
    } else if (ex.pvPoi2Kwh == null) {
      ex.costPvPoi2 = null;
    }
  }
  if (
    field === "pvPoi1Kwh" ||
    field === "pvPoi2Kwh" ||
    field === "tarifPv" ||
    field === "costPvPoi1" ||
    field === "costPvPoi2"
  ) {
    if (ex.costPvPoi1 != null || ex.costPvPoi2 != null) {
      ex.totalPvCostBeforeTax = (ex.costPvPoi1 ?? 0) + (ex.costPvPoi2 ?? 0);
    } else if (field === "costPvPoi1" || field === "costPvPoi2") {
      ex.totalPvCostBeforeTax = null;
    }
  }
  if (
    field === "pvPoi1Kwh" ||
    field === "pvPoi2Kwh" ||
    field === "tarifPv" ||
    field === "costPvPoi1" ||
    field === "costPvPoi2" ||
    field === "totalPvCostBeforeTax" ||
    field === "pvTaxIdr"
  ) {
    if (ex.totalPvCostBeforeTax != null || ex.pvTaxIdr != null) {
      next.pvCostIdr = (ex.totalPvCostBeforeTax ?? 0) + (ex.pvTaxIdr ?? 0);
    } else if (field === "totalPvCostBeforeTax" || field === "pvTaxIdr") {
      next.pvCostIdr = null;
    }
  }

  // Auto-formula cascade for NATURAL GAS (matches BIG_DATA.xlsx: Gas_Cost_$ = sum of USD costs; Exchange_Rate = Gas_Cost_IDR / Gas_Cost_$)
  if (
    field === "costUsdMmbtuPgn" ||
    field === "costUsdPenaltyPgn" ||
    field === "costUsdMmbtuCng"
  ) {
    if (
      ex.costUsdMmbtuPgn != null ||
      ex.costUsdPenaltyPgn != null ||
      ex.costUsdMmbtuCng != null
    ) {
      ex.gasCostUsd =
        (ex.costUsdMmbtuPgn ?? 0) +
        (ex.costUsdPenaltyPgn ?? 0) +
        (ex.costUsdMmbtuCng ?? 0);
    } else {
      ex.gasCostUsd = null;
    }
  }
  if (field === "exchangeRateUsdToIdr") {
    if (ex.gasCostUsd != null && ex.exchangeRateUsdToIdr != null) {
      next.gasCostIdr = ex.gasCostUsd * ex.exchangeRateUsdToIdr;
    }
  } else if (
    field === "gasCostIdr" ||
    field === "gasCostUsd" ||
    field === "costUsdMmbtuPgn" ||
    field === "costUsdPenaltyPgn" ||
    field === "costUsdMmbtuCng"
  ) {
    if (next.gasCostIdr != null && ex.gasCostUsd != null && ex.gasCostUsd > 0) {
      ex.exchangeRateUsdToIdr = next.gasCostIdr / ex.gasCostUsd;
    } else if (ex.gasCostUsd != null && ex.exchangeRateUsdToIdr != null && next.gasCostIdr == null) {
      next.gasCostIdr = ex.gasCostUsd * ex.exchangeRateUsdToIdr;
    }
  }

  // Auto-formula cascade for WATER DEEPWELL
  if (
    field === "waterM3Dw1" ||
    field === "waterM3Dw2" ||
    field === "waterM3Dw3" ||
    field === "waterM3Dw4"
  ) {
    next.waterM3 =
      next.waterM3Dw1 != null ||
      next.waterM3Dw2 != null ||
      next.waterM3Dw3 != null ||
      next.waterM3Dw4 != null
        ? (next.waterM3Dw1 ?? 0) +
          (next.waterM3Dw2 ?? 0) +
          (next.waterM3Dw3 ?? 0) +
          (next.waterM3Dw4 ?? 0)
        : null;
  }
  if (field === "costDw1" || field === "costDw2" || field === "costDw3" || field === "costDw4") {
    next.waterCostIdr =
      ex.costDw1 != null || ex.costDw2 != null || ex.costDw3 != null || ex.costDw4 != null
        ? (ex.costDw1 ?? 0) + (ex.costDw2 ?? 0) + (ex.costDw3 ?? 0) + (ex.costDw4 ?? 0)
        : null;
  }

  // Auto-formula cascade for CO2 & PV Saving (matches BIG_DATA.xlsx full precision; display rounds per column numFmt)
  const fEmElec = ex.factorEmisiElectricity ?? 0.00087;
  const fEmGas = ex.factorEmisiGas ?? 0.05919;
  if (
    field === "plnLwbpKwh" ||
    field === "plnWbpKwh" ||
    field === "plnKwh" ||
    field === "gasMmbtuPgn" ||
    field === "gasMmbtuCng" ||
    field === "factorEmisiElectricity" ||
    field === "factorEmisiGas"
  ) {
    const totGas =
      next.gasMmbtuPgn != null || next.gasMmbtuCng != null
        ? (next.gasMmbtuPgn ?? 0) + (next.gasMmbtuCng ?? 0)
        : null;
    if (next.plnKwh != null || totGas != null) {
      next.tonCo2 = (next.plnKwh ?? 0) * fEmElec + (totGas ?? 0) * fEmGas;
    } else {
      next.tonCo2 = null;
    }
  }
  if (field === "pvPoi1Kwh" || field === "pvPoi2Kwh" || field === "pvKwh" || field === "factorEmisiElectricity") {
    ex.reduceTonCo2 = next.pvKwh != null ? next.pvKwh * fEmElec : null;
  }
  if (field === "pvPoi1Kwh" || field === "pvPoi2Kwh" || field === "pvKwh" || field === "tarifSavingPv") {
    if (next.pvKwh != null && ex.tarifSavingPv != null) {
      next.estimatedSavingCostIdr = next.pvKwh * ex.tarifSavingPv;
    } else if (next.pvKwh == null) {
      next.estimatedSavingCostIdr = null;
    }
  }

  return next;
}

function derivedMetrics(r: GridRow) {
  const b = r.productionBottle ?? 0;
  const totKwh = r.plnKwh != null || r.pvKwh != null ? (r.plnKwh ?? 0) + (r.pvKwh ?? 0) : null;
  const elecCost =
    r.plnCostIdr != null || r.pvCostIdr != null ? (r.plnCostIdr ?? 0) + (r.pvCostIdr ?? 0) : null;
  const totGas =
    r.gasMmbtuPgn != null || r.gasMmbtuCng != null
      ? (r.gasMmbtuPgn ?? 0) + (r.gasMmbtuCng ?? 0)
      : null;
  const totWater = r.waterM3;
  const totCost =
    elecCost != null || r.gasCostIdr != null || r.waterCostIdr != null
      ? (elecCost ?? 0) + (r.gasCostIdr ?? 0) + (r.waterCostIdr ?? 0)
      : null;
  const fElecGj = r.extra.faktorElectricityGj ?? 0.0036;
  const fGasGj = r.extra.factorGasGj ?? 1.055056;
  const gjElec = totKwh != null ? totKwh * fElecGj : null;
  const gjGas = totGas != null ? totGas * fGasGj : null;
  const gjTot = gjElec != null || gjGas != null ? (gjElec ?? 0) + (gjGas ?? 0) : null;
  const fEmElec = r.extra.factorEmisiElectricity ?? 0.00087;
  const fEmGas = r.extra.factorEmisiGas ?? 0.05919;
  const co2Elec = r.plnKwh != null ? r.plnKwh * fEmElec : null;
  const co2Gas = totGas != null ? totGas * fEmGas : null;
  const co2Tot =
    r.tonCo2 ?? (co2Elec != null || co2Gas != null ? (co2Elec ?? 0) + (co2Gas ?? 0) : null);

  return {
    b,
    totKwh,
    elecCost,
    totGas,
    totWater,
    totCost,
    fElecGj,
    fGasGj,
    gjElec,
    gjGas,
    gjTot,
    fEmElec,
    fEmGas,
    co2Elec,
    co2Gas,
    co2Tot
  };
}

// Exact 71 columns matching BIG_DATA.xlsx sheet "INPUT DATA" (Row 4 headers & exact Excel numFmt rounding)
const ALL_COLUMNS: ColDef[] = [
  // Identitas & Produksi (4 sticky left cols — exact widths & offsets computed dynamically from fontSize)
  {
    id: "year", label: "Year", group: "id", field: "year", editable: true, isInteger: true,
    align: "center",
    headerClass: "sticky z-40 bg-amber-300 text-slate-950 text-center",
    cellClass: "font-extrabold"
  },
  {
    id: "monthIndex", label: "Month_No", group: "id", field: "monthIndex", editable: true, isInteger: true,
    align: "center",
    headerClass: "sticky z-40 bg-amber-300 text-slate-950 text-center",
    cellClass: "font-semibold"
  },
  {
    id: "monthLabel", label: "Month", group: "id", editable: false,
    align: "left",
    headerClass: "sticky z-40 bg-amber-300 text-slate-950 text-left",
    cellClass: "font-sans font-semibold",
    compute: (r) => MONTH_NAMES_EN[r.monthIndex - 1] ?? `Month ${r.monthIndex}`
  },
  {
    id: "productionBottle", label: "Production_Bottle", group: "id", field: "productionBottle", editable: true, isInteger: true, dashZero: true,
    align: "right", stickyLeftClass: "shadow-[2px_0_5px_rgba(0,0,0,0.10)]",
    headerClass: "sticky z-40 bg-amber-300 text-slate-950 text-right shadow-[2px_0_5px_rgba(0,0,0,0.10)]",
    cellClass: "font-bold"
  },
  // ELECTRICITY PLN (12)
  { id: "plnLwbpKwh", label: "Electricity_LWBP_kWh", group: "pln", field: "plnLwbpKwh", editable: true, isInteger: true, dashZero: true, headerClass: "bg-sky-100 dark:bg-sky-950" },
  { id: "plnWbpKwh", label: "Electricity_WBP_kWh", group: "pln", field: "plnWbpKwh", editable: true, isInteger: true, dashZero: true, headerClass: "bg-sky-100 dark:bg-sky-950" },
  { id: "plnKwh", label: "Electricity_PLN_Total_kWh", group: "pln", field: "plnKwh", editable: true, isInteger: true, dashZero: true, headerClass: "bg-red-600 text-white", cellClass: "font-bold bg-rose-50/50 dark:bg-rose-950/20" },
  { id: "pfPenaltyKvarh", label: "PF_Penalty_kVArh", group: "pln", field: "pfPenaltyKvarh", editable: true, isInteger: true, dashZero: true, headerClass: "bg-sky-100 dark:bg-sky-950" },
  { id: "tarifLwbp", label: "Tarif_LWBP", group: "pln", field: "tarifLwbp", editable: true, decimals: 2, dashZero: true, headerClass: "bg-sky-50 dark:bg-slate-800", cellClass: "text-rose-600 dark:text-rose-400" },
  { id: "tarifWbp", label: "Tarif_WBP", group: "pln", field: "tarifWbp", editable: true, decimals: 2, dashZero: true, headerClass: "bg-sky-50 dark:bg-slate-800", cellClass: "text-rose-600 dark:text-rose-400" },
  { id: "tarifKvarh", label: "Tarif_kVArh", group: "pln", field: "tarifKvarh", editable: true, decimals: 2, dashZero: true, headerClass: "bg-sky-50 dark:bg-slate-800", cellClass: "text-rose-600 dark:text-rose-400" },
  { id: "costLwbp", label: "Cost_LWBP", group: "pln", field: "costLwbp", editable: true, isInteger: true, dashZero: true, headerClass: "bg-sky-100 dark:bg-sky-950" },
  { id: "costWbp", label: "Cost_WBP", group: "pln", field: "costWbp", editable: true, isInteger: true, dashZero: true, headerClass: "bg-sky-100 dark:bg-sky-950" },
  { id: "costPf", label: "Cost_PF", group: "pln", field: "costPf", editable: true, isInteger: true, dashZero: true, headerClass: "bg-sky-100 dark:bg-sky-950" },
  { id: "pajakPln", label: "Pajak_3%", group: "pln", field: "pajakPln", editable: true, isInteger: true, dashZero: true, headerClass: "bg-sky-100 dark:bg-sky-950" },
  { id: "plnCostIdr", label: "Electricity_PLN_Cost_IDR", group: "pln", field: "plnCostIdr", editable: true, isInteger: true, dashZero: true, headerClass: "bg-red-600 text-white", cellClass: "font-bold bg-rose-50/50 dark:bg-rose-950/20" },
  // ELECTRICITY PV (10)
  { id: "pvPoi1Kwh", label: "PV_POI1_kWh", group: "pv", field: "pvPoi1Kwh", editable: true, isInteger: true, dashZero: true, headerClass: "bg-blue-100 dark:bg-blue-950" },
  { id: "pvPoi2Kwh", label: "PV_POI2_kWh", group: "pv", field: "pvPoi2Kwh", editable: true, isInteger: true, dashZero: true, headerClass: "bg-blue-100 dark:bg-blue-950" },
  { id: "pvKwh", label: "Electricity_PV_Total_kWh", group: "pv", field: "pvKwh", editable: true, decimals: 2, dashZero: true, headerClass: "bg-red-600 text-white", cellClass: "font-bold bg-rose-50/50 dark:bg-rose-950/20" },
  { id: "pvUsageHours", label: "Lama Pemakaian (Jam)", group: "pv", field: "pvUsageHours", editable: true, decimals: 3, dashZero: true, headerClass: "bg-lime-300 text-slate-950" },
  { id: "tarifPv", label: "Tarif_PV", group: "pv", field: "tarifPv", editable: true, isInteger: true, dashZero: true, headerClass: "bg-blue-50 dark:bg-slate-800", cellClass: "text-rose-600 dark:text-rose-400" },
  { id: "costPvPoi1", label: "Cost_PV_POI1", group: "pv", field: "costPvPoi1", editable: true, isInteger: true, dashZero: true, headerClass: "bg-blue-100 dark:bg-blue-950" },
  { id: "costPvPoi2", label: "Cost_PV_POI2", group: "pv", field: "costPvPoi2", editable: true, isInteger: true, dashZero: true, headerClass: "bg-blue-100 dark:bg-blue-950" },
  { id: "totalPvCostBeforeTax", label: "Total_PV_Cost", group: "pv", field: "totalPvCostBeforeTax", editable: true, isInteger: true, dashZero: true, headerClass: "bg-blue-100 dark:bg-blue-950" },
  { id: "pvTaxIdr", label: "pph 2%", group: "pv", field: "pvTaxIdr", editable: true, isInteger: true, dashZero: true, headerClass: "bg-blue-100 dark:bg-blue-950" },
  { id: "pvCostIdr", label: "Electricity_PV_Cost_IDR", group: "pv", field: "pvCostIdr", editable: true, isInteger: true, dashZero: true, headerClass: "bg-red-600 text-white", cellClass: "font-bold bg-rose-50/50 dark:bg-rose-950/20" },
  // TOTAL LISTRIK (2 auto-formula)
  { id: "totalKwh", label: "Total_kWh", group: "tot_elec", editable: false, isInteger: true, dashZero: true, headerClass: "bg-amber-700 text-white", cellClass: "font-bold bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => derivedMetrics(r).totKwh },
  { id: "elecTotalCost", label: "Electricity_Total_Cost", group: "tot_elec", editable: false, isInteger: true, dashZero: true, headerClass: "bg-sky-700 text-white", cellClass: "font-bold bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => derivedMetrics(r).elecCost },
  // NATURAL GAS (10)
  { id: "gasMmbtuPgn", label: "Gas_MMBTu_PGN", group: "gas", field: "gasMmbtuPgn", editable: true, decimals: 4, dashZero: true, headerClass: "bg-amber-100 dark:bg-amber-950" },
  { id: "gasMmbtuCng", label: "Gas_MMBTu_CNG", group: "gas", field: "gasMmbtuCng", editable: true, decimals: 4, dashZero: true, headerClass: "bg-amber-100 dark:bg-amber-950" },
  { id: "gasTotalMmbtu", label: "Gas_Total_MMBTu", group: "gas", editable: false, decimals: 4, dashZero: true, headerClass: "bg-red-600 text-white", cellClass: "font-bold bg-rose-50/50 dark:bg-rose-950/20", compute: (r) => derivedMetrics(r).totGas },
  { id: "penaltyMmbtuPgn", label: "Penalty_MMBTu_PGN", group: "gas", field: "penaltyMmbtuPgn", editable: true, decimals: 4, dashZero: true, headerClass: "bg-amber-100 dark:bg-amber-950" },
  { id: "costUsdMmbtuPgn", label: "Cost_$_MMBTu_PGN", group: "gas", field: "costUsdMmbtuPgn", editable: true, decimals: 2, dashZero: true, headerClass: "bg-amber-50 dark:bg-slate-800" },
  { id: "costUsdPenaltyPgn", label: "Cost_$_Penalty_MMBTu_PGN", group: "gas", field: "costUsdPenaltyPgn", editable: true, decimals: 2, dashZero: true, headerClass: "bg-amber-50 dark:bg-slate-800" },
  { id: "costUsdMmbtuCng", label: "Cost_$_MMBTu_CNG", group: "gas", field: "costUsdMmbtuCng", editable: true, decimals: 2, dashZero: true, headerClass: "bg-amber-50 dark:bg-slate-800" },
  { id: "gasCostUsd", label: "Gas_Cost_$", group: "gas", field: "gasCostUsd", editable: true, decimals: 2, dashZero: true, headerClass: "bg-amber-100 dark:bg-amber-950" },
  { id: "gasCostIdr", label: "Gas_Cost_IDR", group: "gas", field: "gasCostIdr", editable: true, isInteger: true, dashZero: true, headerClass: "bg-red-600 text-white", cellClass: "font-bold bg-rose-50/50 dark:bg-rose-950/20" },
  { id: "exchangeRateUsdToIdr", label: "Exchange_Rate_$_to_IDR", group: "gas", field: "exchangeRateUsdToIdr", editable: true, decimals: 2, dashZero: true, headerClass: "bg-amber-100 dark:bg-amber-950" },
  // WATER DEEPWELL (10)
  { id: "waterM3Dw1", label: "Water_m3_DW1", group: "water", field: "waterM3Dw1", editable: true, isInteger: true, dashZero: true, headerClass: "bg-emerald-100 dark:bg-emerald-950" },
  { id: "waterM3Dw2", label: "Water_m3_DW2", group: "water", field: "waterM3Dw2", editable: true, isInteger: true, dashZero: true, headerClass: "bg-emerald-100 dark:bg-emerald-950" },
  { id: "waterM3Dw3", label: "Water_m3_DW3", group: "water", field: "waterM3Dw3", editable: true, isInteger: true, dashZero: true, headerClass: "bg-emerald-100 dark:bg-emerald-950" },
  { id: "waterM3Dw4", label: "Water_m3_DW4", group: "water", field: "waterM3Dw4", editable: true, isInteger: true, dashZero: true, headerClass: "bg-emerald-100 dark:bg-emerald-950" },
  { id: "waterM3", label: "Water_Total_m3", group: "water", field: "waterM3", editable: true, isInteger: true, dashZero: true, headerClass: "bg-red-600 text-white", cellClass: "font-bold bg-rose-50/50 dark:bg-rose-950/20" },
  { id: "costDw1", label: "Cost_DW1", group: "water", field: "costDw1", editable: true, isInteger: true, dashZero: true, headerClass: "bg-emerald-100 dark:bg-emerald-950" },
  { id: "costDw2", label: "Cost_DW2", group: "water", field: "costDw2", editable: true, isInteger: true, dashZero: true, headerClass: "bg-emerald-100 dark:bg-emerald-950" },
  { id: "costDw3", label: "Cost_DW3", group: "water", field: "costDw3", editable: true, isInteger: true, dashZero: true, headerClass: "bg-emerald-100 dark:bg-emerald-950" },
  { id: "costDw4", label: "Cost_DW4", group: "water", field: "costDw4", editable: true, isInteger: true, dashZero: true, headerClass: "bg-emerald-100 dark:bg-emerald-950" },
  { id: "waterCostIdr", label: "Water_Cost_IDR", group: "water", field: "waterCostIdr", editable: true, isInteger: true, dashZero: true, headerClass: "bg-red-600 text-white", cellClass: "font-bold bg-rose-50/50 dark:bg-rose-950/20" },
  // INDEX (3 auto-formula)
  { id: "idxKwh", label: "Index_kWh_per_Bottle", group: "index", editable: false, decimals: 2, dashZero: true, headerClass: "bg-sky-200 text-slate-900", cellClass: "bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => { const d = derivedMetrics(r); return d.totKwh != null && d.b > 0 ? d.totKwh / d.b : null; } },
  { id: "idxMmbtu", label: "Index_MMBTu_per_Bottle", group: "index", editable: false, decimals: 4, dashZero: true, headerClass: "bg-amber-200 text-slate-900", cellClass: "bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => { const d = derivedMetrics(r); return d.totGas != null && d.b > 0 ? d.totGas / d.b : null; } },
  { id: "idxM3", label: "Index_m3_per_Bottle", group: "index", editable: false, decimals: 4, dashZero: true, headerClass: "bg-emerald-200 text-slate-900", cellClass: "bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => { const d = derivedMetrics(r); return d.totWater != null && d.b > 0 ? d.totWater / d.b : null; } },
  // GJ (7)
  { id: "faktorElectricityGj", label: "Faktor_Electricity_GJ", group: "gj", field: "faktorElectricityGj", editable: true, decimals: 4, dashZero: true, headerClass: "bg-slate-100 dark:bg-slate-800", cellClass: "text-rose-600 dark:text-rose-400" },
  { id: "gjElec", label: "GJ_Energy_Electricity", group: "gj", editable: false, decimals: 2, dashZero: true, headerClass: "bg-sky-500 text-white", cellClass: "bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => derivedMetrics(r).gjElec },
  { id: "factorGasGj", label: "Factor_Gas_GJ", group: "gj", field: "factorGasGj", editable: true, decimals: 6, dashZero: true, headerClass: "bg-slate-100 dark:bg-slate-800", cellClass: "text-rose-600 dark:text-rose-400" },
  { id: "gjGas", label: "GJ_Energy_Gas", group: "gj", editable: false, decimals: 2, dashZero: true, headerClass: "bg-amber-300 text-slate-950", cellClass: "bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => derivedMetrics(r).gjGas },
  { id: "gjTot", label: "GJ_Total", group: "gj", editable: false, decimals: 2, dashZero: true, headerClass: "bg-red-600 text-white", cellClass: "font-bold bg-rose-50/50 dark:bg-rose-950/20", compute: (r) => derivedMetrics(r).gjTot },
  { id: "gjPerBtl", label: "GJ_per_Bottle", group: "gj", editable: false, decimals: 4, dashZero: true, headerClass: "bg-slate-100 dark:bg-slate-800", cellClass: "bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => { const d = derivedMetrics(r); return d.gjTot != null && d.b > 0 ? d.gjTot / d.b : null; } },
  { id: "gjPerM", label: "GJ_per_1juta_Bottle", group: "gj", editable: false, decimals: 2, dashZero: true, headerClass: "bg-slate-100 dark:bg-slate-800", cellClass: "bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => { const d = derivedMetrics(r); return d.gjTot != null && d.b > 0 ? (d.gjTot / d.b) * 1e6 : null; } },
  // COST (5 auto-formula)
  { id: "costElecBtl", label: "Cost_Electricity_per_Bottle2", group: "cost", editable: false, decimals: 2, dashZero: true, headerClass: "bg-sky-300 text-slate-950", cellClass: "bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => { const d = derivedMetrics(r); return d.elecCost != null && d.b > 0 ? d.elecCost / d.b : null; } },
  { id: "costGasBtl", label: "Cost_GAS_per_Bottle", group: "cost", editable: false, decimals: 2, dashZero: true, headerClass: "bg-amber-200 text-slate-950", cellClass: "bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => { const d = derivedMetrics(r); return r.gasCostIdr != null && d.b > 0 ? r.gasCostIdr / d.b : null; } },
  { id: "costWaterBtl", label: "Cost_Water_per_Bottle", group: "cost", editable: false, decimals: 2, dashZero: true, headerClass: "bg-emerald-300 text-slate-950", cellClass: "bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => { const d = derivedMetrics(r); return r.waterCostIdr != null && d.b > 0 ? r.waterCostIdr / d.b : null; } },
  { id: "costTotBtl", label: "Cost_Total_per_Bottle", group: "cost", editable: false, decimals: 2, dashZero: true, headerClass: "bg-sky-200 text-slate-950", cellClass: "font-bold bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => { const d = derivedMetrics(r); return d.totCost != null && d.b > 0 ? d.totCost / d.b : null; } },
  { id: "totCostIdr", label: "Total_Cost_IDR", group: "cost", editable: false, isInteger: true, dashZero: true, headerClass: "bg-red-600 text-white", cellClass: "font-bold bg-rose-50/50 dark:bg-rose-950/20", compute: (r) => derivedMetrics(r).totCost },
  // Ton CO2e (6)
  { id: "factorEmisiElectricity", label: "Factor_Emisi_Electricity_JAMALI", group: "co2", field: "factorEmisiElectricity", editable: true, decimals: 5, dashZero: true, headerClass: "bg-sky-100 dark:bg-slate-800", cellClass: "text-rose-600 dark:text-rose-400" },
  { id: "co2Elec", label: "Ton_CO2e_Electricity", group: "co2", editable: false, decimals: 2, dashZero: true, headerClass: "bg-sky-400 text-slate-950", cellClass: "bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => derivedMetrics(r).co2Elec },
  { id: "factorEmisiGas", label: "Factor_Emisi_Gas_MMBTu", group: "co2", field: "factorEmisiGas", editable: true, decimals: 5, dashZero: true, headerClass: "bg-amber-100 dark:bg-slate-800", cellClass: "text-rose-600 dark:text-rose-400" },
  { id: "co2Gas", label: "Ton_CO2e_Gas", group: "co2", editable: false, decimals: 2, dashZero: true, headerClass: "bg-amber-300 text-slate-950", cellClass: "bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => derivedMetrics(r).co2Gas },
  { id: "tonCo2", label: "Total_tCO2e", group: "co2", field: "tonCo2", editable: true, decimals: 2, dashZero: true, headerClass: "bg-red-600 text-white", cellClass: "font-bold bg-rose-50/50 dark:bg-rose-950/20" },
  { id: "reduceTonCo2", label: "Reduce_tonCO2", group: "co2", field: "reduceTonCo2", editable: true, decimals: 2, dashZero: true, headerClass: "bg-slate-200 text-slate-900" },
  // PV Saving (2)
  { id: "tarifSavingPv", label: "Tarif_Saving_PV", group: "saving", field: "tarifSavingPv", editable: true, decimals: 2, dashZero: true, headerClass: "bg-slate-100 dark:bg-slate-800", cellClass: "text-rose-600 dark:text-rose-400" },
  { id: "estimatedSavingCostIdr", label: "Est_Saving_Cost_PV", group: "saving", field: "estimatedSavingCostIdr", editable: true, decimals: 2, dashZero: true, headerClass: "bg-sky-500 text-white" }
];

const GROUP_BANNERS: Record<ColDef["group"], { title: string; className: string }> = {
  id: { title: "", className: "sticky left-0 z-40 bg-white dark:bg-slate-900 text-slate-950" },
  pln: { title: "ELECTRICITY PLN", className: "bg-sky-700 text-white" },
  pv: { title: "ELECTRICITY PV", className: "bg-blue-800 text-white" },
  tot_elec: { title: "", className: "bg-white dark:bg-slate-900 text-slate-900" },
  gas: { title: "NATURAL GAS", className: "bg-amber-600 text-white" },
  water: { title: "WATER (DEEPWELL)", className: "bg-emerald-700 text-white" },
  index: { title: "INDEX", className: "bg-slate-500 text-white" },
  gj: { title: "GJ", className: "bg-cyan-700 text-white" },
  cost: { title: "COST", className: "bg-amber-100 text-slate-900" },
  co2: { title: "Ton CO2e", className: "bg-emerald-100 text-slate-900" },
  saving: { title: "", className: "bg-white dark:bg-slate-900 text-slate-900" }
};

const ALL_COLUMNS_BY_ID = new Map<string, ColDef>(ALL_COLUMNS.map((c) => [c.id, c]));
const STICKY_COL_IDS = ["year", "monthIndex", "monthLabel", "productionBottle"] as const;

/**
 * Renders exact Excel column names while allowing line wrapping ONLY at spaces or after `_`
 * (using zero-width `<wbr />`), preventing ugly mid-word breaks like `Cost_I / DR` or `Total_k / Wh`.
 */
function renderExcelHeaderLabel(label: string) {
  if (!label.includes("_")) return label;
  const parts = label.split("_");
  return parts.map((part, idx) => (
    <Fragment key={idx}>
      {idx < parts.length - 1 ? `${part}_` : part}
      {idx < parts.length - 1 ? <wbr /> : null}
    </Fragment>
  ));
}

function formatDisplayCell(row: GridRow, col: ColDef): string {
  const raw = col.field ? getFieldVal(row, col.field) : col.compute ? col.compute(row) : null;
  if (raw === null || raw === undefined) return "-";
  if (typeof raw === "string") return raw;
  if (col.id === "year" || col.id === "monthIndex") return String(Math.round(raw));
  if (col.isInteger) return fInt(raw, Boolean(col.dashZero));
  return fDec(raw, col.decimals ?? 2, Boolean(col.dashZero));
}

function getRawCopyCell(row: GridRow, col: ColDef): string {
  const raw = col.field ? getFieldVal(row, col.field) : col.compute ? col.compute(row) : null;
  if (raw === null || raw === undefined) return "";
  if (typeof raw === "string") return raw;
  if (col.id === "year" || col.id === "monthIndex") return String(Math.round(raw));
  if (!Number.isFinite(raw)) return "";
  return String(raw);
}

interface RowBatchOp {
  template: GridRow;
  ops: Array<{ field: CellField; val: number | null }>;
  styleOps?: Array<{ colId: string; patch: { bg?: string | null; fg?: string | null; bold?: boolean | null } | null }>;
}

/**
 * Merges cell value & style updates across persisted `gridRows` and virtual auto-blank rows (`isAuto: true`),
 * pruning brand-new rows if both values and custom styles are cleared back to empty.
 */
function applyOpsToRows(
  prev: GridRow[],
  opsByUid: Map<string, RowBatchOp>,
  seqRef: React.MutableRefObject<number>
): GridRow[] {
  const applyEntry = (base: GridRow, entry: RowBatchOp): GridRow => {
    let next = entry.ops.reduce((acc, op) => applyFieldUpdate(acc, op.field, op.val), base);
    if (entry.styleOps && entry.styleOps.length > 0) {
      let styles = cloneStylesMap(next.styles);
      for (const sop of entry.styleOps) {
        styles = mergeCellStyle(styles, sop.colId, sop.patch);
      }
      next = { ...next, styles, dirty: true, isAuto: false };
    }
    return next;
  };

  const updated: GridRow[] = [];
  const handled = new Set<string>();

  for (const row of prev) {
    const entry = opsByUid.get(row.uid);
    if (!entry) {
      updated.push(row);
      continue;
    }
    handled.add(row.uid);
    const next = applyEntry(row, entry);
    if (next.origKey === null && !rowHasAnyData(next) && !rowHasAnyStyle(next)) {
      continue;
    }
    updated.push(next);
  }

  for (const [uid, entry] of opsByUid.entries()) {
    if (handled.has(uid)) continue;
    const materialized: GridRow = {
      ...entry.template,
      uid: `new_${entry.template.year}_${entry.template.monthIndex}_${seqRef.current++}`,
      origKey: null,
      dirty: true,
      isAuto: false,
      extra: { ...entry.template.extra },
      styles: cloneStylesMap(entry.template.styles)
    };
    const next = applyEntry(materialized, entry);
    const touchedIdentity = entry.ops.some((op) => op.field === "year" || op.field === "monthIndex");
    if (rowHasAnyData(next) || rowHasAnyStyle(next) || touchedIdentity) {
      updated.push(next);
    }
  }

  return sortRows(updated);
}

const FONT_SIZE_STORAGE_KEY = "widatra_bigdata_input_font_px";

export default function UtilityBigDataInput() {
  const isDark = useSystemStore((s) => s.theme) === "dark";
  const role = useAuthStore((s) => s.user?.role ?? "user");
  const canAccess = isSeniorUnitHeadOrAdmin(role);

  const editingEnabled = useBigDataEditStore((s) => s.editingEnabled);
  const unlockEditing = useBigDataEditStore((s) => s.unlock);
  const lockEditing = useBigDataEditStore((s) => s.lock);
  const setMonthlyDraft = useBigDataEditStore((s) => s.setMonthlyDraft);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const clipboardProxyRef = useRef<HTMLTextAreaElement | null>(null);
  const editorInputRef = useRef<HTMLInputElement | null>(null);
  const skipBlurRef = useRef<boolean>(false);
  const seqRef = useRef(1);

  const [dataset, setDataset] = useState<BigDataDataset>(EMPTY_BIG_DATA_DATASET);
  const [gridRows, setGridRows] = useState<GridRow[]>([]);
  const [deletedKeys, setDeletedKeys] = useState<Array<{ year: number; month: number }>>([]);
  const [undoStack, setUndoStack] = useState<GridRow[][]>([]);

  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [saveStatus, setSaveStatus] = useState<"idle" | "pending" | "saving" | "saved" | "error">("idle");
  const [importing, setImporting] = useState<boolean>(false);
  const [exporting, setExporting] = useState<boolean>(false);
  const [unlockModalOpen, setUnlockModalOpen] = useState<boolean>(false);
  const [filterYear, setFilterYear] = useState<string>("all");
  const [colGroup, setColGroup] = useState<ColumnGroupKey>("all");
  const [columnFilters, setColumnFilters] = useState<Record<string, ExcelColumnFilterRule>>({});
  const [columnSort, setColumnSort] = useState<ExcelSortState | null>(null);
  const [filterPopover, setFilterPopover] = useState<ExcelFilterPopoverAnchor | null>(null);
  const [showLogs, setShowLogs] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [fontSize, setFontSize] = useState<number>(() => readStoredFontSize(FONT_SIZE_STORAGE_KEY, 14));
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    canDeleteRows: boolean;
    rowCount: number;
  } | null>(null);

  // Autosave sequencing refs (single-flight save + unmount/navigation flush with zero race conditions)
  const isMountedRef = useRef<boolean>(true);
  const editRevRef = useRef<number>(0);
  const inFlightRef = useRef<boolean>(false);
  const inFlightRevRef = useRef<number>(-1);
  const lastFlushedRevRef = useRef<number>(-1);
  const activeSavePromiseRef = useRef<Promise<void> | null>(null);
  const rerunAfterFlightRef = useRef<boolean>(false);
  const lockAfterFlightRef = useRef<boolean>(false);

  const handleChangeFontSize = useCallback((next: number) => {
    const clamped = Math.max(11, Math.min(24, Math.round(next)));
    setFontSize(clamped);
    saveStoredFontSize(FONT_SIZE_STORAGE_KEY, clamped);
  }, []);

  // Proportional sizing metrics derived from fontSize (auto-adjusts cells, headers & sticky widths)
  const sizing = useMemo(() => {
    const scale = fontSize / 14;
    const wYear = Math.round(90 * scale);
    const wNo = Math.round(116 * scale);
    const wMonth = Math.round(132 * scale);
    const wBottle = Math.round(184 * scale);
    return {
      scale,
      cellPadY: Math.max(5, Math.round(fontSize * 0.52)),
      cellPadX: Math.max(7, Math.round(fontSize * 0.72)),
      headerFontSize: Math.max(11, Math.round(fontSize * 0.84)),
      bannerFontSize: Math.max(11, Math.round(fontSize * 0.9)),
      handleSize: Math.max(9, Math.round(fontSize * 0.65)),
      defaultColMinW: Math.round(136 * scale),
      defaultColMaxW: Math.round(208 * scale),
      stickyLayout: {
        year: { width: wYear, left: 0 },
        monthIndex: { width: wNo, left: wYear },
        monthLabel: { width: wMonth, left: wYear + wNo },
        productionBottle: { width: wBottle, left: wYear + wNo + wMonth }
      } as Record<string, { width: number; left: number }>
    };
  }, [fontSize]);

  // Measure actual rendered pixel widths of the 4 sticky columns so cumulative `left` offsets
  // stay 100% flush with zero subpixel gaps across any DPI scale (100%/125%/150%) or font size.
  const stickyThRefs = useRef<Record<string, HTMLTableCellElement | null>>({});
  const [measuredStickyLeft, setMeasuredStickyLeft] = useState<Record<string, number> | null>(null);

  useLayoutEffect(() => {
    const measure = () => {
      const widths = STICKY_COL_IDS.map(
        (id) => stickyThRefs.current[id]?.getBoundingClientRect().width ?? 0
      );
      if (widths.every((w) => w > 0)) {
        const l0 = 0;
        const l1 = Math.floor(l0 + widths[0]);
        const l2 = Math.floor(l1 + widths[1]);
        const l3 = Math.floor(l2 + widths[2]);
        const next: Record<string, number> = {
          year: l0,
          monthIndex: l1,
          monthLabel: l2,
          productionBottle: l3
        };
        setMeasuredStickyLeft((prev) =>
          prev &&
          prev.year === next.year &&
          prev.monthIndex === next.monthIndex &&
          prev.monthLabel === next.monthLabel &&
          prev.productionBottle === next.productionBottle
            ? prev
            : next
        );
      }
    };

    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    for (const id of STICKY_COL_IDS) {
      const el = stickyThRefs.current[id];
      if (el) ro.observe(el);
    }
    return () => ro.disconnect();
  }, [fontSize, colGroup, loading]);

  // Excel-like selection, range drag, multi-cell fill-handle drag, inline editor state
  const [anchor, setAnchor] = useState<CellCoord | null>(null);
  const [focusCell, setFocusCell] = useState<CellCoord | null>(null);
  const [editingCell, setEditingCell] = useState<CellCoord | null>(null);
  const [draftInput, setDraftInput] = useState<string>("");
  const [isSelectingRange, setIsSelectingRange] = useState(false);
  const [fillSourceRange, setFillSourceRange] = useState<CellRange | null>(null);
  const [fillTarget, setFillTarget] = useState<CellCoord | null>(null);

  const focusProxy = useCallback(() => {
    const el = clipboardProxyRef.current;
    if (el && document.activeElement !== el) {
      el.focus({ preventScroll: true });
    }
  }, []);

  const hydrateFromServer = useCallback(
    (serverData: BigDataDataset, preserveActiveDraft = false) => {
      setDataset(serverData);
      const savedDraft = preserveActiveDraft ? useBigDataEditStore.getState().monthlyDraft : null;
      if (preserveActiveDraft && useBigDataEditStore.getState().editingEnabled && savedDraft) {
        const cleaned = (savedDraft.rows as GridRow[])
          .map((r) => ({ ...r, styles: cloneStylesMap(r.styles) }))
          .filter((r) => !r.isAuto && (r.origKey !== null || rowHasAnyData(r) || rowHasAnyStyle(r)));
        setGridRows(cleaned);
        setDeletedKeys(savedDraft.deletedKeys);
      } else {
        const flat = Object.values(serverData.monthlyByYear)
          .flat()
          .sort((a, b) => (a.year !== b.year ? a.year - b.year : a.monthIndex - b.monthIndex));
        setGridRows(flat.map(monthlyRowToGridRow));
        setDeletedKeys([]);
        setMonthlyDraft(null);
      }
      setUndoStack([]);
      setEditingCell(null);
    },
    [setMonthlyDraft]
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!canAccess) return;
    let active = true;
    setLoading(true);
    waitForPendingBigDataSaves()
      .then(() => fetchBigDataDashboardApi())
      .then((serverData) => {
        if (active) hydrateFromServer(serverData, true);
      })
      .catch((err: any) => {
        if (!active) return;
        hydrateFromServer(EMPTY_BIG_DATA_DATASET, true);
        setFeedback({ type: "error", text: err?.message || "Gagal memuat data." });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [canAccess, hydrateFromServer]);

  const dirtyRowsOnly = useMemo(
    () =>
      gridRows.filter(
        (r) => !r.isAuto && r.dirty && (r.origKey !== null || rowHasAnyData(r) || rowHasAnyStyle(r))
      ),
    [gridRows]
  );

  const dirtyCount = dirtyRowsOnly.length + deletedKeys.length;

  // Keep fallback draft synced if a save fails (e.g. duplicate month or temporary offline)
  useEffect(() => {
    if (!editingEnabled || loading) return;
    if (dirtyCount > 0) {
      setMonthlyDraft({ rows: gridRows, deletedKeys });
    } else {
      setMonthlyDraft(null);
    }
  }, [editingEnabled, loading, dirtyCount, gridRows, deletedKeys, setMonthlyDraft]);

  // Clear selection/editor when edit mode gets locked
  useEffect(() => {
    if (!editingEnabled) {
      setEditingCell(null);
      setAnchor(null);
      setFocusCell(null);
      setFillSourceRange(null);
      setFillTarget(null);
      setContextMenu(null);
      setSaveStatus("idle");
    }
  }, [editingEnabled]);

  useEffect(() => {
    if (editingCell && editorInputRef.current) {
      editorInputRef.current.focus();
    }
  }, [editingCell]);

  // Auto-dismiss brief success feedback
  useEffect(() => {
    if (!feedback || feedback.type !== "success") return;
    const t = window.setTimeout(() => setFeedback(null), 3500);
    return () => window.clearTimeout(t);
  }, [feedback]);

  const currentYear = useMemo(() => new Date().getFullYear(), []);

  const availableYears = useMemo(() => {
    const s = new Set<number>(dataset.yearly.map((y) => y.year));
    for (const r of gridRows) s.add(r.year);
    if (editingEnabled) {
      for (let y = 2017; y <= currentYear + 1; y++) s.add(y);
    }
    return Array.from(s).sort((a, b) => a - b);
  }, [dataset.yearly, gridRows, editingEnabled, currentYear]);

  const visibleColumns = useMemo<ColDef[]>(() => {
    return ALL_COLUMNS.filter((col) => {
      if (col.group === "id") return true;
      if (colGroup === "all") return true;
      if (colGroup === "pln") return col.group === "pln" || col.group === "tot_elec";
      if (colGroup === "pv") return col.group === "pv" || col.group === "tot_elec";
      if (colGroup === "gas") return col.group === "gas";
      if (colGroup === "water") return col.group === "water";
      if (colGroup === "index_gj") return col.group === "index" || col.group === "gj";
      if (colGroup === "cost_co2") return col.group === "cost" || col.group === "co2" || col.group === "saving";
      return true;
    });
  }, [colGroup]);

  const headerBannerSpans = useMemo(() => {
    const spans: Array<{ key: string; title: string; className: string; colSpan: number }> = [];
    for (const col of visibleColumns) {
      const last = spans[spans.length - 1];
      if (last && last.key === col.group) {
        last.colSpan++;
      } else {
        const meta = GROUP_BANNERS[col.group];
        spans.push({ key: col.group, title: meta.title, className: meta.className, colSpan: 1 });
      }
    }
    return spans;
  }, [visibleColumns]);

  const activeColumnFilterCount = useMemo(
    () => countActiveColumnFilters(columnFilters),
    [columnFilters]
  );

  const getCellInfoForFilter = useCallback((row: GridRow, colId: string): ExcelColumnCellInfo => {
    const col = ALL_COLUMNS_BY_ID.get(colId);
    if (!col) return { display: "", isBlank: true, numVal: null };
    const raw = col.field ? getFieldVal(row, col.field) : col.compute ? col.compute(row) : null;
    const isBlank =
      raw === null ||
      raw === undefined ||
      raw === "" ||
      (typeof raw === "number" && !Number.isFinite(raw));
    const display = isBlank ? "" : formatDisplayCell(row, col);
    const numVal =
      col.id === "monthLabel"
        ? row.monthIndex
        : typeof raw === "number" && Number.isFinite(raw)
          ? raw
          : null;
    return {
      display,
      isBlank,
      numVal,
      style: row.styles?.[colId]
    };
  }, []);

  const getColFilterKind = useCallback((colId: string): ExcelColumnKind => {
    if (colId === "monthLabel") return "month";
    return "number";
  }, []);

  const handleApplyColumnFilter = useCallback(
    (colId: string, nextRule: ExcelColumnFilterRule | null) => {
      setColumnFilters((prev) => {
        const copy = { ...prev };
        if (!nextRule || !isColumnRuleActive(nextRule)) {
          delete copy[colId];
        } else {
          copy[colId] = nextRule;
        }
        return copy;
      });
      setAnchor(null);
      setFocusCell(null);
      setEditingCell(null);
    },
    []
  );

  const handleApplyColumnSort = useCallback((nextSort: ExcelSortState | null) => {
    setColumnSort(nextSort);
    setAnchor(null);
    setFocusCell(null);
    setEditingCell(null);
  }, []);

  const handleResetAllFilters = useCallback(() => {
    setColumnFilters({});
    setColumnSort(null);
    setFilterPopover(null);
    setAnchor(null);
    setFocusCell(null);
    setEditingCell(null);
  }, []);

  // Candidate rows for the currently open Excel filter popover (respecting filterYear & all OTHER column filters)
  const popoverCellInfos = useMemo<ExcelColumnCellInfo[]>(() => {
    if (!filterPopover) return [];
    const base =
      filterYear === "all" ? gridRows : gridRows.filter((r) => r.year === Number(filterYear));
    const otherFilters: Record<string, ExcelColumnFilterRule> = {};
    for (const [k, v] of Object.entries(columnFilters)) {
      if (k !== filterPopover.colId && isColumnRuleActive(v)) otherFilters[k] = v;
    }
    const candidates = applyExcelFiltersAndSort(
      base,
      otherFilters,
      null,
      getCellInfoForFilter,
      getColFilterKind
    );
    return candidates.map((r) => getCellInfoForFilter(r, filterPopover.colId));
  }, [filterPopover, filterYear, gridRows, columnFilters, getCellInfoForFilter, getColFilterKind]);

  // Automatic Excel-like rows + Excel AutoFilter & Sort:
  // When editing is enabled (and no column filter is hiding rows), virtual blank rows appear automatically.
  const visibleRows = useMemo<GridRow[]>(() => {
    const yearBase =
      filterYear === "all" ? gridRows : gridRows.filter((r) => r.year === Number(filterYear));

    if (activeColumnFilterCount > 0) {
      return applyExcelFiltersAndSort(
        yearBase,
        columnFilters,
        columnSort,
        getCellInfoForFilter,
        getColFilterKind
      );
    }

    const sortedReal = columnSort
      ? applyExcelFiltersAndSort(yearBase, {}, columnSort, getCellInfoForFilter, getColFilterKind)
      : yearBase;

    if (!editingEnabled) {
      return sortedReal;
    }

    if (filterYear !== "all") {
      if (columnSort) {
        return sortedReal;
      }
      const yr = Number(filterYear);
      const byMonth = new Map<number, GridRow[]>();
      for (const r of sortedReal) {
        const list = byMonth.get(r.monthIndex) ?? [];
        list.push(r);
        byMonth.set(r.monthIndex, list);
      }
      const result: GridRow[] = [];
      for (let m = 1; m <= 12; m++) {
        const existing = byMonth.get(m);
        if (existing && existing.length > 0) {
          result.push(...existing);
        } else {
          result.push(createAutoBlankRow(yr, m));
        }
      }
      return result;
    }

    // "Semua" in edit mode: real rows (sorted if requested) + automatic trailing blank rows
    if (sortedReal.length === 0) {
      return Array.from({ length: 12 }, (_, idx) => createAutoBlankRow(currentYear, idx + 1));
    }

    const used = new Set(gridRows.map((r) => `${r.year}-${r.monthIndex}`));
    const result = [...sortedReal];
    const last = gridRows[gridRows.length - 1];
    let curY = last.year;
    let curM = last.monthIndex;

    const remainingInYear = Math.max(0, 12 - curM);
    const spareCount = Math.max(4, remainingInYear);
    for (let i = 0; i < spareCount; i++) {
      const next = advanceYearMonth(curY, curM, used);
      curY = next.year;
      curM = next.month;
      used.add(`${curY}-${curM}`);
      result.push(createAutoBlankRow(curY, curM));
    }
    return result;
  }, [
    gridRows,
    filterYear,
    editingEnabled,
    currentYear,
    activeColumnFilterCount,
    columnFilters,
    columnSort,
    getCellInfoForFilter,
    getColFilterKind
  ]);

  const realRowCount = useMemo(() => {
    if (filterYear === "all") return gridRows.length;
    const yr = Number(filterYear);
    return gridRows.filter((r) => r.year === yr).length;
  }, [gridRows, filterYear]);

  const filteredRealRowCount = useMemo(
    () => visibleRows.filter((r) => !r.isAuto).length,
    [visibleRows]
  );

  // Normalized selected range bounds in visibleRows / visibleColumns coordinate space
  const selectionRange = useMemo<CellRange | null>(() => {
    if (!anchor) return null;
    const end = focusCell ?? anchor;
    return {
      r1: Math.min(anchor.r, end.r),
      r2: Math.max(anchor.r, end.r),
      c1: Math.min(anchor.c, end.c),
      c2: Math.max(anchor.c, end.c)
    };
  }, [anchor, focusCell]);

  // Fill-handle preview bounds (supports both single-cell & multi-cell vertical/horizontal drag)
  const fillPreviewRange = useMemo(() => {
    if (!fillSourceRange || !fillTarget) return null;
    const vDist =
      fillTarget.r > fillSourceRange.r2
        ? fillTarget.r - fillSourceRange.r2
        : fillTarget.r < fillSourceRange.r1
          ? fillSourceRange.r1 - fillTarget.r
          : 0;
    const hDist =
      fillTarget.c > fillSourceRange.c2
        ? fillTarget.c - fillSourceRange.c2
        : fillTarget.c < fillSourceRange.c1
          ? fillSourceRange.c1 - fillTarget.c
          : 0;
    if (vDist === 0 && hDist === 0) return null;
    if (vDist >= hDist) {
      return {
        axis: "vertical" as const,
        r1: Math.min(fillSourceRange.r1, fillTarget.r),
        r2: Math.max(fillSourceRange.r2, fillTarget.r),
        c1: fillSourceRange.c1,
        c2: fillSourceRange.c2
      };
    }
    return {
      axis: "horizontal" as const,
      r1: fillSourceRange.r1,
      r2: fillSourceRange.r2,
      c1: Math.min(fillSourceRange.c1, fillTarget.c),
      c2: Math.max(fillSourceRange.c2, fillTarget.c)
    };
  }, [fillSourceRange, fillTarget]);

  const pushUndo = useCallback((snapshot: GridRow[]) => {
    editRevRef.current += 1;
    setUndoStack((prev) => [...prev.slice(-39), cloneGridRows(snapshot)]);
  }, []);

  const handleUndo = useCallback(() => {
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const targetSnap = prev[prev.length - 1];
      editRevRef.current += 1;
      setGridRows((current) => {
        const curByUid = new Map(current.map((r) => [r.uid, r]));
        const curByYm = new Map(current.map((r) => [`${r.year}-${r.monthIndex}`, r]));
        const snapYm = new Set(targetSnap.map((r) => `${r.year}-${r.monthIndex}`));

        // Any DB-persisted row (including autosaved rows) absent from snapshot must be deleted
        const toDelete: Array<{ year: number; month: number }> = [];
        for (const cr of current) {
          if (cr.origKey && !snapYm.has(`${cr.year}-${cr.monthIndex}`)) {
            const [y, m] = cr.origKey.split("-").map(Number);
            toDelete.push({ year: y, month: m });
          }
        }
        if (toDelete.length > 0) {
          setDeletedKeys((dk) => {
            const merged = [...dk];
            for (const d of toDelete) {
              if (!merged.some((x) => x.year === d.year && x.month === d.month)) merged.push(d);
            }
            return merged;
          });
        }

        // Remove any pending delete whose row is being restored by undo
        setDeletedKeys((dk) => dk.filter((d) => !snapYm.has(`${d.year}-${d.month}`)));

        const rowSig = (r: GridRow) =>
          JSON.stringify([
            r.year, r.monthIndex, r.productionBottle, r.plnKwh, r.pvKwh,
            r.gasMmbtuPgn, r.gasMmbtuCng, r.waterM3Dw1, r.waterM3Dw2, r.waterM3Dw3,
            r.waterM3Dw4, r.waterM3, r.plnCostIdr, r.pvCostIdr, r.gasCostIdr,
            r.waterCostIdr, r.estimatedSavingCostIdr, r.tonCo2, r.extra, r.styles, r.notes
          ]);

        return targetSnap.map((sr) => {
          const existing = curByUid.get(sr.uid) ?? curByYm.get(`${sr.year}-${sr.monthIndex}`);
          const origKey = existing?.origKey ?? sr.origKey;
          const changed = !existing || rowSig(existing) !== rowSig(sr);
          return {
            ...sr,
            origKey,
            extra: { ...sr.extra },
            styles: cloneStylesMap(sr.styles),
            dirty: sr.dirty || changed
          };
        });
      });
      return prev.slice(0, -1);
    });
  }, []);

  const commitInlineEditor = useCallback(
    (coord: CellCoord, rawText: string) => {
      const vRow = visibleRows[coord.r];
      const col = visibleColumns[coord.c];
      setEditingCell(null);
      if (!vRow || !col || !col.editable || !col.field) return;

      const parsed =
        col.field === "monthIndex"
          ? parseMonthValue(rawText)
          : parseExcelNumber(rawText, { isInteger: col.isInteger, decimals: col.decimals });
      const currentVal = getFieldVal(vRow, col.field);
      if (parsed === currentVal) return;

      if (col.field === "year" && (parsed === null || parsed < 2000 || parsed > 2100)) return;
      if (col.field === "monthIndex" && (parsed === null || parsed < 1 || parsed > 12)) return;

      pushUndo(gridRows);
      const opsByUid = new Map<string, RowBatchOp>();
      opsByUid.set(vRow.uid, { template: vRow, ops: [{ field: col.field, val: parsed }] });
      setGridRows((prev) => applyOpsToRows(prev, opsByUid, seqRef));
    },
    [visibleRows, visibleColumns, gridRows, pushUndo]
  );

  // Build TSV text for currently selected range
  const buildSelectedTsv = useCallback((): string | null => {
    if (!selectionRange) return null;
    const matrix: string[][] = [];
    for (let r = selectionRange.r1; r <= selectionRange.r2; r++) {
      const row = visibleRows[r];
      if (!row) continue;
      const cells: string[] = [];
      for (let c = selectionRange.c1; c <= selectionRange.c2; c++) {
        const col = visibleColumns[c];
        cells.push(col ? getRawCopyCell(row, col) : "");
      }
      matrix.push(cells);
    }
    return matrix.length > 0 ? formatTsvMatrix(matrix) : null;
  }, [selectionRange, visibleRows, visibleColumns]);

  // Core Excel matrix paste handler — supports single-cell fill, tiling, multi-row×col blocks,
  // auto row expansion, ID/EN locale numbers, month names, and accidental header row skip.
  const applyPastedMatrix = useCallback(
    (rawMatrix: string[][], overrideStart?: CellCoord) => {
      if (!editingEnabled || rawMatrix.length === 0) return;

      const startR = overrideStart ? overrideStart.r : (selectionRange?.r1 ?? 0);
      const startC = overrideStart ? overrideStart.c : (selectionRange?.c1 ?? 0);
      const selRows = overrideStart || !selectionRange ? 1 : selectionRange.r2 - selectionRange.r1 + 1;
      const selCols = overrideStart || !selectionRange ? 1 : selectionRange.c2 - selectionRange.c1 + 1;

      // Normalize optional accidental header row (e.g. user copied "Year | No | Month | ...")
      let matrix = rawMatrix;
      const firstCol = visibleColumns[startC];
      if (
        matrix.length > 1 &&
        firstCol &&
        ((firstCol.id === "year" && matrix[0][0]?.trim().toLowerCase() === "year") ||
          matrix[0][0]?.trim().toLowerCase() === firstCol.label.toLowerCase())
      ) {
        matrix = matrix.slice(1);
      }

      if (matrix.length === 0) return;
      const srcRows = matrix.length;
      const srcCols = Math.max(...matrix.map((r) => r.length), 1);

      // Detect EN vs ID thousand/decimal formatting across the whole pasted block
      const numericSamples: string[] = [];
      for (const line of matrix) {
        for (let dc = 0; dc < line.length; dc++) {
          const col = visibleColumns[startC + dc];
          if (col && col.id !== "year" && col.id !== "monthIndex" && col.id !== "monthLabel") {
            numericSamples.push(line[dc] ?? "");
          }
        }
      }
      const batchLocale = detectBatchNumberLocale(numericSamples);
      const { targetRows, targetCols } = resolvePasteDimensions(srcRows, srcCols, selRows, selCols);

      // Check whether pasted columns explicitly include Year (+ Month) for smart key upsert
      let yearDc = -1;
      let monthNoDc = -1;
      let monthNameDc = -1;
      for (let dc = 0; dc < targetCols; dc++) {
        const col = visibleColumns[startC + dc];
        if (!col) break;
        if (col.id === "year") yearDc = dc;
        if (col.id === "monthIndex") monthNoDc = dc;
        if (col.id === "monthLabel") monthNameDc = dc;
      }
      const hasExplicitYear = yearDc >= 0 && srcRows > 0;
      const isMultiCol = targetCols > 1;

      const working = cloneGridRows(gridRows);
      const byUid = new Map<string, GridRow>();
      const byYm = new Map<string, GridRow>();
      const usedYm = new Set<string>();
      for (const r of working) {
        byUid.set(r.uid, r);
        const k = `${r.year}-${r.monthIndex}`;
        byYm.set(k, r);
        usedYm.add(k);
      }

      const lastVisible = visibleRows[visibleRows.length - 1];
      let cursorY = lastVisible ? lastVisible.year : filterYear !== "all" ? Number(filterYear) : currentYear;
      let cursorM = lastVisible ? lastVisible.monthIndex : 0;

      let touchedAny = false;
      let touchedOtherYear = false;
      const activeFilterYr = filterYear !== "all" ? Number(filterYear) : null;
      let lastExplicitYear: number | null = null;

      for (let dr = 0; dr < targetRows; dr++) {
        const srcRow = matrix[dr % srcRows] ?? [];
        const getCellText = (dc: number) => srcRow[dc % srcCols] ?? "";

        let explicitYear: number | null = null;
        let explicitMonth: number | null = null;
        if (hasExplicitYear) {
          const rawY = getCellText(yearDc).trim();
          const parsedY = parseExcelNumber(rawY, { isInteger: true });
          if (parsedY !== null && parsedY >= 2000 && parsedY <= 2100) {
            explicitYear = Math.round(parsedY);
            lastExplicitYear = explicitYear;
          } else if (!rawY && lastExplicitYear !== null) {
            explicitYear = lastExplicitYear;
          }
          if (monthNoDc >= 0) explicitMonth = parseMonthValue(getCellText(monthNoDc));
          if (explicitMonth === null && monthNameDc >= 0) explicitMonth = parseMonthValue(getCellText(monthNameDc));
        }

        let targetRow: GridRow | undefined;

        if (explicitYear !== null && explicitMonth !== null) {
          const key = `${explicitYear}-${explicitMonth}`;
          targetRow = byYm.get(key);
          if (!targetRow) {
            targetRow = {
              ...createAutoBlankRow(explicitYear, explicitMonth),
              uid: `new_${explicitYear}_${explicitMonth}_${seqRef.current++}`,
              dirty: true,
              isAuto: false
            };
            working.push(targetRow);
            byUid.set(targetRow.uid, targetRow);
            byYm.set(key, targetRow);
            usedYm.add(key);
          }
        } else {
          const vRow = visibleRows[startR + dr];
          if (vRow) {
            targetRow = byUid.get(vRow.uid) ?? byYm.get(`${vRow.year}-${vRow.monthIndex}`);
            if (!targetRow) {
              targetRow = {
                ...vRow,
                uid: `new_${vRow.year}_${vRow.monthIndex}_${seqRef.current++}`,
                origKey: null,
                dirty: true,
                isAuto: false,
                extra: { ...vRow.extra }
              };
              working.push(targetRow);
              byUid.set(targetRow.uid, targetRow);
              byYm.set(`${targetRow.year}-${targetRow.monthIndex}`, targetRow);
              usedYm.add(`${targetRow.year}-${targetRow.monthIndex}`);
            }
          } else {
            // Auto-expand new row beyond current table length!
            const nextYm = advanceYearMonth(cursorY, cursorM, usedYm);
            cursorY = explicitYear ?? nextYm.year;
            cursorM = explicitMonth ?? nextYm.month;
            const key = `${cursorY}-${cursorM}`;
            targetRow = {
              ...createAutoBlankRow(cursorY, cursorM),
              uid: `new_${cursorY}_${cursorM}_${seqRef.current++}`,
              dirty: true,
              isAuto: false
            };
            working.push(targetRow);
            byUid.set(targetRow.uid, targetRow);
            byYm.set(key, targetRow);
            usedYm.add(key);
          }
        }

        const idxInWorking = working.indexOf(targetRow);
        let updatedRow = targetRow;
        let rowChanged = false;

        for (let dc = 0; dc < targetCols; dc++) {
          const col = visibleColumns[startC + dc];
          if (!col) break;
          const rawStr = getCellText(dc);

          // Allow pasting month names into the Month column to set monthIndex
          if (col.id === "monthLabel") {
            const m = parseMonthValue(rawStr);
            if (m !== null && m !== updatedRow.monthIndex) {
              updatedRow = applyFieldUpdate(updatedRow, "monthIndex", m);
              rowChanged = true;
            }
            continue;
          }

          if (!col.editable || !col.field) continue;

          if (col.field === "monthIndex") {
            const m = parseMonthValue(rawStr);
            if (m !== null) {
              updatedRow = applyFieldUpdate(updatedRow, "monthIndex", m);
              rowChanged = true;
            }
            continue;
          }

          if (col.field === "year") {
            const y = parseExcelNumber(rawStr, { isInteger: true });
            if (y !== null && y >= 2000 && y <= 2100) {
              updatedRow = applyFieldUpdate(updatedRow, "year", Math.round(y));
              rowChanged = true;
            }
            continue;
          }

          const val = parseExcelNumber(rawStr, {
            locale: batchLocale,
            isInteger: col.isInteger,
            decimals: col.decimals
          });

          // When pasting a wide multi-column row, don't overwrite a freshly auto-calculated
          // total/cost column with null if the clipboard cell was blank.
          if (isMultiCol && val === null && AUTO_COMPUTED_EDITABLE_FIELDS.has(col.field) && getFieldVal(updatedRow, col.field) !== null) {
            continue;
          }

          updatedRow = applyFieldUpdate(updatedRow, col.field, val);
          rowChanged = true;
        }

        if (rowChanged && idxInWorking >= 0) {
          working[idxInWorking] = updatedRow;
          byUid.set(updatedRow.uid, updatedRow);
          byYm.set(`${updatedRow.year}-${updatedRow.monthIndex}`, updatedRow);
          touchedAny = true;
          if (activeFilterYr !== null && updatedRow.year !== activeFilterYr) {
            touchedOtherYear = true;
          }
        }
      }

      if (!touchedAny) return;

      pushUndo(gridRows);
      const cleaned = sortRows(working.filter((r) => r.origKey !== null || rowHasAnyData(r) || rowHasAnyStyle(r)));
      setGridRows(cleaned);
      if (touchedOtherYear) {
        setFilterYear("all");
      }
      setAnchor({ r: startR, c: startC });
      setFocusCell({
        r: startR + targetRows - 1,
        c: Math.min(visibleColumns.length - 1, startC + targetCols - 1)
      });
    },
    [editingEnabled, selectionRange, visibleColumns, visibleRows, gridRows, filterYear, currentYear, pushUndo]
  );

  const applyStyleToSelection = useCallback(
    (patch: { bg?: string | null; fg?: string | null; bold?: boolean | null } | null) => {
      if (!editingEnabled || !selectionRange) return;
      const opsByUid = new Map<string, RowBatchOp>();
      for (let r = selectionRange.r1; r <= selectionRange.r2; r++) {
        const row = visibleRows[r];
        if (!row) continue;
        for (let c = selectionRange.c1; c <= selectionRange.c2; c++) {
          const col = visibleColumns[c];
          if (!col) continue;
          const entry = opsByUid.get(row.uid) ?? { template: row, ops: [], styleOps: [] };
          entry.styleOps!.push({ colId: col.id, patch });
          opsByUid.set(row.uid, entry);
        }
      }
      if (opsByUid.size > 0) {
        pushUndo(gridRows);
        setGridRows((prev) => applyOpsToRows(prev, opsByUid, seqRef));
      }
      focusProxy();
    },
    [editingEnabled, selectionRange, visibleRows, visibleColumns, gridRows, pushUndo, focusProxy]
  );

  const isActiveBold = useMemo(() => {
    if (!anchor) return false;
    const row = visibleRows[anchor.r];
    const col = visibleColumns[anchor.c];
    if (!row || !col) return false;
    return Boolean(row.styles?.[col.id]?.bold);
  }, [anchor, visibleRows, visibleColumns]);

  const handleToggleBold = useCallback(() => {
    applyStyleToSelection({ bold: !isActiveBold });
  }, [applyStyleToSelection, isActiveBold]);

  const clearSelectedValues = useCallback(() => {
    if (!editingEnabled || !selectionRange) return;
    const opsByUid = new Map<string, RowBatchOp>();
    for (let r = selectionRange.r1; r <= selectionRange.r2; r++) {
      const row = visibleRows[r];
      if (!row || row.isAuto) continue;
      for (let c = selectionRange.c1; c <= selectionRange.c2; c++) {
        const col = visibleColumns[c];
        if (!col?.editable || !col.field || col.field === "year" || col.field === "monthIndex") continue;
        const entry = opsByUid.get(row.uid) ?? { template: row, ops: [] };
        entry.ops.push({ field: col.field, val: null });
        opsByUid.set(row.uid, entry);
      }
    }
    if (opsByUid.size > 0) {
      pushUndo(gridRows);
      setGridRows((prev) => applyOpsToRows(prev, opsByUid, seqRef));
    }
    focusProxy();
  }, [editingEnabled, selectionRange, visibleRows, visibleColumns, gridRows, pushUndo, focusProxy]);

  const deleteSelectedRows = useCallback(() => {
    if (!editingEnabled || !selectionRange) return;
    const targets: GridRow[] = [];
    for (let r = selectionRange.r1; r <= selectionRange.r2; r++) {
      const row = visibleRows[r];
      if (row && !row.isAuto) targets.push(row);
    }
    if (targets.length === 0) return;
    const targetUids = new Set(targets.map((t) => t.uid));
    pushUndo(gridRows);
    setGridRows((prev) => prev.filter((r) => !targetUids.has(r.uid)));
    const dbDeletes = targets
      .filter((t) => t.origKey)
      .map((t) => {
        const [yStr, mStr] = t.origKey!.split("-");
        return { year: Number(yStr), month: Number(mStr) };
      });
    if (dbDeletes.length > 0) {
      setDeletedKeys((prev) => {
        const next = [...prev];
        for (const d of dbDeletes) {
          if (!next.some((x) => x.year === d.year && x.month === d.month)) next.push(d);
        }
        return next;
      });
    }
    setEditingCell(null);
    focusProxy();
  }, [editingEnabled, selectionRange, visibleRows, gridRows, pushUndo, focusProxy]);

  // Finalize drag selection or multi-cell drag fill-handle on mouseup anywhere in window
  useEffect(() => {
    if (!isSelectingRange && !fillSourceRange) return;
    const onMouseUp = () => {
      if (fillSourceRange && fillPreviewRange) {
        const srcHeight = fillSourceRange.r2 - fillSourceRange.r1 + 1;
        const srcWidth = fillSourceRange.c2 - fillSourceRange.c1 + 1;
        const opsByUid = new Map<string, RowBatchOp>();

        for (let r = fillPreviewRange.r1; r <= fillPreviewRange.r2; r++) {
          const targetRow = visibleRows[r];
          if (!targetRow) continue;
          for (let c = fillPreviewRange.c1; c <= fillPreviewRange.c2; c++) {
            const insideSource =
              r >= fillSourceRange.r1 &&
              r <= fillSourceRange.r2 &&
              c >= fillSourceRange.c1 &&
              c <= fillSourceRange.c2;
            if (insideSource) continue;

            const targetCol = visibleColumns[c];
            if (!targetCol) continue;

            const sr =
              fillPreviewRange.axis === "vertical"
                ? fillSourceRange.r1 + (((r - fillSourceRange.r1) % srcHeight) + srcHeight) % srcHeight
                : r;
            const sc =
              fillPreviewRange.axis === "horizontal"
                ? fillSourceRange.c1 + (((c - fillSourceRange.c1) % srcWidth) + srcWidth) % srcWidth
                : c;
            const srcRow = visibleRows[sr];
            const srcCol = visibleColumns[sc];
            if (!srcRow || !srcCol) continue;

            const entry = opsByUid.get(targetRow.uid) ?? { template: targetRow, ops: [], styleOps: [] };
            let touched = false;

            if (targetCol.editable && targetCol.field && srcCol.field && !(targetCol.field === "monthIndex" && fillPreviewRange.axis === "vertical")) {
              entry.ops.push({ field: targetCol.field, val: getFieldVal(srcRow, srcCol.field) });
              touched = true;
            }
            const srcStyle = srcRow.styles?.[srcCol.id];
            if (srcStyle) {
              entry.styleOps!.push({
                colId: targetCol.id,
                patch: { bg: srcStyle.bg ?? null, fg: srcStyle.fg ?? null, bold: srcStyle.bold ?? null }
              });
              touched = true;
            }
            if (touched) opsByUid.set(targetRow.uid, entry);
          }
        }

        if (opsByUid.size > 0) {
          pushUndo(gridRows);
          setGridRows((prev) => applyOpsToRows(prev, opsByUid, seqRef));
          setAnchor({ r: fillPreviewRange.r1, c: fillPreviewRange.c1 });
          setFocusCell({ r: fillPreviewRange.r2, c: fillPreviewRange.c2 });
        }
      }
      setIsSelectingRange(false);
      setFillSourceRange(null);
      setFillTarget(null);
      focusProxy();
    };
    window.addEventListener("mouseup", onMouseUp);
    return () => window.removeEventListener("mouseup", onMouseUp);
  }, [isSelectingRange, fillSourceRange, fillPreviewRange, visibleRows, visibleColumns, gridRows, pushUndo, focusProxy]);

  const handleAutoFillDownToEnd = useCallback(
    (range: CellRange) => {
      // Fill to end of current year (12 rows) when filtered, or to last filled row in "Semua" mode
      let endRowIdx = visibleRows.length - 1;
      if (filterYear === "all") {
        let lastReal = -1;
        for (let i = visibleRows.length - 1; i >= 0; i--) {
          if (!visibleRows[i].isAuto) {
            lastReal = i;
            break;
          }
        }
        if (lastReal > range.r2) endRowIdx = lastReal;
      }
      if (range.r2 >= endRowIdx) return;

      const srcHeight = range.r2 - range.r1 + 1;
      const opsByUid = new Map<string, RowBatchOp>();

      for (let r = range.r2 + 1; r <= endRowIdx; r++) {
        const targetRow = visibleRows[r];
        if (!targetRow) continue;
        const sr = range.r1 + ((r - range.r1) % srcHeight);
        const srcRow = visibleRows[sr];
        if (!srcRow) continue;
        for (let c = range.c1; c <= range.c2; c++) {
          const col = visibleColumns[c];
          if (!col) continue;
          const entry = opsByUid.get(targetRow.uid) ?? { template: targetRow, ops: [], styleOps: [] };
          let touched = false;
          if (col.editable && col.field && col.field !== "monthIndex") {
            entry.ops.push({ field: col.field, val: getFieldVal(srcRow, col.field) });
            touched = true;
          }
          const srcStyle = srcRow.styles?.[col.id];
          if (srcStyle) {
            entry.styleOps!.push({
              colId: col.id,
              patch: { bg: srcStyle.bg ?? null, fg: srcStyle.fg ?? null, bold: srcStyle.bold ?? null }
            });
            touched = true;
          }
          if (touched) opsByUid.set(targetRow.uid, entry);
        }
      }

      if (opsByUid.size > 0) {
        pushUndo(gridRows);
        setGridRows((prev) => applyOpsToRows(prev, opsByUid, seqRef));
        setAnchor({ r: range.r1, c: range.c1 });
        setFocusCell({ r: endRowIdx, c: range.c2 });
      }
    },
    [visibleRows, visibleColumns, filterYear, gridRows, pushUndo]
  );

  const startEditingCell = useCallback(
    (coord: CellCoord, initialText?: string) => {
      if (!editingEnabled) return;
      const vRow = visibleRows[coord.r];
      const col = visibleColumns[coord.c];
      if (!vRow || !col || !col.editable || !col.field) return;
      const current = getFieldVal(vRow, col.field);
      skipBlurRef.current = false;
      setAnchor(coord);
      setFocusCell(coord);
      setEditingCell(coord);
      setDraftInput(initialText !== undefined ? initialText : current === null ? "" : String(current));
    },
    [editingEnabled, visibleRows, visibleColumns]
  );

  // Global window keyboard + copy + paste listeners so Ctrl+C / Ctrl+V from Excel work reliably
  // even after Alt+Tab switching back to the browser and on self-signed HTTPS ("Not secure").
  useEffect(() => {
    if (!editingEnabled || editingCell) return;

    const onPaste = (e: ClipboardEvent) => {
      if (e.defaultPrevented) return;
      if (isExternalEditableTarget(e.target, clipboardProxyRef.current)) return;
      const matrix = extractClipboardMatrix(e.clipboardData);
      if (matrix.length === 0) return;
      e.preventDefault();
      applyPastedMatrix(matrix);
    };

    const onCopy = (e: ClipboardEvent) => {
      if (e.defaultPrevented) return;
      if (isExternalEditableTarget(e.target, clipboardProxyRef.current)) return;
      const tsv = buildSelectedTsv();
      if (tsv === null) return;
      e.preventDefault();
      if (e.clipboardData) {
        e.clipboardData.setData("text/plain", tsv);
      } else {
        void copyTextSafe(tsv);
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (isExternalEditableTarget(e.target, clipboardProxyRef.current)) return;
      if (!anchor) return;

      const isCtrl = e.ctrlKey || e.metaKey;
      const lowerKey = e.key.toLowerCase();

      // Let native Ctrl+V & Ctrl+C fire paste/copy events naturally!
      if (isCtrl && (lowerKey === "v" || lowerKey === "c")) return;

      // Undo: Ctrl+Z
      if (isCtrl && lowerKey === "z") {
        e.preventDefault();
        handleUndo();
        return;
      }

      // Bold: Ctrl+B
      if (isCtrl && lowerKey === "b") {
        e.preventDefault();
        handleToggleBold();
        return;
      }

      // Select All visible cells: Ctrl+A
      if (isCtrl && lowerKey === "a" && visibleRows.length > 0 && visibleColumns.length > 0) {
        e.preventDefault();
        setAnchor({ r: 0, c: 0 });
        setFocusCell({ r: visibleRows.length - 1, c: visibleColumns.length - 1 });
        return;
      }

      // Fill Down: Ctrl+D
      if (isCtrl && lowerKey === "d" && selectionRange && selectionRange.r2 > selectionRange.r1) {
        e.preventDefault();
        const topRow = visibleRows[selectionRange.r1];
        if (!topRow) return;
        const opsByUid = new Map<string, { template: GridRow; ops: Array<{ field: CellField; val: number | null }> }>();
        for (let c = selectionRange.c1; c <= selectionRange.c2; c++) {
          const col = visibleColumns[c];
          if (!col?.editable || !col.field || col.field === "monthIndex") continue;
          const val = getFieldVal(topRow, col.field);
          for (let r = selectionRange.r1 + 1; r <= selectionRange.r2; r++) {
            const target = visibleRows[r];
            if (!target) continue;
            const entry = opsByUid.get(target.uid) ?? { template: target, ops: [] };
            entry.ops.push({ field: col.field, val });
            opsByUid.set(target.uid, entry);
          }
        }
        if (opsByUid.size > 0) {
          pushUndo(gridRows);
          setGridRows((prev) => applyOpsToRows(prev, opsByUid, seqRef));
        }
        return;
      }

      // Arrow navigation (+ Shift range expand)
      if (e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        const base = e.shiftKey ? (focusCell ?? anchor) : anchor;
        const nr = Math.max(
          0,
          Math.min(visibleRows.length - 1, base.r + (e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0))
        );
        const nc = Math.max(
          0,
          Math.min(visibleColumns.length - 1, base.c + (e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0))
        );
        if (e.shiftKey) {
          setFocusCell({ r: nr, c: nc });
        } else {
          setAnchor({ r: nr, c: nc });
          setFocusCell({ r: nr, c: nc });
        }
        return;
      }

      // Tab navigation
      if (e.key === "Tab") {
        e.preventDefault();
        const dir = e.shiftKey ? -1 : 1;
        let nc = anchor.c + dir;
        let nr = anchor.r;
        if (nc >= visibleColumns.length) {
          nc = 0;
          nr = Math.min(visibleRows.length - 1, nr + 1);
        } else if (nc < 0) {
          nc = visibleColumns.length - 1;
          nr = Math.max(0, nr - 1);
        }
        setAnchor({ r: nr, c: nc });
        setFocusCell({ r: nr, c: nc });
        return;
      }

      // Enter / F2 opens inline editor
      if (e.key === "Enter" || e.key === "F2") {
        e.preventDefault();
        startEditingCell(anchor);
        return;
      }

      // Delete / Backspace clears selected range
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        clearSelectedValues();
        return;
      }

      // Direct typing starts inline editing immediately (just like Excel)
      if (!isCtrl && !e.altKey && e.key.length === 1 && /[0-9.,-]/.test(e.key)) {
        e.preventDefault();
        startEditingCell(anchor, e.key);
      }
    };

    window.addEventListener("paste", onPaste);
    window.addEventListener("copy", onCopy);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("copy", onCopy);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [
    editingEnabled,
    editingCell,
    anchor,
    focusCell,
    selectionRange,
    visibleRows,
    visibleColumns,
    gridRows,
    pushUndo,
    handleUndo,
    handleToggleBold,
    clearSelectedValues,
    startEditingCell,
    applyPastedMatrix,
    buildSelectedTsv
  ]);

  // Snapshot ref kept strictly up-to-date for debounced autosave, tab hide & unmount flush
  const latestStateRef = useRef({
    editingEnabled,
    loading,
    gridRows,
    deletedKeys,
    editingCell,
    draftInput,
    visibleRows,
    visibleColumns
  });
  latestStateRef.current = {
    editingEnabled,
    loading,
    gridRows,
    deletedKeys,
    editingCell,
    draftInput,
    visibleRows,
    visibleColumns
  };

  const buildBatchPayload = useCallback((includeActiveEditor: boolean) => {
    const snap = latestStateRef.current;
    let workingRows = snap.gridRows;
    let committedInline = false;

    if (includeActiveEditor && snap.editingCell) {
      const vRow = snap.visibleRows[snap.editingCell.r];
      const col = snap.visibleColumns[snap.editingCell.c];
      if (vRow && col?.editable && col.field) {
        const parsed =
          col.field === "monthIndex"
            ? parseMonthValue(snap.draftInput)
            : parseExcelNumber(snap.draftInput, { isInteger: col.isInteger, decimals: col.decimals });
        if (
          !(col.field === "year" && (parsed === null || parsed < 2000 || parsed > 2100)) &&
          !(col.field === "monthIndex" && (parsed === null || parsed < 1 || parsed > 12)) &&
          parsed !== getFieldVal(vRow, col.field)
        ) {
          const opsByUid = new Map<string, RowBatchOp>();
          opsByUid.set(vRow.uid, { template: vRow, ops: [{ field: col.field, val: parsed }] });
          workingRows = applyOpsToRows(workingRows, opsByUid, seqRef);
          committedInline = true;
        }
      }
    }

    const savableRows = workingRows.filter(
      (r) => !r.isAuto && (r.origKey !== null || rowHasAnyData(r) || rowHasAnyStyle(r))
    );

    const seen = new Set<string>();
    for (const r of savableRows) {
      const k = `${r.year}-${r.monthIndex}`;
      if (seen.has(k)) {
        return { ok: false as const, error: `Duplikat: ${MONTH_NAMES_EN[r.monthIndex - 1]} ${r.year}.` };
      }
      seen.add(k);
    }

    const extraDeletes: Array<{ year: number; month: number }> = [];
    for (const r of savableRows) {
      if (r.origKey && r.origKey !== `${r.year}-${r.monthIndex}`) {
        const [oy, om] = r.origKey.split("-").map(Number);
        if (!savableRows.some((other) => other.year === oy && other.monthIndex === om)) {
          extraDeletes.push({ year: oy, month: om });
        }
      }
    }

    const dirtyRows = savableRows.filter((r) => r.dirty);
    const allDeletes = [...snap.deletedKeys, ...extraDeletes];
    const apiRows = dirtyRows.map((r) => {
      const d = derivedMetrics(r);
      return {
        year: r.year,
        monthIndex: r.monthIndex,
        productionBottle: r.productionBottle,
        plnKwh: r.plnKwh,
        pvKwh: r.pvKwh,
        gasMmbtuPgn: r.gasMmbtuPgn,
        gasMmbtuCng: r.gasMmbtuCng,
        waterM3Dw1: r.waterM3Dw1,
        waterM3Dw2: r.waterM3Dw2,
        waterM3Dw3: r.waterM3Dw3,
        waterM3Dw4: r.waterM3Dw4,
        waterM3: r.waterM3,
        plnCostIdr: r.plnCostIdr,
        pvCostIdr: r.pvCostIdr,
        gasCostIdr: r.gasCostIdr,
        waterCostIdr: r.waterCostIdr,
        totalCostIdr: d.totCost,
        estimatedSavingCostIdr: r.estimatedSavingCostIdr,
        tonCo2: r.tonCo2 ?? d.co2Tot,
        extraFields: r.extra,
        cellStyles: r.styles,
        notes: r.notes
      };
    });

    return {
      ok: true as const,
      workingRows,
      committedInline,
      dirtyRows,
      apiRows,
      allDeletes,
      sentDeletedKeys: snap.deletedKeys,
      sentKeyByUid: new Map(dirtyRows.map((r) => [r.uid, `${r.year}-${r.monthIndex}`]))
    };
  }, []);

  const persistChanges = useCallback(
    async (lockAfterSave: boolean, isAutoSave = false) => {
      if (lockAfterSave) lockAfterFlightRef.current = true;

      if (inFlightRef.current) {
        rerunAfterFlightRef.current = true;
        return;
      }

      const includeInline = !isAutoSave || lockAfterSave;
      const built = buildBatchPayload(includeInline);
      if (!built.ok) {
        if (isMountedRef.current) {
          setSaveStatus("error");
          setFeedback({ type: "error", text: built.error });
        }
        lockAfterFlightRef.current = false;
        return;
      }

      if (includeInline && latestStateRef.current.editingCell && isMountedRef.current) {
        if (built.committedInline) {
          editRevRef.current += 1;
          setGridRows(built.workingRows);
        }
        skipBlurRef.current = true;
        setEditingCell(null);
      }

      if (built.apiRows.length === 0 && built.allDeletes.length === 0) {
        if (lockAfterFlightRef.current) {
          lockAfterFlightRef.current = false;
          lockEditing();
        }
        return;
      }

      const revAtStart = editRevRef.current;
      inFlightRef.current = true;
      inFlightRevRef.current = revAtStart;

      if (isMountedRef.current) {
        setSaveStatus("saving");
        if (!isAutoSave) setSaving(true);
      }

      const runPromise = (async () => {
        try {
          const res = await saveMonthlyBatchBigDataApi({
            rows: built.apiRows,
            deletedKeys: built.allDeletes,
            isAutoSave
          });

          if (!isMountedRef.current) {
            setMonthlyDraft(null);
            return;
          }

          setDataset(res.dataset);

          const sentDelSet = new Set(built.sentDeletedKeys.map((d) => `${d.year}-${d.month}`));
          if (sentDelSet.size > 0) {
            setDeletedKeys((prev) => prev.filter((d) => !sentDelSet.has(`${d.year}-${d.month}`)));
          }

          if (editRevRef.current === revAtStart) {
            // Surgical clean: preserves cursor, selection, open inline editor & Undo stack
            setGridRows((prev) =>
              prev.map((row) => {
                const savedKey = built.sentKeyByUid.get(row.uid);
                return savedKey ? { ...row, origKey: savedKey, dirty: false } : row;
              })
            );
            setMonthlyDraft(null);
            setSaveStatus("saved");
            setFeedback((prev) => (prev?.type === "error" ? null : prev));
          } else {
            // User continued editing while saving — attach origKey and flush newer edits next
            setGridRows((prev) =>
              prev.map((row) => {
                const savedKey = built.sentKeyByUid.get(row.uid);
                if (!savedKey || row.origKey !== null) return row;
                return `${row.year}-${row.monthIndex}` === savedKey ? { ...row, origKey: savedKey } : row;
              })
            );
            rerunAfterFlightRef.current = true;
          }
        } catch (err: any) {
          lockAfterFlightRef.current = false;
          if (isMountedRef.current) {
            setSaveStatus("error");
            setFeedback({ type: "error", text: err?.message || "Gagal menyimpan." });
          }
        } finally {
          inFlightRef.current = false;
          inFlightRevRef.current = -1;
          activeSavePromiseRef.current = null;
          if (isMountedRef.current) setSaving(false);

          if (rerunAfterFlightRef.current && isMountedRef.current && latestStateRef.current.editingEnabled) {
            rerunAfterFlightRef.current = false;
            const shouldLock = lockAfterFlightRef.current;
            void persistChanges(shouldLock, true);
          } else if (lockAfterFlightRef.current) {
            lockAfterFlightRef.current = false;
            if (isMountedRef.current) lockEditing();
          }
        }
      })();

      activeSavePromiseRef.current = trackBigDataSave(runPromise);
      await activeSavePromiseRef.current;
    },
    [buildBatchPayload, lockEditing, setMonthlyDraft]
  );

  // Automatic debounced save (1s after any edit, paste, color change, delete, or undo)
  useEffect(() => {
    if (!editingEnabled || loading || dirtyCount === 0) return;
    setSaveStatus((prev) => (prev === "saving" ? "saving" : "pending"));
    const timer = window.setTimeout(() => {
      void persistChanges(false, true);
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [editingEnabled, loading, dirtyCount, gridRows, deletedKeys, persistChanges]);

  // Auto-save when switching browser tab (visibilitychange), closing tab (pagehide), or leaving route (unmount)
  useEffect(() => {
    const flushOnLeave = () => {
      const snap = latestStateRef.current;
      if (!snap.editingEnabled || snap.loading) return;
      const built = buildBatchPayload(true);
      if (!built.ok) return; // keep draft so user can fix duplicate on return
      if (built.apiRows.length === 0 && built.allDeletes.length === 0) return;
      if (
        (inFlightRef.current && inFlightRevRef.current === editRevRef.current && !built.committedInline) ||
        (lastFlushedRevRef.current === editRevRef.current && !built.committedInline)
      ) {
        return; // exact revision is already flushing
      }
      lastFlushedRevRef.current = editRevRef.current;
      const prevFlight = activeSavePromiseRef.current;
      const payload = { rows: built.apiRows, deletedKeys: built.allDeletes };
      const p = prevFlight
        ? prevFlight.then(() => flushMonthlyBatchKeepalive(payload))
        : flushMonthlyBatchKeepalive(payload);
      trackBigDataSave(p);
      setMonthlyDraft(null);
    };

    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        const snap = latestStateRef.current;
        if (snap.editingEnabled && !snap.loading) {
          void persistChanges(false, true);
        }
      }
    };

    const onPageHide = () => {
      flushOnLeave();
    };

    window.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      flushOnLeave();
    };
  }, [buildBatchPayload, persistChanges, setMonthlyDraft]);

  const handleUploadExcel = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      setImporting(true);
      setFeedback(null);
      const parsed = await parseBigDataExcelFile(file);
      if (parsed.importedMonths === 0 && parsed.parsedYearly.length === 0 && parsed.parsedCep.length === 0) {
        setFeedback({ type: "error", text: `Data tidak ditemukan pada "${file.name}".` });
        return;
      }
      const saved = await importBigDataToApi({
        filename: file.name,
        sheetName: parsed.sheetName,
        yearly: parsed.parsedYearly,
        monthly: parsed.parsedMonthly,
        cepItems: parsed.parsedCep
      });
      hydrateFromServer(saved.dataset);
      setFeedback({ type: "success", text: `Import selesai (${saved.monthlyCount} baris).` });
    } catch (err: any) {
      setFeedback({ type: "error", text: err?.message || "Gagal import Excel." });
    } finally {
      setImporting(false);
    }
  };

  const handleExportExcel = async () => {
    try {
      setExporting(true);
      await downloadStyledBigDataExcelApi(filterYear !== "all" ? Number(filterYear) : undefined);
    } catch (err: any) {
      setFeedback({ type: "error", text: err?.message || "Gagal export Excel." });
    } finally {
      setExporting(false);
    }
  };

  // Strict Role Lock Screen for non-Admin & non-Senior Unit Head
  if (!canAccess) {
    return (
      <div className="space-y-5">
        <PageHeader title="Big Data Konsumsi Utilitas" />
        <div className="rounded-2xl border border-rose-200 dark:border-rose-900/50 bg-white dark:bg-slate-900 p-8 shadow-sm max-w-md mx-auto text-center space-y-4">
          <div className="mx-auto w-12 h-12 rounded-2xl bg-rose-100/85 dark:bg-rose-500/15 border border-rose-500/25 flex items-center justify-center text-rose-600 dark:text-rose-400">
            <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z" />
            </svg>
          </div>
          <h2 className="text-lg font-extrabold text-slate-900 dark:text-white">Akses Terbatas</h2>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Khusus <strong>Senior Unit Head</strong> &amp; <strong>Admin</strong>.
          </p>
          <div className="flex flex-wrap justify-center gap-2 pt-1">
            <Link to="/big-data" className="px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-sm font-bold transition">
              Dashboard 1
            </Link>
            <Link to="/big-data/dashboard-2" className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-sm font-bold transition">
              Dashboard 2
            </Link>
            <Link to="/big-data/program-cep" className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-sm font-bold transition">
              Program CEP
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const selectedCellCount = selectionRange
    ? (selectionRange.r2 - selectionRange.r1 + 1) * (selectionRange.c2 - selectionRange.c1 + 1)
    : 0;

  return (
    <div className="space-y-4">
      {/* Off-screen focus proxy textarea so Chromium always enables native paste/copy events */}
      <textarea
        ref={clipboardProxyRef}
        aria-hidden="true"
        tabIndex={-1}
        inputMode="none"
        value=""
        onChange={() => {}}
        onPaste={(e) => {
          if (!editingEnabled || editingCell) return;
          const matrix = extractClipboardMatrix(e.clipboardData);
          if (matrix.length === 0) return;
          e.preventDefault();
          applyPastedMatrix(matrix);
        }}
        onCopy={(e) => {
          if (!editingEnabled || editingCell) return;
          const tsv = buildSelectedTsv();
          if (tsv === null) return;
          e.preventDefault();
          e.clipboardData.setData("text/plain", tsv);
        }}
        style={{
          position: "fixed",
          top: 0,
          left: 0,
          width: 1,
          height: 1,
          opacity: 0,
          pointerEvents: "none",
          zIndex: -1
        }}
      />

      {/* Header + Action Controls */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageHeader title="Big Data Konsumsi Utilitas" />

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <input ref={fileInputRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={(e) => void handleUploadExcel(e)} />

          {!editingEnabled ? (
            <button
              type="button"
              onClick={() => setUnlockModalOpen(true)}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-[13px] font-extrabold shadow-sm transition cursor-pointer"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.3">
                <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z" />
              </svg>
              <span>Enable Editing</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={importing || saving}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-[13px] font-bold shadow-sm disabled:opacity-50 transition cursor-pointer"
              >
                <span>{importing ? "Mengimpor..." : "Import Excel"}</span>
              </button>

              <button
                type="button"
                disabled={saving}
                onClick={() => void persistChanges(true, false)}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-[13px] font-extrabold shadow-sm disabled:opacity-50 transition cursor-pointer"
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
                </svg>
                <span>{saving ? "Menyimpan..." : "Done"}</span>
              </button>
            </>
          )}

          <button
            type="button"
            disabled={exporting}
            onClick={() => void handleExportExcel()}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-[13px] font-bold shadow-sm disabled:opacity-50 transition cursor-pointer"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth="2.2" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3" />
            </svg>
            <span>{exporting ? "Mengekspor..." : "Export Excel"}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowLogs((p) => !p)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-sky-50 hover:border-sky-300 hover:text-sky-800 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-[13px] font-bold transition cursor-pointer"
          >
            <span>{showLogs ? "Tutup Riwayat" : "Riwayat"}</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`rounded-xl border px-3.5 py-2 text-xs sm:text-sm font-semibold flex items-center justify-between gap-2 ${
            feedback.type === "success"
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              : "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300"
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} aria-label="Tutup" className="font-extrabold cursor-pointer px-1">
            ×
          </button>
        </div>
      )}

      {/* Uniform Nav Tabs + Year Filter + Column Group Strip */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 shadow-sm space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <BigDataSubNav active="input-data" canEditBigData={canAccess} />

          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="inputdata-year-filter" className="text-xs font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Tahun
            </label>
            <select
              id="inputdata-year-filter"
              value={filterYear}
              onChange={(e) => {
                setFilterYear(e.target.value);
                setAnchor(null);
                setFocusCell(null);
                setEditingCell(null);
              }}
              className="rounded-xl border border-sky-300 dark:border-sky-700 bg-sky-50/70 dark:bg-slate-800 px-3.5 py-1.5 font-mono text-sm font-extrabold text-slate-900 dark:text-white cursor-pointer"
            >
              <option value="all">Semua{gridRows.length > 0 ? ` (${gridRows.length})` : ""}</option>
              {availableYears.map((yr) => {
                const count = gridRows.filter((r) => r.year === yr).length;
                return (
                  <option key={yr} value={String(yr)}>
                    {yr}{count > 0 ? ` (${count})` : ""}
                  </option>
                );
              })}
            </select>
          </div>
        </div>

        {/* High-Contrast Column Group Filter Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-thin whitespace-nowrap py-0.5">
            {COLUMN_GROUP_TABS.map((t) => {
              const isSelected = colGroup === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    setColGroup(t.id);
                    setAnchor(null);
                    setFocusCell(null);
                    setEditingCell(null);
                  }}
                  className={`px-3.5 py-1.5 rounded-lg border text-xs sm:text-[13px] font-bold transition cursor-pointer ${
                    isSelected
                      ? "bg-sky-600 border-sky-600 text-white shadow-sm hover:bg-sky-700 hover:border-sky-700"
                      : "bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-sky-100 hover:border-sky-400 hover:text-sky-900 dark:hover:bg-slate-700 dark:hover:text-white"
                  }`}
                >
                  {t.label}
                </button>
              );
            })}
          </div>

          {editingEnabled && (
            <div className="flex items-center gap-2">
              {selectedCellCount > 1 && (
                <span className="font-mono text-xs font-bold text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-800 px-2.5 py-1 rounded-lg">
                  {selectedCellCount} sel
                </span>
              )}
              {undoStack.length > 0 && (
                <button
                  type="button"
                  onClick={handleUndo}
                  title="Undo (Ctrl+Z)"
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  ↺ Undo
                </button>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Optional Import / Audit History Panel */}
      {showLogs && (
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm space-y-2.5">
          <h3 className="text-sm font-extrabold uppercase tracking-wide text-slate-800 dark:text-slate-100">
            Riwayat Perubahan
          </h3>
          <div className="overflow-x-auto scrollbar-thin rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full min-w-[600px] border-collapse text-left text-xs sm:text-sm">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-bold border-b border-slate-200 dark:border-slate-700">
                  <th className="p-2.5">Waktu</th>
                  <th className="p-2.5">Aksi</th>
                  <th className="p-2.5">File / Periode</th>
                  <th className="p-2.5 text-right">Baris</th>
                  <th className="p-2.5">User</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {(dataset.importLogs ?? []).length === 0 ? (
                  <tr>
                    <td colSpan={5} className="p-4 text-center text-slate-400 font-semibold">
                      Belum ada data
                    </td>
                  </tr>
                ) : (
                  (dataset.importLogs ?? []).map((log) => (
                    <tr key={log.id}>
                      <td className="p-2.5 font-mono text-xs">{new Date(log.created_at).toLocaleString("id-ID")}</td>
                      <td className="p-2.5 font-bold uppercase text-xs text-sky-700 dark:text-sky-300">{log.action}</td>
                      <td className="p-2.5 font-semibold">{log.filename || "-"}</td>
                      <td className="p-2.5 text-right font-mono">{log.monthly_count}</td>
                      <td className="p-2.5">{log.performed_by || "-"}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Main Excel-Style Interactive INPUT DATA Spreadsheet Table */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 sm:p-4 shadow-sm space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm sm:text-base font-extrabold uppercase tracking-wide text-slate-800 dark:text-slate-100">
              INPUT DATA
            </span>
            {realRowCount > 0 && (
              <span className="font-mono text-xs sm:text-sm font-bold text-slate-500 dark:text-slate-400">
                {activeColumnFilterCount > 0
                  ? `(${filteredRealRowCount} / ${realRowCount})`
                  : `(${realRowCount})`}
              </span>
            )}
            {(activeColumnFilterCount > 0 || columnSort !== null) && (
              <button
                type="button"
                onClick={handleResetAllFilters}
                className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border border-sky-500/35 bg-sky-100/85 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300 text-xs font-bold hover:bg-sky-200/80 dark:hover:bg-sky-500/25 transition cursor-pointer"
              >
                <span>
                  {activeColumnFilterCount > 0 ? `Filter (${activeColumnFilterCount})` : "Sort aktif"}
                </span>
                <span>· Reset ✕</span>
              </button>
            )}
            {editingEnabled && (
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-[11px] font-extrabold ${
                  saveStatus === "error"
                    ? "bg-rose-500/15 border-rose-500/35 text-rose-700 dark:text-rose-300"
                    : saveStatus === "saving" || saveStatus === "pending"
                      ? "bg-sky-500/15 border-sky-500/35 text-sky-700 dark:text-sky-300"
                      : "bg-emerald-500/15 border-emerald-500/35 text-emerald-700 dark:text-emerald-300"
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    saveStatus === "error"
                      ? "bg-rose-500"
                      : saveStatus === "saving" || saveStatus === "pending"
                        ? "bg-sky-500 animate-pulse"
                        : "bg-emerald-500"
                  }`}
                />
                {saveStatus === "error"
                  ? "Gagal simpan"
                  : saveStatus === "saving" || saveStatus === "pending"
                    ? "Menyimpan..."
                    : saveStatus === "saved"
                      ? "Tersimpan"
                      : "Auto-save"}
              </span>
            )}
          </div>

          <SpreadsheetFormatBar
            fontSize={fontSize}
            onChangeFontSize={handleChangeFontSize}
            editingEnabled={editingEnabled}
            hasSelection={selectionRange !== null}
            isActiveBold={isActiveBold}
            onApplyFillColor={(hex) => applyStyleToSelection({ bg: hex })}
            onApplyTextColor={(hex) => applyStyleToSelection({ fg: hex })}
            onToggleBold={handleToggleBold}
            onClearFormat={() => applyStyleToSelection(null)}
          />
        </div>

        <div
          className={`overflow-x-auto scrollbar-thin rounded-xl border border-slate-300 dark:border-slate-700 max-h-[72vh] overflow-y-auto ${
            editingEnabled ? "select-none" : ""
          }`}
        >
          <table
            className="isolate w-full border-separate border-spacing-0 text-right font-mono tabular-nums whitespace-nowrap"
            style={{ fontSize: `${fontSize}px`, lineHeight: 1.4 }}
          >
            <thead className="sticky top-0 z-30 font-sans">
              {/* Row 1: Grouped Colored Category Banners */}
              <tr
                className="text-center font-extrabold uppercase tracking-wider"
                style={{ fontSize: `${sizing.bannerFontSize}px` }}
              >
                {headerBannerSpans.map((g) => (
                  <th
                    key={g.key}
                    colSpan={g.colSpan}
                    style={{
                      padding: `${sizing.cellPadY}px ${sizing.cellPadX}px`,
                      ...(g.key === "id"
                        ? {
                            backgroundColor: isDark ? "#0f172a" : "#ffffff",
                            boxShadow: isDark
                              ? "-1px 0 0 #0f172a, 0 1px 0 #334155, 2px 0 5px rgba(0, 0, 0, 0.14)"
                              : "-1px 0 0 #ffffff, 0 1px 0 #cbd5e1, 2px 0 5px rgba(0, 0, 0, 0.08)"
                          }
                        : {})
                    }}
                    className={`${g.className} border-r border-b border-slate-300 dark:border-slate-700`}
                  >
                    {g.title || "\u00A0"}
                  </th>
                ))}
              </tr>

              {/* Row 2: Exact Excel Column Headers with AutoFilter dropdowns */}
              <tr
                className="font-bold text-slate-900 dark:text-slate-100"
                style={{ fontSize: `${sizing.headerFontSize}px` }}
              >
                {visibleColumns.map((col) => {
                  const stickyPos = sizing.stickyLayout[col.id];
                  const stickyLeftPx = stickyPos ? (measuredStickyLeft?.[col.id] ?? stickyPos.left) : 0;
                  const isFiltered = isColumnRuleActive(columnFilters[col.id]);
                  const sortDir = columnSort?.colId === col.id ? columnSort.direction : null;
                  const stickyBorderCol = isDark ? "#334155" : "#cbd5e1";
                  const stickyHeaderShadow = stickyPos
                    ? col.id === "productionBottle"
                      ? `-1px 0 0 ${stickyBorderCol}, 2px 0 5px rgba(0, 0, 0, 0.10)`
                      : col.id !== "year"
                        ? `-1px 0 0 ${stickyBorderCol}`
                        : "-1px 0 0 #fcd34d"
                    : undefined;
                  return (
                    <th
                      key={col.id}
                      ref={
                        stickyPos
                          ? (el) => {
                              stickyThRefs.current[col.id] = el;
                            }
                          : undefined
                      }
                      style={{
                        padding: `${sizing.cellPadY}px ${Math.max(6, sizing.cellPadX - 1)}px`,
                        ...(stickyPos
                          ? {
                              left: `${stickyLeftPx}px`,
                              width: `${stickyPos.width}px`,
                              minWidth: `${stickyPos.width}px`,
                              maxWidth: `${stickyPos.width}px`,
                              ...(stickyHeaderShadow ? { boxShadow: stickyHeaderShadow } : {})
                            }
                          : {
                              minWidth: `${sizing.defaultColMinW}px`,
                              maxWidth: `${sizing.defaultColMaxW}px`
                            })
                      }}
                      className={`${col.headerClass} border-r border-b border-slate-300 dark:border-slate-700 box-border align-middle`}
                    >
                      <div className="flex items-center justify-between gap-1.5 min-w-0">
                        <span
                          className={
                            stickyPos
                              ? "whitespace-nowrap leading-snug flex-1 min-w-0"
                              : "whitespace-normal leading-snug text-center flex-1 min-w-0"
                          }
                        >
                          {stickyPos ? col.label : renderExcelHeaderLabel(col.label)}
                        </span>
                        <ExcelHeaderFilterButton
                          active={isFiltered}
                          sortDirection={sortDir}
                          title={`Filter & Sort "${col.label}"`}
                          onClick={(e) => {
                            const rect = e.currentTarget.getBoundingClientRect();
                            setFilterPopover((prev) =>
                              prev?.colId === col.id
                                ? null
                                : {
                                    colId: col.id,
                                    colLabel: col.label,
                                    colKind: getColFilterKind(col.id),
                                    rect: {
                                      left: rect.left,
                                      right: rect.right,
                                      top: rect.top,
                                      bottom: rect.bottom
                                    }
                                  }
                            );
                          }}
                        />
                      </div>
                    </th>
                  );
                })}
              </tr>
            </thead>

            <tbody className="text-slate-800 dark:text-slate-200">
              {loading ? (
                <tr>
                  <td
                    colSpan={visibleColumns.length}
                    className="p-10 text-center font-sans text-sm font-semibold text-slate-400"
                  >
                    Memuat...
                  </td>
                </tr>
              ) : visibleRows.length === 0 ? (
                <tr>
                  <td
                    colSpan={visibleColumns.length}
                    className="p-10 text-center font-sans text-sm font-semibold text-slate-400"
                  >
                    Belum ada data
                  </td>
                </tr>
              ) : (
                visibleRows.map((row, rIdx) => (
                  <tr
                    key={row.uid}
                    className={
                      row.isAuto
                        ? "bg-white dark:bg-slate-900 text-slate-400 dark:text-slate-500"
                        : row.dirty
                          ? "bg-amber-50/40 dark:bg-amber-950/15"
                          : "hover:bg-sky-50/40 dark:hover:bg-slate-800/40"
                    }
                  >
                    {visibleColumns.map((col, cIdx) => {
                      const isAnchor = editingEnabled && anchor?.r === rIdx && anchor?.c === cIdx;
                      const isEditing = editingEnabled && editingCell?.r === rIdx && editingCell?.c === cIdx;
                      const isInRange =
                        editingEnabled &&
                        selectionRange !== null &&
                        rIdx >= selectionRange.r1 &&
                        rIdx <= selectionRange.r2 &&
                        cIdx >= selectionRange.c1 &&
                        cIdx <= selectionRange.c2;
                      const isInFill =
                        editingEnabled &&
                        fillPreviewRange !== null &&
                        rIdx >= fillPreviewRange.r1 &&
                        rIdx <= fillPreviewRange.r2 &&
                        cIdx >= fillPreviewRange.c1 &&
                        cIdx <= fillPreviewRange.c2 &&
                        !(
                          fillSourceRange &&
                          rIdx >= fillSourceRange.r1 &&
                          rIdx <= fillSourceRange.r2 &&
                          cIdx >= fillSourceRange.c1 &&
                          cIdx <= fillSourceRange.c2
                        );

                      const showFillHandle =
                        editingEnabled &&
                        !isEditing &&
                        selectionRange !== null &&
                        rIdx === selectionRange.r2 &&
                        cIdx === selectionRange.c2;

                      const alignCls =
                        col.align === "center"
                          ? "text-center"
                          : col.align === "left"
                            ? "text-left"
                            : "text-right";

                      const customStyle = row.styles?.[col.id];
                      const stickyPos = sizing.stickyLayout[col.id];
                      const stickyLeftPx = stickyPos ? (measuredStickyLeft?.[col.id] ?? stickyPos.left) : 0;
                      const defaultStickyBg = stickyPos
                        ? col.id === "monthLabel"
                          ? isDark
                            ? "#1e293b"
                            : "#f8fafc"
                          : isDark
                            ? "#0f172a"
                            : "#ffffff"
                        : undefined;
                      const resolvedBg = customStyle?.bg ?? defaultStickyBg;

                      const overlayShadows: string[] = [];
                      // 1px opaque left-seam border shield on sticky cols seals any subpixel gap at 125%/150% DPI
                      if (stickyPos) {
                        const seamColor =
                          col.id === "year"
                            ? (resolvedBg ?? (isDark ? "#0f172a" : "#ffffff"))
                            : isDark
                              ? "#334155"
                              : "#cbd5e1";
                        overlayShadows.push(`-1px 0 0 ${seamColor}`);
                      }
                      if (col.id === "productionBottle") {
                        overlayShadows.push("2px 0 5px rgba(0, 0, 0, 0.08)");
                      }
                      // Crisp Excel-style range outer borders via inset shadows (works cleanly with border-separate)
                      if (isInRange && selectionRange) {
                        if (rIdx === selectionRange.r1) overlayShadows.push("inset 0 2px 0 0 #0284c7");
                        if (rIdx === selectionRange.r2) overlayShadows.push("inset 0 -2px 0 0 #0284c7");
                        if (cIdx === selectionRange.c1) overlayShadows.push("inset 2px 0 0 0 #0284c7");
                        if (cIdx === selectionRange.c2) overlayShadows.push("inset -2px 0 0 0 #0284c7");
                      }
                      if (isInFill) {
                        overlayShadows.push("inset 0 0 0 9999px rgba(14, 165, 233, 0.28)");
                      } else if (isAnchor) {
                        overlayShadows.push("inset 0 0 0 2px #0284c7");
                        overlayShadows.push("inset 0 0 0 9999px rgba(14, 165, 233, 0.16)");
                      } else if (isInRange) {
                        overlayShadows.push("inset 0 0 0 9999px rgba(14, 165, 233, 0.16)");
                      }

                      const tdInlineStyle: React.CSSProperties = {
                        ...(isEditing ? { padding: 0 } : { padding: `${sizing.cellPadY}px ${sizing.cellPadX}px` }),
                        ...(stickyPos
                          ? {
                              left: `${stickyLeftPx}px`,
                              width: `${stickyPos.width}px`,
                              minWidth: `${stickyPos.width}px`,
                              maxWidth: `${stickyPos.width}px`
                            }
                          : { minWidth: `${sizing.defaultColMinW}px` }),
                        ...(resolvedBg ? { backgroundColor: resolvedBg } : {}),
                        ...(customStyle?.fg ? { color: customStyle.fg } : {}),
                        ...(customStyle?.bold ? { fontWeight: 800 } : {}),
                        ...(overlayShadows.length > 0 ? { boxShadow: overlayShadows.join(", ") } : {})
                      };

                      const useClassSelectionBg = !customStyle?.bg;
                      const cellZCls = stickyPos
                        ? isEditing
                          ? "z-[26]"
                          : isAnchor || showFillHandle
                            ? "z-[25]"
                            : "z-20"
                        : isEditing
                          ? "z-[6]"
                          : isAnchor || showFillHandle
                            ? "z-[5]"
                            : "";

                      return (
                        <td
                          key={col.id}
                          style={tdInlineStyle}
                          onMouseDown={(e) => {
                            if (!editingEnabled || isEditing || e.button !== 0) return;
                            e.preventDefault();
                            setContextMenu(null);
                            if (editingCell) {
                              skipBlurRef.current = true;
                              commitInlineEditor(editingCell, draftInput);
                            }
                            if (e.shiftKey && anchor) {
                              setFocusCell({ r: rIdx, c: cIdx });
                            } else {
                              setAnchor({ r: rIdx, c: cIdx });
                              setFocusCell({ r: rIdx, c: cIdx });
                              setIsSelectingRange(true);
                            }
                            focusProxy();
                          }}
                          onContextMenu={(e) => {
                            if (!editingEnabled || isEditing) return;
                            e.preventDefault();
                            let activeRange = selectionRange;
                            const inside =
                              activeRange !== null &&
                              rIdx >= activeRange.r1 &&
                              rIdx <= activeRange.r2 &&
                              cIdx >= activeRange.c1 &&
                              cIdx <= activeRange.c2;
                            if (!inside) {
                              setAnchor({ r: rIdx, c: cIdx });
                              setFocusCell({ r: rIdx, c: cIdx });
                              activeRange = { r1: rIdx, r2: rIdx, c1: cIdx, c2: cIdx };
                            }
                            let deletable = 0;
                            for (let rr = activeRange!.r1; rr <= activeRange!.r2; rr++) {
                              if (visibleRows[rr] && !visibleRows[rr].isAuto) deletable++;
                            }
                            setContextMenu({
                              x: e.clientX,
                              y: e.clientY,
                              canDeleteRows: deletable > 0,
                              rowCount: deletable
                            });
                          }}
                          onMouseEnter={() => {
                            if (!editingEnabled) return;
                            if (fillSourceRange) {
                              setFillTarget({ r: rIdx, c: cIdx });
                            } else if (isSelectingRange) {
                              setFocusCell({ r: rIdx, c: cIdx });
                            }
                          }}
                          onDoubleClick={() => {
                            if (!editingEnabled || !col.editable) return;
                            startEditingCell({ r: rIdx, c: cIdx });
                          }}
                          className={`${stickyPos ? "sticky" : "relative"} ${cellZCls} box-border border-r border-b border-slate-300/85 dark:border-slate-700 ${col.stickyLeftClass ?? ""} ${alignCls} ${
                            row.isAuto && col.group !== "id" ? "" : (col.cellClass ?? "")
                          } ${editingEnabled ? "cursor-cell" : ""} ${
                            isInFill
                              ? `${useClassSelectionBg ? "!bg-sky-200/70 dark:!bg-sky-800/50" : ""} outline-dashed outline-1 outline-sky-600 -outline-offset-1`
                              : isAnchor
                                ? useClassSelectionBg && !stickyPos
                                  ? "!bg-sky-100/85 dark:!bg-sky-900/45"
                                  : ""
                                : isInRange && useClassSelectionBg && !stickyPos
                                  ? "!bg-sky-100/60 dark:!bg-sky-900/30"
                                  : ""
                          }`}
                        >
                          {isEditing ? (
                            <input
                              ref={editorInputRef}
                              type="text"
                              value={draftInput}
                              onChange={(e) => setDraftInput(e.target.value)}
                              onPaste={(e) => {
                                const matrix = extractClipboardMatrix(e.clipboardData);
                                if (matrix.length > 1 || (matrix[0]?.length ?? 0) > 1) {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  skipBlurRef.current = true;
                                  setEditingCell(null);
                                  applyPastedMatrix(matrix, { r: rIdx, c: cIdx });
                                  focusProxy();
                                }
                              }}
                              onBlur={() => {
                                if (skipBlurRef.current) {
                                  skipBlurRef.current = false;
                                  return;
                                }
                                commitInlineEditor({ r: rIdx, c: cIdx }, draftInput);
                              }}
                              onKeyDown={(e) => {
                                e.stopPropagation();
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  skipBlurRef.current = true;
                                  commitInlineEditor({ r: rIdx, c: cIdx }, draftInput);
                                  const nextR = Math.max(
                                    0,
                                    Math.min(visibleRows.length - 1, rIdx + (e.shiftKey ? -1 : 1))
                                  );
                                  setAnchor({ r: nextR, c: cIdx });
                                  setFocusCell({ r: nextR, c: cIdx });
                                  focusProxy();
                                } else if (e.key === "Tab") {
                                  e.preventDefault();
                                  skipBlurRef.current = true;
                                  commitInlineEditor({ r: rIdx, c: cIdx }, draftInput);
                                  const nextC = Math.max(
                                    0,
                                    Math.min(visibleColumns.length - 1, cIdx + (e.shiftKey ? -1 : 1))
                                  );
                                  setAnchor({ r: rIdx, c: nextC });
                                  setFocusCell({ r: rIdx, c: nextC });
                                  focusProxy();
                                } else if (e.key === "Escape") {
                                  e.preventDefault();
                                  skipBlurRef.current = true;
                                  setEditingCell(null);
                                  focusProxy();
                                }
                              }}
                              style={{
                                fontSize: `${fontSize}px`,
                                padding: `${Math.max(4, sizing.cellPadY - 1)}px ${Math.max(6, sizing.cellPadX - 1)}px`,
                                minWidth: `${Math.round(76 * sizing.scale)}px`
                              }}
                              className={`w-full h-full font-mono font-bold bg-white dark:bg-slate-800 text-slate-900 dark:text-white ring-2 ring-inset ring-sky-600 focus:outline-none select-text ${alignCls}`}
                            />
                          ) : (
                            <>
                              {cIdx === 0 && !row.isAuto && row.dirty && (
                                <span
                                  title="Belum disimpan"
                                  className="inline-block w-1.5 h-1.5 rounded-full bg-amber-500 mr-1 align-middle"
                                />
                              )}
                              <span
                                className={
                                  row.isAuto && col.group === "id" && !customStyle?.fg
                                    ? "text-slate-500 dark:text-slate-400"
                                    : ""
                                }
                              >
                                {formatDisplayCell(row, col)}
                              </span>
                            </>
                          )}

                          {/* Excel-style Bottom-Right Drag Fill Handle (single & multi-cell) */}
                          {showFillHandle && selectionRange && (
                            <span
                              onMouseDown={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                setFillSourceRange(selectionRange);
                                setFillTarget({ r: rIdx, c: cIdx });
                              }}
                              onDoubleClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                handleAutoFillDownToEnd(selectionRange);
                              }}
                              style={{
                                width: `${sizing.handleSize}px`,
                                height: `${sizing.handleSize}px`,
                                right: `${-Math.floor(sizing.handleSize / 2)}px`,
                                bottom: `${-Math.floor(sizing.handleSize / 2)}px`
                              }}
                              className="absolute z-[2] bg-sky-600 border border-white rounded-[1px] cursor-crosshair shadow-sm hover:scale-125 transition-transform"
                            />
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <SpreadsheetContextMenu
        menu={contextMenu}
        onClose={() => setContextMenu(null)}
        onClearValues={clearSelectedValues}
        onClearFormat={() => applyStyleToSelection(null)}
        onDeleteRows={deleteSelectedRows}
      />

      <ExcelColumnFilterPopover
        anchor={filterPopover}
        cellInfos={popoverCellInfos}
        currentRule={filterPopover ? columnFilters[filterPopover.colId] : undefined}
        currentSort={columnSort}
        onApplyRule={handleApplyColumnFilter}
        onApplySort={handleApplyColumnSort}
        onClose={() => setFilterPopover(null)}
      />

      <BigDataUnlockModal
        open={unlockModalOpen}
        onClose={() => setUnlockModalOpen(false)}
        onUnlocked={(actor) => {
          unlockEditing(actor);
        }}
      />
    </div>
  );
}
