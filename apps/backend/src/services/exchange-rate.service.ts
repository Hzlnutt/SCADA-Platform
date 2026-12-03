import { getPostgresPool } from "../database/postgres";
import { logger } from "../config/logger.config";
import { getSocketServer } from "./socket.manager";

export interface LiveUsdIdrPayload {
  base: "USD";
  quote: "IDR";
  rate: number;
  previousRate: number | null;
  change: number;
  changePercent: number;
  direction: "up" | "down" | "flat";
  rateDate: string; // YYYY-MM-DD (WIB)
  source: string;
  isRealtime: boolean;
  marketTime: string; // ISO timestamp of actual market tick
  fetchedAt: string; // ISO timestamp
}

export interface HistoricalUsdIdrPoint {
  date: string; // YYYY-MM-DD
  rate: number;
  source: string;
}

export interface UsdCostSnapshotRow {
  periodType: "day" | "month";
  periodKey: string;
  utilityType: string;
  deviceId: string;
  consumptionQty: number;
  consumptionUnit: string;
  usdUnitRate: number;
  usdIdrRate: number;
  costUsd: number;
  costIdr: number;
  isLocked: boolean;
  updatedAt: string;
}

const DEFAULT_FALLBACK_USD_IDR = 16200;
const LIVE_CACHE_TTL_MS = 55 * 1000; // 55 seconds in-memory TTL for real-time ticks
const POLL_INTERVAL_MS = 60 * 1000; // 1-minute real-time market sync + Socket.IO push
const DB_WRITE_MIN_INTERVAL_MS = 5 * 60 * 1000; // throttle DB upsert if rate unchanged

let tablesReadyPromise: Promise<void> | null = null;
let cachedLiveRate: { payload: LiveUsdIdrPayload; expiresAt: number } | null = null;
let inFlightLiveFetch: Promise<LiveUsdIdrPayload> | null = null;
let fxPollingTimer: NodeJS.Timeout | null = null;
let lastDbWrittenRate: { date: string; rate: number; atMs: number } | null = null;
const backfilledRangeKeys = new Set<string>();

export function getWibTodayIso(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value || "01";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function addDaysIso(isoDate: string, deltaDays: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate);
  if (!m) return isoDate;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

function toIsoDateOnly(val: unknown): string {
  if (val instanceof Date) {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Jakarta",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(val);
    const get = (t: string) => parts.find((p) => p.type === t)?.value || "01";
    return `${get("year")}-${get("month")}-${get("day")}`;
  }
  const s = String(val || "");
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return m ? m[1] : s.slice(0, 10);
}

export async function ensureExchangeRateTables(): Promise<void> {
  if (tablesReadyPromise) return tablesReadyPromise;
  tablesReadyPromise = (async () => {
    const pool = getPostgresPool();
    await pool.query(`
      CREATE TABLE IF NOT EXISTS exchange_rate_history (
        rate_date DATE NOT NULL,
        base_currency VARCHAR(10) NOT NULL DEFAULT 'USD',
        quote_currency VARCHAR(10) NOT NULL DEFAULT 'IDR',
        rate NUMERIC(14,4) NOT NULL,
        source VARCHAR(80) NOT NULL DEFAULT 'open.er-api.com',
        fetched_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT NOW(),
        PRIMARY KEY (rate_date, base_currency, quote_currency)
      );
      CREATE INDEX IF NOT EXISTS idx_fx_history_lookup
        ON exchange_rate_history (base_currency, quote_currency, rate_date DESC);

      CREATE TABLE IF NOT EXISTS utility_usd_cost_snapshots (
        id SERIAL PRIMARY KEY,
        period_type VARCHAR(16) NOT NULL,
        period_key VARCHAR(16) NOT NULL,
        utility_type VARCHAR(32) NOT NULL DEFAULT 'gas',
        device_id VARCHAR(64) NOT NULL DEFAULT 'ALL',
        consumption_qty NUMERIC(18,4) NOT NULL DEFAULT 0,
        consumption_unit VARCHAR(24) NOT NULL DEFAULT 'Sm3',
        usd_unit_rate NUMERIC(14,4) NOT NULL,
        usd_idr_rate NUMERIC(14,4) NOT NULL,
        cost_usd NUMERIC(18,4) NOT NULL,
        cost_idr NUMERIC(18,2) NOT NULL,
        is_locked BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT NOW(),
        UNIQUE (period_type, period_key, utility_type, device_id)
      );
      CREATE INDEX IF NOT EXISTS idx_usd_cost_snap_lookup
        ON utility_usd_cost_snapshots (utility_type, period_type, period_key DESC);
    `);
  })().catch((err) => {
    tablesReadyPromise = null;
    throw err;
  });
  return tablesReadyPromise;
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = 9000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
      }
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from ${url}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

type LiveProviderResult = {
  rate: number;
  source: string;
  isRealtime: boolean;
  marketTime: string;
  providerDate?: string;
};

async function fetchWiseLive(): Promise<LiveProviderResult> {
  const data = await fetchJsonWithTimeout<{ value?: number; time?: number }>(
    "https://wise.com/rates/live?source=USD&target=IDR",
    9000
  );
  const rate = Number(data?.value);
  if (!Number.isFinite(rate) || rate <= 1000) {
    throw new Error("Invalid Wise USD/IDR rate");
  }
  const marketTime =
    typeof data?.time === "number" && Number.isFinite(data.time)
      ? new Date(data.time).toISOString()
      : new Date().toISOString();
  return {
    rate: Number(rate.toFixed(4)),
    source: "wise.com (Live)",
    isRealtime: true,
    marketTime
  };
}

async function fetchYahooLive(): Promise<LiveProviderResult> {
  const data = await fetchJsonWithTimeout<{
    chart?: {
      result?: Array<{
        meta?: {
          regularMarketPrice?: number;
          regularMarketTime?: number;
        };
      }>;
    };
  }>("https://query1.finance.yahoo.com/v8/finance/chart/IDR=X?interval=5m&range=1d", 9000);
  const meta = data?.chart?.result?.[0]?.meta;
  const rate = Number(meta?.regularMarketPrice);
  if (!Number.isFinite(rate) || rate <= 1000) {
    throw new Error("Invalid Yahoo Finance IDR=X rate");
  }
  const marketTime =
    typeof meta?.regularMarketTime === "number" && Number.isFinite(meta.regularMarketTime)
      ? new Date(meta.regularMarketTime * 1000).toISOString()
      : new Date().toISOString();
  return {
    rate: Number(rate.toFixed(4)),
    source: "Yahoo Finance IDR=X (Live)",
    isRealtime: true,
    marketTime
  };
}

/**
 * Fetch real-time intraday USD/IDR exchange rate from free, no-API-key providers:
 * - Tier 1 (Parallel Race — Real-Time Intraday): Wise Mid-Market Live vs Yahoo Finance Spot (IDR=X)
 * - Tier 2 (Daily Fallbacks): open.er-api.com -> frankfurter.dev (ECB) -> jsDelivr currency-api
 */
async function fetchLiveUsdIdrFromProviders(): Promise<LiveProviderResult> {
  // Tier 1: Race both real-time intraday feeds in parallel — fastest valid live market quote wins!
  try {
    return await Promise.any([fetchWiseLive(), fetchYahooLive()]);
  } catch (err: any) {
    logger.warn({ err: err?.message }, "Real-time intraday FX providers unavailable, trying daily fallback");
  }

  // Tier 2: Daily reference fallbacks (in parallel race)
  try {
    return await Promise.any([
      (async (): Promise<LiveProviderResult> => {
        const data = await fetchJsonWithTimeout<{
          rates?: { IDR?: number };
          time_last_update_utc?: string;
        }>("https://open.er-api.com/v6/latest/USD", 9000);
        const rate = Number(data?.rates?.IDR);
        if (!Number.isFinite(rate) || rate <= 1000) throw new Error("Invalid open.er-api rate");
        const parsedTime = data?.time_last_update_utc ? new Date(data.time_last_update_utc) : null;
        return {
          rate: Number(rate.toFixed(4)),
          source: "open.er-api.com",
          isRealtime: false,
          marketTime:
            parsedTime && !Number.isNaN(parsedTime.getTime())
              ? parsedTime.toISOString()
              : new Date().toISOString()
        };
      })(),
      (async (): Promise<LiveProviderResult> => {
        const data = await fetchJsonWithTimeout<{ date?: string; rates?: { IDR?: number } }>(
          "https://api.frankfurter.dev/v1/latest?base=USD&symbols=IDR",
          9000
        );
        const rate = Number(data?.rates?.IDR);
        if (!Number.isFinite(rate) || rate <= 1000) throw new Error("Invalid frankfurter rate");
        return {
          rate: Number(rate.toFixed(4)),
          source: "frankfurter.dev",
          isRealtime: false,
          marketTime: data?.date ? `${data.date}T16:00:00.000Z` : new Date().toISOString(),
          providerDate: data?.date
        };
      })(),
      (async (): Promise<LiveProviderResult> => {
        const data = await fetchJsonWithTimeout<{ date?: string; usd?: { idr?: number } }>(
          "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json",
          9000
        );
        const rate = Number(data?.usd?.idr);
        if (!Number.isFinite(rate) || rate <= 1000) throw new Error("Invalid jsdelivr rate");
        return {
          rate: Number(rate.toFixed(4)),
          source: "currency-api@jsdelivr",
          isRealtime: false,
          marketTime: data?.date ? `${data.date}T00:00:00.000Z` : new Date().toISOString(),
          providerDate: data?.date
        };
      })()
    ]);
  } catch (err: any) {
    logger.warn({ err: err?.message }, "All daily FX fallbacks unavailable");
  }

  throw new Error("All external USD/IDR FX providers failed");
}

/**
 * Backfill real historical USD/IDR rates from Frankfurter (ECB historical time series) into PostgreSQL.
 * Uses ON CONFLICT DO NOTHING so previously locked historical dates are NEVER overwritten!
 */
export async function backfillHistoricalUsdIdrRates(startDateIso: string, endDateIso: string): Promise<number> {
  await ensureExchangeRateTables();

  const todayIso = getWibTodayIso();
  const clampedEnd = endDateIso > todayIso ? todayIso : endDateIso;
  if (startDateIso > clampedEnd) return 0;

  const rangeKey = `${startDateIso}..${clampedEnd}`;
  if (backfilledRangeKeys.has(rangeKey)) return 0;

  const pool = getPostgresPool();
  // Query slightly earlier (7 days before startDateIso) so weekend/holiday start dates have a valid carry-forward rate
  const queryStart = addDaysIso(startDateIso, -7);

  try {
    const url = `https://api.frankfurter.dev/v1/${queryStart}..${clampedEnd}?base=USD&symbols=IDR`;
    const data = await fetchJsonWithTimeout<{
      rates?: Record<string, { IDR?: number }>;
    }>(url, 8500);

    const rawRates = data?.rates || {};
    const sortedDates = Object.keys(rawRates).sort();
    if (sortedDates.length === 0) {
      return 0;
    }

    // Build contiguous calendar-day list with standard FX business-day carry-forward for weekends/holidays
    const rowsToInsert: Array<{ date: string; rate: number }> = [];
    let lastKnownRate: number | null = null;
    for (const d of sortedDates) {
      if (d < startDateIso) {
        const val = Number(rawRates[d]?.IDR);
        if (Number.isFinite(val) && val > 1000) lastKnownRate = Number(val.toFixed(4));
      }
    }
    if (lastKnownRate === null) {
      const firstVal = Number(rawRates[sortedDates[0]]?.IDR);
      if (Number.isFinite(firstVal) && firstVal > 1000) {
        lastKnownRate = Number(firstVal.toFixed(4));
      }
    }

    let cursor = startDateIso;
    let safety = 0;
    while (cursor <= clampedEnd && safety < 1500) {
      const directVal = Number(rawRates[cursor]?.IDR);
      if (Number.isFinite(directVal) && directVal > 1000) {
        lastKnownRate = Number(directVal.toFixed(4));
      }
      if (lastKnownRate !== null) {
        rowsToInsert.push({ date: cursor, rate: lastKnownRate });
      }
      cursor = addDaysIso(cursor, 1);
      safety++;
    }

    if (rowsToInsert.length === 0) return 0;

    // Batch upsert with ON CONFLICT DO NOTHING -> preserves immutability of already recorded historical rates!
    const dates = rowsToInsert.map((r) => r.date);
    const rates = rowsToInsert.map((r) => r.rate);

    const insertRes = await pool.query(
      `INSERT INTO exchange_rate_history (rate_date, base_currency, quote_currency, rate, source, fetched_at)
       SELECT d::date, 'USD', 'IDR', r::numeric, 'frankfurter.dev', NOW()
       FROM UNNEST($1::text[], $2::numeric[]) AS t(d, r)
       ON CONFLICT (rate_date, base_currency, quote_currency) DO NOTHING`,
      [dates, rates]
    );

    backfilledRangeKeys.add(rangeKey);
    const inserted = insertRes.rowCount || 0;
    if (inserted > 0) {
      logger.info({ startDateIso, clampedEnd, inserted }, "Backfilled historical USD/IDR rates into PostgreSQL");
    }
    return inserted;
  } catch (err: any) {
    logger.warn({ err: err?.message, startDateIso, clampedEnd }, "Historical USD/IDR backfill skipped/failed");
    return 0;
  }
}

/**
 * Refresh today's live USD/IDR rate and persist it to exchange_rate_history.
 * Today's row updates with the latest live quote; yesterday & earlier rows remain strictly immutable.
 */
export async function refreshLiveUsdIdrRate(): Promise<LiveUsdIdrPayload> {
  if (inFlightLiveFetch) return inFlightLiveFetch;

  inFlightLiveFetch = (async () => {
    await ensureExchangeRateTables();
    const pool = getPostgresPool();
    const todayIso = getWibTodayIso();
    const yesterdayIso = addDaysIso(todayIso, -1);

    let liveRate: number | null = null;
    let source = "database-cache";
    let isRealtime = false;
    let marketTime = new Date().toISOString();

    try {
      const fetched = await fetchLiveUsdIdrFromProviders();
      liveRate = fetched.rate;
      source = fetched.source;
      isRealtime = fetched.isRealtime;
      marketTime = fetched.marketTime;

      // Update today's row (and ONLY today's row!) so past days remain 100% immutable.
      // Throttle DB writes when rate hasn't moved to keep DB load near-zero on 1-minute live ticks.
      const nowMs = Date.now();
      const shouldWriteDb =
        !lastDbWrittenRate ||
        lastDbWrittenRate.date !== todayIso ||
        Math.abs(lastDbWrittenRate.rate - liveRate) >= 0.01 ||
        nowMs - lastDbWrittenRate.atMs >= DB_WRITE_MIN_INTERVAL_MS;

      if (shouldWriteDb) {
        await pool.query(
          `INSERT INTO exchange_rate_history (rate_date, base_currency, quote_currency, rate, source, fetched_at)
           VALUES ($1::date, 'USD', 'IDR', $2, $3, NOW())
           ON CONFLICT (rate_date, base_currency, quote_currency)
           DO UPDATE SET rate = EXCLUDED.rate, source = EXCLUDED.source, fetched_at = NOW()`,
          [todayIso, liveRate, source]
        );
        lastDbWrittenRate = { date: todayIso, rate: liveRate, atMs: nowMs };
      }
    } catch (err: any) {
      logger.warn({ err: err?.message }, "Using latest stored USD/IDR rate from PostgreSQL");
    }

    // Ensure at least the previous 14 days are backfilled so previousRate & delta are real
    const prevCheckRes = await pool.query(
      `SELECT rate_date, rate::float AS rate, source, fetched_at
       FROM exchange_rate_history
       WHERE base_currency = 'USD' AND quote_currency = 'IDR' AND rate_date <= $1::date
       ORDER BY rate_date DESC
       LIMIT 3`,
      [todayIso]
    );

    const hasPriorDay = prevCheckRes.rows.some((r: any) => toIsoDateOnly(r.rate_date) < todayIso);
    if (!hasPriorDay) {
      await backfillHistoricalUsdIdrRates(addDaysIso(todayIso, -14), yesterdayIso);
    }

    const latestRowsRes = await pool.query(
      `SELECT rate_date, rate::float AS rate, source, fetched_at
       FROM exchange_rate_history
       WHERE base_currency = 'USD' AND quote_currency = 'IDR' AND rate_date <= $1::date
       ORDER BY rate_date DESC
       LIMIT 5`,
      [todayIso]
    );

    const rows = latestRowsRes.rows;
    const latestRow = rows[0];
    const prevRow = rows.find((r: any) => toIsoDateOnly(r.rate_date) < (latestRow ? toIsoDateOnly(latestRow.rate_date) : todayIso));

    const effectiveRate =
      liveRate !== null
        ? liveRate
        : latestRow && Number.isFinite(Number(latestRow.rate))
          ? Number(latestRow.rate)
          : DEFAULT_FALLBACK_USD_IDR;

    const effectiveDate = liveRate !== null ? todayIso : (latestRow ? toIsoDateOnly(latestRow.rate_date) : todayIso);
    const effectiveSource = liveRate !== null ? source : String(latestRow?.source || "fallback");
    const previousRate = prevRow && Number.isFinite(Number(prevRow.rate)) ? Number(prevRow.rate) : null;

    const change = previousRate !== null ? Number((effectiveRate - previousRate).toFixed(2)) : 0;
    const changePercent =
      previousRate !== null && previousRate > 0
        ? Number((((effectiveRate - previousRate) / previousRate) * 100).toFixed(3))
        : 0;
    const direction: "up" | "down" | "flat" =
      change > 0.01 ? "up" : change < -0.01 ? "down" : "flat";

    const payload: LiveUsdIdrPayload = {
      base: "USD",
      quote: "IDR",
      rate: Number(effectiveRate.toFixed(2)),
      previousRate: previousRate !== null ? Number(previousRate.toFixed(2)) : null,
      change,
      changePercent,
      direction,
      rateDate: effectiveDate,
      source: effectiveSource,
      isRealtime,
      marketTime,
      fetchedAt: new Date().toISOString()
    };

    cachedLiveRate = {
      payload,
      expiresAt: Date.now() + LIVE_CACHE_TTL_MS
    };

    // Real-time push to all connected SCADA clients so Topbar updates automatically without reload
    const io = getSocketServer();
    if (io) {
      io.emit("currency:usd_idr", payload);
    }

    return payload;
  })().finally(() => {
    inFlightLiveFetch = null;
  });

  return inFlightLiveFetch;
}

export async function getLatestUsdIdrRate(forceRefresh = false): Promise<LiveUsdIdrPayload> {
  if (!forceRefresh && cachedLiveRate && cachedLiveRate.expiresAt > Date.now()) {
    return cachedLiveRate.payload;
  }
  return refreshLiveUsdIdrRate();
}

/**
 * Retrieve immutable historical USD/IDR rates for every date in [startDateIso..endDateIso].
 * Automatically backfills missing historical dates from Frankfurter API (with ON CONFLICT DO NOTHING).
 */
export async function getUsdIdrRatesForDateRange(
  startDateIso: string,
  endDateIso: string
): Promise<Map<string, number>> {
  await ensureExchangeRateTables();
  const pool = getPostgresPool();
  const todayIso = getWibTodayIso();
  const clampedEnd = endDateIso > todayIso ? todayIso : endDateIso;

  // Ensure today's live rate exists in DB if range includes today
  if (clampedEnd >= todayIso) {
    await getLatestUsdIdrRate().catch(() => {});
  }

  let res = await pool.query(
    `SELECT rate_date, rate::float AS rate
     FROM exchange_rate_history
     WHERE base_currency = 'USD' AND quote_currency = 'IDR'
       AND rate_date >= $1::date AND rate_date <= $2::date
     ORDER BY rate_date ASC`,
    [startDateIso, clampedEnd]
  );

  // Check if we need historical backfill (e.g., first query for older months)
  const expectedStartMs = new Date(`${startDateIso}T00:00:00Z`).getTime();
  const expectedEndMs = new Date(`${clampedEnd}T00:00:00Z`).getTime();
  const expectedDays = Math.max(1, Math.floor((expectedEndMs - expectedStartMs) / 86_400_000) + 1);

  if (res.rows.length < expectedDays * 0.8 && startDateIso < todayIso) {
    const backfillEnd = clampedEnd >= todayIso ? addDaysIso(todayIso, -1) : clampedEnd;
    if (startDateIso <= backfillEnd) {
      await backfillHistoricalUsdIdrRates(startDateIso, backfillEnd);
      res = await pool.query(
        `SELECT rate_date, rate::float AS rate
         FROM exchange_rate_history
         WHERE base_currency = 'USD' AND quote_currency = 'IDR'
           AND rate_date >= $1::date AND rate_date <= $2::date
         ORDER BY rate_date ASC`,
        [startDateIso, clampedEnd]
      );
    }
  }

  // Also grab the nearest earlier rate before startDateIso for carry-forward on day 1 if needed
  const anchorRes = await pool.query(
    `SELECT rate::float AS rate
     FROM exchange_rate_history
     WHERE base_currency = 'USD' AND quote_currency = 'IDR'
       AND rate_date < $1::date
     ORDER BY rate_date DESC
     LIMIT 1`,
    [startDateIso]
  );

  const directMap = new Map<string, number>();
  for (const r of res.rows) {
    const dStr = toIsoDateOnly(r.rate_date);
    const val = Number(r.rate);
    if (Number.isFinite(val) && val > 1000) {
      directMap.set(dStr, val);
    }
  }

  let carryRate: number | null =
    anchorRes.rows[0] && Number.isFinite(Number(anchorRes.rows[0].rate))
      ? Number(anchorRes.rows[0].rate)
      : null;

  if (carryRate === null && res.rows.length > 0) {
    carryRate = Number(res.rows[0].rate);
  }
  if (carryRate === null) {
    const live = await getLatestUsdIdrRate().catch(() => null);
    carryRate = live?.rate ?? DEFAULT_FALLBACK_USD_IDR;
  }

  const filledMap = new Map<string, number>();
  let cursor = startDateIso;
  let safety = 0;
  while (cursor <= clampedEnd && safety < 1500) {
    const exact = directMap.get(cursor);
    if (exact !== undefined) {
      carryRate = exact;
    }
    filledMap.set(cursor, carryRate);
    cursor = addDaysIso(cursor, 1);
    safety++;
  }

  return filledMap;
}

/**
 * Retrieve the exact historical USD/IDR rate for a single date (YYYY-MM-DD).
 */
export async function getUsdIdrRateForDate(dateIso: string): Promise<number> {
  const todayIso = getWibTodayIso();
  if (dateIso >= todayIso) {
    const live = await getLatestUsdIdrRate();
    return live.rate;
  }
  const map = await getUsdIdrRatesForDateRange(dateIso, dateIso);
  return map.get(dateIso) ?? (await getLatestUsdIdrRate()).rate;
}

/**
 * Retrieve the historical USD/IDR reference rate for a calendar month (YYYY-MM):
 * - For completed past months: average of that month's daily locked rates from exchange_rate_history.
 * - For the current active month: live current USD/IDR rate.
 */
export async function getUsdIdrRateForMonth(monthKey: string): Promise<{ rate: number; isPastMonth: boolean }> {
  const todayIso = getWibTodayIso();
  const currentMonthKey = todayIso.slice(0, 7);
  const isPastMonth = monthKey < currentMonthKey;

  if (!isPastMonth) {
    const live = await getLatestUsdIdrRate();
    return { rate: live.rate, isPastMonth: false };
  }

  const [yStr, mStr] = monthKey.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const startIso = `${monthKey}-01`;
  const endIso = `${monthKey}-${String(lastDay).padStart(2, "0")}`;

  const map = await getUsdIdrRatesForDateRange(startIso, endIso);
  const vals = Array.from(map.values()).filter((v) => Number.isFinite(v) && v > 1000);
  if (vals.length === 0) {
    const live = await getLatestUsdIdrRate();
    return { rate: live.rate, isPastMonth: true };
  }
  const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
  return { rate: Number(avg.toFixed(2)), isPastMonth: true };
}

/**
 * List daily USD/IDR history records for API inspection / charts.
 */
export async function listUsdIdrHistory(fromIso: string, toIso: string): Promise<HistoricalUsdIdrPoint[]> {
  await ensureExchangeRateTables();
  const map = await getUsdIdrRatesForDateRange(fromIso, toIso);
  const pool = getPostgresPool();
  const res = await pool.query(
    `SELECT rate_date, rate::float AS rate, source
     FROM exchange_rate_history
     WHERE base_currency = 'USD' AND quote_currency = 'IDR'
       AND rate_date >= $1::date AND rate_date <= $2::date
     ORDER BY rate_date ASC`,
    [fromIso, toIso]
  );

  const sourceByDate = new Map<string, string>();
  for (const r of res.rows) {
    sourceByDate.set(toIsoDateOnly(r.rate_date), String(r.source || "frankfurter.dev"));
  }

  const out: HistoricalUsdIdrPoint[] = [];
  for (const [date, rate] of map.entries()) {
    out.push({
      date,
      rate: Number(rate.toFixed(2)),
      source: sourceByDate.get(date) || "carry-forward"
    });
  }
  return out;
}

/**
 * Read or persist an immutable historical USD-to-IDR cost snapshot in utility_usd_cost_snapshots.
 *
 * IMMUTABILITY GUARANTEE:
 * - If a row already exists with `is_locked = TRUE` (i.e. a completed historical period),
 *   its saved `usd_unit_rate`, `usd_idr_rate`, `cost_usd`, and `cost_idr` are returned AS-IS
 *   and NEVER recalculated even if USD/IDR or USD tariff changes later!
 * - If `lockIfPast = true` and the period is in the past, the newly computed snapshot is saved
 *   and immediately locked (`is_locked = TRUE`) permanently.
 * - For the current active period (`isPast = false`), the unlocked snapshot is updated live
 *   with the current rate until the period completes.
 */
export async function getOrLockUsdCostSnapshot(input: {
  periodType: "day" | "month";
  periodKey: string;
  utilityType?: string;
  deviceId?: string;
  consumptionQty: number;
  consumptionUnit?: string;
  usdUnitRate: number;
  usdIdrRate: number;
  costUsd: number;
  costIdr: number;
  isPastPeriod: boolean;
}): Promise<UsdCostSnapshotRow> {
  await ensureExchangeRateTables();
  const pool = getPostgresPool();
  const utilityType = input.utilityType || "gas";
  const deviceId = input.deviceId || "ALL";
  const consumptionUnit = input.consumptionUnit || "Sm3";

  // 1. Check for existing locked snapshot first -> strictly immutable!
  const existingRes = await pool.query(
    `SELECT * FROM utility_usd_cost_snapshots
     WHERE period_type = $1 AND period_key = $2 AND utility_type = $3 AND device_id = $4
     LIMIT 1`,
    [input.periodType, input.periodKey, utilityType, deviceId]
  );

  const existing = existingRes.rows[0];
  if (existing && existing.is_locked === true) {
    return {
      periodType: existing.period_type,
      periodKey: existing.period_key,
      utilityType: existing.utility_type,
      deviceId: existing.device_id,
      consumptionQty: Number(existing.consumption_qty),
      consumptionUnit: existing.consumption_unit,
      usdUnitRate: Number(existing.usd_unit_rate),
      usdIdrRate: Number(existing.usd_idr_rate),
      costUsd: Number(existing.cost_usd),
      costIdr: Number(existing.cost_idr),
      isLocked: true,
      updatedAt: existing.updated_at instanceof Date ? existing.updated_at.toISOString() : String(existing.updated_at)
    };
  }

  // 2. Insert or update (never overwriting an already-locked row even under concurrency)
  const shouldLock = input.isPastPeriod;
  const upsertRes = await pool.query(
    `INSERT INTO utility_usd_cost_snapshots (
       period_type, period_key, utility_type, device_id,
       consumption_qty, consumption_unit, usd_unit_rate, usd_idr_rate,
       cost_usd, cost_idr, is_locked, updated_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW())
     ON CONFLICT (period_type, period_key, utility_type, device_id)
     DO UPDATE SET
       consumption_qty = EXCLUDED.consumption_qty,
       consumption_unit = EXCLUDED.consumption_unit,
       usd_unit_rate = EXCLUDED.usd_unit_rate,
       usd_idr_rate = EXCLUDED.usd_idr_rate,
       cost_usd = EXCLUDED.cost_usd,
       cost_idr = EXCLUDED.cost_idr,
       is_locked = EXCLUDED.is_locked,
       updated_at = NOW()
     WHERE utility_usd_cost_snapshots.is_locked = FALSE
     RETURNING *`,
    [
      input.periodType,
      input.periodKey,
      utilityType,
      deviceId,
      Number(input.consumptionQty.toFixed(4)),
      consumptionUnit,
      Number(input.usdUnitRate.toFixed(4)),
      Number(input.usdIdrRate.toFixed(4)),
      Number(input.costUsd.toFixed(4)),
      Number(input.costIdr.toFixed(2)),
      shouldLock
    ]
  );

  // If a concurrent call locked the row right before us, re-read the locked record
  const saved =
    upsertRes.rows[0] ||
    (
      await pool.query(
        `SELECT * FROM utility_usd_cost_snapshots
         WHERE period_type = $1 AND period_key = $2 AND utility_type = $3 AND device_id = $4
         LIMIT 1`,
        [input.periodType, input.periodKey, utilityType, deviceId]
      )
    ).rows[0];

  return {
    periodType: saved.period_type,
    periodKey: saved.period_key,
    utilityType: saved.utility_type,
    deviceId: saved.device_id,
    consumptionQty: Number(saved.consumption_qty),
    consumptionUnit: saved.consumption_unit,
    usdUnitRate: Number(saved.usd_unit_rate),
    usdIdrRate: Number(saved.usd_idr_rate),
    costUsd: Number(saved.cost_usd),
    costIdr: Number(saved.cost_idr),
    isLocked: Boolean(saved.is_locked),
    updatedAt: saved.updated_at instanceof Date ? saved.updated_at.toISOString() : String(saved.updated_at)
  };
}

export async function listUsdCostSnapshots(params?: {
  periodType?: "day" | "month";
  utilityType?: string;
  limit?: number;
}): Promise<UsdCostSnapshotRow[]> {
  await ensureExchangeRateTables();
  const pool = getPostgresPool();
  const where: string[] = [];
  const values: any[] = [];

  if (params?.periodType) {
    values.push(params.periodType);
    where.push(`period_type = $${values.length}`);
  }
  if (params?.utilityType) {
    values.push(params.utilityType);
    where.push(`utility_type = $${values.length}`);
  }

  const limit = Math.min(366, Math.max(1, Number(params?.limit) || 60));
  values.push(limit);

  const res = await pool.query(
    `SELECT * FROM utility_usd_cost_snapshots
     ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY period_key DESC
     LIMIT $${values.length}`,
    values
  );

  return res.rows.map((r: any) => ({
    periodType: r.period_type,
    periodKey: r.period_key,
    utilityType: r.utility_type,
    deviceId: r.device_id,
    consumptionQty: Number(r.consumption_qty),
    consumptionUnit: r.consumption_unit,
    usdUnitRate: Number(r.usd_unit_rate),
    usdIdrRate: Number(r.usd_idr_rate),
    costUsd: Number(r.cost_usd),
    costIdr: Number(r.cost_idr),
    isLocked: Boolean(r.is_locked),
    updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at)
  }));
}

/**
 * Start background USD/IDR exchange rate poller:
 * - Immediately fetches today's live USD/IDR rate & backfills the current year's historical rates
 * - Refreshes every 30 minutes automatically
 */
export function startExchangeRatePolling(): void {
  if (fxPollingTimer) return;

  const syncOnce = async () => {
    try {
      const live = await refreshLiveUsdIdrRate();
      const todayIso = getWibTodayIso();
      const yearStart = `${todayIso.slice(0, 4)}-01-01`;
      const yesterdayIso = addDaysIso(todayIso, -1);
      if (yearStart <= yesterdayIso) {
        await backfillHistoricalUsdIdrRates(yearStart, yesterdayIso);
      }
      logger.info(
        { rate: live.rate, prev: live.previousRate, dir: live.direction, source: live.source },
        "USD/IDR live & historical exchange rate synced"
      );
    } catch (err: any) {
      logger.warn({ err: err?.message }, "Background USD/IDR FX sync failed");
    }
  };

  syncOnce().catch(() => {});
  fxPollingTimer = setInterval(() => {
    refreshLiveUsdIdrRate().catch((err: any) => {
      logger.warn({ err: err?.message }, "Periodic USD/IDR live refresh failed");
    });
  }, POLL_INTERVAL_MS);
}
