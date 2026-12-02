import { useMemo, useState } from "react";

export interface FloorPlanSensorDevice {
  deviceId: string;
  shortLocation: string;
  fullLocation: string;
  sensorTag: string;
  nmBaris?: string;
  noRaking?: number | null;
  noComp?: number | null;
  suhu: number | null;
  humi: number | null;
  baterai: number | null;
  isOnline: boolean;
  status: "normal" | "warning" | "critical" | "offline";
}

interface Warehouse7FloorPlanProps {
  devices: FloorPlanSensorDevice[];
  isDark: boolean;
  selectedDeviceId: string | null;
  onSelectDevice: (deviceId: string | null) => void;
  hvacState: "running" | "standby" | "offline";
  minTemp: number;
  maxTemp: number;
  language: "id" | "en";
}

interface ReferencePoint {
  num: number;
  x: number;
  y: number;
  zone: string;
}

/**
 * 14 Reference / Temperature Mapping Points faithfully positioned
 * according to the Warehouse 7 (WH-7) architectural floor plan.
 */
const WH7_REFERENCE_POINTS: ReferencePoint[] = [
  { num: 1, x: 744, y: 120, zone: "Rak Atas — Timur Utara" },
  { num: 2, x: 744, y: 150, zone: "Rak Atas — Timur Selatan" },
  { num: 3, x: 706, y: 135, zone: "Rak Atas — Sisi Timur Dalam" },
  { num: 4, x: 618, y: 112, zone: "Rak Atas — Tengah Timur" },
  { num: 5, x: 465, y: 184, zone: "Lorong Tengah — Jalur Ducting" },
  { num: 6, x: 88, y: 116, zone: "Rak Atas — Sudut Barat Laut" },
  { num: 7, x: 834, y: 206, zone: "Rak Tengah — Timur Utara" },
  { num: 8, x: 834, y: 238, zone: "Rak Tengah — Timur Selatan" },
  { num: 9, x: 786, y: 206, zone: "Rak Tengah — Timur Dalam Utara" },
  { num: 10, x: 786, y: 238, zone: "Rak Tengah — Timur Dalam Selatan" },
  { num: 11, x: 830, y: 304, zone: "Rak Bawah — Sudut Tenggara" },
  { num: 12, x: 652, y: 294, zone: "Rak Bawah — Tengah Timur" },
  { num: 13, x: 480, y: 294, zone: "Rak Bawah — Tengah" },
  { num: 14, x: 88, y: 306, zone: "Rak Bawah — Sudut Barat Daya" }
];

function parseRowAndRack(dev: FloorPlanSensorDevice): {
  rowKey: string;
  rackNum: number | null;
} {
  if (dev.nmBaris || (dev.noRaking !== undefined && dev.noRaking !== null)) {
    return {
      rowKey: String(dev.nmBaris || "").trim().toLowerCase(),
      rackNum:
        dev.noRaking !== undefined && dev.noRaking !== null && Number.isFinite(Number(dev.noRaking))
          ? Number(dev.noRaking)
          : null
    };
  }
  const combined = `${dev.shortLocation || ""} ${dev.fullLocation || ""}`;
  const shortMatch = /^([a-z]+)[-\s_]+(\d+)/i.exec(dev.shortLocation.trim());
  if (shortMatch) {
    return {
      rowKey: shortMatch[1].toLowerCase(),
      rackNum: Number(shortMatch[2])
    };
  }
  const fullBaris = /baris\s+([a-z0-9]+)/i.exec(combined)?.[1]?.toLowerCase() || "";
  const fullRak = /rak\s+(\d+)/i.exec(combined)?.[1];
  return {
    rowKey: fullBaris,
    rackNum: fullRak ? Number(fullRak) : null
  };
}

/**
 * Automatically maps live WH-7 sensors onto the SVG floor plan (viewBox 1000 x 365)
 * using row (Baris) & rack number (Rak), with deterministic anti-overlap placement.
 */
function computeSensorPositions(devices: FloorPlanSensorDevice[]) {
  const placed: Array<{
    device: FloorPlanSensorDevice;
    pinX: number;
    pinY: number;
    cardX: number;
    cardY: number;
  }> = [];

  const total = devices.length;
  devices.forEach((dev, idx) => {
    const { rowKey, rackNum } = parseRowAndRack(dev);

    // Map Baris to one of the 3 main rack bands:
    // Top double rack (y ~ 135), Middle double rack (y ~ 222), Bottom single rack (y ~ 305)
    let pinY = 135;
    let minX = 115;
    let maxX = 720;

    if (/^(ab|b|ba|bb|2|tengah|mid)/i.test(rowKey)) {
      pinY = 222;
      minX = 115;
      maxX = 805;
    } else if (/^(ac|c|ca|cb|3|bawah|bot)/i.test(rowKey)) {
      pinY = 304;
      minX = 115;
      maxX = 805;
    } else if (/^(aa|a|1|atas|top)/i.test(rowKey)) {
      pinY = 135;
      minX = 115;
      maxX = 725;
    } else {
      // Fallback distribution across the 3 racks
      const band = idx % 3;
      pinY = band === 0 ? 135 : band === 1 ? 222 : 304;
    }

    // Interpolate rack number (WH-7 aisles typically span Rak 01 .. Rak 40)
    let pinX: number;
    if (rackNum !== null && rackNum > 0) {
      const ratio = Math.max(0.05, Math.min(0.95, (rackNum - 1) / 39));
      pinX = Math.round(minX + ratio * (maxX - minX));
    } else {
      const frac = total <= 1 ? 0.5 : (idx + 0.5) / total;
      pinX = Math.round(minX + frac * (maxX - minX));
    }

    // Anti-overlap nudge if another live sensor is very close
    for (const prev of placed) {
      if (Math.abs(prev.pinX - pinX) < 120 && Math.abs(prev.pinY - pinY) < 42) {
        pinY = pinY < 200 ? pinY + 34 : pinY - 34;
      }
    }

    // Callout card placement (126 x 56 SVG units) clamped nicely inside the warehouse viewBox
    const cardW = 128;
    const cardH = 56;
    let cardX = Math.max(82, Math.min(846 - cardW, pinX - cardW / 2));
    // Place callout slightly below top rack or above middle/bottom rack so ducts stay clean
    let cardY = pinY <= 155 ? pinY + 14 : pinY - cardH - 14;
    cardY = Math.max(84, Math.min(330 - cardH, cardY));

    // Avoid overlapping other callout cards
    for (const prev of placed) {
      if (Math.abs(prev.cardX - cardX) < cardW + 8 && Math.abs(prev.cardY - cardY) < cardH + 6) {
        if (cardX + cardW + 14 < 846) {
          cardX = prev.cardX + cardW + 10;
        } else {
          cardY = Math.max(84, prev.cardY - cardH - 8);
        }
      }
    }

    placed.push({ device: dev, pinX, pinY, cardX, cardY });
  });

  return placed;
}

export default function Warehouse7FloorPlan({
  devices,
  isDark,
  selectedDeviceId,
  onSelectDevice,
  hvacState,
  minTemp,
  maxTemp,
  language
}: Warehouse7FloorPlanProps) {
  const [hoveredRef, setHoveredRef] = useState<ReferencePoint | null>(null);

  const sensorPins = useMemo(() => computeSensorPositions(devices), [devices]);

  // Palette tuned to Widatra EMS Light & Dark themes
  const palette = isDark
    ? {
        canvasBg: "#0b1324",
        floorBg: "#111c33",
        stagingBg: "#0f192e",
        wallStroke: "#334155",
        rackFill: "#1e293b",
        rackStroke: "#3b5275",
        rackBayLine: "#283955",
        crossAisleFill: "rgba(16, 185, 129, 0.14)",
        crossAisleStroke: "rgba(52, 211, 153, 0.45)",
        ductFill: "#1e3a5f",
        ductStroke: "#38bdf8",
        ahuFill: "#162a47",
        ahuStroke: "#38bdf8",
        textPrimary: "#e2e8f0",
        textMuted: "#94a3b8",
        refFill: "rgba(244, 63, 94, 0.2)",
        refStroke: "#fb7185",
        refText: "#fda4af",
        cardBg: "rgba(15, 23, 42, 0.94)",
        cardText: "#f8fafc",
        cardSub: "#94a3b8",
        dockBg: "#13203a",
        dockStroke: "#334155"
      }
    : {
        canvasBg: "#f4f9ff",
        floorBg: "#ffffff",
        stagingBg: "#f8fbff",
        wallStroke: "#8cb8e8",
        rackFill: "#eaf3fc",
        rackStroke: "#93bde8",
        rackBayLine: "#c4ddf7",
        crossAisleFill: "rgba(16, 185, 129, 0.12)",
        crossAisleStroke: "rgba(16, 185, 129, 0.45)",
        ductFill: "#d9ecff",
        ductStroke: "#1f6fb5",
        ahuFill: "#e8f3ff",
        ahuStroke: "#1f6fb5",
        textPrimary: "#002b5c",
        textMuted: "#47729f",
        refFill: "rgba(225, 29, 72, 0.12)",
        refStroke: "#e11d48",
        refText: "#be123c",
        cardBg: "rgba(255, 255, 255, 0.97)",
        cardText: "#002b5c",
        cardSub: "#47729f",
        dockBg: "#eef6ff",
        dockStroke: "#9ec5ed"
      };

  const ahuDotColor =
    hvacState === "running" ? "#10b981" : hvacState === "standby" ? "#f59e0b" : "#ef4444";

  const renderRackSegment = (
    key: string,
    x: number,
    y: number,
    width: number,
    height: number,
    bays: number,
    doubleRow: boolean
  ) => {
    const bayW = width / bays;
    const lines = [];
    for (let i = 1; i < bays; i++) {
      lines.push(
        <line
          key={`${key}-v-${i}`}
          x1={x + i * bayW}
          y1={y}
          x2={x + i * bayW}
          y2={y + height}
          stroke={palette.rackBayLine}
          strokeWidth="0.9"
        />
      );
    }
    return (
      <g key={key}>
        <rect
          x={x}
          y={y}
          width={width}
          height={height}
          rx="3"
          fill={palette.rackFill}
          stroke={palette.rackStroke}
          strokeWidth="1.2"
        />
        {doubleRow && (
          <line
            x1={x}
            y1={y + height / 2}
            x2={x + width}
            y2={y + height / 2}
            stroke={palette.rackStroke}
            strokeWidth="1"
            strokeDasharray="3 2"
          />
        )}
        {lines}
      </g>
    );
  };

  return (
    <div className="rounded-xl border border-[#acd3ff] dark:border-slate-800 bg-white dark:bg-slate-950 shadow-sm flex flex-col h-full overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3 border-b border-[#acd3ff]/50 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-[#f8fbff] dark:bg-slate-900/50">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="w-7 h-7 rounded-lg bg-[#1f6fb5]/12 text-[#1f6fb5] dark:text-sky-400 border border-[#acd3ff] dark:border-sky-800/50 flex items-center justify-center shrink-0">
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.1">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M9 20l-5.447-2.724A1 1 0 013 16.382V5.618a1 1 0 011.447-.894L9 7m0 13l6-3m-6 3V7m6 10l4.553 2.276A1 1 0 0021 18.382V7.618a1 1 0 00-.553-.894L15 4m0 13V4m0 0L9 7"
              />
            </svg>
          </span>
          <div className="min-w-0">
            <h3 className="text-xs sm:text-sm font-extrabold text-[#002b5c] dark:text-slate-100 truncate">
              {language === "en"
                ? "Warehouse 7 Layout & Temperature Monitoring Points"
                : "Layout Warehouse 7 & Titik Monitoring Temperatur"}
            </h3>
            <p className="text-[11px] font-medium text-[#47729f] dark:text-slate-400 truncate">
              {language === "en"
                ? "6 AHU Units (8,000 CFM · ESP 200 Pa) • 14 Reference Points • Live Sensor Mapping"
                : "6 Unit AHU (8.000 CFM · ESP 200 Pa) • 14 Titik Acuan • Pemetaan Sensor Real-Time"}
            </p>
          </div>
        </div>

        {/* Compact Legend Pills */}
        <div className="flex flex-wrap items-center gap-2 text-[10px] font-bold">
          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
            {language === "en" ? "Live Sensor" : "Sensor Aktif"} ({devices.length})
          </span>
          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-rose-500/10 text-rose-700 dark:text-rose-300 border border-rose-500/25">
            <span className="w-2 h-2 rounded-full border border-rose-500 bg-rose-500/25" />
            {language === "en" ? "14 Ref. Points" : "14 Titik Acuan"}
          </span>
          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[#1f6fb5]/10 text-[#1f6fb5] dark:text-sky-300 border border-[#acd3ff] dark:border-sky-800/60">
            <span className="w-2 h-2 rounded-sm" style={{ backgroundColor: ahuDotColor }} />
            6 AHU
          </span>
        </div>
      </div>

      {/* Floor Plan Canvas (Responsive Horizontal Scroll Container per SCADA rules) */}
      <div className="p-3 sm:p-4 flex-1 flex flex-col justify-center">
        <div className="overflow-x-auto scrollbar-thin rounded-xl border border-[#acd3ff]/60 dark:border-slate-800/90" style={{ backgroundColor: palette.canvasBg }}>
          <div className="min-w-[740px] relative select-none">
            <svg
              viewBox="0 0 1000 370"
              className="w-full h-auto block"
              role="img"
              aria-label="Denah Tata Letak Gudang Warehouse 7 (WH-7)"
            >
              <defs>
                {/* Hazard stripe pattern for loading dock edge */}
                <pattern id="wh7-dock-hazard" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                  <rect width="5" height="10" fill={isDark ? "#f59e0b" : "#eab308"} opacity="0.55" />
                  <rect x="5" width="5" height="10" fill={isDark ? "#1e293b" : "#334155"} opacity="0.45" />
                </pattern>
                <filter id="wh7-card-shadow" x="-12%" y="-12%" width="124%" height="130%">
                  <feDropShadow dx="0" dy="2" stdDeviation="2.5" floodColor={isDark ? "#000000" : "#002b5c"} floodOpacity={isDark ? "0.55" : "0.14"} />
                </filter>
              </defs>

              {/* Subtle architectural dot grid */}
              <g opacity={isDark ? "0.18" : "0.35"}>
                {Array.from({ length: 20 }, (_, i) => (
                  <line
                    key={`gx-${i}`}
                    x1={i * 50}
                    y1={0}
                    x2={i * 50}
                    y2={370}
                    stroke={palette.wallStroke}
                    strokeWidth="0.4"
                  />
                ))}
                {Array.from({ length: 8 }, (_, j) => (
                  <line
                    key={`gy-${j}`}
                    x1={0}
                    y1={j * 50}
                    x2={1000}
                    y2={j * 50}
                    stroke={palette.wallStroke}
                    strokeWidth="0.4"
                  />
                ))}
              </g>

              {/* Compass North indicator */}
              <g transform="translate(26, 26)">
                <circle cx="0" cy="0" r="14" fill={palette.floorBg} stroke={palette.wallStroke} strokeWidth="1" />
                <polygon points="0,-9 4,3 0,0 -4,3" fill={palette.ductStroke} />
                <text x="0" y="10.5" textAnchor="middle" fontSize="7" fontWeight="800" fill={palette.textPrimary}>
                  N
                </text>
              </g>

              {/* ═══════════ MAIN BUILDING ENCLOSURE (WH-7 + RIGHT STAGING/CHARGING WING) ═══════════ */}
              {/* Main Storage Hall */}
              <rect
                x="72"
                y="76"
                width="780"
                height="262"
                rx="6"
                fill={palette.floorBg}
                stroke={palette.wallStroke}
                strokeWidth="2"
              />

              {/* Right Wing: Staging + Charging Area + Docks */}
              <path
                d="M 852 76 L 916 76 L 916 62 L 986 62 L 986 346 L 948 346 L 948 250 L 926 250 L 926 346 L 888 346 L 888 250 L 852 250 Z"
                fill={palette.stagingBg}
                stroke={palette.wallStroke}
                strokeWidth="1.8"
              />

              {/* Charging Area Box (Top Right, matching Image 3) */}
              <rect
                x="916"
                y="62"
                width="70"
                height="24"
                rx="3"
                fill={isDark ? "rgba(14, 165, 233, 0.14)" : "#e0f2fe"}
                stroke={palette.ductStroke}
                strokeWidth="1"
              />
              <text x="951" y="77" textAnchor="middle" fontSize="7" fontWeight="800" fill={palette.textPrimary}>
                CHARGING AREA
              </text>

              {/* Staging Area & Stairs (UP) */}
              <rect
                x="858"
                y="124"
                width="54"
                height="50"
                rx="3"
                fill="none"
                stroke={palette.wallStroke}
                strokeWidth="1"
                strokeDasharray="3 2"
              />
              <text x="885" y="146" textAnchor="middle" fontSize="6.5" fontWeight="700" fill={palette.textMuted}>
                STAGING
              </text>
              <text x="885" y="156" textAnchor="middle" fontSize="6.5" fontWeight="700" fill={palette.textMuted}>
                AREA
              </text>
              {/* UP Stair icon */}
              <circle cx="852" cy="186" r="5" fill={palette.floorBg} stroke={palette.textMuted} strokeWidth="1" />
              <text x="852" y="188.5" textAnchor="middle" fontSize="5.5" fontWeight="800" fill={palette.textPrimary}>
                ↑
              </text>
              <text x="852" y="198" textAnchor="middle" fontSize="6" fontWeight="800" fill={palette.textMuted}>
                UP
              </text>
              {/* Elevator / Utility block on far right */}
              <rect x="936" y="148" width="16" height="28" rx="2" fill={palette.rackStroke} opacity="0.55" />

              {/* Two Loading / Dispatch Dock Bays at Bottom-Right */}
              <rect x="888" y="338" width="38" height="8" fill="url(#wh7-dock-hazard)" />
              <rect x="948" y="338" width="38" height="8" fill="url(#wh7-dock-hazard)" />
              <text x="907" y="318" textAnchor="middle" fontSize="6.5" fontWeight="800" fill={palette.textMuted}>
                LOADING
              </text>
              <text x="907" y="328" textAnchor="middle" fontSize="6" fontWeight="700" fill={palette.textMuted}>
                DOCK 1
              </text>
              <text x="967" y="318" textAnchor="middle" fontSize="6.5" fontWeight="800" fill={palette.textMuted}>
                DISPATCH
              </text>
              <text x="967" y="328" textAnchor="middle" fontSize="6" fontWeight="700" fill={palette.textMuted}>
                DOCK 2
              </text>

              {/* Emergency Exits (Top-Right & Bottom-Left per Image 3) */}
              <g transform="translate(758, 79)">
                <rect x="0" y="0" width="58" height="13" rx="2.5" fill={isDark ? "rgba(225,29,72,0.22)" : "#ffe4e6"} stroke="#f43f5e" strokeWidth="0.8" />
                <text x="29" y="9" textAnchor="middle" fontSize="6.5" fontWeight="800" fill="#e11d48">
                  EMERGENCY ↗
                </text>
              </g>
              <g transform="translate(76, 278)">
                <rect x="0" y="0" width="54" height="12" rx="2.5" fill={isDark ? "rgba(225,29,72,0.22)" : "#ffe4e6"} stroke="#f43f5e" strokeWidth="0.8" />
                <text x="27" y="8.5" textAnchor="middle" fontSize="6.2" fontWeight="800" fill="#e11d48">
                  EMERGENCY
                </text>
              </g>

              {/* ═══════════ 3 RACKING BLOCKS WITH GREEN CROSS-AISLE WALKWAYS (PER IMAGE 3) ═══════════ */}
              {/* Top Double-Row Rack Block (Row Aa / North) */}
              {renderRackSegment("r1-left", 78, 114, 210, 52, 8, true)}
              {renderRackSegment("r1-mid", 330, 114, 224, 52, 9, true)}
              {renderRackSegment("r1-right", 596, 114, 158, 52, 6, true)}

              {/* Middle Double-Row Rack Block */}
              {renderRackSegment("r2-left", 78, 200, 210, 54, 8, true)}
              {renderRackSegment("r2-mid", 330, 200, 224, 54, 9, true)}
              {renderRackSegment("r2-right", 596, 200, 246, 54, 9, true)}

              {/* Bottom Single-Row Rack Block */}
              {renderRackSegment("r3-left", 78, 294, 210, 30, 8, false)}
              {renderRackSegment("r3-mid", 330, 294, 224, 30, 9, false)}
              {renderRackSegment("r3-right", 596, 294, 246, 30, 9, false)}

              {/* Cross-Aisle Pedestrian / Forklift Walkways (Green corridors matching Image 3) */}
              {[300, 566].map((wx, i) => (
                <g key={`walkway-${i}`}>
                  <rect
                    x={wx}
                    y={108}
                    width="20"
                    height="64"
                    rx="3"
                    fill={palette.crossAisleFill}
                    stroke={palette.crossAisleStroke}
                    strokeWidth="0.9"
                  />
                  <rect
                    x={wx}
                    y={194}
                    width="20"
                    height="66"
                    rx="3"
                    fill={palette.crossAisleFill}
                    stroke={palette.crossAisleStroke}
                    strokeWidth="0.9"
                  />
                  <text x={wx + 10} y={142} textAnchor="middle" fontSize="8" fontWeight="800" fill="#10b981">
                    ↕
                  </text>
                  <text x={wx + 10} y={230} textAnchor="middle" fontSize="8" fontWeight="800" fill="#10b981">
                    ↕
                  </text>
                </g>
              ))}

              {/* ═══════════ 6 AHU UNITS & SUPPLY DUCTWORK (8000 CFM ESP 200 PA) ═══════════ */}
              {/* 3 West-Wall AHU Units (AHU-01, AHU-02, AHU-03) */}
              {[
                { id: "AHU-1", y: 84, ductY: 94 },
                { id: "AHU-2", y: 170, ductY: 180 },
                { id: "AHU-3", y: 256, ductY: 266 }
              ].map((ahu) => (
                <g key={ahu.id}>
                  {/* AHU Box */}
                  <rect
                    x="10"
                    y={ahu.y}
                    width="46"
                    height="26"
                    rx="4"
                    fill={palette.ahuFill}
                    stroke={palette.ahuStroke}
                    strokeWidth="1.4"
                  />
                  <circle cx="19" cy={ahu.y + 8} r="3" fill={ahuDotColor} />
                  <text x="37" y={ahu.y + 11} textAnchor="middle" fontSize="7.2" fontWeight="800" fill={palette.textPrimary}>
                    {ahu.id}
                  </text>
                  <text x="33" y={ahu.y + 21} textAnchor="middle" fontSize="5.5" fontWeight="700" fill={palette.textMuted}>
                    8000 CFM
                  </text>
                  {/* Supply Duct Left Half */}
                  <rect
                    x="56"
                    y={ahu.ductY}
                    width="402"
                    height="8"
                    rx="2"
                    fill={palette.ductFill}
                    stroke={palette.ductStroke}
                    strokeWidth="0.9"
                  />
                  {hvacState === "running" && (
                    <line
                      x1="62"
                      y1={ahu.ductY + 4}
                      x2="452"
                      y2={ahu.ductY + 4}
                      stroke={palette.ductStroke}
                      strokeWidth="1.4"
                      strokeDasharray="5 8"
                      opacity="0.7"
                    >
                      <animate attributeName="stroke-dashoffset" from="26" to="0" dur="1.8s" repeatCount="indefinite" />
                    </line>
                  )}
                  <text x="275" y={ahu.ductY + 15.5} textAnchor="middle" fontSize="6" fontWeight="700" fill={palette.textMuted}>
                    8000 CFM · ESP 200 Pa
                  </text>
                </g>
              ))}

              {/* 3 North-Center AHU Units (AHU-04, AHU-05, AHU-06) */}
              {[
                { id: "AHU-4", x: 454, ductX: 465, targetY: 266, rightEnd: 842 },
                { id: "AHU-5", x: 484, ductX: 495, targetY: 180, rightEnd: 842 },
                { id: "AHU-6", x: 514, ductX: 525, targetY: 94, rightEnd: 790 }
              ].map((ahu) => (
                <g key={ahu.id}>
                  {/* AHU Box */}
                  <rect
                    x={ahu.x}
                    y="12"
                    width="26"
                    height="44"
                    rx="4"
                    fill={palette.ahuFill}
                    stroke={palette.ahuStroke}
                    strokeWidth="1.4"
                  />
                  <circle cx={ahu.x + 13} cy="21" r="2.8" fill={ahuDotColor} />
                  <text x={ahu.x + 13} y="34" textAnchor="middle" fontSize="6.2" fontWeight="800" fill={palette.textPrimary}>
                    {ahu.id}
                  </text>
                  <text x={ahu.x + 13} y="46" textAnchor="middle" fontSize="5" fontWeight="700" fill={palette.textMuted}>
                    8K CFM
                  </text>
                  {/* Routed L-shaped Duct to Right Half */}
                  <path
                    d={`M ${ahu.ductX} 56 L ${ahu.ductX} ${ahu.targetY + 4} Q ${ahu.ductX} ${ahu.targetY + 4} ${ahu.ductX + 8} ${ahu.targetY + 4} L ${ahu.rightEnd} ${ahu.targetY + 4}`}
                    fill="none"
                    stroke={palette.ductStroke}
                    strokeWidth="7.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    opacity={isDark ? "0.45" : "0.28"}
                  />
                  <path
                    d={`M ${ahu.ductX} 56 L ${ahu.ductX} ${ahu.targetY + 4} L ${ahu.rightEnd} ${ahu.targetY + 4}`}
                    fill="none"
                    stroke={palette.ductStroke}
                    strokeWidth="1.2"
                    strokeDasharray={hvacState === "running" ? "5 7" : "none"}
                    opacity="0.85"
                  >
                    {hvacState === "running" && (
                      <animate attributeName="stroke-dashoffset" from="24" to="0" dur="1.8s" repeatCount="indefinite" />
                    )}
                  </path>
                  <text x="720" y={ahu.targetY + 15.5} textAnchor="middle" fontSize="6" fontWeight="700" fill={palette.textMuted}>
                    8000 CFM · ESP 200 Pa
                  </text>
                </g>
              ))}

              {/* Warehouse Watermark Label */}
              <text
                x="412"
                y="354"
                textAnchor="middle"
                fontSize="8.5"
                fontWeight="800"
                letterSpacing="1.6"
                fill={palette.textMuted}
                opacity="0.8"
              >
                WAREHOUSE 7 (WH-7) — FINISHED GOODS • SOP {minTemp}–{maxTemp} °C
              </text>

              {/* ═══════════ 14 REFERENCE MAPPING POINTS (PER IMAGE 3) ═══════════ */}
              {WH7_REFERENCE_POINTS.map((pt) => {
                const isHovered = hoveredRef?.num === pt.num;
                return (
                  <g
                    key={`ref-${pt.num}`}
                    className="cursor-pointer"
                    onMouseEnter={() => setHoveredRef(pt)}
                    onMouseLeave={() => setHoveredRef(null)}
                  >
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={isHovered ? 8.5 : 7}
                      fill={isHovered ? "#e11d48" : palette.refFill}
                      stroke={palette.refStroke}
                      strokeWidth={isHovered ? "1.6" : "1.1"}
                    />
                    <text
                      x={pt.x}
                      y={pt.y + 2.6}
                      textAnchor="middle"
                      fontSize="7"
                      fontWeight="800"
                      fill={isHovered ? "#ffffff" : palette.refText}
                    >
                      {pt.num}
                    </text>
                  </g>
                );
              })}

              {/* ═══════════ AUTO-MAPPED LIVE SENSOR PINS & CALLOUT CARDS ═══════════ */}
              {sensorPins.map(({ device, pinX, pinY, cardX, cardY }) => {
                const isSelected = selectedDeviceId === device.deviceId;
                const statusColor =
                  device.status === "critical"
                    ? "#e11d48"
                    : device.status === "warning"
                    ? "#d97706"
                    : device.status === "normal"
                    ? "#10b981"
                    : "#64748b";

                const cardCenterX = cardX + 64;
                const cardEdgeY = cardY > pinY ? cardY : cardY + 56;

                return (
                  <g
                    key={device.deviceId}
                    className="cursor-pointer"
                    onClick={() =>
                      onSelectDevice(selectedDeviceId === device.deviceId ? null : device.deviceId)
                    }
                  >
                    {/* Connector line between pin and callout card */}
                    <line
                      x1={pinX}
                      y1={pinY}
                      x2={cardCenterX}
                      y2={cardEdgeY}
                      stroke={statusColor}
                      strokeWidth={isSelected ? "2" : "1.4"}
                      strokeDasharray="3 2"
                      opacity="0.85"
                    />

                    {/* Pulsing Halo on Live Sensor Pin */}
                    {device.isOnline && (
                      <circle cx={pinX} cy={pinY} r="11" fill={statusColor} opacity="0.22">
                        <animate attributeName="r" values="7;14;7" dur="2.2s" repeatCount="indefinite" />
                        <animate attributeName="opacity" values="0.32;0.05;0.32" dur="2.2s" repeatCount="indefinite" />
                      </circle>
                    )}

                    {/* Pin Core */}
                    <circle
                      cx={pinX}
                      cy={pinY}
                      r={isSelected ? 7.5 : 6}
                      fill={statusColor}
                      stroke="#ffffff"
                      strokeWidth="2"
                    />

                    {/* Callout Card */}
                    <g filter="url(#wh7-card-shadow)">
                      <rect
                        x={cardX}
                        y={cardY}
                        width="128"
                        height="56"
                        rx="8"
                        fill={palette.cardBg}
                        stroke={isSelected ? "#1f6fb5" : statusColor}
                        strokeWidth={isSelected ? "2.2" : "1.4"}
                      />
                      {/* Top accent strip */}
                      <rect
                        x={cardX + 1}
                        y={cardY + 1}
                        width="126"
                        height="16"
                        rx="7"
                        fill={statusColor}
                        opacity={isDark ? "0.22" : "0.12"}
                      />
                      <circle cx={cardX + 11} cy={cardY + 9.5} r="3.2" fill={statusColor} />
                      <text
                        x={cardX + 18}
                        y={cardY + 12.5}
                        fontSize="8.5"
                        fontWeight="800"
                        fill={palette.cardText}
                      >
                        {device.shortLocation}
                        {device.sensorTag ? ` (${device.sensorTag})` : ""}
                      </text>

                      {/* Temperature */}
                      <text
                        x={cardX + 10}
                        y={cardY + 34}
                        fontSize="14.5"
                        fontWeight="900"
                        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                        fill={device.status === "critical" ? "#e11d48" : palette.cardText}
                      >
                        {device.suhu !== null ? `${device.suhu.toFixed(1).replace(".", ",")} °C` : "— °C"}
                      </text>

                      {/* Humidity & Battery sub-row */}
                      <text
                        x={cardX + 10}
                        y={cardY + 48}
                        fontSize="8"
                        fontWeight="700"
                        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                        fill={palette.cardSub}
                      >
                        {device.humi !== null
                          ? `${device.humi.toFixed(1).replace(".", ",")} %RH`
                          : "RH: —"}
                      </text>
                      <text
                        x={cardX + 118}
                        y={cardY + 48}
                        textAnchor="end"
                        fontSize="7.5"
                        fontWeight="800"
                        fill={statusColor}
                      >
                        {device.status === "critical"
                          ? "KRITIS"
                          : device.status === "warning"
                          ? "WASPADA"
                          : device.status === "normal"
                          ? "NORMAL"
                          : "OFFLINE"}
                      </text>
                    </g>
                  </g>
                );
              })}

              {/* Hover Tooltip for 14 Reference Points */}
              {hoveredRef && (
                <g
                  transform={`translate(${Math.min(770, Math.max(12, hoveredRef.x - 95))}, ${
                    hoveredRef.y > 110 ? hoveredRef.y - 42 : hoveredRef.y + 14
                  })`}
                  pointerEvents="none"
                >
                  <rect
                    x="0"
                    y="0"
                    width="195"
                    height="30"
                    rx="6"
                    fill={isDark ? "#0f172a" : "#002b5c"}
                    opacity="0.95"
                  />
                  <text x="9" y="13" fontSize="8" fontWeight="800" fill="#ffffff">
                    Titik Acuan #{hoveredRef.num} (Slot Sensor)
                  </text>
                  <text x="9" y="24" fontSize="7" fontWeight="600" fill="#bae6fd">
                    {hoveredRef.zone}
                  </text>
                </g>
              )}
            </svg>
          </div>
        </div>

        {/* Footer Micro-Caption */}
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#47729f] dark:text-slate-400">
          <span>
            {language === "en"
              ? "Click a live sensor pin to highlight its telemetry row & trend line."
              : "Klik pin sensor aktif di denah untuk menyorot data & grafik tren."}
          </span>
          {selectedDeviceId && (
            <button
              type="button"
              onClick={() => onSelectDevice(null)}
              className="text-xs font-bold text-[#1f6fb5] dark:text-sky-400 hover:underline cursor-pointer"
            >
              {language === "en" ? "Reset selection ✕" : "Reset pilihan ✕"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
