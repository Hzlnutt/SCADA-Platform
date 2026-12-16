import { Server as HttpServer } from "http";
import { Server } from "socket.io";
import { z } from "zod";
import { env } from "../config/env.config";
import { logger } from "../config/logger.config";
import { getLatestTelemetryByTags } from "../modules/telemetry/telemetry.service";
import {
  setSocketServer,
  TELEMETRY_ALL_ROOM,
  telemetryTagRoom,
  getTelemetryFromCache
} from "../services/socket.manager";
import {
  latestPowerFactorValue,
  latestPowerFactorStatus
} from "../modules/analytics/electricity.analytics";
import { getLatestBoiler5Live } from "./scheduler";
import { getLatestRawWaterLive } from "../services/raw-water.service";
import { getLatestWaterPm293Live } from "../services/water-pm293.service";

const telemetrySubscribeSchema = z.object({
  tagIds: z.array(z.string().min(1)).max(250).optional(),
  all: z.boolean().optional()
});

const serializeTelemetryDocs = (
  docs: any[]
) =>
  docs.map((doc: any) => ({
    ts: doc.ts.toISOString ? doc.ts.toISOString() : new Date(doc.ts).toISOString(),
    value: doc.value,
    quality: doc.quality,
    meta: doc.meta
  }));

export const createSocketServer = (httpServer: HttpServer) => {
  const io = new Server(httpServer, {
    cors: { origin: env.corsOrigin, credentials: true }
  });

  setSocketServer(io);

  io.on("connection", (socket) => {
    logger.info({ id: socket.id }, "ws connected");

    // Send initial power factor status on connect
    socket.emit("power_factor:status", {
      value: latestPowerFactorValue,
      status: latestPowerFactorStatus
    });

    // Send initial Boiler-5 live snapshot on connect & on explicit subscribe
    socket.emit("boiler5:live", getLatestBoiler5Live());
    socket.on("boiler5:subscribe", () => {
      socket.emit("boiler5:live", getLatestBoiler5Live());
    });

    // Send initial Raw Water (DW-3 / RWU3 / Tank-1&2) + PM293 Power Meter live snapshots on connect & subscribe
    socket.emit("water:raw_live", getLatestRawWaterLive());
    socket.emit("water:pm293_live", getLatestWaterPm293Live());
    socket.on("water:subscribe", () => {
      socket.emit("water:raw_live", getLatestRawWaterLive());
      socket.emit("water:pm293_live", getLatestWaterPm293Live());
    });

    socket.on("telemetry:subscribe", async (payload, ack) => {
      try {
        const parsed = telemetrySubscribeSchema.parse(payload ?? {});
        const currentRooms: string[] = Array.isArray(socket.data.telemetryRooms)
          ? socket.data.telemetryRooms
          : [];

        currentRooms.forEach((room) => socket.leave(room));

        const nextRooms = parsed.all
          ? [TELEMETRY_ALL_ROOM]
          : [...new Set(parsed.tagIds ?? [])].map(telemetryTagRoom);

        nextRooms.forEach((room) => socket.join(room));
        socket.data.telemetryRooms = nextRooms;

        const uniqueTagIds = [...new Set(parsed.tagIds ?? [])];
        const latest = parsed.all ? [] : await getLatestTelemetryByTags(uniqueTagIds);
        const dbPoints = serializeTelemetryDocs(latest);
        const cachedPoints = parsed.all ? [] : getTelemetryFromCache(uniqueTagIds);

        const points = [...dbPoints, ...cachedPoints];

        if (points.length > 0) {
          socket.emit("telemetry:snapshot", {
            points
          });
        }

        if (typeof ack === "function") {
          ack({ ok: true, subscribed: nextRooms.length });
        }
      } catch (err) {
        logger.warn({ err, id: socket.id }, "invalid telemetry subscription");
        if (typeof ack === "function") {
          ack({ ok: false, error: "Invalid telemetry subscription" });
        }
      }
    });

    socket.on("disconnect", () => {
      logger.info({ id: socket.id }, "ws disconnected");
    });
  });

  return io;
};
