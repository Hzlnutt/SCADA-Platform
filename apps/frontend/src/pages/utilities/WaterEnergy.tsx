import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "../../i18n/useTranslation";
import { StaticApiBadge, WaterNoApiEmptyState, WaterSubNav } from "../../components/water/WaterShared";

// =============================================================================
// Water Energy & Power Quality Page — Exact Layout Match with WH-7 Energy
// ZERO dummy values: Water Power Meter API (PM-DW3) is not connected yet, so
// all KPIs, tables, and charts clearly show "—" & "API Tidak Tersambung".
// =============================================================================

type RealtimeWindowKey = "1h" | "6h" | "24h";

export default function WaterEnergy() {
  const { language } = useTranslation();
  const isEn = language === "en";

  const [tableVoltMode, setTableVoltMode] = useState<"ll" | "ln">("ll");
  const [chartVoltMode, setChartVoltMode] = useState<"ll" | "ln">("ll");
  const [rtWindow, setRtWindow] = useState<RealtimeWindowKey>("1h");
  const [energyBarMode, setEnergyBarMode] = useState<"hourly" | "cumulative">("hourly");
  const [isRefreshing, setIsRefreshing] = useState(false);

  const [wibClock, setWibClock] = useState<string>(() =>
    new Date().toLocaleString(isEn ? "en-US" : "id-ID", {
      timeZone: "Asia/Jakarta",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false
    })
  );

  useEffect(() => {
    const updateClock = () => {
      setWibClock(
        new Date().toLocaleString(isEn ? "en-US" : "id-ID", {
          timeZone: "Asia/Jakarta",
          day: "2-digit",
          month: "short",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: false
        })
      );
    };
    updateClock();
    const timer = setInterval(updateClock, 1000);
    return () => clearInterval(timer);
  }, [isEn]);

  const handleManualRefresh = useCallback(() => {
    setIsRefreshing(true);
    setTimeout(() => setIsRefreshing(false), 350);
  }, []);

  const pqTableRows = useMemo(() => {
    const isLl = tableVoltMode === "ll";
    return [
      { key: "voltage", label: isLl ? "Voltage L-L (V)" : "Voltage L-N (V)" },
      { key: "current", label: "Current (A)" },
      { key: "active_power", label: "Active Power (kW)" },
      { key: "reactive_power", label: "Reactive Power (kVAR)" },
      { key: "apparent_power", label: "Apparent Power (kVA)" },
      { key: "power_factor", label: "Power Factor (PF)" },
      { key: "frequency", label: "Frequency (Hz)" }
    ];
  }, [tableVoltMode]);

  const pqStandardsRows = useMemo(
    () => [
      { key: "thdi", label: isEn ? "THDi (Current)" : "THDi (Arus)", standardText: "≤ 5 % (IEEE 519)" },
      { key: "thdv", label: isEn ? "THDv (Voltage)" : "THDv (Tegangan)", standardText: "≤ 5 % (IEEE 519)" },
      { key: "tdd", label: "TDD", standardText: "≤ 8 % (IEEE 519)" },
      { key: "v_unbalance", label: isEn ? "Voltage Unbalance" : "Unbalance Tegangan", standardText: "≤ 2 % (PUIL/IEC)" },
      { key: "i_unbalance", label: isEn ? "Current Unbalance" : "Unbalance Arus", standardText: "≤ 10 % (IEC)" }
    ],
    [isEn]
  );

  const renderVoltModeToggle = (mode: "ll" | "ln", onChange: (next: "ll" | "ln") => void) => (
    <div className="inline-flex items-center rounded-lg bg-[#f4f9ff] dark:bg-slate-900 border border-[#acd3ff]/80 dark:border-slate-700 p-0.5 shrink-0">
      <button
        type="button"
        onClick={() => onChange("ll")}
        className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold transition cursor-pointer ${
          mode === "ll"
            ? "bg-[#1f6fb5] text-white shadow-sm"
            : "text-[#47729f] dark:text-slate-400 hover:text-[#002b5c] dark:hover:text-slate-200"
        }`}
      >
        380V (L-L)
      </button>
      <button
        type="button"
        onClick={() => onChange("ln")}
        className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold transition cursor-pointer ${
          mode === "ln"
            ? "bg-[#1f6fb5] text-white shadow-sm"
            : "text-[#47729f] dark:text-slate-400 hover:text-[#002b5c] dark:hover:text-slate-200"
        }`}
      >
        220V (L-N)
      </button>
    </div>
  );

  const renderRtWindowToggle = () => (
    <div className="inline-flex items-center rounded-lg bg-[#f4f9ff] dark:bg-slate-900 border border-[#acd3ff]/80 dark:border-slate-700 p-0.5 shrink-0">
      {(["1h", "6h", "24h"] as RealtimeWindowKey[]).map((key) => {
        const label =
          key === "1h" ? (isEn ? "1H" : "1J") : key === "6h" ? (isEn ? "6H" : "6J") : isEn ? "24H" : "24J";
        return (
          <button
            key={key}
            type="button"
            onClick={() => setRtWindow(key)}
            className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold transition cursor-pointer ${
              rtWindow === key
                ? "bg-emerald-600 text-white shadow-sm"
                : "text-[#47729f] dark:text-slate-400 hover:text-[#002b5c] dark:hover:text-slate-200"
            }`}
          >
            {label}
          </button>
        );
      })}
    </div>
  );

  const renderEnergyBarToggle = () => (
    <div className="inline-flex items-center rounded-lg bg-[#f4f9ff] dark:bg-slate-900 border border-[#acd3ff]/80 dark:border-slate-700 p-0.5 shrink-0">
      <button
        type="button"
        onClick={() => setEnergyBarMode("hourly")}
        className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold transition cursor-pointer ${
          energyBarMode === "hourly"
            ? "bg-[#1f6fb5] text-white shadow-sm"
            : "text-[#47729f] dark:text-slate-400 hover:text-[#002b5c] dark:hover:text-slate-200"
        }`}
      >
        {isEn ? "Hourly" : "Per Jam"}
      </button>
      <button
        type="button"
        onClick={() => setEnergyBarMode("cumulative")}
        className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold transition cursor-pointer ${
          energyBarMode === "cumulative"
            ? "bg-[#1f6fb5] text-white shadow-sm"
            : "text-[#47729f] dark:text-slate-400 hover:text-[#002b5c] dark:hover:text-slate-200"
        }`}
      >
        {isEn ? "Cumulative" : "Kumulatif"}
      </button>
    </div>
  );

  return (
    <div className="space-y-4 pb-6">
      <WaterSubNav active="energy" />

      {/* Row 0: Header Banner (Exact WH-7 Energy Design) */}
      <div className="rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 px-4 py-3 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm sm:text-base font-extrabold text-[#002b5c] dark:text-slate-100 tracking-tight">
              {isEn
                ? "Power Quality & Energy Monitoring — Water System (Deep Well)"
                : "Monitoring Kualitas Daya & Energi — Sistem Air (Deep Well)"}
            </h2>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-[#e8f3ff] dark:bg-sky-500/15 text-[#1f6fb5] dark:text-sky-300 border border-[#acd3ff] dark:border-sky-500/30 font-mono">
              PM-DW3 • Water Utility
            </span>
          </div>
          <p className="text-[11px] font-medium text-[#47729f] dark:text-slate-400 mt-0.5">
            {isEn
              ? "Real-time power quality parameters, IEEE 519 / IEC standard compliance, and 24-hour load & energy telemetry."
              : "Parameter kualitas daya real-time, kepatuhan standar IEEE 519 / IEC, serta tren beban & konsumsi energi 24 jam."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <StaticApiBadge />

          <span className="px-2.5 py-1 rounded-lg text-[11px] font-mono font-bold text-[#002b5c] dark:text-slate-200 bg-[#f4f9ff] dark:bg-slate-900 border border-[#acd3ff]/70 dark:border-slate-800">
            {wibClock} WIB
          </span>

          <button
            type="button"
            onClick={handleManualRefresh}
            disabled={isRefreshing}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-[#1f6fb5] hover:bg-[#175a96] text-white transition cursor-pointer disabled:opacity-60"
          >
            <svg
              className={`w-3.5 h-3.5 ${isRefreshing ? "animate-spin" : ""}`}
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth="2.4"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
              />
            </svg>
            <span>{isEn ? "Refresh" : "Muat Ulang"}</span>
          </button>
        </div>
      </div>

      {/* Disconnected API Notice Strip */}
      <div className="rounded-xl border border-rose-300/80 dark:border-rose-800/60 bg-rose-50/70 dark:bg-rose-950/25 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-rose-700 dark:text-rose-300">
        <div className="flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-rose-500 shrink-0" />
          <span>
            {isEn
              ? "Water Power Meter API (PM-DW3) is not connected — no power quality or energy data available."
              : "API Power Meter Sistem Air (PM-DW3) belum tersambung — tidak ada data kualitas daya maupun energi."}
          </span>
        </div>
      </div>

      {/* Row 1: Exact 6 KPI Cards matching WH-7 Energy (All "—" — ZERO dummy values) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">
        {[
          { label: isEn ? "Active Power" : "Daya Aktif", unit: "kW", iconBg: "bg-amber-500/10 border-amber-500/25 text-amber-500" },
          { label: isEn ? "Today's Energy" : "Energi Hari Ini", unit: "kWh", iconBg: "bg-sky-500/10 border-sky-500/25 text-sky-500" },
          { label: isEn ? "Monthly Energy" : "Energi Bulan Ini", unit: "kWh", iconBg: "bg-indigo-500/10 border-indigo-500/25 text-indigo-500" },
          { label: "Power Factor (Avg)", unit: "", iconBg: "bg-teal-500/10 border-teal-500/25 text-teal-500" },
          { label: isEn ? "Today's Cost" : "Biaya Energi Hari Ini", unit: "", iconBg: "bg-emerald-500/10 border-emerald-500/25 text-emerald-500" },
          { label: isEn ? "Monthly Energy Cost" : "Biaya Energi Bulan Ini", unit: "", iconBg: "bg-emerald-500/10 border-emerald-500/25 text-emerald-500" }
        ].map((kpi) => (
          <div
            key={kpi.label}
            className="rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 p-3.5 shadow-sm flex items-center gap-3"
          >
            <div className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${kpi.iconBg}`}>
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
                <path strokeLinecap="round" strokeLinejoin="round" d="M13 10V3L4 14h7v7l9-11h-7z" />
              </svg>
            </div>
            <div className="min-w-0">
              <div className="text-[10.5px] font-bold uppercase tracking-wide text-[#47729f] dark:text-slate-400 truncate">
                {kpi.label}
              </div>
              <div className="text-lg sm:text-xl font-extrabold font-mono text-slate-400 truncate">
                — {kpi.unit && <span className="text-xs font-bold">{kpi.unit}</span>}
              </div>
              <div className="text-[9.5px] font-extrabold text-rose-600/85 dark:text-rose-400">No API</div>
            </div>
          </div>
        ))}
      </div>

      {/* Row 2: Power Quality Parameters – Incoming MDP & Power Quality Summary (vs Standard) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* Card A: Power Quality Parameters */}
        <div className="xl:col-span-7 rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f4f9ff]/70 dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
              {isEn
                ? "Power Quality Parameters – Incoming MDP (Water / DW-3)"
                : "Parameter Power Quality – Incoming MDP (Air / DW-3)"}
            </h3>
            <div className="flex items-center gap-1.5 flex-wrap">
              <StaticApiBadge compact />
              {renderVoltModeToggle(tableVoltMode, setTableVoltMode)}
            </div>
          </div>

          <div className="p-3 sm:p-4 flex-1 flex flex-col justify-between">
            <div className="overflow-x-auto scrollbar-thin">
              <table className="w-full min-w-[520px] text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[#acd3ff]/60 dark:border-slate-800 text-[10.5px] uppercase tracking-wider text-[#47729f] dark:text-slate-400">
                    <th className="py-2 pr-3 font-extrabold">Parameter</th>
                    <th className="py-2 px-3 font-extrabold text-right">
                      {tableVoltMode === "ll" ? "R / R-S" : "R / R-N"}
                    </th>
                    <th className="py-2 px-3 font-extrabold text-right">
                      {tableVoltMode === "ll" ? "S / S-T" : "S / S-N"}
                    </th>
                    <th className="py-2 px-3 font-extrabold text-right">
                      {tableVoltMode === "ll" ? "T / T-R" : "T / T-N"}
                    </th>
                    <th className="py-2 pl-3 font-extrabold text-right">Avg / Result</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {pqTableRows.map((row) => (
                    <tr key={row.key} className="hover:bg-[#f4f9ff]/60 dark:hover:bg-slate-900/50 transition-colors">
                      <td className="py-2.5 pr-3 font-bold text-[#002b5c] dark:text-slate-200 whitespace-nowrap">
                        {row.label}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono font-semibold text-slate-400">—</td>
                      <td className="py-2.5 px-3 text-right font-mono font-semibold text-slate-400">—</td>
                      <td className="py-2.5 px-3 text-right font-mono font-semibold text-slate-400">—</td>
                      <td className="py-2.5 pl-3 text-right font-mono font-extrabold text-slate-400">—</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Card B: Power Quality Summary (vs Standard) */}
        <div className="xl:col-span-5 rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f4f9ff]/70 dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
              {isEn ? "Power Quality Summary (vs Standard)" : "Ringkasan Kualitas Daya (vs Standar)"}
            </h3>
            <StaticApiBadge compact />
          </div>

          <div className="p-3 sm:p-4 flex-1 flex flex-col justify-between">
            <div className="overflow-x-auto scrollbar-thin">
              <table className="w-full min-w-[430px] text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[#acd3ff]/60 dark:border-slate-800 text-[10.5px] uppercase tracking-wider text-[#47729f] dark:text-slate-400">
                    <th className="py-2 pr-2 font-extrabold">Parameter</th>
                    <th className="py-2 px-2 font-extrabold text-right">
                      {isEn ? "Value (Avg)" : "Nilai (Avg)"}
                    </th>
                    <th className="py-2 px-2 font-extrabold">{isEn ? "Standard" : "Standar / Acuan"}</th>
                    <th className="py-2 pl-2 font-extrabold text-right">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {pqStandardsRows.map((row) => (
                    <tr key={row.key} className="hover:bg-[#f4f9ff]/60 dark:hover:bg-slate-900/50 transition-colors">
                      <td className="py-3 pr-2 font-bold text-[#002b5c] dark:text-slate-200 whitespace-nowrap">
                        {row.label}
                      </td>
                      <td className="py-3 px-2 text-right font-mono font-extrabold text-slate-400 whitespace-nowrap">
                        —
                      </td>
                      <td className="py-3 px-2 font-semibold text-[#47729f] dark:text-slate-400 whitespace-nowrap">
                        {row.standardText}
                      </td>
                      <td className="py-3 pl-2 text-right whitespace-nowrap">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-extrabold bg-rose-500/10 text-rose-700 dark:text-rose-300 border border-rose-500/30">
                          {isEn ? "API Disconnected" : "API Tidak Tersambung"}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      {/* Row 3: Exact 3 Chart Cards (All show clean API Disconnected empty state — ZERO dummy charts) */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f4f9ff]/70 dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
              {isEn ? "Voltage Trend (24 Hours)" : "Tren Tegangan (24 Jam)"}
            </h3>
            {renderVoltModeToggle(chartVoltMode, setChartVoltMode)}
          </div>
          <div className="p-3.5 flex-1">
            <WaterNoApiEmptyState
              compact
              title={isEn ? "API Disconnected — No Data" : "API Tidak Tersambung — Tidak Ada Data"}
              description={
                isEn
                  ? "PM-DW3 voltage telemetry API is not connected yet."
                  : "API telemetri tegangan PM-DW3 belum tersambung."
              }
            />
          </div>
        </div>

        <div className="rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f4f9ff]/70 dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
              {isEn ? "Realtime kW Chart" : "Grafik kW Realtime"}
            </h3>
            {renderRtWindowToggle()}
          </div>
          <div className="p-3.5 flex-1">
            <WaterNoApiEmptyState
              compact
              title={isEn ? "API Disconnected — No Data" : "API Tidak Tersambung — Tidak Ada Data"}
              description={
                isEn
                  ? "PM-DW3 active power (kW) API is not connected yet."
                  : "API daya aktif (kW) PM-DW3 belum tersambung."
              }
            />
          </div>
        </div>

        <div className="rounded-2xl bg-white dark:bg-slate-950 border border-[#acd3ff]/80 dark:border-slate-800 shadow-sm overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 bg-[#f4f9ff]/70 dark:bg-slate-900/70 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
              {isEn ? "Power & Energy Trend (24 Hours)" : "Tren Daya & Energi (24 Jam)"}
            </h3>
            {renderEnergyBarToggle()}
          </div>
          <div className="p-3.5 flex-1">
            <WaterNoApiEmptyState
              compact
              title={isEn ? "API Disconnected — No Data" : "API Tidak Tersambung — Tidak Ada Data"}
              description={
                isEn
                  ? "PM-DW3 hourly energy (kWh) API is not connected yet."
                  : "API energi per jam (kWh) PM-DW3 belum tersambung."
              }
            />
          </div>
        </div>
      </div>
    </div>
  );
}
