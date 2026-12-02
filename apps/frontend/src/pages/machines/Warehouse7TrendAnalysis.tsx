import { useCallback, useEffect, useMemo, useState } from "react";
import { Bar } from "react-chartjs-2";
import "../../components/charts/chartjs";
import { utils, writeFile } from "xlsx";
import { getJson } from "../../services/api.client";
import { getSocket } from "../../services/socket.service";
import { useSystemStore } from "../../store/system.store";
import { useTranslation } from "../../i18n/useTranslation";
import type { Warehouse7TrendPayload } from "../../components/warehouse/Warehouse7LineChart";
import Warehouse7HistoricalTrendChart, {
  type Wh7HistoryInterval
} from "../../components/warehouse/Warehouse7HistoricalTrendChart";
import Warehouse7EnergyPowerChart, {
  type Wh7EnergyPowerPoint
} from "../../components/warehouse/Warehouse7EnergyPowerChart";
import Warehouse7HvacPerformanceChart from "../../components/warehouse/Warehouse7HvacPerformanceChart";

const INITIAL_LOG_LIMIT = 10;
const AVAILABLE_YEARS = [2024, 2025, 2026, 2027];
const WH7_AHU_OPTIONS = ["AHU-01", "AHU-02", "AHU-03", "AHU-04", "AHU-05", "AHU-06"];
const MONTH_NAMES_ID = [
  "Januari", "Februari", "Maret", "April", "Mei", "Juni",
  "Juli", "Agustus", "September", "Oktober", "November", "Desember"
];
const MONTH_NAMES_EN = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"
];
const MONTH_SHORT_ID = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
const MONTH_SHORT_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dec"];

type KwhTimeframeRange = "ytd" | "hour" | "day" | "month" | "custom";
type HistoryPeriodOption = "1d" | "today" | "7d" | "1m" | "custom";

interface AppliedHistoryFilter {
  period: HistoryPeriodOption;
  startDate: string;
  endDate: string;
  interval: Wh7HistoryInterval;
}

interface ElectricityReportRow {
  date: string;
  timestamp: string;
  tag: string;
  kwh: number | null;
  kw: number | null;
}

function getTodayDateStr(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function getPastDateStr(daysAgo: number): string {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function formatNumId(val: number, decimals = 1): string {
  return (Number(val) || 0).toLocaleString("id-ID", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  });
}

function formatKwhNum(val: number): string {
  return (Number(val) || 0).toLocaleString("id-ID", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 2
  });
}

function shortDateDdMm(dateStr: string): string {
  const parts = String(dateStr || "").split("-");
  if (parts.length !== 3) return dateStr;
  return `${parts[2]}/${parts[1]}`;
}

function shortDateLabel(dateStr: string, lang: "id" | "en"): string {
  const parts = String(dateStr || "").split("-");
  if (parts.length !== 3) return dateStr;
  const mIdx = Number(parts[1]) - 1;
  const mArr = lang === "en" ? MONTH_SHORT_EN : MONTH_SHORT_ID;
  return `${parts[2]} ${mArr[mIdx] || parts[1]} ${parts[0]}`;
}

function buildDateRangeList(startStr: string, endStr: string): string[] {
  const result: string[] = [];
  const start = new Date(`${startStr}T00:00:00`);
  const end = new Date(`${endStr}T00:00:00`);
  if (isNaN(start.getTime()) || isNaN(end.getTime()) || start > end) {
    return [startStr];
  }
  const cur = new Date(start);
  let safety = 0;
  while (cur <= end && safety < 366) {
    const y = cur.getFullYear();
    const m = String(cur.getMonth() + 1).padStart(2, "0");
    const d = String(cur.getDate()).padStart(2, "0");
    result.push(`${y}-${m}-${d}`);
    cur.setDate(cur.getDate() + 1);
    safety++;
  }
  return result;
}

function shiftDateOneMonthBack(dateStr: string): string {
  const [y, m, d] = String(dateStr || "")
    .split("-")
    .map(Number);
  if (!y || !m || !d) return dateStr;
  const prevYear = m === 1 ? y - 1 : y;
  const prevMonth = m === 1 ? 12 : m - 1;
  const maxDayInPrev = new Date(prevYear, prevMonth, 0).getDate();
  const clampedDay = Math.min(d, maxDayInPrev);
  return `${prevYear}-${String(prevMonth).padStart(2, "0")}-${String(clampedDay).padStart(2, "0")}`;
}

function parseReportRowDateTime(rawDate: string): { date: string; hour: number | null; ms: number | null } {
  const s = String(rawDate || "").trim();
  const dtMatch = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})/.exec(s);
  if (dtMatch) {
    const iso = `${dtMatch[1]}T${dtMatch[2]}:${dtMatch[3]}:00+07:00`;
    const ms = new Date(iso).getTime();
    return {
      date: dtMatch[1],
      hour: Number(dtMatch[2]),
      ms: Number.isFinite(ms) ? ms : null
    };
  }
  const dMatch = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  if (dMatch) {
    const ms = new Date(`${dMatch[1]}T00:00:00+07:00`).getTime();
    return {
      date: dMatch[1],
      hour: null,
      ms: Number.isFinite(ms) ? ms : null
    };
  }
  return { date: s, hour: null, ms: null };
}

function cleanSensorShortName(deviceLabel: string): string {
  return deviceLabel.replace(/\s*\(#?[A-Z0-9]+\s*-\s*([^)]+)\)/i, " ($1)");
}

export default function Warehouse7TrendAnalysis() {
  const theme = useSystemStore((state) => state.theme);
  const isDark = theme === "dark";
  const { t, language } = useTranslation();

  // ═══════════════════════════════════════════════════════════════════════════
  // 1. PENGATURAN HISTORIS (DRAFT vs APPLIED) — CONTROLS ONLY THE 4 TOP/MID CARDS
  //    (Historical Trend, Trend Performa HVAC, Trend Konsumsi Energi, Statistik Periode)
  // ═══════════════════════════════════════════════════════════════════════════
  const [draftPeriod, setDraftPeriod] = useState<HistoryPeriodOption>("1d");
  const [draftStartDate, setDraftStartDate] = useState<string>(() => getPastDateStr(1));
  const [draftEndDate, setDraftEndDate] = useState<string>(getTodayDateStr);
  const [draftInterval, setDraftInterval] = useState<Wh7HistoryInterval>("hour");

  const [appliedFilter, setAppliedFilter] = useState<AppliedHistoryFilter>(() => ({
    period: "1d",
    startDate: getPastDateStr(1),
    endDate: getTodayDateStr(),
    interval: "hour"
  }));
  const [refreshNonce, setRefreshNonce] = useState<number>(0);

  // Sensor & AHU sub-selectors on top/middle cards
  const [deviceMode, setDeviceMode] = useState<string>("all");
  const [selectedAhu, setSelectedAhu] = useState<string>("AHU-01");

  // Data states driven by appliedFilter (4 dynamic cards)
  const [trend, setTrend] = useState<Warehouse7TrendPayload | null>(null);
  const [loadingTrend, setLoadingTrend] = useState<boolean>(false);
  const [histEnergyRows, setHistEnergyRows] = useState<ElectricityReportRow[]>([]);
  const [loadingHistEnergy, setLoadingHistEnergy] = useState<boolean>(false);
  const [showAllLogs, setShowAllLogs] = useState<boolean>(false);

  // ═══════════════════════════════════════════════════════════════════════════
  // 2. FIXED 24-HOUR DATA — STRICTLY FOR THE 2 BOTTOM CARDS ONLY!
  //    (Rekap Kepatuhan Temperatur & Data Summary per Zona)
  //    NEVER re-queried or altered when the user modifies Pengaturan Historis.
  // ═══════════════════════════════════════════════════════════════════════════
  const [fixed24hTrend, setFixed24hTrend] = useState<Warehouse7TrendPayload | null>(null);
  const [loadingFixed24h, setLoadingFixed24h] = useState<boolean>(true);

  // ═══════════════════════════════════════════════════════════════════════════
  // 3. PRESERVED MULTI-TIMEFRAME kWh COMPARISON BAR CHART (PM226)
  // ═══════════════════════════════════════════════════════════════════════════
  const nowInit = useMemo(() => new Date(), []);
  const [kwhRange, setKwhRange] = useState<KwhTimeframeRange>("hour");
  const [kwhSelectedYear, setKwhSelectedYear] = useState<number>(() => nowInit.getFullYear());
  const [kwhSelectedMonth, setKwhSelectedMonth] = useState<number>(() => nowInit.getMonth());
  const [kwhCompareYear, setKwhCompareYear] = useState<number>(() =>
    nowInit.getMonth() === 0 ? nowInit.getFullYear() - 1 : nowInit.getFullYear()
  );
  const [kwhCompareMonth, setKwhCompareMonth] = useState<number>(() =>
    nowInit.getMonth() === 0 ? 11 : nowInit.getMonth() - 1
  );
  const [kwhStartDate, setKwhStartDate] = useState<string>(getTodayDateStr);
  const [kwhEndDate, setKwhEndDate] = useState<string>(getTodayDateStr);
  const [showPrimarySeries, setShowPrimarySeries] = useState<boolean>(true);
  const [showPrevSeries, setShowPrevSeries] = useState<boolean>(true);
  const [kwhRows, setKwhRows] = useState<ElectricityReportRow[]>([]);
  const [kwhPrevRows, setKwhPrevRows] = useState<ElectricityReportRow[]>([]);
  const [monthlyEquipDaily, setMonthlyEquipDaily] = useState<{
    current: number[];
    previous: number[];
  } | null>(null);
  const [isKwhLoading, setIsKwhLoading] = useState<boolean>(false);

  const monthNames = language === "en" ? MONTH_NAMES_EN : MONTH_NAMES_ID;
  const monthShortNames = language === "en" ? MONTH_SHORT_EN : MONTH_SHORT_ID;

  const kwhRanges: { id: KwhTimeframeRange; label: string }[] = useMemo(
    () => [
      { id: "ytd", label: "YTD" },
      { id: "hour", label: language === "en" ? "Hourly" : "Per Jam" },
      { id: "day", label: language === "en" ? "Daily" : "Per Hari" },
      { id: "month", label: language === "en" ? "Monthly" : "Per Bulan" },
      { id: "custom", label: language === "en" ? "Custom" : "Kustom" }
    ],
    [language]
  );

  // Sync draft dates cleanly when user selects a preset period
  const handleDraftPeriodChange = (next: HistoryPeriodOption) => {
    setDraftPeriod(next);
    const today = getTodayDateStr();
    if (next === "1d") {
      setDraftStartDate(getPastDateStr(1));
      setDraftEndDate(today);
    } else if (next === "today") {
      setDraftStartDate(today);
      setDraftEndDate(today);
    } else if (next === "7d") {
      setDraftStartDate(getPastDateStr(6));
      setDraftEndDate(today);
    } else if (next === "1m") {
      setDraftStartDate(getPastDateStr(29));
      setDraftEndDate(today);
    }
  };

  const hasPendingChanges = useMemo(() => {
    return (
      draftPeriod !== appliedFilter.period ||
      draftStartDate !== appliedFilter.startDate ||
      draftEndDate !== appliedFilter.endDate ||
      draftInterval !== appliedFilter.interval
    );
  }, [draftPeriod, draftStartDate, draftEndDate, draftInterval, appliedFilter]);

  const handleApplyHistoryFilter = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const safeStart = draftStartDate || getTodayDateStr();
    const safeEnd = draftEndDate && draftEndDate >= safeStart ? draftEndDate : safeStart;
    if (safeEnd !== draftEndDate) setDraftEndDate(safeEnd);
    setAppliedFilter({
      period: draftPeriod,
      startDate: safeStart,
      endDate: safeEnd,
      interval: draftInterval
    });
    setRefreshNonce((n) => n + 1);
  };

  // Human-readable active period badge for the 4 user-controlled cards
  const appliedPeriodLabel = useMemo(() => {
    if (appliedFilter.period === "1d") {
      return language === "en" ? "Last 24 Hours" : "24 Jam Terakhir";
    }
    if (appliedFilter.period === "today") {
      return language === "en" ? "Today (00:00 – 23:59)" : "Hari Ini (00:00 – 23:59)";
    }
    if (appliedFilter.period === "7d") {
      return language === "en" ? "Last 7 Days" : "7 Hari Terakhir";
    }
    if (appliedFilter.period === "1m") {
      return language === "en" ? "Last 30 Days" : "30 Hari Terakhir";
    }
    if (appliedFilter.startDate === appliedFilter.endDate) {
      return shortDateLabel(appliedFilter.startDate, language);
    }
    return `${shortDateLabel(appliedFilter.startDate, language)} – ${shortDateLabel(appliedFilter.endDate, language)}`;
  }, [appliedFilter, language]);

  // ── FETCH A: User-controlled WH-7 Temperature & RH Trend (Cards 1 & 4 + Log Table) ──
  const fetchAppliedTrend = useCallback(async () => {
    setLoadingTrend(true);
    try {
      const q = new URLSearchParams({ deviceMode: "all" });
      if (appliedFilter.period === "today") {
        const todayStr = getTodayDateStr();
        q.set("filter", "custom");
        q.set("start", todayStr);
        q.set("end", todayStr);
      } else if (appliedFilter.period === "custom") {
        q.set("filter", "custom");
        q.set("start", appliedFilter.startDate);
        q.set("end", appliedFilter.endDate);
      } else {
        q.set("filter", appliedFilter.period);
      }

      const res = await getJson<{ success: boolean; data: Warehouse7TrendPayload }>(
        `/warehouse/wh7/trend?${q.toString()}`
      );
      if (res?.data) setTrend(res.data);
    } catch {
      // zero dummy fallback
    } finally {
      setLoadingTrend(false);
    }
  }, [appliedFilter, refreshNonce]);

  // ── FETCH B: User-controlled PM226 Power (kW) & Energy (kWh) Trend (Cards 3 & 4) ──
  const fetchAppliedEnergy = useCallback(async () => {
    setLoadingHistEnergy(true);
    try {
      const todayStr = getTodayDateStr();
      let qStart = appliedFilter.startDate || todayStr;
      let qEnd = appliedFilter.endDate || qStart;
      let gran: "hour" | "day" = appliedFilter.interval === "day" ? "day" : "hour";

      if (appliedFilter.period === "1d") {
        qStart = getPastDateStr(1);
        qEnd = todayStr;
        gran = appliedFilter.interval === "day" ? "day" : "hour";
      } else if (appliedFilter.period === "today") {
        qStart = todayStr;
        qEnd = todayStr;
        gran = appliedFilter.interval === "day" ? "day" : "hour";
      } else if (appliedFilter.period === "7d") {
        qStart = getPastDateStr(6);
        qEnd = todayStr;
      } else if (appliedFilter.period === "1m") {
        qStart = getPastDateStr(29);
        qEnd = todayStr;
      }

      const params = new URLSearchParams({
        category: "energy",
        factory: "f2",
        tag: "pm226",
        machine: "PM226",
        granularity: gran,
        startDate: qStart,
        endDate: qEnd
      });

      const res = await getJson<{ data: ElectricityReportRow[] }>(
        `/analytics/electricity/report?${params.toString()}`
      );
      let rows = Array.isArray(res?.data) ? res.data : [];

      // If rolling 24h ("1d") at hourly/6h resolution, keep strictly the trailing 24-hour window
      if (appliedFilter.period === "1d" && gran === "hour") {
        const nowMs = Date.now();
        const cutoffMs = nowMs - 24 * 3600 * 1000;
        rows = rows.filter((r) => {
          const parsed = parseReportRowDateTime(r.date);
          if (parsed.ms === null) return true;
          return parsed.ms >= cutoffMs && parsed.ms <= nowMs + 3600 * 1000;
        });
      }

      setHistEnergyRows(rows);
    } catch {
      setHistEnergyRows([]);
    } finally {
      setLoadingHistEnergy(false);
    }
  }, [appliedFilter, refreshNonce]);

  useEffect(() => {
    setShowAllLogs(false);
    fetchAppliedTrend();
    fetchAppliedEnergy();
  }, [fetchAppliedTrend, fetchAppliedEnergy]);

  // ── FETCH C: STRICTLY FIXED 24-HOUR TREND FOR THE 2 BOTTOM CARDS (INDEPENDENT!) ──
  useEffect(() => {
    let active = true;
    const loadFixed24h = async (initial = false) => {
      if (initial) setLoadingFixed24h(true);
      try {
        const res = await getJson<{ success: boolean; data: Warehouse7TrendPayload }>(
          "/warehouse/wh7/trend?filter=1d&deviceMode=all"
        );
        if (active && res?.data) {
          setFixed24hTrend(res.data);
        }
      } catch {
        // zero dummy fallback
      } finally {
        if (active && initial) setLoadingFixed24h(false);
      }
    };

    void loadFixed24h(true);
    const iv = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void loadFixed24h(false);
      }
    }, 60_000);

    return () => {
      active = false;
      window.clearInterval(iv);
    };
  }, []);

  // ── FETCH D: Preserved WH-7 (PM226) Multi-Timeframe kWh Bar Chart ──
  const fetchWh7KwhTrend = useCallback(
    async (silent = false) => {
      if (!silent) setIsKwhLoading(true);
      try {
        if (kwhRange === "day") {
          const currMonthStr = `${kwhSelectedYear}-${String(kwhSelectedMonth + 1).padStart(2, "0")}`;
          const compMonthStr = `${kwhCompareYear}-${String(kwhCompareMonth + 1).padStart(2, "0")}`;
          const eqParams = new URLSearchParams({
            machine: "F2 WH-7",
            pmId: "PM226",
            configKey: "pm226",
            currentMonth: currMonthStr,
            comparisonMonth: compMonthStr
          });
          if (silent) {
            eqParams.set("force", "true");
            eqParams.set("_t", String(Date.now()));
          }
          const eqRes = await getJson<{
            currentMonth?: { daily?: number[] };
            comparisonMonth?: { daily?: number[] };
          }>(`/analytics/electricity/equipment-monthly?${eqParams.toString()}`);
          setMonthlyEquipDaily({
            current: eqRes?.currentMonth?.daily || [],
            previous: eqRes?.comparisonMonth?.daily || []
          });
          return;
        }

        let granularity: "hour" | "day" | "month" = "hour";
        let qStart = kwhStartDate || getTodayDateStr();
        let qEnd = kwhEndDate || qStart;
        let prevStart = shiftDateOneMonthBack(qStart);
        let prevEnd = shiftDateOneMonthBack(qEnd);

        if (kwhRange === "hour") {
          granularity = "hour";
          qStart = kwhStartDate || getTodayDateStr();
          qEnd = qStart;
          prevStart = shiftDateOneMonthBack(qStart);
          prevEnd = prevStart;
        } else if (kwhRange === "month" || kwhRange === "ytd") {
          granularity = "month";
          qStart = `${kwhSelectedYear}-01-01`;
          const curYear = new Date().getFullYear();
          qEnd =
            kwhRange === "ytd" && kwhSelectedYear === curYear
              ? getTodayDateStr()
              : `${kwhSelectedYear}-12-31`;
          prevStart = `${kwhSelectedYear - 1}-12-01`;
          prevEnd = `${kwhSelectedYear}-12-31`;
        } else if (kwhRange === "custom") {
          qStart = kwhStartDate || getTodayDateStr();
          qEnd = kwhEndDate || qStart;
          granularity = qStart === qEnd ? "hour" : "day";
          prevStart = shiftDateOneMonthBack(qStart);
          prevEnd = shiftDateOneMonthBack(qEnd);
        }

        const primaryParams = new URLSearchParams({
          category: "energy",
          factory: "f2",
          tag: "pm226",
          machine: "PM226",
          granularity,
          startDate: qStart,
          endDate: qEnd
        });

        const prevParams = new URLSearchParams({
          category: "energy",
          factory: "f2",
          tag: "pm226",
          machine: "PM226",
          granularity,
          startDate: prevStart,
          endDate: prevEnd
        });

        const [resPrimary, resPrev] = await Promise.all([
          getJson<{ data: ElectricityReportRow[] }>(
            `/analytics/electricity/report?${primaryParams.toString()}`
          ),
          getJson<{ data: ElectricityReportRow[] }>(
            `/analytics/electricity/report?${prevParams.toString()}`
          )
        ]);

        setKwhRows(Array.isArray(resPrimary?.data) ? resPrimary.data : []);
        setKwhPrevRows(Array.isArray(resPrev?.data) ? resPrev.data : []);
      } catch {
        if (!silent) {
          setKwhRows([]);
          setKwhPrevRows([]);
          setMonthlyEquipDaily(null);
        }
      } finally {
        if (!silent) setIsKwhLoading(false);
      }
    },
    [kwhRange, kwhSelectedYear, kwhSelectedMonth, kwhCompareYear, kwhCompareMonth, kwhStartDate, kwhEndDate]
  );

  useEffect(() => {
    fetchWh7KwhTrend(false);

    const socket = getSocket();
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const handleLiveUpdate = () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        fetchWh7KwhTrend(true);
      }, 300);
    };

    socket.on("electricity:update", handleLiveUpdate);
    socket.on("historian:minute_update", handleLiveUpdate);
    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      socket.off("electricity:update", handleLiveUpdate);
      socket.off("historian:minute_update", handleLiveUpdate);
    };
  }, [fetchWh7KwhTrend]);

  // ═══════════════════════════════════════════════════════════════════════════
  // DERIVED METRICS FOR THE 4 USER-CONTROLLED CARDS
  // ═══════════════════════════════════════════════════════════════════════════
  const minTemp = trend?.limits?.minTemp ?? fixed24hTrend?.limits?.minTemp ?? 24;
  const maxTemp = trend?.limits?.maxTemp ?? fixed24hTrend?.limits?.maxTemp ?? 30;

  // Aggregated PM226 active power (kW) & energy (kWh) series matching appliedFilter.interval
  const energyPowerPoints = useMemo<Wh7EnergyPowerPoint[]>(() => {
    if (histEnergyRows.length === 0) return [];
    const isShortSpan =
      appliedFilter.period === "1d" ||
      appliedFilter.period === "today" ||
      (appliedFilter.period === "custom" && appliedFilter.startDate === appliedFilter.endDate);

    if (appliedFilter.interval === "day") {
      return histEnergyRows.map((r) => {
        const dPart = String(r.date || "").slice(0, 10);
        return {
          label: shortDateDdMm(dPart),
          fullLabel: shortDateLabel(dPart, language),
          kw: r.kw !== null && Number.isFinite(Number(r.kw)) ? Number(r.kw) : null,
          kwh: r.kwh !== null && Number.isFinite(Number(r.kwh)) ? Math.max(0, Number(r.kwh)) : null
        };
      });
    }

    if (appliedFilter.interval === "6h") {
      const buckets = new Map<
        string,
        { label: string; fullLabel: string; kwSum: number; kwCount: number; kwhSum: number; kwhCount: number }
      >();
      const order: string[] = [];

      for (const r of histEnergyRows) {
        const parsed = parseReportRowDateTime(r.date);
        const slotH = parsed.hour !== null ? Math.floor(parsed.hour / 6) * 6 : 0;
        const slotHm = `${String(slotH).padStart(2, "0")}:00`;
        const key = `${parsed.date} ${slotHm}`;
        if (!buckets.has(key)) {
          order.push(key);
          const dShort = shortDateDdMm(parsed.date);
          buckets.set(key, {
            label: isShortSpan ? slotHm : `${dShort} ${slotHm}`,
            fullLabel: `${dShort} ${slotHm} WIB`,
            kwSum: 0,
            kwCount: 0,
            kwhSum: 0,
            kwhCount: 0
          });
        }
        const b = buckets.get(key)!;
        if (r.kw !== null && Number.isFinite(Number(r.kw))) {
          b.kwSum += Number(r.kw);
          b.kwCount += 1;
        }
        if (r.kwh !== null && Number.isFinite(Number(r.kwh))) {
          b.kwhSum += Math.max(0, Number(r.kwh));
          b.kwhCount += 1;
        }
      }

      return order.map((k) => {
        const b = buckets.get(k)!;
        return {
          label: b.label,
          fullLabel: b.fullLabel,
          kw: b.kwCount > 0 ? Number((b.kwSum / b.kwCount).toFixed(2)) : null,
          kwh: b.kwhCount > 0 ? Number(b.kwhSum.toFixed(2)) : null
        };
      });
    }

    // Hourly resolution
    return histEnergyRows.map((r) => {
      const parsed = parseReportRowDateTime(r.date);
      const hm = parsed.hour !== null ? `${String(parsed.hour).padStart(2, "0")}:00` : parsed.date;
      const dShort = shortDateDdMm(parsed.date);
      return {
        label: isShortSpan ? hm : `${dShort} ${hm}`,
        fullLabel: `${dShort} ${hm} WIB`,
        kw: r.kw !== null && Number.isFinite(Number(r.kw)) ? Number(r.kw) : null,
        kwh: r.kwh !== null && Number.isFinite(Number(r.kwh)) ? Math.max(0, Number(r.kwh)) : null
      };
    });
  }, [histEnergyRows, appliedFilter, language]);

  // Synchronized X-axis labels for Card 2 (Trend Performa HVAC)
  const hvacSyncLabels = useMemo<string[]>(() => {
    if (energyPowerPoints.length > 0) return energyPowerPoints.map((p) => p.label);
    const ts = trend?.timestamps || [];
    return ts.map((t) => {
      const m = /[T ](\d{2}:\d{2})/.exec(t.ts);
      return m ? m[1] : t.label;
    });
  }, [energyPowerPoints, trend?.timestamps]);

  // Card 4: Statistik Periode (Strictly follows appliedFilter!)
  const periodStats = useMemo(() => {
    const temps: number[] = [];
    const humis: number[] = [];
    for (const dev of trend?.devices || []) {
      if (deviceMode !== "all" && dev.deviceId !== deviceMode) continue;
      for (const pt of dev.points) {
        if (Number.isFinite(pt.suhu)) temps.push(pt.suhu);
        if (pt.humi !== null && pt.humi !== undefined && Number.isFinite(pt.humi)) {
          humis.push(pt.humi);
        }
      }
    }

    const kws: number[] = [];
    let totalKwh = 0;
    let hasKwh = false;
    for (const r of histEnergyRows) {
      if (r.kw !== null && Number.isFinite(Number(r.kw))) {
        kws.push(Number(r.kw));
      }
      if (r.kwh !== null && Number.isFinite(Number(r.kwh))) {
        const val = Math.max(0, Number(r.kwh));
        totalKwh += val;
        hasKwh = true;
      }
    }

    const calc = (arr: number[]) => {
      if (arr.length === 0) return { min: null as number | null, avg: null as number | null, max: null as number | null };
      const sum = arr.reduce((a, b) => a + b, 0);
      return {
        min: Math.min(...arr),
        avg: sum / arr.length,
        max: Math.max(...arr)
      };
    };

    return {
      temp: calc(temps),
      humi: calc(humis),
      kw: calc(kws),
      totalKwh: hasKwh ? Number(totalKwh.toFixed(1)) : null
    };
  }, [trend?.devices, deviceMode, histEnergyRows]);

  // ═══════════════════════════════════════════════════════════════════════════
  // DERIVED METRICS FOR THE 2 BOTTOM CARDS — STRICTLY FIXED 24 HOURS!
  // ═══════════════════════════════════════════════════════════════════════════
  const fixedMinTemp = fixed24hTrend?.limits?.minTemp ?? minTemp;
  const fixedMaxTemp = fixed24hTrend?.limits?.maxTemp ?? maxTemp;

  // Card 5: Rekap Kepatuhan Temperatur (Fixed 24 Jam)
  const fixedCompliance24h = useMemo(() => {
    const devices = fixed24hTrend?.devices || [];
    const totalHours = fixed24hTrend?.timestamps?.length ?? 0;

    let totalReadings = 0;
    let withinCount = 0;
    let aboveCount = 0;
    let belowCount = 0;

    for (const d of devices) {
      for (const pt of d.points) {
        if (!Number.isFinite(pt.suhu)) continue;
        totalReadings += 1;
        if (pt.suhu > fixedMaxTemp) aboveCount += 1;
        else if (pt.suhu < fixedMinTemp) belowCount += 1;
        else withinCount += 1;
      }
    }

    if (totalReadings === 0) {
      return {
        hasData: false,
        compliancePct: null as number | null,
        totalHours: 0,
        withinHours: 0,
        aboveHours: 0,
        belowHours: 0
      };
    }

    const effectiveHours = totalHours > 0 ? totalHours : 0;
    return {
      hasData: true,
      compliancePct: Number(((withinCount / totalReadings) * 100).toFixed(2)),
      totalHours: effectiveHours,
      withinHours: Number(((withinCount / totalReadings) * effectiveHours).toFixed(2)),
      aboveHours: Number(((aboveCount / totalReadings) * effectiveHours).toFixed(2)),
      belowHours: Number(((belowCount / totalReadings) * effectiveHours).toFixed(2))
    };
  }, [fixed24hTrend, fixedMinTemp, fixedMaxTemp]);

  // Card 6: Data Summary per Zona (Fixed 24 Jam)
  const fixedZoneSummary24h = useMemo(() => {
    return (fixed24hTrend?.devices || []).map((dev) => {
      const temps = dev.points.filter((p) => Number.isFinite(p.suhu)).map((p) => p.suhu);
      const count = temps.length;
      if (count === 0) {
        return {
          deviceId: dev.deviceId,
          zoneName: cleanSensorShortName(dev.deviceLabel),
          min: null as number | null,
          avg: null as number | null,
          max: null as number | null,
          compliancePct: null as number | null
        };
      }
      const sum = temps.reduce((a, b) => a + b, 0);
      const within = temps.filter((v) => v >= fixedMinTemp && v <= fixedMaxTemp).length;
      return {
        deviceId: dev.deviceId,
        zoneName: cleanSensorShortName(dev.deviceLabel),
        min: Math.min(...temps),
        avg: sum / count,
        max: Math.max(...temps),
        compliancePct: Number(((within / count) * 100).toFixed(2))
      };
    });
  }, [fixed24hTrend?.devices, fixedMinTemp, fixedMaxTemp]);

  // ═══════════════════════════════════════════════════════════════════════════
  // PRESERVED PM226 kWh MULTI-TIMEFRAME COMPARISON CHART SERIES
  // ═══════════════════════════════════════════════════════════════════════════
  const {
    kwhBarLabels,
    kwhBarValues,
    kwhPrevBarValues,
    kwhTotal,
    kwhPrevTotal,
    kwhDiffPct,
    primaryDatasetLabel,
    prevDatasetLabel
  } = useMemo(() => {
    const isSingleDayHourly =
      kwhRange === "hour" || (kwhRange === "custom" && kwhStartDate === kwhEndDate);

    if (isSingleDayHourly) {
      const labels = Array.from({ length: 24 }, (_, i) => `${String(i).padStart(2, "0")}:00`);
      const hourMap = new Map<number, number>();
      const prevHourMap = new Map<number, number>();

      for (const r of kwhRows) {
        const m = String(r.date || "").match(/\s(\d{2}):/);
        if (m) {
          const h = parseInt(m[1], 10);
          if (!isNaN(h) && h >= 0 && h <= 23) hourMap.set(h, Math.max(0, Number(r.kwh) || 0));
        }
      }
      for (const r of kwhPrevRows) {
        const m = String(r.date || "").match(/\s(\d{2}):/);
        if (m) {
          const h = parseInt(m[1], 10);
          if (!isNaN(h) && h >= 0 && h <= 23) prevHourMap.set(h, Math.max(0, Number(r.kwh) || 0));
        }
      }

      const values = Array.from({ length: 24 }, (_, h) => hourMap.get(h) ?? 0);
      const prevValues = Array.from({ length: 24 }, (_, h) => prevHourMap.get(h) ?? 0);
      const total = values.reduce((a, b) => a + b, 0);
      const prevTotal = prevValues.reduce((a, b) => a + b, 0);
      const diffPct = prevTotal > 0 ? (((total - prevTotal) / prevTotal) * 100).toFixed(1) : null;
      const prevDateStr = shiftDateOneMonthBack(kwhStartDate);

      return {
        kwhBarLabels: labels,
        kwhBarValues: values,
        kwhPrevBarValues: prevValues,
        kwhTotal: total,
        kwhPrevTotal: prevTotal,
        kwhDiffPct: diffPct,
        primaryDatasetLabel:
          language === "en" ? `Selected Date (${kwhStartDate})` : `Tanggal (${kwhStartDate})`,
        prevDatasetLabel:
          language === "en" ? `Prev Month (${prevDateStr})` : `Bulan Lalu (${prevDateStr})`
      };
    }

    if (kwhRange === "day") {
      const daysInCurr = new Date(kwhSelectedYear, kwhSelectedMonth + 1, 0).getDate();
      const daysInComp = new Date(kwhCompareYear, kwhCompareMonth + 1, 0).getDate();
      const daysCount = Math.max(daysInCurr, daysInComp, 28);
      const labels = Array.from({ length: daysCount }, (_, i) => String(i + 1).padStart(2, "0"));

      const curArr = monthlyEquipDaily?.current || [];
      const prevArr = monthlyEquipDaily?.previous || [];
      const values = Array.from({ length: daysCount }, (_, i) => Math.max(0, Number(curArr[i]) || 0));
      const prevValues = Array.from({ length: daysCount }, (_, i) =>
        Math.max(0, Number(prevArr[i]) || 0)
      );
      const total = values.reduce((a, b) => a + b, 0);
      const prevTotal = prevValues.reduce((a, b) => a + b, 0);
      const diffPct = prevTotal > 0 ? (((total - prevTotal) / prevTotal) * 100).toFixed(1) : null;

      const currMName = `${monthNames[kwhSelectedMonth]} ${kwhSelectedYear}`;
      const prevMName = `${monthNames[kwhCompareMonth]} ${kwhCompareYear}`;

      return {
        kwhBarLabels: labels,
        kwhBarValues: values,
        kwhPrevBarValues: prevValues,
        kwhTotal: total,
        kwhPrevTotal: prevTotal,
        kwhDiffPct: diffPct,
        primaryDatasetLabel:
          language === "en" ? `Primary (${currMName})` : `Bulan Ini (${currMName})`,
        prevDatasetLabel:
          language === "en" ? `Prev Month (${prevMName})` : `Bulan Lalu (${prevMName})`
      };
    }

    if (kwhRange === "custom") {
      const dateList = buildDateRangeList(kwhStartDate, kwhEndDate);
      const dayMap = new Map<string, number>();
      const prevDayMap = new Map<string, number>();
      for (const r of kwhRows) {
        dayMap.set(String(r.date || "").slice(0, 10), Math.max(0, Number(r.kwh) || 0));
      }
      for (const r of kwhPrevRows) {
        prevDayMap.set(String(r.date || "").slice(0, 10), Math.max(0, Number(r.kwh) || 0));
      }
      const labels = dateList.map((d) => shortDateDdMm(d));
      const values = dateList.map((d) => dayMap.get(d) ?? 0);
      const prevValues = dateList.map((d) => prevDayMap.get(shiftDateOneMonthBack(d)) ?? 0);
      const total = values.reduce((a, b) => a + b, 0);
      const prevTotal = prevValues.reduce((a, b) => a + b, 0);
      const diffPct = prevTotal > 0 ? (((total - prevTotal) / prevTotal) * 100).toFixed(1) : null;

      return {
        kwhBarLabels: labels,
        kwhBarValues: values,
        kwhPrevBarValues: prevValues,
        kwhTotal: total,
        kwhPrevTotal: prevTotal,
        kwhDiffPct: diffPct,
        primaryDatasetLabel:
          language === "en"
            ? `Selected Range (${kwhStartDate} - ${kwhEndDate})`
            : `Periode Ini (${kwhStartDate} s/d ${kwhEndDate})`,
        prevDatasetLabel:
          language === "en" ? "Same Dates Previous Month" : "Periode Sama Bulan Lalu"
      };
    }

    const now = new Date();
    const maxMonthCount =
      kwhRange === "ytd" && kwhSelectedYear === now.getFullYear() ? now.getMonth() + 1 : 12;
    const monthMap = new Map<string, number>();
    for (const r of kwhPrevRows) {
      monthMap.set(String(r.date || "").slice(0, 7), Math.max(0, Number(r.kwh) || 0));
    }
    for (const r of kwhRows) {
      monthMap.set(String(r.date || "").slice(0, 7), Math.max(0, Number(r.kwh) || 0));
    }

    const labels = Array.from(
      { length: maxMonthCount },
      (_, idx) => `${monthShortNames[idx]} ${kwhSelectedYear}`
    );
    const values = Array.from({ length: maxMonthCount }, (_, idx) => {
      const mStr = `${kwhSelectedYear}-${String(idx + 1).padStart(2, "0")}`;
      return monthMap.get(mStr) ?? 0;
    });
    const prevValues = Array.from({ length: maxMonthCount }, (_, idx) => {
      const pYear = idx === 0 ? kwhSelectedYear - 1 : kwhSelectedYear;
      const pMon = idx === 0 ? 12 : idx;
      const pStr = `${pYear}-${String(pMon).padStart(2, "0")}`;
      return monthMap.get(pStr) ?? 0;
    });

    const total = values.reduce((a, b) => a + b, 0);
    const prevTotal = prevValues.reduce((a, b) => a + b, 0);
    const diffPct = prevTotal > 0 ? (((total - prevTotal) / prevTotal) * 100).toFixed(1) : null;

    return {
      kwhBarLabels: labels,
      kwhBarValues: values,
      kwhPrevBarValues: prevValues,
      kwhTotal: total,
      kwhPrevTotal: prevTotal,
      kwhDiffPct: diffPct,
      primaryDatasetLabel:
        language === "en" ? `Current Month (${kwhSelectedYear})` : `Bulan Berjalan (${kwhSelectedYear})`,
      prevDatasetLabel:
        language === "en" ? "Previous Month (M-1)" : "Bulan Sebelumnya (M-1)"
    };
  }, [
    kwhRange,
    kwhStartDate,
    kwhEndDate,
    kwhSelectedYear,
    kwhSelectedMonth,
    kwhCompareYear,
    kwhCompareMonth,
    kwhRows,
    kwhPrevRows,
    monthlyEquipDaily,
    monthNames,
    monthShortNames,
    language
  ]);

  const kwhBarData = useMemo(() => {
    const datasets: any[] = [];
    if (showPrimarySeries) {
      datasets.push({
        label: `${primaryDatasetLabel} (kWh)`,
        data: kwhBarValues,
        backgroundColor: "rgba(59, 130, 246, 0.85)",
        hoverBackgroundColor: "rgba(37, 99, 235, 1)",
        borderColor: "rgba(37, 99, 235, 1)",
        borderWidth: 0,
        borderRadius: 4,
        barPercentage: 0.72,
        categoryPercentage: 0.82
      });
    }
    if (showPrevSeries) {
      datasets.push({
        label: `${prevDatasetLabel} (kWh)`,
        data: kwhPrevBarValues,
        backgroundColor: isDark ? "rgba(100, 116, 139, 0.85)" : "rgba(100, 116, 139, 0.78)",
        hoverBackgroundColor: isDark ? "rgba(148, 163, 184, 1)" : "rgba(71, 85, 105, 1)",
        borderColor: isDark ? "rgba(148, 163, 184, 1)" : "rgba(71, 85, 105, 1)",
        borderWidth: 0,
        borderRadius: 4,
        barPercentage: 0.72,
        categoryPercentage: 0.82
      });
    }
    return { labels: kwhBarLabels, datasets };
  }, [
    kwhBarLabels,
    kwhBarValues,
    kwhPrevBarValues,
    showPrimarySeries,
    showPrevSeries,
    primaryDatasetLabel,
    prevDatasetLabel,
    isDark
  ]);

  const kwhBarOptions: any = useMemo(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 350, easing: "easeOutQuart" },
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          display: true,
          position: "top" as const,
          align: "end" as const,
          labels: {
            color: isDark ? "rgba(148,163,184,.9)" : "rgba(71,85,105,.9)",
            font: { size: 10.5, weight: "600" as const },
            usePointStyle: true,
            pointStyle: "rectRounded",
            padding: 12
          }
        },
        tooltip: {
          mode: "index",
          intersect: false,
          backgroundColor: isDark ? "rgba(15, 23, 42, 0.96)" : "rgba(255, 255, 255, 0.98)",
          titleColor: isDark ? "#38bdf8" : "#0284c7",
          bodyColor: isDark ? "#f1f5f9" : "#0f172a",
          borderColor: isDark ? "rgba(56, 189, 248, 0.35)" : "rgba(14, 165, 233, 0.35)",
          borderWidth: 1.5,
          padding: 12,
          callbacks: {
            label: (ctx: any) => `${ctx.dataset.label}: ${formatKwhNum(Number(ctx.parsed?.y || 0))} kWh`,
            afterBody: (items: any[]) => {
              if (!items || items.length === 0 || !showPrevSeries) return [];
              const idx = items[0].dataIndex;
              const curV = Number(kwhBarValues[idx] || 0);
              const prevV = Number(kwhPrevBarValues[idx] || 0);
              if (prevV <= 0) return [];
              const diff = curV - prevV;
              const sign = diff > 0 ? "+" : "";
              const pct = ((diff / prevV) * 100).toFixed(1);
              return [
                language === "en"
                  ? `Diff vs Prev Month: ${sign}${formatKwhNum(diff)} kWh (${sign}${pct}%)`
                  : `Selisih vs Bulan Lalu: ${sign}${formatKwhNum(diff)} kWh (${sign}${pct}%)`
              ];
            }
          }
        }
      },
      scales: {
        x: {
          grid: { display: false },
          ticks: {
            color: isDark ? "rgba(148,163,184,.8)" : "rgba(71,85,105,.8)",
            font: { size: 10 },
            maxRotation: 0,
            autoSkip: true,
            maxTicksLimit: kwhRange === "day" ? 31 : 12
          }
        },
        y: {
          beginAtZero: true,
          grace: "15%",
          grid: { color: isDark ? "rgba(51,65,85,.4)" : "rgba(203,213,225,.6)" },
          ticks: {
            color: isDark ? "rgba(148,163,184,.8)" : "rgba(71,85,105,.8)",
            font: { size: 10 },
            callback: (v: number) => `${v}`
          }
        }
      }
    }),
    [isDark, showPrevSeries, kwhBarValues, kwhPrevBarValues, kwhRange, language]
  );

  const kwhSubtitle = useMemo(() => {
    if (kwhRange === "hour") {
      return language === "en"
        ? "WH-7 (PM226) electricity energy consumption — hourly historical data."
        : "Konsumsi energi listrik WH-7 (PM226) — data historis per jam.";
    }
    if (kwhRange === "day") {
      return language === "en"
        ? "WH-7 (PM226) electricity energy consumption — daily historical data."
        : "Konsumsi energi listrik WH-7 (PM226) — data historis per hari.";
    }
    if (kwhRange === "custom") {
      return language === "en"
        ? "WH-7 (PM226) electricity energy consumption — custom date range."
        : "Konsumsi energi listrik WH-7 (PM226) — data historis rentang tanggal kustom.";
    }
    return language === "en"
      ? "WH-7 (PM226) electricity energy consumption — monthly historical data."
      : "Konsumsi energi listrik WH-7 (PM226) — data historis per bulan.";
  }, [kwhRange, language]);

  // Sensor selector options & hourly telemetry table rows (driven by appliedFilter)
  const deviceOptions = useMemo(() => {
    return (trend?.devices || []).map((d) => ({
      deviceId: d.deviceId,
      label: cleanSensorShortName(d.deviceLabel || d.deviceId)
    }));
  }, [trend?.devices]);

  const filteredTableRows = useMemo(() => {
    const rows = trend?.hourlyRows || [];
    if (deviceMode === "all") return rows;
    return rows.filter((r) => r.deviceId === deviceMode);
  }, [trend?.hourlyRows, deviceMode]);

  const displayedRows = useMemo(() => {
    if (showAllLogs) return filteredTableRows;
    return filteredTableRows.slice(0, INITIAL_LOG_LIMIT);
  }, [filteredTableRows, showAllLogs]);

  const handleExportExcel = () => {
    const rows = filteredTableRows.map((r) => ({
      [t("warehouse7.colTime", "Waktu (WIB)")]: r.label,
      [t("warehouse7.colDevice", "Perangkat")]: r.deviceId,
      [t("warehouse7.colLocation", "Lokasi")]: r.locationLabel,
      [t("warehouse7.colTemp", "Suhu (°C)")]: r.suhu,
      [t("warehouse7.colHumi", "Kelembapan")]: r.humi ?? "-",
      [t("warehouse7.colBattery", "Baterai")]: r.baterai ?? "-",
      [t("warehouse7.colStatus", "Status")]:
        r.suhu > maxTemp
          ? t("warehouse7.statusHigh", "Melebihi Maks")
          : r.suhu < minTemp
            ? t("warehouse7.statusLow", "Di Bawah Min")
            : t("warehouse7.statusNormal", "Normal")
    }));
    const emptyLabel = language === "en" ? "No telemetry data" : "Belum ada data telemetry";
    const ws = utils.json_to_sheet(rows.length > 0 ? rows : [{ Info: emptyLabel }]);
    const wb = utils.book_new();
    utils.book_append_sheet(wb, ws, "Warehouse_7_Trend");
    writeFile(wb, `Warehouse_7_Historical_Trend_${appliedFilter.period}_${getTodayDateStr()}.xlsx`);
  };

  return (
    <div className="space-y-4">
      {/* ═══════════ COMPACT PAGE HEADER BAR ═══════════ */}
      <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 px-4 py-3 shadow-sm transition-colors duration-300">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-9 h-9 rounded-xl bg-[#1f6fb5]/10 border border-[#acd3ff] dark:border-sky-800/60 text-[#1f6fb5] dark:text-sky-400 flex items-center justify-center shrink-0">
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 17l6-6 4 4 8-8m0 0h-5m5 0v5" />
              </svg>
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base sm:text-lg font-extrabold text-[#002b5c] dark:text-slate-100 leading-tight">
                  {language === "en" ? "Historical Trend — Warehouse 7 (WH-7)" : "Historical Trend — Gudang 7 (WH-7)"}
                </h2>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#e8f3ff] dark:bg-sky-950/50 text-[#1f6fb5] dark:text-sky-300 border border-[#acd3ff] dark:border-sky-800/60">
                  SOP: {minTemp} – {maxTemp} °C
                </span>
              </div>
              <p className="text-xs font-medium text-[#47729f] dark:text-slate-400 truncate mt-0.5">
                {language === "en"
                  ? "Finished Goods Warehouse • Environmental, HVAC & Energy Historical Analysis"
                  : "Finished Goods Warehouse • Analisis Historis Lingkungan, HVAC & Energi"}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleExportExcel}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#1f6fb5] hover:bg-[#195a94] text-white text-xs font-bold transition shadow-sm cursor-pointer"
            >
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5 5 5-5M12 15V3" />
              </svg>
              <span>{t("warehouse7.exportExcel", "Ekspor Excel")}</span>
            </button>
          </div>
        </div>
      </div>

      {/* ═══════════════════════════════════════════════════════════════════════════
          MAIN MOCKUP TOP + MIDDLE GRID (4 USER-CONTROLLED CARDS + PENGATURAN HISTORIS)
         ═══════════════════════════════════════════════════════════════════════════ */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* LEFT 9 COLUMNS: CARD 1 (Historical Trend) + MIDDLE ROW [CARD 2 (HVAC Perf) | CARD 3 (Energy)] */}
        <div className="xl:col-span-9 flex flex-col gap-4 min-w-0">
          {/* CARD 1: Historical Trend – Temperatur & Kelembapan (Follows Pengaturan Historis) */}
          <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col">
            <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/50 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-7 h-7 rounded-lg bg-[#1f6fb5]/12 text-[#1f6fb5] dark:text-sky-400 border border-[#acd3ff] dark:border-sky-800/50 flex items-center justify-center shrink-0">
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M3 17l6-6 4 4 8-8m0 0h-5m5 0v5" />
                  </svg>
                </span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100">
                      {language === "en"
                        ? "Historical Trend – Temperature & Humidity"
                        : "Historical Trend – Temperatur & Kelembapan"}
                    </h3>
                    <span className="text-[11px] font-bold text-[#1f6fb5] dark:text-sky-300 bg-[#e8f3ff] dark:bg-sky-950/50 border border-[#acd3ff] dark:border-sky-800/60 px-2 py-0.5 rounded-md">
                      {language === "en" ? "Period" : "Periode"}: {appliedPeriodLabel}
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {loadingTrend && (
                  <span className="text-[11px] font-bold text-[#1f6fb5] dark:text-sky-400 animate-pulse">
                    {language === "en" ? "Loading..." : "Memuat..."}
                  </span>
                )}
                <select
                  value={deviceMode}
                  onChange={(e) => setDeviceMode(e.target.value)}
                  className="rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs font-bold text-[#002b5c] dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-[#1f6fb5] cursor-pointer"
                >
                  <option value="all">{language === "en" ? "All Sensors" : "Semua Sensor"}</option>
                  {deviceOptions.map((opt) => (
                    <option key={opt.deviceId} value={opt.deviceId}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="p-4">
              <Warehouse7HistoricalTrendChart
                trend={trend}
                interval={appliedFilter.interval}
                deviceMode={deviceMode}
                isDark={isDark}
                minTemp={minTemp}
                maxTemp={maxTemp}
                language={language}
              />
            </div>
          </div>

          {/* MIDDLE LEFT 2 CARDS: CARD 2 (Trend Performa HVAC) & CARD 3 (Trend Konsumsi Energi) */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 flex-1 items-stretch">
            {/* CARD 2: Trend Performa HVAC (Follows Pengaturan Historis) */}
            <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col h-full">
              <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/50 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-6 h-6 rounded-lg bg-[#1f6fb5]/12 text-[#1f6fb5] dark:text-sky-400 flex items-center justify-center shrink-0">
                    <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M12 12c0-3 2.5-5.5 5-5.5S22 8.5 22 11c0 2-1.5 3-3.5 3H12zm0 0c0 3-2.5 5.5-5 5.5S2 15.5 2 13c0-2 1.5-3 3.5-3H12zm0 0c-3 0-5.5-2.5-5.5-5S8.5 2 11 2c2 0 3 1.5 3 3.5V12zm0 0c3 0 5.5 2.5 5.5 5s-2 5-4.5 5c-2 0-3-1.5-3-3.5V12z"
                      />
                    </svg>
                  </span>
                  <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                    {language === "en" ? "HVAC Performance Trend" : "Trend Performa HVAC"}
                  </h3>
                </div>

                <div className="flex items-center gap-1.5">
                  <select
                    value={selectedAhu}
                    onChange={(e) => setSelectedAhu(e.target.value)}
                    aria-label="Pilih Unit AHU"
                    className="rounded-md border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-0.5 text-[11px] font-bold text-[#002b5c] dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-[#1f6fb5] cursor-pointer"
                  >
                    {WH7_AHU_OPTIONS.map((ahu) => (
                      <option key={ahu} value={ahu}>
                        {ahu}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="p-3.5 flex-1 flex flex-col justify-center">
                <Warehouse7HvacPerformanceChart
                  xLabels={hvacSyncLabels}
                  selectedAhu={selectedAhu}
                  isDark={isDark}
                  language={language}
                />
              </div>
            </div>

            {/* CARD 3: Trend Konsumsi Energi (HVAC) — Real PM226 kW Area Chart (Follows Pengaturan Historis) */}
            <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col h-full">
              <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/50 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-6 h-6 rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                    <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.3">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
                    </svg>
                  </span>
                  <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                    {language === "en" ? "Energy Consumption Trend (HVAC)" : "Trend Konsumsi Energi (HVAC)"}
                  </h3>
                </div>

                <span className="text-[10.5px] font-mono font-bold px-2 py-0.5 rounded-md bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 shrink-0">
                  PM226
                </span>
              </div>

              <div className="p-3.5 flex-1 flex flex-col justify-center">
                <Warehouse7EnergyPowerChart
                  points={energyPowerPoints}
                  isDark={isDark}
                  loading={loadingHistEnergy}
                  language={language}
                />
              </div>
            </div>
          </div>
        </div>

        {/* RIGHT 3 COLUMNS: PENGATURAN HISTORIS (Top) + CARD 4 STATISTIK PERIODE (Bottom) */}
        <div className="xl:col-span-3 flex flex-col gap-4 min-w-0">
          {/* CONTROL CARD: Pengaturan Historis */}
          <form
            onSubmit={handleApplyHistoryFilter}
            className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col"
          >
            <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/50 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-7 h-7 rounded-lg bg-[#1f6fb5]/12 text-[#1f6fb5] dark:text-sky-400 border border-[#acd3ff] dark:border-sky-800/50 flex items-center justify-center shrink-0">
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                </span>
                <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                  {language === "en" ? "Historical Settings" : "Pengaturan Historis"}
                </h3>
              </div>
              {hasPendingChanges && (
                <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse shrink-0" title="Klik Tampilkan Trend" />
              )}
            </div>

            <div className="p-4 space-y-3">
              {/* Periode Waktu */}
              <div className="grid grid-cols-12 items-center gap-2">
                <label className="col-span-5 text-xs font-bold text-[#47729f] dark:text-slate-300">
                  {language === "en" ? "Time Period" : "Periode Waktu"}
                </label>
                <div className="col-span-7">
                  <select
                    value={draftPeriod}
                    onChange={(e) => handleDraftPeriodChange(e.target.value as HistoryPeriodOption)}
                    className="w-full rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-[#f8fbff] dark:bg-slate-900 px-2.5 py-1.5 text-xs font-bold text-[#002b5c] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#1f6fb5] cursor-pointer"
                  >
                    <option value="1d">{language === "en" ? "Last 24 Hours" : "24 Jam Terakhir"}</option>
                    <option value="today">{language === "en" ? "Today (00:00–23:59)" : "Hari Ini (00:00–23:59)"}</option>
                    <option value="7d">{language === "en" ? "Last 7 Days" : "7 Hari Terakhir"}</option>
                    <option value="1m">{language === "en" ? "Last 30 Days" : "30 Hari Terakhir"}</option>
                    <option value="custom">{language === "en" ? "Custom Range" : "Rentang Kustom"}</option>
                  </select>
                </div>
              </div>

              {/* Tanggal Mulai */}
              <div className="grid grid-cols-12 items-center gap-2">
                <label className="col-span-5 text-xs font-bold text-[#47729f] dark:text-slate-300">
                  {language === "en" ? "Start Date" : "Tanggal Mulai"}
                </label>
                <div className="col-span-7">
                  <input
                    type="date"
                    value={draftStartDate}
                    onChange={(e) => {
                      setDraftStartDate(e.target.value);
                      setDraftPeriod("custom");
                    }}
                    className="w-full rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-[#f8fbff] dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono font-bold text-[#002b5c] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#1f6fb5] cursor-pointer"
                  />
                </div>
              </div>

              {/* Tanggal Akhir */}
              <div className="grid grid-cols-12 items-center gap-2">
                <label className="col-span-5 text-xs font-bold text-[#47729f] dark:text-slate-300">
                  {language === "en" ? "End Date" : "Tanggal Akhir"}
                </label>
                <div className="col-span-7">
                  <input
                    type="date"
                    value={draftEndDate}
                    min={draftStartDate}
                    onChange={(e) => {
                      setDraftEndDate(e.target.value);
                      setDraftPeriod("custom");
                    }}
                    className="w-full rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-[#f8fbff] dark:bg-slate-900 px-2.5 py-1.5 text-xs font-mono font-bold text-[#002b5c] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#1f6fb5] cursor-pointer"
                  />
                </div>
              </div>

              {/* Interval Data */}
              <div className="grid grid-cols-12 items-center gap-2">
                <label className="col-span-5 text-xs font-bold text-[#47729f] dark:text-slate-300">
                  {language === "en" ? "Data Interval" : "Interval Data"}
                </label>
                <div className="col-span-7">
                  <select
                    value={draftInterval}
                    onChange={(e) => setDraftInterval(e.target.value as Wh7HistoryInterval)}
                    className="w-full rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-[#f8fbff] dark:bg-slate-900 px-2.5 py-1.5 text-xs font-bold text-[#002b5c] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#1f6fb5] cursor-pointer"
                  >
                    <option value="hour">{language === "en" ? "Hourly (1 hr)" : "Per Jam (1 jam)"}</option>
                    <option value="6h">{language === "en" ? "Every 6 Hours" : "Per 6 Jam"}</option>
                    <option value="day">{language === "en" ? "Daily (1 day)" : "Per Hari (Harian)"}</option>
                  </select>
                </div>
              </div>

              {/* Action Button: Tampilkan Trend */}
              <div className="pt-1.5">
                <button
                  type="submit"
                  disabled={loadingTrend || loadingHistEnergy}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 disabled:opacity-65 text-white text-xs sm:text-sm font-extrabold shadow-sm transition cursor-pointer"
                >
                  <svg
                    className={`w-4 h-4 ${loadingTrend || loadingHistEnergy ? "animate-spin" : ""}`}
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth="2.3"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                    />
                  </svg>
                  <span>{language === "en" ? "Show Trend" : "Tampilkan Trend"}</span>
                </button>
              </div>
            </div>
          </form>

          {/* CARD 4: Statistik Periode (Follows Pengaturan Historis) */}
          <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col flex-1">
            <div className="px-4 py-2.5 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/50 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-6 h-6 rounded-lg bg-[#1f6fb5]/12 text-[#1f6fb5] dark:text-sky-400 flex items-center justify-center shrink-0">
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
                  </svg>
                </span>
                <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                  {language === "en" ? "Period Statistics" : "Statistik Periode"}
                </h3>
              </div>
            </div>

            <div className="p-3 flex-1 flex flex-col justify-center">
              <div className="overflow-x-auto scrollbar-thin">
                <table className="w-full min-w-[260px] text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-[#acd3ff]/50 dark:border-slate-800 text-[11px] font-bold text-[#47729f] dark:text-slate-400">
                      <th className="py-2 px-2 text-left">{language === "en" ? "Parameter" : "Parameter"}</th>
                      <th className="py-2 px-1.5 text-center">Min</th>
                      <th className="py-2 px-2 text-center bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 rounded-t-md">
                        {language === "en" ? "Avg" : "Rata-rata"}
                      </th>
                      <th className="py-2 px-1.5 text-center">{language === "en" ? "Max" : "Maks"}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    <tr>
                      <td className="py-2.5 px-2 font-bold text-[#002b5c] dark:text-slate-200 whitespace-nowrap">
                        {language === "en" ? "Temp (°C)" : "Temperatur (°C)"}
                      </td>
                      <td className="py-2.5 px-1.5 text-center font-mono font-bold text-[#002b5c] dark:text-slate-200">
                        {periodStats.temp.min !== null ? formatNumId(periodStats.temp.min, 1) : "—"}
                      </td>
                      <td className="py-2.5 px-2 text-center font-mono font-extrabold bg-emerald-500/12 text-emerald-700 dark:text-emerald-300">
                        {periodStats.temp.avg !== null ? formatNumId(periodStats.temp.avg, 1) : "—"}
                      </td>
                      <td className="py-2.5 px-1.5 text-center font-mono font-bold text-[#002b5c] dark:text-slate-200">
                        {periodStats.temp.max !== null ? formatNumId(periodStats.temp.max, 1) : "—"}
                      </td>
                    </tr>

                    <tr>
                      <td className="py-2.5 px-2 font-bold text-[#002b5c] dark:text-slate-200 whitespace-nowrap">
                        {language === "en" ? "Humidity (%RH)" : "Kelembapan (%RH)"}
                      </td>
                      <td className="py-2.5 px-1.5 text-center font-mono font-bold text-[#002b5c] dark:text-slate-200">
                        {periodStats.humi.min !== null ? formatNumId(periodStats.humi.min, 1) : "—"}
                      </td>
                      <td className="py-2.5 px-2 text-center font-mono font-extrabold bg-emerald-500/12 text-emerald-700 dark:text-emerald-300">
                        {periodStats.humi.avg !== null ? formatNumId(periodStats.humi.avg, 1) : "—"}
                      </td>
                      <td className="py-2.5 px-1.5 text-center font-mono font-bold text-[#002b5c] dark:text-slate-200">
                        {periodStats.humi.max !== null ? formatNumId(periodStats.humi.max, 1) : "—"}
                      </td>
                    </tr>

                    <tr>
                      <td className="py-2.5 px-2 font-bold text-[#002b5c] dark:text-slate-200 whitespace-nowrap">
                        {language === "en" ? "Active Power (kW)" : "Daya Aktif (kW)"}
                      </td>
                      <td className="py-2.5 px-1.5 text-center font-mono font-bold text-[#002b5c] dark:text-slate-200">
                        {periodStats.kw.min !== null ? formatNumId(periodStats.kw.min, 1) : "—"}
                      </td>
                      <td className="py-2.5 px-2 text-center font-mono font-extrabold bg-emerald-500/12 text-emerald-700 dark:text-emerald-300">
                        {periodStats.kw.avg !== null ? formatNumId(periodStats.kw.avg, 1) : "—"}
                      </td>
                      <td className="py-2.5 px-1.5 text-center font-mono font-bold text-[#002b5c] dark:text-slate-200">
                        {periodStats.kw.max !== null ? formatNumId(periodStats.kw.max, 1) : "—"}
                      </td>
                    </tr>

                    <tr>
                      <td className="py-2.5 px-2 font-bold text-[#002b5c] dark:text-slate-200 whitespace-nowrap">
                        {language === "en" ? "Energy (kWh)" : "Energi (kWh)"}
                      </td>
                      <td className="py-2.5 px-1.5 text-center font-mono font-bold text-slate-400">-</td>
                      <td className="py-2.5 px-2 text-center font-mono font-extrabold bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 rounded-b-md">
                        {periodStats.totalKwh !== null ? formatNumId(periodStats.totalKwh, 1) : "—"}
                      </td>
                      <td className="py-2.5 px-1.5 text-center font-mono font-bold text-slate-400">-</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ═══════════════════════════════════════════════════════════════════════════
          BOTTOM ROW — 2 FIXED 24-HOUR CARDS (INDEPENDENT OF PENGATURAN HISTORIS!)
         ═══════════════════════════════════════════════════════════════════════════ */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* CARD 5 (Left 5 cols): Rekap Kepatuhan Temperatur (Periode 24 Jam — FIXED) */}
        <div className="xl:col-span-5 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/50 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-7 h-7 rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 flex items-center justify-center shrink-0">
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.3">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
                </svg>
              </span>
              <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                {language === "en"
                  ? "Temperature Compliance Summary (24h Period)"
                  : "Rekap Kepatuhan Temperatur (Periode 24 Jam)"}
              </h3>
            </div>
            <span className="px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-[#e8f3ff] dark:bg-slate-800 text-[#1f6fb5] dark:text-sky-300 border border-[#acd3ff] dark:border-slate-700 shrink-0">
              {language === "en" ? "Fixed 24h" : "Fixed 24 Jam"}
            </span>
          </div>

          <div className="p-4 flex-1 grid grid-cols-1 sm:grid-cols-12 gap-3 items-stretch">
            {/* Left Compliance Gauge Box */}
            <div className="sm:col-span-5 rounded-xl border border-[#acd3ff]/70 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/70 p-4 flex flex-col items-center justify-center text-center">
              <div className="text-xs font-bold text-[#47729f] dark:text-slate-300">
                {language === "en" ? "Temp Compliance" : "Kepatuhan Temperatur"}
              </div>
              <div
                className={`mt-2 text-3xl sm:text-[34px] font-extrabold font-mono leading-none ${
                  fixedCompliance24h.compliancePct === null
                    ? "text-slate-400"
                    : fixedCompliance24h.compliancePct >= 95
                      ? "text-emerald-600 dark:text-emerald-400"
                      : fixedCompliance24h.compliancePct >= 85
                        ? "text-amber-600 dark:text-amber-400"
                        : "text-rose-600 dark:text-rose-400"
                }`}
              >
                {loadingFixed24h && !fixedCompliance24h.hasData
                  ? "—"
                  : fixedCompliance24h.compliancePct !== null
                    ? `${formatNumId(fixedCompliance24h.compliancePct, 2)} %`
                    : "— %"}
              </div>
              <div className="mt-2.5 text-[11px] font-bold text-[#47729f] dark:text-slate-400 font-mono">
                (SOP : {fixedMinTemp} – {fixedMaxTemp} °C)
              </div>
            </div>

            {/* Right Duration Breakdown Box */}
            <div className="sm:col-span-7 rounded-xl border border-[#acd3ff]/70 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/70 p-3.5 flex flex-col justify-center space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#acd3ff]/40 dark:border-slate-800">
                <span className="font-semibold text-[#47729f] dark:text-slate-300">
                  {language === "en" ? "Total Monitoring Time" : "Total Waktu Monitoring"}
                </span>
                <span className="font-mono font-extrabold text-[#002b5c] dark:text-slate-100 whitespace-nowrap">
                  : {formatNumId(fixedCompliance24h.totalHours, 2)} {language === "en" ? "hrs" : "jam"}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#47729f] dark:text-slate-300">
                  {language === "en" ? "Time Within Limits" : "Waktu dalam Batas"}
                </span>
                <span className="font-mono font-extrabold text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                  : {formatNumId(fixedCompliance24h.withinHours, 2)} {language === "en" ? "hrs" : "jam"}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#47729f] dark:text-slate-300">
                  {language === "en" ? `Time Above ${fixedMaxTemp} °C` : `Waktu di Atas ${fixedMaxTemp} °C`}
                </span>
                <span
                  className={`font-mono font-extrabold whitespace-nowrap ${
                    fixedCompliance24h.aboveHours > 0
                      ? "text-rose-600 dark:text-rose-400"
                      : "text-[#002b5c] dark:text-slate-200"
                  }`}
                >
                  : {formatNumId(fixedCompliance24h.aboveHours, 2)} {language === "en" ? "hrs" : "jam"}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#47729f] dark:text-slate-300">
                  {language === "en" ? `Time Below ${fixedMinTemp} °C` : `Waktu di Bawah ${fixedMinTemp} °C`}
                </span>
                <span
                  className={`font-mono font-extrabold whitespace-nowrap ${
                    fixedCompliance24h.belowHours > 0
                      ? "text-sky-600 dark:text-sky-400"
                      : "text-[#002b5c] dark:text-slate-200"
                  }`}
                >
                  : {formatNumId(fixedCompliance24h.belowHours, 2)} {language === "en" ? "hrs" : "jam"}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* CARD 6 (Right 7 cols): Data Summary per Zona (24 Jam — FIXED) */}
        <div className="xl:col-span-7 rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/50 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-7 h-7 rounded-lg bg-[#1f6fb5]/12 text-[#1f6fb5] dark:text-sky-400 border border-[#acd3ff] dark:border-sky-800/50 flex items-center justify-center shrink-0">
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                </svg>
              </span>
              <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                {language === "en" ? "Zone Data Summary (24 Hours)" : "Data Summary per Zona (24 Jam)"}
              </h3>
            </div>
            <span className="px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-[#e8f3ff] dark:bg-slate-800 text-[#1f6fb5] dark:text-sky-300 border border-[#acd3ff] dark:border-slate-700 shrink-0">
              {language === "en" ? "Fixed 24h" : "Fixed 24 Jam"}
            </span>
          </div>

          <div className="p-3.5 flex-1 flex flex-col justify-center">
            <div className="overflow-x-auto scrollbar-thin">
              <table className="w-full min-w-[540px] text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[#acd3ff]/50 dark:border-slate-800 text-[11px] font-bold text-[#47729f] dark:text-slate-400">
                    <th className="py-2 px-2.5">{language === "en" ? "Zone / Sensor" : "Zona/Sensor"}</th>
                    <th className="py-2 px-2.5">{language === "en" ? "Parameter" : "Parameter"}</th>
                    <th className="py-2 px-2 text-center">Min</th>
                    <th className="py-2 px-2.5 text-center bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 rounded-t-md">
                      {language === "en" ? "Average" : "Rata-rata"}
                    </th>
                    <th className="py-2 px-2 text-center">{language === "en" ? "Max" : "Maks"}</th>
                    <th className="py-2 px-2.5 text-center">{language === "en" ? "Compliance" : "Kepatuhan"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {fixedZoneSummary24h.length > 0 ? (
                    fixedZoneSummary24h.map((row) => {
                      const pct = row.compliancePct;
                      const dotColor =
                        pct === null
                          ? "bg-slate-400"
                          : pct >= 95
                            ? "bg-emerald-500"
                            : pct >= 85
                              ? "bg-amber-500"
                              : "bg-rose-500";
                      const badgeCls =
                        pct === null
                          ? "bg-slate-100 dark:bg-slate-800 text-slate-500"
                          : pct >= 95
                            ? "bg-emerald-600 text-white dark:bg-emerald-500/25 dark:text-emerald-300 dark:border dark:border-emerald-500/35"
                            : pct >= 85
                              ? "bg-amber-500 text-white dark:bg-amber-500/25 dark:text-amber-300 dark:border dark:border-amber-500/35"
                              : "bg-rose-600 text-white dark:bg-rose-500/25 dark:text-rose-300 dark:border dark:border-rose-500/35";
                      return (
                        <tr
                          key={row.deviceId}
                          className="hover:bg-[#f8fbff] dark:hover:bg-slate-900/50 transition-colors"
                        >
                          <td className="py-2.5 px-2.5 font-extrabold text-[#002b5c] dark:text-slate-100 whitespace-nowrap">
                            <span className="inline-flex items-center gap-2">
                              <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${dotColor}`} />
                              <span>{row.zoneName}</span>
                            </span>
                          </td>
                          <td className="py-2.5 px-2.5 font-semibold text-[#47729f] dark:text-slate-300 whitespace-nowrap">
                            {language === "en" ? "Temperature (°C)" : "Temperatur (°C)"}
                          </td>
                          <td className="py-2.5 px-2 text-center font-mono font-bold text-[#002b5c] dark:text-slate-200">
                            {row.min !== null ? formatNumId(row.min, 1) : "—"}
                          </td>
                          <td className="py-2.5 px-2.5 text-center font-mono font-extrabold bg-emerald-500/12 text-emerald-700 dark:text-emerald-300">
                            {row.avg !== null ? formatNumId(row.avg, 1) : "—"}
                          </td>
                          <td className="py-2.5 px-2 text-center font-mono font-bold text-[#002b5c] dark:text-slate-200">
                            {row.max !== null ? formatNumId(row.max, 1) : "—"}
                          </td>
                          <td className="py-2.5 px-2.5 text-center">
                            <span className={`inline-block min-w-[74px] px-2.5 py-0.5 rounded-md font-mono font-extrabold text-[11px] ${badgeCls}`}>
                              {pct !== null ? `${formatNumId(pct, 2)} %` : "— %"}
                            </span>
                          </td>
                        </tr>
                      );
                    })
                  ) : (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-xs text-[#47729f] dark:text-slate-400">
                        {loadingFixed24h
                          ? language === "en"
                            ? "Loading 24h zone summary..."
                            : "Memuat ringkasan zona 24 jam..."
                          : language === "en"
                            ? "No 24h sensor records available."
                            : "Belum ada data sensor dalam 24 jam terakhir."}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      {/* ═══════════════════════════════════════════════════════════════════════════
          PRESERVED SECONDARY ANALYTICS: PM226 kWh COMPARISON & HOURLY TELEMETRY LOG
         ═══════════════════════════════════════════════════════════════════════════ */}
      <section
        className={`rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-5 shadow-sm flex flex-col justify-between transition-opacity duration-150 ${
          isKwhLoading ? "opacity-80" : "opacity-100"
        }`}
      >
        <div className="flex flex-col gap-3 mb-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h3 className="text-sm font-bold uppercase tracking-[0.18em] text-[#1f6fb5] dark:text-sky-400">
                  {language === "en"
                    ? "TREND ELECTRICITY CONSUMPTION WH-7 (PM226)"
                    : "TREND KONSUMSI LISTRIK WH-7 (PM226)"}
                </h3>
                <span className="text-xs font-extrabold font-mono text-[#1f6fb5] dark:text-sky-400 bg-sky-500/10 border border-sky-500/20 px-2.5 py-0.5 rounded-lg">
                  Total: {formatKwhNum(kwhTotal)} kWh
                </span>
                {showPrevSeries && (
                  <span className="text-xs font-extrabold font-mono text-amber-600 dark:text-amber-400 bg-amber-500/10 border border-amber-500/20 px-2.5 py-0.5 rounded-lg">
                    {language === "en" ? "Prev Month:" : "Bulan Lalu:"} {formatKwhNum(kwhPrevTotal)} kWh
                  </span>
                )}
                {showPrevSeries && kwhDiffPct !== null && (
                  <span
                    className={`text-[11px] font-bold px-2 py-0.5 rounded-lg border ${
                      Number(kwhDiffPct) > 0
                        ? "bg-rose-500/10 text-rose-500 border-rose-500/20"
                        : "bg-emerald-500/10 text-emerald-500 border-emerald-500/20"
                    }`}
                  >
                    {Number(kwhDiffPct) > 0 ? `+${kwhDiffPct}%` : `${kwhDiffPct}%`}{" "}
                    {language === "en" ? "vs Prev Month" : "vs Bulan Lalu"}
                  </span>
                )}
                {isKwhLoading && (
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-cyan-600 dark:text-cyan-400 bg-cyan-500/10 border border-cyan-500/20 px-2 py-0.5 rounded-lg animate-pulse">
                    <span className="h-1.5 w-1.5 rounded-full bg-cyan-500 animate-ping" />
                    {language === "en" ? "Loading..." : "Memuat..."}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400 dark:text-slate-500 mt-0.5">{kwhSubtitle}</p>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 bg-slate-50 dark:bg-slate-800/60 p-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs">
              <label className="flex items-center gap-1.5 px-2 py-1 rounded cursor-pointer select-none font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-200/50 dark:hover:bg-slate-700/50 transition">
                <input
                  type="checkbox"
                  checked={showPrimarySeries}
                  onChange={(e) => {
                    if (!e.target.checked && !showPrevSeries) return;
                    setShowPrimarySeries(e.target.checked);
                  }}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 h-3.5 w-3.5 cursor-pointer accent-blue-600"
                />
                <span className="flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-blue-500" />
                  {language === "en" ? "Primary Period" : "Periode Utama"}
                </span>
              </label>
              <label className="flex items-center gap-1.5 px-2 py-1 rounded cursor-pointer select-none font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-200/50 dark:hover:bg-slate-700/50 transition">
                <input
                  type="checkbox"
                  checked={showPrevSeries}
                  onChange={(e) => {
                    if (!e.target.checked && !showPrimarySeries) return;
                    setShowPrevSeries(e.target.checked);
                  }}
                  className="rounded border-slate-300 text-slate-600 focus:ring-slate-500 h-3.5 w-3.5 cursor-pointer accent-slate-600"
                />
                <span className="flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full bg-slate-500" />
                  {language === "en" ? "Prev Month" : "Bulan Sebelumnya"}
                </span>
              </label>
            </div>
          </div>

          {/* Filter Row */}
          <div className="flex flex-wrap items-center justify-start sm:justify-end gap-2">
            {(kwhRange === "ytd" || kwhRange === "day" || kwhRange === "month") && (
              <select
                value={kwhSelectedYear}
                onChange={(e) => {
                  const yr = Number(e.target.value);
                  setKwhSelectedYear(yr);
                  setKwhCompareYear(kwhSelectedMonth === 0 ? yr - 1 : yr);
                }}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-bold text-slate-600 dark:text-slate-300 focus:outline-none focus:ring-2 focus:ring-cyan-500 cursor-pointer transition"
              >
                {AVAILABLE_YEARS.map((yr) => (
                  <option key={yr} value={yr}>
                    {yr}
                  </option>
                ))}
              </select>
            )}

            {kwhRange === "hour" && (
              <input
                type="date"
                value={kwhStartDate}
                onChange={(e) => {
                  setKwhStartDate(e.target.value);
                  setKwhEndDate(e.target.value);
                }}
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-bold text-slate-600 dark:text-slate-300 focus:outline-none focus:ring-2 focus:ring-cyan-500 cursor-pointer transition"
              />
            )}

            {kwhRange === "day" && (
              <>
                <select
                  value={kwhSelectedMonth}
                  onChange={(e) => {
                    const mo = Number(e.target.value);
                    setKwhSelectedMonth(mo);
                    setKwhCompareMonth(mo === 0 ? 11 : mo - 1);
                    setKwhCompareYear(mo === 0 ? kwhSelectedYear - 1 : kwhSelectedYear);
                  }}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-bold text-slate-600 dark:text-slate-300 focus:outline-none focus:ring-2 focus:ring-cyan-500 cursor-pointer transition"
                >
                  {monthNames.map((name, idx) => (
                    <option key={idx} value={idx}>
                      {name}
                    </option>
                  ))}
                </select>

                {showPrevSeries && (
                  <div className="flex items-center gap-1.5 bg-amber-500/10 border border-amber-500/20 px-2.5 py-1 rounded-lg">
                    <span className="text-[11px] font-bold text-amber-600 dark:text-amber-400">vs</span>
                    <select
                      value={kwhCompareMonth}
                      onChange={(e) => setKwhCompareMonth(Number(e.target.value))}
                      className="bg-transparent text-xs font-bold text-amber-700 dark:text-amber-300 cursor-pointer outline-none"
                    >
                      {monthNames.map((name, idx) => (
                        <option key={idx} value={idx} className="bg-white dark:bg-slate-800 text-slate-800 dark:text-white">
                          {name}
                        </option>
                      ))}
                    </select>
                    <select
                      value={kwhCompareYear}
                      onChange={(e) => setKwhCompareYear(Number(e.target.value))}
                      className="bg-transparent text-xs font-bold text-amber-700 dark:text-amber-300 cursor-pointer outline-none border-l border-amber-500/30 pl-1.5"
                    >
                      {AVAILABLE_YEARS.map((yr) => (
                        <option key={yr} value={yr} className="bg-white dark:bg-slate-800 text-slate-800 dark:text-white">
                          {yr}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </>
            )}

            {kwhRange === "custom" && (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="date"
                  value={kwhStartDate}
                  onChange={(e) => setKwhStartDate(e.target.value)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-bold text-slate-600 dark:text-slate-300 focus:outline-none focus:ring-2 focus:ring-cyan-500 cursor-pointer transition"
                />
                <span className="text-xs font-bold text-slate-400">s/d</span>
                <input
                  type="date"
                  value={kwhEndDate}
                  onChange={(e) => setKwhEndDate(e.target.value)}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-bold text-slate-600 dark:text-slate-300 focus:outline-none focus:ring-2 focus:ring-cyan-500 cursor-pointer transition"
                />
              </div>
            )}

            <div className="flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 p-0.5 text-xs">
              {kwhRanges.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setKwhRange(item.id)}
                  className={`rounded-md px-3 py-1.5 font-bold transition-all cursor-pointer ${
                    kwhRange === item.id
                      ? "bg-cyan-500 text-white shadow-sm"
                      : "text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="bg-slate-50 dark:bg-slate-950/40 rounded-xl p-4 border border-slate-100 dark:border-slate-800/80 flex-1 min-h-[250px] flex flex-col justify-center">
          <div className="h-[250px] w-full">
            <Bar data={kwhBarData} options={kwhBarOptions} />
          </div>
        </div>
      </section>

      {/* Hourly Historian Table */}
      <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-5 shadow-sm space-y-4 transition-colors duration-300">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#acd3ff]/40 dark:border-slate-800 pb-3">
          <div>
            <h3 className="text-sm sm:text-base font-extrabold text-[#002b5c] dark:text-slate-100 uppercase tracking-wide">
              {t("warehouse7.logTableTitle", "Log Telemetry Per Jam")} ({appliedPeriodLabel})
            </h3>
            <p className="text-xs font-semibold text-[#47729f] dark:text-slate-400 mt-0.5">
              {t("warehouse7.showingRows", "Menampilkan")} {displayedRows.length} {t("warehouse7.ofRows", "dari")}{" "}
              {filteredTableRows.length} {t("warehouse7.rowsUnit", "baris")}
            </p>
          </div>

          {filteredTableRows.length > INITIAL_LOG_LIMIT && (
            <button
              type="button"
              onClick={() => setShowAllLogs((prev) => !prev)}
              className="px-4 py-2 rounded-lg border border-[#acd3ff] dark:border-sky-800 bg-[#e8f3ff] dark:bg-sky-950/40 text-[#1f6fb5] dark:text-sky-300 text-xs sm:text-sm font-bold hover:bg-[#d8ebff] transition cursor-pointer"
            >
              {showAllLogs
                ? t("warehouse7.showLess", "Tampilkan Sebagian")
                : `${t("warehouse7.viewAll", "View All")} (${filteredTableRows.length})`}
            </button>
          )}
        </div>

        <div className="overflow-x-auto scrollbar-thin">
          <table className="w-full min-w-[700px] text-left text-xs sm:text-sm border-collapse">
            <thead>
              <tr className="border-b border-[#acd3ff]/50 dark:border-slate-800 text-xs uppercase tracking-wider text-[#47729f] dark:text-slate-400 font-bold">
                <th className="py-3 px-3">{t("warehouse7.colTime", "Waktu (WIB)")}</th>
                <th className="py-3 px-3">{t("warehouse7.colDevice", "Perangkat")}</th>
                <th className="py-3 px-3">{t("warehouse7.colLocation", "Lokasi")}</th>
                <th className="py-3 px-3">{t("warehouse7.colTemp", "Suhu (°C)")}</th>
                <th className="py-3 px-3">{t("warehouse7.colHumi", "Kelembapan")}</th>
                <th className="py-3 px-3">{t("warehouse7.colBattery", "Baterai")}</th>
                <th className="py-3 px-3">{t("warehouse7.colStatus", "Status")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {displayedRows.length > 0 ? (
                displayedRows.map((row, idx) => {
                  const overMax = row.suhu > maxTemp;
                  const underMin = row.suhu < minTemp;
                  return (
                    <tr key={`${row.deviceId}_${row.t_stamp}_${idx}`} className="hover:bg-slate-50 dark:hover:bg-slate-900/50">
                      <td className="py-2.5 px-3 font-mono font-medium text-[#002b5c] dark:text-slate-300">{row.label}</td>
                      <td className="py-2.5 px-3 font-mono font-bold text-[#1f6fb5] dark:text-sky-400">#{row.deviceId}</td>
                      <td className="py-2.5 px-3 font-medium text-[#002b5c] dark:text-slate-200">{row.locationLabel}</td>
                      <td
                        className={`py-2.5 px-3 font-mono font-bold ${
                          overMax || underMin ? "text-rose-600 dark:text-rose-400" : "text-[#002b5c] dark:text-slate-100"
                        }`}
                      >
                        {formatNumId(row.suhu, 1)} °C
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[#47729f] dark:text-slate-400">
                        {row.humi !== null ? `${formatNumId(row.humi, 1)}%` : "—"}
                      </td>
                      <td
                        className={`py-2.5 px-3 font-mono ${
                          row.baterai !== null && row.baterai < 20
                            ? "text-rose-600 dark:text-rose-400 font-extrabold"
                            : "text-[#47729f] dark:text-slate-400"
                        }`}
                      >
                        {row.baterai !== null ? `${row.baterai}%` : "—"}
                      </td>
                      <td className="py-2.5 px-3">
                        {overMax ? (
                          <span className="px-2.5 py-0.5 rounded bg-rose-500/15 text-rose-700 dark:text-rose-300 font-bold text-xs">
                            {t("warehouse7.critical", "Kritis")} (&gt;{maxTemp}°C)
                          </span>
                        ) : underMin ? (
                          <span className="px-2.5 py-0.5 rounded bg-[#e8f3ff] dark:bg-sky-950/60 text-[#1f6fb5] dark:text-sky-300 font-bold text-xs">
                            {t("warehouse7.critical", "Kritis")} (&lt;{minTemp}°C)
                          </span>
                        ) : (
                          <span className="px-2.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-bold text-xs">
                            {t("warehouse7.statusNormal", "Normal")}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-sm text-[#47729f] dark:text-slate-400">
                    {t("warehouse7.noTableRows", "Belum ada data pada rentang ini.")}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {filteredTableRows.length > INITIAL_LOG_LIMIT && !showAllLogs && (
          <div className="pt-2 flex justify-center">
            <button
              type="button"
              onClick={() => setShowAllLogs(true)}
              className="px-5 py-2 rounded-lg border border-[#acd3ff] dark:border-sky-800 bg-[#f7fbff] dark:bg-slate-900 text-[#1f6fb5] dark:text-sky-300 text-xs sm:text-sm font-bold hover:bg-[#e8f3ff] transition cursor-pointer"
            >
              {t("warehouse7.viewAll", "View All")} ({filteredTableRows.length})
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
