import { Router } from "express";
import {
  getLatestUsdIdrRate,
  getWibTodayIso,
  listUsdCostSnapshots,
  listUsdIdrHistory
} from "../../services/exchange-rate.service";

export const currencyRouter = Router();

/**
 * GET /api/v1/currency/usd-idr
 * Returns the live USD/IDR exchange rate (with daily delta vs previous day & source metadata).
 */
currencyRouter.get("/currency/usd-idr", async (req, res, next) => {
  try {
    const forceRefresh = req.query.force === "true";
    const data = await getLatestUsdIdrRate(forceRefresh);
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/currency/usd-idr/history?from=YYYY-MM-DD&to=YYYY-MM-DD
 * Returns daily historical USD/IDR exchange rates from PostgreSQL (auto-backfilled via Frankfurter).
 */
currencyRouter.get("/currency/usd-idr/history", async (req, res, next) => {
  try {
    const todayIso = getWibTodayIso();
    const rawFrom = typeof req.query.from === "string" ? req.query.from.trim() : `${todayIso.slice(0, 7)}-01`;
    const rawTo = typeof req.query.to === "string" ? req.query.to.trim() : todayIso;
    const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
    const fromIso = isDate(rawFrom) ? rawFrom : `${todayIso.slice(0, 7)}-01`;
    const toIso = isDate(rawTo) ? rawTo : todayIso;

    const data = await listUsdIdrHistory(fromIso, toIso);
    res.json({ success: true, from: fromIso, to: toIso, count: data.length, data });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/currency/usd-idr/snapshots?periodType=month&utilityType=gas&limit=60
 * Returns immutable historical USD-to-IDR cost snapshots stored in PostgreSQL.
 */
currencyRouter.get("/currency/usd-idr/snapshots", async (req, res, next) => {
  try {
    const rawPeriodType = typeof req.query.periodType === "string" ? req.query.periodType : undefined;
    const periodType = rawPeriodType === "day" || rawPeriodType === "month" ? rawPeriodType : undefined;
    const utilityType = typeof req.query.utilityType === "string" ? req.query.utilityType : undefined;
    const limit = req.query.limit ? Number(req.query.limit) : undefined;

    const data = await listUsdCostSnapshots({ periodType, utilityType, limit });
    res.json({ success: true, count: data.length, data });
  } catch (err) {
    next(err);
  }
});
