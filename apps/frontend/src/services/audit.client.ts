import { postJson } from "./api.client";

/**
 * Fire-and-forget client audit logger for user-initiated actions performed on machine pages
 * (e.g. Export Excel/CSV, Nameplate CRUD, Tariff Updates, Manual Refresh/Test actions).
 * Server verifies JWT actor, real client IP, and MAC address before storing in PostgreSQL + MongoDB.
 */
export function logMachineAudit(
  unitId: string,
  action: string,
  meta?: Record<string, unknown>
): void {
  if (!unitId || !action) return;
  void postJson("/audit-trail/event", {
    unitId,
    action,
    resourceType: "machine_action",
    resourceId: unitId,
    meta: {
      unitId,
      ...(meta || {})
    }
  }).catch(() => {
    // Non-blocking audit call — never disrupt user action
  });
}
