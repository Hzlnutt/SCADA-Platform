import { useEffect, useMemo, useState } from "react";
import { logMachineAudit } from "../../services/audit.client";

export type St3ActiveProcess = "HEATING" | "STERIL" | "COOLING";

export interface St3DurationRecord {
  id: string;
  dbId?: number | null;
  batchKey: string;
  date: string; // YYYY-MM-DD (WIB)
  jumoBatchNumber: string | null;
  jumoPieces: string | null;
  lot: string | null;
  phase: St3ActiveProcess;
  startedAtMs: number;
  endedAtMs: number | null; // null while currently running
  startTime: string; // HH:mm:ss (WIB)
  endTime: string | null; // HH:mm:ss or null while running
  durationSeconds: number;
  isLive?: boolean;
}

export interface St3BatchDurationRow {
  batchKey: string;
  date: string;
  jumoBatchNumber: string | null;
  jumoPieces: string | null;
  lot: string | null;
  heatingSec: number;
  heatingMin: number;
  sterilSec: number;
  sterilMin: number;
  coolingSec: number;
  coolingMin: number;
  totalSec: number;
  totalMin: number;
  startedAtMs: number;
  endedAtMs: number | null;
  startTime: string;
  endTime: string | null;
  activePhase: St3ActiveProcess | null;
  isLive: boolean;
  sessionCount: number;
}

export function formatDurationHms(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function formatLocalDateIso(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function processBadgeMeta(process: St3ActiveProcess): {
  label: string;
  badgeClass: string;
  dotClass: string;
} {
  switch (process) {
    case "HEATING":
      return {
        label: "HEATING",
        badgeClass:
          "bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/35",
        dotClass: "bg-orange-500",
      };
    case "STERIL":
      return {
        label: "STERILIZATION",
        badgeClass:
          "bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/35",
        dotClass: "bg-violet-500",
      };
    case "COOLING":
      return {
        label: "COOLING",
        badgeClass:
          "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/35",
        dotClass: "bg-sky-500",
      };
  }
}

interface St3DurationModalProps {
  open: boolean;
  unitId?: string;
  machineName: string;
  currentProcess: string;
  currentLot: string;
  currentJumoPieces: string | null;
  currentJumoBatchNumber: string | null;
  liveDurationSeconds: number;
  isTimerRunning: boolean;
  activeSession: St3DurationRecord | null;
  batches: St3BatchDurationRow[];
  sessions: St3DurationRecord[];
  loading?: boolean;
  onRefresh?: () => void;
  onClose: () => void;
}

export function St3DurationModal({
  open,
  unitId,
  machineName,
  currentProcess,
  currentLot,
  currentJumoPieces,
  currentJumoBatchNumber,
  liveDurationSeconds,
  isTimerRunning,
  activeSession,
  batches,
  sessions,
  loading = false,
  onRefresh,
  onClose,
}: St3DurationModalProps) {
  const [activeTab, setActiveTab] = useState<"batches" | "sessions">("batches");
  const [search, setSearch] = useState("");
  const [processFilter, setProcessFilter] = useState<"ALL" | St3ActiveProcess>("ALL");
  const [dateFilter, setDateFilter] = useState("");

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  // Synchronize live delta seconds cleanly into active session & active batch without mutating DB history
  const liveDeltaSec = useMemo(() => {
    if (!isTimerRunning || !activeSession) return 0;
    return Math.max(0, liveDurationSeconds - (activeSession.durationSeconds || 0));
  }, [isTimerRunning, activeSession, liveDurationSeconds]);

  const syncedSessions = useMemo<St3DurationRecord[]>(() => {
    return sessions.map((s) => {
      if (isTimerRunning && activeSession && s.id === activeSession.id) {
        return {
          ...s,
          durationSeconds: liveDurationSeconds,
          isLive: true,
        };
      }
      return s;
    });
  }, [sessions, isTimerRunning, activeSession, liveDurationSeconds]);

  const syncedBatches = useMemo<St3BatchDurationRow[]>(() => {
    return batches.map((b) => {
      if (isTimerRunning && activeSession && b.batchKey === activeSession.batchKey) {
        const heatingSec =
          b.heatingSec + (activeSession.phase === "HEATING" ? liveDeltaSec : 0);
        const sterilSec =
          b.sterilSec + (activeSession.phase === "STERIL" ? liveDeltaSec : 0);
        const coolingSec =
          b.coolingSec + (activeSession.phase === "COOLING" ? liveDeltaSec : 0);
        const totalSec = heatingSec + sterilSec + coolingSec;
        return {
          ...b,
          heatingSec,
          heatingMin: Math.round(heatingSec / 60),
          sterilSec,
          sterilMin: Math.round(sterilSec / 60),
          coolingSec,
          coolingMin: Math.round(coolingSec / 60),
          totalSec,
          totalMin: Math.round(totalSec / 60),
          activePhase: activeSession.phase,
          isLive: true,
        };
      }
      return b;
    });
  }, [batches, isTimerRunning, activeSession, liveDeltaSec]);

  const filteredBatches = useMemo(() => {
    const q = search.trim().toLowerCase();
    return syncedBatches.filter((row) => {
      if (dateFilter && row.date !== dateFilter) return false;
      if (processFilter !== "ALL") {
        if (processFilter === "HEATING" && row.heatingSec <= 0) return false;
        if (processFilter === "STERIL" && row.sterilSec <= 0) return false;
        if (processFilter === "COOLING" && row.coolingSec <= 0) return false;
      }
      if (q) {
        const hay = `${row.date} ${row.batchKey} ${row.jumoBatchNumber || ""} ${row.jumoPieces || ""} ${row.lot || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [syncedBatches, search, processFilter, dateFilter]);

  const filteredSessions = useMemo(() => {
    const q = search.trim().toLowerCase();
    return syncedSessions.filter((row) => {
      if (processFilter !== "ALL" && row.phase !== processFilter) return false;
      if (dateFilter && row.date !== dateFilter) return false;
      if (q) {
        const hay = `${row.date} ${row.batchKey} ${row.jumoBatchNumber || ""} ${row.jumoPieces || ""} ${row.lot || ""} ${row.phase} ${row.startTime} ${row.endTime || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [syncedSessions, search, processFilter, dateFilter]);

  const summary = useMemo(() => {
    const totals: Record<St3ActiveProcess, { count: number; seconds: number }> = {
      HEATING: { count: 0, seconds: 0 },
      STERIL: { count: 0, seconds: 0 },
      COOLING: { count: 0, seconds: 0 },
    };
    for (const row of filteredSessions) {
      totals[row.phase].count += 1;
      totals[row.phase].seconds += row.durationSeconds;
    }
    return totals;
  }, [filteredSessions]);

  if (!open) return null;

  const handleExportCsv = () => {
    const escapeCsv = (val: unknown) => {
      const s = String(val ?? "");
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };

    let csv = "";
    let filename = "";

    if (activeTab === "batches") {
      const headers = [
        "No",
        "Tanggal",
        "Jumo Batch Number",
        "Batch Key",
        "Jumo Pieces / LOT",
        "Heating (Menit)",
        "Heating (JJ:MM:DD)",
        "Sterilization (Menit)",
        "Sterilization (JJ:MM:DD)",
        "Cooling (Menit)",
        "Cooling (JJ:MM:DD)",
        "Total (Menit)",
        "Total (JJ:MM:DD)",
        "Mulai",
        "Selesai",
      ];
      const rows = filteredBatches.map((row, idx) => [
        idx + 1,
        row.date,
        row.jumoBatchNumber || "—",
        row.batchKey,
        row.jumoPieces || row.lot || "—",
        row.heatingMin,
        formatDurationHms(row.heatingSec),
        row.sterilMin,
        formatDurationHms(row.sterilSec),
        row.coolingMin,
        formatDurationHms(row.coolingSec),
        row.totalMin,
        formatDurationHms(row.totalSec),
        row.startTime,
        row.isLive ? "Sedang Berjalan" : row.endTime || "—",
      ]);
      csv = [headers, ...rows].map((r) => r.map(escapeCsv).join(",")).join("\n");
      filename = `st3-duration-batch_${formatLocalDateIso(Date.now())}.csv`;
    } else {
      const headers = [
        "No",
        "Tanggal",
        "Jumo Batch Number",
        "Batch Key",
        "Jumo Pieces / LOT",
        "Proses",
        "Mulai",
        "Selesai",
        "Durasi (JJ:MM:DD)",
        "Durasi (Menit)",
      ];
      const rows = filteredSessions.map((row, idx) => [
        idx + 1,
        row.date,
        row.jumoBatchNumber || "—",
        row.batchKey,
        row.jumoPieces || row.lot || "—",
        row.phase,
        row.startTime,
        row.isLive ? "Sedang Berjalan" : row.endTime || "—",
        formatDurationHms(row.durationSeconds),
        Math.round(row.durationSeconds / 60),
      ]);
      csv = [headers, ...rows].map((r) => r.map(escapeCsv).join(",")).join("\n");
      filename = `st3-duration-sessions_${formatLocalDateIso(Date.now())}.csv`;
    }

    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    if (unitId) {
      logMachineAudit(unitId, "export.csv_st3_duration", {
        fileName: filename,
        tab: activeTab,
        rowCount: activeTab === "batches" ? filteredBatches.length : filteredSessions.length,
        description: `Export CSV List Duration ST-3 (${activeTab === "batches" ? "Per Batch" : "Rincian Sesi"} — ${activeTab === "batches" ? filteredBatches.length : filteredSessions.length} baris)`
      });
    }
  };

  const renderPhaseCell = (
    sec: number,
    min: number,
    isActivePhase: boolean,
    colorClass: string
  ) => {
    if (sec <= 0 && !isActivePhase) {
      return (
        <div className="text-right font-mono">
          <div className="text-sm font-bold text-slate-400 dark:text-slate-600">0 mnt</div>
          <div className="text-[11px] text-slate-400/80 dark:text-slate-600">00:00:00</div>
        </div>
      );
    }
    return (
      <div className="text-right font-mono">
        <div className={`inline-flex items-center justify-end gap-1.5 text-sm font-extrabold ${colorClass}`}>
          {isActivePhase && <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />}
          <span>{min} mnt</span>
        </div>
        <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">
          {formatDurationHms(sec)}
        </div>
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-3 sm:p-6"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-5xl max-h-[90vh] overflow-y-auto scrollbar-thin rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="sticky top-0 z-20 px-4 sm:px-5 py-4 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-2 py-0.5 rounded-md bg-sky-500/15 text-sky-700 dark:text-sky-300 font-mono text-xs font-extrabold">
                ST-3
              </span>
              <h2 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white truncate">
                List of Duration ST-3 Process — {machineName}
              </h2>
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 border border-emerald-500/25 px-2.5 py-0.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                24/7 PostgreSQL
              </span>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[13px] text-slate-600 dark:text-slate-400">
              <span>
                Status saat ini:{" "}
                <strong
                  className={
                    currentProcess === "STANDBY"
                      ? "text-amber-600 dark:text-amber-400"
                      : "text-emerald-600 dark:text-emerald-400"
                  }
                >
                  {currentProcess}
                </strong>
              </span>
              <span>•</span>
              <span>
                Jumo Batch:{" "}
                <strong className="font-mono text-slate-800 dark:text-slate-100">
                  {currentJumoBatchNumber || "—"}
                </strong>
              </span>
              <span>•</span>
              <span>
                Jumo Pieces / LOT:{" "}
                <strong className="text-slate-800 dark:text-slate-100">
                  {currentJumoPieces || currentLot}
                </strong>
              </span>
              {isTimerRunning && activeSession && (
                <>
                  <span>•</span>
                  <span className="inline-flex items-center gap-1.5 font-mono font-bold text-emerald-600 dark:text-emerald-400">
                    <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                    {formatDurationHms(liveDurationSeconds)}
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                disabled={loading}
                className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 transition cursor-pointer"
                title="Muat ulang data dari database"
              >
                {loading ? "Memuat..." : "↻ Refresh"}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
              aria-label="Tutup modal List Duration"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.4">
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 space-y-4">
          {/* Status Info Banner */}
          <div className="rounded-xl border border-sky-500/25 bg-sky-500/[0.06] px-4 py-3 text-xs font-medium text-sky-900 dark:text-sky-200 flex flex-wrap items-center justify-between gap-2">
            <span>
              <strong>Pencatatan Server 24/7 (PostgreSQL):</strong> Durasi <strong>Heating</strong>,{" "}
              <strong>Sterilization</strong>, dan <strong>Cooling</strong> dicatat otomatis per detik di server dari
              endpoint <code>cooling3</code>, otomatis berhenti saat <strong>STANDBY</strong>, dan dikelompokkan per
              Batch (<strong>Jumo Batch Number</strong> terdeteksi otomatis begitu tag tersedia di API).
            </span>
          </div>

          {/* 3 Summary Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {(["HEATING", "STERIL", "COOLING"] as St3ActiveProcess[]).map((proc) => {
              const meta = processBadgeMeta(proc);
              const item = summary[proc];
              return (
                <button
                  key={proc}
                  type="button"
                  onClick={() => setProcessFilter((prev) => (prev === proc ? "ALL" : proc))}
                  className={`text-left rounded-xl border p-3.5 transition cursor-pointer ${
                    processFilter === proc
                      ? "border-sky-500 bg-sky-500/10"
                      : "border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 hover:border-sky-400"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md border text-[11px] font-extrabold ${meta.badgeClass}`}>
                      <span className={`w-1.5 h-1.5 rounded-full ${meta.dotClass}`} />
                      {meta.label}
                    </span>
                    <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                      {item.count} sesi
                    </span>
                  </div>
                  <div className="mt-2.5 flex items-baseline justify-between gap-2">
                    <span className="text-xl font-extrabold font-mono text-slate-900 dark:text-white">
                      {formatDurationHms(item.seconds)}
                    </span>
                    <span className="text-xs font-mono font-bold text-slate-500 dark:text-slate-400">
                      ({Math.round(item.seconds / 60)} mnt)
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* View Mode Tabs + Filter & Action Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-thin whitespace-nowrap rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-950 p-1">
              <button
                type="button"
                onClick={() => setActiveTab("batches")}
                className={`px-3 py-1.5 rounded-lg text-xs font-extrabold transition cursor-pointer ${
                  activeTab === "batches"
                    ? "bg-sky-600 text-white shadow-sm"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                }`}
              >
                Per Batch / Jumo ({filteredBatches.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("sessions")}
                className={`px-3 py-1.5 rounded-lg text-xs font-extrabold transition cursor-pointer ${
                  activeTab === "sessions"
                    ? "bg-sky-600 text-white shadow-sm"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                }`}
              >
                Rincian Sesi ({filteredSessions.length})
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 flex-1 justify-end min-w-[220px]">
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari Jumo Batch, LOT, tanggal..."
                className="w-full sm:w-[215px] px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-semibold text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-500/30"
              />
              <select
                value={processFilter}
                onChange={(e) => setProcessFilter(e.target.value as any)}
                className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200"
              >
                <option value="ALL">Semua Proses</option>
                <option value="HEATING">HEATING</option>
                <option value="STERIL">STERILIZATION</option>
                <option value="COOLING">COOLING</option>
              </select>
              <input
                type="date"
                value={dateFilter}
                onChange={(e) => setDateFilter(e.target.value)}
                className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200"
              />
              {(search || processFilter !== "ALL" || dateFilter) && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch("");
                    setProcessFilter("ALL");
                    setDateFilter("");
                  }}
                  className="px-2.5 py-1.5 rounded-xl text-xs font-bold text-slate-500 hover:text-sky-600 cursor-pointer"
                >
                  Reset
                </button>
              )}
              <button
                type="button"
                onClick={handleExportCsv}
                disabled={activeTab === "batches" ? filteredBatches.length === 0 : filteredSessions.length === 0}
                className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-bold cursor-pointer transition"
              >
                Export CSV
              </button>
            </div>
          </div>

          {/* Table Content */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="overflow-x-auto scrollbar-thin">
              {activeTab === "batches" ? (
                <table className="w-full min-w-[780px] text-left text-[13px] border-collapse">
                  <thead className="bg-slate-50 dark:bg-slate-950/70 text-xs uppercase tracking-wider text-slate-600 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="px-3.5 py-3 w-12">No</th>
                      <th className="px-3.5 py-3">Tanggal</th>
                      <th className="px-3.5 py-3">Jumo Batch Number</th>
                      <th className="px-3.5 py-3">Jumo Pieces / LOT</th>
                      <th className="px-3.5 py-3 text-right">Heating</th>
                      <th className="px-3.5 py-3 text-right">Sterilization</th>
                      <th className="px-3.5 py-3 text-right">Cooling</th>
                      <th className="px-3.5 py-3 text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody translate="no" className="notranslate divide-y divide-slate-100 dark:divide-slate-800/80">
                    {filteredBatches.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-4 py-12 text-center text-slate-400 font-semibold">
                          {loading
                            ? "Memuat riwayat durasi ST-3 dari PostgreSQL..."
                            : "Belum ada riwayat batch proses ST-3 tercatat di database."}
                          <div className="mt-1 text-[11px] font-normal text-slate-400">
                            Server otomatis merekam begitu <strong>PROSES ST</strong> berpindah dari{" "}
                            <strong>STANDBY</strong> ke <strong>HEATING</strong>, <strong>STERIL</strong>, atau{" "}
                            <strong>COOLING</strong>.
                          </div>
                        </td>
                      </tr>
                    ) : (
                      filteredBatches.map((row, idx) => (
                        <tr
                          key={row.batchKey}
                          className={
                            row.isLive
                              ? "bg-emerald-500/[0.06] hover:bg-emerald-500/[0.1]"
                              : "hover:bg-slate-50 dark:hover:bg-slate-800/40"
                          }
                        >
                          <td className="px-3.5 py-2.5 font-mono text-slate-500 dark:text-slate-400">
                            {idx + 1}
                          </td>
                          <td className="px-3.5 py-2.5 whitespace-nowrap">
                            <div className="font-mono font-bold text-slate-800 dark:text-slate-100">
                              {row.date}
                            </div>
                            <div className="font-mono text-xs text-slate-500 dark:text-slate-400">
                              {row.startTime} – {row.isLive ? "Aktif" : row.endTime || "—"}
                            </div>
                          </td>
                          <td className="px-3.5 py-2.5 whitespace-nowrap">
                            {row.jumoBatchNumber ? (
                              <span className="font-mono text-[13px] font-extrabold text-sky-700 dark:text-sky-300 bg-sky-500/10 border border-sky-500/20 px-2 py-0.5 rounded-md">
                                {row.jumoBatchNumber}
                              </span>
                            ) : (
                              <div>
                                <span className="font-mono text-[13px] font-bold text-slate-700 dark:text-slate-200">
                                  {row.batchKey}
                                </span>
                                <div className="text-xs text-slate-500 dark:text-slate-400">
                                  Jumo Batch: — (belum di API)
                                </div>
                              </div>
                            )}
                          </td>
                          <td className="px-3.5 py-2.5 whitespace-nowrap">
                            <div className="font-bold text-slate-800 dark:text-slate-100">
                              {row.jumoPieces || row.lot || "—"}
                            </div>
                            {row.isLive && row.activePhase && (
                              <span className="mt-0.5 inline-flex items-center gap-1 text-xs font-extrabold text-emerald-600 dark:text-emerald-400">
                                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                                Sedang {row.activePhase}
                              </span>
                            )}
                          </td>
                          <td className="px-3.5 py-2.5 whitespace-nowrap">
                            {renderPhaseCell(
                              row.heatingSec,
                              row.heatingMin,
                              row.isLive && row.activePhase === "HEATING",
                              "text-orange-600 dark:text-orange-400"
                            )}
                          </td>
                          <td className="px-3.5 py-2.5 whitespace-nowrap">
                            {renderPhaseCell(
                              row.sterilSec,
                              row.sterilMin,
                              row.isLive && row.activePhase === "STERIL",
                              "text-violet-600 dark:text-violet-400"
                            )}
                          </td>
                          <td className="px-3.5 py-2.5 whitespace-nowrap">
                            {renderPhaseCell(
                              row.coolingSec,
                              row.coolingMin,
                              row.isLive && row.activePhase === "COOLING",
                              "text-sky-600 dark:text-sky-400"
                            )}
                          </td>
                          <td className="px-3.5 py-2.5 whitespace-nowrap">
                            {renderPhaseCell(
                              row.totalSec,
                              row.totalMin,
                              row.isLive,
                              "text-slate-900 dark:text-white"
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              ) : (
                <table className="w-full min-w-[740px] text-left text-[13px] border-collapse">
                  <thead className="bg-slate-50 dark:bg-slate-950/70 text-xs uppercase tracking-wider text-slate-600 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="px-3.5 py-3 w-12">No</th>
                      <th className="px-3.5 py-3">Tanggal</th>
                      <th className="px-3.5 py-3">Jumo Batch</th>
                      <th className="px-3.5 py-3">Jumo Pieces / LOT</th>
                      <th className="px-3.5 py-3">Proses</th>
                      <th className="px-3.5 py-3">Mulai</th>
                      <th className="px-3.5 py-3">Selesai</th>
                      <th className="px-3.5 py-3 text-right">Durasi</th>
                    </tr>
                  </thead>
                  <tbody translate="no" className="notranslate divide-y divide-slate-100 dark:divide-slate-800/80">
                    {filteredSessions.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="px-4 py-12 text-center text-slate-400 font-semibold">
                          Belum ada rincian sesi durasi ST-3 tercatat di database.
                        </td>
                      </tr>
                    ) : (
                      filteredSessions.map((row, idx) => {
                        const meta = processBadgeMeta(row.phase);
                        return (
                          <tr
                            key={row.id}
                            className={
                              row.isLive
                                ? "bg-emerald-500/[0.06] hover:bg-emerald-500/[0.1]"
                                : "hover:bg-slate-50 dark:hover:bg-slate-800/40"
                            }
                          >
                            <td className="px-3.5 py-2.5 font-mono text-slate-500 dark:text-slate-400">
                              {idx + 1}
                            </td>
                            <td className="px-3.5 py-2.5 font-mono font-bold text-slate-800 dark:text-slate-100 whitespace-nowrap">
                              {row.date}
                            </td>
                            <td className="px-3.5 py-2.5 font-mono font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap">
                              {row.jumoBatchNumber || row.batchKey}
                            </td>
                            <td className="px-3.5 py-2.5 font-bold text-slate-800 dark:text-slate-100 whitespace-nowrap">
                              {row.jumoPieces || row.lot || "—"}
                            </td>
                            <td className="px-3.5 py-2.5 whitespace-nowrap">
                              <span
                                className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[11px] font-extrabold ${meta.badgeClass}`}
                              >
                                <span
                                  className={`w-1.5 h-1.5 rounded-full ${meta.dotClass} ${
                                    row.isLive ? "animate-pulse" : ""
                                  }`}
                                />
                                {meta.label}
                              </span>
                            </td>
                            <td className="px-3.5 py-2.5 font-mono text-slate-700 dark:text-slate-300 whitespace-nowrap">
                              {row.startTime}
                            </td>
                            <td className="px-3.5 py-2.5 font-mono whitespace-nowrap">
                              {row.isLive ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 text-[11px] font-extrabold">
                                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                                  Sedang Berjalan
                                </span>
                              ) : (
                                <span className="text-slate-700 dark:text-slate-300">
                                  {row.endTime || "—"}
                                </span>
                              )}
                            </td>
                            <td className="px-3.5 py-2.5 text-right font-mono whitespace-nowrap">
                              <div className="font-extrabold text-slate-900 dark:text-white">
                                {formatDurationHms(row.durationSeconds)}
                              </div>
                              <div className="text-xs text-slate-500 dark:text-slate-400">
                                {Math.round(row.durationSeconds / 60)} mnt
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span>
              {activeTab === "batches"
                ? `Menampilkan ${filteredBatches.length} batch proses ST-3 (tersimpan permanen di PostgreSQL)`
                : `Menampilkan ${filteredSessions.length} sesi proses ST-3 (tersimpan permanen di PostgreSQL)`}
            </span>
            <span>Format durasi: Menit & JJ:MM:DD (WIB)</span>
          </div>
        </div>
      </div>
    </div>
  );
}
