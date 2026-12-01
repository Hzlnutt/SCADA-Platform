import { useEffect, useState } from "react";
import { PageHeader } from "../../components/ui/PageHeader";
import { useConfigStore, type WaterConfig, type ElectricityTariff, type GasConfig, type GasCategory } from "../../store/config.store";
import { useAuthStore } from "../../store/auth.store";
import { canAccessConfigAndAudit } from "../../utils/roles";

export default function UtilityConfig() {
  const role = useAuthStore((state) => state.user?.role ?? "user");
  const canAccess = canAccessConfigAndAudit(role);

  if (!canAccess) {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Utility Configuration"
          description="Tarif listrik, air, dan pengaturan utilitas"
        />
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center text-sm text-slate-500 shadow-sm">
          <div className="text-3xl mb-2">🔒</div>
          <h3 className="font-bold text-slate-700 dark:text-slate-200 text-base mb-1">Akses Dibatasi</h3>
          <p>Anda tidak memiliki izin untuk mengakses Konfigurasi Utility. Halaman ini hanya dapat diakses oleh Unit Head, Senior Unit Head, dan Admin.</p>
        </div>
      </div>
    );
  }

  const storeWbpRate = useConfigStore((state) => state.wbpRate);
  const storeLwbpRate = useConfigStore((state) => state.lwbpRate);
  const storePvRate = useConfigStore((state) => state.pvRate);
  const storeWaterConfig = useConfigStore((state) => state.waterConfig);
  const storeElectricityTariffs = useConfigStore((state) => state.electricityTariffs);
  const storeGasConfig = useConfigStore((state) => state.gasConfig);
  const storeGasCategories = useConfigStore((state) => state.gasCategories);
  const fetchRates = useConfigStore((state) => state.fetchRates);
  const setRates = useConfigStore((state) => state.setRates);

  const [wbpRate, setWbpRate] = useState(storeWbpRate);
  const [lwbpRate, setLwbpRate] = useState(storeLwbpRate);
  const [pvRate, setPvRate] = useState(storePvRate);
  const [waterConfig, setWaterConfig] = useState<WaterConfig | null>(null);
  const [electricityTariffs, setElectricityTariffs] = useState<ElectricityTariff[]>(storeElectricityTariffs);
  
  // Gas configurations state
  const [gasConfig, setGasConfig] = useState<GasConfig | null>(null);
  const [gasCategories, setGasCategories] = useState<GasCategory[]>([]);
  
  // Form states for registering new tariff
  const [newValidFrom, setNewValidFrom] = useState("");
  const [newWbpRate, setNewWbpRate] = useState<number | "">("");
  const [newLwbpRate, setNewLwbpRate] = useState<number | "">("");

  // Form states for new gas category
  const [newGasCatName, setNewGasCatName] = useState("");
  const [newGasCatVal, setNewGasCatVal] = useState<number | "">("");

  const [saving, setSaving] = useState(false);
  const [success, setSuccess] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    fetchRates();
  }, [fetchRates]);

  useEffect(() => {
    setWbpRate(storeWbpRate);
    setLwbpRate(storeLwbpRate);
    setPvRate(storePvRate);
    if (storeWaterConfig) setWaterConfig(storeWaterConfig);
    if (storeElectricityTariffs) setElectricityTariffs(storeElectricityTariffs);
    if (storeGasConfig) setGasConfig(storeGasConfig);
    if (storeGasCategories) setGasCategories(storeGasCategories);
  }, [storeWbpRate, storeLwbpRate, storePvRate, storeWaterConfig, storeElectricityTariffs, storeGasConfig, storeGasCategories]);

  const handleAddTariff = () => {
    if (!newValidFrom || newWbpRate === "" || newLwbpRate === "") {
      alert("Mohon isi semua input tarif baru.");
      return;
    }
    
    // Check if duplicate month
    const existingIdx = electricityTariffs.findIndex(t => t.validFrom === newValidFrom);
    if (existingIdx > -1) {
      if (confirm(`Tarif untuk bulan ${newValidFrom} sudah ada. Apakah Anda ingin meng-update-nya?`)) {
        const updated = [...electricityTariffs];
        updated[existingIdx] = {
          validFrom: newValidFrom,
          wbpRate: Number(newWbpRate),
          lwbpRate: Number(newLwbpRate)
        };
        setElectricityTariffs(updated);
      }
    } else {
      setElectricityTariffs(prev => [
        ...prev,
        {
          validFrom: newValidFrom,
          wbpRate: Number(newWbpRate),
          lwbpRate: Number(newLwbpRate)
        }
      ]);
    }

    // Reset inputs
    setNewValidFrom("");
    setNewWbpRate("");
    setNewLwbpRate("");
  };

  const handleDeleteTariff = (validFrom: string) => {
    if (electricityTariffs.length <= 1) {
      alert("Harus menyisakan minimal satu tarif di riwayat.");
      return;
    }
    if (confirm(`Apakah Anda yakin ingin menghapus tarif dari bulan ${validFrom}?`)) {
      setElectricityTariffs(prev => prev.filter(t => t.validFrom !== validFrom));
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSuccess(false);
    setErrorMsg(null);

    try {
      // Find latest rates for top-level config backward compatibility
      const sorted = [...electricityTariffs].sort((a, b) => b.validFrom.localeCompare(a.validFrom));
      const latestWbp = sorted[0]?.wbpRate ?? wbpRate;
      const latestLwbp = sorted[0]?.lwbpRate ?? lwbpRate;
      
      await setRates(
        latestWbp,
        latestLwbp,
        waterConfig || undefined,
        electricityTariffs,
        gasConfig || undefined,
        gasCategories,
        Number(pvRate) || 0
      );
      setSuccess(true);
      setTimeout(() => setSuccess(false), 3000);
    } catch (err: any) {
      console.error("Failed to save utility config:", err);
      setErrorMsg(err?.message || "Gagal menyimpan konfigurasi utility. Silakan coba lagi.");
    } finally {
      setSaving(false);
    }
  };

  const handleAddGasCategory = () => {
    if (!newGasCatName || newGasCatVal === "") {
      alert("Mohon isi semua input kategori gas.");
      return;
    }
    const id = newGasCatName.toLowerCase().replace(/[^a-z0-9]/g, "_");
    // Prevent duplicate ID
    if (gasCategories.some(c => c.id === id)) {
      alert("Kategori dengan nama ini sudah terdaftar.");
      return;
    }
    setGasCategories(prev => [
      ...prev,
      { id, name: newGasCatName, val: Number(newGasCatVal), enabled: true }
    ]);
    setNewGasCatName("");
    setNewGasCatVal("");
  };

  const handleDeleteGasCategory = (id: string) => {
    if (confirm("Apakah Anda yakin ingin menghapus kategori gas ini?")) {
      setGasCategories(prev => prev.filter(c => c.id !== id));
    }
  };

  const handleToggleGasCategory = (id: string) => {
    setGasCategories(prev => prev.map(c => c.id === id ? { ...c, enabled: !c.enabled } : c));
  };

  const formatMonth = (validFrom: string) => {
    const [year, month] = validFrom.split("-");
    const monthNames = [
      "Januari", "Februari", "Maret", "April", "Mei", "Juni",
      "Juli", "Agustus", "September", "Oktober", "November", "Desember"
    ];
    return `${monthNames[parseInt(month) - 1]} ${year}`;
  };

  const sortedTariffs = [...electricityTariffs].sort((a, b) => b.validFrom.localeCompare(a.validFrom));
  const currentLwbpRate = sortedTariffs[0]?.lwbpRate ?? lwbpRate ?? 1035.78;
  const formatExactRate = (val: number) => val.toLocaleString("id-ID", { minimumFractionDigits: 0, maximumFractionDigits: 6 });

  return (
    <div className="space-y-6 max-w-7xl">
      <PageHeader
        title="Config"
        description="Pengaturan parameter manual untuk kalkulasi konsumsi utilitas."
      />

      <form onSubmit={handleSave} className="space-y-6">
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 items-start">
          {/* Left Column: PLN Electricity Tariffs History & Solar PV Rates */}
          <div className="space-y-6">
            {/* Electricity Card */}
            <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-sm">
              <h3 className="text-base font-bold text-slate-800 dark:text-white mb-1">
                Parameter Tarif Listrik PLN (History)
          </h3>
          <p className="text-xs text-slate-400 dark:text-slate-500 mb-6">
            Mencegah penyesuaian tarif listrik baru merusak kalkulasi biaya historis di bulan-bulan sebelumnya.
          </p>

          <div className="space-y-6">
            {/* Table of Tariff History */}
            <div className="overflow-x-auto rounded-xl border border-slate-100 dark:border-slate-800 scrollbar-thin">
              <table className="w-full min-w-[480px] border-collapse text-left text-xs">
                <thead>
                  <tr className="bg-slate-50 dark:bg-slate-800/50 text-slate-500 font-bold border-b border-slate-100 dark:border-slate-800">
                    <th className="p-3">Berlaku Mulai</th>
                    <th className="p-3 text-right">Tarif WBP (Rp/kWh)</th>
                    <th className="p-3 text-right">Tarif LWBP (Rp/kWh)</th>
                    <th className="p-3 text-center w-16">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-semibold text-slate-700 dark:text-slate-300">
                  {[...electricityTariffs]
                    .sort((a, b) => b.validFrom.localeCompare(a.validFrom))
                    .map((tariff) => (
                      <tr key={tariff.validFrom} className="hover:bg-slate-50/55 dark:hover:bg-slate-800/10">
                        <td className="p-3">{formatMonth(tariff.validFrom)}</td>
                        <td className="p-3 text-right font-mono">Rp {formatExactRate(tariff.wbpRate)}</td>
                        <td className="p-3 text-right font-mono">Rp {formatExactRate(tariff.lwbpRate)}</td>
                        <td className="p-3 text-center">
                          <button
                            type="button"
                            onClick={() => handleDeleteTariff(tariff.validFrom)}
                            className="p-1 text-slate-400 hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/20 rounded transition"
                            title="Hapus dari history"
                          >
                            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth="2" stroke="currentColor">
                              <path strokeLinecap="round" strokeLinejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0" />
                            </svg>
                          </button>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>

            {/* Registry Form for New Tariff */}
            <div className="rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30 p-4 space-y-4">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Registrasi Tarif Baru
              </h4>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">Bulan Mulai</label>
                  <input
                    type="month"
                    value={newValidFrom}
                    onChange={(e) => setNewValidFrom(e.target.value)}
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500/40 transition"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">Tarif WBP (Rp/kWh)</label>
                  <input
                    type="number"
                    step="any"
                    placeholder="Contoh: 1553.67"
                    value={newWbpRate}
                    onChange={(e) => setNewWbpRate(e.target.value ? Number(e.target.value) : "")}
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500/40 transition"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">Tarif LWBP (Rp/kWh)</label>
                  <input
                    type="number"
                    step="any"
                    placeholder="Contoh: 1035.78"
                    value={newLwbpRate}
                    onChange={(e) => setNewLwbpRate(e.target.value ? Number(e.target.value) : "")}
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500/40 transition"
                  />
                </div>
              </div>
              <button
                type="button"
                onClick={handleAddTariff}
                className="w-full md:w-auto rounded-xl bg-slate-800 hover:bg-slate-700 active:bg-slate-900 text-white font-bold text-xs uppercase tracking-wider px-5 py-2.5 shadow transition-all active:scale-[0.98]"
              >
                Tambah Tarif ke History
              </button>
            </div>
          </div>
        </div>

        {/* Solar PV Rate Card */}
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-sm">
          <div className="flex items-center justify-between mb-1">
            <h3 className="text-base font-bold text-slate-800 dark:text-white">
              Parameter Tarif Biaya Solar PV (PLTS)
            </h3>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold tracking-wider uppercase bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-400">
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" strokeWidth="2" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 3v2.25m6.364.386-1.591 1.591M21 12h-2.25m-.386 6.364-1.591-1.591M12 18.75V21m-4.773-4.227-1.591 1.591M5.25 12H3m4.227-4.773L5.636 5.636M15.75 12a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0Z" />
              </svg>
              Solar PLTS
            </span>
          </div>
          <p className="text-xs text-slate-400 dark:text-slate-500 mb-6">
            Tarif kontrak biaya Solar PV per kWh. Digunakan untuk menghitung <strong>Estimasi Biaya PV</strong> dan selisihnya dengan tarif PLN (LWBP) untuk <strong>Estimasi Penghematan</strong>.
          </p>

          <div className="space-y-4">
            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 mb-1.5">
                Tarif Biaya PV (Rp/kWh)
              </label>
              <div className="relative">
                <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-bold text-slate-400">
                  Rp
                </span>
                <input
                  type="number"
                  step="any"
                  min="0"
                  placeholder="Contoh: 950"
                  value={pvRate}
                  onChange={(e) => setPvRate(e.target.value === "" ? 0 : Number(e.target.value))}
                  required
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-11 pr-4 py-2.5 text-sm font-semibold text-slate-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-amber-500/40 transition"
                />
              </div>
            </div>

            {/* Formula & Live Margin Info Box */}
            <div className="rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/30 p-4 space-y-2.5">
              <h4 className="text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                <svg className="w-4 h-4 text-amber-500" fill="none" viewBox="0 0 24 24" strokeWidth="2" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" d="m11.25 11.25.041-.02a.75.75 0 0 1 1.063.852l-.708 2.836a.75.75 0 0 0 1.063.853l.041-.021M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-3.75h.008v.008H12V8.25Z" />
                </svg>
                Simulasi Margin Tarif
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                <div className="bg-white dark:bg-slate-900/80 p-2.5 rounded-lg border border-slate-200/60 dark:border-slate-700/60">
                  <div className="text-[10px] text-slate-400 font-semibold uppercase">Tarif PLN (LWBP)</div>
                  <div className="text-sm font-bold text-slate-800 dark:text-white font-mono">
                    Rp {formatExactRate(currentLwbpRate)}<span className="text-[10px] font-normal text-slate-400">/kWh</span>
                  </div>
                </div>
                <div className="bg-white dark:bg-slate-900/80 p-2.5 rounded-lg border border-slate-200/60 dark:border-slate-700/60">
                  <div className="text-[10px] text-amber-500 font-semibold uppercase">Tarif PV</div>
                  <div className="text-sm font-bold text-amber-600 dark:text-amber-400 font-mono">
                    Rp {formatExactRate(Number(pvRate) || 0)}<span className="text-[10px] font-normal text-slate-400">/kWh</span>
                  </div>
                </div>
                <div className="bg-white dark:bg-slate-900/80 p-2.5 rounded-lg border border-slate-200/60 dark:border-slate-700/60">
                  <div className="text-[10px] text-emerald-500 font-semibold uppercase">Margin Hemat</div>
                  <div className={`text-sm font-bold font-mono ${(currentLwbpRate - (Number(pvRate) || 0)) >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-500"}`}>
                    Rp {formatExactRate(Number((currentLwbpRate - (Number(pvRate) || 0)).toFixed(6)))}<span className="text-[10px] font-normal text-slate-400">/kWh</span>
                  </div>
                </div>
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 space-y-0.5 pt-1">
                <div>• <strong>Estimasi Biaya PV</strong> = Total kWh Solar × Tarif PV</div>
                <div>• <strong>Estimasi Penghematan</strong> = (Total kWh Solar × Tarif PLN LWBP) - Estimasi Biaya PV</div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Right Column: Water and Gas Parameters */}
      <div className="space-y-6">
        {/* Water Card */}
        {waterConfig && (
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-sm">
            <h3 className="text-base font-bold text-slate-800 dark:text-white mb-4">
              Parameter Pajak Air Permukaan (PDAM)
            </h3>
              
              <div className="grid grid-cols-2 gap-4 mb-6">
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 mb-1.5">
                    Tarif Pajak (%)
                  </label>
                  <input
                    type="number"
                    step="any"
                    value={waterConfig.taxRate * 100}
                    onChange={(e) => setWaterConfig(prev => ({ ...prev!, taxRate: Number(e.target.value) / 100 }))}
                    min="0"
                    required
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-4 py-2.5 text-sm font-semibold text-slate-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500/40 transition"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 mb-1.5">
                    Angka Rasio (AR)
                  </label>
                  <input
                    type="number"
                    step="any"
                    value={waterConfig.ar}
                    onChange={(e) => setWaterConfig(prev => ({ ...prev!, ar: Number(e.target.value) }))}
                    min="0"
                    required
                    className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-4 py-2.5 text-sm font-semibold text-slate-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500/40 transition"
                  />
                </div>
              </div>

              <div className="space-y-3">
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 mb-1.5">
                  Tarif Berjenjang (HDA/m³)
                </label>
                {waterConfig.tiers.map((tier, idx) => (
                  <div key={idx} className="flex gap-4 items-center">
                    <div className="flex-1">
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-semibold text-slate-400">
                          Vol {idx === 0 ? "0" : (waterConfig.tiers[idx-1].maxVolume! + 1)} -
                        </span>
                        <input
                          type="number"
                          value={tier.maxVolume || ""}
                          placeholder="Maks (Kosongkan jika >)"
                          onChange={(e) => {
                            const newTiers = [...waterConfig.tiers];
                            newTiers[idx].maxVolume = e.target.value ? Number(e.target.value) : null;
                            setWaterConfig(prev => ({ ...prev!, tiers: newTiers }));
                          }}
                          className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-20 pr-4 py-2 text-sm font-semibold text-slate-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500/40 transition"
                        />
                      </div>
                    </div>
                    <span className="text-slate-400 text-sm font-bold">=</span>
                    <div className="flex-1">
                      <div className="relative">
                        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm font-semibold text-slate-400">Rp</span>
                        <input
                          type="number"
                          value={tier.rate}
                          onChange={(e) => {
                            const newTiers = [...waterConfig.tiers];
                            newTiers[idx].rate = Number(e.target.value);
                            setWaterConfig(prev => ({ ...prev!, tiers: newTiers }));
                          }}
                          className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 pl-10 pr-4 py-2 text-sm font-semibold text-slate-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500/40 transition"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

        {/* Gas Card */}
        {gasConfig && (
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-sm">
            <h3 className="text-base font-bold text-slate-800 dark:text-white mb-1">
              Parameter Tarif & Kategori Gas PGN
            </h3>
            <p className="text-xs text-slate-400 dark:text-slate-500 mb-6">
              Pengaturan harga gas per Sm³ (Nm³) dan referensi tarif USD/MMBTU untuk estimasi biaya operasional.
            </p>

            <div className="grid grid-cols-2 gap-4 mb-6">
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 mb-1.5">
                  Harga Gas per Sm³ (Rp/Nm³)
                </label>
                <input
                  type="number"
                  value={gasConfig.pricePerSm3}
                  onChange={(e) => setGasConfig(prev => ({ ...prev!, pricePerSm3: Number(e.target.value) }))}
                  min="0"
                  required
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-4 py-2.5 text-sm font-semibold text-slate-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500/40 transition"
                />
              </div>
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500 mb-1.5">
                  Referensi USD/MMBTU
                </label>
                <input
                  type="number"
                  step="any"
                  value={gasConfig.usdPerMmbtu}
                  onChange={(e) => setGasConfig(prev => ({ ...prev!, usdPerMmbtu: Number(e.target.value) }))}
                  min="0"
                  required
                  className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-4 py-2.5 text-sm font-semibold text-slate-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500/40 transition"
                />
              </div>
            </div>

            {/* Gas categories list editor */}
            <div className="space-y-4 border-t border-slate-100 dark:border-slate-800/80 pt-5">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Kategori Biggest Consumption (Gas Fact)
              </h4>

              {gasCategories.length > 0 ? (
                <div className="overflow-x-auto rounded-xl border border-slate-100 dark:border-slate-800 scrollbar-thin">
                  <table className="w-full min-w-[480px] border-collapse text-left text-xs">
                    <thead>
                      <tr className="bg-slate-50 dark:bg-slate-800/50 text-slate-500 font-bold border-b border-slate-100 dark:border-slate-800">
                        <th className="p-3">Nama Kategori</th>
                        <th className="p-3 text-right">Nilai Konsumsi (Nm³)</th>
                        <th className="p-3 text-center w-24">Status</th>
                        <th className="p-3 text-center w-16">Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-semibold text-slate-700 dark:text-slate-300">
                      {gasCategories.map((cat) => (
                        <tr key={cat.id} className="hover:bg-slate-50/55 dark:hover:bg-slate-800/10">
                          <td className="p-3">{cat.name}</td>
                          <td className="p-3 text-right font-mono">{cat.val.toLocaleString("id-ID")} Nm³</td>
                          <td className="p-3 text-center">
                            <button
                              type="button"
                              onClick={() => handleToggleGasCategory(cat.id)}
                              className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${
                                cat.enabled
                                  ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-400"
                                  : "bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-400"
                              }`}
                            >
                              {cat.enabled ? "Enabled" : "Disabled"}
                            </button>
                          </td>
                          <td className="p-3 text-center">
                            <button
                              type="button"
                              onClick={() => handleDeleteGasCategory(cat.id)}
                              className="p-1 text-slate-400 hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/20 rounded transition"
                            >
                              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth="2" stroke="currentColor">
                                <path strokeLinecap="round" strokeLinejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0" />
                              </svg>
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="text-xs text-slate-400 dark:text-slate-500 italic py-2">
                  Belum ada kategori terdaftar. Silakan tambahkan kategori di bawah.
                </p>
              )}

              {/* Add Gas Category form */}
              <div className="rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30 p-4 space-y-4">
                <h5 className="text-[10px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Tambah Kategori Gas
                </h5>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">Nama Kategori</label>
                    <input
                      type="text"
                      placeholder="Contoh: Factory-1 Boiler"
                      value={newGasCatName}
                      onChange={(e) => setNewGasCatName(e.target.value)}
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500/40 transition"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">Estimasi Konsumsi (Nm³)</label>
                    <input
                      type="number"
                      placeholder="Contoh: 180"
                      value={newGasCatVal}
                      onChange={(e) => setNewGasCatVal(e.target.value ? Number(e.target.value) : "")}
                      className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-700 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500/40 transition"
                    />
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleAddGasCategory}
                  className="w-full md:w-auto rounded-xl bg-slate-800 hover:bg-slate-700 active:bg-slate-900 text-white font-bold text-xs uppercase tracking-wider px-5 py-2.5 shadow transition-all active:scale-[0.98]"
                >
                  Tambah Kategori
                </button>
              </div>
            </div>
          </div>
        )}
        </div>
      </div>

      <div className="flex items-center gap-3 pt-4 border-t border-slate-200 dark:border-slate-800">
        <button
          type="submit"
          disabled={saving}
          className={`rounded-xl bg-blue-600 hover:bg-blue-500 active:bg-blue-700 text-white font-bold text-xs uppercase tracking-wider px-6 py-3 shadow-md transition-all active:scale-[0.98] ${
            saving ? "opacity-75 cursor-not-allowed" : ""
          }`}
        >
          {saving ? "Saving..." : "Save Settings"}
        </button>

        {success && (
          <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5 animate-fade-in">
            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth="2.5" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="m4.5 12.75 6 6 9-13.5" />
            </svg>
            Settings saved successfully!
          </span>
        )}

        {errorMsg && (
          <span className="text-xs font-semibold text-rose-600 dark:text-rose-400 flex items-center gap-1.5 animate-fade-in">
            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth="2" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m9-.75a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9 3.75h.008v.008H12v-.008Z" />
            </svg>
            {errorMsg}
          </span>
        )}
      </div>
    </form>
  </div>
  );
}
