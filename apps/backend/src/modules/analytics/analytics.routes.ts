import { Router } from "express";
import {
  getAnalyticsSummaryHandler,
  getElectricityAnalyticsHandler,
  getWaterAnalyticsHandler,
  getGasAnalyticsHandler,
  getRunningHoursHandler,
  getRunningHoursDailyHandler,
  getBillingAnalyticsHandler,
  getPowerMetersLatestHandler,
  getPowerMeterHistoryHandler,
  getSolarAnalyticsHandler,
  getSolarLatestHandler,
  getSolarWeatherHandler,
  getElectricityReportHandler,
  getElectricityExportDataHandler,
  getElectricityExportExcelHandler,
  getElectricityExportPreviewHandler,
  getEquipmentMonthlyAnalyticsHandler,
  getEquipmentMonthlyBatchAnalyticsHandler,
  getIncomingHourlyTrendHandler,
  getElectricityLiveHandler,
  getPowerDistributionLiveHandler,
  getCoolingVibrationTrend3sHandler,
  getProcessDurationsHandler,
} from "./analytics.controller";

export const analyticsRouter = Router();

analyticsRouter.get("/analytics/electricity/live", getElectricityLiveHandler);
analyticsRouter.get("/analytics/electricity/distribution-live", getPowerDistributionLiveHandler);
analyticsRouter.get("/analytics/summary", getAnalyticsSummaryHandler);
analyticsRouter.get("/analytics/electricity", getElectricityAnalyticsHandler);
analyticsRouter.get("/analytics/electricity/incoming-hourly-trend", getIncomingHourlyTrendHandler);
analyticsRouter.get("/analytics/electricity/report", getElectricityReportHandler);
analyticsRouter.get("/analytics/electricity/equipment-monthly", getEquipmentMonthlyAnalyticsHandler);
analyticsRouter.get("/analytics/electricity/equipment-monthly-batch", getEquipmentMonthlyBatchAnalyticsHandler);
analyticsRouter.get("/analytics/electricity/export-data", getElectricityExportDataHandler);
analyticsRouter.get("/analytics/electricity/export-excel", getElectricityExportExcelHandler);
analyticsRouter.get("/analytics/electricity/export-preview", getElectricityExportPreviewHandler);
analyticsRouter.get("/analytics/electricity/power-meters", getPowerMetersLatestHandler);
analyticsRouter.get("/analytics/electricity/power-meters-latest", getPowerMetersLatestHandler);
analyticsRouter.get("/analytics/electricity/power-meters/:pmId/history", getPowerMeterHistoryHandler);
analyticsRouter.get("/analytics/solar", getSolarAnalyticsHandler);
analyticsRouter.get("/analytics/solar/latest", getSolarLatestHandler);
analyticsRouter.get("/analytics/solar/weather", getSolarWeatherHandler);
analyticsRouter.get("/analytics/water", getWaterAnalyticsHandler);
analyticsRouter.get("/analytics/gas", getGasAnalyticsHandler);
analyticsRouter.get("/analytics/running-hours", getRunningHoursHandler);
analyticsRouter.get("/analytics/running-hours/daily", getRunningHoursDailyHandler);
analyticsRouter.get("/analytics/cooling/vibration-trend-3s", getCoolingVibrationTrend3sHandler);
analyticsRouter.get("/analytics/process-durations", getProcessDurationsHandler);
analyticsRouter.get("/analytics/billing", getBillingAnalyticsHandler);



