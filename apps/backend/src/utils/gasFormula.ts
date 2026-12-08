// =============================================================================
// Official PT Widatra Bhakti Gas Supply Contract & "Simulasi Supply CNG dan PGN"
// Pure, zero-dependency gas formula constants & calculation helpers
//
//   K     = 1 + (0.002 × P)                                  (FIXED formula)
//   VB    = V_Total × ((1.01325 + P) / 1.01325)
//                   × ((273 + 27) / (273 + Tavg)) × K        (FIXED constants)
//   MMBTU = (35.3147 / 1) × (GHV / 1,000,000) × VB           (GHV monthly editable)
// =============================================================================

export const GAS_PB_BAR = 1.01325;        // Base atmospheric pressure (bar) — FIXED
export const GAS_TB_C = 27;               // Base temperature (°C, 273 + 27 = 300 K) — FIXED
export const GAS_K_COEFF = 0.002;         // Compressibility K = 1 + (0.002 * P) — FIXED formula
export const GAS_M3_TO_SCF = 35.3147;     // Standard m³ to SCF factor — FIXED
export const DEFAULT_GAS_GHV = 1030.9822; // Default GHV (BTU/SCF) from PT. Pertagas Niaga

export const computeGasKFactor = (pressureGas: number | null): number => {
  const P = pressureGas !== null && !isNaN(pressureGas) ? pressureGas : 0;
  return Number((1 + GAS_K_COEFF * P).toFixed(6));
};

export const computeGasCorrectionFactor = (
  pressureGas: number | null,
  tempGas: number | null
): number => {
  const P = pressureGas !== null && !isNaN(pressureGas) ? pressureGas : 0;
  const TAVG = tempGas !== null && !isNaN(tempGas) ? tempGas : GAS_TB_C;
  const K = 1 + GAS_K_COEFF * P;
  const factor =
    ((GAS_PB_BAR + P) / GAS_PB_BAR) *
    ((273 + GAS_TB_C) / (273 + TAVG)) *
    K;
  return Number(factor.toFixed(6));
};

export const computeGasMmbtuPerVb = (ghvBtuScf: number = DEFAULT_GAS_GHV): number => {
  const safeGhv = Number.isFinite(ghvBtuScf) && ghvBtuScf > 0 ? ghvBtuScf : DEFAULT_GAS_GHV;
  return (GAS_M3_TO_SCF * safeGhv) / 1_000_000;
};

export const computeGasMmbtu = (vb: number, ghvBtuScf: number = DEFAULT_GAS_GHV): number => {
  if (!Number.isFinite(vb)) return 0;
  return vb * computeGasMmbtuPerVb(ghvBtuScf);
};
