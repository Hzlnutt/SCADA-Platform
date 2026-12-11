import { useCallback, useEffect, useState, type FormEvent } from "react";
import { getJson, postJson } from "../../services/api.client";
import { getSocket } from "../../services/socket.service";
import { getWibMonthIso } from "../../services/water.service";
import { useConfigStore, type GasGhvHistoryItem } from "../../store/config.store";
import { useTranslation } from "../../i18n/useTranslation";
import { GasLiveBadge, GasSubNav } from "../../components/gas/GasShared";
import {
  computeGasCorrectionFactor,
  computeGasKFactor,
  computeGasMmbtu,
  computeMmbtuPerVb,
  DEFAULT_GAS_GHV,
  formatIdNum,
  GAS_K_COEFF,
  GAS_M3_TO_SCF,
  GAS_PB_BAR,
  GAS_TB_C,
  PERTAGAS_GAS_COMPOSITION,
  PERTAGAS_PHYSICAL_PROPERTIES
} from "../../data/gasOverviewData";

interface GasFormulaApiResponse {
  data: {
    ghvBtuScf: number;
    ghvMonth: string;
    ghvUpdatedAt: string;
    ghvUpdatedBy: string;
    ghvNote: string;
    ghvHistory: GasGhvHistoryItem[];
    mmbtuPerVb: number;
    fixedConstants: {
      pbBar: number;
      tbC: number;
      kCoeff: number;
      kFormula: string;
      m3ToScf: number;
      defaultGhvBtuScf: number;
    };
    livePlc: {
      online: boolean;
      pressureGasBar: number | null;
      tempGasC: number | null;
      kFactor: number | null;
      correctionFactor: number | null;
      boiler4FlowNm3h: number | null;
      boiler5FlowNm3h: number | null;
    };
  };
}

interface BoilerLivePayload {
  online: boolean;
  ts: number;
  gasKFactor?: number;
  gasCorrectionFactor?: number;
  pressureGas?: number | null;
  tempGas?: number | null;
  gasFlowRateNm3h?: number;
  boiler4GasRateNm3h?: number;
  data?: {
    PressureGas_5?: number;
    TempGas_5?: number;
  } | null;
}

function formatWibDateTime(isoStr: string): string {
  if (!isoStr) return "—";
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return isoStr;
  return new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).format(d);
}

export default function GasConfig() {
  const { language } = useTranslation();
  const isEn = language === "en";
  const fetchRates = useConfigStore((s) => s.fetchRates);

  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [statusMsg, setStatusMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // Stored GHV config (ONLY GHV is editable monthly)
  const [savedGhv, setSavedGhv] = useState<number>(DEFAULT_GAS_GHV);
  const [savedMonth, setSavedMonth] = useState<string>(() => getWibMonthIso());
  const [savedUpdatedAt, setSavedUpdatedAt] = useState<string>("");
  const [savedUpdatedBy, setSavedUpdatedBy] = useState<string>("System Default (PT. Pertagas Niaga)");
  const [savedNote, setSavedNote] = useState<string>("");
  const [ghvHistory, setGhvHistory] = useState<GasGhvHistoryItem[]>([]);

  // Form inputs (strictly GHV + effective month + optional note)
  const [ghvInput, setGhvInput] = useState<string>(String(DEFAULT_GAS_GHV));
  const [monthInput, setMonthInput] = useState<string>(() => getWibMonthIso());
  const [noteInput, setNoteInput] = useState<string>("");

  // Live PLC state (read-only verification of fixed VB formula)
  const [plcOnline, setPlcOnline] = useState<boolean>(false);
  const [livePressureBar, setLivePressureBar] = useState<number | null>(null);
  const [liveTempC, setLiveTempC] = useState<number | null>(null);
  const [liveKFactor, setLiveKFactor] = useState<number | null>(null);
  const [liveCorrectionFactor, setLiveCorrectionFactor] = useState<number | null>(null);
  const [liveTotalFlowNm3h, setLiveTotalFlowNm3h] = useState<number | null>(null);

  const applyApiPayload = useCallback((d: GasFormulaApiResponse["data"], syncForm = false) => {
    setSavedGhv(d.ghvBtuScf);
    setSavedMonth(d.ghvMonth || getWibMonthIso());
    setSavedUpdatedAt(d.ghvUpdatedAt || "");
    setSavedUpdatedBy(d.ghvUpdatedBy || "System Default");
    setSavedNote(d.ghvNote || "");
    setGhvHistory(Array.isArray(d.ghvHistory) ? d.ghvHistory : []);

    if (syncForm) {
      setGhvInput(String(d.ghvBtuScf));
      setMonthInput(d.ghvMonth || getWibMonthIso());
    }

    if (d.livePlc) {
      setPlcOnline(Boolean(d.livePlc.online));
      if (d.livePlc.online) {
        setLivePressureBar(d.livePlc.pressureGasBar);
        setLiveTempC(d.livePlc.tempGasC);
        setLiveKFactor(d.livePlc.kFactor);
        setLiveCorrectionFactor(d.livePlc.correctionFactor);
        const f4 = d.livePlc.boiler4FlowNm3h ?? 0;
        const f5 = d.livePlc.boiler5FlowNm3h ?? 0;
        setLiveTotalFlowNm3h(Number((f4 + f5).toFixed(1)));
      }
    }
  }, []);

  const fetchGasFormulaConfig = useCallback(
    async (syncForm = true) => {
      try {
        setLoading(true);
        const res = await getJson<GasFormulaApiResponse>("/config/gas-formula");
        if (res?.data) {
          applyApiPayload(res.data, syncForm);
        }
      } catch {
        // Fallback silently to defaults already in state
      } finally {
        setLoading(false);
      }
    },
    [applyApiPayload]
  );

  useEffect(() => {
    void fetchGasFormulaConfig(true);
  }, [fetchGasFormulaConfig]);

  useEffect(() => {
    const socket = getSocket();

    const handleBoiler5Live = (payload: BoilerLivePayload) => {
      if (!payload || !payload.online || !payload.data) {
        setPlcOnline(false);
        return;
      }
      setPlcOnline(true);
      const pRaw = payload.pressureGas ?? payload.data.PressureGas_5;
      const tRaw = payload.tempGas ?? payload.data.TempGas_5;
      const pVal = typeof pRaw === "number" && Number.isFinite(pRaw) ? Number(pRaw.toFixed(2)) : null;
      const tVal = typeof tRaw === "number" && Number.isFinite(tRaw) ? Number(tRaw.toFixed(1)) : null;
      setLivePressureBar(pVal);
      setLiveTempC(tVal);
      setLiveKFactor(
        typeof payload.gasKFactor === "number" && Number.isFinite(payload.gasKFactor)
          ? payload.gasKFactor
          : computeGasKFactor(pVal)
      );
      setLiveCorrectionFactor(
        typeof payload.gasCorrectionFactor === "number" && Number.isFinite(payload.gasCorrectionFactor)
          ? payload.gasCorrectionFactor
          : computeGasCorrectionFactor(pVal, tVal)
      );
      const f4 = typeof payload.boiler4GasRateNm3h === "number" ? payload.boiler4GasRateNm3h : 0;
      const f5 = typeof payload.gasFlowRateNm3h === "number" ? payload.gasFlowRateNm3h : 0;
      setLiveTotalFlowNm3h(Number((f4 + f5).toFixed(1)));
    };

    const handleGasConfigUpdate = (payload: GasFormulaApiResponse["data"]) => {
      if (payload && typeof payload.ghvBtuScf === "number") {
        applyApiPayload(payload, false);
      }
    };

    const handleConnect = () => {
      socket.emit("boiler5:subscribe");
    };

    socket.on("boiler5:live", handleBoiler5Live);
    socket.on("gas:config_update", handleGasConfigUpdate);
    socket.on("connect", handleConnect);
    socket.emit("boiler5:subscribe");

    return () => {
      socket.off("boiler5:live", handleBoiler5Live);
      socket.off("gas:config_update", handleGasConfigUpdate);
      socket.off("connect", handleConnect);
    };
  }, [applyApiPayload]);

  // Parsed preview value while user types GHV
  const parsedPreviewGhv = Number(ghvInput.replace(",", "."));
  const isValidPreview = Number.isFinite(parsedPreviewGhv) && parsedPreviewGhv >= 500 && parsedPreviewGhv <= 2000;
  const previewGhv = isValidPreview ? parsedPreviewGhv : savedGhv;
  const previewMmbtuPerVb = computeMmbtuPerVb(previewGhv);
  const savedMmbtuPerVb = computeMmbtuPerVb(savedGhv);
  const liveFlowMmbtuh =
    plcOnline && liveTotalFlowNm3h !== null
      ? Number(computeGasMmbtu(liveTotalFlowNm3h, savedGhv).toFixed(2))
      : null;

  const handleSubmitGhv = async (e: FormEvent) => {
    e.preventDefault();
    setStatusMsg(null);
    const val = Number(ghvInput.replace(",", "."));
    if (!Number.isFinite(val) || val < 500 || val > 2000) {
      setStatusMsg({
        type: "error",
        text: isEn
          ? "GHV must be a valid number between 500 and 2000 BTU/SCF."
          : "Nilai GHV harus berupa angka valid antara 500 hingga 2.000 BTU/SCF."
      });
      return;
    }

    try {
      setSaving(true);
      const res = await postJson<{ success: boolean; data: GasFormulaApiResponse["data"] }>(
        "/config/gas-formula",
        {
          ghvBtuScf: Number(val.toFixed(4)),
          ghvMonth: monthInput || getWibMonthIso(),
          note: noteInput.trim() || undefined
        }
      );
      if (res?.data) {
        applyApiPayload(res.data, true);
        setNoteInput("");
        void fetchRates();
        setStatusMsg({
          type: "success",
          text: isEn
            ? `Monthly GHV updated to ${formatIdNum(res.data.ghvBtuScf, 4)} BTU/SCF. All Gas MMBTU calculations now use the new value.`
            : `Nilai GHV bulanan berhasil diperbarui ke ${formatIdNum(res.data.ghvBtuScf, 4)} BTU/SCF. Seluruh perhitungan MMBTU Gas langsung mengikuti nilai terbaru.`
        });
      }
    } catch (err: any) {
      setStatusMsg({
        type: "error",
        text: err?.message || (isEn ? "Failed to save GHV value." : "Gagal menyimpan nilai GHV.")
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4 pb-6">
      <GasSubNav active="config" />

      {/* ── Page Header Banner ── */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 shadow-xs">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-amber-500/15 dark:bg-amber-400/15 border border-amber-500/35 flex items-center justify-center shrink-0">
            <svg className="w-5 h-5 text-amber-600 dark:text-amber-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
              <circle cx="12" cy="12" r="3" />
            </svg>
          </div>
          <div className="min-w-0">
            <h1 className="text-sm sm:text-base font-extrabold tracking-wide text-slate-900 dark:text-white uppercase truncate">
              {isEn ? "Gas Calculation Config (GHV & Contract Constants)" : "Konfigurasi Rumus Gas (GHV & Konstanta Kontrak)"}
            </h1>
            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              {isEn
                ? "Monthly manual input for GHV (BTU/SCF) only — TB, PB, K formula, and 35.3147 conversion are fixed per contract."
                : "Input manual bulanan khusus nilai GHV (BTU/SCF) — konstanta TB, PB, rumus K, dan faktor 35,3147 bersifat fixed sesuai kontrak."}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-extrabold bg-amber-500/12 text-amber-800 dark:text-amber-300 border border-amber-500/35">
            <span>GHV Aktif:</span>
            <span className="font-mono">{formatIdNum(savedGhv, 4)} BTU/SCF</span>
          </span>
          <GasLiveBadge online={plcOnline} />
        </div>
      </div>

      {/* ── Row 1: LEFT Editable GHV Input (5 cols) | RIGHT Fixed Contract Constants & Live Formula (7 cols) ── */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* LEFT (5 cols): Editable Monthly GHV Input ONLY */}
        <form
          onSubmit={handleSubmitGhv}
          className="lg:col-span-5 rounded-2xl border-2 border-amber-400/75 dark:border-amber-500/50 bg-white dark:bg-slate-900 shadow-xs flex flex-col justify-between overflow-hidden"
        >
          <div>
            <div className="px-4 py-3 border-b border-amber-200/80 dark:border-slate-800 bg-gradient-to-r from-amber-50 via-amber-50/60 to-white dark:from-amber-950/35 dark:via-slate-900 dark:to-slate-900 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white uppercase tracking-wide">
                  {isEn ? "Gross Heating Value (GHV)" : "Input Nilai GHV (Bulanan)"}
                </h2>
                <p className="text-[10.5px] font-semibold text-amber-800/85 dark:text-amber-300/90">
                  {isEn
                    ? "Only parameter editable manually each month"
                    : "Satu-satunya parameter yang diubah manual setiap bulan"}
                </p>
              </div>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-500 text-white uppercase tracking-wider">
                {isEn ? "Editable" : "Input Manual"}
              </span>
            </div>

            <div className="p-4 space-y-4">
              {statusMsg && (
                <div
                  className={`rounded-xl border px-3.5 py-2.5 text-xs font-semibold ${
                    statusMsg.type === "success"
                      ? "bg-emerald-50 dark:bg-emerald-950/40 border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300"
                      : "bg-rose-50 dark:bg-rose-950/40 border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300"
                  }`}
                >
                  {statusMsg.text}
                </div>
              )}

              <div>
                <label className="block text-[11px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
                  {isEn ? "GHV Value (BTU/SCF)" : "Nilai GHV (BTU/SCF)"}
                </label>
                <div className="relative">
                  <input
                    type="number"
                    step="0.0001"
                    min="500"
                    max="2000"
                    required
                    value={ghvInput}
                    onChange={(e) => setGhvInput(e.target.value)}
                    disabled={loading || saving}
                    placeholder="1030.9822"
                    className="w-full rounded-xl border-2 border-slate-200/80 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 px-3.5 py-2.5 pr-24 font-mono text-base font-extrabold text-slate-900 dark:text-white focus:outline-none focus:border-amber-500 dark:focus:border-amber-400 transition"
                  />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] font-extrabold text-slate-500 dark:text-slate-400 pointer-events-none">
                    BTU/SCF
                  </span>
                </div>
                <p className="mt-1 text-[10.5px] text-slate-500 dark:text-slate-400">
                  {isEn
                    ? "Refer to GAS.HEAT.VAL (BTU/SCF) on monthly PT. Pertagas Niaga / PGN certificate."
                    : "Ambil dari baris GAS.HEAT.VAL (BTU/SCF) pada sertifikat gas bulanan PT. Pertagas Niaga / PGN."}
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
                    {isEn ? "Effective Month" : "Periode Bulan"}
                  </label>
                  <input
                    type="month"
                    value={monthInput}
                    onChange={(e) => setMonthInput(e.target.value)}
                    disabled={loading || saving}
                    className="w-full rounded-xl border border-slate-200/80 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-bold text-slate-900 dark:text-white focus:outline-none focus:border-amber-500 transition"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
                    {isEn ? "Certificate Note (Optional)" : "Catatan Sertifikat (Opsional)"}
                  </label>
                  <input
                    type="text"
                    maxLength={240}
                    value={noteInput}
                    onChange={(e) => setNoteInput(e.target.value)}
                    disabled={loading || saving}
                    placeholder={isEn ? "e.g. Pertagas Dec 2026" : "Mis. Pertagas Des 2026"}
                    className="w-full rounded-xl border border-slate-200/80 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs font-semibold text-slate-900 dark:text-white focus:outline-none focus:border-amber-500 transition"
                  />
                </div>
              </div>

              {/* Live Conversion Preview */}
              <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/70 p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span className="font-bold text-slate-500 dark:text-slate-400">
                    {isEn ? "Preview Conversion Factor (MMBTU / VB)" : "Preview Faktor Kalor (MMBTU / VB)"}
                  </span>
                  <span className="font-mono text-xs font-extrabold text-sky-600 dark:text-sky-400">
                    {formatIdNum(previewMmbtuPerVb, 8)} MMBTU/Nm³
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span className="font-bold text-slate-500 dark:text-slate-400">
                    {isEn ? "Example: 1,000 Nm³ VB equals" : "Simulasi: 1.000 Nm³ VB setara"}
                  </span>
                  <span className="font-mono text-xs font-extrabold text-emerald-600 dark:text-emerald-400">
                    {formatIdNum(computeGasMmbtu(1000, previewGhv), 2)} MMBTU
                  </span>
                </div>
                <div className="pt-1.5 border-t border-slate-200/80 dark:border-slate-800 flex flex-wrap items-center justify-between gap-1 text-[10px] text-slate-500 dark:text-slate-400">
                  <span>
                    {isEn ? "Last updated:" : "Update terakhir:"}{" "}
                    <strong className="text-slate-900 dark:text-slate-200">{savedUpdatedBy}</strong>
                  </span>
                  <span className="font-mono">
                    {savedUpdatedAt ? `${formatWibDateTime(savedUpdatedAt)} WIB` : `Periode ${savedMonth}`}
                  </span>
                </div>
                {savedNote && (
                  <div className="text-[10px] text-slate-500 dark:text-slate-400 italic">
                    {savedNote}
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setGhvInput(String(DEFAULT_GAS_GHV))}
              disabled={saving}
              className="px-3 py-2 rounded-xl border border-slate-200/80 dark:border-slate-700 bg-white dark:bg-slate-800 text-[11px] font-bold text-slate-500 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 transition cursor-pointer"
            >
              {isEn ? `Default (${formatIdNum(DEFAULT_GAS_GHV, 4)})` : `Default Pertagas (${formatIdNum(DEFAULT_GAS_GHV, 4)})`}
            </button>
            <button
              type="submit"
              disabled={loading || saving || !isValidPreview}
              className="px-4 py-2 rounded-xl bg-gradient-to-r from-sky-700 to-sky-600 hover:from-sky-800 hover:to-sky-700 disabled:opacity-50 text-white text-xs font-extrabold tracking-wide shadow-sm transition cursor-pointer"
            >
              {saving
                ? isEn
                  ? "Saving..."
                  : "Menyimpan..."
                : isEn
                  ? "Save Monthly GHV"
                  : "Simpan Nilai GHV"}
            </button>
          </div>
        </form>

        {/* RIGHT (7 cols): Fixed Contract Constants & Live Formula Verification */}
        <div className="lg:col-span-7 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs flex flex-col justify-between overflow-hidden">
          <div>
            <div className="px-4 py-3 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white uppercase tracking-wide">
                  {isEn ? "Fixed Contract Constants & Live Verification" : "Parameter Fixed Kontrak & Kalkulasi Live"}
                </h2>
                <p className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
                  {isEn
                    ? "Read-only constants locked according to PT Widatra Bhakti Gas Supply Agreement"
                    : "Terkunci (Read-Only) sesuai Perjanjian Suplai Gas & Simulasi CNG/PGN PT Widatra Bhakti"}
                </p>
              </div>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700 uppercase">
                <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
                  <rect x="5" y="11" width="14" height="10" rx="2" />
                  <path d="M8 11V7a4 4 0 118 0v4" />
                </svg>
                FIXED
              </span>
            </div>

            <div className="p-4 space-y-4">
              {/* 6 Parameter Cards (4 Fixed Constants + 2 Live PLC Sensors) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 p-3">
                  <div className="flex items-center justify-between gap-1 text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400">
                    <span>Tekanan Dasar (PB)</span>
                    <span className="px-1.5 py-0.2 rounded bg-slate-200 dark:bg-slate-800 text-[9px] font-extrabold text-slate-600 dark:text-slate-300">
                      FIXED
                    </span>
                  </div>
                  <div className="mt-1 font-mono text-base font-extrabold text-slate-900 dark:text-white">
                    {formatIdNum(GAS_PB_BAR, 5)} <span className="text-xs font-bold text-slate-500">bar</span>
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-500 dark:text-slate-400">
                    Tekanan atmosfer standar (1 atm)
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 p-3">
                  <div className="flex items-center justify-between gap-1 text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400">
                    <span>Base Temp (TB)</span>
                    <span className="px-1.5 py-0.2 rounded bg-slate-200 dark:bg-slate-800 text-[9px] font-extrabold text-slate-600 dark:text-slate-300">
                      FIXED
                    </span>
                  </div>
                  <div className="mt-1 font-mono text-base font-extrabold text-slate-900 dark:text-white">
                    {GAS_TB_C} <span className="text-xs font-bold text-slate-500">°C</span>
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-500 dark:text-slate-400">
                    273 + {GAS_TB_C} = 300 K (PGN/CNG)
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 p-3">
                  <div className="flex items-center justify-between gap-1 text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400">
                    <span>Faktor K</span>
                    <span className="px-1.5 py-0.2 rounded bg-slate-200 dark:bg-slate-800 text-[9px] font-extrabold text-slate-600 dark:text-slate-300">
                      FIXED
                    </span>
                  </div>
                  <div className="mt-1 font-mono text-sm font-extrabold text-slate-900 dark:text-white">
                    1 + ({formatIdNum(GAS_K_COEFF, 3)} × P)
                  </div>
                  <div className="mt-0.5 text-[10px] font-mono text-emerald-700 dark:text-emerald-400">
                    {plcOnline && liveKFactor !== null
                      ? `Live: ${formatIdNum(liveKFactor, 4)} (P=${formatIdNum(livePressureBar ?? 0, 2)})`
                      : "Ref P=2,50 bar → K=1,005"}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 p-3">
                  <div className="flex items-center justify-between gap-1 text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400">
                    <span>Faktor m³ → SCF</span>
                    <span className="px-1.5 py-0.2 rounded bg-slate-200 dark:bg-slate-800 text-[9px] font-extrabold text-slate-600 dark:text-slate-300">
                      FIXED
                    </span>
                  </div>
                  <div className="mt-1 font-mono text-base font-extrabold text-slate-900 dark:text-white">
                    {formatIdNum(GAS_M3_TO_SCF, 4)}
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-500 dark:text-slate-400">
                    SCF per 1 m³ Standard Volume
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200/80 dark:border-sky-900/60 bg-slate-50/80 dark:bg-sky-950/20 p-3">
                  <div className="flex items-center justify-between gap-1 text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400">
                    <span>Pressure Live (P)</span>
                    <span className={`w-2 h-2 rounded-full ${plcOnline ? "bg-emerald-500 animate-pulse" : "bg-rose-500"}`} />
                  </div>
                  <div className="mt-1 font-mono text-base font-extrabold text-slate-900 dark:text-white">
                    {plcOnline && livePressureBar !== null ? (
                      <>
                        {formatIdNum(livePressureBar, 2)} <span className="text-xs font-bold text-slate-500">bar</span>
                      </>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-500 dark:text-slate-400">
                    PLC Tag: PressureGas_5
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200/80 dark:border-sky-900/60 bg-slate-50/80 dark:bg-sky-950/20 p-3">
                  <div className="flex items-center justify-between gap-1 text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400">
                    <span>Temp Live (Tavg)</span>
                    <span className={`w-2 h-2 rounded-full ${plcOnline ? "bg-emerald-500 animate-pulse" : "bg-rose-500"}`} />
                  </div>
                  <div className="mt-1 font-mono text-base font-extrabold text-slate-900 dark:text-white">
                    {plcOnline && liveTempC !== null ? (
                      <>
                        {formatIdNum(liveTempC, 1)} <span className="text-xs font-bold text-slate-500">°C</span>
                      </>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-500 dark:text-slate-400">
                    PLC Tag: TempGas_5
                  </div>
                </div>
              </div>

              {/* Official Contract Equations Box */}
              <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-gradient-to-br from-slate-50 to-slate-100/70 dark:from-slate-950 dark:to-slate-900 p-3.5 space-y-2.5">
                <div className="text-[10.5px] font-extrabold uppercase tracking-wider text-slate-900 dark:text-sky-300">
                  {isEn ? "Active Calculation Formulas (Backend & Frontend)" : "Rumus Aktif pada Sistem (Backend & Frontend)"}
                </div>
                <div className="space-y-1.5 font-mono text-[11px] sm:text-xs">
                  <div className="rounded-lg bg-white/90 dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 px-3 py-2 text-slate-900 dark:text-slate-100 overflow-x-auto scrollbar-thin whitespace-nowrap">
                    <span className="font-extrabold text-sky-600 dark:text-sky-400">VB</span> = V Total × ((1,01325 + P) / 1,01325) × ((273 + 27) / (273 + Tavg)) × (1 + 0,002 × P)
                  </div>
                  <div className="rounded-lg bg-white/90 dark:bg-slate-900 border border-amber-300/70 dark:border-amber-800/60 px-3 py-2 text-slate-900 dark:text-slate-100 overflow-x-auto scrollbar-thin whitespace-nowrap">
                    <span className="font-extrabold text-amber-600 dark:text-amber-400">MMBTU</span> = (35,3147 / 1) × (
                    <span className="font-extrabold text-amber-700 dark:text-amber-300">{formatIdNum(savedGhv, 4)}</span> / 1.000.000) × VB
                  </div>
                </div>

                {/* Live Computed Results */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                  <div className="rounded-lg bg-white/90 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800 px-3 py-2">
                    <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400">Correction Factor Live</div>
                    <div className="font-mono text-sm font-extrabold text-slate-900 dark:text-white">
                      {plcOnline && liveCorrectionFactor !== null ? formatIdNum(liveCorrectionFactor, 4) : "—"}
                    </div>
                  </div>
                  <div className="rounded-lg bg-white/90 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800 px-3 py-2">
                    <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400">Faktor Kalor Aktif</div>
                    <div className="font-mono text-sm font-extrabold text-amber-600 dark:text-amber-400">
                      {formatIdNum(savedMmbtuPerVb, 6)} <span className="text-[10px]">MMBTU/Nm³</span>
                    </div>
                  </div>
                  <div className="rounded-lg bg-white/90 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800 px-3 py-2">
                    <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400">Live Flow Energi (B4+B5)</div>
                    <div className="font-mono text-sm font-extrabold text-emerald-600 dark:text-emerald-400">
                      {liveFlowMmbtuh !== null ? `${formatIdNum(liveFlowMmbtuh, 2)} MMBTU/h` : "—"}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ── Row 2: LEFT Pertagas Gas Composition Reference (6 cols) | RIGHT Monthly GHV Update History (6 cols) ── */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* LEFT (6 cols): Reference Certificate Properties & Gas Composition (PT. Pertagas Niaga) */}
        <div className="lg:col-span-6 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs flex flex-col overflow-hidden">
          <div className="px-4 py-2.5 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white">
                {isEn ? "Gas Composition & Properties Reference" : "Referensi Komposisi & Properti Gas"}
              </h2>
              <p className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
                PT. Pertagas Niaga / PT. Pertamina Gas (Fixed Reference Printout)
              </p>
            </div>
            <span className="px-2 py-0.5 rounded-full text-[9.5px] font-extrabold bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-300 uppercase">
              Read-Only
            </span>
          </div>

          <div className="p-4 space-y-4">
            {/* Physical properties summary grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {PERTAGAS_PHYSICAL_PROPERTIES.map((prop) => (
                <div
                  key={prop.label}
                  className="flex items-center justify-between gap-2 rounded-lg border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 px-3 py-1.5 text-[11px]"
                >
                  <span className="font-semibold text-slate-500 dark:text-slate-400 truncate">{prop.label}</span>
                  <span className="font-mono font-extrabold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {prop.value}
                    {prop.unit !== "—" ? ` ${prop.unit}` : ""}
                  </span>
                </div>
              ))}
            </div>

            {/* Gas Composition Table */}
            <div className="overflow-x-auto scrollbar-thin">
              <table className="w-full min-w-[380px] text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-slate-200/80 dark:border-slate-800 text-[10.5px] uppercase text-slate-500 dark:text-slate-400">
                    <th className="py-1.5 pr-2 font-extrabold">{isEn ? "Component" : "Komponen Gas"}</th>
                    <th className="py-1.5 px-2 font-extrabold">Tag</th>
                    <th className="py-1.5 pl-2 text-right font-extrabold">Mol %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-[11px]">
                  {PERTAGAS_GAS_COMPOSITION.map((row) => (
                    <tr key={row.tag} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/35">
                      <td className="py-1.5 pr-2 font-semibold text-slate-900 dark:text-slate-200">{row.component}</td>
                      <td className="py-1.5 px-2 font-mono text-[10.5px] text-slate-500 dark:text-slate-400">{row.tag}</td>
                      <td className="py-1.5 pl-2 text-right font-mono font-bold text-slate-900 dark:text-slate-100">
                        {formatIdNum(row.molPct, 4)} %
                      </td>
                    </tr>
                  ))}
                  <tr className="bg-slate-50/80 dark:bg-slate-800/60 font-extrabold">
                    <td className="py-2 pr-2 text-slate-900 dark:text-white">TOTAL GAS</td>
                    <td className="py-2 px-2 font-mono text-[10.5px] text-slate-500 dark:text-slate-400">TOTAL.GAS</td>
                    <td className="py-2 pl-2 text-right font-mono text-emerald-700 dark:text-emerald-400">100,0000 %</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* RIGHT (6 cols): Monthly GHV Change History */}
        <div className="lg:col-span-6 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs flex flex-col overflow-hidden">
          <div className="px-4 py-2.5 border-b border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-xs sm:text-sm font-extrabold text-slate-900 dark:text-white">
                {isEn ? "Monthly GHV Update History" : "Riwayat Pembaruan Nilai GHV Bulanan"}
              </h2>
              <p className="text-[10.5px] font-medium text-slate-500 dark:text-slate-400">
                {isEn
                  ? "Audit log of every manual monthly GHV update saved to PostgreSQL"
                  : "Catatan riwayat setiap perubahan manual nilai GHV yang tersimpan di PostgreSQL"}
              </p>
            </div>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-slate-100/80 dark:bg-slate-800 text-sky-600 dark:text-sky-300 border border-slate-200/80 dark:border-slate-700">
              {ghvHistory.length} {isEn ? "Records" : "Riwayat"}
            </span>
          </div>

          <div className="p-4 flex-1 flex flex-col">
            {ghvHistory.length > 0 ? (
              <div className="overflow-x-auto scrollbar-thin flex-1">
                <table className="w-full min-w-[460px] text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200/80 dark:border-slate-800 text-[10.5px] uppercase text-slate-500 dark:text-slate-400">
                      <th className="py-2 pr-2 font-extrabold">{isEn ? "Month" : "Periode"}</th>
                      <th className="py-2 px-2 text-right font-extrabold">GHV (BTU/SCF)</th>
                      <th className="py-2 px-2 text-right font-extrabold">MMBTU/Nm³</th>
                      <th className="py-2 px-2 font-extrabold">{isEn ? "Updated By" : "Diubah Oleh"}</th>
                      <th className="py-2 pl-2 font-extrabold">{isEn ? "Note" : "Catatan"}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80 text-[11px]">
                    {ghvHistory.map((item, idx) => (
                      <tr
                        key={`${item.updatedAt}-${idx}`}
                        className={idx === 0 ? "bg-amber-50/60 dark:bg-amber-950/20" : "hover:bg-slate-50/70 dark:hover:bg-slate-800/35"}
                      >
                        <td className="py-2 pr-2 font-mono font-extrabold text-slate-900 dark:text-white whitespace-nowrap">
                          {item.month}
                          {idx === 0 && (
                            <span className="ml-1.5 px-1.5 py-0.2 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[9px] font-extrabold">
                              AKTIF
                            </span>
                          )}
                        </td>
                        <td className="py-2 px-2 text-right font-mono font-extrabold text-amber-700 dark:text-amber-300 whitespace-nowrap">
                          {formatIdNum(item.ghvBtuScf, 4)}
                        </td>
                        <td className="py-2 px-2 text-right font-mono font-semibold text-sky-600 dark:text-sky-400 whitespace-nowrap">
                          {formatIdNum(computeMmbtuPerVb(item.ghvBtuScf), 6)}
                        </td>
                        <td className="py-2 px-2 whitespace-nowrap">
                          <div className="font-semibold text-slate-900 dark:text-slate-200">{item.updatedBy || "User"}</div>
                          <div className="text-[9.5px] font-mono text-slate-500 dark:text-slate-400">
                            {formatWibDateTime(item.updatedAt)}
                          </div>
                        </td>
                        <td className="py-2 pl-2 text-slate-500 dark:text-slate-400 max-w-[180px] truncate" title={item.note || ""}>
                          {item.note || "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-200/80 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950/50 p-6 text-center">
                <div className="w-10 h-10 rounded-full bg-amber-500/15 border border-amber-500/30 flex items-center justify-center mb-2.5">
                  <span className="text-amber-600 dark:text-amber-400 font-extrabold text-sm">GHV</span>
                </div>
                <div className="text-xs font-extrabold text-slate-900 dark:text-white">
                  {isEn ? "Using Default PT. Pertagas Niaga Baseline" : "Menggunakan Nilai Default PT. Pertagas Niaga"}
                </div>
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 max-w-sm">
                  {isEn
                    ? `Active GHV is ${formatIdNum(savedGhv, 4)} BTU/SCF (${formatIdNum(savedMmbtuPerVb, 6)} MMBTU/Nm³). Save a new monthly GHV on the left form to record history here.`
                    : `Nilai GHV aktif saat ini ${formatIdNum(savedGhv, 4)} BTU/SCF (${formatIdNum(savedMmbtuPerVb, 6)} MMBTU/Nm³). Simpan pembaruan GHV bulanan melalui form di sebelah kiri untuk mencatat riwayat di sini.`}
                </p>
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
