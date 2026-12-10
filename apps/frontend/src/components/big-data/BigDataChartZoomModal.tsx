import { BlurredFullScreenBackdrop } from "./BigDataModals";
import { BigDataComboChart, type BigDataComboChartProps } from "./BigDataComboChart";

export interface BigDataZoomChartPayload {
  title: string;
  accentBarClass?: string;
  badgeText?: string;
  badgeClass?: string;
  subtitleText?: string;
  chartProps: Omit<
    BigDataComboChartProps,
    "fillHeight" | "disableHorizontalScroll" | "compact" | "zoomMode" | "showDataLabels"
  >;
}

interface BigDataChartZoomModalProps {
  chart: BigDataZoomChartPayload | null;
  showDataLabels: boolean;
  onToggleDataLabels: () => void;
  onClose: () => void;
}

/**
 * Full-screen blurred zoom modal for Big Data Dashboard 1 & 2 charts.
 * Rendered via React Portal into `document.body` (zero edge/top gap across all viewports).
 */
export function BigDataChartZoomModal({
  chart,
  showDataLabels,
  onToggleDataLabels,
  onClose
}: BigDataChartZoomModalProps) {
  return (
    <BlurredFullScreenBackdrop open={Boolean(chart)} onClose={onClose}>
      {chart ? (
        <div
          className="relative w-[95vw] max-w-[1560px] h-[88vh] max-h-[90vh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700/90 rounded-2xl shadow-2xl flex flex-col overflow-hidden p-4 sm:p-6 gap-3 sm:gap-4"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Modal Header */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3.5 shrink-0">
            <div className="flex flex-wrap items-center gap-2.5 min-w-0">
              <span
                className={`w-1.5 h-6 rounded-full shrink-0 ${chart.accentBarClass ?? "bg-sky-500"}`}
              />
              <h3 className="text-base sm:text-lg md:text-xl font-extrabold tracking-tight text-[#002b5c] dark:text-white">
                {chart.title}
              </h3>
              {chart.badgeText ? (
                <span
                  className={`px-2.5 py-0.5 rounded-full text-xs font-bold shrink-0 ${
                    chart.badgeClass ??
                    "bg-sky-100/85 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300"
                  }`}
                >
                  {chart.badgeText}
                </span>
              ) : null}
              {chart.subtitleText ? (
                <span className="px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 shrink-0">
                  {chart.subtitleText}
                </span>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onToggleDataLabels}
                className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-bold transition cursor-pointer ${
                  showDataLabels
                    ? "border-sky-500/35 bg-sky-100/85 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300"
                    : "border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    showDataLabels ? "bg-sky-500" : "bg-slate-400"
                  }`}
                />
                <span>Label Angka</span>
              </button>

              <button
                type="button"
                onClick={onClose}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-xl shadow-sm transition cursor-pointer"
                title="Tutup Modal (ESC)"
              >
                <span>Tutup</span>
                <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          </div>

          {/* Expanded Chart Canvas */}
          <div className="flex-1 min-h-0 flex flex-col w-full">
            <BigDataComboChart
              {...chart.chartProps}
              fillHeight
              disableHorizontalScroll
              zoomMode
              showDataLabels={showDataLabels}
            />
          </div>

          {/* Modal Footer */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-slate-200/80 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 shrink-0">
            <span>Arahkan kursor ke grafik untuk melihat rincian nilai per periode</span>
            <span className="inline-flex items-center gap-1.5">
              <span>Tekan</span>
              <kbd className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-mono text-[11px] font-bold text-slate-700 dark:text-slate-200">
                ESC
              </kbd>
              <span>untuk menutup</span>
            </span>
          </div>
        </div>
      ) : null}
    </BlurredFullScreenBackdrop>
  );
}

/**
 * Compact expand button placed in each Big Data chart card header.
 */
export function ChartExpandButton({
  onClick,
  label = "Perbesar grafik"
}: {
  onClick: () => void;
  label?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className="inline-flex items-center justify-center w-7 h-7 rounded-lg border border-slate-200/90 dark:border-slate-700 bg-slate-50/90 hover:bg-sky-50 hover:border-sky-300 dark:bg-slate-800 dark:hover:bg-sky-950/60 dark:hover:border-sky-600 text-slate-500 hover:text-sky-700 dark:text-slate-300 dark:hover:text-sky-300 transition cursor-pointer shrink-0"
    >
      <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.3">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15M20.25 3.75h-4.5m4.5 0v4.5m0-4.5L15 9m5.25 11.25h-4.5m4.5 0v-4.5m0 4.5L15 15"
        />
      </svg>
    </button>
  );
}
