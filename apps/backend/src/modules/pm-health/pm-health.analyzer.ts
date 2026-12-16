import { getAllCatalogPms, isIncomingCubiclePm, resolvePmMeta } from "./pm-health.catalog";
import type {
  AnnotatedReading,
  AnomalyEvent,
  AnomalySeverity,
  AnomalyType,
  CumulativeMetricKey,
  HealthStatus,
  PmHealthSummary,
  RawPmReading,
  SourceTable,
  SparklinePoint
} from "./pm-health.types";

const DROP_TOLERANCE_KWH = 0.01;
const STALE_MINUTE_THRESHOLD_MIN = 20;
const STALE_HOURLY_THRESHOLD_MIN = 135;

export function parseWibTimestampMs(ts: string): number {
  const m = ts.trim().match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})$/);
  if (!m) return Date.parse(ts);
  return Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}+07:00`);
}

export function formatWibFromMs(utcMs: number): string {
  const d = new Date(utcMs + 7 * 3600_000);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  const ss = String(d.getUTCSeconds()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`;
}

export function formatWibNow(offsetMs = 0): string {
  return formatWibFromMs(Date.now() + offsetMs);
}

export function shiftWibTimestamp(wibTs: string, offsetMs: number): string {
  const ms = parseWibTimestampMs(wibTs);
  if (!Number.isFinite(ms)) return formatWibNow(offsetMs);
  return formatWibFromMs(ms + offsetMs);
}

function splitDateTime(ts: string): { date: string; time: string } {
  const parts = ts.trim().split(/\s+/);
  return {
    date: parts[0] || ts,
    time: parts[1] || "00:00:00"
  };
}

function fmtKwh(n: number): string {
  return n.toLocaleString("id-ID", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

interface MetricAnalysisSpec {
  key: CumulativeMetricKey;
  label: string;
  unit: string;
  powerLabel: string;
  powerUnit: string;
  getValue: (r: RawPmReading) => number | null;
  getPower: (r: RawPmReading) => number | null;
}

const CUMULATIVE_METRIC_SPECS: Record<CumulativeMetricKey, MetricAnalysisSpec> = {
  active_energy: {
    key: "active_energy",
    label: "Active energy",
    unit: "kWh",
    powerLabel: "daya aktif",
    powerUnit: "kW",
    getValue: (r) => r.active_energy ?? null,
    getPower: (r) => r.active_power_total ?? null
  },
  kvah: {
    key: "kvah",
    label: "Apparent energy",
    unit: "kVAh",
    powerLabel: "daya semu",
    powerUnit: "kVA",
    getValue: (r) => r.kvah ?? null,
    getPower: (r) => r.apparent_power_total ?? null
  },
  kvarh: {
    key: "kvarh",
    label: "Reactive energy",
    unit: "kVARh",
    powerLabel: "daya reaktif",
    powerUnit: "kVAR",
    getValue: (r) => r.kvarh ?? null,
    getPower: (r) => r.reactive_power_total ?? null
  }
};

interface SingleMetricAnnotation {
  delta: number | null;
  anomalyType: AnomalyType | null;
  anomalySeverity: AnomalySeverity | null;
  anomalyMessage: string | null;
}

function analyzeSortedPmMetric(
  pmId: string,
  table: SourceTable,
  sorted: RawPmReading[],
  detectedAtIso: string,
  metricKey: CumulativeMetricKey,
  options?: { markInitialRead?: boolean; minAnomalyTimestamp?: string | null }
): {
  annotations: SingleMetricAnnotation[];
  anomalies: AnomalyEvent[];
} {
  const annotations: SingleMetricAnnotation[] = [];
  const anomalies: AnomalyEvent[] = [];

  if (sorted.length === 0) {
    return { annotations, anomalies };
  }

  const spec = CUMULATIVE_METRIC_SPECS[metricKey];
  const meta = resolvePmMeta(pmId, sorted[sorted.length - 1]?.group_id);
  const isCubicle = isIncomingCubiclePm(meta.pmId);
  const isMinuteTable = table === "electric_pm_telemetry_minute";
  const initialRead = Boolean(options?.markInitialRead);
  const minAnomalyTs = options?.minAnomalyTimestamp || null;

  const numericValues = sorted
    .map((r) => spec.getValue(r))
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const maxSeriesEnergy = numericValues.length > 0 ? Math.max(...numericValues) : 0;
  const minSeriesEnergy = numericValues.length > 0 ? Math.min(...numericValues) : 0;
  const is16BitRegisterRange = maxSeriesEnergy > 1000 && maxSeriesEnergy <= 65536 && minSeriesEnergy >= 0;

  let prevValid: RawPmReading | null = null;
  let pendingDropMagnitude: number | null = null;
  let stuckStreak = 0;
  let stuckReportedInStreak = false;
  let stuckStartReading: RawPmReading | null = null;

  const idSuffix = metricKey === "active_energy" ? "" : `:${metricKey}`;

  for (const row of sorted) {
    let delta: number | null = null;
    let anomalyType: AnomalyType | null = null;
    let anomalySeverity: AnomalySeverity | null = null;
    let anomalyMessage: string | null = null;

    const currEnergy = spec.getValue(row);
    const currPower = spec.getPower(row);
    const currPowerMag = currPower !== null ? Math.abs(currPower) : null;

    if (currEnergy !== null) {
      const prevEnergyVal = prevValid !== null ? spec.getValue(prevValid) : null;
      if (prevValid !== null && prevEnergyVal !== null) {
        const prevEnergy = prevEnergyVal;
        delta = Number((currEnergy - prevEnergy).toFixed(4));
        const dtMs = Math.max(0, parseWibTimestampMs(row.t_stamp) - parseWibTimestampMs(prevValid.t_stamp));
        const dtMinutes = dtMs / 60_000;
        const dtHours = dtMs / 3_600_000;

        if (prevEnergy > 0 && currEnergy <= 0) {
          anomalyType = "DROP_TO_ZERO";
          anomalySeverity = "critical";
          anomalyMessage = `${spec.label} drop ke ${fmtKwh(currEnergy)} dari ${fmtKwh(prevEnergy)} ${spec.unit} (${fmtKwh(delta)} ${spec.unit})`;
          pendingDropMagnitude = is16BitRegisterRange ? null : Math.abs(delta);
          stuckStreak = 0;
          stuckReportedInStreak = false;
        } else if (currEnergy < prevEnergy - DROP_TOLERANCE_KWH) {
          if (currEnergy < 0) {
            anomalyType = "NEGATIVE_ENERGY";
            anomalySeverity = "critical";
            anomalyMessage = `Nilai ${spec.label.toLowerCase()} negatif (${fmtKwh(currEnergy)} ${spec.unit}) dari ${fmtKwh(prevEnergy)} ${spec.unit}`;
            pendingDropMagnitude = Math.abs(delta);
          } else if (is16BitRegisterRange && prevEnergy >= 30000 && currEnergy <= 35000) {
            anomalyType = "ROLLOVER_16BIT";
            anomalySeverity = "critical";
            anomalyMessage = `Rollover register 16-bit (batas 65.535): ${spec.label.toLowerCase()} turun dari ${fmtKwh(prevEnergy)} ke ${fmtKwh(currEnergy)} ${spec.unit} (naik-turun berulang)`;
            pendingDropMagnitude = null;
          } else {
            anomalyType = "ENERGY_DECREASE";
            anomalySeverity = "critical";
            anomalyMessage = `${spec.label} turun dari ${fmtKwh(prevEnergy)} ${spec.unit} menjadi ${fmtKwh(currEnergy)} ${spec.unit} (turun ${fmtKwh(Math.abs(delta))} ${spec.unit})`;
            pendingDropMagnitude = Math.abs(delta);
          }
          stuckStreak = 0;
          stuckReportedInStreak = false;
        } else if (
          pendingDropMagnitude !== null &&
          delta > Math.max(5, pendingDropMagnitude * 0.4)
        ) {
          anomalyType = "REBOUND_AFTER_DROP";
          anomalySeverity = "critical";
          anomalyMessage = `${spec.label} naik kembali (+${fmtKwh(delta)} ${spec.unit}) setelah sebelumnya drop — indikasi fluktuasi naik-turun`;
          pendingDropMagnitude = null;
          stuckStreak = 0;
          stuckReportedInStreak = false;
        } else {
          pendingDropMagnitude = null;
          const maxJump = isMinuteTable
            ? isCubicle
              ? 3000
              : 500
            : isCubicle
            ? 25000
            : 5000;
          const timeWindowOk = isMinuteTable ? dtMinutes <= 10 : dtHours <= 2.5;
          if (!is16BitRegisterRange && timeWindowOk && delta > maxJump) {
            anomalyType = "ENERGY_SPIKE";
            anomalySeverity = "warning";
            anomalyMessage = `Lonjakan ${spec.label.toLowerCase()} tidak wajar sebesar +${fmtKwh(delta)} ${spec.unit} (${fmtKwh(prevEnergy)} → ${fmtKwh(currEnergy)} ${spec.unit})`;
            stuckStreak = 0;
            stuckReportedInStreak = false;
          } else if (
            Math.abs(delta) <= 0.0001 &&
            currPowerMag !== null &&
            currPowerMag >= 5
          ) {
            if (stuckStreak === 0) stuckStartReading = prevValid;
            stuckStreak += 1;
            const stuckThreshold = isMinuteTable ? 8 : 3;
            if (stuckStreak >= stuckThreshold && !stuckReportedInStreak) {
              anomalyType = "ENERGY_STUCK";
              anomalySeverity = "warning";
              anomalyMessage = `${spec.label} tertahan di ${fmtKwh(currEnergy)} ${spec.unit} selama ${stuckStreak} sampel berturut-turut meski ${spec.powerLabel} ${currPower!.toFixed(1)} ${spec.powerUnit}`;
              stuckReportedInStreak = true;
            }
          } else {
            stuckStreak = 0;
            stuckReportedInStreak = false;
            stuckStartReading = null;
          }
        }

        if (anomalyType && anomalySeverity && anomalyMessage) {
          if (minAnomalyTs && row.t_stamp <= minAnomalyTs) {
            anomalyType = null;
            anomalySeverity = null;
            anomalyMessage = null;
          } else {
            const { date, time } = splitDateTime(row.t_stamp);
            const refPrev = anomalyType === "ENERGY_STUCK" && stuckStartReading ? stuckStartReading : prevValid;
            const refPrevEnergy = spec.getValue(refPrev) ?? prevEnergy;
            anomalies.push({
              id: `${table}:${meta.pmId}${idSuffix}:${row.t_stamp}:${anomalyType}`,
              detectedAt: detectedAtIso,
              sourceTable: table,
              pmId: meta.pmId,
              pmName: meta.name,
              factory: meta.factory,
              area: meta.area,
              groupId: row.group_id || meta.groupId,
              metric: metricKey,
              type: anomalyType,
              severity: anomalySeverity,
              date,
              time,
              timestamp: row.t_stamp,
              prevTimestamp: refPrev.t_stamp,
              prevEnergy: refPrevEnergy,
              currEnergy,
              deltaEnergy: delta,
              activePower: currPower,
              message: anomalyMessage,
              acknowledged: false,
              read: initialRead
            });
          }
        }
      } else if (currEnergy < 0) {
        if (!minAnomalyTs || row.t_stamp > minAnomalyTs) {
          anomalyType = "NEGATIVE_ENERGY";
          anomalySeverity = "critical";
          anomalyMessage = `Nilai ${spec.label.toLowerCase()} negatif (${fmtKwh(currEnergy)} ${spec.unit})`;
          const { date, time } = splitDateTime(row.t_stamp);
          anomalies.push({
            id: `${table}:${meta.pmId}${idSuffix}:${row.t_stamp}:${anomalyType}`,
            detectedAt: detectedAtIso,
            sourceTable: table,
            pmId: meta.pmId,
            pmName: meta.name,
            factory: meta.factory,
            area: meta.area,
            groupId: row.group_id || meta.groupId,
            metric: metricKey,
            type: anomalyType,
            severity: anomalySeverity,
            date,
            time,
            timestamp: row.t_stamp,
            prevTimestamp: row.t_stamp,
            prevEnergy: currEnergy,
            currEnergy,
            deltaEnergy: 0,
            activePower: currPower,
            message: anomalyMessage,
            acknowledged: false,
            read: initialRead
          });
        }
      }

      prevValid = row;
    }

    annotations.push({
      delta,
      anomalyType,
      anomalySeverity,
      anomalyMessage
    });
  }

  return { annotations, anomalies };
}

export function analyzeSinglePmSeries(
  pmId: string,
  table: SourceTable,
  readings: RawPmReading[],
  detectedAtIso: string,
  options?: { markInitialRead?: boolean; minAnomalyTimestamp?: string | null }
): {
  annotated: AnnotatedReading[];
  anomalies: AnomalyEvent[];
} {
  if (readings.length === 0) {
    return { annotated: [], anomalies: [] };
  }

  const sorted = [...readings].sort((a, b) => {
    if (a.t_stamp !== b.t_stamp) return a.t_stamp.localeCompare(b.t_stamp);
    return a.id - b.id;
  });

  const { annotations, anomalies } = analyzeSortedPmMetric(
    pmId,
    table,
    sorted,
    detectedAtIso,
    "active_energy",
    options
  );

  const annotated: AnnotatedReading[] = sorted.map((row, idx) => ({
    ...row,
    delta_energy: annotations[idx].delta,
    anomaly_type: annotations[idx].anomalyType,
    anomaly_severity: annotations[idx].anomalySeverity,
    anomaly_message: annotations[idx].anomalyMessage
  }));

  return { annotated, anomalies };
}

/**
 * Runs identical monotonic cumulative-energy anomaly detection across all 3 cumulative registers
 * (Active Energy kWh, Apparent Energy kVAh, Reactive Energy kVARh) on a single sorted PM series.
 */
export function analyzeSinglePmAllCumulativeSeries(
  pmId: string,
  table: SourceTable,
  readings: RawPmReading[],
  detectedAtIso: string,
  options?: { markInitialRead?: boolean; minAnomalyTimestamp?: string | null }
): {
  annotated: AnnotatedReading[];
  anomaliesByMetric: Record<CumulativeMetricKey, AnomalyEvent[]>;
} {
  if (readings.length === 0) {
    return {
      annotated: [],
      anomaliesByMetric: {
        active_energy: [],
        kvah: [],
        kvarh: []
      }
    };
  }

  const sorted = [...readings].sort((a, b) => {
    if (a.t_stamp !== b.t_stamp) return a.t_stamp.localeCompare(b.t_stamp);
    return a.id - b.id;
  });

  const kwhRes = analyzeSortedPmMetric(pmId, table, sorted, detectedAtIso, "active_energy", options);
  const kvahRes = analyzeSortedPmMetric(pmId, table, sorted, detectedAtIso, "kvah", options);
  const kvarhRes = analyzeSortedPmMetric(pmId, table, sorted, detectedAtIso, "kvarh", options);

  const annotated: AnnotatedReading[] = sorted.map((row, idx) => ({
    ...row,
    delta_energy: kwhRes.annotations[idx].delta,
    anomaly_type: kwhRes.annotations[idx].anomalyType,
    anomaly_severity: kwhRes.annotations[idx].anomalySeverity,
    anomaly_message: kwhRes.annotations[idx].anomalyMessage,
    delta_kvah: kvahRes.annotations[idx].delta,
    kvah_anomaly_type: kvahRes.annotations[idx].anomalyType,
    kvah_anomaly_severity: kvahRes.annotations[idx].anomalySeverity,
    kvah_anomaly_message: kvahRes.annotations[idx].anomalyMessage,
    delta_kvarh: kvarhRes.annotations[idx].delta,
    kvarh_anomaly_type: kvarhRes.annotations[idx].anomalyType,
    kvarh_anomaly_severity: kvarhRes.annotations[idx].anomalySeverity,
    kvarh_anomaly_message: kvarhRes.annotations[idx].anomalyMessage
  }));

  return {
    annotated,
    anomaliesByMetric: {
      active_energy: kwhRes.anomalies,
      kvah: kvahRes.anomalies,
      kvarh: kvarhRes.anomalies
    }
  };
}

function buildSparkline(annotated: AnnotatedReading[], maxPoints = 40): SparklinePoint[] {
  const valid = annotated.filter((r) => r.active_energy !== null);
  if (valid.length === 0) return [];
  if (valid.length <= maxPoints) {
    return valid.map((r) => ({
      t: r.t_stamp,
      v: r.active_energy as number,
      anomaly: r.anomaly_type !== null
    }));
  }

  const step = valid.length / maxPoints;
  const pickedIndices = new Set<number>();
  for (let i = 0; i < maxPoints; i++) {
    pickedIndices.add(Math.min(valid.length - 1, Math.floor(i * step)));
  }
  pickedIndices.add(valid.length - 1);
  valid.forEach((r, idx) => {
    if (r.anomaly_type !== null) pickedIndices.add(idx);
  });

  return Array.from(pickedIndices)
    .sort((a, b) => a - b)
    .map((idx) => ({
      t: valid[idx].t_stamp,
      v: valid[idx].active_energy as number,
      anomaly: valid[idx].anomaly_type !== null
    }));
}

export function buildPmHealthOverview(params: {
  minuteReadings: RawPmReading[];
  hourlyReadings: RawPmReading[];
  latestMinutePerPm: RawPmReading[];
  latestHourlyPerPm: RawPmReading[];
  source: "both" | SourceTable;
  minAnomalyTimestamp?: string | null;
}): {
  pms: PmHealthSummary[];
  anomalies: AnomalyEvent[];
} {
  const detectedAtIso = new Date().toISOString();
  const nowMs = Date.now();
  const minAnomalyTs = params.minAnomalyTimestamp || null;

  const minuteByPm = new Map<string, RawPmReading[]>();
  const hourlyByPm = new Map<string, RawPmReading[]>();
  const latestMinByPm = new Map<string, RawPmReading>();
  const latestHrByPm = new Map<string, RawPmReading>();

  for (const r of params.minuteReadings) {
    const list = minuteByPm.get(r.pm_id) || [];
    list.push(r);
    minuteByPm.set(r.pm_id, list);
  }
  for (const r of params.hourlyReadings) {
    const list = hourlyByPm.get(r.pm_id) || [];
    list.push(r);
    hourlyByPm.set(r.pm_id, list);
  }
  for (const r of params.latestMinutePerPm) latestMinByPm.set(r.pm_id, r);
  for (const r of params.latestHourlyPerPm) latestHrByPm.set(r.pm_id, r);

  const allPmIds = new Set<string>(getAllCatalogPms().map((m) => m.pmId));
  for (const id of minuteByPm.keys()) allPmIds.add(id);
  for (const id of hourlyByPm.keys()) allPmIds.add(id);
  for (const id of latestMinByPm.keys()) allPmIds.add(id);
  for (const id of latestHrByPm.keys()) allPmIds.add(id);

  const allAnomalies: AnomalyEvent[] = [];
  const pms: PmHealthSummary[] = [];

  for (const pmId of allPmIds) {
    const minRows = params.source === "electric_pm_telemetry" ? [] : minuteByPm.get(pmId) || [];
    const hrRows = params.source === "electric_pm_telemetry_minute" ? [] : hourlyByPm.get(pmId) || [];

    const minResult = analyzeSinglePmSeries(pmId, "electric_pm_telemetry_minute", minRows, detectedAtIso, {
      markInitialRead: true,
      minAnomalyTimestamp: minAnomalyTs
    });
    const hrResult = analyzeSinglePmSeries(pmId, "electric_pm_telemetry", hrRows, detectedAtIso, {
      markInitialRead: true,
      minAnomalyTimestamp: minAnomalyTs
    });

    const pmAnomalies = [...minResult.anomalies, ...hrResult.anomalies].sort((a, b) =>
      b.timestamp.localeCompare(a.timestamp)
    );
    allAnomalies.push(...pmAnomalies);

    const latestMin = params.source === "electric_pm_telemetry" ? undefined : (minRows[minRows.length - 1] ?? latestMinByPm.get(pmId));
    const latestHr = params.source === "electric_pm_telemetry_minute" ? undefined : (hrRows[hrRows.length - 1] ?? latestHrByPm.get(pmId));

    let latestReading: RawPmReading | null = null;
    if (latestMin && latestHr) {
      latestReading = latestMin.t_stamp >= latestHr.t_stamp ? latestMin : latestHr;
    } else {
      latestReading = latestMin ?? latestHr ?? null;
    }

    const meta = resolvePmMeta(pmId, latestReading?.group_id);
    const staleMinutes = latestReading
      ? Math.max(0, Math.round((nowMs - parseWibTimestampMs(latestReading.t_stamp)) / 60_000))
      : null;

    const staleLimit =
      latestReading?.source_table === "electric_pm_telemetry_minute"
        ? STALE_MINUTE_THRESHOLD_MIN
        : STALE_HOURLY_THRESHOLD_MIN;
    const isFresh = staleMinutes !== null && staleMinutes <= staleLimit;
    const isOnline = Boolean(latestReading && isFresh && latestReading.status !== false);

    const baseAnnotated = minResult.annotated.length >= 2 ? minResult.annotated : hrResult.annotated;
    const postResetAnnotated = minAnomalyTs
      ? baseAnnotated.filter((r) => r.t_stamp >= minAnomalyTs)
      : baseAnnotated;
    const primaryAnnotated = postResetAnnotated.length >= 2 ? postResetAnnotated : baseAnnotated;
    const energyValues = primaryAnnotated
      .map((r) => r.active_energy)
      .filter((v): v is number => v !== null);

    const minEnergy = energyValues.length > 0 ? Math.min(...energyValues) : null;
    const maxEnergy = energyValues.length > 0 ? Math.max(...energyValues) : null;
    const netDeltaEnergy =
      energyValues.length >= 2
        ? Number((energyValues[energyValues.length - 1] - energyValues[0]).toFixed(2))
        : null;

    const rolloverCount = pmAnomalies.filter((a) => a.type === "ROLLOVER_16BIT").length;
    const dropCount = pmAnomalies.filter(
      (a) =>
        a.type === "ENERGY_DECREASE" ||
        a.type === "ROLLOVER_16BIT" ||
        a.type === "DROP_TO_ZERO" ||
        a.type === "NEGATIVE_ENERGY"
    ).length;
    const reboundCount = pmAnomalies.filter((a) => a.type === "REBOUND_AFTER_DROP").length;
    const spikeCount = pmAnomalies.filter((a) => a.type === "ENERGY_SPIKE").length;
    const stuckCount = pmAnomalies.filter((a) => a.type === "ENERGY_STUCK").length;
    const fluctuationCount = dropCount + reboundCount;
    const latestAnomaly = pmAnomalies[0] ?? null;

    let healthStatus: HealthStatus = "healthy";
    let statusReason = minAnomalyTs
      ? `Aman — belum ada anomali sejak reset (${minAnomalyTs.slice(11)} WIB)`
      : "Akumulasi active energy naik konsisten";

    if (dropCount > 0 || reboundCount > 0) {
      healthStatus = "critical";
      statusReason =
        rolloverCount > 0 && rolloverCount === dropCount
          ? `Rollover register 16-bit 65.535 (${rolloverCount}x naik-turun)`
          : `Terdeteksi ${dropCount}x penurunan / drop active energy${reboundCount > 0 ? ` (${reboundCount}x rebound naik-turun)` : ""}`;
    } else if (!latestReading || (minRows.length === 0 && hrRows.length === 0 && !isFresh)) {
      healthStatus = "offline";
      statusReason = latestReading
        ? `Data terhenti sejak ${latestReading.t_stamp}`
        : "Belum ada data di tabel telemetry";
    } else if (spikeCount > 0 || stuckCount > 0) {
      healthStatus = "warning";
      statusReason =
        spikeCount > 0
          ? `Terdeteksi ${spikeCount}x lonjakan active energy tidak wajar`
          : `Active energy tertahan (${stuckCount}x) saat beban aktif`;
    } else if (!isFresh || latestReading.status === false) {
      healthStatus = "offline";
      statusReason =
        latestReading.status === false
          ? "Status komunikasi PM offline"
          : `Data terakhir ${staleMinutes} menit lalu`;
    }

    pms.push({
      pmId: meta.pmId,
      pmName: meta.name,
      factory: meta.factory,
      area: meta.area,
      groupId: latestReading?.group_id || meta.groupId,
      healthStatus,
      statusReason,
      latestSource: latestReading?.source_table ?? null,
      lastTimestamp: latestReading?.t_stamp ?? null,
      staleMinutes,
      isOnline,
      latestEnergy: latestReading?.active_energy ?? null,
      latestPowerKw: latestReading?.active_power_total ?? null,
      latestVoltLl: latestReading?.volt_ll ?? null,
      latestPowerFactor: latestReading?.power_factor ?? null,
      minEnergy,
      maxEnergy,
      netDeltaEnergy,
      sampleCountMinute: minRows.length,
      sampleCountHourly: hrRows.length,
      dropCount,
      reboundCount,
      fluctuationCount,
      spikeCount,
      stuckCount,
      totalAnomalies: pmAnomalies.length,
      lastAnomalyAt: latestAnomaly?.timestamp ?? null,
      lastAnomalyType: latestAnomaly?.type ?? null,
      lastAnomalyDelta: latestAnomaly?.deltaEnergy ?? null,
      sparkline: buildSparkline(primaryAnnotated)
    });
  }

  const severityOrder: Record<HealthStatus, number> = {
    critical: 0,
    warning: 1,
    offline: 2,
    healthy: 3
  };
  pms.sort((a, b) => {
    if (severityOrder[a.healthStatus] !== severityOrder[b.healthStatus]) {
      return severityOrder[a.healthStatus] - severityOrder[b.healthStatus];
    }
    if (b.dropCount !== a.dropCount) return b.dropCount - a.dropCount;
    return a.pmId.localeCompare(b.pmId);
  });

  return { pms, anomalies: allAnomalies };
}
