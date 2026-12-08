// =============================================================================
// Gas Module Equipment Metadata & Formatting Helpers (ZERO Dummy Telemetry!)
// Factory Allocation (User Confirmed):
//   - Factory 1 (Fact-1): Boiler 3 (6 ton), Boiler 4 (6 ton), Genset Caterpillar 1350 kVA
//   - Factory 2 (Fact-2): Boiler 5 (18 ton) ONLY
// Live PLC APIs available: Boiler 4 (Flow & Status), Boiler 5 (Flow, Status, Run Hour),
//   PressureGas_5, TempGas_5, Gas Correction Factor, Gas Tariff & Live USD/IDR FX.
// Units without APIs (Boiler 3, Genset CAT, standalone PGN meter): shown strictly as "—" / No API.
// =============================================================================

// =============================================================================
// Official PT Widatra Bhakti Gas Supply Contract & Excel Formula Constants
//   VB    = V_Total × ((1.01325 + P) / 1.01325) × ((273 + TB) / (273 + Tavg)) × K
//   K     = 1 + (0.002 × P)                                  (FIXED formula)
//   MMBTU = (35.3147 / 1) × (GHV / 1,000,000) × VB           (GHV editable monthly)
// =============================================================================
export const GAS_PB_BAR = 1.01325;         // Base atmospheric pressure (bar) — FIXED
export const GAS_TB_C = 27;                // Base temperature (°C, 273 + 27 = 300 K) — FIXED
export const GAS_K_COEFF = 0.002;          // K = 1 + (0.002 × P) — FIXED formula
export const GAS_M3_TO_SCF = 35.3147;      // Cubic meter to SCF conversion factor — FIXED
export const DEFAULT_GAS_GHV = 1030.9822;  // Gross Heating Value (BTU/SCF) from PT. Pertagas Niaga

export function computeGasKFactor(pressureBar: number | null): number | null {
  if (pressureBar === null || !Number.isFinite(pressureBar)) return null;
  return Number((1 + GAS_K_COEFF * pressureBar).toFixed(6));
}

export function computeGasCorrectionFactor(
  pressureBar: number | null,
  tempC: number | null
): number | null {
  if (pressureBar === null || !Number.isFinite(pressureBar)) return null;
  const tAvg = tempC !== null && Number.isFinite(tempC) ? tempC : GAS_TB_C;
  const k = 1 + GAS_K_COEFF * pressureBar;
  const factor =
    ((GAS_PB_BAR + pressureBar) / GAS_PB_BAR) *
    ((273 + GAS_TB_C) / (273 + tAvg)) *
    k;
  return Number(factor.toFixed(6));
}

export function computeMmbtuPerVb(ghvBtuScf: number = DEFAULT_GAS_GHV): number {
  const safeGhv = Number.isFinite(ghvBtuScf) && ghvBtuScf > 0 ? ghvBtuScf : DEFAULT_GAS_GHV;
  return (GAS_M3_TO_SCF * safeGhv) / 1_000_000;
}

export function computeGasMmbtu(vb: number, ghvBtuScf: number = DEFAULT_GAS_GHV): number {
  if (!Number.isFinite(vb)) return 0;
  return vb * computeMmbtuPerVb(ghvBtuScf);
}

// Default conversion factor at DEFAULT_GAS_GHV (1030.9822 BTU/SCF -> ~0.03640883 MMBTU/Nm³)
export const NM3_TO_MMBTU = computeMmbtuPerVb(DEFAULT_GAS_GHV);

// Reference Gas Composition & Physical Properties (PT. Pertagas Niaga / PT. Pertamina Gas Printout)
export const PERTAGAS_GAS_COMPOSITION = [
  { component: "Methane (CH₄)", tag: "GAS.METHAN", molPct: 98.4481 },
  { component: "Carbon Dioxide (CO₂)", tag: "GAS.CO2", molPct: 0.5434 },
  { component: "Nitrogen (N₂)", tag: "GAS.N2", molPct: 0.5298 },
  { component: "Ethane (C₂H₆)", tag: "GAS.ETHANE", molPct: 0.1106 },
  { component: "Propane (C₃H₈)", tag: "GAS.PROPAN", molPct: 0.1086 },
  { component: "n-Butane (n-C₄H₁₀)", tag: "GAS.BUTANE.N", molPct: 0.0954 },
  { component: "i-Butane (i-C₄H₁₀)", tag: "GAS.BUTANE.I", molPct: 0.0941 },
  { component: "i-Pentane (i-C₅H₁₂)", tag: "GAS.PENTAN.I", molPct: 0.0421 },
  { component: "n-Pentane (n-C₅H₁₂)", tag: "GAS.PENTAN.N", molPct: 0.0245 },
  { component: "n-Hexane (n-C₆H₁₄)", tag: "GAS.HEXANE.N", molPct: 0.0034 },
  { component: "Water Vapor (H₂O)", tag: "H2O", molPct: 0.0 }
] as const;

export const PERTAGAS_PHYSICAL_PROPERTIES = [
  { label: "Specific Gravity (GRAV.SPEC)", value: "0,5749", unit: "—" },
  { label: "Gross Heating Value (GAS.HEAT.VAL)", value: "1.030,9822", unit: "BTU/SCF" },
  { label: "Compressibility at Flow (Zf)", value: "0,9330", unit: "—" },
  { label: "Compressibility at Base (Zb)", value: "0,9979", unit: "—" },
  { label: "Supercompressibility (Fpv)", value: "1,0342", unit: "—" },
  { label: "Pipe Inside Diameter (DIAM_PIPE)", value: "3,8260", unit: "in" },
  { label: "Orifice Diameter (DIAM_ORIF)", value: "2,6501", unit: "in" }
] as const;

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
