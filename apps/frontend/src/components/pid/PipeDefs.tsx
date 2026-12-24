import React from "react";

/**
 * PipeDefs.tsx
 * Taruh sebagai child PERTAMA di dalam <svg> canvas P&ID. Dipanggil sekali saja.
 * Hanya menyimpan gradien metalik statis (animasi aliran pipa kini memakai CSS stroke-dashoffset GPU-friendly di Pipe.tsx).
 */
export const PipeDefs = React.memo(function PipeDefs() {
  return (
    <defs>
      {/* ─── Gradien metalik — HORIZONTAL (top → bottom) ─────────────────── */}
      <linearGradient id="pipe-grad-h" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#646566" />
        <stop offset="1%" stopColor="#646566" />
        <stop offset="18%" stopColor="#959595" />
        <stop offset="50%" stopColor="#E0E0E0" />
        <stop offset="100%" stopColor="#666666" />
      </linearGradient>

      {/* ─── Gradien metalik — VERTIKAL (left → right) ───────────────────── */}
      <linearGradient id="pipe-grad-v" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stopColor="#646566" />
        <stop offset="1%" stopColor="#646566" />
        <stop offset="18%" stopColor="#959595" />
        <stop offset="50%" stopColor="#E0E0E0" />
        <stop offset="100%" stopColor="#666666" />
      </linearGradient>

      {/* ─── Gradien untuk BEND ──────────────────────────────────────────── */}
      <linearGradient id="pipe-grad-bend" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stopColor="#646566" />
        <stop offset="18%" stopColor="#959595" />
        <stop offset="50%" stopColor="#E0E0E0" />
        <stop offset="100%" stopColor="#666666" />
      </linearGradient>
    </defs>
  );
});
