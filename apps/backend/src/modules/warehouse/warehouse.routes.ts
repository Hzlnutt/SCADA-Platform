import { Router } from "express";
import { authenticate, authorize } from "../auth/auth.middleware";
import { WH7_ALLOWED_EDIT_ROLES } from "../../services/warehouse7.service";
import { WH7_PM_APPROVER_ROLES, WH7_PM_SUBMITTER_ROLES } from "../../services/warehouse7-pm.service";
import {
  createWh7PmSubmissionHandler,
  getWh7AlarmPrefHandler,
  getWh7ConfigHandler,
  getWh7OverviewHandler,
  getWh7PmOverviewHandler,
  getWh7TrendHandler,
  getWh7TtsAudioHandler,
  listWh7PmSubmissionsHandler,
  reviewWh7PmSubmissionHandler,
  testWh7ConnectionHandler,
  updateWh7AlarmPrefHandler,
  updateWh7ConfigHandler,
  updateWh7PmScheduleHandler
} from "./warehouse.controller";

export const warehouseRouter = Router();

warehouseRouter.get("/warehouse/wh7/overview", authenticate, getWh7OverviewHandler);
warehouseRouter.get("/warehouse/wh7/trend", authenticate, getWh7TrendHandler);
warehouseRouter.get("/warehouse/wh7/alarm-preference", authenticate, getWh7AlarmPrefHandler);
warehouseRouter.put("/warehouse/wh7/alarm-preference", authenticate, updateWh7AlarmPrefHandler);
warehouseRouter.get("/warehouse/wh7/tts", authenticate, getWh7TtsAudioHandler);
warehouseRouter.get("/warehouse/wh7/config", authenticate, getWh7ConfigHandler);
warehouseRouter.put(
  "/warehouse/wh7/config",
  authenticate,
  authorize(WH7_ALLOWED_EDIT_ROLES),
  updateWh7ConfigHandler
);
warehouseRouter.post(
  "/warehouse/wh7/test-connection",
  authenticate,
  authorize(WH7_ALLOWED_EDIT_ROLES),
  testWh7ConnectionHandler
);

// Warehouse 7 Preventive Maintenance & Field Task Approval Workflow
warehouseRouter.get("/warehouse/wh7/pm/overview", authenticate, getWh7PmOverviewHandler);
warehouseRouter.get("/warehouse/wh7/pm/submissions", authenticate, listWh7PmSubmissionsHandler);
warehouseRouter.post(
  "/warehouse/wh7/pm/submissions",
  authenticate,
  authorize(WH7_PM_SUBMITTER_ROLES),
  createWh7PmSubmissionHandler
);
warehouseRouter.patch(
  "/warehouse/wh7/pm/submissions/:id/review",
  authenticate,
  authorize(WH7_PM_APPROVER_ROLES),
  reviewWh7PmSubmissionHandler
);
warehouseRouter.patch(
  "/warehouse/wh7/pm/activities/:code/schedule",
  authenticate,
  authorize(WH7_PM_APPROVER_ROLES),
  updateWh7PmScheduleHandler
);
