import { NextFunction, Request, Response } from "express";
import { getMongoDb } from "../../database/mongo";
import { getPostgresPool } from "../../database/postgres";
import {
  MACHINE_CATEGORIES_COLLECTION,
  MACHINE_CONFIGS_COLLECTION,
  MACHINE_THRESHOLDS_COLLECTION,
  GLOBAL_CONFIG_COLLECTION,
  API_SOURCES_COLLECTION
} from "../../database/collections";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getSocketServer } from "../../services/socket.manager";
import { recordAudit, getClientIp } from "../../services/audit.service";
import {
  refreshDynamicCustomPmSources,
  getWorkingBaseUrl,
  latestRawApiData,
  getLatestBoiler5Live
} from "../../core/scheduler";
import {
  ensureDynamicPmCatalogLoaded,
  normalizePmId as normalizeRegistryPmId,
  PM_CATALOG,
  resolvePmMeta
} from "../pm-health/pm-health.catalog";
import {
  computeGasCorrectionFactor,
  computeGasKFactor,
  computeGasMmbtu,
  computeGasMmbtuPerVb,
  GAS_PB_BAR,
  GAS_TB_C,
  GAS_K_COEFF,
  GAS_M3_TO_SCF,
  DEFAULT_GAS_GHV
} from "../../utils/gasFormula";

// Zod schemas for validation
const machinePayloadSchema = z.object({
  id: z.string(),
  name: z.string(),
  categoryId: z.string(),
  area: z.string(),
  status: z.enum(["active", "inactive"]),
  apiBindings: z.record(z.string()),
  analysisConfig: z.object({
    trendWindow: z.number().default(24),
    samplingRate: z.number().default(5),
    enabledAnalytics: z.array(z.string()).default(["trend"])
  })
});

const thresholdPayloadSchema = z.object({
  machineId: z.string(),
  thresholds: z.array(
    z.object({
      parameter: z.string(),
      warningHigh: z.number(),
      alarmHigh: z.number(),
      warningLow: z.number(),
      alarmLow: z.number()
    })
  )
});

export const getCategoriesHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getMongoDb();
    if (!db || typeof db.collection !== "function") {
      res.json({ data: [] });
      return;
    }
    const categories = await db.collection(MACHINE_CATEGORIES_COLLECTION).find().toArray();
    res.json({ data: categories });
  } catch (err) {
    next(err);
  }
};

export const getMachinesHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getMongoDb();
    if (!db || typeof db.collection !== "function") {
      res.json({ data: [] });
      return;
    }
    const status = req.query.status as string;
    const filter = status ? { status } : {};
    const machines = await db.collection(MACHINE_CONFIGS_COLLECTION).find(filter).toArray();
    res.json({ data: machines });
  } catch (err) {
    next(err);
  }
};

export const createMachineHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getMongoDb();
    const parsed = machinePayloadSchema.parse(req.body);

    const existing = await db.collection(MACHINE_CONFIGS_COLLECTION).findOne({ id: parsed.id });
    if (existing) {
      return res.status(400).json({ message: `Machine with id ${parsed.id} already exists.` });
    }

    const doc = {
      ...parsed,
      createdAt: new Date(),
      updatedAt: new Date()
    };

    await db.collection(MACHINE_CONFIGS_COLLECTION).insertOne(doc);

    // Record audit trail
    await recordAudit({
      actorId: req.user?.name || req.user?.id || "anonymous",
      action: "create_machine",
      resourceType: "machine",
      resourceId: parsed.id,
      ip: getClientIp(req),
      meta: {
        name: parsed.name,
        area: parsed.area,
        status: parsed.status,
        apiBindings: parsed.apiBindings
      }
    });

    res.status(201).json({ data: doc });
  } catch (err) {
    next(err);
  }
};

export const updateMachineHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getMongoDb();
    const { id } = req.params;
    const parsed = machinePayloadSchema.partial().parse(req.body);

    const beforeDoc = await db.collection(MACHINE_CONFIGS_COLLECTION).findOne({ id });
    if (!beforeDoc) {
      return res.status(404).json({ message: "Machine not found" });
    }

    const result = await db.collection(MACHINE_CONFIGS_COLLECTION).findOneAndUpdate(
      { id },
      {
        $set: {
          ...parsed,
          updatedAt: new Date()
        }
      },
      { returnDocument: "after" }
    );

    // Record audit trail
    await recordAudit({
      actorId: req.user?.name || req.user?.id || "anonymous",
      action: "update_machine",
      resourceType: "machine",
      resourceId: id,
      ip: getClientIp(req),
      meta: {
        before: {
          name: beforeDoc.name,
          area: beforeDoc.area,
          status: beforeDoc.status,
          apiBindings: beforeDoc.apiBindings
        },
        after: parsed
      }
    });

    res.json({ data: result });
  } catch (err) {
    next(err);
  }
};

export const deleteMachineHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getMongoDb();
    const { id } = req.params;

    const existing = await db.collection(MACHINE_CONFIGS_COLLECTION).findOne({ id });

    // Hard-delete config, thresholds, etc.
    await db.collection(MACHINE_CONFIGS_COLLECTION).deleteOne({ id });
    await db.collection(MACHINE_THRESHOLDS_COLLECTION).deleteMany({ machineId: id });

    // Record audit trail
    await recordAudit({
      actorId: req.user?.name || req.user?.id || "anonymous",
      action: "delete_machine",
      resourceType: "machine",
      resourceId: id,
      ip: getClientIp(req),
      meta: {
        deletedMachine: existing ? { name: existing.name, area: existing.area } : null
      }
    });

    res.json({ message: "Machine configuration deleted successfully" });
  } catch (err) {
    next(err);
  }
};

export const getThresholdsHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getMongoDb();
    const { machineId } = req.params;
    const thresholds = await db.collection(MACHINE_THRESHOLDS_COLLECTION).find({ machineId }).toArray();
    res.json({ data: thresholds });
  } catch (err) {
    next(err);
  }
};

export const upsertThresholdsHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getMongoDb();
    const parsed = thresholdPayloadSchema.parse(req.body);

    const beforeThresholds = await db.collection(MACHINE_THRESHOLDS_COLLECTION).find({ machineId: parsed.machineId }).toArray();

    for (const t of parsed.thresholds) {
      await db.collection(MACHINE_THRESHOLDS_COLLECTION).updateOne(
        { machineId: parsed.machineId, parameter: t.parameter },
        {
          $set: {
            warningHigh: t.warningHigh,
            alarmHigh: t.alarmHigh,
            warningLow: t.warningLow,
            alarmLow: t.alarmLow,
            updatedAt: new Date()
          }
        },
        { upsert: true }
      );
    }

    // Record audit trail
    await recordAudit({
      actorId: req.user?.name || req.user?.id || "anonymous",
      action: "update_thresholds",
      resourceType: "machine_threshold",
      resourceId: parsed.machineId,
      ip: getClientIp(req),
      meta: {
        before: beforeThresholds.map((t: any) => ({
          parameter: t.parameter,
          warningHigh: t.warningHigh,
          alarmHigh: t.alarmHigh,
          warningLow: t.warningLow,
          alarmLow: t.alarmLow
        })),
        after: parsed.thresholds
      }
    });

    res.json({ message: "Thresholds configured successfully", count: parsed.thresholds.length });
  } catch (err) {
    next(err);
  }
};

export const testBindingHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getMongoDb();
    const { id } = req.params;

    const machine = await db.collection(MACHINE_CONFIGS_COLLECTION).findOne({ id });
    if (!machine) {
      return res.status(404).json({ message: "Machine not found" });
    }

    // Dynamic test: check bindings map and return connection results
    const results: Record<string, string> = {};
    if (machine.apiBindings) {
      for (const [param, tagId] of Object.entries(machine.apiBindings)) {
        if (!tagId) {
          results[param] = "unbound";
          continue;
        }
        // Simulated PLC tag check
        results[param] = "connected";
      }
    }

    res.json({ machineId: id, results });
  } catch (err) {
    next(err);
  }
};

const waterTierSchema = z.object({
  maxVolume: z.number().nullable(),
  rate: z.number()
});

const ghvHistoryItemSchema = z.object({
  month: z.string(),
  ghvBtuScf: z.number().positive(),
  updatedAt: z.string(),
  updatedBy: z.string().optional(),
  note: z.string().optional()
});

const gasConfigSchema = z.object({
  pricePerSm3: z.number().nonnegative(),
  usdPerMmbtu: z.number().nonnegative(),
  ghvBtuScf: z.number().positive().optional(),
  ghvMonth: z.string().optional(),
  ghvUpdatedAt: z.string().optional(),
  ghvUpdatedBy: z.string().optional(),
  ghvNote: z.string().optional(),
  ghvHistory: z.array(ghvHistoryItemSchema).optional()
});

const gasCategorySchema = z.object({
  id: z.string(),
  name: z.string(),
  val: z.number(),
  enabled: z.boolean()
});

const waterConfigSchema = z.object({
  taxRate: z.number(),
  ar: z.number(),
  tiers: z.array(waterTierSchema)
});

const electricityTariffSchema = z.object({
  validFrom: z.string().regex(/^\d{4}-\d{2}$/, "Must be YYYY-MM format"),
  wbpRate: z.number().nonnegative(),
  lwbpRate: z.number().nonnegative()
});

const utilityConfigSchema = z.object({
  wbpRate: z.number().nonnegative(),
  lwbpRate: z.number().nonnegative(),
  pvRate: z.number().nonnegative().optional(),
  waterConfig: waterConfigSchema.optional(),
  electricityTariffs: z.array(electricityTariffSchema).optional(),
  gasConfig: gasConfigSchema.optional(),
  gasCategories: z.array(gasCategorySchema).optional()
});

export const defaultWaterConfig = {
  taxRate: 0.20,
  ar: 0.18,
  tiers: [
    { maxVolume: 50, rate: 5900 },
    { maxVolume: 500, rate: 6600 },
    { maxVolume: 1000, rate: 7550 },
    { maxVolume: 2500, rate: 9050 },
    { maxVolume: null, rate: 11300 }
  ]
};

export const defaultElectricityTariffs = [
  { validFrom: "2026-01", wbpRate: 1553.67, lwbpRate: 1035.78 }
];

export const defaultGasConfig = {
  pricePerSm3: 11000,
  usdPerMmbtu: 9.5,
  ghvBtuScf: DEFAULT_GAS_GHV, // 1030.9822 BTU/SCF (PT. Pertagas Niaga)
  ghvMonth: "",
  ghvUpdatedAt: "",
  ghvUpdatedBy: "System Default (PT. Pertagas Niaga)",
  ghvNote: "Nilai default sertifikat PT. Pertagas Niaga / PT. Pertamina Gas",
  ghvHistory: [] as {
    month: string;
    ghvBtuScf: number;
    updatedAt: string;
    updatedBy?: string;
    note?: string;
  }[]
};

export const defaultGasCategories = [
  { id: "boiler", name: "Boiler System", val: 22000, enabled: true },
  { id: "genset", name: "Genset Caterpillar", val: 1600, enabled: true },
  { id: "aux", name: "Auxiliary Supply", val: 800, enabled: true }
];

export const getUtilityConfigHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const pool = getPostgresPool();
    const pgRes = await pool.query("SELECT value FROM global_configs WHERE key = 'utility' LIMIT 1");
    const config = pgRes.rows.length > 0 ? pgRes.rows[0].value : null;
    if (config) {
      res.json({
        data: {
          wbpRate: config.wbpRate ?? 1553.67,
          lwbpRate: config.lwbpRate ?? 1035.78,
          pvRate: (typeof config.pvRate === "number" && config.pvRate > 0) ? config.pvRate : 549,
          waterConfig: config.waterConfig || defaultWaterConfig,
          electricityTariffs: config.electricityTariffs || [
            { validFrom: "2026-01", wbpRate: config.wbpRate || 1553.67, lwbpRate: config.lwbpRate || 1035.78 }
          ],
          gasConfig: { ...defaultGasConfig, ...(config.gasConfig || {}) },
          gasCategories: config.gasCategories || defaultGasCategories
        }
      });
    } else {
      res.json({
        data: {
          wbpRate: 1553.67,
          lwbpRate: 1035.78,
          pvRate: 549,
          waterConfig: defaultWaterConfig,
          electricityTariffs: defaultElectricityTariffs,
          gasConfig: defaultGasConfig,
          gasCategories: defaultGasCategories
        }
      });
    }
  } catch (err) {
    next(err);
  }
};

export const updateUtilityConfigHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const pool = getPostgresPool();
    const parsed = utilityConfigSchema.parse(req.body);

    const beforeRes = await pool.query("SELECT value FROM global_configs WHERE key = 'utility' LIMIT 1");
    const beforeDoc = beforeRes.rows.length > 0 ? beforeRes.rows[0].value : null;
    const oldWbpRate = beforeDoc ? beforeDoc.wbpRate : 1553.67;
    const oldLwbpRate = beforeDoc ? beforeDoc.lwbpRate : 1035.78;
    const oldPvRate = beforeDoc ? (beforeDoc.pvRate ?? 549) : 549;
    const oldWaterConfig = beforeDoc?.waterConfig || defaultWaterConfig;
    const oldElectricityTariffs = beforeDoc?.electricityTariffs || [
      { validFrom: "2026-01", wbpRate: oldWbpRate, lwbpRate: oldLwbpRate }
    ];
    const oldGasConfig = { ...defaultGasConfig, ...(beforeDoc?.gasConfig || {}) };
    const oldGasCategories = beforeDoc?.gasCategories || defaultGasCategories;

    // Determine latest rates for top-level backward compatibility
    let wbpRate = parsed.wbpRate;
    let lwbpRate = parsed.lwbpRate;
    const pvRate = parsed.pvRate !== undefined ? parsed.pvRate : oldPvRate;
    const tariffs = parsed.electricityTariffs || [];
    if (tariffs.length > 0) {
      const sorted = [...tariffs].sort((a, b) => b.validFrom.localeCompare(a.validFrom));
      wbpRate = sorted[0].wbpRate;
      lwbpRate = sorted[0].lwbpRate;
    }

    const mergedGasConfig = parsed.gasConfig
      ? {
          ...oldGasConfig,
          ...parsed.gasConfig,
          ghvBtuScf:
            typeof parsed.gasConfig.ghvBtuScf === "number" && parsed.gasConfig.ghvBtuScf > 0
              ? parsed.gasConfig.ghvBtuScf
              : oldGasConfig.ghvBtuScf
        }
      : oldGasConfig;

    const doc = {
      wbpRate,
      lwbpRate,
      pvRate,
      waterConfig: parsed.waterConfig || oldWaterConfig,
      electricityTariffs: tariffs.length > 0 ? tariffs : oldElectricityTariffs,
      gasConfig: mergedGasConfig,
      gasCategories: parsed.gasCategories || oldGasCategories
    };

    await pool.query(`
      INSERT INTO global_configs (key, value, updated_at)
      VALUES ('utility', $1, NOW())
      ON CONFLICT (key) DO UPDATE SET
        value = EXCLUDED.value,
        updated_at = NOW()
    `, [JSON.stringify(doc)]);

    const io = getSocketServer();
    if (io) {
      io.emit("config:update", { key: "utility", ...doc });
    }


    // Record audit trail
    await recordAudit({
      actorId: req.user?.name || req.user?.id || "anonymous",
      action: "update_utility_config",
      resourceType: "utility_config",
      resourceId: "utility",
      ip: getClientIp(req),
      meta: {
        before: { wbpRate: oldWbpRate, lwbpRate: oldLwbpRate, waterConfig: oldWaterConfig, electricityTariffs: oldElectricityTariffs, gasConfig: oldGasConfig },
        after: { wbpRate: doc.wbpRate, lwbpRate: doc.lwbpRate, waterConfig: doc.waterConfig, electricityTariffs: doc.electricityTariffs, gasConfig: doc.gasConfig }
      }
    });

    res.json({ data: doc });
  } catch (err) {
    next(err);
  }
};

// ── Dedicated Gas Formula & Monthly GHV Config Endpoints (ONLY GHV is editable; PB/TB/K/35.3147 are FIXED) ──
const updateGasGhvSchema = z.object({
  ghvBtuScf: z
    .number()
    .min(500, "GHV minimal 500 BTU/SCF")
    .max(2000, "GHV maksimal 2000 BTU/SCF"),
  ghvMonth: z
    .string()
    .regex(/^\d{4}-\d{2}$/, "Format bulan harus YYYY-MM")
    .optional(),
  note: z.string().max(240).optional()
});

const getWibCurrentMonth = () => {
  const nowWib = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const y = nowWib.getUTCFullYear();
  const m = String(nowWib.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
};

const buildGasFormulaPayload = (storedGasConfig: any) => {
  const merged = { ...defaultGasConfig, ...(storedGasConfig || {}) };
  const ghvBtuScf =
    typeof merged.ghvBtuScf === "number" && Number.isFinite(merged.ghvBtuScf) && merged.ghvBtuScf > 0
      ? Number(merged.ghvBtuScf.toFixed(4))
      : DEFAULT_GAS_GHV;
  const live = getLatestBoiler5Live();
  const liveP = live && live.online ? live.pressureGas : null;
  const liveT = live && live.online ? live.tempGas : null;
  const liveK = liveP !== null ? computeGasKFactor(liveP) : null;
  const liveFactor = liveP !== null ? computeGasCorrectionFactor(liveP, liveT) : null;

  return {
    ghvBtuScf,
    ghvMonth: merged.ghvMonth || getWibCurrentMonth(),
    ghvUpdatedAt: merged.ghvUpdatedAt || "",
    ghvUpdatedBy: merged.ghvUpdatedBy || defaultGasConfig.ghvUpdatedBy,
    ghvNote: merged.ghvNote || defaultGasConfig.ghvNote,
    ghvHistory: Array.isArray(merged.ghvHistory) ? merged.ghvHistory : [],
    mmbtuPerVb: Number(computeGasMmbtuPerVb(ghvBtuScf).toFixed(8)),
    fixedConstants: {
      pbBar: GAS_PB_BAR,
      tbC: GAS_TB_C,
      kCoeff: GAS_K_COEFF,
      kFormula: "1.005 (Konstan)",
      m3ToScf: GAS_M3_TO_SCF,
      defaultGhvBtuScf: DEFAULT_GAS_GHV
    },
    livePlc: {
      online: Boolean(live?.online),
      pressureGasBar: liveP,
      tempGasC: liveT,
      kFactor: liveK,
      correctionFactor: liveFactor,
      boiler4FlowNm3h: live?.online ? live.boiler4GasRateNm3h : null,
      boiler5FlowNm3h: live?.online ? live.gasFlowRateNm3h : null
    }
  };
};

export const getGasFormulaConfigHandler = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const pool = getPostgresPool();
    const pgRes = await pool.query("SELECT value FROM global_configs WHERE key = 'utility' LIMIT 1");
    const config = pgRes.rows.length > 0 ? pgRes.rows[0].value : null;
    res.setHeader("Cache-Control", "no-store");
    res.json({ data: buildGasFormulaPayload(config?.gasConfig) });
  } catch (err) {
    next(err);
  }
};

export const updateGasFormulaConfigHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const pool = getPostgresPool();
    const parsed = updateGasGhvSchema.parse(req.body);
    const nextGhv = Number(parsed.ghvBtuScf.toFixed(4));
    const nextMonth = parsed.ghvMonth || getWibCurrentMonth();
    const nextNote = (parsed.note ?? "").trim();
    const actor = req.user?.name || req.user?.id || "User";
    const updatedAt = new Date().toISOString();

    const beforeRes = await pool.query("SELECT value FROM global_configs WHERE key = 'utility' LIMIT 1");
    const beforeDoc = beforeRes.rows.length > 0 ? beforeRes.rows[0].value : {};
    const oldGasConfig = { ...defaultGasConfig, ...(beforeDoc?.gasConfig || {}) };
    const prevHistory = Array.isArray(oldGasConfig.ghvHistory) ? oldGasConfig.ghvHistory : [];

    const newEntry = {
      month: nextMonth,
      ghvBtuScf: nextGhv,
      updatedAt,
      updatedBy: actor,
      note: nextNote || `Update GHV periode ${nextMonth}`
    };
    const nextHistory = [newEntry, ...prevHistory].slice(0, 36);

    const updatedGasConfig = {
      ...oldGasConfig,
      ghvBtuScf: nextGhv,
      ghvMonth: nextMonth,
      ghvUpdatedAt: updatedAt,
      ghvUpdatedBy: actor,
      ghvNote: newEntry.note,
      ghvHistory: nextHistory
    };

    const nextDoc = {
      wbpRate: beforeDoc?.wbpRate ?? 1553.67,
      lwbpRate: beforeDoc?.lwbpRate ?? 1035.78,
      pvRate: beforeDoc?.pvRate ?? 549,
      waterConfig: beforeDoc?.waterConfig || defaultWaterConfig,
      electricityTariffs: beforeDoc?.electricityTariffs || defaultElectricityTariffs,
      gasConfig: updatedGasConfig,
      gasCategories: beforeDoc?.gasCategories || defaultGasCategories
    };

    await pool.query(
      `
        INSERT INTO global_configs (key, value, updated_at)
        VALUES ('utility', $1, NOW())
        ON CONFLICT (key) DO UPDATE SET
          value = EXCLUDED.value,
          updated_at = NOW()
      `,
      [JSON.stringify(nextDoc)]
    );

    const payload = buildGasFormulaPayload(updatedGasConfig);
    const io = getSocketServer();
    if (io) {
      io.emit("config:update", { key: "utility", ...nextDoc });
      io.emit("gas:config_update", payload);
    }

    await recordAudit({
      actorId: actor,
      action: "update_gas_ghv",
      resourceType: "gas_formula_config",
      resourceId: "gas_ghv",
      ip: getClientIp(req),
      meta: {
        before: { ghvBtuScf: oldGasConfig.ghvBtuScf, ghvMonth: oldGasConfig.ghvMonth },
        after: { ghvBtuScf: nextGhv, ghvMonth: nextMonth, note: newEntry.note }
      }
    });

    res.json({ success: true, data: payload });
  } catch (err) {
    next(err);
  }
};


const defaultPidThresholds = {
  basin_lvl: { warning: 75, alarm: 70 },
  supply_temp: { warning: 28, alarm: 30 },
  return_temp: { warning: 38, alarm: 40 },
  pressure: { warning: 1.5, alarm: 2.0 },
  st3_return_temp: { warning: 35, alarm: 40 },
  chemical_357_lvl: { warning: 75, alarm: 70 },
  chemical_327_lvl: { warning: 75, alarm: 70 }
};

export const getPidThresholdsHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getMongoDb();
    const config = await db.collection(GLOBAL_CONFIG_COLLECTION).findOne({ key: "pid_thresholds" });
    if (config) {
      const { _id, key, updatedAt, ...thresholds } = config;
      res.json({ data: thresholds });
    } else {
      res.json({ data: defaultPidThresholds });
    }
  } catch (err) {
    next(err);
  }
};

export const updatePidThresholdsHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getMongoDb();
    const doc = {
      key: "pid_thresholds",
      ...req.body,
      updatedAt: new Date()
    };
    
    await db.collection(GLOBAL_CONFIG_COLLECTION).updateOne(
      { key: "pid_thresholds" },
      { $set: doc },
      { upsert: true }
    );
    
    const io = getSocketServer();
    if (io) {
      io.emit("config:pid-thresholds:update", doc);
    }
    
    res.json({ success: true, data: req.body });
  } catch (err) {
    next(err);
  }
};

export const defaultRhTaskRules = [
  {
    itemKey: "FAN",
    displayName: "Motor Fan (FAN-1..3)",
    rules: [
      { targetHours: 500, warningHours: 168, tasks: ["Check V-Belt Tension", "Visual Inspection"] },
      { targetHours: 1000, warningHours: 168, tasks: ["Clean Fan Blades"] }
    ]
  },
  {
    itemKey: "MTR",
    displayName: "Motor Sirkulasi (MTR-1..9)",
    rules: [
      { targetHours: 500, warningHours: 168, tasks: ["Strainer Inspection", "Pump Bearing Lubrication"] },
      { targetHours: 1000, warningHours: 168, tasks: ["Seal/Bearing Inspection"] }
    ]
  },
  {
    itemKey: "Dosing Pump",
    displayName: "Dosing Pump (DP-1..2)",
    rules: [
      { targetHours: 500, warningHours: 168, tasks: ["Strainer Inspection"] }
    ]
  },
  {
    itemKey: "Strainer",
    displayName: "Strainer (Strainer 1..9)",
    rules: [
      { targetHours: 200, warningHours: 168, tasks: ["Check Cleanliness"] },
      { targetHours: 600, warningHours: 168, tasks: ["Clean Filter Element"] }
    ]
  },
  {
    itemKey: "Cooling Tower",
    displayName: "Cooling Tower (CT 1..3)",
    rules: [
      { targetHours: 600, warningHours: 168, tasks: ["Basin Debris Clean", "Float Valve Inspection"] }
    ]
  },
  {
    itemKey: "Cooling Tank",
    displayName: "Cooling Tank",
    rules: [
      { targetHours: 1000, warningHours: 168, tasks: ["Basin Sediment Cleaning", "Flushing & Corrosion Inspect"] }
    ]
  },
  {
    itemKey: "Panel",
    displayName: "Panel",
    rules: [
      { targetHours: 1000, warningHours: 168, tasks: ["Inverter Cleaning", "Wiring Inspection"] }
    ]
  }
];

export const defaultHvacRhTaskRules = [
  {
    itemKey: "AHU-FAN",
    displayName: "Supply / Exhaust Fan",
    rules: [
      { targetHours: 500, warningHours: 168, tasks: ["Check V-Belt Tension", "Visual & Vibration Inspection"] },
      { targetHours: 1000, warningHours: 168, tasks: ["Bearing Lubrication", "Clean Fan Impeller"] }
    ]
  },
  {
    itemKey: "PRE-FILTER",
    displayName: "Pre-Filter AHU",
    rules: [
      { targetHours: 250, warningHours: 72, tasks: ["Differential Pressure Check"] },
      { targetHours: 720, warningHours: 168, tasks: ["Wash & Replace Pre-Filter Element"] }
    ]
  },
  {
    itemKey: "MED-FILTER",
    displayName: "Medium Filter AHU",
    rules: [
      { targetHours: 1000, warningHours: 168, tasks: ["Inspect Filter Integrity & Dust Accumulation"] },
      { targetHours: 2000, warningHours: 240, tasks: ["Replace Medium Filter Bag"] }
    ]
  },
  {
    itemKey: "HEPA-FILTER",
    displayName: "HEPA Filter Cleanroom",
    rules: [
      { targetHours: 2000, warningHours: 240, tasks: ["Integrity Test & Velocity Measurement (SOP-QC)"] },
      { targetHours: 4000, warningHours: 360, tasks: ["HEPA Filter Terminal Replacement"] }
    ]
  },
  {
    itemKey: "COOL-COIL",
    displayName: "Cooling Coil & Chilled Water",
    rules: [
      { targetHours: 1000, warningHours: 168, tasks: ["Inspect & Comb Aluminum Fins", "Modulating Valve Actuator Check"] }
    ]
  },
  {
    itemKey: "HEAT-COIL",
    displayName: "Heating Coil (Heater)",
    rules: [
      { targetHours: 1000, warningHours: 168, tasks: ["Heater Element Resistance & Contact Inspection"] }
    ]
  },
  {
    itemKey: "HUMIDIFIER",
    displayName: "Humidifier System",
    rules: [
      { targetHours: 500, warningHours: 168, tasks: ["Clean Steam Cylinder & Scale Inspection"] },
      { targetHours: 1000, warningHours: 168, tasks: ["Electrode Descaling & RO Water Inlet Check"] }
    ]
  },
  {
    itemKey: "DRAIN-TRAP",
    displayName: "Condensate Drain Trap",
    rules: [
      { targetHours: 350, warningHours: 72, tasks: ["Flush Drain Trap & Clean U-Bend Sediment"] }
    ]
  }
];

export const isHvacUnit = (unitId?: string | null): boolean => {
  if (!unitId) return false;
  const lower = unitId.toLowerCase();
  return lower.startsWith("ahu-") || lower.startsWith("hvac-") || lower.startsWith("oac-");
};

export const isUtilityUnit = (unitId?: string | null): boolean => {
  if (!unitId) return false;
  return !isHvacUnit(unitId);
};

export const getRhTaskRulesHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const pool = getPostgresPool();
    const result = await pool.query("SELECT value FROM global_configs WHERE key = $1", ["rh_task_rules"]);
    
    let rules = defaultRhTaskRules;
    
    if (result.rows.length > 0) {
      const dbValue = result.rows[0].value;
      const hasOldKeys = Array.isArray(dbValue) && dbValue.some(item => 
        item.itemKey.includes("-") || 
        item.itemKey.includes("Pump 1") || 
        item.itemKey.includes("Strainer 1")
      );
      if (!hasOldKeys && Array.isArray(dbValue) && dbValue.length === 7) {
        rules = dbValue;
      } else {
        await pool.query(
          `INSERT INTO global_configs (key, value, updated_at) 
           VALUES ($1, $2, CURRENT_TIMESTAMP) 
           ON CONFLICT (key) 
           DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
          ["rh_task_rules", JSON.stringify(defaultRhTaskRules)]
        );
      }
    } else {
      await pool.query(
        `INSERT INTO global_configs (key, value, updated_at) 
         VALUES ($1, $2, CURRENT_TIMESTAMP) 
         ON CONFLICT (key) 
         DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
        ["rh_task_rules", JSON.stringify(defaultRhTaskRules)]
      );
    }
    
    res.json({ data: rules });
  } catch (err) {
    next(err);
  }
};

export const updateRhTaskRulesHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const pool = getPostgresPool();
    const rules = req.body;
    
    const beforeRes = await pool.query(
      "SELECT value FROM global_configs WHERE key = $1",
      ["rh_task_rules"]
    );
    const before = beforeRes.rows[0]?.value || null;
    
    await pool.query(
      `INSERT INTO global_configs (key, value, updated_at) 
       VALUES ($1, $2, CURRENT_TIMESTAMP) 
       ON CONFLICT (key) 
       DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
      ["rh_task_rules", JSON.stringify(rules)]
    );
    
    const io = getSocketServer();
    if (io) {
      io.emit("config:rh-task-rules:update", { key: "rh_task_rules", rules });
    }

    // Record audit trail only if changed
    const isRhRulesEqual = JSON.stringify(before) === JSON.stringify(rules);
    if (!isRhRulesEqual) {
      await recordAudit({
        actorId: req.user?.name || req.user?.id || "anonymous",
        action: "update_rh_task_rules",
        resourceType: "rh_task_rules",
        resourceId: "cooling-water-1",
        ip: getClientIp(req),
        meta: {
          before,
          after: rules
        }
      });
    }
    
    res.json({ success: true, data: rules });
  } catch (err) {
    next(err);
  }
};

export const getSensorRulesHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const pool = getPostgresPool();
    const unitId = req.query.unitId as string;
    if (!unitId) {
      return res.status(400).json({ error: "Missing unitId query parameter" });
    }
    const result = await pool.query(
      `SELECT tag_key, tag_name, low_limit, baseline, high_limit, unit, enable_alert, suppress_alert, direction 
       FROM sensor_rules 
       WHERE unit_id = $1`,
      [unitId]
    );

    const rows = result.rows.map((row) => ({
      tagKey: row.tag_key,
      tagName: row.tag_name,
      lowLimit: row.low_limit !== null ? parseFloat(row.low_limit) : null,
      baseline: row.baseline !== null ? parseFloat(row.baseline) : null,
      highLimit: row.high_limit !== null ? parseFloat(row.high_limit) : null,
      unit: row.unit,
      enableAlert: row.enable_alert,
      suppressAlert: row.suppress_alert,
      direction: row.direction
    }));

    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
};

export const updateSensorRulesHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const pool = getPostgresPool();
    const { unitId, rules } = req.body;
    if (!unitId || !Array.isArray(rules)) {
      return res.status(400).json({ error: "Missing unitId or rules array in body" });
    }

    // Fetch old configuration for audit trail
    const beforeRulesRes = await pool.query(
      `SELECT tag_key, tag_name, low_limit, baseline, high_limit, unit, enable_alert, suppress_alert, direction 
       FROM sensor_rules 
       WHERE unit_id = $1`,
      [unitId]
    );
    const beforeRules = beforeRulesRes.rows.map(row => ({
      tagKey: row.tag_key,
      tagName: row.tag_name,
      lowLimit: row.low_limit !== null ? parseFloat(row.low_limit) : null,
      baseline: row.baseline !== null ? parseFloat(row.baseline) : null,
      highLimit: row.high_limit !== null ? parseFloat(row.high_limit) : null,
      unit: row.unit,
      enableAlert: row.enable_alert,
      suppressAlert: row.suppress_alert,
      direction: row.direction
    }));

    await pool.query("BEGIN");
    await pool.query("DELETE FROM sensor_rules WHERE unit_id = $1", [unitId]);

    for (const rule of rules) {
      await pool.query(
        `INSERT INTO sensor_rules (unit_id, tag_key, tag_name, low_limit, baseline, high_limit, unit, enable_alert, suppress_alert, direction)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          unitId,
          rule.tagKey,
          rule.tagName,
          rule.lowLimit !== undefined && rule.lowLimit !== null && rule.lowLimit !== "" ? parseFloat(rule.lowLimit) : null,
          rule.baseline !== undefined && rule.baseline !== null && rule.baseline !== "" ? parseFloat(rule.baseline) : null,
          rule.highLimit !== undefined && rule.highLimit !== null && rule.highLimit !== "" ? parseFloat(rule.highLimit) : null,
          rule.unit,
          rule.enableAlert ?? true,
          rule.suppressAlert ?? false,
          rule.direction ?? "above"
        ]
      );
    }
    await pool.query("COMMIT");
    // Record audit trail only if changed
    const normalizedRules = rules.map((rule: any) => ({
      tagKey: rule.tagKey,
      tagName: rule.tagName,
      lowLimit: rule.lowLimit !== undefined && rule.lowLimit !== null && rule.lowLimit !== "" ? parseFloat(rule.lowLimit) : null,
      baseline: rule.baseline !== undefined && rule.baseline !== null && rule.baseline !== "" ? parseFloat(rule.baseline) : null,
      highLimit: rule.highLimit !== undefined && rule.highLimit !== null && rule.highLimit !== "" ? parseFloat(rule.highLimit) : null,
      unit: rule.unit || null,
      enableAlert: rule.enableAlert ?? true,
      suppressAlert: rule.suppressAlert ?? false,
      direction: rule.direction ?? "above"
    }));

    const isRulesEqual = JSON.stringify(beforeRules) === JSON.stringify(normalizedRules);
    if (!isRulesEqual) {
      await recordAudit({
        actorId: req.user?.name || req.user?.id || "anonymous",
        action: "update_sensor_rules",
        resourceType: "sensor_rules",
        resourceId: unitId,
        ip: getClientIp(req),
        meta: {
          before: beforeRules,
          after: normalizedRules
        }
      });
    }

    res.json({ success: true });
  } catch (err) {
    const pool = getPostgresPool();
    try {
      await pool.query("ROLLBACK");
    } catch (e) {}
    next(err);
  }
};

export const getRhBaselinesHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const pool = getPostgresPool();
    const unitId = req.query.unitId as string;
    let query = "SELECT motor_key, target_hours, task_name, baseline_hours FROM running_hours_baselines";
    let params: any[] = [];
    if (unitId) {
      query += " WHERE unit_id = $1";
      params.push(unitId);
    }
    const result = await pool.query(query, params);
    
    const rows = result.rows.map(r => ({
      motorKey: r.motor_key,
      targetHours: r.target_hours,
      taskName: r.task_name,
      baselineHours: parseFloat(r.baseline_hours)
    }));
    
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
};

export const getRhTasksHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const pool = getPostgresPool();

    // 1. Fetch current running hours for ALL components from database
    const rhRes = await pool.query("SELECT tag_id, total_running_hours FROM equipment_running_hours");
    const runningHoursMap = rhRes.rows.reduce((acc, row) => {
      acc[row.tag_id] = parseFloat(row.total_running_hours);
      return acc;
    }, {} as Record<string, number>);

    // 2. Fetch the active task rules templates from global_configs (expanded to 28 components)
    const ruleRes = await pool.query("SELECT value FROM global_configs WHERE key = $1", ["rh_task_rules"]);
    let rules = defaultRhTaskRules;
    if (ruleRes.rows.length > 0 && Array.isArray(ruleRes.rows[0].value)) {
      rules = ruleRes.rows[0].value;
    }

    const GENERIC_TO_SPECIFIC_MAP: Record<string, string[]> = {
      "FAN": ["FAN-1", "FAN-2", "FAN-3"],
      "MTR": ["MTR-1", "MTR-2", "MTR-3", "MTR-4", "MTR-5", "MTR-6", "MTR-7", "MTR-8", "MTR-9"],
      "Dosing Pump": ["Dosing Pump 1", "Dosing Pump 2"],
      "Strainer": ["Strainer 1", "Strainer 2", "Strainer 3", "Strainer 4", "Strainer 5", "Strainer 6", "Strainer 7", "Strainer 8", "Strainer 9"],
      "Cooling Tower": ["CT 1", "CT 2", "CT 3"],
      "Cooling Tank": ["Cooling Tank"],
      "Panel": ["Panel"]
    };

    const MOTOR_KEY_TO_TAG_ID: Record<string, string> = {
      "FAN-1": "cooling-water/fan_status_1",
      "FAN-2": "cooling-water/fan_status_2",
      "FAN-3": "cooling-water/fan_status_3",
      "MTR-1": "cooling-water/motor_status_1",
      "MTR-2": "cooling-water/motor_status_2",
      "MTR-3": "cooling-water/motor_status_3",
      "MTR-4": "cooling-water/eq_status_du03",
      "MTR-5": "cooling-water/eq_status_bp03",
      "MTR-6": "cooling-water/eq_status_prep03",
      "MTR-7": "cooling-water/eq_status_st03",
      "MTR-8": "cooling-water/eq_status_washing",
      "MTR-9": "cooling-water/eq_status_minilab",
      "Dosing Pump 1": "cooling-water/dosing_pump_1",
      "Dosing Pump 2": "cooling-water/dosing_pump_2",
      "Strainer 1": "cooling-water/strainer_1",
      "Strainer 2": "cooling-water/strainer_2",
      "Strainer 3": "cooling-water/strainer_3",
      "Strainer 4": "cooling-water/strainer_4",
      "Strainer 5": "cooling-water/strainer_5",
      "Strainer 6": "cooling-water/strainer_6",
      "Strainer 7": "cooling-water/strainer_7",
      "Strainer 8": "cooling-water/strainer_8",
      "Strainer 9": "cooling-water/strainer_9",
      "CT 1": "cooling-water/ct_1",
      "CT 2": "cooling-water/ct_2",
      "CT 3": "cooling-water/ct_3",
      "Cooling Tank": "cooling-water/cooling_tank",
      "Panel": "cooling-water/panel"
    };

    // 3. Fetch all current baselines
    const baselineRes = await pool.query("SELECT unit_id, motor_key, target_hours, task_name, baseline_hours FROM running_hours_baselines");
    const baselineMap = baselineRes.rows.reduce((acc, row) => {
      const key = `${row.unit_id}_${row.motor_key}_${row.target_hours}_${row.task_name}`;
      acc[key] = parseFloat(row.baseline_hours);
      return acc;
    }, {} as Record<string, number>);

    // 4. We evaluate for all 3 machines: 'cooling-water-1', 'cooling-water-2', 'cooling-water-3'
    const coolingUnits = ["cooling-water-1", "cooling-water-2", "cooling-water-3"];
    
    // Fetch all existing tasks to avoid queries in the loop
    const taskRes = await pool.query("SELECT unit_id, motor_key, target_hours, task_name, trigger_base_hours, status FROM running_hours_tasks");
    const existingTasksMap = taskRes.rows.reduce((acc, row) => {
      const key = `${row.unit_id}_${row.motor_key}_${row.target_hours}_${row.task_name}_${row.trigger_base_hours}`;
      acc[key] = row.status;
      return acc;
    }, {} as Record<string, string>);

    for (const unitId of coolingUnits) {
      for (const config of rules) {
        const specKeys = GENERIC_TO_SPECIFIC_MAP[config.itemKey] || [config.itemKey];
        for (const specKey of specKeys) {
          const tagId = MOTOR_KEY_TO_TAG_ID[specKey];
          const actualRh = runningHoursMap[tagId] || 0.0;
          
          for (const rule of config.rules) {
            const warningBuffer = typeof rule.warningHours === "number" ? rule.warningHours : 168;
            for (const task of rule.tasks) {
              if (!task || !task.trim()) continue;
              const taskClean = task.trim();
              
              const baselineKey = `${unitId}_${specKey}_${rule.targetHours}_${taskClean}`;
              const baseline = baselineMap[baselineKey] || 0.0;
              
              // Evaluate triggers relative to baseline
              const warningThreshold = baseline + rule.targetHours - warningBuffer;
              const isTriggered = actualRh >= warningThreshold;
              
              if (isTriggered) {
                const taskKey = `${unitId}_${specKey}_${rule.targetHours}_${taskClean}_${baseline}`;
                const currentStatus = existingTasksMap[taskKey];
                
                let targetStatus: "open" | "overdue" = "open";
                if (actualRh >= baseline + rule.targetHours) {
                  targetStatus = "overdue";
                }
                
                if (!currentStatus) {
                  // Insert new active task
                  await pool.query(
                    `INSERT INTO running_hours_tasks (unit_id, motor_key, target_hours, warning_hours, task_name, status, trigger_base_hours, actual_hours_at_trigger)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
                    [unitId, specKey, rule.targetHours, warningBuffer, taskClean, targetStatus, baseline, actualRh]
                  );
                } else if (currentStatus !== "close" && currentStatus !== targetStatus) {
                  // Update active task status if it changed from open to overdue
                  await pool.query(
                    `UPDATE running_hours_tasks 
                     SET status = $1 
                     WHERE unit_id = $2 AND motor_key = $3 AND target_hours = $4 AND task_name = $5 AND trigger_base_hours = $6`,
                    [targetStatus, unitId, specKey, rule.targetHours, taskClean, baseline]
                  );
                }
              }
            }
          }
        }
      }
    }

    // 4b. Evaluate HVAC units: 'ahu-01', 'ahu-02', 'ahu-03'
    const hvacUnits = ["ahu-01", "ahu-02", "ahu-03"];
    const HVAC_DEFAULT_HOURS: Record<string, number> = {
      "AHU-FAN": 1250,
      "PRE-FILTER": 730,
      "MED-FILTER": 1050,
      "HEPA-FILTER": 2100,
      "COOL-COIL": 1020,
      "HEAT-COIL": 1050,
      "HUMIDIFIER": 520,
      "DRAIN-TRAP": 360
    };

    for (const unitId of hvacUnits) {
      for (const config of defaultHvacRhTaskRules) {
        const specKey = config.itemKey;
        const tagId = `hvac/${unitId}/${specKey.toLowerCase()}`;
        const actualRh = runningHoursMap[tagId] ?? (HVAC_DEFAULT_HOURS[specKey] || 500);

        for (const rule of config.rules) {
          const warningBuffer = typeof rule.warningHours === "number" ? rule.warningHours : 168;
          for (const task of rule.tasks) {
            if (!task || !task.trim()) continue;
            const taskClean = task.trim();

            const baselineKey = `${unitId}_${specKey}_${rule.targetHours}_${taskClean}`;
            const baseline = baselineMap[baselineKey] || 0.0;

            const warningThreshold = baseline + rule.targetHours - warningBuffer;
            const isTriggered = actualRh >= warningThreshold;

            if (isTriggered) {
              const taskKey = `${unitId}_${specKey}_${rule.targetHours}_${taskClean}_${baseline}`;
              const currentStatus = existingTasksMap[taskKey];

              let targetStatus: "open" | "overdue" = "open";
              if (actualRh >= baseline + rule.targetHours) {
                targetStatus = "overdue";
              }

              if (!currentStatus) {
                await pool.query(
                  `INSERT INTO running_hours_tasks (unit_id, motor_key, target_hours, warning_hours, task_name, status, trigger_base_hours, actual_hours_at_trigger)
                   VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
                  [unitId, specKey, rule.targetHours, warningBuffer, taskClean, targetStatus, baseline, actualRh]
                );
              } else if (currentStatus !== "close" && currentStatus !== targetStatus) {
                await pool.query(
                  `UPDATE running_hours_tasks 
                   SET status = $1 
                   WHERE unit_id = $2 AND motor_key = $3 AND target_hours = $4 AND task_name = $5 AND trigger_base_hours = $6`,
                  [targetStatus, unitId, specKey, rule.targetHours, taskClean, baseline]
                );
              }
            }
          }
        }
      }
    }

    // 5. Query tasks using filters
    const { status, unitId, motorKey, startDate, endDate, domain } = req.query;
    const userRole = req.user?.role;
    
    // Date Range filters default: This month
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
    
    const filterStart = startDate ? new Date(startDate as string) : startOfMonth;
    const filterEnd = endDate ? new Date((endDate as string) + " 23:59:59") : endOfMonth;

    let queryStr = `
      SELECT id, unit_id, motor_key, target_hours, warning_hours, task_name, status, trigger_base_hours, actual_hours_at_trigger, completed_at, completion_status, completed_by, created_at
      FROM running_hours_tasks
      WHERE created_at >= $1 AND created_at <= $2
    `;
    const queryParams: any[] = [filterStart, filterEnd];
    
    let paramCounter = 3;

    if (status && status !== "all") {
      queryStr += ` AND status = $${paramCounter++}`;
      queryParams.push(status);
    }
    if (unitId && unitId !== "all") {
      queryStr += ` AND unit_id = $${paramCounter++}`;
      queryParams.push(unitId);
    }
    if (motorKey && motorKey !== "all") {
      queryStr += ` AND motor_key = $${paramCounter++}`;
      queryParams.push(motorKey);
    }

    // Strict role-based domain scoping: no cross handling
    if (userRole === "operator_utility" || domain === "utility") {
      queryStr += ` AND (unit_id NOT LIKE 'ahu-%' AND unit_id NOT LIKE 'hvac-%' AND unit_id NOT LIKE 'oac-%')`;
    } else if (userRole === "operator_hvac" || domain === "hvac") {
      queryStr += ` AND (unit_id LIKE 'ahu-%' OR unit_id LIKE 'hvac-%' OR unit_id LIKE 'oac-%')`;
    }

    queryStr += ` ORDER BY CASE WHEN status = 'overdue' THEN 1 WHEN status = 'open' THEN 2 ELSE 3 END, created_at DESC`;

    const finalRes = await pool.query(queryStr, queryParams);
    
    res.json({ data: finalRes.rows });
  } catch (err) {
    next(err);
  }
};

export const completeRhTaskHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const pool = getPostgresPool();
    const { id } = req.params;

    // Fetch the task first
    const taskRes = await pool.query("SELECT * FROM running_hours_tasks WHERE id = $1", [id]);
    if (taskRes.rows.length === 0) {
      res.status(404).json({ error: "Task not found" });
      return;
    }
    const task = taskRes.rows[0];

    if (task.status === "close") {
      res.status(400).json({ error: "Task already closed" });
      return;
    }

    // Role boundary check: strict no cross-handling
    const userRole = req.user?.role;
    const isTaskHvac = isHvacUnit(task.unit_id);
    const isTaskUtility = isUtilityUnit(task.unit_id);

    if (userRole === "operator_utility" && isTaskHvac) {
      res.status(403).json({
        error: "Akses Ditolak: Operator Utility tidak diizinkan menyelesaikan tugas pemeliharaan HVAC."
      });
      return;
    }

    if (userRole === "operator_hvac" && isTaskUtility) {
      res.status(403).json({
        error: "Akses Ditolak: Operator HVAC tidak diizinkan menyelesaikan tugas pemeliharaan Utility."
      });
      return;
    }

    const MOTOR_KEY_TO_TAG_ID: Record<string, string> = {
      "FAN-1": "cooling-water/fan_status_1",
      "FAN-2": "cooling-water/fan_status_2",
      "FAN-3": "cooling-water/fan_status_3",
      "MTR-1": "cooling-water/motor_status_1",
      "MTR-2": "cooling-water/motor_status_2",
      "MTR-3": "cooling-water/motor_status_3",
      "MTR-4": "cooling-water/eq_status_du03",
      "MTR-5": "cooling-water/eq_status_bp03",
      "MTR-6": "cooling-water/eq_status_prep03",
      "MTR-7": "cooling-water/eq_status_st03",
      "MTR-8": "cooling-water/eq_status_washing",
      "MTR-9": "cooling-water/eq_status_minilab",
      "Dosing Pump 1": "cooling-water/dosing_pump_1",
      "Dosing Pump 2": "cooling-water/dosing_pump_2",
      "Strainer 1": "cooling-water/strainer_1",
      "Strainer 2": "cooling-water/strainer_2",
      "Strainer 3": "cooling-water/strainer_3",
      "Strainer 4": "cooling-water/strainer_4",
      "Strainer 5": "cooling-water/strainer_5",
      "Strainer 6": "cooling-water/strainer_6",
      "Strainer 7": "cooling-water/strainer_7",
      "Strainer 8": "cooling-water/strainer_8",
      "Strainer 9": "cooling-water/strainer_9",
      "CT 1": "cooling-water/ct_1",
      "CT 2": "cooling-water/ct_2",
      "CT 3": "cooling-water/ct_3",
      "Cooling Tank": "cooling-water/cooling_tank",
      "Panel": "cooling-water/panel"
    };

    // Get current actual running hours for the motorKey
    const tagId = MOTOR_KEY_TO_TAG_ID[task.motor_key];
    let actualRh = 0.0;
    if (tagId) {
      const rhRes = await pool.query("SELECT total_running_hours FROM equipment_running_hours WHERE tag_id = $1", [tagId]);
      if (rhRes.rows.length > 0) {
        actualRh = parseFloat(rhRes.rows[0].total_running_hours);
      }
    }
    if (actualRh === 0.0) {
      actualRh = task.actual_hours_at_trigger || task.target_hours;
    }

    // Determine completion status: On Time vs Overdue
    const limit = parseFloat(task.trigger_base_hours) + parseFloat(task.target_hours);
    const completionStatus = actualRh >= limit ? "Overdue" : "On Time";

    // Update status to close
    const completedBy = req.user?.name || req.user?.id || "anonymous";
    await pool.query(
      `UPDATE running_hours_tasks 
       SET status = 'close', completed_at = CURRENT_TIMESTAMP, completion_status = $1, completed_by = $2
       WHERE id = $3`,
      [completionStatus, completedBy, id]
    );

    // Save baseline
    await pool.query(
      `INSERT INTO running_hours_baselines (unit_id, motor_key, target_hours, task_name, baseline_hours)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (unit_id, motor_key, target_hours, task_name)
       DO UPDATE SET baseline_hours = EXCLUDED.baseline_hours`,
      [task.unit_id, task.motor_key, task.target_hours, task.task_name, actualRh]
    );

    // Record audit trail
    await recordAudit({
      actorId: req.user?.name || req.user?.id || "anonymous",
      action: "complete_maintenance_task",
      resourceType: "maintenance_task",
      resourceId: task.unit_id,
      ip: getClientIp(req),
      meta: {
        taskName: task.task_name,
        motorKey: task.motor_key,
        targetHours: task.target_hours,
        completionStatus,
        completedAt: new Date()
      }
    });

    res.json({ success: true });
  } catch (err) {
    next(err);
  }
};

// ═══════════════════════════════════════════════
// API SOURCES MANAGEMENT
// ═══════════════════════════════════════════════

export const getApiSourcesHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const unitId = req.query.unitId as string | undefined;
    try {
      const pool = getPostgresPool();
      const queryStr = unitId
        ? `SELECT id as _id, unit_id as "unitId", name, url, method, headers, polling_interval_ms as "pollingIntervalMs", selected_fields as "selectedFields", enabled, mode, last_tested_at as "lastTestedAt", last_test_status as "lastTestStatus", created_at as "createdAt", updated_at as "updatedAt" FROM api_sources WHERE unit_id = $1 ORDER BY id DESC`
        : `SELECT id as _id, unit_id as "unitId", name, url, method, headers, polling_interval_ms as "pollingIntervalMs", selected_fields as "selectedFields", enabled, mode, last_tested_at as "lastTestedAt", last_test_status as "lastTestStatus", created_at as "createdAt", updated_at as "updatedAt" FROM api_sources ORDER BY id DESC`;
      const values = unitId ? [unitId] : [];
      const pgRes = await pool.query(queryStr, values);
      res.json({ data: pgRes.rows });
      return;
    } catch (pgErr) {
      console.warn("PostgreSQL query failed for API sources, falling back to Mongo:", pgErr);
    }

    const db = getMongoDb();
    const filter = unitId ? { unitId } : {};
    const sources = await db.collection(API_SOURCES_COLLECTION).find(filter).sort({ createdAt: -1 }).toArray();
    res.json({ data: sources });
  } catch (err) {
    next(err);
  }
};

export const createApiSourceHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { name, url, method, headers, pollingIntervalMs, selectedFields, enabled, unitId, mode } = req.body;

    if (!name || !url || !unitId) {
      res.status(400).json({ error: "name, url, and unitId are required" });
      return;
    }

    const sourceObj = {
      name: name || "Unnamed API",
      url,
      unitId,
      method: method || "GET",
      headers: headers || {},
      pollingIntervalMs: pollingIntervalMs || 2000,
      selectedFields: selectedFields || [],
      enabled: enabled ?? false,
      mode: mode || "test"
    };

    try {
      const pool = getPostgresPool();
      const pgRes = await pool.query(
        `INSERT INTO api_sources (unit_id, name, url, method, headers, polling_interval_ms, selected_fields, enabled, mode)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id as _id, unit_id as "unitId", name, url, method, headers, polling_interval_ms as "pollingIntervalMs", selected_fields as "selectedFields", enabled, mode, created_at as "createdAt", updated_at as "updatedAt"`,
        [
          sourceObj.unitId,
          sourceObj.name,
          sourceObj.url,
          sourceObj.method,
          JSON.stringify(sourceObj.headers),
          sourceObj.pollingIntervalMs,
          JSON.stringify(sourceObj.selectedFields),
          sourceObj.enabled,
          sourceObj.mode
        ]
      );

      res.json({ data: pgRes.rows[0] });
      return;
    } catch (pgErr) {
      console.warn("PostgreSQL insert failed for API sources, falling back to Mongo:", pgErr);
    }

    const db = getMongoDb();
    const doc = {
      ...sourceObj,
      lastTestedAt: null,
      lastTestStatus: null,
      createdAt: new Date(),
      updatedAt: new Date()
    };

    const result = await db.collection(API_SOURCES_COLLECTION).insertOne(doc);
    res.json({ data: { ...doc, _id: result.insertedId } });
  } catch (err) {
    next(err);
  }
};

export const updateApiSourceHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const updates = { ...req.body };
    delete updates._id;

    if (!isNaN(Number(id))) {
      try {
        const pool = getPostgresPool();
        const pgRes = await pool.query(
          `UPDATE api_sources 
           SET name = COALESCE($1, name),
               url = COALESCE($2, url),
               method = COALESCE($3, method),
               headers = COALESCE($4, headers),
               polling_interval_ms = COALESCE($5, polling_interval_ms),
               selected_fields = COALESCE($6, selected_fields),
               enabled = COALESCE($7, enabled),
               mode = COALESCE($8, mode),
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $9
           RETURNING id as _id, unit_id as "unitId", name, url, method, headers, polling_interval_ms as "pollingIntervalMs", selected_fields as "selectedFields", enabled, mode, created_at as "createdAt", updated_at as "updatedAt"`,
          [
            updates.name || null,
            updates.url || null,
            updates.method || null,
            updates.headers ? JSON.stringify(updates.headers) : null,
            updates.pollingIntervalMs || null,
            updates.selectedFields ? JSON.stringify(updates.selectedFields) : null,
            updates.enabled !== undefined ? updates.enabled : null,
            updates.mode || null,
            Number(id)
          ]
        );

        if (pgRes.rowCount && pgRes.rowCount > 0) {
          res.json({ data: pgRes.rows[0] });
          return;
        }
      } catch (pgErr) {
        console.warn("PostgreSQL update failed for API sources, falling back to Mongo:", pgErr);
      }
    }

    const db = getMongoDb();
    const mongoResult = await db.collection(API_SOURCES_COLLECTION).findOneAndUpdate(
      { _id: new ObjectId(id) },
      { $set: { ...updates, updatedAt: new Date() } },
      { returnDocument: "after" }
    );

    if (!mongoResult) {
      res.status(404).json({ error: "API source not found" });
      return;
    }

    res.json({ data: mongoResult });
  } catch (err) {
    next(err);
  }
};

export const deleteApiSourceHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;

    if (!isNaN(Number(id))) {
      try {
        const pool = getPostgresPool();
        await pool.query(`DELETE FROM api_sources WHERE id = $1`, [Number(id)]);
        res.json({ success: true });
        return;
      } catch (pgErr) {
        console.warn("PostgreSQL delete failed for API sources, falling back to Mongo:", pgErr);
      }
    }

    const db = getMongoDb();
    await db.collection(API_SOURCES_COLLECTION).deleteOne({ _id: new ObjectId(id) });
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
};

// In-memory cache for API proxy requests to eliminate duplicate outbound calls and CPU overload
const apiProxyCache = new Map<string, { data: any; status: number; success: boolean; error?: string; ts: number }>();

export const testApiSourceHandler = async (req: Request, res: Response, next: NextFunction) => {
  let targetUrl: string = "";
  let reqMethod: string = "GET";
  try {
    let { url, method, headers: customHeaders } = req.body;

    if (!url) {
      res.status(400).json({ error: "url is required" });
      return;
    }

    const CORE_ENDPOINT_URLS: Record<string, string> = {
      "electric_pln": "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_pln",
      "electric_wf1": "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_wf1",
      "electric_wf2": "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_wf2",
      "electric_plts": "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_plts",
      "electric_ew21": "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_ew21",
      "electric_ew22": "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_ew22",
      "electric_ew23": "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_ew23",
      "hvac_retain_plc1": "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/hvac_retain_plc1",
      "hvac_retain_plc2_2": "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/hvac_retain_plc2_2",
      "hvac_retain_plc2_3": "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/hvac_retain_plc2_3",
      "boiler_gas_consumption": "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/boiler"
    };

    if (typeof url === "string" && CORE_ENDPOINT_URLS[url.trim()]) {
      url = CORE_ENDPOINT_URLS[url.trim()];
    }

    if (typeof url !== "string" || (!url.startsWith("http://") && !url.startsWith("https://"))) {
      res.status(400).json({ success: false, error: "Invalid URL protocol: Must start with http:// or https://" });
      return;
    }

    targetUrl = url;
    reqMethod = (method || "GET").toUpperCase();
    const now = Date.now();

    // 1. If request matches a known core endpoint and we already have fresh live data in scheduler, return it immediately (<1ms)
    const cleanUrl = String(url).toLowerCase();
    for (const [key, rawObj] of Object.entries(latestRawApiData)) {
      if (cleanUrl.includes(key) && rawObj?.data && Date.now() - rawObj.ts < 4000) {
        res.json({
          success: true,
          status: 200,
          data: rawObj.data
        });
        return;
      }
    }

    // Cache GET requests for 1000ms so multiple components or tabs sharing the same URL don't flood the server with HTTP fetches
    if (reqMethod === "GET") {
      const cached = apiProxyCache.get(url);
      if (cached && now - cached.ts < 1000) {
        res.json({
          success: cached.success,
          status: cached.status,
          data: cached.data,
          error: cached.error
        });
        return;
      }
    }

    const workingBase = getWorkingBaseUrl();
    const candidateUrls = [url];
    if (url.includes("10.3.164.3:8088")) {
      candidateUrls.push(url.replace("10.3.164.3:8088", "10.3.161.3:8088"));
    } else if (url.includes("10.3.161.3:8088")) {
      candidateUrls.push(url.replace("10.3.161.3:8088", "10.3.164.3:8088"));
    }
    if (workingBase) {
      const baseClean = workingBase.replace("http://", "").replace("https://", "");
      candidateUrls.sort((a, b) => {
        const aHas = a.includes(baseClean);
        const bHas = b.includes(baseClean);
        return aHas === bHas ? 0 : aHas ? -1 : 1;
      });
    }

    let data: any = null;
    let apiStatus = 200;
    let apiStatusText = "OK";
    let lastErr: any = null;

    for (const candUrl of candidateUrls) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 2500);

        const fetchOptions: RequestInit = {
          method: reqMethod,
          headers: {
            "Cache-Control": "no-cache",
            "Pragma": "no-cache",
            ...(customHeaders || {})
          },
          signal: controller.signal
        };

        const apiRes = await fetch(candUrl, fetchOptions);
        clearTimeout(timeoutId);

        if (apiRes.ok) {
          data = await apiRes.json();
          apiStatus = apiRes.status;
          apiStatusText = apiRes.statusText;
          break;
        } else {
          apiStatus = apiRes.status;
          apiStatusText = apiRes.statusText;
        }
      } catch (err: any) {
        lastErr = err;
      }
    }

    if (data !== null) {
      const result = {
        success: true,
        status: apiStatus,
        data,
        ts: now
      };
      if (reqMethod === "GET") apiProxyCache.set(url, result);
      res.json(result);
      return;
    }

    const result = {
      success: false,
      status: apiStatus || 0,
      statusText: apiStatusText,
      error: lastErr ? (lastErr.name === "AbortError" ? "Request timed out" : lastErr.message) : "Failed to fetch from candidate URLs",
      data: null,
      ts: now
    };
    if (reqMethod === "GET") apiProxyCache.set(url, result);
    res.json(result);
    return;
  } catch (err: any) {
    const result = {
      success: false,
      status: 0,
      error: err.name === "AbortError" ? "Request timed out" : err.message,
      data: null,
      ts: Date.now()
    };
    if (reqMethod === "GET" && targetUrl) apiProxyCache.set(targetUrl, result);
    res.json(result);
  }
};

// Sliding window of gasTotal samples (last 5 minutes) to compute live Nm³/h rate
const boiler5GasSamples: { ts: number; val: number }[] = [];
let boiler5SamplesSeeded = false;

const seedBoiler5GasSamplesFromDb = async () => {
  if (boiler5SamplesSeeded) return;
  boiler5SamplesSeeded = true;
  try {
    const pool = getPostgresPool();
    const res = await pool.query(`
      SELECT t_stamp, gas_total
      FROM boiler5_telemetry_minute
      WHERE gas_total IS NOT NULL
        AND t_stamp >= (NOW() AT TIME ZONE 'Asia/Jakarta') - INTERVAL '10 minutes'
      ORDER BY t_stamp ASC
      LIMIT 15
    `);
    for (const r of res.rows) {
      const ts = new Date(r.t_stamp).getTime();
      const val = Number(r.gas_total);
      if (!isNaN(ts) && !isNaN(val)) {
        boiler5GasSamples.push({ ts, val });
      }
    }
  } catch {
    // Table may not have historical rows yet
  }
};

const computeBoiler5GasFlowRateNm3h = (data: any, nowMs: number): number => {
  if (!data || typeof data !== "object") return 0;
  const currentVal =
    typeof data.gasTotal === "number" && !isNaN(data.gasTotal)
      ? data.gasTotal
      : null;

  if (currentVal !== null) {
    const last = boiler5GasSamples[boiler5GasSamples.length - 1];
    if (!last || last.val !== currentVal || nowMs - last.ts >= 10000) {
      boiler5GasSamples.push({ ts: nowMs, val: currentVal });
    }
  }

  // Prune samples older than 5 minutes
  while (boiler5GasSamples.length > 0 && nowMs - boiler5GasSamples[0].ts > 5 * 60 * 1000) {
    boiler5GasSamples.shift();
  }

  if (data.burnerTrouble === true) return 0;
  const isBurnerActive =
    data.burnerOn === true ||
    String(data.statusBurner || "").toLowerCase().includes("production");
  if (!isBurnerActive || currentVal === null) return 0;

  // Find earliest sample in window that is at least 5 seconds old (preferring one with val < currentVal)
  let ref = boiler5GasSamples.find((s) => nowMs - s.ts >= 5000 && s.val < currentVal);
  if (!ref) {
    ref = boiler5GasSamples.find((s) => nowMs - s.ts >= 5000);
  }
  if (!ref) return 0;

  const diff = currentVal - ref.val;
  const dtHours = (nowMs - ref.ts) / 3600000;
  if (diff <= 0 || dtHours <= 0) return 0;

  return Number((diff / dtHours).toFixed(1));
};

export const streamBoiler5SseHandler = async (req: Request, res: Response) => {
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();

  await seedBoiler5GasSamplesFromDb();

  let closed = false;

  const fetchBoiler5Payload = async (): Promise<any | null> => {
    const cached = latestRawApiData["boiler5"] || latestRawApiData["boiler5_gas_consumption"];
    if (cached?.data && Date.now() - cached.ts < 4000) {
      return cached.data;
    }

    const workingBase = getWorkingBaseUrl();
    const candidateUrls = [
      "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/boiler5",
      "http://10.3.161.3:8088/system/webdev/Utility_Dashboard/boiler5"
    ];
    if (workingBase) {
      const baseClean = workingBase.replace("http://", "").replace("https://", "");
      candidateUrls.sort((a, b) => {
        const aHas = a.includes(baseClean);
        const bHas = b.includes(baseClean);
        return aHas === bHas ? 0 : aHas ? -1 : 1;
      });
    }

    for (const candUrl of candidateUrls) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 2500);
        const apiRes = await fetch(candUrl, {
          method: "GET",
          headers: { "Cache-Control": "no-cache", "Pragma": "no-cache" },
          signal: controller.signal
        });
        clearTimeout(timeoutId);
        if (apiRes.ok) {
          const data = await apiRes.json();
          latestRawApiData["boiler5"] = { data, ts: Date.now() };
          latestRawApiData["boiler5_gas_consumption"] = { data, ts: Date.now() };
          return data;
        }
      } catch {
        // try next candidate
      }
    }
    return null;
  };

  const pushSnapshot = async () => {
    if (closed) return;
    try {
      const data = await fetchBoiler5Payload();
      if (closed) return;
      const nowMs = Date.now();
      const gasFlowRateNm3h = data ? computeBoiler5GasFlowRateNm3h(data, nowMs) : 0;
      const payload = {
        online: data !== null,
        ts: nowMs,
        gasFlowRateNm3h,
        data
      };
      res.write(`event: boiler5\ndata: ${JSON.stringify(payload)}\n\n`);
    } catch {
      if (!closed) {
        res.write(`event: boiler5\ndata: ${JSON.stringify({ online: false, ts: Date.now(), gasFlowRateNm3h: 0, data: null })}\n\n`);
      }
    }
  };

  res.write(`event: connected\ndata: ${JSON.stringify({ ts: Date.now(), endpoint: "boiler5_gas_consumption" })}\n\n`);
  void pushSnapshot();

  const streamInterval = setInterval(() => {
    void pushSnapshot();
  }, 1500);

  const pingInterval = setInterval(() => {
    if (closed) return;
    try {
      res.write(": ping\n\n");
    } catch {
      closed = true;
      clearInterval(streamInterval);
      clearInterval(pingInterval);
    }
  }, 15000);

  req.on("close", () => {
    closed = true;
    clearInterval(streamInterval);
    clearInterval(pingInterval);
  });
};

export const getBoilerTrendHandler = async (req: Request, res: Response) => {
  try {
    const rawRange = typeof req.query.range === "string" ? req.query.range.trim().toLowerCase() : "1h";
    const range = ["live", "1h", "6h", "24h", "7d"].includes(rawRange) ? rawRange : "1h";

    const nowMs = Date.now();
    const bucketMinutes =
      range === "live" ? 1 : range === "1h" ? 1 : range === "6h" ? 5 : range === "24h" ? 15 : 60;
    const bucketMs = bucketMinutes * 60 * 1000;
    const displayWindowMs =
      range === "live"
        ? 15 * 60 * 1000
        : range === "1h"
        ? 60 * 60 * 1000
        : range === "6h"
        ? 6 * 60 * 60 * 1000
        : range === "24h"
        ? 24 * 60 * 60 * 1000
        : 7 * 24 * 60 * 60 * 1000;

    // Fetch 2 extra buckets before display cutoff so the first displayed point has a previous totalizer reference
    // Use explicit WIB naive timestamp strings so UTC Linux servers NEVER shift t_stamp queries by 7 hours!
    const formatWibTs = (ms: number): string => {
      const w = new Date(ms + 7 * 3600_000);
      const p2 = (n: number) => String(n).padStart(2, "0");
      return `${w.getUTCFullYear()}-${p2(w.getUTCMonth() + 1)}-${p2(w.getUTCDate())} ${p2(w.getUTCHours())}:${p2(w.getUTCMinutes())}:${p2(w.getUTCSeconds())}`;
    };
    const parseWibTs = (tsStr: string): number =>
      new Date(String(tsStr).split(".")[0].replace(" ", "T") + "+07:00").getTime();

    const queryCutoffStr = formatWibTs(nowMs - displayWindowMs - bucketMs * 2);
    const displayCutoffMs = nowMs - displayWindowMs;

    const pool = getPostgresPool();

    interface RawBucket {
      ts: number;
      flow5: number | null;
      flow4: number | null;
      pGas: number | null;
      tGas: number | null;
      factor: number | null;
      steamFlowB5: number | null;
      pressSteamB5: number | null;
      steamFlowST4: number | null;
      steamFlowST5: number | null;
      steamFlowWT: number | null;
      steamFlowHotLoop: number | null;
      headerPressure: number | null;
      tempSteamB5: number | null;
      burnerTrouble: boolean;
    }

    const bucketsMap = new Map<number, RawBucket>();
    const toFiniteNum = (v: any): number | null =>
      v !== null && v !== undefined && v !== "" && !isNaN(Number(v)) ? Number(v) : null;

    if (range === "7d") {
      const dbRes = await pool.query(
        `
          SELECT
            to_char(date_trunc('hour', t_stamp), 'YYYY-MM-DD HH24:MI:SS') AS bucket_str,
            (ARRAY_AGG(flowmeter_gas ORDER BY t_stamp DESC) FILTER (WHERE flowmeter_gas IS NOT NULL))[1] AS flowmeter_gas,
            (ARRAY_AGG(flowmeter_gas_4 ORDER BY t_stamp DESC) FILTER (WHERE flowmeter_gas_4 IS NOT NULL))[1] AS flowmeter_gas_4,
            AVG(pressure_gas_5) AS pressure_gas_5,
            AVG(temp_gas_5) AS temp_gas_5,
            AVG(gas_correction_factor) AS gas_correction_factor,
            AVG(flow_steam_b5) AS flow_steam_b5,
            AVG(press_steam_b5) AS press_steam_b5,
            AVG(flow_st4) AS flow_st4,
            AVG(flow_st5) AS flow_st5,
            AVG(flow_wt) AS flow_wt,
            AVG(flow_hot_loop) AS flow_hot_loop,
            AVG(header_pressure) AS header_pressure,
            AVG(temp_steam_b5) AS temp_steam_b5,
            BOOL_AND(COALESCE(burner_trouble, false)) AS burner_trouble
          FROM (
            SELECT t_stamp, flowmeter_gas, flowmeter_gas_4, pressure_gas_5, temp_gas_5,
                   gas_correction_factor, flow_steam_b5, press_steam_b5,
                   flow_st4, flow_st5, flow_wt, flow_hot_loop, header_pressure, temp_steam_b5,
                   burner_trouble
            FROM boiler5_telemetry
            WHERE t_stamp >= $1::timestamp
            UNION ALL
            SELECT t_stamp, flowmeter_gas, flowmeter_gas_4, pressure_gas_5, temp_gas_5,
                   gas_correction_factor, flow_steam_b5, press_steam_b5,
                   flow_st4, flow_st5, flow_wt, flow_hot_loop, header_pressure, temp_steam_b5,
                   burner_trouble
            FROM boiler5_telemetry_minute
            WHERE t_stamp >= $1::timestamp
          ) combined
          GROUP BY date_trunc('hour', t_stamp)
          ORDER BY date_trunc('hour', t_stamp) ASC
        `,
        [queryCutoffStr]
      );

      for (const r of dbRes.rows) {
        const ts = parseWibTs(r.bucket_str);
        if (isNaN(ts)) continue;
        bucketsMap.set(ts, {
          ts,
          flow5: toFiniteNum(r.flowmeter_gas),
          flow4: toFiniteNum(r.flowmeter_gas_4),
          pGas: toFiniteNum(r.pressure_gas_5),
          tGas: toFiniteNum(r.temp_gas_5),
          factor: toFiniteNum(r.gas_correction_factor),
          steamFlowB5: toFiniteNum(r.flow_steam_b5),
          pressSteamB5: toFiniteNum(r.press_steam_b5),
          steamFlowST4: toFiniteNum(r.flow_st4),
          steamFlowST5: toFiniteNum(r.flow_st5),
          steamFlowWT: toFiniteNum(r.flow_wt),
          steamFlowHotLoop: toFiniteNum(r.flow_hot_loop),
          headerPressure: toFiniteNum(r.header_pressure),
          tempSteamB5: toFiniteNum(r.temp_steam_b5),
          burnerTrouble: Boolean(r.burner_trouble)
        });
      }
    } else {
      const dbRes = await pool.query(
        `
          SELECT
            to_char(t_stamp, 'YYYY-MM-DD HH24:MI:SS') AS t_stamp_str,
            flowmeter_gas,
            flowmeter_gas_4,
            pressure_gas_5,
            temp_gas_5,
            gas_correction_factor,
            flow_steam_b5,
            press_steam_b5,
            flow_st4,
            flow_st5,
            flow_wt,
            flow_hot_loop,
            header_pressure,
            temp_steam_b5,
            burner_trouble
          FROM boiler5_telemetry_minute
          WHERE t_stamp >= $1::timestamp
          ORDER BY t_stamp ASC
        `,
        [queryCutoffStr]
      );

      for (const r of dbRes.rows) {
        const rawTs = parseWibTs(r.t_stamp_str);
        if (isNaN(rawTs)) continue;
        const bTs = Math.floor(rawTs / bucketMs) * bucketMs;
        const f5 = toFiniteNum(r.flowmeter_gas);
        const f4 = toFiniteNum(r.flowmeter_gas_4);
        const pG = toFiniteNum(r.pressure_gas_5);
        const tG = toFiniteNum(r.temp_gas_5);
        const fac = toFiniteNum(r.gas_correction_factor);
        const sf = toFiniteNum(r.flow_steam_b5);
        const ps = toFiniteNum(r.press_steam_b5);
        const st4 = toFiniteNum(r.flow_st4);
        const st5 = toFiniteNum(r.flow_st5);
        const wt = toFiniteNum(r.flow_wt);
        const hl = toFiniteNum(r.flow_hot_loop);
        const hp = toFiniteNum(r.header_pressure);
        const tsB5 = toFiniteNum(r.temp_steam_b5);
        const bt = Boolean(r.burner_trouble);

        const existing = bucketsMap.get(bTs);
        if (!existing) {
          bucketsMap.set(bTs, {
            ts: bTs,
            flow5: f5,
            flow4: f4,
            pGas: pG,
            tGas: tG,
            factor: fac,
            steamFlowB5: sf,
            pressSteamB5: ps,
            steamFlowST4: st4,
            steamFlowST5: st5,
            steamFlowWT: wt,
            steamFlowHotLoop: hl,
            headerPressure: hp,
            tempSteamB5: tsB5,
            burnerTrouble: bt
          });
        } else {
          if (f5 !== null && (existing.flow5 === null || f5 > existing.flow5)) existing.flow5 = f5;
          if (f4 !== null && (existing.flow4 === null || f4 > existing.flow4)) existing.flow4 = f4;
          if (pG !== null) existing.pGas = pG;
          if (tG !== null) existing.tGas = tG;
          if (fac !== null) existing.factor = fac;
          if (sf !== null) existing.steamFlowB5 = sf;
          if (ps !== null) existing.pressSteamB5 = ps;
          if (st4 !== null) existing.steamFlowST4 = st4;
          if (st5 !== null) existing.steamFlowST5 = st5;
          if (wt !== null) existing.steamFlowWT = wt;
          if (hl !== null) existing.steamFlowHotLoop = hl;
          if (hp !== null) existing.headerPressure = hp;
          if (tsB5 !== null) existing.tempSteamB5 = tsB5;
          existing.burnerTrouble = bt;
        }
      }
    }

    const sortedBuckets = Array.from(bucketsMap.values()).sort((a, b) => a.ts - b.ts);
    const points: {
      ts: number;
      boiler5VbRate: number;
      boiler4VbRate: number;
      totalBoilerVbRate: number;
      pressureGas: number | null;
      tempGas: number | null;
      gasCorrectionFactor: number;
      steamFlowB5: number;
      pressSteamB5: number | null;
      steamFlowST4: number;
      steamFlowST5: number;
      steamFlowWT: number;
      steamFlowHotLoop: number;
      headerPressure: number | null;
      tempSteamB5: number | null;
    }[] = [];

    for (let i = 0; i < sortedBuckets.length; i++) {
      const curr = sortedBuckets[i];
      if (curr.ts < displayCutoffMs) continue;

      const factor =
        curr.pGas !== null
          ? computeGasCorrectionFactor(curr.pGas, curr.tGas)
          : curr.factor !== null && curr.factor > 0
            ? curr.factor
            : computeGasCorrectionFactor(curr.pGas, curr.tGas);

      let rate5 = 0;
      let rate4 = 0;

      if (i > 0) {
        const prev = sortedBuckets[i - 1];
        const dtHours = (curr.ts - prev.ts) / 3600000;
        if (dtHours > 0 && dtHours <= 4) {
          if (!curr.burnerTrouble && curr.flow5 !== null && prev.flow5 !== null) {
            const diff5 = curr.flow5 - prev.flow5;
            if (diff5 > 0) {
              const calc5 = (diff5 * factor) / dtHours;
              if (calc5 <= 5000) rate5 = Number(calc5.toFixed(1));
            }
          }
          if (curr.flow4 !== null && prev.flow4 !== null) {
            const diff4 = curr.flow4 - prev.flow4;
            if (diff4 > 0) {
              const calc4 = (diff4 * factor) / dtHours;
              if (calc4 <= 5000) rate4 = Number(calc4.toFixed(1));
            }
          }
        }
      }

      points.push({
        ts: curr.ts,
        boiler5VbRate: rate5,
        boiler4VbRate: rate4,
        totalBoilerVbRate: Number((rate5 + rate4).toFixed(1)),
        pressureGas: curr.pGas !== null ? Number(curr.pGas.toFixed(2)) : null,
        tempGas: curr.tGas !== null ? Number(curr.tGas.toFixed(1)) : null,
        gasCorrectionFactor: Number(factor.toFixed(4)),
        steamFlowB5: curr.steamFlowB5 !== null ? Number(curr.steamFlowB5.toFixed(1)) : 0,
        pressSteamB5: curr.pressSteamB5 !== null ? Number(curr.pressSteamB5.toFixed(2)) : null,
        steamFlowST4: curr.steamFlowST4 !== null ? Number(curr.steamFlowST4.toFixed(1)) : 0,
        steamFlowST5: curr.steamFlowST5 !== null ? Number(curr.steamFlowST5.toFixed(1)) : 0,
        steamFlowWT: curr.steamFlowWT !== null ? Number(curr.steamFlowWT.toFixed(1)) : 0,
        steamFlowHotLoop: curr.steamFlowHotLoop !== null ? Number(curr.steamFlowHotLoop.toFixed(1)) : 0,
        headerPressure: curr.headerPressure !== null ? Number(curr.headerPressure.toFixed(2)) : null,
        tempSteamB5: curr.tempSteamB5 !== null ? Number(curr.tempSteamB5.toFixed(1)) : null
      });
    }

    // Append current live snapshot if Boiler API is online so chart always includes real-time point
    const live = getLatestBoiler5Live();
    if (live && live.online && live.data) {
      const d = live.data;
      const lastPoint = points[points.length - 1];
      const liveTs = live.ts || nowMs;
      if (!lastPoint || liveTs - lastPoint.ts >= 15000) {
        const r5 = typeof live.gasFlowRateNm3h === "number" ? Number(live.gasFlowRateNm3h.toFixed(1)) : 0;
        const r4 = typeof live.boiler4GasRateNm3h === "number" ? Number(live.boiler4GasRateNm3h.toFixed(1)) : 0;
        const sFlow = d.flowSteamB5_5 ?? d.flowSteamB5;
        const sPress = d.pressSteamB5_5 ?? d.pressSteamB5;
        const sTemp = d.tempSteamB5_5 ?? d.tempSteamB5;
        const hPress = d.headerPressure_5 ?? d.headerPressure;
        points.push({
          ts: liveTs,
          boiler5VbRate: r5,
          boiler4VbRate: r4,
          totalBoilerVbRate: Number((r5 + r4).toFixed(1)),
          pressureGas: typeof live.pressureGas === "number" ? Number(live.pressureGas.toFixed(2)) : null,
          tempGas: typeof live.tempGas === "number" ? Number(live.tempGas.toFixed(1)) : null,
          gasCorrectionFactor: Number((live.gasCorrectionFactor || 1).toFixed(4)),
          steamFlowB5: typeof sFlow === "number" ? Number(sFlow.toFixed(1)) : 0,
          pressSteamB5: typeof sPress === "number" ? Number(sPress.toFixed(2)) : null,
          steamFlowST4: typeof d.flowST4_5 === "number" ? Number(d.flowST4_5.toFixed(1)) : 0,
          steamFlowST5: typeof d.flowST5_5 === "number" ? Number(d.flowST5_5.toFixed(1)) : 0,
          steamFlowWT: typeof d.flowWT_5 === "number" ? Number(d.flowWT_5.toFixed(1)) : 0,
          steamFlowHotLoop: typeof d.flowHotLoop_5 === "number" ? Number(d.flowHotLoop_5.toFixed(1)) : 0,
          headerPressure: typeof hPress === "number" ? Number(hPress.toFixed(2)) : null,
          tempSteamB5: typeof sTemp === "number" ? Number(sTemp.toFixed(1)) : null
        });
      }
    }

    res.json({ range, bucketMinutes, points });
  } catch (err) {
    console.error("[getBoilerTrendHandler] Error:", err);
    res.json({ range: "1h", bucketMinutes: 1, points: [] });
  }
};

/**
 * GET /api/v1/config/boiler/distribution-summary?month=YYYY-MM&year=YYYY
 * Computes real daily-per-month and monthly-YTD gas consumption (Nm³) for
 * Factory 1 (Boiler 4 live; Boiler 3 & Genset CAT not wired yet) and
 * Factory 2 (Boiler 5 live) from PostgreSQL boiler5_telemetry + boiler5_telemetry_minute.
 */
export const getBoilerGasDistributionSummaryHandler = async (req: Request, res: Response) => {
  try {
    const nowMs = Date.now();
    const nowWib = new Date(nowMs + 7 * 60 * 60 * 1000);
    const pad = (n: number) => String(n).padStart(2, "0");
    const todayIso = `${nowWib.getUTCFullYear()}-${pad(nowWib.getUTCMonth() + 1)}-${pad(nowWib.getUTCDate())}`;
    const yestWib = new Date(nowWib.getTime() - 24 * 60 * 60 * 1000);
    const yesterdayIso = `${yestWib.getUTCFullYear()}-${pad(yestWib.getUTCMonth() + 1)}-${pad(yestWib.getUTCDate())}`;
    const currentMonthIso = todayIso.slice(0, 7);
    const curYearNum = nowWib.getUTCFullYear();
    const curMonthNum = nowWib.getUTCMonth() + 1;
    const prevMonthYear = curMonthNum === 1 ? curYearNum - 1 : curYearNum;
    const prevMonthNum = curMonthNum === 1 ? 12 : curMonthNum - 1;
    const lastMonthIso = `${prevMonthYear}-${pad(prevMonthNum)}`;
    const currentYearStr = todayIso.slice(0, 4);
    const currentWibHour = nowWib.getUTCHours();
    const currentWibMinute = nowWib.getUTCMinutes();

    const rawMonth = typeof req.query.month === "string" ? req.query.month.trim() : "";
    const rawYear = typeof req.query.year === "string" ? req.query.year.trim() : "";
    const targetMonth = /^\d{4}-\d{2}$/.test(rawMonth) ? rawMonth : currentMonthIso;
    const targetYear = /^\d{4}$/.test(rawYear) ? rawYear : targetMonth.slice(0, 4) || currentYearStr;

    const [tmY, tmM] = targetMonth.split("-").map(Number);
    const daysInMonth = new Date(Date.UTC(tmY, tmM, 0)).getUTCDate();

    // Determine query time window spanning targetYear, targetMonth, lastMonth, and today (+ lookback for first delta)
    const minYearNum = Math.min(Number(targetYear), tmY, curYearNum, prevMonthYear);
    const maxYearNum = Math.max(Number(targetYear), tmY, curYearNum);
    const queryStartStr = `${minYearNum - 1}-12-30 00:00:00`;
    const queryEndStr = `${maxYearNum}-12-31 23:59:59`;

    const pool = getPostgresPool();
    const [dbRes, ghvCfgRes] = await Promise.all([
      pool.query(
        `
          SELECT
            to_char(date_trunc('hour', t_stamp), 'YYYY-MM-DD HH24:MI:SS') AS bucket_str,
            (ARRAY_AGG(flowmeter_gas ORDER BY t_stamp DESC) FILTER (WHERE flowmeter_gas IS NOT NULL))[1]::float AS end_flow5,
            (ARRAY_AGG(flowmeter_gas ORDER BY t_stamp ASC) FILTER (WHERE flowmeter_gas IS NOT NULL))[1]::float AS start_flow5,
            (ARRAY_AGG(flowmeter_gas_4 ORDER BY t_stamp DESC) FILTER (WHERE flowmeter_gas_4 IS NOT NULL))[1]::float AS end_flow4,
            (ARRAY_AGG(flowmeter_gas_4 ORDER BY t_stamp ASC) FILTER (WHERE flowmeter_gas_4 IS NOT NULL))[1]::float AS start_flow4,
            AVG(pressure_gas_5)::float AS pressure_gas_5,
            AVG(temp_gas_5)::float AS temp_gas_5,
            AVG(gas_correction_factor)::float AS gas_correction_factor,
            COUNT(DISTINCT date_trunc('minute', t_stamp))::int AS sample_count,
            MAX(EXTRACT(MINUTE FROM t_stamp))::int AS max_minute,
            BOOL_AND(COALESCE(burner_trouble, false)) AS burner_trouble
          FROM (
            SELECT t_stamp, flowmeter_gas, flowmeter_gas_4, pressure_gas_5, temp_gas_5, gas_correction_factor, burner_trouble
            FROM boiler5_telemetry
            WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp
            UNION ALL
            SELECT t_stamp, flowmeter_gas, flowmeter_gas_4, pressure_gas_5, temp_gas_5, gas_correction_factor, burner_trouble
            FROM boiler5_telemetry_minute
            WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp
          ) combined
          GROUP BY date_trunc('hour', t_stamp)
          ORDER BY date_trunc('hour', t_stamp) ASC
        `,
        [queryStartStr, queryEndStr]
      ),
      pool
        .query("SELECT value->'gasConfig'->>'ghvBtuScf' AS ghv FROM global_configs WHERE key = 'utility' LIMIT 1")
        .catch(() => ({ rows: [] as any[] }))
    ]);

    const rawGhv = Number(ghvCfgRes.rows[0]?.ghv);
    const activeGhvBtuScf = Number.isFinite(rawGhv) && rawGhv >= 500 && rawGhv <= 2000 ? rawGhv : DEFAULT_GAS_GHV;

    const toFiniteNum = (v: any): number | null =>
      v !== null && v !== undefined && v !== "" && !isNaN(Number(v)) ? Number(v) : null;

    interface HourRow {
      bucketStr: string;
      ts: number;
      wibDate: string;
      wibMonth: string;
      wibHour: number;
      endFlow5: number | null;
      startFlow5: number | null;
      endFlow4: number | null;
      startFlow4: number | null;
      pGas: number | null;
      tGas: number | null;
      factor: number | null;
      sampleCount: number;
      maxMinute: number;
      burnerTrouble: boolean;
    }

    const rows: HourRow[] = [];
    const currentBucketStr = `${todayIso} ${pad(currentWibHour)}:00:00`;

    for (const r of dbRes.rows) {
      const bucketStr = String(r.bucket_str || "");
      if (bucketStr.length < 16) continue;
      // Parse explicit WIB naive timestamp with +07:00 so UTC Linux & WIB Windows are 100% identical
      const ts = new Date(`${bucketStr.replace(" ", "T")}+07:00`).getTime();
      if (isNaN(ts)) continue;
      const wibDate = bucketStr.slice(0, 10);
      const wibHour = parseInt(bucketStr.slice(11, 13), 10);
      rows.push({
        bucketStr,
        ts,
        wibDate,
        wibMonth: wibDate.slice(0, 7),
        wibHour,
        endFlow5: toFiniteNum(r.end_flow5),
        startFlow5: toFiniteNum(r.start_flow5),
        endFlow4: toFiniteNum(r.end_flow4),
        startFlow4: toFiniteNum(r.start_flow4),
        pGas: toFiniteNum(r.pressure_gas_5),
        tGas: toFiniteNum(r.temp_gas_5),
        factor: toFiniteNum(r.gas_correction_factor),
        sampleCount: Number(r.sample_count || 0),
        maxMinute: Number(r.max_minute || 0),
        burnerTrouble: Boolean(r.burner_trouble)
      });
    }

    // Merge real-time live PLC totalizer into the current in-progress hour so progressive totals update immediately
    const live = getLatestBoiler5Live();
    if (live && live.online && live.data) {
      const liveFlow5 = toFiniteNum(live.data.flowmeterGas_5 ?? live.data.flowmeterGas);
      const liveFlow4 = toFiniteNum(live.data.FlowmeterGas_4);
      const livePGas = toFiniteNum(live.pressureGas ?? live.data.PressureGas_5);
      const liveTGas = toFiniteNum(live.tempGas ?? live.data.TempGas_5);
      const liveFac = toFiniteNum(live.gasCorrectionFactor);
      const existingCur = rows.find((x) => x.bucketStr === currentBucketStr);
      if (existingCur) {
        if (liveFlow5 !== null && (existingCur.endFlow5 === null || (liveFlow5 >= existingCur.endFlow5 && liveFlow5 - existingCur.endFlow5 < 1500))) {
          existingCur.endFlow5 = liveFlow5;
        }
        if (liveFlow4 !== null && (existingCur.endFlow4 === null || (liveFlow4 >= existingCur.endFlow4 && liveFlow4 - existingCur.endFlow4 < 1500))) {
          existingCur.endFlow4 = liveFlow4;
        }
        existingCur.maxMinute = Math.max(existingCur.maxMinute, currentWibMinute);
      } else if (liveFlow5 !== null || liveFlow4 !== null) {
        const curTs = new Date(`${currentBucketStr.replace(" ", "T")}+07:00`).getTime();
        rows.push({
          bucketStr: currentBucketStr,
          ts: curTs,
          wibDate: todayIso,
          wibMonth: currentMonthIso,
          wibHour: currentWibHour,
          endFlow5: liveFlow5,
          startFlow5: liveFlow5,
          endFlow4: liveFlow4,
          startFlow4: liveFlow4,
          pGas: livePGas,
          tGas: liveTGas,
          factor: liveFac,
          sampleCount: 1,
          maxMinute: currentWibMinute,
          burnerTrouble: Boolean(live.data.burnerTrouble_5 ?? live.data.burnerTrouble)
        });
        rows.sort((a, b) => a.ts - b.ts);
      }
    }

    const dailyAgg = new Map<string, { b4: number; b5: number; cnt: number }>();
    const monthlyAgg = new Map<string, { b4: number; b5: number; cnt: number }>();
    const yearlyAgg = new Map<string, { b4: number; b5: number; cnt: number }>();
    const hourlyResultMap = new Map<
      string,
      {
        b4: number;
        b5: number;
        pGas: number | null;
        tGas: number | null;
        factor: number;
        sampleMinutes: number;
        maxMinute: number;
      }
    >();

    const touchAgg = (map: Map<string, { b4: number; b5: number; cnt: number }>, key: string) => {
      let entry = map.get(key);
      if (!entry) {
        entry = { b4: 0, b5: 0, cnt: 0 };
        map.set(key, entry);
      }
      return entry;
    };

    // Track last valid totalizers independently so a single glitch reading (e.g. Modbus spike) never corrupts subsequent hours
    let lastValidFlow5: number | null = null;
    let lastValidTs5: number | null = null;
    let lastValidFlow4: number | null = null;
    let lastValidTs4: number | null = null;

    for (let i = 0; i < rows.length; i++) {
      const curr = rows[i];
      const dEntry = touchAgg(dailyAgg, curr.wibDate);
      const mEntry = touchAgg(monthlyAgg, curr.wibMonth);
      const yEntry = touchAgg(yearlyAgg, curr.wibDate.slice(0, 4));
      dEntry.cnt += 1;
      mEntry.cnt += 1;
      yEntry.cnt += 1;

      const factor =
        curr.pGas !== null
          ? computeGasCorrectionFactor(curr.pGas, curr.tGas)
          : curr.factor !== null && curr.factor > 0
            ? curr.factor
            : computeGasCorrectionFactor(curr.pGas, curr.tGas);

      let b5Vol = 0;
      if (curr.endFlow5 !== null) {
        if (lastValidFlow5 !== null && lastValidTs5 !== null) {
          const dtH = (curr.ts - lastValidTs5) / 3600000;
          if (dtH > 0 && dtH <= 6) {
            const rawDiff = curr.endFlow5 - lastValidFlow5;
            if (!curr.burnerTrouble && rawDiff >= 0) {
              const calc5 = rawDiff * factor;
              if (calc5 <= 5000 * dtH) {
                b5Vol = calc5;
                lastValidFlow5 = curr.endFlow5;
                lastValidTs5 = curr.ts;
              }
            } else if (rawDiff < 0 && curr.startFlow5 !== null && curr.endFlow5 >= curr.startFlow5) {
              // Counter reset recovery
              const intra = (curr.endFlow5 - curr.startFlow5) * factor;
              if (!curr.burnerTrouble && intra <= 5000) b5Vol = intra;
              lastValidFlow5 = curr.endFlow5;
              lastValidTs5 = curr.ts;
            }
          } else {
            // Post-gap hour: use intra-hour delta if available
            if (!curr.burnerTrouble && curr.startFlow5 !== null && curr.endFlow5 >= curr.startFlow5) {
              const intra = (curr.endFlow5 - curr.startFlow5) * factor;
              if (intra <= 5000) b5Vol = intra;
            }
            lastValidFlow5 = curr.endFlow5;
            lastValidTs5 = curr.ts;
          }
        } else {
          if (!curr.burnerTrouble && curr.startFlow5 !== null && curr.endFlow5 >= curr.startFlow5) {
            const intra = (curr.endFlow5 - curr.startFlow5) * factor;
            if (intra <= 5000) b5Vol = intra;
          }
          lastValidFlow5 = curr.endFlow5;
          lastValidTs5 = curr.ts;
        }
      }

      let b4Vol = 0;
      if (curr.endFlow4 !== null) {
        if (lastValidFlow4 !== null && lastValidTs4 !== null) {
          const dtH = (curr.ts - lastValidTs4) / 3600000;
          if (dtH > 0 && dtH <= 6) {
            const rawDiff = curr.endFlow4 - lastValidFlow4;
            if (rawDiff >= 0) {
              const calc4 = rawDiff * factor;
              if (calc4 <= 5000 * dtH) {
                b4Vol = calc4;
                lastValidFlow4 = curr.endFlow4;
                lastValidTs4 = curr.ts;
              }
            } else if (curr.startFlow4 !== null && curr.endFlow4 >= curr.startFlow4) {
              const intra = (curr.endFlow4 - curr.startFlow4) * factor;
              if (intra <= 5000) b4Vol = intra;
              lastValidFlow4 = curr.endFlow4;
              lastValidTs4 = curr.ts;
            }
          } else {
            if (curr.startFlow4 !== null && curr.endFlow4 >= curr.startFlow4) {
              const intra = (curr.endFlow4 - curr.startFlow4) * factor;
              if (intra <= 5000) b4Vol = intra;
            }
            lastValidFlow4 = curr.endFlow4;
            lastValidTs4 = curr.ts;
          }
        } else {
          if (curr.startFlow4 !== null && curr.endFlow4 >= curr.startFlow4) {
            const intra = (curr.endFlow4 - curr.startFlow4) * factor;
            if (intra <= 5000) b4Vol = intra;
          }
          lastValidFlow4 = curr.endFlow4;
          lastValidTs4 = curr.ts;
        }
      }

      dEntry.b4 += b4Vol;
      dEntry.b5 += b5Vol;
      mEntry.b4 += b4Vol;
      mEntry.b5 += b5Vol;
      yEntry.b4 += b4Vol;
      yEntry.b5 += b5Vol;

      hourlyResultMap.set(curr.bucketStr, {
        b4: b4Vol,
        b5: b5Vol,
        pGas: curr.pGas !== null ? Number(curr.pGas.toFixed(2)) : null,
        tGas: curr.tGas !== null ? Number(curr.tGas.toFixed(1)) : null,
        factor: Number(factor.toFixed(4)),
        sampleMinutes: curr.sampleCount,
        maxMinute: curr.maxMinute
      });
    }

    const r1 = (v: number) => Number(Math.max(0, v).toFixed(1));
    const r2 = (v: number) => Number(Math.max(0, v).toFixed(2));

    const buildPeriodSummary = (rec: { b4: number; b5: number; cnt: number } | undefined) => {
      const b4 = r1(rec?.b4 ?? 0);
      const b5 = r1(rec?.b5 ?? 0);
      const tot = r1(b4 + b5);
      return {
        boiler4Nm3: b4,
        boiler5Nm3: b5,
        fact1Nm3: b4,
        fact2Nm3: b5,
        totalNm3: tot,
        totalMmbtu: r2(computeGasMmbtu(tot, activeGhvBtuScf)),
        hasData: Boolean(rec && rec.cnt > 0)
      };
    };

    // 1. Real period summaries (Today progressive, Yesterday, This Month, Last Month, This Year)
    const todaySummary = { date: todayIso, ...buildPeriodSummary(dailyAgg.get(todayIso)) };
    const yesterdaySummary = { date: yesterdayIso, ...buildPeriodSummary(dailyAgg.get(yesterdayIso)) };
    const thisMonthSummary = { month: currentMonthIso, ...buildPeriodSummary(monthlyAgg.get(currentMonthIso)) };
    const lastMonthSummary = { month: lastMonthIso, ...buildPeriodSummary(monthlyAgg.get(lastMonthIso)) };
    const thisYearSummary = { year: currentYearStr, ...buildPeriodSummary(yearlyAgg.get(currentYearStr)) };

    // 1b. Rolling 24-hour chronological FIFO window (oldest hour exits left, current progressive hour enters right)
    const currentHourEpochMs = new Date(`${currentBucketStr.replace(" ", "T")}+07:00`).getTime();
    const rolling24h: {
      date: string;
      hour: number;
      label: string;
      rangeLabel: string;
      isYesterday: boolean;
      isCurrentHour: boolean;
      sampleMinutes: number;
      boiler4Nm3: number | null;
      boiler5Nm3: number | null;
      totalNm3: number | null;
      boiler4Mmbtu: number | null;
      boiler5Mmbtu: number | null;
      totalMmbtu: number | null;
      avgPressureBar: number | null;
      avgTempC: number | null;
      avgFactor: number | null;
      hasData: boolean;
    }[] = [];

    for (let offset = 23; offset >= 0; offset--) {
      const slotWib = new Date(currentHourEpochMs - offset * 3600_000 + 7 * 3600_000);
      const sDate = `${slotWib.getUTCFullYear()}-${pad(slotWib.getUTCMonth() + 1)}-${pad(slotWib.getUTCDate())}`;
      const sHour = slotWib.getUTCHours();
      const sKey = `${sDate} ${pad(sHour)}:00:00`;
      const isCurrentHour = offset === 0;
      const isYesterday = sDate !== todayIso;
      const rec = hourlyResultMap.get(sKey);

      if (rec) {
        const b4 = r1(rec.b4);
        const b5 = r1(rec.b5);
        const tot = r1(b4 + b5);
        const endMin = isCurrentHour ? Math.max(rec.maxMinute, currentWibMinute) : 59;
        rolling24h.push({
          date: sDate,
          hour: sHour,
          label: `${pad(sHour)}:00`,
          rangeLabel: `${pad(sHour)}:00 - ${pad(sHour)}:${pad(endMin)}`,
          isYesterday,
          isCurrentHour,
          sampleMinutes: rec.sampleMinutes,
          boiler4Nm3: b4,
          boiler5Nm3: b5,
          totalNm3: tot,
          boiler4Mmbtu: r2(computeGasMmbtu(b4, activeGhvBtuScf)),
          boiler5Mmbtu: r2(computeGasMmbtu(b5, activeGhvBtuScf)),
          totalMmbtu: r2(computeGasMmbtu(tot, activeGhvBtuScf)),
          avgPressureBar: rec.pGas,
          avgTempC: rec.tGas,
          avgFactor: rec.factor,
          hasData: true
        });
      } else {
        rolling24h.push({
          date: sDate,
          hour: sHour,
          label: `${pad(sHour)}:00`,
          rangeLabel: `${pad(sHour)}:00 - ${pad(sHour)}:59`,
          isYesterday,
          isCurrentHour,
          sampleMinutes: 0,
          boiler4Nm3: null,
          boiler5Nm3: null,
          totalNm3: null,
          boiler4Mmbtu: null,
          boiler5Mmbtu: null,
          totalMmbtu: null,
          avgPressureBar: null,
          avgTempC: null,
          avgFactor: null,
          hasData: false
        });
      }
    }

    // 2. Daily trend across targetMonth (01..daysInMonth)
    const days: {
      date: string;
      dayLabel: string;
      boiler4Nm3: number;
      boiler5Nm3: number;
      fact1Nm3: number;
      fact2Nm3: number;
      totalNm3: number;
      hasData: boolean;
    }[] = [];
    let totalMonthNm3 = 0;
    let fact1MonthNm3 = 0;
    let fact2MonthNm3 = 0;
    let activeDays = 0;

    for (let d = 1; d <= daysInMonth; d++) {
      const dd = pad(d);
      const dateStr = `${targetMonth}-${dd}`;
      const rec = dailyAgg.get(dateStr);
      const has = Boolean(rec && rec.cnt > 0);
      const b4 = has ? r1(rec!.b4) : 0;
      const b5 = has ? r1(rec!.b5) : 0;
      const tot = r1(b4 + b5);
      if (has) {
        activeDays += 1;
        fact1MonthNm3 += b4;
        fact2MonthNm3 += b5;
        totalMonthNm3 += tot;
      }
      days.push({
        date: dateStr,
        dayLabel: dd,
        boiler4Nm3: b4,
        boiler5Nm3: b5,
        fact1Nm3: b4,
        fact2Nm3: b5,
        totalNm3: tot,
        hasData: has
      });
    }

    // 3. Monthly YTD totals across targetYear (01..12)
    const months: {
      month: string;
      monthIndex: number;
      boiler4Nm3: number;
      boiler5Nm3: number;
      fact1Nm3: number;
      fact2Nm3: number;
      totalNm3: number;
      hasData: boolean;
    }[] = [];
    let totalYtdNm3 = 0;
    let boiler4YtdNm3 = 0;
    let boiler5YtdNm3 = 0;
    let hasYtdData = false;

    for (let m = 1; m <= 12; m++) {
      const mKey = `${targetYear}-${pad(m)}`;
      const rec = monthlyAgg.get(mKey);
      const has = Boolean(rec && rec.cnt > 0);
      const b4 = has ? r1(rec!.b4) : 0;
      const b5 = has ? r1(rec!.b5) : 0;
      const tot = r1(b4 + b5);
      if (has) {
        hasYtdData = true;
        boiler4YtdNm3 += b4;
        boiler5YtdNm3 += b5;
        totalYtdNm3 += tot;
      }
      months.push({
        month: mKey,
        monthIndex: m - 1,
        boiler4Nm3: b4,
        boiler5Nm3: b5,
        fact1Nm3: b4,
        fact2Nm3: b5,
        totalNm3: tot,
        hasData: has
      });
    }

    res.setHeader("Cache-Control", "no-store");
    res.json({
      success: true,
      data: {
        activeGhvBtuScf,
        today: todaySummary,
        yesterday: yesterdaySummary,
        thisMonth: thisMonthSummary,
        lastMonth: lastMonthSummary,
        thisYear: thisYearSummary,
        rolling24h,
        monthlyDaily: {
          month: targetMonth,
          daysInMonth,
          activeDays,
          totalMonthNm3: r1(totalMonthNm3),
          fact1MonthNm3: r1(fact1MonthNm3),
          fact2MonthNm3: r1(fact2MonthNm3),
          hasData: activeDays > 0,
          days
        },
        ytdMonthly: {
          year: targetYear,
          totalYtdNm3: r1(totalYtdNm3),
          fact1YtdNm3: r1(boiler4YtdNm3),
          fact2YtdNm3: r1(boiler5YtdNm3),
          boiler4YtdNm3: r1(boiler4YtdNm3),
          boiler5YtdNm3: r1(boiler5YtdNm3),
          selectedMonthTotalNm3: r1(totalMonthNm3),
          hasData: hasYtdData,
          months
        }
      }
    });
  } catch (err) {
    console.error("[getBoilerGasDistributionSummaryHandler] Error:", err);
    res.status(500).json({ success: false, message: "Failed to load gas distribution summary" });
  }
};

/**
 * GET /api/v1/config/boiler/steam-distribution-summary?month=YYYY-MM&year=YYYY
 * Computes real daily-per-month and monthly-YTD steam production & distribution (kg & ton)
 * for Boiler-5 (Source), ST-4, ST-5, WT, and Hot Loop from PostgreSQL boiler5_telemetry + boiler5_telemetry_minute.
 */
export const getBoilerSteamDistributionSummaryHandler = async (req: Request, res: Response) => {
  try {
    const nowMs = Date.now();
    const nowWib = new Date(nowMs + 7 * 60 * 60 * 1000);
    const pad = (n: number) => String(n).padStart(2, "0");
    const todayIso = `${nowWib.getUTCFullYear()}-${pad(nowWib.getUTCMonth() + 1)}-${pad(nowWib.getUTCDate())}`;
    const currentMonthIso = todayIso.slice(0, 7);
    const curYearNum = nowWib.getUTCFullYear();
    const currentYearStr = todayIso.slice(0, 4);
    const currentWibHour = nowWib.getUTCHours();

    const rawMonth = typeof req.query.month === "string" ? req.query.month.trim() : "";
    const rawYear = typeof req.query.year === "string" ? req.query.year.trim() : "";
    const targetMonth = /^\d{4}-\d{2}$/.test(rawMonth) ? rawMonth : currentMonthIso;
    const targetYear = /^\d{4}$/.test(rawYear) ? rawYear : targetMonth.slice(0, 4) || currentYearStr;

    const [tmY, tmM] = targetMonth.split("-").map(Number);
    const daysInMonth = new Date(Date.UTC(tmY, tmM, 0)).getUTCDate();

    const minYearNum = Math.min(Number(targetYear), tmY, curYearNum);
    const maxYearNum = Math.max(Number(targetYear), tmY, curYearNum);
    const queryStartStr = `${minYearNum - 1}-12-30 00:00:00`;
    const queryEndStr = `${maxYearNum}-12-31 23:59:59`;

    const pool = getPostgresPool();
    const dbRes = await pool.query(
      `
        SELECT
          to_char(date_trunc('hour', t_stamp), 'YYYY-MM-DD HH24:MI:SS') AS bucket_str,
          (ARRAY_AGG(total_steam_b5 ORDER BY t_stamp DESC) FILTER (WHERE total_steam_b5 IS NOT NULL))[1]::float AS end_b5,
          (ARRAY_AGG(total_steam_b5 ORDER BY t_stamp ASC) FILTER (WHERE total_steam_b5 IS NOT NULL))[1]::float AS start_b5,
          (ARRAY_AGG(total_st4 ORDER BY t_stamp DESC) FILTER (WHERE total_st4 IS NOT NULL))[1]::float AS end_st4,
          (ARRAY_AGG(total_st4 ORDER BY t_stamp ASC) FILTER (WHERE total_st4 IS NOT NULL))[1]::float AS start_st4,
          (ARRAY_AGG(total_st5 ORDER BY t_stamp DESC) FILTER (WHERE total_st5 IS NOT NULL))[1]::float AS end_st5,
          (ARRAY_AGG(total_st5 ORDER BY t_stamp ASC) FILTER (WHERE total_st5 IS NOT NULL))[1]::float AS start_st5,
          (ARRAY_AGG(total_wt ORDER BY t_stamp DESC) FILTER (WHERE total_wt IS NOT NULL))[1]::float AS end_wt,
          (ARRAY_AGG(total_wt ORDER BY t_stamp ASC) FILTER (WHERE total_wt IS NOT NULL))[1]::float AS start_wt,
          (ARRAY_AGG(total_hot_loop ORDER BY t_stamp DESC) FILTER (WHERE total_hot_loop IS NOT NULL))[1]::float AS end_hl,
          (ARRAY_AGG(total_hot_loop ORDER BY t_stamp ASC) FILTER (WHERE total_hot_loop IS NOT NULL))[1]::float AS start_hl
        FROM (
          SELECT t_stamp, total_steam_b5, total_st4, total_st5, total_wt, total_hot_loop
          FROM boiler5_telemetry
          WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp
          UNION ALL
          SELECT t_stamp, total_steam_b5, total_st4, total_st5, total_wt, total_hot_loop
          FROM boiler5_telemetry_minute
          WHERE t_stamp >= $1::timestamp AND t_stamp <= $2::timestamp
        ) combined
        GROUP BY date_trunc('hour', t_stamp)
        ORDER BY date_trunc('hour', t_stamp) ASC
      `,
      [queryStartStr, queryEndStr]
    );

    const toFiniteNum = (v: any): number | null =>
      v !== null && v !== undefined && v !== "" && !isNaN(Number(v)) ? Number(v) : null;

    type SteamMetricKey = "b5" | "st4" | "st5" | "wt" | "hl";
    const KEYS: SteamMetricKey[] = ["b5", "st4", "st5", "wt", "hl"];

    interface SteamHourRow {
      bucketStr: string;
      ts: number;
      wibDate: string;
      wibMonth: string;
      start: Record<SteamMetricKey, number | null>;
      end: Record<SteamMetricKey, number | null>;
    }

    const rows: SteamHourRow[] = [];
    const currentBucketStr = `${todayIso} ${pad(currentWibHour)}:00:00`;

    for (const r of dbRes.rows) {
      const bucketStr = String(r.bucket_str || "");
      if (bucketStr.length < 16) continue;
      const ts = new Date(`${bucketStr.replace(" ", "T")}+07:00`).getTime();
      if (isNaN(ts)) continue;
      const wibDate = bucketStr.slice(0, 10);
      rows.push({
        bucketStr,
        ts,
        wibDate,
        wibMonth: wibDate.slice(0, 7),
        start: {
          b5: toFiniteNum(r.start_b5),
          st4: toFiniteNum(r.start_st4),
          st5: toFiniteNum(r.start_st5),
          wt: toFiniteNum(r.start_wt),
          hl: toFiniteNum(r.start_hl)
        },
        end: {
          b5: toFiniteNum(r.end_b5),
          st4: toFiniteNum(r.end_st4),
          st5: toFiniteNum(r.end_st5),
          wt: toFiniteNum(r.end_wt),
          hl: toFiniteNum(r.end_hl)
        }
      });
    }

    // Merge real-time live PLC totalizers into current in-progress hour
    const live = getLatestBoiler5Live();
    if (live && live.online && live.data) {
      const d = live.data;
      const liveVals: Record<SteamMetricKey, number | null> = {
        b5: toFiniteNum(d.totalSteamB5_5 ?? d.totalSteamB5),
        st4: toFiniteNum(d.totalST4_5 ?? d.totalST4),
        st5: toFiniteNum(d.totalST5_5 ?? d.totalST5),
        wt: toFiniteNum(d.totalWT_5 ?? d.totalWT),
        hl: toFiniteNum(d.totalHotLoop_5 ?? d.totalHotLoop)
      };
      const curRow = rows.find((r) => r.bucketStr === currentBucketStr);
      if (curRow) {
        for (const k of KEYS) {
          const lv = liveVals[k];
          if (lv !== null && (curRow.end[k] === null || lv >= curRow.end[k]!)) {
            curRow.end[k] = lv;
          }
        }
      } else {
        const curTs = new Date(`${currentBucketStr.replace(" ", "T")}+07:00`).getTime();
        rows.push({
          bucketStr: currentBucketStr,
          ts: curTs,
          wibDate: todayIso,
          wibMonth: currentMonthIso,
          start: { ...liveVals },
          end: { ...liveVals }
        });
        rows.sort((a, b) => a.ts - b.ts);
      }
    }

    type SteamAgg = { b5: number; st4: number; st5: number; wt: number; hl: number; cnt: number };
    const createAgg = (): SteamAgg => ({ b5: 0, st4: 0, st5: 0, wt: 0, hl: 0, cnt: 0 });
    const dailyAgg = new Map<string, SteamAgg>();
    const monthlyAgg = new Map<string, SteamAgg>();

    const lastValid: Record<SteamMetricKey, { val: number | null; ts: number }> = {
      b5: { val: null, ts: 0 },
      st4: { val: null, ts: 0 },
      st5: { val: null, ts: 0 },
      wt: { val: null, ts: 0 },
      hl: { val: null, ts: 0 }
    };

    const MAX_STEAM_HOURLY_KG = 60000;

    for (const curr of rows) {
      let dEntry = dailyAgg.get(curr.wibDate);
      if (!dEntry) {
        dEntry = createAgg();
        dailyAgg.set(curr.wibDate, dEntry);
      }
      let mEntry = monthlyAgg.get(curr.wibMonth);
      if (!mEntry) {
        mEntry = createAgg();
        monthlyAgg.set(curr.wibMonth, mEntry);
      }
      dEntry.cnt += 1;
      mEntry.cnt += 1;

      for (const k of KEYS) {
        const endVal = curr.end[k];
        const startVal = curr.start[k];
        if (endVal === null) continue;

        let deltaKg = 0;
        const lv = lastValid[k];
        if (lv.val !== null && lv.ts > 0) {
          const dtHours = (curr.ts - lv.ts) / 3600000;
          if (dtHours > 0 && dtHours <= 4) {
            const diff = endVal - lv.val;
            if (diff >= 0 && diff / dtHours <= MAX_STEAM_HOURLY_KG) {
              deltaKg = diff;
            } else if (diff < 0 && startVal !== null && endVal >= startVal) {
              const intra = endVal - startVal;
              if (intra <= MAX_STEAM_HOURLY_KG) deltaKg = intra;
            }
          } else if (startVal !== null && endVal >= startVal) {
            const intra = endVal - startVal;
            if (intra <= MAX_STEAM_HOURLY_KG) deltaKg = intra;
          }
        } else if (startVal !== null && endVal >= startVal) {
          const intra = endVal - startVal;
          if (intra <= MAX_STEAM_HOURLY_KG) deltaKg = intra;
        }
        lastValid[k] = { val: endVal, ts: curr.ts };

        dEntry[k] += deltaKg;
        mEntry[k] += deltaKg;
      }
    }

    const r1 = (v: number) => Number(Math.max(0, v).toFixed(1));
    const toTon = (kg: number) => Number((Math.max(0, kg) / 1000).toFixed(2));

    const buildSteamPeriod = (rec: SteamAgg | undefined) => {
      const b5Kg = r1(rec?.b5 ?? 0);
      const st4Kg = r1(rec?.st4 ?? 0);
      const st5Kg = r1(rec?.st5 ?? 0);
      const wtKg = r1(rec?.wt ?? 0);
      const hlKg = r1(rec?.hl ?? 0);
      const usageKg = r1(st4Kg + st5Kg + wtKg + hlKg);
      return {
        b5Ton: toTon(b5Kg),
        st4Ton: toTon(st4Kg),
        st5Ton: toTon(st5Kg),
        wtTon: toTon(wtKg),
        hotLoopTon: toTon(hlKg),
        usageTon: toTon(usageKg),
        b5Kg,
        st4Kg,
        st5Kg,
        wtKg,
        hotLoopKg: hlKg,
        usageKg,
        hasData: Boolean(rec && rec.cnt > 0)
      };
    };

    const todaySummary = { date: todayIso, ...buildSteamPeriod(dailyAgg.get(todayIso)) };
    const thisMonthSummary = { month: currentMonthIso, ...buildSteamPeriod(monthlyAgg.get(currentMonthIso)) };

    const days = [];
    let activeDays = 0;
    let totalMonthB5Ton = 0;
    let totalMonthUsageTon = 0;

    for (let d = 1; d <= daysInMonth; d++) {
      const dKey = `${targetMonth}-${pad(d)}`;
      const rec = dailyAgg.get(dKey);
      const has = Boolean(rec && rec.cnt > 0);
      const p = buildSteamPeriod(rec);
      if (has) {
        activeDays += 1;
        totalMonthB5Ton += p.b5Ton;
        totalMonthUsageTon += p.usageTon;
      }
      days.push({
        date: dKey,
        dayLabel: String(d).padStart(2, "0"),
        ...p,
        hasData: has
      });
    }

    const months = [];
    let hasYtdData = false;
    let b5YtdTon = 0;
    let st4YtdTon = 0;
    let st5YtdTon = 0;
    let wtYtdTon = 0;
    let hlYtdTon = 0;
    let usageYtdTon = 0;

    for (let m = 1; m <= 12; m++) {
      const mKey = `${targetYear}-${pad(m)}`;
      const rec = monthlyAgg.get(mKey);
      const has = Boolean(rec && rec.cnt > 0);
      const p = buildSteamPeriod(rec);
      if (has) {
        hasYtdData = true;
        b5YtdTon += p.b5Ton;
        st4YtdTon += p.st4Ton;
        st5YtdTon += p.st5Ton;
        wtYtdTon += p.wtTon;
        hlYtdTon += p.hotLoopTon;
        usageYtdTon += p.usageTon;
      }
      months.push({
        month: mKey,
        monthIndex: m - 1,
        ...p,
        hasData: has
      });
    }

    res.setHeader("Cache-Control", "no-store");
    res.json({
      success: true,
      data: {
        today: todaySummary,
        thisMonth: thisMonthSummary,
        monthlyDaily: {
          month: targetMonth,
          daysInMonth,
          activeDays,
          totalMonthB5Ton: Number(totalMonthB5Ton.toFixed(2)),
          totalMonthUsageTon: Number(totalMonthUsageTon.toFixed(2)),
          hasData: activeDays > 0,
          days
        },
        ytdMonthly: {
          year: targetYear,
          b5YtdTon: Number(b5YtdTon.toFixed(2)),
          st4YtdTon: Number(st4YtdTon.toFixed(2)),
          st5YtdTon: Number(st5YtdTon.toFixed(2)),
          wtYtdTon: Number(wtYtdTon.toFixed(2)),
          hotLoopYtdTon: Number(hlYtdTon.toFixed(2)),
          usageYtdTon: Number(usageYtdTon.toFixed(2)),
          hasData: hasYtdData,
          months
        }
      }
    });
  } catch (err) {
    console.error("[getBoilerSteamDistributionSummaryHandler] Error:", err);
    res.status(500).json({ success: false, message: "Failed to load steam distribution summary" });
  }
};


// ═══════════════════════════════════════════════
// ELECTRICITY CONFIG & POWER METERS MANAGEMENT
// ═══════════════════════════════════════════════

const STANDARD_METERS = [
  // ─── EW21 (Factory 1 / WF1) ───
  { pm_id: "PM132", label: "F1 MAIN SUPPLY QC OFFICE & LAB (PM132)", model: "PM5100", endpoint_url: "electric_ew21", json_key: "PM132", group_id: "ew21", department: "Other", subArea: "QC & Office" },
  { pm_id: "PM133", label: "F1 MDP3 (PM133)", model: "PM5100", endpoint_url: "electric_ew21", json_key: "PM133", group_id: "ew21", department: "Utility", subArea: "Electrical Substation" },
  { pm_id: "PM134", label: "F1 WH 4 PENERANGAN (PM134)", model: "PM5100", endpoint_url: "electric_ew21", json_key: "PM134", group_id: "ew21", department: "Other", subArea: "Warehouse" },
  { pm_id: "PM135", label: "F1 MDP-2 (PM135)", model: "PM5100", endpoint_url: "electric_ew21", json_key: "PM135", group_id: "ew21", department: "Utility", subArea: "Electrical Substation" },
  { pm_id: "PM136", label: "F1 MDP-1.2 (PM136)", model: "PM5100", endpoint_url: "electric_ew21", json_key: "PM136", group_id: "ew21", department: "Utility", subArea: "Electrical Substation" },
  { pm_id: "PM138", label: "F1 FULL COOLING WF1-U3 (PM138)", model: "PM5100", endpoint_url: "electric_ew21", json_key: "PM138", group_id: "ew21", department: "Utility", subArea: "Cooling Towers" },
  { pm_id: "PM139", label: "F1 MDP-1.1 (PM139)", model: "PM5100", endpoint_url: "electric_ew21", json_key: "PM139", group_id: "ew21", department: "Utility", subArea: "Electrical Substation" },
  { pm_id: "PM140", label: "F1 COMPRESSED AIR ZT-55 (PM140)", model: "PM5100", endpoint_url: "electric_ew21", json_key: "PM140", group_id: "ew21", department: "Utility", subArea: "Compressors" },
  { pm_id: "PM151", label: "F1 HVAC OFFICE ATAS (PM151)", model: "PA330", endpoint_url: "electric_ew21", json_key: "PM151", group_id: "ew21", department: "HVAC", subArea: "Office" },
  { pm_id: "PM152", label: "F1 COOLING TOWER PUMP WF1-U3 (PM152)", model: "PA330", endpoint_url: "electric_ew21", json_key: "PM152", group_id: "ew21", department: "Utility", subArea: "Cooling Towers" },
  { pm_id: "PM153", label: "F1 HVAC-QC (PM153)", model: "PA330", endpoint_url: "electric_ew21", json_key: "PM153", group_id: "ew21", department: "HVAC", subArea: "QC" },
  { pm_id: "PM154", label: "F1 LIGHTING WH 1 (PM154)", model: "PA330", endpoint_url: "electric_ew21", json_key: "PM154", group_id: "ew21", department: "Other", subArea: "Warehouse" },
  { pm_id: "PM175", label: "F1 ST3 (PM175)", model: "PA330", endpoint_url: "electric_ew21", json_key: "PM175", group_id: "ew21", department: "Utility", subArea: "Steam / ST3" },
  { pm_id: "PM176", label: "F1 QC LAB (PM176)", model: "PA330", endpoint_url: "electric_ew21", json_key: "PM176", group_id: "ew21", department: "Other", subArea: "QC Laboratory" },
  { pm_id: "PM177", label: "F1 CHILLER PREP DAIKIN BARAT (PM177)", model: "PA330", endpoint_url: "electric_ew21", json_key: "PM177", group_id: "ew21", department: "HVAC", subArea: "Chillers" },
  { pm_id: "PM178", label: "F1 CHILLER PREP DAIKIN TIMUR (PM178)", model: "PA330", endpoint_url: "electric_ew21", json_key: "PM178", group_id: "ew21", department: "HVAC", subArea: "Chillers" },
  { pm_id: "PM179", label: "F1 HVAC WH-3 (PM179)", model: "PA330", endpoint_url: "electric_ew21", json_key: "PM179", group_id: "ew21", department: "HVAC", subArea: "Warehouse" },
  { pm_id: "PM180", label: "F1 CHILLER BP WF1-U3 (PM180)", model: "PA330", endpoint_url: "electric_ew21", json_key: "PM180", group_id: "ew21", department: "HVAC", subArea: "Chillers" },
  { pm_id: "PM181", label: "F1 COOLING TOWER FAN WF1-U3 (PM181)", model: "PA330", endpoint_url: "electric_ew21", json_key: "PM181", group_id: "ew21", department: "Utility", subArea: "Cooling Towers" },
  { pm_id: "PM182", label: "F1 COMPRESSED AIR ZT-30.1&2 (PM182)", model: "PA330", endpoint_url: "electric_ew21", json_key: "PM182", group_id: "ew21", department: "Utility", subArea: "Compressors" },
  { pm_id: "PM183", label: "F1 COMPRESSED AIR ALE-30 (PM183)", model: "PA330", endpoint_url: "electric_ew21", json_key: "PM183", group_id: "ew21", department: "Utility", subArea: "Compressors" },
  { pm_id: "PM184", label: "F1 BOILER 4 (PM184)", model: "PA330", endpoint_url: "electric_ew21", json_key: "PM184", group_id: "ew21", department: "Utility", subArea: "Boiler" },
  { pm_id: "PM185", label: "F1 HVAC WF1U3 (PM185)", model: "PA330", endpoint_url: "electric_ew21", json_key: "PM185", group_id: "ew21", department: "HVAC", subArea: "AHUs" },

  // ─── EW22 (Factory 2 / WF2) ───
  { pm_id: "PM201", label: "F2 PUTR-1 (PM201)", model: "PM5100", endpoint_url: "electric_ew22", json_key: "PM201", group_id: "ew22", department: "Utility", subArea: "Electrical Substation" },
  { pm_id: "PM202", label: "F2 PUTR-2 (PM202)", model: "PM5100", endpoint_url: "electric_ew22", json_key: "PM202", group_id: "ew22", department: "Utility", subArea: "Electrical Substation" },
  { pm_id: "PM203", label: "F2 HEATER WF2U2 (PM203)", model: "PM5100", endpoint_url: "electric_ew22", json_key: "PM203", group_id: "ew22", department: "Utility", subArea: "Heater" },
  { pm_id: "PM205", label: "F2 AHU WF2UI (PM205)", model: "PM5100", endpoint_url: "electric_ew22", json_key: "PM205", group_id: "ew22", department: "HVAC", subArea: "AHUs" },
  { pm_id: "PM206", label: "F2 COOLING FASE-1 (PM206)", model: "PM5100", endpoint_url: "electric_ew22", json_key: "PM206", group_id: "ew22", department: "Utility", subArea: "Cooling Towers" },
  { pm_id: "PM207", label: "F2 WH 6 (PM207)", model: "PM5100", endpoint_url: "electric_ew22", json_key: "PM207", group_id: "ew22", department: "Other", subArea: "Warehouse" },
  { pm_id: "PM208", label: "F2 WH 5 (PM208)", model: "PM5100", endpoint_url: "electric_ew22", json_key: "PM208", group_id: "ew22", department: "Other", subArea: "Warehouse" },
  { pm_id: "PM209", label: "F2 CHILLER - WF2U2 (PM209)", model: "PM5300", endpoint_url: "electric_ew22", json_key: "PM209", group_id: "ew22", department: "HVAC", subArea: "Chillers" },
  { pm_id: "PM210", label: "F2 MAIN CRITICAL PANEL (PM210)", model: "PM5350", endpoint_url: "electric_ew22", json_key: "PM210", group_id: "ew22", department: "Utility", subArea: "Electrical Substation" },
  { pm_id: "PM211", label: "F2 PANEL OTOKLAF WF2U1 (PM211)", model: "PM5350", endpoint_url: "electric_ew22", json_key: "PM211", group_id: "ew22", department: "Other", subArea: "Autoclave" },
  { pm_id: "PM212", label: "F2 PANEL OTOKLAF WF2U2 (PM212)", model: "PM5350", endpoint_url: "electric_ew22", json_key: "PM212", group_id: "ew22", department: "Other", subArea: "Autoclave" },
  { pm_id: "PM213", label: "F2 BOILER-5 (PM213)", model: "PM5350", endpoint_url: "electric_ew22", json_key: "PM213", group_id: "ew22", department: "Utility", subArea: "Boiler" },
  { pm_id: "PM214", label: "F2 COMPRESSED AIR ATLAS (PM214)", model: "PM5100", endpoint_url: "electric_ew22", json_key: "PM214", group_id: "ew22", department: "Utility", subArea: "Compressors" },
  { pm_id: "PM215", label: "F2 COOLING CRITICAL (PM215)", model: "PM5350", endpoint_url: "electric_ew22", json_key: "PM215", group_id: "ew22", department: "Utility", subArea: "Cooling Towers" },
  { pm_id: "PM226", label: "F2 WH-7 (PM226)", model: "PM5300", endpoint_url: "electric_ew22", json_key: "PM226", group_id: "ew22", department: "Other", subArea: "Warehouse" },
  { pm_id: "PM229", label: "F2 KOBELCO ALE-250 (PM229)", model: "PM5300", endpoint_url: "electric_ew22", json_key: "PM229", group_id: "ew22", department: "Utility", subArea: "Compressors" },
  { pm_id: "PM271", label: "F2 CHILLER RTAC 250 (RO&HVAC) (PM271)", model: "PA330", endpoint_url: "electric_ew22", json_key: "PM271", group_id: "ew22", department: "HVAC", subArea: "Chillers" },
  { pm_id: "PM272", label: "F2 CHILLER RTAC 170 (RO) (PM272)", model: "PA330", endpoint_url: "electric_ew22", json_key: "PM272", group_id: "ew22", department: "HVAC", subArea: "Chillers" },
  { pm_id: "PM273", label: "RETURN SAMPLE QC (PM273)", model: "PA330", endpoint_url: "electric_ew22", json_key: "PM273", group_id: "ew22", department: "Other", subArea: "QC Laboratory" },
  { pm_id: "PM274", label: "F2 CHILLER RTAC 100 (BP) (PM274)", model: "PA330", endpoint_url: "electric_ew22", json_key: "PM274", group_id: "ew22", department: "HVAC", subArea: "Chillers" },
  { pm_id: "PM288", label: "F2 Penerangan PD (PM288)", model: "PA330", endpoint_url: "electric_ew22", json_key: "PM288", group_id: "ew22", department: "Other", subArea: "Lighting" },
  { pm_id: "PM291", label: "F2 WH-4 (PM291)", model: "Weidmuller", endpoint_url: "electric_ew22", json_key: "PM291", group_id: "ew22", department: "HVAC", subArea: "Warehouse" },
  { pm_id: "PM292", label: "F2 CHILLER RTAC 185 (PM292)", model: "PA330", endpoint_url: "electric_ew22", json_key: "PM292", group_id: "ew22", department: "HVAC", subArea: "Chillers" },

  // ─── EW23 (Factory 2 / WF2 Continued) ───
  { pm_id: "PM318", label: "F2 COOLING FASE-2 (PM318)", model: "PM5300", endpoint_url: "electric_ew23", json_key: "PM318", group_id: "ew23", department: "Utility", subArea: "Cooling Towers" },
  { pm_id: "PM319", label: "F2 CHILLER RTAC-27S (PREP) (PM319)", model: "PA330", endpoint_url: "electric_ew23", json_key: "PM319", group_id: "ew23", department: "HVAC", subArea: "Chillers" },
  { pm_id: "PM320", label: "F2 WT-DU-PSG (PM320)", model: "PM5300", endpoint_url: "electric_ew23", json_key: "PM320", group_id: "ew23", department: "Utility", subArea: "Water / WTP" },
  { pm_id: "PM321", label: "F2 AHU-1 - WF2U2 (PM321)", model: "PM5100", endpoint_url: "electric_ew23", json_key: "PM321", group_id: "ew23", department: "HVAC", subArea: "AHUs" },
  { pm_id: "PM322", label: "F2 AHU-2 - WF2U2 (PM322)", model: "PM5350", endpoint_url: "electric_ew23", json_key: "PM322", group_id: "ew23", department: "HVAC", subArea: "AHUs" },
  { pm_id: "PM323", label: "F2 PW GENERATION - RO (PM323)", model: "PM5300", endpoint_url: "electric_ew23", json_key: "PM323", group_id: "ew23", department: "Utility", subArea: "Water / WTP" },
  { pm_id: "PM324", label: "F2 COOLING TOWER CT-PUMP (PM324)", model: "PM5300", endpoint_url: "electric_ew23", json_key: "PM324", group_id: "ew23", department: "Utility", subArea: "Cooling Towers" },
  { pm_id: "PM325", label: "F2 COOLING TOWER CT-FAN (PM325)", model: "PM5100", endpoint_url: "electric_ew23", json_key: "PM325", group_id: "ew23", department: "Utility", subArea: "Cooling Towers" },
  { pm_id: "PM327", label: "F2 PUTR-NEW (PM327)", model: "PM5300", endpoint_url: "electric_ew23", json_key: "PM327", group_id: "ew23", department: "Utility", subArea: "Electrical Substation" },
  { pm_id: "PM337", label: "F2 MCC BP 7 (PM337)", model: "PA330", endpoint_url: "electric_ew23", json_key: "PM337", group_id: "ew23", department: "Other", subArea: "Production" },

  // ─── Main Feeders & Cubicles ───
  { pm_id: "PM410", label: "incoming cubicle WF2 (PM410)", model: "pm5560", endpoint_url: "electric_wf2", json_key: "PM410", group_id: "ew23", department: "Utility", subArea: "Electrical Substation" },
  { pm_id: "PM411", label: "incoming cubicle pln (PM411)", model: "pm8000", endpoint_url: "electric_pln", json_key: "PM411", group_id: "ew23", department: "Utility", subArea: "Electrical Substation" },
  { pm_id: "PM412", label: "incoming cubicle WF1 (PM412)", model: "pm5560", endpoint_url: "electric_wf1", json_key: "PM412", group_id: "ew23", department: "Utility", subArea: "Electrical Substation" }
];

export const getPmRegistryHandler = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const catalog = await ensureDynamicPmCatalogLoaded();
    res.json({
      success: true,
      count: catalog.length,
      data: catalog
    });
  } catch (err) {
    next(err);
  }
};

export const getAvailablePowerMetersHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const pool = getPostgresPool();
    const pmMap = new Map<string, any>();

    // 1. Seed standard meters
    for (const m of STANDARD_METERS) {
      const factory = m.group_id === "ew21" ? "consumption_fact_1" : (m.group_id === "ew22" || m.group_id === "ew23") ? "consumption_fact_2" : "all";
      pmMap.set(m.pm_id.toUpperCase(), { ...m, factory, is_database: true });
    }

    // 2. Merge ALL Power Meters registered in the Master Registry (`pm_registry` onboarded via Power Meter Monitoring)
    const masterCatalog = await ensureDynamicPmCatalogLoaded();
    for (const meta of masterCatalog) {
      const pmId = meta.pmId.toUpperCase();
      const factory =
        meta.factory === "Factory 1" || meta.groupId === "ew21"
          ? "consumption_fact_1"
          : meta.factory === "Factory 2" || meta.groupId === "ew22" || meta.groupId === "ew23"
            ? "consumption_fact_2"
            : "all";
      if (!pmMap.has(pmId)) {
        pmMap.set(pmId, {
          pm_id: pmId,
          label: meta.name.toUpperCase().includes(pmId) ? meta.name : `${meta.name} (${pmId})`,
          model: meta.model || "Power Meter",
          endpoint_url: meta.endpointUrl || `electric_${meta.groupId}`,
          json_key: pmId,
          group_id: meta.groupId,
          factory,
          department: meta.department || "Utility",
          subArea: meta.area || "General",
          is_database: true,
          is_new_pm: Boolean(meta.isDynamic)
        });
      } else if (meta.isDynamic) {
        const existing = pmMap.get(pmId);
        pmMap.set(pmId, {
          ...existing,
          label: meta.name.toUpperCase().includes(pmId) ? meta.name : `${meta.name} (${pmId})`,
          model: meta.model || existing.model,
          group_id: meta.groupId || existing.group_id,
          factory,
          is_new_pm: true
        });
      }
    }

    // 3. Query electricity_config for any custom configured items
    try {
      const cfgRes = await pool.query(`
        SELECT config_type, config_key, label, value
        FROM electricity_config
        WHERE value->>'endpoint_url' IS NOT NULL
      `);
      for (const row of cfgRes.rows) {
        const val = row.value || {};
        const pmId = String(val.pm_id || val.json_key || row.config_key).toUpperCase().replace(/[^A-Z0-9_]/g, "");
        const normalizedPmId = (pmId.startsWith("PM") ? pmId : `PM_${pmId}`).replace(/^PM_(\d+)$/, "PM$1");
        const rawFact = String(val.factory || row.config_type || "").toLowerCase();
        const factory =
          rawFact === "consumption_fact_1" || rawFact === "realtime_fact_1" || rawFact === "wf1" || val.group_id === "ew21"
            ? "consumption_fact_1"
            : rawFact === "consumption_fact_2" || rawFact === "realtime_fact_2" || rawFact === "wf2" || val.group_id === "ew22" || val.group_id === "ew23"
              ? "consumption_fact_2"
              : "consumption_fact_1";
        if (!pmMap.has(normalizedPmId)) {
          pmMap.set(normalizedPmId, {
            pm_id: normalizedPmId,
            label: row.label?.toUpperCase().includes(normalizedPmId) ? row.label : `${normalizedPmId} — ${row.label}`,
            model: val.model || "Power Meter",
            endpoint_url: val.endpoint_url,
            json_key: val.json_key || normalizedPmId,
            group_id: val.group_id || (val.department || "utility").toLowerCase(),
            factory,
            department: val.department || "Utility",
            subArea: val.subArea || val.area || "General",
            is_database: !val.is_new_pm,
            is_new_pm: Boolean(val.is_new_pm)
          });
        } else {
          const existing = pmMap.get(normalizedPmId);
          if (factory && existing.factory === "all") {
            existing.factory = factory;
          }
        }
      }
    } catch {}

    const result = Array.from(pmMap.values()).sort((a, b) => a.pm_id.localeCompare(b.pm_id));
    res.json({ data: result });
  } catch (err) {
    next(err);
  }
};

export const getElectricityConfigHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const configType = req.query.configType as string | undefined;
    const pool = getPostgresPool();
    const queryStr = configType
      ? `SELECT id, config_type, config_key, label, value, sort_order, enabled, created_at, updated_at FROM electricity_config WHERE config_type = $1 ORDER BY sort_order ASC, id ASC`
      : `SELECT id, config_type, config_key, label, value, sort_order, enabled, created_at, updated_at FROM electricity_config ORDER BY config_type, sort_order ASC, id ASC`;
    const values = configType ? [configType] : [];
    let pgRes = await pool.query(queryStr, values);

    // Auto-seed standard meters if table has no items for this factory config type
    const isFactConfig =
      configType === "consumption_fact_1" ||
      configType === "consumption_fact_2" ||
      configType === "realtime_fact_1" ||
      configType === "realtime_fact_2";
    const isRealtimeFactConfig = configType === "realtime_fact_1" || configType === "realtime_fact_2";
    const AGGREGATE_PANEL_PM_IDS = new Set([
      "PM133", "PM135", "PM136", "PM139",
      "PM201", "PM202", "PM327",
      "PM410", "PM411", "PM412"
    ]);
    const isAggregatePanel = (pmId: string, lbl?: string) =>
      AGGREGATE_PANEL_PM_IDS.has(String(pmId || "").toUpperCase()) ||
      /(\bMDP|\bPUTR|incoming cubicle)/i.test(String(lbl || ""));

    if (isFactConfig && pgRes.rows.length === 0) {
      const isFact1 = configType === "consumption_fact_1" || configType === "realtime_fact_1";
      const targetMeters = STANDARD_METERS.filter(m => {
        if (isAggregatePanel(m.pm_id, m.label)) return false;
        const fact = m.group_id === "ew21" ? "fact_1" : (m.group_id === "ew22" || m.group_id === "ew23") ? "fact_2" : null;
        return isFact1 ? fact === "fact_1" : fact === "fact_2";
      });

      for (let i = 0; i < targetMeters.length; i++) {
        const m = targetMeters[i];
        const val = {
          endpoint_url: m.endpoint_url,
          json_key: m.json_key,
          pm_id: m.pm_id,
          department: m.department,
          subArea: m.subArea,
          factory: isFact1 ? "consumption_fact_1" : "consumption_fact_2",
          kWh: 0
        };
        await pool.query(
          `INSERT INTO electricity_config (config_type, config_key, label, value, sort_order, enabled, updated_at)
           VALUES ($1, $2, $3, $4, $5, true, NOW())
           ON CONFLICT (config_type, config_key) DO NOTHING`,
          [configType, m.pm_id.toLowerCase(), m.label, JSON.stringify(val), i + 1]
        );
      }

      // Also copy any custom registered PMs for this factory into realtime_fact_1/2
      if (isRealtimeFactConfig) {
        try {
          const sourceFactType = isFact1 ? "consumption_fact_1" : "consumption_fact_2";
          const customRows = await pool.query(
            `SELECT config_key, label, value, enabled FROM electricity_config WHERE config_type = $1`,
            [sourceFactType]
          );
          for (const cr of customRows.rows) {
            const cVal = cr.value || {};
            const cPmId = String(cVal.pm_id || cr.config_key || "").toUpperCase();
            if (!cPmId || isAggregatePanel(cPmId, cr.label)) continue;
            if (STANDARD_METERS.some(sm => sm.pm_id.toUpperCase() === cPmId)) continue;
            await pool.query(
              `INSERT INTO electricity_config (config_type, config_key, label, value, sort_order, enabled, updated_at)
               VALUES ($1, $2, $3, $4, 999, $5, NOW())
               ON CONFLICT (config_type, config_key) DO NOTHING`,
              [configType, cr.config_key, cr.label, JSON.stringify(cVal), cr.enabled !== false]
            );
          }
        } catch {}
      }

      pgRes = await pool.query(queryStr, values);
    }

    if (isRealtimeFactConfig && pgRes.rows.length > 0) {
      pgRes.rows = pgRes.rows.filter((row: any) => {
        const val = row.value || {};
        const pmId = String(val.pm_id || val.json_key || row.config_key || "").toUpperCase();
        return !isAggregatePanel(pmId, row.label);
      });
    }

    // Enrich rows with real monthly factual consumption from batch analytics (for consumption_fact_1 & 2)
    if (!configType || configType === "consumption_fact_1" || configType === "consumption_fact_2") {
      try {
        const { computeEquipmentMonthlyBatch } = require("../analytics/analytics.controller");
        const { getSyncedNow, getWibDateTime } = require("../../core/scheduler");
        const currMonthStr = getWibDateTime(getSyncedNow()).dateStr.slice(0, 7);
        const [cYear, cMon] = currMonthStr.split("-").map(Number);
        const compMonthStr = cMon === 1 ? `${cYear - 1}-12` : `${cYear}-${String(cMon - 1).padStart(2, "0")}`;
        const force = req.query.force === "true";

        const batchRes = await computeEquipmentMonthlyBatch(currMonthStr, compMonthStr, force);
        if (batchRes && batchRes.data) {
          for (const row of pgRes.rows) {
            const val = typeof row.value === "object" && row.value !== null ? row.value : {};
            const rawPm = String(val.pm_id || val.json_key || row.config_key || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
            const normalizedPm = rawPm.startsWith("PM") ? rawPm : `PM${rawPm}`;
            const batchItem = batchRes.data[normalizedPm] || batchRes.data[rawPm] || batchRes.data[row.label?.toLowerCase()];
            const factualKwh = batchItem ? batchItem.currTotalKwh : (Number(val.kWh) || 0);
            row.value = {
              ...val,
              kWh: factualKwh
            };
          }
        }
      } catch (e: any) {
        console.warn("Failed to enrich electricity_config with factual consumption:", e.message);
      }
    }

    res.json({ data: pgRes.rows });
  } catch (err) {
    next(err);
  }
};

export const upsertElectricityConfigHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { config_type, config_key, label, value, sort_order, enabled, pm_id, endpoint_url, department, subArea } = req.body;
    if (!config_type || !label) {
      res.status(400).json({ error: "config_type and label are required" });
      return;
    }
    const pool = getPostgresPool();

    // Determine normalized PM ID
    const rawPmId = String(value?.pm_id || pm_id || value?.json_key || config_key || label).toUpperCase().replace(/[^A-Z0-9_]/g, "");
    const resolvedPmId = rawPmId.startsWith("PM") ? rawPmId : `PM_${rawPmId}`;
    const cleanKey = (config_key || resolvedPmId).toLowerCase().replace(/[^a-z0-9_]/g, "");
    const cleanEndpoint = String(value?.endpoint_url || endpoint_url || "").trim();
    const resolvedDept = department || value?.department || "Utility";
    const resolvedSubArea = subArea || value?.subArea || "General";

    // Check if this PM ID already exists in the database
    let isExisting = false;
    try {
      const checkRes = await pool.query(`
        SELECT 1 FROM electric_pm_telemetry WHERE UPPER(pm_id) = $1
        UNION
        SELECT 1 FROM electric_pm_telemetry_minute WHERE UPPER(pm_id) = $1
        LIMIT 1
      `, [resolvedPmId]);
      isExisting = (checkRes.rowCount ?? 0) > 0;
    } catch {}

    // Also check standard meters set
    if (!isExisting) {
      isExisting = STANDARD_METERS.some(m => m.pm_id.toUpperCase() === resolvedPmId);
    }

    const itemValue = {
      ...(value || {}),
      pm_id: resolvedPmId,
      endpoint_url: cleanEndpoint,
      department: resolvedDept,
      subArea: resolvedSubArea,
      is_new_pm: !isExisting,
      registered_at: isExisting ? (value?.registered_at || undefined) : new Date().toISOString()
    };

    // If new PM, also register into api_sources so it is tracked uniformly
    if (!isExisting && cleanEndpoint) {
      try {
        await pool.query(`
          INSERT INTO api_sources (unit_id, name, url, method, enabled, polling_interval_ms)
          VALUES ('electric_pm', $1, $2, 'GET', true, 2000)
        `, [label, cleanEndpoint]);
      } catch {}
    }

    const pgRes = await pool.query(
      `INSERT INTO electricity_config (config_type, config_key, label, value, sort_order, enabled, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW())
       ON CONFLICT (config_type, config_key)
       DO UPDATE SET label = EXCLUDED.label, value = EXCLUDED.value, sort_order = EXCLUDED.sort_order, enabled = EXCLUDED.enabled, updated_at = NOW()
       RETURNING id, config_type, config_key, label, value, sort_order, enabled`,
      [config_type, cleanKey, label, JSON.stringify(itemValue), sort_order ?? 0, enabled !== false]
    );

    // Refresh dynamic custom PM polling in scheduler
    try {
      await refreshDynamicCustomPmSources();
    } catch {}

    const message = isExisting
      ? `Power meter '${resolvedPmId}' terdaftar di database (data historis aktif).`
      : `Power meter baru '${resolvedPmId}' berhasil didaftarkan ke database electric_pm, sistem mulai menyimpan per menit dan per jam.`;

    res.json({
      data: pgRes.rows[0],
      isExisting,
      pmId: resolvedPmId,
      message
    });
  } catch (err) {
    next(err);
  }
};

export const toggleElectricityPmHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { config_type, pm_id, enabled, label, endpoint_url, department, subArea } = req.body;
    if (!config_type || !pm_id) {
      res.status(400).json({ error: "config_type and pm_id are required" });
      return;
    }

    const pool = getPostgresPool();
    const rawPmId = String(pm_id).toUpperCase().replace(/[^A-Z0-9_]/g, "");
    const resolvedPmId = rawPmId.startsWith("PM") ? rawPmId : `PM_${rawPmId}`;
    const configKey = resolvedPmId.toLowerCase();

    // Check existing row
    const existingRes = await pool.query(
      `SELECT id, label, value FROM electricity_config WHERE config_type = $1 AND config_key = $2`,
      [config_type, configKey]
    );

    let resultRow;
    if (existingRes.rows.length > 0) {
      const existingVal = existingRes.rows[0].value || {};
      const updatedVal = {
        ...existingVal,
        pm_id: resolvedPmId,
        endpoint_url: endpoint_url || existingVal.endpoint_url || "",
        department: department || existingVal.department || "Utility",
        subArea: subArea || existingVal.subArea || ""
      };
      const updateRes = await pool.query(
        `UPDATE electricity_config 
         SET enabled = $1, value = $2, label = COALESCE($3, label), updated_at = NOW() 
         WHERE id = $4 RETURNING *`,
        [enabled === true, JSON.stringify(updatedVal), label || null, existingRes.rows[0].id]
      );
      resultRow = updateRes.rows[0];
    } else {
      const itemVal = {
        pm_id: resolvedPmId,
        endpoint_url: endpoint_url || "",
        department: department || "Utility",
        subArea: subArea || ""
      };
      const insertRes = await pool.query(
        `INSERT INTO electricity_config (config_type, config_key, label, value, sort_order, enabled, updated_at)
         VALUES ($1, $2, $3, $4, 0, $5, NOW())
         RETURNING *`,
        [config_type, configKey, label || resolvedPmId, JSON.stringify(itemVal), enabled === true]
      );
      resultRow = insertRes.rows[0];
    }

    res.json({ success: true, data: resultRow });
  } catch (err) {
    next(err);
  }
};

export const batchToggleElectricityPmHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { config_type, enabled, pms } = req.body;
    if (!config_type || !Array.isArray(pms)) {
      res.status(400).json({ error: "config_type and pms array are required" });
      return;
    }

    const pool = getPostgresPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      for (const pm of pms) {
        const rawPmId = String(pm.pm_id).toUpperCase().replace(/[^A-Z0-9_]/g, "");
        const resolvedPmId = rawPmId.startsWith("PM") ? rawPmId : `PM_${rawPmId}`;
        const configKey = resolvedPmId.toLowerCase();

        const itemVal = {
          pm_id: resolvedPmId,
          endpoint_url: pm.endpoint_url || "",
          department: pm.department || "Utility",
          subArea: pm.subArea || ""
        };

        await client.query(
          `INSERT INTO electricity_config (config_type, config_key, label, value, sort_order, enabled, updated_at)
           VALUES ($1, $2, $3, $4, 0, $5, NOW())
           ON CONFLICT (config_type, config_key)
           DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = NOW()`,
          [config_type, configKey, pm.label || resolvedPmId, JSON.stringify(itemVal), enabled === true]
        );
      }
      await client.query("COMMIT");
      res.json({ success: true, count: pms.length });
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  } catch (err) {
    next(err);
  }
};

export const deleteElectricityConfigHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const pool = getPostgresPool();
    await pool.query(`DELETE FROM electricity_config WHERE id = $1`, [id]);

    // Refresh dynamic custom PM polling in scheduler
    try {
      await refreshDynamicCustomPmSources();
    } catch {}

    res.json({ success: true });
  } catch (err) {
    next(err);
  }
};

// ═══════════════════════════════════════════════
// API SOURCES MAP MANAGEMENT
// ═══════════════════════════════════════════════

export const upsertApiSourcesMapHandler = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { unitId, sources, rows } = req.body;
    if (!unitId) {
      res.status(400).json({ error: "unitId is required" });
      return;
    }

    const pool = getPostgresPool();

    // Fetch before state for audit log
    const beforeMapRes = await pool.query(
      "SELECT value FROM global_configs WHERE key = $1",
      [`api_sources_map_${unitId}`]
    );
    const beforeListRes = await pool.query(
      "SELECT value FROM global_configs WHERE key = $1",
      [`api_sources_list_${unitId}`]
    );
    const beforeMap = beforeMapRes.rows[0]?.value || null;
    const beforeList = beforeListRes.rows[0]?.value || null;
    
    if (sources) {
      await pool.query(
        `INSERT INTO global_configs (key, value)
         VALUES ($1, $2::jsonb)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = CURRENT_TIMESTAMP`,
        [`api_sources_map_${unitId}`, JSON.stringify(sources)]
      );
    }

    if (rows) {
      await pool.query(
        `INSERT INTO global_configs (key, value)
         VALUES ($1, $2::jsonb)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = CURRENT_TIMESTAMP`,
        [`api_sources_list_${unitId}`, JSON.stringify(rows)]
      );
    }

    // Record audit trail only if changed
    const isMapEqual = JSON.stringify(beforeMap) === JSON.stringify(sources);
    const isListEqual = JSON.stringify(beforeList) === JSON.stringify(rows);
    if (!isMapEqual || !isListEqual) {
      await recordAudit({
        actorId: req.user?.name || req.user?.id || "anonymous",
        action: "update_api_sources",
        resourceType: "api_sources_map",
        resourceId: unitId,
        ip: getClientIp(req),
        meta: {
          before: { sources: beforeMap, rows: beforeList },
          after: { sources, rows }
        }
      });
    }

    res.json({ success: true });
  } catch (err) {
    next(err);
  }
};

export const getApiSourcesMapHandler = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { unitId } = req.query;
    if (!unitId) {
      res.status(400).json({ error: "unitId is required" });
      return;
    }

    const pool = getPostgresPool();
    const listRes = await pool.query(
      "SELECT value FROM global_configs WHERE key = $1",
      [`api_sources_list_${unitId}`]
    );
    const mapRes = await pool.query(
      "SELECT value FROM global_configs WHERE key = $1",
      [`api_sources_map_${unitId}`]
    );

    res.json({
      success: true,
      rows: listRes.rows[0]?.value || null,
      sources: mapRes.rows[0]?.value || null
    });
  } catch (err) {
    next(err);
  }
};

// ═════════════════════════════════════════════════════════════════
// ─── EQUIPMENT DISPLAY & NEW PM VERIFICATION HANDLERS ────────────
// ═════════════════════════════════════════════════════════════════

export const DEFAULT_EQUIPMENT_DISPLAY_ITEMS = [
  // 1. Cooling Tower (7 Units)
  { pm_id: "PM152", label: "Cooling Tower Pump WF1-U3", seriesKey: "F1 COOLING TOWER PUMP WF1-U3", category: "cooling_tower", categoryLabel: "Cooling Tower", endpoint_url: "electric_ew21", factory: "wf1", department: "Utility", sort_order: 1 },
  { pm_id: "PM181", label: "Cooling Tower Fan WF1-U3", seriesKey: "F1 COOLING TOWER FAN WF1-U3", category: "cooling_tower", categoryLabel: "Cooling Tower", endpoint_url: "electric_ew21", factory: "wf1", department: "Utility", sort_order: 2 },
  { pm_id: "PM206", label: "Cooling Fase-1 WF2", seriesKey: "F2 COOLING FASE-1", category: "cooling_tower", categoryLabel: "Cooling Tower", endpoint_url: "electric_ew22", factory: "wf2", department: "Utility", sort_order: 3 },
  { pm_id: "PM215", label: "Cooling Critical WF2", seriesKey: "F2 COOLING CRITICAL", category: "cooling_tower", categoryLabel: "Cooling Tower", endpoint_url: "electric_ew22", factory: "wf2", department: "Utility", sort_order: 4 },
  { pm_id: "PM318", label: "Cooling Fase-2 WF2", seriesKey: "F2 COOLING FASE-2", category: "cooling_tower", categoryLabel: "Cooling Tower", endpoint_url: "electric_ew23", factory: "wf2", department: "Utility", sort_order: 5 },
  { pm_id: "PM324", label: "Cooling Tower CT-Pump WF2", seriesKey: "F2 COOLING TOWER CT-PUMP", category: "cooling_tower", categoryLabel: "Cooling Tower", endpoint_url: "electric_ew23", factory: "wf2", department: "Utility", sort_order: 6 },
  { pm_id: "PM325", label: "Cooling Tower CT-Fan WF2", seriesKey: "F2 COOLING TOWER CT-FAN", category: "cooling_tower", categoryLabel: "Cooling Tower", endpoint_url: "electric_ew23", factory: "wf2", department: "Utility", sort_order: 7 },

  // 2. Boiler (2 Units)
  { pm_id: "PM184", label: "Boiler 4 WF1", seriesKey: "F1 BOILER 4", category: "boiler", categoryLabel: "Boiler", endpoint_url: "electric_ew21", factory: "wf1", department: "Utility", sort_order: 8 },
  { pm_id: "PM213", label: "Boiler-5 WF2", seriesKey: "F2 BOILER-5", category: "boiler", categoryLabel: "Boiler", endpoint_url: "electric_ew22", factory: "wf2", department: "Utility", sort_order: 9 },

  // 3. Compressed Air (5 Units)
  { pm_id: "PM140", label: "Compressed Air ZT-55 WF1", seriesKey: "F1 COMPRESSED AIR ZT-55", category: "compressed_air", categoryLabel: "Compressed Air", endpoint_url: "electric_ew21", factory: "wf1", department: "Utility", sort_order: 10 },
  { pm_id: "PM182", label: "Compressed Air ZT-30.1&2 WF1", seriesKey: "F1 COMPRESSED AIR ZT-30.1&2", category: "compressed_air", categoryLabel: "Compressed Air", endpoint_url: "electric_ew21", factory: "wf1", department: "Utility", sort_order: 11 },
  { pm_id: "PM183", label: "Compressed Air ALE-30 WF1", seriesKey: "F1 COMPRESSED AIR ALE-30", category: "compressed_air", categoryLabel: "Compressed Air", endpoint_url: "electric_ew21", factory: "wf1", department: "Utility", sort_order: 12 },
  { pm_id: "PM214", label: "Compressed Air Atlas WF2", seriesKey: "F2 COMPRESSED AIR ATLAS", category: "compressed_air", categoryLabel: "Compressed Air", endpoint_url: "electric_ew22", factory: "wf2", department: "Utility", sort_order: 13 },
  { pm_id: "PM229", label: "Kobelco ALE-250 WF2", seriesKey: "F2 KOBELCO ALE-250", category: "compressed_air", categoryLabel: "Compressed Air", endpoint_url: "electric_ew22", factory: "wf2", department: "Utility", sort_order: 14 },

  // 4. Chiller (8 Units)
  { pm_id: "PM177", label: "Chiller Prep Daikin Barat WF1", seriesKey: "F1 CHILLER PREP DAIKIN BARAT", category: "chiller", categoryLabel: "Chiller", endpoint_url: "electric_ew21", factory: "wf1", department: "HVAC", sort_order: 15 },
  { pm_id: "PM178", label: "Chiller Prep Daikin Timur WF1", seriesKey: "F1 CHILLER PREP DAIKIN TIMUR", category: "chiller", categoryLabel: "Chiller", endpoint_url: "electric_ew21", factory: "wf1", department: "HVAC", sort_order: 16 },
  { pm_id: "PM180", label: "Chiller BP WF1-U3", seriesKey: "F1 CHILLER BP WF1-U3", category: "chiller", categoryLabel: "Chiller", endpoint_url: "electric_ew21", factory: "wf1", department: "HVAC", sort_order: 17 },
  { pm_id: "PM209", label: "Chiller - WF2U2", seriesKey: "F2 CHILLER - WF2U2", category: "chiller", categoryLabel: "Chiller", endpoint_url: "electric_ew22", factory: "wf2", department: "HVAC", sort_order: 18 },
  { pm_id: "PM271", label: "Chiller RTAC 250 (RO & HVAC) WF2", seriesKey: "F2 CHILLER RTAC 250 (RO&HVAC)", category: "chiller", categoryLabel: "Chiller", endpoint_url: "electric_ew22", factory: "wf2", department: "HVAC", sort_order: 19 },
  { pm_id: "PM272", label: "Chiller RTAC 170 (RO) WF2", seriesKey: "F2 CHILLER RTAC 170 (RO)", category: "chiller", categoryLabel: "Chiller", endpoint_url: "electric_ew22", factory: "wf2", department: "HVAC", sort_order: 20 },
  { pm_id: "PM274", label: "Chiller RTAC 100 (BP) WF2", seriesKey: "F2 CHILLER RTAC 100 (BP)", category: "chiller", categoryLabel: "Chiller", endpoint_url: "electric_ew22", factory: "wf2", department: "HVAC", sort_order: 21 },
  { pm_id: "PM319", label: "Chiller RTAC-275 (Prep) WF2", seriesKey: "F2 CHILLER RTAC-275 (PREP)", category: "chiller", categoryLabel: "Chiller", endpoint_url: "electric_ew23", factory: "wf2", department: "HVAC", sort_order: 22 },

  // 5. HVAC Warehouse & Penerangan (8 Units)
  { pm_id: "PM134", label: "WH 4 Penerangan WF1", seriesKey: "F1 WH 4 PENERANGAN", category: "hvac_wh", categoryLabel: "HVAC Warehouse & Penerangan", endpoint_url: "electric_ew21", factory: "wf1", department: "Other", sort_order: 23 },
  { pm_id: "PM154", label: "Lighting WH 1 WF1", seriesKey: "F1 LIGHTING WH 1", category: "hvac_wh", categoryLabel: "HVAC Warehouse & Penerangan", endpoint_url: "electric_ew21", factory: "wf1", department: "Other", sort_order: 24 },
  { pm_id: "PM151", label: "HVAC Office Atas WF1", seriesKey: "F1 HVAC OFFICE ATAS", category: "hvac_wh", categoryLabel: "HVAC Warehouse & Penerangan", endpoint_url: "electric_ew21", factory: "wf1", department: "HVAC", sort_order: 25 },
  { pm_id: "PM179", label: "HVAC WH-3 WF1", seriesKey: "F1 HVAC WH-3", category: "hvac_wh", categoryLabel: "HVAC Warehouse & Penerangan", endpoint_url: "electric_ew21", factory: "wf1", department: "HVAC", sort_order: 26 },
  { pm_id: "PM207", label: "WH 6 WF2", seriesKey: "F2 WH 6", category: "hvac_wh", categoryLabel: "HVAC Warehouse & Penerangan", endpoint_url: "electric_ew22", factory: "wf2", department: "Other", sort_order: 27 },
  { pm_id: "PM208", label: "WH 5 WF2", seriesKey: "F2 WH 5", category: "hvac_wh", categoryLabel: "HVAC Warehouse & Penerangan", endpoint_url: "electric_ew22", factory: "wf2", department: "Other", sort_order: 28 },
  { pm_id: "PM226", label: "WH-7 WF2", seriesKey: "F2 WH-7", category: "hvac_wh", categoryLabel: "HVAC Warehouse & Penerangan", endpoint_url: "electric_ew22", factory: "wf2", department: "Other", sort_order: 29 },
  { pm_id: "PM288", label: "Penerangan PD WF2", seriesKey: "F2 Penerangan PD", category: "hvac_wh", categoryLabel: "HVAC Warehouse & Penerangan", endpoint_url: "electric_ew22", factory: "wf2", department: "Other", sort_order: 30 },

  // 6. HVAC QC & Produksi (9 Units)
  { pm_id: "PM138", label: "Full Cooling WF1-U3", seriesKey: "F1 FULL COOLING WF1-U3", category: "hvac_qc", categoryLabel: "HVAC QC & Produksi", endpoint_url: "electric_ew21", factory: "wf1", department: "Utility", sort_order: 31 },
  { pm_id: "PM153", label: "HVAC-QC WF1", seriesKey: "F1 HVAC-QC", category: "hvac_qc", categoryLabel: "HVAC QC & Produksi", endpoint_url: "electric_ew21", factory: "wf1", department: "HVAC", sort_order: 32 },
  { pm_id: "PM185", label: "HVAC WF1U3", seriesKey: "F1 HVAC WF1U3", category: "hvac_qc", categoryLabel: "HVAC QC & Produksi", endpoint_url: "electric_ew21", factory: "wf1", department: "HVAC", sort_order: 33 },
  { pm_id: "PM203", label: "Heater WF2U2", seriesKey: "F2 HEATER WF2U2", category: "hvac_qc", categoryLabel: "HVAC QC & Produksi", endpoint_url: "electric_ew22", factory: "wf2", department: "Utility", sort_order: 34 },
  { pm_id: "PM205", label: "AHU WF2UI", seriesKey: "F2 AHU WF2UI", category: "hvac_qc", categoryLabel: "HVAC QC & Produksi", endpoint_url: "electric_ew22", factory: "wf2", department: "HVAC", sort_order: 35 },
  { pm_id: "PM273", label: "Return Sample QC WF2", seriesKey: "RETURN SAMPLE QC", category: "hvac_qc", categoryLabel: "HVAC QC & Produksi", endpoint_url: "electric_ew22", factory: "wf2", department: "Other", sort_order: 36 },
  { pm_id: "PM321", label: "AHU-1 - WF2U2", seriesKey: "F2 AHU-1 - WF2U2", category: "hvac_qc", categoryLabel: "HVAC QC & Produksi", endpoint_url: "electric_ew23", factory: "wf2", department: "HVAC", sort_order: 37 },
  { pm_id: "PM322", label: "AHU-2 - WF2U2", seriesKey: "F2 AHU-2 - WF2U2", category: "hvac_qc", categoryLabel: "HVAC QC & Produksi", endpoint_url: "electric_ew23", factory: "wf2", department: "HVAC", sort_order: 38 },
  { pm_id: "PM132", label: "Main Supply QC Office & Lab WF1", seriesKey: "F1 MAIN SUPPLY QC OFFICE & LAB", category: "hvac_qc", categoryLabel: "HVAC QC & Produksi", endpoint_url: "electric_ew21", factory: "wf1", department: "Other", sort_order: 39 },

  // 7. Panel Distribusi & Water Treatment / Process (15 Units)
  { pm_id: "PM133", label: "MDP3 WF1", seriesKey: "F1 MDP3", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew21", factory: "wf1", department: "Utility", sort_order: 40 },
  { pm_id: "PM135", label: "MDP-2 WF1", seriesKey: "F1 MDP-2", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew21", factory: "wf1", department: "Utility", sort_order: 41 },
  { pm_id: "PM136", label: "MDP-1.2 WF1", seriesKey: "F1 MDP-1.2", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew21", factory: "wf1", department: "Utility", sort_order: 42 },
  { pm_id: "PM139", label: "MDP-1.1 WF1", seriesKey: "F1 MDP-1.1", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew21", factory: "wf1", department: "Utility", sort_order: 43 },
  { pm_id: "PM175", label: "ST3 WF1", seriesKey: "F1 ST3", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew21", factory: "wf1", department: "Utility", sort_order: 44 },
  { pm_id: "PM176", label: "QC Lab WF1", seriesKey: "F1 QC LAB", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew21", factory: "wf1", department: "Other", sort_order: 45 },
  { pm_id: "PM201", label: "PUTR-1 WF2", seriesKey: "F2 PUTR-1", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew22", factory: "wf2", department: "Utility", sort_order: 46 },
  { pm_id: "PM202", label: "PUTR-2 WF2", seriesKey: "F2 PUTR-2", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew22", factory: "wf2", department: "Utility", sort_order: 47 },
  { pm_id: "PM210", label: "Main Critical Panel WF2", seriesKey: "F2 MAIN CRITICAL PANEL", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew22", factory: "wf2", department: "Utility", sort_order: 48 },
  { pm_id: "PM211", label: "Panel Otoklaf WF2U1", seriesKey: "F2 PANEL OTOKLAF WF2U1", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew22", factory: "wf2", department: "Other", sort_order: 49 },
  { pm_id: "PM212", label: "Panel Otoklaf WF2U2", seriesKey: "F2 PANEL OTOKLAF WF2U2", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew22", factory: "wf2", department: "Other", sort_order: 50 },
  { pm_id: "PM320", label: "WT-DU-PSG WF2", seriesKey: "F2 WT-DU-PSG", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew23", factory: "wf2", department: "Utility", sort_order: 51 },
  { pm_id: "PM323", label: "PW Generation - RO WF2", seriesKey: "F2 PW GENERATION - RO", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew23", factory: "wf2", department: "Utility", sort_order: 52 },
  { pm_id: "PM327", label: "PUTR-NEW WF2", seriesKey: "F2 PUTR-NEW", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew23", factory: "wf2", department: "Utility", sort_order: 53 },
  { pm_id: "PM337", label: "MCC BP 7 WF2", seriesKey: "F2 MCC BP 7", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew23", factory: "wf2", department: "Other", sort_order: 54 },

  // 8. Incoming Cubicles (3 Units)
  { pm_id: "PM410", label: "Incoming Cubicle PLN (PM8000)", seriesKey: "incoming cubicle pln", category: "cubicles", categoryLabel: "Incoming Cubicles", endpoint_url: "electric_pln", factory: "wf2", department: "Utility", sort_order: 55 },
  { pm_id: "PM411", label: "Incoming Cubicle WF1 (PM5560)", seriesKey: "incoming cubicle WF1", category: "cubicles", categoryLabel: "Incoming Cubicles", endpoint_url: "electric_wf1", factory: "wf1", department: "Utility", sort_order: 56 },
  { pm_id: "PM412", label: "Incoming Cubicle WF2 (PM5560)", seriesKey: "incoming cubicle WF2", category: "cubicles", categoryLabel: "Incoming Cubicles", endpoint_url: "electric_wf2", factory: "wf2", department: "Utility", sort_order: 57 }
];

export const getEquipmentItemsHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const pool = getPostgresPool();
    let pgRes = await pool.query(
      `SELECT id, config_type, config_key, label, value, sort_order, enabled, created_at, updated_at 
       FROM electricity_config 
       WHERE config_type = 'equipment_display' 
       ORDER BY sort_order ASC, id ASC`
    );

    // Auto-seed default 57 items if table is empty
    if (pgRes.rows.length === 0) {
      for (const item of DEFAULT_EQUIPMENT_DISPLAY_ITEMS) {
        const cleanKey = item.pm_id.toLowerCase();
        const itemVal = {
          pm_id: item.pm_id,
          seriesKey: item.seriesKey,
          category: item.category,
          categoryLabel: item.categoryLabel,
          endpoint_url: item.endpoint_url,
          factory: item.factory,
          department: item.department,
          is_new_pm: false
        };
        await pool.query(
          `INSERT INTO electricity_config (config_type, config_key, label, value, sort_order, enabled, updated_at)
           VALUES ('equipment_display', $1, $2, $3, $4, true, NOW())
           ON CONFLICT (config_type, config_key) DO NOTHING`,
          [cleanKey, item.label, JSON.stringify(itemVal), item.sort_order]
        );
      }
      pgRes = await pool.query(
        `SELECT id, config_type, config_key, label, value, sort_order, enabled, created_at, updated_at 
         FROM electricity_config 
         WHERE config_type = 'equipment_display' 
         ORDER BY sort_order ASC, id ASC`
      );
    }

    // Merge any PM registered in the Master Registry (`pm_registry` or baseline 59 catalog)
    // that doesn't yet have an equipment_display row as `enabled: false` (available to add!)
    const masterCatalog = await ensureDynamicPmCatalogLoaded();
    const existingPmKeys = new Set<string>();
    for (const r of pgRes.rows) {
      const val = r.value || {};
      const pmTok = normalizeRegistryPmId(String(val.pm_id || r.config_key || ""));
      if (pmTok) existingPmKeys.add(pmTok);
    }

    const mergedRows = [...pgRes.rows];
    let syntheticId = -1;
    for (const meta of masterCatalog) {
      const pmTok = normalizeRegistryPmId(meta.pmId);
      if (!pmTok || existingPmKeys.has(pmTok)) continue;
      mergedRows.push({
        id: syntheticId--,
        config_type: "equipment_display",
        config_key: pmTok.toLowerCase(),
        label: meta.name,
        value: {
          pm_id: pmTok,
          seriesKey: meta.name,
          category: meta.category || "custom",
          categoryLabel: meta.area || "Kustom / Lainnya",
          endpoint_url: meta.endpointUrl || `electric_${meta.groupId}`,
          factory: meta.factory === "Factory 1" ? "wf1" : "wf2",
          group_id: meta.groupId,
          department: meta.department || "Utility",
          model: meta.model || "Power Meter",
          is_new_pm: Boolean(meta.isDynamic),
          is_registered_only: true,
          registered_at: meta.registeredAt || undefined
        },
        sort_order: 999,
        enabled: false,
        created_at: meta.registeredAt || null,
        updated_at: meta.registeredAt || null
      });
    }

    res.json({ success: true, data: mergedRows });
  } catch (err) {
    next(err);
  }
};

export const upsertEquipmentItemHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { config_key, label, value, sort_order, enabled } = req.body;
    if (!label) {
      res.status(400).json({ error: "label is required" });
      return;
    }
    const pool = getPostgresPool();
    const rawPmId = String(value?.pm_id || config_key || label).toUpperCase().replace(/[^A-Z0-9_]/g, "");
    const resolvedPmId = rawPmId.startsWith("PM") ? rawPmId : `PM_${rawPmId}`;
    const cleanKey = (config_key || resolvedPmId).toLowerCase().replace(/[^a-z0-9_]/g, "");

    const pgRes = await pool.query(
      `INSERT INTO electricity_config (config_type, config_key, label, value, sort_order, enabled, updated_at)
       VALUES ('equipment_display', $1, $2, $3, $4, $5, NOW())
       ON CONFLICT (config_type, config_key)
       DO UPDATE SET label = EXCLUDED.label, value = EXCLUDED.value, sort_order = EXCLUDED.sort_order, enabled = EXCLUDED.enabled, updated_at = NOW()
       RETURNING id, config_type, config_key, label, value, sort_order, enabled`,
      [cleanKey, label, JSON.stringify(value || {}), sort_order ?? 0, enabled !== false]
    );

    const io = getSocketServer();
    if (io) {
      io.emit("electricity:equipment_config_updated", { action: "upsert", item: pgRes.rows[0] });
    }

    res.json({ success: true, data: pgRes.rows[0] });
  } catch (err) {
    next(err);
  }
};

export const toggleEquipmentItemHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { config_key, enabled, label, category, categoryLabel } = req.body;
    if (!config_key) {
      res.status(400).json({ error: "config_key is required" });
      return;
    }
    const pool = getPostgresPool();
    const cleanKey = String(config_key).toLowerCase().trim();
    const nextEnabled = Boolean(enabled);

    let pgRes = await pool.query(
      `UPDATE electricity_config 
       SET enabled = $1, updated_at = NOW() 
       WHERE config_type = 'equipment_display' AND config_key = $2
       RETURNING id, config_key, label, value, enabled`,
      [nextEnabled, cleanKey]
    );

    // If not yet in equipment_display (e.g. newly onboarded PM from Power Meter Monitoring), upsert from Master Registry
    if (pgRes.rows.length === 0) {
      await ensureDynamicPmCatalogLoaded();
      const pmTok = normalizeRegistryPmId(cleanKey);
      const meta = resolvePmMeta(pmTok);
      const resolvedLabel = String(label || meta.name || pmTok).trim();
      const resolvedCat = String(category || meta.category || "custom").trim();
      const resolvedCatLabel = String(categoryLabel || meta.area || "Kustom / Lainnya").trim();
      const itemVal = {
        pm_id: pmTok,
        seriesKey: resolvedLabel,
        category: resolvedCat,
        categoryLabel: resolvedCatLabel,
        endpoint_url: meta.endpointUrl || `electric_${meta.groupId}`,
        factory: meta.factory === "Factory 1" ? "wf1" : "wf2",
        group_id: meta.groupId,
        department: meta.department || "Utility",
        model: meta.model || "Power Meter",
        is_new_pm: Boolean(meta.isDynamic),
        registered_at: meta.registeredAt || new Date().toISOString()
      };
      pgRes = await pool.query(
        `INSERT INTO electricity_config (config_type, config_key, label, value, sort_order, enabled, updated_at)
         VALUES ('equipment_display', $1, $2, $3, 999, $4, NOW())
         ON CONFLICT (config_type, config_key)
         DO UPDATE SET label = EXCLUDED.label, value = EXCLUDED.value, enabled = EXCLUDED.enabled, updated_at = NOW()
         RETURNING id, config_key, label, value, enabled`,
        [cleanKey, resolvedLabel, JSON.stringify(itemVal), nextEnabled]
      );
    } else if (category || categoryLabel || label) {
      const row = pgRes.rows[0];
      const curVal = row.value && typeof row.value === "object" ? row.value : {};
      const nextVal = {
        ...curVal,
        ...(category ? { category } : {}),
        ...(categoryLabel ? { categoryLabel } : {})
      };
      const nextLabel = label ? String(label).trim() : row.label;
      pgRes = await pool.query(
        `UPDATE electricity_config
         SET label = $1, value = $2, updated_at = NOW()
         WHERE id = $3
         RETURNING id, config_key, label, value, enabled`,
        [nextLabel, JSON.stringify(nextVal), row.id]
      );
    }

    const io = getSocketServer();
    if (io) {
      io.emit("electricity:equipment_config_updated", { action: "toggle", config_key: cleanKey, enabled: nextEnabled });
    }

    res.json({ success: true, data: pgRes.rows[0] });
  } catch (err) {
    next(err);
  }
};

// ═════════════════════════════════════════════════════════════════════════════
// SUB-DISTRIBUTION POWER METERS DISPLAY CONFIGURATION (config_type = 'sub_distribution_display')
// Existing 59 baseline PMs default to enabled = true; newly onboarded PMs from Power Meter
// Monitoring default to enabled = false until user clicks Add / Show in Sub-Distribution.
// ═════════════════════════════════════════════════════════════════════════════
export const getSubDistributionItemsHandler = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const pool = getPostgresPool();
    const masterCatalog = await ensureDynamicPmCatalogLoaded();

    let pgRes = await pool.query(
      `SELECT id, config_type, config_key, label, value, sort_order, enabled, created_at, updated_at
       FROM electricity_config
       WHERE config_type = 'sub_distribution_display'
       ORDER BY sort_order ASC, id ASC`
    );

    // Auto-seed existing baseline PM_CATALOG (59 units) as enabled=true on first access
    if (pgRes.rows.length === 0) {
      for (let i = 0; i < PM_CATALOG.length; i++) {
        const m = PM_CATALOG[i];
        const pmTok = normalizeRegistryPmId(m.pmId);
        const val = {
          pm_id: pmTok,
          group_id: m.groupId,
          factory: m.factory,
          area: m.area,
          model: m.model || "Power Meter",
          endpoint_url: m.endpointUrl || `electric_${m.groupId}`,
          is_new_pm: false
        };
        await pool.query(
          `INSERT INTO electricity_config (config_type, config_key, label, value, sort_order, enabled, updated_at)
           VALUES ('sub_distribution_display', $1, $2, $3, $4, true, NOW())
           ON CONFLICT (config_type, config_key) DO NOTHING`,
          [pmTok.toLowerCase(), m.name, JSON.stringify(val), i + 1]
        );
      }
      pgRes = await pool.query(
        `SELECT id, config_type, config_key, label, value, sort_order, enabled, created_at, updated_at
         FROM electricity_config
         WHERE config_type = 'sub_distribution_display'
         ORDER BY sort_order ASC, id ASC`
      );
    }

    const rowByPm = new Map<string, any>();
    for (const row of pgRes.rows) {
      const val = row.value && typeof row.value === "object" ? row.value : {};
      const pmTok = normalizeRegistryPmId(String(val.pm_id || row.config_key || ""));
      if (pmTok) rowByPm.set(pmTok, row);
    }

    const items = masterCatalog.map((meta, idx) => {
      const pmTok = normalizeRegistryPmId(meta.pmId);
      const saved = rowByPm.get(pmTok);
      if (saved) {
        return {
          ...saved,
          pmId: pmTok,
          name: saved.label || meta.name,
          groupId: String(saved.value?.group_id || meta.groupId || "ew23").toLowerCase(),
          factory: saved.value?.factory || meta.factory,
          area: saved.value?.area || meta.area,
          model: saved.value?.model || meta.model || "Power Meter",
          isDynamic: Boolean(meta.isDynamic),
          enabled: saved.enabled !== false
        };
      }
      return {
        id: -(idx + 1),
        config_type: "sub_distribution_display",
        config_key: pmTok.toLowerCase(),
        pmId: pmTok,
        name: meta.name,
        label: meta.name,
        groupId: (meta.groupId || "ew23").toLowerCase(),
        factory: meta.factory,
        area: meta.area,
        model: meta.model || "Power Meter",
        isDynamic: Boolean(meta.isDynamic),
        isRegisteredOnly: true,
        enabled: !meta.isDynamic,
        value: {
          pm_id: pmTok,
          group_id: meta.groupId,
          factory: meta.factory,
          area: meta.area,
          model: meta.model || "Power Meter",
          endpoint_url: meta.endpointUrl || `electric_${meta.groupId}`,
          is_new_pm: Boolean(meta.isDynamic)
        }
      };
    });

    res.json({ success: true, data: items });
  } catch (err) {
    next(err);
  }
};

export const toggleSubDistributionItemHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rawPmId = String(req.body?.pmId || req.body?.pm_id || req.body?.config_key || "").trim();
    if (!rawPmId) {
      res.status(400).json({ success: false, error: "pmId wajib diisi." });
      return;
    }
    const pmTok = normalizeRegistryPmId(rawPmId);
    const nextEnabled = Boolean(req.body?.enabled);
    await ensureDynamicPmCatalogLoaded();
    const meta = resolvePmMeta(pmTok);
    const groupId = String(req.body?.groupId || req.body?.group_id || meta.groupId || "ew23").toLowerCase();
    const label = String(req.body?.name || req.body?.label || meta.name || pmTok).trim();

    const val = {
      pm_id: pmTok,
      group_id: groupId,
      factory: meta.factory,
      area: meta.area,
      model: meta.model || "Power Meter",
      endpoint_url: meta.endpointUrl || `electric_${groupId}`,
      is_new_pm: Boolean(meta.isDynamic)
    };

    const pool = getPostgresPool();
    const pgRes = await pool.query(
      `INSERT INTO electricity_config (config_type, config_key, label, value, sort_order, enabled, updated_at)
       VALUES ('sub_distribution_display', $1, $2, $3, 500, $4, NOW())
       ON CONFLICT (config_type, config_key)
       DO UPDATE SET label = EXCLUDED.label, value = EXCLUDED.value, enabled = EXCLUDED.enabled, updated_at = NOW()
       RETURNING id, config_key, label, value, enabled`,
      [pmTok.toLowerCase(), label, JSON.stringify(val), nextEnabled]
    );

    const io = getSocketServer();
    if (io) {
      io.emit("electricity:sub_distribution_updated", { action: "toggle", pmId: pmTok, enabled: nextEnabled });
    }

    res.json({ success: true, data: pgRes.rows[0] });
  } catch (err) {
    next(err);
  }
};

export const batchToggleSubDistributionItemsHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const pmIds: string[] = Array.isArray(req.body?.pmIds) ? req.body.pmIds : [];
    const nextEnabled = Boolean(req.body?.enabled);
    if (pmIds.length === 0) {
      res.status(400).json({ success: false, error: "pmIds array wajib diisi." });
      return;
    }
    await ensureDynamicPmCatalogLoaded();
    const pool = getPostgresPool();

    for (const rawId of pmIds) {
      const pmTok = normalizeRegistryPmId(String(rawId || ""));
      if (!pmTok) continue;
      const meta = resolvePmMeta(pmTok);
      const val = {
        pm_id: pmTok,
        group_id: meta.groupId,
        factory: meta.factory,
        area: meta.area,
        model: meta.model || "Power Meter",
        endpoint_url: meta.endpointUrl || `electric_${meta.groupId}`,
        is_new_pm: Boolean(meta.isDynamic)
      };
      await pool.query(
        `INSERT INTO electricity_config (config_type, config_key, label, value, sort_order, enabled, updated_at)
         VALUES ('sub_distribution_display', $1, $2, $3, 500, $4, NOW())
         ON CONFLICT (config_type, config_key)
         DO UPDATE SET label = EXCLUDED.label, value = EXCLUDED.value, enabled = EXCLUDED.enabled, updated_at = NOW()`,
        [pmTok.toLowerCase(), meta.name, JSON.stringify(val), nextEnabled]
      );
    }

    const io = getSocketServer();
    if (io) {
      io.emit("electricity:sub_distribution_updated", { action: "batch_toggle", count: pmIds.length, enabled: nextEnabled });
    }

    res.json({ success: true, count: pmIds.length, enabled: nextEnabled });
  } catch (err) {
    next(err);
  }
};

export const deleteEquipmentItemHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { configKey } = req.params;
    if (!configKey) {
      res.status(400).json({ error: "configKey is required" });
      return;
    }
    const pool = getPostgresPool();
    await pool.query(
      `DELETE FROM electricity_config WHERE config_type = 'equipment_display' AND config_key = $1`,
      [String(configKey).toLowerCase()]
    );

    const io = getSocketServer();
    if (io) {
      io.emit("electricity:equipment_config_updated", { action: "delete", configKey });
    }

    res.json({ success: true, message: `Item '${configKey}' berhasil dihapus dari tampilan` });
  } catch (err) {
    next(err);
  }
};

export const reorderEquipmentItemsHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { items } = req.body;
    if (!Array.isArray(items)) {
      res.status(400).json({ error: "items array is required" });
      return;
    }

    const pool = getPostgresPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      for (const item of items) {
        const cleanKey = String(item.config_key || item.pm_id).toLowerCase().replace(/[^a-z0-9_]/g, "");
        if (!cleanKey) continue;

        const curRes = await client.query(
          `SELECT value FROM electricity_config WHERE config_type = 'equipment_display' AND config_key = $1`,
          [cleanKey]
        );
        if (curRes.rows.length > 0) {
          const curVal = typeof curRes.rows[0].value === "object" && curRes.rows[0].value !== null
            ? curRes.rows[0].value
            : JSON.parse(curRes.rows[0].value || "{}");

          const updatedVal = {
            ...curVal,
            category: item.category || curVal.category,
            categoryLabel: item.categoryLabel || curVal.categoryLabel,
            row: item.row !== undefined ? item.row : curVal.row,
            span: item.span !== undefined ? item.span : curVal.span,
            align: item.align !== undefined ? item.align : curVal.align,
            sort_order: item.sort_order !== undefined ? item.sort_order : curVal.sort_order
          };

          await client.query(
            `UPDATE electricity_config 
             SET sort_order = $1, value = $2, updated_at = NOW() 
             WHERE config_type = 'equipment_display' AND config_key = $3`,
            [item.sort_order ?? 0, JSON.stringify(updatedVal), cleanKey]
          );
        } else {
          const newVal = {
            pm_id: String(item.pm_id || cleanKey).toUpperCase(),
            category: item.category || "custom",
            categoryLabel: item.categoryLabel || "Kustom",
            row: item.row !== undefined ? item.row : 0,
            span: item.span || "full",
            align: item.align || "center",
            sort_order: item.sort_order ?? 0
          };
          await client.query(
            `INSERT INTO electricity_config (config_type, config_key, label, value, sort_order, enabled, updated_at)
             VALUES ('equipment_display', $1, $2, $3, $4, true, NOW())
             ON CONFLICT (config_type, config_key) DO UPDATE
             SET sort_order = EXCLUDED.sort_order, value = EXCLUDED.value, updated_at = NOW()`,
            [cleanKey, item.label || cleanKey, JSON.stringify(newVal), item.sort_order ?? 0]
          );
        }
      }
      await client.query("COMMIT");

      const io = getSocketServer();
      if (io) {
        io.emit("electricity:equipment_config_updated", { action: "reorder", count: items.length });
      }

      res.json({ success: true, count: items.length });
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  } catch (err) {
    next(err);
  }
};

export const renameEquipmentCategoryHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { category, newCategoryLabel } = req.body;
    if (!category || !newCategoryLabel) {
      res.status(400).json({ error: "category and newCategoryLabel are required" });
      return;
    }

    const pool = getPostgresPool();
    const cleanCat = String(category).trim();
    const cleanLabel = String(newCategoryLabel).trim();

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const rowsRes = await client.query(
        `SELECT id, value FROM electricity_config 
         WHERE config_type = 'equipment_display' AND value->>'category' = $1`,
        [cleanCat]
      );

      for (const row of rowsRes.rows) {
        const curVal = typeof row.value === "object" && row.value !== null
          ? row.value
          : JSON.parse(row.value || "{}");

        curVal.categoryLabel = cleanLabel;

        await client.query(
          `UPDATE electricity_config SET value = $1, updated_at = NOW() WHERE id = $2`,
          [JSON.stringify(curVal), row.id]
        );
      }

      await client.query("COMMIT");

      const io = getSocketServer();
      if (io) {
        io.emit("electricity:equipment_config_updated", { action: "rename_category", category: cleanCat, newCategoryLabel: cleanLabel });
      }

      res.json({ success: true, updatedCount: rowsRes.rows.length, newCategoryLabel: cleanLabel });
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  } catch (err) {
    next(err);
  }
};

const CORE_PM_ENDPOINTS: {
  value: string;
  alias: string;
  url: string;
  label: string;
  defaultFactory: "wf1" | "wf2";
}[] = [
  {
    value: "electric_ew21",
    alias: "electric_ew21",
    url: "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_ew21",
    label: "Endpoint EW21 — Factory 1 / WF1 (electric_ew21)",
    defaultFactory: "wf1"
  },
  {
    value: "electric_ew22",
    alias: "electric_ew22",
    url: "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_ew22",
    label: "Endpoint EW22 — Factory 2 / WF2 (electric_ew22)",
    defaultFactory: "wf2"
  },
  {
    value: "electric_ew23",
    alias: "electric_ew23",
    url: "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_ew23",
    label: "Endpoint EW23 — Factory 2 Sub / EW23 (electric_ew23)",
    defaultFactory: "wf2"
  },
  {
    value: "electric_pln",
    alias: "electric_pln",
    url: "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_pln",
    label: "Endpoint PLN — Incoming Cubicle PLN (electric_pln)",
    defaultFactory: "wf2"
  },
  {
    value: "electric_wf1",
    alias: "electric_wf1",
    url: "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_wf1",
    label: "Endpoint WF1 — Incoming Cubicle WF1 (electric_wf1)",
    defaultFactory: "wf1"
  },
  {
    value: "electric_wf2",
    alias: "electric_wf2",
    url: "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_wf2",
    label: "Endpoint WF2 — Incoming Cubicle WF2 (electric_wf2)",
    defaultFactory: "wf2"
  }
];

const RESERVED_CUBICLE_TOKENS = new Set([
  "PM",
  "PM_UNKNOWN",
  "PM8000",
  "PM5500",
  "PM5560",
  "PM5500_WF1",
  "PM5500_WF2",
  "PM5560_WF1",
  "PM5560_WF2"
]);

const normalizePmIdToken = (raw: string): string => {
  const up = String(raw || "").toUpperCase().trim().replace(/[^A-Z0-9_]/g, "");
  if (!up) return "";
  const withPrefix = up.startsWith("PM") ? up : `PM${up}`;
  return withPrefix.replace(/^PM_(\d+[A-Z0-9]*)$/, "PM$1");
};

const extractPmIdsFromKey = (rawKey: string): string[] => {
  if (!rawKey || typeof rawKey !== "string") return [];
  // Strip known feeder prefixes like Status_PM5500_WF1_PM132 -> Status_PM132
  const cleaned = rawKey.replace(/PM(?:5500|5560|8000)(?:_WF[12])?_/gi, "");
  const results: string[] = [];

  // 1. Suffix match e.g. Active_Power_Total_PM181, VoltAB_pm291, Active_Power_PM_CHILLER3
  const suffixNum = cleaned.match(/(?:^|_)(?:PM|pm)_?(\d+[A-Z0-9]*)$/);
  if (suffixNum) {
    const id = `PM${suffixNum[1].toUpperCase()}`;
    if (!RESERVED_CUBICLE_TOKENS.has(id)) results.push(id);
    return results;
  }

  const suffixCustom = cleaned.match(/(?:^|_)(PM_[A-Z0-9_]+)$/i);
  if (suffixCustom) {
    const id = normalizePmIdToken(suffixCustom[1]);
    if (id && !RESERVED_CUBICLE_TOKENS.has(id)) results.push(id);
    return results;
  }

  // 2. Prefix or exact match e.g. PM181, PM181_Active_Power
  const prefixMatch = cleaned.match(/^(?:PM|pm)_?(\d+[A-Z0-9]*)(?:_|$)/);
  if (prefixMatch) {
    const id = `PM${prefixMatch[1].toUpperCase()}`;
    if (!RESERVED_CUBICLE_TOKENS.has(id)) results.push(id);
    return results;
  }

  // 3. Any embedded _PM123_ token
  const regex = /(?:^|_)(?:PM|pm)_?(\d+[A-Z0-9]*)(?:_|$)/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(cleaned)) !== null) {
    const id = `PM${m[1].toUpperCase()}`;
    if (!RESERVED_CUBICLE_TOKENS.has(id)) results.push(id);
  }
  return results;
};

const fetchLiveEndpointPayload = async (endpointOrUrl: string): Promise<{ ok: boolean; data: any; resolvedUrl: string; error?: string }> => {
  const clean = String(endpointOrUrl || "").trim();
  const coreMatch = CORE_PM_ENDPOINTS.find(
    (e) => e.alias.toLowerCase() === clean.toLowerCase() || e.url.toLowerCase() === clean.toLowerCase()
  );

  const candidateUrls: string[] = [];
  if (coreMatch) {
    candidateUrls.push(
      `http://10.3.164.3:8088/system/webdev/Utility_Dashboard/${coreMatch.alias}`,
      `http://10.3.161.3:8088/system/webdev/Utility_Dashboard/${coreMatch.alias}`
    );
  } else if (clean.startsWith("http://") || clean.startsWith("https://")) {
    candidateUrls.push(clean);
    if (clean.includes("10.3.164.3:8088")) {
      candidateUrls.push(clean.replace("10.3.164.3:8088", "10.3.161.3:8088"));
    }
  } else {
    candidateUrls.push(
      `http://10.3.164.3:8088/system/webdev/Utility_Dashboard/${clean}`,
      `http://10.3.161.3:8088/system/webdev/Utility_Dashboard/${clean}`
    );
  }

  let lastError = "Gagal menghubungi endpoint";
  for (const url of candidateUrls) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);
    try {
      const fetchRes = await fetch(url, {
        method: "GET",
        headers: { "Cache-Control": "no-cache", "Pragma": "no-cache" },
        signal: controller.signal
      });
      clearTimeout(timeoutId);
      if (!fetchRes.ok) {
        lastError = `HTTP ${fetchRes.status}: ${fetchRes.statusText}`;
        continue;
      }
      const data = await fetchRes.json();
      return { ok: true, data, resolvedUrl: url };
    } catch (err: any) {
      clearTimeout(timeoutId);
      lastError = err?.name === "AbortError" ? "Koneksi ke endpoint timeout" : (err?.message || "Network error");
    }
  }

  return { ok: false, data: null, resolvedUrl: candidateUrls[0] || clean, error: lastError };
};

const extractPmTelemetryFromPayload = (apiData: any, pmId: string) => {
  const normPmId = normalizePmIdToken(pmId);
  const cleanNum = normPmId.replace(/\D/g, "");

  const inspectObj = Array.isArray(apiData)
    ? (apiData.find((p: any) => {
        if (!p || typeof p !== "object") return false;
        if (normalizePmIdToken(String(p.pm_id || p.pm || "")) === normPmId) return true;
        return Object.keys(p).some((k) => extractPmIdsFromKey(k).includes(normPmId));
      }) || {})
    : (apiData && typeof apiData === "object"
        ? (apiData[normPmId] && typeof apiData[normPmId] === "object" ? apiData[normPmId] : apiData)
        : {});

  const allKeys = Object.keys(inspectObj || {});
  const pmSpecificKeys = allKeys.filter((k) => {
    const ids = extractPmIdsFromKey(k);
    return ids.includes(normPmId);
  });
  const detectedFields = (pmSpecificKeys.length > 0 ? pmSpecificKeys : allKeys).slice(0, 24);

  const getVal = (prefixList: string[]): number | null => {
    for (const p of prefixList) {
      const candidateKeys = [
        `${p}_${normPmId}`,
        `${p}_${normPmId.toLowerCase()}`,
        ...(cleanNum ? [
          `${p}_PM${cleanNum}`,
          `${p}_pm${cleanNum}`,
          `${p}_${cleanNum}`,
          `${p}__PM${cleanNum}`,
          `${p}__pm${cleanNum}`
        ] : []),
        `${p}__${normPmId}`,
        // Only fall back to bare prefix if inspectObj is a dedicated single-PM object
        ...(pmSpecificKeys.length === 0 ? [p] : [])
      ];
      for (const ck of candidateKeys) {
        if (inspectObj[ck] !== undefined && inspectObj[ck] !== null && inspectObj[ck] !== "") {
          const num = Number(inspectObj[ck]);
          if (!isNaN(num)) return num;
        }
      }
    }
    return null;
  };

  const getStatus = (): boolean => {
    const statusCandidates = [
      `Status_${normPmId}`,
      `Status_${normPmId.toLowerCase()}`,
      `Status_PM5500_WF1_${normPmId}`,
      `Status_PM5500_WF1_${normPmId.toLowerCase()}`,
      `Status_PM5500_WF2_${normPmId}`,
      `Status_PM5500_WF2_${normPmId.toLowerCase()}`,
      `Status__${normPmId}`,
      ...(cleanNum ? [`Status_PM${cleanNum}`, `Status_pm${cleanNum}`] : []),
      ...(pmSpecificKeys.length === 0 ? ["Status", "status"] : [])
    ];
    for (const sk of statusCandidates) {
      if (inspectObj[sk] !== undefined && inspectObj[sk] !== null) {
        const val = inspectObj[sk];
        if (typeof val === "boolean") return val;
        const num = Number(val);
        if (!isNaN(num)) return num === 1;
        return val === "1" || String(val).toLowerCase() === "true";
      }
    }
    return true;
  };

  return {
    detectedFields,
    status: getStatus(),
    volt_ab: getVal(["VoltAB", "Volt_AB", "VR", "V_AB"]),
    volt_bc: getVal(["VoltBC", "Volt_BC", "VS", "V_BC"]),
    volt_ca: getVal(["VoltCA", "Volt_CA", "VT", "V_CA"]),
    volt_ll: getVal(["Volt_LL", "VoltLL", "VLL"]),
    current_a: getVal(["Current_A", "CurrentA", "IR", "I_A"]),
    current_b: getVal(["Current_B", "CurrentB", "IS", "I_B"]),
    current_c: getVal(["Current_C", "CurrentC", "IT", "I_C"]),
    frequency: getVal(["Frequency", "Freq", "Hz"]) ?? 50.0,
    active_power_total: getVal(["Active_Power_Total", "Active_Power", "Power", "kW", "ActivePower", "Scale_Total_KW"]),
    reactive_power_total: getVal(["Reactive_Power_Total", "Reactive_Power", "kVAR"]),
    apparent_power_total: getVal(["Apparent_Power_Total", "Apparent_Power", "kVA"]),
    power_factor: getVal(["Power_Factor", "PF"]),
    voltage_unbalance: getVal(["Volatage_Unbalance", "Voltage_Unbalance"]),
    current_unbalance: getVal(["Current_Umbalance", "Current_Unbalance"]),
    thd_volt_a: getVal(["THD_Volt_A"]),
    thd_volt_b: getVal(["THD_Volt_B"]),
    thd_volt_c: getVal(["THD_Volt_C"]),
    thd_current_a: getVal(["THD_Current_A"]),
    thd_current_b: getVal(["THD_Current_B"]),
    thd_current_c: getVal(["THD_Current_C"]),
    active_energy: getVal(["ActiveEnergy", "Active_Energy", "Energy", "total_kwh", "Total_KWH", "kWh", "Total_kWh"]),
    kvarh: getVal(["KVARH", "kvarh", "KVarh", "Kvarh", "ReactiveEnergy", "Reactive_Energy", "Total_Reactive_Energy", "Total_KVARH"]),
    kvah: getVal(["KVAH", "kvah", "KVAh", "Kvah", "ApparentEnergy", "Apparent_Energy", "Total_Apparent_Energy", "Total_KVAH"])
  };
};

export const discoverEndpointPmsHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const pool = getPostgresPool();
    const selectedEndpoint = typeof req.query.endpoint === "string" ? req.query.endpoint.trim() : "";

    // 1. Build list of stored endpoints from core PMs + electricity_config + api_sources
    const endpointMap = new Map<string, {
      value: string;
      alias: string;
      url: string;
      label: string;
      defaultFactory: "wf1" | "wf2";
    }>();

    for (const ep of CORE_PM_ENDPOINTS) {
      endpointMap.set(ep.alias.toLowerCase(), ep);
    }

    try {
      const cfgEpRes = await pool.query(`
        SELECT DISTINCT trim(value->>'endpoint_url') AS endpoint_url, value->>'factory' AS factory
        FROM electricity_config
        WHERE value->>'endpoint_url' IS NOT NULL AND length(trim(value->>'endpoint_url')) > 0
      `);
      for (const r of cfgEpRes.rows) {
        const rawEp = String(r.endpoint_url || "").trim();
        if (!rawEp) continue;
        const matchCore = CORE_PM_ENDPOINTS.find(
          (c) => c.alias.toLowerCase() === rawEp.toLowerCase() || c.url.toLowerCase() === rawEp.toLowerCase()
        );
        if (!matchCore && !endpointMap.has(rawEp.toLowerCase())) {
          const defFact = String(r.factory || "").toLowerCase().includes("2") ? "wf2" : "wf1";
          endpointMap.set(rawEp.toLowerCase(), {
            value: rawEp,
            alias: rawEp,
            url: rawEp,
            label: `${rawEp} (Endpoint Kustom Tersimpan)`,
            defaultFactory: defFact
          });
        }
      }
    } catch {}

    try {
      const srcRes = await pool.query(`
        SELECT DISTINCT name, trim(url) AS url
        FROM api_sources
        WHERE unit_id LIKE 'electric%' AND url IS NOT NULL AND length(trim(url)) > 0
      `);
      for (const r of srcRes.rows) {
        const rawUrl = String(r.url || "").trim();
        if (!rawUrl) continue;
        const matchCore = CORE_PM_ENDPOINTS.find(
          (c) => c.alias.toLowerCase() === rawUrl.toLowerCase() || c.url.toLowerCase() === rawUrl.toLowerCase()
        );
        if (!matchCore && !endpointMap.has(rawUrl.toLowerCase())) {
          endpointMap.set(rawUrl.toLowerCase(), {
            value: rawUrl,
            alias: r.name || rawUrl,
            url: rawUrl,
            label: r.name ? `${r.name} — ${rawUrl}` : rawUrl,
            defaultFactory: "wf1"
          });
        }
      }
    } catch {}

    const endpoints = Array.from(endpointMap.values());

    if (!selectedEndpoint) {
      res.json({
        success: true,
        endpointReachable: true,
        endpoints,
        storedEndpoints: endpoints,
        unregisteredPms: [],
        totalDetectedInApi: 0,
        totalDetectedPmsOnEndpoint: 0,
        alreadyRegisteredCount: 0
      });
      return;
    }

    // 2. Gather all PM IDs already registered in the system (STANDARD_METERS + DEFAULT_EQUIPMENT_DISPLAY_ITEMS + electricity_config)
    const registeredPmIds = new Set<string>();
    for (const m of STANDARD_METERS) {
      registeredPmIds.add(normalizePmIdToken(m.pm_id));
    }
    for (const item of DEFAULT_EQUIPMENT_DISPLAY_ITEMS) {
      registeredPmIds.add(normalizePmIdToken(item.pm_id));
    }
    for (const tok of RESERVED_CUBICLE_TOKENS) {
      registeredPmIds.add(tok);
    }

    try {
      const regRes = await pool.query(`
        SELECT config_key, value
        FROM electricity_config
        WHERE config_type IN ('pm_registry', 'equipment_display', 'consumption_fact_1', 'consumption_fact_2', 'realtime_fact_1', 'realtime_fact_2')
      `);
      for (const r of regRes.rows) {
        const val = r.value || {};
        if (val.pm_id) registeredPmIds.add(normalizePmIdToken(String(val.pm_id)));
        if (val.json_key) registeredPmIds.add(normalizePmIdToken(String(val.json_key)));
        if (r.config_key) registeredPmIds.add(normalizePmIdToken(String(r.config_key)));
      }
    } catch {}

    // 3. Fetch live payload from the selected endpoint and extract all PM IDs present in API
    const liveRes = await fetchLiveEndpointPayload(selectedEndpoint);
    if (!liveRes.ok || !liveRes.data) {
      res.json({
        success: false,
        endpointReachable: false,
        endpointError: `Gagal membaca endpoint '${selectedEndpoint}': ${liveRes.error || "Endpoint tidak merespons"}`,
        message: `Gagal membaca endpoint '${selectedEndpoint}': ${liveRes.error || "Endpoint tidak merespons"}`,
        endpoint: selectedEndpoint,
        resolvedUrl: liveRes.resolvedUrl,
        endpoints,
        storedEndpoints: endpoints,
        unregisteredPms: [],
        totalDetectedInApi: 0,
        totalDetectedPmsOnEndpoint: 0,
        alreadyRegisteredCount: 0
      });
      return;
    }

    const apiData = liveRes.data;
    const allDetectedPmIds = new Set<string>();

    // Handle single-cubicle endpoints explicitly
    const epLower = selectedEndpoint.toLowerCase();
    if (epLower.includes("electric_pln")) allDetectedPmIds.add("PM410");
    if (epLower.includes("electric_wf1")) allDetectedPmIds.add("PM411");
    if (epLower.includes("electric_wf2")) allDetectedPmIds.add("PM412");

    if (Array.isArray(apiData)) {
      for (const item of apiData) {
        if (!item || typeof item !== "object") continue;
        if (item.pm_id || item.pm) {
          const id = normalizePmIdToken(String(item.pm_id || item.pm));
          if (id && !RESERVED_CUBICLE_TOKENS.has(id)) allDetectedPmIds.add(id);
        }
        for (const k of Object.keys(item)) {
          for (const id of extractPmIdsFromKey(k)) {
            allDetectedPmIds.add(id);
          }
        }
      }
    } else if (apiData && typeof apiData === "object") {
      for (const [k, v] of Object.entries(apiData)) {
        for (const id of extractPmIdsFromKey(k)) {
          allDetectedPmIds.add(id);
        }
        if (v && typeof v === "object" && !Array.isArray(v)) {
          for (const subK of Object.keys(v)) {
            for (const id of extractPmIdsFromKey(subK)) {
              allDetectedPmIds.add(id);
            }
          }
        }
      }
    }

    // 4. Filter only new PMs that have NOT been registered to the system/website
    const unregisteredList: {
      pm_id: string;
      detectedFields: string[];
      initialValues: { activePower: number | null; activeEnergy: number | null };
    }[] = [];

    let alreadyRegisteredCount = 0;
    for (const pmId of allDetectedPmIds) {
      const norm = normalizePmIdToken(pmId);
      if (registeredPmIds.has(norm) || registeredPmIds.has(pmId.toUpperCase())) {
        alreadyRegisteredCount++;
      } else {
        const telemetry = extractPmTelemetryFromPayload(apiData, norm);
        unregisteredList.push({
          pm_id: norm,
          detectedFields: telemetry.detectedFields,
          initialValues: {
            activePower: telemetry.active_power_total,
            activeEnergy: telemetry.active_energy
          }
        });
      }
    }

    unregisteredList.sort((a, b) => {
      const numA = parseInt(a.pm_id.replace(/\D/g, "") || "99999", 10);
      const numB = parseInt(b.pm_id.replace(/\D/g, "") || "99999", 10);
      if (numA !== numB) return numA - numB;
      return a.pm_id.localeCompare(b.pm_id);
    });

    res.json({
      success: true,
      endpointReachable: true,
      endpoint: selectedEndpoint,
      resolvedUrl: liveRes.resolvedUrl,
      totalDetectedInApi: allDetectedPmIds.size,
      totalDetectedPmsOnEndpoint: allDetectedPmIds.size,
      alreadyRegisteredCount,
      unregisteredPms: unregisteredList,
      endpoints,
      storedEndpoints: endpoints
    });
  } catch (err) {
    next(err);
  }
};

export const verifyAndRegisterNewPmHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { pm_id, label, endpoint_url, category, categoryLabel, department, factory, subArea } = req.body;
    if (!pm_id || !label || !endpoint_url) {
      res.status(400).json({ success: false, error: "pm_id, label, and endpoint_url are required" });
      return;
    }

    const pool = getPostgresPool();
    const resolvedPmId = normalizePmIdToken(String(pm_id));
    const cleanKey = resolvedPmId.toLowerCase();
    const cleanEndpoint = String(endpoint_url).trim();

    // 1. Verifikasi agar tidak ada duplikat di konfigurasi sistem / website
    let isDuplicate = false;
    try {
      const checkRes = await pool.query(`
        SELECT 1 FROM electricity_config
        WHERE config_type = 'equipment_display'
          AND (UPPER(value->>'pm_id') = $1 OR UPPER(config_key) = $1)
        LIMIT 1
      `, [resolvedPmId]);
      isDuplicate = (checkRes.rowCount ?? 0) > 0;
    } catch {}

    if (!isDuplicate) {
      isDuplicate = STANDARD_METERS.some((m) => normalizePmIdToken(m.pm_id) === resolvedPmId);
    }

    if (isDuplicate) {
      res.status(409).json({
        success: false,
        duplicate: true,
        message: `Power Meter '${resolvedPmId}' sudah terdaftar di sistem/website. Tidak dapat menambahkan duplikat.`
      });
      return;
    }

    // 2. Verifikasi endpoint URL dan ekstraksi parameter otomatis dari API (dengan fallback jika endpoint sedang offline)
    const liveRes = await fetchLiveEndpointPayload(cleanEndpoint);
    const extracted = liveRes.ok && liveRes.data
      ? extractPmTelemetryFromPayload(liveRes.data, resolvedPmId)
      : {
          detectedFields: [] as string[],
          status: true,
          volt_ab: null,
          volt_bc: null,
          volt_ca: null,
          volt_ll: null,
          current_a: null,
          current_b: null,
          current_c: null,
          frequency: 50.0,
          active_power_total: 0,
          reactive_power_total: null,
          apparent_power_total: null,
          power_factor: null,
          voltage_unbalance: null,
          current_unbalance: null,
          thd_volt_a: null,
          thd_volt_b: null,
          thd_volt_c: null,
          thd_current_a: null,
          thd_current_b: null,
          thd_current_c: null,
          active_energy: 0,
          kvarh: null as number | null,
          kvah: null as number | null
        };
    const detectedFields = extracted.detectedFields;
    const initialActivePower = extracted.active_power_total;
    const initialActiveEnergy = extracted.active_energy;

    // 3. Simpan konfigurasi item baru ke database
    const resolvedCat = category || "custom";
    const resolvedCatLabel =
      categoryLabel ||
      (resolvedCat === "cooling_tower"
        ? "Cooling Tower"
        : resolvedCat === "chiller"
          ? "Chiller"
          : resolvedCat === "boiler"
            ? "Boiler"
            : resolvedCat === "compressed_air"
              ? "Compressed Air"
              : resolvedCat === "hvac_wh"
                ? "HVAC Warehouse"
                : resolvedCat === "hvac_qc"
                  ? "HVAC QC & Produksi"
                  : resolvedCat === "distribution"
                    ? "Panel Distribusi"
                    : "Kustom");
    const resolvedDept = department || "Utility";
    const resolvedFact = factory || (cleanEndpoint.toLowerCase().includes("ew22") || cleanEndpoint.toLowerCase().includes("ew23") ? "wf2" : "wf1");
    const epLower = cleanEndpoint.toLowerCase();
    const resolvedGroupId = epLower.includes("electric_ew21")
      ? "ew21"
      : epLower.includes("electric_ew22")
        ? "ew22"
        : epLower.includes("electric_ew23")
          ? "ew23"
          : (resolvedFact === "wf2" || resolvedFact === "consumption_fact_2" || resolvedFact === "realtime_fact_2")
            ? "ew22"
            : "ew21";

    const itemValue = {
      pm_id: resolvedPmId,
      json_key: resolvedPmId,
      seriesKey: label.toUpperCase(),
      category: resolvedCat,
      categoryLabel: resolvedCatLabel,
      endpoint_url: cleanEndpoint,
      department: resolvedDept,
      factory: resolvedFact,
      group_id: resolvedGroupId,
      subArea: subArea || "General",
      is_new_pm: true,
      registered_at: new Date().toISOString()
    };

    // A. Simpan ke electricity_config (equipment_display)
    const eqRes = await pool.query(
      `INSERT INTO electricity_config (config_type, config_key, label, value, sort_order, enabled, updated_at)
       VALUES ('equipment_display', $1, $2, $3, 999, true, NOW())
       ON CONFLICT (config_type, config_key)
       DO UPDATE SET label = EXCLUDED.label, value = EXCLUDED.value, enabled = true, updated_at = NOW()
       RETURNING id, config_type, config_key, label, value, sort_order, enabled`,
      [cleanKey, label, JSON.stringify(itemValue)]
    );

    // B. Simpan ke sub-metering fact list & realtime consumption fact list
    const isTargetFact1 = resolvedFact === "wf1" || resolvedFact === "consumption_fact_1" || resolvedFact === "realtime_fact_1";
    const factType = isTargetFact1 ? "consumption_fact_1" : "consumption_fact_2";
    const realtimeFactType = isTargetFact1 ? "realtime_fact_1" : "realtime_fact_2";
    for (const targetType of [factType, realtimeFactType]) {
      await pool.query(
        `INSERT INTO electricity_config (config_type, config_key, label, value, sort_order, enabled, updated_at)
         VALUES ($1, $2, $3, $4, 999, true, NOW())
         ON CONFLICT (config_type, config_key)
         DO UPDATE SET label = EXCLUDED.label, value = EXCLUDED.value, enabled = true, updated_at = NOW()`,
        [targetType, cleanKey, label, JSON.stringify(itemValue)]
      );
    }

    // C. Daftarkan ke api_sources
    if (cleanEndpoint.startsWith("http://") || cleanEndpoint.startsWith("https://")) {
      try {
        await pool.query(
          `INSERT INTO api_sources (unit_id, name, url, method, enabled, polling_interval_ms)
           VALUES ('electric_pm', $1, $2, 'GET', true, 2000)`,
          [label, cleanEndpoint]
        );
      } catch {}
    }

    // D. Simpan baris telemetri perdana lengkap ke electric_pm_telemetry_minute dan electric_pm_telemetry
    try {
      const now = new Date();
      await pool.query(
        `DELETE FROM electric_pm_telemetry_minute WHERE UPPER(pm_id) = $1 AND t_stamp = date_trunc('minute', $2::timestamp)`,
        [resolvedPmId, now]
      );
      await pool.query(
        `INSERT INTO electric_pm_telemetry_minute (
          t_stamp, group_id, pm_id, status,
          volt_ab, volt_bc, volt_ca, volt_ll,
          current_a, current_b, current_c, frequency,
          active_power_total, reactive_power_total, apparent_power_total, power_factor,
          voltage_unbalance, current_unbalance,
          thd_volt_a, thd_volt_b, thd_volt_c,
          thd_current_a, thd_current_b, thd_current_c,
          active_energy, kvarh, kvah
        ) VALUES (
          date_trunc('minute', $1::timestamp), $2, $3, $4,
          $5, $6, $7, $8,
          $9, $10, $11, $12,
          $13, $14, $15, $16,
          $17, $18,
          $19, $20, $21,
          $22, $23, $24,
          $25, $26, $27
        )`,
        [
          now, resolvedGroupId, resolvedPmId, extracted.status,
          extracted.volt_ab, extracted.volt_bc, extracted.volt_ca, extracted.volt_ll,
          extracted.current_a, extracted.current_b, extracted.current_c, extracted.frequency,
          extracted.active_power_total, extracted.reactive_power_total, extracted.apparent_power_total, extracted.power_factor,
          extracted.voltage_unbalance, extracted.current_unbalance,
          extracted.thd_volt_a, extracted.thd_volt_b, extracted.thd_volt_c,
          extracted.thd_current_a, extracted.thd_current_b, extracted.thd_current_c,
          extracted.active_energy, extracted.kvarh ?? null, extracted.kvah ?? null
        ]
      );

      await pool.query(
        `DELETE FROM electric_pm_telemetry WHERE UPPER(pm_id) = $1 AND t_stamp = date_trunc('hour', $2::timestamp)`,
        [resolvedPmId, now]
      );
      await pool.query(
        `INSERT INTO electric_pm_telemetry (
          t_stamp, group_id, pm_id, status,
          volt_ab, volt_bc, volt_ca, volt_ll,
          current_a, current_b, current_c, frequency,
          active_power_total, reactive_power_total, apparent_power_total, power_factor,
          voltage_unbalance, current_unbalance,
          thd_volt_a, thd_volt_b, thd_volt_c,
          thd_current_a, thd_current_b, thd_current_c,
          active_energy, kvarh, kvah
        ) VALUES (
          date_trunc('hour', $1::timestamp), $2, $3, $4,
          $5, $6, $7, $8,
          $9, $10, $11, $12,
          $13, $14, $15, $16,
          $17, $18,
          $19, $20, $21,
          $22, $23, $24,
          $25, $26, $27
        )`,
        [
          now, resolvedGroupId, resolvedPmId, extracted.status,
          extracted.volt_ab, extracted.volt_bc, extracted.volt_ca, extracted.volt_ll,
          extracted.current_a, extracted.current_b, extracted.current_c, extracted.frequency,
          extracted.active_power_total, extracted.reactive_power_total, extracted.apparent_power_total, extracted.power_factor,
          extracted.voltage_unbalance, extracted.current_unbalance,
          extracted.thd_volt_a, extracted.thd_volt_b, extracted.thd_volt_c,
          extracted.thd_current_a, extracted.thd_current_b, extracted.thd_current_c,
          extracted.active_energy, extracted.kvarh ?? null, extracted.kvah ?? null
        ]
      );
    } catch (err: any) {
      console.warn("Initial telemetry insertion warning:", err.message);
    }

    // E. Segarkan scheduler & analytics cache agar continuous polling dan grafik langsung aktif
    try {
      await refreshDynamicCustomPmSources();
    } catch {}
    try {
      const { clearElectricityAnalyticsCache } = require("../analytics/analytics.controller");
      clearElectricityAnalyticsCache();
    } catch {}

    const io = getSocketServer();
    if (io) {
      io.emit("electricity:equipment_config_updated", { action: "register_pm", item: eqRes.rows[0] });
    }

    res.json({
      success: true,
      message: `Power Meter baru '${resolvedPmId}' (${label}) berhasil diverifikasi, disimpan ke database, dan siap ditampilkan ke web.`,
      item: eqRes.rows[0],
      detectedFields,
      initialValues: {
        activePower: initialActivePower,
        activeEnergy: initialActiveEnergy
      }
    });
  } catch (err) {
    next(err);
  }
};
