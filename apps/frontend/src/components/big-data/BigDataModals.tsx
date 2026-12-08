import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  createProgramCepApi,
  MONTH_NAMES_EN,
  saveMonthlyBigDataToApi,
  updateProgramCepApi,
  type BigDataCepItem,
  type BigDataDataset,
  type BigDataExtraFields,
  type BigDataMonthlyRow
} from "../../data/bigDataDashboard1";

/**
 * Full-viewport transparent blurred modal backdrop rendered via React Portal into `document.body`
 * so global `.scada-content` theme overrides and `space-y-*` margins never clip or turn it solid white.
 */
function BlurredFullScreenBackdrop({
  open,
  onClose,
  children
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-[9999] flex items-center justify-center p-3 sm:p-6 overflow-y-auto"
      style={{
        position: "fixed",
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        width: "100vw",
        height: "100vh",
        margin: 0,
        backgroundColor: "rgba(15, 23, 42, 0.48)",
        backdropFilter: "blur(8px)",
        WebkitBackdropFilter: "blur(8px)"
      }}
    >
      {children}
    </div>,
    document.body
  );
}

interface ManualInputModalProps {
  open: boolean;
  defaultYear: number;
  defaultMonth?: number;
  dataset: BigDataDataset;
  onClose: () => void;
  onSaved: (next: BigDataDataset, message: string) => void;
}

const numOrEmpty = (v: number | null | undefined) =>
  v === null || v === undefined || !Number.isFinite(v) ? "" : String(v);

const parseField = (s: string | undefined): number | null => {
  const t = (s ?? "").trim().replace(/,/g, "");
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
};

export function BigDataManualInputModal({
  open,
  defaultYear,
  defaultMonth = 1,
  dataset,
  onClose,
  onSaved
}: ManualInputModalProps) {
  const [year, setYear] = useState<number>(defaultYear);
  const [monthIndex, setMonthIndex] = useState<number>(defaultMonth);
  const [recalcYear, setRecalcYear] = useState<boolean>(true);
  const [saving, setSaving] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open) return;
    setYear(defaultYear);
    setMonthIndex(defaultMonth);
    setErrMsg(null);
  }, [open, defaultYear, defaultMonth]);

  useEffect(() => {
    if (!open) return;
    const rows = dataset.monthlyByYear[year] ?? [];
    const existing: BigDataMonthlyRow | undefined = rows.find((r) => r.monthIndex === monthIndex);
    const ex: BigDataExtraFields = existing?.extraFields ?? {};
    setForm({
      productionBottle: numOrEmpty(existing?.productionBottle),
      // PLN
      plnLwbpKwh: numOrEmpty(ex.plnLwbpKwh),
      plnWbpKwh: numOrEmpty(ex.plnWbpKwh),
      plnKwh: numOrEmpty(existing?.plnKwh),
      pfPenaltyKvarh: numOrEmpty(ex.pfPenaltyKvarh),
      tarifLwbp: numOrEmpty(ex.tarifLwbp ?? 1035.78),
      tarifWbp: numOrEmpty(ex.tarifWbp ?? 1553.67),
      tarifKvarh: numOrEmpty(ex.tarifKvarh ?? 1114.74),
      pajakPln: numOrEmpty(ex.pajakPln),
      plnCostIdr: numOrEmpty(existing?.plnCostIdr),
      // PV
      pvPoi1Kwh: numOrEmpty(ex.pvPoi1Kwh),
      pvPoi2Kwh: numOrEmpty(ex.pvPoi2Kwh),
      pvKwh: numOrEmpty(existing?.pvKwh),
      pvUsageHours: numOrEmpty(ex.pvUsageHours),
      tarifPv: numOrEmpty(ex.tarifPv ?? 540),
      pvTaxIdr: numOrEmpty(ex.pvTaxIdr),
      pvCostIdr: numOrEmpty(existing?.pvCostIdr),
      // Gas
      gasMmbtuPgn: numOrEmpty(existing?.gasMmbtuPgn),
      gasMmbtuCng: numOrEmpty(existing?.gasMmbtuCng),
      penaltyMmbtuPgn: numOrEmpty(ex.penaltyMmbtuPgn),
      costUsdMmbtuPgn: numOrEmpty(ex.costUsdMmbtuPgn),
      costUsdPenaltyPgn: numOrEmpty(ex.costUsdPenaltyPgn),
      costUsdMmbtuCng: numOrEmpty(ex.costUsdMmbtuCng),
      exchangeRateUsdToIdr: numOrEmpty(ex.exchangeRateUsdToIdr),
      gasCostIdr: numOrEmpty(existing?.gasCostIdr),
      // Water
      waterM3Dw1: numOrEmpty(existing?.waterM3Dw1),
      waterM3Dw2: numOrEmpty(existing?.waterM3Dw2),
      waterM3Dw3: numOrEmpty(existing?.waterM3Dw3),
      waterM3Dw4: numOrEmpty(existing?.waterM3Dw4),
      waterM3: numOrEmpty(existing?.waterM3),
      costDw1: numOrEmpty(ex.costDw1),
      costDw2: numOrEmpty(ex.costDw2),
      costDw3: numOrEmpty(ex.costDw3),
      costDw4: numOrEmpty(ex.costDw4),
      waterCostIdr: numOrEmpty(existing?.waterCostIdr),
      // Factors & Saving
      faktorElectricityGj: numOrEmpty(ex.faktorElectricityGj ?? 0.0036),
      factorGasGj: numOrEmpty(ex.factorGasGj ?? 1.055056),
      factorEmisiElectricity: numOrEmpty(ex.factorEmisiElectricity ?? 0.00087),
      factorEmisiGas: numOrEmpty(ex.factorEmisiGas ?? 0.0561),
      tarifSavingPv: numOrEmpty(ex.tarifSavingPv ?? 495.78),
      estimatedSavingCostIdr: numOrEmpty(existing?.estimatedSavingCostIdr),
      tonCo2: numOrEmpty(existing?.tonCo2),
      notes: existing?.notes ?? ""
    });
  }, [open, year, monthIndex, dataset.monthlyByYear]);

  if (!open) return null;

  const setKey = (key: string, val: string) =>
    setForm((prev) => ({ ...prev, [key]: val }));

  // Live auto-calculated totals matching Excel INPUT DATA formulas
  const lwbp = parseField(form.plnLwbpKwh);
  const wbp = parseField(form.plnWbpKwh);
  const pfPen = parseField(form.pfPenaltyKvarh);
  const tLwbp = parseField(form.tarifLwbp) ?? 0;
  const tWbp = parseField(form.tarifWbp) ?? 0;
  const tKvarh = parseField(form.tarifKvarh) ?? 0;
  const pajakPln = parseField(form.pajakPln) ?? 0;
  const autoPlnKwh = lwbp !== null || wbp !== null ? (lwbp ?? 0) + (wbp ?? 0) : null;
  const effectivePlnKwh = parseField(form.plnKwh) ?? autoPlnKwh;
  const autoCostLwbp = lwbp !== null ? +(lwbp * tLwbp).toFixed(2) : null;
  const autoCostWbp = wbp !== null ? +(wbp * tWbp).toFixed(2) : null;
  const autoCostPf = pfPen !== null ? +(pfPen * tKvarh).toFixed(2) : null;
  const autoPlnCost =
    autoCostLwbp !== null || autoCostWbp !== null
      ? Math.round((autoCostLwbp ?? 0) + (autoCostWbp ?? 0) + (autoCostPf ?? 0) + pajakPln)
      : null;
  const effectivePlnCost = parseField(form.plnCostIdr) ?? autoPlnCost;

  const poi1 = parseField(form.pvPoi1Kwh);
  const poi2 = parseField(form.pvPoi2Kwh);
  const tPv = parseField(form.tarifPv) ?? 0;
  const pvTax = parseField(form.pvTaxIdr) ?? 0;
  const autoPvKwh = poi1 !== null || poi2 !== null ? (poi1 ?? 0) + (poi2 ?? 0) : null;
  const effectivePvKwh = parseField(form.pvKwh) ?? autoPvKwh;
  const autoCostPoi1 = poi1 !== null ? Math.round(poi1 * tPv) : null;
  const autoCostPoi2 = poi2 !== null ? Math.round(poi2 * tPv) : null;
  const autoPvBeforeTax =
    autoCostPoi1 !== null || autoCostPoi2 !== null ? (autoCostPoi1 ?? 0) + (autoCostPoi2 ?? 0) : null;
  const autoPvCost = autoPvBeforeTax !== null ? autoPvBeforeTax + pvTax : null;
  const effectivePvCost = parseField(form.pvCostIdr) ?? autoPvCost;

  const gPgn = parseField(form.gasMmbtuPgn);
  const gCng = parseField(form.gasMmbtuCng);
  const gPen = parseField(form.penaltyMmbtuPgn) ?? 0;
  const cUsdPgn = parseField(form.costUsdMmbtuPgn);
  const cUsdPen = parseField(form.costUsdPenaltyPgn) ?? 0;
  const cUsdCng = parseField(form.costUsdMmbtuCng) ?? 0;
  const kurs = parseField(form.exchangeRateUsdToIdr);
  const autoGasUsd =
    cUsdPgn !== null && gPgn !== null
      ? +(gPgn * cUsdPgn + gPen * cUsdPen + (gCng ?? 0) * cUsdCng).toFixed(2)
      : null;
  const autoGasIdr = autoGasUsd !== null && kurs !== null ? Math.round(autoGasUsd * kurs) : null;
  const effectiveGasCost = parseField(form.gasCostIdr) ?? autoGasIdr;

  const dw1 = parseField(form.waterM3Dw1);
  const dw2 = parseField(form.waterM3Dw2);
  const dw3 = parseField(form.waterM3Dw3);
  const dw4 = parseField(form.waterM3Dw4);
  const autoWaterM3 =
    dw1 !== null || dw2 !== null || dw3 !== null || dw4 !== null
      ? (dw1 ?? 0) + (dw2 ?? 0) + (dw3 ?? 0) + (dw4 ?? 0)
      : null;
  const effectiveWaterM3 = parseField(form.waterM3) ?? autoWaterM3;
  const cDw1 = parseField(form.costDw1);
  const cDw2 = parseField(form.costDw2);
  const cDw3 = parseField(form.costDw3);
  const cDw4 = parseField(form.costDw4);
  const autoWaterCost =
    cDw1 !== null || cDw2 !== null || cDw3 !== null || cDw4 !== null
      ? (cDw1 ?? 0) + (cDw2 ?? 0) + (cDw3 ?? 0) + (cDw4 ?? 0)
      : null;
  const effectiveWaterCost = parseField(form.waterCostIdr) ?? autoWaterCost;

  const fEmElec = parseField(form.factorEmisiElectricity) ?? 0.00087;
  const fEmGas = parseField(form.factorEmisiGas) ?? 0.0561;
  const totalGasVal = (gPgn ?? 0) + (gCng ?? 0);
  const autoCo2 =
    effectivePlnKwh !== null || gPgn !== null
      ? +((effectivePlnKwh ?? 0) * fEmElec + totalGasVal * fEmGas).toFixed(2)
      : null;
  const effectiveCo2 = parseField(form.tonCo2) ?? autoCo2;
  const tSavingPv = parseField(form.tarifSavingPv) ?? 495.78;
  const autoSavingPv =
    effectivePvKwh !== null && effectivePvKwh > 0 ? Math.round(effectivePvKwh * tSavingPv) : null;
  const effectiveSavingPv = parseField(form.estimatedSavingCostIdr) ?? autoSavingPv;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setSaving(true);
      setErrMsg(null);
      const extraFields: BigDataExtraFields = {
        plnLwbpKwh: lwbp,
        plnWbpKwh: wbp,
        pfPenaltyKvarh: pfPen,
        tarifLwbp: parseField(form.tarifLwbp),
        tarifWbp: parseField(form.tarifWbp),
        tarifKvarh: parseField(form.tarifKvarh),
        costLwbp: autoCostLwbp,
        costWbp: autoCostWbp,
        costPf: autoCostPf,
        pajakPln: parseField(form.pajakPln),
        pvPoi1Kwh: poi1,
        pvPoi2Kwh: poi2,
        pvUsageHours: parseField(form.pvUsageHours),
        tarifPv: parseField(form.tarifPv),
        costPvPoi1: autoCostPoi1,
        costPvPoi2: autoCostPoi2,
        totalPvCostBeforeTax: autoPvBeforeTax,
        pvTaxIdr: parseField(form.pvTaxIdr),
        penaltyMmbtuPgn: parseField(form.penaltyMmbtuPgn),
        costUsdMmbtuPgn: cUsdPgn,
        costUsdPenaltyPgn: parseField(form.costUsdPenaltyPgn),
        costUsdMmbtuCng: parseField(form.costUsdMmbtuCng),
        gasCostUsd: autoGasUsd,
        exchangeRateUsdToIdr: kurs,
        costDw1: cDw1,
        costDw2: cDw2,
        costDw3: cDw3,
        costDw4: cDw4,
        faktorElectricityGj: parseField(form.faktorElectricityGj),
        factorGasGj: parseField(form.factorGasGj),
        factorEmisiElectricity: parseField(form.factorEmisiElectricity),
        factorEmisiGas: parseField(form.factorEmisiGas),
        reduceTonCo2: effectivePvKwh !== null ? +(effectivePvKwh * fEmElec).toFixed(2) : null,
        tarifSavingPv: parseField(form.tarifSavingPv)
      };

      const res = await saveMonthlyBigDataToApi({
        year,
        monthIndex,
        recalculateYear: recalcYear,
        productionBottle: parseField(form.productionBottle),
        plnKwh: effectivePlnKwh,
        pvKwh: effectivePvKwh,
        gasMmbtuPgn: gPgn,
        gasMmbtuCng: gCng,
        waterM3Dw1: dw1,
        waterM3Dw2: dw2,
        waterM3Dw3: dw3,
        waterM3Dw4: dw4,
        waterM3: effectiveWaterM3,
        plnCostIdr: effectivePlnCost,
        pvCostIdr: effectivePvCost,
        gasCostIdr: effectiveGasCost,
        waterCostIdr: effectiveWaterCost,
        estimatedSavingCostIdr: effectiveSavingPv,
        tonCo2: effectiveCo2,
        extraFields,
        notes: form.notes?.trim() || null
      });
      onSaved(
        res.dataset,
        `Data ${MONTH_NAMES_EN[monthIndex - 1]} ${year} berhasil disimpan ke database. Dashboard 1 & Dashboard 2 otomatis terbarui.`
      );
      onClose();
    } catch (err: any) {
      setErrMsg(
        err?.message ||
          "Gagal menyimpan ke database. Pastikan backend aktif dan akun berstatus Admin / Senior Unit Head."
      );
    } finally {
      setSaving(false);
    }
  };

  const inputClass =
    "w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 font-mono text-[13px] font-semibold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500/40";
  const labelClass = "block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1";

  return (
    <BlurredFullScreenBackdrop open={open} onClose={onClose}>
      <div className="relative w-[960px] max-w-full max-h-[90vh] overflow-y-auto scrollbar-thin rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-5 sm:p-6 shadow-2xl space-y-5">
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3">
          <div>
            <h2 className="text-lg font-extrabold text-slate-900 dark:text-white">
              Input / Edit Data Bulanan — Sheet INPUT DATA
            </h2>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
              Kolom total dapat dikosongkan agar terhitung otomatis sesuai rumus Excel (LWBP+WBP, POI1+POI2, DW1–DW4, Kurs, CO₂e).
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup modal"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {errMsg && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-50 dark:bg-rose-950/40 px-4 py-2.5 text-sm font-semibold text-rose-700 dark:text-rose-300">
            {errMsg}
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          {/* Period & Bottle */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-xl border border-amber-300/80 dark:border-amber-800/50 bg-amber-50/50 dark:bg-amber-950/20 p-3.5">
            <div>
              <label className={labelClass}>Year (Tahun)</label>
              <input type="number" min={2010} max={2050} value={year} onChange={(e) => setYear(Number(e.target.value))} className={inputClass} required />
            </div>
            <div>
              <label className={labelClass}>Month (Bulan)</label>
              <select value={monthIndex} onChange={(e) => setMonthIndex(Number(e.target.value))} className={inputClass}>
                {MONTH_NAMES_EN.map((m, idx) => (
                  <option key={m} value={idx + 1}>
                    {idx + 1} — {m}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelClass}>Production_Bottle</label>
              <input type="text" placeholder="cth. 5393720" value={form.productionBottle ?? ""} onChange={(e) => setKey("productionBottle", e.target.value)} className={inputClass} />
            </div>
          </div>

          {/* ELECTRICITY PLN */}
          <div className="rounded-xl border border-sky-200 dark:border-sky-900/50 bg-sky-50/50 dark:bg-sky-950/20 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-extrabold uppercase tracking-wider text-sky-700 dark:text-sky-300">
                1. Electricity PLN
              </span>
              <span className="font-mono text-xs font-bold text-sky-700 dark:text-sky-300">
                Total: {effectivePlnKwh !== null ? `${Math.round(effectivePlnKwh).toLocaleString("en-US")} kWh` : "-"} •{" "}
                {effectivePlnCost !== null ? `Rp ${Math.round(effectivePlnCost).toLocaleString("en-US")}` : "-"}
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
              <div><label className={labelClass}>LWBP (kWh)</label><input type="text" value={form.plnLwbpKwh ?? ""} onChange={(e) => setKey("plnLwbpKwh", e.target.value)} className={inputClass} /></div>
              <div><label className={labelClass}>WBP (kWh)</label><input type="text" value={form.plnWbpKwh ?? ""} onChange={(e) => setKey("plnWbpKwh", e.target.value)} className={inputClass} /></div>
              <div><label className={labelClass}>PF Penalty (kVArh)</label><input type="text" value={form.pfPenaltyKvarh ?? ""} onChange={(e) => setKey("pfPenaltyKvarh", e.target.value)} className={inputClass} /></div>
              <div><label className={labelClass}>PLN Total kWh (Auto)</label><input type="text" placeholder={autoPlnKwh !== null ? String(autoPlnKwh) : "Auto"} value={form.plnKwh ?? ""} onChange={(e) => setKey("plnKwh", e.target.value)} className={inputClass} /></div>
              <div><label className={labelClass}>Pajak PPJ (IDR)</label><input type="text" value={form.pajakPln ?? ""} onChange={(e) => setKey("pajakPln", e.target.value)} className={inputClass} /></div>
              <div><label className={labelClass}>Tarif LWBP</label><input type="text" value={form.tarifLwbp ?? ""} onChange={(e) => setKey("tarifLwbp", e.target.value)} className={inputClass} /></div>
              <div><label className={labelClass}>Tarif WBP</label><input type="text" value={form.tarifWbp ?? ""} onChange={(e) => setKey("tarifWbp", e.target.value)} className={inputClass} /></div>
              <div><label className={labelClass}>Tarif kVArh</label><input type="text" value={form.tarifKvarh ?? ""} onChange={(e) => setKey("tarifKvarh", e.target.value)} className={inputClass} /></div>
              <div className="col-span-2"><label className={labelClass}>Electricity_PLN_Cost_IDR (Auto/Manual)</label><input type="text" placeholder={autoPlnCost !== null ? String(autoPlnCost) : "Auto"} value={form.plnCostIdr ?? ""} onChange={(e) => setKey("plnCostIdr", e.target.value)} className={inputClass} /></div>
            </div>
          </div>

          {/* ELECTRICITY PV */}
          <div className="rounded-xl border border-indigo-200 dark:border-indigo-900/50 bg-indigo-50/50 dark:bg-indigo-950/20 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-extrabold uppercase tracking-wider text-indigo-700 dark:text-indigo-300">
                2. Electricity PV (Solar Panel)
              </span>
              <span className="font-mono text-xs font-bold text-indigo-700 dark:text-indigo-300">
                Total PV: {effectivePvKwh !== null ? `${Math.round(effectivePvKwh).toLocaleString("en-US")} kWh` : "-"} •{" "}
                {effectivePvCost !== null ? `Rp ${Math.round(effectivePvCost).toLocaleString("en-US")}` : "-"}
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
              <div><label className={labelClass}>PV POI1 (kWh)</label><input type="text" value={form.pvPoi1Kwh ?? ""} onChange={(e) => setKey("pvPoi1Kwh", e.target.value)} className={inputClass} /></div>
              <div><label className={labelClass}>PV POI2 (kWh)</label><input type="text" value={form.pvPoi2Kwh ?? ""} onChange={(e) => setKey("pvPoi2Kwh", e.target.value)} className={inputClass} /></div>
              <div><label className={labelClass}>PV Total (Auto)</label><input type="text" placeholder={autoPvKwh !== null ? String(autoPvKwh) : "Auto"} value={form.pvKwh ?? ""} onChange={(e) => setKey("pvKwh", e.target.value)} className={inputClass} /></div>
              <div><label className={labelClass}>Lama (Jam)</label><input type="text" value={form.pvUsageHours ?? ""} onChange={(e) => setKey("pvUsageHours", e.target.value)} className={inputClass} /></div>
              <div><label className={labelClass}>Tarif PV</label><input type="text" value={form.tarifPv ?? ""} onChange={(e) => setKey("tarifPv", e.target.value)} className={inputClass} /></div>
              <div><label className={labelClass}>PPh 2% (IDR)</label><input type="text" value={form.pvTaxIdr ?? ""} onChange={(e) => setKey("pvTaxIdr", e.target.value)} className={inputClass} /></div>
              <div><label className={labelClass}>PV Cost IDR</label><input type="text" placeholder={autoPvCost !== null ? String(autoPvCost) : "Auto"} value={form.pvCostIdr ?? ""} onChange={(e) => setKey("pvCostIdr", e.target.value)} className={inputClass} /></div>
            </div>
          </div>

          {/* NATURAL GAS */}
          <div className="rounded-xl border border-amber-200 dark:border-amber-900/50 bg-amber-50/50 dark:bg-amber-950/20 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-extrabold uppercase tracking-wider text-amber-700 dark:text-amber-300">
                3. Natural Gas (PGN &amp; CNG)
              </span>
              <span className="font-mono text-xs font-bold text-amber-700 dark:text-amber-300">
                Total: {totalGasVal > 0 ? `${totalGasVal.toLocaleString("en-US", { maximumFractionDigits: 2 })} MMBTu` : "-"} •{" "}
                {effectiveGasCost !== null ? `Rp ${Math.round(effectiveGasCost).toLocaleString("en-US")}` : "-"}
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div><label className={labelClass}>Gas_MMBTu_PGN</label><input type="text" value={form.gasMmbtuPgn ?? ""} onChange={(e) => setKey("gasMmbtuPgn", e.target.value)} className={inputClass} /></div>
              <div><label className={labelClass}>Gas_MMBTu_CNG</label><input type="text" value={form.gasMmbtuCng ?? ""} onChange={(e) => setKey("gasMmbtuCng", e.target.value)} className={inputClass} /></div>
              <div><label className={labelClass}>Penalty_MMBTu_PGN</label><input type="text" value={form.penaltyMmbtuPgn ?? ""} onChange={(e) => setKey("penaltyMmbtuPgn", e.target.value)} className={inputClass} /></div>
              <div><label className={labelClass}>Kurs USD → IDR</label><input type="text" value={form.exchangeRateUsdToIdr ?? ""} onChange={(e) => setKey("exchangeRateUsdToIdr", e.target.value)} className={inputClass} /></div>
              <div><label className={labelClass}>Cost_$/MMBTu PGN</label><input type="text" value={form.costUsdMmbtuPgn ?? ""} onChange={(e) => setKey("costUsdMmbtuPgn", e.target.value)} className={inputClass} /></div>
              <div><label className={labelClass}>Cost_$/Penalty PGN</label><input type="text" value={form.costUsdPenaltyPgn ?? ""} onChange={(e) => setKey("costUsdPenaltyPgn", e.target.value)} className={inputClass} /></div>
              <div><label className={labelClass}>Cost_$/MMBTu CNG</label><input type="text" value={form.costUsdMmbtuCng ?? ""} onChange={(e) => setKey("costUsdMmbtuCng", e.target.value)} className={inputClass} /></div>
              <div><label className={labelClass}>Gas_Cost_IDR (Auto/Manual)</label><input type="text" placeholder={autoGasIdr !== null ? String(autoGasIdr) : "Auto"} value={form.gasCostIdr ?? ""} onChange={(e) => setKey("gasCostIdr", e.target.value)} className={inputClass} /></div>
            </div>
          </div>

          {/* WATER DEEPWELL */}
          <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/50 bg-emerald-50/50 dark:bg-emerald-950/20 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-extrabold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                4. Water (Deepwell DW1–DW4)
              </span>
              <span className="font-mono text-xs font-bold text-emerald-700 dark:text-emerald-300">
                Total: {effectiveWaterM3 !== null ? `${Math.round(effectiveWaterM3).toLocaleString("en-US")} m³` : "-"} •{" "}
                {effectiveWaterCost !== null ? `Rp ${Math.round(effectiveWaterCost).toLocaleString("en-US")}` : "-"}
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
              <div><label className={labelClass}>Water DW1 (m³)</label><input type="text" value={form.waterM3Dw1 ?? ""} onChange={(e) => setKey("waterM3Dw1", e.target.value)} className={inputClass} /></div>
              <div><label className={labelClass}>Water DW2 (m³)</label><input type="text" value={form.waterM3Dw2 ?? ""} onChange={(e) => setKey("waterM3Dw2", e.target.value)} className={inputClass} /></div>
              <div><label className={labelClass}>Water DW3 (m³)</label><input type="text" value={form.waterM3Dw3 ?? ""} onChange={(e) => setKey("waterM3Dw3", e.target.value)} className={inputClass} /></div>
              <div><label className={labelClass}>Water DW4 (m³)</label><input type="text" value={form.waterM3Dw4 ?? ""} onChange={(e) => setKey("waterM3Dw4", e.target.value)} className={inputClass} /></div>
              <div><label className={labelClass}>Total m³ (Auto)</label><input type="text" placeholder={autoWaterM3 !== null ? String(autoWaterM3) : "Auto"} value={form.waterM3 ?? ""} onChange={(e) => setKey("waterM3", e.target.value)} className={inputClass} /></div>
              <div><label className={labelClass}>Cost DW1 (IDR)</label><input type="text" value={form.costDw1 ?? ""} onChange={(e) => setKey("costDw1", e.target.value)} className={inputClass} /></div>
              <div><label className={labelClass}>Cost DW2 (IDR)</label><input type="text" value={form.costDw2 ?? ""} onChange={(e) => setKey("costDw2", e.target.value)} className={inputClass} /></div>
              <div><label className={labelClass}>Cost DW3 (IDR)</label><input type="text" value={form.costDw3 ?? ""} onChange={(e) => setKey("costDw3", e.target.value)} className={inputClass} /></div>
              <div><label className={labelClass}>Cost DW4 (IDR)</label><input type="text" value={form.costDw4 ?? ""} onChange={(e) => setKey("costDw4", e.target.value)} className={inputClass} /></div>
              <div><label className={labelClass}>Water Cost IDR</label><input type="text" placeholder={autoWaterCost !== null ? String(autoWaterCost) : "Auto"} value={form.waterCostIdr ?? ""} onChange={(e) => setKey("waterCostIdr", e.target.value)} className={inputClass} /></div>
            </div>
          </div>

          {/* FACTORS, CO2 & PV SAVING */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40 p-3.5">
            <div><label className={labelClass}>Faktor Elec (GJ/kWh)</label><input type="text" value={form.faktorElectricityGj ?? ""} onChange={(e) => setKey("faktorElectricityGj", e.target.value)} className={inputClass} /></div>
            <div><label className={labelClass}>Faktor Gas (GJ/MMBTu)</label><input type="text" value={form.factorGasGj ?? ""} onChange={(e) => setKey("factorGasGj", e.target.value)} className={inputClass} /></div>
            <div><label className={labelClass}>Emisi Elec (JAMALI)</label><input type="text" value={form.factorEmisiElectricity ?? ""} onChange={(e) => setKey("factorEmisiElectricity", e.target.value)} className={inputClass} /></div>
            <div><label className={labelClass}>Emisi Gas (tCO₂/MMBTu)</label><input type="text" value={form.factorEmisiGas ?? ""} onChange={(e) => setKey("factorEmisiGas", e.target.value)} className={inputClass} /></div>
            <div><label className={labelClass}>Total tCO₂e (Auto)</label><input type="text" placeholder={autoCo2 !== null ? String(autoCo2) : "Auto"} value={form.tonCo2 ?? ""} onChange={(e) => setKey("tonCo2", e.target.value)} className={inputClass} /></div>
            <div><label className={labelClass}>Tarif Saving PV</label><input type="text" value={form.tarifSavingPv ?? ""} onChange={(e) => setKey("tarifSavingPv", e.target.value)} className={inputClass} /></div>
            <div><label className={labelClass}>Est. Saving PV (IDR)</label><input type="text" placeholder={autoSavingPv !== null ? String(autoSavingPv) : "Auto"} value={form.estimatedSavingCostIdr ?? ""} onChange={(e) => setKey("estimatedSavingCostIdr", e.target.value)} className={inputClass} /></div>
            <div><label className={labelClass}>Catatan</label><input type="text" value={form.notes ?? ""} onChange={(e) => setKey("notes", e.target.value)} className={inputClass} /></div>
          </div>

          <label className="inline-flex items-center gap-2 text-xs sm:text-sm font-semibold text-slate-600 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={recalcYear}
              onChange={(e) => setRecalcYear(e.target.checked)}
              className="rounded border-slate-300 text-sky-600 focus:ring-sky-500"
            />
            <span>Hitung ulang otomatis total tahunan {year} untuk Dashboard 1 &amp; Dashboard 2</span>
          </label>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-sm font-bold shadow-sm disabled:opacity-50 cursor-pointer"
            >
              {saving ? "Menyimpan..." : "Simpan ke Database"}
            </button>
          </div>
        </form>
      </div>
    </BlurredFullScreenBackdrop>
  );
}

interface CepModalProps {
  open: boolean;
  editing: BigDataCepItem | null;
  onClose: () => void;
  onSaved: (items: BigDataCepItem[], message: string) => void;
}

export function BigDataCepModal({ open, editing, onClose, onSaved }: CepModalProps) {
  const [year, setYear] = useState<string>(String(new Date().getFullYear()));
  const [machine, setMachine] = useState<string>("");
  const [beforeText, setBeforeText] = useState<string>("");
  const [afterText, setAfterText] = useState<string>("");
  const [resultText, setResultText] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrMsg(null);
    if (editing) {
      setYear(editing.year ? String(editing.year) : "");
      setMachine(editing.machine ?? "");
      setBeforeText(editing.beforeText ?? "");
      setAfterText(editing.afterText ?? "");
      setResultText(editing.resultText ?? "");
    } else {
      setYear(String(new Date().getFullYear()));
      setMachine("");
      setBeforeText("");
      setAfterText("");
      setResultText("");
    }
  }, [open, editing]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!machine.trim()) {
      setErrMsg("Nama mesin wajib diisi.");
      return;
    }
    const parsedYear = year.trim() ? Number(year.trim()) : null;
    if (parsedYear !== null && (!Number.isFinite(parsedYear) || parsedYear < 2000 || parsedYear > 2100)) {
      setErrMsg("Tahun harus berupa angka 2000–2100.");
      return;
    }
    try {
      setSaving(true);
      setErrMsg(null);
      const payload = {
        year: parsedYear !== null ? Math.round(parsedYear) : null,
        machine: machine.trim(),
        beforeText: beforeText.trim(),
        afterText: afterText.trim(),
        resultText: resultText.trim()
      };
      if (editing) {
        const items = await updateProgramCepApi(editing.id, payload);
        onSaved(items, `Program CEP "${payload.machine}" berhasil diperbarui.`);
      } else {
        const items = await createProgramCepApi(payload);
        onSaved(items, `Program CEP "${payload.machine}" berhasil ditambahkan ke database.`);
      }
      onClose();
    } catch (err: any) {
      setErrMsg(
        err?.message ||
          "Gagal menyimpan Program CEP. Pastikan backend aktif dan akun berstatus Admin / Senior Unit Head."
      );
    } finally {
      setSaving(false);
    }
  };

  const inputClass =
    "w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2.5 text-sm font-medium text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-sky-500/40";
  const labelClass = "block text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300 mb-1.5";

  return (
    <BlurredFullScreenBackdrop open={open} onClose={onClose}>
      <div className="relative w-[760px] max-w-full max-h-[90vh] overflow-y-auto scrollbar-thin rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-5 sm:p-6 shadow-2xl space-y-5">
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3">
          <div>
            <h2 className="text-lg font-extrabold text-slate-900 dark:text-white">
              {editing ? "Edit Program CEP" : "Tambah Program CEP Baru"}
            </h2>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">
              Catat inisiatif efisiensi energi &amp; utilitas (Tahun, Mesin, Before, After, dan Hasil).
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup modal"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {errMsg && (
          <div className="rounded-xl border border-rose-500/30 bg-rose-50 dark:bg-rose-950/40 px-4 py-2.5 text-sm font-semibold text-rose-700 dark:text-rose-300">
            {errMsg}
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className={labelClass}>Tahun</label>
              <input
                type="number"
                min={2000}
                max={2100}
                placeholder="cth. 2024"
                value={year}
                onChange={(e) => setYear(e.target.value)}
                className={`${inputClass} font-mono font-bold`}
              />
            </div>
            <div className="sm:col-span-2">
              <label className={labelClass}>Mesin / Area *</label>
              <input
                type="text"
                required
                placeholder="cth. Boiler-3, Cooling Tower WF2, Chiller 100 (BP WF2)"
                value={machine}
                onChange={(e) => setMachine(e.target.value)}
                className={inputClass}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelClass}>Before (Kondisi Sebelumnya)</label>
              <textarea
                rows={5}
                placeholder={"cth. Sistem Cooling tower running 24 jam non stop\n* Tidak mengikuti beban"}
                value={beforeText}
                onChange={(e) => setBeforeText(e.target.value)}
                className={inputClass}
              />
            </div>
            <div>
              <label className={labelClass}>After (Perbaikan / Implementasi)</label>
              <textarea
                rows={5}
                placeholder={"cth. Cooling Tower menggunakan sistem otomatis & Dipasang Inverter\n* Pasang sensor suhu di cooling tank (30°C)"}
                value={afterText}
                onChange={(e) => setAfterText(e.target.value)}
                className={inputClass}
              />
            </div>
          </div>

          <div>
            <label className={labelClass}>Hasil (Dampak / Benefit)</label>
            <input
              type="text"
              placeholder="cth. Reduce Konsumsi Energi Listrik / Reduce Konsumsi bahan bakar Gas"
              value={resultText}
              onChange={(e) => setResultText(e.target.value)}
              className={inputClass}
            />
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-500 text-white text-sm font-bold shadow-sm disabled:opacity-50 cursor-pointer"
            >
              {saving ? "Menyimpan..." : editing ? "Simpan Perubahan" : "Simpan ke Database"}
            </button>
          </div>
        </form>
      </div>
    </BlurredFullScreenBackdrop>
  );
}
