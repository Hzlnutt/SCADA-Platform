import { createServer } from "http";
import { env } from "../config/env.config";
import { logger } from "../config/logger.config";
import { ensureMongoCollections } from "../database/setup";
import { ensurePostgresTables } from "../database/postgres";
import { createApp } from "./app";
import { startScheduler } from "./scheduler";
import { startRawWaterPoller } from "../services/raw-water.service";
import { initEquipmentRunHoursTracker } from "../modules/telemetry/running-hours.service";
import { initMachineProcessDurationTracker } from "../modules/telemetry/process-duration.service";
import { initWaterPm293RunHoursTracker } from "../services/water-pm293.service";
import { createSocketServer } from "./socket";
import { startDummyGenerator } from "../services/dummy.generator";

const app = createApp();
const httpServer = createServer(app);

createSocketServer(httpServer);

const start = async () => {
  await ensureMongoCollections();
  await ensurePostgresTables();
  await initEquipmentRunHoursTracker();
  await initMachineProcessDurationTracker();
  void initWaterPm293RunHoursTracker();
  startScheduler();
  startRawWaterPoller();
  if (env.dummyMode) {
    startDummyGenerator();
  }

  httpServer.listen(env.port, "0.0.0.0", () => {
    logger.info({ port: env.port, host: "0.0.0.0" }, "backend listening");
  });
};

start().catch((err) => {
  logger.error({ err }, "backend startup failed");
  process.exit(1);
});
