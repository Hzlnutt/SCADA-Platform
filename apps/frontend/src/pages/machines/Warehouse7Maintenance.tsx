import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Doughnut, Line } from "react-chartjs-2";
import type { ChartOptions, ScriptableContext } from "chart.js";
import "../../components/warehouse/chartjs_bridge";
import { getJson, patchJson } from "../../services/api.client";
import { useSystemStore } from "../../store/system.store";
import { useTranslation } from "../../i18n/useTranslation";
import Warehouse7ChartZoomModal from "../../components/warehouse/Warehouse7ChartZoomModal";
import type {
  Wh7PmActivity,
  Wh7PmOverviewPayload,
  Wh7PmScopeKey
} from "../../types/warehouse7Pm";

const MONTH_ID = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agt", "Sep", "Okt", "Nov", "Des"];

function formatIsoDateId(iso: string | null): string {
  if (!iso) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  const yr = m[1];
  const moIdx = Math.max(0, Math.min(11, Number(m[2]) - 1));
  const dy = m[3];
  return `${dy} ${MONTH_ID[moIdx]} ${yr}`;
}

function addMonthsPreview(iso: string, months: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return "—";
  const yr = Number(m[1]);
  const mo = Number(m[2]);
  const dy = Number(m[3]);
  const total = yr * 12 + (mo - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const maxD = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  const nd = Math.min(dy, maxD);
  return `${ny}-${String(nm).padStart(2, "0")}-${String(nd).padStart(2, "0")}`;
}

function formatCountdown(days: number | null, isEn: boolean): string {
  if (days === null) return "—";
  if (days < 0) {
    const abs = Math.abs(days);
    return isEn ? `${abs}d overdue` : `Terlambat ${abs} hari`;
  }
  if (days === 0) return isEn ? "Due today" : "Jatuh tempo hari ini";
  return isEn ? `In ${days} days` : `${days} hari lagi`;
}

/** Crisp inline SVG icon per PM activity row */
function ActivityIcon({ code }: { code: string }) {
  switch (code) {
    case "cleaning_outdoor":
      return (
        <div className="w-8 h-8 rounded-lg bg-sky-500/10 border border-sky-500/25 text-[#1f6fb5] dark:text-sky-400 flex items-center justify-center shrink-0">
          <svg className="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
            <rect x="3" y="5" width="18" height="14" rx="2" />
            <circle cx="9.5" cy="12" r="3.5" />
            <path d="M9.5 8.5v7M6 12h7M15.5 9h3M15.5 12h3M15.5 15h3" strokeLinecap="round" />
          </svg>
        </div>
      );
    case "cleaning_indoor":
      return (
        <div className="w-8 h-8 rounded-lg bg-cyan-500/10 border border-cyan-500/25 text-cyan-600 dark:text-cyan-400 flex items-center justify-center shrink-0">
          <svg className="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
            <rect x="2.5" y="6" width="19" height="8.5" rx="2" />
            <path d="M6 11.5h12M7.5 17.5c.8 1.2 1.8 1.2 2.5 0M14 17.5c.8 1.2 1.8 1.2 2.5 0" strokeLinecap="round" />
          </svg>
        </div>
      );
    case "kompressor_tekanan":
      return (
        <div className="w-8 h-8 rounded-lg bg-indigo-500/10 border border-indigo-500/25 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
          <svg className="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
            <rect x="4" y="8" width="16" height="9" rx="4" />
            <path d="M8 8V5h8v3M7 17v2M17 17v2M12 12.5h.01" strokeLinecap="round" />
          </svg>
        </div>
      );
    case "kompressor_ampere":
      return (
        <div className="w-8 h-8 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
          <svg className="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
            <circle cx="12" cy="12" r="8.5" />
            <path d="M12 12l3.5-3.5M12 6.5v1.5M6.5 12H8M16 12h1.5" strokeLinecap="round" />
          </svg>
        </div>
      );
    case "blower_ahu":
      return (
        <div className="w-8 h-8 rounded-lg bg-teal-500/10 border border-teal-500/25 text-teal-600 dark:text-teal-400 flex items-center justify-center shrink-0">
          <svg className="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
            <circle cx="12" cy="12" r="8.5" />
            <circle cx="12" cy="12" r="2.2" />
            <path d="M12 9.8V4.5M14.2 12h5.3M12 14.2v5.3M9.8 12H4.5" strokeLinecap="round" />
          </svg>
        </div>
      );
    default:
      return (
        <div className="w-8 h-8 rounded-lg bg-amber-500/10 border border-amber-500/25 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
          <svg className="w-4.5 h-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9">
            <path d="M5 7h11l3 3-3 3H9l-1.5 6H5l1.5-6H5a2 2 0 01-2-2V9a2 2 0 012-2z" strokeLinejoin="round" />
            <path d="M19 6l2-1.5M19 10h2.5M19 14l2 1.5" strokeLinecap="round" />
          </svg>
        </div>
      );
  }
}

/** Crisp vector industrial illustration for each of the 4 Equipment Scope cards */
function EquipmentIllustration({ scope }: { scope: Wh7PmScopeKey }) {
  if (scope === "outdoor") {
    return (
      <svg className="w-12 h-12 text-[#1f6fb5] dark:text-sky-400" viewBox="0 0 64 64" fill="none">
        <rect x="6" y="12" width="52" height="38" rx="5" fill="currentColor" fillOpacity="0.1" stroke="currentColor" strokeWidth="2.4" />
        <circle cx="24" cy="31" r="12" stroke="currentColor" strokeWidth="2.2" />
        <circle cx="24" cy="31" r="3.2" fill="currentColor" />
        <path d="M24 21v6M24 35v6M14 31h6M28 31h6" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
        <rect x="42" y="20" width="11" height="4" rx="1.5" fill="currentColor" fillOpacity="0.55" />
        <rect x="42" y="28" width="11" height="4" rx="1.5" fill="currentColor" fillOpacity="0.4" />
        <rect x="42" y="36" width="11" height="4" rx="1.5" fill="currentColor" fillOpacity="0.4" />
        <path d="M14 50v4M50 50v4" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
      </svg>
    );
  }
  if (scope === "indoor") {
    return (
      <svg className="w-12 h-12 text-cyan-600 dark:text-cyan-400" viewBox="0 0 64 64" fill="none">
        <rect x="6" y="14" width="52" height="24" rx="5" fill="currentColor" fillOpacity="0.1" stroke="currentColor" strokeWidth="2.4" />
        <path d="M14 30h36" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
        <circle cx="48" cy="22" r="2.2" fill="#10b981" />
        <path d="M18 44c2 4 5 4 7 0M30 44c2 4 5 4 7 0M42 44c2 4 5 4 7 0" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
      </svg>
    );
  }
  if (scope === "compressor") {
    return (
      <svg className="w-12 h-12 text-indigo-600 dark:text-indigo-400" viewBox="0 0 64 64" fill="none">
        <rect x="10" y="24" width="44" height="22" rx="11" fill="currentColor" fillOpacity="0.12" stroke="currentColor" strokeWidth="2.4" />
        <rect x="22" y="13" width="20" height="11" rx="3" stroke="currentColor" strokeWidth="2.2" />
        <circle cx="32" cy="18.5" r="2.6" fill="currentColor" />
        <path d="M18 46v6M46 46v6M14 52h10M40 52h10" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
        <circle cx="45" cy="35" r="4" stroke="currentColor" strokeWidth="2" />
      </svg>
    );
  }
  return (
    <svg className="w-12 h-12 text-amber-600 dark:text-amber-400" viewBox="0 0 64 64" fill="none">
      <rect x="14" y="8" width="36" height="48" rx="4" fill="currentColor" fillOpacity="0.1" stroke="currentColor" strokeWidth="2.4" />
      <path d="M34 22l-7 11h6l-3 10 9-12h-6l1-9z" fill="currentColor" />
      <circle cx="22" cy="15" r="2" fill="#10b981" />
      <circle cx="28" cy="15" r="2" fill="#f59e0b" />
      <path d="M44 26v12" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  );
}

export default function Warehouse7Maintenance() {
  const navigate = useNavigate();
  const { language } = useTranslation();
  const isEn = language === "en";
  const theme = useSystemStore((s) => s.theme);
  const isDark = theme === "dark";

  const [overview, setOverview] = useState<Wh7PmOverviewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [trendModalOpen, setTrendModalOpen] = useState(false);

  // Optional Schedule Adjust Modal (Unit Head HVAC / Admin / Senior Unit Head)
  const [editingActivity, setEditingActivity] = useState<Wh7PmActivity | null>(null);
  const [editLastDate, setEditLastDate] = useState("");
  const [editInterval, setEditInterval] = useState(1);
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const fetchOverview = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    try {
      const res = await getJson<{ success: boolean; data: Wh7PmOverviewPayload }>(
        `/warehouse/wh7/pm/overview?_t=${Date.now()}`
      );
      if (res?.data) {
        setOverview(res.data);
        setError(null);
      }
    } catch (err: any) {
      const raw = String(err?.message || "");
      const friendly = /<html|502 Bad Gateway|503 Service|504 Gateway/i.test(raw)
        ? isEn
          ? "Backend server is temporarily unavailable (502 Bad Gateway). Please retry in a moment."
          : "Server backend sedang tidak merespons (502 Bad Gateway). Silakan muat ulang beberapa saat lagi."
        : raw || "Gagal memuat data Preventive Maintenance WH-7.";
      setError(friendly);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchOverview();
    const iv = setInterval(() => fetchOverview(false), 30000);
    return () => clearInterval(iv);
  }, [fetchOverview]);

  const openTaskPage = (activityCode?: string, tab?: "submit" | "pending") => {
    const qs = new URLSearchParams();
    if (activityCode) qs.set("activity", activityCode);
    if (tab) qs.set("tab", tab);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    navigate(`/machines/hvac-warehouse/hvac-wh-7/tasks${suffix}`);
  };

  const openEditScheduleModal = (act: Wh7PmActivity) => {
    setEditingActivity(act);
    setEditLastDate(act.lastCompletedDate || overview?.todayIso || new Date().toISOString().slice(0, 10));
    setEditInterval(act.intervalMonths);
  };

  const handleSaveSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingActivity || !editLastDate) return;
    setSavingSchedule(true);
    try {
      const res = await patchJson<{ success: boolean; message?: string }>(
        `/warehouse/wh7/pm/activities/${encodeURIComponent(editingActivity.code)}/schedule`,
        {
          lastCompletedDate: editLastDate,
          intervalMonths: editInterval
        }
      );
      setEditingActivity(null);
      setToastMsg(
        res?.message ||
          (isEn ? "PM schedule updated successfully." : "Jadwal PM berhasil diperbarui.")
      );
      setTimeout(() => setToastMsg(null), 4500);
      await fetchOverview(false);
    } catch (err: any) {
      alert(err?.message || "Gagal memperbarui jadwal PM.");
    } finally {
      setSavingSchedule(false);
    }
  };

  const summary = overview?.summary;
  const activities = overview?.activities || [];
  const trend6Months = overview?.trend6Months || [];
  const equipmentScope = overview?.equipmentScope || [];
  const upcomingSchedule = overview?.upcomingSchedule || [];
  const canApprove = Boolean(overview?.permissions?.canApprove);

  // Chart 1: Status PM per Kategori (Doughnut)
  const doughnutData = useMemo(() => {
    const done = summary?.completedActivities ?? 0;
    const inProg = summary?.inProgressActivities ?? 0;
    const late = summary?.overdueActivities ?? 0;
    const hasAny = done + inProg + late > 0;
    return {
      labels: [
        isEn ? "Completed" : "Selesai",
        isEn ? "In Progress" : "Dalam Proses",
        isEn ? "Overdue" : "Terlambat"
      ],
      datasets: [
        {
          data: hasAny ? [done, inProg, late] : [1, 0, 0],
          backgroundColor: ["#16a34a", "#f59e0b", "#ef4444"],
          hoverBackgroundColor: ["#22c55e", "#fbbf24", "#f87171"],
          borderColor: isDark ? "#020617" : "#ffffff",
          borderWidth: 2.5
        }
      ]
    };
  }, [summary, isDark, isEn]);

  const doughnutOptions = useMemo<ChartOptions<"doughnut">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      cutout: "66%",
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: isDark ? "rgba(15, 23, 42, 0.96)" : "rgba(255, 255, 255, 0.98)",
          titleColor: isDark ? "#f8fafc" : "#002b5c",
          bodyColor: isDark ? "#e2e8f0" : "#334155",
          borderColor: isDark ? "rgba(56, 189, 248, 0.35)" : "rgba(31, 111, 181, 0.25)",
          borderWidth: 1.2,
          padding: 9
        }
      }
    }),
    [isDark]
  );

  // Chart 2: Tren Kepatuhan PM (6 Bulan Terakhir)
  const trendData = useMemo(
    () => ({
      labels: trend6Months.map((m) => m.label),
      datasets: [
        {
          label: isEn ? "PM Compliance (%)" : "Kepatuhan PM (%)",
          data: trend6Months.map((m) => m.compliancePct),
          borderColor: isDark ? "#22c55e" : "#16a34a",
          backgroundColor: (ctx: ScriptableContext<"line">) => {
            const { chart } = ctx;
            const { ctx: c, chartArea } = chart;
            if (!chartArea) return "rgba(22, 163, 74, 0.22)";
            const grad = c.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
            grad.addColorStop(0, isDark ? "rgba(34, 197, 94, 0.42)" : "rgba(22, 163, 74, 0.34)");
            grad.addColorStop(1, "rgba(22, 163, 74, 0.02)");
            return grad;
          },
          borderWidth: 2.4,
          pointRadius: 4,
          pointHoverRadius: 6,
          pointBackgroundColor: isDark ? "#4ade80" : "#16a34a",
          pointBorderColor: isDark ? "#0f172a" : "#ffffff",
          pointBorderWidth: 2,
          tension: 0.28,
          fill: true
        }
      ]
    }),
    [trend6Months, isDark, isEn]
  );

  const buildTrendOptions = useCallback(
    (expanded: boolean): ChartOptions<"line"> => ({
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 240 },
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { display: expanded, position: "bottom" },
        tooltip: {
          backgroundColor: isDark ? "rgba(15, 23, 42, 0.96)" : "rgba(255, 255, 255, 0.98)",
          titleColor: isDark ? "#4ade80" : "#15803d",
          bodyColor: isDark ? "#e2e8f0" : "#334155",
          borderColor: isDark ? "rgba(34, 197, 94, 0.35)" : "rgba(22, 163, 74, 0.3)",
          borderWidth: 1.2,
          padding: 10,
          callbacks: {
            label: (ctx) => {
              const v = ctx.parsed.y ?? 0;
              const item = trend6Months[ctx.dataIndex];
              const suffix = item
                ? ` (${item.completedCount}/${item.expectedCount} ${isEn ? "cycles" : "siklus"})`
                : "";
              return ` ${isEn ? "Compliance" : "Kepatuhan"}: ${v.toFixed(1).replace(".", ",")} %${suffix}`;
            }
          }
        }
      },
      scales: {
        x: {
          grid: { color: isDark ? "rgba(148,163,184,0.08)" : "rgba(71,114,159,0.09)" },
          ticks: {
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: expanded ? 11 : 9.5, weight: 600 }
          }
        },
        y: {
          min: 75,
          max: 105,
          grid: { color: isDark ? "rgba(148,163,184,0.1)" : "rgba(71,114,159,0.1)" },
          ticks: {
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: expanded ? 11 : 9.5, weight: 600 },
            stepSize: 5,
            callback: (val) => (Number(val) <= 100 ? `${val}%` : "")
          }
        }
      }
    }),
    [isDark, trend6Months, isEn]
  );

  // YTD Donut Ring SVG geometry
  const ytdPct = summary?.ytdCompliancePct ?? 100;
  const ringR = 26;
  const ringCirc = 2 * Math.PI * ringR;
  const ringDashOffset = ringCirc * (1 - Math.max(0, Math.min(100, ytdPct)) / 100);

  if (loading && !overview) {
    return (
      <div className="rounded-2xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-10 text-center shadow-sm">
        <div className="inline-flex items-center gap-2 text-sm font-bold text-[#1f6fb5] dark:text-sky-400 animate-pulse">
          <svg className="w-4 h-4 animate-spin" viewBox="0 0 24 24" fill="none">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3.5" />
            <path className="opacity-85" fill="currentColor" d="M4 12a8 8 0 018-8v3.5A4.5 4.5 0 007.5 12H4z" />
          </svg>
          {isEn ? "Loading WH-7 Preventive Maintenance..." : "Memuat Dashboard Preventive Maintenance WH-7..."}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 pb-6">
      {/* Feedback Toast */}
      {toastMsg && (
        <div className="rounded-xl bg-emerald-500/15 border border-emerald-500/35 px-4 py-2.5 text-xs font-bold text-emerald-700 dark:text-emerald-300 flex items-center justify-between gap-2">
          <span>{toastMsg}</span>
          <button
            type="button"
            onClick={() => setToastMsg(null)}
            className="text-emerald-700 dark:text-emerald-300 hover:opacity-70 cursor-pointer font-extrabold"
          >
            ✕
          </button>
        </div>
      )}

      {error && (
        <div className="rounded-xl bg-rose-500/10 border border-rose-500/30 px-4 py-2.5 text-xs font-bold text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* Row 0: Executive Header Bar */}
      <div className="rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 px-4 py-3 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm sm:text-base font-extrabold text-[#002b5c] dark:text-slate-100 tracking-tight">
              {isEn
                ? "Preventive Maintenance (PM) — Warehouse 7 (WH-7)"
                : "Dashboard Preventive Maintenance (PM) — Warehouse 7 (WH-7)"}
            </h2>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-[#e8f3ff] dark:bg-sky-500/15 text-[#1f6fb5] dark:text-sky-300 border border-[#acd3ff] dark:border-sky-500/30">
              {isEn ? "Baseline: Jan 2026" : "Baseline: Jan 2026"}
            </span>
          </div>
          <p className="text-[11px] font-medium text-[#47729f] dark:text-slate-400 mt-0.5">
            {isEn
              ? "Auto-calculated PM schedule from last approved maintenance + frequency interval, integrated with field task approval."
              : "Penjadwalan otomatis berdasarkan tanggal PM terakhir + frekuensi, terintegrasi dengan form laporan tugas & approval Unit Head HVAC."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(summary?.pendingApprovalCount ?? 0) > 0 && (
            <button
              type="button"
              onClick={() => openTaskPage(undefined, "pending")}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-extrabold bg-amber-500/15 hover:bg-amber-500/25 text-amber-700 dark:text-amber-300 border border-amber-500/35 transition cursor-pointer"
            >
              <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
              {summary?.pendingApprovalCount}{" "}
              {isEn ? "Pending Approval" : "Menunggu Approval"}
              <span>→</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => openTaskPage()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-extrabold bg-[#1f6fb5] hover:bg-[#175a96] text-white shadow-sm transition cursor-pointer"
          >
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.3">
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
            </svg>
            <span>{isEn ? "Open Task & Report Form" : "Buka Tugas / Lapor PM"}</span>
          </button>

          <button
            type="button"
            onClick={() => fetchOverview(true)}
            disabled={refreshing}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-[#f4f9ff] hover:bg-[#e8f3ff] dark:bg-slate-900 dark:hover:bg-slate-800 text-[#002b5c] dark:text-slate-200 border border-[#acd3ff]/80 dark:border-slate-700 transition cursor-pointer disabled:opacity-60"
          >
            <svg
              className={`w-3.5 h-3.5 ${refreshing ? "animate-spin" : ""}`}
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth="2.3"
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
          </button>
        </div>
      </div>

      {/* Row 1: 6 Executive KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-12 gap-3.5 items-stretch">
        {/* KPI 1: Total Tugas PM */}
        <div className="xl:col-span-2 rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 p-3.5 shadow-sm flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#1f6fb5]/12 border border-[#1f6fb5]/25 text-[#1f6fb5] dark:text-sky-400 flex items-center justify-center shrink-0">
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
              <path strokeLinecap="round" strokeLinejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
            </svg>
          </div>
          <div className="min-w-0">
            <div className="text-[10.5px] font-bold uppercase tracking-wide text-[#47729f] dark:text-slate-400 truncate">
              {isEn ? "Total PM Tasks" : "Total Tugas PM"}
            </div>
            <div className="text-2xl font-extrabold font-mono text-[#002b5c] dark:text-white leading-tight">
              {summary?.totalActivities ?? 6}
            </div>
            <div className="text-[10px] font-semibold text-[#47729f] dark:text-slate-500">
              {isEn ? "Activity Types" : "Jenis Aktivitas"}
            </div>
          </div>
        </div>

        {/* KPI 2: Total Unit / Item PM */}
        <div className="xl:col-span-2 rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 p-3.5 shadow-sm flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-sky-500/12 border border-sky-500/25 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
            </svg>
          </div>
          <div className="min-w-0">
            <div className="text-[10.5px] font-bold uppercase tracking-wide text-[#47729f] dark:text-slate-400 truncate">
              {isEn ? "Scope Items" : "Total Objek PM"}
            </div>
            <div className="text-2xl font-extrabold font-mono text-[#002b5c] dark:text-white leading-tight">
              {summary?.totalScheduledUnits ?? 60}
            </div>
            <div className="text-[10px] font-semibold text-[#47729f] dark:text-slate-500">
              {isEn ? "Units / Checkpoints" : "Unit / Titik Cek"}
            </div>
          </div>
        </div>

        {/* KPI 3: Selesai */}
        <div className="xl:col-span-2 rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/25 border border-emerald-500/35 p-3.5 shadow-sm flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.4">
              <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
            </svg>
          </div>
          <div className="min-w-0">
            <div className="text-[10.5px] font-bold uppercase tracking-wide text-emerald-700 dark:text-emerald-300 truncate">
              {isEn ? "Completed" : "Selesai"}
            </div>
            <div className="text-2xl font-extrabold font-mono text-emerald-700 dark:text-emerald-400 leading-tight">
              {summary?.completedActivities ?? 0}
            </div>
            <div className="text-[10px] font-bold text-emerald-700/80 dark:text-emerald-400/80 font-mono">
              ({(summary?.completedPct ?? 0).toFixed(1).replace(".", ",")} %)
            </div>
          </div>
        </div>

        {/* KPI 4: Dalam Proses */}
        <div className="xl:col-span-2 rounded-2xl bg-amber-50/70 dark:bg-amber-950/25 border border-amber-500/35 p-3.5 shadow-sm flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
          </div>
          <div className="min-w-0">
            <div className="text-[10.5px] font-bold uppercase tracking-wide text-amber-700 dark:text-amber-300 truncate">
              {isEn ? "In Progress" : "Dalam Proses"}
            </div>
            <div className="text-2xl font-extrabold font-mono text-amber-700 dark:text-amber-400 leading-tight">
              {summary?.inProgressActivities ?? 0}
            </div>
            <div className="text-[10px] font-bold text-amber-700/80 dark:text-amber-400/80 font-mono">
              ({(summary?.inProgressPct ?? 0).toFixed(1).replace(".", ",")} %)
            </div>
          </div>
        </div>

        {/* KPI 5: Terlambat */}
        <div className="xl:col-span-1 rounded-2xl bg-rose-50/70 dark:bg-rose-950/25 border border-rose-500/35 p-3.5 shadow-sm flex flex-col justify-center">
          <div className="text-[10px] font-bold uppercase tracking-wide text-rose-700 dark:text-rose-300 truncate">
            {isEn ? "Overdue" : "Terlambat"}
          </div>
          <div className="text-2xl font-extrabold font-mono text-rose-600 dark:text-rose-400 leading-tight mt-0.5">
            {summary?.overdueActivities ?? 0}
          </div>
          <div className="text-[10px] font-bold text-rose-600/80 dark:text-rose-400/80 font-mono">
            ({(summary?.overduePct ?? 0).toFixed(1).replace(".", ",")} %)
          </div>
        </div>

        {/* KPI 6: Kepatuhan PM (YTD) */}
        <div className="xl:col-span-3 rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 p-3.5 shadow-sm flex items-center gap-3.5">
          <div className="relative w-16 h-16 shrink-0 flex items-center justify-center">
            <svg className="w-16 h-16 -rotate-90" viewBox="0 0 64 64">
              <circle
                cx="32"
                cy="32"
                r={ringR}
                fill="none"
                stroke={isDark ? "#1e293b" : "#e2e8f0"}
                strokeWidth="6.5"
              />
              <circle
                cx="32"
                cy="32"
                r={ringR}
                fill="none"
                stroke={ytdPct >= 95 ? "#16a34a" : ytdPct >= 80 ? "#f59e0b" : "#ef4444"}
                strokeWidth="6.5"
                strokeLinecap="round"
                strokeDasharray={ringCirc}
                strokeDashoffset={ringDashOffset}
              />
            </svg>
            <span className="absolute text-[11px] font-extrabold font-mono text-[#002b5c] dark:text-white">
              {ytdPct.toFixed(1).replace(".", ",")}%
            </span>
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[11px] font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
              {isEn ? "PM Compliance (YTD)" : "Kepatuhan PM (YTD)"}
            </div>
            <div className="mt-1 space-y-0.5 text-[10.5px]">
              <div className="flex justify-between gap-2">
                <span className="text-[#47729f] dark:text-slate-400 font-semibold">Target</span>
                <span className="font-mono font-bold text-[#002b5c] dark:text-slate-200">100 %</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[#47729f] dark:text-slate-400 font-semibold">
                  {isEn ? "Actual" : "Realisasi"}
                </span>
                <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400">
                  {ytdPct.toFixed(1).replace(".", ",")} %
                </span>
              </div>
              <div className="flex justify-between items-center gap-2 pt-0.5">
                <span className="text-[#47729f] dark:text-slate-400 font-semibold">Status</span>
                <span
                  className={`px-1.5 py-0.2 rounded text-[9.5px] font-extrabold ${
                    ytdPct >= 95
                      ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                      : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                  }`}
                >
                  {ytdPct >= 95 ? (isEn ? "Compliant" : "Sesuai") : isEn ? "Attention" : "Perhatian"}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Row 2: Main Preventive Maintenance Table (8/12) + Status & 6-Month Compliance Charts (4/12) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* Left: Daftar Tugas Preventive Maintenance */}
        <div className="xl:col-span-8 rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f4f9ff]/70 dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-7 h-7 rounded-lg bg-[#1f6fb5]/10 text-[#1f6fb5] dark:text-sky-400 flex items-center justify-center shrink-0">
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
                </svg>
              </div>
              <div>
                <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100">
                  {isEn ? "Preventive Maintenance Task List" : "Daftar Tugas Preventive Maintenance"}
                </h3>
                <p className="text-[10.5px] font-medium text-[#47729f] dark:text-slate-400">
                  {isEn
                    ? "Next schedule auto-calculates from last approved PM + frequency. Click Report PM to log field work."
                    : "Jadwal Berikutnya dihitung otomatis dari tanggal PM terakhir + frekuensi. Klik Lapor PM untuk mengisi formulir tugas."}
                </p>
              </div>
            </div>
          </div>

          <div className="p-3 sm:p-4 flex-1">
            <div className="overflow-x-auto scrollbar-thin">
              <table className="w-full min-w-[780px] text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[#acd3ff]/60 dark:border-slate-800 text-[10.5px] uppercase tracking-wider text-[#47729f] dark:text-slate-400">
                    <th className="py-2 pr-2 font-extrabold w-8">No.</th>
                    <th className="py-2 px-2 font-extrabold">
                      {isEn ? "Activity / Task" : "Aktivitas / Tugas"}
                    </th>
                    <th className="py-2 px-2 font-extrabold">
                      {isEn ? "Object / Unit" : "Objek / Unit"}
                    </th>
                    <th className="py-2 px-2 font-extrabold text-center">
                      {isEn ? "Frequency" : "Frekuensi"}
                    </th>
                    <th className="py-2 px-2 font-extrabold">
                      {isEn ? "Next Schedule" : "Jadwal Berikutnya"}
                    </th>
                    <th className="py-2 px-2 font-extrabold min-w-[145px]">
                      {isEn ? "Cycle Progress" : "Progress Siklus"}
                    </th>
                    <th className="py-2 pl-2 font-extrabold text-right">
                      {isEn ? "Action" : "Aksi"}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {activities.map((act, idx) => {
                    const barColor =
                      act.status === "overdue"
                        ? "bg-rose-500"
                        : act.status === "pending_approval" || act.status === "in_progress"
                        ? "bg-amber-500"
                        : "bg-emerald-500";
                    const countdownCls =
                      act.daysRemaining < 0
                        ? "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30"
                        : act.daysRemaining <= 7
                        ? "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30"
                        : "bg-[#e8f3ff] dark:bg-sky-500/15 text-[#1f6fb5] dark:text-sky-300 border-[#acd3ff]/80 dark:border-sky-500/30";

                    return (
                      <tr
                        key={act.code}
                        className="hover:bg-[#f4f9ff]/60 dark:hover:bg-slate-900/50 transition-colors"
                      >
                        <td className="py-3 pr-2 font-mono font-bold text-[#47729f] dark:text-slate-400">
                          {idx + 1}
                        </td>
                        <td className="py-3 px-2">
                          <div className="flex items-center gap-2.5">
                            <ActivityIcon code={act.code} />
                            <div className="min-w-0">
                              <div className="font-extrabold text-[#002b5c] dark:text-slate-100 leading-snug">
                                {act.title}
                              </div>
                              <div className="text-[10.5px] font-medium text-[#47729f] dark:text-slate-400">
                                {act.subtitle}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-2 font-bold text-slate-700 dark:text-slate-300">
                          {act.unitLabel}
                        </td>
                        <td className="py-3 px-2 text-center whitespace-nowrap">
                          <span className="inline-block px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[10.5px] font-bold text-[#002b5c] dark:text-slate-200">
                            {act.frequencyLabel}
                          </span>
                        </td>
                        <td className="py-3 px-2 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono font-extrabold text-[#002b5c] dark:text-slate-100">
                              {formatIsoDateId(act.nextDueDate)}
                            </span>
                            {canApprove && (
                              <button
                                type="button"
                                onClick={() => openEditScheduleModal(act)}
                                title={isEn ? "Adjust last PM date / frequency" : "Atur tanggal PM terakhir / frekuensi"}
                                className="p-0.5 rounded text-[#47729f] hover:text-[#1f6fb5] hover:bg-[#e8f3ff] dark:hover:bg-slate-800 transition cursor-pointer"
                              >
                                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                                  <path strokeLinecap="round" strokeLinejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                                </svg>
                              </button>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 mt-1">
                            <span className={`inline-block px-1.5 py-0.2 rounded border text-[9.5px] font-extrabold ${countdownCls}`}>
                              {formatCountdown(act.daysRemaining, isEn)}
                            </span>
                            <span className="text-[9.5px] font-medium text-[#47729f] dark:text-slate-500">
                              {isEn ? "Last:" : "Terakhir:"} {formatIsoDateId(act.lastCompletedDate)}
                            </span>
                          </div>
                        </td>
                        <td className="py-3 px-2">
                          <div className="flex items-center justify-between text-[10.5px] font-mono font-extrabold mb-1">
                            <span className="text-[#002b5c] dark:text-slate-200">
                              {act.displayDoneCount} / {act.unitCount}
                            </span>
                            <span className="text-[#47729f] dark:text-slate-400">
                              ({act.progressPercent.toFixed(0)}%)
                            </span>
                          </div>
                          <div className="w-full h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                            <div
                              className={`h-full rounded-full transition-all duration-500 ${barColor}`}
                              style={{ width: `${Math.max(4, Math.min(100, act.progressPercent))}%` }}
                            />
                          </div>
                          {act.pendingSubmissionCount > 0 && (
                            <div className="mt-1 text-[9.5px] font-extrabold text-amber-600 dark:text-amber-400">
                              • {act.pendingUnits.length} {isEn ? "unit(s) pending approval" : "unit menunggu approval"}
                            </div>
                          )}
                        </td>
                        <td className="py-3 pl-2 text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            {canApprove && act.pendingSubmissionCount > 0 && (
                              <button
                                type="button"
                                onClick={() => openTaskPage(act.code, "pending")}
                                className="px-2 py-1 rounded-lg text-[10.5px] font-extrabold bg-amber-500/15 hover:bg-amber-500/25 text-amber-700 dark:text-amber-300 border border-amber-500/35 transition cursor-pointer"
                              >
                                Review
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => openTaskPage(act.code, "submit")}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10.5px] font-extrabold bg-[#1f6fb5] hover:bg-[#175a96] text-white shadow-sm transition cursor-pointer"
                              title={isEn ? "Go to Tasks page to submit PM report" : "Menuju sub-page Tugas untuk mengisi laporan PM"}
                            >
                              <span>{isEn ? "Report PM" : "Lapor PM"}</span>
                              <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M13 7l5 5m0 0l-5 5m5-5H6" />
                              </svg>
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Right Column: Status PM Doughnut + 6-Month Compliance Trend */}
        <div className="xl:col-span-4 flex flex-col gap-4">
          {/* Status PM per Kategori */}
          <div className="rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 shadow-sm overflow-hidden">
            <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f4f9ff]/70 dark:bg-slate-900/70 flex items-center gap-2">
              <svg className="w-4 h-4 text-[#1f6fb5] dark:text-sky-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M11 3.055A9.001 9.001 0 1020.945 13H11V3.055z" />
              </svg>
              <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100">
                {isEn ? "PM Status by Category" : "Status PM per Kategori (Siklus Aktif)"}
              </h3>
            </div>
            <div className="p-4 flex flex-wrap sm:flex-nowrap items-center gap-4">
              <div className="relative w-32 h-32 shrink-0 mx-auto sm:mx-0">
                <Doughnut data={doughnutData} options={doughnutOptions} />
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                  <span className="text-lg font-extrabold font-mono text-[#002b5c] dark:text-white leading-none">
                    {summary?.totalActivities ?? 6}
                  </span>
                  <span className="text-[10px] font-bold text-[#47729f] dark:text-slate-400 mt-0.5">
                    {isEn ? "Tasks" : "Tugas"}
                  </span>
                </div>
              </div>

              <div className="flex-1 min-w-[150px] space-y-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 font-bold text-[#002b5c] dark:text-slate-200">
                    <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" />
                    {isEn ? "Completed" : "Selesai"}
                  </span>
                  <span className="font-mono font-extrabold text-emerald-600 dark:text-emerald-400">
                    {summary?.completedActivities ?? 0} ({(summary?.completedPct ?? 0).toFixed(1).replace(".", ",")}%)
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 font-bold text-[#002b5c] dark:text-slate-200">
                    <span className="w-2.5 h-2.5 rounded-sm bg-amber-500" />
                    {isEn ? "In Progress" : "Dalam Proses"}
                  </span>
                  <span className="font-mono font-extrabold text-amber-600 dark:text-amber-400">
                    {summary?.inProgressActivities ?? 0} ({(summary?.inProgressPct ?? 0).toFixed(1).replace(".", ",")}%)
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 font-bold text-[#002b5c] dark:text-slate-200">
                    <span className="w-2.5 h-2.5 rounded-sm bg-rose-500" />
                    {isEn ? "Overdue" : "Terlambat"}
                  </span>
                  <span className="font-mono font-extrabold text-rose-600 dark:text-rose-400">
                    {summary?.overdueActivities ?? 0} ({(summary?.overduePct ?? 0).toFixed(1).replace(".", ",")}%)
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Tren Kepatuhan PM (6 Bulan Terakhir) */}
          <div className="rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 shadow-sm overflow-hidden flex-1 flex flex-col">
            <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f4f9ff]/70 dark:bg-slate-900/70 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <svg className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" />
                </svg>
                <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
                  {isEn ? "PM Compliance Trend (6 Months)" : "Tren Kepatuhan PM (6 Bulan Terakhir)"}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setTrendModalOpen(true)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10.5px] font-bold bg-white hover:bg-[#e8f3ff] dark:bg-slate-800 dark:hover:bg-slate-700 text-[#1f6fb5] dark:text-sky-300 border border-[#acd3ff]/80 dark:border-slate-700 transition cursor-pointer shrink-0"
              >
                <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.3">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M4 8V4h4M20 8V4h-4M4 16v4h4M20 16v4h-4" />
                </svg>
                <span>{isEn ? "Expand" : "Perbesar"}</span>
              </button>
            </div>
            <div className="p-3.5 flex-1 min-h-[185px]">
              <Line data={trendData} options={buildTrendOptions(false)} />
            </div>
          </div>
        </div>
      </div>

      {/* Row 3: Status Peralatan (4 Cards ONLY — 6 AHU removed!) & Tugas Mendatang (Next Schedule) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
        {/* Bottom Left: Status Peralatan (Ruang Lingkup PM) — 4 Equipment Cards */}
        <div className="xl:col-span-6 rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f4f9ff]/70 dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <svg className="w-4 h-4 text-[#1f6fb5] dark:text-sky-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" />
              </svg>
              <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100">
                {isEn ? "Equipment Status (PM Scope)" : "Status Peralatan (Ruang Lingkup PM)"}
              </h3>
            </div>
            <span className="text-[10.5px] font-bold text-[#47729f] dark:text-slate-400">
              {isEn ? "4 Equipment Groups" : "4 Kelompok Peralatan"}
            </span>
          </div>

          <div className="p-4 flex-1 flex items-center">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 w-full">
              {equipmentScope.map((eq) => {
                const badgeCls =
                  eq.status === "overdue"
                    ? "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/35"
                    : eq.status === "pending"
                    ? "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35"
                    : eq.status === "due_soon"
                    ? "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/35"
                    : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35";
                const statusText =
                  eq.status === "overdue"
                    ? isEn
                      ? "Overdue"
                      : "Terlambat"
                    : eq.status === "pending"
                    ? isEn
                      ? "In Review"
                      : "Proses PM"
                    : eq.status === "due_soon"
                    ? isEn
                      ? "Due Soon"
                      : "Segera PM"
                    : "Normal";

                return (
                  <div
                    key={eq.key}
                    className="rounded-xl bg-[#f8fbff] dark:bg-slate-900/80 border border-[#acd3ff]/70 dark:border-slate-800 p-3 flex flex-col items-center text-center justify-between gap-2 transition hover:border-[#1f6fb5] dark:hover:border-sky-500"
                  >
                    <div className="w-16 h-16 rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/60 dark:border-slate-800 flex items-center justify-center shadow-sm">
                      <EquipmentIllustration scope={eq.key} />
                    </div>
                    <div>
                      <div className="text-xs font-extrabold text-[#002b5c] dark:text-slate-100 leading-tight">
                        {eq.name}
                      </div>
                      <div className="text-[11px] font-bold text-[#47729f] dark:text-slate-400 mt-0.5">
                        {eq.unitLabel}
                      </div>
                    </div>
                    <span
                      className={`inline-flex items-center justify-center gap-1 w-full px-2 py-1 rounded-lg border text-[10.5px] font-extrabold ${badgeCls}`}
                    >
                      <svg className="w-3 h-3 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.8">
                        {eq.status === "normal" ? (
                          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                        ) : (
                          <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                        )}
                      </svg>
                      {statusText}
                    </span>
                    <div className="text-[9.5px] font-mono font-semibold text-[#47729f] dark:text-slate-500">
                      {formatCountdown(eq.daysRemaining, isEn)}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Bottom Right: Tugas Mendatang (Next Schedule) */}
        <div className="xl:col-span-6 rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f4f9ff]/70 dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <svg className="w-4 h-4 text-[#1f6fb5] dark:text-sky-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
              <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100">
                {isEn ? "Upcoming Tasks (Next Schedule)" : "Tugas Mendatang (Next Schedule)"}
              </h3>
            </div>
            <span className="text-[10.5px] font-bold text-[#47729f] dark:text-slate-400">
              {isEn ? "Sorted by nearest due date" : "Urut jadwal terdekat"}
            </span>
          </div>

          <div className="p-3 sm:p-4 flex-1">
            <div className="overflow-x-auto scrollbar-thin">
              <table className="w-full min-w-[500px] text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[#acd3ff]/60 dark:border-slate-800 text-[10.5px] uppercase tracking-wider text-[#47729f] dark:text-slate-400">
                    <th className="py-2 pr-2 font-extrabold">
                      {isEn ? "Due Date" : "Tanggal"}
                    </th>
                    <th className="py-2 px-2 font-extrabold">
                      {isEn ? "Activity" : "Aktivitas"}
                    </th>
                    <th className="py-2 px-2 font-extrabold">Unit</th>
                    <th className="py-2 pl-2 font-extrabold text-right">
                      {isEn ? "Schedule" : "Keterangan"}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {upcomingSchedule.map((item) => (
                    <tr
                      key={item.activityCode}
                      onClick={() => openTaskPage(item.activityCode, "submit")}
                      className="hover:bg-[#f4f9ff]/70 dark:hover:bg-slate-900/60 transition-colors cursor-pointer"
                    >
                      <td className="py-2.5 pr-2 whitespace-nowrap">
                        <div className="font-mono font-extrabold text-[#002b5c] dark:text-slate-100">
                          {formatIsoDateId(item.nextDueDate)}
                        </div>
                        <div
                          className={`text-[10px] font-bold ${
                            item.daysRemaining < 0
                              ? "text-rose-600 dark:text-rose-400"
                              : item.daysRemaining <= 7
                              ? "text-amber-600 dark:text-amber-400"
                              : "text-[#1f6fb5] dark:text-sky-400"
                          }`}
                        >
                          {formatCountdown(item.daysRemaining, isEn)}
                        </div>
                      </td>
                      <td className="py-2.5 px-2 font-bold text-[#002b5c] dark:text-slate-200">
                        {item.title}
                      </td>
                      <td className="py-2.5 px-2 font-semibold text-slate-600 dark:text-slate-400 whitespace-nowrap">
                        {item.unitLabel}
                      </td>
                      <td className="py-2.5 pl-2 text-right whitespace-nowrap">
                        <span className="inline-block px-2 py-0.5 rounded-md bg-[#f4f9ff] dark:bg-slate-900 border border-[#acd3ff]/70 dark:border-slate-700 text-[10.5px] font-bold text-[#47729f] dark:text-slate-300">
                          {item.scheduleNote}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      {/* Expanded 6-Month PM Compliance Trend Modal */}
      <Warehouse7ChartZoomModal
        open={trendModalOpen}
        onClose={() => setTrendModalOpen(false)}
        title={isEn ? "PM Compliance Trend (Last 6 Months)" : "Tren Kepatuhan PM (6 Bulan Terakhir)"}
        badge={`YTD: ${ytdPct.toFixed(1).replace(".", ",")}%`}
        rangeLabel={isEn ? "Warehouse 7 (WH-7) • Target 100%" : "Warehouse 7 (WH-7) • Target 100%"}
        language={language}
      >
        <div className="relative w-full flex-1 min-h-[340px]">
          <Line data={trendData} options={buildTrendOptions(true)} />
        </div>
      </Warehouse7ChartZoomModal>

      {/* Optional Schedule Edit Modal (Unit Head HVAC / Admin / Senior Unit Head) */}
      {editingActivity && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-3 sm:p-6"
          onClick={() => setEditingActivity(null)}
        >
          <div
            className="relative w-[440px] max-w-full max-h-[90vh] overflow-y-auto rounded-2xl bg-white dark:bg-slate-900 border border-[#acd3ff] dark:border-slate-800 shadow-2xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-sm font-extrabold text-[#002b5c] dark:text-white">
                  {isEn ? "Adjust PM Schedule" : "Atur Jadwal PM"}
                </h3>
                <p className="text-[11px] font-semibold text-[#47729f] dark:text-slate-400 mt-0.5">
                  {editingActivity.title}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingActivity(null)}
                className="text-slate-500 hover:text-slate-800 dark:hover:text-white font-bold cursor-pointer"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveSchedule} className="space-y-3.5">
              <div>
                <label className="block text-[11px] font-bold text-[#002b5c] dark:text-slate-300 mb-1">
                  {isEn ? "Last Maintenance Date" : "Tanggal Maintenance Terakhir"}
                </label>
                <input
                  type="date"
                  required
                  value={editLastDate}
                  onChange={(e) => setEditLastDate(e.target.value)}
                  className="w-full rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-bold text-[#002b5c] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#1f6fb5]"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-[#002b5c] dark:text-slate-300 mb-1">
                  {isEn ? "Frequency Interval (Months)" : "Interval Frekuensi (Bulan)"}
                </label>
                <select
                  value={editInterval}
                  onChange={(e) => setEditInterval(Number(e.target.value))}
                  className="w-full rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-bold text-[#002b5c] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#1f6fb5]"
                >
                  <option value={1}>{isEn ? "Every 1 Month" : "Setiap Bulan (1 Bulan)"}</option>
                  <option value={2}>{isEn ? "Every 2 Months" : "Setiap 2 Bulan"}</option>
                  <option value={3}>{isEn ? "Every 3 Months" : "Setiap 3 Bulan"}</option>
                  <option value={4}>{isEn ? "Every 4 Months" : "Setiap 4 Bulan"}</option>
                  <option value={6}>{isEn ? "Every 6 Months" : "Setiap 6 Bulan"}</option>
                  <option value={12}>{isEn ? "Every 12 Months" : "Setiap 12 Bulan"}</option>
                </select>
              </div>

              <div className="rounded-xl bg-[#f4f9ff] dark:bg-slate-950 border border-[#acd3ff]/70 dark:border-slate-800 px-3.5 py-2.5 flex items-center justify-between text-xs">
                <span className="font-bold text-[#47729f] dark:text-slate-400">
                  {isEn ? "Calculated Next Due Date:" : "Jadwal Berikutnya (Otomatis):"}
                </span>
                <span className="font-mono font-extrabold text-[#1f6fb5] dark:text-sky-400">
                  {formatIsoDateId(addMonthsPreview(editLastDate, editInterval))}
                </span>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingActivity(null)}
                  className="px-3.5 py-1.5 rounded-lg text-xs font-bold bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  {isEn ? "Cancel" : "Batal"}
                </button>
                <button
                  type="submit"
                  disabled={savingSchedule}
                  className="px-4 py-1.5 rounded-lg text-xs font-extrabold bg-[#1f6fb5] hover:bg-[#175a96] text-white shadow-sm cursor-pointer disabled:opacity-60"
                >
                  {savingSchedule
                    ? isEn
                      ? "Saving..."
                      : "Menyimpan..."
                    : isEn
                    ? "Save Schedule"
                    : "Simpan Jadwal"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
