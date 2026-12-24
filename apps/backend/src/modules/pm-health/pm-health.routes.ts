import { Router, type NextFunction, type Request, type Response } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { authenticate, authorize } from "../auth/auth.middleware";
import { env } from "../../config/env.config";
import { logger } from "../../config/logger.config";
import { getPostgresPool } from "../../database/postgres";
import { getSocketServer } from "../../services/socket.manager";
import { clearElectricityAnalyticsCache } from "../analytics/analytics.controller";
import {
  discoverAllEwEndpointsRaw,
  fetchEwEndpointRaw,
  fetchLivePmEndpointSnapshot,
  formatMinuteString,
  getLatestEwLiveRecords,
  getSyncedNow,
  normalizePowerFactor,
  parseEwApi,
  refreshDynamicCustomPmSources,
  sanitizeIeeeFloat,
  updateLatestPmRecords,
  type ElectricPmRecord
} from "../../core/scheduler";
import {
  fetchCompactPmReadings,
  fetchLatestFullAllPms,
  fetchLatestFullPmParams,
  fetchLatestReadingPerPm,
  fetchRawPmReadings,
  testPmHealthDbConnection,
  type FullPmTelemetryRow
} from "./pm-health.db";
import {
  analyzeSinglePmAllCumulativeSeries,
  analyzeSinglePmSeries,
  buildPmHealthOverview,
  formatWibNow,
  shiftWibTimestamp
} from "./pm-health.analyzer";
import { pmHealthStore } from "./pm-health.store";
import {
  PM_CATALOG,
  ensureDynamicPmCatalogLoaded,
  getAllCatalogPms,
  normalizePmId,
  refreshDynamicPmCatalog,
  registerDynamicPmInMemory,
  resolvePmMeta
} from "./pm-health.catalog";
import {
  computeCrosscheckReport,
  CROSSCHECK_PARAM_SPECS,
  getCrosscheckAiConfigStatus,
  pmCrosscheckStore,
  saveCrosscheckAiApiKey
} from "./pm-health.crosscheck";
import type {
  AnomalyEvent,
  AnomalyType,
  CrosscheckLiveEndpointOrigin,
  CrosscheckParamKey,
  CrosscheckSource,
  CrosscheckSourceTag,
  CrosscheckToleranceMode,
  PmChecklistPatch,
  PmCrosscheckSummaryItem,
  SourceTable
} from "./pm-health.types";

const POLL_INTERVAL_MS = 15_000;
const DEFAULT_LOOKBACK_HOURS = 24;

const sseClients = new Set<Response>();
let lastPollAt: string | null = null;
let lastPollError: string | null = null;
let isPolling = false;
let lastPollStartedAtMs = 0;
let pollerStarted = false;

function broadcastSse(eventName: string, payload: unknown) {
  const data = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(data);
    } catch {
      sseClients.delete(client);
    }
  }
}

function parseSourceParam(val: unknown): "both" | SourceTable {
  if (val === "electric_pm_telemetry" || val === "hourly") return "electric_pm_telemetry";
  if (val === "electric_pm_telemetry_minute" || val === "minute") return "electric_pm_telemetry_minute";
  return "both";
}

function buildRangeTimestamps(params: {
  hours?: number;
  startDate?: string;
  endDate?: string;
}): { startTimestamp: string; endTimestamp: string } {
  if (params.startDate && /^\d{4}-\d{2}-\d{2}$/.test(params.startDate)) {
    const endD = params.endDate && /^\d{4}-\d{2}-\d{2}$/.test(params.endDate) ? params.endDate : params.startDate;
    return {
      startTimestamp: `${params.startDate} 00:00:00`,
      endTimestamp: `${endD} 23:59:59`
    };
  }
  const hrs = Math.min(24 * 60, Math.max(1, Number(params.hours || DEFAULT_LOOKBACK_HOURS)));
  return {
    startTimestamp: formatWibNow(-hrs * 3600_000),
    endTimestamp: formatWibNow(60_000)
  };
}

function maxTimestamp(a: string, b: string): string {
  return a >= b ? a : b;
}

async function runPmHealthBackgroundPoll(isInitial = false) {
  if (isPolling && Date.now() - lastPollStartedAtMs < 60_000) return;
  isPolling = true;
  lastPollStartedAtMs = Date.now();
  try {
    const resetAt = pmHealthStore.getResetAt();
    const minuteLookbackHours = isInitial ? DEFAULT_LOOKBACK_HOURS : 2;
    const hourlyLookbackHours = isInitial ? Math.max(DEFAULT_LOOKBACK_HOURS, 48) : 12;

    const endTimestamp = formatWibNow(60_000);
    let minStart = formatWibNow(-minuteLookbackHours * 3600_000);
    let hrStart = formatWibNow(-hourlyLookbackHours * 3600_000);

    if (resetAt) {
      minStart = maxTimestamp(minStart, shiftWibTimestamp(resetAt, -5 * 60_000));
      hrStart = maxTimestamp(hrStart, shiftWibTimestamp(resetAt, -2 * 3600_000));
    }

    const [minuteReadings, hourlyReadings] = await Promise.all([
      fetchCompactPmReadings({
        table: "electric_pm_telemetry_minute",
        startTimestamp: minStart,
        endTimestamp,
        sparklineSamples: 12
      }),
      fetchCompactPmReadings({
        table: "electric_pm_telemetry",
        startTimestamp: hrStart,
        endTimestamp,
        sparklineSamples: 12
      })
    ]);

    const detectedAtIso = new Date().toISOString();
    const detected: AnomalyEvent[] = [];

    const groupAndAnalyze = (rows: typeof minuteReadings, table: SourceTable) => {
      const byPm = new Map<string, typeof rows>();
      for (const r of rows) {
        const list = byPm.get(r.pm_id) || [];
        list.push(r);
        byPm.set(r.pm_id, list);
      }
      for (const [pmId, pmRows] of byPm.entries()) {
        const { anomalies } = analyzeSinglePmSeries(pmId, table, pmRows, detectedAtIso, {
          markInitialRead: isInitial,
          minAnomalyTimestamp: resetAt
        });
        detected.push(...anomalies);
      }
    };

    groupAndAnalyze(minuteReadings, "electric_pm_telemetry_minute");
    groupAndAnalyze(hourlyReadings, "electric_pm_telemetry");

    const newlyAdded = pmHealthStore.upsertAnomalies(detected, { respectResetAt: true });
    lastPollAt = formatWibNow();
    lastPollError = null;

    if (!isInitial && newlyAdded.length > 0) {
      broadcastSse("anomaly", {
        anomalies: newlyAdded.slice(0, 20),
        newCount: newlyAdded.length,
        stats: pmHealthStore.getStats(),
        scannedAt: lastPollAt
      });
    }

    broadcastSse("heartbeat_scan", {
      scannedAt: lastPollAt,
      newCount: newlyAdded.length,
      stats: pmHealthStore.getStats()
    });
  } catch (err: any) {
    lastPollError = err?.message || "Poll failed";
    logger.warn(`[PM-Health] Read-only poll skipped: ${lastPollError}`);
  } finally {
    isPolling = false;
  }
}

function ensurePollerStarted() {
  if (pollerStarted) return;
  pollerStarted = true;
  // Delay initial read-only poll slightly so SCADA startup runs with zero contention
  const initTimer = setTimeout(() => {
    void runPmHealthBackgroundPoll(true);
  }, 2000);
  initTimer.unref?.();

  const interval = setInterval(() => {
    void runPmHealthBackgroundPoll(false);
  }, POLL_INTERVAL_MS);
  interval.unref?.();
}

/**
 * Supports passing JWT via `?token=` query param for EventSource (SSE) where custom headers
 * cannot be attached by browsers, then delegates to standard SCADA `authenticate` + `authorize(...)`.
 */
function attachQueryTokenToHeader(req: Request, _res: Response, next: NextFunction) {
  if (!req.headers.authorization && typeof req.query.token === "string" && req.query.token.trim()) {
    req.headers.authorization = `Bearer ${req.query.token.trim()}`;
  }
  next();
}

export const pmHealthRouter = Router();

// Restricted to Administrator & Senior Unit Head across ALL PM Health endpoints
const pmHealthAllowedRoles = ["admin", "superadmin", "developer", "dev", "senior_unit_head"];
const adminOnly = [authenticate, authorize(pmHealthAllowedRoles)];

pmHealthRouter.get("/pm-health/health", ...adminOnly, async (_req: Request, res: Response) => {
  ensurePollerStarted();
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  const dbStatus = await testPmHealthDbConnection();
  res.json({
    ok: dbStatus.connected,
    mode: "READ_ONLY",
    db: dbStatus,
    monitor: {
      pollIntervalMs: POLL_INTERVAL_MS,
      defaultLookbackHours: DEFAULT_LOOKBACK_HOURS,
      lastPollAt,
      lastPollError,
      isPolling,
      resetAt: pmHealthStore.getResetAt()
    },
    logs: pmHealthStore.getStats()
  });
});

const LIVE_DB_FALLBACK_TTL_MS = 10_000;
let liveDbFallbackCache: { data: Record<string, FullPmTelemetryRow>; cachedAt: number } | null = null;
let liveDbFallbackInFlight: Promise<Record<string, FullPmTelemetryRow>> | null = null;

function formatRecordStampWib(stamp: Date | string | null | undefined): string {
  if (stamp instanceof Date && !Number.isNaN(stamp.getTime())) {
    const wib = new Date(stamp.getTime() + 7 * 3600_000);
    return wib.toISOString().slice(0, 19).replace("T", " ");
  }
  if (typeof stamp === "string" && stamp.trim()) {
    return stamp.trim().slice(0, 19).replace("T", " ");
  }
  return formatWibNow();
}

function hasAnyNumericLiveValue(r: ElectricPmRecord): boolean {
  const vals: Array<number | null | undefined> = [
    r.active_energy,
    r.kvarh,
    r.kvah,
    r.active_power_total,
    r.reactive_power_total,
    r.apparent_power_total,
    r.volt_ll,
    r.volt_ab,
    r.volt_bc,
    r.volt_ca,
    r.volt_ln,
    r.volt_an,
    r.current_a,
    r.current_b,
    r.current_c,
    r.frequency,
    r.power_factor
  ];
  return vals.some((v) => typeof v === "number" && Number.isFinite(v));
}

function mapLiveRecordToFullRow(r: ElectricPmRecord): FullPmTelemetryRow {
  const toOptNum = (v: number | null | undefined): number | null =>
    sanitizeIeeeFloat(v);
  return {
    pm_id: String(r.pm_id || "").trim().toUpperCase(),
    group_id: String(r.group_id || ""),
    status: r.status === null || r.status === undefined ? null : Boolean(r.status),
    t_stamp: formatRecordStampWib(r.t_stamp),
    volt_ab: toOptNum(r.volt_ab),
    volt_bc: toOptNum(r.volt_bc),
    volt_ca: toOptNum(r.volt_ca),
    volt_ll: toOptNum(r.volt_ll),
    volt_an: toOptNum(r.volt_an),
    volt_bn: toOptNum(r.volt_bn),
    volt_cn: toOptNum(r.volt_cn),
    volt_ln: toOptNum(r.volt_ln),
    current_a: toOptNum(r.current_a),
    current_b: toOptNum(r.current_b),
    current_c: toOptNum(r.current_c),
    frequency: toOptNum(r.frequency),
    active_power_total: toOptNum(r.active_power_total),
    reactive_power_total: toOptNum(r.reactive_power_total),
    apparent_power_total: toOptNum(r.apparent_power_total),
    power_factor: normalizePowerFactor(r.power_factor),
    voltage_unbalance: toOptNum(r.voltage_unbalance),
    current_unbalance: toOptNum(r.current_unbalance),
    thd_volt_a: toOptNum(r.thd_volt_a),
    thd_volt_b: toOptNum(r.thd_volt_b),
    thd_volt_c: toOptNum(r.thd_volt_c),
    thd_current_a: toOptNum(r.thd_current_a),
    thd_current_b: toOptNum(r.thd_current_b),
    thd_current_c: toOptNum(r.thd_current_c),
    active_energy: toOptNum(r.active_energy),
    kvarh: toOptNum(r.kvarh),
    kvah: toOptNum(r.kvah)
  };
}

async function getCachedDbFallbackAllPms(): Promise<Record<string, FullPmTelemetryRow>> {
  const now = Date.now();
  if (liveDbFallbackCache && now - liveDbFallbackCache.cachedAt < LIVE_DB_FALLBACK_TTL_MS) {
    return liveDbFallbackCache.data;
  }
  if (!liveDbFallbackInFlight) {
    liveDbFallbackInFlight = fetchLatestFullAllPms()
      .then((data) => {
        liveDbFallbackCache = { data, cachedAt: Date.now() };
        return data;
      })
      .finally(() => {
        liveDbFallbackInFlight = null;
      });
  }
  return liveDbFallbackInFlight;
}

/**
 * High-frequency (1-second) zero-conflict live endpoint telemetry for all Power Meters.
 * Reads directly from the scheduler's in-memory 1-second Ignition endpoint snapshot (0 DB queries, 0 upstream HTTP conflicts).
 * Falls back to a 10-second cached read-only PostgreSQL query only when live Ignition endpoints are unreachable.
 */
pmHealthRouter.get("/pm-health/live-telemetry", ...adminOnly, async (_req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  try {
    const liveRecords = getLatestEwLiveRecords("all") || [];
    const hasLiveNumeric = liveRecords.some(hasAnyNumericLiveValue);

    if (hasLiveNumeric) {
      const items: Record<string, FullPmTelemetryRow> = {};
      for (const rec of liveRecords) {
        const mapped = mapLiveRecordToFullRow(rec);
        if (mapped.pm_id) {
          items[mapped.pm_id] = mapped;
        }
      }
      res.json({
        ok: true,
        source: "live_endpoint",
        serverTimeWib: formatWibNow(),
        timestampMs: Date.now(),
        count: Object.keys(items).length,
        items
      });
      return;
    }

    const fallbackItems = await getCachedDbFallbackAllPms();
    res.json({
      ok: true,
      source: "db_fallback",
      serverTimeWib: formatWibNow(),
      timestampMs: Date.now(),
      count: Object.keys(fallbackItems).length,
      items: fallbackItems
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Gagal mengambil live telemetry power meter" });
  }
});

const OVERVIEW_CACHE_TTL_MS = 12_000;
const overviewCache = new Map<string, { payload: any; cachedAt: number }>();
const overviewInFlight = new Map<string, Promise<any>>();

function clearOverviewCache() {
  overviewCache.clear();
}

pmHealthRouter.get("/pm-health/overview", ...adminOnly, async (req: Request, res: Response) => {
  ensurePollerStarted();
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  try {
    await ensureDynamicPmCatalogLoaded();
    const source = parseSourceParam(req.query.source);
    const resetAt = pmHealthStore.getResetAt();
    const sinceReset = req.query.sinceReset === "true" && Boolean(resetAt);
    const hours = Number(req.query.hours || DEFAULT_LOOKBACK_HOURS);
    const startDate = typeof req.query.startDate === "string" ? req.query.startDate : undefined;
    const endDate = typeof req.query.endDate === "string" ? req.query.endDate : undefined;

    const cacheKey = `${source}|${sinceReset}|${hours}|${startDate || ""}|${endDate || ""}|${resetAt || ""}`;
    const cached = overviewCache.get(cacheKey);
    if (cached && Date.now() - cached.cachedAt < OVERVIEW_CACHE_TTL_MS) {
      res.json(cached.payload);
      return;
    }

    let pending = overviewInFlight.get(cacheKey);
    if (!pending) {
      pending = (async () => {
        let minStart: string;
        let hrStart: string;
        let endTimestamp: string;
        let displayStart: string;

        if (sinceReset && resetAt) {
          endTimestamp = formatWibNow(60_000);
          displayStart = resetAt;
          minStart = shiftWibTimestamp(resetAt, -5 * 60_000);
          hrStart = shiftWibTimestamp(resetAt, -2 * 3600_000);
        } else {
          const range = buildRangeTimestamps({ hours, startDate, endDate });
          minStart = range.startTimestamp;
          hrStart = range.startTimestamp;
          displayStart = range.startTimestamp;
          endTimestamp = range.endTimestamp;
        }

        const [minuteReadings, hourlyReadings, latestMinutePerPm, latestHourlyPerPm] = await Promise.all([
          source === "electric_pm_telemetry"
            ? Promise.resolve([])
            : fetchCompactPmReadings({
                table: "electric_pm_telemetry_minute",
                startTimestamp: minStart,
                endTimestamp,
                sparklineSamples: 36
              }),
          source === "electric_pm_telemetry_minute"
            ? Promise.resolve([])
            : fetchCompactPmReadings({
                table: "electric_pm_telemetry",
                startTimestamp: hrStart,
                endTimestamp,
                sparklineSamples: 36
              }),
          source === "electric_pm_telemetry"
            ? Promise.resolve([])
            : fetchLatestReadingPerPm("electric_pm_telemetry_minute"),
          source === "electric_pm_telemetry_minute"
            ? Promise.resolve([])
            : fetchLatestReadingPerPm("electric_pm_telemetry")
        ]);

        const { pms, anomalies } = buildPmHealthOverview({
          minuteReadings,
          hourlyReadings,
          latestMinutePerPm,
          latestHourlyPerPm,
          source,
          minAnomalyTimestamp: sinceReset ? resetAt : null
        });

        const newlyLogged = pmHealthStore.upsertAnomalies(anomalies, { respectResetAt: true });
        const scannedAt = formatWibNow();
        lastPollAt = scannedAt;

        const summary = {
          totalPms: pms.length,
          healthyCount: pms.filter((p) => p.healthStatus === "healthy").length,
          criticalCount: pms.filter((p) => p.healthStatus === "critical").length,
          warningCount: pms.filter((p) => p.healthStatus === "warning").length,
          offlineCount: pms.filter((p) => p.healthStatus === "offline").length,
          totalDropsInWindow: pms.reduce((acc, p) => acc + p.dropCount, 0),
          totalAnomaliesInWindow: anomalies.length,
          newlyLoggedCount: newlyLogged.length,
          minuteRowsScanned: minuteReadings.length,
          hourlyRowsScanned: hourlyReadings.length
        };

        const payload = {
          range: {
            startTimestamp: displayStart,
            endTimestamp,
            hours,
            source,
            sinceReset,
            resetAt
          },
          scannedAt,
          summary,
          pms,
          newlyLogged: newlyLogged.slice(0, 10),
          logStats: pmHealthStore.getStats()
        };

        overviewCache.set(cacheKey, { payload, cachedAt: Date.now() });
        if (overviewCache.size > 16) {
          const oldestKey = overviewCache.keys().next().value;
          if (oldestKey) overviewCache.delete(oldestKey);
        }
        return payload;
      })().finally(() => {
        overviewInFlight.delete(cacheKey);
      });
      overviewInFlight.set(cacheKey, pending);
    }

    const resultPayload = await pending;
    res.json(resultPayload);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Gagal memuat data kesehatan power meter" });
  }
});

pmHealthRouter.get("/pm-health/pm/:pmId/series", ...adminOnly, async (req: Request, res: Response) => {
  try {
    const pmId = String(req.params.pmId || "").trim().toUpperCase();
    if (!pmId) {
      res.status(400).json({ error: "pmId wajib diisi" });
      return;
    }

    const source = parseSourceParam(req.query.source);
    const resetAt = pmHealthStore.getResetAt();
    const sinceReset = req.query.sinceReset === "true" && Boolean(resetAt);
    const hours = Number(req.query.hours || DEFAULT_LOOKBACK_HOURS);
    const startDate = typeof req.query.startDate === "string" ? req.query.startDate : undefined;
    const endDate = typeof req.query.endDate === "string" ? req.query.endDate : undefined;

    let minStart: string;
    let hrStart: string;
    let displayStart: string;
    let endTimestamp: string;

    if (sinceReset && resetAt) {
      endTimestamp = formatWibNow(60_000);
      displayStart = resetAt;
      minStart = shiftWibTimestamp(resetAt, -5 * 60_000);
      hrStart = shiftWibTimestamp(resetAt, -2 * 3600_000);
    } else {
      const range = buildRangeTimestamps({ hours, startDate, endDate });
      minStart = range.startTimestamp;
      hrStart = range.startTimestamp;
      displayStart = range.startTimestamp;
      endTimestamp = range.endTimestamp;
    }

    const [minuteRows, hourlyRows] = await Promise.all([
      source === "electric_pm_telemetry"
        ? Promise.resolve([])
        : fetchRawPmReadings({
            table: "electric_pm_telemetry_minute",
            startTimestamp: minStart,
            endTimestamp,
            pmId,
            limit: 15000
          }),
      source === "electric_pm_telemetry_minute"
        ? Promise.resolve([])
        : fetchRawPmReadings({
            table: "electric_pm_telemetry",
            startTimestamp: hrStart,
            endTimestamp,
            pmId,
            limit: 15000
          })
    ]);

    const detectedAtIso = new Date().toISOString();
    const minuteAnalysis = analyzeSinglePmAllCumulativeSeries(pmId, "electric_pm_telemetry_minute", minuteRows, detectedAtIso, {
      markInitialRead: true,
      minAnomalyTimestamp: sinceReset ? resetAt : null
    });
    const hourlyAnalysis = analyzeSinglePmAllCumulativeSeries(pmId, "electric_pm_telemetry", hourlyRows, detectedAtIso, {
      markInitialRead: true,
      minAnomalyTimestamp: sinceReset ? resetAt : null
    });

    const sortByTsDesc = (a: AnomalyEvent, b: AnomalyEvent) => b.timestamp.localeCompare(a.timestamp);
    const kwhAnomalies = [
      ...minuteAnalysis.anomaliesByMetric.active_energy,
      ...hourlyAnalysis.anomaliesByMetric.active_energy
    ].sort(sortByTsDesc);
    const kvahAnomalies = [
      ...minuteAnalysis.anomaliesByMetric.kvah,
      ...hourlyAnalysis.anomaliesByMetric.kvah
    ].sort(sortByTsDesc);
    const kvarhAnomalies = [
      ...minuteAnalysis.anomaliesByMetric.kvarh,
      ...hourlyAnalysis.anomaliesByMetric.kvarh
    ].sort(sortByTsDesc);

    pmHealthStore.upsertAnomalies(kwhAnomalies, { respectResetAt: true });

    const meta = resolvePmMeta(
      pmId,
      minuteRows[minuteRows.length - 1]?.group_id || hourlyRows[hourlyRows.length - 1]?.group_id
    );

    res.json({
      pm: meta,
      range: {
        startTimestamp: displayStart,
        endTimestamp,
        hours,
        source,
        sinceReset,
        resetAt
      },
      minuteSeries: minuteAnalysis.annotated,
      hourlySeries: hourlyAnalysis.annotated,
      anomalies: kwhAnomalies,
      anomaliesByMetric: {
        active_energy: kwhAnomalies,
        kvah: kvahAnomalies,
        kvarh: kvarhAnomalies
      }
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Gagal mengambil riwayat power meter" });
  }
});

pmHealthRouter.get("/pm-health/logs", ...adminOnly, (req: Request, res: Response) => {
  ensurePollerStarted();
  const pmId = typeof req.query.pmId === "string" ? req.query.pmId : undefined;
  const type = typeof req.query.type === "string" ? (req.query.type as AnomalyType | "all") : "all";
  const source = parseSourceParam(req.query.source);
  const startDate = typeof req.query.startDate === "string" && req.query.startDate ? req.query.startDate : undefined;
  const endDate = typeof req.query.endDate === "string" && req.query.endDate ? req.query.endDate : undefined;
  const ack = req.query.ack === "open" || req.query.ack === "acked" ? req.query.ack : "all";
  const search = typeof req.query.search === "string" ? req.query.search : undefined;
  const limit = Number(req.query.limit || 500);

  res.json(
    pmHealthStore.queryLogs({
      pmId,
      type,
      source,
      startDate,
      endDate,
      ack,
      search,
      limit
    })
  );
});

pmHealthRouter.post("/pm-health/scan", ...adminOnly, async (req: Request, res: Response) => {
  ensurePollerStarted();
  try {
    const body = req.body || {};
    const source = parseSourceParam(body.source);
    const resetAt = pmHealthStore.getResetAt();
    const sinceReset = Boolean(body.sinceReset && resetAt);
    const saveBeforeReset = Boolean(body.saveBeforeReset);

    let minStart: string;
    let hrStart: string;
    let displayStart: string;
    let endTimestamp: string;

    if (sinceReset && resetAt) {
      endTimestamp = formatWibNow(60_000);
      displayStart = resetAt;
      minStart = shiftWibTimestamp(resetAt, -5 * 60_000);
      hrStart = shiftWibTimestamp(resetAt, -2 * 3600_000);
    } else {
      const range = buildRangeTimestamps({
        hours: body.hours,
        startDate: body.startDate,
        endDate: body.endDate
      });
      minStart = range.startTimestamp;
      hrStart = range.startTimestamp;
      displayStart = range.startTimestamp;
      endTimestamp = range.endTimestamp;
    }
    const pmId = typeof body.pmId === "string" && body.pmId && body.pmId !== "all" ? body.pmId : undefined;

    const fetchScanRows = (table: SourceTable, startTimestamp: string) =>
      pmId
        ? fetchRawPmReadings({ table, startTimestamp, endTimestamp, pmId })
        : fetchCompactPmReadings({ table, startTimestamp, endTimestamp, sparklineSamples: 16 });

    const [minuteRows, hourlyRows] = await Promise.all([
      source === "electric_pm_telemetry"
        ? Promise.resolve([])
        : fetchScanRows("electric_pm_telemetry_minute", minStart),
      source === "electric_pm_telemetry_minute"
        ? Promise.resolve([])
        : fetchScanRows("electric_pm_telemetry", hrStart)
    ]);

    const detectedAtIso = new Date().toISOString();
    const detected: AnomalyEvent[] = [];

    const analyzeGrouped = (rows: typeof minuteRows, table: SourceTable) => {
      const byPm = new Map<string, typeof rows>();
      for (const r of rows) {
        const list = byPm.get(r.pm_id) || [];
        list.push(r);
        byPm.set(r.pm_id, list);
      }
      for (const [id, list] of byPm.entries()) {
        const { anomalies } = analyzeSinglePmSeries(id, table, list, detectedAtIso, {
          minAnomalyTimestamp: sinceReset ? resetAt : null
        });
        detected.push(...anomalies);
      }
    };

    analyzeGrouped(minuteRows, "electric_pm_telemetry_minute");
    analyzeGrouped(hourlyRows, "electric_pm_telemetry");

    detected.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
    const newlyLogged = pmHealthStore.upsertAnomalies(detected, {
      respectResetAt: !saveBeforeReset
    });
    lastPollAt = formatWibNow();

    if (newlyLogged.length > 0) {
      broadcastSse("anomaly", {
        anomalies: newlyLogged.slice(0, 20),
        newCount: newlyLogged.length,
        stats: pmHealthStore.getStats(),
        scannedAt: lastPollAt
      });
    }

    clearOverviewCache();
    res.json({
      ok: true,
      scannedAt: lastPollAt,
      range: { startTimestamp: displayStart, endTimestamp, source, pmId: pmId || "all", sinceReset, resetAt },
      minuteRowsScanned: minuteRows.length,
      hourlyRowsScanned: hourlyRows.length,
      detectedCount: detected.length,
      newlyLoggedCount: newlyLogged.length,
      anomalies: detected.slice(0, 500),
      logStats: pmHealthStore.getStats()
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Gagal memindai data historis" });
  }
});

pmHealthRouter.post("/pm-health/monitor/reset-baseline", ...adminOnly, (_req: Request, res: Response) => {
  const nowWib = formatWibNow();
  const { clearedCount, resetAt } = pmHealthStore.resetBaseline(nowWib);
  clearOverviewCache();
  const stats = pmHealthStore.getStats();
  broadcastSse("baseline_reset", { resetAt, clearedCount, stats });
  res.json({ ok: true, resetAt, clearedCount, stats });
});

pmHealthRouter.delete("/pm-health/monitor/reset-baseline", ...adminOnly, (_req: Request, res: Response) => {
  pmHealthStore.clearResetBaseline();
  clearOverviewCache();
  const stats = pmHealthStore.getStats();
  broadcastSse("baseline_reset", { resetAt: null, clearedCount: 0, stats });
  res.json({ ok: true, resetAt: null, stats });
});

pmHealthRouter.post("/pm-health/logs/:id/ack", ...adminOnly, (req: Request, res: Response) => {
  const id = decodeURIComponent(String(req.params.id || ""));
  const updated = pmHealthStore.acknowledge(id);
  if (!updated) {
    res.status(404).json({ error: "Log tidak ditemukan" });
    return;
  }
  res.json({ ok: true, log: updated, stats: pmHealthStore.getStats() });
});

pmHealthRouter.post("/pm-health/logs/ack-all", ...adminOnly, (_req: Request, res: Response) => {
  const updatedCount = pmHealthStore.acknowledgeAll();
  res.json({ ok: true, updatedCount, stats: pmHealthStore.getStats() });
});

pmHealthRouter.post("/pm-health/logs/read-all", ...adminOnly, (_req: Request, res: Response) => {
  const updatedCount = pmHealthStore.markAllRead();
  res.json({ ok: true, updatedCount, stats: pmHealthStore.getStats() });
});

pmHealthRouter.delete("/pm-health/logs", ...adminOnly, (_req: Request, res: Response) => {
  const nowWib = formatWibNow();
  const { clearedCount, resetAt } = pmHealthStore.resetBaseline(nowWib);
  const stats = pmHealthStore.getStats();
  broadcastSse("baseline_reset", { resetAt, clearedCount, stats });
  res.json({ ok: true, clearedCount, resetAt, stats });
});

// ─── PM Verification Checklist (eWON, Endpoint, Panel LCD) — Strictly Local JSON ───
const CHECKLIST_UNLOCK_TTL_SECONDS = 15 * 60; // 15 minutes active edit session

/**
 * Middleware enforcing password-verified unlock token before mutating PM verification checklist.
 * Returns HTTP 423 (Locked) — never 401 — so frontend does not terminate user session.
 */
function requireChecklistUnlock(req: Request, res: Response, next: NextFunction) {
  const headerToken = req.headers["x-checklist-unlock-token"];
  const rawToken =
    typeof headerToken === "string"
      ? headerToken.trim()
      : Array.isArray(headerToken)
      ? String(headerToken[0] || "").trim()
      : typeof req.body?.unlockToken === "string"
      ? req.body.unlockToken.trim()
      : "";

  if (!rawToken) {
    res.status(423).json({
      ok: false,
      code: "CHECKLIST_LOCKED",
      error: "Checklist terkunci. Buka kunci dengan password akun Anda terlebih dahulu."
    });
    return;
  }

  try {
    const decoded = jwt.verify(rawToken, env.jwtSecret) as jwt.JwtPayload & {
      type?: string;
      sub?: string;
    };
    const currentUserId = String(req.user?.id || "");
    if (decoded?.type !== "pm_checklist_unlock" || !currentUserId || String(decoded.sub || "") !== currentUserId) {
      res.status(423).json({
        ok: false,
        code: "CHECKLIST_LOCKED",
        error: "Sesi buka kunci tidak valid untuk akun ini. Silakan buka kunci ulang."
      });
      return;
    }
    next();
  } catch {
    res.status(423).json({
      ok: false,
      code: "CHECKLIST_LOCKED",
      error: "Sesi buka kunci telah berakhir. Masukkan password akun Anda kembali untuk mengedit."
    });
  }
}

pmHealthRouter.post("/pm-health/checklist/unlock", ...adminOnly, async (req: Request, res: Response) => {
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (!password) {
    res.status(400).json({ ok: false, error: "Password akun wajib diisi." });
    return;
  }

  const userId = String(req.user?.id || "").trim();
  if (!userId) {
    res.status(403).json({ ok: false, error: "Identitas akun tidak ditemukan." });
    return;
  }

  try {
    const pool = getPostgresPool();
    const pgRes = await pool.query(
      `
      SELECT id, username, name, email, password_hash, status
      FROM users
      WHERE id::text = $1 OR LOWER(username) = LOWER($1) OR LOWER(email) = LOWER($1)
      LIMIT 1
      `,
      [userId]
    );

    const user = pgRes.rows[0];
    if (!user) {
      res.status(403).json({ ok: false, error: "Akun tidak ditemukan di sistem." });
      return;
    }
    if (user.status === "disabled") {
      res.status(403).json({ ok: false, error: "Akun sedang dinonaktifkan." });
      return;
    }
    if (!user.password_hash) {
      res.status(403).json({ ok: false, error: "Akun ini belum memiliki password lokal." });
      return;
    }

    const match = await bcrypt.compare(password, user.password_hash);
    if (!match) {
      // Return 403 (NOT 401) so frontend api.client does not clear auth session / redirect to /login
      res.status(403).json({ ok: false, error: "Password akun salah. Silakan periksa kembali." });
      return;
    }

    const unlockToken = jwt.sign(
      {
        sub: userId,
        type: "pm_checklist_unlock",
        name: user.name || req.user?.name || "Admin"
      },
      env.jwtSecret,
      { expiresIn: CHECKLIST_UNLOCK_TTL_SECONDS }
    );
    const expiresAt = Date.now() + CHECKLIST_UNLOCK_TTL_SECONDS * 1000;

    res.json({
      ok: true,
      unlockToken,
      expiresAt,
      expiresInSeconds: CHECKLIST_UNLOCK_TTL_SECONDS,
      unlockedBy: user.name || req.user?.name || "Admin"
    });
  } catch (err: any) {
    logger.warn(`[PM-Health] Checklist unlock verification error: ${err?.message || err}`);
    res.status(500).json({ ok: false, error: "Gagal memverifikasi password akun." });
  }
});

pmHealthRouter.get("/pm-health/checklist", ...adminOnly, async (_req: Request, res: Response) => {
  const catalog = await ensureDynamicPmCatalogLoaded();
  res.json({
    ok: true,
    items: pmHealthStore.getAllChecklist(),
    catalog
  });
});

pmHealthRouter.patch("/pm-health/checklist/:pmId", ...adminOnly, requireChecklistUnlock, (req: Request, res: Response) => {
  const pmId = decodeURIComponent(String(req.params.pmId || "")).trim().toUpperCase();
  if (!pmId) {
    res.status(400).json({ error: "pmId wajib diisi" });
    return;
  }
  const body = req.body || {};
  const patch: PmChecklistPatch = {};
  if (typeof body.ewonChecked === "boolean") patch.ewonChecked = body.ewonChecked;
  if (typeof body.endpointChecked === "boolean") patch.endpointChecked = body.endpointChecked;
  if (typeof body.panelLcdChecked === "boolean") patch.panelLcdChecked = body.panelLcdChecked;
  if (typeof body.notes === "string") patch.notes = body.notes;

  const actor = req.user?.name || req.user?.id || "Admin";
  const nowWib = formatWibNow();
  const item = pmHealthStore.upsertChecklistItem(pmId, patch, actor, nowWib);
  broadcastSse("checklist_updated", { pmId, item });
  res.json({ ok: true, item });
});

pmHealthRouter.delete("/pm-health/checklist/:pmId", ...adminOnly, requireChecklistUnlock, (req: Request, res: Response) => {
  const pmId = decodeURIComponent(String(req.params.pmId || "")).trim().toUpperCase();
  if (!pmId) {
    res.status(400).json({ error: "pmId wajib diisi" });
    return;
  }
  const result = pmHealthStore.resetChecklist(pmId);
  broadcastSse("checklist_updated", { pmId, item: result.item });
  res.json({ ok: true, clearedCount: result.clearedCount, item: result.item });
});

pmHealthRouter.delete("/pm-health/checklist", ...adminOnly, requireChecklistUnlock, (_req: Request, res: Response) => {
  const result = pmHealthStore.resetChecklist();
  broadcastSse("checklist_reset", { clearedCount: result.clearedCount });
  res.json({ ok: true, clearedCount: result.clearedCount });
});

// ─── Multi-Image PM Parameter Crosscheck (eWON / Endpoint / Panel LCD) ───
function toCrosscheckSummary(
  record: ReturnType<typeof pmCrosscheckStore.getRecord>,
  report: ReturnType<typeof computeCrosscheckReport>
): PmCrosscheckSummaryItem {
  return {
    pmId: record.pmId,
    imageCount: record.images.length,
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
    lastAnalyzedAt: record.lastAnalyzedAt
  };
}

pmHealthRouter.get("/pm-health/crosscheck", ...adminOnly, async (_req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  await pmCrosscheckStore.ensureHydratedFromMongo();
  res.json({
    ok: true,
    summaries: pmCrosscheckStore.listSummaries(),
    paramSpecs: CROSSCHECK_PARAM_SPECS,
    aiConfig: await getCrosscheckAiConfigStatus()
  });
});

pmHealthRouter.get("/pm-health/crosscheck/ai-config", ...adminOnly, async (_req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  res.json({
    ok: true,
    ...(await getCrosscheckAiConfigStatus())
  });
});

pmHealthRouter.put("/pm-health/crosscheck/ai-config", ...adminOnly, async (req: Request, res: Response) => {
  try {
    const actor = req.user?.name || req.user?.id || "Admin";
    const rawKey = typeof req.body?.geminiApiKey === "string" ? req.body.geminiApiKey : null;
    const status = await saveCrosscheckAiApiKey(rawKey, actor, formatWibNow());
    res.json({ ok: true, ...status });
  } catch (err: any) {
    res.status(400).json({ ok: false, error: err?.message || "Gagal menyimpan Gemini API Key." });
  }
});

pmHealthRouter.get("/pm-health/crosscheck/:pmId", ...adminOnly, async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  const pmId = decodeURIComponent(String(req.params.pmId || "")).trim().toUpperCase();
  if (!pmId) {
    res.status(400).json({ ok: false, error: "pmId wajib diisi." });
    return;
  }
  await pmCrosscheckStore.ensureHydratedFromMongo();
  const record = pmCrosscheckStore.getRecord(pmId);
  const report = computeCrosscheckReport(record);
  res.json({
    ok: true,
    pm: resolvePmMeta(pmId),
    record,
    report,
    paramSpecs: CROSSCHECK_PARAM_SPECS,
    aiConfig: await getCrosscheckAiConfigStatus()
  });
});

pmHealthRouter.post("/pm-health/crosscheck/:pmId/images", ...adminOnly, (req: Request, res: Response) => {
  const pmId = decodeURIComponent(String(req.params.pmId || "")).trim().toUpperCase();
  if (!pmId) {
    res.status(400).json({ ok: false, error: "pmId wajib diisi." });
    return;
  }
  try {
    const actor = req.user?.name || req.user?.id || "Admin";
    const nowWib = formatWibNow();
    const body = req.body || {};

    const items: Array<{ dataUrl: string; fileName: string; source: CrosscheckSourceTag; caption?: string }> =
      Array.isArray(body.images)
        ? body.images
        : [
            {
              dataUrl: String(body.dataUrl || ""),
              fileName: String(body.fileName || "image.jpg"),
              source: (body.source || "auto") as CrosscheckSourceTag,
              caption: typeof body.caption === "string" ? body.caption : ""
            }
          ];

    if (items.length === 0) {
      res.status(400).json({ ok: false, error: "Minimal 1 gambar harus dikirim." });
      return;
    }

    const added: ReturnType<typeof pmCrosscheckStore.addImage>["added"][] = [];
    let latestRecord = pmCrosscheckStore.getRecord(pmId);
    for (const imgInput of items) {
      const result = pmCrosscheckStore.addImage(
        pmId,
        {
          dataUrl: String(imgInput.dataUrl || ""),
          fileName: String(imgInput.fileName || "image.jpg"),
          source: (imgInput.source || "auto") as CrosscheckSourceTag,
          caption: typeof imgInput.caption === "string" ? imgInput.caption : ""
        },
        actor,
        nowWib
      );
      added.push(result.added);
      latestRecord = result.record;
    }

    const report = computeCrosscheckReport(latestRecord);
    const summary = toCrosscheckSummary(latestRecord, report);
    broadcastSse("crosscheck_updated", { pmId: latestRecord.pmId, summary });

    res.json({
      ok: true,
      added,
      record: latestRecord,
      report
    });
  } catch (err: any) {
    res.status(400).json({ ok: false, error: err?.message || "Gagal mengunggah gambar crosscheck." });
  }
});

pmHealthRouter.get(
  "/pm-health/crosscheck/:pmId/images/:imageId",
  attachQueryTokenToHeader,
  ...adminOnly,
  async (req: Request, res: Response) => {
    const pmId = decodeURIComponent(String(req.params.pmId || "")).trim().toUpperCase();
    const imageId = decodeURIComponent(String(req.params.imageId || "")).trim();
    if (!pmId || !imageId) {
      res.status(400).json({ ok: false, error: "Parameter tidak lengkap." });
      return;
    }
    const file = await pmCrosscheckStore.getImageFileAsync(pmId, imageId);
    if (!file) {
      res.status(404).json({ ok: false, error: "Gambar tidak ditemukan." });
      return;
    }
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.setHeader("Content-Type", file.mimeType);
    res.sendFile(file.filePath);
  }
);

pmHealthRouter.patch("/pm-health/crosscheck/:pmId/images/:imageId", ...adminOnly, (req: Request, res: Response) => {
  const pmId = decodeURIComponent(String(req.params.pmId || "")).trim().toUpperCase();
  const imageId = decodeURIComponent(String(req.params.imageId || "")).trim();
  const body = req.body || {};
  const record = pmCrosscheckStore.updateImageMeta(
    pmId,
    imageId,
    {
      source: body.source as CrosscheckSourceTag | undefined,
      caption: typeof body.caption === "string" ? body.caption : undefined
    },
    formatWibNow()
  );
  if (!record) {
    res.status(404).json({ ok: false, error: "Gambar crosscheck tidak ditemukan." });
    return;
  }
  const report = computeCrosscheckReport(record);
  broadcastSse("crosscheck_updated", { pmId: record.pmId, summary: toCrosscheckSummary(record, report) });
  res.json({ ok: true, record, report });
});

pmHealthRouter.delete("/pm-health/crosscheck/:pmId/images/:imageId", ...adminOnly, (req: Request, res: Response) => {
  const pmId = decodeURIComponent(String(req.params.pmId || "")).trim().toUpperCase();
  const imageId = decodeURIComponent(String(req.params.imageId || "")).trim();
  const record = pmCrosscheckStore.deleteImage(pmId, imageId, formatWibNow());
  if (!record) {
    res.status(404).json({ ok: false, error: "Gambar crosscheck tidak ditemukan." });
    return;
  }
  const report = computeCrosscheckReport(record);
  broadcastSse("crosscheck_updated", { pmId: record.pmId, summary: toCrosscheckSummary(record, report) });
  res.json({ ok: true, record, report });
});

function extractNumericParamsFromLiveRecord(rec: ElectricPmRecord): Record<string, number | null> {
  const keys = [
    "status",
    "volt_ab",
    "volt_bc",
    "volt_ca",
    "volt_ll",
    "volt_an",
    "volt_bn",
    "volt_cn",
    "volt_ln",
    "current_a",
    "current_b",
    "current_c",
    "frequency",
    "active_power_total",
    "reactive_power_total",
    "apparent_power_total",
    "power_factor",
    "voltage_unbalance",
    "current_unbalance",
    "thd_volt_a",
    "thd_volt_b",
    "thd_volt_c",
    "thd_current_a",
    "thd_current_b",
    "thd_current_c",
    "active_energy",
    "kvarh",
    "kvah"
  ] as const;

  const values: Record<string, number | null> = {};
  for (const k of keys) {
    const v = (rec as any)[k];
    if (k === "status") {
      if (typeof v === "boolean") values[k] = v ? 1 : 0;
      else if (typeof v === "number" && Number.isFinite(v)) values[k] = v ? 1 : 0;
      else values[k] = null;
      continue;
    }
    if (typeof v === "number" && Number.isFinite(v)) {
      values[k] = v;
    } else if (v === null) {
      values[k] = null;
    }
  }
  return values;
}

pmHealthRouter.post("/pm-health/crosscheck/:pmId/live-endpoint", ...adminOnly, async (req: Request, res: Response) => {
  const pmId = decodeURIComponent(String(req.params.pmId || "")).trim().toUpperCase();
  if (!pmId) {
    res.status(400).json({ ok: false, error: "pmId wajib diisi." });
    return;
  }
  try {
    const nowWib = formatWibNow();
    const targetTimestamp =
      typeof req.body?.targetTimestamp === "string" && req.body.targetTimestamp.trim()
        ? req.body.targetTimestamp.trim()
        : null;

    let values: Record<string, number | null> = {};
    let rawTexts: Record<string, string> | undefined;
    let rawTotalKeyCount: number | null = null;
    let tStamp: string | null = null;
    let sourceOrigin: CrosscheckLiveEndpointOrigin = "db_minute_latest";
    let sourceLabel = "Database Telemetry Menit";

    // If user explicitly requests historical timestamp matching the photo time, query DB minute table closest to that time
    if (targetTimestamp) {
      const hist = await fetchLatestFullPmParams(pmId, targetTimestamp);
      values = hist.values;
      tStamp = hist.tStamp;
      sourceOrigin = "db_minute_at_time";
      sourceLabel = `Endpoint Historis (~${targetTimestamp.slice(11, 16)} WIB)`;
    } else {
      // Priority 1 & 2: Pull TRUE real-time raw value directly from WebDev HTTP Endpoint right at this second (or 1s live cache)
      const meta = resolvePmMeta(pmId);
      const liveHttp = await fetchLivePmEndpointSnapshot(pmId, meta.groupId);
      if (liveHttp) {
        values =
          liveHttp.rawValues && Object.keys(liveHttp.rawValues).length > 0
            ? liveHttp.rawValues
            : extractNumericParamsFromLiveRecord(liveHttp.record);
        rawTexts = liveHttp.rawTexts;
        rawTotalKeyCount = liveHttp.rawTotalKeyCount ?? null;
        tStamp = nowWib;
        sourceOrigin = liveHttp.origin;
        sourceLabel =
          liveHttp.origin === "live_endpoint_http"
            ? `Endpoint Live (${liveHttp.endpointName})`
            : `Endpoint Live Cache (${liveHttp.endpointName})`;
      }

      // Priority 3: Fallback to read-only PostgreSQL minute telemetry if direct HTTP endpoint is unreachable
      if (Object.keys(values).length === 0) {
        const fallback = await fetchLatestFullPmParams(pmId);
        values = fallback.values;
        tStamp = fallback.tStamp;
        sourceOrigin = "db_minute_latest";
        sourceLabel = "Database Telemetry Menit";
      }
    }

    const capturedCount = Object.keys(values).length;
    const validCount = Object.values(values).filter((v) => typeof v === "number" && Number.isFinite(v)).length;
    const nullCount = Object.values(values).filter((v) => v === null).length;
    if (capturedCount === 0) {
      res.status(404).json({
        ok: false,
        error: targetTimestamp
          ? `Tidak ditemukan data Endpoint untuk ${pmId} di sekitar waktu ${targetTimestamp} WIB (±15 menit).`
          : `Data Endpoint untuk ${pmId} belum tersedia baik dari Live Endpoint maupun database SCADA.`
      });
      return;
    }

    const record = pmCrosscheckStore.setLiveEndpointSnapshot(pmId, tStamp, values, nowWib, {
      sourceOrigin,
      sourceLabel,
      rawTexts,
      rawTotalKeyCount
    });
    const report = computeCrosscheckReport(record);
    broadcastSse("crosscheck_updated", { pmId: record.pmId, summary: toCrosscheckSummary(record, report) });
    res.json({
      ok: true,
      capturedCount,
      validCount,
      nullCount,
      rawTotalKeyCount,
      tStamp,
      sourceOrigin,
      sourceLabel,
      record,
      report
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Gagal mengambil value dari Endpoint." });
  }
});

pmHealthRouter.patch("/pm-health/crosscheck/:pmId/settings", ...adminOnly, (req: Request, res: Response) => {
  const pmId = decodeURIComponent(String(req.params.pmId || "")).trim().toUpperCase();
  if (!pmId) {
    res.status(400).json({ ok: false, error: "pmId wajib diisi." });
    return;
  }
  const mode = req.body?.toleranceMode as CrosscheckToleranceMode;
  if (mode !== "strict" && mode !== "normal" && mode !== "relaxed") {
    res.status(400).json({ ok: false, error: "toleranceMode harus strict, normal, atau relaxed." });
    return;
  }
  const record = pmCrosscheckStore.setToleranceMode(pmId, mode, formatWibNow());
  const report = computeCrosscheckReport(record);
  broadcastSse("crosscheck_updated", { pmId: record.pmId, summary: toCrosscheckSummary(record, report) });
  res.json({ ok: true, record, report });
});

pmHealthRouter.delete("/pm-health/crosscheck/:pmId/live-endpoint", ...adminOnly, (req: Request, res: Response) => {
  const pmId = decodeURIComponent(String(req.params.pmId || "")).trim().toUpperCase();
  if (!pmId) {
    res.status(400).json({ ok: false, error: "pmId wajib diisi." });
    return;
  }
  const record = pmCrosscheckStore.clearLiveEndpointSnapshot(pmId, formatWibNow());
  const report = computeCrosscheckReport(record);
  broadcastSse("crosscheck_updated", { pmId: record.pmId, summary: toCrosscheckSummary(record, report) });
  res.json({ ok: true, record, report });
});

pmHealthRouter.post("/pm-health/crosscheck/:pmId/analyze", ...adminOnly, async (req: Request, res: Response) => {
  const pmId = decodeURIComponent(String(req.params.pmId || "")).trim().toUpperCase();
  if (!pmId) {
    res.status(400).json({ ok: false, error: "pmId wajib diisi." });
    return;
  }
  try {
    const actor = req.user?.name || req.user?.id || "Admin";
    const forceReanalyze = Boolean(req.body?.forceReanalyze);
    const isAsync = Boolean(req.body?.async);
    const imageIds = Array.isArray(req.body?.imageIds)
      ? req.body.imageIds.map((x: unknown) => String(x || "").trim()).filter(Boolean)
      : undefined;

    if (isAsync) {
      const started = await pmCrosscheckStore.startAnalyzeJob(pmId, {
        forceReanalyze,
        imageIds,
        actor,
        nowWib: formatWibNow(),
        nowWibProvider: formatWibNow,
        onUpdate: (record, report) => {
          broadcastSse("crosscheck_updated", {
            pmId: record.pmId,
            summary: toCrosscheckSummary(record, report)
          });
        }
      });
      res.status(202).json({
        ok: true,
        async: true,
        job: started.job,
        record: started.record,
        report: started.report
      });
      return;
    }

    const result = await pmCrosscheckStore.analyzePmImages(pmId, {
      forceReanalyze,
      imageIds,
      actor,
      nowWib: formatWibNow()
    });
    broadcastSse("crosscheck_updated", {
      pmId: result.record.pmId,
      summary: toCrosscheckSummary(result.record, result.report)
    });
    res.json({
      ok: true,
      analyzedImageCount: result.analyzedImageCount,
      record: result.record,
      report: result.report
    });
  } catch (err: any) {
    logger.warn(`[PM-Crosscheck] Analyze failed for ${pmId}: ${err?.message || err}`);
    res.status(500).json({ ok: false, error: err?.message || "Gagal menganalisis gambar crosscheck." });
  }
});

pmHealthRouter.get("/pm-health/crosscheck/:pmId/analyze-status", ...adminOnly, async (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  const pmId = decodeURIComponent(String(req.params.pmId || "")).trim().toUpperCase();
  if (!pmId) {
    res.status(400).json({ ok: false, error: "pmId wajib diisi." });
    return;
  }
  try {
    const jobId = typeof req.query.jobId === "string" ? req.query.jobId.trim() : null;
    const status = await pmCrosscheckStore.getAnalyzeJobStatus(pmId, jobId);
    res.json({
      ok: true,
      job: status.job,
      record: status.record,
      report: status.report
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Gagal mengambil status analisis AI." });
  }
});

pmHealthRouter.patch("/pm-health/crosscheck/:pmId/override", ...adminOnly, (req: Request, res: Response) => {
  const pmId = decodeURIComponent(String(req.params.pmId || "")).trim().toUpperCase();
  const body = req.body || {};
  const source = body.source as CrosscheckSource;
  const paramKey = body.key as CrosscheckParamKey;

  if (source !== "ewon" && source !== "endpoint" && source !== "panel_lcd") {
    res.status(400).json({ ok: false, error: "Sumber override harus ewon, endpoint, atau panel_lcd." });
    return;
  }
  if (!paramKey || typeof paramKey !== "string") {
    res.status(400).json({ ok: false, error: "Key parameter wajib diisi." });
    return;
  }

  const rawVal = body.value;
  const numericVal = rawVal === null || rawVal === "" || rawVal === undefined ? null : Number(rawVal);
  if (numericVal !== null && !Number.isFinite(numericVal)) {
    res.status(400).json({ ok: false, error: "Nilai parameter harus berupa angka valid." });
    return;
  }

  try {
    const record = pmCrosscheckStore.setManualOverride(pmId, source, paramKey, numericVal, formatWibNow());
    const report = computeCrosscheckReport(record);
    broadcastSse("crosscheck_updated", { pmId: record.pmId, summary: toCrosscheckSummary(record, report) });
    res.json({ ok: true, record, report });
  } catch (err: any) {
    res.status(400).json({ ok: false, error: err?.message || "Gagal menyimpan koreksi manual." });
  }
});

pmHealthRouter.delete("/pm-health/crosscheck/:pmId", ...adminOnly, (req: Request, res: Response) => {
  const pmId = decodeURIComponent(String(req.params.pmId || "")).trim().toUpperCase();
  if (!pmId) {
    res.status(400).json({ ok: false, error: "pmId wajib diisi." });
    return;
  }
  pmCrosscheckStore.clearPm(pmId);
  broadcastSse("crosscheck_updated", { pmId, cleared: true });
  res.json({ ok: true });
});

const RESERVED_DISCOVERY_TOKENS = new Set([
  "PM",
  "PM_UNKNOWN",
  "PM8000",
  "PM5500",
  "PM5560",
  "PM5500_WF1",
  "PM5500_WF2",
  "PM5560_WF1",
  "PM5560_WF2",
  "CUBICLE_PLN_PM8000",
  "FEEDER_WF1_PM5560",
  "FEEDER_WF2_PM5500"
]);

function extractCandidatePmIdsFromRawKey(rawKey: string): string[] {
  const cleaned = String(rawKey || "").replace(/PM(?:5500|5560|8000)(?:_WF[12])?_/gi, "");
  const out: string[] = [];
  const regex = /(?:^|[^A-Z0-9])PM_?(\d+[A-Z0-9]*)/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(cleaned)) !== null) {
    const token = normalizePmId(`PM${match[1]}`);
    if (token && !RESERVED_DISCOVERY_TOKENS.has(token)) {
      out.push(token);
    }
  }
  return out;
}

function collectDetectedFieldsForRecord(rec: ElectricPmRecord): string[] {
  const fieldPairs: Array<[string, unknown]> = [
    ["status", rec.status],
    ["volt_ab", rec.volt_ab],
    ["volt_bc", rec.volt_bc],
    ["volt_ca", rec.volt_ca],
    ["volt_ll", rec.volt_ll],
    ["volt_an", rec.volt_an],
    ["volt_bn", rec.volt_bn],
    ["volt_cn", rec.volt_cn],
    ["volt_ln", rec.volt_ln],
    ["current_a", rec.current_a],
    ["current_b", rec.current_b],
    ["current_c", rec.current_c],
    ["frequency", rec.frequency],
    ["active_power_total", rec.active_power_total],
    ["reactive_power_total", rec.reactive_power_total],
    ["apparent_power_total", rec.apparent_power_total],
    ["power_factor", rec.power_factor],
    ["voltage_unbalance", rec.voltage_unbalance],
    ["current_unbalance", rec.current_unbalance],
    ["thd_volt_a", rec.thd_volt_a],
    ["thd_volt_b", rec.thd_volt_b],
    ["thd_volt_c", rec.thd_volt_c],
    ["thd_current_a", rec.thd_current_a],
    ["thd_current_b", rec.thd_current_b],
    ["thd_current_c", rec.thd_current_c],
    ["active_energy", rec.active_energy],
    ["kvarh", rec.kvarh],
    ["kvah", rec.kvah]
  ];
  return fieldPairs
    .filter(([, val]) => val !== null && val !== undefined)
    .map(([name]) => name);
}

function mapAreaToCategory(area: string, explicitCategory?: string): { category: string; categoryLabel: string; department: string } {
  const cat = String(explicitCategory || "").trim().toLowerCase();
  const a = String(area || "").trim().toLowerCase();
  if (cat === "cooling_tower" || a.includes("cooling")) {
    return { category: "cooling_tower", categoryLabel: "Cooling Tower", department: "Utility" };
  }
  if (cat === "chiller" || a.includes("chiller")) {
    return { category: "chiller", categoryLabel: "Chiller", department: "HVAC" };
  }
  if (cat === "boiler" || a.includes("boiler")) {
    return { category: "boiler", categoryLabel: "Boiler", department: "Utility" };
  }
  if (cat === "compressed_air" || a.includes("compress")) {
    return { category: "compressed_air", categoryLabel: "Compressed Air", department: "Utility" };
  }
  if (cat === "hvac_wh" || a.includes("warehouse") || a.includes("penerangan") || a.includes("lighting")) {
    return { category: "hvac_wh", categoryLabel: "HVAC Warehouse & Penerangan", department: "HVAC" };
  }
  if (cat === "hvac_qc" || a.includes("hvac") || a.includes("qc")) {
    return { category: "hvac_qc", categoryLabel: "HVAC QC & Produksi", department: "HVAC" };
  }
  if (cat === "distribution" || a.includes("distribusi") || a.includes("water") || a.includes("panel")) {
    return { category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", department: "Utility" };
  }
  if (cat === "cubicles" || a.includes("incoming") || a.includes("cubicle")) {
    return { category: "cubicles", categoryLabel: "Incoming Cubicles", department: "Utility" };
  }
  return { category: cat || "custom", categoryLabel: area || "Kustom / Lainnya", department: "Utility" };
}

/**
 * Unified 3-API Discovery for Power Meter Monitoring (Master Onboarding Hub).
 * Simultaneously scans electric_ew21, electric_ew22, and electric_ew23 from Ignition
 * and surfaces every PM present in the live API payloads that is NOT yet registered in the system.
 */
pmHealthRouter.get("/pm-health/discover-new", ...adminOnly, async (_req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
  try {
    const catalog = await ensureDynamicPmCatalogLoaded(true);
    const registeredSet = new Set<string>(catalog.map((p) => normalizePmId(p.pmId)));
    const ts = getSyncedNow();

    const ewSnapshots = await discoverAllEwEndpointsRaw();
    const endpointsSummary: Array<{
      groupId: "ew21" | "ew22" | "ew23";
      endpoint: string;
      label: string;
      suggestedFactory: "Factory 1" | "Factory 2";
      reachable: boolean;
      source: string;
      totalInApi: number;
      registeredCount: number;
      newCount: number;
    }> = [];

    const unregisteredMap = new Map<
      string,
      {
        pmId: string;
        groupId: "ew21" | "ew22" | "ew23";
        endpoint: string;
        suggestedFactory: "Factory 1" | "Factory 2";
        status: boolean | null;
        activePowerKw: number | null;
        activeEnergyKwh: number | null;
        voltLl: number | null;
        currentAvg: number | null;
        powerFactor: number | null;
        frequency: number | null;
        detectedParamCount: number;
        detectedFields: string[];
      }
    >();

    for (const ep of ewSnapshots) {
      const detectedIdsInEp = new Set<string>();
      const parsedById = new Map<string, ElectricPmRecord>();

      if (ep.reachable && ep.raw) {
        const parsed = parseEwApi(ep.raw, ts, ep.groupId);
        for (const rec of parsed) {
          const normId = normalizePmId(rec.pm_id);
          if (!normId || RESERVED_DISCOVERY_TOKENS.has(normId)) continue;
          detectedIdsInEp.add(normId);
          parsedById.set(normId, { ...rec, pm_id: normId });
        }

        // Also inspect raw top-level keys/array items in case a new PM uses non-standard fields
        if (Array.isArray(ep.raw)) {
          for (const item of ep.raw) {
            if (!item || typeof item !== "object") continue;
            if (item.pm_id || item.pm) {
              const id = normalizePmId(String(item.pm_id || item.pm));
              if (id && !RESERVED_DISCOVERY_TOKENS.has(id)) detectedIdsInEp.add(id);
            }
            for (const k of Object.keys(item)) {
              for (const id of extractCandidatePmIdsFromRawKey(k)) {
                detectedIdsInEp.add(id);
              }
            }
          }
        } else if (typeof ep.raw === "object") {
          for (const [k, v] of Object.entries(ep.raw)) {
            for (const id of extractCandidatePmIdsFromRawKey(k)) {
              detectedIdsInEp.add(id);
            }
            if (v && typeof v === "object" && !Array.isArray(v)) {
              for (const subK of Object.keys(v)) {
                for (const id of extractCandidatePmIdsFromRawKey(subK)) {
                  detectedIdsInEp.add(id);
                }
              }
            }
          }
        }
      }

      let regCount = 0;
      let newCount = 0;

      for (const normId of detectedIdsInEp) {
        if (registeredSet.has(normId)) {
          regCount++;
          continue;
        }
        newCount++;
        if (unregisteredMap.has(normId)) continue;
        const rec = parsedById.get(normId);
        const currents = [rec?.current_a, rec?.current_b, rec?.current_c].filter(
          (v): v is number => typeof v === "number" && Number.isFinite(v)
        );
        const currentAvg =
          currents.length > 0
            ? Number((currents.reduce((a, b) => a + b, 0) / currents.length).toFixed(2))
            : null;
        const detectedFields = rec ? collectDetectedFieldsForRecord(rec) : [];
        const voltLl =
          rec?.volt_ll ??
          rec?.volt_ab ??
          rec?.volt_bc ??
          rec?.volt_ca ??
          null;

        unregisteredMap.set(normId, {
          pmId: normId,
          groupId: ep.groupId,
          endpoint: ep.endpoint,
          suggestedFactory: ep.suggestedFactory,
          status: rec?.status ?? null,
          activePowerKw: rec?.active_power_total ?? null,
          activeEnergyKwh: rec?.active_energy ?? null,
          voltLl,
          currentAvg,
          powerFactor: rec?.power_factor ?? null,
          frequency: rec?.frequency ?? null,
          detectedParamCount: detectedFields.length,
          detectedFields
        });
      }

      endpointsSummary.push({
        groupId: ep.groupId,
        endpoint: ep.endpoint,
        label: ep.label,
        suggestedFactory: ep.suggestedFactory,
        reachable: ep.reachable,
        source: ep.source,
        totalInApi: detectedIdsInEp.size,
        registeredCount: regCount,
        newCount
      });
    }

    const unregisteredPms = Array.from(unregisteredMap.values()).sort((a, b) => {
      const numA = parseInt(a.pmId.replace(/\D/g, "") || "99999", 10);
      const numB = parseInt(b.pmId.replace(/\D/g, "") || "99999", 10);
      if (numA !== numB) return numA - numB;
      return a.pmId.localeCompare(b.pmId);
    });

    res.json({
      ok: true,
      scannedAt: formatWibNow(),
      registeredCount: catalog.length,
      dynamicRegisteredPms: catalog.filter((p) => p.isDynamic),
      endpoints: endpointsSummary,
      unregisteredPms
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Gagal memindai 3 API Ignition Power Meter" });
  }
});

/**
 * Master Power Meter Onboarding endpoint (called from Power Meter Monitoring).
 * Registers new PM(s) into PostgreSQL master registry (`pm_registry`), writes the initial
 * WIB-aligned telemetry row into minute & hourly tables, starts live polling immediately,
 * and broadcasts registry updates to all connected clients.
 * Does NOT force-enable the PM on Per-Equipment / Sub-Distribution / Konsumsi Realtime —
 * those pages pick up the newly registered PM automatically in their "Tambah / Kelola PM" pickers.
 */
pmHealthRouter.post("/pm-health/register-pm", ...adminOnly, async (req: Request, res: Response) => {
  try {
    const rawList: any[] = Array.isArray(req.body?.pms)
      ? req.body.pms
      : [req.body || {}];

    if (rawList.length === 0) {
      res.status(400).json({ ok: false, error: "Minimal 1 Power Meter wajib dipilih." });
      return;
    }

    const catalog = await ensureDynamicPmCatalogLoaded(true);
    const existingIds = new Set(catalog.map((p) => normalizePmId(p.pmId)));
    const pool = getPostgresPool();
    const actor = req.user?.name || req.user?.id || "Admin";
    const ts = getSyncedNow();
    const minuteWibStr = formatMinuteString(ts);
    const hourWibStr = `${minuteWibStr.slice(0, 13)}:00:00`;

    // Cache live EW payloads per group so batch registration hits each Ignition API at most once
    const ewCache = new Map<string, ElectricPmRecord[]>();
    const getParsedForGroup = async (groupId: "ew21" | "ew22" | "ew23"): Promise<ElectricPmRecord[]> => {
      if (ewCache.has(groupId)) return ewCache.get(groupId)!;
      const { raw } = await fetchEwEndpointRaw(groupId);
      const parsed = raw ? parseEwApi(raw, ts, groupId) : [];
      ewCache.set(groupId, parsed);
      return parsed;
    };

    const registered: any[] = [];
    const errors: Array<{ pmId: string; error: string }> = [];
    const initialLiveRecords: ElectricPmRecord[] = [];

    for (const item of rawList) {
      const pmId = normalizePmId(String(item.pmId || item.pm_id || ""));
      const name = String(item.name || item.label || "").trim();
      const rawGroup = String(item.groupId || item.group_id || "").trim().toLowerCase();
      const groupId: "ew21" | "ew22" | "ew23" =
        rawGroup === "ew21" || rawGroup === "ew22" || rawGroup === "ew23"
          ? rawGroup
          : String(item.factory || "").toLowerCase().includes("1")
            ? "ew21"
            : "ew22";

      if (!pmId || RESERVED_DISCOVERY_TOKENS.has(pmId)) {
        errors.push({ pmId: pmId || "-", error: "PM ID tidak valid." });
        continue;
      }
      if (!name) {
        errors.push({ pmId, error: `Nama peralatan untuk ${pmId} wajib diisi.` });
        continue;
      }
      if (existingIds.has(pmId)) {
        errors.push({ pmId, error: `Power Meter ${pmId} sudah terdaftar di sistem.` });
        continue;
      }

      const rawFactory = String(item.factory || "").trim();
      const factory: "Factory 1" | "Factory 2" | "Incoming PLN" | "Lainnya" =
        rawFactory === "Factory 1" || rawFactory === "Factory 2" || rawFactory === "Incoming PLN" || rawFactory === "Lainnya"
          ? rawFactory
          : groupId === "ew21"
            ? "Factory 1"
            : "Factory 2";
      const area = String(item.area || "Lainnya").trim() || "Lainnya";
      const model = String(item.model || "Power Meter").trim() || "Power Meter";
      const { category, categoryLabel, department: inferredDept } = mapAreaToCategory(area, item.category);
      const department = String(item.department || inferredDept || "Utility").trim();
      const endpointUrl = `electric_${groupId}`;
      const registeredAt = new Date().toISOString();

      const registryValue = {
        pm_id: pmId,
        pmId,
        json_key: pmId,
        name,
        model,
        factory,
        group_id: groupId,
        groupId,
        area,
        category,
        categoryLabel,
        department,
        endpoint_url: endpointUrl,
        is_new_pm: true,
        registered_at: registeredAt,
        registered_by: actor
      };

      // 1. Persist into PostgreSQL Master PM Registry (`electricity_config` config_type = 'pm_registry')
      await pool.query(
        `INSERT INTO electricity_config (config_type, config_key, label, value, sort_order, enabled, updated_at)
         VALUES ('pm_registry', $1, $2, $3, 999, true, NOW())
         ON CONFLICT (config_type, config_key)
         DO UPDATE SET label = EXCLUDED.label, value = EXCLUDED.value, enabled = true, updated_at = NOW()`,
        [pmId.toLowerCase(), name, JSON.stringify(registryValue)]
      );

      // 2. Immediately update in-memory catalog so scheduler, PM Monitor, and DB queries recognize it
      const meta = {
        pmId,
        name,
        factory,
        groupId,
        area,
        model,
        category,
        department,
        endpointUrl,
        isDynamic: true,
        registeredAt
      };
      registerDynamicPmInMemory(meta);
      existingIds.add(pmId);

      // 3. Extract live 28-parameter snapshot from Ignition API & write initial WIB-aligned rows to PostgreSQL
      const parsedGroup = await getParsedForGroup(groupId);
      const liveRec = parsedGroup.find((r) => normalizePmId(r.pm_id) === pmId);
      const initialRec: ElectricPmRecord = liveRec
        ? { ...liveRec, pm_id: pmId, group_id: groupId, t_stamp: ts }
        : {
            t_stamp: ts,
            group_id: groupId,
            pm_id: pmId,
            status: null,
            volt_ab: null,
            volt_bc: null,
            volt_ca: null,
            volt_ll: null,
            volt_an: null,
            volt_bn: null,
            volt_cn: null,
            volt_ln: null,
            current_a: null,
            current_b: null,
            current_c: null,
            frequency: null,
            active_power_total: null,
            reactive_power_total: null,
            apparent_power_total: null,
            power_factor: null,
            voltage_unbalance: null,
            current_unbalance: null,
            thd_volt_a: null,
            thd_volt_b: null,
            thd_volt_c: null,
            thd_current_a: null,
            thd_current_b: null,
            thd_current_c: null,
            active_energy: null,
            kvarh: null,
            kvah: null
          };

      if (liveRec && hasAnyNumericLiveValue(initialRec)) {
        initialLiveRecords.push(initialRec);
        const telemetryParams = [
          minuteWibStr,
          groupId,
          pmId,
          initialRec.status,
          initialRec.volt_ab,
          initialRec.volt_bc,
          initialRec.volt_ca,
          initialRec.volt_ll,
          initialRec.volt_an ?? null,
          initialRec.volt_bn ?? null,
          initialRec.volt_cn ?? null,
          initialRec.volt_ln ?? null,
          initialRec.current_a,
          initialRec.current_b,
          initialRec.current_c,
          initialRec.frequency,
          initialRec.active_power_total,
          initialRec.reactive_power_total,
          initialRec.apparent_power_total,
          initialRec.power_factor,
          initialRec.voltage_unbalance,
          initialRec.current_unbalance,
          initialRec.thd_volt_a,
          initialRec.thd_volt_b,
          initialRec.thd_volt_c,
          initialRec.thd_current_a,
          initialRec.thd_current_b,
          initialRec.thd_current_c,
          initialRec.active_energy,
          initialRec.kvarh ?? null,
          initialRec.kvah ?? null
        ];
        try {
          await pool.query(
            `INSERT INTO electric_pm_telemetry_minute (
              t_stamp, group_id, pm_id, status, volt_ab, volt_bc, volt_ca, volt_ll,
              volt_an, volt_bn, volt_cn, volt_ln,
              current_a, current_b, current_c, frequency, active_power_total,
              reactive_power_total, apparent_power_total, power_factor,
              voltage_unbalance, current_unbalance, thd_volt_a, thd_volt_b, thd_volt_c,
              thd_current_a, thd_current_b, thd_current_c, active_energy, kvarh, kvah
            ) VALUES (
              $1::timestamp, $2, $3, $4, $5, $6, $7, $8,
              $9, $10, $11, $12,
              $13, $14, $15, $16, $17,
              $18, $19, $20,
              $21, $22, $23, $24, $25,
              $26, $27, $28, $29, $30, $31
            )
            ON CONFLICT (t_stamp, pm_id) DO UPDATE SET
              group_id = EXCLUDED.group_id,
              status = EXCLUDED.status,
              volt_ab = EXCLUDED.volt_ab, volt_bc = EXCLUDED.volt_bc, volt_ca = EXCLUDED.volt_ca, volt_ll = EXCLUDED.volt_ll,
              volt_an = EXCLUDED.volt_an, volt_bn = EXCLUDED.volt_bn, volt_cn = EXCLUDED.volt_cn, volt_ln = EXCLUDED.volt_ln,
              current_a = EXCLUDED.current_a, current_b = EXCLUDED.current_b, current_c = EXCLUDED.current_c,
              frequency = EXCLUDED.frequency,
              active_power_total = EXCLUDED.active_power_total,
              reactive_power_total = EXCLUDED.reactive_power_total,
              apparent_power_total = EXCLUDED.apparent_power_total,
              power_factor = EXCLUDED.power_factor,
              voltage_unbalance = EXCLUDED.voltage_unbalance,
              current_unbalance = EXCLUDED.current_unbalance,
              thd_volt_a = EXCLUDED.thd_volt_a, thd_volt_b = EXCLUDED.thd_volt_b, thd_volt_c = EXCLUDED.thd_volt_c,
              thd_current_a = EXCLUDED.thd_current_a, thd_current_b = EXCLUDED.thd_current_b, thd_current_c = EXCLUDED.thd_current_c,
              active_energy = EXCLUDED.active_energy, kvarh = EXCLUDED.kvarh, kvah = EXCLUDED.kvah`,
            telemetryParams
          );

          const hourlyParams = [...telemetryParams];
          hourlyParams[0] = hourWibStr;
          await pool.query(
            `INSERT INTO electric_pm_telemetry (
              t_stamp, group_id, pm_id, status, volt_ab, volt_bc, volt_ca, volt_ll,
              volt_an, volt_bn, volt_cn, volt_ln,
              current_a, current_b, current_c, frequency, active_power_total,
              reactive_power_total, apparent_power_total, power_factor,
              voltage_unbalance, current_unbalance, thd_volt_a, thd_volt_b, thd_volt_c,
              thd_current_a, thd_current_b, thd_current_c, active_energy, kvarh, kvah
            ) VALUES (
              $1::timestamp, $2, $3, $4, $5, $6, $7, $8,
              $9, $10, $11, $12,
              $13, $14, $15, $16, $17,
              $18, $19, $20,
              $21, $22, $23, $24, $25,
              $26, $27, $28, $29, $30, $31
            )
            ON CONFLICT (t_stamp, pm_id) DO NOTHING`,
            hourlyParams
          );
        } catch (insertErr: any) {
          logger.warn(`[PM-Health] Initial telemetry write warning for ${pmId}: ${insertErr?.message || insertErr}`);
        }
      }

      registered.push({
        ...meta,
        initialActivePowerKw: initialRec.active_power_total,
        initialActiveEnergyKwh: initialRec.active_energy,
        initialTelemetryWritten: Boolean(liveRec && hasAnyNumericLiveValue(initialRec))
      });
    }

    if (registered.length === 0) {
      res.status(errors.some((e) => e.error.includes("sudah terdaftar")) ? 409 : 400).json({
        ok: false,
        error: errors[0]?.error || "Tidak ada Power Meter yang berhasil didaftarkan.",
        errors
      });
      return;
    }

    if (initialLiveRecords.length > 0) {
      updateLatestPmRecords(initialLiveRecords);
    }

    await refreshDynamicCustomPmSources();
    clearOverviewCache();
    liveDbFallbackCache = null;
    try {
      clearElectricityAnalyticsCache();
    } catch {}

    const updatedCatalog = getAllCatalogPms();
    broadcastSse("pm_registry_updated", {
      registered,
      totalPms: updatedCatalog.length,
      updatedAt: formatWibNow()
    });

    const io = getSocketServer();
    if (io) {
      io.emit("electricity:pm_registry_updated", {
        action: "register_pm",
        registered,
        totalPms: updatedCatalog.length
      });
    }

    res.json({
      ok: true,
      message:
        registered.length === 1
          ? `Power Meter ${registered[0].pmId} (${registered[0].name}) berhasil ditambahkan ke sistem & database, serta langsung aktif dipantau di Power Meter Monitoring.`
          : `${registered.length} Power Meter baru berhasil ditambahkan ke sistem & database, serta langsung aktif dipantau di Power Meter Monitoring.`,
      registered,
      errors,
      catalog: updatedCatalog
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Gagal mendaftarkan Power Meter baru." });
  }
});

/**
 * PATCH /pm-health/registry/:pmId
 * Edit Power Meter identity (Nama, Factory, Area, Model) from Power Meter Monitoring.
 * - Stored in PostgreSQL Master Registry (`electricity_config`, config_type = 'pm_registry').
 *   Baseline catalog PMs get an override row (is_new_pm = false) so they are NOT treated as new PMs.
 * - Display labels on Per-Equipment / Sub-Distribution / Konsumsi Realtime / Biggest Consumption
 *   that still use the OLD name are synced to the new name; labels customized per dashboard stay untouched.
 * - Telemetry history is never touched.
 */
pmHealthRouter.patch("/pm-health/registry/:pmId", ...adminOnly, async (req: Request, res: Response) => {
  try {
    const pmId = normalizePmId(String(req.params.pmId || ""));
    if (!pmId) {
      res.status(400).json({ ok: false, error: "PM ID tidak valid." });
      return;
    }

    await ensureDynamicPmCatalogLoaded(true);
    const current = getAllCatalogPms().find((p) => normalizePmId(p.pmId) === pmId);
    if (!current) {
      res.status(404).json({ ok: false, error: `Power Meter ${pmId} belum terdaftar di sistem.` });
      return;
    }

    const name = String(req.body?.name ?? current.name).trim();
    if (!name) {
      res.status(400).json({ ok: false, error: "Nama Power Meter wajib diisi." });
      return;
    }
    if (name.length > 120) {
      res.status(400).json({ ok: false, error: "Nama Power Meter maksimal 120 karakter." });
      return;
    }

    const rawFactory = String(req.body?.factory ?? current.factory).trim();
    const factory: "Factory 1" | "Factory 2" | "Incoming PLN" | "Lainnya" =
      rawFactory === "Factory 1" || rawFactory === "Factory 2" || rawFactory === "Incoming PLN" || rawFactory === "Lainnya"
        ? rawFactory
        : current.factory;
    const area = String(req.body?.area ?? current.area).trim() || current.area || "Lainnya";
    const model = String(req.body?.model ?? current.model ?? "Power Meter").trim() || "Power Meter";
    const isBaseline = PM_CATALOG.some((p) => normalizePmId(p.pmId) === pmId);
    const { category, categoryLabel, department: inferredDept } = mapAreaToCategory(area, undefined);
    const department = String(current.department || inferredDept || "Utility").trim();
    const groupId = current.groupId;
    const endpointUrl = current.endpointUrl || `electric_${groupId}`;
    const oldName = current.name;
    const actor = req.user?.name || req.user?.id || "Admin";

    const pool = getPostgresPool();
    const existingRow = await pool.query(
      `SELECT value FROM electricity_config WHERE config_type = 'pm_registry' AND config_key = $1 LIMIT 1`,
      [pmId.toLowerCase()]
    );
    const prevVal =
      existingRow.rows[0]?.value && typeof existingRow.rows[0].value === "object" ? existingRow.rows[0].value : {};

    const registryValue = {
      ...prevVal,
      pm_id: pmId,
      pmId,
      json_key: pmId,
      name,
      model,
      factory,
      group_id: groupId,
      groupId,
      area,
      category,
      categoryLabel,
      department,
      endpoint_url: endpointUrl,
      is_new_pm: !isBaseline,
      is_override: isBaseline,
      registered_at: prevVal.registered_at || current.registeredAt || new Date().toISOString(),
      updated_by: actor,
      updated_at: new Date().toISOString()
    };

    await pool.query(
      `INSERT INTO electricity_config (config_type, config_key, label, value, sort_order, enabled, updated_at)
       VALUES ('pm_registry', $1, $2, $3, 999, true, NOW())
       ON CONFLICT (config_type, config_key)
       DO UPDATE SET label = EXCLUDED.label, value = EXCLUDED.value, enabled = true, updated_at = NOW()`,
      [pmId.toLowerCase(), name, JSON.stringify(registryValue)]
    );

    // Sync dashboard display labels that still follow the old name (customized labels stay as-is)
    let syncedLabels = 0;
    if (oldName && oldName !== name) {
      const syncRes = await pool.query(
        `UPDATE electricity_config
         SET label = CASE
               WHEN label = $2 THEN $3
               ELSE $3 || ' (' || $1 || ')'
             END,
             value = CASE
               WHEN config_type = 'equipment_display' AND value ? 'seriesKey' AND value->>'seriesKey' = $2
                 THEN jsonb_set(value::jsonb, '{seriesKey}', to_jsonb($3::text))
               ELSE value::jsonb
             END,
             updated_at = NOW()
         WHERE config_type IN ('equipment_display', 'sub_distribution_display', 'realtime_fact_1', 'realtime_fact_2', 'consumption_fact_1', 'consumption_fact_2')
           AND (UPPER(config_key) = $1 OR UPPER(COALESCE(value->>'pm_id', '')) = $1)
           AND (label = $2 OR label = $2 || ' (' || $1 || ')')`,
        [pmId, oldName, name]
      );
      syncedLabels = syncRes.rowCount || 0;
    }

    registerDynamicPmInMemory({
      ...current,
      pmId,
      name,
      factory,
      area,
      model,
      category,
      department,
      endpointUrl
    });
    await refreshDynamicPmCatalog();
    await refreshDynamicCustomPmSources();
    clearOverviewCache();
    liveDbFallbackCache = null;
    try {
      clearElectricityAnalyticsCache();
    } catch {}

    const updated = resolvePmMeta(pmId);
    const updatedCatalog = getAllCatalogPms();
    broadcastSse("pm_registry_updated", {
      action: "edit_pm",
      updated,
      totalPms: updatedCatalog.length,
      updatedAt: formatWibNow()
    });
    const io = getSocketServer();
    if (io) {
      io.emit("electricity:pm_registry_updated", { action: "edit_pm", updated, totalPms: updatedCatalog.length });
      io.emit("electricity:equipment_config_updated", { action: "edit_pm", pmId });
      io.emit("electricity:sub_distribution_updated", { action: "edit_pm", pmId });
    }

    res.json({
      ok: true,
      message: `Power Meter ${pmId} berhasil diperbarui menjadi "${name}".`,
      updated,
      syncedLabels,
      catalog: updatedCatalog
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || "Gagal memperbarui Power Meter." });
  }
});

pmHealthRouter.get(
  "/pm-health/events",
  attachQueryTokenToHeader,
  ...adminOnly,
  (req: Request, res: Response) => {
    ensurePollerStarted();
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    sseClients.add(res);
    res.write(
      `event: connected\ndata: ${JSON.stringify({
        connectedAt: formatWibNow(),
        lastPollAt,
        stats: pmHealthStore.getStats()
      })}\n\n`
    );

    const ping = setInterval(() => {
      try {
        res.write(": ping\n\n");
      } catch {
        clearInterval(ping);
        sseClients.delete(res);
      }
    }, 15_000);

    req.on("close", () => {
      clearInterval(ping);
      sseClients.delete(res);
    });
  }
);
