import { getPostgresPool } from "../database/postgres";

export const WH7_PM_APPROVER_ROLES = [
  "unit_head_hvac",
  "senior_unit_head",
  "admin",
  "superadmin",
  "developer",
  "dev"
];

export const WH7_PM_SUBMITTER_ROLES = [
  "operator_hvac",
  "operator",
  "kashift_hvac",
  "kashift_utility_hvac",
  "leader",
  "team_head",
  "unit_head_hvac",
  "unit_head",
  "senior_unit_head",
  "admin",
  "superadmin",
  "developer",
  "dev"
];

export function normalizeWh7Role(role?: string | null): string {
  return String(role || "")
    .toLowerCase()
    .trim()
    .replace(/[\s-]+/g, "_");
}

export function canApproveWh7Pm(role?: string | null): boolean {
  return WH7_PM_APPROVER_ROLES.includes(normalizeWh7Role(role));
}

export function canSubmitWh7Pm(role?: string | null): boolean {
  const n = normalizeWh7Role(role);
  return WH7_PM_SUBMITTER_ROLES.includes(n);
}

interface DefaultPmActivitySeed {
  code: string;
  title: string;
  subtitle: string;
  equipmentScope: "outdoor" | "indoor" | "compressor" | "panel";
  unitCount: number;
  unitLabel: string;
  unitItems: string[];
  intervalMonths: number;
  frequencyLabel: string;
  sortOrder: number;
}

const DEFAULT_WH7_PM_ACTIVITIES: DefaultPmActivitySeed[] = [
  {
    code: "cleaning_outdoor",
    title: "Cleaning Outdoor",
    subtitle: "Unit AC / VRV",
    equipmentScope: "outdoor",
    unitCount: 12,
    unitLabel: "12 Unit",
    unitItems: Array.from({ length: 12 }, (_, i) => `Outdoor-${String(i + 1).padStart(2, "0")}`),
    intervalMonths: 2,
    frequencyLabel: "Setiap 2 Bulan",
    sortOrder: 1
  },
  {
    code: "cleaning_indoor",
    title: "Cleaning Indoor",
    subtitle: "Unit AC / AHU / FCU",
    equipmentScope: "indoor",
    unitCount: 6,
    unitLabel: "6 Unit",
    unitItems: Array.from({ length: 6 }, (_, i) => `Indoor / AHU-${String(i + 1).padStart(2, "0")}`),
    intervalMonths: 4,
    frequencyLabel: "Setiap 4 Bulan",
    sortOrder: 2
  },
  {
    code: "kompressor_tekanan",
    title: "Pemeriksaan Tekanan Kompressor",
    subtitle: "Suction & Discharge Pressure",
    equipmentScope: "compressor",
    unitCount: 12,
    unitLabel: "12 Unit",
    unitItems: Array.from({ length: 12 }, (_, i) => `Kompressor-${String(i + 1).padStart(2, "0")}`),
    intervalMonths: 1,
    frequencyLabel: "Setiap Bulan",
    sortOrder: 3
  },
  {
    code: "kompressor_ampere",
    title: "Pemeriksaan Ampere Kompressor",
    subtitle: "Arus Operasi Kompressor",
    equipmentScope: "compressor",
    unitCount: 12,
    unitLabel: "12 Unit",
    unitItems: Array.from({ length: 12 }, (_, i) => `Kompressor-${String(i + 1).padStart(2, "0")}`),
    intervalMonths: 1,
    frequencyLabel: "Setiap Bulan",
    sortOrder: 4
  },
  {
    code: "blower_ahu",
    title: "Pemeriksaan Visual & Ampere Blower AHU",
    subtitle: "Belt, Bearing & Motor Blower",
    equipmentScope: "indoor",
    unitCount: 6,
    unitLabel: "6 Unit",
    unitItems: Array.from({ length: 6 }, (_, i) => `Blower AHU-${String(i + 1).padStart(2, "0")}`),
    intervalMonths: 4,
    frequencyLabel: "Setiap 4 Bulan",
    sortOrder: 5
  },
  {
    code: "thermal_gun",
    title: "Pemeriksaan menggunakan Thermal Gun",
    subtitle: "Seluruh Panel/Unit (Utility & HVAC)",
    equipmentScope: "panel",
    unitCount: 12,
    unitLabel: "Seluruh Panel/Unit (Utility & HVAC)",
    unitItems: [
      "Panel MDP WH-7 (PM226)",
      "Panel AHU-01",
      "Panel AHU-02",
      "Panel AHU-03",
      "Panel AHU-04",
      "Panel AHU-05",
      "Panel AHU-06",
      "Panel Outdoor Grup 1",
      "Panel Outdoor Grup 2",
      "Panel Outdoor Grup 3",
      "Panel Kontrol HVAC",
      "Panel Distribusi Utama"
    ],
    intervalMonths: 1,
    frequencyLabel: "Setiap Bulan",
    sortOrder: 6
  }
];

function getWibTodayDate(): { year: number; month: number; day: number; isoDate: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value || "01";
  const year = Number(get("year"));
  const month = Number(get("month"));
  const day = Number(get("day"));
  return {
    year,
    month,
    day,
    isoDate: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
  };
}

function formatDateOnly(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function parseIsoDateParts(iso: string): { year: number; month: number; day: number } {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || "").trim());
  if (!m) {
    const today = getWibTodayDate();
    return { year: today.year, month: today.month, day: today.day };
  }
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
}

function addMonthsToDateStr(isoDate: string, monthsToAdd: number): string {
  const { year, month, day } = parseIsoDateParts(isoDate);
  const totalMonths = year * 12 + (month - 1) + monthsToAdd;
  const newYear = Math.floor(totalMonths / 12);
  const newMonth = (totalMonths % 12) + 1;
  const lastDayOfNewMonth = new Date(Date.UTC(newYear, newMonth, 0)).getUTCDate();
  const clampedDay = Math.min(day, lastDayOfNewMonth);
  return formatDateOnly(newYear, newMonth, clampedDay);
}

function diffDaysBetweenIso(targetIso: string, baseIso: string): number {
  const t = parseIsoDateParts(targetIso);
  const b = parseIsoDateParts(baseIso);
  const tMs = Date.UTC(t.year, t.month - 1, t.day);
  const bMs = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((tMs - bMs) / (24 * 3600 * 1000));
}

function toIsoDateFromDb(val: unknown): string | null {
  if (!val) return null;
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
  const s = String(val);
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return m ? m[1] : null;
}

function frequencyLabelFromMonths(months: number): string {
  if (months <= 1) return "Setiap Bulan";
  return `Setiap ${months} Bulan`;
}

let tablesReadyPromise: Promise<void> | null = null;
let lastAnnualRetentionYear: number | null = null;

function getWibYearStartIso(year: number): string {
  return `${year}-01-01T00:00:00+07:00`;
}

/**
 * Enforce 1-calendar-year retention for WH-7 PM submissions & approval records.
 * Automatically resets (purges prior-year records) starting every January 1st (WIB).
 */
async function enforceAnnualSubmissionRetention(currentYear: number): Promise<void> {
  if (lastAnnualRetentionYear === currentYear) return;
  const pool = getPostgresPool();
  const yearStartWibIso = getWibYearStartIso(currentYear);
  await pool.query(
    `DELETE FROM wh7_pm_submissions
     WHERE performed_at < ($1::timestamptz AT TIME ZONE current_setting('TimeZone'))
       AND created_at < ($1::timestamptz AT TIME ZONE current_setting('TimeZone'))`,
    [yearStartWibIso]
  );
  lastAnnualRetentionYear = currentYear;
}

export async function ensureWh7PmTables(): Promise<void> {
  if (tablesReadyPromise) return tablesReadyPromise;
  tablesReadyPromise = (async () => {
    const pool = getPostgresPool();
    await pool.query(`
      CREATE TABLE IF NOT EXISTS wh7_pm_activities (
        id SERIAL PRIMARY KEY,
        code VARCHAR(64) UNIQUE NOT NULL,
        title VARCHAR(200) NOT NULL,
        subtitle VARCHAR(200) NOT NULL DEFAULT '',
        equipment_scope VARCHAR(32) NOT NULL,
        unit_count INT NOT NULL DEFAULT 1,
        unit_label VARCHAR(120) NOT NULL DEFAULT '',
        unit_items JSONB NOT NULL DEFAULT '[]'::jsonb,
        interval_months INT NOT NULL DEFAULT 1,
        frequency_label VARCHAR(64) NOT NULL DEFAULT 'Setiap Bulan',
        last_completed_at TIMESTAMP WITHOUT TIME ZONE,
        next_due_date DATE NOT NULL,
        current_cycle_no INT NOT NULL DEFAULT 1,
        sort_order INT NOT NULL DEFAULT 0,
        updated_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS wh7_pm_submissions (
        id SERIAL PRIMARY KEY,
        activity_id INT NOT NULL REFERENCES wh7_pm_activities(id) ON DELETE CASCADE,
        cycle_no INT NOT NULL DEFAULT 1,
        performed_at TIMESTAMP WITHOUT TIME ZONE NOT NULL,
        units_checked JSONB NOT NULL DEFAULT '[]'::jsonb,
        units_completed_count INT NOT NULL DEFAULT 0,
        technician_name VARCHAR(150) NOT NULL,
        findings TEXT NOT NULL DEFAULT '',
        action_taken TEXT NOT NULL DEFAULT '',
        notes TEXT DEFAULT '',
        submitted_by_id VARCHAR(100) NOT NULL DEFAULT '',
        submitted_by_name VARCHAR(150) NOT NULL DEFAULT '',
        submitted_by_role VARCHAR(64) NOT NULL DEFAULT '',
        status VARCHAR(32) NOT NULL DEFAULT 'pending_approval',
        reviewed_by_id VARCHAR(100),
        reviewed_by_name VARCHAR(150),
        reviewed_by_role VARCHAR(64),
        reviewed_at TIMESTAMP WITHOUT TIME ZONE,
        review_notes TEXT,
        created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_wh7_pm_sub_activity ON wh7_pm_submissions (activity_id, cycle_no, status);
      CREATE INDEX IF NOT EXISTS idx_wh7_pm_sub_status ON wh7_pm_submissions (status, created_at DESC);
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS wh7_pm_cycle_history (
        id SERIAL PRIMARY KEY,
        activity_id INT NOT NULL REFERENCES wh7_pm_activities(id) ON DELETE CASCADE,
        cycle_no INT NOT NULL,
        due_date DATE NOT NULL,
        completed_at TIMESTAMP WITHOUT TIME ZONE NOT NULL,
        on_time BOOLEAN NOT NULL DEFAULT TRUE,
        approved_by_name VARCHAR(150) DEFAULT '',
        created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(activity_id, cycle_no)
      );
      CREATE INDEX IF NOT EXISTS idx_wh7_pm_hist_due ON wh7_pm_cycle_history (due_date DESC);
    `);

    // Seed default 6 WH-7 PM activities anchored at Jan 1 of current year (completed through today)
    const countRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM wh7_pm_activities`);
    if ((countRes.rows[0]?.cnt ?? 0) === 0) {
      const today = getWibTodayDate();
      const janAnchor = `${today.year}-01-01`;

      for (const act of DEFAULT_WH7_PM_ACTIVITIES) {
        // Compute all cycles from Jan 1 of current year up through today (considered completed on schedule)
        const completedDates: string[] = [];
        let cursor = janAnchor;
        while (cursor <= today.isoDate) {
          completedDates.push(cursor);
          cursor = addMonthsToDateStr(cursor, act.intervalMonths);
        }
        const lastCompleted = completedDates[completedDates.length - 1] || janAnchor;
        const nextDue = cursor;
        const nextCycleNo = completedDates.length + 1;

        const insertAct = await pool.query(
          `INSERT INTO wh7_pm_activities (
            code, title, subtitle, equipment_scope, unit_count, unit_label, unit_items,
            interval_months, frequency_label, last_completed_at, next_due_date, current_cycle_no, sort_order
          ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10::timestamp, $11::date, $12, $13)
          ON CONFLICT (code) DO NOTHING
          RETURNING id`,
          [
            act.code,
            act.title,
            act.subtitle,
            act.equipmentScope,
            act.unitCount,
            act.unitLabel,
            JSON.stringify(act.unitItems),
            act.intervalMonths,
            act.frequencyLabel,
            `${lastCompleted} 08:00:00`,
            nextDue,
            nextCycleNo,
            act.sortOrder
          ]
        );

        const activityId = insertAct.rows[0]?.id;
        if (activityId) {
          for (let idx = 0; idx < completedDates.length; idx++) {
            const dStr = completedDates[idx];
            await pool.query(
              `INSERT INTO wh7_pm_cycle_history (
                activity_id, cycle_no, due_date, completed_at, on_time, approved_by_name
              ) VALUES ($1, $2, $3::date, $4::timestamp, TRUE, $5)
              ON CONFLICT (activity_id, cycle_no) DO NOTHING`,
              [activityId, idx + 1, dStr, `${dStr} 10:00:00`, `Baseline Jan ${today.year}`]
            );
          }
        }
      }
    }
  })().catch((err) => {
    tablesReadyPromise = null;
    throw err;
  });
  return tablesReadyPromise;
}

const MONTH_SHORT_ID = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agt", "Sep", "Okt", "Nov", "Des"];

function formatMonthYearId(isoDate: string): string {
  const { year, month } = parseIsoDateParts(isoDate);
  return `${MONTH_SHORT_ID[Math.max(0, Math.min(11, month - 1))]} ${year}`;
}

export async function getWarehouse7PmOverview(userRole?: string | null) {
  await ensureWh7PmTables();
  const pool = getPostgresPool();
  const today = getWibTodayDate();
  await enforceAnnualSubmissionRetention(today.year);
  const yearStartWibIso = getWibYearStartIso(today.year);

  const [actRes, subRes, histRes] = await Promise.all([
    pool.query(`SELECT * FROM wh7_pm_activities ORDER BY sort_order ASC, id ASC`),
    pool.query(
      `SELECT s.*, a.code AS activity_code, a.title AS activity_title, a.unit_count AS activity_unit_count, a.unit_label AS activity_unit_label
       FROM wh7_pm_submissions s
       JOIN wh7_pm_activities a ON a.id = s.activity_id
       WHERE COALESCE(s.performed_at, s.created_at) >= ($1::timestamptz AT TIME ZONE current_setting('TimeZone'))
          OR s.created_at >= ($1::timestamptz AT TIME ZONE current_setting('TimeZone'))
       ORDER BY s.created_at DESC, s.id DESC
       LIMIT 100`,
      [yearStartWibIso]
    ),
    pool.query(
      `SELECT h.*, a.code AS activity_code
       FROM wh7_pm_cycle_history h
       JOIN wh7_pm_activities a ON a.id = h.activity_id
       ORDER BY h.due_date ASC`
    )
  ]);

  const activeSubmissionsByActivity = new Map<number, any[]>();
  for (const s of subRes.rows) {
    const list = activeSubmissionsByActivity.get(s.activity_id) || [];
    list.push(s);
    activeSubmissionsByActivity.set(s.activity_id, list);
  }

  let totalPendingSubmissions = 0;
  for (const s of subRes.rows) {
    if (s.status === "pending_approval") totalPendingSubmissions++;
  }

  const activities = actRes.rows.map((row: any) => {
    const unitItems: string[] = Array.isArray(row.unit_items) ? row.unit_items : [];
    const unitCount = Number(row.unit_count) || unitItems.length || 1;
    const nextDueDate = toIsoDateFromDb(row.next_due_date) || today.isoDate;
    const lastCompletedDate = toIsoDateFromDb(row.last_completed_at);
    const daysRemaining = diffDaysBetweenIso(nextDueDate, today.isoDate);
    const currentCycleNo = Number(row.current_cycle_no) || 1;

    const cycleSubs = (activeSubmissionsByActivity.get(row.id) || []).filter(
      (s) => Number(s.cycle_no) === currentCycleNo
    );

    const approvedSet = new Set<string>();
    const pendingSet = new Set<string>();
    let pendingSubmissionCount = 0;

    for (const s of cycleSubs) {
      const checked: string[] = Array.isArray(s.units_checked) ? s.units_checked : [];
      if (s.status === "approved") {
        for (const u of checked) approvedSet.add(u);
      } else if (s.status === "pending_approval") {
        pendingSubmissionCount++;
        for (const u of checked) {
          if (!approvedSet.has(u)) pendingSet.add(u);
        }
      }
    }

    const approvedUnits = Array.from(approvedSet);
    const pendingUnits = Array.from(pendingSet);
    const hasCycleActivity = approvedUnits.length > 0 || pendingUnits.length > 0;
    const isOverdue = daysRemaining < 0;

    // Determine operational cycle status & progress bar values
    let status: "completed" | "pending_approval" | "in_progress" | "overdue" | "due_soon";
    if (isOverdue) {
      status = "overdue";
    } else if (pendingUnits.length > 0) {
      status = "pending_approval";
    } else if (approvedUnits.length > 0) {
      status = "in_progress";
    } else if (daysRemaining <= 7) {
      status = "due_soon";
    } else {
      status = "completed";
    }

    // When the previous cycle is 100% done and no work has started yet on the future cycle, display 100% completed for current period
    const displayDoneCount = hasCycleActivity || isOverdue ? approvedUnits.length : unitCount;
    const progressPercent = Number(((displayDoneCount / Math.max(1, unitCount)) * 100).toFixed(1));

    return {
      id: row.id,
      code: row.code,
      title: row.title,
      subtitle: row.subtitle,
      equipmentScope: row.equipment_scope as "outdoor" | "indoor" | "compressor" | "panel",
      unitCount,
      unitLabel: row.unit_label,
      unitItems,
      intervalMonths: Number(row.interval_months) || 1,
      frequencyLabel: row.frequency_label || frequencyLabelFromMonths(Number(row.interval_months) || 1),
      lastCompletedDate,
      nextDueDate,
      nextDueMonthLabel: formatMonthYearId(nextDueDate),
      daysRemaining,
      currentCycleNo,
      approvedUnits,
      pendingUnits,
      pendingSubmissionCount,
      displayDoneCount,
      progressPercent,
      status
    };
  });

  // Summary KPIs computed cleanly across all 6 activities (and their item-level completion)
  let totalScheduledUnits = 0;
  let completedUnitsTotal = 0;
  let inProgressUnitsTotal = 0;
  let overdueUnitsTotal = 0;

  let completedActivities = 0;
  let inProgressActivities = 0;
  let overdueActivities = 0;

  for (const a of activities) {
    totalScheduledUnits += a.unitCount;
    if (a.status === "overdue") {
      overdueActivities++;
      completedUnitsTotal += a.approvedUnits.length;
      inProgressUnitsTotal += a.pendingUnits.length;
      overdueUnitsTotal += Math.max(0, a.unitCount - a.approvedUnits.length - a.pendingUnits.length);
    } else if (a.status === "pending_approval" || a.status === "in_progress") {
      inProgressActivities++;
      completedUnitsTotal += a.approvedUnits.length;
      inProgressUnitsTotal += Math.max(1, a.pendingUnits.length || (a.unitCount - a.approvedUnits.length));
    } else {
      completedActivities++;
      completedUnitsTotal += a.unitCount;
    }
  }

  const totalActivities = activities.length;
  const completedPct = totalActivities > 0 ? Number(((completedActivities / totalActivities) * 100).toFixed(1)) : 0;
  const inProgressPct = totalActivities > 0 ? Number(((inProgressActivities / totalActivities) * 100).toFixed(1)) : 0;
  const overduePct = totalActivities > 0 ? Number(((overdueActivities / totalActivities) * 100).toFixed(1)) : 0;

  // YTD Compliance % from wh7_pm_cycle_history (current year) + any currently overdue activities
  const currentYearPrefix = `${today.year}-`;
  const ytdCycles = histRes.rows.filter((h: any) => {
    const dueIso = toIsoDateFromDb(h.due_date);
    return dueIso && dueIso.startsWith(currentYearPrefix);
  });
  const ytdTotalExpected = ytdCycles.length + overdueActivities;
  const ytdOnTimeCount = ytdCycles.filter((h: any) => h.on_time !== false).length;
  const ytdCompliancePct =
    ytdTotalExpected > 0 ? Number(((ytdOnTimeCount / ytdTotalExpected) * 100).toFixed(1)) : 100;

  // 6-Month PM Compliance Trend (ending with current month)
  const trend6Months: Array<{
    monthKey: string;
    label: string;
    compliancePct: number;
    completedCount: number;
    expectedCount: number;
  }> = [];

  for (let offset = 5; offset >= 0; offset--) {
    const totalM = today.year * 12 + (today.month - 1) - offset;
    const yr = Math.floor(totalM / 12);
    const mo = (totalM % 12) + 1;
    const monthKey = `${yr}-${String(mo).padStart(2, "0")}`;
    const label = `${MONTH_SHORT_ID[mo - 1]} ${yr}`;

    const monthHist = histRes.rows.filter((h: any) => {
      const dueIso = toIsoDateFromDb(h.due_date);
      return dueIso && dueIso.startsWith(monthKey);
    });

    const overdueInThisMonth =
      offset === 0 ? activities.filter((a) => a.status === "overdue").length : 0;

    const expectedCount = monthHist.length + overdueInThisMonth;
    const onTimeCount = monthHist.filter((h: any) => h.on_time !== false).length;
    const compliancePct =
      expectedCount > 0 ? Number(((onTimeCount / expectedCount) * 100).toFixed(1)) : 100;

    trend6Months.push({
      monthKey,
      label,
      compliancePct,
      completedCount: onTimeCount,
      expectedCount
    });
  }

  // Equipment Scope (4 cards ONLY — 6 AHU card removed per user request; Indoor covers AHU/FCU!)
  const scopeDefs: Array<{
    key: "outdoor" | "indoor" | "compressor" | "panel";
    name: string;
    unitLabel: string;
    count: number;
  }> = [
    { key: "outdoor", name: "Outdoor Unit", unitLabel: "12 Unit", count: 12 },
    { key: "indoor", name: "Indoor Unit (AHU)", unitLabel: "6 Unit", count: 6 },
    { key: "compressor", name: "Kompressor", unitLabel: "12 Unit", count: 12 },
    { key: "panel", name: "Panel / Distribusi (Thermal Check)", unitLabel: "Seluruh Panel", count: 12 }
  ];

  const equipmentScope = scopeDefs.map((def) => {
    const related = activities.filter((a) => a.equipmentScope === def.key);
    const hasOverdue = related.some((a) => a.status === "overdue");
    const hasPending = related.some((a) => a.status === "pending_approval" || a.status === "in_progress");
    const hasDueSoon = related.some((a) => a.status === "due_soon");

    const status: "normal" | "pending" | "due_soon" | "overdue" = hasOverdue
      ? "overdue"
      : hasPending
      ? "pending"
      : hasDueSoon
      ? "due_soon"
      : "normal";

    const nextAct = [...related].sort((a, b) => a.daysRemaining - b.daysRemaining)[0];

    return {
      key: def.key,
      name: def.name,
      unitLabel: def.unitLabel,
      count: def.count,
      status,
      nextDueDate: nextAct?.nextDueDate || null,
      daysRemaining: nextAct?.daysRemaining ?? null
    };
  });

  // Upcoming Schedule (sorted by nearest due date / overdue first)
  const upcomingSchedule = [...activities]
    .sort((a, b) => a.daysRemaining - b.daysRemaining)
    .map((a) => ({
      activityId: a.id,
      activityCode: a.code,
      title: a.title,
      unitLabel: a.unitLabel,
      nextDueDate: a.nextDueDate,
      nextDueMonthLabel: a.nextDueMonthLabel,
      daysRemaining: a.daysRemaining,
      intervalMonths: a.intervalMonths,
      scheduleNote:
        a.intervalMonths === 1
          ? "Jadwal Bulanan"
          : `Jadwal ${a.intervalMonths} Bulanan`,
      status: a.status
    }));

  const recentSubmissions = subRes.rows.slice(0, 20).map(formatSubmissionRow);

  return {
    todayIso: today.isoDate,
    retentionYear: today.year,
    summary: {
      totalActivities,
      totalScheduledUnits,
      completedActivities,
      inProgressActivities,
      overdueActivities,
      completedPct,
      inProgressPct,
      overduePct,
      completedUnitsTotal,
      inProgressUnitsTotal,
      overdueUnitsTotal,
      ytdCompliancePct,
      pendingApprovalCount: totalPendingSubmissions
    },
    activities,
    trend6Months,
    equipmentScope,
    upcomingSchedule,
    recentSubmissions,
    permissions: {
      canSubmit: canSubmitWh7Pm(userRole),
      canApprove: canApproveWh7Pm(userRole)
    }
  };
}

function formatSubmissionRow(s: any) {
  return {
    id: s.id,
    activityId: s.activity_id,
    activityCode: s.activity_code,
    activityTitle: s.activity_title,
    activityUnitCount: Number(s.activity_unit_count) || 1,
    activityUnitLabel: s.activity_unit_label || "",
    cycleNo: Number(s.cycle_no) || 1,
    performedAt: s.performed_at instanceof Date ? s.performed_at.toISOString() : String(s.performed_at || ""),
    unitsChecked: Array.isArray(s.units_checked) ? s.units_checked : [],
    unitsCompletedCount: Number(s.units_completed_count) || 0,
    technicianName: s.technician_name || "",
    findings: s.findings || "",
    actionTaken: s.action_taken || "",
    notes: s.notes || "",
    submittedById: s.submitted_by_id || "",
    submittedByName: s.submitted_by_name || "",
    submittedByRole: s.submitted_by_role || "",
    status: s.status as "pending_approval" | "approved" | "rejected",
    reviewedById: s.reviewed_by_id || null,
    reviewedByName: s.reviewed_by_name || null,
    reviewedByRole: s.reviewed_by_role || null,
    reviewedAt: s.reviewed_at ? (s.reviewed_at instanceof Date ? s.reviewed_at.toISOString() : String(s.reviewed_at)) : null,
    reviewNotes: s.review_notes || null,
    createdAt: s.created_at instanceof Date ? s.created_at.toISOString() : String(s.created_at || "")
  };
}

export async function listWarehouse7PmSubmissions(params: {
  activityCode?: string;
  status?: string;
}) {
  await ensureWh7PmTables();
  const pool = getPostgresPool();
  const today = getWibTodayDate();
  await enforceAnnualSubmissionRetention(today.year);
  const yearStartWibIso = getWibYearStartIso(today.year);

  const values: any[] = [yearStartWibIso];
  const where: string[] = [
    `(COALESCE(s.performed_at, s.created_at) >= ($1::timestamptz AT TIME ZONE current_setting('TimeZone')) OR s.created_at >= ($1::timestamptz AT TIME ZONE current_setting('TimeZone')))`
  ];

  if (params.activityCode && params.activityCode !== "all") {
    values.push(params.activityCode);
    where.push(`a.code = $${values.length}`);
  }
  if (params.status && params.status !== "all") {
    values.push(params.status);
    where.push(`s.status = $${values.length}`);
  }

  const whereSql = `WHERE ${where.join(" AND ")}`;
  const res = await pool.query(
    `SELECT s.*, a.code AS activity_code, a.title AS activity_title, a.unit_count AS activity_unit_count, a.unit_label AS activity_unit_label
     FROM wh7_pm_submissions s
     JOIN wh7_pm_activities a ON a.id = s.activity_id
     ${whereSql}
     ORDER BY
       CASE WHEN s.status = 'pending_approval' THEN 0 ELSE 1 END ASC,
       s.created_at DESC,
       s.id DESC
     LIMIT 200`,
    values
  );

  return res.rows.map(formatSubmissionRow);
}

export function getWh7PmRetentionYear(): number {
  return getWibTodayDate().year;
}

export async function createWarehouse7PmSubmission(input: {
  activityCode: string;
  performedAt: string;
  unitsChecked: string[];
  technicianName: string;
  findings: string;
  actionTaken: string;
  notes?: string;
  actor: { id: string; name: string; role: string };
}) {
  await ensureWh7PmTables();
  await enforceAnnualSubmissionRetention(getWibTodayDate().year);
  const pool = getPostgresPool();

  const actRes = await pool.query(`SELECT * FROM wh7_pm_activities WHERE code = $1 LIMIT 1`, [
    input.activityCode
  ]);
  const act = actRes.rows[0];
  if (!act) {
    throw new Error("Aktivitas Preventive Maintenance WH-7 tidak ditemukan.");
  }

  const allowedUnits: string[] = Array.isArray(act.unit_items) ? act.unit_items : [];
  const uniqueChecked = Array.from(
    new Set(
      (Array.isArray(input.unitsChecked) ? input.unitsChecked : [])
        .map((u) => String(u).trim())
        .filter((u) => u.length > 0 && (allowedUnits.length === 0 || allowedUnits.includes(u)))
    )
  );

  if (uniqueChecked.length === 0) {
    throw new Error("Pilih minimal 1 unit peralatan pada checklist sebelum mengirim laporan PM.");
  }

  const techName = String(input.technicianName || input.actor.name || "").trim();
  if (!techName) {
    throw new Error("Nama teknisi / operator pelaksana wajib diisi.");
  }

  const actionTaken = String(input.actionTaken || "").trim();
  if (!actionTaken) {
    throw new Error("Tindakan pemeliharaan yang dilakukan wajib diisi.");
  }

  // Parse performedAt cleanly
  const rawPerf = String(input.performedAt || "").trim();
  const performedDate = rawPerf ? new Date(rawPerf) : new Date();
  if (Number.isNaN(performedDate.getTime())) {
    throw new Error("Format tanggal/waktu pelaksanaan tidak valid.");
  }

  const insertRes = await pool.query(
    `INSERT INTO wh7_pm_submissions (
      activity_id, cycle_no, performed_at, units_checked, units_completed_count,
      technician_name, findings, action_taken, notes,
      submitted_by_id, submitted_by_name, submitted_by_role, status
    ) VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10, $11, $12, 'pending_approval')
    RETURNING *`,
    [
      act.id,
      Number(act.current_cycle_no) || 1,
      performedDate,
      JSON.stringify(uniqueChecked),
      uniqueChecked.length,
      techName,
      String(input.findings || "").trim(),
      actionTaken,
      String(input.notes || "").trim(),
      input.actor.id,
      input.actor.name,
      input.actor.role
    ]
  );

  const created = insertRes.rows[0];
  return formatSubmissionRow({
    ...created,
    activity_code: act.code,
    activity_title: act.title,
    activity_unit_count: act.unit_count,
    activity_unit_label: act.unit_label
  });
}

export async function reviewWarehouse7PmSubmission(input: {
  submissionId: number;
  action: "approve" | "reject";
  reviewNotes?: string;
  reviewer: { id: string; name: string; role: string };
}) {
  await ensureWh7PmTables();
  const pool = getPostgresPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const subRes = await client.query(
      `SELECT s.*, a.code AS activity_code, a.title AS activity_title, a.unit_count AS activity_unit_count,
              a.unit_label AS activity_unit_label, a.interval_months, a.next_due_date, a.current_cycle_no
       FROM wh7_pm_submissions s
       JOIN wh7_pm_activities a ON a.id = s.activity_id
       WHERE s.id = $1
       FOR UPDATE OF s`,
      [input.submissionId]
    );

    const sub = subRes.rows[0];
    if (!sub) {
      throw new Error("Laporan PM tidak ditemukan.");
    }
    if (sub.status !== "pending_approval") {
      throw new Error(`Laporan PM sudah diproses sebelumnya (${sub.status}).`);
    }

    const newStatus = input.action === "approve" ? "approved" : "rejected";
    const updRes = await client.query(
      `UPDATE wh7_pm_submissions
       SET status = $1,
           reviewed_by_id = $2,
           reviewed_by_name = $3,
           reviewed_by_role = $4,
           reviewed_at = NOW(),
           review_notes = $5
       WHERE id = $6
       RETURNING *`,
      [
        newStatus,
        input.reviewer.id,
        input.reviewer.name,
        input.reviewer.role,
        String(input.reviewNotes || "").trim() || null,
        input.submissionId
      ]
    );

    let cycleCompleted = false;
    let newNextDueDate: string | null = null;
    let approvedUnitsCount = 0;
    const totalUnits = Number(sub.activity_unit_count) || 1;

    if (newStatus === "approved") {
      // Gather all unique approved units for this activity & cycle
      const allApprovedRes = await client.query(
        `SELECT units_checked FROM wh7_pm_submissions
         WHERE activity_id = $1 AND cycle_no = $2 AND status = 'approved'`,
        [sub.activity_id, sub.cycle_no]
      );
      const approvedUnion = new Set<string>();
      for (const r of allApprovedRes.rows) {
        const arr: string[] = Array.isArray(r.units_checked) ? r.units_checked : [];
        for (const u of arr) approvedUnion.add(u);
      }
      approvedUnitsCount = approvedUnion.size;

      // If 100% of units in the current cycle are now approved -> complete cycle & reset next_due_date timer!
      if (approvedUnitsCount >= totalUnits && Number(sub.cycle_no) === Number(sub.current_cycle_no)) {
        cycleCompleted = true;
        const performedIso = toIsoDateFromDb(sub.performed_at) || getWibTodayDate().isoDate;
        const oldDueIso = toIsoDateFromDb(sub.next_due_date) || performedIso;
        const onTime = performedIso <= oldDueIso;
        const intervalMonths = Number(sub.interval_months) || 1;
        newNextDueDate = addMonthsToDateStr(performedIso, intervalMonths);

        await client.query(
          `INSERT INTO wh7_pm_cycle_history (
            activity_id, cycle_no, due_date, completed_at, on_time, approved_by_name
          ) VALUES ($1, $2, $3::date, $4::timestamp, $5, $6)
          ON CONFLICT (activity_id, cycle_no) DO UPDATE SET
            completed_at = EXCLUDED.completed_at,
            on_time = EXCLUDED.on_time,
            approved_by_name = EXCLUDED.approved_by_name`,
          [
            sub.activity_id,
            sub.cycle_no,
            oldDueIso,
            sub.performed_at,
            onTime,
            input.reviewer.name
          ]
        );

        await client.query(
          `UPDATE wh7_pm_activities
           SET last_completed_at = $1,
               next_due_date = $2::date,
               current_cycle_no = current_cycle_no + 1,
               updated_at = NOW()
           WHERE id = $3`,
          [sub.performed_at, newNextDueDate, sub.activity_id]
        );
      }
    }

    await client.query("COMMIT");

    return {
      submission: formatSubmissionRow({
        ...updRes.rows[0],
        activity_code: sub.activity_code,
        activity_title: sub.activity_title,
        activity_unit_count: sub.activity_unit_count,
        activity_unit_label: sub.activity_unit_label
      }),
      cycleCompleted,
      approvedUnitsCount,
      totalUnits,
      newNextDueDate
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function updateWarehouse7PmSchedule(input: {
  activityCode: string;
  lastCompletedDate: string;
  intervalMonths?: number;
}) {
  await ensureWh7PmTables();
  const pool = getPostgresPool();

  const actRes = await pool.query(`SELECT * FROM wh7_pm_activities WHERE code = $1 LIMIT 1`, [
    input.activityCode
  ]);
  const act = actRes.rows[0];
  if (!act) {
    throw new Error("Aktivitas PM WH-7 tidak ditemukan.");
  }

  const parsedDate = parseIsoDateParts(input.lastCompletedDate);
  const cleanLastDate = formatDateOnly(parsedDate.year, parsedDate.month, parsedDate.day);
  const interval =
    input.intervalMonths && Number.isInteger(input.intervalMonths) && input.intervalMonths >= 1 && input.intervalMonths <= 24
      ? input.intervalMonths
      : Number(act.interval_months) || 1;
  const nextDue = addMonthsToDateStr(cleanLastDate, interval);
  const freqLabel = frequencyLabelFromMonths(interval);

  await pool.query(
    `UPDATE wh7_pm_activities
     SET last_completed_at = $1::timestamp,
         interval_months = $2,
         frequency_label = $3,
         next_due_date = $4::date,
         updated_at = NOW()
     WHERE id = $5`,
    [`${cleanLastDate} 08:00:00`, interval, freqLabel, nextDue, act.id]
  );

  return {
    activityCode: act.code,
    lastCompletedDate: cleanLastDate,
    intervalMonths: interval,
    frequencyLabel: freqLabel,
    nextDueDate: nextDue
  };
}
