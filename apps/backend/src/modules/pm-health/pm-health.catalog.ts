import { getPostgresPool } from "../../database/postgres";
import type { PmMeta } from "./pm-health.types";

export const PM_CATALOG: PmMeta[] = [
  // ─── Factory 1 (ew21) ───
  { pmId: "PM132", name: "F1 MAIN SUPPLY QC OFFICE & LAB", factory: "Factory 1", groupId: "ew21", area: "HVAC QC & Produksi", model: "PM5100", category: "hvac_qc", department: "Utility", endpointUrl: "electric_ew21" },
  { pmId: "PM133", name: "F1 MDP3", factory: "Factory 1", groupId: "ew21", area: "Panel Distribusi & Water Treatment", model: "PM5100", category: "distribution", department: "Utility", endpointUrl: "electric_ew21" },
  { pmId: "PM134", name: "F1 WH 4 PENERANGAN", factory: "Factory 1", groupId: "ew21", area: "HVAC Warehouse & Penerangan", model: "PM5100", category: "hvac_wh", department: "Other", endpointUrl: "electric_ew21" },
  { pmId: "PM135", name: "F1 MDP-2", factory: "Factory 1", groupId: "ew21", area: "Panel Distribusi & Water Treatment", model: "PM5100", category: "distribution", department: "Utility", endpointUrl: "electric_ew21" },
  { pmId: "PM136", name: "F1 MDP-1.2", factory: "Factory 1", groupId: "ew21", area: "Panel Distribusi & Water Treatment", model: "PM5100", category: "distribution", department: "Utility", endpointUrl: "electric_ew21" },
  { pmId: "PM138", name: "F1 FULL COOLING WF1-U3", factory: "Factory 1", groupId: "ew21", area: "HVAC QC & Produksi", model: "PM5100", category: "hvac_qc", department: "HVAC", endpointUrl: "electric_ew21" },
  { pmId: "PM139", name: "F1 MDP-1.1", factory: "Factory 1", groupId: "ew21", area: "Panel Distribusi & Water Treatment", model: "PM5100", category: "distribution", department: "Utility", endpointUrl: "electric_ew21" },
  { pmId: "PM140", name: "F1 COMPRESSED AIR ZT-55", factory: "Factory 1", groupId: "ew21", area: "Compressed Air", model: "PM5100", category: "compressed_air", department: "Utility", endpointUrl: "electric_ew21" },
  { pmId: "PM151", name: "F1 HVAC OFFICE ATAS", factory: "Factory 1", groupId: "ew21", area: "HVAC Warehouse & Penerangan", model: "PA330", category: "hvac_wh", department: "HVAC", endpointUrl: "electric_ew21" },
  { pmId: "PM152", name: "F1 COOLING TOWER PUMP WF1-U3", factory: "Factory 1", groupId: "ew21", area: "Cooling Tower", model: "PA330", category: "cooling_tower", department: "Utility", endpointUrl: "electric_ew21" },
  { pmId: "PM153", name: "F1 HVAC-QC", factory: "Factory 1", groupId: "ew21", area: "HVAC QC & Produksi", model: "PA330", category: "hvac_qc", department: "HVAC", endpointUrl: "electric_ew21" },
  { pmId: "PM154", name: "F1 LIGHTING WH 1", factory: "Factory 1", groupId: "ew21", area: "HVAC Warehouse & Penerangan", model: "PA330", category: "hvac_wh", department: "Other", endpointUrl: "electric_ew21" },
  { pmId: "PM175", name: "F1 ST3", factory: "Factory 1", groupId: "ew21", area: "Panel Distribusi & Water Treatment", model: "PA330", category: "distribution", department: "Utility", endpointUrl: "electric_ew21" },
  { pmId: "PM176", name: "F1 QC LAB", factory: "Factory 1", groupId: "ew21", area: "Panel Distribusi & Water Treatment", model: "PA330", category: "distribution", department: "Other", endpointUrl: "electric_ew21" },
  { pmId: "PM177", name: "F1 CHILLER PREP DAIKIN BARAT", factory: "Factory 1", groupId: "ew21", area: "Chiller", model: "PA330", category: "chiller", department: "HVAC", endpointUrl: "electric_ew21" },
  { pmId: "PM178", name: "F1 CHILLER PREP DAIKIN TIMUR", factory: "Factory 1", groupId: "ew21", area: "Chiller", model: "PA330", category: "chiller", department: "HVAC", endpointUrl: "electric_ew21" },
  { pmId: "PM179", name: "F1 HVAC WH-3", factory: "Factory 1", groupId: "ew21", area: "HVAC Warehouse & Penerangan", model: "PA330", category: "hvac_wh", department: "HVAC", endpointUrl: "electric_ew21" },
  { pmId: "PM180", name: "F1 CHILLER BP WF1-U3", factory: "Factory 1", groupId: "ew21", area: "Chiller", model: "PA330", category: "chiller", department: "HVAC", endpointUrl: "electric_ew21" },
  { pmId: "PM181", name: "F1 COOLING TOWER FAN WF1-U3", factory: "Factory 1", groupId: "ew21", area: "Cooling Tower", model: "PA330", category: "cooling_tower", department: "Utility", endpointUrl: "electric_ew21" },
  { pmId: "PM182", name: "F1 COMPRESSED AIR ZT-30.1&2", factory: "Factory 1", groupId: "ew21", area: "Compressed Air", model: "PA330", category: "compressed_air", department: "Utility", endpointUrl: "electric_ew21" },
  { pmId: "PM183", name: "F1 COMPRESSED AIR ALE-30", factory: "Factory 1", groupId: "ew21", area: "Compressed Air", model: "PA330", category: "compressed_air", department: "Utility", endpointUrl: "electric_ew21" },
  { pmId: "PM184", name: "F1 BOILER 4", factory: "Factory 1", groupId: "ew21", area: "Boiler", model: "PA330", category: "boiler", department: "Utility", endpointUrl: "electric_ew21" },
  { pmId: "PM185", name: "F1 HVAC WF1U3", factory: "Factory 1", groupId: "ew21", area: "HVAC QC & Produksi", model: "PA330", category: "hvac_qc", department: "HVAC", endpointUrl: "electric_ew21" },

  // ─── Factory 2 (ew22) ───
  { pmId: "PM201", name: "F2 PUTR-1", factory: "Factory 2", groupId: "ew22", area: "Panel Distribusi & Water Treatment", model: "PM5100", category: "distribution", department: "Utility", endpointUrl: "electric_ew22" },
  { pmId: "PM202", name: "F2 PUTR-2", factory: "Factory 2", groupId: "ew22", area: "Panel Distribusi & Water Treatment", model: "PM5100", category: "distribution", department: "Utility", endpointUrl: "electric_ew22" },
  { pmId: "PM203", name: "F2 HEATER WF2U2", factory: "Factory 2", groupId: "ew22", area: "HVAC QC & Produksi", model: "PM5100", category: "hvac_qc", department: "Utility", endpointUrl: "electric_ew22" },
  { pmId: "PM205", name: "F2 AHU WF2UI", factory: "Factory 2", groupId: "ew22", area: "HVAC QC & Produksi", model: "PM5100", category: "hvac_qc", department: "HVAC", endpointUrl: "electric_ew22" },
  { pmId: "PM206", name: "F2 COOLING FASE-1", factory: "Factory 2", groupId: "ew22", area: "Cooling Tower", model: "PM5100", category: "cooling_tower", department: "Utility", endpointUrl: "electric_ew22" },
  { pmId: "PM207", name: "F2 WH 6", factory: "Factory 2", groupId: "ew22", area: "HVAC Warehouse & Penerangan", model: "PM5100", category: "hvac_wh", department: "Other", endpointUrl: "electric_ew22" },
  { pmId: "PM208", name: "F2 WH 5", factory: "Factory 2", groupId: "ew22", area: "HVAC Warehouse & Penerangan", model: "PM5100", category: "hvac_wh", department: "Other", endpointUrl: "electric_ew22" },
  { pmId: "PM209", name: "F2 CHILLER - WF2U2", factory: "Factory 2", groupId: "ew22", area: "Chiller", model: "PM5300", category: "chiller", department: "HVAC", endpointUrl: "electric_ew22" },
  { pmId: "PM210", name: "F2 MAIN CRITICAL PANEL", factory: "Factory 2", groupId: "ew22", area: "Panel Distribusi & Water Treatment", model: "PM5350", category: "distribution", department: "Utility", endpointUrl: "electric_ew22" },
  { pmId: "PM211", name: "F2 PANEL OTOKLAF WF2U1", factory: "Factory 2", groupId: "ew22", area: "Panel Distribusi & Water Treatment", model: "PM5350", category: "distribution", department: "Other", endpointUrl: "electric_ew22" },
  { pmId: "PM212", name: "F2 PANEL OTOKLAF WF2U2", factory: "Factory 2", groupId: "ew22", area: "Panel Distribusi & Water Treatment", model: "PM5350", category: "distribution", department: "Other", endpointUrl: "electric_ew22" },
  { pmId: "PM213", name: "F2 BOILER-5", factory: "Factory 2", groupId: "ew22", area: "Boiler", model: "PM5350", category: "boiler", department: "Utility", endpointUrl: "electric_ew22" },
  { pmId: "PM214", name: "F2 COMPRESSED AIR ATLAS", factory: "Factory 2", groupId: "ew22", area: "Compressed Air", model: "PM5100", category: "compressed_air", department: "Utility", endpointUrl: "electric_ew22" },
  { pmId: "PM215", name: "F2 COOLING CRITICAL", factory: "Factory 2", groupId: "ew22", area: "Cooling Tower", model: "PM5350", category: "cooling_tower", department: "Utility", endpointUrl: "electric_ew22" },
  { pmId: "PM226", name: "F2 WH-7", factory: "Factory 2", groupId: "ew22", area: "HVAC Warehouse & Penerangan", model: "PM5300", category: "hvac_wh", department: "Other", endpointUrl: "electric_ew22" },
  { pmId: "PM229", name: "F2 KOBELCO ALE-250", factory: "Factory 2", groupId: "ew22", area: "Compressed Air", model: "PM5300", category: "compressed_air", department: "Utility", endpointUrl: "electric_ew22" },
  { pmId: "PM271", name: "F2 CHILLER RTAC 250 (RO&HVAC)", factory: "Factory 2", groupId: "ew22", area: "Chiller", model: "PA330", category: "chiller", department: "HVAC", endpointUrl: "electric_ew22" },
  { pmId: "PM272", name: "F2 CHILLER RTAC 170 (RO)", factory: "Factory 2", groupId: "ew22", area: "Chiller", model: "PA330", category: "chiller", department: "HVAC", endpointUrl: "electric_ew22" },
  { pmId: "PM273", name: "RETURN SAMPLE QC", factory: "Factory 2", groupId: "ew22", area: "HVAC QC & Produksi", model: "PA330", category: "hvac_qc", department: "Other", endpointUrl: "electric_ew22" },
  { pmId: "PM274", name: "F2 CHILLER RTAC 100 (BP)", factory: "Factory 2", groupId: "ew22", area: "Chiller", model: "PA330", category: "chiller", department: "HVAC", endpointUrl: "electric_ew22" },
  { pmId: "PM288", name: "F2 PENERANGAN PD", factory: "Factory 2", groupId: "ew22", area: "HVAC Warehouse & Penerangan", model: "PA330", category: "hvac_wh", department: "Other", endpointUrl: "electric_ew22" },
  { pmId: "PM291", name: "F2 WH-4", factory: "Factory 2", groupId: "ew22", area: "HVAC Warehouse & Penerangan", model: "Weidmuller", category: "hvac_wh", department: "HVAC", endpointUrl: "electric_ew22" },
  { pmId: "PM292", name: "F2 CHILLER RTAC 185", factory: "Factory 2", groupId: "ew22", area: "Chiller", model: "PA330", category: "chiller", department: "HVAC", endpointUrl: "electric_ew22" },

  // ─── Factory 2 (ew23) ───
  { pmId: "PM318", name: "F2 COOLING FASE-2", factory: "Factory 2", groupId: "ew23", area: "Cooling Tower", model: "PM5300", category: "cooling_tower", department: "Utility", endpointUrl: "electric_ew23" },
  { pmId: "PM319", name: "F2 CHILLER RTAC-27S (PREP)", factory: "Factory 2", groupId: "ew23", area: "Chiller", model: "PA330", category: "chiller", department: "HVAC", endpointUrl: "electric_ew23" },
  { pmId: "PM320", name: "F2 WT-DU-PSG", factory: "Factory 2", groupId: "ew23", area: "Panel Distribusi & Water Treatment", model: "PM5300", category: "distribution", department: "Utility", endpointUrl: "electric_ew23" },
  { pmId: "PM321", name: "F2 AHU-1 - WF2U2", factory: "Factory 2", groupId: "ew23", area: "HVAC QC & Produksi", model: "PM5100", category: "hvac_qc", department: "HVAC", endpointUrl: "electric_ew23" },
  { pmId: "PM322", name: "F2 AHU-2 - WF2U2", factory: "Factory 2", groupId: "ew23", area: "HVAC QC & Produksi", model: "PM5350", category: "hvac_qc", department: "HVAC", endpointUrl: "electric_ew23" },
  { pmId: "PM323", name: "F2 PW GENERATION - RO", factory: "Factory 2", groupId: "ew23", area: "Panel Distribusi & Water Treatment", model: "PM5300", category: "distribution", department: "Utility", endpointUrl: "electric_ew23" },
  { pmId: "PM324", name: "F2 COOLING TOWER CT-PUMP", factory: "Factory 2", groupId: "ew23", area: "Cooling Tower", model: "PM5300", category: "cooling_tower", department: "Utility", endpointUrl: "electric_ew23" },
  { pmId: "PM325", name: "F2 COOLING TOWER CT-FAN", factory: "Factory 2", groupId: "ew23", area: "Cooling Tower", model: "PM5100", category: "cooling_tower", department: "Utility", endpointUrl: "electric_ew23" },
  { pmId: "PM327", name: "F2 PUTR-NEW", factory: "Factory 2", groupId: "ew23", area: "Panel Distribusi & Water Treatment", model: "PM5300", category: "distribution", department: "Utility", endpointUrl: "electric_ew23" },
  { pmId: "PM337", name: "F2 MCC BP 7", factory: "Factory 2", groupId: "ew23", area: "Panel Distribusi & Water Treatment", model: "PA330", category: "distribution", department: "Other", endpointUrl: "electric_ew23" },

  // ─── Incoming Cubicles ───
  { pmId: "PM410", name: "INCOMING CUBICLE PLN", factory: "Incoming PLN", groupId: "ew23", area: "Incoming Cubicles", model: "PM8000", category: "cubicles", department: "Utility", endpointUrl: "electric_pln" },
  { pmId: "PM411", name: "INCOMING CUBICLE WF1", factory: "Factory 1", groupId: "ew23", area: "Incoming Cubicles", model: "PM5560", category: "cubicles", department: "Utility", endpointUrl: "electric_wf1" },
  { pmId: "PM412", name: "INCOMING CUBICLE WF2", factory: "Factory 2", groupId: "ew23", area: "Incoming Cubicles", model: "PM5560", category: "cubicles", department: "Utility", endpointUrl: "electric_wf2" }
];

const STATIC_PM_BY_ID = new Map<string, PmMeta>(
  PM_CATALOG.map((item) => [item.pmId.toUpperCase(), item])
);

// Dynamic Power Meters onboarded via Power Meter Monitoring (config_type = 'pm_registry')
const DYNAMIC_PM_BY_ID = new Map<string, PmMeta>();
let dynamicCatalogLoadedAt = 0;
const DYNAMIC_CATALOG_TTL_MS = 15_000;

export function normalizePmId(raw: string): string {
  const cleaned = String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, "");
  if (!cleaned) return "";
  if (cleaned.startsWith("PM")) return cleaned.replace(/^PM_(\d+[A-Z0-9]*)$/, "PM$1");
  return `PM${cleaned}`;
}

function normalizeFactoryValue(rawFactory?: string | null, groupId?: string | null): PmMeta["factory"] {
  const f = String(rawFactory || "").trim().toLowerCase();
  if (f === "factory 1" || f === "wf1" || f === "consumption_fact_1" || f === "realtime_fact_1" || f === "f1") {
    return "Factory 1";
  }
  if (f === "factory 2" || f === "wf2" || f === "consumption_fact_2" || f === "realtime_fact_2" || f === "f2") {
    return "Factory 2";
  }
  if (f.includes("incoming") || f.includes("pln")) {
    return "Incoming PLN";
  }
  const g = String(groupId || "").trim().toLowerCase();
  if (g === "ew21") return "Factory 1";
  if (g === "ew22" || g === "ew23") return "Factory 2";
  return "Lainnya";
}

function resolveGroupFromRow(val: Record<string, any>): string {
  const rawGrp = String(val.group_id || val.groupId || "").trim().toLowerCase();
  if (rawGrp === "ew21" || rawGrp === "ew22" || rawGrp === "ew23") return rawGrp;
  const ep = String(val.endpoint_url || val.endpointUrl || "").trim().toLowerCase();
  if (ep.includes("electric_ew21")) return "ew21";
  if (ep.includes("electric_ew22")) return "ew22";
  if (ep.includes("electric_ew23")) return "ew23";
  const f = String(val.factory || "").trim().toLowerCase();
  if (f.includes("1") || f === "wf1") return "ew21";
  return "ew22";
}

function areaToCategory(area: string): string {
  const a = area.toLowerCase();
  if (a.includes("cooling")) return "cooling_tower";
  if (a.includes("chiller")) return "chiller";
  if (a.includes("boiler")) return "boiler";
  if (a.includes("compress")) return "compressed_air";
  if (a.includes("warehouse") || a.includes("penerangan") || a.includes("lighting")) return "hvac_wh";
  if (a.includes("hvac") || a.includes("qc")) return "hvac_qc";
  if (a.includes("distribusi") || a.includes("water") || a.includes("panel")) return "distribution";
  if (a.includes("incoming") || a.includes("cubicle")) return "cubicles";
  return "custom";
}

export function registerDynamicPmInMemory(meta: PmMeta): void {
  const pmId = normalizePmId(meta.pmId);
  if (!pmId) return;
  DYNAMIC_PM_BY_ID.set(pmId, {
    ...meta,
    pmId,
    isDynamic: !STATIC_PM_BY_ID.has(pmId)
  });
}

export async function refreshDynamicPmCatalog(): Promise<PmMeta[]> {
  try {
    const pool = getPostgresPool();
    const res = await pool.query(`
      SELECT config_type, config_key, label, value, enabled, created_at
      FROM electricity_config
      WHERE config_type = 'pm_registry'
         OR (config_type = 'equipment_display' AND COALESCE((value->>'is_new_pm')::boolean, false) = true)
      ORDER BY CASE WHEN config_type = 'pm_registry' THEN 0 ELSE 1 END, id ASC
    `);

    const nextMap = new Map<string, PmMeta>();
    for (const row of res.rows) {
      if (row.config_type === "pm_registry" && row.enabled === false) continue;
      const val = (row.value && typeof row.value === "object" ? row.value : {}) as Record<string, any>;
      const pmId = normalizePmId(String(val.pm_id || val.pmId || val.json_key || row.config_key || ""));
      if (!pmId) continue;
      if (row.config_type !== "pm_registry" && (STATIC_PM_BY_ID.has(pmId) || nextMap.has(pmId))) continue;

      const groupId = resolveGroupFromRow(val);
      const factory = normalizeFactoryValue(val.factory, groupId);
      const area = String(val.area || val.categoryLabel || val.subArea || "Lainnya").trim() || "Lainnya";
      const endpointUrl = String(val.endpoint_url || val.endpointUrl || `electric_${groupId}`).trim();
      const rawName = String(val.name || row.label || pmId).trim();

      nextMap.set(pmId, {
        pmId,
        name: rawName || pmId,
        factory,
        groupId,
        area,
        model: String(val.model || "Power Meter").trim() || "Power Meter",
        category: String(val.category || areaToCategory(area)).trim(),
        department: String(val.department || "Utility").trim(),
        endpointUrl,
        isDynamic: !STATIC_PM_BY_ID.has(pmId),
        registeredAt: val.registered_at || (row.created_at ? new Date(row.created_at).toISOString() : null)
      });
    }

    DYNAMIC_PM_BY_ID.clear();
    for (const [k, v] of nextMap.entries()) {
      DYNAMIC_PM_BY_ID.set(k, v);
    }
    dynamicCatalogLoadedAt = Date.now();
  } catch {
    // Keep existing in-memory cache on transient DB failure
  }
  return getAllCatalogPms();
}

export async function ensureDynamicPmCatalogLoaded(force = false): Promise<PmMeta[]> {
  if (force || dynamicCatalogLoadedAt === 0 || Date.now() - dynamicCatalogLoadedAt > DYNAMIC_CATALOG_TTL_MS) {
    return refreshDynamicPmCatalog();
  }
  return getAllCatalogPms();
}

export function getAllCatalogPms(): PmMeta[] {
  const merged = new Map<string, PmMeta>();
  for (const item of PM_CATALOG) {
    merged.set(item.pmId.toUpperCase(), item);
  }
  for (const [pmId, item] of DYNAMIC_PM_BY_ID.entries()) {
    const base = merged.get(pmId);
    merged.set(pmId, base ? { ...base, ...item, isDynamic: base.isDynamic ?? false } : item);
  }
  return Array.from(merged.values()).sort((a, b) => {
    const numA = parseInt(a.pmId.replace(/\D/g, "") || "99999", 10);
    const numB = parseInt(b.pmId.replace(/\D/g, "") || "99999", 10);
    if (numA !== numB) return numA - numB;
    return a.pmId.localeCompare(b.pmId);
  });
}

export function getCatalogPmIds(): string[] {
  return getAllCatalogPms().map((p) => p.pmId.toUpperCase());
}

export function isKnownCatalogPm(rawPmId: string): boolean {
  const key = normalizePmId(rawPmId);
  if (!key) return false;
  return STATIC_PM_BY_ID.has(key) || DYNAMIC_PM_BY_ID.has(key);
}

export function resolvePmMeta(rawPmId: string, rawGroupId?: string | null): PmMeta {
  const key = normalizePmId(rawPmId) || String(rawPmId || "").trim().toUpperCase();
  const dynamic = DYNAMIC_PM_BY_ID.get(key);
  if (dynamic) return dynamic;
  const known = STATIC_PM_BY_ID.get(key);
  if (known) return known;

  const grp = String(rawGroupId || "").trim().toLowerCase();
  let factory: PmMeta["factory"] = "Lainnya";
  if (grp === "ew21") factory = "Factory 1";
  else if (grp === "ew22" || grp === "ew23") factory = "Factory 2";

  return {
    pmId: key || "UNKNOWN",
    name: key || "Unknown Power Meter",
    factory,
    groupId: grp || "-",
    area: "Lainnya",
    model: "Power Meter"
  };
}

export function isIncomingCubiclePm(pmId: string): boolean {
  const up = pmId.toUpperCase();
  return up === "PM410" || up === "PM411" || up === "PM412";
}
