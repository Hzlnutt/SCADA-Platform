import { memo } from "react";
import type { LivePmTelemetryItem, SimplePmStatus } from "./pmHealth.types";
import { fmtNumber, normalizePfDisplay, simpleStatusMeta } from "./pmHealth.utils";

interface PmLiveParametersPanelProps {
  pmId: string;
  pmName?: string;
  liveItem: LivePmTelemetryItem | null | undefined;
  status: SimplePmStatus;
  liveSource?: "live_endpoint" | "db_fallback" | null;
  compact?: boolean;
}

interface ParamRowDef {
  label: string;
  value: number | null | undefined;
  unit: string;
  digits?: number;
  highlight?: boolean;
  isStatus?: boolean;
  statusBool?: boolean | null;
}

function isAnomalousMagnitude(val: number): boolean {
  const abs = Math.abs(val);
  return (abs > 0 && abs < 0.0001) || abs >= 1e12;
}

function formatRawLiveNumber(val: number | null | undefined, digits = 2): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "null";
  if (isAnomalousMagnitude(val)) {
    return val.toExponential(2);
  }
  return fmtNumber(val, digits);
}

function ParamRow({ row, hasLiveItem }: { row: ParamRowDef; hasLiveItem: boolean }) {
  if (row.isStatus) {
    const st = row.statusBool;
    const hasVal = st !== null && st !== undefined;
    return (
      <div className="flex items-center justify-between gap-2 py-1.5 border-b border-slate-100/80 dark:border-slate-800/70 last:border-b-0">
        <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
          {row.label}
        </span>
        {!hasLiveItem ? (
          <span className="font-mono text-xs text-slate-300 dark:text-slate-600">—</span>
        ) : !hasVal ? (
          <span className="px-1.5 py-0.2 rounded bg-rose-500/15 border border-rose-500/35 font-mono text-[10px] font-extrabold text-rose-700 dark:text-rose-300">
            null
          </span>
        ) : (
          <span
            className={`font-mono tabular-nums text-xs font-extrabold whitespace-nowrap ${
              st ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"
            }`}
          >
            {st ? "1 (Online)" : "0 (Offline)"}
          </span>
        )}
      </div>
    );
  }

  const hasValue =
    row.value !== null &&
    row.value !== undefined &&
    Number.isFinite(row.value) &&
    Math.abs(row.value) < 1e20;
  const anomalous = hasValue && isAnomalousMagnitude(row.value as number);
  const formatted = hasValue ? formatRawLiveNumber(row.value, row.digits ?? 2) : "—";

  return (
    <div className="flex items-center justify-between gap-2 py-1.5 border-b border-slate-100/80 dark:border-slate-800/70 last:border-b-0">
      <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">
        {row.label}
      </span>
      {!hasLiveItem ? (
        <span className="font-mono text-xs text-slate-300 dark:text-slate-600">—</span>
      ) : !hasValue ? (
        <span
          title="Nilai dari endpoint Ignition saat ini adalah null / belum tersedia"
          className="px-1.5 py-0.2 rounded bg-rose-500/15 border border-rose-500/35 font-mono text-[10px] font-extrabold text-rose-700 dark:text-rose-300"
        >
          null
        </span>
      ) : (
        <span
          title={`Nilai mentah aktual endpoint: ${String(row.value)}`}
          className={`font-mono tabular-nums text-xs whitespace-nowrap ${
            anomalous
              ? "font-extrabold text-rose-600 dark:text-rose-400"
              : row.highlight
              ? "font-extrabold text-sky-700 dark:text-sky-300"
              : "font-bold text-slate-800 dark:text-slate-100"
          }`}
        >
          {formatted}
          {row.unit ? (
            <span className="ml-1 text-[10px] font-semibold text-slate-400 dark:text-slate-500">
              {row.unit}
            </span>
          ) : null}
        </span>
      )}
    </div>
  );
}

export const PmLiveParametersPanel = memo(function PmLiveParametersPanel({
  pmId,
  pmName,
  liveItem,
  status,
  liveSource = "live_endpoint",
  compact = false
}: PmLiveParametersPanelProps) {
  const sMeta = simpleStatusMeta(status);
  const hasLiveItem = Boolean(liveItem);

  const energyPowerRows: ParamRowDef[] = [
    { label: "Active Energy", value: liveItem?.active_energy, unit: "kWh", digits: 2, highlight: true },
    { label: "Reactive Energy", value: liveItem?.kvarh, unit: "kVARh", digits: 2 },
    { label: "Apparent Energy", value: liveItem?.kvah, unit: "kVAh", digits: 2 },
    { label: "Active Power", value: liveItem?.active_power_total, unit: "kW", digits: 2, highlight: true },
    { label: "Reactive Power", value: liveItem?.reactive_power_total, unit: "kVAR", digits: 2 },
    { label: "Apparent Power", value: liveItem?.apparent_power_total, unit: "kVA", digits: 2 },
    { label: "Power Factor", value: normalizePfDisplay(liveItem?.power_factor), unit: "", digits: 3 }
  ];

  const voltageRows: ParamRowDef[] = [
    { label: "Vab (R–S)", value: liveItem?.volt_ab, unit: "V", digits: 2 },
    { label: "Vbc (S–T)", value: liveItem?.volt_bc, unit: "V", digits: 2 },
    { label: "Vca (T–R)", value: liveItem?.volt_ca, unit: "V", digits: 2 },
    { label: "Volt L–L Avg", value: liveItem?.volt_ll, unit: "V", digits: 2, highlight: true },
    { label: "Van (R–N)", value: liveItem?.volt_an, unit: "V", digits: 2 },
    { label: "Vbn (S–N)", value: liveItem?.volt_bn, unit: "V", digits: 2 },
    { label: "Vcn (T–N)", value: liveItem?.volt_cn, unit: "V", digits: 2 },
    { label: "Volt L–N Avg", value: liveItem?.volt_ln, unit: "V", digits: 2 }
  ];

  const currentFreqRows: ParamRowDef[] = [
    { label: "Status PM", value: liveItem?.status === null || liveItem?.status === undefined ? null : liveItem.status ? 1 : 0, unit: "", isStatus: true, statusBool: liveItem?.status ?? null },
    { label: "Arus Fasa R (Ia)", value: liveItem?.current_a, unit: "A", digits: 2 },
    { label: "Arus Fasa S (Ib)", value: liveItem?.current_b, unit: "A", digits: 2 },
    { label: "Arus Fasa T (Ic)", value: liveItem?.current_c, unit: "A", digits: 2 },
    { label: "Frekuensi", value: liveItem?.frequency, unit: "Hz", digits: 2, highlight: true }
  ];

  const qualityRows: ParamRowDef[] = [
    { label: "Voltage Unbalance", value: liveItem?.voltage_unbalance, unit: "%", digits: 2 },
    { label: "Current Unbalance", value: liveItem?.current_unbalance, unit: "%", digits: 2 },
    { label: "THDv Fasa R", value: liveItem?.thd_volt_a, unit: "%", digits: 2 },
    { label: "THDv Fasa S", value: liveItem?.thd_volt_b, unit: "%", digits: 2 },
    { label: "THDv Fasa T", value: liveItem?.thd_volt_c, unit: "%", digits: 2 },
    { label: "THDi Fasa R", value: liveItem?.thd_current_a, unit: "%", digits: 2 },
    { label: "THDi Fasa S", value: liveItem?.thd_current_b, unit: "%", digits: 2 },
    { label: "THDi Fasa T", value: liveItem?.thd_current_c, unit: "%", digits: 2 }
  ];

  const allValues = [
    ...energyPowerRows,
    ...voltageRows,
    ...currentFreqRows,
    ...qualityRows
  ];
  const totalParams = allValues.length; // 28
  const activeParamCount = allValues.filter((r) =>
    r.isStatus
      ? r.statusBool !== null && r.statusBool !== undefined
      : r.value !== null && r.value !== undefined && Number.isFinite(r.value)
  ).length;
  const nullParamCount = hasLiveItem ? totalParams - activeParamCount : 0;

  return (
    <div
      translate="no"
      className={`notranslate rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 ${
        compact ? "p-3 sm:p-3.5" : "p-4"
      } space-y-3`}
    >
      {/* Top Meta Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="px-2 py-0.5 rounded-lg bg-sky-500/12 border border-sky-500/25 text-sky-700 dark:text-sky-300 font-mono text-[11px] font-extrabold">
            {pmId}
          </span>
          {pmName && (
            <span className="text-xs font-bold text-slate-800 dark:text-slate-100 truncate">
              {pmName}
            </span>
          )}
          <span
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[10px] font-extrabold ${sMeta.badgeClass}`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${sMeta.dotClass}`} />
            {sMeta.label}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 font-mono text-slate-600 dark:text-slate-300">
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                liveItem && liveSource === "live_endpoint"
                  ? "bg-emerald-500 animate-pulse"
                  : "bg-sky-500"
              }`}
            />
            <span>
              {liveSource === "live_endpoint" ? "Live 1 Detik (Raw)" : "Snapshot DB"}
            </span>
            {liveItem?.t_stamp && (
              <span className="text-slate-400">• {liveItem.t_stamp.slice(11)} WIB</span>
            )}
          </span>
          <span className="font-mono text-[10px] font-semibold text-slate-500 dark:text-slate-400">
            {activeParamCount}/{totalParams} param aktif
          </span>
          {nullParamCount > 0 && (
            <span className="px-1.5 py-0.5 rounded-md bg-rose-500/15 border border-rose-500/30 font-mono text-[10px] font-extrabold text-rose-700 dark:text-rose-300">
              {nullParamCount} null
            </span>
          )}
        </div>
      </div>

      {/* 4-Group Responsive Parameter Grid (All 28 Raw Endpoint Parameters) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        {/* Group 1: Energi & Daya (7) */}
        <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900/90 p-3 shadow-xs">
          <div className="flex items-center justify-between gap-2 pb-2 mb-1.5 border-b border-slate-100 dark:border-slate-800">
            <div className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-sky-500" />
              <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                Energi &amp; Daya
              </span>
            </div>
            <span className="font-mono text-[10px] text-slate-400">{energyPowerRows.length}</span>
          </div>
          <div>
            {energyPowerRows.map((row) => (
              <ParamRow key={row.label} row={row} hasLiveItem={hasLiveItem} />
            ))}
          </div>
        </div>

        {/* Group 2: Tegangan (8) */}
        <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900/90 p-3 shadow-xs">
          <div className="flex items-center justify-between gap-2 pb-2 mb-1.5 border-b border-slate-100 dark:border-slate-800">
            <div className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-indigo-500" />
              <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                Tegangan
              </span>
            </div>
            <span className="font-mono text-[10px] text-slate-400">{voltageRows.length}</span>
          </div>
          <div>
            {voltageRows.map((row) => (
              <ParamRow key={row.label} row={row} hasLiveItem={hasLiveItem} />
            ))}
          </div>
        </div>

        {/* Group 3: Status, Arus & Frekuensi (5) */}
        <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900/90 p-3 shadow-xs">
          <div className="flex items-center justify-between gap-2 pb-2 mb-1.5 border-b border-slate-100 dark:border-slate-800">
            <div className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-teal-500" />
              <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                Status, Arus &amp; Freq
              </span>
            </div>
            <span className="font-mono text-[10px] text-slate-400">{currentFreqRows.length}</span>
          </div>
          <div>
            {currentFreqRows.map((row) => (
              <ParamRow key={row.label} row={row} hasLiveItem={hasLiveItem} />
            ))}
          </div>
          <div className="mt-3 pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-[10px] text-slate-400">
            <span>Gateway</span>
            <span className="font-mono font-bold uppercase text-slate-600 dark:text-slate-300">
              {liveItem?.group_id || "—"}
            </span>
          </div>
          <div className="mt-1 flex items-center justify-between text-[10px] text-slate-400">
            <span>Koneksi Endpoint</span>
            <span
              className={`font-bold ${
                liveItem?.status === false
                  ? "text-rose-600 dark:text-rose-400"
                  : liveItem
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-slate-400"
              }`}
            >
              {liveItem?.status === false ? "Offline" : liveItem ? "Terhubung" : "Menunggu..."}
            </span>
          </div>
        </div>

        {/* Group 4: Power Quality & Harmonik (8) */}
        <div className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900/90 p-3 shadow-xs">
          <div className="flex items-center justify-between gap-2 pb-2 mb-1.5 border-b border-slate-100 dark:border-slate-800">
            <div className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-violet-500" />
              <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                Power Quality
              </span>
            </div>
            <span className="font-mono text-[10px] text-slate-400">{qualityRows.length}</span>
          </div>
          <div>
            {qualityRows.map((row) => (
              <ParamRow key={row.label} row={row} hasLiveItem={hasLiveItem} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
});
