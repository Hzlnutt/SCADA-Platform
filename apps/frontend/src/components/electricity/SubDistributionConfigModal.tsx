import React, { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { getJson, postJson } from "../../services/api.client";

export interface SubDistributionDisplayItem {
  id: number;
  config_key: string;
  pmId: string;
  name: string;
  label?: string;
  groupId: string;
  factory: string;
  area: string;
  model?: string;
  isDynamic?: boolean;
  isRegisteredOnly?: boolean;
  enabled: boolean;
}

interface Props {
  isOpen: boolean;
  initialGroup?: "all" | "ew23" | "ew21" | "ew22";
  onClose: () => void;
  onUpdated: () => void;
}

const GROUP_TABS: Array<{ key: "all" | "ew23" | "ew21" | "ew22"; label: string }> = [
  { key: "all", label: "Semua Gateway" },
  { key: "ew23", label: "EW23" },
  { key: "ew21", label: "EW21" },
  { key: "ew22", label: "EW22" }
];

export const SubDistributionConfigModal: React.FC<Props> = ({
  isOpen,
  initialGroup = "all",
  onClose,
  onUpdated
}) => {
  const [items, setItems] = useState<SubDistributionDisplayItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [activeGroup, setActiveGroup] = useState<"all" | "ew23" | "ew21" | "ew22">(initialGroup);
  const [search, setSearch] = useState("");
  const [statusMsg, setStatusMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const loadItems = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getJson<{ success: boolean; data: SubDistributionDisplayItem[] }>(
        "/config/electricity/sub-distribution-items"
      );
      if (res?.data && Array.isArray(res.data)) {
        setItems(res.data);
      }
    } catch (err: any) {
      setStatusMsg({
        type: "error",
        text: err?.message || "Gagal memuat daftar Sub-Distribution Power Meter."
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      setActiveGroup(initialGroup);
      setSearch("");
      setStatusMsg(null);
      void loadItems();
    }
  }, [isOpen, initialGroup, loadItems]);

  const pendingNewItems = useMemo(
    () => items.filter((item) => !item.enabled && Boolean(item.isDynamic || item.isRegisteredOnly)),
    [items]
  );

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items
      .filter((item) => {
        if (activeGroup !== "all" && (item.groupId || "").toLowerCase() !== activeGroup) return false;
        if (q) {
          return (
            item.pmId.toLowerCase().includes(q) ||
            item.name.toLowerCase().includes(q) ||
            (item.area || "").toLowerCase().includes(q) ||
            (item.factory || "").toLowerCase().includes(q) ||
            (item.groupId || "").toLowerCase().includes(q)
          );
        }
        return true;
      })
      .sort((a, b) => {
        // Put newly registered & not-yet-shown PMs at top for quick 1-click add
        const aNewPending = !a.enabled && (a.isDynamic || a.isRegisteredOnly) ? 1 : 0;
        const bNewPending = !b.enabled && (b.isDynamic || b.isRegisteredOnly) ? 1 : 0;
        if (bNewPending !== aNewPending) return bNewPending - aNewPending;
        return a.pmId.localeCompare(b.pmId, undefined, { numeric: true });
      });
  }, [items, activeGroup, search]);

  const handleToggle = async (item: SubDistributionDisplayItem) => {
    const nextEnabled = !item.enabled;
    try {
      setSaving(true);
      await postJson("/config/electricity/sub-distribution-items/toggle", {
        pmId: item.pmId,
        groupId: item.groupId,
        name: item.name,
        enabled: nextEnabled
      });
      setItems((prev) =>
        prev.map((row) => (row.pmId === item.pmId ? { ...row, enabled: nextEnabled } : row))
      );
      setStatusMsg({
        type: "success",
        text: `✓ ${item.pmId} — ${item.name} ${
          nextEnabled ? "ditampilkan pada Sub-Distribution" : "disembunyikan dari Sub-Distribution"
        }.`
      });
      onUpdated();
    } catch (err: any) {
      setStatusMsg({
        type: "error",
        text: err?.message || "Gagal memperbarui tampilan Sub-Distribution."
      });
    } finally {
      setSaving(false);
    }
  };

  const handleBatchToggle = async (enable: boolean) => {
    const targets = filteredItems.filter((item) => item.enabled !== enable);
    if (targets.length === 0) return;
    try {
      setSaving(true);
      await postJson("/config/electricity/sub-distribution-items/batch-toggle", {
        pmIds: targets.map((t) => t.pmId),
        enabled: enable
      });
      const targetSet = new Set(targets.map((t) => t.pmId));
      setItems((prev) =>
        prev.map((row) => (targetSet.has(row.pmId) ? { ...row, enabled: enable } : row))
      );
      setStatusMsg({
        type: "success",
        text: `✓ ${targets.length} Power Meter berhasil ${
          enable ? "ditampilkan" : "disembunyikan"
        } pada Sub-Distribution.`
      });
      onUpdated();
    } catch (err: any) {
      setStatusMsg({
        type: "error",
        text: err?.message || "Gagal memperbarui tampilan massal Sub-Distribution."
      });
    } finally {
      setSaving(false);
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
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-6 py-4 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-10 w-10 rounded-xl bg-sky-500/10 border border-sky-500/20 flex items-center justify-center text-sky-500 text-lg font-bold flex-shrink-0">
              ⚡
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-base font-bold text-slate-800 dark:text-white">
                  Kelola Tampilan Sub-Distribution Power Meters
                </h3>
                <span className="px-2 py-0.5 rounded text-[10px] font-extrabold uppercase bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20">
                  Senior Unit Head &amp; Admin
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Pilih Power Meter terdaftar yang ingin ditampilkan sebagai kartu telemetri live pada EW23, EW21, dan EW22.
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

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
          {/* Master Onboarding Link Banner */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-500/25 bg-sky-500/5 px-4 py-3 text-xs">
            <div className="text-slate-600 dark:text-slate-300">
              <strong className="text-slate-800 dark:text-white">Ada Power Meter baru di Ignition?</strong>{" "}
              Tambahkan dulu di <span className="font-semibold text-sky-600 dark:text-sky-400">Power Meter Monitoring</span> agar otomatis masuk database, lalu aktifkan kartunya di sini.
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

          {/* Pending New Registered PMs Highlight */}
          {pendingNewItems.length > 0 && (
            <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/[0.06] p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                  <h4 className="text-xs font-extrabold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                    PM Baru Tersedia dari Sistem ({pendingNewItems.length})
                  </h4>
                </div>
                <span className="text-[11px] text-emerald-700/80 dark:text-emerald-300/80">
                  Klik tombol tambah untuk langsung menampilkan kartunya di Sub-Distribution
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {pendingNewItems.map((item) => (
                  <div
                    key={item.pmId}
                    className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/25 bg-white dark:bg-slate-900 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-xs font-extrabold text-slate-900 dark:text-white">
                          {item.pmId}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-sky-500/10 text-sky-600 dark:text-sky-400 font-mono text-[10px] font-bold uppercase">
                          {item.groupId}
                        </span>
                      </div>
                      <div className="text-xs font-semibold text-slate-600 dark:text-slate-300 truncate">
                        {item.name}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => handleToggle(item)}
                      className="px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-600 disabled:opacity-50 text-white text-[11px] font-bold transition whitespace-nowrap cursor-pointer"
                    >
                      + Tampilkan
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Status Toast */}
          {statusMsg && (
            <div
              className={`p-3 rounded-xl border text-xs font-medium flex items-center justify-between ${
                statusMsg.type === "success"
                  ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-600 dark:text-emerald-400"
                  : "bg-rose-500/10 border-rose-500/30 text-rose-600 dark:text-rose-400"
              }`}
            >
              <span>{statusMsg.text}</span>
              <button
                type="button"
                onClick={() => setStatusMsg(null)}
                className="font-bold ml-2 opacity-70 hover:opacity-100 cursor-pointer"
              >
                ✕
              </button>
            </div>
          )}

          {/* Filter & Search Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1 overflow-x-auto scrollbar-thin whitespace-nowrap p-1 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
              {GROUP_TABS.map((tab) => {
                const count =
                  tab.key === "all"
                    ? items.length
                    : items.filter((i) => (i.groupId || "").toLowerCase() === tab.key).length;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setActiveGroup(tab.key)}
                    className={`px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer ${
                      activeGroup === tab.key
                        ? "bg-white dark:bg-slate-900 text-sky-600 dark:text-sky-400 shadow-sm"
                        : "text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
                    }`}
                  >
                    {tab.label} ({count})
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2 flex-1 justify-end min-w-[220px]">
              <div className="relative flex-1 min-w-[180px] max-w-xs">
                <input
                  type="text"
                  placeholder="Cari PM ID, nama, atau area..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="w-full pl-8 pr-3 py-1.5 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-sky-500"
                />
                <span className="absolute left-2.5 top-1.5 text-xs text-slate-400">🔍</span>
              </div>

              <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-0.5 rounded-xl border border-slate-200 dark:border-slate-700">
                <button
                  type="button"
                  disabled={saving || filteredItems.length === 0}
                  onClick={() => handleBatchToggle(true)}
                  className="px-2.5 py-1 text-[11px] font-bold rounded-lg text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 disabled:opacity-50 transition cursor-pointer"
                >
                  ✓ Semua
                </button>
                <span className="text-slate-300 dark:text-slate-600">|</span>
                <button
                  type="button"
                  disabled={saving || filteredItems.length === 0}
                  onClick={() => handleBatchToggle(false)}
                  className="px-2.5 py-1 text-[11px] font-bold rounded-lg text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-50 transition cursor-pointer"
                >
                  ✕ Sembunyikan
                </button>
              </div>
            </div>
          </div>

          {/* Table */}
          <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden bg-white dark:bg-slate-900 shadow-sm">
            <div className="overflow-x-auto scrollbar-thin max-h-[420px] overflow-y-auto">
              <table className="w-full min-w-[620px] text-left text-xs border-collapse">
                <thead className="sticky top-0 z-10 bg-slate-100 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700">
                  <tr>
                    <th className="px-4 py-3 text-[11px] font-bold text-slate-600 dark:text-slate-300 uppercase">
                      PM ID
                    </th>
                    <th className="px-3 py-3 text-[11px] font-bold text-slate-600 dark:text-slate-300 uppercase">
                      Nama Mesin / Panel
                    </th>
                    <th className="px-3 py-3 text-[11px] font-bold text-slate-600 dark:text-slate-300 uppercase">
                      Gateway
                    </th>
                    <th className="px-3 py-3 text-[11px] font-bold text-slate-600 dark:text-slate-300 uppercase">
                      Factory &amp; Area
                    </th>
                    <th className="px-4 py-3 text-center text-[11px] font-bold text-slate-600 dark:text-slate-300 uppercase">
                      Status Tampilan
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {loading ? (
                    <tr>
                      <td colSpan={5} className="text-center py-10 text-slate-400">
                        Memuat daftar Power Meter...
                      </td>
                    </tr>
                  ) : filteredItems.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="text-center py-10 text-slate-400">
                        Tidak ada Power Meter yang cocok dengan filter.
                      </td>
                    </tr>
                  ) : (
                    filteredItems.map((item) => (
                      <tr
                        key={item.pmId}
                        className={`hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition ${
                          !item.enabled ? "opacity-70 bg-slate-50/40 dark:bg-slate-950/20" : ""
                        }`}
                      >
                        <td className="px-4 py-3">
                          <span className="px-2 py-0.5 rounded-md font-mono text-[11px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 border border-slate-200 dark:border-slate-700">
                            {item.pmId}
                          </span>
                        </td>
                        <td className="px-3 py-3 font-bold text-slate-800 dark:text-slate-100">
                          <div className="flex items-center gap-2">
                            <span className="truncate max-w-[240px]">{item.name}</span>
                            {item.isDynamic && (
                              <span className="px-1.5 py-0.5 rounded text-[9px] font-extrabold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 flex-shrink-0">
                                BARU
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          <span className="px-2 py-0.5 rounded-md font-mono text-[10px] font-extrabold uppercase bg-sky-500/10 text-sky-600 dark:text-sky-400 border border-sky-500/20">
                            {item.groupId}
                          </span>
                        </td>
                        <td className="px-3 py-3 text-[11px] text-slate-500 dark:text-slate-400">
                          <span className="font-semibold text-slate-700 dark:text-slate-300">
                            {item.factory}
                          </span>{" "}
                          &bull; {item.area}
                        </td>
                        <td className="px-4 py-3 text-center whitespace-nowrap">
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => handleToggle(item)}
                            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold transition-all cursor-pointer border ${
                              item.enabled
                                ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30 hover:bg-emerald-500/20"
                                : "bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400 border-slate-200 dark:border-slate-700 hover:border-sky-400 hover:text-sky-600"
                            }`}
                          >
                            <span
                              className={`w-2 h-2 rounded-full ${
                                item.enabled ? "bg-emerald-500" : "bg-slate-400"
                              }`}
                            />
                            <span>{item.enabled ? "Ditampilkan" : "Disembunyikan"}</span>
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <div className="px-4 py-2.5 bg-slate-50/50 dark:bg-slate-950/40 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
              <span>
                Total: <strong>{items.length}</strong> PM &bull; Ditampilkan:{" "}
                <strong className="text-emerald-600 dark:text-emerald-400">
                  {items.filter((i) => i.enabled).length}
                </strong>{" "}
                &bull; Disembunyikan: <strong>{items.filter((i) => !i.enabled).length}</strong>
              </span>
              <span className="text-[10px] text-slate-400 italic">
                Pengaturan ini hanya mengatur kartu Sub-Distribution — kalkulasi Transformator tetap utuh.
              </span>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-4 sm:px-6 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          <span>SCADA Platform &bull; Sub-Distribution Telemetry</span>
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
