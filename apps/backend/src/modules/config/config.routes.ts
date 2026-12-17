import { NextFunction, Request, Response, Router } from "express";
import { authenticate, authorize } from "../auth/auth.middleware";
import {
  getCategoriesHandler,
  getMachinesHandler,
  createMachineHandler,
  updateMachineHandler,
  deleteMachineHandler,
  getThresholdsHandler,
  upsertThresholdsHandler,
  testBindingHandler,
  getUtilityConfigHandler,
  updateUtilityConfigHandler,
  getPidThresholdsHandler,
  updatePidThresholdsHandler,
  getRhTaskRulesHandler,
  updateRhTaskRulesHandler,
  getRhTasksHandler,
  completeRhTaskHandler,
  getSensorRulesHandler,
  updateSensorRulesHandler,
  getRhBaselinesHandler,
  getApiSourcesHandler,
  createApiSourceHandler,
  updateApiSourceHandler,
  deleteApiSourceHandler,
  testApiSourceHandler,
  getElectricityConfigHandler,
  getPmRegistryHandler,
  getAvailablePowerMetersHandler,
  upsertElectricityConfigHandler,
  toggleElectricityPmHandler,
  batchToggleElectricityPmHandler,
  deleteElectricityConfigHandler,
  upsertApiSourcesMapHandler,
  getApiSourcesMapHandler,
  getEquipmentItemsHandler,
  upsertEquipmentItemHandler,
  toggleEquipmentItemHandler,
  deleteEquipmentItemHandler,
  reorderEquipmentItemsHandler,
  renameEquipmentCategoryHandler,
  getSubDistributionItemsHandler,
  toggleSubDistributionItemHandler,
  batchToggleSubDistributionItemsHandler,
  verifyAndRegisterNewPmHandler,
  discoverEndpointPmsHandler,
  streamBoiler5SseHandler,
  getBoilerTrendHandler,
  getBoilerGasDistributionSummaryHandler,
  getBoilerSteamDistributionSummaryHandler,
  getGasFormulaConfigHandler,
  updateGasFormulaConfigHandler
} from "./config.controller";

export const configRouter = Router();

function attachQueryTokenToHeader(req: Request, _res: Response, next: NextFunction) {
  if (!req.headers.authorization && typeof req.query.token === "string" && req.query.token.trim()) {
    req.headers.authorization = `Bearer ${req.query.token.trim()}`;
  }
  next();
}

const configAdminRoles = [
  "admin",
  "senior_unit_head",
  "unit_head_utility",
  "unit_head_hvac",
  "unit_head"
];

const seniorUnitHeadOnlyRoles = [
  "admin",
  "superadmin",
  "developer",
  "senior_unit_head"
];

configRouter.get("/config/categories", authenticate, getCategoriesHandler);
configRouter.get("/config/machines", authenticate, getMachinesHandler);
configRouter.post("/config/machines", authenticate, authorize(configAdminRoles), createMachineHandler);
configRouter.patch("/config/machines/:id", authenticate, authorize(configAdminRoles), updateMachineHandler);
configRouter.delete("/config/machines/:id", authenticate, authorize(configAdminRoles), deleteMachineHandler);
configRouter.get("/config/thresholds/:machineId", authenticate, getThresholdsHandler);
configRouter.post("/config/thresholds", authenticate, authorize(configAdminRoles), upsertThresholdsHandler);
configRouter.post("/config/machines/:id/bind", authenticate, authorize(configAdminRoles), testBindingHandler);
configRouter.get("/config/utility", authenticate, getUtilityConfigHandler);
configRouter.post("/config/utility", authenticate, authorize(configAdminRoles), updateUtilityConfigHandler);
configRouter.get("/config/pid-thresholds", authenticate, getPidThresholdsHandler);
configRouter.post("/config/pid-thresholds", authenticate, authorize(configAdminRoles), updatePidThresholdsHandler);
configRouter.get("/config/rh-task-rules", authenticate, getRhTaskRulesHandler);
configRouter.post("/config/rh-task-rules", authenticate, authorize(configAdminRoles), updateRhTaskRulesHandler);
configRouter.get("/config/rh-tasks", authenticate, getRhTasksHandler);
configRouter.post("/config/rh-tasks/:id/complete", authenticate, completeRhTaskHandler);
configRouter.get("/config/sensor-rules", authenticate, getSensorRulesHandler);
configRouter.post("/config/sensor-rules", authenticate, authorize(configAdminRoles), updateSensorRulesHandler);
configRouter.get("/config/rh-baselines", authenticate, getRhBaselinesHandler);

// API Sources management
configRouter.get("/config/api-sources", authenticate, getApiSourcesHandler);
configRouter.post("/config/api-sources", authenticate, authorize(configAdminRoles), createApiSourceHandler);
configRouter.patch("/config/api-sources/:id", authenticate, authorize(configAdminRoles), updateApiSourceHandler);
configRouter.delete("/config/api-sources/:id", authenticate, authorize(configAdminRoles), deleteApiSourceHandler);
configRouter.post("/config/api-sources/test", authenticate, testApiSourceHandler);
configRouter.get("/config/boiler5/stream", attachQueryTokenToHeader, authenticate, streamBoiler5SseHandler);
configRouter.get("/config/boiler/trend", authenticate, getBoilerTrendHandler);
configRouter.get("/config/boiler/distribution-summary", authenticate, getBoilerGasDistributionSummaryHandler);
configRouter.get("/config/boiler/steam-distribution-summary", authenticate, getBoilerSteamDistributionSummaryHandler);
configRouter.get("/config/gas-formula", authenticate, getGasFormulaConfigHandler);
configRouter.post("/config/gas-formula", authenticate, updateGasFormulaConfigHandler);
configRouter.get("/config/api-sources-map", authenticate, getApiSourcesMapHandler);
configRouter.post("/config/api-sources-map", authenticate, authorize(configAdminRoles), upsertApiSourcesMapHandler);

// Electricity config management (restricted to Senior Unit Head & Admin)
configRouter.get("/config/electricity", authenticate, getElectricityConfigHandler);
configRouter.get("/config/electricity/pm-registry", authenticate, getPmRegistryHandler);
configRouter.get("/config/electricity/available-pms", authenticate, getAvailablePowerMetersHandler);
configRouter.post("/config/electricity", authenticate, authorize(seniorUnitHeadOnlyRoles), upsertElectricityConfigHandler);
configRouter.post("/config/electricity/toggle", authenticate, authorize(seniorUnitHeadOnlyRoles), toggleElectricityPmHandler);
configRouter.post("/config/electricity/batch-toggle", authenticate, authorize(seniorUnitHeadOnlyRoles), batchToggleElectricityPmHandler);
configRouter.delete("/config/electricity/:id", authenticate, authorize(seniorUnitHeadOnlyRoles), deleteElectricityConfigHandler);

// Equipment Display Items (Konsumsi Per-Equipment) management
configRouter.get("/config/electricity/equipment-items", authenticate, getEquipmentItemsHandler);
configRouter.post("/config/electricity/equipment-items", authenticate, authorize(seniorUnitHeadOnlyRoles), upsertEquipmentItemHandler);
configRouter.post("/config/electricity/equipment-items/toggle", authenticate, authorize(seniorUnitHeadOnlyRoles), toggleEquipmentItemHandler);
configRouter.post("/config/electricity/equipment-items/reorder", authenticate, authorize(seniorUnitHeadOnlyRoles), reorderEquipmentItemsHandler);
configRouter.post("/config/electricity/equipment-items/rename-category", authenticate, authorize(seniorUnitHeadOnlyRoles), renameEquipmentCategoryHandler);
configRouter.delete("/config/electricity/equipment-items/:configKey", authenticate, authorize(seniorUnitHeadOnlyRoles), deleteEquipmentItemHandler);
configRouter.get("/config/electricity/sub-distribution-items", authenticate, getSubDistributionItemsHandler);
configRouter.post("/config/electricity/sub-distribution-items/toggle", authenticate, authorize(seniorUnitHeadOnlyRoles), toggleSubDistributionItemHandler);
configRouter.post("/config/electricity/sub-distribution-items/batch-toggle", authenticate, authorize(seniorUnitHeadOnlyRoles), batchToggleSubDistributionItemsHandler);
configRouter.get("/config/electricity/discover-endpoint-pms", authenticate, discoverEndpointPmsHandler);
configRouter.post("/config/electricity/verify-and-register-pm", authenticate, authorize(seniorUnitHeadOnlyRoles), verifyAndRegisterNewPmHandler);
