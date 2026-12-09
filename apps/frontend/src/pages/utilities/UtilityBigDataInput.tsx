import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { PageHeader } from "../../components/ui/PageHeader";
import { BigDataUnlockModal } from "../../components/big-data/BigDataModals";
import { BigDataSubNav } from "../../components/big-data/BigDataSubNav";
import {
  downloadStyledBigDataExcelApi,
  EMPTY_BIG_DATA_DATASET,
  fetchBigDataDashboardApi,
  importBigDataToApi,
  MONTH_NAMES_EN,
  parseBigDataExcelFile,
  saveMonthlyBatchBigDataApi,
  type BigDataDataset,
  type BigDataExtraFields,
  type BigDataMonthlyRow
} from "../../data/bigDataDashboard1";
import { useAuthStore } from "../../store/auth.store";
import { useBigDataEditStore } from "../../store/bigDataEdit.store";
import { isSeniorUnitHeadOrAdmin } from "../../utils/roles";

type ColumnGroupKey = "all" | "pln" | "pv" | "gas" | "water" | "index_gj" | "cost_co2";

const COLUMN_GROUP_TABS: Array<{ id: ColumnGroupKey; label: string }> = [
  { id: "all", label: "Semua Kolom (Excel)" },
  { id: "pln", label: "Electricity PLN" },
  { id: "pv", label: "Electricity PV" },
  { id: "gas", label: "Natural Gas" },
  { id: "water", label: "Water (Deepwell)" },
  { id: "index_gj", label: "Index & GJ" },
  { id: "cost_co2", label: "Cost & Ton CO₂e" }
];

interface GridRow {
  uid: string;
  origKey: string | null; // "YYYY-M" if loaded from DB, null if newly added
  dirty: boolean;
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

type ColDef = {
  id: string;
  label: string;
  group: "id" | "pln" | "pv" | "tot_elec" | "gas" | "water" | "index" | "gj" | "cost" | "co2";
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

function parseCellNumber(raw: string): number | null {
  const s = raw.trim();
  if (!s || s === "-") return null;
  const cleaned = s.replace(/rp|idr|usd|\s/gi, "").replace(/,/g, "");
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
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
    notes: m.notes ?? null
  };
}

function createBlankGridRow(year: number, monthIndex: number, seq: number): GridRow {
  return {
    uid: `new_${year}_${monthIndex}_${seq}`,
    origKey: null,
    dirty: true,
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
    notes: null
  };
}

function cloneGridRows(rows: GridRow[]): GridRow[] {
  return rows.map((r) => ({ ...r, extra: { ...r.extra } }));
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
  const next: GridRow = { ...row, extra: { ...row.extra }, dirty: true };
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
    }
  }

  // Auto-formula cascade for NATURAL GAS
  if (
    field === "gasMmbtuPgn" ||
    field === "gasMmbtuCng" ||
    field === "penaltyMmbtuPgn" ||
    field === "costUsdMmbtuPgn" ||
    field === "costUsdPenaltyPgn" ||
    field === "costUsdMmbtuCng"
  ) {
    const hasUsdTarif =
      ex.costUsdMmbtuPgn != null || ex.costUsdPenaltyPgn != null || ex.costUsdMmbtuCng != null;
    const hasGasVol =
      next.gasMmbtuPgn != null || ex.penaltyMmbtuPgn != null || next.gasMmbtuCng != null;
    if (hasUsdTarif && hasGasVol) {
      ex.gasCostUsd = +(
        (next.gasMmbtuPgn ?? 0) * (ex.costUsdMmbtuPgn ?? 0) +
        (ex.penaltyMmbtuPgn ?? 0) * (ex.costUsdPenaltyPgn ?? 0) +
        (next.gasMmbtuCng ?? 0) * (ex.costUsdMmbtuCng ?? 0)
      ).toFixed(2);
    }
  }
  if (
    field === "gasMmbtuPgn" ||
    field === "gasMmbtuCng" ||
    field === "penaltyMmbtuPgn" ||
    field === "costUsdMmbtuPgn" ||
    field === "costUsdPenaltyPgn" ||
    field === "costUsdMmbtuCng" ||
    field === "gasCostUsd" ||
    field === "exchangeRateUsdToIdr"
  ) {
    if (ex.gasCostUsd != null && ex.exchangeRateUsdToIdr != null) {
      next.gasCostIdr = Math.round(ex.gasCostUsd * ex.exchangeRateUsdToIdr);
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

  // Auto-formula cascade for CO2 & PV Saving
  const fEmElec = ex.factorEmisiElectricity ?? 0.00087;
  const fEmGas = ex.factorEmisiGas ?? 0.0561;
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
      next.tonCo2 = +((next.plnKwh ?? 0) * fEmElec + (totGas ?? 0) * fEmGas).toFixed(2);
    } else {
      next.tonCo2 = null;
    }
  }
  if (field === "pvPoi1Kwh" || field === "pvPoi2Kwh" || field === "pvKwh" || field === "factorEmisiElectricity") {
    ex.reduceTonCo2 = next.pvKwh != null ? +(next.pvKwh * fEmElec).toFixed(2) : null;
  }
  if (field === "pvPoi1Kwh" || field === "pvPoi2Kwh" || field === "pvKwh" || field === "tarifSavingPv") {
    if (next.pvKwh != null && ex.tarifSavingPv != null) {
      next.estimatedSavingCostIdr = Math.round(next.pvKwh * ex.tarifSavingPv);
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
      ? +((r.gasMmbtuPgn ?? 0) + (r.gasMmbtuCng ?? 0)).toFixed(2)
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
  const fEmGas = r.extra.factorEmisiGas ?? 0.0561;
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

const ALL_COLUMNS: ColDef[] = [
  // Identitas & Produksi (4 sticky left cols)
  {
    id: "year", label: "Year", group: "id", field: "year", editable: true, isInteger: true,
    align: "center", minWidthClass: "min-w-[66px]", stickyLeftClass: "sticky left-0 z-10",
    headerClass: "sticky left-0 z-30 min-w-[66px] bg-amber-300 text-slate-950 text-center",
    cellClass: "bg-white dark:bg-slate-900 font-extrabold"
  },
  {
    id: "monthIndex", label: "No", group: "id", field: "monthIndex", editable: true, isInteger: true,
    align: "center", minWidthClass: "min-w-[48px]", stickyLeftClass: "sticky left-[66px] z-10",
    headerClass: "sticky left-[66px] z-30 min-w-[48px] bg-amber-300 text-slate-950 text-center",
    cellClass: "bg-white dark:bg-slate-900 font-semibold"
  },
  {
    id: "monthLabel", label: "Month", group: "id", editable: false,
    align: "left", minWidthClass: "min-w-[92px]", stickyLeftClass: "sticky left-[114px] z-10",
    headerClass: "sticky left-[114px] z-30 min-w-[92px] bg-amber-300 text-slate-950 text-left",
    cellClass: "bg-slate-50/90 dark:bg-slate-900 font-sans font-semibold",
    compute: (r) => MONTH_NAMES_EN[r.monthIndex - 1] ?? `Month ${r.monthIndex}`
  },
  {
    id: "productionBottle", label: "Production_Bottle", group: "id", field: "productionBottle", editable: true, isInteger: true,
    align: "right", minWidthClass: "min-w-[122px]", stickyLeftClass: "sticky left-[206px] z-10 shadow-[2px_0_4px_rgba(0,0,0,0.08)]",
    headerClass: "sticky left-[206px] z-30 min-w-[122px] bg-amber-300 text-slate-950 text-right shadow-[2px_0_4px_rgba(0,0,0,0.08)]",
    cellClass: "bg-white dark:bg-slate-900 font-bold"
  },
  // ELECTRICITY PLN (12)
  { id: "plnLwbpKwh", label: "LWBP_kWh", group: "pln", field: "plnLwbpKwh", editable: true, isInteger: true, headerClass: "bg-sky-100 dark:bg-sky-950" },
  { id: "plnWbpKwh", label: "WBP_kWh", group: "pln", field: "plnWbpKwh", editable: true, isInteger: true, headerClass: "bg-sky-100 dark:bg-sky-950" },
  { id: "plnKwh", label: "PLN_Total_kWh", group: "pln", field: "plnKwh", editable: true, isInteger: true, headerClass: "bg-red-600 text-white", cellClass: "font-bold bg-rose-50/50 dark:bg-rose-950/20" },
  { id: "pfPenaltyKvarh", label: "PF_Penalty_kVArh", group: "pln", field: "pfPenaltyKvarh", editable: true, isInteger: true, dashZero: true, headerClass: "bg-sky-100 dark:bg-sky-950" },
  { id: "tarifLwbp", label: "Tarif_LWBP", group: "pln", field: "tarifLwbp", editable: true, decimals: 2, headerClass: "bg-sky-50 dark:bg-slate-800", cellClass: "text-rose-600 dark:text-rose-400" },
  { id: "tarifWbp", label: "Tarif_WBP", group: "pln", field: "tarifWbp", editable: true, decimals: 2, headerClass: "bg-sky-50 dark:bg-slate-800", cellClass: "text-rose-600 dark:text-rose-400" },
  { id: "tarifKvarh", label: "Tarif_kVArh", group: "pln", field: "tarifKvarh", editable: true, decimals: 2, headerClass: "bg-sky-50 dark:bg-slate-800", cellClass: "text-rose-600 dark:text-rose-400" },
  { id: "costLwbp", label: "Cost_LWBP", group: "pln", field: "costLwbp", editable: true, isInteger: true, headerClass: "bg-sky-100 dark:bg-sky-950" },
  { id: "costWbp", label: "Cost_WBP", group: "pln", field: "costWbp", editable: true, isInteger: true, headerClass: "bg-sky-100 dark:bg-sky-950" },
  { id: "costPf", label: "Cost_PF", group: "pln", field: "costPf", editable: true, isInteger: true, dashZero: true, headerClass: "bg-sky-100 dark:bg-sky-950" },
  { id: "pajakPln", label: "Pajak_PPJ", group: "pln", field: "pajakPln", editable: true, isInteger: true, headerClass: "bg-sky-100 dark:bg-sky-950" },
  { id: "plnCostIdr", label: "PLN_Cost_IDR", group: "pln", field: "plnCostIdr", editable: true, isInteger: true, headerClass: "bg-red-600 text-white", cellClass: "font-bold bg-rose-50/50 dark:bg-rose-950/20" },
  // ELECTRICITY PV (10)
  { id: "pvPoi1Kwh", label: "PV_POI1_kWh", group: "pv", field: "pvPoi1Kwh", editable: true, isInteger: true, dashZero: true, headerClass: "bg-blue-100 dark:bg-blue-950" },
  { id: "pvPoi2Kwh", label: "PV_POI2_kWh", group: "pv", field: "pvPoi2Kwh", editable: true, isInteger: true, dashZero: true, headerClass: "bg-blue-100 dark:bg-blue-950" },
  { id: "pvKwh", label: "PV_Total_kWh", group: "pv", field: "pvKwh", editable: true, isInteger: true, dashZero: true, headerClass: "bg-red-600 text-white", cellClass: "font-bold bg-rose-50/50 dark:bg-rose-950/20" },
  { id: "pvUsageHours", label: "Lama (Jam)", group: "pv", field: "pvUsageHours", editable: true, decimals: 1, dashZero: true, headerClass: "bg-lime-300 text-slate-950" },
  { id: "tarifPv", label: "Tarif_PV", group: "pv", field: "tarifPv", editable: true, isInteger: true, headerClass: "bg-blue-50 dark:bg-slate-800", cellClass: "text-rose-600 dark:text-rose-400" },
  { id: "costPvPoi1", label: "Cost_PV_POI1", group: "pv", field: "costPvPoi1", editable: true, isInteger: true, dashZero: true, headerClass: "bg-blue-100 dark:bg-blue-950" },
  { id: "costPvPoi2", label: "Cost_PV_POI2", group: "pv", field: "costPvPoi2", editable: true, isInteger: true, dashZero: true, headerClass: "bg-blue-100 dark:bg-blue-950" },
  { id: "totalPvCostBeforeTax", label: "Total_PV_Cost", group: "pv", field: "totalPvCostBeforeTax", editable: true, isInteger: true, dashZero: true, headerClass: "bg-blue-100 dark:bg-blue-950" },
  { id: "pvTaxIdr", label: "pph 2%", group: "pv", field: "pvTaxIdr", editable: true, isInteger: true, dashZero: true, headerClass: "bg-blue-100 dark:bg-blue-950" },
  { id: "pvCostIdr", label: "PV_Cost_IDR", group: "pv", field: "pvCostIdr", editable: true, isInteger: true, dashZero: true, headerClass: "bg-red-600 text-white", cellClass: "font-bold bg-rose-50/50 dark:bg-rose-950/20" },
  // TOTAL LISTRIK (2 auto-formula)
  { id: "totalKwh", label: "Total_kWh", group: "tot_elec", editable: false, isInteger: true, headerClass: "bg-amber-700 text-white", cellClass: "font-bold bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => derivedMetrics(r).totKwh },
  { id: "elecTotalCost", label: "Electricity_Total_Cost", group: "tot_elec", editable: false, isInteger: true, headerClass: "bg-sky-700 text-white", cellClass: "font-bold bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => derivedMetrics(r).elecCost },
  // NATURAL GAS (10)
  { id: "gasMmbtuPgn", label: "Gas_MMBTu_PGN", group: "gas", field: "gasMmbtuPgn", editable: true, decimals: 2, headerClass: "bg-amber-100 dark:bg-amber-950" },
  { id: "gasMmbtuCng", label: "Gas_MMBTu_CNG", group: "gas", field: "gasMmbtuCng", editable: true, decimals: 2, dashZero: true, headerClass: "bg-amber-100 dark:bg-amber-950" },
  { id: "gasTotalMmbtu", label: "Gas_Total_MMBTu", group: "gas", editable: false, decimals: 2, headerClass: "bg-red-600 text-white", cellClass: "font-bold bg-rose-50/50 dark:bg-rose-950/20", compute: (r) => derivedMetrics(r).totGas },
  { id: "penaltyMmbtuPgn", label: "Penalty_PGN", group: "gas", field: "penaltyMmbtuPgn", editable: true, decimals: 2, dashZero: true, headerClass: "bg-amber-100 dark:bg-amber-950" },
  { id: "costUsdMmbtuPgn", label: "Cost_$_PGN", group: "gas", field: "costUsdMmbtuPgn", editable: true, decimals: 2, headerClass: "bg-amber-50 dark:bg-slate-800" },
  { id: "costUsdPenaltyPgn", label: "Cost_$_Pen", group: "gas", field: "costUsdPenaltyPgn", editable: true, decimals: 2, dashZero: true, headerClass: "bg-amber-50 dark:bg-slate-800" },
  { id: "costUsdMmbtuCng", label: "Cost_$_CNG", group: "gas", field: "costUsdMmbtuCng", editable: true, decimals: 2, dashZero: true, headerClass: "bg-amber-50 dark:bg-slate-800" },
  { id: "gasCostUsd", label: "Gas_Cost_$", group: "gas", field: "gasCostUsd", editable: true, decimals: 2, headerClass: "bg-amber-100 dark:bg-amber-950" },
  { id: "gasCostIdr", label: "Gas_Cost_IDR", group: "gas", field: "gasCostIdr", editable: true, isInteger: true, headerClass: "bg-red-600 text-white", cellClass: "font-bold bg-rose-50/50 dark:bg-rose-950/20" },
  { id: "exchangeRateUsdToIdr", label: "Kurs_USD_IDR", group: "gas", field: "exchangeRateUsdToIdr", editable: true, isInteger: true, headerClass: "bg-amber-100 dark:bg-amber-950" },
  // WATER DEEPWELL (10)
  { id: "waterM3Dw1", label: "Water_m3_DW1", group: "water", field: "waterM3Dw1", editable: true, isInteger: true, dashZero: true, headerClass: "bg-emerald-100 dark:bg-emerald-950" },
  { id: "waterM3Dw2", label: "Water_m3_DW2", group: "water", field: "waterM3Dw2", editable: true, isInteger: true, dashZero: true, headerClass: "bg-emerald-100 dark:bg-emerald-950" },
  { id: "waterM3Dw3", label: "Water_m3_DW3", group: "water", field: "waterM3Dw3", editable: true, isInteger: true, dashZero: true, headerClass: "bg-emerald-100 dark:bg-emerald-950" },
  { id: "waterM3Dw4", label: "Water_m3_DW4", group: "water", field: "waterM3Dw4", editable: true, isInteger: true, dashZero: true, headerClass: "bg-emerald-100 dark:bg-emerald-950" },
  { id: "waterM3", label: "Water_Total_m3", group: "water", field: "waterM3", editable: true, isInteger: true, headerClass: "bg-red-600 text-white", cellClass: "font-bold bg-rose-50/50 dark:bg-rose-950/20" },
  { id: "costDw1", label: "Cost_DW1", group: "water", field: "costDw1", editable: true, isInteger: true, dashZero: true, headerClass: "bg-emerald-100 dark:bg-emerald-950" },
  { id: "costDw2", label: "Cost_DW2", group: "water", field: "costDw2", editable: true, isInteger: true, dashZero: true, headerClass: "bg-emerald-100 dark:bg-emerald-950" },
  { id: "costDw3", label: "Cost_DW3", group: "water", field: "costDw3", editable: true, isInteger: true, dashZero: true, headerClass: "bg-emerald-100 dark:bg-emerald-950" },
  { id: "costDw4", label: "Cost_DW4", group: "water", field: "costDw4", editable: true, isInteger: true, dashZero: true, headerClass: "bg-emerald-100 dark:bg-emerald-950" },
  { id: "waterCostIdr", label: "Water_Cost_IDR", group: "water", field: "waterCostIdr", editable: true, isInteger: true, headerClass: "bg-red-600 text-white", cellClass: "font-bold bg-rose-50/50 dark:bg-rose-950/20" },
  // INDEX (3 auto-formula)
  { id: "idxKwh", label: "Idx_kWh/Btl", group: "index", editable: false, decimals: 3, headerClass: "bg-sky-200 text-slate-900", cellClass: "bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => { const d = derivedMetrics(r); return d.totKwh != null && d.b > 0 ? d.totKwh / d.b : null; } },
  { id: "idxMmbtu", label: "Idx_MMBTu/Btl", group: "index", editable: false, decimals: 5, headerClass: "bg-amber-200 text-slate-900", cellClass: "bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => { const d = derivedMetrics(r); return d.totGas != null && d.b > 0 ? d.totGas / d.b : null; } },
  { id: "idxM3", label: "Idx_m3/Btl", group: "index", editable: false, decimals: 5, headerClass: "bg-emerald-200 text-slate-900", cellClass: "bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => { const d = derivedMetrics(r); return d.totWater != null && d.b > 0 ? d.totWater / d.b : null; } },
  // GJ (7)
  { id: "faktorElectricityGj", label: "Fak_Elec_GJ", group: "gj", field: "faktorElectricityGj", editable: true, decimals: 4, headerClass: "bg-slate-100 dark:bg-slate-800", cellClass: "text-rose-600 dark:text-rose-400" },
  { id: "gjElec", label: "GJ_Elec", group: "gj", editable: false, decimals: 2, headerClass: "bg-sky-500 text-white", cellClass: "bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => derivedMetrics(r).gjElec },
  { id: "factorGasGj", label: "Fak_Gas_GJ", group: "gj", field: "factorGasGj", editable: true, decimals: 6, headerClass: "bg-slate-100 dark:bg-slate-800", cellClass: "text-rose-600 dark:text-rose-400" },
  { id: "gjGas", label: "GJ_Gas", group: "gj", editable: false, decimals: 2, headerClass: "bg-amber-300 text-slate-950", cellClass: "bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => derivedMetrics(r).gjGas },
  { id: "gjTot", label: "GJ_Total", group: "gj", editable: false, decimals: 2, headerClass: "bg-red-600 text-white", cellClass: "font-bold bg-rose-50/50 dark:bg-rose-950/20", compute: (r) => derivedMetrics(r).gjTot },
  { id: "gjPerBtl", label: "GJ/Bottle", group: "gj", editable: false, decimals: 5, headerClass: "bg-slate-100 dark:bg-slate-800", cellClass: "bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => { const d = derivedMetrics(r); return d.gjTot != null && d.b > 0 ? d.gjTot / d.b : null; } },
  { id: "gjPerM", label: "GJ/Juta_Btl", group: "gj", editable: false, decimals: 2, headerClass: "bg-slate-100 dark:bg-slate-800", cellClass: "bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => { const d = derivedMetrics(r); return d.gjTot != null && d.b > 0 ? (d.gjTot / d.b) * 1e6 : null; } },
  // COST (5 auto-formula)
  { id: "costElecBtl", label: "Cost_Elec/Btl", group: "cost", editable: false, decimals: 2, headerClass: "bg-sky-300 text-slate-950", cellClass: "bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => { const d = derivedMetrics(r); return d.elecCost != null && d.b > 0 ? d.elecCost / d.b : null; } },
  { id: "costGasBtl", label: "Cost_Gas/Btl", group: "cost", editable: false, decimals: 2, headerClass: "bg-amber-200 text-slate-950", cellClass: "bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => { const d = derivedMetrics(r); return r.gasCostIdr != null && d.b > 0 ? r.gasCostIdr / d.b : null; } },
  { id: "costWaterBtl", label: "Cost_Water/Btl", group: "cost", editable: false, decimals: 2, headerClass: "bg-emerald-300 text-slate-950", cellClass: "bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => { const d = derivedMetrics(r); return r.waterCostIdr != null && d.b > 0 ? r.waterCostIdr / d.b : null; } },
  { id: "costTotBtl", label: "Cost_Total/Btl", group: "cost", editable: false, decimals: 2, headerClass: "bg-sky-200 text-slate-950", cellClass: "font-bold bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => { const d = derivedMetrics(r); return d.totCost != null && d.b > 0 ? d.totCost / d.b : null; } },
  { id: "totCostIdr", label: "Total_Cost_IDR", group: "cost", editable: false, isInteger: true, headerClass: "bg-red-600 text-white", cellClass: "font-bold bg-rose-50/50 dark:bg-rose-950/20", compute: (r) => derivedMetrics(r).totCost },
  // CO2 & PV SAVING (8)
  { id: "factorEmisiElectricity", label: "Fak_Em_Elec", group: "co2", field: "factorEmisiElectricity", editable: true, decimals: 5, headerClass: "bg-sky-100 dark:bg-slate-800", cellClass: "text-rose-600 dark:text-rose-400" },
  { id: "co2Elec", label: "tCO₂e_Elec", group: "co2", editable: false, decimals: 2, headerClass: "bg-sky-400 text-slate-950", cellClass: "bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => derivedMetrics(r).co2Elec },
  { id: "factorEmisiGas", label: "Fak_Em_Gas", group: "co2", field: "factorEmisiGas", editable: true, decimals: 4, headerClass: "bg-amber-100 dark:bg-slate-800", cellClass: "text-rose-600 dark:text-rose-400" },
  { id: "co2Gas", label: "tCO₂e_Gas", group: "co2", editable: false, decimals: 2, headerClass: "bg-amber-300 text-slate-950", cellClass: "bg-slate-50/80 dark:bg-slate-800/40", compute: (r) => derivedMetrics(r).co2Gas },
  { id: "tonCo2", label: "Total_tCO2e", group: "co2", field: "tonCo2", editable: true, decimals: 2, headerClass: "bg-red-600 text-white", cellClass: "font-bold bg-rose-50/50 dark:bg-rose-950/20" },
  { id: "reduceTonCo2", label: "Reduce_tCO₂", group: "co2", field: "reduceTonCo2", editable: true, decimals: 2, dashZero: true, headerClass: "bg-slate-200 text-slate-900" },
  { id: "tarifSavingPv", label: "Tarif_Sav_PV", group: "co2", field: "tarifSavingPv", editable: true, decimals: 2, headerClass: "bg-slate-100 dark:bg-slate-800", cellClass: "text-rose-600 dark:text-rose-400" },
  { id: "estimatedSavingCostIdr", label: "Est_Saving_PV", group: "co2", field: "estimatedSavingCostIdr", editable: true, isInteger: true, dashZero: true, headerClass: "bg-sky-500 text-white" }
];

const GROUP_BANNERS: Record<ColDef["group"], { title: string; className: string }> = {
  id: { title: "Identitas & Produksi", className: "sticky left-0 z-30 bg-amber-400 text-slate-950" },
  pln: { title: "ELECTRICITY PLN", className: "bg-sky-700 text-white" },
  pv: { title: "ELECTRICITY PV (SOLAR)", className: "bg-blue-800 text-white" },
  tot_elec: { title: "TOTAL LISTRIK", className: "bg-indigo-800 text-white" },
  gas: { title: "NATURAL GAS", className: "bg-amber-600 text-white" },
  water: { title: "WATER (DEEPWELL)", className: "bg-emerald-700 text-white" },
  index: { title: "INDEX", className: "bg-slate-500 text-white" },
  gj: { title: "GJ (ENERGI)", className: "bg-cyan-700 text-white" },
  cost: { title: "COST", className: "bg-amber-200 text-slate-900" },
  co2: { title: "Ton CO₂e & PV Saving", className: "bg-emerald-200 text-slate-900" }
};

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

export default function UtilityBigDataInput() {
  const role = useAuthStore((s) => s.user?.role ?? "user");
  const canAccess = isSeniorUnitHeadOrAdmin(role);

  const editingEnabled = useBigDataEditStore((s) => s.editingEnabled);
  const unlockEditing = useBigDataEditStore((s) => s.unlock);
  const lockEditing = useBigDataEditStore((s) => s.lock);
  const setMonthlyDraft = useBigDataEditStore((s) => s.setMonthlyDraft);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const gridContainerRef = useRef<HTMLDivElement | null>(null);
  const editorInputRef = useRef<HTMLInputElement | null>(null);
  const seqRef = useRef(1);

  const [dataset, setDataset] = useState<BigDataDataset>(EMPTY_BIG_DATA_DATASET);
  const [gridRows, setGridRows] = useState<GridRow[]>([]);
  const [deletedKeys, setDeletedKeys] = useState<Array<{ year: number; month: number }>>([]);
  const [undoStack, setUndoStack] = useState<GridRow[][]>([]);

  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [importing, setImporting] = useState<boolean>(false);
  const [exporting, setExporting] = useState<boolean>(false);
  const [unlockModalOpen, setUnlockModalOpen] = useState<boolean>(false);
  const [filterYear, setFilterYear] = useState<string>("all");
  const [colGroup, setColGroup] = useState<ColumnGroupKey>("all");
  const [addYearInput, setAddYearInput] = useState<number>(() => new Date().getFullYear());
  const [showLogs, setShowLogs] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // Excel-like selection, range drag, fill-handle drag, inline editor state
  const [anchor, setAnchor] = useState<CellCoord | null>(null);
  const [focusCell, setFocusCell] = useState<CellCoord | null>(null);
  const [editingCell, setEditingCell] = useState<CellCoord | null>(null);
  const [draftInput, setDraftInput] = useState<string>("");
  const [isSelectingRange, setIsSelectingRange] = useState(false);
  const [fillSource, setFillSource] = useState<CellCoord | null>(null);
  const [fillTarget, setFillTarget] = useState<CellCoord | null>(null);

  const hydrateFromServer = useCallback(
    (serverData: BigDataDataset, preserveActiveDraft = false) => {
      setDataset(serverData);
      const savedDraft = preserveActiveDraft ? useBigDataEditStore.getState().monthlyDraft : null;
      if (preserveActiveDraft && useBigDataEditStore.getState().editingEnabled && savedDraft) {
        setGridRows(savedDraft.rows as GridRow[]);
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
    if (!canAccess) return;
    let active = true;
    setLoading(true);
    fetchBigDataDashboardApi()
      .then((serverData) => {
        if (active) hydrateFromServer(serverData, true);
      })
      .catch((err: any) => {
        if (!active) return;
        hydrateFromServer(EMPTY_BIG_DATA_DATASET, true);
        setFeedback({
          type: "error",
          text: err?.message || "Gagal memuat data dari database PostgreSQL."
        });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [canAccess, hydrateFromServer]);

  const dirtyCount = useMemo(
    () => gridRows.filter((r) => r.dirty).length + deletedKeys.length,
    [gridRows, deletedKeys]
  );

  // Keep unsaved inline edits alive when switching between /big-data* tabs while unlocked
  useEffect(() => {
    if (!editingEnabled || loading) return;
    if (dirtyCount > 0) {
      setMonthlyDraft({ rows: gridRows, deletedKeys });
    } else {
      setMonthlyDraft(null);
    }
  }, [editingEnabled, loading, dirtyCount, gridRows, deletedKeys, setMonthlyDraft]);

  // Warn before closing/reloading browser tab with unsaved edits
  useEffect(() => {
    if (!editingEnabled || dirtyCount === 0) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [editingEnabled, dirtyCount]);

  // Clear selection/editor when edit mode gets locked
  useEffect(() => {
    if (!editingEnabled) {
      setEditingCell(null);
      setAnchor(null);
      setFocusCell(null);
      setFillSource(null);
      setFillTarget(null);
    }
  }, [editingEnabled]);

  useEffect(() => {
    if (editingCell && editorInputRef.current) {
      editorInputRef.current.focus();
    }
  }, [editingCell]);

  const availableYears = useMemo(() => {
    const s = new Set<number>(dataset.yearly.map((y) => y.year));
    for (const r of gridRows) s.add(r.year);
    return Array.from(s).sort((a, b) => a - b);
  }, [dataset.yearly, gridRows]);

  const visibleColumns = useMemo<ColDef[]>(() => {
    return ALL_COLUMNS.filter((col) => {
      if (col.group === "id") return true;
      if (colGroup === "all") return true;
      if (colGroup === "pln") return col.group === "pln" || col.group === "tot_elec";
      if (colGroup === "pv") return col.group === "pv" || col.group === "tot_elec";
      if (colGroup === "gas") return col.group === "gas";
      if (colGroup === "water") return col.group === "water";
      if (colGroup === "index_gj") return col.group === "index" || col.group === "gj";
      if (colGroup === "cost_co2") return col.group === "cost" || col.group === "co2";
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

  const visibleRows = useMemo(() => {
    if (filterYear === "all") return gridRows;
    const yr = Number(filterYear);
    return gridRows.filter((r) => r.year === yr);
  }, [gridRows, filterYear]);

  // Normalized selected range bounds in visibleRows / visibleColumns coordinate space
  const selectionRange = useMemo(() => {
    if (!anchor) return null;
    const end = focusCell ?? anchor;
    return {
      r1: Math.min(anchor.r, end.r),
      r2: Math.max(anchor.r, end.r),
      c1: Math.min(anchor.c, end.c),
      c2: Math.max(anchor.c, end.c)
    };
  }, [anchor, focusCell]);

  // Fill-handle preview bounds (snaps to vertical OR horizontal drag axis like Excel)
  const fillPreviewRange = useMemo(() => {
    if (!fillSource || !fillTarget) return null;
    const dr = Math.abs(fillTarget.r - fillSource.r);
    const dc = Math.abs(fillTarget.c - fillSource.c);
    if (dr === 0 && dc === 0) return null;
    if (dr >= dc) {
      return {
        axis: "vertical" as const,
        r1: Math.min(fillSource.r, fillTarget.r),
        r2: Math.max(fillSource.r, fillTarget.r),
        c1: fillSource.c,
        c2: fillSource.c
      };
    }
    return {
      axis: "horizontal" as const,
      r1: fillSource.r,
      r2: fillSource.r,
      c1: Math.min(fillSource.c, fillTarget.c),
      c2: Math.max(fillSource.c, fillTarget.c)
    };
  }, [fillSource, fillTarget]);

  const pushUndo = useCallback((snapshot: GridRow[]) => {
    setUndoStack((prev) => [...prev.slice(-39), cloneGridRows(snapshot)]);
  }, []);

  const handleUndo = useCallback(() => {
    setUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      setGridRows(last);
      return prev.slice(0, -1);
    });
  }, []);

  const commitInlineEditor = useCallback(
    (coord: CellCoord, rawText: string) => {
      const vRow = visibleRows[coord.r];
      const col = visibleColumns[coord.c];
      setEditingCell(null);
      if (!vRow || !col || !col.editable || !col.field) return;

      const parsed = parseCellNumber(rawText);
      const currentVal = getFieldVal(vRow, col.field);
      if (parsed === currentVal) return;

      if (col.field === "year" && (parsed === null || parsed < 2000 || parsed > 2100)) return;
      if (col.field === "monthIndex" && (parsed === null || parsed < 1 || parsed > 12)) return;

      pushUndo(gridRows);
      const targetUid = vRow.uid;
      const field = col.field;
      setGridRows((prev) =>
        prev.map((row) => (row.uid === targetUid ? applyFieldUpdate(row, field, parsed) : row))
      );
    },
    [visibleRows, visibleColumns, gridRows, pushUndo]
  );

  // Finalize drag selection or drag fill-handle on mouseup anywhere in window
  useEffect(() => {
    if (!isSelectingRange && !fillSource) return;
    const onMouseUp = () => {
      if (fillSource && fillPreviewRange) {
        const srcRow = visibleRows[fillSource.r];
        const srcCol = visibleColumns[fillSource.c];
        if (srcRow && srcCol?.editable && srcCol.field) {
          const srcVal = getFieldVal(srcRow, srcCol.field);
          const updatesByUid = new Map<string, Array<{ field: CellField; val: number | null }>>();

          for (let r = fillPreviewRange.r1; r <= fillPreviewRange.r2; r++) {
            const targetRow = visibleRows[r];
            if (!targetRow) continue;
            for (let c = fillPreviewRange.c1; c <= fillPreviewRange.c2; c++) {
              if (r === fillSource.r && c === fillSource.c) continue;
              const targetCol = visibleColumns[c];
              if (!targetCol?.editable || !targetCol.field) continue;
              if (targetCol.field === "monthIndex" && fillPreviewRange.axis === "vertical") continue;
              const list = updatesByUid.get(targetRow.uid) ?? [];
              list.push({ field: targetCol.field, val: srcVal });
              updatesByUid.set(targetRow.uid, list);
            }
          }

          if (updatesByUid.size > 0) {
            pushUndo(gridRows);
            setGridRows((prev) =>
              prev.map((row) => {
                const ops = updatesByUid.get(row.uid);
                if (!ops) return row;
                return ops.reduce((acc, op) => applyFieldUpdate(acc, op.field, op.val), row);
              })
            );
            setAnchor({ r: fillPreviewRange.r1, c: fillPreviewRange.c1 });
            setFocusCell({ r: fillPreviewRange.r2, c: fillPreviewRange.c2 });
          }
        }
      }
      setIsSelectingRange(false);
      setFillSource(null);
      setFillTarget(null);
    };
    window.addEventListener("mouseup", onMouseUp);
    return () => window.removeEventListener("mouseup", onMouseUp);
  }, [isSelectingRange, fillSource, fillPreviewRange, visibleRows, visibleColumns, gridRows, pushUndo]);

  const handleAutoFillDownToEnd = useCallback(
    (coord: CellCoord) => {
      const srcRow = visibleRows[coord.r];
      const srcCol = visibleColumns[coord.c];
      if (!srcRow || !srcCol?.editable || !srcCol.field) return;
      if (srcCol.field === "monthIndex") return;
      if (coord.r >= visibleRows.length - 1) return;

      const srcVal = getFieldVal(srcRow, srcCol.field);
      const targetUids = new Set<string>();
      for (let r = coord.r + 1; r < visibleRows.length; r++) {
        targetUids.add(visibleRows[r].uid);
      }
      if (targetUids.size === 0) return;
      pushUndo(gridRows);
      const field = srcCol.field;
      setGridRows((prev) =>
        prev.map((row) => (targetUids.has(row.uid) ? applyFieldUpdate(row, field, srcVal) : row))
      );
      setAnchor(coord);
      setFocusCell({ r: visibleRows.length - 1, c: coord.c });
    },
    [visibleRows, visibleColumns, gridRows, pushUndo]
  );

  const startEditingCell = useCallback(
    (coord: CellCoord, initialText?: string) => {
      if (!editingEnabled) return;
      const vRow = visibleRows[coord.r];
      const col = visibleColumns[coord.c];
      if (!vRow || !col || !col.editable || !col.field) return;
      const current = getFieldVal(vRow, col.field);
      setAnchor(coord);
      setFocusCell(coord);
      setEditingCell(coord);
      setDraftInput(initialText !== undefined ? initialText : current === null ? "" : String(current));
    },
    [editingEnabled, visibleRows, visibleColumns]
  );

  const handleGridKeyDown = useCallback(
    async (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (!editingEnabled) return;
      if (editingCell) return; // Inline <input> handles its own keys
      if (!anchor) return;

      const isCtrl = e.ctrlKey || e.metaKey;

      // Undo: Ctrl+Z
      if (isCtrl && e.key.toLowerCase() === "z") {
        e.preventDefault();
        handleUndo();
        return;
      }

      // Copy: Ctrl+C (TSV compatible with Excel)
      if (isCtrl && e.key.toLowerCase() === "c" && selectionRange) {
        e.preventDefault();
        const lines: string[] = [];
        for (let r = selectionRange.r1; r <= selectionRange.r2; r++) {
          const row = visibleRows[r];
          if (!row) continue;
          const cells: string[] = [];
          for (let c = selectionRange.c1; c <= selectionRange.c2; c++) {
            const col = visibleColumns[c];
            cells.push(col ? getRawCopyCell(row, col) : "");
          }
          lines.push(cells.join("\t"));
        }
        try {
          await navigator.clipboard.writeText(lines.join("\n"));
        } catch {
          // Clipboard permission denied — ignore silently
        }
        return;
      }

      // Fill Down: Ctrl+D
      if (isCtrl && e.key.toLowerCase() === "d" && selectionRange && selectionRange.r2 > selectionRange.r1) {
        e.preventDefault();
        const topRow = visibleRows[selectionRange.r1];
        if (!topRow) return;
        const updatesByUid = new Map<string, Array<{ field: CellField; val: number | null }>>();
        for (let c = selectionRange.c1; c <= selectionRange.c2; c++) {
          const col = visibleColumns[c];
          if (!col?.editable || !col.field || col.field === "monthIndex") continue;
          const val = getFieldVal(topRow, col.field);
          for (let r = selectionRange.r1 + 1; r <= selectionRange.r2; r++) {
            const target = visibleRows[r];
            if (!target) continue;
            const list = updatesByUid.get(target.uid) ?? [];
            list.push({ field: col.field, val });
            updatesByUid.set(target.uid, list);
          }
        }
        if (updatesByUid.size > 0) {
          pushUndo(gridRows);
          setGridRows((prev) =>
            prev.map((row) => {
              const ops = updatesByUid.get(row.uid);
              return ops ? ops.reduce((acc, op) => applyFieldUpdate(acc, op.field, op.val), row) : row;
            })
          );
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
        if (!selectionRange) return;
        const updatesByUid = new Map<string, CellField[]>();
        for (let r = selectionRange.r1; r <= selectionRange.r2; r++) {
          const row = visibleRows[r];
          if (!row) continue;
          for (let c = selectionRange.c1; c <= selectionRange.c2; c++) {
            const col = visibleColumns[c];
            if (!col?.editable || !col.field || col.field === "year" || col.field === "monthIndex") continue;
            const list = updatesByUid.get(row.uid) ?? [];
            list.push(col.field);
            updatesByUid.set(row.uid, list);
          }
        }
        if (updatesByUid.size > 0) {
          pushUndo(gridRows);
          setGridRows((prev) =>
            prev.map((row) => {
              const fields = updatesByUid.get(row.uid);
              return fields ? fields.reduce((acc, f) => applyFieldUpdate(acc, f, null), row) : row;
            })
          );
        }
        return;
      }

      // Direct typing starts inline editing immediately (just like Excel!)
      if (!isCtrl && !e.altKey && e.key.length === 1 && /[0-9.,-]/.test(e.key)) {
        e.preventDefault();
        startEditingCell(anchor, e.key);
      }
    },
    [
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
      startEditingCell
    ]
  );

  // Paste handler (supports single-cell paste into range AND multi-row×col TSV from Microsoft Excel!)
  const handleGridPaste = useCallback(
    (e: React.ClipboardEvent<HTMLDivElement>) => {
      if (!editingEnabled || editingCell || !anchor) return;
      const text = e.clipboardData.getData("text/plain");
      if (!text) return;
      e.preventDefault();

      const matrix = text
        .replace(/\r\n/g, "\n")
        .replace(/\r/g, "\n")
        .replace(/\n$/, "")
        .split("\n")
        .map((line) => line.split("\t"));

      if (matrix.length === 0) return;

      const isSingleValue = matrix.length === 1 && matrix[0].length === 1;
      const updatesByUid = new Map<string, Array<{ field: CellField; val: number | null }>>();

      if (isSingleValue && selectionRange) {
        const val = parseCellNumber(matrix[0][0]);
        for (let r = selectionRange.r1; r <= selectionRange.r2; r++) {
          const row = visibleRows[r];
          if (!row) continue;
          for (let c = selectionRange.c1; c <= selectionRange.c2; c++) {
            const col = visibleColumns[c];
            if (!col?.editable || !col.field) continue;
            if ((col.field === "year" || col.field === "monthIndex") && val === null) continue;
            const list = updatesByUid.get(row.uid) ?? [];
            list.push({ field: col.field, val });
            updatesByUid.set(row.uid, list);
          }
        }
      } else {
        for (let dr = 0; dr < matrix.length; dr++) {
          const row = visibleRows[anchor.r + dr];
          if (!row) break;
          for (let dc = 0; dc < matrix[dr].length; dc++) {
            const col = visibleColumns[anchor.c + dc];
            if (!col?.editable || !col.field) continue;
            const val = parseCellNumber(matrix[dr][dc]);
            if ((col.field === "year" || col.field === "monthIndex") && val === null) continue;
            const list = updatesByUid.get(row.uid) ?? [];
            list.push({ field: col.field, val });
            updatesByUid.set(row.uid, list);
          }
        }
      }

      if (updatesByUid.size > 0) {
        pushUndo(gridRows);
        setGridRows((prev) =>
          prev.map((row) => {
            const ops = updatesByUid.get(row.uid);
            return ops ? ops.reduce((acc, op) => applyFieldUpdate(acc, op.field, op.val), row) : row;
          })
        );
        if (!isSingleValue) {
          setFocusCell({
            r: Math.min(visibleRows.length - 1, anchor.r + matrix.length - 1),
            c: Math.min(visibleColumns.length - 1, anchor.c + (matrix[0]?.length ?? 1) - 1)
          });
        }
      }
    },
    [editingEnabled, editingCell, anchor, selectionRange, visibleRows, visibleColumns, gridRows, pushUndo]
  );

  const handleAddSingleRow = () => {
    const existingSet = new Set(gridRows.map((r) => `${r.year}-${r.monthIndex}`));
    let nextYear =
      filterYear !== "all"
        ? Number(filterYear)
        : gridRows.length > 0
          ? gridRows[gridRows.length - 1].year
          : addYearInput;
    let nextMonth =
      gridRows.length > 0
        ? (gridRows.filter((r) => r.year === nextYear).reduce((mx, r) => Math.max(mx, r.monthIndex), 0) % 12) + 1
        : 1;

    // Advance to first unused (year, month) slot
    for (let guard = 0; guard < 120; guard++) {
      if (!existingSet.has(`${nextYear}-${nextMonth}`)) break;
      nextMonth++;
      if (nextMonth > 12) {
        nextMonth = 1;
        nextYear++;
      }
    }

    pushUndo(gridRows);
    const created = createBlankGridRow(nextYear, nextMonth, seqRef.current++);
    setGridRows((prev) =>
      [...prev, created].sort((a, b) => (a.year !== b.year ? a.year - b.year : a.monthIndex - b.monthIndex))
    );
    if (filterYear !== "all" && Number(filterYear) !== nextYear) {
      setFilterYear("all");
    }
  };

  const handleAddFullYear = () => {
    const yr = Math.round(Number(addYearInput));
    if (!Number.isFinite(yr) || yr < 2000 || yr > 2100) {
      setFeedback({ type: "error", text: "Tahun tidak valid (harus 2000–2100)." });
      return;
    }
    const existingSet = new Set(gridRows.map((r) => `${r.year}-${r.monthIndex}`));
    const toAdd: GridRow[] = [];
    for (let m = 1; m <= 12; m++) {
      if (!existingSet.has(`${yr}-${m}`)) {
        toAdd.push(createBlankGridRow(yr, m, seqRef.current++));
      }
    }
    if (toAdd.length === 0) {
      setFeedback({ type: "error", text: `Semua 12 bulan untuk tahun ${yr} sudah ada di tabel.` });
      return;
    }
    pushUndo(gridRows);
    setGridRows((prev) =>
      [...prev, ...toAdd].sort((a, b) => (a.year !== b.year ? a.year - b.year : a.monthIndex - b.monthIndex))
    );
    setFilterYear(String(yr));
    setFeedback({
      type: "success",
      text: `Menambahkan ${toAdd.length} baris kosong untuk tahun ${yr}. Silakan isi langsung di sel (tarik pojok kanan bawah sel untuk copy ke bawah), lalu klik Done / Konfirmasi.`
    });
  };

  const handleRemoveRow = (row: GridRow) => {
    pushUndo(gridRows);
    setGridRows((prev) => prev.filter((r) => r.uid !== row.uid));
    if (row.origKey) {
      const [yStr, mStr] = row.origKey.split("-");
      const y = Number(yStr);
      const m = Number(mStr);
      setDeletedKeys((prev) =>
        prev.some((d) => d.year === y && d.month === m) ? prev : [...prev, { year: y, month: m }]
      );
    }
    setEditingCell(null);
  };

  const persistChanges = async (lockAfterSave: boolean) => {
    // Commit active inline input if user clicked Done/Simpan mid-edit
    let workingRows = gridRows;
    if (editingCell) {
      const vRow = visibleRows[editingCell.r];
      const col = visibleColumns[editingCell.c];
      if (vRow && col?.editable && col.field) {
        const parsed = parseCellNumber(draftInput);
        if (
          !(col.field === "year" && (parsed === null || parsed < 2000 || parsed > 2100)) &&
          !(col.field === "monthIndex" && (parsed === null || parsed < 1 || parsed > 12)) &&
          parsed !== getFieldVal(vRow, col.field)
        ) {
          workingRows = workingRows.map((r) =>
            r.uid === vRow.uid ? applyFieldUpdate(r, col.field!, parsed) : r
          );
          setGridRows(workingRows);
        }
      }
      setEditingCell(null);
    }

    // Validate no duplicate (year, monthIndex)
    const seen = new Set<string>();
    for (const r of workingRows) {
      const k = `${r.year}-${r.monthIndex}`;
      if (seen.has(k)) {
        setFeedback({
          type: "error",
          text: `Terdapat baris duplikat untuk ${MONTH_NAMES_EN[r.monthIndex - 1]} ${r.year}. Perbaiki atau hapus salah satu sebelum menyimpan.`
        });
        return;
      }
      seen.add(k);
    }

    // Detect renamed keys (origKey != current key) so old DB key gets removed cleanly
    const extraDeletes: Array<{ year: number; month: number }> = [];
    for (const r of workingRows) {
      if (r.origKey && r.origKey !== `${r.year}-${r.monthIndex}`) {
        const [oy, om] = r.origKey.split("-").map(Number);
        if (!workingRows.some((other) => other.year === oy && other.monthIndex === om)) {
          extraDeletes.push({ year: oy, month: om });
        }
      }
    }

    const dirtyRows = workingRows.filter((r) => r.dirty);
    const allDeletes = [...deletedKeys, ...extraDeletes];

    if (dirtyRows.length === 0 && allDeletes.length === 0) {
      if (lockAfterSave) {
        lockEditing();
        setFeedback({ type: "success", text: "Mode edit dikunci kembali." });
      }
      return;
    }

    try {
      setSaving(true);
      setFeedback(null);
      const res = await saveMonthlyBatchBigDataApi({
        rows: dirtyRows.map((r) => {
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
            notes: r.notes
          };
        }),
        deletedKeys: allDeletes
      });
      hydrateFromServer(res.dataset);
      if (lockAfterSave) {
        lockEditing();
      }
      const parts: string[] = [];
      if (res.savedCount > 0) parts.push(`${res.savedCount} baris disimpan`);
      if (res.deletedCount > 0) parts.push(`${res.deletedCount} baris dihapus`);
      setFeedback({
        type: "success",
        text: `${parts.join(", ")} ke database. Dashboard 1 & Dashboard 2 otomatis terbarui.${lockAfterSave ? " Mode edit telah dikunci." : ""}`
      });
    } catch (err: any) {
      setFeedback({
        type: "error",
        text: err?.message || "Gagal menyimpan perubahan ke database PostgreSQL."
      });
    } finally {
      setSaving(false);
    }
  };

  const handleCancelAndLock = () => {
    if (dirtyCount > 0 && !window.confirm(`Buang ${dirtyCount} perubahan yang belum disimpan dan kunci mode edit?`)) {
      return;
    }
    hydrateFromServer(dataset);
    lockEditing();
  };

  const handleUploadExcel = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      setImporting(true);
      setFeedback(null);
      const parsed = await parseBigDataExcelFile(file);
      if (parsed.importedMonths === 0 && parsed.parsedYearly.length === 0 && parsed.parsedCep.length === 0) {
        setFeedback({
          type: "error",
          text: `Tidak ditemukan data pada "${file.name}". Pastikan terdapat sheet "INPUT DATA" dengan kolom Year, Month_No/Month, Production_Bottle, Electricity_*, Gas_*, dan Water_*.`
        });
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
      const cepNote = saved.cepCount > 0 ? ` & ${saved.cepCount} baris Program CEP` : "";
      setFeedback({
        type: "success",
        text: `Berhasil import "${file.name}" (sheet: ${parsed.sheetName}) — ${saved.monthlyCount} baris bulanan, ${saved.yearlyCount} tahun${cepNote} tersimpan ke database. Dashboard 1 & 2 otomatis terbarui.`
      });
    } catch (err: any) {
      setFeedback({
        type: "error",
        text: `Gagal import Excel ke database: ${err?.message || "Format tidak dikenali atau backend tidak terhubung"}`
      });
    } finally {
      setImporting(false);
    }
  };

  const handleExportExcel = async () => {
    try {
      setExporting(true);
      await downloadStyledBigDataExcelApi(filterYear !== "all" ? Number(filterYear) : undefined);
    } catch (err: any) {
      setFeedback({
        type: "error",
        text: err?.message || "Gagal mengekspor file Excel."
      });
    } finally {
      setExporting(false);
    }
  };

  // Strict Role Lock Screen for non-Admin & non-Senior Unit Head
  if (!canAccess) {
    return (
      <div className="space-y-5">
        <PageHeader
          title="Big Data Konsumsi Utilitas"
          description="Akses Terbatas — Halaman Input Data Big Data"
        />
        <div className="rounded-2xl border border-rose-200 dark:border-rose-900/50 bg-white dark:bg-slate-900 p-8 shadow-sm max-w-xl mx-auto text-center space-y-4">
          <div className="mx-auto w-14 h-14 rounded-2xl bg-rose-500/12 border border-rose-500/25 flex items-center justify-center text-rose-600 dark:text-rose-400">
            <svg className="w-7 h-7" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z" />
            </svg>
          </div>
          <h2 className="text-xl font-extrabold text-slate-900 dark:text-white">
            Akses Ditolak (Khusus Senior Unit Head &amp; Admin)
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Halaman <strong>Input Data</strong> dan Import Excel Big Data hanya dapat diakses oleh akun dengan role <strong>Senior Unit Head</strong> atau <strong>Admin</strong>. Anda tetap dapat melihat Dashboard 1, Dashboard 2, dan Program CEP.
          </p>
          <div className="flex flex-wrap justify-center gap-2 pt-2">
            <Link to="/big-data" className="px-4 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-sm font-bold transition">
              Buka Dashboard 1
            </Link>
            <Link to="/big-data/dashboard-2" className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-sm font-bold transition">
              Buka Dashboard 2
            </Link>
            <Link to="/big-data/program-cep" className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-sm font-bold transition">
              Buka Program CEP
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const activeCellInfo =
    editingEnabled && anchor && visibleRows[anchor.r] && visibleColumns[anchor.c]
      ? {
          row: visibleRows[anchor.r],
          col: visibleColumns[anchor.c]
        }
      : null;

  return (
    <div className="space-y-5">
      {/* Header + Lock / Action Controls */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageHeader
          title="Big Data Konsumsi Utilitas"
          description="Input Data — Spreadsheet Langsung seperti Excel (Khusus Senior Unit Head & Admin)"
        />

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
                <span>{importing ? "Mengimpor..." : "Import Excel (.xlsx)"}</span>
              </button>

              {dirtyCount > 0 && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void persistChanges(false)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl border border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300 text-[13px] font-bold disabled:opacity-50 transition cursor-pointer"
                >
                  <span>{saving ? "Menyimpan..." : `Simpan (${dirtyCount})`}</span>
                </button>
              )}

              <button
                type="button"
                disabled={saving}
                onClick={() => void persistChanges(true)}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-[13px] font-extrabold shadow-sm disabled:opacity-50 transition cursor-pointer"
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
                </svg>
                <span>{saving ? "Menyimpan..." : "Done / Konfirmasi"}</span>
              </button>

              <button
                type="button"
                disabled={saving}
                onClick={handleCancelAndLock}
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-rose-50 hover:border-rose-300 hover:text-rose-700 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[13px] font-bold transition cursor-pointer"
              >
                <span>Batal</span>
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
            <span>{showLogs ? "Tutup Riwayat" : "Riwayat Import"}</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`rounded-2xl border px-4 py-3 text-sm font-semibold flex flex-wrap items-center justify-between gap-2 ${
            feedback.type === "success"
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              : "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300"
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} className="underline font-bold cursor-pointer">
            Tutup
          </button>
        </div>
      )}

      {/* Uniform Nav Tabs + Year Filter + Column Group Strip */}
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <BigDataSubNav active="input-data" canEditBigData={canAccess} />

          <div className="flex flex-wrap items-center gap-2.5">
            <label htmlFor="inputdata-year-filter" className="text-xs sm:text-[13px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Tahun:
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
              className="rounded-xl border border-sky-300 dark:border-sky-700 bg-sky-50/70 dark:bg-slate-800 px-3.5 py-2 font-mono text-sm font-extrabold text-slate-900 dark:text-white cursor-pointer"
            >
              <option value="all">Semua ({gridRows.length} bln)</option>
              {availableYears.map((yr) => (
                <option key={yr} value={String(yr)}>
                  {yr} ({gridRows.filter((r) => r.year === yr).length} bln)
                </option>
              ))}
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
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleAddSingleRow}
                className="px-3 py-1.5 rounded-lg border border-sky-300 bg-sky-50 hover:bg-sky-100 text-sky-800 dark:border-sky-700 dark:bg-sky-950/40 dark:text-sky-300 text-xs font-bold transition cursor-pointer"
              >
                + Tambah Baris
              </button>
              <div className="inline-flex items-center rounded-lg border border-emerald-300 dark:border-emerald-700 overflow-hidden">
                <input
                  type="number"
                  min={2000}
                  max={2100}
                  value={addYearInput}
                  onChange={(e) => setAddYearInput(Number(e.target.value))}
                  aria-label="Tahun untuk tambah 12 bulan"
                  className="w-[70px] px-2 py-1.5 font-mono text-xs font-extrabold text-center bg-white dark:bg-slate-800 text-slate-900 dark:text-white focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleAddFullYear}
                  className="px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition cursor-pointer"
                >
                  + 12 Bulan
                </button>
              </div>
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
            Riwayat Import Excel &amp; Perubahan Database (15 Terakhir)
          </h3>
          <div className="overflow-x-auto scrollbar-thin rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full min-w-[600px] border-collapse text-left text-xs sm:text-sm">
              <thead>
                <tr className="bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-bold border-b border-slate-200 dark:border-slate-700">
                  <th className="p-2.5">Waktu</th>
                  <th className="p-2.5">Aksi</th>
                  <th className="p-2.5">File / Periode</th>
                  <th className="p-2.5 text-right">Baris Bulanan</th>
                  <th className="p-2.5">User</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {(dataset.importLogs ?? []).length === 0 ? (
                  <tr>
                    <td colSpan={5} className="p-4 text-center text-slate-400 font-semibold">
                      Belum ada riwayat perubahan tercatat.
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
      <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-sm font-extrabold text-slate-800 dark:text-slate-100">
              Tabel Master <span className="text-emerald-600 dark:text-emerald-400">INPUT DATA</span> ({visibleRows.length} baris bulanan)
            </span>
            {editingEnabled ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-[11px] font-extrabold text-emerald-700 dark:text-emerald-300">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                Editing Aktif{dirtyCount > 0 ? ` • ${dirtyCount} belum disimpan` : ""}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                Terkunci (Read-Only)
              </span>
            )}
          </div>

          <div className="text-xs text-slate-500 dark:text-slate-400">
            {editingEnabled
              ? "Tarik kotak biru pojok kanan bawah sel (atau klik 2×) untuk copy ke bawah • Ctrl+C / Ctrl+V dari Excel • Ctrl+D • Ctrl+Z"
              : "Klik Enable Editing untuk mengubah / menambah data langsung di tabel"}
          </div>
        </div>

        {/* Excel-style Active Cell Formula/Status Strip when unlocked */}
        {editingEnabled && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-200 dark:border-sky-900/60 bg-sky-50/70 dark:bg-sky-950/25 px-3 py-1.5 text-xs">
            <div className="flex items-center gap-2 font-mono">
              <span className="px-2 py-0.5 rounded bg-white dark:bg-slate-800 border border-sky-200 dark:border-sky-800 font-extrabold text-sky-800 dark:text-sky-300">
                {activeCellInfo
                  ? `${activeCellInfo.row.year} ${MONTH_NAMES_EN[activeCellInfo.row.monthIndex - 1]?.slice(0, 3)} • ${activeCellInfo.col.label}`
                  : "Pilih sel"}
              </span>
              {activeCellInfo && (
                <span className="text-slate-600 dark:text-slate-300">
                  {activeCellInfo.col.editable ? (
                    <>
                      Nilai: <strong>{formatDisplayCell(activeCellInfo.row, activeCellInfo.col)}</strong>{" "}
                      <span className="text-slate-400 font-sans">(ketik langsung / klik 2× untuk edit)</span>
                    </>
                  ) : (
                    <span className="font-sans italic text-slate-500">
                      Rumus otomatis: <strong>{formatDisplayCell(activeCellInfo.row, activeCellInfo.col)}</strong>
                    </span>
                  )}
                </span>
              )}
            </div>
            <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
              Enter ↓ • Tab → • Panah • Del hapus
            </span>
          </div>
        )}

        <div
          ref={gridContainerRef}
          tabIndex={editingEnabled ? 0 : -1}
          onKeyDown={(e) => void handleGridKeyDown(e)}
          onPaste={handleGridPaste}
          className={`overflow-x-auto scrollbar-thin rounded-xl border border-slate-300 dark:border-slate-700 max-h-[68vh] overflow-y-auto focus:outline-none ${
            editingEnabled ? "select-none" : ""
          }`}
        >
          <table className="w-full border-collapse text-right text-xs font-mono tabular-nums whitespace-nowrap">
            <thead className="sticky top-0 z-20 font-sans">
              {/* Row 1: Grouped Colored Category Banners */}
              <tr className="text-center text-xs font-extrabold uppercase tracking-wider">
                {headerBannerSpans.map((g) => (
                  <th
                    key={g.key}
                    colSpan={g.colSpan}
                    className={`${g.className} border border-slate-300 dark:border-slate-700 px-3 py-2`}
                  >
                    {g.title}
                  </th>
                ))}
                {editingEnabled && (
                  <th className="bg-slate-200 dark:bg-slate-800 text-slate-800 dark:text-slate-100 border border-slate-300 dark:border-slate-700 px-2.5 py-2">
                    Aksi
                  </th>
                )}
              </tr>

              {/* Row 2: Exact Excel Column Headers */}
              <tr className="text-[11px] font-bold text-slate-900 dark:text-slate-100">
                {visibleColumns.map((col) => (
                  <th
                    key={col.id}
                    className={`${col.headerClass} border border-slate-300 dark:border-slate-700 px-2.5 py-2`}
                  >
                    {col.label}
                  </th>
                ))}
                {editingEnabled && (
                  <th className="bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 px-2 py-2 text-center">
                    Hapus
                  </th>
                )}
              </tr>
            </thead>

            <tbody className="divide-y divide-slate-200 dark:divide-slate-800 text-slate-800 dark:text-slate-200">
              {loading ? (
                <tr>
                  <td
                    colSpan={visibleColumns.length + (editingEnabled ? 1 : 0)}
                    className="p-10 text-center font-sans text-sm font-semibold text-slate-500"
                  >
                    Memuat data bulanan dari database...
                  </td>
                </tr>
              ) : visibleRows.length === 0 ? (
                <tr>
                  <td
                    colSpan={visibleColumns.length + (editingEnabled ? 1 : 0)}
                    className="p-10 text-center font-sans text-sm font-semibold text-slate-500"
                  >
                    {editingEnabled ? (
                      <span>
                        Tabel masih kosong. Klik <strong>+ Tambah Baris</strong>, <strong>+ 12 Bulan</strong>, atau{" "}
                        <strong>Import Excel (.xlsx)</strong> untuk mulai mengisi data.
                      </span>
                    ) : (
                      <span>
                        Belum ada data bulanan di database. Klik <strong>Enable Editing</strong> di kanan atas untuk mulai mengisi data langsung di tabel atau import Excel.
                      </span>
                    )}
                  </td>
                </tr>
              ) : (
                visibleRows.map((row, rIdx) => (
                  <tr
                    key={row.uid}
                    className={
                      row.dirty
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
                        !(fillSource?.r === rIdx && fillSource?.c === cIdx);

                      const showFillHandle =
                        editingEnabled &&
                        !isEditing &&
                        col.editable &&
                        selectionRange !== null &&
                        rIdx === selectionRange.r2 &&
                        cIdx === selectionRange.c2 &&
                        selectionRange.r1 === selectionRange.r2 &&
                        selectionRange.c1 === selectionRange.c2;

                      const alignCls =
                        col.align === "center"
                          ? "text-center"
                          : col.align === "left"
                            ? "text-left"
                            : "text-right";

                      return (
                        <td
                          key={col.id}
                          onMouseDown={(e) => {
                            if (!editingEnabled) return;
                            if (isEditing) return;
                            if (e.button !== 0) return;
                            if (editingCell) {
                              commitInlineEditor(editingCell, draftInput);
                            }
                            if (e.shiftKey && anchor) {
                              setFocusCell({ r: rIdx, c: cIdx });
                            } else {
                              setAnchor({ r: rIdx, c: cIdx });
                              setFocusCell({ r: rIdx, c: cIdx });
                              setIsSelectingRange(true);
                            }
                            gridContainerRef.current?.focus({ preventScroll: true });
                          }}
                          onMouseEnter={() => {
                            if (!editingEnabled) return;
                            if (fillSource) {
                              setFillTarget({ r: rIdx, c: cIdx });
                            } else if (isSelectingRange) {
                              setFocusCell({ r: rIdx, c: cIdx });
                            }
                          }}
                          onDoubleClick={() => {
                            if (!editingEnabled || !col.editable) return;
                            startEditingCell({ r: rIdx, c: cIdx });
                          }}
                          className={`relative border border-slate-200 dark:border-slate-800 ${col.stickyLeftClass ?? ""} ${col.minWidthClass ?? "min-w-[88px]"} ${alignCls} ${col.cellClass ?? ""} ${
                            isEditing ? "p-0" : "px-2.5 py-2"
                          } ${editingEnabled && col.editable ? "cursor-cell" : ""} ${
                            isInFill
                              ? "!bg-sky-200/70 dark:!bg-sky-800/50 outline-dashed outline-1 outline-sky-600 -outline-offset-1"
                              : isAnchor
                                ? "!bg-sky-100/80 dark:!bg-sky-900/45 ring-2 ring-inset ring-sky-600 z-20"
                                : isInRange
                                  ? "!bg-sky-100/55 dark:!bg-sky-900/30"
                                  : ""
                          }`}
                        >
                          {isEditing ? (
                            <input
                              ref={editorInputRef}
                              type="text"
                              value={draftInput}
                              onChange={(e) => setDraftInput(e.target.value)}
                              onBlur={() => commitInlineEditor({ r: rIdx, c: cIdx }, draftInput)}
                              onKeyDown={(e) => {
                                e.stopPropagation();
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  commitInlineEditor({ r: rIdx, c: cIdx }, draftInput);
                                  const nextR = Math.max(
                                    0,
                                    Math.min(visibleRows.length - 1, rIdx + (e.shiftKey ? -1 : 1))
                                  );
                                  setAnchor({ r: nextR, c: cIdx });
                                  setFocusCell({ r: nextR, c: cIdx });
                                  gridContainerRef.current?.focus({ preventScroll: true });
                                } else if (e.key === "Tab") {
                                  e.preventDefault();
                                  commitInlineEditor({ r: rIdx, c: cIdx }, draftInput);
                                  const nextC = Math.max(
                                    0,
                                    Math.min(visibleColumns.length - 1, cIdx + (e.shiftKey ? -1 : 1))
                                  );
                                  setAnchor({ r: rIdx, c: nextC });
                                  setFocusCell({ r: rIdx, c: nextC });
                                  gridContainerRef.current?.focus({ preventScroll: true });
                                } else if (e.key === "Escape") {
                                  e.preventDefault();
                                  setEditingCell(null);
                                  gridContainerRef.current?.focus({ preventScroll: true });
                                }
                              }}
                              className={`w-full h-full min-w-[64px] px-2 py-1.5 font-mono text-xs font-bold bg-white dark:bg-slate-800 text-slate-900 dark:text-white ring-2 ring-inset ring-sky-600 focus:outline-none select-text ${alignCls}`}
                            />
                          ) : (
                            <>
                              {cIdx === 0 && row.dirty && (
                                <span
                                  title="Belum disimpan"
                                  className="inline-block w-1.5 h-1.5 rounded-full bg-amber-500 mr-1 align-middle"
                                />
                              )}
                              <span>{formatDisplayCell(row, col)}</span>
                            </>
                          )}

                          {/* Excel-style Bottom-Right Drag Fill Handle */}
                          {showFillHandle && (
                            <span
                              title="Tarik ke bawah/atas untuk copy-paste nilai, atau klik 2× untuk isi sampai akhir"
                              onMouseDown={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                setFillSource({ r: rIdx, c: cIdx });
                                setFillTarget({ r: rIdx, c: cIdx });
                              }}
                              onDoubleClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                handleAutoFillDownToEnd({ r: rIdx, c: cIdx });
                              }}
                              className="absolute -right-[4px] -bottom-[4px] z-30 w-[9px] h-[9px] bg-sky-600 border border-white rounded-[1px] cursor-crosshair shadow-xs hover:scale-125 transition-transform"
                            />
                          )}
                        </td>
                      );
                    })}

                    {editingEnabled && (
                      <td className="border border-slate-200 dark:border-slate-800 px-2 py-1 text-center font-sans">
                        <button
                          type="button"
                          onClick={() => handleRemoveRow(row)}
                          className="px-2 py-1 rounded-md bg-rose-500/12 text-rose-700 dark:text-rose-300 text-[11px] font-bold hover:bg-rose-500/25 cursor-pointer"
                        >
                          Hapus
                        </button>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <BigDataUnlockModal
        open={unlockModalOpen}
        onClose={() => setUnlockModalOpen(false)}
        onUnlocked={(actor) => {
          unlockEditing(actor);
          setFeedback({
            type: "success",
            text: "Mode edit aktif. Klik langsung sel untuk mengedit, tarik kotak biru pojok kanan bawah sel untuk copy-paste ke bawah, lalu klik Done / Konfirmasi saat selesai."
          });
        }}
      />
    </div>
  );
}
