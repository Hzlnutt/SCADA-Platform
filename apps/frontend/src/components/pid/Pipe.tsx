import React from "react";

/* ═══════════════════════════════════════════════════════════════════════════
   PIPE HORIZONTAL & VERTIKAL
   Support: cold water (cyan), warm water (RED #E00000), return water (RED half opacity)
   Uses smooth CSS stroke-dashoffset animation (zero SMIL pattern stutter) + React.memo
═══════════════════════════════════════════════════════════════════════════ */

interface PipeHProps {
  x: number;
  y: number;
  w: number;
  h: number;
  on?: boolean;
  dir?: "right" | "left";
  type?: "cold" | "warm" | "return";
}

interface PipeVProps {
  x: number;
  y: number;
  w: number;
  h: number;
  on?: boolean;
  dir?: "down" | "up";
  type?: "cold" | "warm" | "return";
}

export const PipeH = React.memo(function PipeH({
  x,
  y,
  w,
  h,
  on = false,
  dir = "right",
  type = "cold",
}: PipeHProps) {
  const edgeH = Math.max(1.5, h * 0.09);
  const shadowH = Math.max(2, h * 0.14);
  const specY = y + h * 0.33;
  const specH = h * 0.26;
  const flowPad = Math.max(1, h * 0.1);
  const flowH = Math.max(1, h - flowPad * 2);

  const isRed = type === "warm" || type === "return";
  const flowBaseColor = isRed ? "#E00000" : "#0077AA";
  const flowDashColor = isRed ? "#E00000" : "#00CCFF";
  const baseOpacity = type === "return" ? 0.09 : 0.18;
  const dashOpacity = type === "cold" ? 0.55 : type === "warm" ? 0.65 : 0.35;
  const cy = y + h / 2;

  return (
    <g>
      {/* Shadow bawah */}
      <rect x={x} y={y + h} width={w} height={shadowH} fill="#0a0a0a" opacity={0.45} />

      {/* Body metalik */}
      <rect x={x} y={y} width={w} height={h} fill="url(#pipe-grad-h)" />

      {/* Edge atas */}
      <rect x={x} y={y} width={w} height={edgeH} fill="#3a3b3c" />

      {/* Spekuler */}
      <rect x={x} y={specY} width={w} height={specH} fill="white" opacity={0.07} />

      {/* Smooth CSS-animated flow layer (only active when on=true) */}
      {on && (
        <g>
          <rect x={x} y={y} width={w} height={h} fill={flowBaseColor} opacity={baseOpacity} />
          <line
            x1={x}
            y1={cy}
            x2={x + w}
            y2={cy}
            stroke={flowDashColor}
            strokeWidth={flowH}
            strokeOpacity={dashOpacity}
            strokeDasharray="14 16"
            className={dir === "left" ? "pid-flow-rev" : "pid-flow-fwd"}
          />
          <rect x={x} y={y + h * 0.2} width={w} height={h * 0.32} fill="white" opacity={0.09} />
          <rect x={x} y={y + h * 0.75} width={w} height={h * 0.28} fill="#001a2e" opacity={0.28} />
        </g>
      )}
    </g>
  );
});

export const PipeV = React.memo(function PipeV({
  x,
  y,
  w,
  h,
  on = false,
  dir = "down",
  type = "cold",
}: PipeVProps) {
  const edgeW = Math.max(1.5, w * 0.09);
  const shadowW = Math.max(2, w * 0.14);
  const specX = x + w * 0.33;
  const specW = w * 0.26;
  const flowPad = Math.max(1, w * 0.1);
  const flowW = Math.max(1, w - flowPad * 2);

  const isRed = type === "warm" || type === "return";
  const flowBaseColor = isRed ? "#E00000" : "#0077AA";
  const flowDashColor = isRed ? "#E00000" : "#00CCFF";
  const baseOpacity = type === "return" ? 0.09 : 0.18;
  const dashOpacity = type === "cold" ? 0.55 : type === "warm" ? 0.65 : 0.35;
  const cx = x + w / 2;

  return (
    <g>
      {/* Shadow kanan */}
      <rect x={x + w} y={y} width={shadowW} height={h} fill="#0a0a0a" opacity={0.45} />

      {/* Body metalik */}
      <rect x={x} y={y} width={w} height={h} fill="url(#pipe-grad-v)" />

      {/* Edge kiri */}
      <rect x={x} y={y} width={edgeW} height={h} fill="#3a3b3c" />

      {/* Spekuler */}
      <rect x={specX} y={y} width={specW} height={h} fill="white" opacity={0.07} />

      {/* Smooth CSS-animated flow layer (only active when on=true) */}
      {on && (
        <g>
          <rect x={x} y={y} width={w} height={h} fill={flowBaseColor} opacity={baseOpacity} />
          <line
            x1={cx}
            y1={y}
            x2={cx}
            y2={y + h}
            stroke={flowDashColor}
            strokeWidth={flowW}
            strokeOpacity={dashOpacity}
            strokeDasharray="14 16"
            className={dir === "up" ? "pid-flow-rev" : "pid-flow-fwd"}
          />
          <rect x={x + w * 0.2} y={y} width={w * 0.32} height={h} fill="white" opacity={0.09} />
          <rect x={x + w * 0.75} y={y} width={w * 0.28} height={h} fill="#001a2e" opacity={0.28} />
        </g>
      )}
    </g>
  );
});
