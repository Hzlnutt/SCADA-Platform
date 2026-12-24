import React, { useId } from "react";

interface TankFrameProps {
  x: number;
  y: number;
  w: number;
  h: number;
  label?: string;
  strokeColor?: string;
  fillColor?: string;
  borderWidth?: number;
}

/**
 * Tank frame / bingkai tank dengan 3D shadow effect.
 * Memoized + stable useId() agar filter drop-shadow tidak pernah di-rebuild saat polling live.
 */
export const TankFrame = React.memo(function TankFrame({
  x,
  y,
  w,
  h,
  label = "",
  strokeColor = "#888888",
  borderWidth,
}: TankFrameProps) {
  const uid = useId().replace(/:/g, "_");
  const bw = borderWidth || Math.max(4, Math.min(12, w * 0.08));
  const br = Math.max(6, Math.min(20, w * 0.12));
  const filterId = `tank_shadow_${uid}`;
  const cx = x + w / 2;

  return (
    <g>
      <defs>
        <filter id={filterId} x="-25%" y="-25%" width="150%" height="150%">
          <feDropShadow dx="2" dy="2" stdDeviation="3" floodOpacity="0.4" />
        </filter>
      </defs>

      <rect
        x={x}
        y={y}
        width={w}
        height={h}
        rx={br}
        ry={br}
        fill="none"
        stroke={strokeColor}
        strokeWidth={bw}
        filter={`url(#${filterId})`}
      />

      {label && (
        <text
          x={cx}
          y={y + h + 16}
          textAnchor="middle"
          fontFamily="sans-serif"
          fontSize={Math.max(9, Math.min(14, w * 0.15))}
          fill="#999999"
        >
          {label}
        </text>
      )}
    </g>
  );
});
