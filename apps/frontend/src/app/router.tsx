import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AppLayout } from "./layout";
import { RequireAuth } from "./RequireAuth";
import Alarms from "../pages/Alarms";
import Analytics from "../pages/Analytics";
import Dashboard from "../pages/Dashboard";
import MachinesConfigPage from "../pages/settings/MachinesConfigPage";
import Devices from "../pages/Devices";
import Historian from "../pages/Historian";
import PlantLayout from "../pages/PlantLayout";
import Reports from "../pages/Reports";
import Settings from "../pages/Settings";
import Profile from "../pages/Profile";
import AdminPanel from "../pages/AdminPanel";
import AuditTrail from "../pages/AuditTrail";
import AuthLayout from "../pages/auth/AuthLayout";
import Login from "../pages/auth/Login";
import Register from "../pages/auth/Register";
import { MachineLayout } from "../pages/machines/MachineLayout";
import MachineOverview from "../pages/machines/MachineOverview";
import MachineStatistics from "../pages/machines/MachineStatistics";
import MachineMaintenance from "../pages/machines/MachineMaintenance";
import MachineShiftReport from "../pages/machines/MachineShiftReport";
import MachinePidDiagram from "../pages/machines/MachinePidDiagram";
import MachinesOverview from "../pages/machines/MachinesOverview";
import MachineGroupOverview from "../pages/machines/MachineGroupOverview";
import MachineHistorian from "../pages/machines/MachineHistorian";
import MachineAlarm from "../pages/machines/MachineAlarm";
import MachineEnergy from "../pages/machines/MachineEnergy";
import MachineConfig from "../pages/machines/MachineConfig";
import MachineAuditTrail from "../pages/machines/MachineAuditTrail";
import MachineTasks from "../pages/machines/MachineTasks";
import Approvals from "../pages/Approvals";

import MachineHealth from "../pages/MachineHealth";
import UtilityStatus from "../pages/UtilityStatus";
import Electricity from "../pages/utilities/Electricity";
import IncomingPln from "../pages/utilities/IncomingPln";
import PowerDistribution from "../pages/utilities/PowerDistribution";
import RealtimePowerConsumption from "../pages/utilities/RealtimePowerConsumption";
import ElectricityReport from "../pages/utilities/ElectricityReport";
import PmHealthMonitor from "../pages/utilities/PmHealthMonitor";
import WaterOverview from "../pages/utilities/WaterOverview";
import WaterDistribution from "../pages/utilities/WaterDistribution";
import WaterEnpiEnb from "../pages/utilities/WaterEnpiEnb";
import WaterEnergy from "../pages/utilities/WaterEnergy";
import WaterReport from "../pages/utilities/WaterReport";
import GasOverview from "../pages/utilities/GasOverview";
import GasDistribution from "../pages/utilities/GasDistribution";
import SteamDistribution from "../pages/utilities/SteamDistribution";
import GasConfig from "../pages/utilities/GasConfig";
import Hvac from "../pages/utilities/Hvac";
import Wwtp from "../pages/utilities/Wwtp";
import UtilityConfig from "../pages/utilities/UtilityConfig";
import UtilityOverview from "../pages/utilities/UtilityOverview";
import Billing from "../pages/utilities/Billing";
import UtilityBigData from "../pages/utilities/UtilityBigData";
import UtilityBigData2 from "../pages/utilities/UtilityBigData2";
import UtilityBigDataCep from "../pages/utilities/UtilityBigDataCep";
import UtilityBigDataInput from "../pages/utilities/UtilityBigDataInput";
import Tasks from "../pages/Tasks";

// ✅ IMPORT KOMPONEN CUSTOM TAB
import MachineCustomTab from "../pages/machines/MachineCustomTab";

export const AppRouter = () => {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<RequireAuth />}>
          <Route element={<AppLayout />}>
            <Route index element={<Dashboard />} />
            <Route path="dashboard" element={<Navigate to="/" replace />} />
            <Route path="tasks" element={<Tasks />} />
            <Route path="alarms" element={<Alarms />} />
            <Route path="historian" element={<Historian />} />
            <Route path="analytics" element={<Analytics />} />
            <Route path="plant-layout" element={<PlantLayout />} />
            <Route path="plant" element={<Navigate to="/plant-layout" replace />} />
            
            <Route path="machines">
              <Route index element={<MachinesOverview />} />
              <Route path=":groupId" element={<MachineGroupOverview />} />
              
              {/* Dynamic factory nested routing */}
              <Route path=":groupId/:factoryId/:unitId" element={<MachineLayout />}>
                <Route index element={<MachineOverview />} />
                <Route path="custom-tab/:tabId" element={<MachineCustomTab />} />
                <Route path="pid-diagram" element={<MachinePidDiagram />} />
                <Route path="tasks" element={<MachineTasks />} />
                <Route path="historian" element={<MachineHistorian />} />
                <Route path="statistics" element={<MachineStatistics />} />
                <Route path="maintenance" element={<MachineMaintenance />} />
                <Route path="shift-report" element={<MachineShiftReport />} />
                <Route path="alarm" element={<MachineAlarm />} />
                <Route path="energy" element={<MachineEnergy />} />
                <Route path="configuration" element={<MachineConfig />} />
                <Route path="audit-trail" element={<MachineAuditTrail />} />
              </Route>

              <Route path=":groupId/:unitId" element={<MachineLayout />}>
                <Route index element={<MachineOverview />} />
                
                {/* Route generic untuk semua custom tab */}
                <Route path="custom-tab/:tabId" element={<MachineCustomTab />} />

                {/* Route standar */}
                <Route path="pid-diagram" element={<MachinePidDiagram />} />
                <Route path="tasks" element={<MachineTasks />} />
                <Route path="historian" element={<MachineHistorian />} />
                <Route path="statistics" element={<MachineStatistics />} />
                <Route path="maintenance" element={<MachineMaintenance />} />
                <Route path="shift-report" element={<MachineShiftReport />} />
                <Route path="alarm" element={<MachineAlarm />} />
                <Route path="energy" element={<MachineEnergy />} />
                <Route path="configuration" element={<MachineConfig />} />
                <Route path="audit-trail" element={<MachineAuditTrail />} />
              </Route>
            </Route>

            <Route path="devices" element={<Devices />} />
            <Route path="reports" element={<Reports />} />
            <Route path="utility-status" element={<UtilityStatus />} />
            <Route path="utility" element={<UtilityOverview />} />
            <Route path="listrik">
              <Route index element={<Electricity />} />
              <Route path="incoming-pln" element={<IncomingPln />} />
              <Route path="incoming_pln" element={<Navigate to="/listrik/incoming-pln" replace />} />
              <Route path="incoming-fact-1" element={<IncomingPln />} />
              <Route path="incoming_fact_1" element={<Navigate to="/listrik/incoming-fact-1" replace />} />
              <Route path="incoming-fact-2" element={<IncomingPln />} />
              <Route path="incoming_fact_2" element={<Navigate to="/listrik/incoming-fact-2" replace />} />
              <Route path="distribusi" element={<PowerDistribution />} />
              <Route path="konsumsi-realtime" element={<RealtimePowerConsumption />} />
              <Route path="realtime-kw" element={<Navigate to="/listrik/konsumsi-realtime" replace />} />
              <Route path="report" element={<ElectricityReport />} />
              <Route path="pm-health" element={<PmHealthMonitor />} />
            </Route>
            <Route path="air">
              <Route index element={<WaterOverview />} />
              <Route path="distribusi" element={<WaterDistribution />} />
              <Route path="enpi-enb" element={<WaterEnpiEnb />} />
              <Route path="energy" element={<WaterEnergy />} />
              <Route path="laporan" element={<WaterReport />} />
              <Route path="report" element={<Navigate to="/air/laporan" replace />} />
            </Route>
            <Route path="gas">
              <Route index element={<GasOverview />} />
              <Route path="distribusi" element={<GasDistribution />} />
              <Route path="config" element={<GasConfig />} />
            </Route>
            <Route path="steam">
              <Route index element={<Navigate to="/steam/distribusi" replace />} />
              <Route path="distribusi" element={<SteamDistribution />} />
            </Route>
            <Route path="hvac" element={<Hvac />} />

            <Route path="wwtp" element={<Wwtp />} />
            <Route path="utility-config" element={<UtilityConfig />} />
            <Route path="utility-billing" element={<Billing />} />
            <Route path="big-data" element={<UtilityBigData />} />
            <Route path="big-data/dashboard-2" element={<UtilityBigData2 />} />
            <Route path="big-data/program-cep" element={<UtilityBigDataCep />} />
            <Route path="big-data/input-data" element={<UtilityBigDataInput />} />
            <Route path="utility-consumption/big-data" element={<Navigate to="/big-data" replace />} />
            <Route path="settings" element={<Settings />} />
            <Route path="settings/machines" element={<MachinesConfigPage />} />
            <Route path="approvals" element={<Approvals />} />

            <Route path="machine-health" element={<MachineHealth />} />
            <Route path="profile" element={<Profile />} />
            <Route path="admin" element={<AdminPanel />} />
            <Route path="audit-trail" element={<AuditTrail />} />
          </Route>
        </Route>
        <Route element={<AuthLayout />}>
          <Route path="login" element={<Login />} />
          <Route path="register" element={<Register />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
};