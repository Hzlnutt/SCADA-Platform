import { useEffect } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { MobileNav } from "../components/navigation/MobileNav";
import { Sidebar } from "../components/sidebar/Sidebar";
import { Topbar } from "../components/topbar/Topbar";
import { ErrorBoundary } from "../components/ui/ErrorBoundary";
import { useBigDataEditStore } from "../store/bigDataEdit.store";

export const AppLayout = () => {
  const location = useLocation();
  const bigDataEditing = useBigDataEditStore((s) => s.editingEnabled);
  const lockBigDataEdit = useBigDataEditStore((s) => s.lock);

  // Auto-lock Big Data "Enable Editing" only when navigating outside /big-data* pages
  useEffect(() => {
    const insideBigData =
      location.pathname === "/big-data" ||
      location.pathname.startsWith("/big-data/") ||
      location.pathname.startsWith("/utility-consumption/big-data");
    if (!insideBigData && bigDataEditing) {
      lockBigDataEdit();
    }
  }, [location.pathname, bigDataEditing, lockBigDataEdit]);

  return (
    <div className="min-h-screen bg-[#eaf4ff] dark:bg-slate-950 text-[#002b5c] dark:text-slate-100 transition-colors duration-300">
      <div className="flex">
        <Sidebar />
        <main className="scada-content min-h-screen flex-1 min-w-0 overflow-x-hidden">
          <Topbar />
          <div className="lg:hidden">
            <MobileNav />
          </div>
          <div className="px-3 sm:px-5 py-3.5 sm:py-5 lg:px-6">
            <ErrorBoundary>
              <Outlet />
            </ErrorBoundary>
          </div>
        </main>
      </div>
    </div>
  );
};

