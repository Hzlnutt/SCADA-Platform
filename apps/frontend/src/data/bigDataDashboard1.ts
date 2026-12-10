import { read, utils, type WorkBook, type WorkSheet } from "xlsx";
import { buildApiUrl, deleteJson, getJson, postJson, putJson } from "../services/api.client";
import { getAccessToken } from "../store/auth.store";
import { getTerminalMacAddress } from "../utils/deviceNetwork";

export interface BigDataCellStyle {
  bg?: string;
  fg?: string;
  bold?: boolean;
  rowSpan?: number;
  colSpan?: number;
  merged?: boolean;
}

export type BigDataCellStylesMap = Record<string, BigDataCellStyle>;

/**
 * Granular Excel columns from the "INPUT DATA" sheet persisted inside PostgreSQL `extra_fields JSONB`.
 */
export interface BigDataExtraFields {
  // ELECTRICITY PLN
  plnLwbpKwh?: number | null;
  plnWbpKwh?: number | null;
  pfPenaltyKvarh?: number | null;
  tarifLwbp?: number | null;
  tarifWbp?: number | null;
  tarifKvarh?: number | null;
  costLwbp?: number | null;
  costWbp?: number | null;
  costPf?: number | null;
  pajakPln?: number | null;
  // ELECTRICITY PV
  pvPoi1Kwh?: number | null;
  pvPoi2Kwh?: number | null;
  pvUsageHours?: number | null;
  tarifPv?: number | null;
  costPvPoi1?: number | null;
  costPvPoi2?: number | null;
  totalPvCostBeforeTax?: number | null;
  pvTaxIdr?: number | null;
  // NATURAL GAS
  penaltyMmbtuPgn?: number | null;
  costUsdMmbtuPgn?: number | null;
  costUsdPenaltyPgn?: number | null;
  costUsdMmbtuCng?: number | null;
  gasCostUsd?: number | null;
  exchangeRateUsdToIdr?: number | null;
  // WATER DEEPWELL
  costDw1?: number | null;
  costDw2?: number | null;
  costDw3?: number | null;
  costDw4?: number | null;
  // FACTORS & EMISSION / SAVING
  faktorElectricityGj?: number | null;
  factorGasGj?: number | null;
  factorEmisiElectricity?: number | null;
  factorEmisiGas?: number | null;
  reduceTonCo2?: number | null;
  tarifSavingPv?: number | null;
}

export interface BigDataYearlyRow {
  year: number;
  productionBottle: number;
  costPerBottle: number;
  totalCostIdr: number;
  tonCo2: number;
  co2Pct: number;
  targetCo2Pct: number;
  gjElectricityPerBottle: number;
  gjGasPerBottle: number;
  totalGjPerBottle: number;
  plnKwh: number | null;
  pvKwh: number | null;
  totalKwh: number;
  plnCostIdr: number;
  plnCostPerBottle: number | null;
  costPerKwhPln: number | null;
  gasMmbtuPgn: number;
  gasMmbtuCng: number;
  gasMmbtu: number | null;
  gasCostIdr: number;
  gasCostPerBottle: number | null;
  costPerMmbtu: number | null;
  waterM3: number | null;
  waterCostIdr: number;
  waterCostPerBottle: number | null;
  costPerM3: number | null;
  pvCostIdr: number | null;
  costPerKwhPv: number | null;
  estimatedSavingCostIdr: number | null;
  indexKwh: number;
  indexMmbtu: number;
  indexM3: number;
  hasMonthlyCosts?: boolean;
  hasMonthlyConsumption?: boolean;
}

export interface BigDataMonthlyRow {
  year: number;
  monthIndex: number; // 1..12
  monthLabel: string;
  productionBottle: number | null;
  plnKwh?: number | null;
  pvKwh?: number | null;
  totalKwh?: number | null;
  gasMmbtuPgn?: number | null;
  gasMmbtuCng?: number | null;
  gasMmbtu?: number | null;
  waterM3Dw1?: number | null;
  waterM3Dw2?: number | null;
  waterM3Dw3?: number | null;
  waterM3Dw4?: number | null;
  waterM3?: number | null;
  plnCostIdr?: number | null;
  pvCostIdr?: number | null;
  gasCostIdr?: number | null;
  waterCostIdr?: number | null;
  totalCostIdr?: number | null;
  costPerBottle: number | null;
  costPerKwhPln: number | null;
  costPerKwhPv: number | null;
  costPerM3: number | null;
  costPerMmbtu: number | null;
  indexKwh?: number | null;
  indexMmbtu?: number | null;
  indexM3?: number | null;
  estimatedSavingCostIdr?: number | null;
  tonCo2?: number | null;
  extraFields?: BigDataExtraFields;
  cellStyles?: BigDataCellStylesMap;
  notes?: string | null;
}

export interface BigDataCepItem {
  id: number;
  year: number | null;
  machine: string;
  beforeText: string;
  afterText: string;
  resultText: string;
  sortOrder?: number;
  cellStyles?: BigDataCellStylesMap;
  source?: string | null;
  updatedBy?: string | null;
  updatedAt?: string | null;
}

export interface BigDataCepDraft {
  year: number | null;
  machine: string;
  beforeText: string;
  afterText: string;
  resultText: string;
  sortOrder?: number;
  cellStyles?: BigDataCellStylesMap;
}

export interface BigDataImportLog {
  id: number;
  action: string;
  filename: string | null;
  sheet_name: string | null;
  yearly_count: number;
  monthly_count: number;
  backup_file: string | null;
  performed_by: string | null;
  created_at: string;
}

export interface BigDataDataset {
  sourceLabel: string;
  storageMode: "postgresql";
  importedAt?: string | null;
  yearly: BigDataYearlyRow[];
  monthlyByYear: Record<number, BigDataMonthlyRow[]>;
  cepItems: BigDataCepItem[];
  importLogs: BigDataImportLog[];
}

export const MONTH_NAMES_EN = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"
] as const;

export const EMPTY_BIG_DATA_DATASET: BigDataDataset = {
  sourceLabel: "PostgreSQL Big Data",
  storageMode: "postgresql",
  importedAt: null,
  yearly: [],
  monthlyByYear: {},
  cepItems: [],
  importLogs: []
};

// Clear any legacy localStorage baseline snapshot so the UI is strictly 100% DB-driven
const LEGACY_STORAGE_KEYS = [
  "widatra_scada_big_data_v1",
  "widatra_scada_big_data_v2",
  "widatra_big_data_dataset_v1",
  "widatra_big_data_dataset_v2"
];

function purgeLegacyLocalCache(): void {
  if (typeof window === "undefined") return;
  try {
    for (const key of LEGACY_STORAGE_KEYS) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage errors
  }
}

function buildYearlyRow(input: {
  year: number;
  productionBottle: number;
  plnKwh: number | null;
  pvKwh: number | null;
  gasMmbtuPgn: number;
  gasMmbtuCng: number;
  waterM3: number | null;
  plnCostIdr: number;
  pvCostIdr: number;
  gasCostIdr: number;
  waterCostIdr: number;
  estimatedSavingCostIdr: number | null;
  tonCo2: number;
  co2Pct: number;
  targetCo2Pct?: number;
  gjElectricityPerBottle: number;
  gjGasPerBottle: number;
  totalGjPerBottle: number;
}): BigDataYearlyRow {
  const b = input.productionBottle;
  const totalKwh = (input.plnKwh ?? 0) + (input.pvKwh ?? 0);
  const totalGas = input.gasMmbtuPgn + input.gasMmbtuCng;
  const totalCostIdr = input.plnCostIdr + input.pvCostIdr + input.gasCostIdr + input.waterCostIdr;
  return {
    year: input.year,
    productionBottle: b,
    totalCostIdr,
    costPerBottle: b > 0 ? +(totalCostIdr / b).toFixed(2) : 0,
    tonCo2: input.tonCo2,
    co2Pct: input.co2Pct,
    targetCo2Pct: input.targetCo2Pct ?? 50,
    gjElectricityPerBottle: input.gjElectricityPerBottle,
    gjGasPerBottle: input.gjGasPerBottle,
    totalGjPerBottle: input.totalGjPerBottle,
    plnKwh: input.plnKwh,
    pvKwh: input.pvKwh,
    totalKwh,
    plnCostIdr: input.plnCostIdr,
    plnCostPerBottle: b > 0 ? +(input.plnCostIdr / b).toFixed(2) : null,
    costPerKwhPln: input.plnKwh && input.plnKwh > 0 ? +(input.plnCostIdr / input.plnKwh).toFixed(2) : null,
    gasMmbtuPgn: input.gasMmbtuPgn,
    gasMmbtuCng: input.gasMmbtuCng,
    gasMmbtu: totalGas,
    gasCostIdr: input.gasCostIdr,
    gasCostPerBottle: b > 0 ? +(input.gasCostIdr / b).toFixed(2) : null,
    costPerMmbtu: totalGas > 0 ? +(input.gasCostIdr / totalGas).toFixed(2) : null,
    waterM3: input.waterM3,
    waterCostIdr: input.waterCostIdr,
    waterCostPerBottle: b > 0 ? +(input.waterCostIdr / b).toFixed(2) : null,
    costPerM3: input.waterM3 && input.waterM3 > 0 ? +(input.waterCostIdr / input.waterM3).toFixed(2) : null,
    pvCostIdr: input.pvCostIdr > 0 ? input.pvCostIdr : null,
    costPerKwhPv:
      input.pvKwh && input.pvKwh > 0 && input.pvCostIdr > 0
        ? +(input.pvCostIdr / input.pvKwh).toFixed(2)
        : null,
    estimatedSavingCostIdr: input.estimatedSavingCostIdr,
    indexKwh: b > 0 ? +(totalKwh / b).toFixed(3) : 0,
    indexMmbtu: b > 0 ? +(totalGas / b).toFixed(5) : 0,
    indexM3: b > 0 && input.waterM3 !== null ? +(input.waterM3 / b).toFixed(5) : 0
  };
}

function normalizeServerDataset(raw: Partial<BigDataDataset> | undefined | null): BigDataDataset {
  return {
    sourceLabel: raw?.sourceLabel ?? "PostgreSQL Big Data",
    storageMode: "postgresql",
    importedAt: raw?.importedAt ?? null,
    yearly: Array.isArray(raw?.yearly) ? raw.yearly : [],
    monthlyByYear: raw?.monthlyByYear && typeof raw.monthlyByYear === "object" ? raw.monthlyByYear : {},
    cepItems: Array.isArray(raw?.cepItems) ? raw.cepItems : [],
    importLogs: Array.isArray(raw?.importLogs) ? raw.importLogs : []
  };
}

// ── Strict PostgreSQL Backend API Integration (ZERO hardcoded fallback) ──

export async function fetchBigDataDashboardApi(): Promise<BigDataDataset> {
  purgeLegacyLocalCache();
  const res = await getJson<{ success: boolean; data: BigDataDataset }>("/big-data/dashboard");
  if (!res?.success || !res.data) {
    throw new Error("Gagal mengambil data Big Data dari database PostgreSQL.");
  }
  return normalizeServerDataset(res.data);
}

export async function importBigDataToApi(payload: {
  filename: string;
  sheetName: string;
  replaceAll?: boolean;
  yearly: BigDataYearlyRow[];
  monthly: BigDataMonthlyRow[];
  cepItems?: BigDataCepDraft[];
}): Promise<{
  dataset: BigDataDataset;
  monthlyCount: number;
  yearlyCount: number;
  cepCount: number;
}> {
  const res = await postJson<{
    success: boolean;
    monthlyCount: number;
    yearlyCount: number;
    cepCount?: number;
    dashboard: BigDataDataset;
  }>("/big-data/import", payload);
  return {
    dataset: normalizeServerDataset(res.dashboard),
    monthlyCount: res.monthlyCount,
    yearlyCount: res.yearlyCount,
    cepCount: res.cepCount ?? 0
  };
}

export async function saveMonthlyBigDataToApi(
  row: Partial<BigDataMonthlyRow> & { year: number; monthIndex: number; recalculateYear?: boolean }
): Promise<{ dataset: BigDataDataset }> {
  const res = await putJson<{
    success: boolean;
    dashboard: BigDataDataset;
  }>("/big-data/monthly", {
    ...row,
    month: row.monthIndex
  });
  return { dataset: normalizeServerDataset(res.dashboard) };
}

export async function deleteMonthlyBigDataApi(
  year: number,
  monthIndex: number
): Promise<{ dataset: BigDataDataset }> {
  const res = await deleteJson<{
    success: boolean;
    dashboard: BigDataDataset;
  }>(`/big-data/monthly/${year}/${monthIndex}`);
  return { dataset: normalizeServerDataset(res.dashboard) };
}

export async function saveMonthlyBatchBigDataApi(payload: {
  rows: Array<Partial<BigDataMonthlyRow> & { year: number; monthIndex: number }>;
  deletedKeys: Array<{ year: number; month: number }>;
  isAutoSave?: boolean;
}): Promise<{ dataset: BigDataDataset; savedCount: number; deletedCount: number }> {
  const res = await putJson<{
    success: boolean;
    savedCount: number;
    deletedCount: number;
    dashboard: BigDataDataset;
  }>("/big-data/monthly/batch", {
    rows: payload.rows.map((r) => ({ ...r, month: r.monthIndex })),
    deletedKeys: payload.deletedKeys,
    isAutoSave: Boolean(payload.isAutoSave)
  });
  return {
    dataset: normalizeServerDataset(res.dashboard),
    savedCount: res.savedCount ?? 0,
    deletedCount: res.deletedCount ?? 0
  };
}

/**
 * Best-effort background flush used during route unmount, visibility hidden, or tab close.
 * Uses `keepalive: true` when payload fits safely below the browser's 64 KB keepalive ceiling.
 */
export function flushMonthlyBatchKeepalive(payload: {
  rows: Array<Partial<BigDataMonthlyRow> & { year: number; monthIndex: number }>;
  deletedKeys: Array<{ year: number; month: number }>;
}): Promise<void> {
  const token = getAccessToken();
  const body = JSON.stringify({
    rows: payload.rows.map((r) => ({ ...r, month: r.monthIndex })),
    deletedKeys: payload.deletedKeys,
    isAutoSave: true
  });
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Client-MAC": getTerminalMacAddress()
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(buildApiUrl("/big-data/monthly/batch"), {
    method: "PUT",
    headers,
    body,
    keepalive: body.length < 60_000
  })
    .then(() => undefined)
    .catch(() => undefined);
}

export async function verifyAccountPasswordApi(password: string): Promise<boolean> {
  const res = await postJson<{ valid: boolean }>("/auth/verify-password", { password });
  return Boolean(res?.valid);
}

// ── PROGRAM CEP API Helpers ──

export async function saveProgramCepBatchApi(payload: {
  items: Array<BigDataCepDraft & { id?: number | null; clientUid?: string }>;
  deletedIds: number[];
  isAutoSave?: boolean;
}): Promise<{
  items: BigDataCepItem[];
  savedCount: number;
  deletedCount: number;
  assignedIds: Record<string, number>;
}> {
  const res = await putJson<{
    success: boolean;
    savedCount: number;
    deletedCount: number;
    assignedIds?: Record<string, number>;
    items: BigDataCepItem[];
  }>("/big-data/cep/batch", payload);
  return {
    items: Array.isArray(res.items) ? res.items : [],
    savedCount: res.savedCount ?? 0,
    deletedCount: res.deletedCount ?? 0,
    assignedIds: res.assignedIds && typeof res.assignedIds === "object" ? res.assignedIds : {}
  };
}

export function flushProgramCepBatchKeepalive(payload: {
  items: Array<BigDataCepDraft & { id?: number | null; clientUid?: string }>;
  deletedIds: number[];
}): Promise<void> {
  const token = getAccessToken();
  const body = JSON.stringify({ ...payload, isAutoSave: true });
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Client-MAC": getTerminalMacAddress()
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(buildApiUrl("/big-data/cep/batch"), {
    method: "PUT",
    headers,
    body,
    keepalive: body.length < 60_000
  })
    .then(() => undefined)
    .catch(() => undefined);
}

export async function fetchProgramCepApi(): Promise<BigDataCepItem[]> {
  const res = await getJson<{ success: boolean; items: BigDataCepItem[] }>("/big-data/cep");
  if (!res?.success) {
    throw new Error("Gagal mengambil data Program CEP dari database.");
  }
  return Array.isArray(res.items) ? res.items : [];
}

export async function createProgramCepApi(item: BigDataCepDraft): Promise<BigDataCepItem[]> {
  const res = await postJson<{ success: boolean; items: BigDataCepItem[] }>("/big-data/cep", item);
  return Array.isArray(res.items) ? res.items : [];
}

export async function updateProgramCepApi(id: number, item: BigDataCepDraft): Promise<BigDataCepItem[]> {
  const res = await putJson<{ success: boolean; items: BigDataCepItem[] }>(`/big-data/cep/${id}`, item);
  return Array.isArray(res.items) ? res.items : [];
}

export async function deleteProgramCepApi(id: number): Promise<BigDataCepItem[]> {
  const res = await deleteJson<{ success: boolean; items: BigDataCepItem[] }>(`/big-data/cep/${id}`);
  return Array.isArray(res.items) ? res.items : [];
}

export async function importProgramCepApi(payload: {
  filename: string;
  replaceAll?: boolean;
  items: BigDataCepDraft[];
}): Promise<{ importedCount: number; items: BigDataCepItem[] }> {
  const res = await postJson<{
    success: boolean;
    importedCount: number;
    items: BigDataCepItem[];
  }>("/big-data/cep/import", payload);
  return {
    importedCount: res.importedCount,
    items: Array.isArray(res.items) ? res.items : []
  };
}

/**
 * Downloads styled multi-sheet Excel workbook directly from backend (matching original BIG DATA.xlsx):
 * DASHBOARD-1, DASHBOARD-2, PROGRAM CEP, INPUT DATA, Pivot DB-1, Pivot DB-2.
 */
export async function downloadStyledBigDataExcelApi(selectedYear?: number | null): Promise<void> {
  const token = getAccessToken();
  const q = selectedYear && Number.isFinite(selectedYear) ? `?year=${encodeURIComponent(String(selectedYear))}` : "";
  const resp = await fetch(buildApiUrl(`/big-data/export-excel${q}`), {
    headers: token ? { Authorization: `Bearer ${token}` } : {}
  });
  if (!resp.ok) {
    let msg = "Gagal mengekspor file Excel dari server.";
    try {
      const errJson = await resp.json();
      if (errJson?.message) msg = errJson.message;
    } catch {
      // ignore non-json error body
    }
    throw new Error(msg);
  }

  const cd = resp.headers.get("Content-Disposition") || "";
  const match = cd.match(/filename="?([^"]+)"?/i);
  const stamp = new Date().toISOString().slice(0, 10);
  const filename = match?.[1] || `BIG_DATA_Utilitas_${selectedYear ?? "All"}_${stamp}.xlsx`;

  const blob = await resp.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// ── Excel / CSV Workbook Parsers (Auto-detects "INPUT DATA" & "PROGRAM CEP" sheets) ──

function parseFlexibleNumber(val: unknown): number | null {
  if (val === null || val === undefined || val === "" || val === "-") return null;
  if (typeof val === "number") return Number.isFinite(val) ? val : null;
  const s = String(val).trim();
  if (!s || s === "-" || s === "#DIV/0!" || s === "#N/A" || s === "#VALUE!") return null;
  const cleaned = s.replace(/rp|idr|usd|\s/gi, "").replace(/,/g, "");
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function normalizeHeaderKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function pickCol(row: Record<string, unknown>, candidates: string[]): number | null {
  const entries = Object.entries(row);
  for (const cand of candidates) {
    const normCand = normalizeHeaderKey(cand);
    const match = entries.find(([k]) => normalizeHeaderKey(k) === normCand);
    if (match) {
      const parsed = parseFlexibleNumber(match[1]);
      if (parsed !== null) return parsed;
    }
  }
  for (const cand of candidates) {
    const normCand = normalizeHeaderKey(cand);
    const match = entries.find(([k]) => normalizeHeaderKey(k).includes(normCand));
    if (match) {
      const parsed = parseFlexibleNumber(match[1]);
      if (parsed !== null) return parsed;
    }
  }
  return null;
}

function resolveMonthIndex(rawMonth: unknown): number | null {
  if (rawMonth === null || rawMonth === undefined) return null;
  if (typeof rawMonth === "number" && rawMonth >= 1 && rawMonth <= 12) {
    return Math.round(rawMonth);
  }
  const s = String(rawMonth).trim().toLowerCase();
  const num = Number(s);
  if (Number.isFinite(num) && num >= 1 && num <= 12) return Math.round(num);

  const aliases: Array<[string[], number]> = [
    [["jan", "january", "januari"], 1],
    [["feb", "february", "februari"], 2],
    [["mar", "march", "maret"], 3],
    [["apr", "april"], 4],
    [["may", "mei"], 5],
    [["jun", "june", "juni"], 6],
    [["jul", "july", "juli"], 7],
    [["aug", "august", "agustus", "agu"], 8],
    [["sep", "september"], 9],
    [["oct", "october", "oktober", "okt"], 10],
    [["nov", "november"], 11],
    [["dec", "december", "desember", "des"], 12]
  ];
  for (const [keys, idx] of aliases) {
    if (keys.some((k) => s === k || s.startsWith(k))) return idx;
  }
  return null;
}

function sheetToRowsSmart(sheet: WorkSheet): Record<string, unknown>[] {
  const matrix = utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: null });
  let headerRowIdx = 0;
  for (let i = 0; i < Math.min(matrix.length, 15); i++) {
    const row = matrix[i];
    if (!Array.isArray(row)) continue;
    const joined = row.map((c) => normalizeHeaderKey(String(c ?? ""))).filter(Boolean);
    const hasYear = joined.some((h) => h === "year" || h === "tahun" || h === "yr" || h === "date" || h === "tanggal");
    const hasMetric = joined.some(
      (h) =>
        h.includes("bottle") ||
        h.includes("kwh") ||
        h.includes("mmbtu") ||
        h.includes("water") ||
        h.includes("cost") ||
        h.includes("pln")
    );
    if (hasYear && hasMetric) {
      headerRowIdx = i;
      break;
    }
  }
  return utils.sheet_to_json<Record<string, unknown>>(sheet, {
    range: headerRowIdx,
    defval: null
  });
}

function extractYearAndMonth(rawRow: Record<string, unknown>): { year: number | null; month: number | null } {
  let year = pickCol(rawRow, ["year", "tahun", "yr"]);
  const monthNo = pickCol(rawRow, ["monthno", "nobulan", "bulanangka", "monthnum"]);
  const monthRaw = Object.entries(rawRow).find(([k]) => {
    const nk = normalizeHeaderKey(k);
    return nk === "month" || nk === "bulan" || nk === "bln" || nk === "monthname";
  })?.[1];
  let month =
    (monthNo && monthNo >= 1 && monthNo <= 12 ? Math.round(monthNo) : null) ??
    resolveMonthIndex(monthRaw);

  if (!year || !month) {
    const dateRaw = Object.entries(rawRow).find(([k]) => {
      const nk = normalizeHeaderKey(k);
      return nk === "date" || nk === "tanggal" || nk === "periode" || nk === "period";
    })?.[1];

    if (typeof dateRaw === "number" && dateRaw > 30000 && dateRaw < 80000) {
      const epoch = new Date(Math.round((dateRaw - 25569) * 86400 * 1000));
      if (!Number.isNaN(epoch.getTime())) {
        year = year ?? epoch.getUTCFullYear();
        month = month ?? epoch.getUTCMonth() + 1;
      }
    } else if (typeof dateRaw === "string") {
      const mIso = dateRaw.match(/(20\d{2})[-/](\d{1,2})/);
      if (mIso) {
        year = year ?? Number(mIso[1]);
        month = month ?? Number(mIso[2]);
      }
    }
  }

  if (year && (year < 2000 || year > 2100)) year = null;
  return { year: year ? Math.round(year) : null, month };
}

/**
 * Parses "PROGRAM CEP" sheet from an Excel workbook, properly expanding vertically merged cells
 * (e.g. merged Tahun / Mesin across multiple Before/After rows in the original BIG DATA.xlsx).
 */
export function extractProgramCepFromWorkbook(wb: WorkBook, fallbackFirstSheet = false): {
  sheetName: string | null;
  items: BigDataCepDraft[];
} {
  const targetName =
    wb.SheetNames.find((name) => {
      const n = normalizeHeaderKey(name);
      return n === "programcep" || n.includes("programcep") || n === "cep";
    }) ?? (fallbackFirstSheet ? wb.SheetNames[0] : undefined);

  if (!targetName) return { sheetName: null, items: [] };
  const sheet = wb.Sheets[targetName];
  if (!sheet) return { sheetName: null, items: [] };

  const matrix = utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: null });
  if (!matrix || matrix.length === 0) return { sheetName: targetName, items: [] };

  const merges = (sheet["!merges"] as Array<{ s: { r: number; c: number }; e: { r: number; c: number } }>) ?? [];
  const rangeRef = sheet["!ref"] ? utils.decode_range(sheet["!ref"]) : { s: { r: 0, c: 0 } };
  const rowOffset = rangeRef.s.r;
  const colOffset = rangeRef.s.c;

  // Locate header row containing Tahun / Mesin / Before / After / Hasil
  let headerIdx = -1;
  let colYear = -1;
  let colMachine = -1;
  let colBefore = -1;
  let colAfter = -1;
  let colResult = -1;

  for (let i = 0; i < Math.min(matrix.length, 15); i++) {
    const row = matrix[i];
    if (!Array.isArray(row)) continue;
    const norms = row.map((cell) => normalizeHeaderKey(String(cell ?? "")));
    const iMachine = norms.findIndex((h) => h === "mesin" || h === "machine" || h.includes("mesin") || h.includes("equipment"));
    const iBefore = norms.findIndex((h) => h === "before" || h === "sebelum");
    const iAfter = norms.findIndex((h) => h === "after" || h === "sesudah" || h === "setelah");
    if (iMachine !== -1 && (iBefore !== -1 || iAfter !== -1)) {
      headerIdx = i;
      colMachine = iMachine;
      colBefore = iBefore;
      colAfter = iAfter;
      colYear = norms.findIndex((h) => h === "tahun" || h === "year" || h === "yr");
      colResult = norms.findIndex((h) => h === "hasil" || h === "result" || h === "impact" || h === "dampak");
      break;
    }
  }

  if (headerIdx === -1) return { sheetName: targetName, items: [] };

  const colToField = new Map<number, "year" | "machine" | "beforeText" | "afterText" | "resultText">();
  if (colYear >= 0) colToField.set(colYear, "year");
  if (colMachine >= 0) colToField.set(colMachine, "machine");
  if (colBefore >= 0) colToField.set(colBefore, "beforeText");
  if (colAfter >= 0) colToField.set(colAfter, "afterText");
  if (colResult >= 0) colToField.set(colResult, "resultText");

  // Track which matrix rows are covered by merges so rows inside a vertical merge keep exact spans
  const matrixRowToItemIdx = new Map<number, number>();
  const items: BigDataCepDraft[] = [];

  for (let r = headerIdx + 1; r < matrix.length; r++) {
    const row = matrix[r];
    if (!Array.isArray(row)) continue;
    const rawYear = colYear >= 0 ? parseFlexibleNumber(row[colYear]) : null;
    const rawMachine = colMachine >= 0 ? String(row[colMachine] ?? "").trim() : "";
    const beforeText = colBefore >= 0 ? String(row[colBefore] ?? "").trim() : "";
    const afterText = colAfter >= 0 ? String(row[colAfter] ?? "").trim() : "";
    const resultText = colResult >= 0 ? String(row[colResult] ?? "").trim() : "";

    if (rawYear === null && !rawMachine && !beforeText && !afterText && !resultText) continue;

    matrixRowToItemIdx.set(r, items.length);
    items.push({
      year: rawYear !== null && rawYear >= 2000 && rawYear <= 2100 ? Math.round(rawYear) : null,
      machine: rawMachine,
      beforeText,
      afterText,
      resultText,
      sortOrder: items.length + 1
    });
  }

  // Translate Excel `!merges` (e.g. B5:B7, C5:C7) directly into `cellStyles` (rowSpan / colSpan / merged)
  const cepFieldsOrder = ["year", "machine", "beforeText", "afterText", "resultText"] as const;
  for (const m of merges) {
    const sr = m.s.r - rowOffset;
    const er = m.e.r - rowOffset;
    const sc = m.s.c - colOffset;
    const ec = m.e.c - colOffset;
    if (sr <= headerIdx) continue;
    const startItemIdx = matrixRowToItemIdx.get(sr);
    const startField = colToField.get(sc);
    if (startItemIdx === undefined || !startField) continue;

    const spannedItemIndices: number[] = [];
    for (let rr = sr; rr <= er; rr++) {
      const idx = matrixRowToItemIdx.get(rr);
      if (idx !== undefined) spannedItemIndices.push(idx);
    }
    const spannedFields: Array<(typeof cepFieldsOrder)[number]> = [];
    for (let cc = sc; cc <= ec; cc++) {
      const f = colToField.get(cc);
      if (f) spannedFields.push(f);
    }
    const rs = spannedItemIndices.length;
    const cs = spannedFields.length;
    if (rs <= 1 && cs <= 1) continue;

    const masterItem = items[startItemIdx];
    masterItem.cellStyles = { ...(masterItem.cellStyles ?? {}) };
    masterItem.cellStyles[startField] = {
      ...(masterItem.cellStyles[startField] ?? {}),
      ...(rs > 1 ? { rowSpan: rs } : {}),
      ...(cs > 1 ? { colSpan: cs } : {})
    };

    for (const itemIdx of spannedItemIndices) {
      for (const f of spannedFields) {
        if (itemIdx === startItemIdx && f === startField) continue;
        const sub = items[itemIdx];
        sub.cellStyles = { ...(sub.cellStyles ?? {}) };
        sub.cellStyles[f] = { ...(sub.cellStyles[f] ?? {}), merged: true };
        if (f === "year") sub.year = null;
        else if (f === "machine") sub.machine = "";
        else if (f === "beforeText") sub.beforeText = "";
        else if (f === "afterText") sub.afterText = "";
        else if (f === "resultText") sub.resultText = "";
      }
    }
  }

  return { sheetName: targetName, items };
}

export async function parseProgramCepExcelFile(file: File): Promise<{
  sheetName: string;
  items: BigDataCepDraft[];
}> {
  const buf = await file.arrayBuffer();
  const wb = read(buf, { type: "array" });
  const parsed = extractProgramCepFromWorkbook(wb, true);
  return {
    sheetName: parsed.sheetName ?? wb.SheetNames[0] ?? "PROGRAM CEP",
    items: parsed.items
  };
}

export async function parseBigDataExcelFile(file: File): Promise<{
  sheetName: string;
  parsedYearly: BigDataYearlyRow[];
  parsedMonthly: BigDataMonthlyRow[];
  parsedCep: BigDataCepDraft[];
  importedMonths: number;
  importedYears: number;
}> {
  const buf = await file.arrayBuffer();
  const wb = read(buf, { type: "array" });

  // Also parse "PROGRAM CEP" sheet automatically if present inside the uploaded workbook
  const cepExtracted = extractProgramCepFromWorkbook(wb, false);

  // Prioritize "INPUT DATA" sheet when uploading the full multi-sheet Big Data workbook
  const inputDataSheet = wb.SheetNames.find((name) => {
    const n = normalizeHeaderKey(name);
    return n === "inputdata" || n.includes("inputdata") || n === "rawdata" || n === "database";
  });

  const targetSheets = inputDataSheet
    ? [inputDataSheet]
    : wb.SheetNames.filter((name) => !normalizeHeaderKey(name).startsWith("programcep"));

  const monthlyMap = new Map<string, BigDataMonthlyRow>();
  const yearlyDirectMap = new Map<number, BigDataYearlyRow>();
  const usedSheets: string[] = [];

  for (const sName of targetSheets) {
    const sheet = wb.Sheets[sName];
    if (!sheet) continue;
    const rows = sheetToRowsSmart(sheet);
    if (!rows || rows.length === 0) continue;

    let sheetMatchedRows = 0;

    for (const rawRow of rows) {
      const firstText = String(Object.values(rawRow)[0] ?? "").toLowerCase();
      if (firstText.includes("grand total") || firstText === "total") continue;

      const { year, month } = extractYearAndMonth(rawRow);
      if (!year) continue;

      const productionBottle = pickCol(rawRow, [
        "productionbottle", "productbottle", "bottlefinishgood", "finishgood", "produksibotol"
      ]);

      // Granular ELECTRICITY PLN columns from INPUT DATA sheet
      const plnLwbpKwh = pickCol(rawRow, ["electricitylwbpkwh", "lwbpkwh"]);
      const plnWbpKwh = pickCol(rawRow, ["electricitywbpkwh", "wbpkwh"]);
      const pfPenaltyKvarh = pickCol(rawRow, ["pfpenaltykvarh", "penaltykvarh"]);
      const tarifLwbp = pickCol(rawRow, ["tariflwbp"]);
      const tarifWbp = pickCol(rawRow, ["tarifwbp"]);
      const tarifKvarh = pickCol(rawRow, ["tarifkvarh"]);
      const costLwbp = pickCol(rawRow, ["costlwbp"]);
      const costWbp = pickCol(rawRow, ["costwbp"]);
      const costPf = pickCol(rawRow, ["costpf"]);
      const pajakPln = pickCol(rawRow, ["pajak3", "pajakppj", "pajakpju", "pajakpln", "pajak"]);

      const plnKwh =
        pickCol(rawRow, [
          "electricityplntotalkwh", "electricityplnkwh", "plntotalkwh",
          "totalconsumptionelectricityplnkwh", "plnkwh", "kwhpln", "listrikpln"
        ]) ??
        (plnLwbpKwh !== null || plnWbpKwh !== null ? (plnLwbpKwh ?? 0) + (plnWbpKwh ?? 0) : null);

      // Granular ELECTRICITY PV columns from INPUT DATA sheet
      const pvPoi1Kwh = pickCol(rawRow, ["pvpoi1kwh", "poi1kwh"]);
      const pvPoi2Kwh = pickCol(rawRow, ["pvpoi2kwh", "poi2kwh"]);
      const pvUsageHours = pickCol(rawRow, ["lamapemakaianjam", "lamapemakaian"]);
      const tarifPv = pickCol(rawRow, ["tarifpv"]);
      const costPvPoi1 = pickCol(rawRow, ["costpvpoi1"]);
      const costPvPoi2 = pickCol(rawRow, ["costpvpoi2"]);
      const totalPvCostBeforeTax = pickCol(rawRow, ["totalpvcost"]);
      const pvTaxIdr = pickCol(rawRow, ["pph2", "ppn11", "pph", "pvtax"]);

      const pvKwh =
        pickCol(rawRow, [
          "electricitypvtotalkwh", "electricitypvkwh", "pvtotalkwh",
          "totalconsumptionelectricitypvkwh", "pvkwh", "kwhpv", "solarkwh"
        ]) ??
        (pvPoi1Kwh !== null || pvPoi2Kwh !== null ? (pvPoi1Kwh ?? 0) + (pvPoi2Kwh ?? 0) : null);

      // Granular NATURAL GAS columns from INPUT DATA sheet
      const gasMmbtuPgn = pickCol(rawRow, [
        "gasmmbtupgn", "mmbtupgn", "gaspgn", "totalconsumptionnaturalgasmmbtu", "naturalgasmmbtu", "gasmmbtu"
      ]);
      const gasMmbtuCng = pickCol(rawRow, ["gasmmbtucng", "mmbtucng", "gascng"]);
      const penaltyMmbtuPgn = pickCol(rawRow, ["penaltymmbtupgn"]);
      const costUsdMmbtuPgn = pickCol(rawRow, ["costmmbtupgn"]);
      const costUsdPenaltyPgn = pickCol(rawRow, ["costpenaltymmbtupgn"]);
      const costUsdMmbtuCng = pickCol(rawRow, ["costmmbtucng"]);
      const gasCostUsd = pickCol(rawRow, ["gascostusd", "gascost$"]);
      const exchangeRateUsdToIdr = pickCol(rawRow, ["exchangeratetoidr", "exchangerate", "kurs"]);

      // Granular WATER (DEEPWELL) columns from INPUT DATA sheet
      const waterM3Dw1 = pickCol(rawRow, ["waterm3dw1", "m3dw1", "dw1"]);
      const waterM3Dw2 = pickCol(rawRow, ["waterm3dw2", "m3dw2", "dw2"]);
      const waterM3Dw3 = pickCol(rawRow, ["waterm3dw3", "m3dw3", "dw3"]);
      const waterM3Dw4 = pickCol(rawRow, ["waterm3dw4", "m3dw4", "dw4"]);
      const costDw1 = pickCol(rawRow, ["costdw1"]);
      const costDw2 = pickCol(rawRow, ["costdw2"]);
      const costDw3 = pickCol(rawRow, ["costdw3"]);
      const costDw4 = pickCol(rawRow, ["costdw4"]);

      const waterSum =
        waterM3Dw1 !== null || waterM3Dw2 !== null || waterM3Dw3 !== null || waterM3Dw4 !== null
          ? (waterM3Dw1 ?? 0) + (waterM3Dw2 ?? 0) + (waterM3Dw3 ?? 0) + (waterM3Dw4 ?? 0)
          : null;
      const waterTotal =
        pickCol(rawRow, ["watertotalm3", "totalm3", "totalconsumptionwaterm3", "waterm3", "airm3"]) ??
        waterSum;

      const plnCostIdr =
        pickCol(rawRow, [
          "electricityplncostidr", "electricplncostidr", "plncostidr", "electricityplncost", "biayapln", "costpln"
        ]) ??
        (costLwbp !== null || costWbp !== null
          ? (costLwbp ?? 0) + (costWbp ?? 0) + (costPf ?? 0) + (pajakPln ?? 0)
          : null);
      const pvCostIdr =
        pickCol(rawRow, [
          "electricitypvcostidr", "electricpvcostidr", "pvcostidr", "electricitypvcost", "biayapv", "costpv"
        ]) ??
        (totalPvCostBeforeTax !== null ? totalPvCostBeforeTax + (pvTaxIdr ?? 0) : null);
      const gasCostIdr = pickCol(rawRow, [
        "naturalgascostidr", "gascostidr", "biayagas", "costgas"
      ]);
      const waterCostIdr =
        pickCol(rawRow, ["dwwatercostidr", "watercostidr", "biayaair", "costwater"]) ??
        (costDw1 !== null || costDw2 !== null || costDw3 !== null || costDw4 !== null
          ? (costDw1 ?? 0) + (costDw2 ?? 0) + (costDw3 ?? 0) + (costDw4 ?? 0)
          : null);
      const totalCostIdr =
        pickCol(rawRow, ["totalcostidr", "costtotal", "totalcost", "totalbiaya"]) ??
        (plnCostIdr !== null || pvCostIdr !== null || gasCostIdr !== null || waterCostIdr !== null
          ? (plnCostIdr ?? 0) + (pvCostIdr ?? 0) + (gasCostIdr ?? 0) + (waterCostIdr ?? 0)
          : null);

      const costPerBottle = pickCol(rawRow, [
        "costtotalperbottle", "costperbottle", "costperbottleidr", "biayaperbotol"
      ]);
      const costPerKwhPln = pickCol(rawRow, ["costperkwhpln", "costperkwh", "hargakwhpln"]);
      const costPerKwhPv = pickCol(rawRow, ["costperkwhpv", "hargakwhpv"]);
      const costPerM3 = pickCol(rawRow, ["costperm3field", "costperm3", "hargam3"]);
      const costPerMmbtu = pickCol(rawRow, ["costpermmbtu", "hargammbtu"]);

      // Factors, Emissions & PV Saving from INPUT DATA sheet
      const faktorElectricityGj = pickCol(rawRow, ["faktorelectricitygj", "factorelectricitygj"]);
      const factorGasGj = pickCol(rawRow, ["factorgasgj", "faktorgasgj"]);
      const factorEmisiElectricity = pickCol(rawRow, ["factoremisielectricityjamali", "factoremisielectricity"]);
      const factorEmisiGas = pickCol(rawRow, ["factoremisigasmmbtu", "factoremisigas"]);
      const tonCo2 = pickCol(rawRow, ["totaltco2e", "totaltco2", "tonco2e", "tonco2", "emisico2"]);
      const reduceTonCo2 = pickCol(rawRow, ["reducetonco2"]);
      const tarifSavingPv = pickCol(rawRow, ["tarifsavingpv"]);
      const estimatedSavingCostIdr = pickCol(rawRow, [
        "estsavingcostpv", "estimatedsavingcost", "savingcost", "savingidr", "penghematansolar"
      ]);

      const extraFields: BigDataExtraFields = {};
      const setExtra = (k: keyof BigDataExtraFields, v: number | null) => {
        if (v !== null) extraFields[k] = v;
      };
      setExtra("plnLwbpKwh", plnLwbpKwh);
      setExtra("plnWbpKwh", plnWbpKwh);
      setExtra("pfPenaltyKvarh", pfPenaltyKvarh);
      setExtra("tarifLwbp", tarifLwbp);
      setExtra("tarifWbp", tarifWbp);
      setExtra("tarifKvarh", tarifKvarh);
      setExtra("costLwbp", costLwbp);
      setExtra("costWbp", costWbp);
      setExtra("costPf", costPf);
      setExtra("pajakPln", pajakPln);
      setExtra("pvPoi1Kwh", pvPoi1Kwh);
      setExtra("pvPoi2Kwh", pvPoi2Kwh);
      setExtra("pvUsageHours", pvUsageHours);
      setExtra("tarifPv", tarifPv);
      setExtra("costPvPoi1", costPvPoi1);
      setExtra("costPvPoi2", costPvPoi2);
      setExtra("totalPvCostBeforeTax", totalPvCostBeforeTax);
      setExtra("pvTaxIdr", pvTaxIdr);
      setExtra("penaltyMmbtuPgn", penaltyMmbtuPgn);
      setExtra("costUsdMmbtuPgn", costUsdMmbtuPgn);
      setExtra("costUsdPenaltyPgn", costUsdPenaltyPgn);
      setExtra("costUsdMmbtuCng", costUsdMmbtuCng);
      setExtra("gasCostUsd", gasCostUsd);
      setExtra("exchangeRateUsdToIdr", exchangeRateUsdToIdr);
      setExtra("costDw1", costDw1);
      setExtra("costDw2", costDw2);
      setExtra("costDw3", costDw3);
      setExtra("costDw4", costDw4);
      setExtra("faktorElectricityGj", faktorElectricityGj);
      setExtra("factorGasGj", factorGasGj);
      setExtra("factorEmisiElectricity", factorEmisiElectricity);
      setExtra("factorEmisiGas", factorEmisiGas);
      setExtra("reduceTonCo2", reduceTonCo2);
      setExtra("tarifSavingPv", tarifSavingPv);

      const hasAnyValue =
        productionBottle !== null ||
        plnKwh !== null ||
        gasMmbtuPgn !== null ||
        waterTotal !== null ||
        plnCostIdr !== null ||
        gasCostIdr !== null ||
        totalCostIdr !== null ||
        costPerBottle !== null;
      if (!hasAnyValue) continue;

      sheetMatchedRows++;

      if (month) {
        const totalKwh =
          plnKwh !== null || pvKwh !== null ? (plnKwh ?? 0) + (pvKwh ?? 0) : null;
        const totalGas =
          gasMmbtuPgn !== null || gasMmbtuCng !== null
            ? +((gasMmbtuPgn ?? 0) + (gasMmbtuCng ?? 0)).toFixed(2)
            : null;
        const key = `${year}-${month}`;
        const prev = monthlyMap.get(key);
        monthlyMap.set(key, {
          year,
          monthIndex: month,
          monthLabel: MONTH_NAMES_EN[month - 1],
          productionBottle: productionBottle ?? prev?.productionBottle ?? null,
          plnKwh: plnKwh ?? prev?.plnKwh ?? null,
          pvKwh: pvKwh ?? prev?.pvKwh ?? null,
          totalKwh: totalKwh ?? prev?.totalKwh ?? null,
          gasMmbtuPgn: gasMmbtuPgn ?? prev?.gasMmbtuPgn ?? null,
          gasMmbtuCng: gasMmbtuCng ?? prev?.gasMmbtuCng ?? null,
          gasMmbtu: totalGas ?? prev?.gasMmbtu ?? null,
          waterM3Dw1: waterM3Dw1 ?? prev?.waterM3Dw1 ?? null,
          waterM3Dw2: waterM3Dw2 ?? prev?.waterM3Dw2 ?? null,
          waterM3Dw3: waterM3Dw3 ?? prev?.waterM3Dw3 ?? null,
          waterM3Dw4: waterM3Dw4 ?? prev?.waterM3Dw4 ?? null,
          waterM3: waterTotal ?? prev?.waterM3 ?? null,
          plnCostIdr: plnCostIdr ?? prev?.plnCostIdr ?? null,
          pvCostIdr: pvCostIdr ?? prev?.pvCostIdr ?? null,
          gasCostIdr: gasCostIdr ?? prev?.gasCostIdr ?? null,
          waterCostIdr: waterCostIdr ?? prev?.waterCostIdr ?? null,
          totalCostIdr: totalCostIdr ?? prev?.totalCostIdr ?? null,
          costPerBottle:
            costPerBottle ??
            (totalCostIdr !== null && productionBottle && productionBottle > 0
              ? +(totalCostIdr / productionBottle).toFixed(2)
              : prev?.costPerBottle ?? null),
          costPerKwhPln:
            costPerKwhPln ??
            (plnCostIdr !== null && plnKwh && plnKwh > 0
              ? +(plnCostIdr / plnKwh).toFixed(2)
              : prev?.costPerKwhPln ?? null),
          costPerKwhPv:
            costPerKwhPv ??
            (pvCostIdr !== null && pvKwh && pvKwh > 0
              ? +(pvCostIdr / pvKwh).toFixed(2)
              : prev?.costPerKwhPv ?? null),
          costPerM3:
            costPerM3 ??
            (waterCostIdr !== null && waterTotal && waterTotal > 0
              ? +(waterCostIdr / waterTotal).toFixed(2)
              : prev?.costPerM3 ?? null),
          costPerMmbtu:
            costPerMmbtu ??
            (gasCostIdr !== null && totalGas && totalGas > 0
              ? +(gasCostIdr / totalGas).toFixed(2)
              : prev?.costPerMmbtu ?? null),
          indexKwh:
            totalKwh !== null && productionBottle && productionBottle > 0
              ? +(totalKwh / productionBottle).toFixed(3)
              : prev?.indexKwh ?? null,
          indexMmbtu:
            totalGas !== null && productionBottle && productionBottle > 0
              ? +(totalGas / productionBottle).toFixed(5)
              : prev?.indexMmbtu ?? null,
          indexM3:
            waterTotal !== null && productionBottle && productionBottle > 0
              ? +(waterTotal / productionBottle).toFixed(5)
              : prev?.indexM3 ?? null,
          estimatedSavingCostIdr: estimatedSavingCostIdr ?? prev?.estimatedSavingCostIdr ?? null,
          tonCo2: tonCo2 ?? prev?.tonCo2 ?? null,
          extraFields: { ...(prev?.extraFields ?? {}), ...extraFields }
        });
      } else {
        const bottles = productionBottle ?? 0;
        const pKwh = plnKwh ?? 0;
        const gPgn = gasMmbtuPgn ?? 0;
        const gCng = gasMmbtuCng ?? 0;
        const totGas = gPgn + gCng;
        const gjE = bottles > 0 ? +((pKwh * 0.0036) / bottles).toFixed(5) : 0;
        const gjG = bottles > 0 ? +((totGas * 1.055056) / bottles).toFixed(5) : 0;
        yearlyDirectMap.set(
          year,
          buildYearlyRow({
            year,
            productionBottle: bottles,
            plnKwh,
            pvKwh,
            gasMmbtuPgn: gPgn,
            gasMmbtuCng: gCng,
            waterM3: waterTotal,
            plnCostIdr: plnCostIdr ?? 0,
            pvCostIdr: pvCostIdr ?? 0,
            gasCostIdr: gasCostIdr ?? 0,
            waterCostIdr: waterCostIdr ?? 0,
            estimatedSavingCostIdr,
            tonCo2: tonCo2 ?? 0,
            co2Pct: 0,
            gjElectricityPerBottle: gjE,
            gjGasPerBottle: gjG,
            totalGjPerBottle: +(gjE + gjG).toFixed(5)
          })
        );
      }
    }

    if (sheetMatchedRows > 0) usedSheets.push(sName);
  }

  const parsedMonthly = Array.from(monthlyMap.values()).sort((a, b) =>
    a.year !== b.year ? a.year - b.year : a.monthIndex - b.monthIndex
  );
  const parsedYearly = Array.from(yearlyDirectMap.values()).sort((a, b) => a.year - b.year);
  const yearSet = new Set<number>([...parsedYearly.map((y) => y.year), ...parsedMonthly.map((m) => m.year)]);

  if (cepExtracted.items.length > 0 && cepExtracted.sheetName) {
    usedSheets.push(cepExtracted.sheetName);
  }
  const sheetName = usedSheets.join(", ") || inputDataSheet || wb.SheetNames[0] || "Sheet1";

  return {
    sheetName,
    parsedYearly,
    parsedMonthly,
    parsedCep: cepExtracted.items,
    importedMonths: parsedMonthly.length,
    importedYears: yearSet.size
  };
}
