import { useEffect, useId, useMemo, useRef } from "react";
import { Chart } from "react-chartjs-2";
import type {
  Chart as ChartJSInstance,
  ChartData,
  ChartOptions,
  Plugin,
  TooltipItem,
  TooltipModel
} from "chart.js";
import "../charts/chartjs";
import { useSystemStore } from "../../store/system.store";

const BIGDATA_TOOLTIP_EL_ID = "bigdata-chart-external-tooltip";
let scrollHideBound = false;

function escapeTooltipHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function hideBigDataTooltip(ownerId?: string): void {
  if (typeof document === "undefined") return;
  const el = document.getElementById(BIGDATA_TOOLTIP_EL_ID) as HTMLDivElement | null;
  if (!el) return;
  if (ownerId && el.dataset.ownerId !== ownerId) return;
  el.style.opacity = "0";
  el.style.visibility = "hidden";
}

function getOrCreateBigDataTooltipEl(): HTMLDivElement {
  let el = document.getElementById(BIGDATA_TOOLTIP_EL_ID) as HTMLDivElement | null;
  if (!el) {
    el = document.createElement("div");
    el.id = BIGDATA_TOOLTIP_EL_ID;
    el.style.position = "fixed";
    el.style.pointerEvents = "none";
    el.style.zIndex = "10050";
    el.style.opacity = "0";
    el.style.visibility = "hidden";
    el.style.left = "0px";
    el.style.top = "0px";
    document.body.appendChild(el);
  } else {
    el.style.zIndex = "10050";
  }
  if (!scrollHideBound && typeof window !== "undefined") {
    scrollHideBound = true;
    window.addEventListener("scroll", () => hideBigDataTooltip(), { capture: true, passive: true });
    window.addEventListener("blur", () => hideBigDataTooltip());
  }
  return el;
}

export interface BigDataSeriesConfig {
  id: string;
  label: string;
  type: "bar" | "line";
  data: Array<number | null>;
  color: string;
  fillColor?: string;
  highlightIndex?: number;
  highlightColor?: string;
  yAxisID?: "y" | "yRight" | "yBar";
  dashed?: boolean;
  spanGaps?: boolean;
  pointRadius?: number;
  borderWidth?: number;
  order?: number;
  showPointLabels?: boolean;
  labelFontSize?: number;
  labelOffsetY?: number;
  labelFormatter?: (val: number) => string;
  tooltipFormatter?: (val: number) => string;
  barLabelPosition?: "bottom" | "top";
}

export interface BigDataComboChartProps {
  labels: string[];
  tooltipTitleLabels?: string[];
  series: BigDataSeriesConfig[];
  heightClassName?: string;
  minWidthClassName?: string;
  disableHorizontalScroll?: boolean;
  compact?: boolean;
  zoomMode?: boolean;
  fillHeight?: boolean;
  showDataLabels?: boolean;
  leftAxisFormatter?: (val: number) => string;
  rightAxisFormatter?: (val: number) => string;
  leftAxisLabel?: string;
  rightAxisLabel?: string;
  rightAxisColor?: string;
  leftMin?: number;
  leftMax?: number;
  rightMin?: number;
  rightMax?: number;
  barScaleMultiplier?: number;
}

interface DataLabelsPluginOpts {
  enabled?: boolean;
  isDark?: boolean;
  zoomMode?: boolean;
  seriesMeta?: BigDataSeriesConfig[];
}

const bigDataLegendMarginPlugin: Plugin<"bar"> = {
  id: "bigDataLegendMargin",
  beforeLayout(chart) {
    const legend = chart.legend as
      | (typeof chart.legend & {
          fit?: () => void;
          height?: number;
          __bdMarginPatched?: boolean;
        })
      | undefined;
    if (!legend || typeof legend.fit !== "function" || legend.__bdMarginPatched) return;
    const origFit = legend.fit.bind(legend);
    legend.fit = function fitWithBottomGap() {
      origFit();
      if (this.options?.display !== false && this.options?.position === "top") {
        this.height = (this.height ?? 0) + 22;
      }
    };
    legend.__bdMarginPatched = true;
  }
};

const bigDataPointLabelsPlugin: Plugin<"bar", DataLabelsPluginOpts> = {
  id: "bigDataPointLabels",
  afterDatasetsDraw: (chart: ChartJSInstance<"bar">, _args, opts: DataLabelsPluginOpts) => {
    if (!opts?.enabled || !opts.seriesMeta) return;
    const { ctx, chartArea } = chart;
    if (!chartArea) return;

    ctx.save();
    ctx.textAlign = "center";

    chart.data.datasets.forEach((ds, dsIdx) => {
      const meta = chart.getDatasetMeta(dsIdx);
      if (meta.hidden) return;
      const cfg = opts.seriesMeta?.[dsIdx];
      if (!cfg || cfg.showPointLabels === false) return;

      const formatter =
        cfg.labelFormatter ??
        ((v: number) => v.toLocaleString("id-ID", { maximumFractionDigits: 2 }));

      meta.data.forEach((el, ptIdx) => {
        const raw = ds.data[ptIdx];
        if (raw === null || raw === undefined || typeof raw !== "number" || !Number.isFinite(raw)) {
          return;
        }
        const text = formatter(raw);
        if (!text) return;

        const pos = el.tooltipPosition(true);
        if (pos.x === null || pos.y === null || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) {
          return;
        }
        const px = pos.x;
        const py = pos.y;
        if (px < chartArea.left - 16 || px > chartArea.right + 16) return;

        const zoomBoost = opts.zoomMode ? 1.8 : 0;
        if (cfg.type === "bar") {
          const barSize = (cfg.labelFontSize ?? 10.5) + 0.8 + zoomBoost;
          ctx.font = `700 ${barSize}px 'Plus Jakarta Sans', system-ui, sans-serif`;
          const yPos =
            cfg.barLabelPosition === "top"
              ? Math.max(chartArea.top - 4, py - 8)
              : Math.min(chartArea.bottom - 10, chartArea.bottom - 9);
          ctx.lineWidth = 3;
          ctx.strokeStyle = opts.isDark ? "rgba(15, 23, 42, 0.8)" : "rgba(255, 255, 255, 0.9)";
          ctx.textBaseline = "middle";
          ctx.strokeText(text, px, yPos);
          ctx.fillStyle = opts.isDark ? "rgba(241, 245, 249, 0.96)" : "rgba(15, 23, 42, 0.92)";
          ctx.fillText(text, px, yPos);
        } else {
          const lineSize = (cfg.labelFontSize ?? 11) + 0.8 + zoomBoost;
          ctx.font = `700 ${lineSize}px 'Plus Jakarta Sans', system-ui, sans-serif`;
          const offset = cfg.labelOffsetY ?? -10;
          const minTopY = offset < 0 ? chartArea.top - 4 : chartArea.top + 4;
          const yPos = Math.max(minTopY, Math.min(chartArea.bottom - 12, py + offset));

          // Crisp subtle halo so text stays legible across gridlines
          ctx.lineWidth = 3.5;
          ctx.strokeStyle = opts.isDark ? "rgba(15, 23, 42, 0.92)" : "rgba(255, 255, 255, 0.96)";
          ctx.textBaseline = offset >= 0 ? "top" : "bottom";
          ctx.strokeText(text, px, yPos);
          ctx.fillStyle = cfg.color;
          ctx.fillText(text, px, yPos);
        }
      });
    });

    ctx.restore();
  }
};

const BIGDATA_CHART_PLUGINS: Plugin<"bar">[] = [
  bigDataLegendMarginPlugin,
  bigDataPointLabelsPlugin
];

export function BigDataComboChart({
  labels,
  tooltipTitleLabels,
  series,
  heightClassName = "h-64",
  minWidthClassName = "min-w-[520px]",
  disableHorizontalScroll = false,
  compact = false,
  zoomMode = false,
  fillHeight = false,
  showDataLabels = true,
  leftAxisFormatter,
  rightAxisFormatter,
  leftAxisLabel,
  rightAxisLabel,
  rightAxisColor,
  leftMin,
  leftMax,
  rightMin,
  rightMax,
  barScaleMultiplier = 1.65
}: BigDataComboChartProps) {
  const theme = useSystemStore((state) => state.theme);
  const isDark = theme === "dark";
  const ownerId = useId();
  const isDarkRef = useRef(isDark);
  const seriesRef = useRef(series);
  const tooltipTitlesRef = useRef(tooltipTitleLabels);
  isDarkRef.current = isDark;
  seriesRef.current = series;
  tooltipTitlesRef.current = tooltipTitleLabels;

  useEffect(() => {
    return () => hideBigDataTooltip(ownerId);
  }, [ownerId]);

  // Electricity-style elevated unclipped external HTML tooltip (mirrors pltsWeatherChart.tsx)
  const externalTooltipHandler = useMemo(() => {
    return (context: { chart: ChartJSInstance<"bar">; tooltip: TooltipModel<"bar"> }) => {
      if (typeof document === "undefined") return;
      const { chart, tooltip } = context;

      if (!tooltip || tooltip.opacity === 0) {
        hideBigDataTooltip(ownerId);
        return;
      }

      const dataPoints = (tooltip.dataPoints || []) as TooltipItem<"bar">[];
      const currentSeries = seriesRef.current;

      type TooltipRow = { label: string; value: string; color: string; isTotal: boolean; isSummary: boolean };
      const rows: TooltipRow[] = [];

      for (const dp of dataPoints) {
        const raw = dp.parsed?.y;
        if (raw === null || raw === undefined || typeof raw !== "number" || !Number.isFinite(raw)) {
          continue;
        }
        const cfg = currentSeries[dp.datasetIndex];
        const label = String(cfg?.label ?? dp.dataset?.label ?? "");
        const formatted = cfg?.tooltipFormatter
          ? cfg.tooltipFormatter(raw)
          : raw.toLocaleString("id-ID", { maximumFractionDigits: 4 });
        const color = cfg?.color ?? "#0284c7";
        const isTotal = /^total[\s_]/i.test(label);
        const isSummary = isTotal || cfg?.yAxisID === "yBar";
        rows.push({ label, value: formatted, color, isTotal, isSummary });
      }

      if (rows.length === 0) {
        hideBigDataTooltip(ownerId);
        return;
      }

      const regularRows = rows.filter((r) => !r.isSummary);
      const summaryRows = rows.filter((r) => r.isSummary);
      const useSplitSummary = regularRows.length >= 2 && summaryRows.length > 0;
      const topRows = useSplitSummary ? regularRows : rows;
      const bottomRows = useSplitSummary ? summaryRows : [];

      const dark = isDarkRef.current;
      const textPrimary = dark ? "#f8fafc" : "#0f172a";
      const textMuted = dark ? "#94a3b8" : "#475569";
      const dividerCol = dark ? "rgba(71, 85, 105, 0.7)" : "rgba(226, 232, 240, 1)";

      const tooltipEl = getOrCreateBigDataTooltipEl();
      const wasHidden = tooltipEl.style.visibility === "hidden" || tooltipEl.style.opacity === "0";
      tooltipEl.dataset.ownerId = ownerId;

      tooltipEl.style.background = dark ? "rgba(15, 23, 42, 0.98)" : "rgba(255, 255, 255, 0.99)";
      tooltipEl.style.color = textPrimary;
      tooltipEl.style.border = dark
        ? "1px solid rgba(71, 85, 105, 0.85)"
        : "1px solid rgba(203, 213, 225, 0.95)";
      tooltipEl.style.borderRadius = "12px";
      tooltipEl.style.boxShadow = dark
        ? "0 14px 32px rgba(2, 6, 23, 0.65)"
        : "0 12px 28px rgba(15, 23, 42, 0.14)";
      tooltipEl.style.padding = "14px 16px";
      tooltipEl.style.fontFamily =
        "'Plus Jakarta Sans', 'Inter', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
      tooltipEl.style.fontVariantNumeric = "tabular-nums";
      tooltipEl.style.fontSize = "13.5px";
      tooltipEl.style.lineHeight = "1.45";
      tooltipEl.style.boxSizing = "border-box";
      tooltipEl.style.width = "max-content";
      tooltipEl.style.minWidth = "min(270px, calc(100vw - 24px))";
      tooltipEl.style.maxWidth = "min(460px, calc(100vw - 24px))";
      tooltipEl.style.letterSpacing = "0";

      const renderRow = (r: TooltipRow, isLast: boolean, emphasize: boolean) => {
        const swatch = `<span style="display:inline-block;width:10px;height:10px;border-radius:2.5px;margin-right:8px;flex-shrink:0;background:${escapeTooltipHtml(
          r.color
        )};border:1px solid ${escapeTooltipHtml(r.color)};"></span>`;
        const labelColor = emphasize ? textPrimary : textMuted;
        const labelWeight = emphasize ? "600" : "500";
        const valWeight = emphasize ? "700" : "600";
        return (
          `<div style="display:flex;align-items:center;justify-content:space-between;gap:18px;margin-bottom:${
            isLast ? "0" : "5px"
          };font-size:13.5px;">` +
          `<span style="display:flex;align-items:center;min-width:0;color:${labelColor};font-weight:${labelWeight};">${swatch}<span style="overflow-wrap:anywhere;">${escapeTooltipHtml(
            r.label
          )}</span></span>` +
          `<span style="color:${textPrimary};font-weight:${valWeight};text-align:right;white-space:nowrap;flex-shrink:0;">${escapeTooltipHtml(
            r.value
          )}</span>` +
          `</div>`
        );
      };

      const parts: string[] = [];
      const firstDataIdx = dataPoints[0]?.dataIndex;
      const mappedTitle =
        typeof firstDataIdx === "number" && tooltipTitlesRef.current?.[firstDataIdx]
          ? [tooltipTitlesRef.current[firstDataIdx]]
          : null;
      const titles: string[] = mappedTitle ?? (tooltip.title || []).filter(Boolean);
      if (titles.length > 0) {
        parts.push(
          `<div style="font-size:15px;font-weight:700;margin-bottom:9px;padding-bottom:7px;border-bottom:1px solid ${dividerCol};color:${textPrimary};">${titles
            .map(escapeTooltipHtml)
            .join("<br/>")}</div>`
        );
      }

      topRows.forEach((r, idx) => {
        parts.push(renderRow(r, idx === topRows.length - 1, r.isTotal));
      });

      if (bottomRows.length > 0) {
        parts.push(`<hr style="border:none;border-top:1px solid ${dividerCol};margin:8px 0;"/>`);
        bottomRows.forEach((r, idx) => {
          parts.push(renderRow(r, idx === bottomRows.length - 1, r.isTotal));
        });
      }

      tooltipEl.innerHTML = parts.join("");

      const canvasRect = chart.canvas.getBoundingClientRect();
      const tipRect = tooltipEl.getBoundingClientRect();
      const caretViewportX = canvasRect.left + (tooltip.caretX ?? 0);
      const caretViewportY = canvasRect.top + (tooltip.caretY ?? 0);

      const margin = 12;
      let left = caretViewportX + 16;
      if (left + tipRect.width > window.innerWidth - margin) {
        left = caretViewportX - tipRect.width - 16;
      }
      left = Math.max(margin, Math.min(left, window.innerWidth - tipRect.width - margin));

      let top = caretViewportY - tipRect.height / 2;
      if (top + tipRect.height > window.innerHeight - margin) {
        top = window.innerHeight - tipRect.height - margin;
      }
      top = Math.max(margin, top);

      tooltipEl.style.transition = wasHidden
        ? "opacity 140ms ease"
        : "opacity 140ms ease, left 90ms ease-out, top 90ms ease-out";
      tooltipEl.style.left = `${Math.round(left)}px`;
      tooltipEl.style.top = `${Math.round(top)}px`;
      tooltipEl.style.visibility = "visible";
      tooltipEl.style.opacity = "1";
    };
  }, [ownerId]);

  const hasRightAxis = useMemo(
    () => series.some((s) => s.yAxisID === "yRight"),
    [series]
  );

  const barSuggestedMax = useMemo(() => {
    const barValues = series
      .filter((s) => s.yAxisID === "yBar")
      .flatMap((s) => s.data)
      .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    if (barValues.length === 0) return undefined;
    const maxVal = Math.max(...barValues);
    const effectiveMult = leftMax === undefined ? barScaleMultiplier * 1.15 : barScaleMultiplier;
    return maxVal > 0 ? maxVal * effectiveMult : undefined;
  }, [series, barScaleMultiplier, leftMax]);

  const chartData = useMemo<ChartData<"bar" | "line", Array<number | null>, string>>(() => {
    return {
      labels,
      datasets: series.map((s) => {
        if (s.type === "bar") {
          const makeBarColor = (
            ctx: { chart: ChartJSInstance; dataIndex: number },
            base: string,
            isHighlight: boolean
          ) => {
            const { chart } = ctx;
            const area = chart.chartArea;
            if (!area) return base;
            const grad = chart.ctx.createLinearGradient(0, area.top, 0, area.bottom);
            if (isHighlight) {
              grad.addColorStop(0, base);
              grad.addColorStop(1, isDark ? "rgba(56, 189, 248, 0.14)" : "rgba(37, 99, 235, 0.12)");
            } else {
              grad.addColorStop(0, base);
              grad.addColorStop(1, isDark ? "rgba(148, 163, 184, 0.05)" : "rgba(147, 197, 253, 0.10)");
            }
            return grad;
          };

          return {
            type: "bar" as const,
            label: s.label,
            data: s.data,
            backgroundColor: (ctx: any) => {
              const isHi =
                s.highlightIndex !== undefined &&
                s.highlightIndex >= 0 &&
                ctx.dataIndex === s.highlightIndex;
              const base = isHi ? (s.highlightColor ?? s.color) : (s.fillColor ?? s.color);
              return makeBarColor(ctx, base, isHi);
            },
            borderColor: (ctx: any) => {
              const isHi =
                s.highlightIndex !== undefined &&
                s.highlightIndex >= 0 &&
                ctx.dataIndex === s.highlightIndex;
              return isHi ? (s.highlightColor ?? s.color) : s.color;
            },
            borderWidth: 0.75,
            borderRadius: { topLeft: 7, topRight: 7, bottomLeft: 0, bottomRight: 0 },
            borderSkipped: "bottom" as const,
            barPercentage: 0.72,
            categoryPercentage: 0.82,
            yAxisID: s.yAxisID ?? "y",
            order: s.order ?? 10
          };
        }

        return {
          type: "line" as const,
          label: s.label,
          data: s.data,
          borderColor: s.color,
          backgroundColor: s.fillColor ?? s.color,
          borderWidth: zoomMode ? Math.max(2.8, (s.borderWidth ?? 2.6) + 0.4) : (s.borderWidth ?? 2.6),
          borderDash: s.dashed ? [6, 4] : undefined,
          borderCapStyle: "round" as const,
          borderJoinStyle: "round" as const,
          pointRadius: s.pointRadius ?? (s.dashed ? 0 : zoomMode ? 5 : compact ? 3 : 4),
          pointHoverRadius: s.dashed ? 0 : zoomMode ? 8 : 7,
          pointHoverBorderWidth: 3,
          pointBackgroundColor: isDark ? "#0f172a" : "#ffffff",
          pointBorderColor: s.color,
          pointBorderWidth: 2.3,
          tension: s.dashed ? 0 : 0.34,
          spanGaps: s.spanGaps ?? false,
          yAxisID: s.yAxisID ?? "y",
          order: s.order ?? 1
        };
      })
    };
  }, [labels, series, isDark, compact, zoomMode]);

  const options = useMemo<ChartOptions<"bar">>(() => {
    const gridColor = isDark ? "rgba(148, 163, 184, 0.11)" : "rgba(100, 116, 139, 0.13)";
    const tickColor = isDark ? "#cbd5e1" : "#475569";

    const scales: Record<string, any> = {
      x: {
        border: { display: false },
        grid: { display: false },
        ticks: {
          color: tickColor,
          padding: zoomMode ? 8 : 5,
          autoSkip: !zoomMode,
          autoSkipPadding: compact ? 4 : 8,
          maxRotation: 0,
          minRotation: 0,
          font: {
            size: zoomMode ? 13.5 : compact ? 11 : 12.5,
            weight: "bold",
            family: "Plus Jakarta Sans, sans-serif"
          }
        }
      },
      y: {
        type: "linear",
        position: "left",
        min: leftMin,
        max: leftMax,
        grace: leftMax === undefined ? "15%" : undefined,
        border: { display: false, dash: [4, 4] },
        grid: { color: gridColor, tickLength: 0 },
        title: leftAxisLabel
          ? {
              display: true,
              text: leftAxisLabel,
              color: tickColor,
              font: { size: zoomMode ? 13.5 : compact ? 11 : 12, weight: "bold", family: "Plus Jakarta Sans, sans-serif" }
            }
          : undefined,
        ticks: {
          color: tickColor,
          padding: zoomMode ? 8 : compact ? 4 : 6,
          font: { size: zoomMode ? 13 : compact ? 11 : 12, weight: 600, family: "Plus Jakarta Sans, sans-serif" },
          callback: (val: number | string) => {
            const num = Number(val);
            if (!Number.isFinite(num)) return String(val);
            return leftAxisFormatter ? leftAxisFormatter(num) : num.toLocaleString("id-ID");
          }
        }
      }
    };

    if (barSuggestedMax !== undefined) {
      scales.yBar = {
        type: "linear",
        position: "right",
        display: false,
        beginAtZero: true,
        suggestedMax: barSuggestedMax,
        grid: { display: false }
      };
    }

    if (hasRightAxis) {
      const rColor = rightAxisColor ?? (isDark ? "#fbbf24" : "#b45309");
      scales.yRight = {
        type: "linear",
        position: "right",
        min: rightMin,
        max: rightMax,
        grace: rightMax === undefined ? "15%" : undefined,
        border: { display: false },
        grid: { drawOnChartArea: false },
        title: rightAxisLabel
          ? {
              display: true,
              text: rightAxisLabel,
              color: rColor,
              font: { size: zoomMode ? 13.5 : compact ? 11 : 12, weight: "bold", family: "Plus Jakarta Sans, sans-serif" }
            }
          : undefined,
        ticks: {
          color: rColor,
          font: { size: zoomMode ? 13 : compact ? 11 : 12, weight: 600, family: "Plus Jakarta Sans, sans-serif" },
          callback: (val: number | string) => {
            const num = Number(val);
            if (!Number.isFinite(num)) return String(val);
            return rightAxisFormatter ? rightAxisFormatter(num) : num.toLocaleString("id-ID");
          }
        }
      };
    }

    return {
      responsive: true,
      maintainAspectRatio: false,
      layout: {
        padding: {
          top: zoomMode ? 14 : 8,
          right: zoomMode ? 16 : compact ? 8 : 8,
          left: zoomMode ? 12 : compact ? 4 : 4,
          bottom: zoomMode ? 6 : 2
        }
      },
      interaction: {
        mode: "index",
        intersect: false
      },
      plugins: {
        legend: {
          position: "top",
          labels: {
            usePointStyle: true,
            boxWidth: zoomMode ? 12 : compact ? 8 : 10,
            boxHeight: zoomMode ? 12 : compact ? 8 : 10,
            padding: zoomMode ? 18 : compact ? 8 : 12,
            color: isDark ? "#e2e8f0" : "#1e293b",
            font: { size: zoomMode ? 13.5 : compact ? 11 : 12.5, weight: "bold", family: "Plus Jakarta Sans, sans-serif" }
          }
        },
        tooltip: {
          enabled: false,
          external: externalTooltipHandler,
          mode: "index",
          intersect: false
        },
        bigDataPointLabels: {
          enabled: showDataLabels,
          isDark,
          zoomMode,
          seriesMeta: series
        }
      } as any,
      scales
    };
  }, [
    isDark,
    leftMin,
    leftMax,
    rightMin,
    rightMax,
    leftAxisLabel,
    rightAxisLabel,
    rightAxisColor,
    leftAxisFormatter,
    rightAxisFormatter,
    barSuggestedMax,
    hasRightAxis,
    showDataLabels,
    series,
    compact,
    zoomMode,
    externalTooltipHandler
  ]);

  if (fillHeight) {
    if (disableHorizontalScroll) {
      return (
        <div className="w-full min-w-0 flex-1 flex flex-col min-h-[300px] overflow-hidden">
          <div className="w-full min-w-0 flex-1 relative min-h-[300px]">
            <Chart
              type="bar"
              data={chartData as ChartData<"bar", Array<number | null>, string>}
              options={options}
              plugins={BIGDATA_CHART_PLUGINS}
            />
          </div>
        </div>
      );
    }
    return (
      <div className="w-full flex-1 flex flex-col min-h-[340px] overflow-x-auto scrollbar-thin">
        <div className={`w-full flex-1 ${minWidthClassName} relative min-h-[340px]`}>
          <Chart
            type="bar"
            data={chartData as ChartData<"bar", Array<number | null>, string>}
            options={options}
            plugins={BIGDATA_CHART_PLUGINS}
          />
        </div>
      </div>
    );
  }

  if (disableHorizontalScroll) {
    return (
      <div className="w-full min-w-0 overflow-hidden">
        <div className={`relative w-full min-w-0 ${heightClassName}`}>
          <Chart
            type="bar"
            data={chartData as ChartData<"bar", Array<number | null>, string>}
            options={options}
            plugins={BIGDATA_CHART_PLUGINS}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="w-full overflow-x-auto scrollbar-thin">
      <div className={`w-full ${minWidthClassName} ${heightClassName}`}>
        <Chart
          type="bar"
          data={chartData as ChartData<"bar", Array<number | null>, string>}
          options={options}
          plugins={BIGDATA_CHART_PLUGINS}
        />
      </div>
    </div>
  );
}
