import { Link } from "react-router-dom";

export type BigDataActiveTab = "dashboard-1" | "dashboard-2" | "program-cep" | "input-data";

interface BigDataSubNavProps {
  active: BigDataActiveTab;
  canEditBigData: boolean;
}

const BASE_TABS: Array<{ id: BigDataActiveTab; to: string; label: string; restricted?: boolean }> = [
  { id: "dashboard-1", to: "/big-data", label: "Dashboard 1 — Tren Biaya & Emisi" },
  { id: "dashboard-2", to: "/big-data/dashboard-2", label: "Dashboard 2 — Konsumsi & Indeks per Botol" },
  { id: "program-cep", to: "/big-data/program-cep", label: "Program CEP" },
  { id: "input-data", to: "/big-data/input-data", label: "Input Data", restricted: true }
];

/**
 * Uniform navigation tab strip shared across all Big Data pages:
 * Dashboard 1 | Dashboard 2 | Program CEP | Input Data (uniform styling, no lock icon).
 */
export function BigDataSubNav({ active, canEditBigData }: BigDataSubNavProps) {
  const visibleTabs = BASE_TABS.filter((tab) => !tab.restricted || canEditBigData);

  return (
    <div className="flex items-center gap-2 overflow-x-auto scrollbar-thin whitespace-nowrap py-0.5">
      {visibleTabs.map((tab) => {
        const isActive = tab.id === active;
        if (isActive) {
          return (
            <span
              key={tab.id}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-sky-600 text-white text-[13px] font-extrabold shadow-sm"
            >
              <span className="w-2 h-2 rounded-full bg-emerald-300" />
              {tab.label}
            </span>
          );
        }
        return (
          <Link
            key={tab.id}
            to={tab.to}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-sky-50 hover:border-sky-300 hover:text-sky-800 dark:hover:bg-slate-700 dark:hover:text-white text-slate-700 dark:text-slate-200 text-[13px] font-bold transition"
          >
            {tab.label}
          </Link>
        );
      })}
    </div>
  );
}
