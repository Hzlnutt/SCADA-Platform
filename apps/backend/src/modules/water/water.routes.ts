import { Router } from "express";
import { authenticate, authorize } from "../auth/auth.middleware";
import {
  getLatestRawWaterLive,
  getRawWaterAudit1sCsv,
  getRawWaterAudit1sStatus,
  getRawWaterOverviewAnalytics
} from "../../services/raw-water.service";
import {
  getLatestWaterPm293Live,
  getWaterEnergyOverview
} from "../../services/water-pm293.service";
import {
  deleteWaterDistributionDaily,
  getWaterDistributionDaily,
  getWaterDistributionSummary,
  getWaterEnpiSettings,
  getWibTodayIso,
  isValidIsoDate,
  isValidYear,
  isValidYearMonth,
  listWaterDistributionHistory,
  upsertWaterDistributionDaily,
  upsertWaterEnpiSettings,
  WATER_DIST_LINES
} from "./water.service";

export const waterRouter = Router();

const writeRoles = [
  "admin",
  "senior_unit_head",
  "unit_head_utility",
  "unit_head_hvac",
  "unit_head",
  "kashift_utility_hvac",
  "kashift_utility",
  "kashift_hvac",
  "leader",
  "team_head",
  "operator_utility",
  "operator_hvac",
  "operator"
];

/**
 * GET /api/v1/water/distribution/lines
 * Returns canonical list of 15 water distribution lines (Factory 2 + Factory 1).
 */
waterRouter.get("/water/distribution/lines", authenticate, (_req, res) => {
  res.json({ success: true, data: WATER_DIST_LINES });
});

/**
 * GET /api/v1/water/distribution/daily?date=YYYY-MM-DD
 * Returns all manual consumption inputs for a single date (defaults to WIB today).
 */
waterRouter.get("/water/distribution/daily", authenticate, async (req, res, next) => {
  try {
    const todayIso = getWibTodayIso();
    const dateIso = isValidIsoDate(req.query.date) ? req.query.date.trim() : todayIso;
    const data = await getWaterDistributionDaily(dateIso);
    res.setHeader("Cache-Control", "no-store");
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

/**
 * PUT /api/v1/water/distribution/daily
 * Upserts manual daily distribution consumption entries for a date.
 */
waterRouter.put(
  "/water/distribution/daily",
  authenticate,
  authorize(writeRoles),
  async (req, res, next) => {
    try {
      const todayIso = getWibTodayIso();
      const rawDate = req.body?.date;
      const dateIso = isValidIsoDate(rawDate) ? rawDate.trim() : todayIso;
      const entries = Array.isArray(req.body?.entries) ? req.body.entries : [];

      const user = (req as any).user;
      const enteredBy = user?.name || user?.username || user?.email || "Operator";

      const data = await upsertWaterDistributionDaily(dateIso, entries, enteredBy);
      res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * DELETE /api/v1/water/distribution/daily/:date
 * Deletes all manual entries for the specified YYYY-MM-DD date.
 */
waterRouter.delete(
  "/water/distribution/daily/:date",
  authenticate,
  authorize(writeRoles),
  async (req, res, next) => {
    try {
      const dateIso = req.params.date;
      if (!isValidIsoDate(dateIso)) {
        res.status(400).json({ success: false, message: "Invalid date format (expected YYYY-MM-DD)" });
        return;
      }
      await deleteWaterDistributionDaily(dateIso);
      res.json({ success: true, date: dateIso });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * GET /api/v1/water/distribution/summary?date=YYYY-MM-DD&month=YYYY-MM&year=YYYY
 * Aggregated payload for WaterDistribution page:
 * - Today's user-entered distribution consumption table
 * - Daily trend across full selected month
 * - Monthly YTD totals (Jan-Dec) & line breakdown (including RW-1.3 & RW-2)
 */
waterRouter.get("/water/distribution/summary", authenticate, async (req, res, next) => {
  try {
    const todayIso = getWibTodayIso();
    const dateIso = isValidIsoDate(req.query.date) ? req.query.date.trim() : todayIso;
    const monthIso = isValidYearMonth(req.query.month) ? req.query.month.trim() : dateIso.slice(0, 7);
    const yearStr = isValidYear(req.query.year) ? req.query.year.trim() : monthIso.slice(0, 4);

    const data = await getWaterDistributionSummary({ dateIso, monthIso, yearStr });
    res.setHeader("Cache-Control", "no-store");
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/water/distribution/history?month=YYYY-MM
 * Lists submitted daily report dates with summary totals for the Water Report page.
 */
waterRouter.get("/water/distribution/history", authenticate, async (req, res, next) => {
  try {
    const monthIso = isValidYearMonth(req.query.month) ? req.query.month.trim() : undefined;
    const data = await listWaterDistributionHistory(monthIso);
    res.setHeader("Cache-Control", "no-store");
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/water/raw/live
 * Returns latest real-time snapshot from Ignition /raw_water poller (DW-3, RWU3, LevelTank_RW).
 */
waterRouter.get("/water/raw/live", authenticate, (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ success: true, data: getLatestRawWaterLive() });
});

/**
 * GET /api/v1/water/raw/overview
 * Returns live snapshot + PostgreSQL integrated period totals (Today/Yesterday/Month/LastMonth/Year)
 * and 24-hour hourly DW-3 trend from raw_water_telemetry_minute & raw_water_telemetry.
 */
waterRouter.get("/water/raw/overview", authenticate, async (req, res, next) => {
  try {
    const monthIso = isValidYearMonth(req.query.month) ? req.query.month.trim() : undefined;
    const yearStr = isValidYear(req.query.year) ? req.query.year.trim() : undefined;
    const data = await getRawWaterOverviewAnalytics(monthIso, yearStr);
    res.setHeader("Cache-Control", "no-store");
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

// [TEMP-FLOW-AUDIT-1S] Temporary read-only 1-second flow CSV download for manual 5-cycle verification
waterRouter.get("/water/raw/flow-log-1s/status", authenticate, (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ success: true, data: getRawWaterAudit1sStatus() });
});

waterRouter.get("/water/raw/flow-log-1s.csv", authenticate, (req, res) => {
  const dateIso = isValidIsoDate(req.query.date) ? req.query.date.trim() : undefined;
  const onlyFlowing = req.query.onlyFlowing === "1" || req.query.onlyFlowing === "true";
  const lastMinutesRaw = Number(req.query.lastMinutes);
  const lastMinutes = Number.isFinite(lastMinutesRaw) && lastMinutesRaw > 0 ? lastMinutesRaw : undefined;

  const { filename, csv } = getRawWaterAudit1sCsv({ dateIso, onlyFlowing, lastMinutes });
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.send(csv);
});
// [/TEMP-FLOW-AUDIT-1S]

/**
 * GET /api/v1/water/energy/live
 * Returns latest 1-second normalized live snapshot of Deep Well DW-3 Power Meter (PM293 on EW22).
 */
waterRouter.get("/water/energy/live", authenticate, (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ success: true, data: getLatestWaterPm293Live() });
});

/**
 * GET /api/v1/water/energy/overview?month=YYYY-MM
 * Returns full live + 24h minute/hourly analytics, WBP/LWBP costs, and monthly daily run hours for DW-3 Power Meter (PM293).
 */
waterRouter.get("/water/energy/overview", authenticate, async (req, res, next) => {
  try {
    const monthIso = isValidYearMonth(req.query.month) ? req.query.month.trim() : undefined;
    const data = await getWaterEnergyOverview(monthIso);
    res.setHeader("Cache-Control", "no-store");
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/water/enpi/settings
 * Returns user-configured Energy Baseline (EnB), Target SEC, and Meter Calibration date/note.
 */
waterRouter.get("/water/enpi/settings", authenticate, async (_req, res, next) => {
  try {
    const data = await getWaterEnpiSettings();
    res.setHeader("Cache-Control", "no-store");
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

/**
 * PUT /api/v1/water/enpi/settings
 * Saves user-configured Energy Baseline (EnB), Target SEC, and Meter Calibration settings.
 */
waterRouter.put(
  "/water/enpi/settings",
  authenticate,
  authorize(writeRoles),
  async (req, res, next) => {
    try {
      const user = (req as any).user;
      const updatedBy = user?.name || user?.username || user?.email || "Operator";
      const data = await upsertWaterEnpiSettings(req.body || {}, updatedBy);
      res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }
);
