import { useEffect, useState, useMemo, useRef } from "react";
import { Line } from "react-chartjs-2";
import "../../components/charts/chartjs";
import { useSystemStore } from "../../store/system.store";
import { getSocket } from "../../services/socket.service";
import { getJson } from "../../services/api.client";
import { GasSubNav } from "../../components/gas/GasShared";

interface EquipmentState {
  flow: number;
  pressure: number;
  valveOpen: boolean;
}

interface BoilerLiveData {
  // Boiler-5 updated fields (*_5) + legacy fallback
  flowmeterGas_5?: number;
  flowmeterGas?: number;
  gasTotal?: number;
  PressureGas_5?: number;
  TempGas_5?: number;
  boilerPressure_5?: number;
  boilerPressure?: number;
  headerPressure_5?: number;
  headerPressure?: number;
  boilerLevel_5?: number;
  boilerLevel?: number;
  pressSteamB5_5?: number;
  pressSteamB5?: number;
  tempSteamB5_5?: number;
  tempSteamB5?: number;
  flowSteamB5_5?: number;
  flowSteamB5?: number;
  totalSteamB5_5?: number;
  totalSteamB5?: number;
  statusBurner_5?: string;
  statusBurner?: string;
  burnerOn_5?: boolean;
  burnerOn?: boolean;
  burnerTrouble_5?: boolean;
  burnerTrouble?: boolean;
  burnerRunningHour_5?: number;
  burnerRunningHour?: number;
  boilerRunningHour_5?: number;
  boilerRunningHour?: number;
  // Boiler-4 fields
  FlowmeterGas_4?: number;
  Burner_Motor_B4?: boolean;
  Ignition_Gas_B4?: boolean;
  Feed_Pump2_4?: boolean;
}

interface BoilerTrendPoint {
  ts: number;
  boiler5VbRate: number;
  boiler4VbRate: number;
  totalBoilerVbRate: number;
  pressureGas: number | null;
  tempGas: number | null;
  gasCorrectionFactor: number;
  steamFlowB5: number;
  pressSteamB5: number | null;
}

type TrendRange = "live" | "1h" | "6h" | "24h" | "7d";
type TrendMetricView = "gas_vb" | "gas_pt" | "steam_vs_gas";

/* ═══════════════════════════════════════════════════════════════════
   Gas Distribution Network — SCADA P&ID Diagram
   Full live-flow schematic: PGN Metering → Distribution Header → Equipment
   ═══════════════════════════════════════════════════════════════════ */

export default function GasDistribution() {
  const theme = useSystemStore((state) => state.theme);
  const isDark = theme === "dark";

  /* ── Equipment states ─────────────────────────────────────── */
  const [boiler3, setBoiler3] = useState<EquipmentState>({ flow: 320, pressure: 2.8, valveOpen: true });
  const [boiler4, setBoiler4] = useState<EquipmentState>({ flow: 0, pressure: 0, valveOpen: false });
  const [genset, setGenset]   = useState<EquipmentState>({ flow: 220, pressure: 2.1, valveOpen: true });
  const [boiler5, setBoiler5] = useState<EquipmentState>({ flow: 0, pressure: 0, valveOpen: false });
  const [pgnPressure, setPgnPressure] = useState(5.16);

  /* ── Live Boiler-4 & Boiler-5 Socket.IO stream ("boiler5:live") ── */
  const [boiler5Live, setBoiler5Live] = useState<BoilerLiveData | null>(null);
  const [boiler5Online, setBoiler5Online] = useState<boolean | null>(null);
  const [boiler5LastUpdated, setBoiler5LastUpdated] = useState<string>("—");
  const [boiler5GasRate, setBoiler5GasRate] = useState<number>(0);
  const [boiler4GasRate, setBoiler4GasRate] = useState<number>(0);
  const [boiler5VbTotal, setBoiler5VbTotal] = useState<number | null>(null);
  const [boiler4VbTotal, setBoiler4VbTotal] = useState<number | null>(null);
  const [gasCorrectionFactor, setGasCorrectionFactor] = useState<number>(1);

  /* ── Linear Graphic (Historical + Live Socket.IO Trend) ───── */
  const [trendRange, setTrendRange] = useState<TrendRange>("1h");
  const [trendMetric, setTrendMetric] = useState<TrendMetricView>("gas_vb");
  const [trendPoints, setTrendPoints] = useState<BoilerTrendPoint[]>([]);
  const [trendLoading, setTrendLoading] = useState<boolean>(true);
  const trendRangeRef = useRef<TrendRange>(trendRange);

  useEffect(() => {
    trendRangeRef.current = trendRange;
  }, [trendRange]);

  useEffect(() => {
    let cancelled = false;
    setTrendLoading(true);
    getJson<{ range: string; bucketMinutes: number; points: BoilerTrendPoint[] }>(
      `/config/boiler/trend?range=${trendRange}`
    )
      .then((res) => {
        if (!cancelled && Array.isArray(res?.points)) {
          setTrendPoints(res.points);
        }
      })
      .catch(() => {
        // Keep existing or live-accumulated points if initial fetch fails
      })
      .finally(() => {
        if (!cancelled) setTrendLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [trendRange]);

  useEffect(() => {
    const socket = getSocket();

    const handleBoiler5Live = (payload: {
      online: boolean;
      ts: number;
      gasCorrectionFactor?: number;
      pressureGas?: number | null;
      tempGas?: number | null;
      gasFlowRateNm3h?: number;
      boiler5VbTotal?: number | null;
      boiler4GasRateNm3h?: number;
      boiler4VbTotal?: number | null;
      data: BoilerLiveData | null;
    }) => {
      if (payload && payload.online && payload.data) {
        const d = payload.data;
        const nowMs = payload.ts || Date.now();
        setBoiler5Live(d);
        setBoiler5Online(true);
        setBoiler5LastUpdated(
          new Date(nowMs).toLocaleTimeString("id-ID", { hour12: false })
        );

        const factor =
          typeof payload.gasCorrectionFactor === "number" && !isNaN(payload.gasCorrectionFactor)
            ? payload.gasCorrectionFactor
            : 1;
        setGasCorrectionFactor(factor);

        const rate5 =
          typeof payload.gasFlowRateNm3h === "number" && !isNaN(payload.gasFlowRateNm3h)
            ? payload.gasFlowRateNm3h
            : 0;
        const rate4 =
          typeof payload.boiler4GasRateNm3h === "number" && !isNaN(payload.boiler4GasRateNm3h)
            ? payload.boiler4GasRateNm3h
            : 0;

        setBoiler5GasRate(rate5);
        setBoiler4GasRate(rate4);
        setBoiler5VbTotal(payload.boiler5VbTotal ?? null);
        setBoiler4VbTotal(payload.boiler4VbTotal ?? null);

        const pGas = typeof d.PressureGas_5 === "number" ? Number(d.PressureGas_5.toFixed(2)) : 0;
        if (pGas > 0) setPgnPressure(pGas);

        const b5Trouble = Boolean(d.burnerTrouble_5 ?? d.burnerTrouble);
        const b5Active =
          !b5Trouble &&
          (Boolean(d.burnerOn_5 ?? d.burnerOn) ||
            String(d.statusBurner_5 ?? d.statusBurner ?? "")
              .toLowerCase()
              .includes("production"));
        const b5Flowing = b5Active && rate5 > 0;

        const b4Active = Boolean(d.Ignition_Gas_B4) || Boolean(d.Burner_Motor_B4);
        const b4Flowing = b4Active && rate4 > 0;

        const liveRate5 = b5Flowing ? rate5 : 0;
        const liveRate4 = b4Flowing ? rate4 : 0;

        setBoiler5({
          flow: liveRate5,
          pressure: pGas,
          valveOpen: b5Flowing
        });

        setBoiler4({
          flow: liveRate4,
          pressure: pGas,
          valveOpen: b4Flowing
        });

        // Push real-time update into Linear Graphic state without page refresh
        const tGas = typeof d.TempGas_5 === "number" ? Number(d.TempGas_5.toFixed(1)) : null;
        const sFlowRaw = d.flowSteamB5_5 ?? d.flowSteamB5;
        const sPressRaw = d.pressSteamB5_5 ?? d.pressSteamB5;
        const livePoint: BoilerTrendPoint = {
          ts: nowMs,
          boiler5VbRate: Number(liveRate5.toFixed(1)),
          boiler4VbRate: Number(liveRate4.toFixed(1)),
          totalBoilerVbRate: Number((liveRate5 + liveRate4).toFixed(1)),
          pressureGas: typeof d.PressureGas_5 === "number" ? Number(d.PressureGas_5.toFixed(2)) : null,
          tempGas: tGas,
          gasCorrectionFactor: Number(factor.toFixed(4)),
          steamFlowB5: typeof sFlowRaw === "number" ? Number(sFlowRaw.toFixed(1)) : 0,
          pressSteamB5: typeof sPressRaw === "number" ? Number(sPressRaw.toFixed(2)) : null
        };

        setTrendPoints((prev) => {
          const activeRange = trendRangeRef.current;
          const stepMs =
            activeRange === "live"
              ? 5000
              : activeRange === "1h"
              ? 60_000
              : activeRange === "6h"
              ? 5 * 60_000
              : activeRange === "24h"
              ? 15 * 60_000
              : 60 * 60_000;
          const maxPoints =
            activeRange === "live"
              ? 120
              : activeRange === "1h"
              ? 65
              : activeRange === "6h"
              ? 78
              : activeRange === "24h"
              ? 100
              : 172;

          if (prev.length === 0) return [livePoint];
          const last = prev[prev.length - 1];
          if (nowMs - last.ts >= stepMs) {
            const next = [...prev, livePoint];
            return next.length > maxPoints ? next.slice(next.length - maxPoints) : next;
          }
          const updated = prev.slice(0, -1);
          updated.push({ ...livePoint, ts: last.ts });
          return updated;
        });
      } else {
        setBoiler5Online(false);
        setBoiler5GasRate(0);
        setBoiler4GasRate(0);
        setBoiler5((p) => ({ ...p, flow: 0, valveOpen: false }));
        setBoiler4((p) => ({ ...p, flow: 0, valveOpen: false }));
      }
    };

    const handleConnect = () => {
      socket.emit("boiler5:subscribe");
    };

    const handleDisconnect = () => {
      setBoiler5Online(false);
    };

    socket.on("boiler5:live", handleBoiler5Live);
    socket.on("connect", handleConnect);
    socket.on("disconnect", handleDisconnect);
    socket.emit("boiler5:subscribe");

    return () => {
      socket.off("boiler5:live", handleBoiler5Live);
      socket.off("connect", handleConnect);
      socket.off("disconnect", handleDisconnect);
    };
  }, []);

  /* ── Live telemetry jitter simulation (for non-API units) ─── */
  useEffect(() => {
    const iv = setInterval(() => {
      const j = (v: number, lo: number, hi: number, d: number, on: boolean): number => {
        if (!on) return v > 0 ? Number(Math.max(0, v - 15).toFixed(1)) : 0;
        return Number(Math.max(lo, Math.min(hi, v + (Math.random() * 2 - 1) * d)).toFixed(1));
      };
      setBoiler3(p => ({ ...p, flow: j(p.flow, 290, 350, 3, p.valveOpen), pressure: j(p.pressure, 2.6, 3.1, 0.04, p.valveOpen) }));
      setGenset(p  => ({ ...p, flow: j(p.flow, 195, 245, 2.5, p.valveOpen), pressure: j(p.pressure, 1.9, 2.4, 0.03, p.valveOpen) }));
    }, 3000);
    return () => clearInterval(iv);
  }, []);

  /* ── Derived metrics ──────────────────────────────────────── */
  const effectiveBoiler5Flow = useMemo(
    () => (boiler5.valveOpen ? boiler5GasRate : 0),
    [boiler5.valveOpen, boiler5GasRate]
  );

  const effectiveBoiler4Flow = useMemo(
    () => (boiler4.valveOpen ? boiler4GasRate : 0),
    [boiler4.valveOpen, boiler4GasRate]
  );

  const totalFlow = useMemo(
    () => Number((boiler3.flow + effectiveBoiler4Flow + genset.flow + effectiveBoiler5Flow).toFixed(1)),
    [boiler3.flow, effectiveBoiler4Flow, genset.flow, effectiveBoiler5Flow]
  );

  const todayNm3 = useMemo(() => {
    const h = new Date().getHours() + new Date().getMinutes() / 60;
    return Number((totalFlow * h * 0.78).toFixed(1));
  }, [totalFlow]);

  /* ── Linear Graphic datasets, options & summary ───────────── */
  const trendLabels = useMemo(() => {
    return trendPoints.map((pt) => {
      const d = new Date(pt.ts);
      if (trendRange === "live") {
        return d.toLocaleTimeString("id-ID", {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: false
        });
      }
      if (trendRange === "7d") {
        return d.toLocaleString("id-ID", {
          day: "2-digit",
          month: "short",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false
        });
      }
      return d.toLocaleTimeString("id-ID", {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false
      });
    });
  }, [trendPoints, trendRange]);

  const trendChartData = useMemo(() => {
    const showPointDots = trendPoints.length <= 36;
    if (trendMetric === "gas_pt") {
      return {
        labels: trendLabels,
        datasets: [
          {
            label: "Pressure Gas (bar)",
            data: trendPoints.map((p) => p.pressureGas ?? 0),
            borderColor: "#3b82f6",
            backgroundColor: "rgba(59, 130, 246, 0.12)",
            borderWidth: 2,
            tension: 0.35,
            fill: true,
            pointRadius: showPointDots ? 2.5 : 0,
            pointHoverRadius: 4,
            yAxisID: "y"
          },
          {
            label: "Temp Gas (°C)",
            data: trendPoints.map((p) => p.tempGas ?? 0),
            borderColor: "#f97316",
            backgroundColor: "rgba(249, 115, 22, 0.08)",
            borderWidth: 2,
            tension: 0.35,
            fill: false,
            pointRadius: showPointDots ? 2.5 : 0,
            pointHoverRadius: 4,
            yAxisID: "y1"
          }
        ]
      };
    }

    if (trendMetric === "steam_vs_gas") {
      return {
        labels: trendLabels,
        datasets: [
          {
            label: "Boiler 5 Gas VB (Nm³/h)",
            data: trendPoints.map((p) => p.boiler5VbRate),
            borderColor: "#10b981",
            backgroundColor: "rgba(16, 185, 129, 0.14)",
            borderWidth: 2.2,
            tension: 0.35,
            fill: true,
            pointRadius: showPointDots ? 2.5 : 0,
            pointHoverRadius: 4,
            yAxisID: "y"
          },
          {
            label: "Steam Flow B5 (kg/h)",
            data: trendPoints.map((p) => p.steamFlowB5),
            borderColor: "#0ea5e9",
            backgroundColor: "rgba(14, 165, 233, 0.08)",
            borderWidth: 2,
            tension: 0.35,
            fill: false,
            pointRadius: showPointDots ? 2.5 : 0,
            pointHoverRadius: 4,
            yAxisID: "y1"
          }
        ]
      };
    }

    return {
      labels: trendLabels,
      datasets: [
        {
          label: "Boiler 5 Gas VB (Nm³/h)",
          data: trendPoints.map((p) => p.boiler5VbRate),
          borderColor: "#10b981",
          backgroundColor: "rgba(16, 185, 129, 0.14)",
          borderWidth: 2.2,
          tension: 0.35,
          fill: true,
          pointRadius: showPointDots ? 2.5 : 0,
          pointHoverRadius: 4,
          yAxisID: "y"
        },
        {
          label: "Boiler 4 Gas VB (Nm³/h)",
          data: trendPoints.map((p) => p.boiler4VbRate),
          borderColor: "#22d3ee",
          backgroundColor: "rgba(34, 211, 238, 0.12)",
          borderWidth: 2.2,
          tension: 0.35,
          fill: true,
          pointRadius: showPointDots ? 2.5 : 0,
          pointHoverRadius: 4,
          yAxisID: "y"
        },
        {
          label: "Total Boiler B4+B5 (Nm³/h)",
          data: trendPoints.map((p) => p.totalBoilerVbRate),
          borderColor: "#f59e0b",
          backgroundColor: "transparent",
          borderWidth: 1.8,
          borderDash: [5, 4],
          tension: 0.35,
          fill: false,
          pointRadius: 0,
          pointHoverRadius: 4,
          yAxisID: "y"
        }
      ]
    };
  }, [trendLabels, trendPoints, trendMetric]);

  const trendSummary = useMemo(() => {
    const avg = (arr: number[]) =>
      arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
    const peak = (arr: number[]) => (arr.length > 0 ? Math.max(...arr) : 0);

    if (trendMetric === "gas_pt") {
      const pVals = trendPoints.map((p) => p.pressureGas).filter((v): v is number => v !== null);
      const tVals = trendPoints.map((p) => p.tempGas).filter((v): v is number => v !== null);
      const fVals = trendPoints.map((p) => p.gasCorrectionFactor).filter((v) => v > 0);
      return [
        {
          label: "Gas Pressure (Avg / Peak)",
          val: pVals.length ? `${avg(pVals).toFixed(2)} / ${peak(pVals).toFixed(2)} bar` : "—",
          color: "text-blue-600 dark:text-blue-400"
        },
        {
          label: "Gas Temp TAVG (Avg / Peak)",
          val: tVals.length ? `${avg(tVals).toFixed(1)} / ${peak(tVals).toFixed(1)} °C` : "—",
          color: "text-orange-600 dark:text-orange-400"
        },
        {
          label: "Faktor Koreksi VB (Avg)",
          val: fVals.length ? avg(fVals).toFixed(4) : gasCorrectionFactor.toFixed(4),
          color: "text-emerald-600 dark:text-emerald-400"
        }
      ];
    }

    if (trendMetric === "steam_vs_gas") {
      const b5Vals = trendPoints.map((p) => p.boiler5VbRate);
      const stVals = trendPoints.map((p) => p.steamFlowB5);
      const totalB5Avg = avg(b5Vals);
      const totalStAvg = avg(stVals);
      const ratio = totalB5Avg > 0 ? (totalStAvg / totalB5Avg).toFixed(2) : "—";
      return [
        {
          label: "Boiler-5 Gas VB (Avg / Peak)",
          val: trendPoints.length ? `${totalB5Avg.toFixed(1)} / ${peak(b5Vals).toFixed(1)} Nm³/h` : "—",
          color: "text-emerald-600 dark:text-emerald-400"
        },
        {
          label: "Steam Flow B5 (Avg / Peak)",
          val: trendPoints.length ? `${totalStAvg.toFixed(1)} / ${peak(stVals).toFixed(1)} kg/h` : "—",
          color: "text-sky-600 dark:text-sky-400"
        },
        {
          label: "Rasio Steam / Gas B5",
          val: ratio !== "—" ? `${ratio} kg/Nm³` : "—",
          color: "text-amber-600 dark:text-amber-400"
        }
      ];
    }

    const b5Vals = trendPoints.map((p) => p.boiler5VbRate);
    const b4Vals = trendPoints.map((p) => p.boiler4VbRate);
    const totVals = trendPoints.map((p) => p.totalBoilerVbRate);
    return [
      {
        label: "Boiler-5 VB (Avg / Peak)",
        val: trendPoints.length ? `${avg(b5Vals).toFixed(1)} / ${peak(b5Vals).toFixed(1)} Nm³/h` : "—",
        color: "text-emerald-600 dark:text-emerald-400"
      },
      {
        label: "Boiler-4 VB (Avg / Peak)",
        val: trendPoints.length ? `${avg(b4Vals).toFixed(1)} / ${peak(b4Vals).toFixed(1)} Nm³/h` : "—",
        color: "text-cyan-600 dark:text-cyan-400"
      },
      {
        label: "Total Boiler B4+B5 (Avg / Peak)",
        val: trendPoints.length ? `${avg(totVals).toFixed(1)} / ${peak(totVals).toFixed(1)} Nm³/h` : "—",
        color: "text-amber-600 dark:text-amber-400"
      }
    ];
  }, [trendPoints, trendMetric, gasCorrectionFactor]);

  /* ── Valve toggle handler ─────────────────────────────────── */
  const toggleValve = (id: string) => {
    const flip = (s: React.Dispatch<React.SetStateAction<EquipmentState>>) =>
      s(p => ({ ...p, valveOpen: !p.valveOpen }));
    if (id === "boiler3") flip(setBoiler3);
    else if (id === "genset") flip(setGenset);
    // Boiler-4 & Boiler-5 valve status mengikuti live Socket.IO ("boiler5:live")
  };

  /* ── Equipment configuration (matches mockup colors/layout) ─ */
  const EQ = [
    { id: "boiler3", s: boiler3, name: "Boiler-3",           cap: "6 ton/h",  mx: 500, c: "#3b82f6", ic: "🔥" },
    { id: "boiler4", s: boiler4, name: "Boiler-4",           cap: "6 ton/h",  mx: 500, c: "#22d3ee", ic: "🔥" },
    { id: "genset",  s: genset,  name: "Genset Caterpillar", cap: "1350 kVA", mx: 400, c: "#f97316", ic: "⚡" },
    { id: "boiler5", s: boiler5, name: "Boiler-5",           cap: "18 ton/h", mx: 750, c: "#10b981", ic: "🔥" },
  ];

  /** Branch Y positions as % of diagram height */
  const BY = [18, 40, 62, 84];

  /* ── Render ───────────────────────────────────────────────── */
  return (
    <div>
      <GasSubNav active="distribution" />
      <section
        className="rounded-2xl overflow-hidden shadow-2xl border transition-colors duration-200"
        style={{
          background: isDark ? "#0c1425" : "#ffffff",
          borderColor: isDark ? "#1e293b" : "#e2e8f0"
        }}
      >
        {/* ═══ HEADER BAR ═══ */}
        <div className="px-5 sm:px-8 pt-5 pb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className={`text-base font-bold italic tracking-wide transition-colors duration-200 ${isDark ? "text-white" : "text-slate-800"}`}>
              Gas Distribution Network
            </h2>
            <p className={`text-[11px] mt-0.5 transition-colors duration-200 ${isDark ? "text-slate-400" : "text-slate-500"}`}>
              Live flow schematic – PGN → Utility Plant
            </p>
          </div>
          <div className="flex items-center gap-3 text-xs">
            <span className="flex items-center gap-1.5 text-emerald-500 dark:text-emerald-400 font-semibold">
              <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
              System Normal
            </span>
            <span className={isDark ? "text-slate-600" : "text-slate-300"}>|</span>
            <span className={`font-mono text-[11px] ${isDark ? "text-slate-500" : "text-slate-400"}`}>Update: 1.5s</span>
          </div>
        </div>

        {/* ═══ DIAGRAM AREA ═══ */}
        <div className="overflow-x-auto w-full scrollbar-thin">
          <div className="relative min-w-[740px]" style={{ height: 520 }}>
          {/* CSS keyframes for flowing dashes */}
          <style>{`
            @keyframes dfl { to { stroke-dashoffset: -13; } }
            .dfl { animation: dfl 0.8s linear infinite; }
          `}</style>

          {/* ─── SVG PIPELINE LAYER ─── */}
          <svg
            className="absolute inset-0 w-full h-full pointer-events-none"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
          >
            {/* Main horizontal pipe: PGN → Distribution Header */}
            <line
              x1="24" y1="50" x2="42" y2="50"
              stroke={totalFlow > 0 ? "#60a5fa" : (isDark ? "#1e293b" : "#cbd5e1")}
              strokeWidth="2"
              strokeDasharray="8 5"
              vectorEffect="non-scaling-stroke"
              className={totalFlow > 0 ? "dfl" : ""}
            />

            {/* Vertical Distribution Header pipe */}
            <line
              x1="42" y1="10" x2="42" y2="90"
              stroke={isDark ? "#1e293b" : "#cbd5e1"}
              strokeWidth="2"
              strokeDasharray="8 5"
              vectorEffect="non-scaling-stroke"
            />

            {/* Branch pipes — one per equipment */}
            {EQ.map((e, i) => {
              const isB5 = e.id === "boiler5";
              const isB4 = e.id === "boiler4";
              const isLiveBoiler = isB5 || isB4;
              const isB5Trouble = isB5 && Boolean(boiler5Live?.burnerTrouble_5 ?? boiler5Live?.burnerTrouble);
              const liveFlow = isB5 ? effectiveBoiler5Flow : isB4 ? effectiveBoiler4Flow : e.s.flow;
              const isFlowing = isLiveBoiler
                ? Boolean(boiler5Online && e.s.valveOpen && !isB5Trouble && liveFlow > 0)
                : Boolean(e.s.valveOpen && e.s.flow > 0);
              const pipeColor = isB5Trouble
                ? "#f43f5e"
                : isFlowing
                ? e.c
                : isDark
                ? "#1e293b"
                : "#cbd5e1";
              const speedSec = isLiveBoiler && isFlowing
                ? Math.max(0.35, Math.min(1.4, 1.2 - (liveFlow / 300) * 0.7))
                : 0.8;

              return (
                <line
                  key={e.id}
                  x1="42" y1={BY[i]} x2="59" y2={BY[i]}
                  stroke={pipeColor}
                  strokeWidth={isLiveBoiler && isFlowing ? "2.5" : "2"}
                  strokeDasharray="8 5"
                  vectorEffect="non-scaling-stroke"
                  className={isFlowing ? "dfl" : ""}
                  style={isFlowing ? { animationDuration: `${speedSec.toFixed(2)}s` } : undefined}
                  opacity={isFlowing || isB5Trouble ? 0.85 : 0.25}
                />
              );
            })}
          </svg>

          {/* ─── LABELS ─── */}
          <div
            className={`absolute text-[10px] font-semibold z-10 transition-colors duration-200 ${isDark ? "text-amber-400/80" : "text-amber-600"}`}
            style={{ left: "5%", top: "calc(28% - 18px)" }}
          >
            ⚠ Natural Gas Inlet
          </div>

          <div
            className={`absolute text-[10px] font-medium italic z-10 transition-colors duration-200 ${isDark ? "text-slate-500" : "text-slate-400"}`}
            style={{ left: "42%", top: "3%", transform: "translateX(-50%)" }}
          >
            Distribution Header
          </div>

          {/* ─── PGN SUPPLY CARD ─── */}
          <div
            className="absolute z-10 rounded-xl shadow-lg border border-blue-500/30"
            style={{
              left: "4%",
              top: "28%",
              width: "19%",
              background: "linear-gradient(135deg, #2563eb, #1d4ed8)",
            }}
          >
            <div className="p-4">
              <h3 className="text-[13px] font-extrabold text-white uppercase tracking-wider">
                PGN SUPPLY
              </h3>
              <p className="text-[9px] text-blue-200/70 mt-0.5">
                Metering & Regulating Station
              </p>

              <div className="mt-4 space-y-2.5 text-xs">
                <div className="flex justify-between items-baseline">
                  <span className="text-blue-200/60">Flow</span>
                  <span className="font-bold text-white font-mono text-[13px]">
                    {totalFlow.toFixed(0)} Nm³/h
                  </span>
                </div>
                <div className="flex justify-between items-baseline">
                  <span className="text-blue-200/60">Pressure</span>
                  <span className="font-bold text-white font-mono text-[13px]">
                    {pgnPressure} bar
                  </span>
                </div>
                <div className="flex justify-between items-baseline">
                  <span className="text-blue-200/60">Today</span>
                  <span className="font-bold text-white font-mono text-[13px]">
                    {todayNm3.toLocaleString("id-ID")} Nm³
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* ─── VALVE JUNCTION CIRCLES (clickable) ─── */}
          {EQ.map((e, i) => {
            const isB5 = e.id === "boiler5";
            const isB4 = e.id === "boiler4";
            const isLiveBoiler = isB5 || isB4;
            const isB5Trouble = isB5 && Boolean(boiler5Live?.burnerTrouble_5 ?? boiler5Live?.burnerTrouble);
            const liveFlow = isB5 ? effectiveBoiler5Flow : isB4 ? effectiveBoiler4Flow : e.s.flow;
            const isValveActive = isLiveBoiler
              ? Boolean(boiler5Online && e.s.valveOpen && !isB5Trouble && liveFlow > 0)
              : Boolean(e.s.valveOpen && e.s.flow > 0);
            const ringColor = isB5Trouble
              ? "#f43f5e"
              : isValveActive
              ? e.c
              : isDark
              ? "#334155"
              : "#cbd5e1";

            return (
              <button
                key={`valve-${e.id}`}
                onClick={() => toggleValve(e.id)}
                className={`absolute z-20 group ${isLiveBoiler ? "cursor-default" : "cursor-pointer"}`}
                title={
                  isLiveBoiler
                    ? `${e.name} Live Valve (${isB5Trouble ? "BURNER TROUBLE" : isValveActive ? "GAS FLOWING" : "STOPPED / 0 Nm³/h"})`
                    : `Toggle ${e.name} valve`
                }
                style={{ left: "calc(42% - 11px)", top: `calc(${BY[i]}% - 11px)` }}
              >
                <div
                  className="w-[22px] h-[22px] rounded-full border-2 flex items-center justify-center transition-all duration-300 group-hover:scale-125"
                  style={{
                    borderColor: ringColor,
                    background: isValveActive || isB5Trouble ? `${ringColor}20` : (isDark ? "transparent" : "#f8fafc"),
                  }}
                >
                  {(isValveActive || isB5Trouble) && (
                    <div
                      className={`w-2 h-2 rounded-full ${isLiveBoiler ? "animate-pulse" : ""}`}
                      style={{ background: ringColor }}
                    />
                  )}
                </div>
              </button>
            );
          })}

          {/* ─── EQUIPMENT CARDS ─── */}
          {EQ.map((e, i) => {
            const isB5 = e.id === "boiler5";
            const isB4 = e.id === "boiler4";
            const isLiveBoiler = isB5 || isB4;
            const liveFlow = isB5 ? effectiveBoiler5Flow : isB4 ? effectiveBoiler4Flow : e.s.flow;
            const load = isLiveBoiler
              ? boiler5Online && e.s.valveOpen && liveFlow > 0
                ? Math.min(100, Math.round((liveFlow / e.mx) * 100))
                : 0
              : e.s.valveOpen
              ? Math.min(100, Math.round((e.s.flow / e.mx) * 100))
              : 0;
            const b5Status = boiler5Live?.statusBurner_5 ?? boiler5Live?.statusBurner;
            const b5SteamPress = boiler5Live?.pressSteamB5_5 ?? boiler5Live?.pressSteamB5;
            const b4Status = boiler5Live?.Ignition_Gas_B4
              ? "Ignition ON"
              : boiler5Live?.Burner_Motor_B4
              ? "Motor ON"
              : "Standby";

            return (
              <div
                key={`card-${e.id}`}
                className="absolute z-10"
                style={{
                  left: "60%",
                  right: "4%",
                  top: `calc(${BY[i]}% - 50px)`,
                  height: 100,
                }}
              >
                <div
                  className="w-full h-full rounded-xl p-3.5 hover:brightness-110 dark:hover:brightness-110 transition-all duration-300 shadow-sm border"
                  style={{
                    background: isDark ? "#111827" : "#ffffff",
                    borderColor: isDark ? `${e.c}25` : `${e.c}40`,
                    borderLeftWidth: 3,
                    borderLeftColor: e.c,
                  }}
                >
                  {/* Top: Icon + Name + Capacity */}
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div
                        className="w-8 h-8 rounded-lg flex items-center justify-center text-sm shrink-0"
                        style={{ background: `${e.c}15` }}
                      >
                        {e.ic}
                      </div>
                      <div className="min-w-0">
                        <h4 className={`text-xs font-bold truncate ${isDark ? "text-white" : "text-slate-800"}`}>
                          {e.name}
                        </h4>
                        <span className={`text-[10px] ${isDark ? "text-slate-500" : "text-slate-500"}`}>
                          {isB5 && b5Status
                            ? `${b5Status} · ${typeof b5SteamPress === "number" ? `${b5SteamPress.toFixed(2)} bar` : "—"}`
                            : isB4 && boiler5Online
                            ? `${b4Status} · ${typeof boiler5Live?.PressureGas_5 === "number" ? `${boiler5Live.PressureGas_5.toFixed(2)} bar` : "—"}`
                            : `Capacity: ${e.cap}`}
                        </span>
                      </div>
                    </div>
                    {isLiveBoiler && (
                      <span
                        className={`text-[9px] font-extrabold uppercase px-2 py-0.5 rounded-full shrink-0 ${
                          boiler5Online
                            ? "bg-emerald-500/15 text-emerald-500 border border-emerald-500/30"
                            : "bg-amber-500/15 text-amber-500 border border-amber-500/30"
                        }`}
                      >
                        {boiler5Online ? "● LIVE" : "OFFLINE"}
                      </span>
                    )}
                  </div>

                  {/* Bottom: Flow value + Load bar */}
                  <div className="flex items-end gap-4">
                    <div className="shrink-0">
                      <span className={`text-[9px] uppercase tracking-wider block ${isDark ? "text-slate-500" : "text-slate-400"}`}>
                        Flow (VB):
                      </span>
                      <span
                        className="text-sm font-bold font-mono leading-tight"
                        style={{ color: e.c }}
                      >
                        {isLiveBoiler
                          ? boiler5Online === false
                            ? "API Offline"
                            : `${liveFlow.toFixed(1)} Nm³/h`
                          : e.s.valveOpen
                          ? `${e.s.flow.toFixed(0)} Nm³/h`
                          : "0 Nm³/h"}
                      </span>
                    </div>
                    <div className="flex-1 min-w-0">
                      <span className={`text-[9px] uppercase tracking-wider block mb-0.5 ${isDark ? "text-slate-500" : "text-slate-400"}`}>
                        Load:
                      </span>
                      <div className="flex items-center gap-2">
                        <span className={`text-xs font-bold font-mono shrink-0 ${isDark ? "text-white" : "text-slate-700"}`}>
                          {load}%
                        </span>
                        <div
                          className="flex-1 h-2.5 rounded-full overflow-hidden"
                          style={{ background: isDark ? "#1e293b" : "#e2e8f0" }}
                        >
                          <div
                            className="h-full rounded-full transition-all duration-700"
                            style={{ width: `${load}%`, background: e.c }}
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
        </div>

        {/* ═══ BOTTOM SUMMARY STRIP ═══ */}
        <div
          className="px-5 sm:px-8 py-3.5 flex flex-wrap items-center justify-between gap-3 border-t transition-colors duration-200"
          style={{
            background: isDark ? "#0d1a2e" : "#f8fafc",
            borderColor: isDark ? "#1e293b" : "#e2e8f0"
          }}
        >
          {EQ.map((e) => {
            const isB5 = e.id === "boiler5";
            const isB4 = e.id === "boiler4";
            return (
              <div key={`sum-${e.id}`} className="flex items-center gap-2.5">
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ background: e.c }}
                />
                <span className={`text-xs font-medium ${isDark ? "text-slate-400" : "text-slate-600"}`}>
                  {e.name}
                </span>
                <span className={`text-xs font-bold font-mono ml-1 ${isDark ? "text-white" : "text-slate-800"}`}>
                  {isB5
                    ? effectiveBoiler5Flow.toFixed(1)
                    : isB4
                    ? effectiveBoiler4Flow.toFixed(1)
                    : e.s.valveOpen
                    ? e.s.flow.toFixed(0)
                    : "0"}
                  <span className={`font-normal ml-1 ${isDark ? "text-slate-500" : "text-slate-400"}`}>
                    Nm³/h
                  </span>
                </span>
              </div>
            );
          })}
        </div>
      </section>

      {/* ═══ BOILER-4 & BOILER-5 LIVE GAS CONSUMPTION (VB CORRECTED) PANEL ═══ */}
      <section className="mt-6 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3">
          <div>
            <h3 className="text-sm font-bold uppercase tracking-[0.16em] text-slate-700 dark:text-slate-200 flex items-center gap-2">
              <span className={`h-2.5 w-2.5 rounded-full ${boiler5Online ? "bg-emerald-500 animate-pulse" : "bg-amber-500"}`} />
              Boiler-4 &amp; Boiler-5 Live Gas Consumption (VB Corrected)
            </h3>
            <p className="text-[11px] text-slate-400 mt-0.5 font-mono">
              P={typeof boiler5Live?.PressureGas_5 === "number" ? `${boiler5Live.PressureGas_5.toFixed(2)} bar` : "—"} · TAVG={typeof boiler5Live?.TempGas_5 === "number" ? `${boiler5Live.TempGas_5.toFixed(1)} °C` : "—"} · TB=27 °C · K=1.005 · Faktor VB={gasCorrectionFactor.toFixed(4)}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className={`px-2.5 py-1 rounded-full font-bold text-[11px] ${
              (boiler5Live?.burnerTrouble_5 ?? boiler5Live?.burnerTrouble)
                ? "bg-rose-500/15 text-rose-500 border border-rose-500/30"
                : boiler5Online
                ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30"
                : "bg-amber-500/15 text-amber-500 border border-amber-500/30"
            }`}>
              {(boiler5Live?.burnerTrouble_5 ?? boiler5Live?.burnerTrouble)
                ? "BURNER TROUBLE"
                : (boiler5Live?.statusBurner_5 ?? boiler5Live?.statusBurner) || (boiler5Online ? "ONLINE" : "OFFLINE")}
            </span>
            <span className="font-mono text-[11px] text-slate-400">
              Updated: {boiler5LastUpdated}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[
            {
              label: "Boiler-5 Gas (VB)",
              value: boiler5Online ? `${effectiveBoiler5Flow.toFixed(1)} Nm³/h` : "—",
              sub: `VB: ${
                boiler5VbTotal !== null ? `${Math.round(boiler5VbTotal).toLocaleString("id-ID")} Nm³` : "—"
              } · Raw: ${
                typeof (boiler5Live?.flowmeterGas_5 ?? boiler5Live?.flowmeterGas) === "number"
                  ? `${Math.round((boiler5Live?.flowmeterGas_5 ?? boiler5Live?.flowmeterGas)!).toLocaleString("id-ID")}`
                  : "—"
              }`,
              accent: "text-emerald-600 dark:text-emerald-400"
            },
            {
              label: "Boiler-4 Gas (VB)",
              value: boiler5Online ? `${effectiveBoiler4Flow.toFixed(1)} Nm³/h` : "—",
              sub: `VB: ${
                boiler4VbTotal !== null ? `${Math.round(boiler4VbTotal).toLocaleString("id-ID")} Nm³` : "—"
              } · Raw: ${
                typeof boiler5Live?.FlowmeterGas_4 === "number"
                  ? `${Math.round(boiler5Live.FlowmeterGas_4).toLocaleString("id-ID")}`
                  : "—"
              }`,
              accent: "text-cyan-600 dark:text-cyan-400"
            },
            {
              label: "Steam B5 (Press / Flow)",
              value:
                typeof (boiler5Live?.flowSteamB5_5 ?? boiler5Live?.flowSteamB5) === "number"
                  ? `${(boiler5Live?.flowSteamB5_5 ?? boiler5Live?.flowSteamB5)!.toFixed(1)} kg/h`
                  : "—",
              sub: `Press: ${
                typeof (boiler5Live?.pressSteamB5_5 ?? boiler5Live?.pressSteamB5) === "number"
                  ? `${(boiler5Live?.pressSteamB5_5 ?? boiler5Live?.pressSteamB5)!.toFixed(2)} bar`
                  : "—"
              } · Temp: ${
                typeof (boiler5Live?.tempSteamB5_5 ?? boiler5Live?.tempSteamB5) === "number"
                  ? `${(boiler5Live?.tempSteamB5_5 ?? boiler5Live?.tempSteamB5)!.toFixed(1)} °C`
                  : "—"
              }`,
              accent: "text-sky-600 dark:text-sky-400"
            },
            {
              label: "Burner & Running Hours",
              value:
                typeof (boiler5Live?.boilerRunningHour_5 ?? boiler5Live?.boilerRunningHour) === "number"
                  ? `${Math.round((boiler5Live?.boilerRunningHour_5 ?? boiler5Live?.boilerRunningHour)!).toLocaleString("id-ID")} hrs`
                  : "—",
              sub: `B5 Burner: ${
                (boiler5Live?.burnerOn_5 ?? boiler5Live?.burnerOn) ? "ON" : "OFF"
              } · B4 Ign: ${
                boiler5Live?.Ignition_Gas_B4 ? "ON" : "OFF"
              } · Motor: ${
                boiler5Live?.Burner_Motor_B4 ? "ON" : "OFF"
              }`,
              accent: "text-amber-600 dark:text-amber-400"
            }
          ].map((card, idx) => (
            <div
              key={idx}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-4 flex flex-col justify-between"
            >
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                {card.label}
              </span>
              <span className={`mt-1.5 text-xl font-extrabold font-mono ${card.accent}`}>
                {card.value}
              </span>
              <span className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                {card.sub}
              </span>
            </div>
          ))}
        </div>
      </section>

      {/* ═══ LINEAR GRAPHIC — BOILER-4 & BOILER-5 GAS CONSUMPTION TREND ═══ */}
      <section className="mt-6 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm space-y-4 max-w-full">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3">
          <div>
            <h3 className="text-sm font-bold uppercase tracking-[0.16em] text-slate-700 dark:text-slate-200 flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-full bg-cyan-500" />
              Linear Graphic — Boiler-4 &amp; Boiler-5 Gas Trend
            </h3>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Grafik linier konsumsi gas terkoreksi standar (VB) dari histori PostgreSQL &amp; stream live Socket.IO ({trendPoints.length} titik data)
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Metric View Selector */}
            <div className="flex flex-wrap items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
              {(
                [
                  { id: "gas_vb", label: "Gas VB (Nm³/h)" },
                  { id: "gas_pt", label: "Press & Temp" },
                  { id: "steam_vs_gas", label: "Steam vs Gas B5" }
                ] as { id: TrendMetricView; label: string }[]
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setTrendMetric(m.id)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all ${
                    trendMetric === m.id
                      ? "bg-emerald-600 text-white shadow-sm"
                      : "text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            {/* Time Range Selector */}
            <div className="flex flex-wrap items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
              {(
                [
                  { id: "live", label: "Live" },
                  { id: "1h", label: "1 Jam" },
                  { id: "6h", label: "6 Jam" },
                  { id: "24h", label: "24 Jam" },
                  { id: "7d", label: "7 Hari" }
                ] as { id: TrendRange; label: string }[]
              ).map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setTrendRange(r.id)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all ${
                    trendRange === r.id
                      ? "bg-amber-500 text-white shadow-sm"
                      : "text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  }`}
                >
                  {r.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Linear Chart Canvas */}
        <div className="bg-slate-50 dark:bg-slate-950/50 rounded-xl p-3 sm:p-4 border border-slate-100 dark:border-slate-800/70 max-w-full">
          <div className="h-[260px] sm:h-[310px] w-full">
            {trendLoading && trendPoints.length === 0 ? (
              <div className="h-full flex items-center justify-center text-slate-400 font-bold text-xs font-mono">
                Memuat histori grafik linier...
              </div>
            ) : trendPoints.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-slate-400 text-xs gap-1 text-center px-4">
                <span className="font-bold">Menunggu titik data telemetri Boiler-4 &amp; Boiler-5...</span>
                <span className="text-[11px] text-slate-400/80">
                  Grafik akan terisi otomatis secara real-time saat stream Socket.IO aktif.
                </span>
              </div>
            ) : (
              <Line
                data={trendChartData}
                options={{
                  responsive: true,
                  maintainAspectRatio: false,
                  animation: { duration: 200 },
                  interaction: {
                    mode: "index",
                    intersect: false
                  },
                  plugins: {
                    legend: {
                      position: "top",
                      labels: {
                        usePointStyle: true,
                        boxWidth: 7,
                        font: { size: 11, family: "Plus Jakarta Sans", weight: "bold" },
                        color: isDark ? "#94a3b8" : "#475569"
                      }
                    },
                    tooltip: {
                      mode: "index",
                      intersect: false,
                      backgroundColor: isDark ? "rgba(15, 23, 42, 0.95)" : "rgba(255, 255, 255, 0.96)",
                      titleColor: isDark ? "#f1f5f9" : "#0f172a",
                      bodyColor: isDark ? "#e2e8f0" : "#1e293b",
                      borderColor: isDark ? "#334155" : "#e2e8f0",
                      borderWidth: 1,
                      padding: 10,
                      bodyFont: { family: "IBM Plex Mono", size: 11 }
                    }
                  },
                  scales: {
                    x: {
                      grid: { display: false },
                      ticks: {
                        maxTicksLimit: 10,
                        color: isDark ? "#64748b" : "#94a3b8",
                        font: { size: 10, family: "IBM Plex Mono" }
                      }
                    },
                    y: {
                      type: "linear",
                      display: true,
                      position: "left",
                      beginAtZero: trendMetric !== "gas_pt",
                      grid: {
                        color: isDark ? "rgba(51, 65, 85, 0.25)" : "rgba(226, 232, 240, 0.6)"
                      },
                      ticks: {
                        color: isDark ? "#64748b" : "#94a3b8",
                        font: { size: 10, family: "IBM Plex Mono" },
                        callback: (val) =>
                          trendMetric === "gas_pt" ? `${val} bar` : `${val} Nm³/h`
                      }
                    },
                    ...(trendMetric === "gas_pt" || trendMetric === "steam_vs_gas"
                      ? {
                          y1: {
                            type: "linear" as const,
                            display: true,
                            position: "right" as const,
                            beginAtZero: trendMetric === "steam_vs_gas",
                            grid: { drawOnChartArea: false },
                            ticks: {
                              color:
                                trendMetric === "gas_pt"
                                  ? isDark
                                    ? "#fb923c"
                                    : "#ea580c"
                                  : isDark
                                  ? "#38bdf8"
                                  : "#0284c7",
                              font: { size: 10, family: "IBM Plex Mono" },
                              callback: (val: string | number) =>
                                trendMetric === "gas_pt" ? `${val} °C` : `${val} kg/h`
                            }
                          }
                        }
                      : {})
                  }
                }}
              />
            )}
          </div>
        </div>

        {/* Summary Strip Below Linear Chart */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {trendSummary.map((item, i) => (
            <div
              key={i}
              className="rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2"
            >
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                {item.label}
              </span>
              <span className={`text-xs sm:text-sm font-extrabold font-mono ${item.color}`}>
                {item.val}
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
