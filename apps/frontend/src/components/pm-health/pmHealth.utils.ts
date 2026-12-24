import type {
  AnomalyType,
  HealthStatus,
  LivePmTelemetryItem,
  PmChecklistItem,
  SimplePmStatus,
  SourceTable
} from "./pmHealth.types";

export function fmtNumber(val: number | null | undefined, digits = 2): string {
  if (val === null || val === undefined || !Number.isFinite(val) || Math.abs(val) >= 1e20) return "—";
  return val.toLocaleString("id-ID", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  });
}

/**
 * Decodes Schneider PM5xxx 4-quadrant IEC 62053 Power Factor into standard [0.000, 1.000]
 * and rejects IEEE-754 FLT_MAX sentinel / overflow values (e.g. 3.4028235e+38 on no-load).
 */
export function normalizePfDisplay(val: number | null | undefined): number | null {
  if (val === null || val === undefined) return null;
  let num = Number(val);
  if (!Number.isFinite(num) || Math.abs(num) > 2.0) return null;
  if (num > 1.0 && num <= 2.0) num = 2.0 - num;
  else if (num < -1.0 && num >= -2.0) num = -2.0 - num;
  num = Math.min(1.0, Math.abs(num));
  return Number(num.toFixed(3));
}

export function fmtDelta(val: number | null | undefined, unit = "kWh"): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  const sign = val > 0 ? "+" : "";
  return `${sign}${fmtNumber(val, 2)} ${unit}`;
}

export function getLocalTodayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function getDaysAgoIso(days: number): string {
  const d = new Date(Date.now() - days * 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function anomalyTypeMeta(type: AnomalyType): {
  label: string;
  shortLabel: string;
  badgeClass: string;
} {
  switch (type) {
    case "DROP_TO_ZERO":
      return {
        label: "Drop ke 0 (Reset / Glitch)",
        shortLabel: "Drop ke 0",
        badgeClass: "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30"
      };
    case "ENERGY_DECREASE":
      return {
        label: "Turun / Mundur (Naik-Turun)",
        shortLabel: "Energi Turun",
        badgeClass: "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30"
      };
    case "ROLLOVER_16BIT":
      return {
        label: "Rollover Register 16-bit (65.535 → 0)",
        shortLabel: "Rollover 65.535",
        badgeClass: "bg-fuchsia-500/15 text-fuchsia-700 dark:text-fuchsia-300 border-fuchsia-500/30"
      };
    case "REBOUND_AFTER_DROP":
      return {
        label: "Naik Kembali Setelah Drop",
        shortLabel: "Rebound Naik-Turun",
        badgeClass: "bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/30"
      };
    case "NEGATIVE_ENERGY":
      return {
        label: "Nilai Negatif",
        shortLabel: "Negatif",
        badgeClass: "bg-red-600/15 text-red-700 dark:text-red-300 border-red-600/30"
      };
    case "ENERGY_SPIKE":
      return {
        label: "Lonjakan Ekstrem",
        shortLabel: "Lonjakan",
        badgeClass: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30"
      };
    case "ENERGY_STUCK":
      return {
        label: "Tertahan / Stuck Saat Berbeban",
        shortLabel: "Energi Stuck",
        badgeClass: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30"
      };
  }
}

/**
 * Simplifies PM health status into strictly 2 states: "normal" or "bermasalah".
 * Eliminates the intermediate "Peringatan" / warning state.
 */
export function resolveSimplePmStatus(
  healthStatus: HealthStatus | null | undefined,
  liveItem?: LivePmTelemetryItem | null
): SimplePmStatus {
  if (liveItem && liveItem.status === false) return "bermasalah";
  if (healthStatus === "critical" || healthStatus === "offline") return "bermasalah";
  return "normal";
}

export function simpleStatusMeta(status: SimplePmStatus): {
  label: string;
  dotClass: string;
  badgeClass: string;
} {
  if (status === "bermasalah") {
    return {
      label: "Bermasalah",
      dotClass: "bg-rose-500",
      badgeClass: "bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/30"
    };
  }
  return {
    label: "Normal",
    dotClass: "bg-emerald-500",
    badgeClass: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/25"
  };
}

export function healthStatusMeta(status: HealthStatus): {
  label: string;
  dotClass: string;
  badgeClass: string;
} {
  return simpleStatusMeta(resolveSimplePmStatus(status));
}

export function sourceTableShort(table: SourceTable | null): string {
  if (table === "electric_pm_telemetry_minute") return "Per Menit";
  if (table === "electric_pm_telemetry") return "Per Jam";
  return "—";
}

export function getEmptyChecklistItem(pmId: string): PmChecklistItem {
  return {
    pmId,
    ewonChecked: false,
    endpointChecked: false,
    panelLcdChecked: false,
    ewonCheckedAt: null,
    endpointCheckedAt: null,
    panelLcdCheckedAt: null,
    notes: "",
    updatedAt: null,
    updatedBy: null
  };
}

export function getChecklistProgress(item?: PmChecklistItem | null): {
  checkedCount: number;
  total: number;
  isComplete: boolean;
  isPartial: boolean;
  status: "complete" | "partial" | "unchecked";
} {
  const checkedCount =
    (item?.ewonChecked ? 1 : 0) +
    (item?.endpointChecked ? 1 : 0) +
    (item?.panelLcdChecked ? 1 : 0);
  const isComplete = checkedCount === 3;
  const isPartial = checkedCount > 0 && checkedCount < 3;
  return {
    checkedCount,
    total: 3,
    isComplete,
    isPartial,
    status: isComplete ? "complete" : isPartial ? "partial" : "unchecked"
  };
}

let sharedAudioCtx: AudioContext | null = null;

export function playPmAnomalyChime() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    if (!sharedAudioCtx) {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === "suspended") {
      void sharedAudioCtx.resume();
    }

    const now = sharedAudioCtx.currentTime;
    const notes = [880, 1174.66];
    notes.forEach((freq, idx) => {
      if (!sharedAudioCtx) return;
      const osc = sharedAudioCtx.createOscillator();
      const gain = sharedAudioCtx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + idx * 0.14);

      gain.gain.setValueAtTime(0.001, now + idx * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.14, now + idx * 0.14 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.14 + 0.28);

      osc.connect(gain);
      gain.connect(sharedAudioCtx.destination);
      osc.start(now + idx * 0.14);
      osc.stop(now + idx * 0.14 + 0.3);
    });
  } catch {
    // Ignore autoplay restrictions before user gesture
  }
}
