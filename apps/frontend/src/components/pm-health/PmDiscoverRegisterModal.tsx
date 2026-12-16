import React, { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { getJson, postJson } from "../../services/api.client";
import { syncDynamicPmMapping, type PmRegistryEntry } from "../../data/pmMapping";

export interface DiscoveredEndpointSummary {
  groupId: "ew21" | "ew22" | "ew23";
  endpoint: string;
  label: string;
  suggestedFactory: "Factory 1" | "Factory 2";
  reachable: boolean;
  source: string;
  totalInApi: number;
  registeredCount: number;
  newCount: number;
}

export interface DiscoveredNewPmItem {
  pmId: string;
  groupId: "ew21" | "ew22" | "ew23";
  endpoint: string;
  suggestedFactory: "Factory 1" | "Factory 2";
  status: boolean | null;
  activePowerKw: number | null;
  activeEnergyKwh: number | null;
  voltLl: number | null;
  currentAvg: number | null;
  powerFactor: number | null;
  frequency: number | null;
  detectedParamCount: number;
  detectedFields: string[];
}

export interface DiscoverNewPmsResponse {
  ok: boolean;
  scannedAt: string;
  registeredCount: number;
  dynamicRegisteredPms: PmRegistryEntry[];
  endpoints: DiscoveredEndpointSummary[];
  unregisteredPms: DiscoveredNewPmItem[];
}

interface DraftPmConfig {
  selected: boolean;
  name: string;
  model: string;
  factory: "Factory 1" | "Factory 2" | "Incoming PLN";
  area: string;
}

export const AREA_OPTIONS = [
  "Chiller",
  "Cooling Tower",
  "Boiler",
  "Compressed Air",
  "HVAC QC & Produksi",
  "HVAC Warehouse & Penerangan",
  "Panel Distribusi & Water Treatment",
  "Incoming Cubicles",
  "Lainnya"
];

export const MODEL_OPTIONS = [
  "PM5100",
  "PM5300",
  "PM5350",
  "PA330",
  "PM2200",
  "PM5560",
  "PM8000",
  "Weidmuller",
  "Power Meter"
];

interface Props {
  open: boolean;
  onClose: () => void;
  onRegistered: (registeredCount: number, newRemainingCount: number) => void;
}

function fmtNum(val: number | null | undefined, digits = 1): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  return val.toLocaleString("id-ID", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export const PmDiscoverRegisterModal: React.FC<Props> = ({ open, onClose, onRegistered }) => {
  const [scanning, setScanning] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [scanData, setScanData] = useState<DiscoverNewPmsResponse | null>(null);
  const [drafts, setDrafts] = useState<Record<string, DraftPmConfig>>({});
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const runDiscoveryScan = useCallback(async () => {
    setScanning(true);
    setFeedback(null);
    try {
      const res = await getJson<DiscoverNewPmsResponse>("/pm-health/discover-new");
      if (res?.ok) {
        setScanData(res);
        if (res.dynamicRegisteredPms?.length) {
          syncDynamicPmMapping(res.dynamicRegisteredPms);
        }
        setDrafts((prev) => {
          const next: Record<string, DraftPmConfig> = {};
          for (const pm of res.unregisteredPms || []) {
            const existing = prev[pm.pmId];
            next[pm.pmId] = existing ?? {
              selected: true,
              name: `${pm.suggestedFactory === "Factory 1" ? "F1" : "F2"} ${pm.pmId}`,
              model: "PM5100",
              factory: pm.suggestedFactory,
              area: "Panel Distribusi & Water Treatment"
            };
          }
          return next;
        });
      }
    } catch (err: any) {
      setFeedback({
        type: "error",
        text: err?.message || "Gagal memindai 3 API Ignition Power Meter."
      });
    } finally {
      setScanning(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      void runDiscoveryScan();
    }
  }, [open, runDiscoveryScan]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const updateDraft = (pmId: string, patch: Partial<DraftPmConfig>) => {
    setDrafts((prev) => ({
      ...prev,
      [pmId]: { ...prev[pmId], ...patch }
    }));
  };

  const unregisteredPms = scanData?.unregisteredPms || [];
  const selectedPms = unregisteredPms.filter((p) => drafts[p.pmId]?.selected);

  const handleRegisterSelected = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedPms.length === 0) {
      setFeedback({ type: "error", text: "Pilih minimal 1 Power Meter baru untuk ditambahkan." });
      return;
    }

    const payloadList = [];
    for (const pm of selectedPms) {
      const cfg = drafts[pm.pmId];
      const cleanName = (cfg?.name || "").trim();
      if (!cleanName) {
        setFeedback({ type: "error", text: `Nama peralatan untuk ${pm.pmId} wajib diisi.` });
        return;
      }
      payloadList.push({
        pmId: pm.pmId,
        name: cleanName,
        groupId: pm.groupId,
        factory: cfg?.factory || pm.suggestedFactory,
        area: cfg?.area || "Lainnya",
        model: cfg?.model || "Power Meter"
      });
    }

    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await postJson<{
        ok: boolean;
        message: string;
        registered?: PmRegistryEntry[];
        catalog?: PmRegistryEntry[];
        errors?: Array<{ pmId: string; error: string }>;
      }>("/pm-health/register-pm", { pms: payloadList });

      if (!res?.ok) {
        setFeedback({ type: "error", text: res?.message || "Gagal menambahkan Power Meter baru." });
        return;
      }

      if (res.catalog) {
        syncDynamicPmMapping(res.catalog);
      }

      const addedCount = res.registered?.length || payloadList.length;
      const remaining = Math.max(0, unregisteredPms.length - addedCount);
      setFeedback({
        type: "success",
        text: `${res.message} Untuk menampilkannya di dashboard Per-Equipment, Sub-Distribution, atau Konsumsi Realtime, buka tombol Kelola / Tambah PM di halaman masing-masing.`
      });
      onRegistered(addedCount, remaining);
      await runDiscoveryScan();
    } catch (err: any) {
      setFeedback({
        type: "error",
        text: err?.message || "Gagal mendaftarkan Power Meter ke sistem."
      });
    } finally {
      setSubmitting(false);
    }
  };

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[9990] m-0 flex items-center justify-center bg-slate-950/60 backdrop-blur-md p-3 sm:p-6"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-5xl max-h-[90vh] flex flex-col rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/80 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-sky-500/10 border border-sky-500/20 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
              </svg>
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white">
                  Tambah Power Meter Baru dari 3 API Ignition
                </h2>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold uppercase bg-sky-500/10 text-sky-700 dark:text-sky-300 border border-sky-500/25">
                  Master Onboarding
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Deteksi otomatis PM baru pada endpoint <span className="font-mono font-bold">EW21</span>,{" "}
                <span className="font-mono font-bold">EW22</span>, &amp;{" "}
                <span className="font-mono font-bold">EW23</span> yang belum masuk ke database &amp; Power Meter Monitoring.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void runDiscoveryScan()}
              disabled={scanning || submitting}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-sky-400 text-xs font-bold text-slate-700 dark:text-slate-200 transition cursor-pointer disabled:opacity-50"
            >
              <svg className={`w-3.5 h-3.5 ${scanning ? "animate-spin" : ""}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
              </svg>
              <span>{scanning ? "Memindai..." : "Pindai Ulang"}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="w-8 h-8 rounded-xl flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
              aria-label="Tutup"
            >
              ✕
            </button>
          </div>
        </div>

        {/* Body */}
        <form onSubmit={handleRegisterSelected} className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* 3 Ignition API Endpoint Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {(scanData?.endpoints || [
              { groupId: "ew21", endpoint: "electric_ew21", label: "EW21 (Factory 1)", reachable: false, totalInApi: 0, registeredCount: 0, newCount: 0, source: "" },
              { groupId: "ew22", endpoint: "electric_ew22", label: "EW22 (Factory 2)", reachable: false, totalInApi: 0, registeredCount: 0, newCount: 0, source: "" },
              { groupId: "ew23", endpoint: "electric_ew23", label: "EW23 (Factory 2 / Incoming)", reachable: false, totalInApi: 0, registeredCount: 0, newCount: 0, source: "" }
            ]).map((ep) => (
              <div
                key={ep.groupId}
                className={`rounded-xl border p-3.5 transition ${
                  ep.newCount > 0
                    ? "border-emerald-300 dark:border-emerald-700/70 bg-emerald-50/50 dark:bg-emerald-950/20"
                    : "border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-extrabold text-slate-900 dark:text-white">{ep.label}</span>
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                      scanning
                        ? "bg-sky-500/10 text-sky-600 dark:text-sky-400"
                        : ep.reachable
                          ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                          : "bg-rose-500/12 text-rose-700 dark:text-rose-300"
                    }`}
                  >
                    <span className={`w-1.5 h-1.5 rounded-full ${scanning ? "bg-sky-500 animate-pulse" : ep.reachable ? "bg-emerald-500" : "bg-rose-500"}`} />
                    {scanning ? "Scan" : ep.reachable ? "Terhubung" : "Offline"}
                  </span>
                </div>
                <div className="mt-1 text-[11px] font-mono text-slate-500 dark:text-slate-400">{ep.endpoint}</div>
                <div className="mt-2.5 flex items-center justify-between text-xs">
                  <span className="text-slate-500 dark:text-slate-400 font-semibold">
                    API: <strong className="font-mono text-slate-800 dark:text-slate-200">{ep.totalInApi}</strong> · Terdaftar:{" "}
                    <strong className="font-mono text-slate-800 dark:text-slate-200">{ep.registeredCount}</strong>
                  </span>
                  {ep.newCount > 0 ? (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-600 text-white text-[10.5px] font-extrabold">
                      +{ep.newCount} Baru
                    </span>
                  ) : (
                    <span className="text-[11px] font-bold text-slate-400">Lengkap</span>
                  )}
                </div>
              </div>
            ))}
          </div>

          {/* Feedback Banner */}
          {feedback && (
            <div
              className={`rounded-xl border px-4 py-3 text-xs font-semibold flex items-start justify-between gap-2 ${
                feedback.type === "success"
                  ? "bg-emerald-50 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300"
                  : "bg-rose-50 dark:bg-rose-950/35 border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300"
              }`}
            >
              <span>{feedback.text}</span>
              <button type="button" onClick={() => setFeedback(null)} className="font-bold opacity-70 hover:opacity-100 cursor-pointer">
                ✕
              </button>
            </div>
          )}

          {/* Discovered Unregistered PMs List */}
          {scanning && !scanData ? (
            <div className="py-12 text-center space-y-2">
              <div className="w-8 h-8 border-2 border-sky-500 border-t-transparent rounded-full animate-spin mx-auto" />
              <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                Memindai endpoint Ignition EW21, EW22, dan EW23...
              </p>
            </div>
          ) : unregisteredPms.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/30 p-8 text-center space-y-2">
              <div className="w-11 h-11 rounded-2xl bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mx-auto text-lg font-extrabold">
                ✓
              </div>
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">
                Tidak Ada Power Meter Baru yang Belum Terdaftar
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-lg mx-auto leading-relaxed">
                Seluruh Power Meter yang terdeteksi pada 3 API Ignition (<span className="font-mono font-bold">EW21</span>,{" "}
                <span className="font-mono font-bold">EW22</span>, <span className="font-mono font-bold">EW23</span>) sudah masuk ke sistem (total{" "}
                <strong className="text-slate-800 dark:text-slate-200">{scanData?.registeredCount ?? 59} unit</strong>). Jika ada PM baru ditambahkan pada endpoint Ignition, klik{" "}
                <strong>Pindai Ulang</strong> untuk langsung mendeteksinya.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h3 className="text-xs sm:text-sm font-extrabold uppercase tracking-wide text-slate-900 dark:text-white">
                    Power Meter Baru Terdeteksi ({unregisteredPms.length} Unit)
                  </h3>
                  <span className="px-2 py-0.5 rounded-full text-[10.5px] font-bold bg-emerald-500/12 text-emerald-700 dark:text-emerald-300">
                    Siap ditambahkan ke database
                  </span>
                </div>
                <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  Terpilih: <strong className="text-sky-600 dark:text-sky-400">{selectedPms.length}</strong> / {unregisteredPms.length}
                </span>
              </div>

              <div className="space-y-3">
                {unregisteredPms.map((pm) => {
                  const cfg = drafts[pm.pmId] || {
                    selected: true,
                    name: pm.pmId,
                    model: "PM5100",
                    factory: pm.suggestedFactory,
                    area: "Panel Distribusi & Water Treatment"
                  };
                  return (
                    <div
                      key={pm.pmId}
                      className={`rounded-2xl border p-4 transition ${
                        cfg.selected
                          ? "border-sky-400/80 dark:border-sky-600/70 bg-sky-50/30 dark:bg-sky-950/20 shadow-xs"
                          : "border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 opacity-70"
                      }`}
                    >
                      {/* Top Row: Checkbox + PM ID + Source API + Live Preview */}
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200/70 dark:border-slate-800">
                        <label className="flex items-center gap-2.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={cfg.selected}
                            onChange={(e) => updateDraft(pm.pmId, { selected: e.target.checked })}
                            className="w-4 h-4 rounded accent-sky-600 cursor-pointer"
                          />
                          <span className="text-sm font-extrabold font-mono text-slate-900 dark:text-white">
                            {pm.pmId}
                          </span>
                          <span className="px-2 py-0.5 rounded-md text-[10.5px] font-extrabold uppercase bg-sky-500/12 text-sky-700 dark:text-sky-300 border border-sky-500/25">
                            {pm.groupId.toUpperCase()}
                          </span>
                          <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                            {pm.detectedParamCount} parameter terbaca
                          </span>
                        </label>

                        <div className="flex flex-wrap items-center gap-3 text-xs font-mono">
                          <span className="text-slate-600 dark:text-slate-300">
                            Daya: <strong className="text-sky-600 dark:text-sky-400">{fmtNum(pm.activePowerKw, 1)} kW</strong>
                          </span>
                          <span className="text-slate-600 dark:text-slate-300">
                            Energi: <strong className="text-emerald-600 dark:text-emerald-400">{fmtNum(pm.activeEnergyKwh, 1)} kWh</strong>
                          </span>
                          <span className="text-slate-600 dark:text-slate-300">
                            Tegangan: <strong>{fmtNum(pm.voltLl, 1)} V</strong>
                          </span>
                        </div>
                      </div>

                      {/* Metadata Inputs */}
                      <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                        <div className="sm:col-span-2 lg:col-span-1">
                          <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                            Nama Peralatan / Panel *
                          </label>
                          <input
                            type="text"
                            required={cfg.selected}
                            disabled={!cfg.selected}
                            value={cfg.name}
                            onChange={(e) => updateDraft(pm.pmId, { name: e.target.value })}
                            placeholder="Contoh: F1 CHILLER BARU"
                            className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-bold text-slate-900 dark:text-white focus:border-sky-500 focus:outline-none disabled:opacity-50"
                          />
                        </div>

                        <div>
                          <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                            Factory
                          </label>
                          <select
                            disabled={!cfg.selected}
                            value={cfg.factory}
                            onChange={(e) => updateDraft(pm.pmId, { factory: e.target.value as DraftPmConfig["factory"] })}
                            className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-bold text-slate-900 dark:text-white focus:border-sky-500 focus:outline-none disabled:opacity-50"
                          >
                            <option value="Factory 1">Factory 1</option>
                            <option value="Factory 2">Factory 2</option>
                            <option value="Incoming PLN">Incoming PLN</option>
                          </select>
                        </div>

                        <div>
                          <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                            Area / Kategori
                          </label>
                          <select
                            disabled={!cfg.selected}
                            value={cfg.area}
                            onChange={(e) => updateDraft(pm.pmId, { area: e.target.value })}
                            className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-bold text-slate-900 dark:text-white focus:border-sky-500 focus:outline-none disabled:opacity-50"
                          >
                            {AREA_OPTIONS.map((a) => (
                              <option key={a} value={a}>
                                {a}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="block text-[11px] font-bold text-slate-500 dark:text-slate-400 mb-1">
                            Model Power Meter
                          </label>
                          <select
                            disabled={!cfg.selected}
                            value={cfg.model}
                            onChange={(e) => updateDraft(pm.pmId, { model: e.target.value })}
                            className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-bold text-slate-900 dark:text-white focus:border-sky-500 focus:outline-none disabled:opacity-50"
                          >
                            {MODEL_OPTIONS.map((m) => (
                              <option key={m} value={m}>
                                {m}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Already Onboarded Dynamic PMs (if any) */}
          {scanData?.dynamicRegisteredPms && scanData.dynamicRegisteredPms.length > 0 && (
            <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/30 p-3.5 space-y-2">
              <div className="text-xs font-extrabold text-slate-700 dark:text-slate-300">
                PM Tambahan yang Sudah Terdaftar di Sistem ({scanData.dynamicRegisteredPms.length})
              </div>
              <div className="flex flex-wrap gap-2">
                {scanData.dynamicRegisteredPms.map((p) => (
                  <span
                    key={p.pmId}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-700 dark:text-slate-200"
                  >
                    <span className="font-mono text-sky-600 dark:text-sky-400">{p.pmId}</span>
                    <span>{p.name}</span>
                    <span className="text-[10px] uppercase text-slate-400">({p.groupId})</span>
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Footer Action Bar */}
          <div className="pt-3 border-t border-slate-200/70 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              PM yang ditambahkan langsung terekam otomatis ke database &amp; tampil di <strong>Power Meter Monitoring</strong>. Untuk menampilkan di <strong>Per-Equipment</strong>,{" "}
              <strong>Sub-Distribution</strong>, atau <strong>Konsumsi Realtime</strong>, cukup tambahkan dari menu <em>Kelola PM</em> masing-masing halaman.
            </p>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 transition cursor-pointer"
              >
                Tutup
              </button>
              {unregisteredPms.length > 0 && (
                <button
                  type="submit"
                  disabled={submitting || selectedPms.length === 0}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white text-xs font-extrabold shadow-sm transition cursor-pointer"
                >
                  {submitting ? "Menambahkan..." : `Tambahkan ${selectedPms.length} PM ke Sistem`}
                </button>
              )}
            </div>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
};
