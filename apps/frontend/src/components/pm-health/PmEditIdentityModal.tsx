import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { patchJson } from "../../services/api.client";
import { syncDynamicPmMapping } from "../../data/pmMapping";
import { AREA_OPTIONS, MODEL_OPTIONS } from "./PmDiscoverRegisterModal";
import type { PmCatalogMeta } from "./pmHealth.types";

export interface PmEditTarget {
  pmId: string;
  name: string;
  factory: string;
  area: string;
  model?: string;
}

interface Props {
  target: PmEditTarget | null;
  onClose: () => void;
  onSaved: (catalog: PmCatalogMeta[]) => void;
}

const FACTORY_OPTIONS = ["Factory 1", "Factory 2", "Incoming PLN", "Lainnya"] as const;

function parseApiError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || "");
  try {
    const parsed = JSON.parse(raw);
    return parsed?.error || parsed?.message || raw;
  } catch {
    return raw || "Gagal menyimpan perubahan.";
  }
}

export const PmEditIdentityModal: React.FC<Props> = ({ target, onClose, onSaved }) => {
  const [name, setName] = useState("");
  const [factory, setFactory] = useState<string>("Factory 1");
  const [area, setArea] = useState("");
  const [model, setModel] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!target) return;
    setName(target.name || target.pmId);
    setFactory(FACTORY_OPTIONS.includes(target.factory as any) ? target.factory : "Lainnya");
    setArea(target.area || "Lainnya");
    setModel(target.model || "Power Meter");
    setError(null);
  }, [target]);

  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [target, saving, onClose]);

  if (!target) return null;

  const areaOptions = AREA_OPTIONS.includes(area) ? AREA_OPTIONS : [area, ...AREA_OPTIONS];
  const modelOptions = MODEL_OPTIONS.includes(model) ? MODEL_OPTIONS : [model, ...MODEL_OPTIONS];
  const trimmedName = name.trim();
  const unchanged =
    trimmedName === (target.name || "").trim() &&
    factory === target.factory &&
    area === target.area &&
    model === (target.model || "Power Meter");

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!trimmedName) {
      setError("Nama Power Meter wajib diisi.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await patchJson<{ ok: boolean; catalog?: PmCatalogMeta[]; error?: string }>(
        `/pm-health/registry/${encodeURIComponent(target.pmId)}`,
        { name: trimmedName, factory, area, model }
      );
      if (!res?.ok) {
        setError(res?.error || "Gagal menyimpan perubahan.");
        return;
      }
      if (Array.isArray(res.catalog)) {
        syncDynamicPmMapping(res.catalog);
        onSaved(res.catalog);
      } else {
        onSaved([]);
      }
      onClose();
    } catch (err) {
      setError(parseApiError(err));
    } finally {
      setSaving(false);
    }
  };

  const inputClass =
    "w-full px-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 font-semibold focus:outline-none focus:ring-2 focus:ring-sky-500";

  return createPortal(
    <div
      className="fixed inset-0 z-[9990] m-0 flex items-center justify-center bg-slate-950/60 backdrop-blur-md p-3 sm:p-6"
      onClick={() => !saving && onClose()}
    >
      <form
        onSubmit={handleSave}
        onClick={(e) => e.stopPropagation()}
        className="relative w-[480px] max-w-full max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl text-slate-800 dark:text-slate-100"
      >
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2 min-w-0">
            <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 font-mono text-xs font-extrabold">
              {target.pmId}
            </span>
            <h3 className="text-base font-bold truncate">Edit Power Meter</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
          >
            ✕
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div>
            <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">Nama</label>
            <input
              type="text"
              value={name}
              autoFocus
              maxLength={120}
              onChange={(e) => setName(e.target.value)}
              className={inputClass}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">Factory</label>
              <select value={factory} onChange={(e) => setFactory(e.target.value)} className={`${inputClass} cursor-pointer`}>
                {FACTORY_OPTIONS.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">Model</label>
              <select value={model} onChange={(e) => setModel(e.target.value)} className={`${inputClass} cursor-pointer`}>
                {modelOptions.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">Area</label>
            <select value={area} onChange={(e) => setArea(e.target.value)} className={`${inputClass} cursor-pointer`}>
              {areaOptions.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          </div>

          {error && (
            <div className="px-3 py-2 rounded-xl border border-rose-500/30 bg-rose-500/10 text-xs font-semibold text-rose-600 dark:text-rose-400">
              {error}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition cursor-pointer"
          >
            Batal
          </button>
          <button
            type="submit"
            disabled={saving || unchanged || !trimmedName}
            className="px-4 py-2 rounded-xl bg-sky-500 hover:bg-sky-600 disabled:opacity-50 text-white text-xs font-bold shadow-sm transition cursor-pointer"
          >
            {saving ? "Menyimpan..." : "Simpan"}
          </button>
        </div>
      </form>
    </div>,
    document.body
  );
};
