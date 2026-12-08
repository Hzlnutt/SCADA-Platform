// =============================================================================
// Gas Overview Deterministic Preview Fallbacks & Conversion Helpers
// Hybrid Architecture:
//   - LIVE from PLC / DB: Boiler 4 (Flow & Status), Boiler 5 (Flow, Status, Run Hour),
//     Pressure Gas, Temp Gas, Correction Factor, Gas Tariff & Real-time USD/IDR FX.
//   - STATIC PREVIEW (until sensors wired): Boiler 3 (6 ton), Genset Caterpillar 1350 kVA,
//     PGN Main Meter fallback when DB has no rows yet.
// Factory Allocation (User Confirmed):
//   - Factory 1 (Fact-1): Boiler 3 (6 ton)
//   - Factory 2 (Fact-2): Boiler 4 (6 ton), Boiler 5 (18 ton), Genset Caterpillar 1350 kVA
// =============================================================================

// PGN standard conversion factor used across backend gas.analytics.ts
export const NM3_TO_MMBTU = 0.03531;

export interface GasEquipmentStaticFallback {
  id: "boiler3" | "boiler4" | "genset" | "boiler5";
  name: string;
  shortName: string;
  capacityLabel: string;
  factory: "fact1" | "fact2";
  hasLivePlc: boolean;
  fallbackStatus: "RUN" | "STANDBY";
  fallbackFlowNm3h: number;
  fallbackTodayNm3: number;
  fallbackRunHours: number;
}

export const GAS_EQUIPMENT_DEFAULTS: Record<GasEquipmentStaticFallback["id"], GasEquipmentStaticFallback> = {
  boiler3: {
    id: "boiler3",
    name: "Boiler 3 (6 ton)",
    shortName: "Boiler 3 (6t)",
    capacityLabel: "6 ton/h",
    factory: "fact1",
    hasLivePlc: false,
    fallbackStatus: "RUN",
    fallbackFlowNm3h: 142.5,
    fallbackTodayNm3: 2485.0,
    fallbackRunHours: 2450
  },
  boiler4: {
    id: "boiler4",
    name: "Boiler 4 (6 ton)",
    shortName: "Boiler 4 (6t)",
    capacityLabel: "6 ton/h",
    factory: "fact2",
    hasLivePlc: true,
    fallbackStatus: "RUN",
    fallbackFlowNm3h: 118.4,
    fallbackTodayNm3: 1962.5,
    fallbackRunHours: 1980
  },
  genset: {
    id: "genset",
    name: "Genset Caterpillar 1350 kVA",
    shortName: "Genset CAT 1350",
    capacityLabel: "1350 kVA",
    factory: "fact2",
    hasLivePlc: false,
    fallbackStatus: "STANDBY",
    fallbackFlowNm3h: 0.0,
    fallbackTodayNm3: 0.0,
    fallbackRunHours: 853
  },
  boiler5: {
    id: "boiler5",
    name: "Boiler 5 (18 ton)",
    shortName: "Boiler 5 (18t)",
    capacityLabel: "18 ton/h",
    factory: "fact2",
    hasLivePlc: true,
    fallbackStatus: "RUN",
    fallbackFlowNm3h: 168.2,
    fallbackTodayNm3: 3035.0,
    fallbackRunHours: 3211
  }
};

// Fallback Gas Condition parameters (overridden live by Boiler 5 PLC whenever online)
export const GAS_CONDITION_FALLBACK = {
  pressureBar: 4.8,
  tempC: 28.4,
  correctionFactor: 1.0425,
  calorificValueMmbtuPerNm3: NM3_TO_MMBTU
};

// Fallback Period Consumption Table (used when PostgreSQL gas_telemetry has no records for a period)
export const GAS_CONSUMPTION_PERIOD_FALLBACK = {
  yesterdayFact1Nm3: 2410.2,
  yesterdayFact2Nm3: 4892.8,
  monthFact1Nm3: 68420.0,
  monthFact2Nm3: 138640.5,
  lastMonthFact1Nm3: 70115.0,
  lastMonthFact2Nm3: 141280.0,
  yearFact1Nm3: 792450.0,
  yearFact2Nm3: 1624820.0
};

// Exact 24 hourly labels (00:00 .. 23:00 — 1-hour polling interval, 24h range)
export const GAS_24H_LABELS = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, "0")}:00`);

// Deterministic 24h hourly curves (Nm³/h) for static units & fallback when PLC 24h history is empty
export const GAS_24H_FALLBACK_CURVES = {
  fact1Boiler3: [
    128.4, 125.0, 122.8, 120.5, 124.2, 132.6,
    144.8, 152.4, 158.0, 156.2, 151.5, 153.8,
    149.2, 146.5, 150.1, 154.6, 151.0, 145.4,
    142.0, 139.5, 136.8, 133.2, 130.5, 129.0
  ],
  fact2Boiler4: [
    105.2, 102.8, 100.4, 98.6, 101.5, 109.4,
    120.8, 128.2, 132.5, 130.4, 126.8, 129.0,
    124.5, 122.1, 125.6, 129.4, 126.2, 121.0,
    118.4, 115.8, 113.2, 110.5, 108.1, 106.4
  ],
  fact2Boiler5: [
    152.0, 148.6, 145.2, 143.0, 147.8, 158.4,
    172.6, 182.4, 188.5, 185.2, 180.6, 183.4,
    178.0, 174.5, 179.2, 184.0, 179.8, 173.2,
    168.5, 165.4, 161.8, 158.2, 155.0, 153.4
  ]
};

export function formatIdNum(val: number, decimals = 1): string {
  return (Number(val) || 0).toLocaleString("id-ID", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  });
}

export function formatIdInt(val: number): string {
  return Math.round(Number(val) || 0).toLocaleString("id-ID");
}

export function formatIdRp(val: number): string {
  return `Rp ${Math.round(Number(val) || 0).toLocaleString("id-ID")}`;
}

export function formatUsd(val: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(Number(val) || 0);
}
