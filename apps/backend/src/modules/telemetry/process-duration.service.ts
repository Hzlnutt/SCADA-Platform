import { getPostgresPool } from "../../database/postgres";
import { logger } from "../../config/logger.config";
import { getSocketServer } from "../../services/socket.manager";

/**
 * 24/7 Server-Side Machine Process Duration Engine (`machine_process_durations`)
 *
 * Designed for batch-based thermal/sterilization processes (e.g. Cooling Tower WF1-U3 / ST-3:
 * HEATING -> STERIL -> COOLING -> STANDBY) with Jumo Batch Number & Jumo Pieces / LOT support:
 * - Event-sourced phase sessions driven strictly by confirmed online live 1s polling ticks
 * - Per-(unitId, machineCode) in-memory state machine: zero race conditions & zero duplicate rows
 * - 15-second periodic checkpoints to PostgreSQL so unexpected restarts lose near-zero duration
 * - Startup recovery: resumes recent open sessions (<= 3 min) and closes stale ones at last checkpoint
 * - Offline & STANDBY strict protection: immediately stops at STANDBY (00:00:00) and never counts
 *   network/API outages or unobserved gaps as active process duration
 * - Auto-groups Heating, Sterilization, and Cooling phases into per-batch summaries matching
 *   Ignition's "List of Duration ST3 Process" layout while preserving full per-session logs
 */

export type ProcessPhase = "HEATING" | "STERIL" | "COOLING";
export type ProcessStatus = ProcessPhase | "STANDBY" | "OFFLINE";

export interface MachineProcessTickOptions {
  unitId: string;
  machineCode: string;
  isOnline: boolean;
  phase: ProcessPhase | "STANDBY";
  jumoBatchNumber?: string | null;
  jumoPieces?: string | null;
  lot?: string | null;
  timestamp?: Date;
  source?: string;
  offlineGraceMs?: number;
  maxTickGapMs?: number;
}

export interface ProcessDurationSessionItem {
  id: string;
  dbId: number | null;
  batchKey: string;
  date: string; // YYYY-MM-DD (WIB)
  jumoBatchNumber: string | null;
  jumoPieces: string | null;
  lot: string | null;
  phase: ProcessPhase;
  startedAtMs: number;
  endedAtMs: number | null;
  startTime: string; // HH:mm:ss (WIB)
  endTime: string | null; // HH:mm:ss (WIB)
  durationSeconds: number;
  isLive: boolean;
}

export interface ProcessDurationBatchItem {
  batchKey: string;
  date: string;
  jumoBatchNumber: string | null;
  jumoPieces: string | null;
  lot: string | null;
  heatingSec: number;
  heatingMin: number;
  sterilSec: number;
  sterilMin: number;
  coolingSec: number;
  coolingMin: number;
  totalSec: number;
  totalMin: number;
  startedAtMs: number;
  endedAtMs: number | null;
  startTime: string;
  endTime: string | null;
  activePhase: ProcessPhase | null;
  isLive: boolean;
  sessionCount: number;
}

export interface ProcessDurationCurrentState {
  phase: ProcessStatus;
  isOnline: boolean;
  jumoBatchNumber: string | null;
  jumoPieces: string | null;
  lot: string | null;
  activeSession: ProcessDurationSessionItem | null;
  serverNowMs: number;
}

export interface MachineProcessDurationsResponse {
  unitId: string;
  machineCode: string;
  serverNowMs: number;
  current: ProcessDurationCurrentState;
  batches: ProcessDurationBatchItem[];
  sessions: ProcessDurationSessionItem[];
  summary: {
    totalBatches: number;
    totalSessions: number;
    heating: { count: number; seconds: number };
    steril: { count: number; seconds: number };
    cooling: { count: number; seconds: number };
  };
}

interface ActivePhaseSession {
  dbId: number | null;
  batchKey: string;
  jumoBatchNumber: string | null;
  jumoPieces: string | null;
  lot: string | null;
  phase: ProcessPhase;
  startedAtMs: number;
  startedAtStr: string;
  dateStr: string;
  startTimeStr: string;
  lastOnlineTickMs: number;
  lastHeartbeatWallMs: number;
  lastCheckpointWallMs: number;
  offlineGraceMs: number;
  maxTickGapMs: number;
  source: string;
  openingPromise: Promise<number | null> | null;
}

interface PendingResumePhaseSession {
  dbId: number;
  batchKey: string;
  jumoBatchNumber: string | null;
  jumoPieces: string | null;
  lot: string | null;
  phase: ProcessPhase;
  startedAtMs: number;
  startedAtStr: string;
  dateStr: string;
  startTimeStr: string;
  lastCheckpointMs: number;
  lastCheckpointStr: string;
  createdWallMs: number;
  source: string;
}

interface MachineProcessState {
  unitId: string;
  machineCode: string;
  currentPhase: ProcessStatus;
  isOnline: boolean;
  latestJumoBatchNumber: string | null;
  latestJumoPieces: string | null;
  latestLot: string | null;
  activeSession: ActivePhaseSession | null;
  pendingResume: PendingResumePhaseSession | null;
  lastBatchKey: string | null;
  lastBatchJumoNumber: string | null;
  lastBatchLot: string | null;
  lastBatchEndedAtMs: number;
  lastBatchPhases: Set<ProcessPhase>;
  dailyBatchSeqDate: string;
  dailyBatchSeqNum: number;
}

const CHECKPOINT_INTERVAL_MS = 15_000;
const RESUME_INIT_WINDOW_MS = 180_000;
const RESUME_TICK_WINDOW_MS = 240_000;
const WATCHDOG_INTERVAL_MS = 30_000;
const SAME_BATCH_MAX_STANDBY_GAP_MS = 2 * 3600 * 1000; // 2 hours max gap between phases of the same batch
const REPEAT_HEATING_NEW_BATCH_GAP_MS = 5 * 60 * 1000; // 5 min standby before a new Heating starts a new batch

const machineStates = new Map<string, MachineProcessState>();
let trackerInitialized = false;
let trackerInitPromise: Promise<void> | null = null;
let watchdogTimer: NodeJS.Timeout | null = null;

function stateMapKey(unitId: string, machineCode: string): string {
  return `${unitId}::${machineCode.toUpperCase()}`;
}

export function formatWibDateTimeParts(d: Date): {
  dateStr: string;
  timeStr: string;
  tStampStr: string;
} {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  });
  const parts = formatter.formatToParts(d);
  const get = (type: string) => parts.find((p) => p.type === type)?.value || "00";
  const yr = get("year");
  const mo = get("month");
  const dy = get("day");
  const hr = String(parseInt(get("hour"), 10) % 24).padStart(2, "0");
  const mi = get("minute");
  const sc = get("second");
  const dateStr = `${yr}-${mo}-${dy}`;
  const timeStr = `${hr}:${mi}:${sc}`;
  return {
    dateStr,
    timeStr,
    tStampStr: `${dateStr} ${timeStr}`
  };
}

function parseWibTimestampToMs(raw: unknown): number {
  if (raw instanceof Date) {
    return raw.getTime();
  }
  const s = String(raw || "").trim();
  if (!s) return Date.now();
  // Format "YYYY-MM-DD HH:MM:SS(.sss)" stored as WIB TIMESTAMP WITHOUT TIME ZONE
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/.test(s) && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(s)) {
    const iso = s.replace(" ", "T") + "+07:00";
    const ms = Date.parse(iso);
    if (Number.isFinite(ms)) return ms;
  }
  const fallback = Date.parse(s);
  return Number.isFinite(fallback) ? fallback : Date.now();
}

function cleanOptionalText(val: unknown): string | null {
  if (val === undefined || val === null) return null;
  const s = String(val).trim();
  if (!s) return null;
  const lower = s.toLowerCase();
  if (lower === "null" || lower === "undefined" || lower === "xx" || lower === "belum ada api" || lower === "-") {
    return null;
  }
  return s;
}

const JUMO_BATCH_CANDIDATE_KEYS = [
  "Jumo_Batch",
  "Jumo_Batch_Number",
  "Jumo_BatchNumber",
  "Jumo_Batch_No",
  "Jumo_BatchNo",
  "JumoBatch",
  "JumoBatchNumber",
  "Batch_Number",
  "BatchNumber",
  "Batch_No",
  "ST3_Batch_Number",
  "ST3_Jumo_Batch"
];

/**
 * Auto-detects Jumo Batch Number (e.g. "000014037") from an Ignition JSON payload.
 * Returns null cleanly when the endpoint does not yet expose a Jumo Batch key (never fabricates fake IDs).
 */
export function extractJumoBatchNumberFromRaw(raw: Record<string, any> | null | undefined): string | null {
  if (!raw || typeof raw !== "object") return null;
  for (const key of JUMO_BATCH_CANDIDATE_KEYS) {
    if (raw[key] !== undefined && raw[key] !== null) {
      const cleaned = cleanOptionalText(raw[key]);
      if (cleaned) return cleaned;
    }
  }
  for (const [k, v] of Object.entries(raw)) {
    if (/jumo.*batch|batch.*(num|no)/i.test(k)) {
      const cleaned = cleanOptionalText(v);
      if (cleaned) return cleaned;
    }
  }
  return null;
}

/**
 * Parses `Jumo_Pieces` (e.g. "11880 / LOT A") into raw jumoPieces and extracted lot ("LOT A").
 */
export function parseJumoPiecesAndLot(rawVal: unknown): {
  jumoPieces: string | null;
  lot: string | null;
} {
  const jumoPieces = cleanOptionalText(rawVal);
  if (!jumoPieces) return { jumoPieces: null, lot: null };
  if (jumoPieces.includes("/")) {
    const right = jumoPieces.split("/")[1]?.trim();
    return {
      jumoPieces,
      lot: right || jumoPieces
    };
  }
  return { jumoPieces, lot: jumoPieces };
}

function getOrCreateState(unitId: string, machineCode: string): MachineProcessState {
  const normCode = machineCode.toUpperCase();
  const key = stateMapKey(unitId, normCode);
  let st = machineStates.get(key);
  if (!st) {
    st = {
      unitId,
      machineCode: normCode,
      currentPhase: "STANDBY",
      isOnline: false,
      latestJumoBatchNumber: null,
      latestJumoPieces: null,
      latestLot: null,
      activeSession: null,
      pendingResume: null,
      lastBatchKey: null,
      lastBatchJumoNumber: null,
      lastBatchLot: null,
      lastBatchEndedAtMs: 0,
      lastBatchPhases: new Set<ProcessPhase>(),
      dailyBatchSeqDate: "",
      dailyBatchSeqNum: 0
    };
    machineStates.set(key, st);
  }
  return st;
}

export async function ensureMachineProcessDurationsTable(): Promise<void> {
  const pool = getPostgresPool();
  await pool.query(`
    CREATE TABLE IF NOT EXISTS machine_process_durations (
      id BIGSERIAL PRIMARY KEY,
      unit_id VARCHAR(64) NOT NULL,
      machine_code VARCHAR(32) NOT NULL,
      batch_key VARCHAR(64) NOT NULL,
      jumo_batch_number VARCHAR(64),
      jumo_pieces VARCHAR(128),
      lot VARCHAR(64),
      phase VARCHAR(24) NOT NULL,
      started_at TIMESTAMP WITHOUT TIME ZONE NOT NULL,
      ended_at TIMESTAMP WITHOUT TIME ZONE,
      duration_sec INTEGER NOT NULL DEFAULT 0,
      status VARCHAR(16) NOT NULL DEFAULT 'running',
      source VARCHAR(32) NOT NULL DEFAULT 'live_1s',
      created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT (NOW() AT TIME ZONE 'Asia/Jakarta'),
      updated_at TIMESTAMP WITHOUT TIME ZONE DEFAULT (NOW() AT TIME ZONE 'Asia/Jakarta')
    );
    CREATE INDEX IF NOT EXISTS idx_mpd_unit_machine_started
      ON machine_process_durations (unit_id, machine_code, started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_mpd_unit_batch
      ON machine_process_durations (unit_id, machine_code, batch_key);
    CREATE INDEX IF NOT EXISTS idx_mpd_running
      ON machine_process_durations (status) WHERE status = 'running';
  `);
}

function emitProcessDurationUpdate(st: MachineProcessState, nowMs: number) {
  const io = getSocketServer();
  if (!io) return;
  io.emit("process_duration:update", {
    unitId: st.unitId,
    machineCode: st.machineCode,
    phase: st.currentPhase,
    isOnline: st.isOnline,
    jumoBatchNumber: st.latestJumoBatchNumber,
    jumoPieces: st.latestJumoPieces,
    lot: st.latestLot,
    serverNowMs: nowMs,
    activeSession: st.activeSession
      ? {
          id: st.activeSession.dbId ? String(st.activeSession.dbId) : `live-${st.activeSession.startedAtMs}`,
          dbId: st.activeSession.dbId,
          batchKey: st.activeSession.batchKey,
          date: st.activeSession.dateStr,
          jumoBatchNumber: st.activeSession.jumoBatchNumber,
          jumoPieces: st.activeSession.jumoPieces,
          lot: st.activeSession.lot,
          phase: st.activeSession.phase,
          startedAtMs: st.activeSession.startedAtMs,
          endedAtMs: null,
          startTime: st.activeSession.startTimeStr,
          endTime: null,
          durationSeconds: Math.max(0, Math.round((nowMs - st.activeSession.startedAtMs) / 1000)),
          isLive: true
        }
      : null
  });
}

async function closeDbSessionRow(
  dbId: number,
  endedAtStr: string,
  durationSec: number,
  jumoBatchNumber: string | null,
  jumoPieces: string | null,
  lot: string | null
): Promise<void> {
  const pool = getPostgresPool();
  const safeDur = Math.max(0, Math.round(durationSec));
  try {
    await pool.query(
      `UPDATE machine_process_durations
       SET ended_at = $1::timestamp,
           duration_sec = $2,
           status = 'completed',
           jumo_batch_number = COALESCE($3, jumo_batch_number),
           jumo_pieces = COALESCE($4, jumo_pieces),
           lot = COALESCE($5, lot),
           updated_at = $1::timestamp
       WHERE id = $6`,
      [endedAtStr, safeDur, jumoBatchNumber, jumoPieces, lot, dbId]
    );
  } catch (err: any) {
    logger.warn({ err: err?.message, dbId }, "Failed to close machine_process_durations row");
  }
}

async function checkpointDbSessionRow(
  dbId: number,
  checkpointStr: string,
  durationSec: number,
  jumoBatchNumber: string | null,
  jumoPieces: string | null,
  lot: string | null
): Promise<void> {
  const pool = getPostgresPool();
  const safeDur = Math.max(0, Math.round(durationSec));
  try {
    await pool.query(
      `UPDATE machine_process_durations
       SET duration_sec = $1,
           jumo_batch_number = COALESCE($2, jumo_batch_number),
           jumo_pieces = COALESCE($3, jumo_pieces),
           lot = COALESCE($4, lot),
           updated_at = $5::timestamp
       WHERE id = $6 AND status = 'running'`,
      [safeDur, jumoBatchNumber, jumoPieces, lot, checkpointStr, dbId]
    );
  } catch (err: any) {
    logger.warn({ err: err?.message, dbId }, "Failed to checkpoint machine_process_durations row");
  }
}

function finalizeActiveSessionInState(
  st: MachineProcessState,
  endMs: number
): void {
  const active = st.activeSession;
  if (!active) return;
  st.activeSession = null;

  const safeEndMs = Math.max(active.startedAtMs, endMs);
  const durationSec = Math.max(1, Math.round((safeEndMs - active.startedAtMs) / 1000));
  const endWib = formatWibDateTimeParts(new Date(safeEndMs));

  // Remember latest batch context so subsequent phases (HEATING -> STERIL -> COOLING) group into the same batch
  st.lastBatchKey = active.batchKey;
  st.lastBatchJumoNumber = active.jumoBatchNumber ?? st.lastBatchJumoNumber;
  st.lastBatchLot = active.lot ?? st.lastBatchLot;
  st.lastBatchEndedAtMs = safeEndMs;
  st.lastBatchPhases.add(active.phase);

  const finalizeRow = async () => {
    let rowId = active.dbId;
    if (!rowId && active.openingPromise) {
      rowId = await active.openingPromise;
    }
    if (rowId) {
      await closeDbSessionRow(
        rowId,
        endWib.tStampStr,
        durationSec,
        active.jumoBatchNumber,
        active.jumoPieces,
        active.lot
      );
    }
  };
  void finalizeRow();
}

function resolveBatchKeyForNewPhase(
  st: MachineProcessState,
  phase: ProcessPhase,
  tsMs: number,
  dateStr: string,
  jumoBatchNumber: string | null,
  lot: string | null
): string {
  // 1. If Ignition provides an explicit Jumo Batch Number (e.g. "000014037"), always group strictly by it
  if (jumoBatchNumber) {
    if (st.lastBatchKey !== jumoBatchNumber) {
      st.lastBatchPhases = new Set<ProcessPhase>();
    }
    return jumoBatchNumber;
  }

  // 2. Otherwise group consecutive HEATING -> STERIL -> COOLING phases of the same cycle cleanly
  const gapSinceLastEnd = st.lastBatchEndedAtMs > 0 ? tsMs - st.lastBatchEndedAtMs : Number.POSITIVE_INFINITY;
  const lotChanged = Boolean(lot && st.lastBatchLot && lot !== st.lastBatchLot);
  const completedPriorCycle =
    phase === "HEATING" &&
    (st.lastBatchPhases.has("STERIL") ||
      st.lastBatchPhases.has("COOLING") ||
      (st.lastBatchPhases.has("HEATING") && gapSinceLastEnd > REPEAT_HEATING_NEW_BATCH_GAP_MS));

  if (
    st.lastBatchKey &&
    !lotChanged &&
    !completedPriorCycle &&
    gapSinceLastEnd >= 0 &&
    gapSinceLastEnd <= SAME_BATCH_MAX_STANDBY_GAP_MS
  ) {
    return st.lastBatchKey;
  }

  // Start a fresh sequential batch key for today (e.g. 2026-12-24#01)
  if (st.dailyBatchSeqDate !== dateStr) {
    st.dailyBatchSeqDate = dateStr;
    st.dailyBatchSeqNum = 1;
  } else {
    st.dailyBatchSeqNum += 1;
  }
  st.lastBatchPhases = new Set<ProcessPhase>();
  return `${dateStr}#${String(st.dailyBatchSeqNum).padStart(2, "0")}`;
}

function openNewPhaseSession(
  st: MachineProcessState,
  phase: ProcessPhase,
  tsMs: number,
  wallNowMs: number,
  jumoBatchNumber: string | null,
  jumoPieces: string | null,
  lot: string | null,
  source: string,
  offlineGraceMs: number,
  maxTickGapMs: number
): void {
  const startWib = formatWibDateTimeParts(new Date(tsMs));
  const batchKey = resolveBatchKeyForNewPhase(st, phase, tsMs, startWib.dateStr, jumoBatchNumber, lot);

  const session: ActivePhaseSession = {
    dbId: null,
    batchKey,
    jumoBatchNumber,
    jumoPieces,
    lot,
    phase,
    startedAtMs: tsMs,
    startedAtStr: startWib.tStampStr,
    dateStr: startWib.dateStr,
    startTimeStr: startWib.timeStr,
    lastOnlineTickMs: tsMs,
    lastHeartbeatWallMs: wallNowMs,
    lastCheckpointWallMs: wallNowMs,
    offlineGraceMs,
    maxTickGapMs,
    source,
    openingPromise: null
  };

  st.activeSession = session;
  st.lastBatchKey = batchKey;
  if (jumoBatchNumber) st.lastBatchJumoNumber = jumoBatchNumber;
  if (lot) st.lastBatchLot = lot;
  st.lastBatchPhases.add(phase);

  const pool = getPostgresPool();
  session.openingPromise = pool
    .query(
      `INSERT INTO machine_process_durations (
        unit_id, machine_code, batch_key, jumo_batch_number, jumo_pieces, lot,
        phase, started_at, duration_sec, status, source, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6,
        $7, $8::timestamp, 0, 'running', $9, $8::timestamp, $8::timestamp
      )
      RETURNING id`,
      [
        st.unitId,
        st.machineCode,
        batchKey,
        jumoBatchNumber,
        jumoPieces,
        lot,
        phase,
        startWib.tStampStr,
        source
      ]
    )
    .then((res) => {
      const id = Number(res.rows[0]?.id || 0) || null;
      session.dbId = id;
      return id;
    })
    .catch((err: any) => {
      logger.warn({ err: err?.message, unitId: st.unitId, phase }, "Failed to insert machine_process_durations row");
      return null;
    });
}

function runWatchdog(): void {
  const wallNow = Date.now();
  for (const st of machineStates.values()) {
    if (st.activeSession) {
      const elapsedSinceHeartbeat = wallNow - st.activeSession.lastHeartbeatWallMs;
      if (elapsedSinceHeartbeat > Math.max(st.activeSession.offlineGraceMs * 2, WATCHDOG_INTERVAL_MS)) {
        const closeAt = st.activeSession.lastOnlineTickMs;
        finalizeActiveSessionInState(st, closeAt);
        st.currentPhase = "OFFLINE";
        st.isOnline = false;
        emitProcessDurationUpdate(st, closeAt);
      }
    }
    if (st.pendingResume) {
      if (wallNow - st.pendingResume.createdWallMs > RESUME_TICK_WINDOW_MS) {
        const p = st.pendingResume;
        st.pendingResume = null;
        const dur = Math.max(1, Math.round((p.lastCheckpointMs - p.startedAtMs) / 1000));
        void closeDbSessionRow(p.dbId, p.lastCheckpointStr, dur, p.jumoBatchNumber, p.jumoPieces, p.lot);
      }
    }
  }
}

export async function initMachineProcessDurationTracker(): Promise<void> {
  if (trackerInitialized) return;
  if (trackerInitPromise) return trackerInitPromise;

  trackerInitPromise = (async () => {
    try {
      await ensureMachineProcessDurationsTable();
      const pool = getPostgresPool();
      const nowMs = Date.now();
      const todayWib = formatWibDateTimeParts(new Date(nowMs)).dateStr;

      // 1. Recover any previously running rows cleanly (resume if recent <= 3 min, else close at last checkpoint)
      const runningRes = await pool.query(`
        SELECT id, unit_id, machine_code, batch_key, jumo_batch_number, jumo_pieces, lot,
               phase,
               to_char(started_at, 'YYYY-MM-DD HH24:MI:SS') AS started_str,
               to_char(COALESCE(updated_at, started_at), 'YYYY-MM-DD HH24:MI:SS') AS updated_str,
               duration_sec, source
        FROM machine_process_durations
        WHERE status = 'running'
        ORDER BY started_at DESC
      `);

      const seenMachineKeys = new Set<string>();
      for (const row of runningRes.rows) {
        const unitId = String(row.unit_id);
        const machineCode = String(row.machine_code).toUpperCase();
        const mKey = stateMapKey(unitId, machineCode);
        const phase = String(row.phase).toUpperCase() as ProcessPhase;
        const startedMs = parseWibTimestampToMs(row.started_str);
        const updatedMs = Math.max(startedMs, parseWibTimestampToMs(row.updated_str));
        const ageMs = nowMs - updatedMs;

        // Only the most recent open row per machine within RESUME_INIT_WINDOW_MS is eligible for seamless resume
        if (!seenMachineKeys.has(mKey) && ageMs >= -60_000 && ageMs <= RESUME_INIT_WINDOW_MS) {
          seenMachineKeys.add(mKey);
          const st = getOrCreateState(unitId, machineCode);
          const startParts = formatWibDateTimeParts(new Date(startedMs));
          st.pendingResume = {
            dbId: Number(row.id),
            batchKey: String(row.batch_key),
            jumoBatchNumber: cleanOptionalText(row.jumo_batch_number),
            jumoPieces: cleanOptionalText(row.jumo_pieces),
            lot: cleanOptionalText(row.lot),
            phase,
            startedAtMs: startedMs,
            startedAtStr: String(row.started_str),
            dateStr: startParts.dateStr,
            startTimeStr: startParts.timeStr,
            lastCheckpointMs: updatedMs,
            lastCheckpointStr: String(row.updated_str),
            createdWallMs: nowMs,
            source: String(row.source || "live_1s")
          };
        } else {
          // Stale open row from prior shutdown/crash -> close strictly at last checkpoint timestamp
          const dur = Math.max(1, Math.round((updatedMs - startedMs) / 1000));
          await closeDbSessionRow(
            Number(row.id),
            String(row.updated_str),
            dur,
            cleanOptionalText(row.jumo_batch_number),
            cleanOptionalText(row.jumo_pieces),
            cleanOptionalText(row.lot)
          );
        }
      }

      // 2. Hydrate latest completed batch metadata + today's sequence counter per machine so batch grouping survives restarts
      const recentBatches = await pool.query(`
        SELECT DISTINCT ON (unit_id, machine_code)
          unit_id, machine_code, batch_key, jumo_batch_number, lot,
          to_char(COALESCE(ended_at, updated_at, started_at), 'YYYY-MM-DD HH24:MI:SS') AS ended_str
        FROM machine_process_durations
        WHERE status = 'completed'
        ORDER BY unit_id, machine_code, started_at DESC
      `);

      for (const r of recentBatches.rows) {
        const unitId = String(r.unit_id);
        const machineCode = String(r.machine_code).toUpperCase();
        const st = getOrCreateState(unitId, machineCode);
        st.lastBatchKey = String(r.batch_key);
        st.lastBatchJumoNumber = cleanOptionalText(r.jumo_batch_number);
        st.lastBatchLot = cleanOptionalText(r.lot);
        st.lastBatchEndedAtMs = parseWibTimestampToMs(r.ended_str);

        const phasesRes = await pool.query(
          `SELECT DISTINCT phase FROM machine_process_durations WHERE unit_id = $1 AND machine_code = $2 AND batch_key = $3`,
          [unitId, machineCode, st.lastBatchKey]
        );
        st.lastBatchPhases = new Set(phasesRes.rows.map((p) => String(p.phase).toUpperCase() as ProcessPhase));

        const seqRes = await pool.query(
          `SELECT batch_key FROM machine_process_durations WHERE unit_id = $1 AND machine_code = $2 AND batch_key LIKE $3`,
          [unitId, machineCode, `${todayWib}#%`]
        );
        let maxSeq = 0;
        for (const sr of seqRes.rows) {
          const m = String(sr.batch_key).match(/#(\d+)$/);
          if (m) maxSeq = Math.max(maxSeq, parseInt(m[1], 10));
        }
        st.dailyBatchSeqDate = todayWib;
        st.dailyBatchSeqNum = maxSeq;
      }

      if (!watchdogTimer) {
        watchdogTimer = setInterval(runWatchdog, WATCHDOG_INTERVAL_MS);
        if (watchdogTimer.unref) watchdogTimer.unref();
      }

      trackerInitialized = true;
      logger.info("Machine process duration tracker initialized successfully");
    } catch (err: any) {
      logger.warn({ err: err?.message }, "initMachineProcessDurationTracker deferred (will retry)");
    } finally {
      trackerInitPromise = null;
    }
  })();

  return trackerInitPromise;
}

export function recordMachineProcessTick(opts: MachineProcessTickOptions): void {
  if (!trackerInitialized && !trackerInitPromise) {
    void initMachineProcessDurationTracker();
  }

  const unitId = opts.unitId;
  const machineCode = opts.machineCode.toUpperCase();
  const st = getOrCreateState(unitId, machineCode);
  const ts = opts.timestamp || new Date();
  const tsMs = ts.getTime();
  const wallNow = Date.now();
  const offlineGraceMs = opts.offlineGraceMs ?? 10_000;
  const maxTickGapMs = opts.maxTickGapMs ?? 20_000;
  const source = opts.source ?? "live_1s";

  const jumoBatchNumber = cleanOptionalText(opts.jumoBatchNumber);
  const jumoPieces = cleanOptionalText(opts.jumoPieces);
  const lot = cleanOptionalText(opts.lot);

  if (jumoBatchNumber) st.latestJumoBatchNumber = jumoBatchNumber;
  if (jumoPieces) st.latestJumoPieces = jumoPieces;
  if (lot) st.latestLot = lot;

  // Handle offline poll tick strictly without bridging outage time
  if (!opts.isOnline) {
    const prevOnline = st.isOnline;
    st.isOnline = false;
    if (st.activeSession) {
      if (wallNow - st.activeSession.lastHeartbeatWallMs >= st.activeSession.offlineGraceMs) {
        const closeAt = st.activeSession.lastOnlineTickMs;
        finalizeActiveSessionInState(st, closeAt);
        st.currentPhase = "OFFLINE";
        emitProcessDurationUpdate(st, tsMs);
      }
    } else if (prevOnline || st.currentPhase !== "OFFLINE") {
      st.currentPhase = "OFFLINE";
      emitProcessDurationUpdate(st, tsMs);
    }
    return;
  }

  const prevStatus = st.currentPhase;
  st.isOnline = true;
  st.currentPhase = opts.phase;

  // Resolve any pending restart-recovery session on the first confirmed online tick
  if (st.pendingResume) {
    const pending = st.pendingResume;
    st.pendingResume = null;
    const withinWindow = tsMs - pending.lastCheckpointMs <= RESUME_TICK_WINDOW_MS;
    if (opts.phase !== "STANDBY" && opts.phase === pending.phase && withinWindow) {
      st.activeSession = {
        dbId: pending.dbId,
        batchKey: pending.batchKey,
        jumoBatchNumber: jumoBatchNumber ?? pending.jumoBatchNumber,
        jumoPieces: jumoPieces ?? pending.jumoPieces,
        lot: lot ?? pending.lot,
        phase: pending.phase,
        startedAtMs: pending.startedAtMs,
        startedAtStr: pending.startedAtStr,
        dateStr: pending.dateStr,
        startTimeStr: pending.startTimeStr,
        lastOnlineTickMs: tsMs,
        lastHeartbeatWallMs: wallNow,
        lastCheckpointWallMs: wallNow,
        offlineGraceMs,
        maxTickGapMs,
        source: pending.source,
        openingPromise: null
      };
      emitProcessDurationUpdate(st, tsMs);
    } else {
      // Phase changed or now STANDBY -> close previous session strictly at its last checkpoint
      const dur = Math.max(1, Math.round((pending.lastCheckpointMs - pending.startedAtMs) / 1000));
      void closeDbSessionRow(
        pending.dbId,
        pending.lastCheckpointStr,
        dur,
        pending.jumoBatchNumber,
        pending.jumoPieces,
        pending.lot
      );
      st.lastBatchKey = pending.batchKey;
      st.lastBatchJumoNumber = pending.jumoBatchNumber;
      st.lastBatchLot = pending.lot;
      st.lastBatchEndedAtMs = pending.lastCheckpointMs;
      st.lastBatchPhases.add(pending.phase);
    }
  }

  // STANDBY: immediately finalize any active session so timer is strictly 00:00:00
  if (opts.phase === "STANDBY") {
    const hadActive = Boolean(st.activeSession);
    if (st.activeSession) {
      finalizeActiveSessionInState(st, tsMs);
    }
    if (hadActive || prevStatus !== "STANDBY") {
      emitProcessDurationUpdate(st, tsMs);
    }
    return;
  }

  // Active phase: HEATING | STERIL | COOLING
  const activePhase = opts.phase;
  const active = st.activeSession;

  if (!active) {
    openNewPhaseSession(
      st,
      activePhase,
      tsMs,
      wallNow,
      jumoBatchNumber,
      jumoPieces,
      lot,
      source,
      offlineGraceMs,
      maxTickGapMs
    );
    emitProcessDurationUpdate(st, tsMs);
    return;
  }

  // Guard against unobserved tick gap (e.g. server clock jump or process stall)
  const tickGapMs = tsMs - active.lastOnlineTickMs;
  if (tickGapMs > active.maxTickGapMs) {
    finalizeActiveSessionInState(st, active.lastOnlineTickMs);
    openNewPhaseSession(
      st,
      activePhase,
      tsMs,
      wallNow,
      jumoBatchNumber,
      jumoPieces,
      lot,
      source,
      offlineGraceMs,
      maxTickGapMs
    );
    emitProcessDurationUpdate(st, tsMs);
    return;
  }

  // Check phase transition or explicit batch/LOT change
  const batchChanged = Boolean(
    jumoBatchNumber && active.jumoBatchNumber && jumoBatchNumber !== active.jumoBatchNumber
  );
  const lotChanged = Boolean(lot && active.lot && lot !== active.lot);

  if (active.phase !== activePhase || batchChanged || lotChanged) {
    finalizeActiveSessionInState(st, tsMs);
    openNewPhaseSession(
      st,
      activePhase,
      tsMs,
      wallNow,
      jumoBatchNumber,
      jumoPieces,
      lot,
      source,
      offlineGraceMs,
      maxTickGapMs
    );
    emitProcessDurationUpdate(st, tsMs);
    return;
  }

  // Continuing same active phase: advance heartbeat + late-fill metadata + 15s checkpoint
  let metaUpdated = false;
  if (!active.jumoBatchNumber && jumoBatchNumber) {
    active.jumoBatchNumber = jumoBatchNumber;
    st.lastBatchJumoNumber = jumoBatchNumber;
    metaUpdated = true;
  }
  if (!active.jumoPieces && jumoPieces) {
    active.jumoPieces = jumoPieces;
    metaUpdated = true;
  }
  if (!active.lot && lot) {
    active.lot = lot;
    st.lastBatchLot = lot;
    metaUpdated = true;
  }

  active.lastOnlineTickMs = tsMs;
  active.lastHeartbeatWallMs = wallNow;

  if (metaUpdated || wallNow - active.lastCheckpointWallMs >= CHECKPOINT_INTERVAL_MS) {
    active.lastCheckpointWallMs = wallNow;
    const elapsedSec = Math.max(0, Math.round((tsMs - active.startedAtMs) / 1000));
    const ckWib = formatWibDateTimeParts(new Date(tsMs));
    if (active.dbId) {
      void checkpointDbSessionRow(
        active.dbId,
        ckWib.tStampStr,
        elapsedSec,
        active.jumoBatchNumber,
        active.jumoPieces,
        active.lot
      );
    }
    if (metaUpdated) {
      emitProcessDurationUpdate(st, tsMs);
    }
  }
}

export async function getMachineProcessDurations(
  unitId: string,
  machineCode: string,
  limit = 300
): Promise<MachineProcessDurationsResponse> {
  await initMachineProcessDurationTracker();

  const normCode = machineCode.toUpperCase();
  const st = getOrCreateState(unitId, normCode);
  const nowMs = Date.now();
  const pool = getPostgresPool();
  const safeLimit = Math.min(Math.max(Number(limit) || 200, 10), 1000);

  const res = await pool.query(
    `SELECT
       id,
       batch_key,
       jumo_batch_number,
       jumo_pieces,
       lot,
       phase,
       to_char(started_at, 'YYYY-MM-DD') AS date_str,
       to_char(started_at, 'HH24:MI:SS') AS start_time_str,
       to_char(started_at, 'YYYY-MM-DD HH24:MI:SS') AS started_str,
       to_char(ended_at, 'HH24:MI:SS') AS end_time_str,
       to_char(ended_at, 'YYYY-MM-DD HH24:MI:SS') AS ended_str,
       duration_sec,
       status
     FROM machine_process_durations
     WHERE unit_id = $1 AND machine_code = $2
     ORDER BY started_at DESC
     LIMIT $3`,
    [unitId, normCode, safeLimit]
  );

  const active = st.activeSession;
  const activeDbId = active?.dbId ?? null;
  const liveActiveSec = active
    ? Math.max(
        0,
        Math.round(
          (active.lastOnlineTickMs - active.startedAtMs + Math.max(0, nowMs - active.lastHeartbeatWallMs)) /
            1000
        )
      )
    : 0;

  const sessions: ProcessDurationSessionItem[] = [];
  let activeIncludedFromDb = false;

  for (const row of res.rows) {
    const dbId = Number(row.id);
    const phase = String(row.phase).toUpperCase() as ProcessPhase;
    if (phase !== "HEATING" && phase !== "STERIL" && phase !== "COOLING") continue;

    const isMatchingLive = Boolean(active && activeDbId !== null && dbId === activeDbId);
    if (isMatchingLive) activeIncludedFromDb = true;

    const startedAtMs = parseWibTimestampToMs(row.started_str);
    const endedAtMs = isMatchingLive
      ? null
      : row.ended_str
        ? parseWibTimestampToMs(row.ended_str)
        : null;

    // Never return a DB 'running' row as live if the in-memory state machine says STANDBY/no active session
    const effectiveIsLive = isMatchingLive;
    const durationSeconds = effectiveIsLive
      ? liveActiveSec
      : Math.max(0, Number(row.duration_sec) || 0);

    sessions.push({
      id: String(dbId),
      dbId,
      batchKey: String(row.batch_key),
      date: String(row.date_str),
      jumoBatchNumber: cleanOptionalText(isMatchingLive ? active?.jumoBatchNumber ?? row.jumo_batch_number : row.jumo_batch_number),
      jumoPieces: cleanOptionalText(isMatchingLive ? active?.jumoPieces ?? row.jumo_pieces : row.jumo_pieces),
      lot: cleanOptionalText(isMatchingLive ? active?.lot ?? row.lot : row.lot),
      phase,
      startedAtMs,
      endedAtMs,
      startTime: String(row.start_time_str),
      endTime: effectiveIsLive ? null : row.end_time_str ? String(row.end_time_str) : null,
      durationSeconds,
      isLive: effectiveIsLive
    });
  }

  // Include active in-memory session even if its INSERT promise is still completing
  let currentActiveItem: ProcessDurationSessionItem | null = null;
  if (active) {
    currentActiveItem = {
      id: active.dbId ? String(active.dbId) : `live-${active.startedAtMs}`,
      dbId: active.dbId,
      batchKey: active.batchKey,
      date: active.dateStr,
      jumoBatchNumber: active.jumoBatchNumber,
      jumoPieces: active.jumoPieces,
      lot: active.lot,
      phase: active.phase,
      startedAtMs: active.startedAtMs,
      endedAtMs: null,
      startTime: active.startTimeStr,
      endTime: null,
      durationSeconds: liveActiveSec,
      isLive: true
    };
    if (!activeIncludedFromDb) {
      sessions.unshift(currentActiveItem);
    }
  }

  // Group sessions into per-batch summaries (matching Ignition "List of Duration ST3 Process")
  const batchMap = new Map<string, ProcessDurationBatchItem>();
  for (const s of sessions) {
    let b = batchMap.get(s.batchKey);
    if (!b) {
      b = {
        batchKey: s.batchKey,
        date: s.date,
        jumoBatchNumber: s.jumoBatchNumber,
        jumoPieces: s.jumoPieces,
        lot: s.lot,
        heatingSec: 0,
        heatingMin: 0,
        sterilSec: 0,
        sterilMin: 0,
        coolingSec: 0,
        coolingMin: 0,
        totalSec: 0,
        totalMin: 0,
        startedAtMs: s.startedAtMs,
        endedAtMs: s.endedAtMs,
        startTime: s.startTime,
        endTime: s.endTime,
        activePhase: s.isLive ? s.phase : null,
        isLive: s.isLive,
        sessionCount: 0
      };
      batchMap.set(s.batchKey, b);
    }

    if (!b.jumoBatchNumber && s.jumoBatchNumber) b.jumoBatchNumber = s.jumoBatchNumber;
    if (!b.jumoPieces && s.jumoPieces) b.jumoPieces = s.jumoPieces;
    if (!b.lot && s.lot) b.lot = s.lot;

    if (s.phase === "HEATING") b.heatingSec += s.durationSeconds;
    else if (s.phase === "STERIL") b.sterilSec += s.durationSeconds;
    else if (s.phase === "COOLING") b.coolingSec += s.durationSeconds;

    b.sessionCount += 1;

    if (s.startedAtMs < b.startedAtMs) {
      b.startedAtMs = s.startedAtMs;
      b.startTime = s.startTime;
      b.date = s.date;
    }
    if (s.isLive) {
      b.isLive = true;
      b.activePhase = s.phase;
      b.endedAtMs = null;
      b.endTime = null;
    } else if (!b.isLive && s.endedAtMs !== null && (b.endedAtMs === null || s.endedAtMs > b.endedAtMs)) {
      b.endedAtMs = s.endedAtMs;
      b.endTime = s.endTime;
    }
  }

  const batches = Array.from(batchMap.values())
    .map((b) => {
      const totalSec = b.heatingSec + b.sterilSec + b.coolingSec;
      return {
        ...b,
        heatingMin: Math.round(b.heatingSec / 60),
        sterilMin: Math.round(b.sterilSec / 60),
        coolingMin: Math.round(b.coolingSec / 60),
        totalSec,
        totalMin: Math.round(totalSec / 60)
      };
    })
    .sort((a, b) => {
      if (a.isLive !== b.isLive) return a.isLive ? -1 : 1;
      return b.startedAtMs - a.startedAtMs;
    });

  const summary = {
    totalBatches: batches.length,
    totalSessions: sessions.length,
    heating: { count: 0, seconds: 0 },
    steril: { count: 0, seconds: 0 },
    cooling: { count: 0, seconds: 0 }
  };
  for (const s of sessions) {
    if (s.phase === "HEATING") {
      summary.heating.count += 1;
      summary.heating.seconds += s.durationSeconds;
    } else if (s.phase === "STERIL") {
      summary.steril.count += 1;
      summary.steril.seconds += s.durationSeconds;
    } else if (s.phase === "COOLING") {
      summary.cooling.count += 1;
      summary.cooling.seconds += s.durationSeconds;
    }
  }

  return {
    unitId,
    machineCode: normCode,
    serverNowMs: nowMs,
    current: {
      phase: st.currentPhase,
      isOnline: st.isOnline,
      jumoBatchNumber: st.latestJumoBatchNumber,
      jumoPieces: st.latestJumoPieces,
      lot: st.latestLot,
      activeSession: currentActiveItem,
      serverNowMs: nowMs
    },
    batches,
    sessions,
    summary
  };
}
