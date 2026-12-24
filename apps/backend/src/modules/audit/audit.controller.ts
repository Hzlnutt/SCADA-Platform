import { NextFunction, Request, Response } from "express";
import os from "os";
import { getMongoDb } from "../../database/mongo";
import { getPostgresPool } from "../../database/postgres";
import { AUDIT_COLLECTION } from "../../database/collections";
import { getClientIp, getClientMac, recordAudit } from "../../services/audit.service";

interface UnifiedAuditRow {
  _id: string;
  actorId: string;
  action: string;
  resourceType?: string;
  resourceId?: string;
  meta?: Record<string, any>;
  ip?: string;
  mac?: string;
  ts: string;
}

function getRelatedUnitIds(unitIdStr: string): string[] {
  const relatedUnits: string[] = [unitIdStr];
  const lowerUnit = unitIdStr.toLowerCase();
  if (lowerUnit.includes("retained") || lowerUnit.includes("qc") || lowerUnit.includes("hvac-qc")) {
    relatedUnits.push("ahu-01", "ahu-02", "ahu-03", "hvac-qc-retained-sample", "utility", "hvac-qc");
  } else if (["ahu-01", "ahu-02", "ahu-03", "utility"].includes(lowerUnit)) {
    relatedUnits.push("hvac-qc-retained-sample", "hvac-qc");
  }
  return Array.from(new Set(relatedUnits));
}

export const getAuditLogsHandler = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const page = Math.max(1, Number(req.query.page ?? 1));
    const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 50)));
    const skip = (page - 1) * limit;
    const unitIdStr = req.query.unitId ? String(req.query.unitId).trim() : "";
    const searchStr = req.query.search ? String(req.query.search).trim() : "";
    const actionStr = req.query.action ? String(req.query.action).trim() : "";

    const combined: UnifiedAuditRow[] = [];
    const fetchCap = Math.min(skip + limit + 200, 1500);

    // 1. Read primary PostgreSQL `audit_logs`
    try {
      const pool = getPostgresPool();
      const whereParts: string[] = [];
      const params: any[] = [];
      let pIdx = 1;

      if (unitIdStr) {
        const related = getRelatedUnitIds(unitIdStr);
        whereParts.push(
          `(unit_id = ANY($${pIdx}::text[]) OR resource_id = ANY($${pIdx}::text[]) OR unit_id ILIKE $${pIdx + 1} OR resource_id ILIKE $${pIdx + 1} OR meta->>'unitId' ILIKE $${pIdx + 1} OR meta->>'machineId' ILIKE $${pIdx + 1})`
        );
        params.push(related, `%${unitIdStr}%`);
        pIdx += 2;
      }

      if (actionStr) {
        whereParts.push(`action = $${pIdx}`);
        params.push(actionStr);
        pIdx += 1;
      }

      if (searchStr) {
        whereParts.push(
          `(actor_id ILIKE $${pIdx} OR action ILIKE $${pIdx} OR COALESCE(resource_type,'') ILIKE $${pIdx} OR COALESCE(resource_id,'') ILIKE $${pIdx} OR COALESCE(ip,'') ILIKE $${pIdx} OR COALESCE(mac,'') ILIKE $${pIdx} OR COALESCE(meta::text,'') ILIKE $${pIdx})`
        );
        params.push(`%${searchStr}%`);
        pIdx += 1;
      }

      const whereSql = whereParts.length > 0 ? `WHERE ${whereParts.join(" AND ")}` : "";
      const pgRes = await pool.query(
        `SELECT id, actor_id, action, resource_type, resource_id, unit_id, meta, ip, mac, ts
         FROM audit_logs
         ${whereSql}
         ORDER BY ts DESC
         LIMIT $${pIdx}`,
        [...params, fetchCap]
      );

      for (const r of pgRes.rows) {
        combined.push({
          _id: `pg-${r.id}`,
          actorId: String(r.actor_id || "anonymous"),
          action: String(r.action || ""),
          resourceType: r.resource_type || undefined,
          resourceId: r.resource_id || r.unit_id || undefined,
          meta: r.meta && typeof r.meta === "object" ? r.meta : undefined,
          ip: r.ip || undefined,
          mac: r.mac || undefined,
          ts: new Date(r.ts).toISOString()
        });
      }
    } catch {
      // Fallback smoothly to Mongo if PG audit table not yet initialized
    }

    // 2. Merge historical MongoDB `audit_logs` when connected (deduplicating dual-written entries)
    try {
      const db = getMongoDb();
      if (db && typeof db.collection === "function") {
        const query: Record<string, any> = {};

        if (unitIdStr) {
          const unitRegex = new RegExp(unitIdStr.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
          const relatedUnits = getRelatedUnitIds(unitIdStr);
          query.$or = [
            { resourceId: { $in: relatedUnits } },
            { resourceId: unitRegex },
            { "meta.unitId": { $in: relatedUnits } },
            { "meta.unitId": unitRegex },
            { "meta.machineId": { $in: relatedUnits } },
            { "meta.machineId": unitRegex },
            { "meta.parentUnitId": { $in: relatedUnits } }
          ];
        }

        if (searchStr) {
          const searchRegex = new RegExp(searchStr.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
          const searchConditions = [
            { actorId: searchRegex },
            { action: searchRegex },
            { resourceType: searchRegex },
            { resourceId: searchRegex },
            { ip: searchRegex },
            { mac: searchRegex },
            { "meta.networkInfo.ip": searchRegex },
            { "meta.networkInfo.mac": searchRegex },
            { "meta.actionLabel": searchRegex },
            { "meta.description": searchRegex },
            { "meta.name": searchRegex },
            { "meta.email": searchRegex },
            { "meta.role": searchRegex }
          ];

          if (query.$or) {
            query.$and = [{ $or: query.$or }, { $or: searchConditions }];
            delete query.$or;
          } else {
            query.$or = searchConditions;
          }
        }

        if (actionStr) {
          query.action = actionStr;
        }

        const collection = db.collection(AUDIT_COLLECTION);
        const mongoLogs = await collection
          .find(query)
          .sort({ ts: -1 })
          .limit(fetchCap)
          .toArray();

        for (const m of mongoLogs) {
          combined.push({
            _id: String(m._id),
            actorId: String(m.actorId || "anonymous"),
            action: String(m.action || ""),
            resourceType: m.resourceType || undefined,
            resourceId: m.resourceId || undefined,
            meta: m.meta && typeof m.meta === "object" ? m.meta : undefined,
            ip: m.ip || undefined,
            mac: m.mac || undefined,
            ts: new Date(m.ts).toISOString()
          });
        }
      }
    } catch {
      // Mongo unavailable — PostgreSQL rows alone remain authoritative
    }

    // Sort newest first & deduplicate dual-written entries (same actor + action + resource within 3s)
    combined.sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts));
    const seen = new Set<string>();
    const deduped: UnifiedAuditRow[] = [];
    for (const item of combined) {
      const bucket = Math.floor(Date.parse(item.ts) / 3000);
      const sig = `${item.actorId}|${item.action}|${item.resourceId || ""}|${bucket}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      deduped.push(item);
    }

    const total = deduped.length;
    const paged = deduped.slice(skip, skip + limit);

    res.json({
      data: paged,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit))
      }
    });
  } catch (err) {
    next(err);
  }
};

export const createAuditEventHandler = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const user = (req as unknown as { user?: { id?: string; name?: string; email?: string; role?: string } }).user;
    const actorId = user?.name || user?.email || user?.id || "anonymous";
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const action = typeof body.action === "string" ? body.action.trim().slice(0, 96) : "";
    const unitId = typeof body.unitId === "string" ? body.unitId.trim().slice(0, 64) : "";
    const resourceId =
      typeof body.resourceId === "string" && body.resourceId.trim()
        ? body.resourceId.trim().slice(0, 120)
        : unitId;
    const resourceType =
      typeof body.resourceType === "string" && body.resourceType.trim()
        ? body.resourceType.trim().slice(0, 64)
        : "machine_action";

    if (!action || !resourceId) {
      return res.status(400).json({ error: "Fields 'action' and 'unitId'/'resourceId' are required." });
    }

    const meta = body.meta && typeof body.meta === "object" ? { ...body.meta } : {};
    if (unitId && !meta.unitId) meta.unitId = unitId;
    if (user?.role) meta.role = user.role;

    const ip = getClientIp(req);
    const mac = getClientMac(req, ip);

    await recordAudit({
      actorId,
      action,
      resourceType,
      resourceId,
      ip,
      mac,
      meta
    });

    res.status(201).json({ success: true });
  } catch (err) {
    next(err);
  }
};

export const getNetworkInfoHandler = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const interfaces = os.networkInterfaces();
    let serverIp = "127.0.0.1";

    for (const name of Object.keys(interfaces)) {
      const ifaceList = interfaces[name];
      if (!ifaceList) continue;
      for (const iface of ifaceList) {
        if (iface.family === "IPv4" && !iface.internal) {
          serverIp = iface.address;
          break;
        }
      }
      if (serverIp !== "127.0.0.1") break;
    }

    const forwarded = req.headers["x-forwarded-for"];
    let clientIp = req.ip || req.socket.remoteAddress || "127.0.0.1";
    if (forwarded) {
      clientIp = String(forwarded).split(",")[0].trim();
    }
    if (clientIp.startsWith("::ffff:")) {
      clientIp = clientIp.substring(7);
    }
    if (clientIp === "::1") {
      clientIp = "127.0.0.1";
    }

    res.json({
      serverIp,
      clientIp,
      hostname: os.hostname()
    });
  } catch (err) {
    next(err);
  }
};
