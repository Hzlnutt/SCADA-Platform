import { getPostgresPool } from "../database/postgres";
import { logger } from "../config/logger.config";
import { getSocketServer } from "./socket.manager";
import { ingestAlarmEvents } from "../modules/alarms/alarms.service";
import { publishAlarmEvents } from "./alarms.publisher";
import { getSyncedNow, getWibDateTime } from "../core/scheduler";
import {
  decryptConfigSecret,
  encryptConfigSecret,
  hashSecretFingerprint
} from "../utils/secret-crypto";

export const WAREHOUSE7_UNIT_ID = "hvac-wh-7";
const CONFIG_KEY = "warehouse_wh7_config";

export const WH7_ALLOWED_EDIT_ROLES = [
  "admin",
  "superadmin",
  "developer",
  "dev",
  "senior_unit_head",
  "unit_head_utility",
  "unit_head_hvac"
];

export interface Warehouse7Config {
  baseUrl: string;
  authMode: "api_key";
  apiKey: string;
  username: string;
  password: string;
  idWh: number | null;
  nmGudang: string;
  minTemp: number;
  maxTemp: number;
  pollIntervalMs: number;
}

export interface Warehouse7DeviceSnapshot {
  deviceId: string;
  idWh: number | null;
  nmGudang: string;
  nmBaris: string;
  noRaking: number | null;
  noComp: number | null;
  shortLocation: string;
  fullLocation: string;
  sensorTag: string;
  suhu: number | null;
  humi: number | null;
  baterai: number | null;
  lastSeen: string | null;
  isOnline: boolean;
  status: "normal" | "warning" | "critical" | "offline";
  breachType: "high" | "low" | null;
}

export interface Warehouse7ActiveAlarm {
  alarmKey: string;
  deviceId: string;
  location: string;
  sensorTag: string;
  suhu: number;
  threshold: number;
  direction: "high" | "low";
  severity: "high" | "critical";
  message: string;
  ts: string;
}

export interface Warehouse7OverviewState {
  unitId: string;
  configured: boolean;
  connected: boolean;
  connectionError: string | null;
  lastPollAt: string | null;
  avgTemp: number | null;
  avgHumi: number | null;
  deltaFromPrevious: number | null;
  onlineCount: number;
  totalDevices: number;
  limits: {
    minTemp: number;
    maxTemp: number;
  };
  devices: Warehouse7DeviceSnapshot[];
  activeAlarms: Warehouse7ActiveAlarm[];
}

const MIN_POLL_INTERVAL_MS = 10_000;
const DEFAULT_POLL_INTERVAL_MS = 15_000;
const STATUS_META_REFRESH_MS = 180_000; // 3 minutes for /devices/status, /telemetry metadata & /summary

const DEFAULT_CONFIG: Warehouse7Config = {
  baseUrl: process.env.WAREHOUSE_API_URL || "http://172.16.4.122:8002",
  authMode: "api_key",
  // Strictly sourced from PostgreSQL `global_configs` row `warehouse_wh7_config` (AES-256-GCM encrypted at rest)
  apiKey: "",
  username: "",
  password: "",
  idWh: process.env.WAREHOUSE_WH7_ID ? Number(process.env.WAREHOUSE_WH7_ID) : 2689,
  nmGudang: process.env.WAREHOUSE_WH7_NAME || "Gudang 7",
  minTemp: 24,
  maxTemp: 30,
  pollIntervalMs: DEFAULT_POLL_INTERVAL_MS
};

interface CachedDeviceEnrichment {
  idWh: number | null;
  baterai: number | null;
  sensorTag: string;
}

interface CachedSummaryState {
  avgTempToday: number | null;
  avgHumiToday: number | null;
  deltaFromPrevious: number | null;
  fetchedAt: number;
}

let cachedConfig: { cfg: Warehouse7Config; fetchedAt: number } | null = null;
let pollingTimer: NodeJS.Timeout | null = null;
let pollingStarted = false;
let isPollInFlight = false;
let lastDbHourlyKeyByDevice = new Map<string, string>();
let lastBackoffErrorAt = 0;
let rateLimitUntilMs = 0;
let consecutiveRateLimits = 0;
let autoEncryptInFlight = false;
let lastDecryptWarnAt = 0;

// Lightweight in-memory caches for External API v1 enrichment & rate-limit-friendly throttling
const deviceMetaCache = new Map<string, CachedDeviceEnrichment>();
let cachedStatusList: any[] = [];
let lastStatusRefreshAt = 0;
let dbDeviceMetaSeeded = false;
let lastMetaRefreshAt = 0;
let summaryCache: CachedSummaryState = {
  avgTempToday: null,
  avgHumiToday: null,
  deltaFromPrevious: null,
  fetchedAt: 0
};
const lastExtSyncAtByRange = new Map<string, number>();
const inFlightExtSyncByRange = new Map<string, Promise<number>>();

let liveState: Warehouse7OverviewState = {
  unitId: WAREHOUSE7_UNIT_ID,
  configured: Boolean(DEFAULT_CONFIG.apiKey),
  connected: false,
  connectionError: null,
  lastPollAt: null,
  avgTemp: null,
  avgHumi: null,
  deltaFromPrevious: null,
  onlineCount: 0,
  totalDevices: 0,
  limits: {
    minTemp: DEFAULT_CONFIG.minTemp,
    maxTemp: DEFAULT_CONFIG.maxTemp
  },
  devices: [],
  activeAlarms: []
};

export function invalidateWarehouse7ConfigCache() {
  cachedConfig = null;
  lastMetaRefreshAt = 0;
  lastStatusRefreshAt = 0;
  summaryCache.fetchedAt = 0;
  lastExtSyncAtByRange.clear();
  rateLimitUntilMs = 0;
  consecutiveRateLimits = 0;
}

function normalizeSafePollInterval(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < MIN_POLL_INTERVAL_MS) {
    return DEFAULT_POLL_INTERVAL_MS;
  }
  return Math.min(300_000, Math.round(n));
}

export async function getWarehouse7Config(): Promise<Warehouse7Config> {
  const now = Date.now();
  if (cachedConfig && now - cachedConfig.fetchedAt < 10000) {
    return cachedConfig.cfg;
  }
  const pool = getPostgresPool();
  try {
    const res = await pool.query(`SELECT value FROM global_configs WHERE key = $1 LIMIT 1`, [CONFIG_KEY]);
    const dbVal = res.rows[0]?.value && typeof res.rows[0].value === "object" ? res.rows[0].value : {};
    const dec = decryptConfigSecret(dbVal.apiKey);

    if (dec.decryptFailed && now - lastDecryptWarnAt > 60_000) {
      lastDecryptWarnAt = now;
      logger.warn(
        "Warehouse 7 apiKey in global_configs could not be decrypted with current server secret — re-save via WH-7 Configuration."
      );
    }

    const safePollMs = normalizeSafePollInterval(dbVal.pollIntervalMs);
    const merged: Warehouse7Config = {
      baseUrl: String(dbVal.baseUrl || DEFAULT_CONFIG.baseUrl).replace(/\/+$/, ""),
      // Strictly enforce External API Key mode sourced from PostgreSQL global_configs.warehouse_wh7_config
      authMode: "api_key",
      apiKey: dec.plaintext,
      username: "",
      password: "",
      idWh: dbVal.idWh !== undefined && dbVal.idWh !== null && dbVal.idWh !== "" ? Number(dbVal.idWh) : DEFAULT_CONFIG.idWh,
      nmGudang: String(dbVal.nmGudang || DEFAULT_CONFIG.nmGudang),
      minTemp: dbVal.minTemp !== undefined && !isNaN(Number(dbVal.minTemp)) ? Number(dbVal.minTemp) : DEFAULT_CONFIG.minTemp,
      maxTemp: dbVal.maxTemp !== undefined && !isNaN(Number(dbVal.maxTemp)) ? Number(dbVal.maxTemp) : DEFAULT_CONFIG.maxTemp,
      pollIntervalMs: safePollMs
    };

    // Auto-migrate plaintext DB apiKey (or legacy unsafe pollIntervalMs < 10s) into AES-256-GCM encrypted form at rest
    const needsEncrypt = Boolean(dec.plaintext && !dec.wasEncrypted);
    const needsPollFix = res.rows.length > 0 && Number(dbVal.pollIntervalMs) > 0 && Number(dbVal.pollIntervalMs) < MIN_POLL_INTERVAL_MS;
    if ((needsEncrypt || needsPollFix) && !autoEncryptInFlight) {
      autoEncryptInFlight = true;
      const encryptedForDb = {
        ...dbVal,
        baseUrl: merged.baseUrl,
        authMode: "api_key",
        apiKey: merged.apiKey ? encryptConfigSecret(merged.apiKey) : "",
        apiKeyFingerprint: merged.apiKey ? hashSecretFingerprint(merged.apiKey) : "",
        username: "",
        password: "",
        idWh: merged.idWh,
        nmGudang: merged.nmGudang,
        minTemp: merged.minTemp,
        maxTemp: merged.maxTemp,
        pollIntervalMs: safePollMs
      };
      pool
        .query(
          `INSERT INTO global_configs (key, value, updated_at)
           VALUES ($1, $2::jsonb, CURRENT_TIMESTAMP)
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = CURRENT_TIMESTAMP`,
          [CONFIG_KEY, JSON.stringify(encryptedForDb)]
        )
        .then(() => {
          logger.info(
            { encrypted: needsEncrypt, pollIntervalMs: safePollMs },
            "Warehouse 7 global_configs.warehouse_wh7_config auto-secured (AES-256-GCM + safe poll interval)"
          );
        })
        .catch((err: any) => {
          logger.warn({ err: err?.message }, "Warehouse 7 config auto-encryption note");
        })
        .finally(() => {
          autoEncryptInFlight = false;
        });
    }

    cachedConfig = { cfg: merged, fetchedAt: now };
    liveState.limits = { minTemp: merged.minTemp, maxTemp: merged.maxTemp };
    liveState.configured = Boolean(merged.apiKey);
    return merged;
  } catch {
    return DEFAULT_CONFIG;
  }
}

export async function saveWarehouse7Config(partial: Partial<Warehouse7Config>): Promise<Warehouse7Config> {
  const current = await getWarehouse7Config();
  const next: Warehouse7Config = {
    baseUrl: (partial.baseUrl ?? current.baseUrl).trim().replace(/\/+$/, "") || DEFAULT_CONFIG.baseUrl,
    authMode: "api_key",
    apiKey: partial.apiKey !== undefined ? (partial.apiKey === "__KEEP__" ? current.apiKey : String(partial.apiKey).trim()) : current.apiKey,
    username: "",
    password: "",
    idWh: partial.idWh !== undefined ? (partial.idWh === null || String(partial.idWh).trim() === "" ? null : Number(partial.idWh)) : current.idWh,
    nmGudang: partial.nmGudang !== undefined ? String(partial.nmGudang).trim() : current.nmGudang,
    minTemp: partial.minTemp !== undefined && Number.isFinite(Number(partial.minTemp)) ? Number(partial.minTemp) : current.minTemp,
    maxTemp: partial.maxTemp !== undefined && Number.isFinite(Number(partial.maxTemp)) ? Number(partial.maxTemp) : current.maxTemp,
    pollIntervalMs: normalizeSafePollInterval(partial.pollIntervalMs ?? current.pollIntervalMs)
  };

  if (next.minTemp >= next.maxTemp) {
    throw new Error("Min Temperature harus lebih kecil daripada Max Temperature.");
  }

  // Encrypt apiKey with AES-256-GCM before persisting to PostgreSQL so DB backups never expose plaintext
  const persistedPayload = {
    ...next,
    apiKey: next.apiKey ? encryptConfigSecret(next.apiKey) : "",
    apiKeyFingerprint: next.apiKey ? hashSecretFingerprint(next.apiKey) : ""
  };

  const pool = getPostgresPool();
  await pool.query(
    `INSERT INTO global_configs (key, value, updated_at)
     VALUES ($1, $2::jsonb, CURRENT_TIMESTAMP)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = CURRENT_TIMESTAMP`,
    [CONFIG_KEY, JSON.stringify(persistedPayload)]
  );
  invalidateWarehouse7ConfigCache();
  liveState.limits = { minTemp: next.minTemp, maxTemp: next.maxTemp };
  liveState.configured = Boolean(next.apiKey);
  liveState.devices = reEvaluateDevicesThresholds(liveState.devices, next.minTemp, next.maxTemp);
  return next;
}

const ALARM_PREF_KEY_PREFIX = "warehouse_wh7_alarm_pref:";

/**
 * Per-account alarm audio/notification preference (defaults to disabled/false).
 */
export async function getWarehouse7AlarmPreference(userId: string): Promise<boolean> {
  const uid = String(userId || "").trim();
  if (!uid) return false;
  try {
    const pool = getPostgresPool();
    const res = await pool.query(`SELECT value FROM global_configs WHERE key = $1 LIMIT 1`, [
      `${ALARM_PREF_KEY_PREFIX}${uid}`
    ]);
    return res.rows[0]?.value?.alarmEnabled === true;
  } catch {
    return false;
  }
}

export async function setWarehouse7AlarmPreference(userId: string, alarmEnabled: boolean): Promise<boolean> {
  const uid = String(userId || "").trim();
  if (!uid) {
    throw new Error("Akun pengguna tidak terdeteksi.");
  }
  const enabled = Boolean(alarmEnabled);
  const pool = getPostgresPool();
  await pool.query(
    `INSERT INTO global_configs (key, value, updated_at)
     VALUES ($1, $2::jsonb, CURRENT_TIMESTAMP)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = CURRENT_TIMESTAMP`,
    [`${ALARM_PREF_KEY_PREFIX}${uid}`, JSON.stringify({ alarmEnabled: enabled })]
  );
  return enabled;
}

async function fetchWithTimeout(url: string, options: RequestInit = {}, timeoutMs = 4500): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Calls Warehouse External API v1 strictly via X-Api-Key header (never POSTs /api/auth/login)
 * with built-in HTTP 429 rate-limit backoff to protect the remote Warehouse server.
 */
async function callWarehouseApi(cfg: Warehouse7Config, path: string, timeoutMs = 4500, bypassBackoff = false): Promise<any> {
  if (!cfg.apiKey) {
    throw new Error("X-Api-Key Warehouse 7 belum dikonfigurasi di global_configs (warehouse_wh7_config).");
  }
  const now = Date.now();
  if (!bypassBackoff && now < rateLimitUntilMs) {
    const waitSec = Math.max(1, Math.ceil((rateLimitUntilMs - now) / 1000));
    throw new Error(`API Warehouse 7 sedang rate-limit backoff (${waitSec}d tersisa).`);
  }
  const url = `${cfg.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;
  const res = await fetchWithTimeout(
    url,
    {
      headers: {
        Accept: "application/json",
        "X-Api-Key": cfg.apiKey
      }
    },
    timeoutMs
  );
  if (res.status === 429) {
    consecutiveRateLimits = Math.min(5, consecutiveRateLimits + 1);
    const retryAfterRaw = Number(res.headers.get("retry-after"));
    const backoffMs =
      Number.isFinite(retryAfterRaw) && retryAfterRaw > 0
        ? Math.min(300_000, retryAfterRaw * 1000)
        : Math.min(300_000, 60_000 * consecutiveRateLimits);
    rateLimitUntilMs = Date.now() + backoffMs;
    const txt = await res.text().catch(() => "");
    throw new Error(`API ${path} HTTP 429 (backoff ${Math.round(backoffMs / 1000)}s): ${txt.slice(0, 120)}`);
  }
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`API ${path} HTTP ${res.status}: ${txt.slice(0, 160)}`);
  }
  consecutiveRateLimits = 0;
  return res.json();
}

function normalizeLastSeenIso(rawTs: any): string | null {
  if (!rawTs) return null;
  const s = String(rawTs).trim();
  if (!s) return null;
  // Convert naive WIB timestamp ("YYYY-MM-DD HH:MM:SS" or "YYYY-MM-DDTHH:MM:SS") to explicit +07:00 ISO
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(s)) {
    return `${s.slice(0, 10)}T${s.slice(11, 19)}+07:00`;
  }
  return s;
}

function normalizeHourlyStampStr(rawTs: any): string | null {
  if (!rawTs) return null;
  const s = String(rawTs).trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(s)) {
    return `${s.slice(0, 10)} ${s.slice(11, 13)}:00:00`;
  }
  const dt = new Date(s);
  if (isNaN(dt.getTime())) return null;
  const w = getWibDateTime(dt);
  return `${w.dateStr} ${String(w.hour).padStart(2, "0")}:00:00`;
}

function formatWibIsoLocal(dt: Date): string {
  const w = getWibDateTime(dt);
  return `${w.dateStr}T${w.timeStr}`;
}

function shortenLocationLabel(label: string, fallback = "Device"): string {
  const m = /baris\s+([a-z0-9]+).*?rak\s+(\d+).*?(?:comp(?:artement|artment)?\s+([\d.]+))?/i.exec(label);
  if (m) {
    const baris = m[1];
    const rak = String(Number(m[2])).padStart(2, "0");
    const compNum = m[3] ? Number(m[3]) : NaN;
    const comp = Number.isFinite(compNum)
      ? Number.isInteger(compNum)
        ? String(compNum).padStart(2, "0")
        : String(compNum)
      : "";
    return [baris, rak, comp].filter(Boolean).join("-");
  }
  return label.trim() || fallback;
}

function formatLocationLabels(raw: any): {
  nmBaris: string;
  noRaking: number | null;
  noComp: number | null;
  shortLocation: string;
  fullLocation: string;
} {
  const nmBaris = String(raw.nm_baris || raw.baris || "").trim();
  const rak = raw.no_raking !== undefined && raw.no_raking !== null ? Number(raw.no_raking) : null;
  const comp = raw.no_compartement !== undefined && raw.no_compartement !== null ? Number(raw.no_compartement) : null;

  if (nmBaris) {
    const rakStr = rak !== null && !isNaN(rak) ? String(rak).padStart(2, "0") : "";
    const compStr =
      comp !== null && !isNaN(comp)
        ? Number.isInteger(comp)
          ? String(comp).padStart(2, "0")
          : String(comp)
        : "";
    const shortParts = [nmBaris, rakStr, compStr].filter(Boolean);
    const fullParts = [
      `Baris ${nmBaris}`,
      rak !== null && !isNaN(rak) ? `Rak ${rak}` : "",
      comp !== null && !isNaN(comp) ? `Comp ${comp}` : ""
    ].filter(Boolean);
    return {
      nmBaris,
      noRaking: rak,
      noComp: comp,
      shortLocation: String(raw.location_short || "").trim() || shortParts.join("-") || String(raw.location || raw.id_device || "Device"),
      fullLocation: String(raw.location_label || "").trim() || fullParts.join(" · ") || shortParts.join("-")
    };
  }

  const labelRaw = String(raw.location_label || raw.location || raw.lokasi || raw.id_device || "Unknown").trim();
  const shortRaw = String(raw.location_short || "").trim() || shortenLocationLabel(labelRaw, String(raw.id_device || "Unknown"));
  const parsedBaris = /baris\s+([a-z0-9]+)/i.exec(labelRaw)?.[1] || "";
  const parsedRak = /rak\s+(\d+)/i.exec(labelRaw)?.[1];
  const parsedComp = /comp\s+([\d.]+)/i.exec(labelRaw)?.[1];

  return {
    nmBaris: parsedBaris,
    noRaking: rak ?? (parsedRak ? Number(parsedRak) : null),
    noComp: comp ?? (parsedComp ? Number(parsedComp) : null),
    shortLocation: shortRaw,
    fullLocation: labelRaw
  };
}

function classifyDeviceStatus(
  suhu: number | null,
  isOnline: boolean,
  minTemp: number,
  maxTemp: number
): { status: Warehouse7DeviceSnapshot["status"]; breachType: "high" | "low" | null } {
  if (!isOnline || suhu === null || !Number.isFinite(suhu)) {
    return { status: "offline", breachType: null };
  }
  if (suhu > maxTemp) return { status: "critical", breachType: "high" };
  if (suhu < minTemp) return { status: "critical", breachType: "low" };
  if (suhu >= maxTemp - 0.5 || suhu <= minTemp + 0.5) return { status: "warning", breachType: null };
  return { status: "normal", breachType: null };
}

function reEvaluateDevicesThresholds(
  devices: Warehouse7DeviceSnapshot[],
  minTemp: number,
  maxTemp: number
): Warehouse7DeviceSnapshot[] {
  return devices.map((d) => {
    const cls = classifyDeviceStatus(d.suhu, d.isOnline, minTemp, maxTemp);
    return { ...d, status: cls.status, breachType: cls.breachType };
  });
}

function isMatchingWarehouse7(item: any, cfg: Warehouse7Config, scopedNmGudang?: string): boolean {
  const gudangName = String(item.nm_gudang || item.gudang || scopedNmGudang || "").toLowerCase().trim();
  const target = cfg.nmGudang.toLowerCase().trim();
  if (gudangName) {
    if (gudangName === target) return true;
    // Tolerate "WH-7", "WH 7", "Gudang 7", "Warehouse 7"
    if (target.includes("7") && /(gudang|warehouse|wh)[\s\-_]*7\b/i.test(gudangName)) return true;
    return false;
  }
  if (cfg.idWh !== null && item.id_wh !== undefined && item.id_wh !== null) {
    return Number(item.id_wh) === cfg.idWh;
  }
  return true;
}

async function seedDeviceMetaCacheFromDb(): Promise<void> {
  if (dbDeviceMetaSeeded) return;
  dbDeviceMetaSeeded = true;
  try {
    const pool = getPostgresPool();
    const res = await pool.query(
      `SELECT DISTINCT ON (device_id)
         device_id,
         id_wh,
         baterai,
         raw_payload->>'sensorTag' AS sensor_tag
       FROM warehouse_telemetry
       WHERE unit_id = $1
       ORDER BY device_id, t_stamp DESC`,
      [WAREHOUSE7_UNIT_ID]
    );
    for (const r of res.rows) {
      const devId = String(r.device_id || "").trim();
      if (!devId) continue;
      const existing = deviceMetaCache.get(devId);
      deviceMetaCache.set(devId, {
        idWh: existing?.idWh ?? (r.id_wh !== null && r.id_wh !== undefined ? Number(r.id_wh) : null),
        baterai: existing?.baterai ?? (r.baterai !== null && r.baterai !== undefined ? Number(r.baterai) : null),
        sensorTag: existing?.sensorTag || String(r.sensor_tag || "").trim()
      });
    }
  } catch {
    // Non-fatal startup cache seed
  }
}

/**
 * Refreshes per-device battery/id_wh from `/api/ext/v1/telemetry` and warehouse summary delta
 * from `/api/ext/v1/summary` at most once every 3 minutes, sequentially (zero request bursts).
 */
async function refreshExtMetadataAndSummaryIfStale(cfg: Warehouse7Config, activeDeviceIds: string[]): Promise<void> {
  const now = Date.now();
  if (now - lastMetaRefreshAt < STATUS_META_REFRESH_MS || now < rateLimitUntilMs) return;
  lastMetaRefreshAt = now;

  try {
    const syncedNow = getSyncedNow();
    const startIso = formatWibIsoLocal(new Date(syncedNow.getTime() - 3 * 3600 * 1000));
    const endIso = formatWibIsoLocal(new Date(syncedNow.getTime() + 5 * 60 * 1000));
    const recentRows = await callWarehouseApi(
      cfg,
      `/api/ext/v1/telemetry?nm_gudang=${encodeURIComponent(cfg.nmGudang)}&start=${encodeURIComponent(startIso)}&end=${encodeURIComponent(endIso)}&limit=30`
    ).catch(() => []);

    if (Array.isArray(recentRows)) {
      // Rows come newest-first; keep freshest non-null baterai & id_wh per device
      const seenBat = new Set<string>();
      const seenWh = new Set<string>();
      for (const r of recentRows) {
        const devId = String(r?.id_device || "").trim();
        if (!devId) continue;
        const prev = deviceMetaCache.get(devId) || { idWh: null, baterai: null, sensorTag: "" };
        if (!seenWh.has(devId) && r.id_wh !== undefined && r.id_wh !== null && Number.isFinite(Number(r.id_wh))) {
          prev.idWh = Number(r.id_wh);
          seenWh.add(devId);
        }
        if (!seenBat.has(devId) && r.baterai !== undefined && r.baterai !== null && Number.isFinite(Number(r.baterai))) {
          const batNum = Math.round(Number(r.baterai));
          if (batNum > 0 || prev.baterai === null) {
            prev.baterai = batNum;
            if (batNum > 0) seenBat.add(devId);
          }
        }
        deviceMetaCache.set(devId, prev);
      }
    }

    // Collect distinct active compartment id_wh values to query /api/ext/v1/summary sequentially
    const compIds = new Set<number>();
    for (const devId of activeDeviceIds) {
      const m = deviceMetaCache.get(devId);
      if (m?.idWh && m.idWh > 1) compIds.add(m.idWh);
    }
    if (compIds.size === 0 && cfg.idWh && cfg.idWh > 1) {
      compIds.add(cfg.idWh);
    }

    if (compIds.size > 0 && Date.now() >= rateLimitUntilMs) {
      const summaries: any[] = [];
      for (const cid of Array.from(compIds).slice(0, 4)) {
        if (Date.now() < rateLimitUntilMs) break;
        const s = await callWarehouseApi(cfg, `/api/ext/v1/summary?id_wh=${cid}`).catch(() => null);
        if (s) summaries.push(s);
      }
      const validSums = summaries.filter((s) => s && typeof s === "object" && Number(s.total_readings || 0) > 0);
      if (validSums.length > 0) {
        const avgTodayTemps = validSums
          .map((s) => Number(s.avg_suhu_today))
          .filter((n) => Number.isFinite(n) && n > 0);
        const avgTodayHumis = validSums
          .map((s) => Number(s.avg_humi_today))
          .filter((n) => Number.isFinite(n) && n > 0);
        const deltas = validSums
          .map((s) => {
            const t = Number(s.suhu_comparison?.avg_today);
            const y = Number(s.suhu_comparison?.avg_yesterday);
            return Number.isFinite(t) && Number.isFinite(y) && t > 0 && y > 0 ? t - y : NaN;
          })
          .filter((n) => Number.isFinite(n));

        summaryCache = {
          avgTempToday: avgTodayTemps.length > 0 ? Number((avgTodayTemps.reduce((a, b) => a + b, 0) / avgTodayTemps.length).toFixed(2)) : null,
          avgHumiToday: avgTodayHumis.length > 0 ? Number((avgTodayHumis.reduce((a, b) => a + b, 0) / avgTodayHumis.length).toFixed(2)) : null,
          deltaFromPrevious: deltas.length > 0 ? Number((deltas.reduce((a, b) => a + b, 0) / deltas.length).toFixed(2)) : null,
          fetchedAt: now
        };
      }
    }
  } catch (err: any) {
    logger.debug({ err: err?.message }, "Warehouse 7 metadata/summary refresh skipped");
  }
}

function mapRawDevice(raw: any, cfg: Warehouse7Config, metaById?: Map<string, any>): Warehouse7DeviceSnapshot {
  const deviceId = String(raw.id_device || raw.device_id || raw.deviceId || "").trim();
  const meta = metaById?.get(deviceId) || {};
  const cachedMeta = deviceMetaCache.get(deviceId);
  const merged = { ...meta, ...raw };
  const loc = formatLocationLabels(merged);

  const suhuVal = merged.suhu ?? merged.temp ?? merged.temperature ?? null;
  const suhu = suhuVal !== null && suhuVal !== undefined && !isNaN(Number(suhuVal)) ? Number(Number(suhuVal).toFixed(2)) : null;

  const humiVal = merged.humi ?? merged.humidity ?? null;
  const humi = humiVal !== null && humiVal !== undefined && !isNaN(Number(humiVal)) ? Number(Number(humiVal).toFixed(2)) : null;

  const batVal = merged.baterai ?? merged.battery ?? merged.battery_pct ?? cachedMeta?.baterai ?? null;
  const baterai = batVal !== null && batVal !== undefined && !isNaN(Number(batVal)) ? Math.round(Number(batVal)) : null;

  const isOnline =
    merged.is_offline !== undefined && merged.is_offline !== null
      ? !Boolean(merged.is_offline)
      : merged.is_online !== undefined && merged.is_online !== null
      ? Boolean(merged.is_online)
      : String(merged.status || "").toLowerCase() !== "offline";

  const lastSeen = normalizeLastSeenIso(merged.last_update || merged.last_seen || merged.recorded_at || merged.t_stamp || null);
  const sensorTag =
    String(merged.type_name || merged.kode_sensor || merged.sensor_tag || merged.alias || merged.sn_leo || "").trim() ||
    cachedMeta?.sensorTag ||
    "";
  const cls = classifyDeviceStatus(suhu, isOnline, cfg.minTemp, cfg.maxTemp);

  const resolvedIdWh =
    merged.id_wh !== undefined && merged.id_wh !== null && Number.isFinite(Number(merged.id_wh))
      ? Number(merged.id_wh)
      : cachedMeta?.idWh ?? cfg.idWh;

  return {
    deviceId,
    idWh: resolvedIdWh,
    nmGudang: String(merged.nm_gudang || cfg.nmGudang),
    nmBaris: loc.nmBaris,
    noRaking: loc.noRaking,
    noComp: loc.noComp,
    shortLocation: loc.shortLocation,
    fullLocation: loc.fullLocation,
    sensorTag,
    suhu,
    humi,
    baterai,
    lastSeen,
    isOnline,
    status: cls.status,
    breachType: cls.breachType
  };
}

async function persistHourlyWarehouseTelemetry(devices: Warehouse7DeviceSnapshot[], cfg: Warehouse7Config) {
  if (devices.length === 0) return;
  const pool = getPostgresPool();
  const syncedNow = getSyncedNow();
  const wib = getWibDateTime(syncedNow);
  // Hour bucket timestamp: YYYY-MM-DD HH:00:00 WIB
  const hourTsStr = `${wib.dateStr} ${String(wib.hour).padStart(2, "0")}:00:00`;

  for (const dev of devices) {
    if (!dev.deviceId) continue;
    const key = `${dev.deviceId}_${hourTsStr}`;
    // Write once per hour (or update within :00 minute so top-of-hour stays accurate)
    if (lastDbHourlyKeyByDevice.get(dev.deviceId) === key && wib.minute > 0) continue;

    try {
      await pool.query(
        `INSERT INTO warehouse_telemetry (
           unit_id, id_wh, nm_gudang, device_id, device_label, location_label,
           t_stamp, suhu, humi, baterai, is_online, raw_payload
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamp, $8, $9, $10, $11, $12::jsonb)
         ON CONFLICT (unit_id, device_id, t_stamp) DO UPDATE SET
           id_wh = COALESCE(EXCLUDED.id_wh, warehouse_telemetry.id_wh),
           suhu = COALESCE(EXCLUDED.suhu, warehouse_telemetry.suhu),
           humi = COALESCE(EXCLUDED.humi, warehouse_telemetry.humi),
           baterai = COALESCE(EXCLUDED.baterai, warehouse_telemetry.baterai),
           is_online = EXCLUDED.is_online,
           location_label = COALESCE(NULLIF(EXCLUDED.location_label, ''), warehouse_telemetry.location_label)`,
        [
          WAREHOUSE7_UNIT_ID,
          dev.idWh ?? cfg.idWh,
          dev.nmGudang || cfg.nmGudang,
          dev.deviceId,
          dev.sensorTag ? `${dev.shortLocation} (${dev.deviceId} - ${dev.sensorTag})` : `${dev.shortLocation} (${dev.deviceId})`,
          dev.fullLocation,
          hourTsStr,
          dev.suhu,
          dev.humi,
          dev.baterai,
          dev.isOnline,
          JSON.stringify(dev)
        ]
      );
      lastDbHourlyKeyByDevice.set(dev.deviceId, key);
    } catch (err: any) {
      logger.warn({ err: err.message, deviceId: dev.deviceId }, "Failed to persist warehouse hourly telemetry");
    }
  }
}

async function syncWarehouseAlarms(devices: Warehouse7DeviceSnapshot[], cfg: Warehouse7Config) {
  const nowIso = new Date().toISOString();
  const activeAlarms: Warehouse7ActiveAlarm[] = [];
  const alarmEventsToIngest: any[] = [];

  for (const dev of devices) {
    const highKey = `wh7:temp:${dev.deviceId}:high`;
    const lowKey = `wh7:temp:${dev.deviceId}:low`;

    if (dev.isOnline && dev.suhu !== null) {
      if (dev.suhu > cfg.maxTemp) {
        const msg = `Suhu Warehouse 7 (${dev.shortLocation} / #${dev.deviceId}) mencapai ${dev.suhu.toFixed(1)}°C, melebihi batas maksimum ${cfg.maxTemp}°C`;
        activeAlarms.push({
          alarmKey: highKey,
          deviceId: dev.deviceId,
          location: dev.fullLocation,
          sensorTag: dev.sensorTag,
          suhu: dev.suhu,
          threshold: cfg.maxTemp,
          direction: "high",
          severity: "critical",
          message: msg,
          ts: nowIso
        });
        alarmEventsToIngest.push({
          alarmKey: highKey,
          tagId: `warehouse7/${dev.deviceId}/suhu`,
          deviceId: dev.deviceId,
          unit: WAREHOUSE7_UNIT_ID,
          area: "HVAC Warehouse",
          message: msg,
          severity: "critical",
          status: "active"
        });
      } else {
        alarmEventsToIngest.push({
          alarmKey: highKey,
          tagId: `warehouse7/${dev.deviceId}/suhu`,
          deviceId: dev.deviceId,
          unit: WAREHOUSE7_UNIT_ID,
          area: "HVAC Warehouse",
          message: `Suhu #${dev.deviceId} kembali di bawah batas maksimum ${cfg.maxTemp}°C`,
          severity: "critical",
          status: "cleared"
        });
      }

      if (dev.suhu < cfg.minTemp) {
        const msg = `Suhu Warehouse 7 (${dev.shortLocation} / #${dev.deviceId}) turun hingga ${dev.suhu.toFixed(1)}°C, di bawah batas minimum ${cfg.minTemp}°C`;
        activeAlarms.push({
          alarmKey: lowKey,
          deviceId: dev.deviceId,
          location: dev.fullLocation,
          sensorTag: dev.sensorTag,
          suhu: dev.suhu,
          threshold: cfg.minTemp,
          direction: "low",
          severity: "high",
          message: msg,
          ts: nowIso
        });
        alarmEventsToIngest.push({
          alarmKey: lowKey,
          tagId: `warehouse7/${dev.deviceId}/suhu`,
          deviceId: dev.deviceId,
          unit: WAREHOUSE7_UNIT_ID,
          area: "HVAC Warehouse",
          message: msg,
          severity: "high",
          status: "active"
        });
      } else {
        alarmEventsToIngest.push({
          alarmKey: lowKey,
          tagId: `warehouse7/${dev.deviceId}/suhu`,
          deviceId: dev.deviceId,
          unit: WAREHOUSE7_UNIT_ID,
          area: "HVAC Warehouse",
          message: `Suhu #${dev.deviceId} kembali di atas batas minimum ${cfg.minTemp}°C`,
          severity: "high",
          status: "cleared"
        });
      }
    }
  }

  liveState.activeAlarms = activeAlarms;

  if (alarmEventsToIngest.length > 0) {
    try {
      const res = await ingestAlarmEvents(alarmEventsToIngest);
      if (res.events.length > 0) {
        publishAlarmEvents(res.events);
      }
    } catch (err: any) {
      logger.warn({ err: err.message }, "Failed to ingest Warehouse 7 threshold alarms");
    }
  }

  const io = getSocketServer();
  if (io && activeAlarms.length > 0) {
    io.emit("warehouse:wh7_alarm", {
      unitId: WAREHOUSE7_UNIT_ID,
      alarms: activeAlarms,
      limits: { minTemp: cfg.minTemp, maxTemp: cfg.maxTemp }
    });
  }
}

interface HourlyTelemetryPointInput {
  idWh: number | null;
  nmGudang: string;
  deviceId: string;
  deviceLabel: string;
  locationLabel: string;
  tStampStr: string;
  suhu: number;
  humi: number | null;
  baterai: number | null;
  isOnline: boolean | null;
}

async function upsertWarehouseTelemetryPoints(items: HourlyTelemetryPointInput[]): Promise<number> {
  if (items.length === 0) return 0;
  const dedup = new Map<string, HourlyTelemetryPointInput>();
  for (const item of items) {
    if (!item.deviceId || !item.tStampStr) continue;
    dedup.set(`${item.deviceId}_${item.tStampStr}`, item);
  }
  const uniqueRows = Array.from(dedup.values());
  if (uniqueRows.length === 0) return 0;

  const pool = getPostgresPool();
  const chunkSize = 250;
  let inserted = 0;

  for (let i = 0; i < uniqueRows.length; i += chunkSize) {
    const chunk = uniqueRows.slice(i, i + chunkSize);
    const valuesSql: string[] = [];
    const params: any[] = [];
    let p = 1;

    for (const r of chunk) {
      valuesSql.push(
        `($${p++}, $${p++}, $${p++}, $${p++}, $${p++}, $${p++}, $${p++}::timestamp, $${p++}, $${p++}, $${p++}, $${p++}, $${p++}::jsonb)`
      );
      params.push(
        WAREHOUSE7_UNIT_ID,
        r.idWh,
        r.nmGudang,
        r.deviceId,
        r.deviceLabel,
        r.locationLabel,
        r.tStampStr,
        r.suhu,
        r.humi,
        r.baterai,
        r.isOnline,
        JSON.stringify({ source: "ext_v1_sync" })
      );
    }

    await pool.query(
      `INSERT INTO warehouse_telemetry (
         unit_id, id_wh, nm_gudang, device_id, device_label, location_label,
         t_stamp, suhu, humi, baterai, is_online, raw_payload
       ) VALUES ${valuesSql.join(", ")}
       ON CONFLICT (unit_id, device_id, t_stamp) DO UPDATE SET
         id_wh = COALESCE(EXCLUDED.id_wh, warehouse_telemetry.id_wh),
         device_label = COALESCE(NULLIF(warehouse_telemetry.device_label, ''), EXCLUDED.device_label),
         location_label = COALESCE(NULLIF(warehouse_telemetry.location_label, ''), EXCLUDED.location_label),
         suhu = COALESCE(EXCLUDED.suhu, warehouse_telemetry.suhu),
         humi = COALESCE(EXCLUDED.humi, warehouse_telemetry.humi),
         baterai = COALESCE(EXCLUDED.baterai, warehouse_telemetry.baterai),
         is_online = COALESCE(EXCLUDED.is_online, warehouse_telemetry.is_online)`,
      params
    );
    inserted += chunk.length;
  }

  return inserted;
}

/**
 * Syncs historical hourly points from External API v1 `/api/ext/v1/telemetry` in 7-day chunks
 * (preventing the 1,000-row cap from truncating 30-day or custom ranges).
 */
async function syncExtTelemetryRangeToDb(
  cfg: Warehouse7Config,
  rangeKey: string,
  startMs: number,
  endMs: number,
  knownDevices?: Warehouse7DeviceSnapshot[]
): Promise<number> {
  if (!cfg.apiKey || Date.now() < rateLimitUntilMs) return 0;
  const inflight = inFlightExtSyncByRange.get(rangeKey);
  if (inflight) return inflight;

  const task = (async () => {
    try {
      const devList = knownDevices && knownDevices.length > 0 ? knownDevices : liveState.devices;
      const chunkSpanMs = 7 * 24 * 3600 * 1000;
      const toUpsert: HourlyTelemetryPointInput[] = [];

      let cursor = startMs;
      while (cursor < endMs) {
        if (Date.now() < rateLimitUntilMs) break;
        const chunkEnd = Math.min(endMs, cursor + chunkSpanMs);
        const startIso = formatWibIsoLocal(new Date(cursor));
        const endIso = formatWibIsoLocal(new Date(chunkEnd));
        const extRows = await callWarehouseApi(
          cfg,
          `/api/ext/v1/telemetry?nm_gudang=${encodeURIComponent(cfg.nmGudang)}&start=${encodeURIComponent(startIso)}&end=${encodeURIComponent(endIso)}&limit=1000`,
          8000
        ).catch(() => []);

        if (Array.isArray(extRows) && extRows.length > 0) {
          // Process oldest -> newest so latest sample in each hour wins during dedup
          const ordered = [...extRows].reverse();
          for (const r of ordered) {
            if (!r?.id_device || r.suhu === null || r.suhu === undefined || !r.recorded_at) continue;
            const suhuNum = Number(r.suhu);
            const hourStr = normalizeHourlyStampStr(r.recorded_at);
            if (!Number.isFinite(suhuNum) || !hourStr) continue;

            const devId = String(r.id_device).trim();
            const liveMatch = devList.find((d) => d.deviceId === devId);
            const cachedMeta = deviceMetaCache.get(devId);
            const tag = liveMatch?.sensorTag || cachedMeta?.sensorTag || "";
            const shortLoc = liveMatch?.shortLocation || devId;
            const devLabel = liveMatch
              ? `${shortLoc} (${devId}${tag ? ` - ${tag}` : ""})`
              : devId;

            toUpsert.push({
              idWh: liveMatch?.idWh ?? (r.id_wh !== undefined && r.id_wh !== null ? Number(r.id_wh) : cfg.idWh),
              nmGudang: cfg.nmGudang,
              deviceId: devId,
              deviceLabel: devLabel,
              locationLabel: liveMatch?.fullLocation || devId,
              tStampStr: hourStr,
              suhu: Number(suhuNum.toFixed(2)),
              humi: r.humi !== null && r.humi !== undefined && Number.isFinite(Number(r.humi)) ? Number(Number(r.humi).toFixed(2)) : null,
              baterai: r.baterai !== null && r.baterai !== undefined && Number.isFinite(Number(r.baterai)) ? Math.round(Number(r.baterai)) : null,
              isOnline: true
            });
          }
        }
        cursor = chunkEnd + 1000;
      }

      const count = await upsertWarehouseTelemetryPoints(toUpsert);
      lastExtSyncAtByRange.set(rangeKey, Date.now());
      return count;
    } catch (err: any) {
      logger.warn({ err: err?.message, rangeKey }, "Warehouse 7 External API v1 history sync skipped");
      return 0;
    } finally {
      inFlightExtSyncByRange.delete(rangeKey);
    }
  })();

  inFlightExtSyncByRange.set(rangeKey, task);
  return task;
}

export async function pollWarehouse7Once(): Promise<Warehouse7OverviewState> {
  if (isPollInFlight) return liveState;
  isPollInFlight = true;

  try {
    await seedDeviceMetaCacheFromDb();
    const cfg = await getWarehouse7Config();

    if (!cfg.apiKey) {
      liveState = {
        ...liveState,
        configured: false,
        connected: false,
        connectionError: "X-Api-Key Warehouse 7 belum dikonfigurasi di tabel global_configs (warehouse_wh7_config).",
        limits: { minTemp: cfg.minTemp, maxTemp: cfg.maxTemp }
      };
      return liveState;
    }

    if (Date.now() < rateLimitUntilMs) {
      return liveState;
    }

    const whNameEnc = encodeURIComponent(cfg.nmGudang);
    // Rate-limit-friendly polling: 1 single lightweight request per poll cycle (/telemetry/latest);
    // refresh full /devices/status catalog only every 3 minutes to stay well under remote rate limits.
    const latestRaw = await callWarehouseApi(cfg, `/api/ext/v1/telemetry/latest?nm_gudang=${whNameEnc}`);
    const latestList = Array.isArray(latestRaw) ? latestRaw : [];

    const nowMs = Date.now();
    if (nowMs - lastStatusRefreshAt >= STATUS_META_REFRESH_MS && nowMs >= rateLimitUntilMs) {
      lastStatusRefreshAt = nowMs;
      const statusRaw = await callWarehouseApi(cfg, "/api/ext/v1/devices/status").catch(() => null);
      if (Array.isArray(statusRaw)) {
        cachedStatusList = statusRaw.filter((d: any) => isMatchingWarehouse7(d, cfg));
      }
    }
    const statusList = cachedStatusList;

    const metaById = new Map<string, any>();
    for (const s of statusList) {
      if (s?.id_device) metaById.set(String(s.id_device).trim(), s);
    }
    for (const l of latestList) {
      if (l?.id_device) {
        const id = String(l.id_device).trim();
        metaById.set(id, { ...metaById.get(id), ...l });
      }
    }

    const rawDevices = Array.from(metaById.values());
    const activeIds = rawDevices.map((d) => String(d.id_device || "").trim()).filter(Boolean);

    // Refresh baterai, id_wh, and today-vs-yesterday summary at most once every 60s
    await refreshExtMetadataAndSummaryIfStale(cfg, activeIds);

    const devices = rawDevices
      .map((r) => mapRawDevice(r, cfg, metaById))
      .sort((a, b) => a.shortLocation.localeCompare(b.shortLocation) || a.deviceId.localeCompare(b.deviceId));

    const onlineDevices = devices.filter((d) => d.isOnline);
    const validTemps = devices.filter((d) => d.suhu !== null && (onlineDevices.length === 0 || d.isOnline));
    const validHumis = devices.filter((d) => d.humi !== null && (onlineDevices.length === 0 || d.isOnline));

    const avgTemp =
      validTemps.length > 0
        ? Number((validTemps.reduce((acc, d) => acc + (d.suhu || 0), 0) / validTemps.length).toFixed(2))
        : summaryCache.avgTempToday;
    const avgHumi =
      validHumis.length > 0
        ? Number((validHumis.reduce((acc, d) => acc + (d.humi || 0), 0) / validHumis.length).toFixed(2))
        : summaryCache.avgHumiToday;
    const deltaFromPrevious = summaryCache.deltaFromPrevious;

    const nowIso = new Date().toISOString();
    liveState = {
      unitId: WAREHOUSE7_UNIT_ID,
      configured: true,
      connected: true,
      connectionError: null,
      lastPollAt: nowIso,
      avgTemp,
      avgHumi,
      deltaFromPrevious,
      onlineCount: onlineDevices.length,
      totalDevices: devices.length,
      limits: { minTemp: cfg.minTemp, maxTemp: cfg.maxTemp },
      devices,
      activeAlarms: liveState.activeAlarms
    };

    await persistHourlyWarehouseTelemetry(devices, cfg);
    await syncWarehouseAlarms(devices, cfg);

    // Background-sync last 48 hours of readings via External API v1 every 10 minutes
    const lastBgSync = lastExtSyncAtByRange.get("bg_48h") || 0;
    if (Date.now() - lastBgSync > 10 * 60 * 1000) {
      const syncedNowMs = getSyncedNow().getTime();
      syncExtTelemetryRangeToDb(cfg, "bg_48h", syncedNowMs - 48 * 3600 * 1000, syncedNowMs, devices).catch(() => {});
    }

    const io = getSocketServer();
    if (io) {
      io.emit("warehouse:wh7_live", liveState);
    }

    return liveState;
  } catch (err: any) {
    const now = Date.now();
    if (now - lastBackoffErrorAt > 30000) {
      logger.warn({ err: err.message }, "Warehouse 7 live poll error");
      lastBackoffErrorAt = now;
    }
    liveState = {
      ...liveState,
      connected: false,
      connectionError: err.message
    };
    return liveState;
  } finally {
    isPollInFlight = false;
  }
}

export function startWarehouse7Polling() {
  if (pollingStarted) return;
  pollingStarted = true;

  const scheduleNext = async () => {
    try {
      await pollWarehouse7Once();
    } catch {
      // handled internally
    }
    if (!pollingStarted) return;
    let delayMs = DEFAULT_POLL_INTERVAL_MS;
    try {
      const cfg = await getWarehouse7Config();
      delayMs = normalizeSafePollInterval(cfg.pollIntervalMs);
    } catch {
      delayMs = DEFAULT_POLL_INTERVAL_MS;
    }
    if (Date.now() < rateLimitUntilMs) {
      delayMs = Math.max(delayMs, rateLimitUntilMs - Date.now() + 1000);
    }
    pollingTimer = setTimeout(() => {
      void scheduleNext();
    }, delayMs);
  };

  void scheduleNext();
  logger.info(
    { defaultPollMs: DEFAULT_POLL_INTERVAL_MS, minPollMs: MIN_POLL_INTERVAL_MS },
    "Warehouse 7 rate-limit-safe poller started (DB global_configs AES-256-GCM X-Api-Key mode)"
  );
}

export function getWarehouse7LiveOverview(): Promise<Warehouse7OverviewState> {
  return getWarehouse7Config().then((cfg) => {
    liveState.limits = { minTemp: cfg.minTemp, maxTemp: cfg.maxTemp };
    liveState.configured = Boolean(cfg.apiKey);
    return liveState;
  });
}

export async function testWarehouse7Connection(overrideCfg?: Partial<Warehouse7Config>) {
  const baseCfg = await getWarehouse7Config();
  const cfg: Warehouse7Config = {
    ...baseCfg,
    ...overrideCfg,
    authMode: "api_key",
    username: "",
    password: "",
    baseUrl: String(overrideCfg?.baseUrl ?? baseCfg.baseUrl).replace(/\/+$/, ""),
    apiKey: overrideCfg?.apiKey === "__KEEP__" ? baseCfg.apiKey : (overrideCfg?.apiKey ?? baseCfg.apiKey).trim()
  };

  // Use lightweight /api/ext/v1/standards (24 rows, unique warehouses) + /devices/status + /telemetry/latest
  const [standards, status, latestWh] = await Promise.all([
    callWarehouseApi(cfg, "/api/ext/v1/standards", 4500, true),
    callWarehouseApi(cfg, "/api/ext/v1/devices/status", 4500, true).catch(() => []),
    callWarehouseApi(cfg, `/api/ext/v1/telemetry/latest?nm_gudang=${encodeURIComponent(cfg.nmGudang)}`, 4500, true).catch(() => [])
  ]);

  const whMap = new Map<string, { id_wh: number; nm_gudang: string }>();
  if (Array.isArray(standards)) {
    for (const row of standards) {
      if (row?.nm_gudang && row?.id_wh !== undefined) {
        const key = String(row.nm_gudang).trim().toLowerCase();
        if (!whMap.has(key)) {
          whMap.set(key, { id_wh: Number(row.id_wh), nm_gudang: String(row.nm_gudang).trim() });
        }
      }
    }
  }

  const wh7Count = Array.isArray(latestWh) && latestWh.length > 0
    ? latestWh.length
    : (Array.isArray(status) ? status.filter((d: any) => isMatchingWarehouse7(d, cfg)).length : 0);

  return {
    ok: true,
    mode: "api_key" as const,
    warehouses: Array.from(whMap.values()),
    devicesCount: wh7Count,
    totalActiveDevices: Array.isArray(status) ? status.length : 0
  };
}

async function queryWarehouse7DbRows(fromStr: string, toStr: string) {
  const pool = getPostgresPool();
  return pool.query(
    `SELECT
       device_id,
       COALESCE(NULLIF(device_label, ''), device_id) as device_label,
       COALESCE(NULLIF(location_label, ''), device_id) as location_label,
       to_char(t_stamp, 'YYYY-MM-DD"T"HH24:MI:SS"+07:00"') as t_stamp_iso,
       to_char(t_stamp, 'DD Mon HH24:MI') as label,
       suhu::float as suhu,
       humi::float as humi,
       baterai,
       is_online
     FROM warehouse_telemetry
     WHERE unit_id = $1
       AND t_stamp >= $2::timestamp
       AND t_stamp <= $3::timestamp
       AND suhu IS NOT NULL
     ORDER BY t_stamp ASC, device_id ASC`,
    [WAREHOUSE7_UNIT_ID, fromStr, toStr]
  );
}

export async function getWarehouse7Trend(params: {
  filter: "1d" | "7d" | "1m" | "custom";
  start?: string;
  end?: string;
  deviceMode?: string;
}) {
  const cfg = await getWarehouse7Config();
  const syncedNow = getSyncedNow();

  let startMs: number;
  let endMs = syncedNow.getTime();
  if (params.filter === "custom" && params.start && params.end) {
    startMs = new Date(`${params.start}T00:00:00+07:00`).getTime();
    endMs = new Date(`${params.end}T23:59:59+07:00`).getTime();
  } else if (params.filter === "7d") {
    startMs = endMs - 7 * 24 * 3600 * 1000;
  } else if (params.filter === "1m") {
    startMs = endMs - 30 * 24 * 3600 * 1000;
  } else {
    // 23h ago floored to :00:00 through current hour inclusive = exactly 24 hourly buckets (not 25)
    startMs = endMs - 23 * 3600 * 1000;
  }

  const wFrom = getWibDateTime(new Date(startMs));
  const fromStr =
    params.filter === "custom"
      ? wFrom.tStampStr
      : `${wFrom.dateStr} ${String(wFrom.hour).padStart(2, "0")}:00:00`;
  const toStr = getWibDateTime(new Date(endMs)).tStampStr;

  let dbRes = await queryWarehouse7DbRows(fromStr, toStr);

  // Sync missing historical hours cleanly from External API v1 (/api/ext/v1/telemetry) using X-Api-Key
  if (cfg.apiKey) {
    const rangeKey = params.filter === "custom" ? `custom:${params.start}_${params.end}` : params.filter;
    const expectedMinRows = params.filter === "1d" ? 12 : params.filter === "7d" ? 96 : params.filter === "1m" ? 300 : 4;
    const ageMs = Date.now() - (lastExtSyncAtByRange.get(rangeKey) || 0);

    if (dbRes.rows.length < expectedMinRows) {
      const upserted = await syncExtTelemetryRangeToDb(cfg, rangeKey, startMs, endMs);
      if (upserted > 0) dbRes = await queryWarehouse7DbRows(fromStr, toStr);
    } else if (ageMs > 300_000 && Date.now() >= rateLimitUntilMs) {
      // Background refresh recent hours without blocking chart response (throttled >= 5 min)
      const refreshStart = params.filter === "custom" ? startMs : Math.max(startMs, endMs - 48 * 3600 * 1000);
      syncExtTelemetryRangeToDb(cfg, rangeKey, refreshStart, endMs).catch(() => {});
    }
  }

  type Point = { ts: string; label: string; suhu: number; humi: number | null; baterai?: number | null };
  const seriesMap = new Map<string, { deviceId: string; deviceLabel: string; locationLabel: string; points: Point[] }>();
  const hourlyTableRows: Array<{
    t_stamp: string;
    label: string;
    deviceId: string;
    deviceLabel: string;
    locationLabel: string;
    suhu: number;
    humi: number | null;
    baterai: number | null;
    isOnline: boolean | null;
  }> = [];

  for (const row of dbRes.rows) {
    if (!seriesMap.has(row.device_id)) {
      seriesMap.set(row.device_id, {
        deviceId: row.device_id,
        deviceLabel: row.device_label,
        locationLabel: row.location_label,
        points: []
      });
    }
    const suhuNum = Number(row.suhu);
    const humiNum = row.humi !== null ? Number(row.humi) : null;
    const batNum = row.baterai !== null ? Number(row.baterai) : null;
    seriesMap.get(row.device_id)!.points.push({
      ts: row.t_stamp_iso,
      label: row.label,
      suhu: suhuNum,
      humi: humiNum,
      baterai: batNum
    });
    hourlyTableRows.push({
      t_stamp: row.t_stamp_iso,
      label: row.label,
      deviceId: row.device_id,
      deviceLabel: row.device_label,
      locationLabel: row.location_label,
      suhu: suhuNum,
      humi: humiNum,
      baterai: batNum,
      isOnline: row.is_online !== null ? Boolean(row.is_online) : null
    });
  }

  // Sort each device's points chronologically
  for (const s of seriesMap.values()) {
    s.points.sort((a, b) => a.ts.localeCompare(b.ts));
  }
  hourlyTableRows.sort((a, b) => b.t_stamp.localeCompare(a.t_stamp));

  // Build deduplicated sorted timestamp axis across all devices
  const tsSet = new Set<string>();
  const tsLabelMap = new Map<string, string>();
  for (const s of seriesMap.values()) {
    for (const pt of s.points) {
      tsSet.add(pt.ts);
      tsLabelMap.set(pt.ts, pt.label);
    }
  }
  const timestamps = Array.from(tsSet).sort();

  const devicesList = Array.from(seriesMap.values()).sort((a, b) => a.deviceId.localeCompare(b.deviceId));
  const highestPoints = timestamps.map((ts) => {
    let maxVal: number | null = null;
    let sourceLabel = "";
    for (const d of devicesList) {
      const hit = d.points.find((p) => p.ts === ts);
      if (hit && (maxVal === null || hit.suhu > maxVal)) {
        maxVal = hit.suhu;
        sourceLabel = d.deviceLabel;
      }
    }
    return {
      ts,
      label: tsLabelMap.get(ts) || ts,
      suhu: maxVal,
      sourceDevice: sourceLabel
    };
  });

  // Compute summary stats across filtered mode
  const allSuhuValues: number[] = [];
  for (const d of devicesList) {
    if (params.deviceMode && params.deviceMode !== "all" && params.deviceMode !== "highest" && d.deviceId !== params.deviceMode) {
      continue;
    }
    for (const p of d.points) allSuhuValues.push(p.suhu);
  }
  const minSuhu = allSuhuValues.length > 0 ? Math.min(...allSuhuValues) : null;
  const maxSuhu = allSuhuValues.length > 0 ? Math.max(...allSuhuValues) : null;
  const avgSuhu = allSuhuValues.length > 0 ? Number((allSuhuValues.reduce((a, b) => a + b, 0) / allSuhuValues.length).toFixed(2)) : null;

  return {
    unitId: WAREHOUSE7_UNIT_ID,
    filter: params.filter,
    from: fromStr,
    to: toStr,
    limits: { minTemp: cfg.minTemp, maxTemp: cfg.maxTemp },
    timestamps: timestamps.map((ts) => ({ ts, label: tsLabelMap.get(ts) || ts })),
    devices: devicesList,
    highestSeries: highestPoints,
    hourlyRows: hourlyTableRows,
    stats: {
      minTemp: minSuhu,
      avgTemp: avgSuhu,
      maxTemp: maxSuhu,
      exceedCount: allSuhuValues.filter((v) => v > cfg.maxTemp || v < cfg.minTemp).length,
      totalPoints: allSuhuValues.length
    },
    hasData: timestamps.length > 0
  };
}
