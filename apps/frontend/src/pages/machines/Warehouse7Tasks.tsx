import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { getJson, patchJson, postJson } from "../../services/api.client";
import { useAuthStore } from "../../store/auth.store";
import { useTranslation } from "../../i18n/useTranslation";
import type {
  Wh7PmActivity,
  Wh7PmOverviewPayload,
  Wh7PmSubmission
} from "../../types/warehouse7Pm";

const MONTH_ID = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agt", "Sep", "Okt", "Nov", "Des"];

function formatIsoDateId(iso: string | null): string {
  if (!iso) return "—";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  return `${m[3]} ${MONTH_ID[Math.max(0, Math.min(11, Number(m[2]) - 1))]} ${m[1]}`;
}

function formatDateTimeWib(raw: string | null): string {
  if (!raw) return "—";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return (
    d.toLocaleString("id-ID", {
      timeZone: "Asia/Jakarta",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    }) + " WIB"
  );
}

function getLocalDatetimeInputNow(): string {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || "00";
  const hr = String(Number(get("hour")) % 24).padStart(2, "0");
  return `${get("year")}-${get("month")}-${get("day")}T${hr}:${get("minute")}`;
}

function getFindingsPlaceholder(code: string, isEn: boolean): string {
  if (isEn) {
    if (code === "kompressor_tekanan") return "e.g. Suction 65 PSI, Discharge 240 PSI — within normal spec";
    if (code === "kompressor_ampere") return "e.g. Phase R 18.2A, S 18.5A, T 18.1A — balanced";
    if (code === "thermal_gun") return "e.g. Max panel terminal temp 38.4°C — no hotspot detected";
    if (code === "blower_ahu") return "e.g. Belt tension normal, motor current 6.4A, no abnormal vibration";
    return "e.g. Coil & filter dust cleaned, drain line clear, airflow normal";
  }
  if (code === "kompressor_tekanan") return "cth: Tekanan Suction 65 PSI, Discharge 240 PSI — normal sesuai standar";
  if (code === "kompressor_ampere") return "cth: Arus Fasa R 18,2 A, S 18,5 A, T 18,1 A — seimbang & normal";
  if (code === "thermal_gun") return "cth: Suhu maks terminal panel 38,4 °C — tidak ditemukan hotspot";
  if (code === "blower_ahu") return "cth: V-belt baik, bearing tidak berisik, arus blower 6,4 A normal";
  return "cth: Koil & filter sudah dicuci bersih, saluran drain lancar, airflow optimal";
}

export default function Warehouse7Tasks() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { language } = useTranslation();
  const isEn = language === "en";
  const user = useAuthStore((s) => s.user);

  const [overview, setOverview] = useState<Wh7PmOverviewPayload | null>(null);
  const [submissions, setSubmissions] = useState<Wh7PmSubmission[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Selected PM activity for submission form
  const initialActivityParam = searchParams.get("activity") || "";
  const initialTabParam = searchParams.get("tab") || "";
  const [selectedActivityCode, setSelectedActivityCode] = useState<string>(initialActivityParam);

  // Submission Form State
  const [selectedUnits, setSelectedUnits] = useState<string[]>([]);
  const [performedAt, setPerformedAt] = useState<string>(() => getLocalDatetimeInputNow());
  const [technicianName, setTechnicianName] = useState<string>(() => user?.name || "");
  const [findings, setFindings] = useState("");
  const [actionTaken, setActionTaken] = useState("");
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Review & Filter State
  const [statusFilter, setStatusFilter] = useState<"pending_approval" | "approved" | "rejected" | "all">(
    initialTabParam === "pending" ? "pending_approval" : "pending_approval"
  );
  const [activityFilter, setActivityFilter] = useState<string>("all");
  const [reviewNotesMap, setReviewNotesMap] = useState<Record<number, string>>({});
  const [reviewingId, setReviewingId] = useState<number | null>(null);

  // Feedback Banners
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (user?.name && !technicianName) {
      setTechnicianName(user.name);
    }
  }, [user?.name, technicianName]);

  const fetchAll = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    try {
      const [ovRes, subRes] = await Promise.all([
        getJson<{ success: boolean; data: Wh7PmOverviewPayload }>(
          `/warehouse/wh7/pm/overview?_t=${Date.now()}`
        ),
        getJson<{ success: boolean; data: Wh7PmSubmission[] }>(
          `/warehouse/wh7/pm/submissions?_t=${Date.now()}`
        )
      ]);
      if (ovRes?.data) {
        setOverview(ovRes.data);
        setSelectedActivityCode((prev) => {
          if (prev && ovRes.data.activities.some((a) => a.code === prev)) return prev;
          return ovRes.data.activities[0]?.code || "";
        });
      }
      if (Array.isArray(subRes?.data)) {
        setSubmissions(subRes.data);
      }
    } catch (err: any) {
      const raw = String(err?.message || "");
      const friendly = /<html|502 Bad Gateway|503 Service|504 Gateway/i.test(raw)
        ? isEn
          ? "Backend server is temporarily unavailable (502 Bad Gateway). Please retry in a moment."
          : "Server backend sedang tidak merespons (502 Bad Gateway). Silakan muat ulang beberapa saat lagi."
        : raw || "Gagal memuat data Tugas PM WH-7.";
      setErrorMsg(friendly);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchAll();
    const iv = setInterval(() => fetchAll(false), 30000);
    return () => clearInterval(iv);
  }, [fetchAll]);

  // Sync URL query params if user clicked a specific activity from Maintenance
  useEffect(() => {
    const paramAct = searchParams.get("activity");
    const paramTab = searchParams.get("tab");
    if (paramAct) {
      setSelectedActivityCode(paramAct);
    }
    if (paramTab === "pending") {
      setStatusFilter("pending_approval");
      if (paramAct) setActivityFilter(paramAct);
    }
  }, [searchParams]);

  const activities = overview?.activities || [];
  const selectedActivity: Wh7PmActivity | undefined = useMemo(
    () => activities.find((a) => a.code === selectedActivityCode) || activities[0],
    [activities, selectedActivityCode]
  );

  // Reset selected units cleanly when switching activity (keep only unlocked units)
  useEffect(() => {
    setSelectedUnits([]);
  }, [selectedActivity?.code, selectedActivity?.currentCycleNo]);

  const approvedUnitSet = useMemo(
    () => new Set(selectedActivity?.approvedUnits || []),
    [selectedActivity]
  );
  const pendingUnitSet = useMemo(
    () => new Set(selectedActivity?.pendingUnits || []),
    [selectedActivity]
  );

  const availableUnits = useMemo(() => {
    if (!selectedActivity) return [];
    return selectedActivity.unitItems.filter(
      (u) => !approvedUnitSet.has(u) && !pendingUnitSet.has(u)
    );
  }, [selectedActivity, approvedUnitSet, pendingUnitSet]);

  const toggleUnit = (unitLabel: string) => {
    if (approvedUnitSet.has(unitLabel) || pendingUnitSet.has(unitLabel)) return;
    setSelectedUnits((prev) =>
      prev.includes(unitLabel) ? prev.filter((u) => u !== unitLabel) : [...prev, unitLabel]
    );
  };

  const handleSelectAllAvailable = () => {
    setSelectedUnits(availableUnits);
  };

  const handleClearSelection = () => {
    setSelectedUnits([]);
  };

  const handleActivitySelectChange = (code: string) => {
    setSelectedActivityCode(code);
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set("activity", code);
    setSearchParams(nextParams, { replace: true });
  };

  const handleSubmitReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedActivity) return;
    if (selectedUnits.length === 0) {
      setErrorMsg(
        isEn
          ? "Please select at least 1 equipment unit on the checklist."
          : "Pilih minimal 1 unit peralatan pada checklist sebelum mengirim laporan."
      );
      return;
    }
    if (!actionTaken.trim()) {
      setErrorMsg(
        isEn
          ? "Please describe the maintenance action performed."
          : "Tindakan pemeliharaan yang dilakukan wajib diisi."
      );
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await postJson<{ success: boolean; message?: string }>(
        "/warehouse/wh7/pm/submissions",
        {
          activityCode: selectedActivity.code,
          performedAt: new Date(performedAt).toISOString(),
          unitsChecked: selectedUnits,
          technicianName: technicianName.trim() || user?.name || "Operator",
          findings: findings.trim(),
          actionTaken: actionTaken.trim(),
          notes: notes.trim()
        }
      );
      setSuccessMsg(
        res?.message ||
          (isEn
            ? "PM report submitted! Waiting for Unit Head HVAC approval."
            : "Laporan PM berhasil dikirim! Menunggu konfirmasi Unit Head HVAC.")
      );
      setSelectedUnits([]);
      setFindings("");
      setActionTaken("");
      setNotes("");
      setPerformedAt(getLocalDatetimeInputNow());
      setStatusFilter("pending_approval");
      await fetchAll(false);
    } catch (err: any) {
      let msg = err?.message || "Gagal mengirim laporan PM.";
      try {
        const parsed = JSON.parse(msg);
        if (parsed?.error) msg = parsed.error;
      } catch {
        // plain string
      }
      setErrorMsg(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleReviewSubmission = async (sub: Wh7PmSubmission, action: "approve" | "reject") => {
    setReviewingId(sub.id);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await patchJson<{
        success: boolean;
        message?: string;
      }>(`/warehouse/wh7/pm/submissions/${sub.id}/review`, {
        action,
        reviewNotes: (reviewNotesMap[sub.id] || "").trim()
      });
      setSuccessMsg(
        res?.message ||
          (action === "approve"
            ? isEn
              ? "Report approved."
              : "Laporan berhasil disetujui."
            : isEn
            ? "Report rejected."
            : "Laporan ditolak.")
      );
      setReviewNotesMap((prev) => {
        const copy = { ...prev };
        delete copy[sub.id];
        return copy;
      });
      await fetchAll(false);
    } catch (err: any) {
      let msg = err?.message || "Gagal memproses review laporan.";
      try {
        const parsed = JSON.parse(msg);
        if (parsed?.error) msg = parsed.error;
      } catch {
        // plain string
      }
      setErrorMsg(msg);
    } finally {
      setReviewingId(null);
    }
  };

  const statusCounts = useMemo(() => {
    let pending = 0;
    let approved = 0;
    let rejected = 0;
    for (const s of submissions) {
      if (s.status === "pending_approval") pending++;
      else if (s.status === "approved") approved++;
      else if (s.status === "rejected") rejected++;
    }
    return { pending, approved, rejected, all: submissions.length };
  }, [submissions]);

  const filteredSubmissions = useMemo(() => {
    return submissions.filter((s) => {
      if (statusFilter !== "all" && s.status !== statusFilter) return false;
      if (activityFilter !== "all" && s.activityCode !== activityFilter) return false;
      return true;
    });
  }, [submissions, statusFilter, activityFilter]);

  const canSubmit = Boolean(overview?.permissions?.canSubmit);
  const canApprove = Boolean(overview?.permissions?.canApprove);
  const retentionYear = overview?.retentionYear ?? new Date().getFullYear();

  // Helper to predict if approving a pending submission completes 100% of its cycle
  const willCompleteCycleOnApprove = (sub: Wh7PmSubmission): boolean => {
    const act = activities.find((a) => a.code === sub.activityCode);
    if (!act || act.currentCycleNo !== sub.cycleNo) return false;
    const union = new Set<string>([...act.approvedUnits, ...sub.unitsChecked]);
    return union.size >= act.unitCount;
  };

  if (loading && !overview) {
    return (
      <div className="rounded-2xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 p-10 text-center shadow-sm">
        <div className="inline-flex items-center gap-2 text-sm font-bold text-[#1f6fb5] dark:text-sky-400 animate-pulse">
          <svg className="w-4 h-4 animate-spin" viewBox="0 0 24 24" fill="none">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3.5" />
            <path className="opacity-85" fill="currentColor" d="M4 12a8 8 0 018-8v3.5A4.5 4.5 0 007.5 12H4z" />
          </svg>
          {isEn ? "Loading WH-7 Maintenance Tasks..." : "Memuat Tugas & Approval PM Warehouse 7..."}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 pb-6">
      {/* Header Banner */}
      <div className="rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 px-4 py-3 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm sm:text-base font-extrabold text-[#002b5c] dark:text-slate-100 tracking-tight">
              {isEn
                ? "Field Maintenance Tasks & Approval — Warehouse 7 (WH-7)"
                : "Tugas Lapangan & Approval PM — Warehouse 7 (WH-7)"}
            </h2>
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold border ${
                canApprove
                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35"
                  : "bg-[#e8f3ff] dark:bg-sky-500/15 text-[#1f6fb5] dark:text-sky-300 border-[#acd3ff] dark:border-sky-500/30"
              }`}
            >
              {canApprove
                ? isEn
                  ? "Approver Access (Unit Head HVAC / Admin)"
                  : "Akses Approval (Unit Head HVAC / Admin)"
                : isEn
                ? "Operator / Field Engineer"
                : "Operator / Engineer Lapangan"}
            </span>
          </div>
          <p className="text-[11px] font-medium text-[#47729f] dark:text-slate-400 mt-0.5">
            {isEn
              ? "Operators submit unit-by-unit PM reports; Unit Head HVAC reviews & approves to complete the cycle and automatically reset the next schedule timer."
              : "Operator / engineer mengisi laporan per unit; setelah diperiksa & disetujui Unit Head HVAC hingga 100% unit selesai, timer jadwal PM berikutnya otomatis dihitung ulang."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => navigate("/machines/hvac-warehouse/hvac-wh-7/maintenance")}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11px] font-bold bg-[#f4f9ff] hover:bg-[#e8f3ff] dark:bg-slate-900 dark:hover:bg-slate-800 text-[#002b5c] dark:text-slate-200 border border-[#acd3ff]/80 dark:border-slate-700 transition cursor-pointer"
          >
            <span>←</span>
            <span>{isEn ? "Back to PM Dashboard" : "Kembali ke Dashboard PM"}</span>
          </button>

          <button
            type="button"
            onClick={() => fetchAll(true)}
            disabled={refreshing}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-[#1f6fb5] hover:bg-[#175a96] text-white transition cursor-pointer disabled:opacity-60"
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
            <span>{isEn ? "Refresh" : "Muat Ulang"}</span>
          </button>
        </div>
      </div>

      {/* Feedback Alerts */}
      {successMsg && (
        <div className="rounded-xl bg-emerald-500/15 border border-emerald-500/35 px-4 py-2.5 text-xs font-bold text-emerald-700 dark:text-emerald-300 flex items-center justify-between gap-2">
          <span>{successMsg}</span>
          <button
            type="button"
            onClick={() => setSuccessMsg(null)}
            className="font-extrabold hover:opacity-70 cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}
      {errorMsg && (
        <div className="rounded-xl bg-rose-500/15 border border-rose-500/35 px-4 py-2.5 text-xs font-bold text-rose-700 dark:text-rose-300 flex items-center justify-between gap-2">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="font-extrabold hover:opacity-70 cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      {/* Main 2-Column Workspace */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* LEFT COLUMN (5/12): Field Engineer / Operator PM Submission Form */}
        <div className="xl:col-span-5 rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 shadow-sm overflow-hidden">
          <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f4f9ff]/70 dark:bg-slate-900/70 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-[#1f6fb5]/12 text-[#1f6fb5] dark:text-sky-400 flex items-center justify-center shrink-0">
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                </svg>
              </div>
              <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100">
                {isEn ? "Submit Field Maintenance Report" : "Formulir Laporan Preventive Maintenance"}
              </h3>
            </div>
          </div>

          <form onSubmit={handleSubmitReport} className="p-4 space-y-4">
            {/* Activity Selector */}
            <div>
              <label className="block text-[11px] font-extrabold uppercase tracking-wider text-[#47729f] dark:text-slate-400 mb-1.5">
                {isEn ? "Select PM Activity" : "Pilih Aktivitas Maintenance"}
              </label>
              <select
                value={selectedActivity?.code || ""}
                onChange={(e) => handleActivitySelectChange(e.target.value)}
                className="w-full rounded-xl border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-extrabold text-[#002b5c] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#1f6fb5]"
              >
                {activities.map((a) => (
                  <option key={a.code} value={a.code}>
                    {a.title} — {a.unitLabel} ({a.frequencyLabel})
                  </option>
                ))}
              </select>
            </div>

            {/* Selected Activity Summary Pill */}
            {selectedActivity && (
              <div className="rounded-xl bg-[#f4f9ff] dark:bg-slate-900/80 border border-[#acd3ff]/70 dark:border-slate-800 p-3 grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-[11px]">
                <div>
                  <div className="text-[10px] font-bold uppercase text-[#47729f] dark:text-slate-500">
                    {isEn ? "Frequency" : "Frekuensi"}
                  </div>
                  <div className="font-extrabold text-[#002b5c] dark:text-slate-100 mt-0.5">
                    {selectedActivity.frequencyLabel}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] font-bold uppercase text-[#47729f] dark:text-slate-500">
                    {isEn ? "Next Due" : "Jadwal Berikutnya"}
                  </div>
                  <div className="font-mono font-extrabold text-[#1f6fb5] dark:text-sky-400 mt-0.5">
                    {formatIsoDateId(selectedActivity.nextDueDate)}
                  </div>
                </div>
                <div className="col-span-2 sm:col-span-1">
                  <div className="text-[10px] font-bold uppercase text-[#47729f] dark:text-slate-500">
                    {isEn ? "Cycle Approved" : "Unit Siklus Ini"}
                  </div>
                  <div className="font-mono font-extrabold text-emerald-600 dark:text-emerald-400 mt-0.5">
                    {selectedActivity.approvedUnits.length} / {selectedActivity.unitCount} {isEn ? "done" : "selesai"}
                  </div>
                </div>
              </div>
            )}

            {/* Per-Unit Interactive Checklist */}
            {selectedActivity && (
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <label className="text-[11px] font-extrabold uppercase tracking-wider text-[#47729f] dark:text-slate-400">
                    {isEn ? "Unit Checklist" : "Checklist Unit Dikerjakan"} ({selectedUnits.length}/{availableUnits.length}{" "}
                    {isEn ? "selected" : "dipilih"})
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={handleSelectAllAvailable}
                      disabled={availableUnits.length === 0}
                      className="px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-[#e8f3ff] hover:bg-[#d6e9ff] dark:bg-sky-500/15 dark:hover:bg-sky-500/25 text-[#1f6fb5] dark:text-sky-300 transition cursor-pointer disabled:opacity-40"
                    >
                      {isEn ? "Select All Open" : "Pilih Semua Tersisa"}
                    </button>
                    <button
                      type="button"
                      onClick={handleClearSelection}
                      disabled={selectedUnits.length === 0}
                      className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition cursor-pointer disabled:opacity-40"
                    >
                      {isEn ? "Clear" : "Reset"}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-[210px] overflow-y-auto pr-1 scrollbar-thin">
                  {selectedActivity.unitItems.map((unitName) => {
                    const isApproved = approvedUnitSet.has(unitName);
                    const isPending = pendingUnitSet.has(unitName);
                    const isChecked = selectedUnits.includes(unitName);

                    return (
                      <button
                        key={unitName}
                        type="button"
                        disabled={isApproved || isPending || !canSubmit}
                        onClick={() => toggleUnit(unitName)}
                        className={`rounded-lg px-2.5 py-2 text-left text-[11px] font-bold border transition flex items-center justify-between gap-1.5 ${
                          isApproved
                            ? "bg-emerald-500/12 border-emerald-500/35 text-emerald-700 dark:text-emerald-300 cursor-default"
                            : isPending
                            ? "bg-amber-500/12 border-amber-500/35 text-amber-700 dark:text-amber-300 cursor-default"
                            : isChecked
                            ? "bg-[#1f6fb5] border-[#1f6fb5] text-white shadow-sm cursor-pointer"
                            : "bg-white dark:bg-slate-900 border-[#acd3ff]/80 dark:border-slate-700 text-[#002b5c] dark:text-slate-200 hover:border-[#1f6fb5] cursor-pointer"
                        }`}
                      >
                        <span className="truncate">{unitName}</span>
                        <span className="shrink-0 text-[10px] font-extrabold">
                          {isApproved ? "✓" : isPending ? "⏳" : isChecked ? "✓" : "+"}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-3 mt-2 text-[10px] font-semibold text-[#47729f] dark:text-slate-400">
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2 h-2 rounded-full bg-emerald-500" />
                    {isEn ? "Approved" : "Disetujui"} ({selectedActivity.approvedUnits.length})
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2 h-2 rounded-full bg-amber-500" />
                    {isEn ? "Pending Approval" : "Menunggu Approval"} ({selectedActivity.pendingUnits.length})
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2 h-2 rounded-full bg-[#1f6fb5]" />
                    {isEn ? "Selected" : "Dipilih"} ({selectedUnits.length})
                  </span>
                </div>
              </div>
            )}

            {/* Date & Technician */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-[#002b5c] dark:text-slate-300 mb-1">
                  {isEn ? "Execution Date & Time" : "Tanggal & Jam Pelaksanaan"}
                </label>
                <input
                  type="datetime-local"
                  required
                  value={performedAt}
                  onChange={(e) => setPerformedAt(e.target.value)}
                  className="w-full rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-bold text-[#002b5c] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#1f6fb5]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-[#002b5c] dark:text-slate-300 mb-1">
                  {isEn ? "Technician / Field Engineer" : "Nama Teknisi / Engineer"}
                </label>
                <input
                  type="text"
                  required
                  value={technicianName}
                  onChange={(e) => setTechnicianName(e.target.value)}
                  placeholder={isEn ? "Technician full name" : "Nama pelaksana lapangan"}
                  className="w-full rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-bold text-[#002b5c] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#1f6fb5]"
                />
              </div>
            </div>

            {/* Findings / Measurement */}
            <div>
              <label className="block text-[11px] font-bold text-[#002b5c] dark:text-slate-300 mb-1">
                {isEn ? "Field Findings / Measurements" : "Temuan / Hasil Pengukuran Lapangan"}
              </label>
              <textarea
                rows={2}
                value={findings}
                onChange={(e) => setFindings(e.target.value)}
                placeholder={getFindingsPlaceholder(selectedActivity?.code || "", isEn)}
                className="w-full rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-[#002b5c] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#1f6fb5]"
              />
            </div>

            {/* Action Taken */}
            <div>
              <label className="block text-[11px] font-bold text-[#002b5c] dark:text-slate-300 mb-1">
                {isEn ? "Maintenance Action Taken *" : "Tindakan Pemeliharaan yang Dilakukan *"}
              </label>
              <textarea
                rows={2}
                required
                value={actionTaken}
                onChange={(e) => setActionTaken(e.target.value)}
                placeholder={
                  isEn
                    ? "Describe cleaning, inspection, adjustment, or part replacement completed..."
                    : "Jelaskan pembersihan, pengecekan, penyetelan, atau penggantian komponen yang dilakukan..."
                }
                className="w-full rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-[#002b5c] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#1f6fb5]"
              />
            </div>

            {/* Additional Notes */}
            <div>
              <label className="block text-[11px] font-bold text-[#002b5c] dark:text-slate-300 mb-1">
                {isEn ? "Additional Notes (Optional)" : "Catatan Tambahan (Opsional)"}
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder={isEn ? "Optional follow-up notes..." : "Catatan tindak lanjut jika ada..."}
                className="w-full rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-medium text-[#002b5c] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-[#1f6fb5]"
              />
            </div>

            {!canSubmit ? (
              <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 px-3 py-2 text-[11px] font-bold text-amber-700 dark:text-amber-300">
                {isEn
                  ? "Your current role has read-only access on WH-7 PM tasks."
                  : "Role Anda saat ini hanya memiliki akses lihat untuk tugas PM WH-7."}
              </div>
            ) : (
              <button
                type="submit"
                disabled={submitting || selectedUnits.length === 0}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-extrabold bg-[#1f6fb5] hover:bg-[#175a96] text-white shadow-sm transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.3">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                </svg>
                <span>
                  {submitting
                    ? isEn
                      ? "Submitting Report..."
                      : "Mengirim Laporan..."
                    : isEn
                    ? `Submit PM Report (${selectedUnits.length} unit) to Unit Head HVAC`
                    : `Kirim Laporan PM (${selectedUnits.length} unit) ke Unit Head HVAC`}
                </span>
              </button>
            )}
          </form>
        </div>

        {/* RIGHT COLUMN (7/12): Report List & Unit Head HVAC Approval Queue */}
        <div className="xl:col-span-7 rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 shadow-sm overflow-hidden">
          <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f4f9ff]/70 dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <div className="w-7 h-7 rounded-lg bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
              </div>
              <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100">
                {isEn
                  ? "PM Reports & Unit Head HVAC Verification"
                  : "Daftar Laporan PM & Approval Unit Head HVAC"}
              </h3>
              <span
                title={
                  isEn
                    ? "PM report & approval records are retained for 1 calendar year and automatically reset every January 1st."
                    : "Record laporan PM & approval disimpan selama 1 tahun berjalan dan otomatis reset dari awal setiap 1 Januari."
                }
                className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-[#e8f3ff] dark:bg-sky-500/15 text-[#1f6fb5] dark:text-sky-300 border border-[#acd3ff] dark:border-sky-500/30 whitespace-nowrap"
              >
                {isEn
                  ? `${retentionYear} Record • Resets Jan 1`
                  : `Periode ${retentionYear} • Reset per 1 Jan`}
              </span>
            </div>

            <select
              value={activityFilter}
              onChange={(e) => setActivityFilter(e.target.value)}
              className="rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] font-bold text-[#002b5c] dark:text-slate-200 focus:outline-none"
            >
              <option value="all">{isEn ? "All Activities" : "Semua Aktivitas"}</option>
              {activities.map((a) => (
                <option key={a.code} value={a.code}>
                  {a.title}
                </option>
              ))}
            </select>
          </div>

          {/* Filter Status Strip */}
          <div className="px-4 pt-3 pb-2 border-b border-slate-100 dark:border-slate-800/80 flex items-center gap-1.5 overflow-x-auto scrollbar-thin whitespace-nowrap">
            {(
              [
                {
                  key: "pending_approval",
                  label: isEn ? `Pending Approval (${statusCounts.pending})` : `Menunggu Approval (${statusCounts.pending})`,
                  activeCls: "bg-amber-500 text-white"
                },
                {
                  key: "approved",
                  label: isEn ? `Approved (${statusCounts.approved})` : `Disetujui (${statusCounts.approved})`,
                  activeCls: "bg-emerald-600 text-white"
                },
                {
                  key: "rejected",
                  label: isEn ? `Rejected (${statusCounts.rejected})` : `Ditolak (${statusCounts.rejected})`,
                  activeCls: "bg-rose-600 text-white"
                },
                {
                  key: "all",
                  label: isEn ? `All (${statusCounts.all})` : `Semua (${statusCounts.all})`,
                  activeCls: "bg-[#1f6fb5] text-white"
                }
              ] as const
            ).map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setStatusFilter(tab.key)}
                className={`px-3 py-1 rounded-lg text-[11px] font-extrabold transition cursor-pointer ${
                  statusFilter === tab.key
                    ? `${tab.activeCls} shadow-sm`
                    : "bg-[#f4f9ff] dark:bg-slate-900 text-[#47729f] dark:text-slate-400 hover:text-[#002b5c] dark:hover:text-slate-200"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Submission Cards List */}
          <div className="p-4 space-y-3 max-h-[760px] overflow-y-auto scrollbar-thin">
            {filteredSubmissions.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[#acd3ff] dark:border-slate-800 bg-[#f8fbff]/60 dark:bg-slate-900/40 p-8 text-center">
                <p className="text-xs font-bold text-[#002b5c] dark:text-slate-300">
                  {statusFilter === "pending_approval"
                    ? isEn
                      ? "No PM reports awaiting approval right now."
                      : "Belum ada laporan PM yang menunggu approval saat ini."
                    : isEn
                    ? "No PM reports match this filter."
                    : "Belum ada laporan PM pada filter ini."}
                </p>
                <p className="text-[11px] text-[#47729f] dark:text-slate-500 mt-1">
                  {isEn
                    ? "Use the form on the left to submit a field preventive maintenance report."
                    : "Gunakan formulir di sebelah kiri untuk mengirim laporan pelaksanaan maintenance."}
                </p>
              </div>
            ) : (
              filteredSubmissions.map((sub) => {
                const isPending = sub.status === "pending_approval";
                const isApproved = sub.status === "approved";
                const completesCycle = isPending && willCompleteCycleOnApprove(sub);

                return (
                  <div
                    key={sub.id}
                    className={`rounded-xl border p-3.5 space-y-2.5 transition ${
                      isPending
                        ? "bg-amber-50/40 dark:bg-amber-950/15 border-amber-400/50 dark:border-amber-500/35"
                        : isApproved
                        ? "bg-white dark:bg-slate-900/60 border-emerald-500/30"
                        : "bg-white dark:bg-slate-900/60 border-rose-500/30"
                    }`}
                  >
                    {/* Card Header */}
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100">
                            {sub.activityTitle}
                          </span>
                          <span className="px-1.5 py-0.2 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-mono font-bold text-[#47729f] dark:text-slate-400">
                            #{sub.id} • {isEn ? "Cycle" : "Siklus"} {sub.cycleNo}
                          </span>
                        </div>
                        <div className="text-[10.5px] font-semibold text-[#47729f] dark:text-slate-400 mt-0.5">
                          {isEn ? "Technician:" : "Teknisi:"}{" "}
                          <strong className="text-[#002b5c] dark:text-slate-200">{sub.technicianName}</strong>{" "}
                          • {isEn ? "Executed:" : "Pelaksanaan:"} {formatDateTimeWib(sub.performedAt)}
                        </div>
                      </div>

                      <span
                        className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10.5px] font-extrabold border shrink-0 ${
                          isPending
                            ? "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35"
                            : isApproved
                            ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35"
                            : "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/35"
                        }`}
                      >
                        {isPending
                          ? isEn
                            ? "Pending Approval"
                            : "Menunggu Approval"
                          : isApproved
                          ? isEn
                            ? "Approved"
                            : "Disetujui"
                          : isEn
                          ? "Rejected"
                          : "Ditolak"}
                      </span>
                    </div>

                    {/* Units Checked Chips */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[10px] font-extrabold uppercase text-[#47729f] dark:text-slate-400">
                        {sub.unitsCompletedCount}/{sub.activityUnitCount} Unit:
                      </span>
                      {sub.unitsChecked.map((u) => (
                        <span
                          key={u}
                          className="px-2 py-0.5 rounded-md text-[10px] font-mono font-bold bg-[#e8f3ff] dark:bg-sky-500/15 text-[#002b5c] dark:text-sky-300 border border-[#acd3ff]/70 dark:border-sky-500/25"
                        >
                          {u}
                        </span>
                      ))}
                    </div>

                    {/* Findings & Action Taken */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                      {sub.findings && (
                        <div className="rounded-lg bg-[#f8fbff] dark:bg-slate-950/70 border border-slate-200/70 dark:border-slate-800 px-3 py-2">
                          <div className="text-[10px] font-extrabold uppercase text-[#47729f] dark:text-slate-500">
                            {isEn ? "Findings / Measurements" : "Temuan / Pengukuran"}
                          </div>
                          <div className="text-[#002b5c] dark:text-slate-200 font-medium mt-0.5">
                            {sub.findings}
                          </div>
                        </div>
                      )}
                      <div className="rounded-lg bg-[#f8fbff] dark:bg-slate-950/70 border border-slate-200/70 dark:border-slate-800 px-3 py-2">
                        <div className="text-[10px] font-extrabold uppercase text-[#47729f] dark:text-slate-500">
                          {isEn ? "Action Taken" : "Tindakan Dilakukan"}
                        </div>
                        <div className="text-[#002b5c] dark:text-slate-200 font-medium mt-0.5">
                          {sub.actionTaken}
                        </div>
                      </div>
                    </div>

                    {sub.notes && (
                      <div className="text-[11px] font-medium text-[#47729f] dark:text-slate-400">
                        <strong className="text-[#002b5c] dark:text-slate-300">
                          {isEn ? "Notes:" : "Catatan:"}
                        </strong>{" "}
                        {sub.notes}
                      </div>
                    )}

                    {/* Review Metadata (when already approved/rejected) */}
                    {!isPending && sub.reviewedByName && (
                      <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[10.5px] font-semibold text-[#47729f] dark:text-slate-400">
                        <span>
                          {isApproved ? (isEn ? "Approved by:" : "Disetujui oleh:") : isEn ? "Rejected by:" : "Ditolak oleh:"}{" "}
                          <strong className="text-[#002b5c] dark:text-slate-200">
                            {sub.reviewedByName} ({sub.reviewedByRole})
                          </strong>{" "}
                          • {formatDateTimeWib(sub.reviewedAt)}
                        </span>
                        {sub.reviewNotes && (
                          <span className="italic text-slate-600 dark:text-slate-300">
                            “{sub.reviewNotes}”
                          </span>
                        )}
                      </div>
                    )}

                    {/* Unit Head HVAC Approval Controls */}
                    {isPending && (
                      <div className="pt-2.5 border-t border-amber-300/40 dark:border-amber-500/20 space-y-2">
                        {canApprove ? (
                          <>
                            {completesCycle && (
                              <div className="rounded-lg bg-emerald-500/10 border border-emerald-500/30 px-2.5 py-1.5 text-[10.5px] font-bold text-emerald-700 dark:text-emerald-300">
                                {isEn
                                  ? "✓ Approving this report completes 100% of units in this cycle and automatically resets the next PM schedule timer."
                                  : "✓ Menyetujui laporan ini melengkapi 100% unit siklus ini — timer Jadwal Berikutnya akan otomatis reset sesuai interval frekuensi."}
                              </div>
                            )}
                            <div className="flex flex-wrap items-center gap-2">
                              <input
                                type="text"
                                value={reviewNotesMap[sub.id] || ""}
                                onChange={(e) =>
                                  setReviewNotesMap((prev) => ({ ...prev, [sub.id]: e.target.value }))
                                }
                                placeholder={
                                  isEn
                                    ? "Optional review notes for operator..."
                                    : "Catatan review Unit Head HVAC (opsional)..."
                                }
                                className="flex-1 min-w-[180px] rounded-lg border border-[#acd3ff] dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-[#002b5c] dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                              />
                              <button
                                type="button"
                                disabled={reviewingId === sub.id}
                                onClick={() => handleReviewSubmission(sub, "approve")}
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-extrabold bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm transition cursor-pointer disabled:opacity-50"
                              >
                                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.6">
                                  <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                                </svg>
                                <span>{isEn ? "Approve" : "Setujui"}</span>
                              </button>
                              <button
                                type="button"
                                disabled={reviewingId === sub.id}
                                onClick={() => handleReviewSubmission(sub, "reject")}
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-extrabold bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 dark:text-rose-300 border border-rose-500/35 transition cursor-pointer disabled:opacity-50"
                              >
                                <span>{isEn ? "Reject" : "Tolak"}</span>
                              </button>
                            </div>
                          </>
                        ) : (
                          <div className="text-[11px] font-bold text-amber-700 dark:text-amber-300 flex items-center gap-1.5">
                            <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
                            {isEn
                              ? "Waiting for verification & approval by Unit Head HVAC."
                              : "Menunggu pengecekan & konfirmasi approval dari Unit Head HVAC."}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
