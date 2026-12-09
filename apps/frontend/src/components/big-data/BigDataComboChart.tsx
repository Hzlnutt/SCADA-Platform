import { useMemo } from "react";
import { Chart } from "react-chartjs-2";
import type {
  Chart as ChartJSInstance,
  ChartData,
  ChartOptions,
  Plugin,
  TooltipItem
} from "chart.js";
import "../charts/chartjs";
import { useSystemStore } from "../../store/system.store";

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

interface BigDataComboChartProps {
  labels: string[];
  series: BigDataSeriesConfig[];
  heightClassName?: string;
  minWidthClassName?: string;
  disableHorizontalScroll?: boolean;
  compact?: boolean;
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
  seriesMeta?: BigDataSeriesConfig[];
}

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

        if (cfg.type === "bar") {
          const barSize = cfg.labelFontSize ?? 10;
          ctx.font = `700 ${barSize}px 'Plus Jakarta Sans', system-ui, sans-serif`;
          const yPos =
            cfg.barLabelPosition === "top"
              ? Math.max(chartArea.top + 12, py - 8)
              : Math.min(chartArea.bottom - 10, chartArea.bottom - 9);
          ctx.lineWidth = 3;
          ctx.strokeStyle = opts.isDark ? "rgba(15, 23, 42, 0.8)" : "rgba(255, 255, 255, 0.86)";
          ctx.textBaseline = "middle";
          ctx.strokeText(text, px, yPos);
          ctx.fillStyle = opts.isDark ? "rgba(241, 245, 249, 0.96)" : "rgba(15, 23, 42, 0.92)";
          ctx.fillText(text, px, yPos);
        } else {
          const lineSize = cfg.labelFontSize ?? 10.5;
          ctx.font = `700 ${lineSize}px 'Plus Jakarta Sans', system-ui, sans-serif`;
          const offset = cfg.labelOffsetY ?? -10;
          const yPos = Math.max(chartArea.top + 12, Math.min(chartArea.bottom - 12, py + offset));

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

export function BigDataComboChart({
  labels,
  series,
  heightClassName = "h-64",
  minWidthClassName = "min-w-[520px]",
  disableHorizontalScroll = false,
  compact = false,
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
    return maxVal > 0 ? maxVal * barScaleMultiplier : undefined;
  }, [series, barScaleMultiplier]);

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
          borderWidth: s.borderWidth ?? 2.6,
          borderDash: s.dashed ? [6, 4] : undefined,
          borderCapStyle: "round" as const,
          borderJoinStyle: "round" as const,
          pointRadius: s.pointRadius ?? (s.dashed ? 0 : compact ? 3.2 : 4),
          pointHoverRadius: s.dashed ? 0 : 7,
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
  }, [labels, series, isDark]);

  const options = useMemo<ChartOptions<"bar">>(() => {
    const gridColor = isDark ? "rgba(148, 163, 184, 0.11)" : "rgba(100, 116, 139, 0.13)";
    const tickColor = isDark ? "#cbd5e1" : "#475569";

    const scales: Record<string, any> = {
      x: {
        border: { display: false },
        grid: { display: false },
        ticks: {
          color: tickColor,
          padding: 6,
          autoSkip: false,
          maxRotation: 0,
          minRotation: 0,
          font: {
            size: compact ? 10.5 : 12,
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
        border: { display: false, dash: [4, 4] },
        grid: { color: gridColor, tickLength: 0 },
        title: leftAxisLabel
          ? {
              display: true,
              text: leftAxisLabel,
              color: tickColor,
              font: { size: compact ? 10.5 : 11.5, weight: "bold", family: "Plus Jakarta Sans, sans-serif" }
            }
          : undefined,
        ticks: {
          color: tickColor,
          padding: compact ? 4 : 6,
          font: { size: compact ? 10.5 : 11.5, weight: 600, family: "Plus Jakarta Sans, sans-serif" },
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
        border: { display: false },
        grid: { drawOnChartArea: false },
        title: rightAxisLabel
          ? {
              display: true,
              text: rightAxisLabel,
              color: rColor,
              font: { size: 11.5, weight: "bold", family: "Plus Jakarta Sans, sans-serif" }
            }
          : undefined,
        ticks: {
          color: rColor,
          font: { size: 11.5, weight: 600, family: "Plus Jakarta Sans, sans-serif" },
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
          top: showDataLabels ? 20 : 8,
          right: compact ? 10 : 8,
          left: compact ? 6 : 4,
          bottom: 2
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
            boxWidth: compact ? 8 : 10,
            boxHeight: compact ? 8 : 10,
            padding: compact ? 8 : 14,
            color: isDark ? "#e2e8f0" : "#1e293b",
            font: { size: compact ? 10.5 : 12, weight: "bold", family: "Plus Jakarta Sans, sans-serif" }
          }
        },
        tooltip: {
          enabled: true,
          usePointStyle: true,
          backgroundColor: isDark ? "rgba(15, 23, 42, 0.96)" : "rgba(15, 23, 42, 0.93)",
          titleColor: "#f8fafc",
          bodyColor: "#e2e8f0",
          borderColor: isDark ? "rgba(148, 163, 184, 0.28)" : "rgba(56, 189, 248, 0.28)",
          borderWidth: 1,
          cornerRadius: 14,
          padding: 14,
          boxWidth: 10,
          boxHeight: 10,
          boxPadding: 8,
          titleMarginBottom: 8,
          bodySpacing: 7,
          titleFont: {
            size: 15,
            weight: "bold",
            family: "Plus Jakarta Sans, sans-serif"
          },
          bodyFont: {
            size: 14,
            weight: 600,
            family: "Plus Jakarta Sans, sans-serif"
          },
          callbacks: {
            label: (ctx: TooltipItem<"bar">) => {
              const cfg = series[ctx.datasetIndex];
              const v = ctx.parsed.y;
              if (v === null || v === undefined) return `${ctx.dataset.label}: -`;
              const formatted = cfg?.tooltipFormatter
                ? cfg.tooltipFormatter(v)
                : v.toLocaleString("id-ID", { maximumFractionDigits: 4 });
              return `${ctx.dataset.label}: ${formatted}`;
            }
          }
        },
        bigDataPointLabels: {
          enabled: showDataLabels,
          isDark,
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
    compact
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
              plugins={[bigDataPointLabelsPlugin]}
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
            plugins={[bigDataPointLabelsPlugin]}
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
            plugins={[bigDataPointLabelsPlugin]}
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
          plugins={[bigDataPointLabelsPlugin]}
        />
      </div>
    </div>
  );
}
