import { Link } from "react-router-dom";

export type BigDataActiveTab = "dashboard-1" | "dashboard-2" | "program-cep" | "input-data";

interface BigDataSubNavProps {
  active: BigDataActiveTab;
  canEditBigData: boolean;
}

const BASE_TABS: Array<{ id: BigDataActiveTab; to: string; label: string; restricted?: boolean }> = [
  { id: "dashboard-1", to: "/big-data", label: "Dashboard 1" },
  { id: "dashboard-2", to: "/big-data/dashboard-2", label: "Dashboard 2" },
  { id: "program-cep", to: "/big-data/program-cep", label: "Program CEP" },
  { id: "input-data", to: "/big-data/input-data", label: "Input Data", restricted: true }
];

/**
 * Uniform segmented navigation rail shared across all Big Data pages:
 * Dashboard 1 | Dashboard 2 | Program CEP | Input Data (uniform styling, no lock icon).
 */
export function BigDataSubNav({ active, canEditBigData }: BigDataSubNavProps) {
  const visibleTabs = BASE_TABS.filter((tab) => !tab.restricted || canEditBigData);

  return (
    <div className="inline-flex max-w-full items-center gap-1 overflow-x-auto scrollbar-thin whitespace-nowrap rounded-xl border border-slate-200/80 dark:border-slate-700/80 bg-slate-100/90 dark:bg-slate-800/80 p-1">
      {visibleTabs.map((tab) => {
        const isActive = tab.id === active;
        if (isActive) {
          return (
            <span
              key={tab.id}
              className="inline-flex items-center px-4 py-1.5 rounded-lg bg-sky-600 text-white text-[13px] sm:text-sm font-bold shadow-[0_2px_10px_rgba(2,132,199,0.28)]"
            >
              {tab.label}
            </span>
          );
        }
        return (
          <Link
            key={tab.id}
            to={tab.to}
            className="inline-flex items-center px-4 py-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-700/80 hover:text-sky-700 dark:hover:text-white hover:shadow-xs text-[13px] sm:text-sm font-semibold transition"
          >
            {tab.label}
          </Link>
        );
      })}
    </div>
  );
}
