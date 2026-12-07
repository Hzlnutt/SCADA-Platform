// =============================================================================
// Static Preview / Mockup Data for Utility Consumption -> Water
// Used while Water PLC / Deep Well / Flowmeter APIs are not yet connected.
// Every card displays a transparent "Statis · No API" indicator badge.
// =============================================================================

export interface WaterTankMock {
  id: string;
  name: string;
  subtitle?: string;
  capacityL: number;
  levelPct: number;
  volumeL: number;
  tone: "amber" | "emerald" | "cyan";
}

export interface OverviewBranchLine {
  id: string;
  label: string;
  flowM3h: number;
  dailyM3: number;
  tone?: "normal" | "danger" | "amber";
}

export interface WaterQualityRow {
  parameter: string;
  dw3: string;
  dw4: string;
  standard: string;
  ok: boolean;
}

export interface DeepWellConsumptionRow {
  period: string;
  periodEn: string;
  dw3M3: number;
  dw4M3: number;
  totalM3: number;
}

export interface DistributionLineMock {
  no: number;
  id: string;
  label: string;
  flowLpm: number;
  flowM3h: number;
  dailyM3: number;
  pctTotal: number;
  color: string;
  accent?: "normal" | "danger" | "amber";
}

export interface FactorySubLineMock {
  id: string;
  label: string;
  flowLpm: number;
  flowM3h: number;
  dailyM3: number;
  accent?: "normal" | "danger";
}

// ── Shared Top-Level KPIs (Mockup 1 & Mockup 2) ─────────────────────────────
const DW3_TODAY_M3 = 732.4;
const FACTORY1_TANK3_TODAY_M3 = 596.8;
const FACTORY2_TANK12_TODAY_M3 = Math.max(0, Number((DW3_TODAY_M3 - FACTORY1_TANK3_TODAY_M3).toFixed(1)));

export const WATER_KPI_STATIC = {
  // Overview top 5 KPIs (DW-3 only; Factory 2 = DW-3 - Factory 1 Tank-3)
  totalProductionTodayM3: DW3_TODAY_M3,
  dw3TodayM3: DW3_TODAY_M3,
  dw4TodayM3: 740.0,
  factory1ConsumptionTodayM3: FACTORY1_TANK3_TODAY_M3,
  factory2ConsumptionTodayM3: FACTORY2_TANK12_TODAY_M3,
  realtimeActivePowerKw: 18.6,
  // Distribution page KPIs
  distTotalProductionM3h: 1472.4,
  totalDistributionTodayM3: 1460.8,
  consumptionTodayM3: 1438.0,
  energyPumpKwh: 789.6,
  monthlyConsumptionM3: 43216.0,
  monthlyTargetM3: 45000.0,
  monthlyTargetPct: 96.0,
  compliancePct: 100.0
};

// ── Storage Tanks ───────────────────────────────────────────────────────────
export const WATER_TANKS_STATIC: Record<"tank1" | "tank2" | "tank3", WaterTankMock> = {
  tank1: {
    id: "tank-1",
    name: "Tank-1",
    capacityL: 50000,
    levelPct: 65,
    volumeL: 32500,
    tone: "amber"
  },
  tank2: {
    id: "tank-2",
    name: "Tank-2",
    capacityL: 50000,
    levelPct: 89,
    volumeL: 44500,
    tone: "emerald"
  },
  tank3: {
    id: "tank-3",
    name: "Tank-3",
    subtitle: "Factory-1 Tank",
    capacityL: 100000,
    levelPct: 73,
    volumeL: 73000,
    tone: "cyan"
  }
};

// ── Mockup 1 (Overview — Deep Well Air Baku) ────────────────────────────────
export const OVERVIEW_DW3_NODE = {
  name: "DW-3",
  status: "RUN" as const,
  flowLpm: 306.0,
  flowM3h: 18.36,
  todayM3: 732.4
};

export const OVERVIEW_BRANCH_LINES: OverviewBranchLine[] = [
  { id: "multimedia", label: "Multimedia", flowM3h: 5.8, dailyM3: 139.2, tone: "normal" },
  { id: "hydrant", label: "Hydrant", flowM3h: 2.1, dailyM3: 50.4, tone: "danger" },
  { id: "sanitari-1", label: "Sanitari-1", flowM3h: 18.3, dailyM3: 439.2, tone: "normal" },
  { id: "sanitari-2", label: "Sanitari-2", flowM3h: 12.6, dailyM3: 302.4, tone: "normal" },
  { id: "softener-1", label: "Softener-1", flowM3h: 8.7, dailyM3: 208.8, tone: "normal" },
  { id: "softener-2", label: "Softener-2", flowM3h: 8.5, dailyM3: 204.0, tone: "normal" },
  { id: "factory-1", label: "Factory-1", flowM3h: 24.8, dailyM3: 596.8, tone: "amber" }
];

export const OVERVIEW_PUMP_STATUS = [
  {
    id: "dw3-pump",
    name: "DW-3 Pump",
    status: "RUN" as const,
    currentA: 15.2,
    runHours: 1245
  }
];

export const OVERVIEW_WATER_QUALITY: WaterQualityRow[] = [
  { parameter: "Turbidity", dw3: "0,42 NTU", dw4: "0,38 NTU", standard: "≤ 1,0 NTU", ok: true },
  { parameter: "Hardness", dw3: "220 ppm", dw4: "210 ppm", standard: "≤ 300 ppm", ok: true },
  { parameter: "pH", dw3: "7,1", dw4: "7,2", standard: "6,5 – 8,5", ok: true },
  { parameter: "TDS", dw3: "162 ppm", dw4: "158 ppm", standard: "≤ 500 ppm", ok: true }
];

// Exact 24 hourly intervals (1-hour polling interval, 24h range) — DW-3 only
export const OVERVIEW_TREND_24H = {
  labels: [
    "00:00", "01:00", "02:00", "03:00", "04:00", "05:00",
    "06:00", "07:00", "08:00", "09:00", "10:00", "11:00",
    "12:00", "13:00", "14:00", "15:00", "16:00", "17:00",
    "18:00", "19:00", "20:00", "21:00", "22:00", "23:00"
  ],
  dw3: [
    29.4, 28.8, 28.2, 27.9, 28.5, 29.8,
    31.2, 32.4, 33.1, 32.6, 31.8, 32.2,
    31.5, 30.9, 31.4, 32.0, 31.7, 30.8,
    30.2, 29.9, 29.5, 29.1, 28.7, 29.0
  ]
};

export const OVERVIEW_CONSUMPTION_TABLE: DeepWellConsumptionRow[] = [
  { period: "Hari Ini", periodEn: "Today", dw3M3: 732.4, dw4M3: 740.0, totalM3: 1472.4 },
  { period: "Kemarin", periodEn: "Yesterday", dw3M3: 718.0, dw4M3: 720.0, totalM3: 1438.0 },
  { period: "Bulan Ini", periodEn: "This Month", dw3M3: 21392.0, dw4M3: 21824.0, totalM3: 43216.0 },
  { period: "Bulan Lalu", periodEn: "Last Month", dw3M3: 22104.0, dw4M3: 21985.0, totalM3: 44089.0 },
  { period: "Tahun Ini", periodEn: "This Year", dw3M3: 424320.0, dw4M3: 426750.0, totalM3: 851070.0 }
];

export const OVERVIEW_PUMP_ENERGY = {
  activePowerKw: 18.6,
  energyTodayKwh: 789.6,
  energyMonthKwh: 23680.8,
  powerFactor: 0.861,
  costTodayRp: 912184,
  costMonthRp: 27386493
};

export const OVERVIEW_OPERATIONAL_INFO = {
  dwCount: 2,
  pumpCount: 1,
  totalTankCapacityL: 200000,
  tankSummaryNote: "Factory 2: Tank-1 & Tank-2 (100.000 L) • Factory 1: Tank-3 (100.000 L)"
};

// ── Canonical 15 Water Distribution Lines (Synced with Backend DB & Report) ──
export interface WaterDistLineDef {
  no: number;
  lineKey: string;
  label: string;
  shortLabel: string;
  group: "factory2" | "factory1";
  color: string;
  accent?: "normal" | "danger" | "amber";
}

export const WATER_DIST_LINE_DEFS: WaterDistLineDef[] = [
  // Group 1 — Factory 2 (Main Manifold after Tank-1 & Tank-2; 8 consumption lines)
  { no: 1, lineKey: "f2_multimedia", label: "Multimedia", shortLabel: "Multimedia", group: "factory2", color: "#3b82f6", accent: "normal" },
  { no: 2, lineKey: "f2_hydrant", label: "Hydrant (Fact-2)", shortLabel: "Hydrant", group: "factory2", color: "#ef4444", accent: "danger" },
  { no: 3, lineKey: "f2_sanitari_1", label: "Sanitari-1 (Fact-2)", shortLabel: "Sanitari-1", group: "factory2", color: "#10b981", accent: "normal" },
  { no: 4, lineKey: "f2_sanitari_2", label: "Sanitari-2 (Fact-2)", shortLabel: "Sanitari-2", group: "factory2", color: "#0ea5e9", accent: "normal" },
  { no: 5, lineKey: "f2_softener_1", label: "Softener-1", shortLabel: "Softener-1", group: "factory2", color: "#8b5cf6", accent: "normal" },
  { no: 6, lineKey: "f2_softener_2", label: "Softener-2", shortLabel: "Softener-2", group: "factory2", color: "#22c55e", accent: "normal" },
  { no: 7, lineKey: "f2_csr", label: "CSR", shortLabel: "CSR", group: "factory2", color: "#64748b", accent: "normal" },
  { no: 8, lineKey: "f2_rw_1_3", label: "RW-1.3", shortLabel: "RW-1.3", group: "factory2", color: "#06b6d4", accent: "normal" },
  // Group 2 — Factory 1 (Sub-Lines after Factory-1 Tank -> Flowmeter; 7 consumption lines)
  { no: 9, lineKey: "f1_wfiu1", label: "WFIU1", shortLabel: "WFIU1", group: "factory1", color: "#2563eb", accent: "normal" },
  { no: 10, lineKey: "f1_wfiu2", label: "WFIU2", shortLabel: "WFIU2", group: "factory1", color: "#14b8a6", accent: "normal" },
  { no: 11, lineKey: "f1_wfiu3", label: "WFIU3", shortLabel: "WFIU3", group: "factory1", color: "#6366f1", accent: "normal" },
  { no: 12, lineKey: "f1_sanitari_1", label: "Sanitari-1 (Fact-1)", shortLabel: "Sanitari-1", group: "factory1", color: "#059669", accent: "normal" },
  { no: 13, lineKey: "f1_sanitari_2", label: "Sanitari-2 (Fact-1)", shortLabel: "Sanitari-2", group: "factory1", color: "#0284c7", accent: "normal" },
  { no: 14, lineKey: "f1_hydrant", label: "Hydrant (Fact-1)", shortLabel: "Hydrant", group: "factory1", color: "#f43f5e", accent: "danger" },
  { no: 15, lineKey: "f1_rw_2", label: "RW-2", shortLabel: "RW-2", group: "factory1", color: "#f59e0b", accent: "amber" }
];

export const WATER_DIST_LINE_MAP = new Map(WATER_DIST_LINE_DEFS.map((d) => [d.lineKey, d]));

// Ordered visual slots for Flow Diagram List 1 (Tank-1 & Tank-2 -> 9 cards incl. empty Factory-1 pipeline + RW-1.3)
export const DIST_DIAGRAM_LIST1_SLOTS: Array<
  | { kind: "line"; lineKey: string }
  | { kind: "pipeline"; id: string; label: string }
> = [
  { kind: "line", lineKey: "f2_multimedia" },
  { kind: "line", lineKey: "f2_hydrant" },
  { kind: "line", lineKey: "f2_sanitari_1" },
  { kind: "line", lineKey: "f2_sanitari_2" },
  { kind: "line", lineKey: "f2_softener_1" },
  { kind: "line", lineKey: "f2_softener_2" },
  { kind: "pipeline", id: "factory-1-pipeline", label: "Factory-1" },
  { kind: "line", lineKey: "f2_csr" },
  { kind: "line", lineKey: "f2_rw_1_3" }
];

// Ordered visual slots for Flow Diagram List 2 (Factory-1 Tank -> Flowmeter -> 7 cards incl. RW-2)
export const DIST_DIAGRAM_LIST2_KEYS: string[] = [
  "f1_wfiu1",
  "f1_wfiu2",
  "f1_wfiu3",
  "f1_sanitari_1",
  "f1_sanitari_2",
  "f1_hydrant",
  "f1_rw_2"
];

// Single active Deep Well pump shown on Distribution Flow Diagram (DW-4 removed per user spec)
export const DIST_DW3_PUMP = {
  id: "dw-3",
  label: "DW-3",
  status: "RUN" as const,
  flowLpm: 306.0,
  flowM3h: 18.36,
  dailyM3: DW3_TODAY_M3
};

// Automatic static preview values for Flow Diagram nodes (15 lines incl. RW-1.3 & RW-2 + Flowmeter)
// Used on Flow Diagram, Monthly Daily Trend & YTD Total while sensor APIs are pending.
// NOTE: "Distribution Consumption (Today)" table uses ONLY real manual inputs from /air/laporan.
export const DIST_DIAGRAM_PREVIEW_BY_KEY: Record<
  string,
  { flowLpm: number; flowM3h: number; dailyM3: number }
> = {
  // Factory 2 — List 1 (8 lines incl. RW-1.3)
  f2_multimedia: { flowLpm: 19.6, flowM3h: 1.18, dailyM3: 28.3 },
  f2_hydrant: { flowLpm: 4.2, flowM3h: 0.25, dailyM3: 6.0 },
  f2_sanitari_1: { flowLpm: 14.5, flowM3h: 0.87, dailyM3: 20.9 },
  f2_sanitari_2: { flowLpm: 12.8, flowM3h: 0.77, dailyM3: 18.5 },
  f2_softener_1: { flowLpm: 16.4, flowM3h: 0.98, dailyM3: 23.6 },
  f2_softener_2: { flowLpm: 11.9, flowM3h: 0.71, dailyM3: 17.1 },
  f2_csr: { flowLpm: 5.1, flowM3h: 0.31, dailyM3: 7.4 },
  f2_rw_1_3: { flowLpm: 9.6, flowM3h: 0.58, dailyM3: 13.8 },
  // Factory 1 — List 2 after Flowmeter (7 lines incl. RW-2)
  f1_wfiu1: { flowLpm: 88.4, flowM3h: 5.30, dailyM3: 127.2 },
  f1_wfiu2: { flowLpm: 79.2, flowM3h: 4.75, dailyM3: 114.0 },
  f1_wfiu3: { flowLpm: 108.5, flowM3h: 6.51, dailyM3: 156.2 },
  f1_sanitari_1: { flowLpm: 44.2, flowM3h: 2.65, dailyM3: 63.6 },
  f1_sanitari_2: { flowLpm: 39.8, flowM3h: 2.39, dailyM3: 57.4 },
  f1_hydrant: { flowLpm: 14.1, flowM3h: 0.85, dailyM3: 20.4 },
  f1_rw_2: { flowLpm: 40.3, flowM3h: 2.42, dailyM3: 58.0 }
};

export const DIST_FLOWMETER_F1_PREVIEW = {
  flowLpm: 414.5,
  flowM3h: 24.87,
  todayM3: FACTORY1_TANK3_TODAY_M3
};

// Deterministic automatic Daily Trend generator for any calendar month (1..daysInMonth)
export function buildAutoMonthlyDailyTrend(monthIso: string) {
  const [yStr, mStr] = monthIso.split("-");
  const year = Number(yStr) || 2026;
  const month = Number(mStr) || 12;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();

  const days = Array.from({ length: daysInMonth }, (_, idx) => {
    const day = idx + 1;
    const dd = String(day).padStart(2, "0");
    // Deterministic smooth operational wave per day (no random flicker on re-render)
    const wave = 1 + 0.065 * Math.sin((day + month * 2) * 0.55) + 0.03 * Math.cos(day * 1.1);
    const byLine: Record<string, number> = {};
    let f2Sum = 0;
    let f1Sum = 0;

    for (const def of WATER_DIST_LINE_DEFS) {
      const base = DIST_DIAGRAM_PREVIEW_BY_KEY[def.lineKey]?.dailyM3 ?? 10;
      const lineWave = 1 + 0.04 * Math.sin((day + def.no * 3) * 0.6);
      const val = Number((base * wave * lineWave).toFixed(1));
      byLine[def.lineKey] = val;
      if (def.group === "factory2") f2Sum += val;
      else f1Sum += val;
    }

    const factory2M3 = Number(f2Sum.toFixed(1));
    const factory1M3 = Number(f1Sum.toFixed(1));
    const totalM3 = Number((factory2M3 + factory1M3).toFixed(1));

    return {
      date: `${monthIso}-${dd}`,
      day,
      dayLabel: dd,
      totalM3,
      factory2M3,
      factory1M3,
      byLine
    };
  });

  const totalMonthM3 = Number(days.reduce((acc, d) => acc + d.totalM3, 0).toFixed(1));
  return { month: monthIso, daysInMonth, totalMonthM3, days };
}

// Deterministic automatic YTD Monthly & 15-Line Breakdown (Jan–Dec) including RW-1.3 & RW-2
export function buildAutoYtdConsumption(yearStr: string, selectedMonthIso: string) {
  const year = Number(yearStr) || 2026;
  // Monthly seasonality multipliers (Jan..Dec)
  const seasonFactors = [0.96, 0.91, 1.02, 0.98, 1.04, 1.01, 1.05, 1.03, 0.99, 1.06, 1.02, 1.00];

  const baseF2Daily = WATER_DIST_LINE_DEFS.filter((d) => d.group === "factory2").reduce(
    (s, d) => s + (DIST_DIAGRAM_PREVIEW_BY_KEY[d.lineKey]?.dailyM3 ?? 0),
    0
  );
  const baseF1Daily = WATER_DIST_LINE_DEFS.filter((d) => d.group === "factory1").reduce(
    (s, d) => s + (DIST_DIAGRAM_PREVIEW_BY_KEY[d.lineKey]?.dailyM3 ?? 0),
    0
  );

  const monthlyTotals = Array.from({ length: 12 }, (_, idx) => {
    const m = idx + 1;
    const days = new Date(Date.UTC(year, m, 0)).getUTCDate();
    const factor = seasonFactors[idx] * (year === 2026 ? 1 : year === 2025 ? 0.96 : 0.92);
    const factory2M3 = Number((baseF2Daily * days * factor).toFixed(1));
    const factory1M3 = Number((baseF1Daily * days * factor).toFixed(1));
    const totalM3 = Number((factory2M3 + factory1M3).toFixed(1));
    return {
      month: `${yearStr}-${String(m).padStart(2, "0")}`,
      monthIndex: m,
      factory2M3,
      factory1M3,
      totalM3
    };
  });

  const totalYtdM3 = Number(monthlyTotals.reduce((a, b) => a + b.totalM3, 0).toFixed(1));
  const factory2YtdM3 = Number(monthlyTotals.reduce((a, b) => a + b.factory2M3, 0).toFixed(1));
  const factory1YtdM3 = Number(monthlyTotals.reduce((a, b) => a + b.factory1M3, 0).toFixed(1));

  const selectedMonthBucket =
    monthlyTotals.find((b) => b.month === selectedMonthIso) ?? monthlyTotals[monthlyTotals.length - 1];

  const baseTotalDaily = baseF2Daily + baseF1Daily;
  const byLine = WATER_DIST_LINE_DEFS.map((def) => {
    const daily = DIST_DIAGRAM_PREVIEW_BY_KEY[def.lineKey]?.dailyM3 ?? 0;
    const ratio = baseTotalDaily > 0 ? daily / baseTotalDaily : 0;
    const ytdM3 = Number((totalYtdM3 * ratio).toFixed(1));
    const sharePct = Number((ratio * 100).toFixed(1));
    return {
      lineKey: def.lineKey,
      label: def.label,
      shortLabel: def.shortLabel,
      group: def.group,
      color: def.color,
      totalM3: ytdM3,
      sharePct
    };
  });

  return {
    year: yearStr,
    totalYtdM3,
    factory2YtdM3,
    factory1YtdM3,
    selectedMonthTotalM3: selectedMonthBucket.totalM3,
    monthlyTotals,
    byLine
  };
}

// ── Mockup 2 (Water Distribution — Legacy Static Fallbacks) ─────────────────
export const DIST_SOURCE_PUMPS = [
  { id: "dw-3", label: "DW-3", status: "RUN" as const, flowLpm: 157.4, dailyM3: 227.0 },
  { id: "dw-4", label: "DW-4", status: "RUN" as const, flowLpm: 164.4, dailyM3: 213.2 }
];

export const DIST_MAIN_LINES: DistributionLineMock[] = [
  {
    no: 1,
    id: "multimedia",
    label: "Multimedia",
    flowLpm: 19.6,
    flowM3h: 1.18,
    dailyM3: 9945.0,
    pctTotal: 6.9,
    color: "#3b82f6",
    accent: "normal"
  },
  {
    no: 2,
    id: "hydrant",
    label: "Hydrant",
    flowLpm: 24.3,
    flowM3h: 1.46,
    dailyM3: 2040.0,
    pctTotal: 1.4,
    color: "#ef4444",
    accent: "danger"
  },
  {
    no: 3,
    id: "sanitari-1",
    label: "Sanitari-1",
    flowLpm: 43.5,
    flowM3h: 2.61,
    dailyM3: 8415.0,
    pctTotal: 5.8,
    color: "#10b981",
    accent: "normal"
  },
  {
    no: 4,
    id: "sanitari-2",
    label: "Sanitari-2",
    flowLpm: 38.3,
    flowM3h: 2.30,
    dailyM3: 10965.0,
    pctTotal: 7.6,
    color: "#0ea5e9",
    accent: "normal"
  },
  {
    no: 5,
    id: "softener-1",
    label: "Softener-1",
    flowLpm: 41.1,
    flowM3h: 2.47,
    dailyM3: 14790.0,
    pctTotal: 10.4,
    color: "#8b5cf6",
    accent: "normal"
  },
  {
    no: 6,
    id: "softener-2",
    label: "Softener-2",
    flowLpm: 42.7,
    flowM3h: 2.56,
    dailyM3: 10200.0,
    pctTotal: 7.1,
    color: "#22c55e",
    accent: "normal"
  },
  {
    no: 7,
    id: "factory-1",
    label: "Factory-1",
    flowLpm: 43.7,
    flowM3h: 2.62,
    dailyM3: 23460.0,
    pctTotal: 16.3,
    color: "#f97316",
    accent: "amber"
  },
  {
    no: 8,
    id: "csr",
    label: "CSR",
    flowLpm: 8.3,
    flowM3h: 0.50,
    dailyM3: 1657.5,
    pctTotal: 1.2,
    color: "#64748b",
    accent: "normal"
  }
];

export const DIST_FACTORY1_SUBLINES: FactorySubLineMock[] = [
  { id: "wfiu1", label: "WFIU1", flowLpm: 10.2, flowM3h: 0.61, dailyM3: 5865.0, accent: "normal" },
  { id: "wfiu2", label: "WFIU2", flowLpm: 26.5, flowM3h: 1.59, dailyM3: 5355.0, accent: "normal" },
  { id: "wfiu3", label: "WFIU3", flowLpm: 6.4, flowM3h: 0.38, dailyM3: 7395.0, accent: "normal" },
  { id: "f1-sanitari-1", label: "Sanitari-1", flowLpm: 25.2, flowM3h: 1.51, dailyM3: 3315.0, accent: "normal" },
  { id: "f1-sanitari-2", label: "Sanitari-2", flowLpm: 30.1, flowM3h: 1.81, dailyM3: 3060.0, accent: "normal" },
  { id: "f1-hydrant", label: "Hydrant", flowLpm: 15.2, flowM3h: 0.91, dailyM3: 1020.0, accent: "danger" }
];

export const DIST_TOTAL_SUMMARY = {
  totalFlowLpm: 261.5,
  totalFlowM3h: 15.70,
  totalDailyM3: 81472.5,
  totalPct: 56.6,
  totalMonthlyM3: 432160.0
};

export const DIST_TREND_24H = {
  labels: [
    "10:00",
    "12:00",
    "14:00",
    "16:00",
    "18:00",
    "20:00",
    "22:00",
    "00:00",
    "02:00",
    "04:00",
    "06:00",
    "08:00"
  ],
  series: [
    {
      label: "Factory-1",
      color: "#f97316",
      values: [12.1, 13.0, 12.6, 13.2, 12.4, 13.1, 12.9, 12.5, 13.0, 12.8, 12.9, 12.1]
    },
    {
      label: "Softener-1",
      color: "#8b5cf6",
      values: [6.8, 7.1, 6.9, 7.0, 6.7, 7.2, 6.9, 6.8, 7.1, 6.7, 6.9, 6.6]
    },
    {
      label: "Sanitari-1",
      color: "#10b981",
      values: [4.6, 4.9, 4.7, 4.8, 4.5, 4.9, 4.7, 4.6, 4.8, 4.7, 4.6, 4.4]
    },
    {
      label: "Sanitari-2",
      color: "#0ea5e9",
      values: [4.1, 4.4, 4.2, 4.3, 4.1, 4.5, 4.2, 4.1, 4.4, 4.2, 4.1, 3.9]
    },
    {
      label: "Softener-2",
      color: "#22c55e",
      values: [3.2, 3.4, 3.1, 3.3, 3.1, 3.3, 3.2, 3.1, 3.4, 3.2, 3.1, 3.0]
    },
    {
      label: "Multimedia",
      color: "#3b82f6",
      values: [2.4, 2.6, 2.5, 2.7, 2.4, 2.6, 2.5, 2.4, 2.6, 2.5, 2.4, 2.3]
    },
    {
      label: "Hydrant",
      color: "#ef4444",
      values: [2.1, 2.0, 2.2, 2.1, 1.9, 2.2, 2.0, 2.1, 2.0, 2.1, 2.0, 1.9]
    },
    {
      label: "CSR",
      color: "#64748b",
      values: [1.3, 1.4, 1.3, 1.5, 1.2, 1.4, 1.3, 1.2, 1.4, 1.3, 1.2, 1.1]
    }
  ]
};

export const DIST_DONUT_RANKED = [
  { label: "Factory-1", value: 23460.0, sharePct: 28.8, color: "#f97316" },
  { label: "Softener-1", value: 14790.0, sharePct: 18.2, color: "#8b5cf6" },
  { label: "Sanitari-2", value: 10965.0, sharePct: 13.5, color: "#0ea5e9" },
  { label: "Softener-2", value: 10200.0, sharePct: 12.5, color: "#22c55e" },
  { label: "Multimedia", value: 9945.0, sharePct: 12.2, color: "#3b82f6" },
  { label: "Sanitari-1", value: 8415.0, sharePct: 10.3, color: "#14b8a6" },
  { label: "Hydrant", value: 2040.0, sharePct: 2.5, color: "#ef4444" },
  { label: "CSR", value: 1657.5, sharePct: 2.0, color: "#64748b" }
];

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
