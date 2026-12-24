import { Pool, types } from "pg";
import bcrypt from "bcryptjs";
import { env } from "../config/env.config";
import { logger } from "../config/logger.config";
import { getMongoDb } from "./mongo";
import { USERS_COLLECTION, AUTH_TOKENS_COLLECTION } from "./collections";

// Parse OID 1114 (timestamp without time zone) by treating it as WIB (+07:00) local time.
// This aligns timezone-naive database values with the application's timezone helpers.
types.setTypeParser(1114, (str) => {
  return new Date(str.replace(" ", "T") + "+07:00");
});

let pool: Pool | null = null;

export const getPostgresPool = (): Pool => {
  if (!pool) {
    pool = new Pool({
      host: env.postgresHost,
      port: env.postgresPort,
      user: env.postgresUser,
      password: env.postgresPassword,
      database: env.postgresDb,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10000
    });

    pool.on("error", (err) => {
      logger.error({ err }, "Unexpected error on idle postgres client");
    });
  }
  return pool;
};

export const closePostgres = async () => {
  if (pool) {
    await pool.end();
    pool = null;
  }
};

export const ensurePostgresTables = async () => {
  const client = await getPostgresPool().connect();
  const pool = client;
  try {
    // Prevent startup DDL (ALTER/CREATE INDEX) from blocking backend boot forever if another client holds a table lock
    await client.query("SET lock_timeout = '3000ms'; SET statement_timeout = '15000ms';");
    // --- USERS AUTHENTICATION & ACCESS CONTROL TABLE ---
    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        username VARCHAR(50) UNIQUE NOT NULL,
        name VARCHAR(100) NOT NULL,
        email VARCHAR(100),
        role VARCHAR(50) NOT NULL DEFAULT 'operator',
        password_hash VARCHAR(255) NOT NULL,
        avatar_url TEXT,
        status VARCHAR(20) NOT NULL DEFAULT 'active',
        created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_users_username ON users (username);
      CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);

      -- PASSWORD CHANGE REQUESTS APPROVAL TABLE
      CREATE TABLE IF NOT EXISTS password_change_requests (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        username VARCHAR(50) NOT NULL,
        user_name VARCHAR(100) NOT NULL,
        user_role VARCHAR(50) NOT NULL,
        new_password_hash VARCHAR(255) NOT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'pending',
        requested_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT NOW(),
        reviewed_by VARCHAR(100),
        reviewed_at TIMESTAMP WITHOUT TIME ZONE,
        notes TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_pwd_req_user_id ON password_change_requests(user_id);
      CREATE INDEX IF NOT EXISTS idx_pwd_req_status ON password_change_requests(status);
    `);

    // Seed default operator and admin if table is empty
    const userCountRes = await pool.query(`SELECT COUNT(*) as count FROM users`);
    if (parseInt(userCountRes.rows[0].count, 10) === 0) {
      const operatorHash = await bcrypt.hash("operator123", 10);
      const adminHash = await bcrypt.hash("admin", 10);
      await pool.query(`
        INSERT INTO users (username, name, email, role, password_hash, status)
        VALUES 
          ('operator', 'Operator Widatra', 'operator@widatra.co', 'operator', $1, 'active'),
          ('admin', 'Administrator Widatra', 'admin@widatra.co', 'admin', $2, 'active')
        ON CONFLICT (username) DO NOTHING
      `, [operatorHash, adminHash]);
      logger.info("Default users seeded into PostgreSQL users table with encrypted passwords (bcrypt)");
    }

    // Ensure dedicated operator_utility and operator_hvac users exist
    const opRoleHash = await bcrypt.hash("operator123", 10);
    await pool.query(`
      INSERT INTO users (username, name, email, role, password_hash, status)
      VALUES 
        ('operator_utility', 'Operator Utility Widatra', 'operator.utility@widatra.co', 'operator_utility', $1, 'active'),
        ('operator_hvac', 'Operator HVAC Widatra', 'operator.hvac@widatra.co', 'operator_hvac', $1, 'active')
      ON CONFLICT (username) DO NOTHING
    `, [opRoleHash]).catch((err) => {
      logger.warn("Seeding operator_utility and operator_hvac failed (ignored): " + err.message);
    });

    // Prune orphan users in MongoDB that do not exist in PostgreSQL (e.g. legacy dev@widatra.com)
    try {
      const db = getMongoDb();
      if (db) {
        const mongoUsersCol = db.collection(USERS_COLLECTION);
        const mongoUsers = await mongoUsersCol.find({}).toArray();
        const pgUsersRes = await pool.query(`SELECT username, email FROM users`);
        const validUsernames = new Set(pgUsersRes.rows.map((r: any) => (r.username || "").toLowerCase()));
        const validEmails = new Set(pgUsersRes.rows.map((r: any) => (r.email || "").toLowerCase()));

        for (const mu of mongoUsers) {
          const muUsername = (mu.username || "").toLowerCase();
          const muEmail = (mu.email || "").toLowerCase();
          const existsInPg = (muUsername && validUsernames.has(muUsername)) || (muEmail && validEmails.has(muEmail));
          if (!existsInPg) {
            await mongoUsersCol.deleteOne({ _id: mu._id });
            await db.collection(AUTH_TOKENS_COLLECTION).deleteMany({ userId: mu._id });
            logger.info(`Pruned orphan MongoDB user: ${mu.username || mu.email}`);
          }
        }
      }
    } catch (err: any) {
      logger.warn(`MongoDB orphan users cleanup note: ${err.message}`);
    }

    await pool.query(`
      CREATE TABLE IF NOT EXISTS cooling_tower_telemetry (
        id SERIAL PRIMARY KEY,
        t_stamp TIMESTAMP WITHOUT TIME ZONE NOT NULL,
        id_device VARCHAR(50) NOT NULL,
        press_ct_p1 NUMERIC,
        status_mtr_washing BOOLEAN,
        status_fan_ct2 BOOLEAN,
        status_fan_ct3 BOOLEAN,
        status_mtr_st3_p3 BOOLEAN,
        press_ct_p2 NUMERIC,
        scaled_press_prepu3 NUMERIC,
        scaled_press_ct_p1 NUMERIC,
        scaled_press_ct_p2 NUMERIC,
        status_fan_ct1 BOOLEAN,
        status_mtr_du45 BOOLEAN,
        scaled_press_st3 NUMERIC,
        press_ct3_p11 NUMERIC,
        scaled_press_ct3_p11 NUMERIC,
        status_mtr_ct_p1 BOOLEAN,
        status_mtr_ct_p2 BOOLEAN,
        scaled_press_bp NUMERIC,
        status_mtr_prep3 BOOLEAN,
        scaled_press_washing NUMERIC,
        status_mtr_ct_p11 BOOLEAN,
        scaled_press_duu3 NUMERIC,
        scaled_level_tank_cooling3 NUMERIC,
        status_mtr_bp BOOLEAN
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS water_telemetry (
        id SERIAL PRIMARY KEY,
        t_stamp TIMESTAMP WITHOUT TIME ZONE NOT NULL,
        water_m3 NUMERIC(15,3),
        water_kwh NUMERIC(15,3),
        id_device VARCHAR(50) NOT NULL
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS water_distribution_daily_logs (
        id SERIAL PRIMARY KEY,
        log_date DATE NOT NULL,
        line_key VARCHAR(40) NOT NULL,
        flow_lpm NUMERIC(12,3),
        flow_m3h NUMERIC(12,3),
        consumption_m3 NUMERIC(14,3),
        notes TEXT,
        entered_by VARCHAR(100),
        created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT NOW(),
        UNIQUE (log_date, line_key)
      );
      CREATE INDEX IF NOT EXISTS idx_water_dist_logs_date
        ON water_distribution_daily_logs (log_date DESC);
      CREATE INDEX IF NOT EXISTS idx_water_dist_logs_line
        ON water_distribution_daily_logs (line_key, log_date DESC);

      CREATE TABLE IF NOT EXISTS water_enpi_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        enb_sec NUMERIC(10,4),
        target_sec NUMERIC(10,4),
        baseline_period VARCHAR(120),
        baseline_method VARCHAR(160),
        relevant_variables TEXT,
        review_notes TEXT,
        meter_calibration_date DATE,
        meter_calibration_note VARCHAR(255),
        updated_by VARCHAR(100),
        updated_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT NOW()
      );

      -- RAW WATER LIVE TELEMETRY (Ignition /raw_water -> Pure 5 raw endpoint parameters: Minute + Hourly Rollup)
      CREATE TABLE IF NOT EXISTS raw_water_telemetry_minute (
        id SERIAL PRIMARY KEY,
        t_stamp TIMESTAMP WITHOUT TIME ZONE NOT NULL UNIQUE,
        level_tank_rw_pct NUMERIC(6,2),
        dw3_flow_m3h NUMERIC(12,3),
        rwu3_flow_m3h NUMERIC(12,3),
        dw3_total_flow_raw NUMERIC(18,3),
        rwu3_total_flow_raw NUMERIC(18,3)
      );
      CREATE INDEX IF NOT EXISTS idx_raw_water_minute_ts
        ON raw_water_telemetry_minute (t_stamp DESC);

      CREATE TABLE IF NOT EXISTS raw_water_telemetry (
        id SERIAL PRIMARY KEY,
        t_stamp TIMESTAMP WITHOUT TIME ZONE NOT NULL UNIQUE,
        level_tank_rw_pct NUMERIC(6,2),
        dw3_flow_avg_m3h NUMERIC(12,3),
        rwu3_flow_avg_m3h NUMERIC(12,3),
        dw3_total_flow_raw NUMERIC(18,3),
        rwu3_total_flow_raw NUMERIC(18,3)
      );
      CREATE INDEX IF NOT EXISTS idx_raw_water_hourly_ts
        ON raw_water_telemetry (t_stamp DESC);

      -- UNIFIED EQUIPMENT RUN HOURS SESSIONS (Event-sourced ON->OFF sessions for Cooling Tower, Water DW-3, Boiler, HVAC, etc.)
      CREATE TABLE IF NOT EXISTS equipment_run_sessions (
        id SERIAL PRIMARY KEY,
        tag_id VARCHAR(120) NOT NULL,
        unit_id VARCHAR(60) NOT NULL DEFAULT 'general',
        category VARCHAR(40) NOT NULL DEFAULT 'equipment',
        started_at TIMESTAMP WITHOUT TIME ZONE NOT NULL,
        ended_at TIMESTAMP WITHOUT TIME ZONE,
        duration_seconds NUMERIC(14,2) NOT NULL DEFAULT 0,
        source VARCHAR(30) NOT NULL DEFAULT 'live',
        created_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_eq_run_sessions_tag_start
        ON equipment_run_sessions (tag_id, started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_eq_run_sessions_tag_end
        ON equipment_run_sessions (tag_id, ended_at DESC);
      CREATE INDEX IF NOT EXISTS idx_eq_run_sessions_unit_start
        ON equipment_run_sessions (unit_id, started_at DESC);
    `);

    // Atomic idempotent migration 1: migrate legacy `water_pump_run_sessions` -> unified `equipment_run_sessions`
    await pool.query(`
      DO $$
      BEGIN
        IF to_regclass('public.water_pump_run_sessions') IS NOT NULL THEN
          EXECUTE $mig$
            INSERT INTO equipment_run_sessions (
              tag_id, unit_id, category, started_at, ended_at, duration_seconds, source, created_at
            )
            SELECT
              CASE
                WHEN UPPER(s.pump_id) = 'DW-3' THEN 'water/dw3_pump'
                ELSE 'water/' || LOWER(REGEXP_REPLACE(s.pump_id, '[^a-zA-Z0-9]+', '_', 'g'))
              END,
              CASE
                WHEN UPPER(s.pump_id) = 'DW-3' THEN 'water-dw3'
                ELSE 'water'
              END,
              'water_pump',
              s.started_at,
              s.ended_at,
              CASE
                WHEN s.duration_seconds IS NULL OR s.duration_seconds = 'NaN'::numeric THEN 0
                ELSE GREATEST(0, s.duration_seconds)
              END,
              COALESCE(s.source, 'live_1s'),
              COALESCE(s.created_at, CURRENT_TIMESTAMP)
            FROM water_pump_run_sessions s
            WHERE NOT EXISTS (
              SELECT 1
              FROM equipment_run_sessions e
              WHERE e.tag_id = CASE
                WHEN UPPER(s.pump_id) = 'DW-3' THEN 'water/dw3_pump'
                ELSE 'water/' || LOWER(REGEXP_REPLACE(s.pump_id, '[^a-zA-Z0-9]+', '_', 'g'))
              END
                AND e.started_at = s.started_at
            )
          $mig$;
          EXECUTE 'DROP TABLE water_pump_run_sessions';
        END IF;
      END $$;
    `).catch((err) => {
      logger.warn({ err: (err as any)?.message }, "water_pump_run_sessions migration note");
    });

    // Atomic idempotent migration 2: migrate legacy `equipment_running_hours` cumulative totals -> `equipment_run_sessions`
    // Preserves 100% of historical lifetime hours as zero-width `legacy_carryover` records (never fabricates fake daily bars)
    await pool.query(`
      DO $$
      BEGIN
        IF to_regclass('public.equipment_running_hours') IS NOT NULL THEN
          EXECUTE $mig$
            INSERT INTO equipment_run_sessions (
              tag_id, unit_id, category, started_at, ended_at, duration_seconds, source
            )
            SELECT
              r.tag_id,
              CASE
                WHEN r.tag_id LIKE 'cooling-water/%' THEN 'cooling-water-1'
                WHEN r.tag_id LIKE 'water/%' THEN 'water-dw3'
                WHEN r.tag_id LIKE 'boiler/%' THEN 'boiler-5'
                WHEN r.tag_id LIKE 'hvac/%' THEN split_part(r.tag_id, '/', 2)
                ELSE 'general'
              END,
              CASE
                WHEN r.tag_id LIKE 'cooling-water/%' THEN 'cooling_tower'
                WHEN r.tag_id LIKE 'water/%' THEN 'water_pump'
                WHEN r.tag_id LIKE 'boiler/%' THEN 'boiler'
                WHEN r.tag_id LIKE 'hvac/%' THEN 'hvac'
                ELSE 'equipment'
              END,
              COALESCE(r.last_changed_at, NOW() AT TIME ZONE 'Asia/Jakarta'),
              COALESCE(r.last_changed_at, NOW() AT TIME ZONE 'Asia/Jakarta'),
              ROUND((GREATEST(0, r.total_running_hours) * 3600.0)::numeric, 2),
              'legacy_carryover'
            FROM equipment_running_hours r
            WHERE r.total_running_hours IS NOT NULL
              AND r.total_running_hours <> 'NaN'::numeric
              AND r.total_running_hours > 0
              AND NOT EXISTS (
                SELECT 1
                FROM equipment_run_sessions e
                WHERE e.tag_id = r.tag_id
                  AND e.source = 'legacy_carryover'
              )
          $mig$;
          EXECUTE 'DROP TABLE equipment_running_hours';
        END IF;
      END $$;
    `).catch((err) => {
      logger.warn({ err: (err as any)?.message }, "equipment_running_hours migration note");
    });

    // Idempotent repair: coalesce any adjacent `water/dw3_pump` live_1s slices separated by <= 2 seconds
    // (fixes historical 30s watchdog clock-skew splits without touching genuine OFF gaps or open sessions)
    await pool.query(`
      DO $$
      DECLARE
        has_splits BOOLEAN;
      BEGIN
        SELECT EXISTS (
          SELECT 1
          FROM (
            SELECT started_at, LAG(ended_at) OVER (ORDER BY started_at) AS prev_end
            FROM equipment_run_sessions
            WHERE tag_id = 'water/dw3_pump' AND source = 'live_1s' AND ended_at IS NOT NULL
          ) s
          WHERE prev_end IS NOT NULL
            AND EXTRACT(EPOCH FROM (started_at - prev_end)) <= 2
        ) INTO has_splits;

        IF has_splits THEN
          WITH ordered AS (
            SELECT
              id,
              started_at,
              ended_at,
              created_at,
              CASE
                WHEN LAG(ended_at) OVER (ORDER BY started_at) IS NOT NULL
                 AND EXTRACT(EPOCH FROM (started_at - LAG(ended_at) OVER (ORDER BY started_at))) <= 2
                THEN 0
                ELSE 1
              END AS is_new
            FROM equipment_run_sessions
            WHERE tag_id = 'water/dw3_pump' AND source = 'live_1s' AND ended_at IS NOT NULL
          ),
          grouped AS (
            SELECT id, started_at, ended_at, created_at, SUM(is_new) OVER (ORDER BY started_at) AS grp
            FROM ordered
          ),
          merged AS (
            SELECT
              grp,
              MIN(id) AS keep_id,
              MIN(started_at) AS new_start,
              MAX(ended_at) AS new_end,
              ROUND(GREATEST(0, EXTRACT(EPOCH FROM (MAX(ended_at) - MIN(started_at))))::numeric, 2) AS new_dur,
              COUNT(*) AS slice_cnt
            FROM grouped
            GROUP BY grp
            HAVING COUNT(*) > 1
          ),
          updated AS (
            UPDATE equipment_run_sessions e
            SET started_at = m.new_start, ended_at = m.new_end, duration_seconds = m.new_dur
            FROM merged m
            WHERE e.id = m.keep_id
            RETURNING e.id
          )
          DELETE FROM equipment_run_sessions e
          USING grouped g
          JOIN merged m ON m.grp = g.grp
          WHERE e.id = g.id
            AND e.id <> m.keep_id;
        END IF;
      END $$;
    `).catch((err) => {
      logger.warn({ err: (err as any)?.message }, "water/dw3_pump session coalesce note");
    });

    // Idempotent cleanup: remove corrupted multi-million-hour Cooling Tower `legacy_carryover` rows
    // (caused by the old UTC-vs-WIB +7h/poll bug in legacy `equipment_running_hours`), keeping clean actual `live_poll` sessions
    await pool.query(`
      DELETE FROM equipment_run_sessions
      WHERE tag_id LIKE 'cooling-water/%'
        AND source = 'legacy_carryover';
    `).catch((err) => {
      logger.warn({ err: (err as any)?.message }, "cooling-water legacy_carryover cleanup note");
    });

    // Idempotent migration: align existing raw_water tables to pure 5 raw endpoint parameters (no derived/updated_at columns)
    await pool.query(`
      ALTER TABLE raw_water_telemetry ADD COLUMN IF NOT EXISTS dw3_total_flow_raw NUMERIC(18,3);
      ALTER TABLE raw_water_telemetry ADD COLUMN IF NOT EXISTS rwu3_total_flow_raw NUMERIC(18,3);

      UPDATE raw_water_telemetry h
      SET
        dw3_total_flow_raw = COALESCE(h.dw3_total_flow_raw, m.dw3_raw),
        rwu3_total_flow_raw = COALESCE(h.rwu3_total_flow_raw, m.rwu3_raw)
      FROM (
        SELECT
          date_trunc('hour', t_stamp) AS hr,
          (ARRAY_AGG(dw3_total_flow_raw ORDER BY t_stamp DESC) FILTER (WHERE dw3_total_flow_raw IS NOT NULL))[1] AS dw3_raw,
          (ARRAY_AGG(rwu3_total_flow_raw ORDER BY t_stamp DESC) FILTER (WHERE rwu3_total_flow_raw IS NOT NULL))[1] AS rwu3_raw
        FROM raw_water_telemetry_minute
        GROUP BY date_trunc('hour', t_stamp)
      ) m
      WHERE h.t_stamp = m.hr
        AND (h.dw3_total_flow_raw IS NULL OR h.rwu3_total_flow_raw IS NULL);

      ALTER TABLE raw_water_telemetry_minute
        DROP COLUMN IF EXISTS dw3_volume_m3,
        DROP COLUMN IF EXISTS rwu3_volume_m3,
        DROP COLUMN IF EXISTS samples_count,
        DROP COLUMN IF EXISTS updated_at;

      ALTER TABLE raw_water_telemetry
        DROP COLUMN IF EXISTS dw3_volume_m3,
        DROP COLUMN IF EXISTS rwu3_volume_m3,
        DROP COLUMN IF EXISTS updated_at;
    `).catch((err) => {
      logger.warn({ err: (err as any)?.message }, "raw_water column cleanup migration note");
    });

    await pool.query(`
      ALTER TABLE water_telemetry ADD COLUMN IF NOT EXISTS water_kwh NUMERIC(15,3);
    `).catch(() => {});

    await pool.query(`
      UPDATE water_telemetry SET water_kwh = water_m3 * 0.4 WHERE water_kwh IS NULL;
    `).catch(() => {});

    await pool.query(`
      CREATE TABLE IF NOT EXISTS gas_telemetry (
        id SERIAL PRIMARY KEY,
        t_stamp TIMESTAMP WITHOUT TIME ZONE NOT NULL,
        gas_sm3 NUMERIC(15,3),
        id_device VARCHAR(50) NOT NULL,
        usd_per_mmbtu NUMERIC(12,4),
        usd_idr_rate NUMERIC(14,4),
        cost_usd NUMERIC(18,4),
        cost_idr NUMERIC(18,2)
      );
    `);

    // Ensure historical USD tariff & FX snapshot columns exist on legacy gas_telemetry tables
    await pool.query(`
      ALTER TABLE gas_telemetry ADD COLUMN IF NOT EXISTS usd_per_mmbtu NUMERIC(12,4);
      ALTER TABLE gas_telemetry ADD COLUMN IF NOT EXISTS usd_idr_rate NUMERIC(14,4);
      ALTER TABLE gas_telemetry ADD COLUMN IF NOT EXISTS cost_usd NUMERIC(18,4);
      ALTER TABLE gas_telemetry ADD COLUMN IF NOT EXISTS cost_idr NUMERIC(18,2);
    `).catch(() => {});

    // --- HISTORICAL USD/IDR EXCHANGE RATE & IMMUTABLE USD COST SNAPSHOTS ---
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

    // --- BOILER-5 DEDICATED TELEMETRY TABLES (MINUTE BUFFER + HOURLY ROLLUP) ---
    await pool.query(`
      CREATE TABLE IF NOT EXISTS boiler5_telemetry_minute (
        id SERIAL PRIMARY KEY,
        t_stamp TIMESTAMP WITHOUT TIME ZONE NOT NULL UNIQUE,
        flowmeter_gas NUMERIC(15,3),
        flowmeter_gas_view NUMERIC(15,3),
        gas_total NUMERIC(15,3),
        boiler_pressure NUMERIC(12,3),
        header_pressure NUMERIC(12,3),
        boiler_level NUMERIC(12,3),
        press_steam_b5 NUMERIC(12,3),
        temp_steam_b5 NUMERIC(12,3),
        flow_steam_b5 NUMERIC(12,3),
        total_steam_b5 NUMERIC(18,3),
        status_burner VARCHAR(50),
        burner_on BOOLEAN,
        burner_trouble BOOLEAN,
        burner_running_hour NUMERIC(12,2),
        boiler_running_hour NUMERIC(12,2),
        deaerator_level NUMERIC(12,3),
        deaerator_temp NUMERIC(12,3),
        conductivity NUMERIC(12,3),
        oxygen NUMERIC(12,3),
        pump1 BOOLEAN,
        pump2 BOOLEAN,
        motor_temp NUMERIC(10,3),
        vib_x_accel NUMERIC(10,3),
        vib_z_accel NUMERIC(10,3),
        vib_x_rms NUMERIC(10,3),
        vib_z_rms NUMERIC(10,3),
        temp_wt NUMERIC(12,3),
        press_wt NUMERIC(12,3),
        flow_wt NUMERIC(12,3),
        total_wt NUMERIC(18,3),
        temp_st4 NUMERIC(12,3),
        press_st4 NUMERIC(12,3),
        press_steam_st4 NUMERIC(12,3),
        flow_st4 NUMERIC(12,3),
        total_st4 NUMERIC(18,3),
        temp_st5 NUMERIC(12,3),
        press_st5 NUMERIC(12,3),
        press_steam_st5 NUMERIC(12,3),
        flow_st5 NUMERIC(12,3),
        total_st5 NUMERIC(18,3),
        temp_hot_loop NUMERIC(12,3),
        press_hot_loop NUMERIC(12,3),
        flow_hot_loop NUMERIC(12,3),
        total_hot_loop NUMERIC(18,3)
      );
      CREATE INDEX IF NOT EXISTS idx_boiler5_telemetry_minute_ts ON boiler5_telemetry_minute (t_stamp);

      CREATE TABLE IF NOT EXISTS boiler5_telemetry (
        id SERIAL PRIMARY KEY,
        t_stamp TIMESTAMP WITHOUT TIME ZONE NOT NULL UNIQUE,
        flowmeter_gas NUMERIC(15,3),
        flowmeter_gas_view NUMERIC(15,3),
        gas_total NUMERIC(15,3),
        boiler_pressure NUMERIC(12,3),
        header_pressure NUMERIC(12,3),
        boiler_level NUMERIC(12,3),
        press_steam_b5 NUMERIC(12,3),
        temp_steam_b5 NUMERIC(12,3),
        flow_steam_b5 NUMERIC(12,3),
        total_steam_b5 NUMERIC(18,3),
        status_burner VARCHAR(50),
        burner_on BOOLEAN,
        burner_trouble BOOLEAN,
        burner_running_hour NUMERIC(12,2),
        boiler_running_hour NUMERIC(12,2),
        deaerator_level NUMERIC(12,3),
        deaerator_temp NUMERIC(12,3),
        conductivity NUMERIC(12,3),
        oxygen NUMERIC(12,3),
        pump1 BOOLEAN,
        pump2 BOOLEAN,
        motor_temp NUMERIC(10,3),
        vib_x_accel NUMERIC(10,3),
        vib_z_accel NUMERIC(10,3),
        vib_x_rms NUMERIC(10,3),
        vib_z_rms NUMERIC(10,3),
        temp_wt NUMERIC(12,3),
        press_wt NUMERIC(12,3),
        flow_wt NUMERIC(12,3),
        total_wt NUMERIC(18,3),
        temp_st4 NUMERIC(12,3),
        press_st4 NUMERIC(12,3),
        press_steam_st4 NUMERIC(12,3),
        flow_st4 NUMERIC(12,3),
        total_st4 NUMERIC(18,3),
        temp_st5 NUMERIC(12,3),
        press_st5 NUMERIC(12,3),
        press_steam_st5 NUMERIC(12,3),
        flow_st5 NUMERIC(12,3),
        total_st5 NUMERIC(18,3),
        temp_hot_loop NUMERIC(12,3),
        press_hot_loop NUMERIC(12,3),
        flow_hot_loop NUMERIC(12,3),
        total_hot_loop NUMERIC(18,3)
      );
      CREATE INDEX IF NOT EXISTS idx_boiler5_telemetry_ts ON boiler5_telemetry (t_stamp);

      -- Ensure Boiler-4 & Gas VB correction columns exist on both tables
      ALTER TABLE boiler5_telemetry_minute ADD COLUMN IF NOT EXISTS pressure_gas_5 NUMERIC(12,4);
      ALTER TABLE boiler5_telemetry_minute ADD COLUMN IF NOT EXISTS temp_gas_5 NUMERIC(12,4);
      ALTER TABLE boiler5_telemetry_minute ADD COLUMN IF NOT EXISTS gas_correction_factor NUMERIC(12,6);
      ALTER TABLE boiler5_telemetry_minute ADD COLUMN IF NOT EXISTS vb_gas_5 NUMERIC(18,3);
      ALTER TABLE boiler5_telemetry_minute ADD COLUMN IF NOT EXISTS flowmeter_gas_4 NUMERIC(15,3);
      ALTER TABLE boiler5_telemetry_minute ADD COLUMN IF NOT EXISTS vb_gas_4 NUMERIC(18,3);
      ALTER TABLE boiler5_telemetry_minute ADD COLUMN IF NOT EXISTS burner_motor_b4 BOOLEAN;
      ALTER TABLE boiler5_telemetry_minute ADD COLUMN IF NOT EXISTS ignition_gas_b4 BOOLEAN;
      ALTER TABLE boiler5_telemetry_minute ADD COLUMN IF NOT EXISTS feed_pump2_4 BOOLEAN;

      ALTER TABLE boiler5_telemetry ADD COLUMN IF NOT EXISTS pressure_gas_5 NUMERIC(12,4);
      ALTER TABLE boiler5_telemetry ADD COLUMN IF NOT EXISTS temp_gas_5 NUMERIC(12,4);
      ALTER TABLE boiler5_telemetry ADD COLUMN IF NOT EXISTS gas_correction_factor NUMERIC(12,6);
      ALTER TABLE boiler5_telemetry ADD COLUMN IF NOT EXISTS vb_gas_5 NUMERIC(18,3);
      ALTER TABLE boiler5_telemetry ADD COLUMN IF NOT EXISTS flowmeter_gas_4 NUMERIC(15,3);
      ALTER TABLE boiler5_telemetry ADD COLUMN IF NOT EXISTS vb_gas_4 NUMERIC(18,3);
      ALTER TABLE boiler5_telemetry ADD COLUMN IF NOT EXISTS burner_motor_b4 BOOLEAN;
      ALTER TABLE boiler5_telemetry ADD COLUMN IF NOT EXISTS ignition_gas_b4 BOOLEAN;
      ALTER TABLE boiler5_telemetry ADD COLUMN IF NOT EXISTS feed_pump2_4 BOOLEAN;
    `);
    
    // Note: legacy `equipment_running_hours` is atomically migrated into `equipment_run_sessions` above.

    await pool.query(`
      CREATE TABLE IF NOT EXISTS global_configs (
        key VARCHAR(100) PRIMARY KEY,
        value JSONB NOT NULL,
        updated_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS running_hours_baselines (
        unit_id VARCHAR(50) NOT NULL,
        motor_key VARCHAR(50) NOT NULL,
        target_hours DOUBLE PRECISION NOT NULL,
        task_name VARCHAR(255) NOT NULL,
        baseline_hours DOUBLE PRECISION NOT NULL DEFAULT 0.0,
        PRIMARY KEY (unit_id, motor_key, target_hours, task_name)
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS running_hours_tasks (
        id SERIAL PRIMARY KEY,
        unit_id VARCHAR(50) NOT NULL,
        motor_key VARCHAR(50) NOT NULL,
        target_hours DOUBLE PRECISION NOT NULL,
        warning_hours DOUBLE PRECISION NOT NULL,
        task_name VARCHAR(255) NOT NULL,
        status VARCHAR(20) NOT NULL,
        trigger_base_hours DOUBLE PRECISION NOT NULL DEFAULT 0.0,
        actual_hours_at_trigger DOUBLE PRECISION NOT NULL DEFAULT 0.0,
        completed_at TIMESTAMP WITHOUT TIME ZONE,
        completion_status VARCHAR(50),
        completed_by VARCHAR(100),
        created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await pool.query(`
      ALTER TABLE running_hours_tasks ADD COLUMN IF NOT EXISTS completed_by VARCHAR(100);
    `).catch(() => {});

    await pool.query(`
      CREATE TABLE IF NOT EXISTS sensor_rules (
        unit_id VARCHAR(50) NOT NULL,
        tag_key VARCHAR(100) NOT NULL,
        tag_name VARCHAR(100) NOT NULL,
        low_limit NUMERIC,
        baseline NUMERIC,
        high_limit NUMERIC,
        unit VARCHAR(20),
        enable_alert BOOLEAN NOT NULL DEFAULT TRUE,
        suppress_alert BOOLEAN NOT NULL DEFAULT FALSE,
        direction VARCHAR(20) NOT NULL DEFAULT 'above',
        PRIMARY KEY (unit_id, tag_key)
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS alarms (
        id SERIAL PRIMARY KEY,
        t_stamp TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
        alarm_key VARCHAR(100) NOT NULL,
        tag_id VARCHAR(100) NOT NULL,
        device_id VARCHAR(100),
        unit_id VARCHAR(50),
        area VARCHAR(100),
        message VARCHAR(255) NOT NULL,
        severity VARCHAR(20) NOT NULL,
        status VARCHAR(50) NOT NULL DEFAULT 'Active',
        operator_name VARCHAR(100),
        operator_action VARCHAR(255),
        approver VARCHAR(100),
        rtn VARCHAR(50),
        cleared_at TIMESTAMP WITH TIME ZONE,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // Alter table to migrate existing database columns to TIMESTAMP WITH TIME ZONE
    await pool.query(`
      ALTER TABLE alarms ALTER COLUMN t_stamp TYPE TIMESTAMP WITH TIME ZONE;
      ALTER TABLE alarms ALTER COLUMN cleared_at TYPE TIMESTAMP WITH TIME ZONE;
      ALTER TABLE alarms ALTER COLUMN created_at TYPE TIMESTAMP WITH TIME ZONE;
    `).catch((err) => {
      logger.warn({ err }, "Failed to alter alarms table columns to TIMESTAMP WITH TIME ZONE");
    });

    // Create trigger to block auto-clearing of pid-threshold alarms (e.g. from duplicate developer/old backends)
    await pool.query(`
      CREATE OR REPLACE FUNCTION block_pid_auto_resolve()
      RETURNS TRIGGER AS $$
      BEGIN
        IF NEW.alarm_key LIKE 'pid-threshold:%' AND NEW.status = 'Resolved' AND NEW.approver IS NULL AND NEW.operator_name IS NULL THEN
          NEW.status := OLD.status;
          NEW.cleared_at := OLD.cleared_at;
          NEW.rtn := OLD.rtn;
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
    `);

    await pool.query(`
      DROP TRIGGER IF EXISTS trigger_block_pid_auto_resolve ON alarms;
      CREATE TRIGGER trigger_block_pid_auto_resolve
      BEFORE UPDATE ON alarms
      FOR EACH ROW
      EXECUTE FUNCTION block_pid_auto_resolve();
    `);

    // Cleanup non-cooling-water alarms and warning-level alarms
    await pool.query(`
      DELETE FROM alarms 
      WHERE unit_id NOT LIKE 'cooling-water%' 
         OR severity = 'medium';
    `).catch((err) => {
      logger.warn({ err }, "Failed to perform startup alarms cleanup");
    });

    // Alter cooling_tower_telemetry to add return_temp, supply_temp, st3_return_temp, id_device columns if they don't exist
    await pool.query(`
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS return_temp NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS supply_temp NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS st3_return_temp NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS flow NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS tds NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS ph NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS humidity NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS ambient_temp NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS ambient_illuminance NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS p11_vib_x_speed NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS p11_vib_y_speed NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS p11_vib_z_speed NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS p11_vib_peak_speed NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS p11_vib_x_accel NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS p11_vib_y_accel NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS p11_vib_z_accel NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS p11_vib_x_disp NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS p11_vib_y_disp NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS p11_vib_z_disp NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS p11_temp NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS p3_vib_x_speed NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS p3_vib_y_speed NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS p3_vib_z_speed NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS p3_vib_peak_speed NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS p3_vib_x_accel NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS p3_vib_y_accel NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS p3_vib_z_accel NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS p3_vib_x_disp NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS p3_vib_y_disp NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS p3_vib_z_disp NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS p3_temp NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS makeup_vol NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS makeup_tds NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS blowdown_vol NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS makeup_ph NUMERIC;
      ALTER TABLE cooling_tower_telemetry ADD COLUMN IF NOT EXISTS id_device VARCHAR(50) DEFAULT 'cooling-water-1';
    `).catch((err) => {
      logger.warn({ err }, "Failed to add columns to cooling_tower_telemetry");
    });

    // Create temporary per-minute table for cooling tower telemetry buffer
    await pool.query(`
      CREATE TABLE IF NOT EXISTS cooling_tower_telemetry_minute (
        id SERIAL PRIMARY KEY,
        t_stamp TIMESTAMP WITHOUT TIME ZONE NOT NULL,
        id_device VARCHAR(50) NOT NULL DEFAULT 'cooling-water-1',
        return_temp NUMERIC,
        supply_temp NUMERIC,
        st3_return_temp NUMERIC,
        flow NUMERIC,
        tds NUMERIC,
        ph NUMERIC,
        humidity NUMERIC,
        ambient_temp NUMERIC,
        ambient_illuminance NUMERIC,
        p11_vib_x_speed NUMERIC,
        p11_vib_y_speed NUMERIC,
        p11_vib_z_speed NUMERIC,
        p11_vib_peak_speed NUMERIC,
        p11_vib_x_accel NUMERIC,
        p11_vib_y_accel NUMERIC,
        p11_vib_z_accel NUMERIC,
        p11_vib_x_disp NUMERIC,
        p11_vib_y_disp NUMERIC,
        p11_vib_z_disp NUMERIC,
        p11_temp NUMERIC,
        p3_vib_x_speed NUMERIC,
        p3_vib_y_speed NUMERIC,
        p3_vib_z_speed NUMERIC,
        p3_vib_peak_speed NUMERIC,
        p3_vib_x_accel NUMERIC,
        p3_vib_y_accel NUMERIC,
        p3_vib_z_accel NUMERIC,
        p3_vib_x_disp NUMERIC,
        p3_vib_y_disp NUMERIC,
        p3_vib_z_disp NUMERIC,
        p3_temp NUMERIC,
        makeup_vol NUMERIC,
        makeup_tds NUMERIC,
        blowdown_vol NUMERIC,
        makeup_ph NUMERIC,
        press_ct_p1 NUMERIC,
        press_ct_p2 NUMERIC,
        press_ct3_p11 NUMERIC,
        scaled_level_tank_cooling3 NUMERIC
      );
      CREATE INDEX IF NOT EXISTS idx_ct_minute_t_stamp ON cooling_tower_telemetry_minute (t_stamp);
      ALTER TABLE cooling_tower_telemetry_minute ADD COLUMN IF NOT EXISTS ambient_temp NUMERIC;
      ALTER TABLE cooling_tower_telemetry_minute ADD COLUMN IF NOT EXISTS ambient_illuminance NUMERIC;
      ALTER TABLE cooling_tower_telemetry_minute ADD COLUMN IF NOT EXISTS p11_vib_x_speed NUMERIC;
      ALTER TABLE cooling_tower_telemetry_minute ADD COLUMN IF NOT EXISTS p11_vib_y_speed NUMERIC;
      ALTER TABLE cooling_tower_telemetry_minute ADD COLUMN IF NOT EXISTS p11_vib_z_speed NUMERIC;
      ALTER TABLE cooling_tower_telemetry_minute ADD COLUMN IF NOT EXISTS p11_vib_peak_speed NUMERIC;
      ALTER TABLE cooling_tower_telemetry_minute ADD COLUMN IF NOT EXISTS p11_vib_x_accel NUMERIC;
      ALTER TABLE cooling_tower_telemetry_minute ADD COLUMN IF NOT EXISTS p11_vib_y_accel NUMERIC;
      ALTER TABLE cooling_tower_telemetry_minute ADD COLUMN IF NOT EXISTS p11_vib_z_accel NUMERIC;
      ALTER TABLE cooling_tower_telemetry_minute ADD COLUMN IF NOT EXISTS p11_vib_x_disp NUMERIC;
      ALTER TABLE cooling_tower_telemetry_minute ADD COLUMN IF NOT EXISTS p11_vib_y_disp NUMERIC;
      ALTER TABLE cooling_tower_telemetry_minute ADD COLUMN IF NOT EXISTS p11_vib_z_disp NUMERIC;
      ALTER TABLE cooling_tower_telemetry_minute ADD COLUMN IF NOT EXISTS p11_temp NUMERIC;
      ALTER TABLE cooling_tower_telemetry_minute ADD COLUMN IF NOT EXISTS p3_vib_x_speed NUMERIC;
      ALTER TABLE cooling_tower_telemetry_minute ADD COLUMN IF NOT EXISTS p3_vib_y_speed NUMERIC;
      ALTER TABLE cooling_tower_telemetry_minute ADD COLUMN IF NOT EXISTS p3_vib_z_speed NUMERIC;
      ALTER TABLE cooling_tower_telemetry_minute ADD COLUMN IF NOT EXISTS p3_vib_peak_speed NUMERIC;
      ALTER TABLE cooling_tower_telemetry_minute ADD COLUMN IF NOT EXISTS p3_vib_x_accel NUMERIC;
      ALTER TABLE cooling_tower_telemetry_minute ADD COLUMN IF NOT EXISTS p3_vib_y_accel NUMERIC;
      ALTER TABLE cooling_tower_telemetry_minute ADD COLUMN IF NOT EXISTS p3_vib_z_accel NUMERIC;
      ALTER TABLE cooling_tower_telemetry_minute ADD COLUMN IF NOT EXISTS p3_vib_x_disp NUMERIC;
      ALTER TABLE cooling_tower_telemetry_minute ADD COLUMN IF NOT EXISTS p3_vib_y_disp NUMERIC;
      ALTER TABLE cooling_tower_telemetry_minute ADD COLUMN IF NOT EXISTS p3_vib_z_disp NUMERIC;
      ALTER TABLE cooling_tower_telemetry_minute ADD COLUMN IF NOT EXISTS p3_temp NUMERIC;
      ALTER TABLE cooling_tower_telemetry_minute ADD COLUMN IF NOT EXISTS makeup_vol NUMERIC;
      ALTER TABLE cooling_tower_telemetry_minute ADD COLUMN IF NOT EXISTS makeup_tds NUMERIC;
      ALTER TABLE cooling_tower_telemetry_minute ADD COLUMN IF NOT EXISTS blowdown_vol NUMERIC;
      ALTER TABLE cooling_tower_telemetry_minute ADD COLUMN IF NOT EXISTS makeup_ph NUMERIC;

      -- Deduplicate any existing duplicate minute entries and create unique index
      DELETE FROM cooling_tower_telemetry_minute a USING cooling_tower_telemetry_minute b
      WHERE a.id < b.id AND a.t_stamp = b.t_stamp AND a.id_device = b.id_device;
      CREATE UNIQUE INDEX IF NOT EXISTS uq_ct_minute_t_stamp_device ON cooling_tower_telemetry_minute (t_stamp, id_device);
    `).catch((err) => {
      logger.warn({ err }, "Failed to create cooling_tower_telemetry_minute table");
    });

    // 3-SECOND COOLING VIBRATION TELEMETRY ROLLING 1-HOUR FIFO TABLE (MAX 1,200 ROWS PER MOTOR)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS cooling_vibration_trend_3s (
        device_id VARCHAR(50) NOT NULL,
        equipment_key VARCHAR(32) NOT NULL,
        t_stamp TIMESTAMP WITHOUT TIME ZONE NOT NULL,
        x_speed NUMERIC,
        y_speed NUMERIC,
        z_speed NUMERIC,
        peak_speed NUMERIC,
        x_accel NUMERIC,
        y_accel NUMERIC,
        z_accel NUMERIC,
        x_disp NUMERIC,
        y_disp NUMERIC,
        z_disp NUMERIC,
        temp NUMERIC,
        PRIMARY KEY (device_id, equipment_key, t_stamp)
      );
      CREATE INDEX IF NOT EXISTS idx_cooling_vib_3s_tstamp ON cooling_vibration_trend_3s (t_stamp ASC);
      CREATE INDEX IF NOT EXISTS idx_cooling_vib_3s_dev_eq_ts ON cooling_vibration_trend_3s (device_id, equipment_key, t_stamp DESC);
      DELETE FROM cooling_vibration_trend_3s WHERE t_stamp < (NOW() AT TIME ZONE 'Asia/Jakarta') - INTERVAL '1 hour';
    `).catch((err) => {
      logger.warn({ err }, "Failed to create cooling_vibration_trend_3s table");
    });

    // REUSABLE MACHINE PROCESS BATCH DURATION TABLE (e.g. ST-3 Heating / Sterilization / Cooling + Jumo Batch)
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
      CREATE INDEX IF NOT EXISTS idx_mpd_unit_machine_started ON machine_process_durations (unit_id, machine_code, started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_mpd_unit_batch ON machine_process_durations (unit_id, machine_code, batch_key);
      CREATE INDEX IF NOT EXISTS idx_mpd_running ON machine_process_durations (status) WHERE status = 'running';
    `).catch((err) => {
      logger.warn({ err }, "Failed to create machine_process_durations table");
    });

    // PERSISTENT AUDIT TRAIL TABLE IN POSTGRESQL (GUARANTEES ZERO LOST AUDIT LOGS)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS audit_logs (
        id BIGSERIAL PRIMARY KEY,
        actor_id VARCHAR(128) NOT NULL,
        action VARCHAR(100) NOT NULL,
        resource_type VARCHAR(64),
        resource_id VARCHAR(128),
        unit_id VARCHAR(64),
        meta JSONB,
        ip VARCHAR(64),
        mac VARCHAR(64),
        ts TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_audit_logs_ts ON audit_logs (ts DESC);
      CREATE INDEX IF NOT EXISTS idx_audit_logs_unit_ts ON audit_logs (unit_id, ts DESC);
      CREATE INDEX IF NOT EXISTS idx_audit_logs_resource_ts ON audit_logs (resource_id, ts DESC);
      CREATE INDEX IF NOT EXISTS idx_audit_logs_action_ts ON audit_logs (action, ts DESC);
    `).catch((err) => {
      logger.warn({ err }, "Failed to create audit_logs table");
    });

    // Move any existing minute-level rows from main table to temporary table
    await pool.query(`
      INSERT INTO cooling_tower_telemetry_minute (t_stamp, id_device, return_temp, supply_temp, st3_return_temp)
      SELECT t_stamp, id_device, return_temp, supply_temp, st3_return_temp
      FROM cooling_tower_telemetry
      WHERE EXTRACT(MINUTE FROM t_stamp) != 0 OR EXTRACT(SECOND FROM t_stamp) != 0;

      DELETE FROM cooling_tower_telemetry
      WHERE EXTRACT(MINUTE FROM t_stamp) != 0 OR EXTRACT(SECOND FROM t_stamp) != 0;

      -- Deduplicate hourly records in cooling_tower_telemetry
      DELETE FROM cooling_tower_telemetry
      WHERE id NOT IN (
        SELECT MIN(id)
        FROM cooling_tower_telemetry
        GROUP BY date_trunc('hour', t_stamp), id_device
      );

      -- Clean up any empty rows where all sensor values are null
      DELETE FROM cooling_tower_telemetry
      WHERE return_temp IS NULL AND supply_temp IS NULL AND st3_return_temp IS NULL
        AND flow IS NULL AND tds IS NULL AND ph IS NULL AND humidity IS NULL
        AND ambient_temp IS NULL AND ambient_illuminance IS NULL
        AND p11_vib_peak_speed IS NULL AND p3_vib_peak_speed IS NULL;
    `).catch((err) => {
      logger.warn({ err }, "Failed to migrate and clean minute data in cooling_tower_telemetry");
    });

    // Idempotent auto-hydration of newly available Cooling WF1-U3 Ambient & Vibration API tags in global_configs
    // Only fills empty ("") or missing mappings — never overwrites user-customized endpoints/keys.
    try {
      const cooling3Url = "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/cooling3";
      const coolingNewTagDefaults: { tagKey: string; tagName: string; unit: string; jsonKey: string }[] = [
        { tagKey: "cooling-water/ambient_temp", tagName: "Ambient Temp", unit: "°C", jsonKey: "7_Ambi_Temp0" },
        { tagKey: "cooling-water/ambient_humidity", tagName: "Ambient Humidity", unit: "%", jsonKey: "7_Ambi_Humy0" },
        { tagKey: "cooling-water/ambient_illuminance", tagName: "Ambient Illuminance", unit: "lux", jsonKey: "7_Ambi_Iluminance0" },
        { tagKey: "cooling-water/ct3_vibra_motor", tagName: "CT-3 Vibration Motor Sirk", unit: "mm/s", jsonKey: "1_P11_X_Speed0_Scale" },
        { tagKey: "cooling-water/eq_vib_st03", tagName: "MTR-7 Vibration ST-3", unit: "mm/s", jsonKey: "1_P3_X_Speed0_Scale" },
        { tagKey: "cooling-water/p11_vib_x_speed", tagName: "CT-3 Motor (P11) Vib Speed X", unit: "mm/s", jsonKey: "1_P11_X_Speed0_Scale" },
        { tagKey: "cooling-water/p11_vib_y_speed", tagName: "CT-3 Motor (P11) Vib Speed Y", unit: "mm/s", jsonKey: "1_P11_Y_Speed0_Scale" },
        { tagKey: "cooling-water/p11_vib_z_speed", tagName: "CT-3 Motor (P11) Vib Speed Z", unit: "mm/s", jsonKey: "1_P11_Z_Speed0_Scale" },
        { tagKey: "cooling-water/p11_vib_x_accel", tagName: "CT-3 Motor (P11) Vib Accel X", unit: "m/s²", jsonKey: "1_P11_X_Acceleration0_Scale" },
        { tagKey: "cooling-water/p11_vib_y_accel", tagName: "CT-3 Motor (P11) Vib Accel Y", unit: "m/s²", jsonKey: "1_P11_Y_Acceleration0_Scale" },
        { tagKey: "cooling-water/p11_vib_z_accel", tagName: "CT-3 Motor (P11) Vib Accel Z", unit: "m/s²", jsonKey: "1_P11_Z_Acceleration0_Scale" },
        { tagKey: "cooling-water/p11_vib_x_disp", tagName: "CT-3 Motor (P11) Vib Disp X", unit: "µm", jsonKey: "1_P11_X_Displacement0_Scale" },
        { tagKey: "cooling-water/p11_vib_y_disp", tagName: "CT-3 Motor (P11) Vib Disp Y", unit: "µm", jsonKey: "1_P11_Y_Displacement0_Scale" },
        { tagKey: "cooling-water/p11_vib_z_disp", tagName: "CT-3 Motor (P11) Vib Disp Z", unit: "µm", jsonKey: "1_P11_Z_Displacement0_Scale" },
        { tagKey: "cooling-water/p11_temp", tagName: "CT-3 Motor (P11) Bearing Temp", unit: "°C", jsonKey: "1_P11_Temperature0_Scale" },
        { tagKey: "cooling-water/p3_vib_x_speed", tagName: "ST-3 Motor (P3) Vib Speed X", unit: "mm/s", jsonKey: "1_P3_X_Speed0_Scale" },
        { tagKey: "cooling-water/p3_vib_y_speed", tagName: "ST-3 Motor (P3) Vib Speed Y", unit: "mm/s", jsonKey: "1_P3_Y_Speed0_Scale" },
        { tagKey: "cooling-water/p3_vib_z_speed", tagName: "ST-3 Motor (P3) Vib Speed Z", unit: "mm/s", jsonKey: "1_P3_Z_Speed0_Scale" },
        { tagKey: "cooling-water/p3_vib_x_accel", tagName: "ST-3 Motor (P3) Vib Accel X", unit: "m/s²", jsonKey: "1_P3_X_Acceleration0_Scale" },
        { tagKey: "cooling-water/p3_vib_y_accel", tagName: "ST-3 Motor (P3) Vib Accel Y", unit: "m/s²", jsonKey: "1_P3_Y_Acceleration0_Scale" },
        { tagKey: "cooling-water/p3_vib_z_accel", tagName: "ST-3 Motor (P3) Vib Accel Z", unit: "m/s²", jsonKey: "1_P3_Z_Acceleration0_Scale" },
        { tagKey: "cooling-water/p3_vib_x_disp", tagName: "ST-3 Motor (P3) Vib Disp X", unit: "µm", jsonKey: "1_P3_X_Displacement0_Scale" },
        { tagKey: "cooling-water/p3_vib_y_disp", tagName: "ST-3 Motor (P3) Vib Disp Y", unit: "µm", jsonKey: "1_P3_Y_Displacement0_Scale" },
        { tagKey: "cooling-water/p3_vib_z_disp", tagName: "ST-3 Motor (P3) Vib Disp Z", unit: "µm", jsonKey: "1_P3_Z_Displacement0_Scale" },
        { tagKey: "cooling-water/p3_temp", tagName: "ST-3 Motor (P3) Bearing Temp", unit: "°C", jsonKey: "1_P3_Temperature0_Scale" }
      ];

      const listRes = await pool.query(
        "SELECT value FROM global_configs WHERE key = $1",
        ["api_sources_list_cooling-water-1"]
      );
      if (listRes.rows.length > 0 && Array.isArray(listRes.rows[0].value)) {
        const rows: any[] = [...listRes.rows[0].value];
        let changed = false;
        for (const def of coolingNewTagDefaults) {
          const idx = rows.findIndex((r) => r?.tagKey === def.tagKey);
          if (idx >= 0) {
            const cur = rows[idx];
            if (!String(cur.url || "").trim() || !String(cur.jsonKey || "").trim()) {
              rows[idx] = {
                ...cur,
                url: String(cur.url || "").trim() || cooling3Url,
                jsonKey: String(cur.jsonKey || "").trim() || def.jsonKey
              };
              changed = true;
            }
          } else {
            rows.push({
              tagKey: def.tagKey,
              tagName: def.tagName,
              url: cooling3Url,
              unit: def.unit,
              jsonKey: def.jsonKey
            });
            changed = true;
          }
        }
        if (changed) {
          await pool.query(
            "UPDATE global_configs SET value = $2::jsonb, updated_at = NOW() WHERE key = $1",
            ["api_sources_list_cooling-water-1", JSON.stringify(rows)]
          );
          logger.info("Hydrated Cooling WF1-U3 ambient & vibration mappings in api_sources_list_cooling-water-1");
        }
      }

      const mapRes = await pool.query(
        "SELECT value FROM global_configs WHERE key = $1",
        ["api_sources_map_cooling-water-1"]
      );
      if (mapRes.rows.length > 0 && mapRes.rows[0].value && typeof mapRes.rows[0].value === "object") {
        const mapObj: Record<string, string> = { ...mapRes.rows[0].value };
        let mapChanged = false;
        for (const def of coolingNewTagDefaults) {
          if (!String(mapObj[def.tagKey] || "").trim()) {
            mapObj[def.tagKey] = cooling3Url;
            mapChanged = true;
          }
        }
        if (mapChanged) {
          await pool.query(
            "UPDATE global_configs SET value = $2::jsonb, updated_at = NOW() WHERE key = $1",
            ["api_sources_map_cooling-water-1", JSON.stringify(mapObj)]
          );
          logger.info("Hydrated Cooling WF1-U3 ambient & vibration URLs in api_sources_map_cooling-water-1");
        }
      }
    } catch (hydrateErr: any) {
      logger.warn({ err: hydrateErr?.message }, "Cooling WF1-U3 ambient & vibration config hydration skipped");
    }

    // Create trigger to automatically intercept and redirect any minute-level insert to cooling_tower_telemetry_minute
    await pool.query(`
      CREATE OR REPLACE FUNCTION trg_route_cooling_telemetry()
      RETURNS TRIGGER AS $$
      BEGIN
          IF EXTRACT(MINUTE FROM NEW.t_stamp) != 0 OR EXTRACT(SECOND FROM NEW.t_stamp) != 0 THEN
              INSERT INTO public.cooling_tower_telemetry_minute (
                  t_stamp, 
                  id_device, 
                  return_temp, 
                  supply_temp, 
                  st3_return_temp
              ) VALUES (
                  NEW.t_stamp, 
                  NEW.id_device, 
                  NEW.return_temp, 
                  NEW.supply_temp, 
                  NEW.st3_return_temp
              );
              RETURN NULL;
          END IF;
          RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;

      DROP TRIGGER IF EXISTS trg_cooling_telemetry_minute_filter ON public.cooling_tower_telemetry;
      CREATE TRIGGER trg_cooling_telemetry_minute_filter
      BEFORE INSERT ON public.cooling_tower_telemetry
      FOR EACH ROW
      EXECUTE FUNCTION trg_route_cooling_telemetry();
    `).catch((err) => {
      logger.warn({ err }, "Failed to create trg_cooling_telemetry_minute_filter trigger");
    });

    await pool.query(`
      CREATE TABLE IF NOT EXISTS api_sources (
        id SERIAL PRIMARY KEY,
        unit_id VARCHAR(50) NOT NULL,
        name VARCHAR(255) NOT NULL,
        url TEXT NOT NULL,
        method VARCHAR(10) NOT NULL DEFAULT 'GET',
        headers JSONB DEFAULT '{}'::jsonb,
        polling_interval_ms INT NOT NULL DEFAULT 2000,
        selected_fields JSONB DEFAULT '[]'::jsonb,
        enabled BOOLEAN NOT NULL DEFAULT FALSE,
        mode VARCHAR(20) NOT NULL DEFAULT 'test',
        last_tested_at TIMESTAMP WITHOUT TIME ZONE,
        last_test_status INT,
        created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS electricity_config (
        id SERIAL PRIMARY KEY,
        config_type VARCHAR(50) NOT NULL,
        config_key VARCHAR(100) NOT NULL,
        label VARCHAR(255) NOT NULL,
        value JSONB DEFAULT '{}'::jsonb,
        sort_order INT NOT NULL DEFAULT 0,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(config_type, config_key)
      );
    `);

    // --- ELECTRICITY TELEMETRY RAW TABLES ---
    await pool.query(`
      CREATE TABLE IF NOT EXISTS electric_pln_telemetry (
        id SERIAL PRIMARY KEY,
        t_stamp TIMESTAMP WITHOUT TIME ZONE NOT NULL,
        status_pm8000 BOOLEAN,
        volt_ab NUMERIC(10,2),
        volt_bc NUMERIC(10,2),
        volt_ca NUMERIC(10,2),
        volt_ll NUMERIC(10,2),
        current_a NUMERIC(10,3),
        current_b NUMERIC(10,3),
        current_c NUMERIC(10,3),
        frequency NUMERIC(6,3),
        active_power NUMERIC(15,3),
        reactive_power_total NUMERIC(15,3),
        apparent_power_total NUMERIC(15,3),
        power_factor NUMERIC,
        voltage_unbalance NUMERIC,
        current_unbalance NUMERIC,
        thd_volt_a NUMERIC,
        thd_volt_b NUMERIC,
        thd_volt_c NUMERIC,
        thd_current_a NUMERIC,
        thd_current_b NUMERIC,
        thd_current_c NUMERIC,
        active_energy NUMERIC(15,3),
        kvarh NUMERIC,
        kvah NUMERIC,
        peak_demand NUMERIC,
        export_pln NUMERIC
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS electric_wf1_telemetry (
        id SERIAL PRIMARY KEY,
        t_stamp TIMESTAMP WITHOUT TIME ZONE NOT NULL,
        status_pm5500 BOOLEAN,
        volt_ab NUMERIC(10,2),
        volt_bc NUMERIC(10,2),
        volt_ca NUMERIC(10,2),
        volt_ll NUMERIC(10,2),
        current_a NUMERIC(10,3),
        current_b NUMERIC(10,3),
        current_c NUMERIC(10,3),
        frequency NUMERIC(6,3),
        active_power_total NUMERIC(15,3),
        reactive_power_total NUMERIC(15,3),
        apparent_power_total NUMERIC(15,3),
        power_factor NUMERIC,
        voltage_unbalance NUMERIC,
        current_unbalance NUMERIC,
        thd_volt_a NUMERIC,
        thd_volt_b NUMERIC,
        thd_volt_c NUMERIC,
        thd_current_a NUMERIC,
        thd_current_b NUMERIC,
        thd_current_c NUMERIC,
        active_energy NUMERIC(15,3),
        kvarh NUMERIC,
        kvah NUMERIC
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS electric_wf2_telemetry (
        id SERIAL PRIMARY KEY,
        t_stamp TIMESTAMP WITHOUT TIME ZONE NOT NULL,
        status_pm5500 BOOLEAN,
        volt_ab NUMERIC(10,2),
        volt_bc NUMERIC(10,2),
        volt_ca NUMERIC(10,2),
        volt_ll NUMERIC(10,2),
        current_a NUMERIC(10,3),
        current_b NUMERIC(10,3),
        current_c NUMERIC(10,3),
        frequency NUMERIC(6,3),
        active_power_total NUMERIC(15,3),
        reactive_power_total NUMERIC(15,3),
        apparent_power_total NUMERIC(15,3),
        power_factor NUMERIC,
        voltage_unbalance NUMERIC,
        current_unbalance NUMERIC,
        thd_volt_a NUMERIC,
        thd_volt_b NUMERIC,
        thd_volt_c NUMERIC,
        thd_current_a NUMERIC,
        thd_current_b NUMERIC,
        thd_current_c NUMERIC,
        active_energy NUMERIC(15,3),
        kvarh NUMERIC,
        kvah NUMERIC
      );
    `);

    // --- ELECTRICITY TELEMETRY MONTHLY TABLES ---
    await pool.query(`
      CREATE TABLE IF NOT EXISTS electric_pln_monthly (
        year_month VARCHAR(7) PRIMARY KEY,
        energy_start NUMERIC(15,3),
        energy_end NUMERIC(15,3),
        kwh_consumed NUMERIC(15,3),
        active_power_peak NUMERIC(15,3),
        volt_ll_avg NUMERIC(10,2),
        current_avg NUMERIC(10,3),
        power_factor_avg NUMERIC,
        power_factor_min NUMERIC,
        frequency_avg NUMERIC(6,3),
        updated_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS electric_wf1_monthly (
        year_month VARCHAR(7) PRIMARY KEY,
        energy_start NUMERIC(15,3),
        energy_end NUMERIC(15,3),
        kwh_consumed NUMERIC(15,3),
        active_power_peak NUMERIC(15,3),
        volt_ll_avg NUMERIC(10,2),
        current_avg NUMERIC(10,3),
        power_factor_avg NUMERIC,
        power_factor_min NUMERIC,
        frequency_avg NUMERIC(6,3),
        updated_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS electric_wf2_monthly (
        year_month VARCHAR(7) PRIMARY KEY,
        energy_start NUMERIC(15,3),
        energy_end NUMERIC(15,3),
        kwh_consumed NUMERIC(15,3),
        active_power_peak NUMERIC(15,3),
        volt_ll_avg NUMERIC(10,2),
        current_avg NUMERIC(10,3),
        power_factor_avg NUMERIC,
        power_factor_min NUMERIC,
        frequency_avg NUMERIC(6,3),
        updated_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);

    // Alter existing columns to avoid numeric field overflow
    const tablesToAlter = ["electric_pln_telemetry", "electric_wf1_telemetry", "electric_wf2_telemetry"];
    for (const table of tablesToAlter) {
      await pool.query(`ALTER TABLE ${table} ALTER COLUMN voltage_unbalance TYPE NUMERIC;`);
      await pool.query(`ALTER TABLE ${table} ALTER COLUMN current_unbalance TYPE NUMERIC;`);
      await pool.query(`ALTER TABLE ${table} ALTER COLUMN thd_volt_a TYPE NUMERIC;`);
      await pool.query(`ALTER TABLE ${table} ALTER COLUMN thd_volt_b TYPE NUMERIC;`);
      await pool.query(`ALTER TABLE ${table} ALTER COLUMN thd_volt_c TYPE NUMERIC;`);
      await pool.query(`ALTER TABLE ${table} ALTER COLUMN thd_current_a TYPE NUMERIC;`);
      await pool.query(`ALTER TABLE ${table} ALTER COLUMN thd_current_b TYPE NUMERIC;`);
      await pool.query(`ALTER TABLE ${table} ALTER COLUMN thd_current_c TYPE NUMERIC;`);
      await pool.query(`ALTER TABLE ${table} ALTER COLUMN power_factor TYPE NUMERIC;`);
    }

    const monthlyTablesToAlter = ["electric_pln_monthly", "electric_wf1_monthly", "electric_wf2_monthly"];
    for (const table of monthlyTablesToAlter) {
      await pool.query(`ALTER TABLE ${table} ALTER COLUMN power_factor_avg TYPE NUMERIC;`);
      await pool.query(`ALTER TABLE ${table} ALTER COLUMN power_factor_min TYPE NUMERIC;`);
    }

    // Ensure peak_demand and export_pln columns exist on electric_pln_telemetry (historical rows default to NULL)
    await pool.query(`ALTER TABLE electric_pln_telemetry ADD COLUMN IF NOT EXISTS peak_demand NUMERIC;`);
    await pool.query(`ALTER TABLE electric_pln_telemetry ADD COLUMN IF NOT EXISTS export_pln NUMERIC;`);

    // Ensure timestamp indexes for fast telemetry queries
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_electric_pln_tstamp ON electric_pln_telemetry (t_stamp DESC);
      CREATE INDEX IF NOT EXISTS idx_electric_wf1_tstamp ON electric_wf1_telemetry (t_stamp DESC);
      CREATE INDEX IF NOT EXISTS idx_electric_wf2_tstamp ON electric_wf2_telemetry (t_stamp DESC);
    `);

    // --- SUB-DISTRIBUTION POWER METER TELEMETRY TABLE ---
    await pool.query(`
      CREATE TABLE IF NOT EXISTS electric_pm_telemetry (
        id SERIAL PRIMARY KEY,
        t_stamp TIMESTAMP WITHOUT TIME ZONE NOT NULL,
        group_id VARCHAR(20) NOT NULL,
        pm_id VARCHAR(50) NOT NULL,
        status BOOLEAN,
        volt_ab NUMERIC,
        volt_bc NUMERIC,
        volt_ca NUMERIC,
        volt_ll NUMERIC,
        volt_an NUMERIC,
        volt_bn NUMERIC,
        volt_cn NUMERIC,
        volt_ln NUMERIC,
        current_a NUMERIC,
        current_b NUMERIC,
        current_c NUMERIC,
        frequency NUMERIC,
        active_power_total NUMERIC,
        reactive_power_total NUMERIC,
        apparent_power_total NUMERIC,
        power_factor NUMERIC,
        voltage_unbalance NUMERIC,
        current_unbalance NUMERIC,
        thd_volt_a NUMERIC,
        thd_volt_b NUMERIC,
        thd_volt_c NUMERIC,
        thd_current_a NUMERIC,
        thd_current_b NUMERIC,
        thd_current_c NUMERIC,
        active_energy NUMERIC,
        kvarh NUMERIC,
        kvah NUMERIC
      );
      CREATE INDEX IF NOT EXISTS idx_electric_pm_telemetry_pm_time ON electric_pm_telemetry (pm_id, t_stamp DESC);
      CREATE INDEX IF NOT EXISTS idx_electric_pm_telemetry_grp_time ON electric_pm_telemetry (group_id, t_stamp DESC);
    `);

    // --- TEMPORARY PER-MINUTE BUFFER TABLES FOR ELECTRICITY ---
    await pool.query(`
      CREATE TABLE IF NOT EXISTS electric_pln_telemetry_minute (
        id SERIAL PRIMARY KEY,
        t_stamp TIMESTAMP WITHOUT TIME ZONE NOT NULL,
        status_pm8000 BOOLEAN,
        volt_ab NUMERIC,
        volt_bc NUMERIC,
        volt_ca NUMERIC,
        volt_ll NUMERIC,
        volt_an NUMERIC,
        volt_bn NUMERIC,
        volt_cn NUMERIC,
        volt_ln NUMERIC,
        current_a NUMERIC,
        current_b NUMERIC,
        current_c NUMERIC,
        frequency NUMERIC,
        active_power NUMERIC,
        reactive_power_total NUMERIC,
        apparent_power_total NUMERIC,
        power_factor NUMERIC,
        voltage_unbalance NUMERIC,
        current_unbalance NUMERIC,
        thd_volt_a NUMERIC,
        thd_volt_b NUMERIC,
        thd_volt_c NUMERIC,
        thd_current_a NUMERIC,
        thd_current_b NUMERIC,
        thd_current_c NUMERIC,
        active_energy NUMERIC,
        kvarh NUMERIC,
        kvah NUMERIC,
        export_pln NUMERIC
      );
      ALTER TABLE electric_pln_telemetry_minute ADD COLUMN IF NOT EXISTS export_pln NUMERIC;
      CREATE UNIQUE INDEX IF NOT EXISTS uq_pln_minute_tstamp ON electric_pln_telemetry_minute (t_stamp);
      CREATE INDEX IF NOT EXISTS idx_electric_pln_minute_tstamp ON electric_pln_telemetry_minute (t_stamp DESC);

      CREATE TABLE IF NOT EXISTS electric_wf1_telemetry_minute (
        id SERIAL PRIMARY KEY,
        t_stamp TIMESTAMP WITHOUT TIME ZONE NOT NULL,
        status_pm5500 BOOLEAN,
        volt_ab NUMERIC,
        volt_bc NUMERIC,
        volt_ca NUMERIC,
        volt_ll NUMERIC,
        current_a NUMERIC,
        current_b NUMERIC,
        current_c NUMERIC,
        frequency NUMERIC,
        active_power_total NUMERIC,
        reactive_power_total NUMERIC,
        apparent_power_total NUMERIC,
        power_factor NUMERIC,
        voltage_unbalance NUMERIC,
        current_unbalance NUMERIC,
        thd_volt_a NUMERIC,
        thd_volt_b NUMERIC,
        thd_volt_c NUMERIC,
        thd_current_a NUMERIC,
        thd_current_b NUMERIC,
        thd_current_c NUMERIC,
        active_energy NUMERIC,
        kvarh NUMERIC,
        kvah NUMERIC
      );
      CREATE INDEX IF NOT EXISTS idx_electric_wf1_minute_tstamp ON electric_wf1_telemetry_minute (t_stamp DESC);

      CREATE TABLE IF NOT EXISTS electric_wf2_telemetry_minute (
        id SERIAL PRIMARY KEY,
        t_stamp TIMESTAMP WITHOUT TIME ZONE NOT NULL,
        status_pm5500 BOOLEAN,
        volt_ab NUMERIC,
        volt_bc NUMERIC,
        volt_ca NUMERIC,
        volt_ll NUMERIC,
        current_a NUMERIC,
        current_b NUMERIC,
        current_c NUMERIC,
        frequency NUMERIC,
        active_power_total NUMERIC,
        reactive_power_total NUMERIC,
        apparent_power_total NUMERIC,
        power_factor NUMERIC,
        voltage_unbalance NUMERIC,
        current_unbalance NUMERIC,
        thd_volt_a NUMERIC,
        thd_volt_b NUMERIC,
        thd_volt_c NUMERIC,
        thd_current_a NUMERIC,
        thd_current_b NUMERIC,
        thd_current_c NUMERIC,
        active_energy NUMERIC,
        kvarh NUMERIC,
        kvah NUMERIC
      );
      CREATE INDEX IF NOT EXISTS idx_electric_wf2_minute_tstamp ON electric_wf2_telemetry_minute (t_stamp DESC);

      -- 5-SECOND INCOMING TREND TABLE (PLN, WF1, WF2) FOR CURRENT 1-HOUR WINDOW
      CREATE TABLE IF NOT EXISTS electric_incoming_trend_5s (
        id BIGSERIAL PRIMARY KEY,
        device_id VARCHAR(50) NOT NULL,
        t_stamp TIMESTAMP WITHOUT TIME ZONE NOT NULL,
        hour INT NOT NULL,
        volt_ll NUMERIC,
        volt_ab NUMERIC,
        volt_bc NUMERIC,
        volt_ca NUMERIC,
        active_power NUMERIC,
        current_a NUMERIC,
        current_b NUMERIC,
        current_c NUMERIC
      );
      CREATE INDEX IF NOT EXISTS idx_incoming_trend_5s_dev_hour ON electric_incoming_trend_5s (device_id, hour);
      CREATE INDEX IF NOT EXISTS idx_incoming_trend_5s_tstamp ON electric_incoming_trend_5s (t_stamp ASC);
      CREATE INDEX IF NOT EXISTS idx_incoming_trend_5s_dev_ts ON electric_incoming_trend_5s (device_id, t_stamp DESC);
      DELETE FROM electric_incoming_trend_5s WHERE t_stamp < (NOW() AT TIME ZONE 'Asia/Jakarta') - INTERVAL '1 hour';
      DELETE FROM electric_incoming_trend_5s a USING electric_incoming_trend_5s b WHERE a.id < b.id AND a.device_id = b.device_id AND a.t_stamp = b.t_stamp;
      CREATE UNIQUE INDEX IF NOT EXISTS uq_incoming_trend_5s_dev_ts ON electric_incoming_trend_5s (device_id, t_stamp);

      -- 3-SECOND TRANSFORMER ROLLING 24-HOUR TABLE (FIFO SLIDING WINDOW)
      CREATE TABLE IF NOT EXISTS electric_trafo_rolling_3s (
        pm_id VARCHAR(32) NOT NULL,
        t_stamp TIMESTAMP WITHOUT TIME ZONE NOT NULL,
        status BOOLEAN DEFAULT true,
        volt_ab NUMERIC,
        volt_bc NUMERIC,
        volt_ca NUMERIC,
        active_power_total NUMERIC,
        current_a NUMERIC,
        current_b NUMERIC,
        current_c NUMERIC,
        power_factor NUMERIC,
        volt_an NUMERIC,
        volt_bn NUMERIC,
        volt_cn NUMERIC,
        volt_ln NUMERIC,
        PRIMARY KEY (pm_id, t_stamp)
      );
      CREATE INDEX IF NOT EXISTS idx_trafo_rolling_3s_ts ON electric_trafo_rolling_3s (t_stamp);

      CREATE TABLE IF NOT EXISTS electric_pm_telemetry_minute (
        id SERIAL PRIMARY KEY,
        t_stamp TIMESTAMP WITHOUT TIME ZONE NOT NULL,
        group_id VARCHAR(20) NOT NULL,
        pm_id VARCHAR(50) NOT NULL,
        status BOOLEAN,
        volt_ab NUMERIC,
        volt_bc NUMERIC,
        volt_ca NUMERIC,
        volt_ll NUMERIC,
        current_a NUMERIC,
        current_b NUMERIC,
        current_c NUMERIC,
        frequency NUMERIC,
        active_power_total NUMERIC,
        reactive_power_total NUMERIC,
        apparent_power_total NUMERIC,
        power_factor NUMERIC,
        voltage_unbalance NUMERIC,
        current_unbalance NUMERIC,
        thd_volt_a NUMERIC,
        thd_volt_b NUMERIC,
        thd_volt_c NUMERIC,
        thd_current_a NUMERIC,
        thd_current_b NUMERIC,
        thd_current_c NUMERIC,
        active_energy NUMERIC,
        kvarh NUMERIC,
        kvah NUMERIC
      );
      CREATE INDEX IF NOT EXISTS idx_electric_pm_minute_time ON electric_pm_telemetry_minute (pm_id, t_stamp DESC);

      CREATE TABLE IF NOT EXISTS electric_plts_telemetry (
        id SERIAL PRIMARY KEY,
        t_stamp TIMESTAMP WITHOUT TIME ZONE NOT NULL,
        poi_id VARCHAR(20) NOT NULL,
        status BOOLEAN,
        volt_ab NUMERIC,
        volt_bc NUMERIC,
        volt_ca NUMERIC,
        volt_an NUMERIC,
        volt_bn NUMERIC,
        volt_cn NUMERIC,
        frequency NUMERIC,
        active_power NUMERIC,
        total_kwh NUMERIC,
        total_kvarh NUMERIC,
        power_factor NUMERIC
      );
      CREATE INDEX IF NOT EXISTS idx_electric_plts_tstamp ON electric_plts_telemetry (poi_id, t_stamp DESC);

      CREATE TABLE IF NOT EXISTS electric_plts_telemetry_minute (
        id SERIAL PRIMARY KEY,
        t_stamp TIMESTAMP WITHOUT TIME ZONE NOT NULL,
        poi_id VARCHAR(20) NOT NULL,
        status BOOLEAN,
        volt_ab NUMERIC,
        volt_bc NUMERIC,
        volt_ca NUMERIC,
        volt_an NUMERIC,
        volt_bn NUMERIC,
        volt_cn NUMERIC,
        frequency NUMERIC,
        active_power NUMERIC,
        total_kwh NUMERIC,
        total_kvarh NUMERIC,
        power_factor NUMERIC
      );
      CREATE INDEX IF NOT EXISTS idx_electric_plts_minute_tstamp ON electric_plts_telemetry_minute (poi_id, t_stamp DESC);

      ALTER TABLE electric_plts_telemetry ADD COLUMN IF NOT EXISTS power_factor NUMERIC;
      ALTER TABLE electric_plts_telemetry_minute ADD COLUMN IF NOT EXISTS power_factor NUMERIC;
      ALTER TABLE electric_plts_telemetry ADD COLUMN IF NOT EXISTS peak_demand NUMERIC;
      ALTER TABLE electric_pln_telemetry ADD COLUMN IF NOT EXISTS peak_demand NUMERIC;
      ALTER TABLE electric_pln_telemetry_minute ADD COLUMN IF NOT EXISTS peak_demand NUMERIC;
      ALTER TABLE electric_plts_telemetry_minute ADD COLUMN IF NOT EXISTS peak_demand NUMERIC;

      DELETE FROM electric_wf1_telemetry_minute a USING electric_wf1_telemetry_minute b WHERE a.id < b.id AND a.t_stamp = b.t_stamp;
      CREATE UNIQUE INDEX IF NOT EXISTS uq_wf1_minute_tstamp ON electric_wf1_telemetry_minute (t_stamp);

      DELETE FROM electric_wf2_telemetry_minute a USING electric_wf2_telemetry_minute b WHERE a.id < b.id AND a.t_stamp = b.t_stamp;
      CREATE UNIQUE INDEX IF NOT EXISTS uq_wf2_minute_tstamp ON electric_wf2_telemetry_minute (t_stamp);

      DELETE FROM electric_plts_telemetry_minute a USING electric_plts_telemetry_minute b WHERE a.id < b.id AND a.t_stamp = b.t_stamp AND a.poi_id = b.poi_id;
      CREATE UNIQUE INDEX IF NOT EXISTS uq_plts_minute_tstamp ON electric_plts_telemetry_minute (t_stamp, poi_id);

      -- Deduplicate any legacy concurrent exact-hour duplicates (prefer valid >0 energy, then latest id) and lock hourly uniqueness
      WITH ranked AS (
        SELECT id, ROW_NUMBER() OVER (
          PARTITION BY t_stamp
          ORDER BY (CASE WHEN active_energy IS NOT NULL AND active_energy > 0 THEN 0 ELSE 1 END), id DESC
        ) AS rn
        FROM electric_pln_telemetry
      )
      DELETE FROM electric_pln_telemetry WHERE id IN (SELECT id FROM ranked WHERE rn > 1);
      CREATE UNIQUE INDEX IF NOT EXISTS uq_pln_hourly_tstamp ON electric_pln_telemetry (t_stamp);

      WITH ranked AS (
        SELECT id, ROW_NUMBER() OVER (
          PARTITION BY t_stamp
          ORDER BY (CASE WHEN active_energy IS NOT NULL AND active_energy > 0 THEN 0 ELSE 1 END), id DESC
        ) AS rn
        FROM electric_wf1_telemetry
      )
      DELETE FROM electric_wf1_telemetry WHERE id IN (SELECT id FROM ranked WHERE rn > 1);
      CREATE UNIQUE INDEX IF NOT EXISTS uq_wf1_hourly_tstamp ON electric_wf1_telemetry (t_stamp);

      WITH ranked AS (
        SELECT id, ROW_NUMBER() OVER (
          PARTITION BY t_stamp
          ORDER BY (CASE WHEN active_energy IS NOT NULL AND active_energy > 0 THEN 0 ELSE 1 END), id DESC
        ) AS rn
        FROM electric_wf2_telemetry
      )
      DELETE FROM electric_wf2_telemetry WHERE id IN (SELECT id FROM ranked WHERE rn > 1);
      CREATE UNIQUE INDEX IF NOT EXISTS uq_wf2_hourly_tstamp ON electric_wf2_telemetry (t_stamp);

      WITH ranked AS (
        SELECT id, ROW_NUMBER() OVER (
          PARTITION BY t_stamp, poi_id
          ORDER BY (CASE WHEN total_kwh IS NOT NULL AND total_kwh > 0 THEN 0 ELSE 1 END), id DESC
        ) AS rn
        FROM electric_plts_telemetry
      )
      DELETE FROM electric_plts_telemetry WHERE id IN (SELECT id FROM ranked WHERE rn > 1);
      CREATE UNIQUE INDEX IF NOT EXISTS uq_plts_hourly_tstamp_poi ON electric_plts_telemetry (t_stamp, poi_id);

      -- PLTS Weather telemetry tables (Sidomukti, Pandaan, Pasuruan -7.6447, 112.6939)
      CREATE TABLE IF NOT EXISTS plts_weather_minute (
        id SERIAL PRIMARY KEY,
        t_stamp TIMESTAMP WITHOUT TIME ZONE NOT NULL,
        location_name VARCHAR(120) NOT NULL DEFAULT 'Sidomukti, Pandaan, Pasuruan',
        latitude NUMERIC(9,5) NOT NULL DEFAULT -7.64470,
        longitude NUMERIC(9,5) NOT NULL DEFAULT 112.69390,
        weather_code INT NOT NULL,
        weather_key VARCHAR(32) NOT NULL,
        weather_label VARCHAR(64) NOT NULL,
        temperature_c NUMERIC(5,2),
        humidity_pct NUMERIC(5,2),
        cloud_cover_pct NUMERIC(5,2),
        effective_cloud_pct NUMERIC(5,2),
        precipitation_mm NUMERIC(6,2),
        solar_radiation_wm2 NUMERIC(7,2),
        direct_radiation_wm2 NUMERIC(7,2),
        wind_speed_kmh NUMERIC(6,2),
        is_day BOOLEAN NOT NULL DEFAULT TRUE,
        source VARCHAR(40) NOT NULL DEFAULT 'open-meteo',
        created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_plts_weather_minute_ts ON plts_weather_minute (t_stamp);
      CREATE INDEX IF NOT EXISTS idx_plts_weather_minute_ts ON plts_weather_minute (t_stamp DESC);

      CREATE TABLE IF NOT EXISTS plts_weather_hourly (
        id SERIAL PRIMARY KEY,
        t_stamp TIMESTAMP WITHOUT TIME ZONE NOT NULL,
        location_name VARCHAR(120) NOT NULL DEFAULT 'Sidomukti, Pandaan, Pasuruan',
        dominant_weather_code INT NOT NULL,
        dominant_weather_key VARCHAR(32) NOT NULL,
        dominant_weather_label VARCHAR(64) NOT NULL,
        avg_temp_c NUMERIC(5,2),
        avg_humidity_pct NUMERIC(5,2),
        avg_cloud_pct NUMERIC(5,2),
        total_precip_mm NUMERIC(6,2),
        avg_radiation_wm2 NUMERIC(7,2),
        is_day BOOLEAN NOT NULL DEFAULT TRUE,
        sample_minutes INT NOT NULL DEFAULT 0,
        segments JSONB NOT NULL DEFAULT '[]'::jsonb,
        source VARCHAR(40) NOT NULL DEFAULT 'minute-rollup',
        updated_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
      CREATE UNIQUE INDEX IF NOT EXISTS uq_plts_weather_hourly_ts ON plts_weather_hourly (t_stamp);
      CREATE INDEX IF NOT EXISTS idx_plts_weather_hourly_ts ON plts_weather_hourly (t_stamp DESC);

      -- HVAC Retained Sample telemetry tables
      CREATE TABLE IF NOT EXISTS hvac_telemetry_minute (
        id SERIAL PRIMARY KEY,
        t_stamp TIMESTAMP WITHOUT TIME ZONE NOT NULL,
        id_device VARCHAR(50) NOT NULL,
        temp_a NUMERIC(8,3),
        temp_b NUMERIC(8,3),
        avg_temp NUMERIC(8,3),
        humidity_a NUMERIC(8,3),
        humidity_b NUMERIC(8,3),
        avg_humidity NUMERIC(8,3),
        return_air_temp NUMERIC(8,3),
        return_air_humidity NUMERIC(8,3),
        fan_capacity NUMERIC(8,3),
        fan_speed NUMERIC(8,3),
        fan_speed_b NUMERIC(8,3),
        fan_current NUMERIC(8,3),
        heater_capacity NUMERIC(8,3),
        status_fan BOOLEAN,
        status_fan_b BOOLEAN,
        status_heater BOOLEAN,
        status_humidifier BOOLEAN,
        status_heat_pump BOOLEAN,
        status_cu_a BOOLEAN,
        status_cu_b BOOLEAN,
        connected BOOLEAN
      );
      CREATE INDEX IF NOT EXISTS idx_hvac_minute_device_ts ON hvac_telemetry_minute (id_device, t_stamp DESC);

      CREATE TABLE IF NOT EXISTS hvac_telemetry (
        id SERIAL PRIMARY KEY,
        t_stamp TIMESTAMP WITHOUT TIME ZONE NOT NULL,
        id_device VARCHAR(50) NOT NULL,
        temp_a NUMERIC(8,3),
        temp_b NUMERIC(8,3),
        avg_temp NUMERIC(8,3),
        humidity_a NUMERIC(8,3),
        humidity_b NUMERIC(8,3),
        avg_humidity NUMERIC(8,3),
        return_air_temp NUMERIC(8,3),
        return_air_humidity NUMERIC(8,3),
        fan_capacity NUMERIC(8,3),
        fan_speed NUMERIC(8,3),
        fan_speed_b NUMERIC(8,3),
        fan_current NUMERIC(8,3),
        heater_capacity NUMERIC(8,3),
        status_fan BOOLEAN,
        status_fan_b BOOLEAN,
        status_heater BOOLEAN,
        status_humidifier BOOLEAN,
        status_heat_pump BOOLEAN,
        status_cu_a BOOLEAN,
        status_cu_b BOOLEAN,
        connected BOOLEAN,
        CONSTRAINT uq_hvac_device_hour UNIQUE (id_device, t_stamp)
      );
      CREATE INDEX IF NOT EXISTS idx_hvac_hourly_device_ts ON hvac_telemetry (id_device, t_stamp DESC);

      -- Warehouse 7 telemetry table (hourly primary historian)
      CREATE TABLE IF NOT EXISTS warehouse_telemetry (
        id SERIAL PRIMARY KEY,
        unit_id VARCHAR(50) NOT NULL DEFAULT 'hvac-wh-7',
        id_wh INTEGER,
        nm_gudang VARCHAR(100),
        device_id VARCHAR(100) NOT NULL,
        device_label VARCHAR(150),
        location_label VARCHAR(150),
        t_stamp TIMESTAMP WITHOUT TIME ZONE NOT NULL,
        suhu NUMERIC(8,2),
        humi NUMERIC(8,2),
        baterai INTEGER,
        is_online BOOLEAN,
        raw_payload JSONB,
        created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT uq_warehouse_unit_device_hour UNIQUE (unit_id, device_id, t_stamp)
      );
      CREATE INDEX IF NOT EXISTS idx_warehouse_unit_ts ON warehouse_telemetry (unit_id, t_stamp DESC);
      CREATE INDEX IF NOT EXISTS idx_warehouse_device_ts ON warehouse_telemetry (device_id, t_stamp DESC);
    `).catch((err) => {
      logger.warn({ err }, "Failed to create minute buffer tables");
    });

    // Migrate existing non-hourly data from main tables into minute buffer tables
    await pool.query(`
      -- PLN: Move non-hourly records
      INSERT INTO electric_pln_telemetry_minute (
        t_stamp, status_pm8000, volt_ab, volt_bc, volt_ca, volt_ll,
        current_a, current_b, current_c, frequency, active_power,
        reactive_power_total, apparent_power_total, power_factor,
        voltage_unbalance, current_unbalance, thd_volt_a, thd_volt_b, thd_volt_c,
        thd_current_a, thd_current_b, thd_current_c, active_energy
      )
      SELECT 
        t_stamp, status_pm8000, volt_ab, volt_bc, volt_ca, volt_ll,
        current_a, current_b, current_c, frequency, active_power,
        reactive_power_total, apparent_power_total, power_factor,
        voltage_unbalance, current_unbalance, thd_volt_a, thd_volt_b, thd_volt_c,
        thd_current_a, thd_current_b, thd_current_c, active_energy
      FROM electric_pln_telemetry
      WHERE EXTRACT(MINUTE FROM t_stamp) != 0 OR EXTRACT(SECOND FROM t_stamp) != 0;

      DELETE FROM electric_pln_telemetry
      WHERE EXTRACT(MINUTE FROM t_stamp) != 0 OR EXTRACT(SECOND FROM t_stamp) != 0;

      -- WF1: Move non-hourly records
      INSERT INTO electric_wf1_telemetry_minute (
        t_stamp, status_pm5500, volt_ab, volt_bc, volt_ca, volt_ll,
        current_a, current_b, current_c, frequency, active_power_total,
        reactive_power_total, apparent_power_total, power_factor,
        voltage_unbalance, current_unbalance, thd_volt_a, thd_volt_b, thd_volt_c,
        thd_current_a, thd_current_b, thd_current_c, active_energy
      )
      SELECT 
        t_stamp, status_pm5500, volt_ab, volt_bc, volt_ca, volt_ll,
        current_a, current_b, current_c, frequency, active_power_total,
        reactive_power_total, apparent_power_total, power_factor,
        voltage_unbalance, current_unbalance, thd_volt_a, thd_volt_b, thd_volt_c,
        thd_current_a, thd_current_b, thd_current_c, active_energy
      FROM electric_wf1_telemetry
      WHERE EXTRACT(MINUTE FROM t_stamp) != 0 OR EXTRACT(SECOND FROM t_stamp) != 0;

      DELETE FROM electric_wf1_telemetry
      WHERE EXTRACT(MINUTE FROM t_stamp) != 0 OR EXTRACT(SECOND FROM t_stamp) != 0;

      -- WF2: Move non-hourly records
      INSERT INTO electric_wf2_telemetry_minute (
        t_stamp, status_pm5500, volt_ab, volt_bc, volt_ca, volt_ll,
        current_a, current_b, current_c, frequency, active_power_total,
        reactive_power_total, apparent_power_total, power_factor,
        voltage_unbalance, current_unbalance, thd_volt_a, thd_volt_b, thd_volt_c,
        thd_current_a, thd_current_b, thd_current_c, active_energy
      )
      SELECT 
        t_stamp, status_pm5500, volt_ab, volt_bc, volt_ca, volt_ll,
        current_a, current_b, current_c, frequency, active_power_total,
        reactive_power_total, apparent_power_total, power_factor,
        voltage_unbalance, current_unbalance, thd_volt_a, thd_volt_b, thd_volt_c,
        thd_current_a, thd_current_b, thd_current_c, active_energy
      FROM electric_wf2_telemetry
      WHERE EXTRACT(MINUTE FROM t_stamp) != 0 OR EXTRACT(SECOND FROM t_stamp) != 0;

      DELETE FROM electric_wf2_telemetry
      WHERE EXTRACT(MINUTE FROM t_stamp) != 0 OR EXTRACT(SECOND FROM t_stamp) != 0;

      -- Sub-distribution PM: Move non-hourly records
      INSERT INTO electric_pm_telemetry_minute (
        t_stamp, group_id, pm_id, status, volt_ab, volt_bc, volt_ca, volt_ll,
        current_a, current_b, current_c, frequency, active_power_total,
        reactive_power_total, apparent_power_total, power_factor,
        voltage_unbalance, current_unbalance, thd_volt_a, thd_volt_b, thd_volt_c,
        thd_current_a, thd_current_b, thd_current_c, active_energy
      )
      SELECT 
        t_stamp, group_id, pm_id, status, volt_ab, volt_bc, volt_ca, volt_ll,
        current_a, current_b, current_c, frequency, active_power_total,
        reactive_power_total, apparent_power_total, power_factor,
        voltage_unbalance, current_unbalance, thd_volt_a, thd_volt_b, thd_volt_c,
        thd_current_a, thd_current_b, thd_current_c, active_energy
      FROM electric_pm_telemetry
      WHERE EXTRACT(MINUTE FROM t_stamp) != 0 OR EXTRACT(SECOND FROM t_stamp) != 0;

      DELETE FROM electric_pm_telemetry
      WHERE EXTRACT(MINUTE FROM t_stamp) != 0 OR EXTRACT(SECOND FROM t_stamp) != 0;
    `).catch((err) => {
      logger.warn({ err }, "Migration of legacy non-hourly electricity data completed or skipped");
    });

    // Ensure unique indexes for Sub-distribution PM minute & hourly tables (required by ON CONFLICT (t_stamp, pm_id))
    await pool.query(`
      DELETE FROM electric_pm_telemetry_minute a USING electric_pm_telemetry_minute b
      WHERE a.id < b.id AND a.t_stamp = b.t_stamp AND a.pm_id = b.pm_id;
      CREATE UNIQUE INDEX IF NOT EXISTS uq_pm_minute_tstamp_pm ON electric_pm_telemetry_minute (t_stamp, pm_id);

      WITH ranked AS (
        SELECT id, ROW_NUMBER() OVER (
          PARTITION BY t_stamp, pm_id
          ORDER BY (CASE WHEN active_energy IS NOT NULL AND active_energy > 0 THEN 0 ELSE 1 END), id DESC
        ) AS rn
        FROM electric_pm_telemetry
      )
      DELETE FROM electric_pm_telemetry WHERE id IN (SELECT id FROM ranked WHERE rn > 1);
      CREATE UNIQUE INDEX IF NOT EXISTS uq_pm_hourly_tstamp_pm ON electric_pm_telemetry (t_stamp, pm_id);
    `).catch((err) => {
      logger.warn({ err }, "Failed to ensure unique indexes on electric_pm_telemetry tables");
    });

    // --- CREATE TRIGGERS TO ROUTE EXTERNAL / IGNITION PER-SECOND INSERTS TO BUFFER TABLES ---
    // Auto-migration for 230V Phase-to-Neutral + kVARh & kVAh columns on all hourly & minute electricity tables
    // (Executed BEFORE routing trigger creation so triggers always reference existing columns)
    await pool.query(`
      ALTER TABLE electric_pm_telemetry ADD COLUMN IF NOT EXISTS volt_an NUMERIC;
      ALTER TABLE electric_pm_telemetry ADD COLUMN IF NOT EXISTS volt_bn NUMERIC;
      ALTER TABLE electric_pm_telemetry ADD COLUMN IF NOT EXISTS volt_cn NUMERIC;
      ALTER TABLE electric_pm_telemetry ADD COLUMN IF NOT EXISTS volt_ln NUMERIC;
      ALTER TABLE electric_pm_telemetry_minute ADD COLUMN IF NOT EXISTS volt_an NUMERIC;
      ALTER TABLE electric_pm_telemetry_minute ADD COLUMN IF NOT EXISTS volt_bn NUMERIC;
      ALTER TABLE electric_pm_telemetry_minute ADD COLUMN IF NOT EXISTS volt_cn NUMERIC;
      ALTER TABLE electric_pm_telemetry_minute ADD COLUMN IF NOT EXISTS volt_ln NUMERIC;
      ALTER TABLE electric_trafo_rolling_3s ADD COLUMN IF NOT EXISTS volt_an NUMERIC;
      ALTER TABLE electric_trafo_rolling_3s ADD COLUMN IF NOT EXISTS volt_bn NUMERIC;
      ALTER TABLE electric_trafo_rolling_3s ADD COLUMN IF NOT EXISTS volt_cn NUMERIC;
      ALTER TABLE electric_trafo_rolling_3s ADD COLUMN IF NOT EXISTS volt_ln NUMERIC;

      ALTER TABLE electric_pm_telemetry ADD COLUMN IF NOT EXISTS kvarh NUMERIC;
      ALTER TABLE electric_pm_telemetry ADD COLUMN IF NOT EXISTS kvah NUMERIC;
      ALTER TABLE electric_pm_telemetry_minute ADD COLUMN IF NOT EXISTS kvarh NUMERIC;
      ALTER TABLE electric_pm_telemetry_minute ADD COLUMN IF NOT EXISTS kvah NUMERIC;
      ALTER TABLE electric_pln_telemetry ADD COLUMN IF NOT EXISTS kvarh NUMERIC;
      ALTER TABLE electric_pln_telemetry ADD COLUMN IF NOT EXISTS kvah NUMERIC;
      ALTER TABLE electric_pln_telemetry_minute ADD COLUMN IF NOT EXISTS kvarh NUMERIC;
      ALTER TABLE electric_pln_telemetry_minute ADD COLUMN IF NOT EXISTS kvah NUMERIC;
      ALTER TABLE electric_wf1_telemetry ADD COLUMN IF NOT EXISTS kvarh NUMERIC;
      ALTER TABLE electric_wf1_telemetry ADD COLUMN IF NOT EXISTS kvah NUMERIC;
      ALTER TABLE electric_wf1_telemetry_minute ADD COLUMN IF NOT EXISTS kvarh NUMERIC;
      ALTER TABLE electric_wf1_telemetry_minute ADD COLUMN IF NOT EXISTS kvah NUMERIC;
      ALTER TABLE electric_wf2_telemetry ADD COLUMN IF NOT EXISTS kvarh NUMERIC;
      ALTER TABLE electric_wf2_telemetry ADD COLUMN IF NOT EXISTS kvah NUMERIC;
      ALTER TABLE electric_wf2_telemetry_minute ADD COLUMN IF NOT EXISTS kvarh NUMERIC;
      ALTER TABLE electric_wf2_telemetry_minute ADD COLUMN IF NOT EXISTS kvah NUMERIC;
    `).catch(err => logger.warn({ err }, "Electricity column migrations check skipped or already exists"));

    await pool.query(`
      -- 1. PLN Routing Trigger
      CREATE OR REPLACE FUNCTION trg_route_pln_telemetry()
      RETURNS TRIGGER AS $$
      BEGIN
          IF EXTRACT(MINUTE FROM NEW.t_stamp) != 0 OR EXTRACT(SECOND FROM NEW.t_stamp) != 0 THEN
              IF NOT EXISTS (
                  SELECT 1 FROM public.electric_pln_telemetry_minute 
                  WHERE t_stamp >= date_trunc('minute', NEW.t_stamp) 
                    AND t_stamp < date_trunc('minute', NEW.t_stamp) + INTERVAL '1 minute'
              ) THEN
                  INSERT INTO public.electric_pln_telemetry_minute (
                      t_stamp, status_pm8000, volt_ab, volt_bc, volt_ca, volt_ll,
                      current_a, current_b, current_c, frequency, active_power,
                      reactive_power_total, apparent_power_total, power_factor,
                      voltage_unbalance, current_unbalance, thd_volt_a, thd_volt_b, thd_volt_c,
                      thd_current_a, thd_current_b, thd_current_c, active_energy, kvarh, kvah, export_pln
                  ) VALUES (
                      date_trunc('minute', NEW.t_stamp), NEW.status_pm8000, NEW.volt_ab, NEW.volt_bc, NEW.volt_ca, NEW.volt_ll,
                      NEW.current_a, NEW.current_b, NEW.current_c, NEW.frequency, NEW.active_power,
                      NEW.reactive_power_total, NEW.apparent_power_total, NEW.power_factor,
                      NEW.voltage_unbalance, NEW.current_unbalance, NEW.thd_volt_a, NEW.thd_volt_b, NEW.thd_volt_c,
                      NEW.thd_current_a, NEW.thd_current_b, NEW.thd_current_c, NEW.active_energy, NEW.kvarh, NEW.kvah, NEW.export_pln
                  );
              END IF;
              RETURN NULL;
          END IF;
          RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;

      DROP TRIGGER IF EXISTS trg_pln_telemetry_minute_filter ON public.electric_pln_telemetry;
      CREATE TRIGGER trg_pln_telemetry_minute_filter
      BEFORE INSERT ON public.electric_pln_telemetry
      FOR EACH ROW
      EXECUTE FUNCTION trg_route_pln_telemetry();

      -- 2. WF1 Routing Trigger
      CREATE OR REPLACE FUNCTION trg_route_wf1_telemetry()
      RETURNS TRIGGER AS $$
      BEGIN
          IF EXTRACT(MINUTE FROM NEW.t_stamp) != 0 OR EXTRACT(SECOND FROM NEW.t_stamp) != 0 THEN
              IF NOT EXISTS (
                  SELECT 1 FROM public.electric_wf1_telemetry_minute 
                  WHERE t_stamp >= date_trunc('minute', NEW.t_stamp) 
                    AND t_stamp < date_trunc('minute', NEW.t_stamp) + INTERVAL '1 minute'
              ) THEN
                  INSERT INTO public.electric_wf1_telemetry_minute (
                      t_stamp, status_pm5500, volt_ab, volt_bc, volt_ca, volt_ll,
                      current_a, current_b, current_c, frequency, active_power_total,
                      reactive_power_total, apparent_power_total, power_factor,
                      voltage_unbalance, current_unbalance, thd_volt_a, thd_volt_b, thd_volt_c,
                      thd_current_a, thd_current_b, thd_current_c, active_energy, kvarh, kvah
                  ) VALUES (
                      date_trunc('minute', NEW.t_stamp), NEW.status_pm5500, NEW.volt_ab, NEW.volt_bc, NEW.volt_ca, NEW.volt_ll,
                      NEW.current_a, NEW.current_b, NEW.current_c, NEW.frequency, NEW.active_power_total,
                      NEW.reactive_power_total, NEW.apparent_power_total, NEW.power_factor,
                      NEW.voltage_unbalance, NEW.current_unbalance, NEW.thd_volt_a, NEW.thd_volt_b, NEW.thd_volt_c,
                      NEW.thd_current_a, NEW.thd_current_b, NEW.thd_current_c, NEW.active_energy, NEW.kvarh, NEW.kvah
                  );
              END IF;
              RETURN NULL;
          END IF;
          RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;

      DROP TRIGGER IF EXISTS trg_wf1_telemetry_minute_filter ON public.electric_wf1_telemetry;
      CREATE TRIGGER trg_wf1_telemetry_minute_filter
      BEFORE INSERT ON public.electric_wf1_telemetry
      FOR EACH ROW
      EXECUTE FUNCTION trg_route_wf1_telemetry();

      -- 3. WF2 Routing Trigger
      CREATE OR REPLACE FUNCTION trg_route_wf2_telemetry()
      RETURNS TRIGGER AS $$
      BEGIN
          IF EXTRACT(MINUTE FROM NEW.t_stamp) != 0 OR EXTRACT(SECOND FROM NEW.t_stamp) != 0 THEN
              IF NOT EXISTS (
                  SELECT 1 FROM public.electric_wf2_telemetry_minute 
                  WHERE t_stamp >= date_trunc('minute', NEW.t_stamp) 
                    AND t_stamp < date_trunc('minute', NEW.t_stamp) + INTERVAL '1 minute'
              ) THEN
                  INSERT INTO public.electric_wf2_telemetry_minute (
                      t_stamp, status_pm5500, volt_ab, volt_bc, volt_ca, volt_ll,
                      current_a, current_b, current_c, frequency, active_power_total,
                      reactive_power_total, apparent_power_total, power_factor,
                      voltage_unbalance, current_unbalance, thd_volt_a, thd_volt_b, thd_volt_c,
                      thd_current_a, thd_current_b, thd_current_c, active_energy, kvarh, kvah
                  ) VALUES (
                      date_trunc('minute', NEW.t_stamp), NEW.status_pm5500, NEW.volt_ab, NEW.volt_bc, NEW.volt_ca, NEW.volt_ll,
                      NEW.current_a, NEW.current_b, NEW.current_c, NEW.frequency, NEW.active_power_total,
                      NEW.reactive_power_total, NEW.apparent_power_total, NEW.power_factor,
                      NEW.voltage_unbalance, NEW.current_unbalance, NEW.thd_volt_a, NEW.thd_volt_b, NEW.thd_volt_c,
                      NEW.thd_current_a, NEW.thd_current_b, NEW.thd_current_c, NEW.active_energy, NEW.kvarh, NEW.kvah
                  );
              END IF;
              RETURN NULL;
          END IF;
          RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;

      DROP TRIGGER IF EXISTS trg_wf2_telemetry_minute_filter ON public.electric_wf2_telemetry;
      CREATE TRIGGER trg_wf2_telemetry_minute_filter
      BEFORE INSERT ON public.electric_wf2_telemetry
      FOR EACH ROW
      EXECUTE FUNCTION trg_route_wf2_telemetry();

      -- 4. Sub-distribution PM Routing Trigger
      CREATE OR REPLACE FUNCTION trg_route_pm_telemetry()
      RETURNS TRIGGER AS $$
      BEGIN
          IF EXTRACT(MINUTE FROM NEW.t_stamp) != 0 OR EXTRACT(SECOND FROM NEW.t_stamp) != 0 THEN
              IF NOT EXISTS (
                  SELECT 1 FROM public.electric_pm_telemetry_minute 
                  WHERE group_id = NEW.group_id 
                    AND pm_id = NEW.pm_id 
                    AND t_stamp >= date_trunc('minute', NEW.t_stamp) 
                    AND t_stamp < date_trunc('minute', NEW.t_stamp) + INTERVAL '1 minute'
              ) THEN
                  INSERT INTO public.electric_pm_telemetry_minute (
                      t_stamp, group_id, pm_id, status, volt_ab, volt_bc, volt_ca, volt_ll,
                      volt_an, volt_bn, volt_cn, volt_ln,
                      current_a, current_b, current_c, frequency, active_power_total,
                      reactive_power_total, apparent_power_total, power_factor,
                      voltage_unbalance, current_unbalance, thd_volt_a, thd_volt_b, thd_volt_c,
                      thd_current_a, thd_current_b, thd_current_c, active_energy, kvarh, kvah
                  ) VALUES (
                      date_trunc('minute', NEW.t_stamp), NEW.group_id, NEW.pm_id, NEW.status, NEW.volt_ab, NEW.volt_bc, NEW.volt_ca, NEW.volt_ll,
                      NEW.volt_an, NEW.volt_bn, NEW.volt_cn, NEW.volt_ln,
                      NEW.current_a, NEW.current_b, NEW.current_c, NEW.frequency, NEW.active_power_total,
                      NEW.reactive_power_total, NEW.apparent_power_total, NEW.power_factor,
                      NEW.voltage_unbalance, NEW.current_unbalance, NEW.thd_volt_a, NEW.thd_volt_b, NEW.thd_volt_c,
                      NEW.thd_current_a, NEW.thd_current_b, NEW.thd_current_c, NEW.active_energy, NEW.kvarh, NEW.kvah
                  );
              END IF;
              RETURN NULL;
          END IF;
          RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;

      DROP TRIGGER IF EXISTS trg_pm_telemetry_minute_filter ON public.electric_pm_telemetry;
      CREATE TRIGGER trg_pm_telemetry_minute_filter
      BEFORE INSERT ON public.electric_pm_telemetry
      FOR EACH ROW
      EXECUTE FUNCTION trg_route_pm_telemetry();
    `).catch((err) => {
      logger.warn({ err }, "Failed to create electricity routing triggers");
    });

    // 5. Fill any historical missing hourly gaps with NULL values
    try {
      await pool.query(`
        INSERT INTO electric_pln_telemetry (t_stamp, status_pm8000)
        SELECT h.t_stamp, false
        FROM (
          SELECT generate_series(
            (SELECT MIN(date_trunc('hour', t_stamp)) FROM electric_pln_telemetry),
            (SELECT MAX(date_trunc('hour', t_stamp)) FROM electric_pln_telemetry),
            INTERVAL '1 hour'
          ) AS t_stamp
        ) h
        LEFT JOIN electric_pln_telemetry p ON p.t_stamp = h.t_stamp
        WHERE p.t_stamp IS NULL AND h.t_stamp IS NOT NULL;

        INSERT INTO electric_wf1_telemetry (t_stamp, status_pm5500)
        SELECT h.t_stamp, false
        FROM (
          SELECT generate_series(
            (SELECT MIN(date_trunc('hour', t_stamp)) FROM electric_wf1_telemetry),
            (SELECT MAX(date_trunc('hour', t_stamp)) FROM electric_wf1_telemetry),
            INTERVAL '1 hour'
          ) AS t_stamp
        ) h
        LEFT JOIN electric_wf1_telemetry p ON p.t_stamp = h.t_stamp
        WHERE p.t_stamp IS NULL AND h.t_stamp IS NOT NULL;

        INSERT INTO electric_wf2_telemetry (t_stamp, status_pm5500)
        SELECT h.t_stamp, false
        FROM (
          SELECT generate_series(
            (SELECT MIN(date_trunc('hour', t_stamp)) FROM electric_wf2_telemetry),
            (SELECT MAX(date_trunc('hour', t_stamp)) FROM electric_wf2_telemetry),
            INTERVAL '1 hour'
          ) AS t_stamp
        ) h
        LEFT JOIN electric_wf2_telemetry p ON p.t_stamp = h.t_stamp
        WHERE p.t_stamp IS NULL AND h.t_stamp IS NOT NULL;

        INSERT INTO cooling_tower_telemetry (t_stamp, id_device)
        SELECT h.t_stamp, 'cooling-water-1'
        FROM (
          SELECT generate_series(
            (SELECT MIN(date_trunc('hour', t_stamp)) FROM cooling_tower_telemetry),
            (SELECT MAX(date_trunc('hour', t_stamp)) FROM cooling_tower_telemetry),
            INTERVAL '1 hour'
          ) AS t_stamp
        ) h
        LEFT JOIN cooling_tower_telemetry p ON p.t_stamp = h.t_stamp AND p.id_device = 'cooling-water-1'
        WHERE p.t_stamp IS NULL AND h.t_stamp IS NOT NULL;
      `);
      logger.info("Historical hourly telemetry gaps populated with NULL values successfully");
    } catch (err: any) {
      logger.warn({ err: err.message }, "Hourly gap filler check finished with notice");
    }
    try {
      const { repairDisconnectedCumulativeTelemetry } = await import("../services/disconnect-backfill.service");
      const repairSummary = await repairDisconnectedCumulativeTelemetry(pool);
      if (repairSummary.pltsRowsWritten > 0 || repairSummary.incomingRowsWritten > 0) {
        logger.info({ repairSummary }, "Backfilled disconnected cumulative energy gaps in PostgreSQL");
      }
    } catch (err: any) {
      logger.warn({ err: err.message }, "Disconnected cumulative energy backfill check finished with notice");
    }
    try {
      const { ensureBigDataTables } = await import("../modules/big-data/big-data.service");
      await ensureBigDataTables();
    } catch (err: any) {
      logger.warn({ err: err.message }, "Big Data tables startup check deferred");
    }

    // 6. Idempotent cleanup of IEEE-754 FLT_MAX (±3.4028e+38) sentinels & raw 4-quadrant Schneider PF registers
    try {
      const sentinelCols = [
        "volt_ab", "volt_bc", "volt_ca", "volt_ll", "volt_an", "volt_bn", "volt_cn", "volt_ln",
        "current_a", "current_b", "current_c", "frequency",
        "active_power_total", "reactive_power_total", "apparent_power_total",
        "voltage_unbalance", "current_unbalance",
        "thd_volt_a", "thd_volt_b", "thd_volt_c",
        "thd_current_a", "thd_current_b", "thd_current_c"
      ];
      for (const tbl of ["electric_pm_telemetry", "electric_pm_telemetry_minute"]) {
        const setClauses = sentinelCols
          .map((c) => `${c} = CASE WHEN ABS(${c}) >= 1e20 THEN NULL ELSE ${c} END`)
          .join(", ");
        const whereAny = sentinelCols.map((c) => `ABS(${c}) >= 1e20`).join(" OR ");
        await pool.query(`UPDATE ${tbl} SET ${setClauses} WHERE ${whereAny}`);
      }

      const pfTables = [
        "electric_pm_telemetry",
        "electric_pm_telemetry_minute",
        "electric_trafo_rolling_3s",
        "electric_pln_telemetry"
      ];
      for (const tbl of pfTables) {
        await pool.query(`
          UPDATE ${tbl}
          SET power_factor = CASE
            WHEN ABS(power_factor) > 2.0 THEN NULL
            WHEN power_factor > 1.0 THEN ROUND((2.0 - power_factor)::numeric, 3)
            WHEN power_factor < -1.0 THEN ROUND(ABS(-2.0 - power_factor)::numeric, 3)
            ELSE ROUND(ABS(power_factor)::numeric, 3)
          END
          WHERE power_factor IS NOT NULL
            AND (power_factor < 0 OR power_factor > 1.0)
        `);
      }
      logger.info("Power meter IEEE-754 sentinels & 4-quadrant PF normalization verified");
    } catch (err: any) {
      logger.warn({ err: err.message }, "Power meter PF/sentinel startup cleanup deferred");
    }

    // 7. Clean stale July-Aug 2026 corrupted Cooling WF1-U3 baselines & tasks from pre-migration legacy counter
    try {
      await pool.query(`
        DELETE FROM running_hours_baselines
        WHERE unit_id = 'cooling-water-1' AND baseline_hours > 500
      `);
      await pool.query(`
        DELETE FROM running_hours_tasks
        WHERE unit_id = 'cooling-water-1'
          AND created_at < '2026-12-01'::timestamp
          AND actual_hours_at_trigger > 500
      `);
    } catch (err: any) {
      logger.warn({ err: err.message }, "Cooling WF1-U3 legacy baseline cleanup deferred");
    }

    // 8. Idempotent interval-union deduplication of any historical overlapping closed sessions in equipment_run_sessions
    try {
      const { deduplicateOverlappingRunSessions } = await import("../modules/telemetry/running-hours.service");
      const dedupRes = await deduplicateOverlappingRunSessions(getPostgresPool());
      if (dedupRes.deletedRows > 0) {
        logger.info({ dedupRes }, "Merged historical overlapping equipment_run_sessions intervals cleanly");
      }
    } catch (err: any) {
      logger.warn({ err: err.message }, "Equipment run sessions overlap deduplication deferred");
    }

    logger.info("postgres tables ensured and migrated to NUMERIC successfully");
  } catch (err: any) {
    logger.error({ err }, "failed to ensure postgres tables");
  } finally {
    await client.query("RESET lock_timeout; RESET statement_timeout;").catch(() => {});
    client.release();
  }
};
