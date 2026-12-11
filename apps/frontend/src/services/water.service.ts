import { deleteJson, getJson, putJson } from "./api.client";

export interface WaterDailyLineEntry {
  lineKey: string;
  label: string;
  shortLabel: string;
  group: "factory2" | "factory1";
  flowLpm: number | null;
  flowM3h: number | null;
  consumptionM3: number | null;
  pctTotal: number | null;
  notes: string | null;
  enteredBy: string | null;
  updatedAt: string | null;
}

export interface WaterDailyReportPayload {
  date: string;
  hasAnyInput: boolean;
  filledCount: number;
  totalConsumptionM3: number | null;
  factory2ConsumptionM3: number | null;
  factory1ConsumptionM3: number | null;
  totalFlowLpm: number | null;
  totalFlowM3h: number | null;
  entries: WaterDailyLineEntry[];
}

export interface WaterDailyEntryInput {
  lineKey: string;
  flowLpm?: number | null;
  flowM3h?: number | null;
  consumptionM3?: number | null;
  notes?: string | null;
}

export interface WaterMonthlyDailyTrendPoint {
  date: string;
  day: number;
  dayLabel: string;
  totalM3: number | null;
  factory2M3: number | null;
  factory1M3: number | null;
  byLine: Record<string, number | null>;
}

export interface WaterYtdMonthlyBucket {
  month: string;
  monthIndex: number;
  totalM3: number;
  factory2M3: number;
  factory1M3: number;
  hasData: boolean;
}

export interface WaterYtdLineBreakdown {
  lineKey: string;
  label: string;
  shortLabel: string;
  group: "factory2" | "factory1";
  totalM3: number | null;
  sharePct: number | null;
}

export interface WaterDistributionSummaryPayload {
  date: string;
  month: string;
  year: string;
  today: WaterDailyReportPayload;
  monthlyDailyTrend: {
    month: string;
    daysInMonth: number;
    hasAnyData: boolean;
    totalMonthM3: number | null;
    days: WaterMonthlyDailyTrendPoint[];
  };
  ytd: {
    year: string;
    hasAnyData: boolean;
    totalYtdM3: number | null;
    factory2YtdM3: number | null;
    factory1YtdM3: number | null;
    selectedMonthTotalM3: number | null;
    monthlyTotals: WaterYtdMonthlyBucket[];
    byLine: WaterYtdLineBreakdown[];
  };
}

export interface WaterHistoryDateSummary {
  date: string;
  filledCount: number;
  factory2M3: number | null;
  factory1M3: number | null;
  totalM3: number | null;
  enteredBy: string | null;
  updatedAt: string | null;
}

export function getWibTodayIso(): string {
  const now = new Date();
  const wibMs = now.getTime() + 7 * 60 * 60 * 1000;
  return new Date(wibMs).toISOString().slice(0, 10);
}

export function getWibMonthIso(): string {
  return getWibTodayIso().slice(0, 7);
}

export function getWibYearStr(): string {
  return getWibTodayIso().slice(0, 4);
}

export async function fetchWaterDistributionDaily(dateIso?: string): Promise<WaterDailyReportPayload> {
  const qs = dateIso ? `?date=${encodeURIComponent(dateIso)}` : "";
  const res = await getJson<{ success: boolean; data: WaterDailyReportPayload }>(
    `/water/distribution/daily${qs}`
  );
  return res.data;
}

export async function saveWaterDistributionDaily(
  dateIso: string,
  entries: WaterDailyEntryInput[]
): Promise<WaterDailyReportPayload> {
  const res = await putJson<{ success: boolean; data: WaterDailyReportPayload }>(
    "/water/distribution/daily",
    { date: dateIso, entries }
  );
  return res.data;
}

export async function deleteWaterDistributionDaily(dateIso: string): Promise<void> {
  await deleteJson<{ success: boolean }>(`/water/distribution/daily/${encodeURIComponent(dateIso)}`);
}

export async function fetchWaterDistributionSummary(params?: {
  date?: string;
  month?: string;
  year?: string;
}): Promise<WaterDistributionSummaryPayload> {
  const query = new URLSearchParams();
  if (params?.date) query.set("date", params.date);
  if (params?.month) query.set("month", params.month);
  if (params?.year) query.set("year", params.year);
  const qs = query.toString() ? `?${query.toString()}` : "";
  const res = await getJson<{ success: boolean; data: WaterDistributionSummaryPayload }>(
    `/water/distribution/summary${qs}`
  );
  return res.data;
}

export async function fetchWaterDistributionHistory(monthIso?: string): Promise<WaterHistoryDateSummary[]> {
  const qs = monthIso ? `?month=${encodeURIComponent(monthIso)}` : "";
  const res = await getJson<{ success: boolean; data: WaterHistoryDateSummary[] }>(
    `/water/distribution/history${qs}`
  );
  return res.data;
}

export interface WaterEnpiSettings {
  enbSec: number | null;
  targetSec: number | null;
  baselinePeriod: string;
  baselineMethod: string;
  relevantVariables: string;
  reviewNotes: string;
  meterCalibrationDate: string | null;
  meterCalibrationNote: string | null;
  updatedBy: string | null;
  updatedAt: string | null;
}

export interface WaterEnpiSettingsInput {
  enbSec?: number | null;
  targetSec?: number | null;
  baselinePeriod?: string | null;
  baselineMethod?: string | null;
  relevantVariables?: string | null;
  reviewNotes?: string | null;
  meterCalibrationDate?: string | null;
  meterCalibrationNote?: string | null;
}

export async function fetchWaterEnpiSettings(): Promise<WaterEnpiSettings> {
  const res = await getJson<{ success: boolean; data: WaterEnpiSettings }>("/water/enpi/settings");
  return res.data;
}

export async function saveWaterEnpiSettings(input: WaterEnpiSettingsInput): Promise<WaterEnpiSettings> {
  const res = await putJson<{ success: boolean; data: WaterEnpiSettings }>("/water/enpi/settings", input);
  return res.data;
}

export interface RawWaterLivePayload {
  online: boolean;
  ts: number;
  wibTimestamp: string;
  sourceUrl: string;
  levelTankRwPct: number | null;
  factory2TankVolumeL?: number | null;
  tank1VolumeL?: number | null;
  tank2VolumeL?: number | null;
  tank3VolumeL: number | null;
  dw3FlowM3h: number | null;
  dw3FlowLpm: number | null;
  dw3Running: boolean;
  rwu3FlowM3h: number | null;
  rwu3FlowLpm: number | null;
  dw3TotalFlowRaw: number | null;
  rwu3TotalFlowRaw: number | null;
}

export interface RawWaterPeriodTotals {
  dw3M3: number;
  factory1M3: number;
  factory2M3: number;
  hasData: boolean;
}

export interface RawWaterDailyBucket {
  date: string;
  dayLabel: string;
  dw3M3: number;
  factory1M3: number;
  factory2M3: number;
  hasData: boolean;
}

export interface RawWaterMonthlyBucket {
  month: string;
  monthIndex: number;
  dw3M3: number;
  factory1M3: number;
  factory2M3: number;
  hasData: boolean;
}

export interface RawWaterOverviewPayload {
  live: RawWaterLivePayload;
  periods: {
    today: RawWaterPeriodTotals;
    yesterday: RawWaterPeriodTotals;
    thisMonth: RawWaterPeriodTotals;
    lastMonth: RawWaterPeriodTotals;
    thisYear: RawWaterPeriodTotals;
  };
  trend24h: {
    labels: string[];
    dw3FlowM3h: (number | null)[];
    dw3VolumeM3: (number | null)[];
    sampleMinutes?: number[];
    latestMinute?: (number | null)[];
    currentWibHour?: number;
    hasData: boolean;
  };
  monthlyDaily: {
    month: string;
    daysInMonth: number;
    days: RawWaterDailyBucket[];
    totalMonthM3: number;
    hasData: boolean;
  };
  ytdMonthly: {
    year: string;
    months: RawWaterMonthlyBucket[];
    totalYtdM3: number;
    factory1YtdM3: number;
    factory2YtdM3: number;
    hasData: boolean;
  };
}

export async function fetchRawWaterOverview(params?: {
  month?: string;
  year?: string;
}): Promise<RawWaterOverviewPayload> {
  const q = new URLSearchParams();
  if (params?.month) q.set("month", params.month);
  if (params?.year) q.set("year", params.year);
  const qs = q.toString() ? `?${q.toString()}` : "";
  const res = await getJson<{ success: boolean; data: RawWaterOverviewPayload }>(`/water/raw/overview${qs}`);
  return res.data;
}
