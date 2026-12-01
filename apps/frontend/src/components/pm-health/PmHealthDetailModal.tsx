import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Line } from "react-chartjs-2";
import type { ChartOptions } from "chart.js";
import "../charts/chartjs";
import { getJson } from "../../services/api.client";
import type {
  AnnotatedReading,
  LivePmTelemetryItem,
  PmChecklistItem,
  PmChecklistPatch,
  PmSeriesResponse,
  SimplePmStatus,
  SourceTable
} from "./pmHealth.types";
import {
  anomalyTypeMeta,
  fmtDelta,
  fmtNumber,
  getChecklistProgress,
  getLocalTodayIso,
  sourceTableShort
} from "./pmHealth.utils";
import { PmLiveParametersPanel } from "./PmLiveParametersPanel";

interface PmHealthDetailModalProps {
  pmId: string | null;
  initialHours: number;
  initialSinceReset?: boolean;
  resetAt?: string | null;
  isDark: boolean;
  liveItem?: LivePmTelemetryItem | null;
  liveSource?: "live_endpoint" | "db_fallback" | null;
  pmSimpleStatus?: SimplePmStatus;
  checklist?: PmChecklistItem;
  checklistSaving?: boolean;
  checklistUnlocked?: boolean;
  checklistRemainingLabel?: string | null;
  onRequestChecklistUnlock?: () => void;
  onLockChecklist?: () => void;
  onUpdateChecklist?: (pmId: string, patch: PmChecklistPatch) => Promise<void>;
  onOpenCrosscheck?: (pmId: string) => void;
  onClose: () => void;
}

export function PmHealthDetailModal({
  pmId,
  initialHours,
  initialSinceReset = false,
  resetAt = null,
  isDark,
  liveItem = null,
  liveSource = "live_endpoint",
  pmSimpleStatus = "normal",
  checklist,
  checklistSaving = false,
  checklistUnlocked = false,
  checklistRemainingLabel = null,
  onRequestChecklistUnlock,
  onLockChecklist,
  onUpdateChecklist,
  onOpenCrosscheck,
  onClose
}: PmHealthDetailModalProps) {
  const [rangeMode, setRangeMode] = useState<"since_reset" | "preset" | "custom">(
    initialSinceReset && resetAt ? "since_reset" : "preset"
  );
  const [hours, setHours] = useState<number>(initialHours || 24);
  const [startDate, setStartDate] = useState<string>(getLocalTodayIso());
  const [endDate, setEndDate] = useState<string>(getLocalTodayIso());
  const [activeTable, setActiveTable] = useState<SourceTable>("electric_pm_telemetry_minute");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [payload, setPayload] = useState<PmSeriesResponse | null>(null);
  const [noteDraft, setNoteDraft] = useState(checklist?.notes || "");
  const [noteFocused, setNoteFocused] = useState(false);

  useEffect(() => {
    setNoteDraft(checklist?.notes || "");
    setNoteFocused(false);
  }, [pmId, checklist?.notes]);

  useEffect(() => {
    setHours(initialHours || 24);
    setRangeMode(initialSinceReset && resetAt ? "since_reset" : "preset");
  }, [initialHours, initialSinceReset, resetAt, pmId]);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!pmId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pmId]);

  const fetchSeries = async (silent = false) => {
    if (!pmId) return;
    if (!silent) {
      setLoading(true);
      setError(null);
    }
    try {
      const qs = new URLSearchParams({ source: "both" });
      if (rangeMode === "since_reset" && resetAt) {
        qs.set("sinceReset", "true");
      } else if (rangeMode === "custom") {
        qs.set("startDate", startDate);
        qs.set("endDate", endDate);
      } else {
        qs.set("hours", String(hours));
      }
      const json = await getJson<PmSeriesResponse>(
        `/pm-health/pm/${encodeURIComponent(pmId)}/series?${qs.toString()}`
      );
      setPayload(json);
      if (!silent) {
        if (json.minuteSeries.length === 0 && json.hourlySeries.length > 0) {
          setActiveTable("electric_pm_telemetry");
        } else if (json.minuteSeries.length > 0) {
          setActiveTable("electric_pm_telemetry_minute");
        }
      }
    } catch (err: any) {
      if (!silent) {
        setError(err?.message || "Gagal memuat detail PM");
      }
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    if (pmId) {
      void fetchSeries(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pmId, hours, rangeMode]);

  // Silent 15s live auto-refresh while modal is open in live range modes
  useEffect(() => {
    if (!pmId || rangeMode === "custom") return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void fetchSeries(true);
      }
    }, 15_000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pmId, hours, rangeMode, resetAt]);

  const activeSeries: AnnotatedReading[] = useMemo(() => {
    if (!payload) return [];
    return activeTable === "electric_pm_telemetry_minute"
      ? payload.minuteSeries
      : payload.hourlySeries;
  }, [payload, activeTable]);

  const chartPoints = useMemo(() => {
    const valid = activeSeries.filter((r) => r.active_energy !== null);
    if (valid.length <= 900) return valid;
    const step = valid.length / 800;
    const keep = new Set<number>();
    for (let i = 0; i < 800; i++) keep.add(Math.min(valid.length - 1, Math.floor(i * step)));
    keep.add(valid.length - 1);
    valid.forEach((r, i) => {
      if (r.anomaly_type) keep.add(i);
    });
    return Array.from(keep)
      .sort((a, b) => a - b)
      .map((i) => valid[i]);
  }, [activeSeries]);

  const chartData = useMemo(() => {
    const labels = chartPoints.map((p) => p.t_stamp.slice(5, 16));
    const values = chartPoints.map((p) => p.active_energy);
    const pointRadii = chartPoints.map((p) => (p.anomaly_type ? 6 : chartPoints.length <= 90 ? 2.5 : 0));
    const pointColors = chartPoints.map((p) =>
      p.anomaly_severity === "critical" ? "#e11d48" : "#0ea5e9"
    );

    return {
      labels,
      datasets: [
        {
          label: "Active Energy (kWh)",
          data: values,
          borderColor: "#0ea5e9",
          backgroundColor: isDark ? "rgba(14, 165, 233, 0.12)" : "rgba(14, 165, 233, 0.08)",
          fill: true,
          tension: 0.12,
          borderWidth: 2,
          pointRadius: pointRadii,
          pointHoverRadius: 6,
          pointBackgroundColor: pointColors,
          pointBorderColor: isDark ? "#0f172a" : "#ffffff",
          pointBorderWidth: 1.5
        }
      ]
    };
  }, [chartPoints, isDark]);

  const chartOptions: ChartOptions<"line"> = useMemo(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      transitions: {
        active: { animation: { duration: 0 } }
      },
      interaction: {
        mode: "index",
        axis: "x",
        intersect: false
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          animation: false,
          backgroundColor: isDark ? "rgba(15, 23, 42, 0.96)" : "rgba(255, 255, 255, 0.98)",
          titleColor: isDark ? "#f8fafc" : "#0f172a",
          bodyColor: isDark ? "#e2e8f0" : "#334155",
          borderColor: isDark ? "#334155" : "#cbd5e1",
          borderWidth: 1,
          padding: 12,
          cornerRadius: 10,
          callbacks: {
            title: (items) => {
              const idx = items[0]?.dataIndex ?? 0;
              return `${chartPoints[idx]?.t_stamp ?? ""} WIB`;
            },
            label: (ctx) => {
              const idx = ctx.dataIndex;
              const row = chartPoints[idx];
              const lines = [
                `Active Energy: ${fmtNumber(row?.active_energy, 2)} kWh`,
                `Selisih (Δ): ${fmtDelta(row?.delta_energy)}`
              ];
              if (row?.active_power_total !== null && row?.active_power_total !== undefined) {
                lines.push(`Daya Aktif: ${fmtNumber(row.active_power_total, 2)} kW`);
              }
              if (row?.anomaly_message) {
                lines.push(`⚠ ${row.anomaly_message}`);
              }
              return lines;
            }
          }
        }
      },
      scales: {
        x: {
          grid: { color: isDark ? "rgba(148,163,184,0.08)" : "rgba(148,163,184,0.16)" },
          ticks: {
            color: isDark ? "#94a3b8" : "#64748b",
            maxTicksLimit: 10,
            maxRotation: 0,
            font: { size: 11 }
          }
        },
        y: {
          grid: { color: isDark ? "rgba(148,163,184,0.1)" : "rgba(148,163,184,0.2)" },
          ticks: {
            color: isDark ? "#94a3b8" : "#64748b",
            font: { size: 11 },
            callback: (v) => `${Number(v).toLocaleString("id-ID")} kWh`
          }
        }
      }
    }),
    [chartPoints, isDark]
  );

  if (!pmId || typeof document === "undefined") return null;

  const tableAnomalies = (payload?.anomalies || []).filter((a) => a.sourceTable === activeTable);
  const recentRows = [...activeSeries].reverse().slice(0, 120);

  return createPortal(
    <div
      className="fixed inset-0 z-[90] m-0 flex items-center justify-center p-3 sm:p-6 bg-slate-900/20 dark:bg-slate-950/50 backdrop-blur-md"
      style={{ margin: 0, WebkitBackdropFilter: "blur(10px)", backdropFilter: "blur(10px)" }}
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-5xl max-h-[90vh] overflow-y-auto scrollbar-thin rounded-2xl border border-slate-200/90 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="sticky top-0 z-20 px-4 sm:px-5 py-4 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2 py-0.5 rounded-md bg-sky-500/15 text-sky-700 dark:text-sky-300 font-mono text-xs font-extrabold">
                {payload?.pm.pmId || pmId}
              </span>
              <h2 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white truncate">
                {payload?.pm.name || pmId}
              </h2>
            </div>
            {payload && (
              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span>{payload.pm.factory}</span>
                <span>•</span>
                <span>Area: {payload.pm.area}</span>
                <span>•</span>
                <span className="font-mono">
                  {payload.range.startTimestamp} s/d {payload.range.endTimestamp}
                </span>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            {onOpenCrosscheck && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenCrosscheck(pmId);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-indigo-500/35 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 text-xs font-extrabold transition cursor-pointer"
                title={`Crosscheck parameter ${pmId} dengan multi-gambar eWON, Endpoint, dan Panel LCD`}
              >
                <span>📷 Crosscheck Gambar</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
              aria-label="Tutup modal"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.4">
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>

        {/* Controls */}
        <div className="px-4 sm:px-5 py-3 border-b border-slate-100 dark:border-slate-800/80 bg-slate-50/70 dark:bg-slate-950/40 flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-xl bg-slate-200/70 dark:bg-slate-800 p-1 gap-1">
            <button
              type="button"
              onClick={() => setActiveTable("electric_pm_telemetry_minute")}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                activeTable === "electric_pm_telemetry_minute"
                  ? "bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
              }`}
            >
              Per Menit ({payload?.minuteSeries.length ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setActiveTable("electric_pm_telemetry")}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                activeTable === "electric_pm_telemetry"
                  ? "bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm"
                  : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
              }`}
            >
              Per Jam ({payload?.hourlySeries.length ?? 0})
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {resetAt && (
              <button
                type="button"
                onClick={() => setRangeMode("since_reset")}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border transition cursor-pointer ${
                  rangeMode === "since_reset"
                    ? "bg-emerald-500 text-white border-emerald-500"
                    : "bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-300 border-emerald-500/40 hover:border-emerald-500"
                }`}
              >
                Sejak Reset ({resetAt.slice(11, 16)})
              </button>
            )}
            {[6, 24, 72, 168].map((h) => (
              <button
                key={h}
                type="button"
                onClick={() => {
                  setRangeMode("preset");
                  setHours(h);
                }}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border transition cursor-pointer ${
                  rangeMode === "preset" && hours === h
                    ? "bg-sky-500 text-white border-sky-500"
                    : "bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-sky-400"
                }`}
              >
                {h < 24 ? `${h} Jam` : `${h / 24} Hari`}
              </button>
            ))}

            <div className="flex flex-wrap items-center gap-1.5">
              <input
                type="date"
                value={startDate}
                onChange={(e) => {
                  setStartDate(e.target.value);
                  setRangeMode("custom");
                }}
                className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200"
              />
              <span className="text-xs text-slate-400">–</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => {
                  setEndDate(e.target.value);
                  setRangeMode("custom");
                }}
                className="px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200"
              />
              <button
                type="button"
                onClick={() => void fetchSeries(false)}
                disabled={loading}
                className="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 dark:bg-sky-500 text-white text-xs font-bold disabled:opacity-50 cursor-pointer transition"
              >
                {loading ? "Memuat..." : "Muat"}
              </button>
            </div>
          </div>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 space-y-5">
          {error && (
            <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/25 text-rose-700 dark:text-rose-300 text-xs font-semibold">
              {error}
            </div>
          )}

          {/* Live 1-Second All-25-Parameter Endpoint Monitor */}
          <PmLiveParametersPanel
            pmId={payload?.pm.pmId || pmId}
            pmName={payload?.pm.name}
            liveItem={liveItem}
            status={pmSimpleStatus}
            liveSource={liveSource}
          />

          {/* Quick Verification Checklist Strip */}
          {onUpdateChecklist && checklist && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-extrabold text-slate-800 dark:text-slate-100">
                    Checklist Verifikasi PM
                  </span>
                  {(() => {
                    const prog = getChecklistProgress(checklist);
                    if (prog.isComplete) {
                      return (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/35 text-emerald-700 dark:text-emerald-300 text-[10px] font-extrabold">
                          ✓ Telah Sesuai (3/3)
                        </span>
                      );
                    }
                    if (prog.isPartial) {
                      return (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-700 dark:text-amber-300 text-[10px] font-bold">
                          Proses ({prog.checkedCount}/3)
                        </span>
                      );
                    }
                    return (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-200/80 dark:bg-slate-800 text-slate-500 dark:text-slate-400 text-[10px] font-bold">
                        Belum Dicek (0/3)
                      </span>
                    );
                  })()}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {checklistUnlocked ? (
                    <button
                      type="button"
                      onClick={onLockChecklist}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-700 dark:text-emerald-300 text-[10px] font-extrabold transition cursor-pointer"
                      title="Klik untuk mengunci kembali"
                    >
                      <span>🔓 Terbuka{checklistRemainingLabel ? ` (${checklistRemainingLabel})` : ""} • Kunci</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={onRequestChecklistUnlock}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-amber-700 dark:text-amber-300 text-[10px] font-extrabold transition cursor-pointer"
                      title="Masukkan password akun untuk mengedit status checklist"
                    >
                      <span>🔒 Terkunci • Buka Kunci</span>
                    </button>
                  )}
                  {checklist.updatedAt && (
                    <span className="text-[10px] font-mono text-slate-400">
                      Update: {checklist.updatedBy || "Admin"} • {checklist.updatedAt.slice(5, 16)} WIB
                    </span>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {(
                  [
                    {
                      key: "ewonChecked",
                      label: "Cek PM dengan eWON",
                      checked: checklist.ewonChecked,
                      at: checklist.ewonCheckedAt
                    },
                    {
                      key: "endpointChecked",
                      label: "Cek PM dengan Endpoint",
                      checked: checklist.endpointChecked,
                      at: checklist.endpointCheckedAt
                    },
                    {
                      key: "panelLcdChecked",
                      label: "Cek PM dengan Panel LCD",
                      checked: checklist.panelLcdChecked,
                      at: checklist.panelLcdCheckedAt
                    }
                  ] as const
                ).map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    disabled={checklistSaving}
                    title={
                      !checklistUnlocked
                        ? "Terkunci — klik untuk buka kunci dengan password akun"
                        : item.checked && item.at
                        ? `Dicek pada ${item.at} WIB`
                        : undefined
                    }
                    onClick={() => {
                      if (!checklistUnlocked) {
                        onRequestChecklistUnlock?.();
                        return;
                      }
                      void onUpdateChecklist(pmId, { [item.key]: !item.checked });
                    }}
                    className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-bold transition cursor-pointer disabled:opacity-50 ${
                      !checklistUnlocked
                        ? item.checked
                          ? "bg-emerald-500/10 border-emerald-500/25 text-emerald-700/80 dark:text-emerald-300/80 hover:border-amber-400"
                          : "bg-slate-100/70 dark:bg-slate-900/70 border-slate-200 dark:border-slate-800 text-slate-400 hover:border-amber-400 hover:text-amber-600"
                        : item.checked
                        ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/25"
                        : "bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-sky-400"
                    }`}
                  >
                    <span
                      className={`w-4 h-4 rounded-md flex items-center justify-center border ${
                        item.checked
                          ? "bg-emerald-500 border-emerald-500 text-white"
                          : "border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-950"
                      }`}
                    >
                      {item.checked && (
                        <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="3">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                        </svg>
                      )}
                    </span>
                    <span>{item.label}</span>
                    {!checklistUnlocked && (
                      <svg className="w-3 h-3 text-amber-500/80 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z" />
                      </svg>
                    )}
                  </button>
                ))}

                <input
                  type="text"
                  value={noteFocused ? noteDraft : checklist.notes}
                  disabled={checklistSaving}
                  readOnly={!checklistUnlocked}
                  placeholder={!checklistUnlocked ? "Catatan terkunci (klik buka kunci)" : "Catatan pengecekan (opsional)..."}
                  title={!checklistUnlocked ? "Terkunci — klik untuk buka kunci dengan password akun" : undefined}
                  maxLength={500}
                  onClick={() => {
                    if (!checklistUnlocked) onRequestChecklistUnlock?.();
                  }}
                  onFocus={() => {
                    if (!checklistUnlocked) return;
                    setNoteDraft(checklist.notes);
                    setNoteFocused(true);
                  }}
                  onChange={(e) => {
                    if (!checklistUnlocked) return;
                    setNoteDraft(e.target.value);
                  }}
                  onBlur={() => {
                    setNoteFocused(false);
                    if (!checklistUnlocked) return;
                    const trimmed = noteDraft.trim();
                    if (trimmed !== checklist.notes.trim()) {
                      void onUpdateChecklist(pmId, { notes: trimmed });
                    }
                  }}
                  onKeyDown={(e) => {
                    if (!checklistUnlocked) return;
                    if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur();
                  }}
                  className={`flex-1 min-w-[200px] px-3 py-1.5 rounded-xl border text-xs font-medium placeholder:text-slate-400 focus:outline-none transition ${
                    !checklistUnlocked
                      ? "border-slate-200/80 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-950/40 text-slate-500 dark:text-slate-400 cursor-pointer hover:border-amber-400"
                      : "border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 focus:border-sky-400 focus:ring-2 focus:ring-sky-500/20"
                  }`}
                />
              </div>
            </div>
          )}

          {/* Active Energy Chart */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/40 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">
                Grafik Akumulasi Active Energy (kWh) — {sourceTableShort(activeTable)}
              </h3>
              <div className="flex flex-wrap items-center gap-3 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-sky-500" />
                  Normal
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-rose-600" />
                  Bermasalah (Naik-Turun)
                </span>
              </div>
            </div>

            {loading ? (
              <div className="h-[260px] flex items-center justify-center text-xs font-semibold text-slate-400">
                Memuat data mentah dari database (read-only)...
              </div>
            ) : chartPoints.length === 0 ? (
              <div className="h-[200px] flex items-center justify-center text-xs font-semibold text-slate-400">
                Tidak ada data active_energy pada tabel {activeTable} di rentang ini.
              </div>
            ) : (
              <div className="h-[280px] w-full">
                <Line data={chartData} options={chartOptions} />
              </div>
            )}
          </div>

          {/* Detected Anomalies on this PM */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-4 py-3 bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                Kejadian Naik-Turun / Anomali ({tableAnomalies.length})
              </h3>
              <span className="text-[11px] font-mono text-slate-400">{activeTable}</span>
            </div>

            {tableAnomalies.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                Tidak ada penurunan atau fluktuasi active energy pada rentang ini — akumulasi sehat.
              </div>
            ) : (
              <div className="overflow-x-auto scrollbar-thin">
                <table className="w-full min-w-[660px] text-left text-xs border-collapse">
                  <thead className="bg-slate-50/80 dark:bg-slate-950/40 text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="px-3 py-2.5">Tanggal</th>
                      <th className="px-3 py-2.5">Waktu</th>
                      <th className="px-3 py-2.5">Jenis Masalah</th>
                      <th className="px-3 py-2.5 text-right">Sebelum (kWh)</th>
                      <th className="px-3 py-2.5 text-right">Sesudah (kWh)</th>
                      <th className="px-3 py-2.5 text-right">Selisih (Δ)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {tableAnomalies.map((ev) => {
                      const meta = anomalyTypeMeta(ev.type);
                      return (
                        <tr key={ev.id} className="hover:bg-rose-500/5">
                          <td className="px-3 py-2 font-mono font-semibold text-slate-700 dark:text-slate-200">
                            {ev.date}
                          </td>
                          <td className="px-3 py-2 font-mono font-bold text-rose-600 dark:text-rose-400">
                            {ev.time}
                          </td>
                          <td className="px-3 py-2">
                            <span className={`inline-flex px-2 py-0.5 rounded-md border text-[11px] font-bold ${meta.badgeClass}`}>
                              {meta.shortLabel}
                            </span>
                          </td>
                          <td className="px-3 py-2 text-right font-mono text-slate-600 dark:text-slate-300">
                            {fmtNumber(ev.prevEnergy, 2)}
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-bold text-slate-900 dark:text-white">
                            {fmtNumber(ev.currEnergy, 2)}
                          </td>
                          <td
                            className={`px-3 py-2 text-right font-mono font-bold ${
                              ev.deltaEnergy < 0
                                ? "text-rose-600 dark:text-rose-400"
                                : "text-amber-600 dark:text-amber-400"
                            }`}
                          >
                            {fmtDelta(ev.deltaEnergy)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Latest Raw Readings Table */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-4 py-3 bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                Data Mentah Terbaru ({recentRows.length} dari {activeSeries.length} baris)
              </h3>
              <span className="text-[11px] text-slate-400">Read-only langsung dari DB</span>
            </div>

            <div className="max-h-64 overflow-auto scrollbar-thin">
              <table className="w-full min-w-[640px] text-left text-xs border-collapse">
                <thead className="sticky top-0 bg-slate-100 dark:bg-slate-950 text-[10px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <tr>
                    <th className="px-3 py-2">Timestamp (WIB)</th>
                    <th className="px-3 py-2 text-right">Active Energy (kWh)</th>
                    <th className="px-3 py-2 text-right">Δ kWh</th>
                    <th className="px-3 py-2 text-right">Daya Aktif (kW)</th>
                    <th className="px-3 py-2 text-right">Tegangan L-L (V)</th>
                    <th className="px-3 py-2">Catatan</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {recentRows.map((row) => {
                    const isBad = row.anomaly_type !== null;
                    return (
                      <tr
                        key={`${row.source_table}-${row.id}`}
                        className={
                          isBad
                            ? "bg-rose-500/10 dark:bg-rose-500/15"
                            : "hover:bg-slate-50 dark:hover:bg-slate-800/40"
                        }
                      >
                        <td className="px-3 py-1.5 font-mono text-slate-700 dark:text-slate-200">
                          {row.t_stamp}
                        </td>
                        <td className="px-3 py-1.5 text-right font-mono font-bold text-slate-900 dark:text-white">
                          {fmtNumber(row.active_energy, 2)}
                        </td>
                        <td
                          className={`px-3 py-1.5 text-right font-mono font-semibold ${
                            (row.delta_energy ?? 0) < 0
                              ? "text-rose-600 dark:text-rose-400"
                              : "text-emerald-600 dark:text-emerald-400"
                          }`}
                        >
                          {fmtDelta(row.delta_energy)}
                        </td>
                        <td className="px-3 py-1.5 text-right font-mono text-slate-600 dark:text-slate-300">
                          {fmtNumber(row.active_power_total, 2)}
                        </td>
                        <td className="px-3 py-1.5 text-right font-mono text-slate-600 dark:text-slate-300">
                          {fmtNumber(row.volt_ll, 1)}
                        </td>
                        <td className="px-3 py-1.5 text-[11px] font-semibold">
                          {row.anomaly_type ? (
                            <span className="text-rose-600 dark:text-rose-400">
                              {anomalyTypeMeta(row.anomaly_type).shortLabel}
                            </span>
                          ) : (
                            <span className="text-slate-400">OK</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
