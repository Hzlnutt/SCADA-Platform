// =============================================================================
// Gas Module Equipment Metadata & Formatting Helpers (ZERO Dummy Telemetry!)
// Factory Allocation (User Confirmed):
//   - Factory 1 (Fact-1): Boiler 3 (6 ton), Boiler 4 (6 ton), Genset Caterpillar 1350 kVA
//   - Factory 2 (Fact-2): Boiler 5 (18 ton) ONLY
// Live PLC APIs available: Boiler 4 (Flow & Status), Boiler 5 (Flow, Status, Run Hour),
//   PressureGas_5, TempGas_5, Gas Correction Factor, Gas Tariff & Live USD/IDR FX.
// Units without APIs (Boiler 3, Genset CAT, standalone PGN meter): shown strictly as "—" / No API.
// =============================================================================

// PGN standard billing calorific conversion factor (MMBTU per Nm³)
export const NM3_TO_MMBTU = 0.03531;

export interface GasEquipmentMeta {
  id: "boiler3" | "boiler4" | "genset" | "boiler5";
  name: string;
  shortName: string;
  capacityLabel: string;
  factory: "fact1" | "fact2";
  hasLivePlc: boolean;
}

export const GAS_EQUIPMENT_META: Record<GasEquipmentMeta["id"], GasEquipmentMeta> = {
  boiler3: {
    id: "boiler3",
    name: "Boiler 3 (6 ton)",
    shortName: "Boiler 3 (6t)",
    capacityLabel: "6 ton/h",
    factory: "fact1",
    hasLivePlc: false
  },
  boiler4: {
    id: "boiler4",
    name: "Boiler 4 (6 ton)",
    shortName: "Boiler 4 (6t)",
    capacityLabel: "6 ton/h",
    factory: "fact1",
    hasLivePlc: true
  },
  genset: {
    id: "genset",
    name: "Genset Caterpillar 1350 kVA",
    shortName: "Genset CAT 1350",
    capacityLabel: "1350 kVA",
    factory: "fact1",
    hasLivePlc: false
  },
  boiler5: {
    id: "boiler5",
    name: "Boiler 5 (18 ton)",
    shortName: "Boiler 5 (18t)",
    capacityLabel: "18 ton/h",
    factory: "fact2",
    hasLivePlc: true
  }
};

// Exact 24 hourly labels (00:00 .. 23:00 WIB)
export const GAS_24H_LABELS = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, "0")}:00`);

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
