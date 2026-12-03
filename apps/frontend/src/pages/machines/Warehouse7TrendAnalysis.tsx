import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { utils, writeFile } from "xlsx";
import { getJson } from "../../services/api.client";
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
import Warehouse7ChartZoomModal from "../../components/warehouse/Warehouse7ChartZoomModal";

const WH7_AHU_OPTIONS = ["AHU-01", "AHU-02", "AHU-03", "AHU-04", "AHU-05", "AHU-06"];
const MONTH_SHORT_ID = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
const MONTH_SHORT_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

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

function getCurrentWibHour(): number {
  const h = Number(
    new Date().toLocaleString("en-GB", { timeZone: "Asia/Jakarta", hour: "2-digit", hour12: false })
  );
  return Number.isFinite(h) && h >= 0 && h <= 23 ? h : new Date().getHours();
}

function formatNumId(val: number, decimals = 1): string {
  return (Number(val) || 0).toLocaleString("id-ID", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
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

function resolveEffectiveDateRange(filter: AppliedHistoryFilter): {
  qStart: string;
  qEnd: string;
  effectiveInterval: Wh7HistoryInterval;
} {
  const todayStr = getTodayDateStr();
  let qStart = filter.startDate || todayStr;
  let qEnd = filter.endDate || qStart;

  if (filter.period === "1d") {
    qStart = getPastDateStr(1);
    qEnd = todayStr;
  } else if (filter.period === "today") {
    qStart = todayStr;
    qEnd = todayStr;
  } else if (filter.period === "7d") {
    qStart = getPastDateStr(6);
    qEnd = todayStr;
  } else if (filter.period === "1m") {
    qStart = getPastDateStr(29);
    qEnd = todayStr;
  }

  const datesCount = buildDateRangeList(qStart, qEnd).length;
  // Guard very large custom ranges (>31 days) to daily resolution so charting stays responsive
  const effectiveInterval: Wh7HistoryInterval =
    filter.interval === "hour" && datesCount > 31 ? "day" : filter.interval;

  return { qStart, qEnd, effectiveInterval };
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

  // Sensor & AHU sub-selectors on top/middle cards + Full-Screen Zoom Modal state
  const [deviceMode, setDeviceMode] = useState<string>("all");
  const [selectedAhu, setSelectedAhu] = useState<string>("AHU-01");
  const [zoomChart, setZoomChart] = useState<"historical" | "hvac" | "energy_kw" | null>(null);

  // Data states driven by appliedFilter (4 dynamic cards)
  const [trend, setTrend] = useState<Warehouse7TrendPayload | null>(null);
  const [loadingTrend, setLoadingTrend] = useState<boolean>(false);
  const [histEnergyRows, setHistEnergyRows] = useState<ElectricityReportRow[]>([]);
  const [loadingHistEnergy, setLoadingHistEnergy] = useState<boolean>(false);
  const trendReqSeqRef = useRef<number>(0);
  const energyReqSeqRef = useRef<number>(0);

  // ═══════════════════════════════════════════════════════════════════════════
  // 2. INDEPENDENT BOTTOM CARDS DATA (NEVER ALTERED BY PENGATURAN HISTORIS!)
  //    - Card 5: Monthly Cumulative Compliance (1st of current month → today)
  //    - Card 6: Fixed 24-Hour Zone Summary
  // ═══════════════════════════════════════════════════════════════════════════
  const [fixed24hTrend, setFixed24hTrend] = useState<Warehouse7TrendPayload | null>(null);
  const [loadingFixed24h, setLoadingFixed24h] = useState<boolean>(true);
  const [monthlyComplianceTrend, setMonthlyComplianceTrend] = useState<Warehouse7TrendPayload | null>(null);
  const [loadingMonthlyCompliance, setLoadingMonthlyCompliance] = useState<boolean>(true);
  const [monthlyRangeDates, setMonthlyRangeDates] = useState<{ start: string; end: string }>(() => {
    const today = getTodayDateStr();
    return { start: `${today.slice(0, 7)}-01`, end: today };
  });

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

  // ── FETCH A: User-controlled WH-7 Temperature Trend (Cards 1 & 4) ──
  const fetchAppliedTrend = useCallback(async () => {
    const seq = ++trendReqSeqRef.current;
    setLoadingTrend(true);
    try {
      const q = new URLSearchParams({ deviceMode: "all", _t: String(Date.now()) });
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
      if (seq === trendReqSeqRef.current && res?.data) {
        setTrend(res.data);
      }
    } catch {
      // zero dummy fallback
    } finally {
      if (seq === trendReqSeqRef.current) setLoadingTrend(false);
    }
  }, [appliedFilter, refreshNonce]);

  // ── FETCH B: User-controlled PM226 Power (kW) & Energy (kWh) Trend (Cards 3 & 4) ──
  const fetchAppliedEnergy = useCallback(async () => {
    const seq = ++energyReqSeqRef.current;
    setLoadingHistEnergy(true);
    try {
      const { qStart, qEnd, effectiveInterval } = resolveEffectiveDateRange(appliedFilter);
      const gran: "hour" | "day" = effectiveInterval === "day" ? "day" : "hour";

      const params = new URLSearchParams({
        category: "energy",
        factory: "f2",
        tag: "pm226",
        machine: "PM226",
        granularity: gran,
        startDate: qStart,
        endDate: qEnd,
        _t: String(Date.now())
      });

      const res = await getJson<{ data: ElectricityReportRow[] }>(
        `/analytics/electricity/report?${params.toString()}`
      );
      if (seq !== energyReqSeqRef.current) return;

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
      if (seq === energyReqSeqRef.current) setHistEnergyRows([]);
    } finally {
      if (seq === energyReqSeqRef.current) setLoadingHistEnergy(false);
    }
  }, [appliedFilter, refreshNonce]);

  useEffect(() => {
    fetchAppliedTrend();
    fetchAppliedEnergy();
  }, [fetchAppliedTrend, fetchAppliedEnergy]);

  // ── FETCH C: INDEPENDENT BOTTOM CARDS (Monthly Cumulative Compliance + Fixed 24h Zone Summary) ──
  useEffect(() => {
    let active = true;
    const loadIndependentBottomCards = async (initial = false) => {
      if (initial) {
        setLoadingFixed24h(true);
        setLoadingMonthlyCompliance(true);
      }
      const todayStr = getTodayDateStr();
      const monthStartStr = `${todayStr.slice(0, 7)}-01`;
      if (active) {
        setMonthlyRangeDates((prev) =>
          prev.start === monthStartStr && prev.end === todayStr
            ? prev
            : { start: monthStartStr, end: todayStr }
        );
      }

      const [res24h, resMonthly] = await Promise.allSettled([
        getJson<{ success: boolean; data: Warehouse7TrendPayload }>(
          `/warehouse/wh7/trend?filter=1d&deviceMode=all&_t=${Date.now()}`
        ),
        getJson<{ success: boolean; data: Warehouse7TrendPayload }>(
          `/warehouse/wh7/trend?filter=custom&start=${monthStartStr}&end=${todayStr}&deviceMode=all&_t=${Date.now()}`
        )
      ]);

      if (!active) return;

      if (res24h.status === "fulfilled" && res24h.value?.data) {
        setFixed24hTrend(res24h.value.data);
      }
      if (resMonthly.status === "fulfilled" && resMonthly.value?.data) {
        setMonthlyComplianceTrend(resMonthly.value.data);
      }

      if (initial) {
        setLoadingFixed24h(false);
        setLoadingMonthlyCompliance(false);
      }
    };

    void loadIndependentBottomCards(true);
    const iv = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void loadIndependentBottomCards(false);
      }
    }, 60_000);

    return () => {
      active = false;
      window.clearInterval(iv);
    };
  }, []);

  // ═══════════════════════════════════════════════════════════════════════════
  // DERIVED METRICS FOR THE 4 USER-CONTROLLED CARDS
  // ═══════════════════════════════════════════════════════════════════════════
  const minTemp = trend?.limits?.minTemp ?? fixed24hTrend?.limits?.minTemp ?? 24;
  const maxTemp = trend?.limits?.maxTemp ?? fixed24hTrend?.limits?.maxTemp ?? 30;
  const activeFilterKey = `${appliedFilter.period}-${appliedFilter.startDate}-${appliedFilter.endDate}-${appliedFilter.interval}-${refreshNonce}`;

  // Build FULL scaffolded timeline for PM226 Active Power (kW) & Energy (kWh) matching appliedFilter!
  // This ensures switching between Today / 24h / 7d / 30d / Custom & Hourly / 6h / Daily ALWAYS updates
  // the X-axis timeline accurately even when earlier days have no PM226 history in PostgreSQL.
  const { energyPowerPoints, energyCoverageNote } = useMemo<{
    energyPowerPoints: Wh7EnergyPowerPoint[];
    energyCoverageNote: string | null;
  }>(() => {
    const { qStart, qEnd, effectiveInterval } = resolveEffectiveDateRange(appliedFilter);
    const dateList = buildDateRangeList(qStart, qEnd);
    const todayStr = getTodayDateStr();
    const curWibHour = getCurrentWibHour();
    const isShortSpan =
      appliedFilter.period === "1d" ||
      appliedFilter.period === "today" ||
      (appliedFilter.period === "custom" && qStart === qEnd);

    // Index returned PM226 rows cleanly by bucket key
    const rowBuckets = new Map<string, { kwSum: number; kwCount: number; kwhSum: number; kwhCount: number }>();
    let earliestDataDate: string | null = null;
    let earliestDataLabel: string | null = null;

    for (const r of histEnergyRows) {
      const parsed = parseReportRowDateTime(r.date);
      if (!parsed.date) continue;

      let key: string;
      if (effectiveInterval === "day") {
        key = parsed.date;
      } else if (effectiveInterval === "6h") {
        const slotH = parsed.hour !== null ? Math.floor(parsed.hour / 6) * 6 : 0;
        key = `${parsed.date} ${String(slotH).padStart(2, "0")}:00`;
      } else {
        const hr = parsed.hour !== null ? parsed.hour : 0;
        key = `${parsed.date} ${String(hr).padStart(2, "0")}:00`;
      }

      if (!earliestDataDate || parsed.date < earliestDataDate) {
        earliestDataDate = parsed.date;
        earliestDataLabel =
          parsed.hour !== null
            ? `${shortDateDdMm(parsed.date)} ${String(parsed.hour).padStart(2, "0")}:00 WIB`
            : shortDateLabel(parsed.date, language);
      }

      const acc = rowBuckets.get(key) || { kwSum: 0, kwCount: 0, kwhSum: 0, kwhCount: 0 };
      if (r.kw !== null && Number.isFinite(Number(r.kw))) {
        acc.kwSum += Number(r.kw);
        acc.kwCount += 1;
      }
      if (r.kwh !== null && Number.isFinite(Number(r.kwh))) {
        acc.kwhSum += Math.max(0, Number(r.kwh));
        acc.kwhCount += 1;
      }
      rowBuckets.set(key, acc);
    }

    // Build complete ordered timeline slots for the requested timeframe + interval
    const slots: Array<{ key: string; label: string; fullLabel: string }> = [];

    if (effectiveInterval === "day") {
      for (const d of dateList) {
        slots.push({
          key: d,
          label: shortDateDdMm(d),
          fullLabel: shortDateLabel(d, language)
        });
      }
    } else if (effectiveInterval === "6h") {
      if (appliedFilter.period === "1d") {
        const yesterday = getPastDateStr(1);
        const startSlotH = Math.floor(((curWibHour + 1) % 24) / 6) * 6;
        for (let h = startSlotH; h < 24; h += 6) {
          const hm = `${String(h).padStart(2, "0")}:00`;
          slots.push({
            key: `${yesterday} ${hm}`,
            label: `${shortDateDdMm(yesterday)} ${hm}`,
            fullLabel: `${shortDateDdMm(yesterday)} ${hm} WIB`
          });
        }
        for (let h = 0; h <= curWibHour; h += 6) {
          const hm = `${String(h).padStart(2, "0")}:00`;
          slots.push({
            key: `${todayStr} ${hm}`,
            label: `${shortDateDdMm(todayStr)} ${hm}`,
            fullLabel: `${shortDateDdMm(todayStr)} ${hm} WIB`
          });
        }
      } else {
        for (const d of dateList) {
          const dShort = shortDateDdMm(d);
          const maxH = d === todayStr && appliedFilter.period !== "today" ? curWibHour : 18;
          for (let h = 0; h <= maxH; h += 6) {
            const hm = `${String(h).padStart(2, "0")}:00`;
            slots.push({
              key: `${d} ${hm}`,
              label: isShortSpan ? hm : `${dShort} ${hm}`,
              fullLabel: `${dShort} ${hm} WIB`
            });
          }
        }
      }
    } else {
      // Hourly interval
      if (appliedFilter.period === "1d") {
        // Exact 24-hour rolling slots ending at current WIB hour
        const yesterday = getPastDateStr(1);
        for (let offset = 23; offset >= 0; offset--) {
          const targetH = curWibHour - offset;
          const isPrevDay = targetH < 0;
          const h = isPrevDay ? targetH + 24 : targetH;
          const d = isPrevDay ? yesterday : todayStr;
          const hm = `${String(h).padStart(2, "0")}:00`;
          slots.push({
            key: `${d} ${hm}`,
            label: hm,
            fullLabel: `${shortDateDdMm(d)} ${hm} WIB`
          });
        }
      } else if (appliedFilter.period === "today") {
        // Fixed 00:00 – 23:00 today
        const dShort = shortDateDdMm(todayStr);
        for (let h = 0; h < 24; h++) {
          const hm = `${String(h).padStart(2, "0")}:00`;
          slots.push({
            key: `${todayStr} ${hm}`,
            label: hm,
            fullLabel: `${dShort} ${hm} WIB`
          });
        }
      } else {
        // Multi-day (7d / 1m / custom) hourly timeline across full date range
        for (const d of dateList) {
          const dShort = shortDateDdMm(d);
          const maxH = d === todayStr ? curWibHour : 23;
          for (let h = 0; h <= maxH; h++) {
            const hm = `${String(h).padStart(2, "0")}:00`;
            slots.push({
              key: `${d} ${hm}`,
              label: isShortSpan ? hm : `${dShort} ${hm}`,
              fullLabel: `${dShort} ${hm} WIB`
            });
          }
        }
      }
    }

    const mapped: Wh7EnergyPowerPoint[] = slots.map((s) => {
      const agg = rowBuckets.get(s.key);
      if (!agg) {
        return { label: s.label, fullLabel: s.fullLabel, kw: null, kwh: null };
      }
      return {
        label: s.label,
        fullLabel: s.fullLabel,
        kw: agg.kwCount > 0 ? Number((agg.kwSum / agg.kwCount).toFixed(2)) : null,
        kwh: agg.kwhCount > 0 ? Number(agg.kwhSum.toFixed(2)) : null
      };
    });

    // Show an informative coverage note if PM226 history starts later than the requested start date
    let coverageNote: string | null = null;
    if (earliestDataDate && earliestDataLabel && earliestDataDate > qStart) {
      coverageNote =
        language === "en"
          ? `Note: PM226 records in this range begin on ${earliestDataLabel}`
          : `Info: Data PM226 pada rentang ini mulai tercatat ${earliestDataLabel}`;
    }

    return { energyPowerPoints: mapped, energyCoverageNote: coverageNote };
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

  // Card 4: Statistik Periode (Strictly follows appliedFilter! Temperature only — no RH sensors in WH-7)
  const periodStats = useMemo(() => {
    const temps: number[] = [];
    for (const dev of trend?.devices || []) {
      if (deviceMode !== "all" && dev.deviceId !== deviceMode) continue;
      for (const pt of dev.points) {
        if (Number.isFinite(pt.suhu)) temps.push(pt.suhu);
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
      kw: calc(kws),
      totalKwh: hasKwh ? Number(totalKwh.toFixed(1)) : null
    };
  }, [trend?.devices, deviceMode, histEnergyRows]);

  // ═══════════════════════════════════════════════════════════════════════════
  // DERIVED METRICS FOR THE 2 BOTTOM CARDS (INDEPENDENT OF PENGATURAN HISTORIS)
  // ═══════════════════════════════════════════════════════════════════════════
  const fixedMinTemp = fixed24hTrend?.limits?.minTemp ?? minTemp;
  const fixedMaxTemp = fixed24hTrend?.limits?.maxTemp ?? maxTemp;
  const monthMinTemp = monthlyComplianceTrend?.limits?.minTemp ?? fixedMinTemp;
  const monthMaxTemp = monthlyComplianceTrend?.limits?.maxTemp ?? fixedMaxTemp;

  // Compact monthly cumulative range label (e.g. "01–03 Des 2026" or "01 Des 2026")
  const monthlyComplianceBadge = useMemo(() => {
    const startParts = monthlyRangeDates.start.split("-");
    const endParts = monthlyRangeDates.end.split("-");
    if (startParts.length !== 3 || endParts.length !== 3) return monthlyRangeDates.start;
    const mArr = language === "en" ? MONTH_SHORT_EN : MONTH_SHORT_ID;
    const mName = mArr[Math.max(0, Math.min(11, Number(endParts[1]) - 1))] || endParts[1];
    if (monthlyRangeDates.start === monthlyRangeDates.end) {
      return `${endParts[2]} ${mName} ${endParts[0]}`;
    }
    return `${startParts[2]}–${endParts[2]} ${mName} ${endParts[0]}`;
  }, [monthlyRangeDates, language]);

  // Card 5: Rekap Kepatuhan Temperatur (Akumulasi Bulanan sejak Tgl 1 bulan berjalan)
  const monthlyCompliance = useMemo(() => {
    const devices = monthlyComplianceTrend?.devices || [];
    const totalHours = monthlyComplianceTrend?.timestamps?.length ?? 0;

    let totalReadings = 0;
    let withinCount = 0;
    let aboveCount = 0;
    let belowCount = 0;

    for (const d of devices) {
      for (const pt of d.points) {
        if (!Number.isFinite(pt.suhu)) continue;
        totalReadings += 1;
        if (pt.suhu > monthMaxTemp) aboveCount += 1;
        else if (pt.suhu < monthMinTemp) belowCount += 1;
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
  }, [monthlyComplianceTrend, monthMinTemp, monthMaxTemp]);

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

  // Sensor selector options & Excel export rows (driven by appliedFilter)
  const deviceOptions = useMemo(() => {
    return (trend?.devices || []).map((d) => ({
      deviceId: d.deviceId,
      label: cleanSensorShortName(d.deviceLabel || d.deviceId)
    }));
  }, [trend?.devices]);

  const filteredExportRows = useMemo(() => {
    const rows = trend?.hourlyRows || [];
    if (deviceMode === "all") return rows;
    return rows.filter((r) => r.deviceId === deviceMode);
  }, [trend?.hourlyRows, deviceMode]);

  const handleExportExcel = () => {
    const rows = filteredExportRows.map((r) => ({
      [t("warehouse7.colTime", "Waktu (WIB)")]: r.label,
      [t("warehouse7.colDevice", "Perangkat")]: r.deviceId,
      [t("warehouse7.colLocation", "Lokasi")]: r.locationLabel,
      [t("warehouse7.colTemp", "Suhu (°C)")]: r.suhu,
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
          {/* CARD 1: Historical Trend – Temperatur (Follows Pengaturan Historis) */}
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
                        ? "Historical Trend – Temperature"
                        : "Historical Trend – Temperatur"}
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
                <button
                  type="button"
                  onClick={() => setZoomChart("historical")}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold text-amber-600 dark:text-amber-400 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/25 transition cursor-pointer"
                  title={language === "en" ? "Expand Chart" : "Perbesar Grafik"}
                >
                  <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15M20.25 3.75h-4.5m4.5 0v4.5m0-4.5L15 9m5.25 11.25h-4.5m4.5 0v-4.5m0 4.5L15 15" />
                  </svg>
                  <span>{language === "en" ? "Expand" : "Perbesar"}</span>
                </button>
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
                  <button
                    type="button"
                    onClick={() => setZoomChart("hvac")}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold text-amber-600 dark:text-amber-400 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/25 transition cursor-pointer"
                    title={language === "en" ? "Expand Chart" : "Perbesar Grafik"}
                  >
                    <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15M20.25 3.75h-4.5m4.5 0v4.5m0-4.5L15 9m5.25 11.25h-4.5m4.5 0v-4.5m0 4.5L15 15" />
                    </svg>
                    <span>{language === "en" ? "Expand" : "Perbesar"}</span>
                  </button>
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

                <div className="flex items-center gap-1.5 shrink-0">
                  {loadingHistEnergy && (
                    <span className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 animate-pulse">
                      ...
                    </span>
                  )}
                  <span className="text-[10.5px] font-mono font-bold px-2 py-0.5 rounded-md bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25">
                    PM226
                  </span>
                  <button
                    type="button"
                    onClick={() => setZoomChart("energy_kw")}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold text-amber-600 dark:text-amber-400 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/25 transition cursor-pointer"
                    title={language === "en" ? "Expand Chart" : "Perbesar Grafik"}
                  >
                    <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15M20.25 3.75h-4.5m4.5 0v4.5m0-4.5L15 9m5.25 11.25h-4.5m4.5 0v-4.5m0 4.5L15 15" />
                    </svg>
                    <span>{language === "en" ? "Expand" : "Perbesar"}</span>
                  </button>
                </div>
              </div>

              <div className="p-3.5 flex-1 flex flex-col justify-center">
                <Warehouse7EnergyPowerChart
                  points={energyPowerPoints}
                  chartKey={activeFilterKey}
                  coverageNote={energyCoverageNote}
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
              <span
                title={appliedPeriodLabel}
                className="max-w-[120px] truncate px-2 py-0.5 rounded-md text-[10px] font-bold bg-[#e8f3ff] dark:bg-sky-950/50 text-[#1f6fb5] dark:text-sky-300 border border-[#acd3ff] dark:border-sky-800/60 shrink-0"
              >
                {appliedPeriodLabel}
              </span>
            </div>

            <div className="p-2.5 sm:p-3 flex-1 flex flex-col">
              <div className="overflow-x-auto scrollbar-thin flex-1 flex flex-col">
                <table className="w-full h-full flex-1 min-w-[260px] text-xs sm:text-[13px] border-collapse">
                  <thead className="h-10">
                    <tr className="h-10 border-b border-[#acd3ff]/50 dark:border-slate-800 text-[11px] sm:text-xs font-bold text-[#47729f] dark:text-slate-400">
                      <th className="py-2.5 px-2.5 text-left">{language === "en" ? "Parameter" : "Parameter"}</th>
                      <th className="py-2.5 px-2 text-center">Min</th>
                      <th className="py-2.5 px-2.5 text-center bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 rounded-t-lg">
                        {language === "en" ? "Avg" : "Rata-rata"}
                      </th>
                      <th className="py-2.5 px-2 text-center">{language === "en" ? "Max" : "Maks"}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    <tr className="h-1/3">
                      <td className="py-4 px-2.5 font-bold text-[#002b5c] dark:text-slate-200 whitespace-nowrap">
                        {language === "en" ? "Temp (°C)" : "Temperatur (°C)"}
                      </td>
                      <td className="py-4 px-2 text-center font-mono text-[13px] sm:text-sm font-bold text-[#002b5c] dark:text-slate-200">
                        {periodStats.temp.min !== null ? formatNumId(periodStats.temp.min, 1) : "—"}
                      </td>
                      <td className="py-4 px-2.5 text-center font-mono text-[13px] sm:text-sm font-extrabold bg-emerald-500/12 text-emerald-700 dark:text-emerald-300">
                        {periodStats.temp.avg !== null ? formatNumId(periodStats.temp.avg, 1) : "—"}
                      </td>
                      <td className="py-4 px-2 text-center font-mono text-[13px] sm:text-sm font-bold text-[#002b5c] dark:text-slate-200">
                        {periodStats.temp.max !== null ? formatNumId(periodStats.temp.max, 1) : "—"}
                      </td>
                    </tr>

                    <tr className="h-1/3 bg-[#f8fbff]/70 dark:bg-slate-900/35">
                      <td className="py-4 px-2.5 font-bold text-[#002b5c] dark:text-slate-200 whitespace-nowrap">
                        {language === "en" ? "Active Power (kW)" : "Daya Aktif (kW)"}
                      </td>
                      <td className="py-4 px-2 text-center font-mono text-[13px] sm:text-sm font-bold text-[#002b5c] dark:text-slate-200">
                        {periodStats.kw.min !== null ? formatNumId(periodStats.kw.min, 1) : "—"}
                      </td>
                      <td className="py-4 px-2.5 text-center font-mono text-[13px] sm:text-sm font-extrabold bg-emerald-500/12 text-emerald-700 dark:text-emerald-300">
                        {periodStats.kw.avg !== null ? formatNumId(periodStats.kw.avg, 1) : "—"}
                      </td>
                      <td className="py-4 px-2 text-center font-mono text-[13px] sm:text-sm font-bold text-[#002b5c] dark:text-slate-200">
                        {periodStats.kw.max !== null ? formatNumId(periodStats.kw.max, 1) : "—"}
                      </td>
                    </tr>

                    <tr className="h-1/3">
                      <td className="py-4 px-2.5 font-bold text-[#002b5c] dark:text-slate-200 whitespace-nowrap">
                        {language === "en" ? "Energy (kWh)" : "Energi (kWh)"}
                      </td>
                      <td className="py-4 px-2 text-center font-mono text-[13px] sm:text-sm font-bold text-slate-400">-</td>
                      <td className="py-4 px-2.5 text-center font-mono text-[13px] sm:text-sm font-extrabold bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 rounded-b-lg">
                        {periodStats.totalKwh !== null ? formatNumId(periodStats.totalKwh, 1) : "—"}
                      </td>
                      <td className="py-4 px-2 text-center font-mono text-[13px] sm:text-sm font-bold text-slate-400">-</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ═══════════════════════════════════════════════════════════════════════════
          BOTTOM ROW — INDEPENDENT SUMMARY CARDS (Monthly Cumulative + Fixed 24h)
         ═══════════════════════════════════════════════════════════════════════════ */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* CARD 5 (Left 5 cols): Rekap Kepatuhan Temperatur (Akumulasi Bulanan sejak Tgl 1) */}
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
                  ? "Temperature Compliance (Monthly)"
                  : "Rekap Kepatuhan Temperatur (Bulanan)"}
              </h3>
            </div>
            <span
              title={
                language === "en"
                  ? "Accumulates continuously from the 1st of the current month and resets automatically every month."
                  : "Akumulasi berjalan mulai tanggal 1 bulan ini dan otomatis reset setiap awal bulan berikutnya."
              }
              className="px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-[#e8f3ff] dark:bg-slate-800 text-[#1f6fb5] dark:text-sky-300 border border-[#acd3ff] dark:border-slate-700 shrink-0"
            >
              {monthlyComplianceBadge}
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
                  monthlyCompliance.compliancePct === null
                    ? "text-slate-400"
                    : monthlyCompliance.compliancePct >= 95
                      ? "text-emerald-600 dark:text-emerald-400"
                      : monthlyCompliance.compliancePct >= 85
                        ? "text-amber-600 dark:text-amber-400"
                        : "text-rose-600 dark:text-rose-400"
                }`}
              >
                {loadingMonthlyCompliance && !monthlyCompliance.hasData
                  ? "—"
                  : monthlyCompliance.compliancePct !== null
                    ? `${formatNumId(monthlyCompliance.compliancePct, 2)} %`
                    : "— %"}
              </div>
              <div className="mt-2.5 text-[11px] font-bold text-[#47729f] dark:text-slate-400 font-mono">
                (SOP : {monthMinTemp} – {monthMaxTemp} °C)
              </div>
            </div>

            {/* Right Duration Breakdown Box */}
            <div className="sm:col-span-7 rounded-xl border border-[#acd3ff]/70 dark:border-slate-800 bg-[#f8fbff] dark:bg-slate-900/70 p-3.5 flex flex-col justify-center space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#acd3ff]/40 dark:border-slate-800">
                <span className="font-semibold text-[#47729f] dark:text-slate-300">
                  {language === "en" ? "Total Monitoring Time" : "Total Waktu Monitoring"}
                </span>
                <span className="font-mono font-extrabold text-[#002b5c] dark:text-slate-100 whitespace-nowrap">
                  : {formatNumId(monthlyCompliance.totalHours, 2)} {language === "en" ? "hrs" : "jam"}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#47729f] dark:text-slate-300">
                  {language === "en" ? "Time Within Limits" : "Waktu dalam Batas"}
                </span>
                <span className="font-mono font-extrabold text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                  : {formatNumId(monthlyCompliance.withinHours, 2)} {language === "en" ? "hrs" : "jam"}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#47729f] dark:text-slate-300">
                  {language === "en" ? `Time Above ${monthMaxTemp} °C` : `Waktu di Atas ${monthMaxTemp} °C`}
                </span>
                <span
                  className={`font-mono font-extrabold whitespace-nowrap ${
                    monthlyCompliance.aboveHours > 0
                      ? "text-rose-600 dark:text-rose-400"
                      : "text-[#002b5c] dark:text-slate-200"
                  }`}
                >
                  : {formatNumId(monthlyCompliance.aboveHours, 2)} {language === "en" ? "hrs" : "jam"}
                </span>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#47729f] dark:text-slate-300">
                  {language === "en" ? `Time Below ${monthMinTemp} °C` : `Waktu di Bawah ${monthMinTemp} °C`}
                </span>
                <span
                  className={`font-mono font-extrabold whitespace-nowrap ${
                    monthlyCompliance.belowHours > 0
                      ? "text-sky-600 dark:text-sky-400"
                      : "text-[#002b5c] dark:text-slate-200"
                  }`}
                >
                  : {formatNumId(monthlyCompliance.belowHours, 2)} {language === "en" ? "hrs" : "jam"}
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

      {/* ═══════════ FULL-SCREEN ZOOM MODAL FOR ALL WH-7 TREND CHARTS ═══════════ */}
      <Warehouse7ChartZoomModal
        open={zoomChart !== null}
        onClose={() => setZoomChart(null)}
        title={
          zoomChart === "historical"
            ? language === "en"
              ? "Historical Trend — Temperature (WH-7)"
              : "Historical Trend — Temperatur (WH-7)"
            : zoomChart === "hvac"
              ? language === "en"
                ? `HVAC Performance Trend — ${selectedAhu}`
                : `Trend Performa HVAC — ${selectedAhu}`
              : language === "en"
                ? "Energy Consumption Trend (HVAC) — Active Power (kW)"
                : "Trend Konsumsi Energi (HVAC) — Daya Aktif (kW)"
        }
        badge={
          zoomChart === "hvac"
            ? selectedAhu
            : zoomChart === "energy_kw"
              ? "PM226 · F2 WH-7"
              : "WH-7"
        }
        rangeLabel={`${language === "en" ? "Period" : "Periode"}: ${appliedPeriodLabel}`}
        metaText={
          zoomChart === "historical"
            ? `• SOP ${minTemp}–${maxTemp} °C • Interval: ${
                appliedFilter.interval === "day"
                  ? language === "en"
                    ? "Daily"
                    : "Per Hari"
                  : appliedFilter.interval === "6h"
                    ? language === "en"
                      ? "6 Hours"
                      : "Per 6 Jam"
                    : language === "en"
                      ? "Hourly"
                      : "Per Jam"
              }`
            : zoomChart === "energy_kw"
              ? `• Total: ${periodStats.totalKwh !== null ? `${formatNumId(periodStats.totalKwh, 1)} kWh` : "—"}`
              : `• ${language === "en" ? "PLC Integration Pending" : "Integrasi PLC AHU"}`
        }
        headerExtra={
          zoomChart === "historical" ? (
            <select
              value={deviceMode}
              onChange={(e) => setDeviceMode(e.target.value)}
              className="rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs font-bold text-[#002b5c] dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-[#1f6fb5] cursor-pointer"
            >
              <option value="all">{language === "en" ? "All Sensors" : "Semua Sensor"}</option>
              {deviceOptions.map((opt) => (
                <option key={opt.deviceId} value={opt.deviceId}>
                  {opt.label}
                </option>
              ))}
            </select>
          ) : zoomChart === "hvac" ? (
            <select
              value={selectedAhu}
              onChange={(e) => setSelectedAhu(e.target.value)}
              className="rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs font-bold text-[#002b5c] dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-[#1f6fb5] cursor-pointer"
            >
              {WH7_AHU_OPTIONS.map((ahu) => (
                <option key={ahu} value={ahu}>
                  {ahu}
                </option>
              ))}
            </select>
          ) : undefined
        }
        language={language}
      >
        {zoomChart === "historical" && (
          <Warehouse7HistoricalTrendChart
            trend={trend}
            interval={appliedFilter.interval}
            deviceMode={deviceMode}
            isDark={isDark}
            minTemp={minTemp}
            maxTemp={maxTemp}
            language={language}
            fillHeight
          />
        )}
        {zoomChart === "hvac" && (
          <Warehouse7HvacPerformanceChart
            xLabels={hvacSyncLabels}
            selectedAhu={selectedAhu}
            isDark={isDark}
            language={language}
            fillHeight
          />
        )}
        {zoomChart === "energy_kw" && (
          <Warehouse7EnergyPowerChart
            points={energyPowerPoints}
            chartKey={activeFilterKey}
            coverageNote={energyCoverageNote}
            isDark={isDark}
            loading={loadingHistEnergy}
            language={language}
            fillHeight
          />
        )}
      </Warehouse7ChartZoomModal>
    </div>
  );
}
