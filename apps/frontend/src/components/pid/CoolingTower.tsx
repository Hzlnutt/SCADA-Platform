import React, { useId } from "react";

interface CoolingTowerProps {
  x?: number;
  y?: number;
  size?: number;
  on?: boolean;
}

const CoolingTower: React.FC<CoolingTowerProps> = React.memo(({
  x = 0,
  y = 0,
  size = 100,
  on = false,
}) => {
  const uid = useId().replace(/:/g, "_");
  const s = (v: number) => (v / 100) * size;

  const gPipe = `ct_pipe_${uid}`;
  const gHub = `ct_hub_${uid}`;
  const clipId = `ct_fanClip_${uid}`;

  return (
    <g transform={`translate(${x}, ${y})`}>
      <defs>
        <linearGradient id={gPipe} x1="0" y1="0" x2="1" y2="0" gradientUnits="objectBoundingBox">
          <stop offset="0%" stopColor="#5a5b5c" />
          <stop offset="2%" stopColor="#5a5b5c" />
          <stop offset="15%" stopColor="#909090" />
          <stop offset="48%" stopColor="#e8e8e8" />
          <stop offset="82%" stopColor="#b0b0b0" />
          <stop offset="100%" stopColor="#6a6a6a" />
        </linearGradient>

        <linearGradient id={gHub} x1="0" y1="0" x2="1" y2="0" gradientUnits="objectBoundingBox">
          <stop offset="0%" stopColor="#4a4b4c" />
          <stop offset="18%" stopColor="#888888" />
          <stop offset="50%" stopColor="#dedede" />
          <stop offset="82%" stopColor="#a0a0a0" />
          <stop offset="100%" stopColor="#505050" />
        </linearGradient>

        <clipPath id={clipId}>
          <rect x={s(20)} y={s(20)} width={s(60)} height={s(60)} rx={s(4)} />
        </clipPath>
      </defs>

      {/* Main Body */}
      <rect x={s(20)} y={s(20)} width={s(60)} height={s(60)} fill={`url(#${gPipe})`} rx={s(4)} />

      {/* Outline dengan CSS stroke pulse mulus saat ON */}
      <rect
        x={s(20)}
        y={s(20)}
        width={s(60)}
        height={s(60)}
        fill="none"
        stroke="#3a3b3c"
        strokeWidth={s(2)}
        rx={s(4)}
        className={on ? "pid-stroke-pulse" : undefined}
      />

      {/* Vertical Ribs */}
      <rect x={s(26)} y={s(20)} width={s(2)} height={s(60)} fill="#3a3b3c" opacity={0.4} />
      <rect x={s(34)} y={s(20)} width={s(2)} height={s(60)} fill="#3a3b3c" opacity={0.4} />
      <rect x={s(64)} y={s(20)} width={s(2)} height={s(60)} fill="#3a3b3c" opacity={0.4} />
      <rect x={s(72)} y={s(20)} width={s(2)} height={s(60)} fill="#3a3b3c" opacity={0.4} />

      {/* Fan realistis di tengah — diterjemahkan ke pusat (50, 50) agar rotasi CSS di (0,0) 100% stabil di GPU */}
      <g clipPath={`url(#${clipId})`}>
        <circle cx={s(50)} cy={s(50)} r={s(18)} fill={`url(#${gHub})`} />
        <circle cx={s(50)} cy={s(50)} r={s(18)} fill="none" stroke="#2a2b2c" strokeWidth={s(1.5)} opacity={0.6} />

        <g transform={`translate(${s(50)}, ${s(50)})`}>
          <g className={on ? "pid-spin-smooth" : undefined}>
            {[0, 90, 180, 270].map((deg) => (
              <g key={deg} transform={`rotate(${deg})`}>
                <path
                  d={`M0,0 L${s(-6)},${s(-16)} Q0,${s(-22)} ${s(6)},${s(-16)} Z`}
                  fill="#3a3b3c"
                  opacity={0.9}
                />
              </g>
            ))}

            <circle cx={0} cy={0} r={s(7)} fill="#1f2937" />
            <circle cx={0} cy={0} r={s(4)} fill={`url(#${gHub})`} />
            <circle cx={0} cy={0} r={s(2)} fill="#e5e7eb" />
          </g>
        </g>
      </g>

      {/* Highlight & Shadow */}
      <rect x={s(26)} y={s(22)} width={s(6)} height={s(56)} fill="#ffffff" opacity={0.08} rx={s(2)} />
      <rect x={s(68)} y={s(22)} width={s(6)} height={s(56)} fill="#000000" opacity={0.06} rx={s(2)} />
    </g>
  );
});

export default CoolingTower;
