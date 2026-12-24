import crypto from "crypto";
import fs from "fs";
import path from "path";
import { env } from "../../config/env.config";
import { logger } from "../../config/logger.config";
import { getMongoDb } from "../../database/mongo";
import { GLOBAL_CONFIG_COLLECTION } from "../../database/collections";
import {
  callGeminiGenerateContent,
  clearGeminiModelCache,
  discoverGeminiVisionModels,
  GeminiAuthError,
  getActiveGeminiModelLabel,
  parseGeminiJsonResponse
} from "../../services/gemini-model.resolver";
import { resolvePmMeta } from "./pm-health.catalog";
import type {
  CrosscheckComparisonRow,
  CrosscheckConfidence,
  CrosscheckExtractedValue,
  CrosscheckImageItem,
  CrosscheckLiveEndpointOrigin,
  CrosscheckOverallStatus,
  CrosscheckPairSummary,
  CrosscheckParamKey,
  CrosscheckRowStatus,
  CrosscheckSource,
  CrosscheckSourceCompleteness,
  CrosscheckSourceTag,
  CrosscheckToleranceMode,
  PmCrosscheckRecord,
  PmCrosscheckReport,
  PmCrosscheckSummaryItem
} from "./pm-health.types";

const DATA_DIR = path.resolve(__dirname, "..", "..", "..", "data", "pm-health");
const CROSSCHECK_FILE = path.join(DATA_DIR, "pm-crosscheck.json");
const AI_CONFIG_FILE = path.join(DATA_DIR, "ai-config.json");
const IMAGES_ROOT_DIR = path.join(DATA_DIR, "crosscheck-images");
const MONGO_RECORDS_COLLECTION = "pm_crosscheck_records";
const MONGO_IMAGES_COLLECTION = "pm_crosscheck_images";
const MONGO_AI_CONFIG_KEY = "pm_crosscheck_ai";
const GEMINI_BATCH_SIZE = 4;

export interface CrosscheckAnalyzeJob {
  jobId: string;
  pmId: string;
  status: "running" | "done" | "error";
  totalImages: number;
  completedImages: number;
  failedImages: number;
  currentImageName: string | null;
  activeModel: string | null;
  error: string | null;
  failedDetails: string[];
  startedAt: string;
  finishedAt: string | null;
}

function getSafeMongoDb() {
  try {
    const db = getMongoDb();
    if (db && typeof (db as any).collection === "function") return db;
  } catch {
    // ignore
  }
  return null;
}

function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 10) return `${trimmed.slice(0, 3)}***`;
  return `${trimmed.slice(0, 6)}••••••${trimmed.slice(-4)}`;
}

interface StoredAiConfig {
  geminiApiKey: string;
  updatedAt: string | null;
  updatedBy: string | null;
}

let cachedCustomAiConfig: StoredAiConfig | null = null;
let aiConfigHydrated = false;

function readLocalAiConfig(): StoredAiConfig | null {
  try {
    if (fs.existsSync(AI_CONFIG_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(AI_CONFIG_FILE, "utf-8"));
      if (parsed && typeof parsed.geminiApiKey === "string" && parsed.geminiApiKey.trim()) {
        return {
          geminiApiKey: parsed.geminiApiKey.trim(),
          updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : null,
          updatedBy: typeof parsed.updatedBy === "string" ? parsed.updatedBy : null
        };
      }
    }
  } catch {
    // ignore corrupt local file
  }
  return null;
}

function writeLocalAiConfig(cfg: StoredAiConfig | null) {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    if (!cfg || !cfg.geminiApiKey) {
      if (fs.existsSync(AI_CONFIG_FILE)) fs.unlinkSync(AI_CONFIG_FILE);
      return;
    }
    const tmp = `${AI_CONFIG_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), "utf-8");
    fs.renameSync(tmp, AI_CONFIG_FILE);
  } catch (err: any) {
    logger.warn(`[PM-Crosscheck] Failed writing local ai-config.json: ${err?.message || err}`);
  }
}

export async function ensureAiConfigHydrated(): Promise<void> {
  if (aiConfigHydrated) return;
  const local = readLocalAiConfig();
  if (local) {
    cachedCustomAiConfig = local;
  }
  const db = getSafeMongoDb();
  if (db) {
    try {
      const doc = await db.collection(GLOBAL_CONFIG_COLLECTION).findOne({ key: MONGO_AI_CONFIG_KEY });
      if (doc && typeof doc.geminiApiKey === "string" && doc.geminiApiKey.trim()) {
        cachedCustomAiConfig = {
          geminiApiKey: doc.geminiApiKey.trim(),
          updatedAt: typeof doc.updatedAt === "string" ? doc.updatedAt : null,
          updatedBy: typeof doc.updatedBy === "string" ? doc.updatedBy : null
        };
        writeLocalAiConfig(cachedCustomAiConfig);
      }
      aiConfigHydrated = true;
    } catch {
      // retry next time if mongo temporarily unavailable
    }
  } else if (local) {
    aiConfigHydrated = true;
  }
}

export async function resolveGeminiApiKey(): Promise<{
  apiKey: string;
  source: "ui_saved" | "env" | "none";
}> {
  await ensureAiConfigHydrated();
  if (cachedCustomAiConfig?.geminiApiKey) {
    return { apiKey: cachedCustomAiConfig.geminiApiKey, source: "ui_saved" };
  }
  const envKey = String(process.env.GEMINI_API_KEY || env.geminiApiKey || "").trim();
  if (envKey) {
    return { apiKey: envKey, source: "env" };
  }
  return { apiKey: "", source: "none" };
}

export async function getCrosscheckAiConfigStatus(): Promise<{
  configured: boolean;
  source: "ui_saved" | "env" | "none";
  maskedKey: string;
  model: string;
  updatedAt: string | null;
  updatedBy: string | null;
}> {
  const { apiKey, source } = await resolveGeminiApiKey();
  const activeModel = await getActiveGeminiModelLabel(apiKey, Boolean(apiKey));
  return {
    configured: Boolean(apiKey),
    source,
    maskedKey: apiKey ? maskApiKey(apiKey) : "",
    model: activeModel,
    updatedAt: source === "ui_saved" ? cachedCustomAiConfig?.updatedAt || null : null,
    updatedBy: source === "ui_saved" ? cachedCustomAiConfig?.updatedBy || null : null
  };
}

export async function saveCrosscheckAiApiKey(
  rawKey: string | null,
  actor: string,
  nowWib: string
): Promise<ReturnType<typeof getCrosscheckAiConfigStatus>> {
  const cleaned = typeof rawKey === "string" ? rawKey.trim() : "";
  if (cleaned && cleaned.length < 20) {
    throw new Error("Format Gemini API Key tidak valid (terlalu pendek).");
  }

  // Validate key & auto-discover active Gemini Vision models immediately on save
  if (cleaned) {
    try {
      await discoverGeminiVisionModels(cleaned, true);
    } catch (err: any) {
      if (err instanceof GeminiAuthError) {
        throw err;
      }
      logger.warn(`[PM-Crosscheck] Live model discovery on save skipped: ${err?.message || err}`);
    }
  } else {
    clearGeminiModelCache();
  }

  const nextCfg: StoredAiConfig | null = cleaned
    ? { geminiApiKey: cleaned, updatedAt: nowWib, updatedBy: actor || "Admin" }
    : null;

  cachedCustomAiConfig = nextCfg;
  aiConfigHydrated = true;
  writeLocalAiConfig(nextCfg);

  const db = getSafeMongoDb();
  if (db) {
    try {
      if (nextCfg) {
        await db.collection(GLOBAL_CONFIG_COLLECTION).updateOne(
          { key: MONGO_AI_CONFIG_KEY },
          { $set: { key: MONGO_AI_CONFIG_KEY, ...nextCfg } },
          { upsert: true }
        );
      } else {
        await db.collection(GLOBAL_CONFIG_COLLECTION).deleteOne({ key: MONGO_AI_CONFIG_KEY });
      }
    } catch (err: any) {
      logger.warn(`[PM-Crosscheck] Mongo ai-config sync skipped: ${err?.message || err}`);
    }
  }

  return getCrosscheckAiConfigStatus();
}

export interface CrosscheckParamSpec {
  key: CrosscheckParamKey;
  label: string;
  group: string;
  unit: string;
  /** Tight match tolerance in percentage */
  tightPct: number;
  /** Tight match absolute floor tolerance */
  tightAbs: number;
  /** Slight drift (warning) percentage tolerance */
  driftPct: number;
  /** Slight drift absolute floor tolerance */
  driftAbs: number;
}

export const CROSSCHECK_PARAM_SPECS: CrosscheckParamSpec[] = [
  // Status
  { key: "status", label: "Status PM", group: "Status", unit: "", tightPct: 0, tightAbs: 0, driftPct: 0, driftAbs: 0 },
  // Energi
  { key: "active_energy", label: "Active Energy (kWh)", group: "Energi", unit: "kWh", tightPct: 0.5, tightAbs: 5, driftPct: 2.0, driftAbs: 25 },
  { key: "kvarh", label: "Reactive Energy (kVARh)", group: "Energi", unit: "kVARh", tightPct: 0.5, tightAbs: 5, driftPct: 2.0, driftAbs: 25 },
  { key: "kvah", label: "Apparent Energy (kVAh)", group: "Energi", unit: "kVAh", tightPct: 0.5, tightAbs: 5, driftPct: 2.0, driftAbs: 25 },
  // Daya
  { key: "active_power_total", label: "Active Power Total", group: "Daya", unit: "kW", tightPct: 3.5, tightAbs: 0.6, driftPct: 10.0, driftAbs: 2.0 },
  { key: "reactive_power_total", label: "Reactive Power Total", group: "Daya", unit: "kVAR", tightPct: 5.0, tightAbs: 0.8, driftPct: 12.0, driftAbs: 2.5 },
  { key: "apparent_power_total", label: "Apparent Power Total", group: "Daya", unit: "kVA", tightPct: 3.5, tightAbs: 0.6, driftPct: 10.0, driftAbs: 2.0 },
  { key: "power_factor", label: "Power Factor (PF)", group: "Daya", unit: "", tightPct: 3.5, tightAbs: 0.03, driftPct: 8.0, driftAbs: 0.07 },
  // Tegangan L-L
  { key: "volt_ab", label: "Tegangan L1-L2 (Vab)", group: "Tegangan L-L", unit: "V", tightPct: 1.5, tightAbs: 5, driftPct: 3.5, driftAbs: 12 },
  { key: "volt_bc", label: "Tegangan L2-L3 (Vbc)", group: "Tegangan L-L", unit: "V", tightPct: 1.5, tightAbs: 5, driftPct: 3.5, driftAbs: 12 },
  { key: "volt_ca", label: "Tegangan L3-L1 (Vca)", group: "Tegangan L-L", unit: "V", tightPct: 1.5, tightAbs: 5, driftPct: 3.5, driftAbs: 12 },
  { key: "volt_ll", label: "Tegangan L-L Avg", group: "Tegangan L-L", unit: "V", tightPct: 1.5, tightAbs: 5, driftPct: 3.5, driftAbs: 12 },
  // Tegangan L-N
  { key: "volt_an", label: "Tegangan L1-N (Van)", group: "Tegangan L-N", unit: "V", tightPct: 1.5, tightAbs: 3.5, driftPct: 3.5, driftAbs: 8 },
  { key: "volt_bn", label: "Tegangan L2-N (Vbn)", group: "Tegangan L-N", unit: "V", tightPct: 1.5, tightAbs: 3.5, driftPct: 3.5, driftAbs: 8 },
  { key: "volt_cn", label: "Tegangan L3-N (Vcn)", group: "Tegangan L-N", unit: "V", tightPct: 1.5, tightAbs: 3.5, driftPct: 3.5, driftAbs: 8 },
  { key: "volt_ln", label: "Tegangan L-N Avg", group: "Tegangan L-N", unit: "V", tightPct: 1.5, tightAbs: 3.5, driftPct: 3.5, driftAbs: 8 },
  // Arus & Frekuensi
  { key: "current_a", label: "Arus Fasa A / L1 (Ia)", group: "Arus & Frekuensi", unit: "A", tightPct: 5.0, tightAbs: 1.5, driftPct: 12.0, driftAbs: 4.0 },
  { key: "current_b", label: "Arus Fasa B / L2 (Ib)", group: "Arus & Frekuensi", unit: "A", tightPct: 5.0, tightAbs: 1.5, driftPct: 12.0, driftAbs: 4.0 },
  { key: "current_c", label: "Arus Fasa C / L3 (Ic)", group: "Arus & Frekuensi", unit: "A", tightPct: 5.0, tightAbs: 1.5, driftPct: 12.0, driftAbs: 4.0 },
  { key: "frequency", label: "Frekuensi", group: "Arus & Frekuensi", unit: "Hz", tightPct: 0.6, tightAbs: 0.3, driftPct: 1.5, driftAbs: 0.7 },
  // Power Quality
  { key: "voltage_unbalance", label: "Voltage Unbalance", group: "Power Quality", unit: "%", tightPct: 15.0, tightAbs: 0.4, driftPct: 35.0, driftAbs: 1.0 },
  { key: "current_unbalance", label: "Current Unbalance", group: "Power Quality", unit: "%", tightPct: 15.0, tightAbs: 1.5, driftPct: 35.0, driftAbs: 4.0 },
  { key: "thd_volt_a", label: "THDv Fasa A", group: "Power Quality", unit: "%", tightPct: 12.0, tightAbs: 0.4, driftPct: 25.0, driftAbs: 1.0 },
  { key: "thd_volt_b", label: "THDv Fasa B", group: "Power Quality", unit: "%", tightPct: 12.0, tightAbs: 0.4, driftPct: 25.0, driftAbs: 1.0 },
  { key: "thd_volt_c", label: "THDv Fasa C", group: "Power Quality", unit: "%", tightPct: 12.0, tightAbs: 0.4, driftPct: 25.0, driftAbs: 1.0 },
  { key: "thd_current_a", label: "THDi Fasa A", group: "Power Quality", unit: "%", tightPct: 12.0, tightAbs: 1.2, driftPct: 25.0, driftAbs: 3.0 },
  { key: "thd_current_b", label: "THDi Fasa B", group: "Power Quality", unit: "%", tightPct: 12.0, tightAbs: 1.2, driftPct: 25.0, driftAbs: 3.0 },
  { key: "thd_current_c", label: "THDi Fasa C", group: "Power Quality", unit: "%", tightPct: 12.0, tightAbs: 1.2, driftPct: 25.0, driftAbs: 3.0 }
];

const SPEC_BY_KEY = new Map<CrosscheckParamKey, CrosscheckParamSpec>(
  CROSSCHECK_PARAM_SPECS.map((s) => [s.key, s])
);
const VALID_PARAM_KEYS = new Set<string>(CROSSCHECK_PARAM_SPECS.map((s) => s.key));

function sanitizePmId(pmId: string): string {
  return String(pmId || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, "");
}

function createEmptyRecord(pmId: string): PmCrosscheckRecord {
  return {
    pmId,
    toleranceMode: "strict",
    images: [],
    liveEndpointSnapshot: null,
    manualOverrides: {},
    lastAnalyzedAt: null,
    lastAnalyzedBy: null,
    aiModel: null,
    aiSummary: null,
    updatedAt: null
  };
}

/**
 * Dynamic electrical parameters naturally fluctuate second-by-second on motors/chillers/compressors
 * when photos are taken several seconds apart, whereas voltages, frequency, and cumulative kWh stay stable.
 */
const DYNAMIC_LOAD_PARAMS = new Set<CrosscheckParamKey>([
  "active_power_total",
  "reactive_power_total",
  "apparent_power_total",
  "power_factor",
  "current_a",
  "current_b",
  "current_c",
  "voltage_unbalance",
  "current_unbalance",
  "thd_volt_a",
  "thd_volt_b",
  "thd_volt_c",
  "thd_current_a",
  "thd_current_b",
  "thd_current_c"
]);

function effectiveTolerances(
  spec: CrosscheckParamSpec,
  mode: CrosscheckToleranceMode
): { tightPct: number; tightAbs: number; driftPct: number; driftAbs: number } {
  if (spec.key === "status") {
    return { tightPct: 0, tightAbs: 0, driftPct: 0, driftAbs: 0 };
  }
  if (mode === "strict") {
    return {
      tightPct: spec.tightPct,
      tightAbs: spec.tightAbs,
      driftPct: spec.driftPct,
      driftAbs: spec.driftAbs
    };
  }
  const isDynamic = DYNAMIC_LOAD_PARAMS.has(spec.key);
  const isEnergy = spec.key === "active_energy" || spec.key === "kvarh" || spec.key === "kvah";
  if (mode === "normal") {
    // Handles ~5-30s field gap: relaxes fluctuating load params, keeps voltage/freq/energy strict
    const tm = isDynamic ? 1.55 : isEnergy ? 1.2 : 1.1;
    const dm = isDynamic ? 1.7 : isEnergy ? 1.3 : 1.15;
    return {
      tightPct: spec.tightPct * tm,
      tightAbs: spec.tightAbs * tm,
      driftPct: spec.driftPct * dm,
      driftAbs: spec.driftAbs * dm
    };
  }
  // "relaxed": Handles ~1-5 minute field walk gap while still catching register/scale errors
  const tm = isDynamic ? 2.2 : isEnergy ? 1.8 : 1.25;
  const dm = isDynamic ? 2.5 : isEnergy ? 2.2 : 1.4;
  return {
    tightPct: spec.tightPct * tm,
    tightAbs: spec.tightAbs * tm,
    driftPct: spec.driftPct * dm,
    driftAbs: spec.driftAbs * dm
  };
}

function parseDataUrl(dataUrl: string): { mimeType: string; buffer: Buffer; ext: string } {
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  let mimeType = "image/jpeg";
  let base64 = dataUrl;
  if (match && match.length === 3) {
    mimeType = match[1].toLowerCase();
    base64 = match[2];
  }
  const ext =
    mimeType.includes("png")
      ? "png"
      : mimeType.includes("webp")
      ? "webp"
      : mimeType.includes("gif")
      ? "gif"
      : "jpg";
  const buffer = Buffer.from(base64, "base64");
  if (buffer.length === 0) {
    throw new Error("Data gambar kosong atau tidak valid.");
  }
  if (buffer.length > 15 * 1024 * 1024) {
    throw new Error("Ukuran gambar melebihi batas maksimum 15 MB.");
  }
  return { mimeType, buffer, ext };
}

function normalizeParamValue(key: CrosscheckParamKey, rawVal: number, rawUnit?: string): number {
  let val = Number(rawVal);
  if (!Number.isFinite(val) || Math.abs(val) >= 1e20) return Number.NaN;
  const u = (rawUnit || "").trim().toLowerCase();

  // Status flag (1 = Online, 0 = Offline)
  if (key === "status") {
    return val !== 0 ? 1 : 0;
  }

  // Power factor 4-quadrant Schneider normalization (e.g., 1.05 -> 0.95, -0.95 -> 0.95)
  // Reject IEEE-754 FLT_MAX sentinel / overflow values (|val| > 2.0) as invalid/no-load
  if (key === "power_factor") {
    if (Math.abs(val) > 2.0) return Number.NaN;
    if (val > 1.0 && val <= 2.0) val = 2.0 - val;
    else if (val < -1.0 && val >= -2.0) val = -2.0 - val;
    val = Math.min(1.0, Math.abs(val));
    return Number(val.toFixed(3));
  }

  // Energy unit conversions -> kWh / kVARh / kVAh
  if (key === "active_energy") {
    if (u === "mwh") val = val * 1000;
    else if (u === "gwh") val = val * 1_000_000;
    else if (u === "wh") val = val / 1000;
    return Number(val.toFixed(2));
  }
  if (key === "kvarh") {
    if (u === "mvarh") val = val * 1000;
    else if (u === "gvarh") val = val * 1_000_000;
    else if (u === "varh") val = val / 1000;
    return Number(val.toFixed(2));
  }
  if (key === "kvah") {
    if (u === "mvah") val = val * 1000;
    else if (u === "gvah") val = val * 1_000_000;
    else if (u === "vah") val = val / 1000;
    return Number(val.toFixed(2));
  }

  // Power unit conversions -> kW / kVAR / kVA
  if (key === "active_power_total") {
    if (u === "w" || u === "watt") val = val / 1000;
    else if (u === "mw") val = val * 1000;
    return Number(val.toFixed(2));
  }
  if (key === "reactive_power_total") {
    if (u === "var") val = val / 1000;
    else if (u === "mvar") val = val * 1000;
    return Number(val.toFixed(2));
  }
  if (key === "apparent_power_total") {
    if (u === "va") val = val / 1000;
    else if (u === "mva") val = val * 1000;
    return Number(val.toFixed(2));
  }

  // Voltage unit conversion -> V
  if (
    key === "volt_ab" ||
    key === "volt_bc" ||
    key === "volt_ca" ||
    key === "volt_ll" ||
    key === "volt_an" ||
    key === "volt_bn" ||
    key === "volt_cn" ||
    key === "volt_ln"
  ) {
    if (u === "kv") val = val * 1000;
    return Number(val.toFixed(2));
  }

  // Current unit conversion -> A
  if (key === "current_a" || key === "current_b" || key === "current_c") {
    if (u === "ka") val = val * 1000;
    else if (u === "ma") val = val / 1000;
    return Number(val.toFixed(2));
  }

  // Schneider PM / eWON / Ignition report unbalance directly in % (e.g. 0.01 = 0.01%, 5.12 = 5.12%)
  if (key === "voltage_unbalance" || key === "current_unbalance") {
    return Number(val.toFixed(2));
  }

  return Number(val.toFixed(2));
}

function confidenceRank(c: CrosscheckConfidence): number {
  if (c === "high") return 3;
  if (c === "medium") return 2;
  return 1;
}

function detectScaleMismatch(a: number, b: number): string | null {
  if (Math.abs(a) < 1e-6 || Math.abs(b) < 1e-6) return null;
  const ratio = Math.max(Math.abs(a), Math.abs(b)) / Math.min(Math.abs(a), Math.abs(b));
  const candidates: { factor: number; label: string }[] = [
    { factor: 10, label: "×10 / ÷10" },
    { factor: 100, label: "×100 / ÷100" },
    { factor: 1000, label: "×1000 / ÷1000 (kWh vs MWh / W vs kW)" },
    { factor: 10000, label: "×10.000" }
  ];
  for (const c of candidates) {
    if (Math.abs(ratio - c.factor) / c.factor <= 0.04) {
      return c.label;
    }
  }
  return null;
}

function comparePairValues(
  spec: CrosscheckParamSpec,
  a: number,
  b: number,
  mode: CrosscheckToleranceMode
): { status: "match" | "slight_diff" | "scale_mismatch" | "mismatch"; absDiff: number; pctDiff: number; scaleLabel: string | null } {
  if (spec.key === "status") {
    const sa = a !== 0 ? 1 : 0;
    const sb = b !== 0 ? 1 : 0;
    return sa === sb
      ? { status: "match", absDiff: 0, pctDiff: 0, scaleLabel: null }
      : { status: "mismatch", absDiff: 1, pctDiff: 100, scaleLabel: null };
  }

  const absDiff = Math.abs(a - b);
  const denom = Math.max(Math.abs(a), Math.abs(b), 1e-9);
  const pctDiff = (absDiff / denom) * 100;
  const tol = effectiveTolerances(spec, mode);

  // Exact or within tight tolerance
  if (absDiff <= tol.tightAbs || pctDiff <= tol.tightPct) {
    return { status: "match", absDiff, pctDiff, scaleLabel: null };
  }

  // Slight drift (normal live load fluctuation between taking LCD photo & eWON/Endpoint capture)
  if (absDiff <= tol.driftAbs || pctDiff <= tol.driftPct) {
    return { status: "slight_diff", absDiff, pctDiff, scaleLabel: null };
  }

  // Check classic Modbus / SCADA scaling mismatch (×10, ×100, ×1000)
  const scaleLabel = detectScaleMismatch(a, b);
  if (scaleLabel) {
    return { status: "scale_mismatch", absDiff, pctDiff, scaleLabel };
  }

  return { status: "mismatch", absDiff, pctDiff, scaleLabel: null };
}

function resolveEffectiveSource(img: CrosscheckImageItem): CrosscheckSource | null {
  if (img.source !== "auto") return img.source;
  return img.detectedSource;
}

function isNullExtracted(item: CrosscheckExtractedValue | null | undefined): boolean {
  if (!item) return false;
  return item.isNull === true || item.value === null || typeof item.value !== "number" || !Number.isFinite(item.value);
}

function buildSourceCompleteness(
  bucket: Record<string, CrosscheckExtractedValue>,
  rawTotalKeyCount?: number | null
): CrosscheckSourceCompleteness {
  let validCount = 0;
  const nullKeys: CrosscheckParamKey[] = [];
  const missingKeys: CrosscheckParamKey[] = [];

  for (const spec of CROSSCHECK_PARAM_SPECS) {
    const item = bucket[spec.key];
    if (!item) {
      missingKeys.push(spec.key);
    } else if (isNullExtracted(item)) {
      nullKeys.push(spec.key);
    } else {
      validCount++;
    }
  }

  const detectedTotal = validCount + nullKeys.length;
  const expectedTotal = CROSSCHECK_PARAM_SPECS.length;
  return {
    detectedTotal,
    validCount,
    nullCount: nullKeys.length,
    missingCount: missingKeys.length,
    nullKeys,
    missingKeys,
    rawTotalKeyCount: rawTotalKeyCount ?? null,
    isComplete: validCount === expectedTotal && nullKeys.length === 0 && missingKeys.length === 0
  };
}

function formatSpecShortVal(spec: CrosscheckParamSpec, item: CrosscheckExtractedValue): string {
  if (isNullExtracted(item)) return "null";
  if (spec.key === "status") return item.value ? "1 (Online)" : "0 (Offline)";
  return `${item.value}${spec.unit ? ` ${spec.unit}` : ""}`;
}

/**
 * Merges extracted values from arbitrarily many images per source bucket
 * (e.g. multi-page eWON screenshots + Endpoint screenshot/live snapshot + Panel LCD photos)
 * and performs deterministic 3-way engineering comparison across all 28 standard Ignition/eWON parameters,
 * including explicit `null` value detection and parameter-count completeness verification.
 */
export function computeCrosscheckReport(record: PmCrosscheckRecord): PmCrosscheckReport {
  const toleranceMode: CrosscheckToleranceMode =
    record.toleranceMode === "normal" || record.toleranceMode === "relaxed" ? record.toleranceMode : "strict";
  const merged: Record<CrosscheckSource, Record<string, CrosscheckExtractedValue>> = {
    ewon: {},
    endpoint: {},
    panel_lcd: {}
  };

  let ewonImages = 0;
  let endpointImages = 0;
  let panelLcdImages = 0;
  let autoImages = 0;

  // 1. Seed Endpoint from Live Snapshot first (images & manual overrides take higher precedence if present)
  if (record.liveEndpointSnapshot?.values) {
    for (const [k, v] of Object.entries(record.liveEndpointSnapshot.values)) {
      if (!VALID_PARAM_KEYS.has(k)) continue;
      merged.endpoint[k] = { ...v, isLiveEndpoint: true };
    }
  }

  // 2. Merge all images belonging to each source bucket (unlimited photos per source!)
  for (const img of record.images) {
    const effSource = resolveEffectiveSource(img);
    if (effSource === "ewon") ewonImages++;
    else if (effSource === "endpoint") endpointImages++;
    else if (effSource === "panel_lcd") panelLcdImages++;
    else autoImages++;

    if (!effSource) continue;
    const bucket = merged[effSource];

    for (const [k, rawItem] of Object.entries(img.extractedParams || {})) {
      if (!VALID_PARAM_KEYS.has(k)) continue;
      const existing = bucket[k];
      const existingIsNull = isNullExtracted(existing);
      const incomingIsNull = isNullExtracted(rawItem);
      // Prefer image-extracted over live snapshot for endpoint if uploaded; among multiple photos of same source,
      // prefer a non-null reading over null, and higher confidence / newer photo if both are non-null.
      const shouldReplace =
        !existing ||
        existing.isLiveEndpoint ||
        (existingIsNull && !incomingIsNull) ||
        (existingIsNull === incomingIsNull && confidenceRank(rawItem.confidence) >= confidenceRank(existing.confidence));
      if (shouldReplace) {
        bucket[k] = {
          ...rawItem,
          imageId: img.id,
          imageName: img.caption ? `${img.caption} (${img.fileName})` : img.fileName
        };
      }
    }
  }

  // 3. Apply any user manual overrides on top
  const sources: CrosscheckSource[] = ["ewon", "endpoint", "panel_lcd"];
  for (const src of sources) {
    const overrides = record.manualOverrides?.[src];
    if (!overrides) continue;
    for (const [k, item] of Object.entries(overrides)) {
      if (!VALID_PARAM_KEYS.has(k) || !item) continue;
      merged[src][k] = { ...item, manualOverride: true };
    }
  }

  const hasLiveEndpoint = Boolean(
    record.liveEndpointSnapshot && Object.keys(record.liveEndpointSnapshot.values).length > 0
  );
  const endpointCompleteness = buildSourceCompleteness(
    merged.endpoint,
    record.liveEndpointSnapshot?.rawTotalKeyCount ?? null
  );
  const ewonCompleteness = buildSourceCompleteness(merged.ewon, null);
  const lcdCompletenessFull = buildSourceCompleteness(merged.panel_lcd, null);

  // Endpoint has full context when live Ignition JSON was pulled OR a full Endpoint screenshot (>= 15 keys) was uploaded
  const endpointHasFullContext = hasLiveEndpoint || endpointCompleteness.detectedTotal >= 15;

  // 4. Compare parameter-by-parameter across all 3 sources (all 28 standard parameters)
  const rows: CrosscheckComparisonRow[] = [];
  const initPair = (): CrosscheckPairSummary => ({
    comparedCount: 0,
    matchCount: 0,
    slightDiffCount: 0,
    mismatchCount: 0,
    status: "insufficient"
  });
  const pairEwonEndpoint = initPair();
  const pairEwonLcd = initPair();
  const pairEndpointLcd = initPair();

  let matchCount = 0;
  let slightDiffCount = 0;
  let scaleMismatchCount = 0;
  let mismatchCount = 0;
  let missingInEndpointCount = 0;
  let nullValueCount = 0;
  let singleSourceCount = 0;

  for (const spec of CROSSCHECK_PARAM_SPECS) {
    const ev = merged.ewon[spec.key] ?? null;
    const ep = merged.endpoint[spec.key] ?? null;
    const lcd = merged.panel_lcd[spec.key] ?? null;

    const present: { src: CrosscheckSource; label: string; item: CrosscheckExtractedValue }[] = [];
    if (ev) present.push({ src: "ewon", label: "eWON", item: ev });
    if (ep) present.push({ src: "endpoint", label: "Endpoint", item: ep });
    if (lcd) present.push({ src: "panel_lcd", label: "Panel LCD", item: lcd });

    if (present.length === 0) continue;

    const anyNull = present.some((p) => isNullExtracted(p.item));
    if (anyNull) nullValueCount++;

    // Case A: Parameter exists in eWON (or LCD) while Endpoint has full context, yet key is completely absent in Ignition
    if (!ep && endpointHasFullContext && (ev || lcd)) {
      let worstStatus: CrosscheckRowStatus = "missing_in_endpoint";
      let maxAbsDiff: number | null = null;
      let maxPctDiff: number | null = null;
      let scaleDetected: string | null = null;
      const notes: string[] = [];

      if (ev) {
        pairEwonEndpoint.comparedCount++;
        pairEwonEndpoint.mismatchCount++;
        notes.push(
          isNullExtracted(ev)
            ? "eWON bernilai null & parameter TIDAK ADA di Endpoint Ignition"
            : `Terbaca di eWON (${formatSpecShortVal(spec, ev)}), tetapi parameter TIDAK ADA di Endpoint Ignition`
        );
      } else if (lcd) {
        pairEndpointLcd.comparedCount++;
        pairEndpointLcd.mismatchCount++;
        notes.push(
          `Terbaca di Panel LCD (${formatSpecShortVal(spec, lcd)}), tetapi parameter TIDAK ADA di Endpoint Ignition`
        );
      }

      if (ev && lcd && !isNullExtracted(ev) && !isNullExtracted(lcd)) {
        const cmp = comparePairValues(spec, ev.value!, lcd.value!, toleranceMode);
        pairEwonLcd.comparedCount++;
        maxAbsDiff = Number(cmp.absDiff.toFixed(3));
        maxPctDiff = Number(cmp.pctDiff.toFixed(2));
        if (cmp.status === "match") pairEwonLcd.matchCount++;
        else if (cmp.status === "slight_diff") {
          pairEwonLcd.slightDiffCount++;
          notes.push(`eWON vs Panel LCD: selisih ${cmp.pctDiff.toFixed(1)}%`);
        } else {
          pairEwonLcd.mismatchCount++;
          if (cmp.scaleLabel) scaleDetected = cmp.scaleLabel;
          notes.push(`eWON vs Panel LCD: beda signifikan (${cmp.pctDiff.toFixed(1)}%)`);
        }
      }

      missingInEndpointCount++;
      rows.push({
        key: spec.key,
        label: spec.label,
        group: spec.group,
        unit: spec.unit,
        ewon: ev,
        endpoint: null,
        panel_lcd: lcd,
        status: worstStatus,
        maxAbsDiff,
        maxPctDiff,
        note: notes.join("; "),
        scaleFactorDetected: scaleDetected
      });
      continue;
    }

    // Case B: Only 1 source has this parameter
    if (present.length === 1) {
      if (isNullExtracted(present[0].item)) {
        // Explicit `null` in Endpoint/eWON is a real problem, never neutral single_source!
        mismatchCount++;
        rows.push({
          key: spec.key,
          label: spec.label,
          group: spec.group,
          unit: spec.unit,
          ewon: ev,
          endpoint: ep,
          panel_lcd: lcd,
          status: "mismatch",
          maxAbsDiff: null,
          maxPctDiff: null,
          note: `Parameter bernilai null di ${present[0].label} (tidak mengirim angka valid).`
        });
        continue;
      }

      singleSourceCount++;
      rows.push({
        key: spec.key,
        label: spec.label,
        group: spec.group,
        unit: spec.unit,
        ewon: ev,
        endpoint: ep,
        panel_lcd: lcd,
        status: "single_source",
        maxAbsDiff: null,
        maxPctDiff: null,
        note: `Baru terbaca di ${present[0].label}. Tambahkan gambar sumber lain untuk crosscheck.`
      });
      continue;
    }

    // Case C: 2 or 3 sources present — compare every available pair
    let worstStatus: CrosscheckRowStatus = "match";
    let maxAbsDiff: number | null = null;
    let maxPctDiff: number | null = null;
    let scaleDetected: string | null = null;
    const pairNotes: string[] = [];

    const checkPair = (
      p1: { label: string; item: CrosscheckExtractedValue },
      p2: { label: string; item: CrosscheckExtractedValue },
      summaryBucket: CrosscheckPairSummary
    ) => {
      summaryBucket.comparedCount++;
      const n1 = isNullExtracted(p1.item);
      const n2 = isNullExtracted(p2.item);

      if (n1 || n2) {
        summaryBucket.mismatchCount++;
        if (worstStatus !== "scale_mismatch") worstStatus = "mismatch";
        if (n1 && n2) {
          pairNotes.push(`${p1.label} & ${p2.label} sama-sama bernilai null`);
        } else if (n1) {
          pairNotes.push(`${p1.label} bernilai null, sedangkan ${p2.label} terbaca ${formatSpecShortVal(spec, p2.item)}`);
        } else {
          pairNotes.push(`${p2.label} bernilai null, sedangkan ${p1.label} terbaca ${formatSpecShortVal(spec, p1.item)}`);
        }
        return;
      }

      const cmp = comparePairValues(spec, p1.item.value!, p2.item.value!, toleranceMode);
      if (maxAbsDiff === null || cmp.absDiff > maxAbsDiff) maxAbsDiff = cmp.absDiff;
      if (maxPctDiff === null || cmp.pctDiff > maxPctDiff) maxPctDiff = cmp.pctDiff;

      if (cmp.status === "match") {
        summaryBucket.matchCount++;
      } else if (cmp.status === "slight_diff") {
        summaryBucket.slightDiffCount++;
        if (worstStatus === "match") worstStatus = "slight_diff";
        pairNotes.push(`${p1.label} vs ${p2.label}: selisih ${cmp.pctDiff.toFixed(1)}%`);
      } else if (cmp.status === "scale_mismatch") {
        summaryBucket.mismatchCount++;
        worstStatus = "scale_mismatch";
        scaleDetected = cmp.scaleLabel;
        pairNotes.push(`${p1.label} vs ${p2.label}: beda skala ${cmp.scaleLabel}`);
      } else {
        summaryBucket.mismatchCount++;
        if (worstStatus !== "scale_mismatch") worstStatus = "mismatch";
        pairNotes.push(
          spec.key === "status"
            ? `${p1.label} (${formatSpecShortVal(spec, p1.item)}) vs ${p2.label} (${formatSpecShortVal(spec, p2.item)})`
            : `${p1.label} vs ${p2.label}: selisih ${cmp.pctDiff.toFixed(1)}%`
        );
      }
    };

    if (ev && ep) checkPair({ label: "eWON", item: ev }, { label: "Endpoint", item: ep }, pairEwonEndpoint);
    if (ev && lcd) checkPair({ label: "eWON", item: ev }, { label: "Panel LCD", item: lcd }, pairEwonLcd);
    if (ep && lcd) checkPair({ label: "Endpoint", item: ep }, { label: "Panel LCD", item: lcd }, pairEndpointLcd);

    if (worstStatus === "match") matchCount++;
    else if (worstStatus === "slight_diff") slightDiffCount++;
    else if (worstStatus === "scale_mismatch") scaleMismatchCount++;
    else if (worstStatus === "mismatch") mismatchCount++;

    const note =
      worstStatus === "match"
        ? spec.key === "status"
          ? `Status sesuai antar ${present.map((p) => p.label).join(" & ")} (${formatSpecShortVal(spec, present[0].item)})`
          : `Sesuai antar ${present.map((p) => p.label).join(" & ")} (selisih ${(maxPctDiff ?? 0).toFixed(2)}%)`
        : worstStatus === "scale_mismatch"
        ? `Terdeteksi perbedaan faktor skala (${scaleDetected}) — ${pairNotes.join("; ")}`
        : pairNotes.join("; ");

    rows.push({
      key: spec.key,
      label: spec.label,
      group: spec.group,
      unit: spec.unit,
      ewon: ev,
      endpoint: ep,
      panel_lcd: lcd,
      status: worstStatus,
      maxAbsDiff: maxAbsDiff !== null ? Number((maxAbsDiff as number).toFixed(3)) : null,
      maxPctDiff: maxPctDiff !== null ? Number((maxPctDiff as number).toFixed(2)) : null,
      note,
      scaleFactorDetected: scaleDetected
    });
  }

  const finalizePair = (p: CrosscheckPairSummary) => {
    if (p.comparedCount === 0) p.status = "insufficient";
    else if (p.mismatchCount > 0) p.status = "mismatch";
    else if (p.slightDiffCount > 0) p.status = "warning";
    else p.status = "match";
  };
  finalizePair(pairEwonEndpoint);
  finalizePair(pairEwonLcd);
  finalizePair(pairEndpointLcd);

  const comparedParams = matchCount + slightDiffCount + scaleMismatchCount + mismatchCount + missingInEndpointCount;
  const totalBad = mismatchCount + scaleMismatchCount + missingInEndpointCount;
  const expectedTotal = CROSSCHECK_PARAM_SPECS.length;

  let overallStatus: CrosscheckOverallStatus = "incomplete";
  let verdictTitle = "Belum Cukup Data Pembanding";
  let verdictDetail =
    "Unggah gambar minimal dari 2 sumber berbeda (mis. eWON + Endpoint / Panel LCD) lalu klik Analisis & Crosscheck Otomatis.";

  if (comparedParams > 0) {
    const epCompletenessNote =
      endpointCompleteness.detectedTotal > 0
        ? ` Kelengkapan Endpoint Ignition: ${endpointCompleteness.validCount}/${expectedTotal} angka valid` +
          (endpointCompleteness.nullCount > 0 ? `, ${endpointCompleteness.nullCount} null` : "") +
          (endpointCompleteness.missingCount > 0 ? `, ${endpointCompleteness.missingCount} belum ada.` : ".")
        : "";

    if (totalBad > 0) {
      overallStatus = "mismatch";
      const badParts: string[] = [];
      if (missingInEndpointCount > 0) badParts.push(`${missingInEndpointCount} hilang di Ignition`);
      if (scaleMismatchCount > 0) badParts.push(`${scaleMismatchCount} beda skala`);
      if (mismatchCount > 0) badParts.push(`${mismatchCount} nilai berbeda/null`);
      verdictTitle = `Ditemukan ${totalBad} Masalah (${badParts.join(", ")})`;
      verdictDetail = `${badParts.join(", ")} dari ${comparedParams} parameter yang dibandingkan.${epCompletenessNote}`;
    } else if (endpointCompleteness.detectedTotal > 0 && !endpointCompleteness.isComplete) {
      overallStatus = "warning";
      verdictTitle = `Nilai Cocok, tapi Endpoint Belum Lengkap (${endpointCompleteness.validCount}/${expectedTotal})`;
      verdictDetail = `${matchCount} parameter cocok${
        slightDiffCount > 0 ? ` (${slightDiffCount} selisih ringan)` : ""
      }, namun jumlah/validitas parameter di Ignition belum mencapai ${expectedTotal}/${expectedTotal}.${epCompletenessNote}`;
    } else if (slightDiffCount > 0) {
      overallStatus = "warning";
      verdictTitle = `Sesuai dengan ${slightDiffCount} Selisih Ringan`;
      verdictDetail = `${matchCount} parameter cocok ketat dan ${slightDiffCount} parameter memiliki selisih ringan (jeda waktu pengambilan foto).${epCompletenessNote}`;
    } else {
      overallStatus = "all_match";
      verdictTitle =
        endpointCompleteness.isComplete
          ? `Semua ${matchCount} Parameter Sesuai & Lengkap (${expectedTotal}/${expectedTotal})`
          : `Semua ${matchCount} Parameter Sesuai`;
      verdictDetail =
        "Seluruh parameter yang dibandingkan antar sumber berada dalam batas toleransi normal dan lengkap." + epCompletenessNote;
    }
  } else if (endpointCompleteness.detectedTotal > 0 && (endpointCompleteness.nullCount > 0 || (hasLiveEndpoint && endpointCompleteness.missingCount > 0))) {
    overallStatus = endpointCompleteness.nullCount > 0 ? "mismatch" : "warning";
    verdictTitle = `Endpoint Ignition Belum Lengkap (${endpointCompleteness.validCount}/${expectedTotal} Valid)`;
    verdictDetail = `Terdeteksi ${endpointCompleteness.validCount}/${expectedTotal} parameter angka valid di Endpoint` +
      (endpointCompleteness.nullCount > 0 ? `, ${endpointCompleteness.nullCount} bernilai null` : "") +
      (endpointCompleteness.missingCount > 0 ? `, dan ${endpointCompleteness.missingCount} belum tersedia di Ignition.` : ".") +
      " Tambahkan foto eWON / Panel LCD untuk validasi silang nilainya.";
  }

  return {
    pmId: record.pmId,
    toleranceMode,
    overallStatus,
    verdictTitle,
    verdictDetail,
    sourceCoverage: {
      ewonParams: Object.keys(merged.ewon).length,
      endpointParams: Object.keys(merged.endpoint).length,
      panelLcdParams: Object.keys(merged.panel_lcd).length,
      ewonImages,
      endpointImages,
      panelLcdImages,
      autoImages,
      hasLiveEndpoint
    },
    completeness: {
      expectedTotal,
      endpoint: endpointCompleteness,
      ewon: ewonCompleteness,
      panelLcd: {
        detectedTotal: lcdCompletenessFull.detectedTotal,
        validCount: lcdCompletenessFull.validCount,
        nullCount: lcdCompletenessFull.nullCount
      }
    },
    stats: {
      totalDetectedParams: rows.length,
      comparedParams,
      matchCount,
      slightDiffCount,
      scaleMismatchCount,
      mismatchCount,
      missingInEndpointCount,
      nullValueCount,
      singleSourceCount
    },
    pairs: {
      ewonVsEndpoint: pairEwonEndpoint,
      ewonVsLcd: pairEwonLcd,
      endpointVsLcd: pairEndpointLcd
    },
    rows
  };
}

interface GeminiBatchExtractResult {
  images: Array<{
    imageId: string;
    detectedSource: CrosscheckSource;
    aiNotes?: string;
    parameters: Array<{
      key: string;
      value: number | string | boolean | null;
      isNull?: boolean;
      unit?: string;
      rawText?: string;
      confidence?: CrosscheckConfidence;
    }>;
  }>;
  summary?: string;
}

/**
 * Calls Gemini Vision API (auto-discovered active Flash model with resilient multi-model fallback)
 * on a batch of images (up to GEMINI_BATCH_SIZE per call) to extract every visible electrical
 * parameter for the target Power Meter.
 */
async function callGeminiVisionBatch(
  pmId: string,
  pmName: string,
  batch: Array<{ img: CrosscheckImageItem; base64: string }>
): Promise<{ parsed: GeminiBatchExtractResult; usedModel: string }> {
  const { apiKey } = await resolveGeminiApiKey();
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY belum dikonfigurasi di server backend. Klik tombol 'Atur API Key AI' di kanan atas untuk memasukkan Gemini API Key secara langsung (tanpa restart server)."
    );
  }

  const paramKeysDoc = CROSSCHECK_PARAM_SPECS.map((s) => `- "${s.key}" (${s.label}, satuan target: ${s.unit || "tanpa satuan"})`).join("\n");

  const promptText = `
Anda adalah sistem verifikasi & OCR teknis presisi tinggi untuk Power Meter listrik industri (Schneider PM5100, PM5350, PM5500, PM5560, PM8000, eWON Flexy Tag Table, dan JSON/API Endpoint SCADA).
Target Power Meter yang sedang di-crosscheck: ${pmId} (${pmName}).

Tugas Anda untuk SETIAP gambar yang diberikan:
1. Tentukan sumber gambar ("detectedSource"):
   - "panel_lcd": foto layar LCD fisik Power Meter di panel listrik (tampilan 7-segment / dot matrix Schneider / meter digital).
   - "ewon": screenshot tabel Tag Values / eWON Flexy / Modbus gateway / Ignition Tag Browser.
   - "endpoint": screenshot API JSON, Postman, browser endpoint WebDev, atau tampilan tabel/card web SCADA.
   Jika pengguna sudah menetapkan hint sumber (bukan "auto"), utamakan hint tersebut kecuali jelas keliru.
2. Baca SEMUA parameter listrik yang terlihat jelas pada gambar tersebut untuk ${pmId} (jika gambar tabel berisi banyak PM, fokus HANYA pada baris/kolom milik ${pmId}).
3. Petakan setiap parameter ke key kanonik berikut (JANGAN mengarang angka; jika tidak terlihat atau buram total, jangan dimasukkan):
${paramKeysDoc}

Aturan PENTING parsing angka, satuan, status, dan nilai NULL (WAJIB DIPATUHI):
- BACA SEMUA 28 parameter yang tampak pada gambar (termasuk Status, ActiveEnergy/KWH, KVARH, KVAH, semua Tegangan L-L & L-N, semua Arus A/B/C, Daya P/Q/S/PF, Frekuensi, Unbalance, dan THD V/I).
- JIKA sebuah parameter ADA pada gambar namun bernilai NULL / kosong / error (contoh di JSON Endpoint: "Current_B_PM140": null atau "Status_PM206": null, atau di tabel eWON bernilai null/NaN/Bad/---), WAJIB TETAP DIMASUKKAN ke array "parameters" dengan "value": null, "isNull": true, dan "rawText" persis seperti tertulis (mis. "Current_B_PM140: null"). JANGAN pernah melewati key yang tertulis null!
- Untuk angka valid, kembalikan "value" sebagai angka JSON murni (titik sebagai pemisah desimal, TANPA pemisah ribuan) dan "isNull": false.
- Untuk "status": kembalikan 1 jika bernilai 1 / true / Online, 0 jika bernilai 0 / false / Offline, atau null (isNull: true) jika tertulis null.
- Hati-hati format angka Indonesia/Eropa vs Inggris! Contoh: "1.207.775,45 kWh" => value: 1207775.45, unit: "kWh". "1,207,775.45 kWh" => value: 1207775.45, unit: "kWh".
- Perhatikan satuan pada LCD! Contoh: jika LCD menampilkan "1207.8 MWh", set value: 1207.8 dan unit: "MWh".
- Pada tabel eWON Flexy (penting!):
  * Fokus pada tag IO Server = MODBUS (register Modbus langsung), JANGAN mengambil tag MEM/RET buffer harian/bulanan seperti pmXXXKWHM / pmXXXKWHDay / pmXXXKVAHM / pmXXXKVARHM sebagai nilai utama jika tag MODBUS utamanya (pmXXXKWH, pmXXXKVAH, pmXXXKVARH) tersedia!
  * Pemetaan nama tag eWON Flexy & JSON Ignition & layar LCD Schneider:
    - Status_PMxxx / pmXXXStatus / status,XX -> "status"
    - ActiveEnergy_PMxxx / pmXXXKWH / E / Ep / kWh / MWh -> "active_energy"
    - KVARH_PMxxx / pmXXXKVARH / pmXXXKVarH / kVARh / MVARh / Reactive Energy -> "kvarh"
    - KVAH_PMxxx / pmXXXKVAH / pmXXXKVAh / kVAh / MVAh / Apparent Energy -> "kvah"
    - Vab / V12 / L1-L2 / U12 / pmXXXVAB -> "volt_ab"
    - Vbc / V23 / L2-L3 / U23 / pmXXXVBC -> "volt_bc"
    - Vca / V31 / L3-L1 / U31 / pmXXXVCA -> "volt_ca"
    - Vll / V L-L Avg / Volt_LL / pmXXXVLL -> "volt_ll"
    - Van / V1N / L1-N / pmXXXVAN -> "volt_an"
    - Vbn / V2N / L2-N / pmXXXVBN -> "volt_bn"
    - Vcn / V3N / L3-N / pmXXXVCN -> "volt_cn"
    - Vln / V L-N Avg / VoltLN / pmXXXVLN -> "volt_ln"
    - Ia / I1 / R / Current_A / pmXXXAR -> "current_a"; Ib / I2 / S / Current_B / pmXXXAS -> "current_b"; Ic / I3 / T / Current_C / pmXXXAT -> "current_c"
    - P / kW / Active_Power_Total / pmXXXP -> "active_power_total"
    - Q / kVAR / Reactive_Power_Total / pmXXXPR -> "reactive_power_total"
    - S / kVA / Apparent_Power_Total / pmXXXApp -> "apparent_power_total"
    - PF / Power_Factor / Cos Phi / pmXXXC -> "power_factor"
    - F / Freq / Hz / Frequency / pmXXXF -> "frequency"
    - THD V1/Va/Vab / THD_Volt_A / pmXXXTHDVAN -> "thd_volt_a", THD V2/Vb / THD_Volt_B / pmXXXTHDVBN -> "thd_volt_b", THD V3/Vc / THD_Volt_C / pmXXXTHDVCN -> "thd_volt_c"
    - THD I1/Ia / THD_Current_A / pmXXXTHDAR -> "thd_current_a", THD I2/Ib / THD_Current_B / pmXXXTHDAS -> "thd_current_b", THD I3/Ic / THD_Current_C / pmXXXTHDAT -> "thd_current_c"
    - V Unbal / Volatage_Unbalance / Voltage_Unbalance / pmXXXVUnb -> "voltage_unbalance"
    - I Unbal / Current_Umbalance / Current_Unbalance / pmXXXAUnb -> "current_unbalance"
- Sertakan "rawText" (teks persis seperti terlihat di gambar, mis. "Vab = 403.5 V" atau "Current_B_PM140: null") dan "confidence" ("high" | "medium" | "low").
- Berikan "aiNotes" singkat dalam Bahasa Indonesia per gambar.

Kembalikan HANYA objek JSON valid dengan skema berikut:
{
  "images": [
    {
      "imageId": "id gambar persis sesuai label",
      "detectedSource": "ewon" | "endpoint" | "panel_lcd",
      "aiNotes": "catatan singkat hasil pembacaan gambar ini",
      "parameters": [
        {
          "key": "volt_ab",
          "value": 403.5,
          "isNull": false,
          "unit": "V",
          "rawText": "VoltAB_PM140: 403.5",
          "confidence": "high"
        },
        {
          "key": "current_b",
          "value": null,
          "isNull": true,
          "unit": "A",
          "rawText": "Current_B_PM140: null",
          "confidence": "high"
        }
      ]
    }
  ],
  "summary": "ringkasan 1-2 kalimat dalam Bahasa Indonesia mengenai kualitas pembacaan gambar"
}
`;

  const parts: any[] = [{ text: promptText }];
  for (const item of batch) {
    parts.push({
      text: `Image ID: "${item.img.id}" | Nama File: "${item.img.fileName}" | Hint Sumber User: "${item.img.source}" | Catatan User: "${item.img.caption || "-"}"`
    });
    parts.push({
      inlineData: {
        mimeType: item.img.mimeType,
        data: item.base64
      }
    });
  }

  const { text: rawText, model: usedModel } = await callGeminiGenerateContent({
    apiKey,
    contents: [{ parts }],
    generationConfig: {
      temperature: 0.1,
      maxOutputTokens: batch.length > 1 ? 8192 : 3072,
      responseMimeType: "application/json"
    },
    timeoutMs: batch.length > 1 ? 65_000 : 35_000,
    fastOcr: true,
    logPrefix: "[PM-Crosscheck]"
  });

  const parsed = parseGeminiJsonResponse<GeminiBatchExtractResult>(rawText);
  return { parsed, usedModel };
}

class PmCrosscheckLocalStore {
  private records: Map<string, PmCrosscheckRecord> = new Map();
  private loaded = false;
  private mongoHydrated = false;
  private activeJobsByPm: Map<string, CrosscheckAnalyzeJob> = new Map();
  private jobsById: Map<string, CrosscheckAnalyzeJob> = new Map();

  private ensureLoaded() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      if (!fs.existsSync(IMAGES_ROOT_DIR)) fs.mkdirSync(IMAGES_ROOT_DIR, { recursive: true });
      if (fs.existsSync(CROSSCHECK_FILE)) {
        const raw = fs.readFileSync(CROSSCHECK_FILE, "utf-8");
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          for (const [key, val] of Object.entries(parsed as Record<string, any>)) {
            if (!val || typeof val !== "object") continue;
            const normId = sanitizePmId(val.pmId || key);
            if (!normId) continue;
            this.records.set(normId, {
              pmId: normId,
              toleranceMode:
                val.toleranceMode === "normal" || val.toleranceMode === "relaxed" ? val.toleranceMode : "strict",
              images: Array.isArray(val.images) ? val.images : [],
              liveEndpointSnapshot: val.liveEndpointSnapshot || null,
              manualOverrides: val.manualOverrides && typeof val.manualOverrides === "object" ? val.manualOverrides : {},
              lastAnalyzedAt: typeof val.lastAnalyzedAt === "string" ? val.lastAnalyzedAt : null,
              lastAnalyzedBy: typeof val.lastAnalyzedBy === "string" ? val.lastAnalyzedBy : null,
              aiModel: typeof val.aiModel === "string" ? val.aiModel : null,
              aiSummary: typeof val.aiSummary === "string" ? val.aiSummary : null,
              updatedAt: typeof val.updatedAt === "string" ? val.updatedAt : null
            });
          }
        }
      }
    } catch {
      // Ignore corrupt local JSON
    }
  }

  /**
   * Hydrates crosscheck records from SCADA's persistent MongoDB volume (never touching read-only PostgreSQL)
   * so records and uploaded photos survive browser closes, server restarts, and Docker container rebuilds.
   */
  public async ensureHydratedFromMongo(): Promise<void> {
    this.ensureLoaded();
    if (this.mongoHydrated) return;
    const db = getSafeMongoDb();
    if (!db) return;
    try {
      const docs = await db.collection(MONGO_RECORDS_COLLECTION).find({}).toArray();
      let mergedAny = false;
      const mongoIds = new Set<string>();
      for (const doc of docs) {
        const rec = doc?.record as PmCrosscheckRecord | undefined;
        if (!rec || !rec.pmId) continue;
        const normId = sanitizePmId(rec.pmId);
        if (!normId) continue;
        mongoIds.add(normId);
        const local = this.records.get(normId);
        const localUpdated = local?.updatedAt || "";
        const remoteUpdated = rec.updatedAt || "";
        if (!local || remoteUpdated > localUpdated) {
          this.records.set(normId, {
            ...rec,
            pmId: normId,
            toleranceMode:
              rec.toleranceMode === "normal" || rec.toleranceMode === "relaxed" ? rec.toleranceMode : "strict",
            images: Array.isArray(rec.images) ? rec.images : [],
            manualOverrides: rec.manualOverrides && typeof rec.manualOverrides === "object" ? rec.manualOverrides : {}
          });
          mergedAny = true;
        }
      }
      if (mergedAny) {
        this.persistDiskOnly();
      }
      // Also back up any pre-existing local records into MongoDB if absent there
      for (const [pmId, rec] of this.records.entries()) {
        if (!mongoIds.has(pmId)) {
          void this.syncRecordToMongo(rec);
          for (const img of rec.images) {
            const p = path.join(IMAGES_ROOT_DIR, pmId, path.basename(img.storedFileName));
            if (fs.existsSync(p)) {
              try {
                const buf = fs.readFileSync(p);
                void this.syncImageToMongo(pmId, img, buf);
              } catch {
                // ignore
              }
            }
          }
        }
      }
      this.mongoHydrated = true;
    } catch (err: any) {
      logger.warn(`[PM-Crosscheck] Mongo hydration skipped: ${err?.message || err}`);
    }
  }

  private persistDiskOnly() {
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      const obj: Record<string, PmCrosscheckRecord> = {};
      for (const [k, v] of this.records.entries()) {
        obj[k] = v;
      }
      const tmpPath = `${CROSSCHECK_FILE}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(obj, null, 2), "utf-8");
      fs.renameSync(tmpPath, CROSSCHECK_FILE);
    } catch (err: any) {
      logger.warn(`[PM-Crosscheck] Persist failed: ${err?.message || err}`);
    }
  }

  private async syncRecordToMongo(rec: PmCrosscheckRecord): Promise<void> {
    const db = getSafeMongoDb();
    if (!db) return;
    try {
      await db.collection(MONGO_RECORDS_COLLECTION).updateOne(
        { _id: rec.pmId as any },
        { $set: { pmId: rec.pmId, record: rec, updatedAt: rec.updatedAt || new Date().toISOString() } },
        { upsert: true }
      );
    } catch (err: any) {
      logger.warn(`[PM-Crosscheck] Mongo record sync skipped for ${rec.pmId}: ${err?.message || err}`);
    }
  }

  private async syncImageToMongo(pmId: string, img: CrosscheckImageItem, buffer: Buffer): Promise<void> {
    const db = getSafeMongoDb();
    if (!db) return;
    try {
      await db.collection(MONGO_IMAGES_COLLECTION).updateOne(
        { _id: img.id as any },
        {
          $set: {
            pmId,
            imageId: img.id,
            storedFileName: img.storedFileName,
            mimeType: img.mimeType,
            dataBase64: buffer.toString("base64"),
            uploadedAt: img.uploadedAt
          }
        },
        { upsert: true }
      );
    } catch (err: any) {
      logger.warn(`[PM-Crosscheck] Mongo image sync skipped for ${img.id}: ${err?.message || err}`);
    }
  }

  private async deleteImageFromMongo(imageId: string): Promise<void> {
    const db = getSafeMongoDb();
    if (!db) return;
    try {
      await db.collection(MONGO_IMAGES_COLLECTION).deleteOne({ _id: imageId as any });
    } catch {
      // ignore
    }
  }

  private async deletePmFromMongo(pmId: string): Promise<void> {
    const db = getSafeMongoDb();
    if (!db) return;
    try {
      await Promise.all([
        db.collection(MONGO_RECORDS_COLLECTION).deleteOne({ _id: pmId as any }),
        db.collection(MONGO_IMAGES_COLLECTION).deleteMany({ pmId })
      ]);
    } catch {
      // ignore
    }
  }

  private persist(changedPmId?: string) {
    this.persistDiskOnly();
    if (changedPmId) {
      const rec = this.records.get(changedPmId);
      if (rec) {
        void this.syncRecordToMongo(rec);
      }
    }
  }

  public getRecord(pmId: string): PmCrosscheckRecord {
    this.ensureLoaded();
    const key = sanitizePmId(pmId);
    const existing = this.records.get(key);
    return existing ? JSON.parse(JSON.stringify(existing)) : createEmptyRecord(key);
  }

  public listSummaries(): Record<string, PmCrosscheckSummaryItem> {
    this.ensureLoaded();
    const out: Record<string, PmCrosscheckSummaryItem> = {};
    for (const [key, rec] of this.records.entries()) {
      const report = computeCrosscheckReport(rec);
      out[key] = {
        pmId: key,
        imageCount: rec.images.length,
        ewonImages: report.sourceCoverage.ewonImages,
        endpointImages: report.sourceCoverage.endpointImages,
        panelLcdImages: report.sourceCoverage.panelLcdImages,
        hasLiveEndpoint: report.sourceCoverage.hasLiveEndpoint,
        comparedParams: report.stats.comparedParams,
        matchCount: report.stats.matchCount,
        slightDiffCount: report.stats.slightDiffCount,
        mismatchCount:
          report.stats.mismatchCount +
          report.stats.scaleMismatchCount +
          report.stats.missingInEndpointCount,
        overallStatus: report.overallStatus,
        lastAnalyzedAt: rec.lastAnalyzedAt
      };
    }
    return out;
  }

  public addImage(
    pmId: string,
    input: {
      dataUrl: string;
      fileName: string;
      source: CrosscheckSourceTag;
      caption?: string;
    },
    actor: string,
    nowWib: string
  ): { record: PmCrosscheckRecord; added: CrosscheckImageItem } {
    this.ensureLoaded();
    const key = sanitizePmId(pmId);
    if (!key) throw new Error("pmId tidak valid.");

    const { mimeType, buffer, ext } = parseDataUrl(input.dataUrl);
    const imageId = `img_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    const storedFileName = `${imageId}.${ext}`;
    const pmDir = path.join(IMAGES_ROOT_DIR, key);
    if (!fs.existsSync(pmDir)) fs.mkdirSync(pmDir, { recursive: true });
    fs.writeFileSync(path.join(pmDir, storedFileName), buffer);

    const rec = this.records.get(key) ?? createEmptyRecord(key);
    const validSource: CrosscheckSourceTag =
      input.source === "ewon" || input.source === "endpoint" || input.source === "panel_lcd" || input.source === "auto"
        ? input.source
        : "auto";

    const item: CrosscheckImageItem = {
      id: imageId,
      pmId: key,
      source: validSource,
      detectedSource: validSource === "auto" ? null : validSource,
      fileName: String(input.fileName || `image.${ext}`).slice(0, 140),
      storedFileName,
      mimeType,
      sizeBytes: buffer.length,
      caption: String(input.caption || "").trim().slice(0, 180),
      uploadedAt: nowWib,
      uploadedBy: actor || "Admin",
      extractedCount: 0,
      extractedParams: {},
      aiNotes: null,
      analyzedAt: null
    };

    rec.images.push(item);
    rec.updatedAt = nowWib;
    this.records.set(key, rec);
    this.persist(key);
    void this.syncImageToMongo(key, item, buffer);

    return { record: JSON.parse(JSON.stringify(rec)), added: item };
  }

  public updateImageMeta(
    pmId: string,
    imageId: string,
    patch: { source?: CrosscheckSourceTag; caption?: string },
    nowWib: string
  ): PmCrosscheckRecord | null {
    this.ensureLoaded();
    const key = sanitizePmId(pmId);
    const rec = this.records.get(key);
    if (!rec) return null;
    const img = rec.images.find((i) => i.id === imageId);
    if (!img) return null;

    if (
      patch.source === "ewon" ||
      patch.source === "endpoint" ||
      patch.source === "panel_lcd" ||
      patch.source === "auto"
    ) {
      img.source = patch.source;
      if (patch.source !== "auto") {
        img.detectedSource = patch.source;
      }
    }
    if (typeof patch.caption === "string") {
      img.caption = patch.caption.trim().slice(0, 180);
    }
    rec.updatedAt = nowWib;
    this.persist(key);
    return JSON.parse(JSON.stringify(rec));
  }

  public deleteImage(pmId: string, imageId: string, nowWib: string): PmCrosscheckRecord | null {
    this.ensureLoaded();
    const key = sanitizePmId(pmId);
    const rec = this.records.get(key);
    if (!rec) return null;
    const idx = rec.images.findIndex((i) => i.id === imageId);
    if (idx < 0) return null;

    const [removed] = rec.images.splice(idx, 1);
    const filePath = path.join(IMAGES_ROOT_DIR, key, removed.storedFileName);
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // ignore disk cleanup warning
    }

    rec.updatedAt = nowWib;
    this.persist(key);
    void this.deleteImageFromMongo(removed.id);
    return JSON.parse(JSON.stringify(rec));
  }

  public getImageFile(pmId: string, imageId: string): { filePath: string; mimeType: string } | null {
    this.ensureLoaded();
    const key = sanitizePmId(pmId);
    const rec = this.records.get(key);
    if (!rec) return null;
    const img = rec.images.find((i) => i.id === imageId);
    if (!img) return null;
    const filePath = path.join(IMAGES_ROOT_DIR, key, path.basename(img.storedFileName));
    if (!fs.existsSync(filePath)) return null;
    return { filePath, mimeType: img.mimeType };
  }

  public async getImageFileAsync(pmId: string, imageId: string): Promise<{ filePath: string; mimeType: string } | null> {
    await this.ensureHydratedFromMongo();
    const local = this.getImageFile(pmId, imageId);
    if (local) return local;

    const key = sanitizePmId(pmId);
    const rec = this.records.get(key);
    const img = rec?.images.find((i) => i.id === imageId);
    if (!img) return null;

    const db = getSafeMongoDb();
    if (!db) return null;
    try {
      const doc = await db.collection(MONGO_IMAGES_COLLECTION).findOne({ _id: imageId as any });
      if (doc && typeof doc.dataBase64 === "string" && doc.dataBase64.length > 0) {
        const pmDir = path.join(IMAGES_ROOT_DIR, key);
        if (!fs.existsSync(pmDir)) fs.mkdirSync(pmDir, { recursive: true });
        const filePath = path.join(pmDir, path.basename(img.storedFileName));
        fs.writeFileSync(filePath, Buffer.from(doc.dataBase64, "base64"));
        return { filePath, mimeType: String(doc.mimeType || img.mimeType || "image/jpeg") };
      }
    } catch {
      // ignore
    }
    return null;
  }

  public setLiveEndpointSnapshot(
    pmId: string,
    tStamp: string | null,
    rawValues: Record<string, number | null>,
    nowWib: string,
    meta?: {
      sourceOrigin?: CrosscheckLiveEndpointOrigin;
      sourceLabel?: string;
      rawTexts?: Record<string, string>;
      rawTotalKeyCount?: number | null;
    }
  ): PmCrosscheckRecord {
    this.ensureLoaded();
    const key = sanitizePmId(pmId);
    const rec = this.records.get(key) ?? createEmptyRecord(key);
    const label = meta?.sourceLabel || "Endpoint Live";

    const mapped: Record<string, CrosscheckExtractedValue> = {};
    for (const [k, rawNum] of Object.entries(rawValues)) {
      if (!VALID_PARAM_KEYS.has(k)) continue;
      const spec = SPEC_BY_KEY.get(k as CrosscheckParamKey)!;
      const customRawText = meta?.rawTexts?.[k];
      if (rawNum === null || !Number.isFinite(rawNum)) {
        mapped[spec.key] = {
          key: spec.key,
          value: null,
          isNull: true,
          unit: spec.unit,
          rawText: customRawText || "null (Endpoint Live)",
          confidence: "high",
          imageId: "__live_endpoint__",
          imageName: `${label} (${tStamp || nowWib})`,
          isLiveEndpoint: true
        };
        continue;
      }
      const normalized = normalizeParamValue(spec.key, rawNum, spec.unit);
      if (!Number.isFinite(normalized)) {
        mapped[spec.key] = {
          key: spec.key,
          value: null,
          isNull: true,
          unit: spec.unit,
          rawText: customRawText || `${rawNum} (No-Load / Sentinel)`,
          confidence: "high",
          imageId: "__live_endpoint__",
          imageName: `${label} (${tStamp || nowWib})`,
          isLiveEndpoint: true
        };
        continue;
      }
      mapped[spec.key] = {
        key: spec.key,
        value: normalized,
        isNull: false,
        unit: spec.unit,
        rawText: customRawText || `${rawNum}${spec.unit ? ` ${spec.unit}` : ""}`,
        confidence: "high",
        imageId: "__live_endpoint__",
        imageName: `${label} (${tStamp || nowWib})`,
        isLiveEndpoint: true
      };
    }

    rec.liveEndpointSnapshot = {
      capturedAt: nowWib,
      tStamp,
      sourceOrigin: meta?.sourceOrigin,
      sourceLabel: label,
      rawTotalKeyCount: meta?.rawTotalKeyCount ?? null,
      values: mapped
    };
    rec.updatedAt = nowWib;
    this.records.set(key, rec);
    this.persist(key);
    return JSON.parse(JSON.stringify(rec));
  }

  public setToleranceMode(
    pmId: string,
    mode: CrosscheckToleranceMode,
    nowWib: string
  ): PmCrosscheckRecord {
    this.ensureLoaded();
    const key = sanitizePmId(pmId);
    const rec = this.records.get(key) ?? createEmptyRecord(key);
    rec.toleranceMode = mode === "normal" || mode === "relaxed" ? mode : "strict";
    rec.updatedAt = nowWib;
    this.records.set(key, rec);
    this.persist(key);
    return JSON.parse(JSON.stringify(rec));
  }

  public clearLiveEndpointSnapshot(pmId: string, nowWib: string): PmCrosscheckRecord {
    this.ensureLoaded();
    const key = sanitizePmId(pmId);
    const rec = this.records.get(key) ?? createEmptyRecord(key);
    rec.liveEndpointSnapshot = null;
    rec.updatedAt = nowWib;
    this.records.set(key, rec);
    this.persist(key);
    return JSON.parse(JSON.stringify(rec));
  }

  public setManualOverride(
    pmId: string,
    source: CrosscheckSource,
    paramKey: CrosscheckParamKey,
    value: number | null,
    nowWib: string
  ): PmCrosscheckRecord {
    this.ensureLoaded();
    const key = sanitizePmId(pmId);
    if (!VALID_PARAM_KEYS.has(paramKey)) {
      throw new Error(`Parameter tidak dikenal: ${paramKey}`);
    }
    const spec = SPEC_BY_KEY.get(paramKey)!;
    const rec = this.records.get(key) ?? createEmptyRecord(key);
    if (!rec.manualOverrides) rec.manualOverrides = {};
    if (!rec.manualOverrides[source]) rec.manualOverrides[source] = {};

    if (value === null || !Number.isFinite(value)) {
      delete rec.manualOverrides[source]![paramKey];
    } else {
      const normalized = normalizeParamValue(paramKey, value, spec.unit);
      if (!Number.isFinite(normalized)) {
        delete rec.manualOverrides[source]![paramKey];
      } else {
        rec.manualOverrides[source]![paramKey] = {
          key: paramKey,
          value: normalized,
          unit: spec.unit,
          rawText: `${normalized}${spec.unit ? ` ${spec.unit}` : ""} (Edit Manual)`,
          confidence: "high",
          imageId: "__manual__",
          imageName: "Input / Koreksi Manual",
          manualOverride: true
        };
      }
    }

    rec.updatedAt = nowWib;
    this.records.set(key, rec);
    this.persist(key);
    return JSON.parse(JSON.stringify(rec));
  }

  public clearPm(pmId: string): void {
    this.ensureLoaded();
    const key = sanitizePmId(pmId);
    const rec = this.records.get(key);
    if (rec) {
      const pmDir = path.join(IMAGES_ROOT_DIR, key);
      try {
        if (fs.existsSync(pmDir)) {
          fs.rmSync(pmDir, { recursive: true, force: true });
        }
      } catch {
        // ignore
      }
      this.records.delete(key);
      this.persist();
    }
    void this.deletePmFromMongo(key);
  }

  /**
   * Analyzes uploaded images (all, only unanalyzed, or a targeted subset via `imageIds` for fast
   * per-image progress without hitting Nginx proxy timeouts), merges multi-image results, persists
   * incrementally after every chunk, and returns the updated record + full 3-way comparison report.
   */
  public async analyzePmImages(
    pmId: string,
    options: { forceReanalyze?: boolean; imageIds?: string[]; actor: string; nowWib: string }
  ): Promise<{ record: PmCrosscheckRecord; report: PmCrosscheckReport; analyzedImageCount: number }> {
    await this.ensureHydratedFromMongo();
    const key = sanitizePmId(pmId);
    const rec = this.records.get(key) ?? createEmptyRecord(key);

    const requestedIdSet =
      Array.isArray(options.imageIds) && options.imageIds.length > 0
        ? new Set(options.imageIds.map((id) => String(id || "").trim()).filter(Boolean))
        : null;

    const targets = requestedIdSet
      ? rec.images.filter((img) => requestedIdSet.has(img.id) && (options.forceReanalyze || !img.analyzedAt))
      : options.forceReanalyze
      ? rec.images
      : rec.images.filter((img) => !img.analyzedAt);

    if (targets.length === 0) {
      const report = computeCrosscheckReport(rec);
      return { record: JSON.parse(JSON.stringify(rec)), report, analyzedImageCount: 0 };
    }

    const meta = resolvePmMeta(key);
    const prepared: Array<{ img: CrosscheckImageItem; base64: string }> = [];
    for (const img of targets) {
      const resolvedFile = await this.getImageFileAsync(key, img.id);
      if (!resolvedFile || !fs.existsSync(resolvedFile.filePath)) continue;
      const buf = fs.readFileSync(resolvedFile.filePath);
      prepared.push({ img, base64: buf.toString("base64") });
    }

    const summaries: string[] = [];
    let activeModelUsed: string | null = null;
    for (let i = 0; i < prepared.length; i += GEMINI_BATCH_SIZE) {
      const chunk = prepared.slice(i, i + GEMINI_BATCH_SIZE);
      const { parsed: batchRes, usedModel } = await callGeminiVisionBatch(key, meta.name, chunk);
      activeModelUsed = usedModel;
      if (batchRes.summary) summaries.push(batchRes.summary);

      const byImgId = new Map((batchRes.images || []).map((x) => [x.imageId, x]));
      for (const { img } of chunk) {
        const resItem = byImgId.get(img.id);
        const extracted: Record<string, CrosscheckExtractedValue> = {};

        if (resItem) {
          if (img.source === "auto") {
            const det = resItem.detectedSource;
            if (det === "ewon" || det === "endpoint" || det === "panel_lcd") {
              img.detectedSource = det;
            }
          } else {
            img.detectedSource = img.source;
          }
          img.aiNotes = typeof resItem.aiNotes === "string" ? resItem.aiNotes.slice(0, 300) : null;

          for (const p of resItem.parameters || []) {
            if (!p || !VALID_PARAM_KEYS.has(p.key)) continue;
            const spec = SPEC_BY_KEY.get(p.key as CrosscheckParamKey)!;
            const conf: CrosscheckConfidence =
              p.confidence === "high" || p.confidence === "medium" || p.confidence === "low"
                ? p.confidence
                : "medium";
            const imgLabel = img.caption ? `${img.caption} (${img.fileName})` : img.fileName;

            const isExplicitNull =
              p.isNull === true ||
              p.value === null ||
              p.value === undefined ||
              (typeof p.value === "string" && /^(null|nan|none|n\/a|bad|---|-)$/i.test(p.value.trim()));

            if (isExplicitNull) {
              extracted[spec.key] = {
                key: spec.key,
                value: null,
                isNull: true,
                unit: spec.unit,
                rawText: String(p.rawText || `${spec.key}: null`).slice(0, 120),
                confidence: conf,
                imageId: img.id,
                imageName: imgLabel
              };
              continue;
            }

            let num: number;
            if (spec.key === "status" && typeof p.value === "boolean") {
              num = p.value ? 1 : 0;
            } else if (spec.key === "status" && typeof p.value === "string") {
              const s = p.value.trim().toLowerCase();
              if (s === "true" || s === "online" || s === "on" || s === "1") num = 1;
              else if (s === "false" || s === "offline" || s === "off" || s === "0") num = 0;
              else num = Number(p.value);
            } else {
              num = Number(p.value);
            }
            if (!Number.isFinite(num)) continue;

            const normalized = normalizeParamValue(spec.key, num, p.unit);
            if (!Number.isFinite(normalized)) continue;
            extracted[spec.key] = {
              key: spec.key,
              value: normalized,
              isNull: false,
              unit: spec.unit,
              rawText: String(p.rawText || `${num}${p.unit ? ` ${p.unit}` : ""}`).slice(0, 120),
              confidence: conf,
              imageId: img.id,
              imageName: imgLabel
            };
          }
        }

        img.extractedParams = extracted;
        img.extractedCount = Object.keys(extracted).length;
        img.analyzedAt = options.nowWib;
      }

      // Persist incrementally after each chunk so completed images are never lost on partial failures
      rec.lastAnalyzedAt = options.nowWib;
      rec.lastAnalyzedBy = options.actor || "Admin";
      rec.aiModel = activeModelUsed || rec.aiModel || "gemini-flash-latest";
      if (summaries.length > 0) {
        rec.aiSummary = summaries[summaries.length - 1];
      }
      rec.updatedAt = options.nowWib;
      this.records.set(key, rec);
      this.persist(key);
    }

    const report = computeCrosscheckReport(rec);
    return {
      record: JSON.parse(JSON.stringify(rec)),
      report,
      analyzedImageCount: prepared.length
    };
  }

  /**
   * Starts a non-blocking background AI analysis job (1 photo per Gemini call, persisted after each photo)
   * and returns immediately (<20ms) so reverse proxies / Nginx NEVER hit 504 Gateway Timeout.
   */
  public async startAnalyzeJob(
    pmId: string,
    options: {
      forceReanalyze?: boolean;
      imageIds?: string[];
      actor: string;
      nowWib: string;
      nowWibProvider?: () => string;
      onUpdate?: (record: PmCrosscheckRecord, report: PmCrosscheckReport) => void;
    }
  ): Promise<{ job: CrosscheckAnalyzeJob; record: PmCrosscheckRecord; report: PmCrosscheckReport }> {
    await this.ensureHydratedFromMongo();
    const key = sanitizePmId(pmId);
    const rec = this.records.get(key) ?? createEmptyRecord(key);

    // Reuse already-running job for the same PM to prevent duplicate Gemini calls
    const existing = this.activeJobsByPm.get(key);
    if (existing && existing.status === "running") {
      const report = computeCrosscheckReport(rec);
      return {
        job: { ...existing, failedDetails: [...existing.failedDetails] },
        record: JSON.parse(JSON.stringify(rec)),
        report
      };
    }

    const requestedIdSet =
      Array.isArray(options.imageIds) && options.imageIds.length > 0
        ? new Set(options.imageIds.map((id) => String(id || "").trim()).filter(Boolean))
        : null;

    const targets = requestedIdSet
      ? rec.images.filter((img) => requestedIdSet.has(img.id) && (options.forceReanalyze || !img.analyzedAt))
      : options.forceReanalyze
      ? [...rec.images]
      : rec.images.filter((img) => !img.analyzedAt);

    const jobId = `job_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;

    if (targets.length === 0) {
      const doneJob: CrosscheckAnalyzeJob = {
        jobId,
        pmId: key,
        status: "done",
        totalImages: 0,
        completedImages: 0,
        failedImages: 0,
        currentImageName: null,
        activeModel: rec.aiModel || null,
        error: null,
        failedDetails: [],
        startedAt: options.nowWib,
        finishedAt: options.nowWib
      };
      this.activeJobsByPm.set(key, doneJob);
      this.jobsById.set(jobId, doneJob);
      const report = computeCrosscheckReport(rec);
      return {
        job: { ...doneJob },
        record: JSON.parse(JSON.stringify(rec)),
        report
      };
    }

    const job: CrosscheckAnalyzeJob = {
      jobId,
      pmId: key,
      status: "running",
      totalImages: targets.length,
      completedImages: 0,
      failedImages: 0,
      currentImageName: targets[0].caption || targets[0].fileName,
      activeModel: rec.aiModel || null,
      error: null,
      failedDetails: [],
      startedAt: options.nowWib,
      finishedAt: null
    };
    this.activeJobsByPm.set(key, job);
    this.jobsById.set(jobId, job);

    // Prune old jobs map to keep memory bounded
    if (this.jobsById.size > 100) {
      const oldest = Array.from(this.jobsById.keys()).slice(0, this.jobsById.size - 100);
      for (const oldKey of oldest) this.jobsById.delete(oldKey);
    }

    const targetIds = targets.map((t) => t.id);
    const getNow = options.nowWibProvider || (() => options.nowWib);

    // Fire-and-forget background worker:
    // Batches up to GEMINI_BATCH_SIZE (4) images in ONE Gemini API call to save 4x daily Free Tier quota
    // (safe from Nginx 504 because the HTTP request already returned 202 Accepted!).
    // If a multi-image batch fails with a non-quota error, falls back cleanly to 1-by-1 so partial progress is saved.
    void (async () => {
      try {
        let abortAll = false;
        for (let i = 0; i < targetIds.length && !abortAll; i += GEMINI_BATCH_SIZE) {
          const batchIds = targetIds.slice(i, i + GEMINI_BATCH_SIZE);
          const liveRec = this.records.get(key);
          const batchObjs = batchIds
            .map((id) => liveRec?.images.find((x) => x.id === id))
            .filter((x): x is CrosscheckImageItem => Boolean(x));
          if (batchObjs.length === 0) continue;

          job.currentImageName =
            batchObjs.length === 1
              ? batchObjs[0].caption || batchObjs[0].fileName
              : `${batchObjs.length} foto (${batchObjs[0].caption || batchObjs[0].fileName}, ...)`;

          try {
            const res = await this.analyzePmImages(key, {
              forceReanalyze: true,
              imageIds: batchObjs.map((b) => b.id),
              actor: options.actor,
              nowWib: getNow()
            });
            job.completedImages += res.analyzedImageCount || batchObjs.length;
            if (res.record.aiModel) job.activeModel = res.record.aiModel;
            options.onUpdate?.(res.record, res.report);
          } catch (batchErr: any) {
            const batchMsg = String(batchErr?.message || batchErr || "Gagal menganalisis batch foto.");
            const isFatalQuotaOrAuth =
              batchErr instanceof GeminiAuthError ||
              /API Key tidak valid|GEMINI_API_KEY|kuota|429/i.test(batchMsg);

            if (isFatalQuotaOrAuth || batchObjs.length === 1) {
              job.failedImages += batchObjs.length;
              job.failedDetails.push(
                batchObjs.length === 1
                  ? `Foto ${i + 1} (${batchObjs[0].caption || batchObjs[0].fileName}): ${batchMsg}`
                  : `Batch ${batchObjs.length} foto: ${batchMsg}`
              );
              logger.warn(`[PM-Crosscheck] Background job ${jobId} failed: ${batchMsg}`);
              if (isFatalQuotaOrAuth) {
                job.error = batchMsg;
                abortAll = true;
              }
              continue;
            }

            // Non-quota batch error (e.g. JSON truncation / transient timeout): retry each image 1-by-1
            logger.warn(
              `[PM-Crosscheck] Batch of ${batchObjs.length} failed (${batchMsg}), retrying 1-by-1...`
            );
            for (let j = 0; j < batchObjs.length; j++) {
              const imgObj = batchObjs[j];
              job.currentImageName = imgObj.caption || imgObj.fileName;
              try {
                const res = await this.analyzePmImages(key, {
                  forceReanalyze: true,
                  imageIds: [imgObj.id],
                  actor: options.actor,
                  nowWib: getNow()
                });
                job.completedImages++;
                if (res.record.aiModel) job.activeModel = res.record.aiModel;
                options.onUpdate?.(res.record, res.report);
              } catch (imgErr: any) {
                const msg = String(imgErr?.message || imgErr || "Gagal menganalisis foto.");
                job.failedImages++;
                job.failedDetails.push(`Foto ${i + j + 1} (${imgObj.caption || imgObj.fileName}): ${msg}`);
                if (
                  imgErr instanceof GeminiAuthError ||
                  /API Key tidak valid|GEMINI_API_KEY|kuota|429/i.test(msg)
                ) {
                  job.error = msg;
                  abortAll = true;
                  break;
                }
              }
            }
          }
        }

        job.currentImageName = null;
        job.finishedAt = getNow();
        if (job.failedDetails.length > 0 && !job.error) {
          job.error = job.failedDetails.join(" | ");
        }
        job.status = job.completedImages > 0 || job.failedImages === 0 ? "done" : "error";
      } catch (fatalErr: any) {
        job.currentImageName = null;
        job.finishedAt = getNow();
        job.error = String(fatalErr?.message || fatalErr || "Gagal menjalankan analisis AI.");
        job.status = "error";
      }
    })();

    const report = computeCrosscheckReport(rec);
    return {
      job: { ...job, failedDetails: [...job.failedDetails] },
      record: JSON.parse(JSON.stringify(rec)),
      report
    };
  }

  public async getAnalyzeJobStatus(
    pmId: string,
    jobId?: string | null
  ): Promise<{ job: CrosscheckAnalyzeJob | null; record: PmCrosscheckRecord; report: PmCrosscheckReport }> {
    await this.ensureHydratedFromMongo();
    const key = sanitizePmId(pmId);
    const rec = this.getRecord(key);
    const report = computeCrosscheckReport(rec);
    const job =
      (jobId && this.jobsById.get(String(jobId).trim())) ||
      this.activeJobsByPm.get(key) ||
      null;
    return {
      job: job ? { ...job, failedDetails: [...job.failedDetails] } : null,
      record: rec,
      report
    };
  }
}

export const pmCrosscheckStore = new PmCrosscheckLocalStore();
