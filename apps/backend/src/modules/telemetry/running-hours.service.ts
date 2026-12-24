import { getPostgresPool } from "../../database/postgres";
import { logger } from "../../config/logger.config";

/**
 * Unified Equipment Run Hours Engine (Single Table: `equipment_run_sessions`)
 *
 * Powers Cooling Tower motors/fans/pumps, Water Deep Well (DW-3), and any future equipment:
 * - Event-sourced ON -> OFF sessions triggered strictly from confirmed online status signals
 * - Per-tag in-memory state machine: zero DB read-modify-write race conditions, minimal DB writes
 * - 15-second periodic checkpoints for open sessions so abrupt restarts lose near-zero runtime
 * - Seamless restart recovery (resumes recent open sessions <= 2 min, closes stale ones at last checkpoint)
 * - Strict offline / gap protection: NEVER counts API/network outages or unobserved gaps as runtime
 * - Exact WIB (Asia/Jakarta, UTC+7) midnight boundary clipping for daily & monthly rollups
 * - Preserves migrated legacy cumulative hours via `source = 'legacy_carryover'` without fabricating fake daily bars
 */

export interface EquipmentRunHoursLive {
  todaySeconds: number;
  todayHours: number;
  monthSeconds: number;
  monthHours: number;
  totalSeconds: number;
  totalHours: number;
  currentSessionSeconds: number;
  todayCycles: number;
  lastStartedAt: string | null;
  lastStoppedAt: string | null;
}

export interface EquipmentDailyRunHoursPoint {
  date: string;
  dayLabel: string;
  fullLabel: string;
  runHours: number | null;
  runSeconds: number;
  cycles: number;
  isToday: boolean;
  hasData: boolean;
}

export interface EquipmentMonthlyRunHours {
  tagId: string;
  month: string;
  daysInMonth: number;
  days: EquipmentDailyRunHoursPoint[];
  totalMonthHours: number;
  totalMonthSeconds: number;
  totalMonthCycles: number;
  avgDailyHours: number | null;
  activeDaysCount: number;
  hasData: boolean;
}

export interface EquipmentRunTickOptions {
  tagId: string;
  unitId?: string;
  category?: string;
  isOnline: boolean;
  isRunning: boolean;
  timestamp?: Date;
  source?: "live_1s" | "live_poll" | "ingest";
  /** Grace period (ms) to tolerate transient offline polls before closing at lastOnlineRunMs (default 10000ms). */
  offlineGraceMs?: number;
  /** Max gap (ms) between consecutive online ON ticks before splitting instead of bridging unobserved time (default 20000ms). */
  maxTickGapMs?: number;
}

interface ActiveSession {
  dbId: number | null;
  startedAtMs: number;
  startedAtStr: string;
  /** Latest confirmed online running timestamp in caller's clock domain (e.g. getSyncedNow()). */
  lastOnlineRunMs: number;
  /** Local wall-clock timestamp (Date.now()) of latest confirmed online running tick — immune to NTP/clock skew. */
  lastHeartbeatWallMs: number;
  lastTickOnline: boolean;
  lastCheckpointAtMs: number;
  offlineGraceMs: number;
  maxTickGapMs: number;
  source: string;
  openingPromise: Promise<number | null> | null;
}

interface PendingResumeSession {
  dbId: number;
  startedAtMs: number;
  startedAtStr: string;
  lastCheckpointMs: number;
  createdWallMs: number;
  durationSec: number;
  source: string;
}

interface EquipmentTagState {
  tagId: string;
  unitId: string;
  category: string;
  activeSession: ActiveSession | null;
  pendingResume: PendingResumeSession | null;
  completedTodaySeconds: number;
  completedMonthSeconds: number;
  completedTotalSeconds: number;
  completedTodayCycles: number;
  lastKnownStartedAt: string | null;
  lastKnownStoppedAt: string | null;
  trackedBaseDateIso: string;
  trackedBaseMonthIso: string;
  refreshInFlight: boolean;
  pendingCloseCount: number;
}

const CHECKPOINT_INTERVAL_MS = 15_000;
const RESUME_INIT_WINDOW_MS = 180_000;
const RESUME_TICK_WINDOW_MS = 240_000;
const WATCHDOG_INTERVAL_MS = 30_000;

const tagStates = new Map<string, EquipmentTagState>();
let trackerInitialized = false;
let trackerInitPromise: Promise<void> | null = null;
let watchdogTimer: NodeJS.Timeout | null = null;

// =============================================================================
// WIB (Asia/Jakarta, UTC+7) Time Utilities — Zero OS Timezone Dependence
// =============================================================================

export function getWibCalendarParts(date: Date = new Date()): {
  y: number;
  m: number;
  d: number;
  todayIso: string;
  monthIso: string;
} {
  const wib = new Date(date.getTime() + 7 * 3600 * 1000);
  const y = wib.getUTCFullYear();
  const m = wib.getUTCMonth() + 1;
  const d = wib.getUTCDate();
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    y,
    m,
    d,
    todayIso: `${y}-${pad(m)}-${pad(d)}`,
    monthIso: `${y}-${pad(m)}`
  };
}

export function formatWibStamp(date: Date): string {
  const wib = new Date(date.getTime() + 7 * 3600 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${wib.getUTCFullYear()}-${pad(wib.getUTCMonth() + 1)}-${pad(wib.getUTCDate())} ` +
    `${pad(wib.getUTCHours())}:${pad(wib.getUTCMinutes())}:${pad(wib.getUTCSeconds())}`
  );
}

export function wibStampToEpochMs(stamp: string): number {
  const clean = String(stamp || "").trim().replace(" ", "T");
  if (!clean) return NaN;
  const iso = clean.includes("+") || clean.endsWith("Z") ? clean : `${clean}+07:00`;
  return new Date(iso).getTime();
}

function wibDayStartEpochMs(dateIso: string): number {
  return new Date(`${dateIso}T00:00:00+07:00`).getTime();
}

function wibMonthWindowEpochMs(monthIso: string): { startMs: number; endMs: number; daysInMonth: number } {
  const [yStr, mStr] = monthIso.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const startMs = new Date(`${monthIso}-01T00:00:00+07:00`).getTime();
  const nextY = m === 12 ? y + 1 : y;
  const nextM = m === 12 ? 1 : m + 1;
  const endMs = new Date(`${nextY}-${String(nextM).padStart(2, "0")}-01T00:00:00+07:00`).getTime();
  return { startMs, endMs, daysInMonth };
}

function computeOverlapSeconds(segStartMs: number, segEndMs: number, winStartMs: number, winEndMs: number): number {
  const s = Math.max(segStartMs, winStartMs);
  const e = Math.min(segEndMs, winEndMs);
  return e > s ? (e - s) / 1000 : 0;
}

/**
 * Sweep-line interval union on sorted or unsorted [startMs, endMs] intervals.
 * Guarantees mathematically zero double-counting even if concurrent processes ever write overlapping sessions.
 */
function mergeIntervalsMs(intervals: Array<[number, number]>): Array<[number, number]> {
  if (intervals.length <= 1) return intervals;
  const sorted = [...intervals].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const [curS, curE] = sorted[i];
    const last = merged[merged.length - 1];
    if (curS <= last[1]) {
      if (curE > last[1]) last[1] = curE;
    } else {
      merged.push([curS, curE]);
    }
  }
  return merged;
}

/**
 * Idempotent DB cleanup: merges any genuinely overlapping closed rows (`started_at < prev_ended_at`)
 * for the same `tag_id` in `equipment_run_sessions`, recalculating exact wall duration so the DB
 * itself stores strictly disjoint, accurate ON->OFF intervals.
 */
export async function deduplicateOverlappingRunSessions(
  poolArg?: ReturnType<typeof getPostgresPool>
): Promise<{ tagsCleaned: number; mergedGroups: number; deletedRows: number }> {
  const pool = poolArg || getPostgresPool();
  const res = await pool.query(
    `SELECT
       id,
       tag_id,
       to_char(started_at, 'YYYY-MM-DD HH24:MI:SS') AS started_str,
       to_char(ended_at, 'YYYY-MM-DD HH24:MI:SS') AS ended_str
     FROM equipment_run_sessions
     WHERE ended_at IS NOT NULL
       AND source <> 'legacy_carryover'
     ORDER BY tag_id ASC, started_at ASC, id ASC`
  );

  type RowRec = { id: number; tagId: string; sMs: number; eMs: number };
  const byTag = new Map<string, RowRec[]>();
  for (const r of res.rows) {
    const sMs = wibStampToEpochMs(r.started_str);
    const eMs = wibStampToEpochMs(r.ended_str);
    if (!Number.isFinite(sMs) || !Number.isFinite(eMs) || eMs <= sMs) continue;
    const tagId = String(r.tag_id || "");
    if (!tagId) continue;
    let list = byTag.get(tagId);
    if (!list) {
      list = [];
      byTag.set(tagId, list);
    }
    list.push({ id: Number(r.id), tagId, sMs, eMs });
  }

  let tagsCleaned = 0;
  let mergedGroups = 0;
  let deletedRows = 0;

  for (const [, rows] of byTag.entries()) {
    if (rows.length <= 1) continue;
    let tagHadOverlap = false;
    let i = 0;
    while (i < rows.length) {
      let groupStart = rows[i].sMs;
      let groupEnd = rows[i].eMs;
      const keepId = rows[i].id;
      const deleteIds: number[] = [];

      let j = i + 1;
      while (j < rows.length && rows[j].sMs < groupEnd) {
        if (rows[j].eMs > groupEnd) groupEnd = rows[j].eMs;
        deleteIds.push(rows[j].id);
        j++;
      }

      if (deleteIds.length > 0) {
        tagHadOverlap = true;
        mergedGroups += 1;
        deletedRows += deleteIds.length;
        const startStr = formatWibStamp(new Date(groupStart));
        const endStr = formatWibStamp(new Date(groupEnd));
        const durSec = Number(Math.max(0, (groupEnd - groupStart) / 1000).toFixed(2));

        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          await client.query(
            `UPDATE equipment_run_sessions
             SET started_at = $1::timestamp, ended_at = $2::timestamp, duration_seconds = $3
             WHERE id = $4`,
            [startStr, endStr, durSec, keepId]
          );
          await client.query(
            `DELETE FROM equipment_run_sessions WHERE id = ANY($1::bigint[])`,
            [deleteIds]
          );
          await client.query("COMMIT");
        } catch (err) {
          await client.query("ROLLBACK").catch(() => {});
          throw err;
        } finally {
          client.release();
        }
      }
      i = j;
    }
    if (tagHadOverlap) tagsCleaned += 1;
  }

  return { tagsCleaned, mergedGroups, deletedRows };
}

function toFiniteNum(val: any): number | null {
  if (val === null || val === undefined || val === "") return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

export function inferEquipmentMetadata(tagId: string): { unitId: string; category: string } {
  if (tagId.startsWith("cooling-water/")) {
    return { unitId: "cooling-water-1", category: "cooling_tower" };
  }
  if (tagId.startsWith("water/")) {
    return { unitId: tagId === "water/dw3_pump" ? "water-dw3" : "water", category: "water_pump" };
  }
  if (tagId.startsWith("boiler/")) {
    return { unitId: "boiler-5", category: "boiler" };
  }
  if (tagId.startsWith("hvac/")) {
    const parts = tagId.split("/");
    return { unitId: parts[1] || "hvac", category: "hvac" };
  }
  if (tagId.startsWith("chiller/")) {
    return { unitId: "chiller", category: "chiller" };
  }
  if (tagId.startsWith("compressor/") || tagId.startsWith("compressed-air/")) {
    return { unitId: "compressed-air", category: "compressor" };
  }
  return { unitId: "general", category: "equipment" };
}

function getOrCreateTagState(tagId: string, unitId?: string, category?: string): EquipmentTagState {
  let state = tagStates.get(tagId);
  if (!state) {
    const inferred = inferEquipmentMetadata(tagId);
    const cal = getWibCalendarParts(new Date());
    state = {
      tagId,
      unitId: unitId || inferred.unitId,
      category: category || inferred.category,
      activeSession: null,
      pendingResume: null,
      completedTodaySeconds: 0,
      completedMonthSeconds: 0,
      completedTotalSeconds: 0,
      completedTodayCycles: 0,
      lastKnownStartedAt: null,
      lastKnownStoppedAt: null,
      trackedBaseDateIso: cal.todayIso,
      trackedBaseMonthIso: cal.monthIso,
      refreshInFlight: false,
      pendingCloseCount: 0
    };
    tagStates.set(tagId, state);
  } else {
    if (unitId) state.unitId = unitId;
    if (category) state.category = category;
  }
  return state;
}

function getActiveEffectiveEndMs(session: ActiveSession): number {
  // Freeze display at lastOnlineRunMs while inside a brief offline grace window.
  // When online, advance smoothly using pure local wall-clock delta (Date.now() - lastHeartbeatWallMs)
  // so clock offsets between server Date.now() and NTP-calibrated getSyncedNow() never cause jumps.
  if (!session.lastTickOnline) {
    return Math.max(session.startedAtMs, session.lastOnlineRunMs);
  }
  const sinceLastTickWallMs = Math.max(0, Date.now() - session.lastHeartbeatWallMs);
  const cappedExtraMs = Math.min(sinceLastTickWallMs, session.maxTickGapMs);
  return Math.max(session.startedAtMs, session.lastOnlineRunMs + cappedExtraMs);
}

// =============================================================================
// DB Base Refresh & Startup Recovery
// =============================================================================

export async function refreshEquipmentTagBase(tagId: string, nowDate: Date = new Date()): Promise<void> {
  const state = getOrCreateTagState(tagId);
  if (state.refreshInFlight || state.pendingCloseCount > 0) return;
  state.refreshInFlight = true;
  try {
    const pool = getPostgresPool();
    const cal = getWibCalendarParts(nowDate);
    const todayStartMs = wibDayStartEpochMs(cal.todayIso);
    const todayEndMs = todayStartMs + 86400 * 1000;
    const { startMs: monthStartMs, endMs: monthEndMs } = wibMonthWindowEpochMs(cal.monthIso);

    const res = await pool.query(
      `SELECT
         to_char(started_at, 'YYYY-MM-DD HH24:MI:SS') AS started_str,
         to_char(ended_at, 'YYYY-MM-DD HH24:MI:SS') AS ended_str,
         duration_seconds::float AS duration_seconds,
         source
       FROM equipment_run_sessions
       WHERE tag_id = $1
         AND ended_at IS NOT NULL
       ORDER BY started_at ASC`,
      [tagId]
    );

    // If a session started closing while this query was in flight, avoid overwriting fresher in-memory totals
    if (state.pendingCloseCount > 0) return;

    let sumToday = 0;
    let sumMonth = 0;
    let sumTotal = 0;
    let cyclesToday = 0;
    let latestStart: string | null = null;
    let latestStop: string | null = null;
    const rawIntervals: Array<[number, number]> = [];

    for (const r of res.rows) {
      const src = String(r.source || "");
      if (src === "legacy_carryover") {
        const carrySec = Math.max(0, toFiniteNum(r.duration_seconds) ?? 0);
        sumTotal += carrySec;
        continue;
      }
      const sMs = wibStampToEpochMs(r.started_str);
      const eMs = wibStampToEpochMs(r.ended_str);
      if (!Number.isFinite(sMs) || !Number.isFinite(eMs) || eMs <= sMs) continue;

      rawIntervals.push([sMs, eMs]);
      latestStart = String(r.started_str);
      latestStop = String(r.ended_str);
    }

    for (const [sMs, eMs] of mergeIntervalsMs(rawIntervals)) {
      const dur = (eMs - sMs) / 1000;
      sumTotal += dur;

      const ovToday = computeOverlapSeconds(sMs, eMs, todayStartMs, todayEndMs);
      if (ovToday > 0) {
        sumToday += ovToday;
        cyclesToday += 1;
      }
      const ovMonth = computeOverlapSeconds(sMs, eMs, monthStartMs, monthEndMs);
      if (ovMonth > 0) {
        sumMonth += ovMonth;
      }
    }

    state.completedTodaySeconds = sumToday;
    state.completedMonthSeconds = sumMonth;
    state.completedTotalSeconds = sumTotal;
    state.completedTodayCycles = cyclesToday;
    state.trackedBaseDateIso = cal.todayIso;
    state.trackedBaseMonthIso = cal.monthIso;
    if (latestStart) state.lastKnownStartedAt = latestStart;
    if (latestStop) state.lastKnownStoppedAt = latestStop;
  } catch {
    // Non-fatal: keep last known in-memory base
  } finally {
    state.refreshInFlight = false;
  }
}

async function refreshAllTagBasesFromDb(nowDate: Date = new Date()): Promise<void> {
  const pool = getPostgresPool();
  const cal = getWibCalendarParts(nowDate);
  const todayStartMs = wibDayStartEpochMs(cal.todayIso);
  const todayEndMs = todayStartMs + 86400 * 1000;
  const { startMs: monthStartMs, endMs: monthEndMs } = wibMonthWindowEpochMs(cal.monthIso);

  const res = await pool.query(
    `SELECT
       tag_id,
       unit_id,
       category,
       to_char(started_at, 'YYYY-MM-DD HH24:MI:SS') AS started_str,
       to_char(ended_at, 'YYYY-MM-DD HH24:MI:SS') AS ended_str,
       duration_seconds::float AS duration_seconds,
       source
     FROM equipment_run_sessions
     WHERE ended_at IS NOT NULL
     ORDER BY tag_id ASC, started_at ASC`
  );

  const accByTag = new Map<
    string,
    {
      unitId: string;
      category: string;
      carryTotal: number;
      rawIntervals: Array<[number, number]>;
      latestStart: string | null;
      latestStop: string | null;
    }
  >();

  for (const r of res.rows) {
    const tagId = String(r.tag_id || "");
    if (!tagId) continue;
    let bucket = accByTag.get(tagId);
    if (!bucket) {
      bucket = {
        unitId: String(r.unit_id || inferEquipmentMetadata(tagId).unitId),
        category: String(r.category || inferEquipmentMetadata(tagId).category),
        carryTotal: 0,
        rawIntervals: [],
        latestStart: null,
        latestStop: null
      };
      accByTag.set(tagId, bucket);
    }

    const src = String(r.source || "");
    if (src === "legacy_carryover") {
      bucket.carryTotal += Math.max(0, toFiniteNum(r.duration_seconds) ?? 0);
      continue;
    }

    const sMs = wibStampToEpochMs(r.started_str);
    const eMs = wibStampToEpochMs(r.ended_str);
    if (!Number.isFinite(sMs) || !Number.isFinite(eMs) || eMs <= sMs) continue;

    bucket.rawIntervals.push([sMs, eMs]);
    bucket.latestStart = String(r.started_str);
    bucket.latestStop = String(r.ended_str);
  }

  for (const [tagId, b] of accByTag.entries()) {
    const state = getOrCreateTagState(tagId, b.unitId, b.category);
    if (state.pendingCloseCount > 0) continue;
    let sumToday = 0;
    let sumMonth = 0;
    let sumTotal = b.carryTotal;
    let cyclesToday = 0;
    for (const [sMs, eMs] of mergeIntervalsMs(b.rawIntervals)) {
      sumTotal += (eMs - sMs) / 1000;
      const ovToday = computeOverlapSeconds(sMs, eMs, todayStartMs, todayEndMs);
      if (ovToday > 0) {
        sumToday += ovToday;
        cyclesToday += 1;
      }
      const ovMonth = computeOverlapSeconds(sMs, eMs, monthStartMs, monthEndMs);
      if (ovMonth > 0) {
        sumMonth += ovMonth;
      }
    }
    state.completedTodaySeconds = sumToday;
    state.completedMonthSeconds = sumMonth;
    state.completedTotalSeconds = sumTotal;
    state.completedTodayCycles = cyclesToday;
    state.trackedBaseDateIso = cal.todayIso;
    state.trackedBaseMonthIso = cal.monthIso;
    if (b.latestStart) state.lastKnownStartedAt = b.latestStart;
    if (b.latestStop) state.lastKnownStoppedAt = b.latestStop;
  }
}

function closePendingResumeInDb(state: EquipmentTagState, pending: PendingResumeSession): void {
  const pool = getPostgresPool();
  const endMs = Math.max(pending.startedAtMs + 1000, pending.lastCheckpointMs);
  const endStr = formatWibStamp(new Date(endMs));
  const durSec = Number(Math.max(0, (endMs - pending.startedAtMs) / 1000).toFixed(2));
  pool
    .query(
      `UPDATE equipment_run_sessions
       SET ended_at = $1::timestamp, duration_seconds = $2
       WHERE id = $3 AND ended_at IS NULL`,
      [endStr, durSec, pending.dbId]
    )
    .then(() => refreshEquipmentTagBase(state.tagId, new Date()))
    .catch(() => {});
}

function startActiveSession(
  state: EquipmentTagState,
  nowMs: number,
  syncedTs: Date,
  source: string,
  offlineGraceMs: number,
  maxTickGapMs: number
): void {
  const startedAtStr = formatWibStamp(syncedTs);
  const session: ActiveSession = {
    dbId: null,
    startedAtMs: nowMs,
    startedAtStr,
    lastOnlineRunMs: nowMs,
    lastHeartbeatWallMs: Date.now(),
    lastTickOnline: true,
    lastCheckpointAtMs: nowMs,
    offlineGraceMs,
    maxTickGapMs,
    source,
    openingPromise: null
  };
  state.activeSession = session;
  state.lastKnownStartedAt = startedAtStr;

  const pool = getPostgresPool();
  session.openingPromise = pool
    .query(
      `INSERT INTO equipment_run_sessions (tag_id, unit_id, category, started_at, ended_at, duration_seconds, source)
       VALUES ($1, $2, $3, $4::timestamp, NULL, 0, $5)
       RETURNING id`,
      [state.tagId, state.unitId, state.category, startedAtStr, source]
    )
    .then((res) => {
      const id = res.rows[0]?.id ? Number(res.rows[0].id) : null;
      session.dbId = id;
      return id;
    })
    .catch((err) => {
      logger.warn({ err: (err as any)?.message, tagId: state.tagId }, "equipment_run_sessions open insert note");
      return null;
    });
}

function closeActiveSessionNow(state: EquipmentTagState, endMsRaw: number, syncedTs: Date): void {
  const closed = state.activeSession;
  if (!closed) return;
  state.activeSession = null;

  const endMs = Math.max(closed.startedAtMs, endMsRaw);
  const endStr = formatWibStamp(new Date(endMs));
  const durSec = Number(Math.max(0, (endMs - closed.startedAtMs) / 1000).toFixed(2));

  const cal = getWibCalendarParts(syncedTs);
  const todayStartMs = wibDayStartEpochMs(cal.todayIso);
  const todayEndMs = todayStartMs + 86400 * 1000;
  const { startMs: monthStartMs, endMs: monthEndMs } = wibMonthWindowEpochMs(cal.monthIso);

  if (state.trackedBaseDateIso === cal.todayIso) {
    const ovToday = computeOverlapSeconds(closed.startedAtMs, endMs, todayStartMs, todayEndMs);
    if (ovToday > 0) {
      state.completedTodaySeconds += ovToday;
      state.completedTodayCycles += 1;
    }
  }
  if (state.trackedBaseMonthIso === cal.monthIso) {
    state.completedMonthSeconds += computeOverlapSeconds(closed.startedAtMs, endMs, monthStartMs, monthEndMs);
  }
  state.completedTotalSeconds += durSec;
  state.lastKnownStoppedAt = endStr;
  state.pendingCloseCount += 1;

  const finalizeDb = async () => {
    try {
      const dbId = closed.dbId ?? (closed.openingPromise ? await closed.openingPromise : null);
      if (dbId !== null) {
        await getPostgresPool().query(
          `UPDATE equipment_run_sessions
           SET ended_at = $1::timestamp, duration_seconds = $2
           WHERE id = $3`,
          [endStr, durSec, dbId]
        );
      } else if (durSec > 0) {
        // Fallback insert if initial open INSERT failed transiently while DB was reconnecting
        await getPostgresPool().query(
          `INSERT INTO equipment_run_sessions (tag_id, unit_id, category, started_at, ended_at, duration_seconds, source)
           VALUES ($1, $2, $3, $4::timestamp, $5::timestamp, $6, $7)`,
          [state.tagId, state.unitId, state.category, closed.startedAtStr, endStr, durSec, closed.source]
        );
      }
    } catch (err) {
      logger.warn({ err: (err as any)?.message, tagId: state.tagId }, "equipment_run_sessions close update note");
    } finally {
      state.pendingCloseCount = Math.max(0, state.pendingCloseCount - 1);
      if (state.pendingCloseCount === 0) {
        await refreshEquipmentTagBase(state.tagId, syncedTs);
      }
    }
  };
  void finalizeDb();
}

function sweepStaleOpenSessions(): void {
  const nowWallMs = Date.now();
  const nowDate = new Date(nowWallMs);
  for (const state of tagStates.values()) {
    if (state.pendingResume && nowWallMs - state.pendingResume.createdWallMs > RESUME_TICK_WINDOW_MS) {
      const pending = state.pendingResume;
      state.pendingResume = null;
      closePendingResumeInDb(state, pending);
    }
    if (state.activeSession) {
      // Compare strictly in local wall-clock domain (Date.now() - lastHeartbeatWallMs)
      // so NTP/clock offset between Date.now() and getSyncedNow() NEVER falsely splits active sessions!
      const maxSilentMs = Math.max(
        state.activeSession.offlineGraceMs,
        state.activeSession.maxTickGapMs,
        15_000
      );
      if (nowWallMs - state.activeSession.lastHeartbeatWallMs > maxSilentMs) {
        const lastConfirmedMs = state.activeSession.lastOnlineRunMs;
        closeActiveSessionNow(state, lastConfirmedMs, new Date(lastConfirmedMs));
      }
    }
    const cal = getWibCalendarParts(nowDate);
    if (trackerInitialized && state.trackedBaseDateIso && state.trackedBaseDateIso !== cal.todayIso) {
      void refreshEquipmentTagBase(state.tagId, nowDate);
    }
  }
}

/**
 * Initializes the unified equipment run-hours tracker at backend startup:
 * 1. Recovers recent pre-restart open sessions (<= 2 min) or closes older ones at last checkpoint
 * 2. Loads exact completed totals (including `legacy_carryover`) for every tag into memory
 * 3. Starts the background stale-session watchdog
 */
export async function initEquipmentRunHoursTracker(): Promise<void> {
  if (trackerInitialized) return;
  if (trackerInitPromise) return trackerInitPromise;

  trackerInitPromise = (async () => {
    try {
      const pool = getPostgresPool();
      const openRes = await pool.query(
        `SELECT
           id,
           tag_id,
           unit_id,
           category,
           to_char(started_at, 'YYYY-MM-DD HH24:MI:SS') AS started_str,
           duration_seconds::float AS duration_seconds,
           source
         FROM equipment_run_sessions
         WHERE ended_at IS NULL
         ORDER BY tag_id ASC, started_at DESC`
      );

      const nowMs = Date.now();
      const seenOpenByTag = new Set<string>();

      for (const row of openRes.rows) {
        const tagId = String(row.tag_id || "");
        if (!tagId) continue;
        const state = getOrCreateTagState(tagId, row.unit_id, row.category);
        const startedAtMs = wibStampToEpochMs(row.started_str);
        const durSec = Math.max(0, toFiniteNum(row.duration_seconds) ?? 0);
        const lastCheckpointMs = Number.isFinite(startedAtMs) ? startedAtMs + durSec * 1000 : nowMs;
        const isNewestForTag = !seenOpenByTag.has(tagId);
        seenOpenByTag.add(tagId);

        if (isNewestForTag && Number.isFinite(startedAtMs) && Math.abs(nowMs - lastCheckpointMs) <= RESUME_INIT_WINDOW_MS) {
          state.pendingResume = {
            dbId: Number(row.id),
            startedAtMs,
            startedAtStr: String(row.started_str),
            lastCheckpointMs,
            createdWallMs: nowMs,
            durationSec: durSec,
            source: String(row.source || "live")
          };
        } else {
          const endMs = Number.isFinite(startedAtMs) ? Math.max(startedAtMs + 1000, lastCheckpointMs) : nowMs;
          const finalDur = Number.isFinite(startedAtMs)
            ? Number(Math.max(0, (endMs - startedAtMs) / 1000).toFixed(2))
            : durSec;
          await pool.query(
            `UPDATE equipment_run_sessions
             SET ended_at = $1::timestamp, duration_seconds = $2
             WHERE id = $3 AND ended_at IS NULL`,
            [formatWibStamp(new Date(endMs)), finalDur, Number(row.id)]
          );
        }
      }

      await refreshAllTagBasesFromDb(new Date());
      trackerInitialized = true;

      if (!watchdogTimer) {
        watchdogTimer = setInterval(sweepStaleOpenSessions, WATCHDOG_INTERVAL_MS);
        if (typeof watchdogTimer.unref === "function") {
          watchdogTimer.unref();
        }
      }
    } catch (err) {
      logger.warn({ err: (err as any)?.message }, "initEquipmentRunHoursTracker deferred (will retry)");
      trackerInitPromise = null;
    }
  })();

  return trackerInitPromise;
}

// =============================================================================
// Core Event-Sourced Status Tick Recorder (Used by Cooling Tower, DW-3, Ingest)
// =============================================================================

export function recordEquipmentRunTick(opts: EquipmentRunTickOptions): void {
  const tagId = String(opts.tagId || "").trim();
  if (!tagId) return;

  if (!trackerInitialized && !trackerInitPromise) {
    void initEquipmentRunHoursTracker();
  }

  const syncedTs = opts.timestamp instanceof Date && !Number.isNaN(opts.timestamp.getTime())
    ? opts.timestamp
    : new Date();
  const nowMs = syncedTs.getTime();
  const source = opts.source || "live_poll";
  const offlineGraceMs = opts.offlineGraceMs ?? 10_000;
  const maxTickGapMs = opts.maxTickGapMs ?? 20_000;

  const state = getOrCreateTagState(tagId, opts.unitId, opts.category);
  const cal = getWibCalendarParts(syncedTs);

  // Trigger clean DB base refresh right after WIB midnight rollover
  if (trackerInitialized && state.trackedBaseDateIso && state.trackedBaseDateIso !== cal.todayIso) {
    void refreshEquipmentTagBase(tagId, syncedTs);
  }

  // Handle seamless resume of a recent pre-restart open session on first confirmed online reading
  if (state.pendingResume && opts.isOnline) {
    const pending = state.pendingResume;
    state.pendingResume = null;
    if (opts.isRunning && Math.abs(nowMs - pending.lastCheckpointMs) <= RESUME_TICK_WINDOW_MS) {
      state.activeSession = {
        dbId: pending.dbId,
        startedAtMs: pending.startedAtMs,
        startedAtStr: pending.startedAtStr,
        lastOnlineRunMs: nowMs,
        lastHeartbeatWallMs: Date.now(),
        lastTickOnline: true,
        lastCheckpointAtMs: nowMs,
        offlineGraceMs,
        maxTickGapMs,
        source: pending.source || source,
        openingPromise: null
      };
      state.lastKnownStartedAt = pending.startedAtStr;
      return;
    } else {
      closePendingResumeInDb(state, pending);
    }
  }

  if (opts.isOnline && opts.isRunning) {
    if (!state.activeSession) {
      // Rising edge: STOP -> RUN
      startActiveSession(state, nowMs, syncedTs, source, offlineGraceMs, maxTickGapMs);
    } else {
      const nowWallMs = Date.now();
      const wallDeltaMs = Math.max(0, nowWallMs - state.activeSession.lastHeartbeatWallMs);
      const tsDeltaMs = nowMs - state.activeSession.lastOnlineRunMs;

      // Detect genuine silence gap vs mid-session NTP/clock recalibration shift:
      // - If wall-clock silence exceeded maxTickGapMs, it's a real gap -> split cleanly at lastOnlineRunMs.
      // - If wall-clock ticked normally (200ms..maxTickGapMs) while syncedTs jumped backward or > maxTickGapMs
      //   (due to periodic NTP recalibration), advance smoothly by wallDeltaMs so the session never jumps or resets!
      const isGenuineGap =
        wallDeltaMs > maxTickGapMs || (wallDeltaMs < 200 && tsDeltaMs > maxTickGapMs);

      if (isGenuineGap) {
        const lastConfirmedMs = state.activeSession.lastOnlineRunMs;
        closeActiveSessionNow(state, lastConfirmedMs, new Date(lastConfirmedMs));
        startActiveSession(state, nowMs, syncedTs, source, offlineGraceMs, maxTickGapMs);
        return;
      }

      const isClockStep =
        tsDeltaMs < 0 || (wallDeltaMs >= 200 && Math.abs(tsDeltaMs - wallDeltaMs) > 5_000);
      const effectiveNowMs = isClockStep
        ? state.activeSession.lastOnlineRunMs + wallDeltaMs
        : nowMs;

      // Ongoing confirmed RUN: advance monotonically & checkpoint every 15s
      state.activeSession.lastOnlineRunMs = Math.max(state.activeSession.lastOnlineRunMs, effectiveNowMs);
      state.activeSession.lastHeartbeatWallMs = nowWallMs;
      state.activeSession.lastTickOnline = true;
      state.activeSession.offlineGraceMs = offlineGraceMs;
      state.activeSession.maxTickGapMs = maxTickGapMs;

      if (
        state.activeSession.dbId !== null &&
        state.activeSession.lastOnlineRunMs - state.activeSession.lastCheckpointAtMs >= CHECKPOINT_INTERVAL_MS
      ) {
        state.activeSession.lastCheckpointAtMs = state.activeSession.lastOnlineRunMs;
        const durSec = Number(
          Math.max(0, (state.activeSession.lastOnlineRunMs - state.activeSession.startedAtMs) / 1000).toFixed(2)
        );
        const sid = state.activeSession.dbId;
        getPostgresPool()
          .query(
            `UPDATE equipment_run_sessions
             SET duration_seconds = $1
             WHERE id = $2 AND ended_at IS NULL`,
            [durSec, sid]
          )
          .catch(() => {});
      }
    }
  } else if (opts.isOnline && !opts.isRunning) {
    // Confirmed falling edge: RUN -> STOP (clamp endMs smoothly if clock stepped backward mid-session)
    if (state.activeSession) {
      const nowWallMs = Date.now();
      const wallDeltaMs = Math.max(0, nowWallMs - state.activeSession.lastHeartbeatWallMs);
      const tsDeltaMs = nowMs - state.activeSession.lastOnlineRunMs;
      const isClockStep =
        tsDeltaMs < 0 || (wallDeltaMs >= 200 && Math.abs(tsDeltaMs - wallDeltaMs) > 5_000);
      const stopEndMs = isClockStep
        ? state.activeSession.lastOnlineRunMs + Math.min(wallDeltaMs, state.activeSession.maxTickGapMs)
        : Math.max(state.activeSession.lastOnlineRunMs, nowMs);
      closeActiveSessionNow(state, stopEndMs, new Date(stopEndMs));
    }
  } else {
    // Offline / bad quality reading: NEVER count offline time as runtime!
    if (state.activeSession) {
      state.activeSession.lastTickOnline = false;
      const offlineDurationMs = nowMs - state.activeSession.lastOnlineRunMs;
      if (offlineGraceMs <= 0 || offlineDurationMs >= offlineGraceMs) {
        closeActiveSessionNow(state, state.activeSession.lastOnlineRunMs, syncedTs);
      }
    }
  }
}

/**
 * Backward-compatible wrapper for telemetry ingestion & legacy callers.
 */
export const updateRunningHours = async (
  tagId: string,
  newState: boolean,
  timestamp: Date,
  opts?: Partial<EquipmentRunTickOptions>
): Promise<void> => {
  recordEquipmentRunTick({
    tagId,
    unitId: opts?.unitId,
    category: opts?.category,
    isOnline: opts?.isOnline ?? true,
    isRunning: Boolean(newState),
    timestamp,
    source: opts?.source ?? "live_poll",
    offlineGraceMs: opts?.offlineGraceMs ?? 10_000,
    maxTickGapMs: opts?.maxTickGapMs ?? 20_000
  });
};

// =============================================================================
// Live Snapshot, Global Running-Hours Map & Monthly Daily Breakdown Queries
// =============================================================================

export function getEquipmentRunHoursLive(tagId: string, nowDate: Date = new Date()): EquipmentRunHoursLive {
  const state = tagStates.get(tagId);
  const nowMs = nowDate.getTime();
  const cal = getWibCalendarParts(nowDate);
  const todayStartMs = wibDayStartEpochMs(cal.todayIso);
  const { startMs: monthStartMs } = wibMonthWindowEpochMs(cal.monthIso);

  if (!state) {
    return {
      todaySeconds: 0,
      todayHours: 0,
      monthSeconds: 0,
      monthHours: 0,
      totalSeconds: 0,
      totalHours: 0,
      currentSessionSeconds: 0,
      todayCycles: 0,
      lastStartedAt: null,
      lastStoppedAt: null
    };
  }

  const active = state.activeSession;
  const activeEndMs = active ? getActiveEffectiveEndMs(active) : 0;

  const currentSessionSec = active ? Math.max(0, (activeEndMs - active.startedAtMs) / 1000) : 0;
  const activeTodaySec = active ? Math.max(0, (activeEndMs - Math.max(active.startedAtMs, todayStartMs)) / 1000) : 0;
  const activeMonthSec = active ? Math.max(0, (activeEndMs - Math.max(active.startedAtMs, monthStartMs)) / 1000) : 0;

  const baseTodaySec = state.trackedBaseDateIso === cal.todayIso ? state.completedTodaySeconds : 0;
  const baseTodayCycles = state.trackedBaseDateIso === cal.todayIso ? state.completedTodayCycles : 0;
  const baseMonthSec = state.trackedBaseMonthIso === cal.monthIso ? state.completedMonthSeconds : 0;

  const todaySec = Math.max(0, baseTodaySec + activeTodaySec);
  const monthSec = Math.max(0, baseMonthSec + activeMonthSec);
  const totalSec = Math.max(0, state.completedTotalSeconds + currentSessionSec);

  return {
    todaySeconds: Math.floor(todaySec),
    todayHours: Number((todaySec / 3600).toFixed(2)),
    monthSeconds: Math.floor(monthSec),
    monthHours: Number((monthSec / 3600).toFixed(2)),
    totalSeconds: Math.floor(totalSec),
    totalHours: Number((totalSec / 3600).toFixed(2)),
    currentSessionSeconds: Math.floor(currentSessionSec),
    todayCycles: baseTodayCycles + (active ? 1 : 0),
    lastStartedAt: active ? active.startedAtStr : state.lastKnownStartedAt,
    lastStoppedAt: state.lastKnownStoppedAt
  };
}

/**
 * Returns live cumulative running hours (in hours) for ALL tracked equipment tags
 * directly from unified `equipment_run_sessions` + live in-progress sessions.
 * Used by `/analytics/running-hours` and Maintenance Task / Baseline controllers.
 */
export async function getAllEquipmentRunningHoursMap(nowDate: Date = new Date()): Promise<Record<string, number>> {
  if (!trackerInitialized) {
    await initEquipmentRunHoursTracker();
  }
  const pool = getPostgresPool();
  const nowMs = nowDate.getTime();

  const res = await pool.query(
    `SELECT
       tag_id,
       to_char(started_at, 'YYYY-MM-DD HH24:MI:SS') AS started_str,
       to_char(ended_at, 'YYYY-MM-DD HH24:MI:SS') AS ended_str,
       duration_seconds::float AS duration_seconds,
       source
     FROM equipment_run_sessions
     WHERE ended_at IS NOT NULL OR source = 'legacy_carryover'
     ORDER BY tag_id ASC, started_at ASC`
  );

  const carryByTag = new Map<string, number>();
  const intervalsByTag = new Map<string, Array<[number, number]>>();
  for (const r of res.rows) {
    const tagId = String(r.tag_id || "");
    if (!tagId) continue;
    if (String(r.source || "") === "legacy_carryover") {
      carryByTag.set(tagId, (carryByTag.get(tagId) ?? 0) + Math.max(0, toFiniteNum(r.duration_seconds) ?? 0));
      continue;
    }
    const sMs = wibStampToEpochMs(r.started_str);
    const eMs = wibStampToEpochMs(r.ended_str);
    if (!Number.isFinite(sMs) || !Number.isFinite(eMs) || eMs <= sMs) continue;
    let list = intervalsByTag.get(tagId);
    if (!list) {
      list = [];
      intervalsByTag.set(tagId, list);
    }
    list.push([sMs, eMs]);
  }

  const secondsByTag = new Map<string, number>();
  const allDbTags = new Set<string>([...carryByTag.keys(), ...intervalsByTag.keys()]);
  for (const tagId of allDbTags) {
    let sec = carryByTag.get(tagId) ?? 0;
    const ivs = intervalsByTag.get(tagId);
    if (ivs) {
      for (const [sMs, eMs] of mergeIntervalsMs(ivs)) {
        sec += (eMs - sMs) / 1000;
      }
    }
    secondsByTag.set(tagId, Math.max(0, sec));
  }

  // Overlay live in-progress sessions and pending-close totals for exact monotonic live values
  for (const [tagId, state] of tagStates.entries()) {
    const baseSec = state.pendingCloseCount > 0
      ? state.completedTotalSeconds
      : (secondsByTag.get(tagId) ?? state.completedTotalSeconds);
    let activeSec = 0;
    if (state.activeSession) {
      const endMs = getActiveEffectiveEndMs(state.activeSession);
      activeSec = Math.max(0, (endMs - state.activeSession.startedAtMs) / 1000);
    }
    secondsByTag.set(tagId, Math.max(0, baseSec + activeSec));
  }

  const out: Record<string, number> = {};
  for (const [tagId, sec] of secondsByTag.entries()) {
    out[tagId] = Number((sec / 3600).toFixed(4));
  }
  return out;
}

export async function getEquipmentTotalRunningHours(tagId: string, nowDate: Date = new Date()): Promise<number> {
  if (!tagId) return 0;
  const map = await getAllEquipmentRunningHoursMap(nowDate);
  return map[tagId] ?? 0;
}

export interface EquipmentRunHoursDetailed extends EquipmentRunHoursLive {
  isRunning: boolean;
}

export async function getAllEquipmentRunningHoursDetailedMap(
  unitId?: string,
  nowDate: Date = new Date()
): Promise<Record<string, EquipmentRunHoursDetailed>> {
  if (!trackerInitialized) {
    await initEquipmentRunHoursTracker();
  }
  const pool = getPostgresPool();
  const params: any[] = [];
  let sql = `SELECT DISTINCT tag_id FROM equipment_run_sessions`;
  if (unitId) {
    sql += ` WHERE unit_id = $1`;
    params.push(unitId);
  }
  const res = await pool.query(sql, params);
  const tagSet = new Set<string>();
  for (const r of res.rows) {
    if (r.tag_id) tagSet.add(String(r.tag_id));
  }
  for (const [tagId, st] of tagStates.entries()) {
    if (!unitId || st.unitId === unitId) {
      tagSet.add(tagId);
    }
  }

  // Hydrate any tag present in DB that hasn't ticked in memory yet
  const unhydrated = Array.from(tagSet).filter((t) => !tagStates.has(t));
  if (unhydrated.length > 0) {
    await Promise.all(unhydrated.map((t) => refreshEquipmentTagBase(t, nowDate)));
  }

  const out: Record<string, EquipmentRunHoursDetailed> = {};
  for (const tagId of tagSet) {
    const live = getEquipmentRunHoursLive(tagId, nowDate);
    const st = tagStates.get(tagId);
    out[tagId] = {
      ...live,
      isRunning: Boolean(st?.activeSession)
    };
  }
  return out;
}

/**
 * Queries exact daily run hours for ANY equipment `tagId` across every calendar day of `targetMonthIso` (`YYYY-MM`),
 * clipping cross-midnight sessions to exact WIB day boundaries and merging live active runtime for today.
 * Excludes `source = 'legacy_carryover'` so daily bars reflect strictly actual recorded ON->OFF sessions.
 */
export async function queryEquipmentMonthlyRunHours(
  tagId: string,
  targetMonthIso: string,
  opts?: { extraCoverageDateIso?: string | null; nowDate?: Date }
): Promise<EquipmentMonthlyRunHours> {
  if (!trackerInitialized) {
    await initEquipmentRunHoursTracker();
  }
  const pool = getPostgresPool();
  const nowDate = opts?.nowDate ?? new Date();
  const nowMs = nowDate.getTime();
  const cal = getWibCalendarParts(nowDate);
  const [yrStr, moStr] = targetMonthIso.split("-");
  const yr = Number(yrStr);
  const mo = Number(moStr);
  const { startMs: monthStartMs, endMs: monthEndMs, daysInMonth } = wibMonthWindowEpochMs(targetMonthIso);
  const pad = (n: number) => String(n).padStart(2, "0");
  const monthStartStr = `${targetMonthIso}-01 00:00:00`;
  const monthEndStr = `${targetMonthIso}-${pad(daysInMonth)} 23:59:59`;

  const [sessionsRes, coverageRes] = await Promise.all([
    pool.query(
      `SELECT
         id,
         to_char(started_at, 'YYYY-MM-DD HH24:MI:SS') AS started_str,
         to_char(ended_at, 'YYYY-MM-DD HH24:MI:SS') AS ended_str,
         duration_seconds::float AS duration_seconds
       FROM equipment_run_sessions
       WHERE tag_id = $1
         AND source <> 'legacy_carryover'
         AND started_at <= $3::timestamp
         AND COALESCE(ended_at, $4::timestamp) >= $2::timestamp
       ORDER BY started_at ASC`,
      [tagId, monthStartStr, monthEndStr, formatWibStamp(nowDate)]
    ),
    pool
      .query(
        `SELECT MIN(started_at::date) AS min_date
         FROM equipment_run_sessions
         WHERE tag_id = $1
           AND source <> 'legacy_carryover'`,
        [tagId]
      )
      .catch(() => ({ rows: [{ min_date: null }] }))
  ]);

  let earliestCoverageIso: string | null = null;
  if (coverageRes.rows[0]?.min_date) {
    const raw = coverageRes.rows[0].min_date;
    earliestCoverageIso = raw instanceof Date ? raw.toISOString().slice(0, 10) : String(raw).slice(0, 10);
  }
  if (opts?.extraCoverageDateIso) {
    if (!earliestCoverageIso || opts.extraCoverageDateIso < earliestCoverageIso) {
      earliestCoverageIso = opts.extraCoverageDateIso;
    }
  }

  const daySeconds = new Array<number>(daysInMonth).fill(0);
  const dayCycles = new Array<number>(daysInMonth).fill(0);

  const accumulateSegment = (segStartMs: number, segEndMs: number) => {
    if (!Number.isFinite(segStartMs) || !Number.isFinite(segEndMs) || segEndMs <= segStartMs) return;
    const clippedStart = Math.max(segStartMs, monthStartMs);
    const clippedEnd = Math.min(segEndMs, monthEndMs);
    if (clippedEnd <= clippedStart) return;

    const firstDayIdx = Math.max(0, Math.floor((clippedStart - monthStartMs) / (86400 * 1000)));
    const lastDayIdx = Math.min(daysInMonth - 1, Math.floor((clippedEnd - 1 - monthStartMs) / (86400 * 1000)));
    for (let dIdx = firstDayIdx; dIdx <= lastDayIdx; dIdx++) {
      const dStart = monthStartMs + dIdx * 86400 * 1000;
      const dEnd = dStart + 86400 * 1000;
      const ov = computeOverlapSeconds(clippedStart, clippedEnd, dStart, dEnd);
      if (ov > 0) {
        daySeconds[dIdx] += ov;
        dayCycles[dIdx] += 1;
      }
    }
  };

  const state = tagStates.get(tagId);
  const active = state?.activeSession ?? null;
  const rawSegments: Array<[number, number]> = [];

  for (const r of sessionsRes.rows) {
    if (!r.ended_str) {
      if (active && (active.dbId === Number(r.id) || active.startedAtStr === r.started_str)) {
        continue;
      }
      const sMs = wibStampToEpochMs(r.started_str);
      const dur = Math.max(0, toFiniteNum(r.duration_seconds) ?? 0);
      if (Number.isFinite(sMs) && dur > 0) rawSegments.push([sMs, sMs + dur * 1000]);
      continue;
    }
    const sMs = wibStampToEpochMs(r.started_str);
    const eMs = wibStampToEpochMs(r.ended_str);
    if (Number.isFinite(sMs) && Number.isFinite(eMs) && eMs > sMs) {
      rawSegments.push([sMs, eMs]);
    }
  }

  if (active) {
    const activeEnd = getActiveEffectiveEndMs(active);
    if (activeEnd > active.startedAtMs) {
      rawSegments.push([active.startedAtMs, activeEnd]);
    }
  }

  for (const [sMs, eMs] of mergeIntervalsMs(rawSegments)) {
    accumulateSegment(sMs, eMs);
  }

  const monthNamesId = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
  const moLabel = monthNamesId[mo - 1] || moStr;

  const days: EquipmentDailyRunHoursPoint[] = [];
  let totalMonthSeconds = 0;
  let totalMonthCycles = 0;
  let activeDaysCount = 0;

  for (let d = 1; d <= daysInMonth; d++) {
    const dd = pad(d);
    const dateIso = `${targetMonthIso}-${dd}`;
    const isToday = dateIso === cal.todayIso;
    const isFuture = dateIso > cal.todayIso;
    const sec = daySeconds[d - 1];
    const cyc = dayCycles[d - 1];
    const isCovered =
      !isFuture &&
      (sec > 0 || isToday || (earliestCoverageIso !== null && dateIso >= earliestCoverageIso));

    const runHours = isCovered ? Number((sec / 3600).toFixed(2)) : null;
    if (isCovered) {
      totalMonthSeconds += sec;
      totalMonthCycles += cyc;
      activeDaysCount += 1;
    }

    days.push({
      date: dateIso,
      dayLabel: dd,
      fullLabel: `${dd} ${moLabel} ${yrStr}`,
      runHours,
      runSeconds: isCovered ? Math.round(sec) : 0,
      cycles: isCovered ? cyc : 0,
      isToday,
      hasData: isCovered
    });
  }

  const totalMonthHours = Number((totalMonthSeconds / 3600).toFixed(2));
  const avgDailyHours = activeDaysCount > 0 ? Number((totalMonthHours / activeDaysCount).toFixed(2)) : null;

  return {
    tagId,
    month: targetMonthIso,
    daysInMonth,
    days,
    totalMonthHours,
    totalMonthSeconds: Math.round(totalMonthSeconds),
    totalMonthCycles,
    avgDailyHours,
    activeDaysCount,
    hasData: activeDaysCount > 0
  };
}
