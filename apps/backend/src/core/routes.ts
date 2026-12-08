import { Express, Router } from "express";
import { alarmRouter } from "../modules/alarms";
import { analyticsRouter } from "../modules/analytics";
import { authRouter } from "../modules/auth";
import { devicesRouter } from "../modules/devices";
import { telemetryRouter } from "../modules/telemetry";
import { historianRouter } from "../modules/historian";
import { operationsRouter } from "../modules/operations";
import { reportsRouter } from "../modules/reports";
import { thresholdsRouter } from "../modules/thresholds";
import { usersRouter } from "../modules/users";
import { configRouter } from "../modules/config";
import { auditRouter } from "../modules/audit";
import { warehouseRouter } from "../modules/warehouse";
import { pmHealthRouter } from "../modules/pm-health";
import { currencyRouter } from "../modules/currency";
import { waterRouter } from "../modules/water";
import { bigDataRouter } from "../modules/big-data";
import { mockScadaRouter } from "../modules/mock-scada/mock-scada.routes";
import { getMongoDb } from "../database/mongo";
import { getPostgresPool } from "../database/postgres";

export const registerRoutes = (app: Express) => {
  const router = Router();

  // Ultra-lightweight zero-DB ping endpoint for real-time Topbar network signal & latency indicator
  router.get("/ping", (_req, res) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.status(200).json({ ok: true, ts: Date.now() });
  });

  router.get("/health", async (_req, res) => {
    const mongoStatus: Record<string, any> = { connected: false };
    const pgStatus: Record<string, any> = { connected: false };
    
    try {
      const db = getMongoDb();
      await db.command({ ping: 1 });
      mongoStatus.connected = true;
      
      const latestMongo = await db.collection("telemetry_raw")
        .find({ "meta.deviceId": "Cubicle_PLN_PM8000" })
        .sort({ ts: -1 })
        .limit(5)
        .toArray();
      mongoStatus.latestPoints = latestMongo;
    } catch (err: any) {
      mongoStatus.error = err.message;
    }
    
    try {
      const pool = getPostgresPool();
      const client = await pool.connect();
      pgStatus.connected = true;
      
      const pgRes = await client.query("SELECT COUNT(*)::int AS count FROM electric_pln_telemetry");
      pgStatus.recordCount = pgRes.rows[0]?.count ?? 0;
      
      const columnsRes = await client.query(`
        SELECT column_name, data_type 
        FROM information_schema.columns 
        WHERE table_name = 'electric_pln_telemetry'
      `);
      pgStatus.columns = columnsRes.rows;

      const latestPg = await client.query("SELECT * FROM electric_pln_telemetry ORDER BY t_stamp DESC LIMIT 1");
      pgStatus.latestRow = latestPg.rows[0] ?? null;
      
      client.release();
    } catch (err: any) {
      pgStatus.error = err.message;
    }
    
    res.json({
      status: mongoStatus.connected && pgStatus.connected ? "healthy" : "degraded",
      timestamp: new Date().toISOString(),
      postgresConfig: {
        host: process.env.POSTGRES_HOST || "localhost",
        port: process.env.POSTGRES_PORT || "5432",
        user: process.env.POSTGRES_USER || "test_user",
        database: process.env.POSTGRES_DB || "scada_test"
      },
      mongo: mongoStatus,
      postgres: pgStatus
    });
  });

  router.use(telemetryRouter);
  router.use(historianRouter);
  router.use(alarmRouter);
  router.use(devicesRouter);
  router.use(analyticsRouter);
  router.use(reportsRouter);
  router.use(operationsRouter);
  router.use(thresholdsRouter);
  router.use(authRouter);
  router.use(usersRouter);
  router.use(configRouter);
  router.use(auditRouter);
  router.use(warehouseRouter);
  router.use(pmHealthRouter);
  router.use(currencyRouter);
  router.use(waterRouter);
  router.use(bigDataRouter);

  app.use("/api/v1", router);
  if (process.env.NODE_ENV !== "production" && process.env.ENABLE_MOCK_SCADA === "true") {
    app.use(mockScadaRouter);
  }
};
