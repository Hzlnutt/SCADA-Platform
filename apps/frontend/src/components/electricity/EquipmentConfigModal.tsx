import React, { useState, useMemo, useEffect, useCallback } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { getJson, postJson } from "../../services/api.client";

export interface EquipmentDisplayItem {
  id: number;
  config_type: string;
  config_key: string;
  label: string;
  value: {
    pm_id: string;
    seriesKey?: string;
    category: string;
    categoryLabel: string;
    endpoint_url?: string;
    factory?: string;
    department?: string;
    subArea?: string;
    model?: string;
    is_new_pm?: boolean;
    is_registered_only?: boolean;
    registered_at?: string;
    row?: number;
    span?: string;
    align?: "left" | "center" | "right" | "full";
  };
  sort_order: number;
  enabled: boolean;
}

export const EQUIPMENT_CATEGORIES = [
  { key: "all", label: "Semua Kategori" },
  { key: "cooling_tower", label: "Cooling Tower", badgeColor: "bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/20" },
  { key: "boiler", label: "Boiler", badgeColor: "bg-orange-500/10 text-orange-600 dark:text-orange-400 border-orange-500/20" },
  { key: "compressed_air", label: "Compressed Air", badgeColor: "bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20" },
  { key: "chiller", label: "Chiller", badgeColor: "bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20" },
  { key: "hvac_wh", label: "HVAC WH & Penerangan", badgeColor: "bg-teal-500/10 text-teal-600 dark:text-teal-400 border-teal-500/20" },
  { key: "hvac_qc", label: "HVAC QC & Produksi", badgeColor: "bg-cyan-500/10 text-cyan-600 dark:text-cyan-400 border-cyan-500/20" },
  { key: "distribution", label: "Panel Distribusi & WTP", badgeColor: "bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border-indigo-500/20" },
  { key: "cubicles", label: "Incoming Cubicles", badgeColor: "bg-violet-500/10 text-violet-600 dark:text-violet-400 border-violet-500/20" },
  { key: "custom", label: "Kustom / Lainnya", badgeColor: "bg-purple-500/10 text-purple-600 dark:text-purple-400 border-purple-500/20" }
];

interface Props {
  isOpen: boolean;
  onClose: () => void;
  isDark: boolean;
  onItemsUpdated: () => void;
}

export const EquipmentConfigModal: React.FC<Props> = ({
  isOpen,
  onClose,
  onItemsUpdated
}) => {
  const [activeTab, setActiveTab] = useState<"manage" | "add">("manage");
  const [items, setItems] = useState<EquipmentDisplayItem[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [addSearchQuery, setAddSearchQuery] = useState("");

  // Per-row category & display label draft for PMs being added to dashboard
  const [draftEdits, setDraftEdits] = useState<Record<string, { label: string; category: string }>>({});

  // Status message
  const [statusMsg, setStatusMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Load configured items + registered PMs from Master Registry
  const loadEquipmentItems = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await getJson<{ success: boolean; data: EquipmentDisplayItem[] }>(
        "/config/electricity/equipment-items"
      );
      if (res?.data) {
        setItems(res.data);
        setDraftEdits((prev) => {
          const next = { ...prev };
          for (const item of res.data) {
            if (!next[item.config_key]) {
              const cat = item.value?.category || "custom";
              const validCat = EQUIPMENT_CATEGORIES.some((c) => c.key === cat && c.key !== "all")
                ? cat
                : "custom";
              next[item.config_key] = {
                label: item.label || item.value?.pm_id || item.config_key.toUpperCase(),
                category: validCat
              };
            }
          }
          return next;
        });
      }
    } catch (err: any) {
      console.error("Failed to load equipment items:", err);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      void loadEquipmentItems();
      setStatusMsg(null);
      setSearchQuery("");
      setAddSearchQuery("");
    }
  }, [isOpen, loadEquipmentItems]);

  // PMs registered in system but not yet displayed on Per-Equipment dashboard
  const availableToAddItems = useMemo(() => {
    const disabled = items.filter((i) => !i.enabled);
    // Sort newly registered PMs (is_registered_only / is_new_pm) first
    return [...disabled].sort((a, b) => {
      const aNew = a.value?.is_registered_only || a.value?.is_new_pm ? 1 : 0;
      const bNew = b.value?.is_registered_only || b.value?.is_new_pm ? 1 : 0;
      if (bNew !== aNew) return bNew - aNew;
      return (a.value?.pm_id || a.config_key).localeCompare(b.value?.pm_id || b.config_key);
    });
  }, [items]);

  const newlyRegisteredCount = useMemo(
    () =>
      items.filter((i) => !i.enabled && (i.value?.is_registered_only || i.value?.is_new_pm)).length,
    [items]
  );

  // Auto-open "Tambah PM" tab if there are brand new PMs waiting to be added
  useEffect(() => {
    if (isOpen && newlyRegisteredCount > 0) {
      setActiveTab("add");
    }
  }, [isOpen, newlyRegisteredCount]);

  const filteredAddItems = useMemo(() => {
    if (!addSearchQuery.trim()) return availableToAddItems;
    const q = addSearchQuery.toLowerCase().trim();
    return availableToAddItems.filter((item) => {
      const val = item.value || {};
      return (
        item.label.toLowerCase().includes(q) ||
        (val.pm_id || item.config_key).toLowerCase().includes(q) ||
        (val.categoryLabel || "").toLowerCase().includes(q) ||
        (val.factory || "").toLowerCase().includes(q)
      );
    });
  }, [availableToAddItems, addSearchQuery]);

  // Filtered items for Manage tab
  const filteredItems = useMemo(() => {
    return items.filter((item) => {
      const val = item.value || {};
      const cat = val.category || "custom";
      if (categoryFilter !== "all" && cat !== categoryFilter) {
        return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const matchLabel = item.label.toLowerCase().includes(q);
        const matchPm = (val.pm_id || item.config_key).toLowerCase().includes(q);
        const matchCat = (val.categoryLabel || "").toLowerCase().includes(q);
        if (!matchLabel && !matchPm && !matchCat) return false;
      }
      return true;
    });
  }, [items, categoryFilter, searchQuery]);

  // Toggle item enabled
  const handleToggle = async (item: EquipmentDisplayItem) => {
    try {
      const nextState = !item.enabled;
      const draft = draftEdits[item.config_key];
      const catKey = draft?.category || item.value?.category || "custom";
      const catObj = EQUIPMENT_CATEGORIES.find((c) => c.key === catKey);

      await postJson("/config/electricity/equipment-items/toggle", {
        config_key: item.config_key,
        enabled: nextState,
        ...(nextState && item.value?.is_registered_only
          ? {
              category: catKey,
              categoryLabel: catObj?.label || item.value?.categoryLabel || "Kustom / Lainnya",
              label: (draft?.label || item.label).trim()
            }
          : {})
      });
      await loadEquipmentItems();
      setStatusMsg({
        type: "success",
        text: `✓ '${item.label}' (${item.value?.pm_id || item.config_key.toUpperCase()}) ${
          nextState ? "ditampilkan di dashboard Per-Equipment" : "disembunyikan dari tampilan"
        }.`
      });
      onItemsUpdated();
    } catch (err: any) {
      setStatusMsg({
        type: "error",
        text: err?.message || "Gagal mengubah status equipment"
      });
    }
  };

  // Add a registered PM to dashboard with chosen category & display label
  const handleAddToDashboard = async (item: EquipmentDisplayItem) => {
    const draft = draftEdits[item.config_key];
    const catKey = draft?.category || item.value?.category || "custom";
    const catObj = EQUIPMENT_CATEGORIES.find((c) => c.key === catKey);
    const displayLabel = (draft?.label || item.label || item.value?.pm_id || item.config_key).trim();

    try {
      setIsSubmitting(true);
      await postJson("/config/electricity/equipment-items/toggle", {
        config_key: item.config_key,
        enabled: true,
        category: catKey,
        categoryLabel: catObj?.label || "Kustom / Lainnya",
        label: displayLabel
      });
      await loadEquipmentItems();
      setStatusMsg({
        type: "success",
        text: `✓ ${item.value?.pm_id || item.config_key.toUpperCase()} — ${displayLabel} berhasil ditambahkan ke kategori ${catObj?.label || catKey}.`
      });
      onItemsUpdated();
    } catch (err: any) {
      setStatusMsg({
        type: "error",
        text: err?.message || "Gagal menambahkan PM ke tampilan dashboard"
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  // Bulk toggle for current filtered view (Tampilkan / Sembunyikan Semua)
  const handleBulkToggle = async (enable: boolean) => {
    if (filteredItems.length === 0) return;
    try {
      setIsSubmitting(true);
      await Promise.all(
        filteredItems
          .filter((i) => i.enabled !== enable)
          .map((i) =>
            postJson("/config/electricity/equipment-items/toggle", {
              config_key: i.config_key,
              enabled: enable
            })
          )
      );
      await loadEquipmentItems();
      setStatusMsg({
        type: "success",
        text: `✓ ${filteredItems.length} item berhasil ${
          enable ? "ditampilkan di dashboard" : "disembunyikan dari dashboard"
        }.`
      });
      onItemsUpdated();
    } catch (err: any) {
      setStatusMsg({
        type: "error",
        text: err?.message || "Gagal mengubah status tampilan massal"
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!isOpen) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[9990] m-0 flex items-center justify-center bg-slate-950/60 backdrop-blur-md p-3 sm:p-6 animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-4xl max-h-[90vh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl flex flex-col overflow-hidden text-slate-800 dark:text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-6 py-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-10 w-10 rounded-xl bg-sky-500/10 border border-sky-500/20 flex items-center justify-center text-sky-500 text-lg font-bold flex-shrink-0">
              ⚙️
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-bold text-slate-800 dark:text-white">
                  Kelola Tampilan Konsumsi Per-Equipment
                </h3>
                <span className="px-2 py-0.5 rounded text-[10px] font-extrabold uppercase bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20">
                  Senior Unit Head &amp; Admin
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Pilih Power Meter terdaftar yang ingin ditampilkan pada grafik konsumsi bulanan per-equipment.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
          >
            ✕
          </button>
        </div>

        {/* Tab Switcher */}
        <div className="flex items-center gap-1 overflow-x-auto scrollbar-thin whitespace-nowrap border-b border-slate-200 dark:border-slate-800 bg-slate-100/50 dark:bg-slate-950/20 px-4 sm:px-6 pt-2">
          <button
            type="button"
            onClick={() => setActiveTab("manage")}
            className={`flex items-center gap-2 px-4 py-2.5 text-xs font-bold border-b-2 transition cursor-pointer ${
              activeTab === "manage"
                ? "border-sky-500 text-sky-600 dark:text-sky-400 bg-white dark:bg-slate-900 rounded-t-lg shadow-sm"
                : "border-transparent text-slate-500 hover:text-slate-700 dark:hover:text-slate-300"
            }`}
          >
            <span>📋 Semua Equipment</span>
            <span className="px-1.5 py-0.5 rounded-full text-[10px] bg-slate-200 dark:bg-slate-800 font-mono">
              {items.filter((i) => i.enabled).length}/{items.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("add")}
            className={`flex items-center gap-2 px-4 py-2.5 text-xs font-bold border-b-2 transition cursor-pointer ${
              activeTab === "add"
                ? "border-sky-500 text-sky-600 dark:text-sky-400 bg-white dark:bg-slate-900 rounded-t-lg shadow-sm"
                : "border-transparent text-slate-500 hover:text-slate-700 dark:hover:text-slate-300"
            }`}
          >
            <span>➕ Tambah PM ke Dashboard</span>
            {availableToAddItems.length > 0 && (
              <span
                className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold border ${
                  newlyRegisteredCount > 0
                    ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30"
                    : "bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-transparent"
                }`}
              >
                {newlyRegisteredCount > 0 ? `+${newlyRegisteredCount} Baru` : availableToAddItems.length}
              </span>
            )}
          </button>
        </div>

        {/* Status Notification Toast */}
        {statusMsg && (
          <div
            className={`mx-4 sm:mx-6 mt-4 p-3 rounded-xl border text-xs font-medium flex items-center justify-between transition ${
              statusMsg.type === "success"
                ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-600 dark:text-emerald-400"
                : "bg-rose-500/10 border-rose-500/30 text-rose-600 dark:text-rose-400"
            }`}
          >
            <span>{statusMsg.text}</span>
            <button
              type="button"
              onClick={() => setStatusMsg(null)}
              className="text-slate-400 hover:text-slate-600 font-bold ml-2 cursor-pointer"
            >
              ✕
            </button>
          </div>
        )}

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
          {/* Master Onboarding Link Banner */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-500/25 bg-sky-500/5 px-4 py-3 text-xs">
            <div className="text-slate-600 dark:text-slate-300">
              <strong className="text-slate-800 dark:text-white">Ingin menambahkan PM baru dari API Ignition?</strong>{" "}
              Daftarkan dulu di <span className="font-semibold text-sky-600 dark:text-sky-400">Power Meter Monitoring</span> agar otomatis masuk ke database, lalu aktifkan di sini untuk ditampilkan.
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

          {/* TAB 1: MANAGE ALL ITEMS */}
          {activeTab === "manage" && (
            <div className="space-y-4">
              {/* Filter & Action Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[220px]">
                  <select
                    value={categoryFilter}
                    onChange={(e) => setCategoryFilter(e.target.value)}
                    className="px-3 py-1.5 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 font-bold text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-1 focus:ring-sky-500 cursor-pointer"
                  >
                    {EQUIPMENT_CATEGORIES.map((c) => (
                      <option key={c.key} value={c.key}>
                        {c.label}
                      </option>
                    ))}
                  </select>

                  <div className="relative flex-1 min-w-[180px]">
                    <input
                      type="text"
                      placeholder="Cari nama equipment atau PM..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      className="w-full pl-8 pr-3 py-1.5 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-sky-500"
                    />
                    <span className="absolute left-2.5 top-1.5 text-xs text-slate-400">🔍</span>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 bg-slate-100 dark:bg-slate-800 p-0.5 rounded-xl border border-slate-200 dark:border-slate-700">
                  <button
                    type="button"
                    onClick={() => handleBulkToggle(true)}
                    disabled={isSubmitting || filteredItems.length === 0}
                    className="px-2.5 py-1 text-[11px] font-bold rounded-lg text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 disabled:opacity-50 transition cursor-pointer"
                  >
                    ✓ Tampilkan Semua
                  </button>
                  <span className="text-slate-300 dark:text-slate-600">|</span>
                  <button
                    type="button"
                    onClick={() => handleBulkToggle(false)}
                    disabled={isSubmitting || filteredItems.length === 0}
                    className="px-2.5 py-1 text-[11px] font-bold rounded-lg text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-50 transition cursor-pointer"
                  >
                    ✕ Sembunyikan Semua
                  </button>
                </div>
              </div>

              <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden bg-white dark:bg-slate-900 shadow-sm">
                <div className="overflow-x-auto scrollbar-thin max-h-[420px] overflow-y-auto">
                  <table className="w-full min-w-[640px] text-left text-xs border-collapse">
                    <thead className="sticky top-0 z-20 bg-slate-100 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700">
                      <tr>
                        <th className="px-4 py-3 text-[11px] font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider">
                          Equipment / Title
                        </th>
                        <th className="px-3 py-3 text-[11px] font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider">
                          PM ID
                        </th>
                        <th className="px-3 py-3 text-[11px] font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider">
                          Kategori
                        </th>
                        <th className="px-3 py-3 text-[11px] font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider">
                          Factory
                        </th>
                        <th className="px-4 py-3 text-center text-[11px] font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider whitespace-nowrap">
                          Status Tampilan
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {isLoading ? (
                        <tr>
                          <td colSpan={5} className="text-center py-10 text-slate-400">
                            Memuat daftar equipment...
                          </td>
                        </tr>
                      ) : filteredItems.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="text-center py-10 text-slate-400">
                            Tidak ada equipment yang cocok dengan filter atau pencarian.
                          </td>
                        </tr>
                      ) : (
                        filteredItems.map((item) => {
                          const val = item.value || {};
                          const catBadge =
                            EQUIPMENT_CATEGORIES.find((c) => c.key === val.category)?.badgeColor ||
                            "bg-slate-100 text-slate-600 border-slate-200";
                          const isNewlyRegistered = Boolean(val.is_registered_only || val.is_new_pm);

                          return (
                            <tr
                              key={item.config_key}
                              className={`hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition ${
                                !item.enabled ? "opacity-75 bg-slate-50/40 dark:bg-slate-950/20" : ""
                              }`}
                            >
                              <td className="px-4 py-3 font-bold text-slate-800 dark:text-slate-100">
                                <div className="flex items-center gap-2">
                                  <span className="truncate max-w-[260px]">{item.label}</span>
                                  {isNewlyRegistered && (
                                    <span className="px-1.5 py-0.5 rounded text-[9px] font-extrabold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 flex-shrink-0">
                                      BARU
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="px-3 py-3">
                                <span className="px-2 py-0.5 rounded-md font-mono text-[11px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700">
                                  {val.pm_id || item.config_key.toUpperCase()}
                                </span>
                              </td>
                              <td className="px-3 py-3">
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold border inline-block ${catBadge}`}
                                >
                                  {val.categoryLabel || val.category || "Kustom"}
                                </span>
                              </td>
                              <td className="px-3 py-3 text-[11px] text-slate-500 dark:text-slate-400 font-semibold">
                                {val.factory === "wf1"
                                  ? "Factory 1"
                                  : val.factory === "wf2"
                                  ? "Factory 2"
                                  : val.factory || "—"}
                              </td>
                              <td className="px-4 py-3 text-center whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={() => handleToggle(item)}
                                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold transition-all cursor-pointer border ${
                                    item.enabled
                                      ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30 hover:bg-emerald-500/20 shadow-sm"
                                      : "bg-slate-100 text-slate-500 dark:bg-slate-800/80 dark:text-slate-400 border-slate-200 dark:border-slate-700 hover:border-sky-400 hover:text-sky-600"
                                  }`}
                                >
                                  <span className={`w-2 h-2 rounded-full ${item.enabled ? "bg-emerald-500" : "bg-slate-400"}`} />
                                  <span>{item.enabled ? "Ditampilkan" : "Disembunyikan"}</span>
                                </button>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>

                <div className="px-4 py-2.5 bg-slate-50/50 dark:bg-slate-950/40 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                  <span>
                    Total: <strong>{items.length}</strong> PM terdaftar &bull; Ditampilkan:{" "}
                    <strong className="text-emerald-600 dark:text-emerald-400">
                      {items.filter((i) => i.enabled).length}
                    </strong>{" "}
                    &bull; Belum ditampilkan: <strong>{availableToAddItems.length}</strong>
                  </span>
                  <span className="text-[10px] text-slate-400 italic">
                    Menyembunyikan item tidak menghapus data historis di database.
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: ADD REGISTERED PMs FROM MASTER REGISTRY TO THIS DASHBOARD */}
          {activeTab === "add" && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="relative flex-1 min-w-[220px]">
                  <input
                    type="text"
                    placeholder="Cari PM ID atau nama mesin yang siap ditambahkan..."
                    value={addSearchQuery}
                    onChange={(e) => setAddSearchQuery(e.target.value)}
                    className="w-full pl-8 pr-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-sky-500"
                  />
                  <span className="absolute left-2.5 top-2 text-xs text-slate-400">🔍</span>
                </div>
                <span className="text-xs text-slate-500 dark:text-slate-400 font-semibold">
                  {filteredAddItems.length} PM tersedia untuk ditambahkan
                </span>
              </div>

              {filteredAddItems.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-8 text-center space-y-2">
                  <div className="text-2xl">✅</div>
                  <div className="text-sm font-bold text-slate-700 dark:text-slate-200">
                    Semua Power Meter terdaftar sudah ditampilkan di halaman ini
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                    Jika ada Power Meter baru terpasang pada API Ignition, daftarkan terlebih dahulu melalui tombol{" "}
                    <strong>Tambah PM Baru</strong> di halaman Power Meter Monitoring.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredAddItems.map((item) => {
                    const pmId = item.value?.pm_id || item.config_key.toUpperCase();
                    const draft = draftEdits[item.config_key] || {
                      label: item.label || pmId,
                      category: item.value?.category || "custom"
                    };
                    const isBrandNew = Boolean(item.value?.is_registered_only || item.value?.is_new_pm);

                    return (
                      <div
                        key={item.config_key}
                        className={`rounded-xl border p-4 transition ${
                          isBrandNew
                            ? "border-emerald-500/35 bg-emerald-500/[0.04]"
                            : "border-slate-200 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-950/30"
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="px-2.5 py-0.5 rounded-md font-mono text-xs font-extrabold bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900">
                              {pmId}
                            </span>
                            {isBrandNew && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                                BARU DI SISTEM
                              </span>
                            )}
                            <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                              {item.value?.factory === "wf1"
                                ? "Factory 1"
                                : item.value?.factory === "wf2"
                                ? "Factory 2"
                                : item.value?.factory || "Utility"}
                            </span>
                          </div>

                          <button
                            type="button"
                            disabled={isSubmitting}
                            onClick={() => handleAddToDashboard(item)}
                            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-sky-500 hover:bg-sky-600 disabled:opacity-50 text-white text-xs font-bold shadow-sm transition cursor-pointer"
                          >
                            <span>+ Tampilkan di Dashboard</span>
                          </button>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                              Nama Tampilan di Chart
                            </label>
                            <input
                              type="text"
                              value={draft.label}
                              onChange={(e) =>
                                setDraftEdits((prev) => ({
                                  ...prev,
                                  [item.config_key]: { ...draft, label: e.target.value }
                                }))
                              }
                              className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-semibold focus:outline-none focus:ring-1 focus:ring-sky-500"
                            />
                          </div>

                          <div>
                            <label className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                              Kategori Equipment
                            </label>
                            <select
                              value={draft.category}
                              onChange={(e) =>
                                setDraftEdits((prev) => ({
                                  ...prev,
                                  [item.config_key]: { ...draft, category: e.target.value }
                                }))
                              }
                              className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-semibold focus:outline-none focus:ring-1 focus:ring-sky-500 cursor-pointer"
                            >
                              {EQUIPMENT_CATEGORIES.filter((c) => c.key !== "all").map((c) => (
                                <option key={c.key} value={c.key}>
                                  {c.label}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="px-4 sm:px-6 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          <span>SCADA Platform &bull; Konsumsi Per-Equipment</span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 font-bold transition cursor-pointer"
          >
            Tutup
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
