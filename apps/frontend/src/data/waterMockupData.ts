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

// ── Mockup 2 (Water Distribution — SCADA Distribusi Air) ────────────────────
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
