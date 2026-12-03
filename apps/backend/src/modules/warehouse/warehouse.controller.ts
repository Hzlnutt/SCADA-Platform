import { NextFunction, Request, Response } from "express";
import { getClientIp, getClientMac, recordAudit } from "../../services/audit.service";
import {
  getWarehouse7AlarmPreference,
  getWarehouse7Config,
  getWarehouse7LiveOverview,
  getWarehouse7Trend,
  pollWarehouse7Once,
  saveWarehouse7Config,
  setWarehouse7AlarmPreference,
  testWarehouse7Connection,
  WH7_ALLOWED_EDIT_ROLES
} from "../../services/warehouse7.service";
import {
  canApproveWh7Pm,
  canSubmitWh7Pm,
  createWarehouse7PmSubmission,
  getWarehouse7PmOverview,
  getWh7PmRetentionYear,
  listWarehouse7PmSubmissions,
  reviewWarehouse7PmSubmission,
  updateWarehouse7PmSchedule
} from "../../services/warehouse7-pm.service";

function canEditWh7(role?: string | null): boolean {
  if (!role) return false;
  const normalized = role.toLowerCase().trim().replace(/[\s-]+/g, "_");
  return WH7_ALLOWED_EDIT_ROLES.includes(normalized);
}

export const getWh7OverviewHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const force = req.query.force === "true";
    const [overview, alarmEnabled] = await Promise.all([
      force ? pollWarehouse7Once() : getWarehouse7LiveOverview(),
      getWarehouse7AlarmPreference(req.user?.id || "")
    ]);
    res.json({
      success: true,
      canEditConfig: canEditWh7(req.user?.role),
      alarmEnabled,
      data: overview
    });
  } catch (err) {
    next(err);
  }
};

export const getWh7TrendHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rawFilter = String(req.query.filter || "1d");
    const filter = (["1d", "7d", "1m", "custom"].includes(rawFilter) ? rawFilter : "1d") as "1d" | "7d" | "1m" | "custom";
    const start = typeof req.query.start === "string" ? req.query.start : undefined;
    const end = typeof req.query.end === "string" ? req.query.end : undefined;
    const deviceMode = typeof req.query.deviceMode === "string" ? req.query.deviceMode : "all";

    const data = await getWarehouse7Trend({ filter, start, end, deviceMode });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const getWh7ConfigHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const cfg = await getWarehouse7Config();
    const canEdit = canEditWh7(req.user?.role);
    res.json({
      success: true,
      canEdit,
      data: {
        baseUrl: cfg.baseUrl,
        authMode: cfg.authMode,
        hasApiKey: Boolean(cfg.apiKey),
        apiKeyMasked: cfg.apiKey ? `${cfg.apiKey.slice(0, 4)}****${cfg.apiKey.slice(-4)}` : "",
        username: canEdit ? cfg.username : "",
        hasPassword: Boolean(cfg.password),
        idWh: cfg.idWh,
        nmGudang: cfg.nmGudang,
        minTemp: cfg.minTemp,
        maxTemp: cfg.maxTemp,
        pollIntervalMs: cfg.pollIntervalMs
      }
    });
  } catch (err) {
    next(err);
  }
};

export const updateWh7ConfigHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!canEditWh7(req.user?.role)) {
      res.status(403).json({
        error: "Akses ditolak. Hanya Unit Head HVAC, Senior Unit Head, Unit Head Utility, dan Admin yang dapat mengubah konfigurasi Warehouse 7."
      });
      return;
    }

    const body = req.body || {};
    const saved = await saveWarehouse7Config({
      baseUrl: body.baseUrl,
      authMode: body.authMode,
      apiKey: body.apiKey,
      username: body.username,
      password: body.password,
      idWh: body.idWh,
      nmGudang: body.nmGudang,
      minTemp: body.minTemp,
      maxTemp: body.maxTemp,
      pollIntervalMs: body.pollIntervalMs
    });

    // Trigger an immediate poll cycle after config update
    pollWarehouse7Once().catch(() => {});

    res.json({
      success: true,
      message: "Konfigurasi Warehouse 7 berhasil disimpan.",
      data: {
        baseUrl: saved.baseUrl,
        authMode: saved.authMode,
        hasApiKey: Boolean(saved.apiKey),
        apiKeyMasked: saved.apiKey ? `${saved.apiKey.slice(0, 4)}****${saved.apiKey.slice(-4)}` : "",
        username: saved.username,
        hasPassword: Boolean(saved.password),
        idWh: saved.idWh,
        nmGudang: saved.nmGudang,
        minTemp: saved.minTemp,
        maxTemp: saved.maxTemp,
        pollIntervalMs: saved.pollIntervalMs
      }
    });
  } catch (err) {
    next(err);
  }
};

export const testWh7ConnectionHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!canEditWh7(req.user?.role)) {
      res.status(403).json({ error: "Akses ditolak." });
      return;
    }
    const result = await testWarehouse7Connection(req.body || {});
    res.json({ success: true, ...result });
  } catch (err: any) {
    res.status(400).json({
      success: false,
      error: err?.message || "Gagal terhubung ke API Warehouse"
    });
  }
};

export const getWh7AlarmPrefHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const alarmEnabled = await getWarehouse7AlarmPreference(req.user?.id || "");
    res.json({ success: true, alarmEnabled });
  } catch (err) {
    next(err);
  }
};

export const updateWh7AlarmPrefHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const userId = req.user?.id || "";
    const alarmEnabled = await setWarehouse7AlarmPreference(userId, Boolean(req.body?.alarmEnabled));
    res.json({ success: true, alarmEnabled });
  } catch (err) {
    next(err);
  }
};

const TTS_CACHE_MAX_ENTRIES = 100;
const TTS_CACHE_TTL_MS = 60 * 60 * 1000;
const ttsAudioCache = new Map<string, { buf: Buffer; expiresAt: number }>();

/**
 * Serve unified fluent female TTS audio across all client browsers and accounts (with cache)
 * so every user hears an identical female voice regardless of local OS voice packs.
 */
export const getWh7TtsAudioHandler = async (req: Request, res: Response) => {
  const rawText = String(req.query.text || "").trim().slice(0, 220);
  const lang = String(req.query.lang || "id").toLowerCase() === "en" ? "en" : "id";
  if (!rawText) {
    res.status(400).json({ error: "Missing text" });
    return;
  }

  const cacheKey = `${lang}:${rawText}`;
  const now = Date.now();
  const cached = ttsAudioCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.send(cached.buf);
    return;
  }

  try {
    const tl = lang === "en" ? "en" : "id";
    const ttsUrl = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(rawText)}&tl=${tl}&client=tw-ob`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const upstream = await fetch(ttsUrl, {
      signal: controller.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
      }
    });
    clearTimeout(timer);

    const contentType = upstream.headers.get("content-type") || "";
    if (!upstream.ok || !contentType.includes("audio")) {
      res.status(204).end();
      return;
    }

    const buf = Buffer.from(await upstream.arrayBuffer());
    if (buf.byteLength < 256) {
      res.status(204).end();
      return;
    }

    if (ttsAudioCache.size >= TTS_CACHE_MAX_ENTRIES) {
      const oldestKey = ttsAudioCache.keys().next().value;
      if (oldestKey) ttsAudioCache.delete(oldestKey);
    }
    ttsAudioCache.set(cacheKey, { buf, expiresAt: now + TTS_CACHE_TTL_MS });

    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.send(buf);
  } catch {
    res.status(204).end();
  }
};

// ═══════════════════════════════════════════════════════════════════════════
// WAREHOUSE 7 (WH-7) PREVENTIVE MAINTENANCE & TASK APPROVAL HANDLERS
// ═══════════════════════════════════════════════════════════════════════════

export const getWh7PmOverviewHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const data = await getWarehouse7PmOverview(req.user?.role);
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const listWh7PmSubmissionsHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const activityCode = typeof req.query.activityCode === "string" ? req.query.activityCode : undefined;
    const status = typeof req.query.status === "string" ? req.query.status : undefined;
    const data = await listWarehouse7PmSubmissions({ activityCode, status });
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.json({
      success: true,
      retentionYear: getWh7PmRetentionYear(),
      permissions: {
        canSubmit: canSubmitWh7Pm(req.user?.role),
        canApprove: canApproveWh7Pm(req.user?.role)
      },
      data
    });
  } catch (err) {
    next(err);
  }
};

export const createWh7PmSubmissionHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!canSubmitWh7Pm(req.user?.role)) {
      res.status(403).json({
        error: "Akses ditolak. Role Anda tidak memiliki izin untuk mengirim laporan Preventive Maintenance WH-7."
      });
      return;
    }

    const body = req.body || {};
    const submission = await createWarehouse7PmSubmission({
      activityCode: String(body.activityCode || ""),
      performedAt: String(body.performedAt || new Date().toISOString()),
      unitsChecked: Array.isArray(body.unitsChecked) ? body.unitsChecked : [],
      technicianName: String(body.technicianName || req.user?.name || ""),
      findings: String(body.findings || ""),
      actionTaken: String(body.actionTaken || ""),
      notes: String(body.notes || ""),
      actor: {
        id: String(req.user?.id || ""),
        name: String(req.user?.name || "Operator"),
        role: String(req.user?.role || "operator_hvac")
      }
    });

    await recordAudit({
      actorId: String(req.user?.id || ""),
      action: "wh7_pm.submit",
      resourceType: "wh7_pm_submission",
      resourceId: String(submission.id),
      meta: {
        machineId: "hvac-wh-7",
        activityCode: submission.activityCode,
        unitsCompletedCount: submission.unitsCompletedCount,
        technicianName: submission.technicianName
      },
      ip: getClientIp(req),
      mac: getClientMac(req)
    });

    res.status(201).json({
      success: true,
      message: "Laporan Preventive Maintenance berhasil dikirim dan menunggu persetujuan Unit Head HVAC.",
      data: submission
    });
  } catch (err: any) {
    if (err?.message) {
      res.status(400).json({ success: false, error: err.message });
      return;
    }
    next(err);
  }
};

export const reviewWh7PmSubmissionHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!canApproveWh7Pm(req.user?.role)) {
      res.status(403).json({
        error: "Akses ditolak. Hanya Unit Head HVAC, Senior Unit Head, atau Admin yang dapat menyetujui laporan PM WH-7."
      });
      return;
    }

    const submissionId = Number(req.params.id);
    if (!Number.isInteger(submissionId) || submissionId <= 0) {
      res.status(400).json({ success: false, error: "ID laporan tidak valid." });
      return;
    }

    const rawAction = String(req.body?.action || "").toLowerCase().trim();
    if (rawAction !== "approve" && rawAction !== "reject") {
      res.status(400).json({ success: false, error: "Action harus 'approve' atau 'reject'." });
      return;
    }

    const result = await reviewWarehouse7PmSubmission({
      submissionId,
      action: rawAction,
      reviewNotes: typeof req.body?.reviewNotes === "string" ? req.body.reviewNotes : undefined,
      reviewer: {
        id: String(req.user?.id || ""),
        name: String(req.user?.name || "Unit Head HVAC"),
        role: String(req.user?.role || "unit_head_hvac")
      }
    });

    await recordAudit({
      actorId: String(req.user?.id || ""),
      action: `wh7_pm.${rawAction}`,
      resourceType: "wh7_pm_submission",
      resourceId: String(submissionId),
      meta: {
        machineId: "hvac-wh-7",
        activityCode: result.submission.activityCode,
        cycleCompleted: result.cycleCompleted,
        newNextDueDate: result.newNextDueDate,
        approvedUnitsCount: result.approvedUnitsCount,
        totalUnits: result.totalUnits
      },
      ip: getClientIp(req),
      mac: getClientMac(req)
    });

    res.json({
      success: true,
      message:
        rawAction === "approve"
          ? result.cycleCompleted
            ? `Disetujui! Seluruh ${result.totalUnits} unit selesai dan jadwal PM berikutnya diperbarui ke ${result.newNextDueDate}.`
            : `Laporan disetujui (${result.approvedUnitsCount}/${result.totalUnits} unit selesai pada siklus ini).`
          : "Laporan PM ditolak dan unit dibuka kembali untuk pelaporan ulang.",
      data: result
    });
  } catch (err: any) {
    if (err?.message) {
      res.status(400).json({ success: false, error: err.message });
      return;
    }
    next(err);
  }
};

export const updateWh7PmScheduleHandler = async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!canApproveWh7Pm(req.user?.role)) {
      res.status(403).json({
        error: "Akses ditolak. Hanya Unit Head HVAC, Senior Unit Head, atau Admin yang dapat mengubah jadwal PM WH-7."
      });
      return;
    }

    const activityCode = String(req.params.code || "").trim();
    const lastCompletedDate = String(req.body?.lastCompletedDate || "").trim();
    const intervalMonths =
      req.body?.intervalMonths !== undefined ? Number(req.body.intervalMonths) : undefined;

    if (!activityCode || !lastCompletedDate) {
      res.status(400).json({ success: false, error: "Kode aktivitas dan tanggal PM terakhir wajib diisi." });
      return;
    }

    const updated = await updateWarehouse7PmSchedule({
      activityCode,
      lastCompletedDate,
      intervalMonths
    });

    await recordAudit({
      actorId: String(req.user?.id || ""),
      action: "wh7_pm.schedule_update",
      resourceType: "wh7_pm_activity",
      resourceId: activityCode,
      meta: {
        machineId: "hvac-wh-7",
        ...updated
      },
      ip: getClientIp(req),
      mac: getClientMac(req)
    });

    res.json({
      success: true,
      message: `Jadwal PM diperbarui. Jadwal berikutnya otomatis dihitung ke ${updated.nextDueDate}.`,
      data: updated
    });
  } catch (err: any) {
    if (err?.message) {
      res.status(400).json({ success: false, error: err.message });
      return;
    }
    next(err);
  }
};
