import fs from "fs";
import { Router, type Request, type Response } from "express";
import { authenticate, authorize } from "../auth/auth.middleware";
import {
  createProgramCepItem,
  createServerBackupSnapshot,
  deleteBigDataMonthlyRow,
  deleteProgramCepItem,
  getBackupDirPath,
  getBigDataDashboardPayload,
  getSafeBackupFilePath,
  importBigDataBulk,
  importProgramCepBulk,
  listProgramCepItems,
  listServerBackups,
  restoreFromBackupPayload,
  saveBigDataMonthlyBatch,
  saveProgramCepBatch,
  updateProgramCepItem,
  upsertBigDataMonthlyRow
} from "./big-data.service";
import { buildBigDataExcelWorkbook } from "./big-data.excel";

export const bigDataRouter = Router();

// Strictly locked to Senior Unit Head & Admin only (matches PM Health Monitor policy)
const seniorUnitHeadOrAdmin = [
  authenticate,
  authorize(["admin", "superadmin", "developer", "dev", "senior_unit_head"])
];

function getActorName(req: Request): string {
  const u = (req as any).user;
  return String(u?.name || u?.username || u?.email || "user").slice(0, 120);
}

/**
 * GET /api/v1/big-data/dashboard
 * Read-only dataset shared by Dashboard 1, Dashboard 2, and Input Data page.
 */
bigDataRouter.get("/big-data/dashboard", authenticate, async (_req: Request, res: Response, next) => {
  try {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    const data = await getBigDataDashboardPayload();
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

/**
 * PUT /api/v1/big-data/monthly/batch
 * Locked: Admin & Senior Unit Head only. Saves multiple inline-edited monthly rows + deletions atomically.
 */
bigDataRouter.put("/big-data/monthly/batch", ...seniorUnitHeadOrAdmin, async (req: Request, res: Response, next) => {
  try {
    const result = await saveBigDataMonthlyBatch(req.body || {}, getActorName(req));
    res.json({ success: true, ...result });
  } catch (err: any) {
    if (err?.message?.includes("tidak valid")) {
      res.status(400).json({ success: false, message: err.message });
      return;
    }
    next(err);
  }
});

/**
 * PUT /api/v1/big-data/monthly
 * Locked: Admin & Senior Unit Head only. Upserts 1 monthly row + auto-backup to /data.
 */
bigDataRouter.put("/big-data/monthly", ...seniorUnitHeadOrAdmin, async (req: Request, res: Response, next) => {
  try {
    const result = await upsertBigDataMonthlyRow(req.body || {}, getActorName(req));
    res.json({ success: true, ...result });
  } catch (err: any) {
    if (err?.message?.includes("tidak valid")) {
      res.status(400).json({ success: false, message: err.message });
      return;
    }
    next(err);
  }
});

/**
 * DELETE /api/v1/big-data/monthly/:year/:month
 * Locked: Admin & Senior Unit Head only. Deletes 1 monthly row after creating a permanent backup.
 */
bigDataRouter.delete("/big-data/monthly/:year/:month", ...seniorUnitHeadOrAdmin, async (req: Request, res: Response, next) => {
  try {
    const year = Math.round(Number(req.params.year));
    const month = Math.round(Number(req.params.month));
    const result = await deleteBigDataMonthlyRow(year, month, getActorName(req));
    res.json({ success: true, ...result });
  } catch (err: any) {
    if (err?.message?.includes("tidak valid")) {
      res.status(400).json({ success: false, message: err.message });
      return;
    }
    next(err);
  }
});

/**
 * POST /api/v1/big-data/import
 * Locked: Admin & Senior Unit Head only. Bulk Excel upsert with permanent pre-import snapshot in /data.
 */
bigDataRouter.post("/big-data/import", ...seniorUnitHeadOrAdmin, async (req: Request, res: Response, next) => {
  try {
    const result = await importBigDataBulk(req.body || {}, getActorName(req));
    res.json({ success: true, ...result });
  } catch (err: any) {
    if (err?.message?.includes("Tidak ada baris")) {
      res.status(400).json({ success: false, message: err.message });
      return;
    }
    next(err);
  }
});

/**
 * GET /api/v1/big-data/backups
 * Locked: Admin & Senior Unit Head only. Lists permanent server snapshots.
 */
bigDataRouter.get("/big-data/backups", ...seniorUnitHeadOrAdmin, async (_req: Request, res: Response, next) => {
  try {
    res.json({
      success: true,
      backupDir: getBackupDirPath(),
      permanentRetention: true,
      backups: listServerBackups()
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/v1/big-data/backups
 * Locked: Admin & Senior Unit Head only. Creates an immediate permanent snapshot in /data.
 */
bigDataRouter.post("/big-data/backups", ...seniorUnitHeadOrAdmin, async (req: Request, res: Response, next) => {
  try {
    const info = await createServerBackupSnapshot("manual", getActorName(req));
    res.json({
      success: true,
      backupDir: getBackupDirPath(),
      permanentRetention: true,
      backup: info,
      backups: listServerBackups()
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/big-data/backups/download?file=bigdata_backup_...json
 * Locked: Admin & Senior Unit Head only. Downloads a server snapshot.
 */
bigDataRouter.get("/big-data/backups/download", ...seniorUnitHeadOrAdmin, async (req: Request, res: Response, next) => {
  try {
    const requested = typeof req.query.file === "string" ? req.query.file.trim() : "";
    let filePath: string | null = null;
    let filename = requested;

    if (requested) {
      filePath = getSafeBackupFilePath(requested);
      if (!filePath) {
        res.status(404).json({ success: false, message: "File backup tidak ditemukan." });
        return;
      }
    } else {
      const fresh = await createServerBackupSnapshot("download", getActorName(req));
      filename = fresh.filename;
      filePath = getSafeBackupFilePath(fresh.filename);
    }

    if (!filePath) {
      res.status(500).json({ success: false, message: "Gagal menyiapkan file backup." });
      return;
    }

    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.send(fs.readFileSync(filePath));
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/v1/big-data/backups/restore
 * Locked: Admin & Senior Unit Head only. Restores DB after creating a permanent pre-restore snapshot.
 */
bigDataRouter.post("/big-data/backups/restore", ...seniorUnitHeadOrAdmin, async (req: Request, res: Response, next) => {
  try {
    const body = req.body || {};
    if (typeof body.filename === "string" && body.filename.trim()) {
      const safePath = getSafeBackupFilePath(body.filename.trim());
      if (!safePath) {
        res.status(404).json({ success: false, message: "File backup tidak ditemukan di server." });
        return;
      }
      const parsed = JSON.parse(fs.readFileSync(safePath, "utf-8"));
      const result = await restoreFromBackupPayload(parsed, body.filename.trim(), getActorName(req));
      res.json({ success: true, ...result });
      return;
    }

    if (body.snapshot && typeof body.snapshot === "object") {
      const result = await restoreFromBackupPayload(
        body.snapshot,
        String(body.label || "uploaded_backup.json"),
        getActorName(req)
      );
      res.json({ success: true, ...result });
      return;
    }

    res.status(400).json({ success: false, message: "Parameter filename atau snapshot wajib diisi." });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/big-data/export-excel?year=2026
 * Generates styled multi-sheet Excel workbook matching original BIG DATA.xlsx layout.
 */
bigDataRouter.get("/big-data/export-excel", authenticate, async (req: Request, res: Response, next) => {
  try {
    const rawYear = typeof req.query.year === "string" ? Number(req.query.year) : undefined;
    const requestedYear = rawYear && Number.isFinite(rawYear) ? Math.round(rawYear) : undefined;
    const { buffer, filename } = await buildBigDataExcelWorkbook(requestedYear);
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Cache-Control", "no-store");
    res.send(buffer);
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/big-data/cep
 * Read-only list of Program CEP entries from PostgreSQL (all authenticated users).
 */
bigDataRouter.get("/big-data/cep", authenticate, async (_req: Request, res: Response, next) => {
  try {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    const items = await listProgramCepItems();
    res.json({ success: true, items });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/v1/big-data/cep
 * Locked: Admin & Senior Unit Head only. Creates a Program CEP row.
 */
bigDataRouter.post("/big-data/cep", ...seniorUnitHeadOrAdmin, async (req: Request, res: Response, next) => {
  try {
    const result = await createProgramCepItem(req.body || {}, getActorName(req));
    res.json({ success: true, ...result });
  } catch (err: any) {
    if (err?.message?.includes("tidak valid")) {
      res.status(400).json({ success: false, message: err.message });
      return;
    }
    next(err);
  }
});

/**
 * PUT /api/v1/big-data/cep/batch
 * Locked: Admin & Senior Unit Head only. Saves inline-edited Program CEP rows + deletions atomically.
 */
bigDataRouter.put("/big-data/cep/batch", ...seniorUnitHeadOrAdmin, async (req: Request, res: Response, next) => {
  try {
    const result = await saveProgramCepBatch(req.body || {}, getActorName(req));
    res.json({ success: true, ...result });
  } catch (err: any) {
    if (err?.message?.includes("tidak valid")) {
      res.status(400).json({ success: false, message: err.message });
      return;
    }
    next(err);
  }
});

/**
 * PUT /api/v1/big-data/cep/:id
 * Locked: Admin & Senior Unit Head only. Updates a Program CEP row.
 */
bigDataRouter.put("/big-data/cep/:id", ...seniorUnitHeadOrAdmin, async (req: Request, res: Response, next) => {
  try {
    const id = Math.round(Number(req.params.id));
    const result = await updateProgramCepItem(id, req.body || {}, getActorName(req));
    res.json({ success: true, ...result });
  } catch (err: any) {
    if (err?.message?.includes("tidak valid")) {
      res.status(400).json({ success: false, message: err.message });
      return;
    }
    if (err?.message?.includes("tidak ditemukan")) {
      res.status(404).json({ success: false, message: err.message });
      return;
    }
    next(err);
  }
});

/**
 * DELETE /api/v1/big-data/cep/:id
 * Locked: Admin & Senior Unit Head only. Deletes a Program CEP row.
 */
bigDataRouter.delete("/big-data/cep/:id", ...seniorUnitHeadOrAdmin, async (req: Request, res: Response, next) => {
  try {
    const id = Math.round(Number(req.params.id));
    const result = await deleteProgramCepItem(id, getActorName(req));
    res.json({ success: true, ...result });
  } catch (err: any) {
    if (err?.message?.includes("tidak valid")) {
      res.status(400).json({ success: false, message: err.message });
      return;
    }
    next(err);
  }
});

/**
 * POST /api/v1/big-data/cep/import
 * Locked: Admin & Senior Unit Head only. Imports rows from Excel "PROGRAM CEP" sheet.
 */
bigDataRouter.post("/big-data/cep/import", ...seniorUnitHeadOrAdmin, async (req: Request, res: Response, next) => {
  try {
    const result = await importProgramCepBulk(req.body || {}, getActorName(req));
    res.json({ success: true, ...result });
  } catch (err: any) {
    if (err?.message?.includes("Tidak ada baris")) {
      res.status(400).json({ success: false, message: err.message });
      return;
    }
    next(err);
  }
});
