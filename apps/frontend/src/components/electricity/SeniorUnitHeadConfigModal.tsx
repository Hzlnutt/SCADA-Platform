import React, { useState, useMemo, useEffect, useCallback } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { getJson, postJson, deleteJson } from "../../services/api.client";

export interface ConsumptionFactCategory {
  id: number;
  config_type: string; // "consumption_fact_1" | "consumption_fact_2" | "realtime_fact_1" | "realtime_fact_2"
  config_key: string;
  label: string;
  value: {
    endpoint_url?: string;
    json_key?: string;
    pm_id?: string;
    is_new_pm?: boolean;
    department?: "Utility" | "HVAC" | "Other";
    subArea?: string;
    kWh?: number;
    factory?: string;
  };
  sort_order: number;
  enabled: boolean;
}

export interface AvailablePowerMeter {
  pm_id: string;
  label: string;
  endpoint_url: string;
  json_key?: string;
  group_id?: string;
  factory?: "consumption_fact_1" | "consumption_fact_2" | "all";
  department?: "Utility" | "HVAC" | "Other";
  subArea?: string;
  is_database?: boolean;
  is_new_pm?: boolean;
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
  isDark: boolean;
  fact1Items: ConsumptionFactCategory[];
  fact2Items: ConsumptionFactCategory[];
  onRefresh: () => void;
  initialFact?: "consumption_fact_1" | "consumption_fact_2";
  initialDept?: "all" | "Utility" | "HVAC" | "Other";
  fact1ConfigType?: string;
  fact2ConfigType?: string;
  fact1TabLabel?: string;
  fact2TabLabel?: string;
  excludeAggregatePanels?: boolean;
}

const AGGREGATE_PANEL_IDS = new Set([
  "PM133", "PM135", "PM136", "PM139",
  "PM201", "PM202", "PM327",
  "PM410", "PM411", "PM412"
]);

export const SeniorUnitHeadConfigModal: React.FC<Props> = ({
  isOpen,
  onClose,
  fact1Items,
  fact2Items,
  onRefresh,
  initialFact = "consumption_fact_1",
  initialDept = "all",
  fact1ConfigType = "consumption_fact_1",
  fact2ConfigType = "consumption_fact_2",
  fact1TabLabel = "Biggest Consumption Fact 1",
  fact2TabLabel = "Biggest Consumption Fact 2",
  excludeAggregatePanels = false
}) => {
  const [activeFact, setActiveFact] = useState<"consumption_fact_1" | "consumption_fact_2">(initialFact);
  const resolvedConfigType = activeFact === "consumption_fact_1" ? fact1ConfigType : fact2ConfigType;
  const [deptFilter, setDeptFilter] = useState<"all" | "Utility" | "HVAC" | "Other">(initialDept);
  const [searchQuery, setSearchQuery] = useState("");
  const [showAllFactories, setShowAllFactories] = useState(false);

  // Available PMs from Master Registry & database
  const [availablePms, setAvailablePms] = useState<AvailablePowerMeter[]>([]);
  const [isLoadingPms, setIsLoadingPms] = useState(false);

  // Label Edit modal state
  const [editingPm, setEditingPm] = useState<{ pm_id: string; currentLabel: string } | null>(null);
  const [editLabelInput, setEditLabelInput] = useState("");

  // Loading & notification states
  const [isProcessing, setIsProcessing] = useState(false);
  const [actionMessage, setActionMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // Load available PMs from Master Registry + database
  const loadAvailablePms = useCallback(() => {
    setIsLoadingPms(true);
    getJson<{ data: AvailablePowerMeter[] }>("/config/electricity/available-pms")
      .then((res) => {
        if (res?.data) {
          setAvailablePms(res.data);
        }
      })
      .catch(() => {})
      .finally(() => {
        setIsLoadingPms(false);
      });
  }, []);

  useEffect(() => {
    if (isOpen) {
      loadAvailablePms();
      setActiveFact(initialFact);
      setDeptFilter(initialDept);
      setSearchQuery("");
      setActionMessage(null);
    }
  }, [isOpen, initialFact, initialDept, loadAvailablePms]);

  const activeFactItems = useMemo(() => {
    return activeFact === "consumption_fact_1" ? fact1Items : fact2Items;
  }, [activeFact, fact1Items, fact2Items]);

  const configMap = useMemo(() => {
    const map = new Map<string, ConsumptionFactCategory>();
    for (const item of activeFactItems) {
      const pmId = (item.value?.pm_id || item.value?.json_key || item.config_key).toUpperCase();
      map.set(pmId, item);
      map.set(item.config_key.toUpperCase(), item);
    }
    return map;
  }, [activeFactItems]);

  // Newly onboarded PMs from Master Registry that are not yet enabled on the active factory tab
  const pendingNewPms = useMemo(() => {
    return availablePms.filter((pm) => {
      if (!pm.is_new_pm) return false;
      const idUpper = pm.pm_id.toUpperCase();
      if (excludeAggregatePanels && (AGGREGATE_PANEL_IDS.has(idUpper) || /(\bMDP|\bPUTR|incoming cubicle)/i.test(pm.label || ""))) {
        return false;
      }
      const existing = configMap.get(idUpper);
      if (existing && existing.enabled !== false) return false;
      const isFact1 = activeFact === "consumption_fact_1";
      const matchesFact =
        showAllFactories ||
        pm.factory === activeFact ||
        pm.factory === "all" ||
        (isFact1 ? pm.group_id === "ew21" : pm.group_id === "ew22" || pm.group_id === "ew23");
      return matchesFact;
    });
  }, [availablePms, activeFact, configMap, excludeAggregatePanels, showAllFactories]);

  // Filter available PMs based on activeFact, dept, and search query
  const displayedPms = useMemo(() => {
    return availablePms
      .filter((pm) => {
        const idUpper = pm.pm_id.toUpperCase();

        if (excludeAggregatePanels) {
          if (
            AGGREGATE_PANEL_IDS.has(idUpper) ||
            /(\bMDP|\bPUTR|incoming cubicle)/i.test(pm.label || "")
          ) {
            return false;
          }
        }

        if (!showAllFactories) {
          const isFact1 = activeFact === "consumption_fact_1";
          const isAssignedToThisFact =
            pm.factory === activeFact ||
            pm.factory === "all" ||
            (isFact1 ? pm.group_id === "ew21" : pm.group_id === "ew22" || pm.group_id === "ew23") ||
            configMap.has(idUpper);

          if (!isAssignedToThisFact) return false;
        }

        if (deptFilter !== "all" && pm.department !== deptFilter) {
          return false;
        }

        if (searchQuery.trim()) {
          const q = searchQuery.toLowerCase().trim();
          const matchId = pm.pm_id.toLowerCase().includes(q);
          const matchLabel = (pm.label || "").toLowerCase().includes(q);
          const matchDept = (pm.department || "").toLowerCase().includes(q);
          const matchEndpoint = (pm.endpoint_url || "").toLowerCase().includes(q);
          if (!matchId && !matchLabel && !matchDept && !matchEndpoint) return false;
        }

        return true;
      })
      .sort((a, b) => {
        const aNewPending = a.is_new_pm && !(configMap.get(a.pm_id.toUpperCase())?.enabled) ? 1 : 0;
        const bNewPending = b.is_new_pm && !(configMap.get(b.pm_id.toUpperCase())?.enabled) ? 1 : 0;
        if (bNewPending !== aNewPending) return bNewPending - aNewPending;
        return a.pm_id.localeCompare(b.pm_id, undefined, { numeric: true });
      });
  }, [availablePms, activeFact, deptFilter, searchQuery, showAllFactories, configMap, excludeAggregatePanels]);

  const activeCount = useMemo(() => {
    return activeFactItems.filter((i) => i.enabled !== false).length;
  }, [activeFactItems]);

  // Toggle single PM checklist
  const handleTogglePm = async (pm: AvailablePowerMeter) => {
    const idUpper = pm.pm_id.toUpperCase();
    const existing = configMap.get(idUpper);
    const nextEnabled = existing ? !existing.enabled : true;

    setActionMessage(null);

    try {
      await postJson("/config/electricity/toggle", {
        config_type: resolvedConfigType,
        pm_id: pm.pm_id,
        enabled: nextEnabled,
        label: existing?.label || pm.label || pm.pm_id,
        endpoint_url: pm.endpoint_url,
        department: pm.department || "Utility",
        subArea: pm.subArea || ""
      });

      setActionMessage({
        type: "success",
        text: nextEnabled
          ? `✓ '${pm.pm_id}' ditampilkan di ${activeFact === "consumption_fact_1" ? "Fact 1" : "Fact 2"}.`
          : `✕ '${pm.pm_id}' disembunyikan dari tampilan ${activeFact === "consumption_fact_1" ? "Fact 1" : "Fact 2"}.`
      });

      onRefresh();
    } catch (err: any) {
      setActionMessage({
        type: "error",
        text: err?.message || "Gagal mengubah status Power Meter."
      });
    }
  };

  // Bulk toggle (Select All / Deselect All)
  const handleBulkToggle = async (enableAll: boolean) => {
    if (displayedPms.length === 0) return;
    setIsProcessing(true);
    setActionMessage(null);

    try {
      await postJson("/config/electricity/batch-toggle", {
        config_type: resolvedConfigType,
        enabled: enableAll,
        pms: displayedPms.map((pm) => {
          const idUpper = pm.pm_id.toUpperCase();
          const existing = configMap.get(idUpper);
          return {
            pm_id: pm.pm_id,
            label: existing?.label || pm.label || pm.pm_id,
            endpoint_url: pm.endpoint_url,
            department: pm.department || "Utility",
            subArea: pm.subArea || ""
          };
        })
      });

      setActionMessage({
        type: "success",
        text: enableAll
          ? `✓ Berhasil mengaktifkan ${displayedPms.length} Power Meter di ${activeFact === "consumption_fact_1" ? "Fact 1" : "Fact 2"}.`
          : `✕ Berhasil menonaktifkan ${displayedPms.length} Power Meter dari tampilan.`
      });

      onRefresh();
    } catch (err: any) {
      setActionMessage({
        type: "error",
        text: err?.message || "Gagal memperbarui status Power Meter secara massal."
      });
    } finally {
      setIsProcessing(false);
    }
  };

  // Save edited label
  const handleSaveLabel = async () => {
    if (!editingPm || !editLabelInput.trim()) return;
    setIsProcessing(true);
    try {
      const idUpper = editingPm.pm_id.toUpperCase();
      const existing = configMap.get(idUpper);
      const pmObj = availablePms.find((p) => p.pm_id.toUpperCase() === idUpper);

      await postJson("/config/electricity/toggle", {
        config_type: resolvedConfigType,
        pm_id: editingPm.pm_id,
        enabled: existing ? existing.enabled !== false : true,
        label: editLabelInput.trim(),
        endpoint_url: pmObj?.endpoint_url || existing?.value?.endpoint_url || "",
        department: pmObj?.department || existing?.value?.department || "Utility",
        subArea: pmObj?.subArea || existing?.value?.subArea || ""
      });

      setActionMessage({
        type: "success",
        text: `✓ Label '${editingPm.pm_id}' diperbarui menjadi '${editLabelInput.trim()}'.`
      });

      setEditingPm(null);
      setEditLabelInput("");
      loadAvailablePms();
      onRefresh();
    } catch (err: any) {
      setActionMessage({
        type: "error",
        text: err?.message || "Gagal memperbarui label."
      });
    } finally {
      setIsProcessing(false);
    }
  };

  // Remove item from display
  const handleDeleteItem = async (pmId: string) => {
    const idUpper = pmId.toUpperCase();
    const existing = configMap.get(idUpper);
    const pmObj = availablePms.find((p) => p.pm_id.toUpperCase() === idUpper);
    if (!existing) return;

    const confirmText = `Hapus tampilan '${existing.label || pmId}' dari chart ${activeFact === "consumption_fact_1" ? "Fact 1" : "Fact 2"}?`;
    if (!window.confirm(confirmText)) return;

    try {
      if (existing.value?.is_new_pm && existing.id > 0) {
        await deleteJson(`/config/electricity/${existing.id}`);
      } else {
        await postJson("/config/electricity/toggle", {
          config_type: resolvedConfigType,
          pm_id: pmId,
          enabled: false,
          label: existing.label || pmObj?.label || pmId,
          endpoint_url: pmObj?.endpoint_url || existing.value?.endpoint_url || "",
          department: pmObj?.department || existing.value?.department || "Utility",
          subArea: pmObj?.subArea || existing.value?.subArea || ""
        });
      }
      setActionMessage({ type: "success", text: `✓ Tampilan '${existing.label || pmId}' disembunyikan dari chart.` });
      onRefresh();
      loadAvailablePms();
    } catch (err: any) {
      setActionMessage({ type: "error", text: err?.message || "Gagal memperbarui item." });
    }
  };

  if (!isOpen) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[9990] m-0 flex items-center justify-center bg-slate-950/60 backdrop-blur-md p-3 sm:p-6 overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="relative bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl w-full max-w-5xl p-4 sm:p-6 space-y-4 my-auto max-h-[90vh] flex flex-col text-slate-800 dark:text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-10 w-10 rounded-xl bg-sky-500/10 text-sky-500 flex items-center justify-center font-bold text-lg flex-shrink-0">
              ⚡
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-bold text-slate-800 dark:text-white">
                  Kelola Tampilan Power Meter &amp; Sub-Metering
                </h3>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20">
                  Senior Unit Head &amp; Admin
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Centang Power Meter terdaftar yang ingin ditampilkan pada grafik konsumsi Factory 1 &amp; Factory 2.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-8 w-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-lg font-bold transition cursor-pointer"
          >
            ✕
          </button>
        </div>

        {/* Master Onboarding Link Banner */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-500/25 bg-sky-500/5 px-4 py-2.5 text-xs">
          <div className="text-slate-600 dark:text-slate-300">
            <strong className="text-slate-800 dark:text-white">Ingin menambahkan PM baru dari API Ignition?</strong>{" "}
            Tambahkan terlebih dahulu di <span className="font-semibold text-sky-600 dark:text-sky-400">Power Meter Monitoring</span>, lalu centang PM tersebut di daftar di bawah ini.
          </div>
          <Link
            to="/listrik/pm-health"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-600 text-white text-xs font-bold shadow-sm transition whitespace-nowrap"
          >
            <span>Buka Power Meter Monitoring</span>
            <span>→</span>
          </Link>
        </div>

        {/* Action Alert Banner */}
        {actionMessage && (
          <div
            className={`px-4 py-2.5 rounded-xl text-xs font-semibold flex items-center justify-between transition ${
              actionMessage.type === "success"
                ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20"
                : "bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20"
            }`}
          >
            <span>{actionMessage.text}</span>
            <button onClick={() => setActionMessage(null)} className="ml-2 font-bold opacity-60 hover:opacity-100 cursor-pointer">
              ✕
            </button>
          </div>
        )}

        {/* Top Controls: Fact Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 dark:bg-slate-950/40 p-3 rounded-xl border border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-thin whitespace-nowrap">
            <button
              type="button"
              onClick={() => setActiveFact("consumption_fact_1")}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-2 cursor-pointer ${
                activeFact === "consumption_fact_1"
                  ? "bg-sky-600 text-white shadow-sm"
                  : "text-slate-600 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-800"
              }`}
            >
              <span>{fact1TabLabel}</span>
              <span
                className={`px-1.5 py-0.5 rounded-full text-[10px] ${
                  activeFact === "consumption_fact_1" ? "bg-white/20 text-white" : "bg-slate-200 dark:bg-slate-700"
                }`}
              >
                {fact1Items.filter((i) => i.enabled !== false).length} Aktif
              </span>
            </button>
            <button
              type="button"
              onClick={() => setActiveFact("consumption_fact_2")}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-2 cursor-pointer ${
                activeFact === "consumption_fact_2"
                  ? "bg-cyan-600 text-white shadow-sm"
                  : "text-slate-600 dark:text-slate-400 hover:bg-slate-200 dark:hover:bg-slate-800"
              }`}
            >
              <span>{fact2TabLabel}</span>
              <span
                className={`px-1.5 py-0.5 rounded-full text-[10px] ${
                  activeFact === "consumption_fact_2" ? "bg-white/20 text-white" : "bg-slate-200 dark:bg-slate-700"
                }`}
              >
                {fact2Items.filter((i) => i.enabled !== false).length} Aktif
              </span>
            </button>
          </div>

          <label className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={showAllFactories}
              onChange={(e) => setShowAllFactories(e.target.checked)}
              className="h-3.5 w-3.5 rounded text-sky-600 focus:ring-sky-500"
            />
            <span>Tampilkan semua PM lintas factory</span>
          </label>
        </div>

        {/* Newly Onboarded PMs Quick-Add Strip */}
        {pendingNewPms.length > 0 && (
          <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/[0.06] p-3.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                <span className="text-xs font-extrabold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                  PM Baru Tersedia dari Sistem ({pendingNewPms.length})
                </span>
              </div>
              <span className="text-[11px] text-emerald-700/80 dark:text-emerald-300/80">
                Klik + Tampilkan untuk menambahkan ke {activeFact === "consumption_fact_1" ? "Fact 1" : "Fact 2"}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {pendingNewPms.map((pm) => (
                <div
                  key={pm.pm_id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/25 bg-white dark:bg-slate-900 px-3 py-2"
                >
                  <div className="min-w-0">
                    <div className="font-mono text-xs font-extrabold text-slate-900 dark:text-white">
                      {pm.pm_id}
                    </div>
                    <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 truncate">
                      {pm.label}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={isProcessing}
                    onClick={() => handleTogglePm(pm)}
                    className="px-2.5 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-600 disabled:opacity-50 text-white text-[11px] font-bold transition whitespace-nowrap cursor-pointer"
                  >
                    + Tampilkan
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Filter Toolbar: Dept Filter & Search */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800/80 p-1 rounded-xl text-xs overflow-x-auto scrollbar-thin whitespace-nowrap">
            <span className="text-[10px] font-bold uppercase text-slate-400 px-2">Dept:</span>
            {(["all", "Utility", "HVAC", "Other"] as const).map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDeptFilter(d)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition cursor-pointer ${
                  deptFilter === d
                    ? "bg-white dark:bg-slate-700 text-sky-600 dark:text-sky-400 shadow-sm"
                    : "text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                }`}
              >
                {d === "all" ? "Semua" : d}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-64">
            <input
              type="text"
              placeholder="Cari PM ID atau nama alat..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-8 pr-3 py-1.5 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-white focus:ring-2 focus:ring-sky-500 outline-none"
            />
            <span className="absolute left-2.5 top-1.5 text-slate-400 text-xs">🔍</span>
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute right-2.5 top-1.5 text-slate-400 hover:text-slate-600 text-xs font-bold cursor-pointer"
              >
                ✕
              </button>
            )}
          </div>
        </div>

        {/* Bulk Action Header Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-sky-500/5 dark:bg-sky-950/20 rounded-xl border border-sky-500/10 text-xs">
          <div className="flex items-center gap-2">
            <span className="font-bold text-sky-700 dark:text-sky-300">
              {activeCount} Power Meter Aktif Ditampilkan
            </span>
            <span className="text-slate-400">&bull;</span>
            <span className="text-slate-500 dark:text-slate-400">
              {displayedPms.length} PM ditemukan
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleBulkToggle(true)}
              disabled={isProcessing || displayedPms.length === 0}
              className="px-2.5 py-1 rounded-lg text-[11px] font-bold text-sky-600 dark:text-sky-400 hover:bg-sky-500/10 border border-sky-500/20 transition disabled:opacity-50 cursor-pointer"
            >
              ✓ Centang Semua
            </button>
            <button
              type="button"
              onClick={() => handleBulkToggle(false)}
              disabled={isProcessing || displayedPms.length === 0}
              className="px-2.5 py-1 rounded-lg text-[11px] font-bold text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-800 transition disabled:opacity-50 cursor-pointer"
            >
              ✕ Hapus Semua Centang
            </button>
          </div>
        </div>

        {/* Main Power Meter Checklist Table */}
        <div className="flex-1 min-h-0 overflow-x-auto overflow-y-auto scrollbar-thin border border-slate-200 dark:border-slate-800 rounded-xl">
          <table className="w-full min-w-[660px] text-left text-xs border-collapse">
            <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-500 dark:text-slate-400 font-bold uppercase tracking-wider text-[10px] border-b border-slate-200 dark:border-slate-800 sticky top-0 z-10">
              <tr>
                <th className="py-2.5 px-4 w-14 text-center">Tampil</th>
                <th className="py-2.5 px-4 w-28">PM ID</th>
                <th className="py-2.5 px-4">Nama / Label Item</th>
                <th className="py-2.5 px-4 w-40">Departemen</th>
                <th className="py-2.5 px-4">Gateway</th>
                <th className="py-2.5 px-4 w-36 text-center">Status</th>
                <th className="py-2.5 px-4 w-24 text-center">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {isLoadingPms ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-slate-400">
                    <div className="animate-spin text-2xl mb-2">⏳</div>
                    <div className="font-semibold text-xs">Memuat daftar Power Meter terdaftar...</div>
                  </td>
                </tr>
              ) : displayedPms.length > 0 ? (
                displayedPms.map((pm) => {
                  const idUpper = pm.pm_id.toUpperCase();
                  const configured = configMap.get(idUpper);
                  const isChecked = configured ? configured.enabled !== false : false;
                  const displayLabel = configured?.label || pm.label || pm.pm_id;

                  return (
                    <tr
                      key={pm.pm_id}
                      className={`hover:bg-sky-500/5 dark:hover:bg-sky-950/20 transition cursor-pointer ${
                        isChecked
                          ? "bg-sky-50/40 dark:bg-sky-950/10"
                          : "opacity-75 hover:opacity-100"
                      }`}
                      onClick={() => handleTogglePm(pm)}
                    >
                      <td className="py-3 px-4 text-center" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => handleTogglePm(pm)}
                          className="h-4 w-4 rounded text-sky-600 focus:ring-sky-500 cursor-pointer accent-sky-600"
                        />
                      </td>

                      <td className="py-3 px-4">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono font-extrabold text-slate-800 dark:text-white text-xs">
                            {pm.pm_id}
                          </span>
                          {pm.is_new_pm && (
                            <span className="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                              BARU
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-slate-800 dark:text-white">
                            {displayLabel}
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setEditingPm({ pm_id: pm.pm_id, currentLabel: displayLabel });
                              setEditLabelInput(displayLabel);
                            }}
                            className="text-slate-400 hover:text-sky-500 opacity-50 hover:opacity-100 transition text-xs cursor-pointer"
                            title="Edit nama label ini"
                          >
                            ✏️
                          </button>
                        </div>
                      </td>

                      <td className="py-3 px-4">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-extrabold uppercase ${
                            pm.department === "HVAC"
                              ? "bg-cyan-500/10 text-cyan-600 dark:text-cyan-400 border border-cyan-500/20"
                              : pm.department === "Utility"
                              ? "bg-blue-500/10 text-blue-600 dark:text-blue-400 border border-blue-500/20"
                              : "bg-slate-500/10 text-slate-600 dark:text-slate-400 border border-slate-500/20"
                          }`}
                        >
                          {pm.department || "Utility"}
                        </span>
                        {pm.subArea && (
                          <span className="text-[10px] text-slate-400 ml-1.5">
                            › {pm.subArea}
                          </span>
                        )}
                      </td>

                      <td className="py-3 px-4">
                        <span className="font-mono text-[10px] uppercase font-bold px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                          {pm.group_id || pm.endpoint_url || "—"}
                        </span>
                      </td>

                      <td className="py-3 px-4 text-center">
                        {isChecked ? (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                            ✓ Tampil di Chart
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 dark:bg-slate-800 text-slate-400">
                            Tidak Ditampilkan
                          </span>
                        )}
                      </td>

                      <td className="py-3 px-4 text-center" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingPm({ pm_id: pm.pm_id, currentLabel: displayLabel });
                              setEditLabelInput(displayLabel);
                            }}
                            className="px-2 py-0.5 rounded text-[10px] font-bold text-sky-600 hover:bg-sky-50 dark:hover:bg-sky-950/30 transition cursor-pointer"
                            title="Ubah nama item"
                          >
                            ✏️ Edit
                          </button>
                          {configured && (
                            <button
                              type="button"
                              onClick={() => handleDeleteItem(pm.pm_id)}
                              className="px-1.5 py-0.5 rounded text-[10px] font-bold text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition cursor-pointer"
                              title="Sembunyikan item"
                            >
                              🗑️
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-slate-400">
                    <div className="text-2xl mb-1 opacity-40">🔍</div>
                    <div className="font-bold text-xs">Tidak ada Power Meter yang cocok</div>
                    <div className="text-[11px] mt-0.5 text-slate-400">
                      Coba ubah filter atau aktifkan &quot;Tampilkan semua PM lintas factory&quot;.
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Edit Label Modal Dialog */}
        {editingPm && (
          <div
            className="fixed inset-0 z-[9995] m-0 flex items-center justify-center bg-slate-950/60 backdrop-blur-md p-3 sm:p-6"
            onClick={() => setEditingPm(null)}
          >
            <div
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-xl w-full max-w-md p-5 space-y-3"
              onClick={(e) => e.stopPropagation()}
            >
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-white flex items-center gap-1.5">
                <span>✏️</span>
                <span>Edit Nama / Label: {editingPm.pm_id}</span>
              </h4>
              <p className="text-[11px] text-slate-400">
                Nama ini akan ditampilkan pada chart dan card konsumsi.
              </p>
              <input
                type="text"
                value={editLabelInput}
                onChange={(e) => setEditLabelInput(e.target.value)}
                placeholder="Nama / Label Item"
                className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-white font-semibold focus:ring-2 focus:ring-sky-500 outline-none"
                autoFocus
              />
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingPm(null)}
                  className="px-3 py-1.5 rounded-lg text-xs font-bold text-slate-500 hover:text-slate-700 dark:hover:text-slate-300 cursor-pointer"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={handleSaveLabel}
                  disabled={isProcessing || !editLabelInput.trim()}
                  className="px-4 py-1.5 rounded-lg text-xs font-bold bg-sky-600 hover:bg-sky-500 text-white transition disabled:opacity-50 cursor-pointer"
                >
                  {isProcessing ? "Menyimpan..." : "Simpan Nama"}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Modal Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 dark:border-slate-800 pt-3 text-xs text-slate-500">
          <div>
            Total <strong className="text-slate-700 dark:text-slate-300">{displayedPms.length}</strong> Power Meter terdaftar ({activeCount} aktif di {activeFact === "consumption_fact_1" ? "Fact 1" : "Fact 2"})
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-bold transition cursor-pointer"
          >
            Tutup
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
