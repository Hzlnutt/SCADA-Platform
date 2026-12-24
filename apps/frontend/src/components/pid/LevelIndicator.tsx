import React, { useId } from "react";

interface LevelIndicatorProps {
  x: number;
  y: number;
  value: number; // 0-100
  w?: number;
  h?: number;
  minThreshold?: number;
  warningThreshold?: number;
  showThresholdLine?: boolean;
  type?: "cold" | "warm";
}

const BUBBLE_SPECS = [
  { xFrac: 0.25, yFrac: 0.88, rFrac: 0.06, cls: "pid-bubble-a", dur: "14s", delay: "-2.1s" },
  { xFrac: 0.48, yFrac: 0.78, rFrac: 0.05, cls: "pid-bubble-b", dur: "16s", delay: "-6.4s" },
  { xFrac: 0.74, yFrac: 0.84, rFrac: 0.055, cls: "pid-bubble-a", dur: "18s", delay: "-11.2s" },
  { xFrac: 0.18, yFrac: 0.72, rFrac: 0.042, cls: "pid-bubble-b", dur: "12s", delay: "-4.7s" },
  { xFrac: 0.64, yFrac: 0.92, rFrac: 0.068, cls: "pid-bubble-a", dur: "15s", delay: "-9.3s" },
  { xFrac: 0.36, yFrac: 0.68, rFrac: 0.04, cls: "pid-bubble-b", dur: "13s", delay: "-1.5s" }
] as const;

export const LevelIndicator = React.memo(function LevelIndicator({
  x,
  y,
  value,
  w = 50,
  h = 120,
  minThreshold = 70,
  warningThreshold = 75,
  showThresholdLine = true,
  type = "cold",
}: LevelIndicatorProps) {
  const uid = useId().replace(/:/g, "_");
  const clampedValue = Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0));
  const fillHeight = (clampedValue / 100) * h;
  const fillY = y + (h - fillHeight);

  const color =
    clampedValue < minThreshold
      ? type === "cold" ? "#0044cc" : "#cc0000"
      : clampedValue < warningThreshold
        ? type === "cold" ? "#0099ff" : "#ff6600"
        : type === "cold" ? "#00ccff" : "#ff9900";

  const highlightColor =
    clampedValue < minThreshold
      ? type === "cold" ? "#4488ff" : "#ff4444"
      : clampedValue < warningThreshold
        ? type === "cold" ? "#66bbff" : "#ff8844"
        : type === "cold" ? "#aaddff" : "#ffcc55";

  const gradientStops =
    type === "cold"
      ? clampedValue < minThreshold
        ? { stop1: "#4488ff", stop2: "#0044cc" }
        : clampedValue < warningThreshold
          ? { stop1: "#66bbff", stop2: "#0099ff" }
          : { stop1: "#aaddff", stop2: "#00ccff" }
      : clampedValue < minThreshold
        ? { stop1: "#ff4444", stop2: "#cc0000" }
        : clampedValue < warningThreshold
          ? { stop1: "#ff8844", stop2: "#ff6600" }
          : { stop1: "#ffcc55", stop2: "#ff9900" };

  // Stable IDs per component instance (never regenerated on telemetry ticks)
  const gradId = `lvl_grad_${uid}`;
  const clipId = `lvl_clip_${uid}`;
  const borderRadius = Math.max(1, w * 0.08);
  const borderWidth = Math.max(1, w * 0.03);

  return (
    <g>
      <defs>
        <clipPath id={clipId}>
          <rect x={x} y={y} width={w} height={h} rx={borderRadius} />
        </clipPath>

        <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor={gradientStops.stop1} stopOpacity={0.3} />
          <stop offset="100%" stopColor={gradientStops.stop2} stopOpacity={1} />
        </linearGradient>
      </defs>

      {/* Container border */}
      <rect
        x={x}
        y={y}
        width={w}
        height={h}
        rx={borderRadius}
        fill="none"
        stroke={color}
        strokeWidth={borderWidth}
      />

      {/* Garis threshold minimum */}
      {showThresholdLine && (
        <line
          x1={x}
          y1={y + h * (1 - minThreshold / 100)}
          x2={x + w}
          y2={y + h * (1 - minThreshold / 100)}
          stroke="#ff5555"
          strokeWidth={Math.max(0.5, w * 0.02)}
          strokeDasharray="2,2"
          opacity="0.5"
        />
      )}

      {/* Liquid fill */}
      {clampedValue > 0 && (
        <g clipPath={`url(#${clipId})`}>
          <rect
            x={x}
            y={fillY}
            width={w}
            height={fillHeight}
            fill={`url(#${gradId})`}
            style={{ transition: "y 0.55s ease, height 0.55s ease" }}
          />

          <rect
            x={x}
            y={fillY}
            width={w}
            height={fillHeight}
            fill={highlightColor}
            className="pid-liquid-shimmer"
            style={{ transition: "y 0.55s ease, height 0.55s ease" }}
          />

          {/* Warm tank rising bubbles using GPU-composited global CSS keyframes */}
          {type === "warm" &&
            BUBBLE_SPECS.map((b, idx) => (
              <circle
                key={idx}
                cx={x + w * b.xFrac}
                cy={y + h * b.yFrac}
                r={Math.max(0.8, w * b.rFrac)}
                fill="#ffffff"
                className={b.cls}
                style={{
                  animationDuration: b.dur,
                  animationDelay: b.delay,
                }}
              />
            ))}
        </g>
      )}
    </g>
  );
});
