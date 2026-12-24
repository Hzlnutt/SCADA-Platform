import React, { useId } from "react";

interface PumpMotorProps {
  x?: number;
  y?: number;
  size?: number;
  on?: boolean;
}

const PumpMotor: React.FC<PumpMotorProps> = React.memo(({
  x = 0,
  y = 0,
  size = 100,
  on = false,
}) => {
  const uid = useId().replace(/:/g, "_");
  const s = (v: number) => (v / 100) * size;

  const gPipe = `pm_pipe_${uid}`;
  const gFlange = `pm_flange_${uid}`;
  const gHub = `pm_hub_${uid}`;
  const strokeCls = on ? "pid-stroke-pulse" : undefined;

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

        <linearGradient id={gFlange} x1="0" y1="0" x2="0" y2="1" gradientUnits="objectBoundingBox">
          <stop offset="0%" stopColor="#4a4b4c" />
          <stop offset="15%" stopColor="#787878" />
          <stop offset="50%" stopColor="#c8c8c8" />
          <stop offset="82%" stopColor="#909090" />
          <stop offset="100%" stopColor="#505050" />
        </linearGradient>

        <linearGradient id={gHub} x1="0" y1="0" x2="1" y2="0" gradientUnits="objectBoundingBox">
          <stop offset="0%" stopColor="#4a4b4c" />
          <stop offset="18%" stopColor="#888888" />
          <stop offset="50%" stopColor="#dedede" />
          <stop offset="82%" stopColor="#a0a0a0" />
          <stop offset="100%" stopColor="#505050" />
        </linearGradient>
      </defs>

      {/* Base Bottom */}
      <path
        d={`M${s(25)},${s(85)} L${s(35)},${s(95)} L${s(65)},${s(95)} L${s(75)},${s(85)} Z`}
        fill={`url(#${gFlange})`}
      />
      <path
        d={`M${s(25)},${s(85)} L${s(35)},${s(95)} L${s(65)},${s(95)} L${s(75)},${s(85)} Z`}
        fill="none"
        stroke="#3a3b3c"
        strokeWidth={s(2)}
        opacity={0.5}
        className={strokeCls}
      />

      {/* Body Utama */}
      <rect x={s(25)} y={s(30)} width={s(50)} height={s(55)} fill={`url(#${gPipe})`} />

      {/* Outline Terluar Body */}
      <rect
        x={s(25)}
        y={s(30)}
        width={s(50)}
        height={s(55)}
        fill="none"
        stroke="#3a3b3c"
        strokeWidth={s(2)}
        className={strokeCls}
      />

      {/* Sirip Pendingin */}
      {[27, 29, 31, 33, 35].map((xPos) => (
        <rect key={`l-${xPos}`} x={s(xPos)} y={s(32)} width={s(1.5)} height={s(51)} fill="#3a3b3c" />
      ))}
      {[65, 67, 69, 71, 73].map((xPos) => (
        <rect key={`r-${xPos}`} x={s(xPos)} y={s(32)} width={s(1.5)} height={s(51)} fill="#3a3b3c" />
      ))}

      {/* Flange Atas */}
      <rect x={s(22)} y={s(26)} width={s(56)} height={s(5)} fill={`url(#${gFlange})`} rx={s(1)} />
      <rect x={s(22)} y={s(26)} width={s(56)} height={s(2.5)} fill="#ffffff" opacity={0.15} rx={s(1)} />
      <rect
        x={s(22)}
        y={s(26)}
        width={s(56)}
        height={s(5)}
        fill="none"
        stroke="#3a3b3c"
        strokeWidth={s(2)}
        rx={s(1)}
        className={strokeCls}
      />

      {/* Shaft Atas */}
      <rect x={s(42)} y={s(10)} width={s(16)} height={s(16)} fill={`url(#${gPipe})`} rx={s(1)} />
      <rect x={s(42)} y={s(10)} width={s(16)} height={s(8)} fill="#ffffff" opacity={0.1} rx={s(1)} />
      <line x1={s(42)} y1={s(18)} x2={s(58)} y2={s(18)} stroke="#3a3b3c" strokeWidth={s(0.5)} />
      <rect
        x={s(42)}
        y={s(10)}
        width={s(16)}
        height={s(16)}
        fill="none"
        stroke="#3a3b3c"
        strokeWidth={s(1)}
        rx={s(1)}
        className={strokeCls}
      />

      {/* Rotor Motor di tengah — diterjemahkan ke pusat (50, 57) agar rotasi CSS di (0,0) GPU-composited & mulus */}
      <g transform={`translate(${s(50)}, ${s(57)})`}>
        <g className={on ? "pid-spin-smooth" : undefined}>
          <circle cx={0} cy={0} r={s(18)} fill={`url(#${gHub})`} />

          {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => (
            <circle
              key={deg}
              cx={s(16 * Math.cos((deg * Math.PI) / 180))}
              cy={s(16 * Math.sin((deg * Math.PI) / 180))}
              r={s(1.5)}
              fill="#1f2937"
            />
          ))}

          <circle cx={0} cy={0} r={s(10)} fill="#1f2937" />

          {[0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330].map((deg) => (
            <rect
              key={deg}
              x={s(8 * Math.cos((deg * Math.PI) / 180) - 1)}
              y={s(8 * Math.sin((deg * Math.PI) / 180) - 4)}
              width={s(2)}
              height={s(8)}
              fill="#a0a0a0"
              transform={`rotate(${deg + 90}, ${s(8 * Math.cos((deg * Math.PI) / 180))}, ${s(8 * Math.sin((deg * Math.PI) / 180))})`}
            />
          ))}

          <circle cx={0} cy={0} r={s(4)} fill="#c8c8c8" />
          <circle cx={0} cy={0} r={s(2)} fill="#3a3b3c" />
        </g>
      </g>

      {/* Highlight & Shadow */}
      <rect x={s(36)} y={s(32)} width={s(6)} height={s(51)} fill="#ffffff" opacity={0.08} />
      <path
        d={`M${s(25)},${s(85)} L${s(27)},${s(88)} L${s(73)},${s(88)} L${s(75)},${s(85)} Z`}
        fill="#0a0a0a"
        opacity={0.45}
      />
    </g>
  );
});

export default PumpMotor;
