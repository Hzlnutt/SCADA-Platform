import { buildApiUrl, deleteJson, getJson, putJson } from "./api.client";
import { getAccessToken } from "../store/auth.store";
import { getTerminalMacAddress } from "../utils/deviceNetwork";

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
    byLine?: WaterYtdLineBreakdown[];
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
  todayFactory2M3?: number | null;
  todayFactory1M3?: number | null;
  todayTotalM3?: number | null;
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

export interface WaterPm293RunHoursLive {
  todaySeconds: number;
  todayHours: number;
  monthSeconds: number;
  monthHours: number;
  totalSeconds: number;
  totalHours: number;
  currentSessionSeconds: number;
  todayCycles: number;
  lastStartedAt: string | null;
  lastStoppedAt: string | null;
}

export interface WaterPm293DailyRunHoursPoint {
  date: string;
  dayLabel: string;
  fullLabel: string;
  runHours: number | null;
  runSeconds: number;
  cycles: number;
  energyKwh: number | null;
  isToday: boolean;
  hasData: boolean;
}

export interface WaterPm293MonthlyRunHours {
  month: string;
  daysInMonth: number;
  days: WaterPm293DailyRunHoursPoint[];
  totalMonthHours: number;
  totalMonthSeconds: number;
  totalMonthCycles: number;
  avgDailyHours: number | null;
  activeDaysCount: number;
  hasData: boolean;
}

export interface WaterPm293LivePayload {
  pmId: string;
  groupId: string;
  online: boolean;
  ts: number;
  wibTimestamp: string;
  pumpRunning: boolean;
  runHours?: WaterPm293RunHoursLive;
  voltAb: number | null;
  voltBc: number | null;
  voltCa: number | null;
  voltLl: number | null;
  voltAn: number | null;
  voltBn: number | null;
  voltCn: number | null;
  voltLn: number | null;
  currentA: number | null;
  currentB: number | null;
  currentC: number | null;
  currentAvg: number | null;
  activePowerKw: number | null;
  reactivePowerKvar: number | null;
  apparentPowerKva: number | null;
  powerFactor: number | null;
  frequency: number | null;
  thdVoltA: number | null;
  thdVoltB: number | null;
  thdVoltC: number | null;
  thdCurrentA: number | null;
  thdCurrentB: number | null;
  thdCurrentC: number | null;
  voltageUnbalance: number | null;
  currentUnbalance: number | null;
  activeEnergyKwh: number | null;
  kvah: number | null;
  kvarh: number | null;
}

export interface WaterPm293PeriodEnergy {
  kwh: number;
  wbpKwh: number;
  lwbpKwh: number;
  costRp: number;
  hasData: boolean;
}

export interface WaterPm293Summary {
  live: WaterPm293LivePayload;
  tariffs: {
    wbpRate: number;
    lwbpRate: number;
  };
  periods: {
    today: WaterPm293PeriodEnergy;
    yesterday: WaterPm293PeriodEnergy;
    thisMonth: WaterPm293PeriodEnergy;
    lastMonth: WaterPm293PeriodEnergy;
    thisYear: WaterPm293PeriodEnergy;
  };
}

export interface RawWaterEnpiDailyPoint {
  date: string;
  label: string;
  waterM3: number | null;
  energyKwh: number | null;
  sec: number | null;
  hasData: boolean;
}

export interface RawWaterEnpiMonthlyPoint {
  month: string;
  monthIndex: number;
  waterM3: number | null;
  energyKwh: number | null;
  sec: number | null;
  hasData: boolean;
}

export interface WaterPm293MinutePoint {
  date: string;
  ts: number;
  label: string;
  volt_ab: number | null;
  volt_bc: number | null;
  volt_ca: number | null;
  volt_rn: number | null;
  volt_sn: number | null;
  volt_tn: number | null;
  active_power_total: number | null;
}

export interface WaterPm293HourlyBarPoint {
  hour: number;
  label: string;
  fullLabel: string;
  hourlyKwh: number | null;
  cumulativeKwh: number | null;
  avgKw: number | null;
  costRp: number | null;
  isWbp: boolean;
  isCurrentHour: boolean;
  voltAb: number | null;
  voltBc: number | null;
  voltCa: number | null;
  voltAn: number | null;
  voltBn: number | null;
  voltCn: number | null;
}

export interface WaterEnergyOverviewPayload {
  live: WaterPm293LivePayload;
  tariffs: {
    wbpRate: number;
    lwbpRate: number;
  };
  summary: {
    todayKwh: number | null;
    todayCostRp: number | null;
    monthKwh: number | null;
    monthCostRp: number | null;
    yesterdayKwh: number | null;
    yearKwh: number | null;
  };
  minute24h: WaterPm293MinutePoint[];
  hourly24h: WaterPm293HourlyBarPoint[];
  dailyRunHours?: WaterPm293MonthlyRunHours;
  currentWibDate: string;
  currentWibHour: number;
}

export interface RawWaterOverviewPayload {
  live: RawWaterLivePayload;
  pm293?: WaterPm293Summary;
  enpi?: {
    todaySec: number | null;
    thisMonthSec: number | null;
    daily30d: RawWaterEnpiDailyPoint[];
    monthly12m: RawWaterEnpiMonthlyPoint[];
  };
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
    factory1FlowM3h?: (number | null)[];
    factory2FlowM3h?: (number | null)[];
    factory1VolumeM3?: (number | null)[];
    factory2VolumeM3?: (number | null)[];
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

export async function fetchWaterEnergyOverview(monthIso?: string): Promise<WaterEnergyOverviewPayload> {
  const q = new URLSearchParams();
  if (monthIso) q.set("month", monthIso);
  q.set("_t", String(Date.now()));
  const res = await getJson<{ success: boolean; data: WaterEnergyOverviewPayload }>(
    `/water/energy/overview?${q.toString()}`
  );
  return res.data;
}

export async function fetchWaterPm293Live(): Promise<WaterPm293LivePayload> {
  const res = await getJson<{ success: boolean; data: WaterPm293LivePayload }>(
    `/water/energy/live?_t=${Date.now()}`
  );
  return res.data;
}

// [TEMP-FLOW-AUDIT-1S] Temporary read-only 1-second server CSV downloader (safe to remove after verification)
export async function downloadRawWaterAudit1sCsv(options?: {
  onlyFlowing?: boolean;
  dateIso?: string;
}): Promise<void> {
  const q = new URLSearchParams();
  if (options?.onlyFlowing) q.set("onlyFlowing", "1");
  if (options?.dateIso) q.set("date", options.dateIso);
  const qs = q.toString() ? `?${q.toString()}` : "";
  const url = buildApiUrl(`/water/raw/flow-log-1s.csv${qs}`);
  const token = getAccessToken();
  const res = await fetch(url, {
    headers: {
      "X-Client-MAC": getTerminalMacAddress(),
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    }
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const blob = await res.blob();
  const dispo = res.headers.get("content-disposition") || "";
  const match = /filename="([^"]+)"/i.exec(dispo);
  const filename = match?.[1] || `server_raw_water_1s_${getWibTodayIso()}.csv`;
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(href);
}
// [/TEMP-FLOW-AUDIT-1S]
