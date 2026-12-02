import { memo, useMemo } from "react";
import { Line } from "react-chartjs-2";
import type { ChartDataset, ChartOptions, Plugin } from "chart.js";
import "./chartjs_bridge";
import type { Warehouse7TrendPayload } from "./Warehouse7LineChart";

export type Wh7HistoryInterval = "hour" | "6h" | "day";

interface Warehouse7HistoricalTrendChartProps {
  trend: Warehouse7TrendPayload | null;
  interval: Wh7HistoryInterval;
  deviceMode: string;
  isDark: boolean;
  minTemp: number;
  maxTemp: number;
  language: "id" | "en";
}

const SENSOR_LINE_COLORS = [
  "#ec4899", // Magenta / Pink (matches T-01 accent)
  "#06b6d4", // Cyan
  "#eab308", // Amber/Yellow
  "#10b981", // Emerald
  "#8b5cf6", // Violet
  "#1f6fb5"  // Widatra Primary Blue
];

function parseStampParts(ts: string): { date: string; hour: number; hm: string } | null {
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})/.exec(String(ts || ""));
  if (!m) return null;
  const hour = Number(m[2]);
  if (!Number.isFinite(hour)) return null;
  return { date: m[1], hour, hm: `${m[2]}:${m[3]}` };
}

function shortDateDdMm(dateStr: string): string {
  const parts = dateStr.split("-");
  if (parts.length !== 3) return dateStr;
  return `${parts[2]}/${parts[1]}`;
}

function getBucketInfo(
  ts: string,
  fallbackLabel: string,
  interval: Wh7HistoryInterval,
  isShortSpan: boolean
): { key: string; axisLabel: string; tooltipLabel: string } {
  const parts = parseStampParts(ts);
  if (!parts) {
    return { key: ts, axisLabel: fallbackLabel, tooltipLabel: fallbackLabel };
  }

  if (interval === "day") {
    const dShort = shortDateDdMm(parts.date);
    return {
      key: parts.date,
      axisLabel: dShort,
      tooltipLabel: `${dShort}/${parts.date.slice(0, 4)}`
    };
  }

  if (interval === "6h") {
    const slotH = Math.floor(parts.hour / 6) * 6;
    const slotStr = `${String(slotH).padStart(2, "0")}:00`;
    const dShort = shortDateDdMm(parts.date);
    return {
      key: `${parts.date} ${slotStr}`,
      axisLabel: isShortSpan ? slotStr : `${dShort} ${slotStr}`,
      tooltipLabel: `${dShort} ${slotStr} WIB`
    };
  }

  // interval === "hour"
  const dShort = shortDateDdMm(parts.date);
  return {
    key: `${parts.date} ${parts.hm}`,
    axisLabel: isShortSpan ? parts.hm : `${dShort} ${parts.hm}`,
    tooltipLabel: `${fallbackLabel} WIB`
  };
}

function Warehouse7HistoricalTrendChart({
  trend,
  interval,
  deviceMode,
  isDark,
  minTemp,
  maxTemp,
  language
}: Warehouse7HistoricalTrendChartProps) {
  const visibleDevices = useMemo(() => {
    const list = trend?.devices || [];
    if (deviceMode && deviceMode !== "all" && deviceMode !== "highest") {
      const matched = list.filter((d) => d.deviceId === deviceMode);
      if (matched.length > 0) return matched;
    }
    return list;
  }, [trend?.devices, deviceMode]);

  const { chartData, tooltipLabels, yMin, yMax, rhMin, rhMax, hasRhData, hasTempData } = useMemo(() => {
    const timestamps = trend?.timestamps || [];
    const distinctDates = new Set<string>();
    for (const t of timestamps) {
      const p = parseStampParts(t.ts);
      if (p) distinctDates.add(p.date);
    }
    const isShortSpan = distinctDates.size <= 2 && trend?.filter !== "7d" && trend?.filter !== "1m";

    // Build chronological ordered buckets
    const bucketOrder: string[] = [];
    const bucketAxisMap = new Map<string, string>();
    const bucketTooltipMap = new Map<string, string>();

    for (const t of timestamps) {
      const info = getBucketInfo(t.ts, t.label, interval, isShortSpan);
      if (!bucketAxisMap.has(info.key)) {
        bucketOrder.push(info.key);
        bucketAxisMap.set(info.key, info.axisLabel);
        bucketTooltipMap.set(info.key, info.tooltipLabel);
      }
    }

    const axisLabels = bucketOrder.map((k) => bucketAxisMap.get(k) || k);
    const fullLabels = bucketOrder.map((k) => bucketTooltipMap.get(k) || k);

    let minT = minTemp;
    let maxT = maxTemp;
    let tempPointCount = 0;

    // Track per-bucket RH across visible devices for averaged RH line
    const rhAcc = new Map<string, { sum: number; count: number }>();

    const datasets: ChartDataset<"line", (number | null)[]>[] = visibleDevices.map((dev, idx) => {
      const tempAcc = new Map<string, { sum: number; count: number }>();

      for (const pt of dev.points) {
        const info = getBucketInfo(pt.ts, pt.label, interval, isShortSpan);
        if (Number.isFinite(pt.suhu)) {
          const prev = tempAcc.get(info.key) || { sum: 0, count: 0 };
          prev.sum += pt.suhu;
          prev.count += 1;
          tempAcc.set(info.key, prev);
          tempPointCount += 1;
        }
        if (pt.humi !== null && pt.humi !== undefined && Number.isFinite(pt.humi)) {
          const prevH = rhAcc.get(info.key) || { sum: 0, count: 0 };
          prevH.sum += pt.humi;
          prevH.count += 1;
          rhAcc.set(info.key, prevH);
        }
      }

      const data = bucketOrder.map((k) => {
        const agg = tempAcc.get(k);
        if (!agg || agg.count === 0) return null;
        const avg = Number((agg.sum / agg.count).toFixed(2));
        if (avg < minT) minT = avg;
        if (avg > maxT) maxT = avg;
        return avg;
      });

      const validCount = data.filter((v) => v !== null).length;
      const color = SENSOR_LINE_COLORS[idx % SENSOR_LINE_COLORS.length];
      const shortName = dev.deviceLabel.replace(/\s*\(#?[A-Z0-9]+\s*-\s*([^)]+)\)/i, " ($1)");

      return {
        label: shortName,
        data,
        yAxisID: "y",
        borderColor: color,
        backgroundColor: color,
        borderWidth: 2.2,
        pointRadius: validCount <= 1 ? 4 : 0,
        pointHoverRadius: 4.5,
        pointHoverBackgroundColor: color,
        pointHoverBorderColor: isDark ? "#0f172a" : "#ffffff",
        pointHoverBorderWidth: 2,
        tension: 0.32,
        spanGaps: true,
        fill: false
      };
    });

    // Build RH (Rata-rata) dataset on Right Y-axis ("y1")
    let minRhVal = Infinity;
    let maxRhVal = -Infinity;
    let rhCount = 0;

    const rhSeries = bucketOrder.map((k) => {
      const agg = rhAcc.get(k);
      if (!agg || agg.count === 0) return null;
      const avg = Number((agg.sum / agg.count).toFixed(1));
      if (avg < minRhVal) minRhVal = avg;
      if (avg > maxRhVal) maxRhVal = avg;
      rhCount += 1;
      return avg;
    });

    if (rhCount > 0) {
      datasets.push({
        label: language === "en" ? "RH (Average)" : "RH (Rata-rata)",
        data: rhSeries,
        yAxisID: "y1",
        borderColor: isDark ? "#22d3ee" : "#0284c7",
        backgroundColor: isDark ? "#22d3ee" : "#0284c7",
        borderWidth: 2,
        borderDash: [6, 4],
        pointRadius: rhCount <= 1 ? 4 : 0,
        pointHoverRadius: 4.5,
        pointHoverBackgroundColor: isDark ? "#22d3ee" : "#0284c7",
        pointHoverBorderColor: isDark ? "#0f172a" : "#ffffff",
        pointHoverBorderWidth: 2,
        tension: 0.32,
        spanGaps: true,
        fill: false
      });
    }

    const computedYMin = Math.floor(Math.min(minT, minTemp) - 2);
    const computedYMax = Math.ceil(Math.max(maxT, maxTemp) + 2);
    const computedRhMin = rhCount > 0 ? Math.max(0, Math.floor((minRhVal - 10) / 5) * 5) : 30;
    const computedRhMax = rhCount > 0 ? Math.min(100, Math.ceil((maxRhVal + 10) / 5) * 5) : 70;

    return {
      chartData: { labels: axisLabels, datasets },
      tooltipLabels: fullLabels,
      yMin: computedYMin,
      yMax: computedYMax,
      rhMin: computedRhMin,
      rhMax: Math.max(computedRhMax, computedRhMin + 20),
      hasRhData: rhCount > 0,
      hasTempData: tempPointCount > 0
    };
  }, [trend, interval, visibleDevices, minTemp, maxTemp, isDark, language]);

  // Dashed Upper & Lower SOP Limit Lines with pill labels (matching mockup)
  const thresholdPlugin = useMemo<Plugin<"line">>(
    () => ({
      id: "wh7HistoricalThresholds",
      afterDatasetsDraw(chart) {
        const { ctx, chartArea, scales } = chart;
        const yScale = scales.y;
        if (!chartArea || !yScale) return;

        const drawLimit = (val: number, color: string, bg: string, text: string, placeBelow = false) => {
          const yPos = yScale.getPixelForValue(val);
          if (yPos < chartArea.top - 4 || yPos > chartArea.bottom + 4) return;

          ctx.save();
          ctx.beginPath();
          ctx.setLineDash([7, 4]);
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.8;
          ctx.moveTo(chartArea.left, yPos);
          ctx.lineTo(chartArea.right, yPos);
          ctx.stroke();
          ctx.setLineDash([]);

          ctx.font = "700 10px ui-sans-serif, system-ui, sans-serif";
          const textW = ctx.measureText(text).width;
          const pillW = textW + 14;
          const pillH = 19;
          const pillX = chartArea.right - pillW - 8;
          const pillY = placeBelow
            ? Math.min(chartArea.bottom - pillH - 2, yPos + 5)
            : Math.max(chartArea.top + 2, yPos - pillH - 5);

          ctx.fillStyle = bg;
          ctx.beginPath();
          if (typeof ctx.roundRect === "function") {
            ctx.roundRect(pillX, pillY, pillW, pillH, 5);
          } else {
            ctx.rect(pillX, pillY, pillW, pillH);
          }
          ctx.fill();

          ctx.fillStyle = "#ffffff";
          ctx.textBaseline = "middle";
          ctx.fillText(text, pillX + 7, pillY + pillH / 2 + 0.5);
          ctx.restore();
        };

        drawLimit(
          maxTemp,
          "#ef4444",
          isDark ? "rgba(220, 38, 38, 0.92)" : "#dc2626",
          `${language === "en" ? "Upper Limit" : "Batas Atas"} (${maxTemp} °C)`,
          false
        );
        drawLimit(
          minTemp,
          "#10b981",
          isDark ? "rgba(5, 150, 105, 0.92)" : "#059669",
          `${language === "en" ? "Lower Limit" : "Batas Bawah"} (${minTemp} °C)`,
          true
        );
      }
    }),
    [minTemp, maxTemp, isDark, language]
  );

  const options = useMemo<ChartOptions<"line">>(
    () => ({
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 280 },
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: {
          display: true,
          position: "bottom",
          labels: {
            color: isDark ? "#cbd5e1" : "#334155",
            boxWidth: 18,
            boxHeight: 3,
            padding: 14,
            font: { size: 11, weight: 700 }
          }
        },
        tooltip: {
          backgroundColor: isDark ? "rgba(15, 23, 42, 0.96)" : "rgba(255, 255, 255, 0.98)",
          titleColor: isDark ? "#38bdf8" : "#002b5c",
          bodyColor: isDark ? "#e2e8f0" : "#334155",
          borderColor: isDark ? "#334155" : "#acd3ff",
          borderWidth: 1.2,
          padding: 10,
          callbacks: {
            title: (items) => {
              const idx = items?.[0]?.dataIndex ?? -1;
              return idx >= 0 && tooltipLabels[idx] ? tooltipLabels[idx] : items?.[0]?.label || "";
            },
            label: (ctx) => {
              const v = ctx.parsed.y;
              if (v === null || v === undefined) return "";
              const isRh = ctx.dataset.yAxisID === "y1";
              return isRh
                ? ` ${ctx.dataset.label}: ${v.toFixed(1).replace(".", ",")} %RH`
                : ` ${ctx.dataset.label}: ${v.toFixed(1).replace(".", ",")} °C`;
            }
          }
        }
      },
      scales: {
        x: {
          grid: {
            color: isDark ? "rgba(148, 163, 184, 0.09)" : "rgba(71, 114, 159, 0.1)"
          },
          ticks: {
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 10.5, weight: 600 },
            maxTicksLimit: 12,
            maxRotation: 0
          }
        },
        y: {
          type: "linear",
          position: "left",
          min: yMin,
          max: yMax,
          title: {
            display: true,
            text: language === "en" ? "Temperature (°C)" : "Temperatur (°C)",
            color: isDark ? "#cbd5e1" : "#002b5c",
            font: { size: 11, weight: 700 }
          },
          grid: {
            color: isDark ? "rgba(148, 163, 184, 0.11)" : "rgba(71, 114, 159, 0.12)"
          },
          ticks: {
            color: isDark ? "#94a3b8" : "#47729f",
            font: { size: 10.5, weight: 600 },
            stepSize: 2,
            callback: (val) => `${Number(val).toFixed(1).replace(".", ",")}`
          }
        },
        y1: {
          type: "linear",
          position: "right",
          display: true,
          min: rhMin,
          max: rhMax,
          title: {
            display: true,
            text: language === "en" ? "Humidity (%RH)" : "Kelembapan (%RH)",
            color: isDark ? "#38bdf8" : "#0284c7",
            font: { size: 11, weight: 700 }
          },
          grid: {
            drawOnChartArea: false
          },
          ticks: {
            color: isDark ? "#7dd3fc" : "#0369a1",
            font: { size: 10.5, weight: 600 },
            stepSize: 5,
            callback: (val) => `${Number(val).toFixed(0)}`
          }
        }
      }
    }),
    [isDark, tooltipLabels, yMin, yMax, rhMin, rhMax, language]
  );

  if (!hasTempData) {
    return (
      <div className="h-[270px] sm:h-[300px] rounded-xl border border-dashed border-[#acd3ff] dark:border-slate-800 flex flex-col items-center justify-center text-center p-4">
        <div className="text-sm font-extrabold text-[#002b5c] dark:text-slate-200">
          {language === "en" ? "No historical telemetry in this range" : "Belum ada data historis pada rentang ini"}
        </div>
        <p className="text-xs text-[#47729f] dark:text-slate-400 mt-1 max-w-sm">
          {language === "en"
            ? "Adjust the date range in Historical Settings and click Show Trend."
            : "Ubah rentang tanggal di Pengaturan Historis lalu klik Tampilkan Trend."}
        </p>
      </div>
    );
  }

  return (
    <div className="relative w-full h-[270px] sm:h-[300px]">
      <Line
        key={`wh7-hist-dual-${isDark ? "d" : "l"}-${minTemp}-${maxTemp}-${interval}-${deviceMode}-${hasRhData ? "rh" : "norh"}`}
        data={chartData}
        options={options}
        plugins={[thresholdPlugin]}
      />
    </div>
  );
}

export default memo(Warehouse7HistoricalTrendChart);
