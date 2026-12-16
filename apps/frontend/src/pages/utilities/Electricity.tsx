import { useCallback, useEffect, useMemo, useRef, useState, memo } from "react";
import { createPortal } from "react-dom";
import { usePageActive } from "../../hooks/usePageActive";
import { PageHeader } from "../../components/ui/PageHeader";
import { Bar, Line } from "react-chartjs-2";
import "../../components/charts/chartjs";
import { DonutChart } from "../../components/charts/DonutChart";
import { machineGroups } from "../../data/machines";
import { buildTimeAwareSeries, buildTimeLabels, getElapsedIndex } from "../../utils/series";
import { getJson, postJson, deleteJson } from "../../services/api.client";
import { useConfigStore } from "../../store/config.store";
import { getSocket } from "../../services/socket.service";
import { useSystemStore } from "../../store/system.store";
import { ApiSourcesPanel } from "../machines/MachineConfig";
import { useAuthStore } from "../../store/auth.store";
import { canAccessConfigAndAudit, isSeniorUnitHeadOrAdmin } from "../../utils/roles";
import { ElectricityExportModal } from "../../components/electricity/ElectricityExportModal";
import { SeniorUnitHeadConfigModal, type ConsumptionFactCategory } from "../../components/electricity/SeniorUnitHeadConfigModal";
import { EquipmentConfigModal, type EquipmentDisplayItem } from "../../components/electricity/EquipmentConfigModal";
import { fetchAndSyncPmRegistry } from "../../data/pmMapping";
import {
  PltsWeatherSvgIcon,
  buildPltsWeatherTooltipLines,
  createPltsDistributedBarsPlugin,
  createPltsExternalTooltipHandler,
  createPltsWeatherIconsPlugin,
  destroyPltsExternalTooltip,
  getPltsWeatherMeta,
  isPltsRainWeatherKey,
  type PltsBarWeatherSlot,
  type PltsWeatherPayload
} from "../../components/electricity/pltsWeatherChart";
import { ErrorBoundary } from "../../components/ui/ErrorBoundary";
import {
  getMachineSeries
} from "../../data/equipmentSeriesData";


/* ═══════════ CONSTANTS ═══════════ */
/** Smooth waving 3-dot loading animation for SCADA badges & status labels */
const WaveDots = ({ className = "ml-1" }: { className?: string }) => (
  <span className={`scada-wave-dots ${className}`} aria-hidden="true">
    <span />
    <span />
    <span />
  </span>
);

const dailyEnergyTotal = machineGroups.reduce((sum, group) => {
  const energy = group.summaryCards.find((card) => card.label === "Total Energy")?.value ?? 0;
  return sum + energy;
}, 0);

const electricityRate = 1467;

const MONTH_NAMES_ID = [
  "Januari", "Februari", "Maret", "April", "Mei", "Juni",
  "Juli", "Agustus", "September", "Oktober", "November", "Desember"
];
const MONTH_SHORT_ID = [
  "Jan", "Feb", "Mar", "Apr", "Mei", "Jun",
  "Jul", "Agu", "Sep", "Okt", "Nov", "Des"
];
const DAY_NAMES_ID = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];

const AVAILABLE_YEARS = [2025, 2026];

const ranges = [
  { id: "ytd", label: "YTD", points: 12, type: "month" as const, scale: 30 },
  { id: "hour", label: "Per Jam", points: 24, type: "time" as const, scale: 1 / 24 },
  { id: "day", label: "Per Hari", points: 30, type: "day" as const, scale: 1 },
  { id: "month", label: "Per Bulan", points: 12, type: "month" as const, scale: 30 },
  { id: "custom", label: "Kustom", points: 30, type: "day" as const, scale: 1 }
] as const;

const formatCurrency = (value: number) =>
  new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);

const formatNumber = (value: number | undefined | null) => {
  const raw = Number(value ?? 0);
  if (isNaN(raw)) return "0";
  const val = Math.round(raw * 100) / 100;
  if (val > 0 && val < 1) {
    return val.toLocaleString("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 3 });
  }
  const hasFraction = Math.abs(val - Math.round(val)) > 0.001;
  return val.toLocaleString("id-ID", { minimumFractionDigits: hasFraction ? 1 : 0, maximumFractionDigits: 2 });
};

const getLocalTodayString = () => {
  const d = new Date();
  const yr = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const dy = String(d.getDate()).padStart(2, "0");
  return `${yr}-${mo}-${dy}`;
};

const formatPeakTs = (tsStr: string | Date | null | undefined) => {
  if (!tsStr) return "";
  const dateObj = typeof tsStr === "string" ? new Date(tsStr) : tsStr;
  if (isNaN(dateObj.getTime())) return "";
  const day = String(dateObj.getDate()).padStart(2, "0");
  const month = MONTH_SHORT_ID[dateObj.getMonth()] || "";
  const year = dateObj.getFullYear();
  const hrs = String(dateObj.getHours()).padStart(2, "0");
  const mins = String(dateObj.getMinutes()).padStart(2, "0");
  return `${day} ${month} ${year}, ${hrs}:${mins} WIB`;
};

const DEFAULT_PLN_API_URL = "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_pln";
const DEFAULT_WF1_API_URL = "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_wf1";
const DEFAULT_WF2_API_URL = "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_wf2";
const DEFAULT_PLTS_API_URL = "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_plts";
const DEFAULT_EW21_API_URL = "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_ew21";
const DEFAULT_EW22_API_URL = "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_ew22";
const DEFAULT_EW23_API_URL = "http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_ew23";

const ENDPOINT_MAP: Record<string, string> = {
  "electric_pln": DEFAULT_PLN_API_URL,
  "electric_wf1": DEFAULT_WF1_API_URL,
  "electric_wf2": DEFAULT_WF2_API_URL,
  "electric_plts": DEFAULT_PLTS_API_URL,
  "electric_ew21": DEFAULT_EW21_API_URL,
  "electric_ew22": DEFAULT_EW22_API_URL,
  "electric_ew23": DEFAULT_EW23_API_URL,
};

const DEFAULT_PLN_JSON_KEYS: Record<string, string> = {
  "pln/active_power": "Active_Power",
  "pln/reactive_power": "Reactive_Power_Total",
  "pln/apparent_power": "Apparent_Power_Total",
  "pln/power_factor": "Power_Factor",
  "pln/voltage": "Volt_LL",
  "pln/frequency": "Frequency",
  "pln/current_r": "Current_A",
  "pln/current_s": "Current_B",
  "pln/current_t": "Current_C",
  "pln/voltage_rn": "VoltAB",
  "pln/voltage_sn": "VoltBC",
  "pln/voltage_tn": "VoltCA",
  "pln/unbalance_v": "Volatage_Unbalance",
  "pln/unbalance_i": "Current_Umbalance",
  "electricity/p_grid": "Active_Power",
  "wf1/active_power": "Active_Power_Total",
  "wf2/active_power": "Active_Power_Total"
};

/* ═══════════ DEFAULT FACT CATEGORIES (MODULE LEVEL) ═══════════ */
const defaultFact1Categories: ConsumptionFactCategory[] = [
  { id: 101, config_type: "consumption_fact_1", config_key: "pm132", label: "PM132 — F1 MAIN SUPPLY QC OFFICE & LAB", value: { endpoint_url: "electric_ew21", json_key: "PM132", pm_id: "PM132", department: "Other", subArea: "QC Laboratory", kWh: 0, factory: "consumption_fact_1" }, sort_order: 1, enabled: true },
  { id: 102, config_type: "consumption_fact_1", config_key: "pm133", label: "PM133 — F1 MDP3", value: { endpoint_url: "electric_ew21", json_key: "PM133", pm_id: "PM133", department: "Utility", subArea: "Electrical Substation", kWh: 0, factory: "consumption_fact_1" }, sort_order: 2, enabled: true },
  { id: 103, config_type: "consumption_fact_1", config_key: "pm134", label: "PM134 — F1 WH 4 PENERANGAN", value: { endpoint_url: "electric_ew21", json_key: "PM134", pm_id: "PM134", department: "Other", subArea: "Warehouse", kWh: 0, factory: "consumption_fact_1" }, sort_order: 3, enabled: true },
  { id: 104, config_type: "consumption_fact_1", config_key: "pm135", label: "PM135 — F1 MDP-2", value: { endpoint_url: "electric_ew21", json_key: "PM135", pm_id: "PM135", department: "Utility", subArea: "Electrical Substation", kWh: 0, factory: "consumption_fact_1" }, sort_order: 4, enabled: true },
  { id: 105, config_type: "consumption_fact_1", config_key: "pm136", label: "PM136 — F1 MDP-1.2", value: { endpoint_url: "electric_ew21", json_key: "PM136", pm_id: "PM136", department: "Utility", subArea: "Electrical Substation", kWh: 0, factory: "consumption_fact_1" }, sort_order: 5, enabled: true },
  { id: 106, config_type: "consumption_fact_1", config_key: "pm138", label: "PM138 — F1 FULL COOLING WF1-U3", value: { endpoint_url: "electric_ew21", json_key: "PM138", pm_id: "PM138", department: "Utility", subArea: "Cooling Towers", kWh: 0, factory: "consumption_fact_1" }, sort_order: 6, enabled: true },
  { id: 107, config_type: "consumption_fact_1", config_key: "pm139", label: "PM139 — F1 MDP-1.1", value: { endpoint_url: "electric_ew21", json_key: "PM139", pm_id: "PM139", department: "Utility", subArea: "Electrical Substation", kWh: 0, factory: "consumption_fact_1" }, sort_order: 7, enabled: true },
  { id: 108, config_type: "consumption_fact_1", config_key: "pm140", label: "PM140 — F1 COMPRESSED AIR ZT-55", value: { endpoint_url: "electric_ew21", json_key: "PM140", pm_id: "PM140", department: "Utility", subArea: "Compressors", kWh: 0, factory: "consumption_fact_1" }, sort_order: 8, enabled: true },
  { id: 109, config_type: "consumption_fact_1", config_key: "pm151", label: "PM151 — F1 HVAC OFFICE ATAS", value: { endpoint_url: "electric_ew21", json_key: "PM151", pm_id: "PM151", department: "HVAC", subArea: "AHUs", kWh: 0, factory: "consumption_fact_1" }, sort_order: 9, enabled: true },
  { id: 110, config_type: "consumption_fact_1", config_key: "pm152", label: "PM152 — F1 COOLING TOWER PUMP WF1-U3", value: { endpoint_url: "electric_ew21", json_key: "PM152", pm_id: "PM152", department: "Utility", subArea: "Cooling Towers", kWh: 0, factory: "consumption_fact_1" }, sort_order: 10, enabled: true },
  { id: 111, config_type: "consumption_fact_1", config_key: "pm153", label: "PM153 — F1 HVAC-QC", value: { endpoint_url: "electric_ew21", json_key: "PM153", pm_id: "PM153", department: "HVAC", subArea: "AHUs", kWh: 0, factory: "consumption_fact_1" }, sort_order: 11, enabled: true },
  { id: 112, config_type: "consumption_fact_1", config_key: "pm154", label: "PM154 — F1 LIGHTING WH 1", value: { endpoint_url: "electric_ew21", json_key: "PM154", pm_id: "PM154", department: "Other", subArea: "Warehouse", kWh: 0, factory: "consumption_fact_1" }, sort_order: 12, enabled: true },
  { id: 113, config_type: "consumption_fact_1", config_key: "pm175", label: "PM175 — F1 ST3", value: { endpoint_url: "electric_ew21", json_key: "PM175", pm_id: "PM175", department: "Other", subArea: "Production Lines", kWh: 0, factory: "consumption_fact_1" }, sort_order: 13, enabled: true },
  { id: 114, config_type: "consumption_fact_1", config_key: "pm176", label: "PM176 — F1 QC LAB", value: { endpoint_url: "electric_ew21", json_key: "PM176", pm_id: "PM176", department: "Other", subArea: "QC Laboratory", kWh: 0, factory: "consumption_fact_1" }, sort_order: 14, enabled: true },
  { id: 115, config_type: "consumption_fact_1", config_key: "pm177", label: "PM177 — F1 CHILLER PREP DAIKIN BARAT", value: { endpoint_url: "electric_ew21", json_key: "PM177", pm_id: "PM177", department: "HVAC", subArea: "Chillers", kWh: 0, factory: "consumption_fact_1" }, sort_order: 15, enabled: true },
  { id: 116, config_type: "consumption_fact_1", config_key: "pm178", label: "PM178 — F1 CHILLER PREP DAIKIN TIMUR", value: { endpoint_url: "electric_ew21", json_key: "PM178", pm_id: "PM178", department: "HVAC", subArea: "Chillers", kWh: 0, factory: "consumption_fact_1" }, sort_order: 16, enabled: true },
  { id: 117, config_type: "consumption_fact_1", config_key: "pm179", label: "PM179 — F1 HVAC WH-3", value: { endpoint_url: "electric_ew21", json_key: "PM179", pm_id: "PM179", department: "HVAC", subArea: "Warehouse", kWh: 0, factory: "consumption_fact_1" }, sort_order: 17, enabled: true },
  { id: 118, config_type: "consumption_fact_1", config_key: "pm180", label: "PM180 — F1 CHILLER BP WF1-U3", value: { endpoint_url: "electric_ew21", json_key: "PM180", pm_id: "PM180", department: "HVAC", subArea: "Chillers", kWh: 0, factory: "consumption_fact_1" }, sort_order: 18, enabled: true },
  { id: 119, config_type: "consumption_fact_1", config_key: "pm181", label: "PM181 — F1 COOLING TOWER FAN WF1-U3", value: { endpoint_url: "electric_ew21", json_key: "PM181", pm_id: "PM181", department: "Utility", subArea: "Cooling Towers", kWh: 0, factory: "consumption_fact_1" }, sort_order: 19, enabled: true },
  { id: 120, config_type: "consumption_fact_1", config_key: "pm182", label: "PM182 — F1 COMPRESSED AIR ZT-30.1&2", value: { endpoint_url: "electric_ew21", json_key: "PM182", pm_id: "PM182", department: "Utility", subArea: "Compressors", kWh: 0, factory: "consumption_fact_1" }, sort_order: 20, enabled: true },
  { id: 121, config_type: "consumption_fact_1", config_key: "pm183", label: "PM183 — F1 COMPRESSED AIR ALE-30", value: { endpoint_url: "electric_ew21", json_key: "PM183", pm_id: "PM183", department: "Utility", subArea: "Compressors", kWh: 0, factory: "consumption_fact_1" }, sort_order: 21, enabled: true },
  { id: 122, config_type: "consumption_fact_1", config_key: "pm184", label: "PM184 — F1 BOILER 4", value: { endpoint_url: "electric_ew21", json_key: "PM184", pm_id: "PM184", department: "Utility", subArea: "Boiler", kWh: 0, factory: "consumption_fact_1" }, sort_order: 22, enabled: true },
  { id: 123, config_type: "consumption_fact_1", config_key: "pm185", label: "PM185 — F1 HVAC WF1U3", value: { endpoint_url: "electric_ew21", json_key: "PM185", pm_id: "PM185", department: "HVAC", subArea: "AHUs", kWh: 0, factory: "consumption_fact_1" }, sort_order: 23, enabled: true }
];

const defaultFact2Categories: ConsumptionFactCategory[] = [
  // EW22 (21 Units)
  { id: 201, config_type: "consumption_fact_2", config_key: "pm206", label: "PM206 — F2 COOLING FASE-1", value: { endpoint_url: "electric_ew22", json_key: "PM206", pm_id: "PM206", department: "Utility", subArea: "Cooling Towers", kWh: 0, factory: "consumption_fact_2" }, sort_order: 1, enabled: true },
  { id: 202, config_type: "consumption_fact_2", config_key: "pm205", label: "PM205 — F2 AHU WF2UI", value: { endpoint_url: "electric_ew22", json_key: "PM205", pm_id: "PM205", department: "HVAC", subArea: "AHUs", kWh: 0, factory: "consumption_fact_2" }, sort_order: 2, enabled: true },
  { id: 203, config_type: "consumption_fact_2", config_key: "pm203", label: "PM203 — F2 HEATER WF2U2", value: { endpoint_url: "electric_ew22", json_key: "PM203", pm_id: "PM203", department: "HVAC", subArea: "Cleanroom HVAC", kWh: 0, factory: "consumption_fact_2" }, sort_order: 3, enabled: true },
  { id: 204, config_type: "consumption_fact_2", config_key: "pm208", label: "PM208 — F2 WH 5", value: { endpoint_url: "electric_ew22", json_key: "PM208", pm_id: "PM208", department: "Other", subArea: "Warehouse", kWh: 0, factory: "consumption_fact_2" }, sort_order: 4, enabled: true },
  { id: 205, config_type: "consumption_fact_2", config_key: "pm207", label: "PM207 — F2 WH 6", value: { endpoint_url: "electric_ew22", json_key: "PM207", pm_id: "PM207", department: "Other", subArea: "Warehouse", kWh: 0, factory: "consumption_fact_2" }, sort_order: 5, enabled: true },
  { id: 206, config_type: "consumption_fact_2", config_key: "pm271", label: "PM271 — F2 CHILLER RTAC 250 (RO&HVAC)", value: { endpoint_url: "electric_ew22", json_key: "PM271", pm_id: "PM271", department: "HVAC", subArea: "Chillers", kWh: 0, factory: "consumption_fact_2" }, sort_order: 6, enabled: true },
  { id: 207, config_type: "consumption_fact_2", config_key: "pm272", label: "PM272 — F2 CHILLER RTAC 170 (RO)", value: { endpoint_url: "electric_ew22", json_key: "PM272", pm_id: "PM272", department: "HVAC", subArea: "Chillers", kWh: 0, factory: "consumption_fact_2" }, sort_order: 7, enabled: true },
  { id: 208, config_type: "consumption_fact_2", config_key: "pm274", label: "PM274 — F2 CHILLER RTAC 100 (BP)", value: { endpoint_url: "electric_ew22", json_key: "PM274", pm_id: "PM274", department: "HVAC", subArea: "Chillers", kWh: 0, factory: "consumption_fact_2" }, sort_order: 8, enabled: true },
  { id: 209, config_type: "consumption_fact_2", config_key: "pm273", label: "PM273 — RETURN SAMPLE QC", value: { endpoint_url: "electric_ew22", json_key: "PM273", pm_id: "PM273", department: "Other", subArea: "QC Laboratory", kWh: 0, factory: "consumption_fact_2" }, sort_order: 9, enabled: true },
  { id: 210, config_type: "consumption_fact_2", config_key: "pm201", label: "PM201 — F2 PUTR-1", value: { endpoint_url: "electric_ew22", json_key: "PM201", pm_id: "PM201", department: "Utility", subArea: "Electrical Substation", kWh: 0, factory: "consumption_fact_2" }, sort_order: 10, enabled: true },
  { id: 211, config_type: "consumption_fact_2", config_key: "pm209", label: "PM209 — F2 CHILLER - WF2U2", value: { endpoint_url: "electric_ew22", json_key: "PM209", pm_id: "PM209", department: "HVAC", subArea: "Chillers", kWh: 0, factory: "consumption_fact_2" }, sort_order: 11, enabled: true },
  { id: 212, config_type: "consumption_fact_2", config_key: "pm226", label: "PM226 — F2 WH-7", value: { endpoint_url: "electric_ew22", json_key: "PM226", pm_id: "PM226", department: "Other", subArea: "Warehouse", kWh: 0, factory: "consumption_fact_2" }, sort_order: 12, enabled: true },
  { id: 213, config_type: "consumption_fact_2", config_key: "pm202", label: "PM202 — F2 PUTR-2", value: { endpoint_url: "electric_ew22", json_key: "PM202", pm_id: "PM202", department: "Utility", subArea: "Electrical Substation", kWh: 0, factory: "consumption_fact_2" }, sort_order: 13, enabled: true },
  { id: 214, config_type: "consumption_fact_2", config_key: "pm288", label: "PM288 — F2 Penerangan PD", value: { endpoint_url: "electric_ew22", json_key: "PM288", pm_id: "PM288", department: "Other", subArea: "Warehouse", kWh: 0, factory: "consumption_fact_2" }, sort_order: 14, enabled: true },
  { id: 215, config_type: "consumption_fact_2", config_key: "pm229", label: "PM229 — F2 KOBELCO ALE-250", value: { endpoint_url: "electric_ew22", json_key: "PM229", pm_id: "PM229", department: "Utility", subArea: "Compressors", kWh: 0, factory: "consumption_fact_2" }, sort_order: 15, enabled: true },
  { id: 216, config_type: "consumption_fact_2", config_key: "pm210", label: "PM210 — F2 MAIN CRITICAL PANEL", value: { endpoint_url: "electric_ew22", json_key: "PM210", pm_id: "PM210", department: "Utility", subArea: "Electrical Substation", kWh: 0, factory: "consumption_fact_2" }, sort_order: 16, enabled: true },
  { id: 217, config_type: "consumption_fact_2", config_key: "pm215", label: "PM215 — F2 COOLING CRITICAL", value: { endpoint_url: "electric_ew22", json_key: "PM215", pm_id: "PM215", department: "Utility", subArea: "Cooling Towers", kWh: 0, factory: "consumption_fact_2" }, sort_order: 17, enabled: true },
  { id: 218, config_type: "consumption_fact_2", config_key: "pm213", label: "PM213 — F2 BOILER-5", value: { endpoint_url: "electric_ew22", json_key: "PM213", pm_id: "PM213", department: "Utility", subArea: "Boiler", kWh: 0, factory: "consumption_fact_2" }, sort_order: 18, enabled: true },
  { id: 219, config_type: "consumption_fact_2", config_key: "pm211", label: "PM211 — F2 PANEL OTOKLAF WF2U1", value: { endpoint_url: "electric_ew22", json_key: "PM211", pm_id: "PM211", department: "Other", subArea: "Autoclave", kWh: 0, factory: "consumption_fact_2" }, sort_order: 19, enabled: true },
  { id: 220, config_type: "consumption_fact_2", config_key: "pm214", label: "PM214 — F2 COMPRESSED AIR ATLAS", value: { endpoint_url: "electric_ew22", json_key: "PM214", pm_id: "PM214", department: "Utility", subArea: "Compressors", kWh: 0, factory: "consumption_fact_2" }, sort_order: 20, enabled: true },
  { id: 221, config_type: "consumption_fact_2", config_key: "pm212", label: "PM212 — F2 PANEL OTOKLAF WF2U2", value: { endpoint_url: "electric_ew22", json_key: "PM212", pm_id: "PM212", department: "Other", subArea: "Autoclave", kWh: 0, factory: "consumption_fact_2" }, sort_order: 21, enabled: true },
  // EW23 (10 Units)
  { id: 222, config_type: "consumption_fact_2", config_key: "pm319", label: "PM319 — F2 CHILLER RTAC-27S (PREP)", value: { endpoint_url: "electric_ew23", json_key: "PM319", pm_id: "PM319", department: "HVAC", subArea: "Chillers", kWh: 0, factory: "consumption_fact_2" }, sort_order: 22, enabled: true },
  { id: 223, config_type: "consumption_fact_2", config_key: "pm320", label: "PM320 — F2 WT-DU-PSG", value: { endpoint_url: "electric_ew23", json_key: "PM320", pm_id: "PM320", department: "Utility", subArea: "Water / WTP", kWh: 0, factory: "consumption_fact_2" }, sort_order: 23, enabled: true },
  { id: 224, config_type: "consumption_fact_2", config_key: "pm321", label: "PM321 — F2 AHU-1 - WF2U2", value: { endpoint_url: "electric_ew23", json_key: "PM321", pm_id: "PM321", department: "HVAC", subArea: "AHUs", kWh: 0, factory: "consumption_fact_2" }, sort_order: 24, enabled: true },
  { id: 225, config_type: "consumption_fact_2", config_key: "pm322", label: "PM322 — F2 AHU-2 - WF2U2", value: { endpoint_url: "electric_ew23", json_key: "PM322", pm_id: "PM322", department: "HVAC", subArea: "AHUs", kWh: 0, factory: "consumption_fact_2" }, sort_order: 25, enabled: true },
  { id: 226, config_type: "consumption_fact_2", config_key: "pm323", label: "PM323 — F2 PW GENERATION - RO", value: { endpoint_url: "electric_ew23", json_key: "PM323", pm_id: "PM323", department: "Utility", subArea: "Water / WTP", kWh: 0, factory: "consumption_fact_2" }, sort_order: 26, enabled: true },
  { id: 227, config_type: "consumption_fact_2", config_key: "pm325", label: "PM325 — F2 COOLING TOWER CT-FAN", value: { endpoint_url: "electric_ew23", json_key: "PM325", pm_id: "PM325", department: "Utility", subArea: "Cooling Towers", kWh: 0, factory: "consumption_fact_2" }, sort_order: 27, enabled: true },
  { id: 228, config_type: "consumption_fact_2", config_key: "pm324", label: "PM324 — F2 COOLING TOWER CT-PUMP", value: { endpoint_url: "electric_ew23", json_key: "PM324", pm_id: "PM324", department: "Utility", subArea: "Cooling Towers", kWh: 0, factory: "consumption_fact_2" }, sort_order: 28, enabled: true },
  { id: 229, config_type: "consumption_fact_2", config_key: "pm327", label: "PM327 — F2 PUTR-NEW", value: { endpoint_url: "electric_ew23", json_key: "PM327", pm_id: "PM327", department: "Utility", subArea: "Electrical Substation", kWh: 0, factory: "consumption_fact_2" }, sort_order: 29, enabled: true },
  { id: 230, config_type: "consumption_fact_2", config_key: "pm318", label: "PM318 — F2 COOLING FASE-2", value: { endpoint_url: "electric_ew23", json_key: "PM318", pm_id: "PM318", department: "Utility", subArea: "Cooling Towers", kWh: 0, factory: "consumption_fact_2" }, sort_order: 30, enabled: true },
  { id: 231, config_type: "consumption_fact_2", config_key: "pm337", label: "PM337 — F2 MCC BP 7", value: { endpoint_url: "electric_ew23", json_key: "PM337", pm_id: "PM337", department: "Other", subArea: "Production Lines", kWh: 0, factory: "consumption_fact_2" }, sort_order: 31, enabled: true }
];

/* ═══════════ SMALL ICON COMPONENTS ═══════════ */
const IconGrid = () => (
  <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z" />
  </svg>
);
const IconSolar = () => (
  <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="4" /><path d="M12 2v2" /><path d="M12 20v2" /><path d="m4.93 4.93 1.41 1.41" /><path d="m17.66 17.66 1.41 1.41" /><path d="M2 12h2" /><path d="M20 12h2" /><path d="m6.34 17.66-1.41 1.41" /><path d="m19.07 4.93-1.41 1.41" />
  </svg>
);
const IconGenset = () => (
  <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="6" width="18" height="12" rx="2" /><path d="M7 6V4" /><path d="M17 6V4" /><circle cx="12" cy="12" r="3" /><path d="M12 9v1.5" /><path d="M12 13.5V15" />
  </svg>
);
const IconPlant = () => (
  <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M4 5h6v6H4z" /><path d="M14 5h6v6h-6z" /><path d="M9 19h6" /><path d="M12 11v8" />
  </svg>
);
const IconMoney = () => (
  <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth="2" stroke="currentColor">
    <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v12m-3-2.818.879.659c1.171.879 3.07.879 4.242 0 1.172-.879 1.172-2.303 0-3.182C13.536 12.219 12.768 12 12 12c-.725 0-1.45-.22-2.003-.659-1.106-.879-1.106-2.303 0-3.182s2.9-.879 4.006 0l.415.33M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
  </svg>
);
const IconBolt = () => (
  <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth="2" stroke="currentColor">
    <path strokeLinecap="round" strokeLinejoin="round" d="m3.75 13.5 10.5-11.25L12 10.5h8.25L9.75 21.75 12 13.5H3.75Z" />
  </svg>
);
const IconSun = () => (
  <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth="2" stroke="currentColor">
    <path strokeLinecap="round" strokeLinejoin="round" d="M12 3v2.25m6.364.386-1.591 1.591M21 12h-2.25m-.386 6.364-1.591-1.591M12 18.75V21m-4.773-4.227-1.591 1.591M5.25 12H3m4.227-4.773L5.636 5.636M15.75 12a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0Z" />
  </svg>
);
const IconSettings = () => (
  <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth="2" stroke="currentColor">
    <path strokeLinecap="round" strokeLinejoin="round" d="M9.594 3.94c.09-.542.56-.94 1.11-.94h2.593c.55 0 1.02.398 1.11.94l.213 1.281c.063.374.313.686.645.87.074.04.147.083.22.127.325.196.72.257 1.075.124l1.217-.456a1.125 1.125 0 0 1 1.37.49l1.296 2.247a1.125 1.125 0 0 1-.26 1.431l-1.003.827c-.293.241-.438.613-.43.992a7.723 7.723 0 0 1 0 .255c-.008.378.137.75.43.991l1.004.827c.424.35.534.955.26 1.43l-1.298 2.247a1.125 1.125 0 0 1-1.369.491l-1.217-.456c-.355-.133-.75-.072-1.076.124a6.47 6.47 0 0 1-.22.128c-.331.183-.581.495-.644.869l-.213 1.281c-.09.543-.56.94-1.11.94h-2.594c-.55 0-1.019-.398-1.11-.94l-.213-1.281c-.062-.374-.312-.686-.644-.87a6.52 6.52 0 0 1-.22-.127c-.325-.196-.72-.257-1.076-.124l-1.217.456a1.125 1.125 0 0 1-1.369-.49l-1.297-2.247a1.125 1.125 0 0 1 .26-1.431l1.004-.827c.292-.24.437-.613.43-.991a6.932 6.932 0 0 1 0-.255c.007-.38-.138-.751-.43-.992l-1.004-.827a1.125 1.125 0 0 1-.26-1.43l1.297-2.247a1.125 1.125 0 0 1 1.37-.491l1.216.456c.356.133.751.072 1.076-.124.072-.044.146-.086.22-.128.332-.183.582-.495.644-.869l.214-1.28Z" />
    <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" />
  </svg>
);

/* ═══════════ SPARKLINE MINI CHART ═══════════ */
const Sparkline = ({ color = "#4ade80" }: { color?: string }) => {
  return null;
};

/* ═══════════ MONTHLY COMPARISON BAR CHART ═══════════ */
interface MonthlyBreakdownItem {
  day: number;
  pln: number;
  poi1: number;
  poi2: number;
  wbp: number;
  lwbp: number;
  distributedNote?: string;
}

const MonthlyComparisonBarChart = memo(function MonthlyComparisonBarChart({
  currentData,
  previousData,
  currentRanges,
  previousRanges,
  isDark,
  currMonthName,
  prevMonthName,
  selectorType,
  currentBreakdown,
  previousBreakdown,
  solarRate,
  pvRate,
  showPrevious = true,
  isZoomed = false
}: {
  currentData: number[];
  previousData: number[];
  currentRanges?: (string | null)[];
  previousRanges?: (string | null)[];
  isDark: boolean;
  currMonthName?: string;
  prevMonthName?: string;
  selectorType?: "all" | "pln" | "wf1" | "wf2" | "poi1" | "poi2";
  currentBreakdown?: MonthlyBreakdownItem[];
  previousBreakdown?: MonthlyBreakdownItem[];
  solarRate?: number;
  pvRate?: number;
  showPrevious?: boolean;
  isZoomed?: boolean;
}) {
  const daysInMonth = Math.max(currentData?.length || 0, previousData?.length || 0, 28);
  const dayLabels = useMemo(() => Array.from({ length: daysInMonth }, (_, i) => String(i + 1).padStart(2, "0")), [daysInMonth]);

  const paddedCurrentData = useMemo(() => {
    if (!currentData || currentData.length === 0) return new Array(daysInMonth).fill(0);
    if (currentData.length < daysInMonth) {
      return [...currentData, ...new Array(daysInMonth - currentData.length).fill(0)];
    }
    return currentData;
  }, [currentData, daysInMonth]);

  const paddedPreviousData = useMemo(() => {
    if (!previousData || previousData.length === 0) return new Array(daysInMonth).fill(0);
    if (previousData.length < daysInMonth) {
      return [...previousData, ...new Array(daysInMonth - previousData.length).fill(0)];
    }
    return previousData;
  }, [previousData, daysInMonth]);

  // Dynamic scale ceiling calculation based on peak value in the card
  // Provides clean, proportional headroom (e.g. 12 -> 15) so small values are clearly visible
  const dynamicMax = useMemo(() => {
    let peak = 0;
    if (selectorType === "all") {
      const curStacks = (currentBreakdown || []).map((b) => (Number(b.pln) || 0) + (Number(b.poi1) || 0) + (Number(b.poi2) || 0));
      const prevStacks = showPrevious
        ? (previousBreakdown || []).map((b) => (Number(b.pln) || 0) + (Number(b.poi1) || 0) + (Number(b.poi2) || 0))
        : [];
      peak = Math.max(0, ...curStacks, ...prevStacks);
    } else {
      const curVals = paddedCurrentData.map((v) => Number(v) || 0);
      const prevVals = showPrevious ? paddedPreviousData.map((v) => Number(v) || 0) : [];
      peak = Math.max(0, ...curVals, ...prevVals);
    }

    if (peak <= 0 || !isFinite(peak)) return 5;

    // Headroom target: ~20% to 25% above peak data point (e.g. 12 * 1.25 = 15.0 -> exactly 0-15)
    const target = peak * 1.25;
    const exponent = Math.floor(Math.log10(target));
    const magnitude = Math.pow(10, exponent);
    const normalized = target / magnitude;

    // Standard engineering scale steps: 1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 7.5, 8, 10
    const steps = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 7.5, 8, 10];
    let chosenStep = 10;
    for (const s of steps) {
      if (s >= normalized) {
        chosenStep = s;
        break;
      }
    }

    const calculatedMax = chosenStep * magnitude;
    return Number(calculatedMax.toPrecision(4));
  }, [selectorType, currentBreakdown, previousBreakdown, showPrevious, paddedCurrentData, paddedPreviousData]);

  const data = useMemo(() => {
    const barPct = isZoomed ? 0.68 : 0.55;
    const catPct = isZoomed ? 0.88 : 0.8;
    const barRadius = isZoomed ? 4 : 2;
    const plnPrevBg = isDark ? "rgba(100, 116, 139, 0.9)" : "rgba(71, 85, 105, 0.9)";
    const plnPrevHover = isDark ? "rgba(120, 136, 160, 1)" : "rgba(51, 65, 85, 1)";
    const pvPrevBg = isDark ? "rgba(203, 213, 225, 0.9)" : "rgba(190, 200, 214, 0.92)";
    const pvPrevHover = isDark ? "rgba(226, 232, 240, 1)" : "rgba(148, 163, 184, 1)";

    if (selectorType === "all") {
      const plnData = (currentBreakdown || []).map((b) => b.pln || 0);
      const solarData = (currentBreakdown || []).map((b) => (b.poi1 || 0) + (b.poi2 || 0));

      const plnPrevData = (previousBreakdown || []).map((b) => b.pln || 0);
      const solarPrevData = (previousBreakdown || []).map((b) => (b.poi1 || 0) + (b.poi2 || 0));
      const hasPrevBreakdown = plnPrevData.some((v) => v > 0) || solarPrevData.some((v) => v > 0);

      const paddedPlnPrev = plnPrevData.length < daysInMonth
        ? [...plnPrevData, ...new Array(daysInMonth - plnPrevData.length).fill(0)]
        : plnPrevData;
      const paddedSolarPrev = solarPrevData.length < daysInMonth
        ? [...solarPrevData, ...new Array(daysInMonth - solarPrevData.length).fill(0)]
        : solarPrevData;

      const prevDatasets = showPrevious
        ? hasPrevBreakdown
          ? [
              {
                label: prevMonthName ? `PLN Grid (${prevMonthName})` : "PLN Bulan Lalu",
                data: paddedPlnPrev,
                backgroundColor: plnPrevBg,
                hoverBackgroundColor: plnPrevHover,
                borderWidth: 0,
                borderRadius: { topLeft: 0, topRight: 0, bottomLeft: barRadius, bottomRight: barRadius },
                stack: "previous",
                barPercentage: barPct,
                categoryPercentage: catPct
              },
              {
                label: prevMonthName ? `Solar PLTS (${prevMonthName})` : "Solar Bulan Lalu",
                _isPrevDistributedTarget: true,
                data: paddedSolarPrev,
                backgroundColor: pvPrevBg,
                hoverBackgroundColor: pvPrevHover,
                borderWidth: 0,
                borderRadius: { topLeft: barRadius, topRight: barRadius, bottomLeft: 0, bottomRight: 0 },
                stack: "previous",
                barPercentage: barPct,
                categoryPercentage: catPct
              }
            ]
          : [
              {
                label: prevMonthName ? `Bulan Lalu (${prevMonthName})` : "Bulan Lalu",
                _isPrevDistributedTarget: true,
                data: paddedPreviousData,
                backgroundColor: plnPrevBg,
                hoverBackgroundColor: plnPrevHover,
                borderWidth: 0,
                borderRadius: barRadius,
                stack: "previous",
                barPercentage: barPct,
                categoryPercentage: catPct
              }
            ]
        : [];

      return {
        labels: dayLabels,
        datasets: [
          {
            label: "PLN Grid",
            data: plnData,
            backgroundColor: "rgba(59, 130, 246, 0.85)",
            hoverBackgroundColor: "rgba(37, 99, 235, 1)",
            borderWidth: 0,
            borderRadius: { topLeft: 0, topRight: 0, bottomLeft: barRadius, bottomRight: barRadius },
            stack: "current",
            barPercentage: barPct,
            categoryPercentage: catPct
          },
          {
            label: "Solar PLTS",
            _isPltsDistributedTarget: true,
            data: solarData,
            backgroundColor: "rgba(16, 185, 129, 0.85)",
            hoverBackgroundColor: "rgba(5, 150, 105, 1)",
            borderWidth: 0,
            borderRadius: { topLeft: barRadius, topRight: barRadius, bottomLeft: 0, bottomRight: 0 },
            stack: "current",
            barPercentage: barPct,
            categoryPercentage: catPct
          },
          ...prevDatasets
        ]
      };
    }

    const isPvSelector = selectorType === "poi1" || selectorType === "poi2";
    return {
      labels: dayLabels,
      datasets: [
        {
          label: currMonthName ? `Bulan Ini (${currMonthName})` : "Bulan Ini",
          _isPltsDistributedTarget: true,
          data: paddedCurrentData,
          backgroundColor: "rgba(59, 130, 246, 0.85)",
          hoverBackgroundColor: "rgba(37, 99, 235, 1)",
          borderWidth: 0,
          borderRadius: barRadius,
          stack: "current",
          barPercentage: barPct,
          categoryPercentage: catPct
        },
        ...(showPrevious ? [{
          label: prevMonthName ? `Bulan Lalu (${prevMonthName})` : "Bulan Lalu",
          _isPrevDistributedTarget: true,
          data: paddedPreviousData,
          backgroundColor: isPvSelector ? pvPrevBg : plnPrevBg,
          hoverBackgroundColor: isPvSelector ? pvPrevHover : plnPrevHover,
          borderWidth: 0,
          borderRadius: barRadius,
          stack: "previous",
          barPercentage: barPct,
          categoryPercentage: catPct
        }] : [])
      ]
    };
  }, [dayLabels, paddedCurrentData, paddedPreviousData, currMonthName, prevMonthName, selectorType, currentBreakdown, previousBreakdown, showPrevious, isZoomed, daysInMonth, isDark]);

  const innerIsDarkRef = useRef<boolean>(isDark);
  innerIsDarkRef.current = isDark;
  const monthlyDistributedFlags = useMemo(
    () =>
      Array.from({ length: daysInMonth }, (_, i) =>
        Boolean(currentBreakdown?.[i]?.distributedNote)
      ),
    [currentBreakdown, daysInMonth]
  );
  const monthlyDistributedFlagsRef = useRef<boolean[]>(monthlyDistributedFlags);
  monthlyDistributedFlagsRef.current = monthlyDistributedFlags;
  const monthlyPrevDistributedFlags = useMemo(
    () =>
      showPrevious
        ? Array.from({ length: daysInMonth }, (_, i) =>
            Boolean(previousBreakdown?.[i]?.distributedNote)
          )
        : [],
    [previousBreakdown, showPrevious, daysInMonth]
  );
  const monthlyPrevDistributedFlagsRef = useRef<boolean[]>(monthlyPrevDistributedFlags);
  monthlyPrevDistributedFlagsRef.current = monthlyPrevDistributedFlags;
  const monthlyDistributedPlugin = useMemo(
    () =>
      createPltsDistributedBarsPlugin(monthlyDistributedFlagsRef, innerIsDarkRef, {
        badgePlacement: "above",
        accentColor: "#0284c7",
        prevFlagsRef: monthlyPrevDistributedFlagsRef,
        prevAccentColor: "#475569"
      }),
    []
  );
  const innerExternalTooltipHandler = useMemo(
    () => createPltsExternalTooltipHandler(innerIsDarkRef),
    []
  );

  const options: any = useMemo(() => ({
    responsive: true,
    maintainAspectRatio: false,
    animation: {
      duration: 350,
      easing: "easeOutQuart"
    },
    transitions: {
      active: {
        animation: {
          duration: 180,
          easing: "easeOutQuad"
        }
      }
    },
    interaction: {
      mode: "index",
      intersect: false
    },
    plugins: {
      legend: {
        display: true,
        position: "bottom" as const,
        labels: {
          color: isDark ? "rgba(203, 213, 225, 0.95)" : "rgba(51, 65, 85, 0.95)",
          font: { size: isZoomed ? 14 : 11.5, weight: isZoomed ? "700" : "600" },
          usePointStyle: true,
          pointStyle: "rectRounded",
          padding: isZoomed ? 20 : 14,
          boxWidth: isZoomed ? 14 : 10,
          boxHeight: isZoomed ? 14 : 10
        }
      },
      tooltip: {
        enabled: false,
        external: innerExternalTooltipHandler,
        animation: {
          duration: 180,
          easing: "easeOutQuad"
        },
        filter: (tooltipItem: any) =>
          tooltipItem.raw !== null && tooltipItem.raw !== undefined && Number(tooltipItem.raw) > 0,
        callbacks: {
          title: (items: any[]) => {
            if (!items || items.length === 0) return "";
            const dayNum = String(items[0].dataIndex + 1).padStart(2, "0");
            return `Tanggal ${dayNum} ${currMonthName || "Bulan Utama"}`;
          },
          label: (ctx: any) => {
            const val = Number(ctx.parsed.y || 0);
            if (val <= 0) return null;
            const idx = ctx.dataIndex;
            const curVal = Number(paddedCurrentData[idx] || 0);
            const prevVal = Number(paddedPreviousData[idx] || 0);

            if (selectorType === "all") {
              if (ctx.dataset.stack === "current" && curVal > 0) {
                const pct = Math.round((val / curVal) * 100);
                return `${ctx.dataset.label}: ${val.toLocaleString("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 3 })} kWh (${pct}%)`;
              }
              if (ctx.dataset.stack === "previous" && prevVal > 0) {
                const pct = Math.round((val / prevVal) * 100);
                return `${ctx.dataset.label}: ${val.toLocaleString("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 3 })} kWh (${pct}%)`;
              }
            }
            return `${ctx.dataset.label}: ${val.toLocaleString("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 3 })} kWh`;
          },
          afterBody: (items: any[]) => {
            if (!items || items.length === 0) return [];
            const idx = items[0].dataIndex;
            const curVal = Number(paddedCurrentData[idx] || 0);
            const prevVal = Number(paddedPreviousData[idx] || 0);
            if (curVal <= 0 && (!showPrevious || prevVal <= 0)) return [];
            const lines: string[] = [];

            const currRange = currentRanges?.[idx] || null;
            const prevRange = previousRanges?.[idx] || null;
            if (curVal > 0 && currRange) {
              if (showPrevious && prevVal > 0 && prevRange) {
                lines.push(`Durasi ${currMonthName || "Bulan Ini"}: ${currRange}`);
                lines.push(`Durasi ${prevMonthName || "Bulan Lalu"}: ${prevRange}`);
              } else {
                lines.push(`Durasi Pembacaan: ${currRange}`);
              }
            } else if (showPrevious && prevVal > 0 && prevRange) {
              lines.push(`Durasi ${prevMonthName || "Bulan Lalu"}: ${prevRange}`);
            }

            if (selectorType === "all") {
              const b = currentBreakdown?.[idx];
              if (b && (b.poi1 > 0 || b.poi2 > 0)) {
                lines.push(`• Rincian PLTS ${currMonthName || "Bulan Ini"}: POI-1 ${b.poi1.toLocaleString("id-ID", { maximumFractionDigits: 2 })} | POI-2 ${b.poi2.toLocaleString("id-ID", { maximumFractionDigits: 2 })} kWh`);
                if (b.distributedNote) {
                  lines.push(`ℹ PLTS: ${b.distributedNote}`);
                }
              }
              const pb = previousBreakdown?.[idx];
              if (showPrevious && pb && (pb.poi1 > 0 || pb.poi2 > 0)) {
                lines.push(`• Rincian PLTS ${prevMonthName || "Pembanding"}: POI-1 ${pb.poi1.toLocaleString("id-ID", { maximumFractionDigits: 2 })} | POI-2 ${pb.poi2.toLocaleString("id-ID", { maximumFractionDigits: 2 })} kWh`);
                if (pb.distributedNote) {
                  lines.push(`ℹ ${prevMonthName || "Pembanding"}: ${pb.distributedNote}`);
                }
              }
              lines.push(`Total Konsumsi ${currMonthName || "Bulan Ini"}: ${curVal.toLocaleString("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 3 })} kWh`);
              if (showPrevious && prevVal > 0) {
                lines.push(`Total Konsumsi ${prevMonthName || "Pembanding"}: ${prevVal.toLocaleString("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 3 })} kWh`);
              }
            }

            if (showPrevious && prevVal > 0) {
              const diff = curVal - prevVal;
              const diffSign = diff > 0 ? "+" : "";
              const pct = ((diff / prevVal) * 100).toFixed(1);
              lines.push(`Selisih vs ${prevMonthName || "Bulan Pembanding"}: ${diffSign}${diff.toLocaleString("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 3 })} kWh (${diffSign}${pct}%)`);
            }

            if (selectorType === "pln" || selectorType === "wf1" || selectorType === "wf2") {
              const b = currentBreakdown?.[idx];
              if (b && (b.wbp > 0 || b.lwbp > 0)) {
                lines.push(`• LWBP: ${b.lwbp.toLocaleString("id-ID", { maximumFractionDigits: 1 })} | WBP: ${b.wbp.toLocaleString("id-ID", { maximumFractionDigits: 1 })} kWh`);
              }
              if (b?.distributedNote) {
                lines.push(`ℹ ${currMonthName || "Bulan Ini"}: ${b.distributedNote}`);
              }
              const pb = showPrevious ? previousBreakdown?.[idx] : undefined;
              if (pb?.distributedNote) {
                lines.push(`ℹ ${prevMonthName || "Pembanding"}: ${pb.distributedNote}`);
              }
            } else if (selectorType === "poi1" || selectorType === "poi2") {
              const b = currentBreakdown?.[idx];
              if (b) {
                const kwh = selectorType === "poi1" ? b.poi1 : b.poi2;
                const plnRate = solarRate || 1112;
                const currentPvRate = pvRate || 0;
                const pvCost = kwh * currentPvRate;
                const savings = kwh * (plnRate - currentPvRate);
                if (currentPvRate > 0) {
                  lines.push(`• Biaya PV: Rp ${pvCost.toLocaleString("id-ID", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
                }
                lines.push(`• Estimasi Hemat: Rp ${savings.toLocaleString("id-ID", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
                if (b.distributedNote) {
                  lines.push(`ℹ ${currMonthName || "Bulan Ini"}: ${b.distributedNote}`);
                }
              }
              const pb = showPrevious ? previousBreakdown?.[idx] : undefined;
              if (pb?.distributedNote) {
                lines.push(`ℹ ${prevMonthName || "Pembanding"}: ${pb.distributedNote}`);
              }
            }

            return lines;
          }
        }
      }
    },
    scales: {
      x: {
        stacked: true,
        grid: {
          display: isZoomed,
          color: isDark ? "rgba(51, 65, 85, 0.3)" : "rgba(203, 213, 225, 0.4)"
        },
        ticks: {
          color: isDark ? "rgba(203, 213, 225, 0.9)" : "rgba(51, 65, 85, 0.9)",
          font: {
            size: isZoomed ? 13 : 10.5,
            weight: isZoomed ? ("700" as const) : ("600" as const),
            family: "IBM Plex Mono, monospace"
          },
          padding: isZoomed ? 6 : 2,
          maxRotation: 0
        },
        ...(isZoomed ? {
          title: {
            display: true,
            text: `Hari / Tanggal (01 - ${dayLabels.length}) ${currMonthName || ""}`,
            color: isDark ? "rgba(148, 163, 184, 0.9)" : "rgba(71, 85, 105, 0.9)",
            font: { size: 12, weight: "700" as const },
            padding: { top: 8, bottom: 0 }
          }
        } : {})
      },
      y: {
        stacked: true,
        beginAtZero: true,
        min: 0,
        max: dynamicMax,
        grid: { color: isDark ? "rgba(51, 65, 85, 0.4)" : "rgba(203, 213, 225, 0.5)" },
        ticks: {
          maxTicksLimit: isZoomed ? 10 : 6,
          color: isDark ? "rgba(203, 213, 225, 0.9)" : "rgba(51, 65, 85, 0.9)",
          font: {
            size: isZoomed ? 13 : 10.5,
            weight: isZoomed ? ("700" as const) : ("600" as const),
            family: "IBM Plex Mono, monospace"
          },
          padding: isZoomed ? 8 : 4,
          callback: (v: number) => {
            if (v >= 1000) return `${(v / 1000).toFixed(1)}k`;
            if (Number.isInteger(v)) return `${v}`;
            if (v < 0.1 && v > 0) return `${Number(v.toFixed(3))}`;
            return `${Number(v.toFixed(2))}`;
          }
        },
        ...(isZoomed ? {
          title: {
            display: true,
            text: "Konsumsi Energi (kWh)",
            color: isDark ? "rgba(148, 163, 184, 0.9)" : "rgba(71, 85, 105, 0.9)",
            font: { size: 12, weight: "700" as const },
            padding: { top: 0, bottom: 8 }
          }
        } : {})
      }
    }
  }), [isDark, paddedCurrentData, paddedPreviousData, currentRanges, previousRanges, currMonthName, prevMonthName, selectorType, currentBreakdown, previousBreakdown, solarRate, pvRate, showPrevious, isZoomed, dayLabels, dynamicMax]);

  return <Bar data={data} options={options} plugins={[monthlyDistributedPlugin]} />;
});

const MonthlyComparisonChart = memo(function MonthlyComparisonChart({
  title,
  currentData,
  previousData,
  currentRanges,
  previousRanges,
  isDark,
  currMonthName,
  prevMonthName,
  selectorType,
  currentBreakdown,
  previousBreakdown,
  solarRate,
  pvRate,
  showPreviousControlled,
  onToggleShowPrevious,
  isLoading = false
}: {
  title: string;
  currentData: number[];
  previousData: number[];
  currentRanges?: (string | null)[];
  previousRanges?: (string | null)[];
  isDark: boolean;
  currMonthName?: string;
  prevMonthName?: string;
  selectorType?: "all" | "pln" | "wf1" | "wf2" | "poi1" | "poi2";
  currentBreakdown?: MonthlyBreakdownItem[];
  previousBreakdown?: MonthlyBreakdownItem[];
  solarRate?: number;
  pvRate?: number;
  showPreviousControlled?: boolean;
  onToggleShowPrevious?: (val: boolean) => void;
  isLoading?: boolean;
}) {
  const isControlled = typeof showPreviousControlled === "boolean";
  const [internalShowPrevious, setInternalShowPrevious] = useState(true);
  const showPrevious = isControlled ? showPreviousControlled : internalShowPrevious;

  const handleTogglePrevious = (val: boolean) => {
    if (!isControlled) {
      setInternalShowPrevious(val);
    }
    onToggleShowPrevious?.(val);
  };

  const [isZoomOpen, setIsZoomOpen] = useState(false);

  useEffect(() => {
    if (!isZoomOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setIsZoomOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isZoomOpen]);

  const currTotalKwh = useMemo(() => (currentData || []).reduce((sum, v) => sum + (Number(v) || 0), 0), [currentData]);
  const prevTotalKwh = useMemo(() => (previousData || []).reduce((sum, v) => sum + (Number(v) || 0), 0), [previousData]);
  const diffPct = useMemo(() => {
    if (prevTotalKwh <= 0) return null;
    return (((currTotalKwh - prevTotalKwh) / prevTotalKwh) * 100).toFixed(1);
  }, [currTotalKwh, prevTotalKwh]);

  // Daily average & peak day stats for the modal
  const peakDayInfo = useMemo(() => {
    let maxVal = 0;
    let maxIdx = -1;
    (currentData || []).forEach((v, idx) => {
      const val = Number(v) || 0;
      if (val > maxVal) {
        maxVal = val;
        maxIdx = idx;
      }
    });
    if (maxIdx < 0 || maxVal <= 0) return null;
    return { day: String(maxIdx + 1).padStart(2, "0"), val: maxVal };
  }, [currentData]);

  const avgKwh = useMemo(() => {
    const activeDays = (currentData || []).filter((v) => Number(v) > 0).length || 1;
    return currTotalKwh / activeDays;
  }, [currTotalKwh, currentData]);

  return (
    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm h-full flex-1 flex flex-col justify-between">
      <div className="flex flex-wrap items-start justify-between gap-3 mb-3 min-h-[56px]">
        {/* Top-Left: Title and Total kWh */}
        <div className="flex flex-col min-h-[46px] justify-between">
          <h4 className="text-xs font-bold uppercase tracking-wide text-slate-700 dark:text-slate-300 line-clamp-2" title={title}>{title}</h4>
          <div className="flex flex-wrap items-center gap-2 mt-1">
            {isLoading ? (
              <>
                <div className="h-6 w-28 bg-sky-500/20 dark:bg-sky-400/20 rounded-lg animate-pulse" />
                <div className="h-4 w-20 bg-slate-200 dark:bg-slate-700/70 rounded-full animate-pulse" />
              </>
            ) : (
              <>
                <span className="text-base font-extrabold font-mono text-[#1f6fb5] dark:text-sky-400">
                  {formatNumber(currTotalKwh)} <span className="text-xs font-semibold text-slate-400 dark:text-slate-500 font-sans">kWh</span>
                </span>
                {showPrevious && diffPct !== null && (
                  <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${
                    Number(diffPct) > 0
                      ? "bg-rose-500/10 text-rose-500 border border-rose-500/20"
                      : "bg-emerald-500/10 text-emerald-500 border border-emerald-500/20"
                  }`}>
                    {Number(diffPct) > 0 ? `+${diffPct}%` : `${diffPct}%`} vs {prevMonthName ? prevMonthName.split(" ")[0] : "pembanding"}
                  </span>
                )}
              </>
            )}
          </div>
        </div>

        {/* Top-Right: Month badge & Zoom Button */}
        <div className="flex flex-wrap items-center gap-2">
          {(currentBreakdown?.some((b) => Boolean(b.distributedNote)) ||
            (showPrevious && previousBreakdown?.some((b) => Boolean(b.distributedNote)))) && (
              <span
                title="Bar berpola garis diagonal menandakan konsumsi yang dibagi rata dari akumulasi lonjakan setelah koneksi power meter terputus"
                className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-[10.5px] font-semibold bg-sky-500/10 text-sky-700 dark:text-sky-300 border border-sky-500/25"
              >
                <span
                  className="inline-block w-3.5 h-2.5 rounded-[3px] border border-sky-500/60 shrink-0"
                  style={{
                    background:
                      "repeating-linear-gradient(-45deg, rgba(2,132,199,0.85) 0 2px, rgba(255,255,255,0.85) 2px 4px)"
                  }}
                />
                <span>
                  <strong>{selectorType === "all" || selectorType === "poi1" || selectorType === "poi2" ? "≈ Rata PLTS" : "≈ Rata"}</strong> = bagi rata pasca-disconnect
                </span>
              </span>
            )}
          {showPrevious && (
            isLoading ? (
              <div className="h-6 w-36 bg-amber-500/15 dark:bg-amber-400/15 rounded-lg animate-pulse" />
            ) : (
              <span className="px-2.5 py-1 rounded-lg text-xs font-mono font-semibold bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20">
                {prevMonthName || "Pembanding"}: <strong>{formatNumber(prevTotalKwh)}</strong> kWh
              </span>
            )
          )}
          <button
            type="button"
            onClick={() => setIsZoomOpen(true)}
            className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold text-sky-600 dark:text-sky-400 bg-sky-500/10 hover:bg-sky-500/20 border border-sky-500/20 transition cursor-pointer"
            title="Perbesar Tampilan Chart"
          >
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15M20.25 3.75h-4.5m4.5 0v4.5m0-4.5L15 9m5.25 11.25h-4.5m4.5 0v-4.5m0 4.5L15 15" />
            </svg>
            <span>Perbesar</span>
          </button>
        </div>
      </div>
      <div style={{ height: 280 }}>
        {isLoading ? (
          <div className="h-full w-full rounded-xl bg-slate-50/80 dark:bg-slate-800/40 border border-slate-100 dark:border-slate-800/70 p-4 flex flex-col justify-end gap-3 animate-pulse">
            <div className="flex items-end justify-between gap-1.5 h-48 px-2">
              {[42, 68, 55, 82, 64, 76, 48, 90, 72, 60, 84, 52].map((pct, idx) => (
                <div
                  key={idx}
                  className="flex-1 rounded-t-md bg-sky-500/15 dark:bg-sky-400/15"
                  style={{ height: `${pct}%` }}
                />
              ))}
            </div>
            <div className="flex items-center justify-center gap-2 text-[11px] font-bold text-sky-600/80 dark:text-sky-400/80">
              <span className="inline-flex items-center">Memuat data<WaveDots /></span>
            </div>
          </div>
        ) : (
          <MonthlyComparisonBarChart
            currentData={currentData}
            previousData={previousData}
            currentRanges={currentRanges}
            previousRanges={previousRanges}
            isDark={isDark}
            currMonthName={currMonthName}
            prevMonthName={prevMonthName}
            selectorType={selectorType}
            currentBreakdown={currentBreakdown}
            previousBreakdown={previousBreakdown}
            solarRate={solarRate}
            pvRate={pvRate}
            showPrevious={showPrevious}
          />
        )}
      </div>

      {/* Zoom Popup Modal - Balanced Large Modal (Portal to body for zero edge/top gap) */}
      {isZoomOpen && typeof document !== "undefined" && createPortal(
        <div
          className="fixed inset-0 z-[9990] m-0 flex items-center justify-center bg-slate-950/60 backdrop-blur-md p-3 sm:p-4 md:p-6 animate-in fade-in duration-200"
          onClick={() => setIsZoomOpen(false)}
        >
          <div
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl rounded-2xl flex flex-col overflow-hidden transition-all duration-150"
            style={{
              width: "92vw",
              maxWidth: "1540px",
              height: "88vh",
              maxHeight: "90vh",
              padding: "1.25rem 1.5rem"
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
              <div>
                <div className="flex items-center gap-2.5">
                  <h3 className="text-lg sm:text-xl md:text-2xl font-black text-slate-800 dark:text-white uppercase tracking-wide">
                    {title}
                  </h3>
                  <span className="text-xs px-3 py-1 rounded-full bg-sky-500/15 text-sky-600 dark:text-sky-400 border border-sky-500/30 font-extrabold tracking-wider uppercase">
                    Perbesar Chart
                  </span>
                </div>
                {/* KPI Metrics Strip */}
                <div className="flex flex-wrap items-center gap-2 sm:gap-3 mt-2">
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-xs text-slate-400 uppercase font-semibold">{currMonthName || "Bulan Utama"}:</span>
                    <span className="text-2xl sm:text-3xl font-black font-mono text-[#1f6fb5] dark:text-sky-400">
                      {formatNumber(currTotalKwh)} <span className="text-xs font-semibold text-slate-400 dark:text-slate-500">kWh</span>
                    </span>
                  </div>

                  {showPrevious && (
                    <span className="px-3 py-1 rounded-xl text-xs font-mono font-bold bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20">
                      {prevMonthName || "Pembanding"}: <strong>{formatNumber(prevTotalKwh)}</strong> kWh
                    </span>
                  )}

                  {showPrevious && diffPct !== null && (
                    <span className={`text-xs font-bold px-2.5 py-1 rounded-xl ${
                      Number(diffPct) > 0
                        ? "bg-rose-500/10 text-rose-500 border border-rose-500/20"
                        : "bg-emerald-500/10 text-emerald-500 border border-emerald-500/20"
                    }`}>
                      {Number(diffPct) > 0 ? `+${diffPct}%` : `${diffPct}%`} vs {prevMonthName ? prevMonthName.split(" ")[0] : "pembanding"}
                    </span>
                  )}

                  {!showPrevious && (
                    <span className="px-3 py-1 rounded-xl text-xs font-bold bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-700">
                      Mode Tunggal (Tanpa Pembanding)
                    </span>
                  )}

                  {avgKwh > 0 && (
                    <span className="hidden sm:inline-flex px-3 py-1 rounded-xl text-xs font-mono font-bold text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                      Rata-rata: <strong>{formatNumber(avgKwh)}</strong> kWh/hari
                    </span>
                  )}

                  {peakDayInfo && (
                    <span className="hidden md:inline-flex px-3 py-1 rounded-xl text-xs font-mono font-bold text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-500/20">
                      Puncak: <strong>Tgl {peakDayInfo.day} ({formatNumber(peakDayInfo.val)} kWh)</strong>
                    </span>
                  )}
                </div>
              </div>

              {/* Action Button Top Right */}
              <div className="flex items-center gap-2 sm:gap-3">
                {/* Close Button */}
                <button
                  type="button"
                  onClick={() => setIsZoomOpen(false)}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-xl shadow-sm transition cursor-pointer"
                  title="Tutup Modal (ESC)"
                >
                  <span>Tutup</span>
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
            </div>

            {/* Modal Body: Large Chart with comfortable height */}
            <div className="relative w-full flex-1 min-h-[420px] sm:min-h-[460px] pt-2">
              <MonthlyComparisonBarChart
                currentData={currentData}
                previousData={previousData}
                currentRanges={currentRanges}
                previousRanges={previousRanges}
                isDark={isDark}
                currMonthName={currMonthName}
                prevMonthName={prevMonthName}
                selectorType={selectorType}
                currentBreakdown={currentBreakdown}
                previousBreakdown={previousBreakdown}
                solarRate={solarRate}
                pvRate={pvRate}
                showPrevious={showPrevious}
                isZoomed={true}
              />
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
});

// Default Fallback Equipment Items (57 Standard Units with explicit factory mapping)
const DEFAULT_ALL_EQUIPMENT_DISPLAY_ITEMS: EquipmentDisplayItem[] = [
  // 1. Cooling Tower (7 Units)
  { id: 1, config_type: "equipment_display", config_key: "pm152", label: "Cooling Tower Pump WF1-U3", sort_order: 1, enabled: true, value: { pm_id: "PM152", seriesKey: "F1 COOLING TOWER PUMP WF1-U3", category: "cooling_tower", categoryLabel: "Cooling Tower", endpoint_url: "electric_ew21", factory: "wf1" } },
  { id: 2, config_type: "equipment_display", config_key: "pm181", label: "Cooling Tower Fan WF1-U3", sort_order: 2, enabled: true, value: { pm_id: "PM181", seriesKey: "F1 COOLING TOWER FAN WF1-U3", category: "cooling_tower", categoryLabel: "Cooling Tower", endpoint_url: "electric_ew21", factory: "wf1" } },
  { id: 3, config_type: "equipment_display", config_key: "pm206", label: "Cooling Fase-1 WF2", sort_order: 3, enabled: true, value: { pm_id: "PM206", seriesKey: "F2 COOLING FASE-1", category: "cooling_tower", categoryLabel: "Cooling Tower", endpoint_url: "electric_ew22", factory: "wf2" } },
  { id: 4, config_type: "equipment_display", config_key: "pm215", label: "Cooling Critical WF2", sort_order: 4, enabled: true, value: { pm_id: "PM215", seriesKey: "F2 COOLING CRITICAL", category: "cooling_tower", categoryLabel: "Cooling Tower", endpoint_url: "electric_ew22", factory: "wf2" } },
  { id: 5, config_type: "equipment_display", config_key: "pm318", label: "Cooling Fase-2 WF2", sort_order: 5, enabled: true, value: { pm_id: "PM318", seriesKey: "F2 COOLING FASE-2", category: "cooling_tower", categoryLabel: "Cooling Tower", endpoint_url: "electric_ew23", factory: "wf2" } },
  { id: 6, config_type: "equipment_display", config_key: "pm324", label: "Cooling Tower CT-Pump WF2", sort_order: 6, enabled: true, value: { pm_id: "PM324", seriesKey: "F2 COOLING TOWER CT-PUMP", category: "cooling_tower", categoryLabel: "Cooling Tower", endpoint_url: "electric_ew23", factory: "wf2" } },
  { id: 7, config_type: "equipment_display", config_key: "pm325", label: "Cooling Tower CT-Fan WF2", sort_order: 7, enabled: true, value: { pm_id: "PM325", seriesKey: "F2 COOLING TOWER CT-FAN", category: "cooling_tower", categoryLabel: "Cooling Tower", endpoint_url: "electric_ew23", factory: "wf2" } },

  // 2. Boiler (2 Units)
  { id: 8, config_type: "equipment_display", config_key: "pm184", label: "Boiler 4 WF1", sort_order: 8, enabled: true, value: { pm_id: "PM184", seriesKey: "F1 BOILER 4", category: "boiler", categoryLabel: "Boiler", endpoint_url: "electric_ew21", factory: "wf1" } },
  { id: 9, config_type: "equipment_display", config_key: "pm213", label: "Boiler-5 WF2", sort_order: 9, enabled: true, value: { pm_id: "PM213", seriesKey: "F2 BOILER-5", category: "boiler", categoryLabel: "Boiler", endpoint_url: "electric_ew22", factory: "wf2" } },

  // 3. Compressed Air (5 Units)
  { id: 10, config_type: "equipment_display", config_key: "pm140", label: "Compressed Air ZT-55 WF1", sort_order: 10, enabled: true, value: { pm_id: "PM140", seriesKey: "F1 COMPRESSED AIR ZT-55", category: "compressed_air", categoryLabel: "Compressed Air", endpoint_url: "electric_ew21", factory: "wf1" } },
  { id: 11, config_type: "equipment_display", config_key: "pm182", label: "Compressed Air ZT-30.1&2 WF1", sort_order: 11, enabled: true, value: { pm_id: "PM182", seriesKey: "F1 COMPRESSED AIR ZT-30.1&2", category: "compressed_air", categoryLabel: "Compressed Air", endpoint_url: "electric_ew21", factory: "wf1" } },
  { id: 12, config_type: "equipment_display", config_key: "pm183", label: "Compressed Air ALE-30 WF1", sort_order: 12, enabled: true, value: { pm_id: "PM183", seriesKey: "F1 COMPRESSED AIR ALE-30", category: "compressed_air", categoryLabel: "Compressed Air", endpoint_url: "electric_ew21", factory: "wf1" } },
  { id: 13, config_type: "equipment_display", config_key: "pm214", label: "Compressed Air Atlas WF2", sort_order: 13, enabled: true, value: { pm_id: "PM214", seriesKey: "F2 COMPRESSED AIR ATLAS", category: "compressed_air", categoryLabel: "Compressed Air", endpoint_url: "electric_ew22", factory: "wf2" } },
  { id: 14, config_type: "equipment_display", config_key: "pm229", label: "Kobelco ALE-250 WF2", sort_order: 14, enabled: true, value: { pm_id: "PM229", seriesKey: "F2 KOBELCO ALE-250", category: "compressed_air", categoryLabel: "Compressed Air", endpoint_url: "electric_ew22", factory: "wf2" } },

  // 4. Chiller (8 Units)
  { id: 15, config_type: "equipment_display", config_key: "pm177", label: "Chiller Prep Daikin Barat WF1", sort_order: 15, enabled: true, value: { pm_id: "PM177", seriesKey: "F1 CHILLER PREP DAIKIN BARAT", category: "chiller", categoryLabel: "Chiller", endpoint_url: "electric_ew21", factory: "wf1" } },
  { id: 16, config_type: "equipment_display", config_key: "pm178", label: "Chiller Prep Daikin Timur WF1", sort_order: 16, enabled: true, value: { pm_id: "PM178", seriesKey: "F1 CHILLER PREP DAIKIN TIMUR", category: "chiller", categoryLabel: "Chiller", endpoint_url: "electric_ew21", factory: "wf1" } },
  { id: 17, config_type: "equipment_display", config_key: "pm180", label: "Chiller BP WF1-U3", sort_order: 17, enabled: true, value: { pm_id: "PM180", seriesKey: "F1 CHILLER BP WF1-U3", category: "chiller", categoryLabel: "Chiller", endpoint_url: "electric_ew21", factory: "wf1" } },
  { id: 18, config_type: "equipment_display", config_key: "pm209", label: "Chiller - WF2U2", sort_order: 18, enabled: true, value: { pm_id: "PM209", seriesKey: "F2 CHILLER - WF2U2", category: "chiller", categoryLabel: "Chiller", endpoint_url: "electric_ew22", factory: "wf2" } },
  { id: 19, config_type: "equipment_display", config_key: "pm271", label: "Chiller RTAC 250 (RO & HVAC) WF2", sort_order: 19, enabled: true, value: { pm_id: "PM271", seriesKey: "F2 CHILLER RTAC 250 (RO&HVAC)", category: "chiller", categoryLabel: "Chiller", endpoint_url: "electric_ew22", factory: "wf2" } },
  { id: 20, config_type: "equipment_display", config_key: "pm272", label: "Chiller RTAC 170 (RO) WF2", sort_order: 20, enabled: true, value: { pm_id: "PM272", seriesKey: "F2 CHILLER RTAC 170 (RO)", category: "chiller", categoryLabel: "Chiller", endpoint_url: "electric_ew22", factory: "wf2" } },
  { id: 21, config_type: "equipment_display", config_key: "pm274", label: "Chiller RTAC 100 (BP) WF2", sort_order: 21, enabled: true, value: { pm_id: "PM274", seriesKey: "F2 CHILLER RTAC 100 (BP)", category: "chiller", categoryLabel: "Chiller", endpoint_url: "electric_ew22", factory: "wf2" } },
  { id: 22, config_type: "equipment_display", config_key: "pm319", label: "Chiller RTAC-275 (Prep) WF2", sort_order: 22, enabled: true, value: { pm_id: "PM319", seriesKey: "F2 CHILLER RTAC-275 (PREP)", category: "chiller", categoryLabel: "Chiller", endpoint_url: "electric_ew23", factory: "wf2" } },

  // 5. HVAC Warehouse & Penerangan (8 Units)
  { id: 23, config_type: "equipment_display", config_key: "pm134", label: "WH 4 Penerangan WF1", sort_order: 23, enabled: true, value: { pm_id: "PM134", seriesKey: "F1 WH 4 PENERANGAN", category: "hvac_wh", categoryLabel: "HVAC Warehouse & Penerangan", endpoint_url: "electric_ew21", factory: "wf1" } },
  { id: 24, config_type: "equipment_display", config_key: "pm154", label: "Lighting WH 1 WF1", sort_order: 24, enabled: true, value: { pm_id: "PM154", seriesKey: "F1 LIGHTING WH 1", category: "hvac_wh", categoryLabel: "HVAC Warehouse & Penerangan", endpoint_url: "electric_ew21", factory: "wf1" } },
  { id: 25, config_type: "equipment_display", config_key: "pm151", label: "HVAC Office Atas WF1", sort_order: 25, enabled: true, value: { pm_id: "PM151", seriesKey: "F1 HVAC OFFICE ATAS", category: "hvac_wh", categoryLabel: "HVAC Warehouse & Penerangan", endpoint_url: "electric_ew21", factory: "wf1" } },
  { id: 26, config_type: "equipment_display", config_key: "pm179", label: "HVAC WH-3 WF1", sort_order: 26, enabled: true, value: { pm_id: "PM179", seriesKey: "F1 HVAC WH-3", category: "hvac_wh", categoryLabel: "HVAC Warehouse & Penerangan", endpoint_url: "electric_ew21", factory: "wf1" } },
  { id: 27, config_type: "equipment_display", config_key: "pm207", label: "WH 6 WF2", sort_order: 27, enabled: true, value: { pm_id: "PM207", seriesKey: "F2 WH 6", category: "hvac_wh", categoryLabel: "HVAC Warehouse & Penerangan", endpoint_url: "electric_ew22", factory: "wf2" } },
  { id: 28, config_type: "equipment_display", config_key: "pm208", label: "WH 5 WF2", sort_order: 28, enabled: true, value: { pm_id: "PM208", seriesKey: "F2 WH 5", category: "hvac_wh", categoryLabel: "HVAC Warehouse & Penerangan", endpoint_url: "electric_ew22", factory: "wf2" } },
  { id: 29, config_type: "equipment_display", config_key: "pm226", label: "WH-7 WF2", sort_order: 29, enabled: true, value: { pm_id: "PM226", seriesKey: "F2 WH-7", category: "hvac_wh", categoryLabel: "HVAC Warehouse & Penerangan", endpoint_url: "electric_ew22", factory: "wf2" } },
  { id: 30, config_type: "equipment_display", config_key: "pm288", label: "Penerangan PD WF2", sort_order: 30, enabled: true, value: { pm_id: "PM288", seriesKey: "F2 Penerangan PD", category: "hvac_wh", categoryLabel: "HVAC Warehouse & Penerangan", endpoint_url: "electric_ew22", factory: "wf2" } },

  // 6. HVAC QC & Produksi (9 Units)
  { id: 31, config_type: "equipment_display", config_key: "pm138", label: "Full Cooling WF1-U3", sort_order: 31, enabled: true, value: { pm_id: "PM138", seriesKey: "F1 FULL COOLING WF1-U3", category: "hvac_qc", categoryLabel: "HVAC QC & Produksi", endpoint_url: "electric_ew21", factory: "wf1" } },
  { id: 32, config_type: "equipment_display", config_key: "pm153", label: "HVAC-QC WF1", sort_order: 32, enabled: true, value: { pm_id: "PM153", seriesKey: "F1 HVAC-QC", category: "hvac_qc", categoryLabel: "HVAC QC & Produksi", endpoint_url: "electric_ew21", factory: "wf1" } },
  { id: 33, config_type: "equipment_display", config_key: "pm185", label: "HVAC WF1U3", sort_order: 33, enabled: true, value: { pm_id: "PM185", seriesKey: "F1 HVAC WF1U3", category: "hvac_qc", categoryLabel: "HVAC QC & Produksi", endpoint_url: "electric_ew21", factory: "wf1" } },
  { id: 34, config_type: "equipment_display", config_key: "pm203", label: "Heater WF2U2", sort_order: 34, enabled: true, value: { pm_id: "PM203", seriesKey: "F2 HEATER WF2U2", category: "hvac_qc", categoryLabel: "HVAC QC & Produksi", endpoint_url: "electric_ew22", factory: "wf2" } },
  { id: 35, config_type: "equipment_display", config_key: "pm205", label: "AHU WF2UI", sort_order: 35, enabled: true, value: { pm_id: "PM205", seriesKey: "F2 AHU WF2UI", category: "hvac_qc", categoryLabel: "HVAC QC & Produksi", endpoint_url: "electric_ew22", factory: "wf2" } },
  { id: 36, config_type: "equipment_display", config_key: "pm273", label: "Return Sample QC WF2", sort_order: 36, enabled: true, value: { pm_id: "PM273", seriesKey: "RETURN SAMPLE QC", category: "hvac_qc", categoryLabel: "HVAC QC & Produksi", endpoint_url: "electric_ew22", factory: "wf2" } },
  { id: 37, config_type: "equipment_display", config_key: "pm321", label: "AHU-1 - WF2U2", sort_order: 37, enabled: true, value: { pm_id: "PM321", seriesKey: "F2 AHU-1 - WF2U2", category: "hvac_qc", categoryLabel: "HVAC QC & Produksi", endpoint_url: "electric_ew23", factory: "wf2" } },
  { id: 38, config_type: "equipment_display", config_key: "pm322", label: "AHU-2 - WF2U2", sort_order: 38, enabled: true, value: { pm_id: "PM322", seriesKey: "F2 AHU-2 - WF2U2", category: "hvac_qc", categoryLabel: "HVAC QC & Produksi", endpoint_url: "electric_ew23", factory: "wf2" } },
  { id: 39, config_type: "equipment_display", config_key: "pm132", label: "Main Supply QC Office & Lab WF1", sort_order: 39, enabled: true, value: { pm_id: "PM132", seriesKey: "F1 MAIN SUPPLY QC OFFICE & LAB", category: "hvac_qc", categoryLabel: "HVAC QC & Produksi", endpoint_url: "electric_ew21", factory: "wf1" } },

  // 7. Panel Distribusi & Water Treatment (15 Units)
  { id: 40, config_type: "equipment_display", config_key: "pm133", label: "MDP3 WF1", sort_order: 40, enabled: true, value: { pm_id: "PM133", seriesKey: "F1 MDP3", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew21", factory: "wf1" } },
  { id: 41, config_type: "equipment_display", config_key: "pm135", label: "MDP-2 WF1", sort_order: 41, enabled: true, value: { pm_id: "PM135", seriesKey: "F1 MDP-2", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew21", factory: "wf1" } },
  { id: 42, config_type: "equipment_display", config_key: "pm136", label: "MDP-1.2 WF1", sort_order: 42, enabled: true, value: { pm_id: "PM136", seriesKey: "F1 MDP-1.2", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew21", factory: "wf1" } },
  { id: 43, config_type: "equipment_display", config_key: "pm139", label: "MDP-1.1 WF1", sort_order: 43, enabled: true, value: { pm_id: "PM139", seriesKey: "F1 MDP-1.1", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew21", factory: "wf1" } },
  { id: 44, config_type: "equipment_display", config_key: "pm175", label: "ST3 WF1", sort_order: 44, enabled: true, value: { pm_id: "PM175", seriesKey: "F1 ST3", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew21", factory: "wf1" } },
  { id: 45, config_type: "equipment_display", config_key: "pm176", label: "QC Lab WF1", sort_order: 45, enabled: true, value: { pm_id: "PM176", seriesKey: "F1 QC LAB", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew21", factory: "wf1" } },
  { id: 46, config_type: "equipment_display", config_key: "pm201", label: "PUTR-1 WF2", sort_order: 46, enabled: true, value: { pm_id: "PM201", seriesKey: "F2 PUTR-1", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew22", factory: "wf2" } },
  { id: 47, config_type: "equipment_display", config_key: "pm202", label: "PUTR-2 WF2", sort_order: 47, enabled: true, value: { pm_id: "PM202", seriesKey: "F2 PUTR-2", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew22", factory: "wf2" } },
  { id: 48, config_type: "equipment_display", config_key: "pm210", label: "Main Critical Panel WF2", sort_order: 48, enabled: true, value: { pm_id: "PM210", seriesKey: "F2 MAIN CRITICAL PANEL", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew22", factory: "wf2" } },
  { id: 49, config_type: "equipment_display", config_key: "pm211", label: "Panel Otoklaf WF2U1", sort_order: 49, enabled: true, value: { pm_id: "PM211", seriesKey: "F2 PANEL OTOKLAF WF2U1", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew22", factory: "wf2" } },
  { id: 50, config_type: "equipment_display", config_key: "pm212", label: "Panel Otoklaf WF2U2", sort_order: 50, enabled: true, value: { pm_id: "PM212", seriesKey: "F2 PANEL OTOKLAF WF2U2", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew22", factory: "wf2" } },
  { id: 51, config_type: "equipment_display", config_key: "pm320", label: "WT-DU-PSG WF2", sort_order: 51, enabled: true, value: { pm_id: "PM320", seriesKey: "F2 WT-DU-PSG", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew23", factory: "wf2" } },
  { id: 52, config_type: "equipment_display", config_key: "pm323", label: "PW Generation - RO WF2", sort_order: 52, enabled: true, value: { pm_id: "PM323", seriesKey: "F2 PW GENERATION - RO", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew23", factory: "wf2" } },
  { id: 53, config_type: "equipment_display", config_key: "pm327", label: "PUTR-NEW WF2", sort_order: 53, enabled: true, value: { pm_id: "PM327", seriesKey: "F2 PUTR-NEW", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew23", factory: "wf2" } },
  { id: 54, config_type: "equipment_display", config_key: "pm337", label: "MCC BP 7 WF2", sort_order: 54, enabled: true, value: { pm_id: "PM337", seriesKey: "F2 MCC BP 7", category: "distribution", categoryLabel: "Panel Distribusi & Water Treatment", endpoint_url: "electric_ew23", factory: "wf2" } },

  // 8. Incoming Cubicles (3 Units)
  { id: 55, config_type: "equipment_display", config_key: "pm410", label: "Incoming Cubicle PLN (PM8000)", sort_order: 55, enabled: true, value: { pm_id: "PM410", seriesKey: "incoming cubicle pln", category: "cubicles", categoryLabel: "Incoming Cubicles", endpoint_url: "electric_pln", factory: "wf2" } },
  { id: 56, config_type: "equipment_display", config_key: "pm411", label: "Incoming Cubicle WF1 (PM5560)", sort_order: 56, enabled: true, value: { pm_id: "PM411", seriesKey: "incoming cubicle WF1", category: "cubicles", categoryLabel: "Incoming Cubicles", endpoint_url: "electric_wf1", factory: "wf1" } },
  { id: 57, config_type: "equipment_display", config_key: "pm412", label: "Incoming Cubicle WF2 (PM5560)", sort_order: 57, enabled: true, value: { pm_id: "PM412", seriesKey: "incoming cubicle WF2", category: "cubicles", categoryLabel: "Incoming Cubicles", endpoint_url: "electric_wf2", factory: "wf2" } }
];

function getFactoryOfEquipmentItem(item: EquipmentDisplayItem): "wf1" | "wf2" | "cubicles" | "other" {
  const f = item.value?.factory?.toLowerCase();
  if (f === "wf1" || f === "factory 1") return "wf1";
  if (f === "wf2" || f === "factory 2") return "wf2";
  if (item.value?.category === "cubicles") return "wf2";

  const s = `${item.label} ${item.value?.seriesKey || ""} ${item.value?.endpoint_url || ""}`.toLowerCase();
  if (s.includes("wf1") || s.includes("f1 ") || s.includes("ew21") || s.includes("electric_wf1")) return "wf1";
  if (s.includes("wf2") || s.includes("f2 ") || s.includes("ew22") || s.includes("ew23") || s.includes("electric_wf2") || s.includes("pln")) return "wf2";
  return "wf1";
}

const DynamicSelectionChart = memo(function DynamicSelectionChart({
  isDark,
  currMonthName,
  prevMonthName,
  currentYear,
  currentMonthIdx,
  compYear,
  compMonthIdx,
  allEquipmentItems
}: {
  isDark: boolean;
  currMonthName?: string;
  prevMonthName?: string;
  currentYear?: number;
  currentMonthIdx?: number;
  compYear?: number;
  compMonthIdx?: number;
  allEquipmentItems?: EquipmentDisplayItem[];
}) {
  const [factory, setFactory] = useState<"wf1" | "wf2" | "all">("wf1");
  const [selectedKey, setSelectedKey] = useState<string>("pm132");
  const [showPrevious, setShowPrevious] = useState(true);
  const [isZoomOpen, setIsZoomOpen] = useState(false);

  useEffect(() => {
    if (!isZoomOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setIsZoomOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isZoomOpen]);

  // Combined equipment pool: use allEquipmentItems passed from SectionHEquipment or fallback
  // CRITICAL REQUIREMENT: Do NOT filter out disabled items (enabled === false).
  // All items saved in database remain fully selectable in this monthly comparison card!
  const availableItems = useMemo(() => {
    const list = (allEquipmentItems && allEquipmentItems.length > 0)
      ? allEquipmentItems
      : DEFAULT_ALL_EQUIPMENT_DISPLAY_ITEMS;

    if (factory === "all") return list;
    return list.filter((it) => getFactoryOfEquipmentItem(it) === factory);
  }, [allEquipmentItems, factory]);

  // Keep selectedKey synchronized if factory switch or list change makes current key invalid
  useEffect(() => {
    if (availableItems.length === 0) return;
    const exists = availableItems.some((it) => it.config_key.toLowerCase() === selectedKey.toLowerCase());
    if (!exists) {
      setSelectedKey(availableItems[0].config_key);
    }
  }, [availableItems, selectedKey]);

  const selectedItem = useMemo(() => {
    return availableItems.find((it) => it.config_key.toLowerCase() === selectedKey.toLowerCase())
      || availableItems[0]
      || null;
  }, [availableItems, selectedKey]);

  const machineName = selectedItem?.value?.seriesKey || selectedItem?.label || "F1 MAIN SUPPLY QC OFFICE & LAB";
  const itemPmId = (selectedItem?.value?.pm_id || selectedItem?.config_key || "PM132").toUpperCase();
  const itemConfigKey = selectedItem?.config_key || "";
  const isItemHidden = selectedItem?.enabled === false;

  // Dynamic state from database
  const [dbData, setDbData] = useState<{
    currentData: number[];
    previousData: number[];
    currentRanges: (string | null)[];
    previousRanges: (string | null)[];
    currTotalKwh: number;
    prevTotalKwh: number;
    pmId?: string;
    hasData: boolean;
    loading: boolean;
  }>({
    currentData: [],
    previousData: [],
    currentRanges: [],
    previousRanges: [],
    currTotalKwh: 0,
    prevTotalKwh: 0,
    hasData: false,
    loading: false
  });

  const fetchMonthlyData = useCallback((force: boolean = false) => {
    const now = new Date();
    const cYear = currentYear ?? now.getFullYear();
    const cMonth = currentMonthIdx !== undefined ? currentMonthIdx + 1 : now.getMonth() + 1;
    const pYear = compYear ?? (cMonth === 1 ? cYear - 1 : cYear);
    const pMonth = compMonthIdx !== undefined ? compMonthIdx + 1 : (cMonth === 1 ? 12 : cMonth - 1);

    const currMonthStr = `${cYear}-${String(cMonth).padStart(2, "0")}`;
    const compMonthStr = `${pYear}-${String(pMonth).padStart(2, "0")}`;

    if (!force) {
      setDbData((prev) => ({ ...prev, loading: true }));
    }

    const query = new URLSearchParams({
      machine: machineName,
      pmId: itemPmId,
      configKey: itemConfigKey,
      currentMonth: currMonthStr,
      comparisonMonth: compMonthStr
    });
    if (force) {
      query.set("force", "true");
      query.set("_t", String(Date.now()));
    }

    return getJson<{
      pmId: string;
      label: string;
      currentMonth: { daily: number[]; dailyRanges?: (string | null)[]; totalKwh: number; hasData: boolean };
      comparisonMonth: { daily: number[]; dailyRanges?: (string | null)[]; totalKwh: number; hasData: boolean };
      hasData: boolean;
    }>(`/analytics/electricity/equipment-monthly?${query.toString()}`);
  }, [machineName, itemPmId, itemConfigKey, currentYear, currentMonthIdx, compYear, compMonthIdx]);

  useEffect(() => {
    let isCancelled = false;

    const loadData = (force: boolean = false) => {
      fetchMonthlyData(force)
        .then((res) => {
          if (!isCancelled && res) {
            setDbData({
              currentData: res.currentMonth?.daily || [],
              previousData: res.comparisonMonth?.daily || [],
              currentRanges: res.currentMonth?.dailyRanges || [],
              previousRanges: res.comparisonMonth?.dailyRanges || [],
              currTotalKwh: res.currentMonth?.totalKwh || 0,
              prevTotalKwh: res.comparisonMonth?.totalKwh || 0,
              pmId: res.pmId || itemPmId,
              hasData: Boolean(res.hasData),
              loading: false
            });
          }
        })
        .catch(() => {
          if (!isCancelled) {
            setDbData((prev) => ({ ...prev, loading: false }));
          }
        });
    };

    loadData(false);

    // Auto-refresh progressively when new minute/hour historian telemetry arrives for the active month
    const socket = getSocket();
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const handleProgressiveUpdate = () => {
      if (isCancelled) return;
      const now = new Date();
      const activeYear = currentYear ?? now.getFullYear();
      const activeMonthIdx = currentMonthIdx !== undefined ? currentMonthIdx : now.getMonth();
      if (activeYear === now.getFullYear() && activeMonthIdx === now.getMonth()) {
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          if (!isCancelled) loadData(true);
        }, 180);
      }
    };

    socket.on("electricity:update", handleProgressiveUpdate);
    socket.on("historian:minute_update", handleProgressiveUpdate);

    return () => {
      isCancelled = true;
      if (debounceTimer) clearTimeout(debounceTimer);
      socket.off("electricity:update", handleProgressiveUpdate);
      socket.off("historian:minute_update", handleProgressiveUpdate);
    };
  }, [fetchMonthlyData, itemPmId, currentYear, currentMonthIdx]);

  // Strictly factual data from database (no dummy sinusoidal fallback)
  const currentData = dbData.currentData || [];
  const previousData = dbData.previousData || [];
  const currTotalKwh = useMemo(() => currentData.reduce((sum, v) => sum + (Number(v) || 0), 0), [currentData]);
  const prevTotalKwh = useMemo(() => previousData.reduce((sum, v) => sum + (Number(v) || 0), 0), [previousData]);
  const diffPct = useMemo(() => {
    if (prevTotalKwh <= 0) return null;
    return (((currTotalKwh - prevTotalKwh) / prevTotalKwh) * 100).toFixed(1);
  }, [currTotalKwh, prevTotalKwh]);
  const hasData = (currentData.length > 0 && currentData.some(v => v > 0)) || (previousData.length > 0 && previousData.some(v => v > 0));

  const peakDayInfo = useMemo(() => {
    let maxVal = 0;
    let maxIdx = -1;
    (currentData || []).forEach((v, idx) => {
      const val = Number(v) || 0;
      if (val > maxVal) {
        maxVal = val;
        maxIdx = idx;
      }
    });
    if (maxIdx < 0 || maxVal <= 0) return null;
    return { day: String(maxIdx + 1).padStart(2, "0"), val: maxVal };
  }, [currentData]);

  const avgKwh = useMemo(() => {
    const activeDays = (currentData || []).filter((v) => Number(v) > 0).length || 1;
    return currTotalKwh / activeDays;
  }, [currTotalKwh, currentData]);

  return (
    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Top-Left: Title and Total kWh */}
        <div className="flex flex-col">
          <h4 className="text-xs font-bold uppercase tracking-wide text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
            <span>Konsumsi Bulanan Real Time (vs Bulan Pembanding)</span>
            <span className="text-sky-500 font-extrabold">› Sesuai Pilihan Mesin</span>
          </h4>
          <div className="flex items-center gap-2 mt-1">
            <span className="text-base font-extrabold font-mono text-[#1f6fb5] dark:text-sky-400">
              {formatNumber(currTotalKwh)} <span className="text-xs font-semibold text-slate-400 dark:text-slate-500">kWh</span>
            </span>
            {showPrevious && diffPct !== null && (
              <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${
                Number(diffPct) > 0
                  ? "bg-rose-500/10 text-rose-500 border border-rose-500/20"
                  : "bg-emerald-500/10 text-emerald-500 border border-emerald-500/20"
              }`}>
                {Number(diffPct) > 0 ? `+${diffPct}%` : `${diffPct}%`} vs bln lalu
              </span>
            )}
          </div>
        </div>

        {/* Top-Right: Controls */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Factory Selector */}
          <select
            value={factory}
            onChange={(e) => setFactory(e.target.value as "wf1" | "wf2" | "all")}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 px-2.5 py-1.5 text-xs font-bold text-[#002b5c] dark:text-slate-300 focus:outline-none cursor-pointer"
          >
            <option value="wf1">Factory 1</option>
            <option value="wf2">Factory 2</option>
            <option value="all">Semua Pabrik / Unit</option>
          </select>

          {/* Machine Selector */}
          <select
            value={selectedKey}
            onChange={(e) => setSelectedKey(e.target.value)}
            className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 px-2.5 py-1.5 text-xs font-bold text-[#002b5c] dark:text-slate-300 focus:outline-none cursor-pointer max-w-[280px]"
          >
            {availableItems.map((opt) => (
              <option key={opt.config_key} value={opt.config_key}>
                {opt.value?.seriesKey || opt.label}
              </option>
            ))}
          </select>

          {/* Checkbox perbandingan bulan sebelumnya */}
          <label className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold text-slate-700 dark:text-slate-200 bg-slate-100/80 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 hover:bg-slate-200/80 dark:hover:bg-slate-700 transition cursor-pointer select-none">
            <input
              type="checkbox"
              checked={showPrevious}
              onChange={(e) => setShowPrevious(e.target.checked)}
              className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 h-3.5 w-3.5 cursor-pointer accent-blue-600"
            />
            <span>Bulan Lalu</span>
          </label>

          {/* Status Indicator */}
          <span className="px-2 py-0.5 rounded text-[10px] font-extrabold uppercase bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 font-mono">
            TERHUBUNG API ({dbData.pmId || itemPmId})
          </span>

          {/* Hidden Card Indicator */}
          {isItemHidden && (
            <span
              className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20"
              title="Kartu equipment ini disembunyikan dari grid kartu di atas, namun tetap dapat diakses di kartu ini"
            >
              KARTU DISEMBUNYIKAN DI ATAS
            </span>
          )}

          {/* Zoom In Button */}
          <button
            type="button"
            onClick={() => setIsZoomOpen(true)}
            className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold text-sky-600 dark:text-sky-400 bg-sky-500/10 hover:bg-sky-500/20 border border-sky-500/20 transition cursor-pointer"
            title="Perbesar Tampilan Chart"
          >
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15M20.25 3.75h-4.5m4.5 0v4.5m0-4.5L15 9m5.25 11.25h-4.5m4.5 0v-4.5m0 4.5L15 15" />
            </svg>
            <span>Perbesar</span>
          </button>
        </div>
      </div>

      <div style={{ height: 280 }}>
        <MonthlyComparisonBarChart
          currentData={currentData}
          previousData={previousData}
          currentRanges={dbData.currentRanges}
          previousRanges={dbData.previousRanges}
          isDark={isDark}
          currMonthName={currMonthName}
          prevMonthName={prevMonthName}
          showPrevious={showPrevious}
        />
      </div>

      {/* Zoom Popup Modal - Balanced Large Modal (Portal to body for zero edge/top gap) */}
      {isZoomOpen && typeof document !== "undefined" && createPortal(
        <div
          className="fixed inset-0 z-[9990] m-0 flex items-center justify-center bg-slate-950/60 backdrop-blur-md p-3 sm:p-4 md:p-6 animate-in fade-in duration-200"
          onClick={() => setIsZoomOpen(false)}
        >
          <div
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl rounded-2xl flex flex-col overflow-hidden transition-all duration-150"
            style={{
              width: "90vw",
              maxWidth: "1480px",
              height: "85vh",
              maxHeight: "86vh",
              padding: "1.25rem 1.5rem"
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
              <div>
                <div className="flex items-center gap-2.5">
                  <h3 className="text-lg sm:text-xl md:text-2xl font-black text-slate-800 dark:text-white uppercase tracking-wide">
                    {machineName} ({dbData.pmId || itemPmId})
                  </h3>
                  <span className="text-xs px-3 py-1 rounded-full bg-sky-500/15 text-sky-600 dark:text-sky-400 border border-sky-500/30 font-extrabold tracking-wider uppercase">
                    Perbesar Chart
                  </span>
                  {isItemHidden && (
                    <span className="text-xs px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30 font-bold uppercase">
                      Kartu Disembunyikan Di Atas
                    </span>
                  )}
                </div>
                {/* KPI Metrics Strip */}
                <div className="flex flex-wrap items-center gap-2 sm:gap-3 mt-2">
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-xs text-slate-400 uppercase font-semibold">Bulan Ini:</span>
                    <span className="text-2xl sm:text-3xl font-black font-mono text-[#1f6fb5] dark:text-sky-400">
                      {formatNumber(currTotalKwh)} <span className="text-xs font-semibold text-slate-400 dark:text-slate-500">kWh</span>
                    </span>
                  </div>

                  {showPrevious && (
                    <span className="px-3 py-1 rounded-xl text-xs font-mono font-bold bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20">
                      {prevMonthName || "Bulan Lalu"}: <strong>{formatNumber(prevTotalKwh)}</strong> kWh
                    </span>
                  )}

                  {showPrevious && diffPct !== null && (
                    <span className={`text-xs font-bold px-2.5 py-1 rounded-xl ${
                      Number(diffPct) > 0
                        ? "bg-rose-500/10 text-rose-500 border border-rose-500/20"
                        : "bg-emerald-500/10 text-emerald-500 border border-emerald-500/20"
                    }`}>
                      {Number(diffPct) > 0 ? `+${diffPct}%` : `${diffPct}%`} vs bln lalu
                    </span>
                  )}

                  {avgKwh > 0 && (
                    <span className="hidden sm:inline-flex px-3 py-1 rounded-xl text-xs font-mono font-bold text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                      Rata-rata: <strong>{formatNumber(avgKwh)}</strong> kWh/hari
                    </span>
                  )}

                  {peakDayInfo && (
                    <span className="hidden md:inline-flex px-3 py-1 rounded-xl text-xs font-mono font-bold text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-500/20">
                      Puncak: <strong>Tgl {peakDayInfo.day} ({formatNumber(peakDayInfo.val)} kWh)</strong>
                    </span>
                  )}
                </div>
              </div>

              {/* Action Buttons Top Right */}
              <div className="flex items-center gap-2 sm:gap-3">
                <label className="flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-bold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 cursor-pointer select-none transition">
                  <input
                    type="checkbox"
                    checked={showPrevious}
                    onChange={(e) => setShowPrevious(e.target.checked)}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 h-4 w-4 cursor-pointer accent-blue-600"
                  />
                  <span>Bulan Lalu</span>
                </label>

                {/* Close Button */}
                <button
                  type="button"
                  onClick={() => setIsZoomOpen(false)}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 rounded-xl shadow-sm transition cursor-pointer"
                  title="Tutup Modal (ESC)"
                >
                  <span>Tutup</span>
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
            </div>

            {/* Modal Body: Large Chart with comfortable height */}
            <div className="relative w-full flex-1 min-h-[420px] sm:min-h-[460px] pt-2">
              <MonthlyComparisonBarChart
                currentData={currentData}
                previousData={previousData}
                currentRanges={dbData.currentRanges}
                previousRanges={dbData.previousRanges}
                isDark={isDark}
                currMonthName={currMonthName}
                prevMonthName={prevMonthName}
                showPrevious={showPrevious}
                isZoomed={true}
              />
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
});

interface SectionHEquipmentProps {
  isDark: boolean;
  currentMonthIdx: number;
  currentYear: number;
  onBatchDataLoaded?: (data: Record<string, any>) => void;
}

const SectionHEquipment = memo(function SectionHEquipment({
  isDark,
  currentMonthIdx,
  currentYear,
  onBatchDataLoaded
}: SectionHEquipmentProps) {
  const [compMonth, setCompMonth] = useState<number>(() => {
    return currentMonthIdx === 0 ? 11 : currentMonthIdx - 1;
  });
  const [compYear, setCompYear] = useState<number>(() => {
    return currentMonthIdx === 0 ? currentYear - 1 : currentYear;
  });

  const currMonthLabel = `${MONTH_NAMES_ID[currentMonthIdx]} ${currentYear}`;
  const compMonthLabel = `${MONTH_NAMES_ID[compMonth]} ${compYear}`;

  // Role check for Senior Unit Head
  const role = useAuthStore((state) => state.user?.role);
  const isSeniorUnitHead = isSeniorUnitHeadOrAdmin(role);
  const [isConfigModalOpen, setIsConfigModalOpen] = useState(false);

  // Synchronous cache retrieval from localStorage to guarantee instant load of saved order on refresh (zero flash/layout shift)
  const [configuredItems, setConfiguredItems] = useState<EquipmentDisplayItem[]>(() => {
    try {
      const raw = localStorage.getItem("scada_equipment_display_items_v1");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {}
    return [];
  });

  const [hasLoadedConfig, setHasLoadedConfig] = useState<boolean>(() => {
    try {
      const raw = localStorage.getItem("scada_equipment_display_items_v1");
      if (raw) {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) && parsed.length > 0;
      }
    } catch {}
    return false;
  });

  // Default Fallback Equipment Items (57 Standard Units)
  const ALL_DEFAULT_ITEMS: EquipmentDisplayItem[] = useMemo(() => DEFAULT_ALL_EQUIPMENT_DISPLAY_ITEMS, []);

  // Standard categories in default order
  const STANDARD_CATEGORIES = useMemo(() => [
    { key: "cooling_tower", defaultLabel: "Cooling Tower" },
    { key: "boiler", defaultLabel: "Boiler" },
    { key: "compressed_air", defaultLabel: "Compressed Air" },
    { key: "chiller", defaultLabel: "Chiller" },
    { key: "hvac_wh", defaultLabel: "HVAC Warehouse & Penerangan" },
    { key: "hvac_qc", defaultLabel: "HVAC QC & Produksi" },
    { key: "distribution", defaultLabel: "Panel Distribusi & Water Treatment" },
    { key: "cubicles", defaultLabel: "Incoming Cubicles" }
  ], []);

  // Edit Position Mode state
  const [isEditPositionMode, setIsEditPositionMode] = useState(false);
  const [draftConfiguredItems, setDraftConfiguredItems] = useState<EquipmentDisplayItem[]>([]);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [isSavingPosition, setIsSavingPosition] = useState(false);
  const [dragAction, setDragAction] = useState<"insert-left" | "swap" | "insert-right" | null>(null);

  // Drag and Drop state
  const [draggedItem, setDraggedItem] = useState<{
    configKey: string;
    pmId: string;
    sourceCategory: string;
    title: string;
  } | null>(null);
  const [activeDropCategory, setActiveDropCategory] = useState<string | null>(null);
  const [activeDropConfigKey, setActiveDropConfigKey] = useState<string | null>(null);
  const [dragToast, setDragToast] = useState<string | null>(null);

  // Category inline rename state
  const [editingCategoryKey, setEditingCategoryKey] = useState<string | null>(null);
  const [editingCategoryLabel, setEditingCategoryLabel] = useState<string>("");

  // Adding new custom category
  const [isAddingCategory, setIsAddingCategory] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState("");
  const [customCategoryKeys, setCustomCategoryKeys] = useState<Array<{ key: string; label: string }>>([]);

  // Fetch configured equipment items from database
  const loadConfiguredItems = useCallback(async () => {
    try {
      const res = await getJson<{ success: boolean; data: EquipmentDisplayItem[] }>(
        "/config/electricity/equipment-items"
      );
      if (res?.data && Array.isArray(res.data) && res.data.length > 0) {
        setConfiguredItems(res.data);
        setHasLoadedConfig(true);
        try {
          localStorage.setItem("scada_equipment_display_items_v1", JSON.stringify(res.data));
        } catch {}
      }
    } catch (e) {
      console.warn("Could not load equipment display config:", e);
    }
  }, []);

  useEffect(() => {
    void fetchAndSyncPmRegistry();
    loadConfiguredItems();
  }, [loadConfiguredItems]);

  const pendingNewEquipmentCount = useMemo(
    () =>
      configuredItems.filter(
        (i) => !i.enabled && Boolean(i.value?.is_registered_only || i.value?.is_new_pm)
      ).length,
    [configuredItems]
  );

  // Compute category groups dynamically (with live unit count and dynamic labels)
  const categoryGroups = useMemo(() => {
    // If not loaded and no items configured in cache, return empty array to prevent flashing default items
    if (!hasLoadedConfig && configuredItems.length === 0) {
      return [];
    }

    const sourceItems = (isEditPositionMode && draftConfiguredItems.length > 0)
      ? draftConfiguredItems
      : (hasLoadedConfig && configuredItems.length > 0 ? configuredItems : ALL_DEFAULT_ITEMS);
    const activeList = sourceItems.filter((i) => i.enabled !== false);

    const catMap = new Map<string, { label: string; items: any[] }>();

    // Seed standard categories first
    for (const sc of STANDARD_CATEGORIES) {
      catMap.set(sc.key, { label: sc.defaultLabel, items: [] });
    }

    // Seed custom categories added by user
    for (const cc of customCategoryKeys) {
      if (!catMap.has(cc.key)) {
        catMap.set(cc.key, { label: cc.label, items: [] });
      }
    }

    // Distribute items into categories
    for (const item of activeList) {
      const val = item.value || {};
      const catKey = val.category || "custom";
      const catLabel = val.categoryLabel || catMap.get(catKey)?.label || (catKey === "custom" ? "Equipment Kustom / Tambahan" : catKey);

      if (!catMap.has(catKey)) {
        catMap.set(catKey, { label: catLabel, items: [] });
      }

      const rawPm = (val.pm_id || item.config_key).toUpperCase();
      const resolvedPm = rawPm.startsWith("PM") ? rawPm : `PM_${rawPm}`;

      const catEntry = catMap.get(catKey)!;
      if (val.categoryLabel) catEntry.label = val.categoryLabel;

      catEntry.items.push({
        title: item.label,
        seriesKey: val.seriesKey || item.label.toUpperCase(),
        pmId: resolvedPm,
        configKey: item.config_key,
        sortOrder: item.sort_order ?? 0,
        category: catKey,
        categoryLabel: catEntry.label,
        span: val.span || "auto",
        align: val.align || "full",
        row: typeof val.row === "number" ? val.row : undefined
      });
    }

    // Sort items within each category and partition into auto-adjusting rows
    const groups: Array<{ key: string; label: string; items: any[]; rows: Array<{ rowIdx: number; items: any[] }> }> = [];
    for (const [key, val] of catMap.entries()) {
      val.items.sort((a, b) => a.sortOrder - b.sortOrder);
      if (STANDARD_CATEGORIES.some((sc) => sc.key === key) || val.items.length > 0 || customCategoryKeys.some((cc) => cc.key === key)) {
        // Group items into rows
        const rowMap = new Map<number, any[]>();
        val.items.forEach((item, idx) => {
          const r = typeof item.row === "number" ? item.row : Math.floor(idx / 4);
          item.row = r;
          if (!rowMap.has(r)) rowMap.set(r, []);
          rowMap.get(r)!.push(item);
        });

        const sortedRowKeys = Array.from(rowMap.keys()).sort((a, b) => a - b);
        const rows = sortedRowKeys.map((rKey, newRowIdx) => {
          const rowItems = rowMap.get(rKey)!;
          rowItems.forEach((it) => { it.row = newRowIdx; });
          return {
            rowIdx: newRowIdx,
            items: rowItems
          };
        });

        groups.push({
          key,
          label: val.label,
          items: val.items,
          rows
        });
      }
    }

    return groups;
  }, [isEditPositionMode, draftConfiguredItems, hasLoadedConfig, configuredItems, ALL_DEFAULT_ITEMS, STANDARD_CATEGORIES, customCategoryKeys]);

  const totalActiveCount = useMemo(() => {
    return categoryGroups.reduce((acc, cat) => acc + cat.items.length, 0);
  }, [categoryGroups]);

  // Edit Position handlers
  const handleStartEditPosition = () => {
    const currentBase = (hasLoadedConfig && configuredItems.length > 0)
      ? [...configuredItems]
      : [...ALL_DEFAULT_ITEMS];

    const initialDraft: any[] = [];
    let order = 1;
    categoryGroups.forEach((cg) => {
      cg.rows.forEach((row, rowIdx) => {
        row.items.forEach((item) => {
          const existing = currentBase.find((it) => it.config_key.toLowerCase() === item.configKey.toLowerCase());
          if (existing) {
            initialDraft.push({
              ...existing,
              sort_order: order++,
              value: {
                ...(existing.value || {}),
                category: cg.key,
                categoryLabel: cg.label,
                row: rowIdx,
                span: item.span || existing.value?.span || "full",
                align: item.align || existing.value?.align || "center"
              }
            });
          }
        });
      });
    });

    currentBase.forEach((it) => {
      if (!initialDraft.some((d) => d.config_key.toLowerCase() === it.config_key.toLowerCase())) {
        initialDraft.push({ ...it, sort_order: order++ });
      }
    });

    setDraftConfiguredItems(initialDraft);
    setHasUnsavedChanges(false);
    setIsEditPositionMode(true);
    setDragToast("Mode Atur Posisi Aktif: Tarik kartu untuk memindahkan (kiri/kanan untuk sisip, tengah untuk tukar posisi).");
    setTimeout(() => setDragToast(null), 4000);
  };

  const handleCancelEditPosition = () => {
    setIsEditPositionMode(false);
    setDraftConfiguredItems([]);
    setHasUnsavedChanges(false);
    setDraggedItem(null);
    setActiveDropCategory(null);
    setActiveDropConfigKey(null);
    setDragAction(null);
  };

  const handleSavePosition = async () => {
    const itemsToSave = draftConfiguredItems.length > 0
      ? draftConfiguredItems
      : (hasLoadedConfig && configuredItems.length > 0 ? configuredItems : ALL_DEFAULT_ITEMS);

    setIsSavingPosition(true);
    try {
      const payload = itemsToSave.map((it, idx) => ({
        config_key: it.config_key,
        label: it.label,
        category: it.value?.category || "custom",
        categoryLabel: it.value?.categoryLabel || "Kustom",
        row: typeof it.value?.row === "number" ? it.value.row : 0,
        span: it.value?.span || "full",
        align: it.value?.align || "center",
        sort_order: idx + 1
      }));

      const res = await postJson<{ success: boolean; count: number }>(
        "/config/electricity/equipment-items/reorder",
        { items: payload }
      );

      if (res?.success) {
        setConfiguredItems([...itemsToSave]);
        setHasLoadedConfig(true);
        try {
          localStorage.setItem("scada_equipment_display_items_v1", JSON.stringify(itemsToSave));
        } catch {}
        setIsEditPositionMode(false);
        setHasUnsavedChanges(false);
        setDraftConfiguredItems([]);
        setDragToast("✓ Posisi dan tata letak berhasil disimpan secara global dan disinkronkan ke semua pengguna.");
        setTimeout(() => setDragToast(null), 4000);
      }
    } catch (err: any) {
      console.error("Gagal menyimpan posisi equipment:", err);
      setDragToast("⚠️ Gagal menyimpan susunan posisi ke database. Silakan coba lagi.");
      setTimeout(() => setDragToast(null), 4000);
    } finally {
      setIsSavingPosition(false);
    }
  };

  // Single Card Layout Handlers (Span / Width and Alignment)
  const handleSetCardSpan = (configKey: string, span: "1" | "2" | "3" | "full") => {
    const currentItems = draftConfiguredItems.length > 0
      ? [...draftConfiguredItems]
      : ((hasLoadedConfig && configuredItems.length > 0) ? [...configuredItems] : [...ALL_DEFAULT_ITEMS]);
    const idx = currentItems.findIndex((i) => i.config_key.toLowerCase() === configKey.toLowerCase());
    if (idx === -1) return;

    currentItems[idx] = {
      ...currentItems[idx],
      value: {
        ...(currentItems[idx].value || {}),
        span
      }
    };

    setDraftConfiguredItems([...currentItems]);
    setHasUnsavedChanges(true);
    const spanLabels: Record<string, string> = {
      "1": "1 Kolom (25%)",
      "2": "2 Kolom (50%)",
      "3": "3 Kolom (75%)",
      "full": "Penuh (4 Kolom / 100%)"
    };
    setDragToast(`✓ Ukuran kartu: ${spanLabels[span] || span}`);
    setTimeout(() => setDragToast(null), 3000);
  };

  const handleSetCardAlign = (configKey: string, align: "left" | "center" | "right") => {
    const currentItems = draftConfiguredItems.length > 0
      ? [...draftConfiguredItems]
      : ((hasLoadedConfig && configuredItems.length > 0) ? [...configuredItems] : [...ALL_DEFAULT_ITEMS]);
    const idx = currentItems.findIndex((i) => i.config_key.toLowerCase() === configKey.toLowerCase());
    if (idx === -1) return;

    currentItems[idx] = {
      ...currentItems[idx],
      value: {
        ...(currentItems[idx].value || {}),
        align
      }
    };

    setDraftConfiguredItems([...currentItems]);
    setHasUnsavedChanges(true);
    const alignLabels: Record<string, string> = {
      left: "Rata Kiri",
      center: "Rata Tengah",
      right: "Rata Kanan"
    };
    setDragToast(`✓ Posisi kartu tunggal: ${alignLabels[align] || align}`);
    setTimeout(() => setDragToast(null), 3000);
  };

  // Drag and Drop event handlers
  const handleDragStart = (e: React.DragEvent, item: any, categoryKey: string) => {
    if (!isSeniorUnitHead || !isEditPositionMode) return;
    setDraggedItem({
      configKey: item.configKey,
      pmId: item.pmId,
      sourceCategory: categoryKey,
      title: item.title
    });
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", item.configKey);
  };

  const handleDragEnd = () => {
    setDraggedItem(null);
    setActiveDropCategory(null);
    setActiveDropConfigKey(null);
    setDragAction(null);
  };

  const handleDragOverCategory = (e: React.DragEvent, categoryKey: string) => {
    if (!draggedItem || !isEditPositionMode) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (activeDropCategory !== categoryKey) {
      setActiveDropCategory(categoryKey);
    }
  };

  const handleDragLeaveCategory = () => {
    // reset on drop or drag end
  };

  const handleDragOverCard = (e: React.DragEvent, categoryKey: string, targetConfigKey: string) => {
    if (!draggedItem || !isEditPositionMode) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "move";

    if (activeDropCategory !== categoryKey) setActiveDropCategory(categoryKey);

    if (draggedItem.configKey.toLowerCase() === targetConfigKey.toLowerCase()) {
      setActiveDropConfigKey(null);
      setDragAction(null);
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const relX = e.clientX - rect.left;
    const ratio = relX / Math.max(rect.width, 1);

    // Kiri < 30% -> Sisipkan di kiri; Kanan > 70% -> Sisipkan di kanan; Tengah 30%-70% -> Tukar posisi (Swap)
    let action: "insert-left" | "insert-right" | "swap";
    if (ratio < 0.30) {
      action = "insert-left";
    } else if (ratio > 0.70) {
      action = "insert-right";
    } else {
      action = "swap";
    }

    setActiveDropConfigKey(targetConfigKey);
    setDragAction(action);
  };

  const handleDropOnCard = (targetCategoryKey: string, targetConfigKey: string) => {
    if (!draggedItem || !isEditPositionMode) return;
    const { configKey: sourceKey, title: sourceTitle } = draggedItem;

    if (sourceKey.toLowerCase() === targetConfigKey.toLowerCase()) {
      handleDragEnd();
      return;
    }

    const currentItems = draftConfiguredItems.length > 0
      ? [...draftConfiguredItems]
      : ((hasLoadedConfig && configuredItems.length > 0) ? [...configuredItems] : [...ALL_DEFAULT_ITEMS]);

    // Build the visual rows map from current categoryGroups:
    let sourceCatKey: string | null = null;
    let sourceRowIdx = -1;
    let sourceColIdx = -1;

    let targetActualCatKey = targetCategoryKey;
    let targetRowIdx = -1;
    let targetColIdx = -1;

    const catRowsMap = new Map<string, string[][]>();
    categoryGroups.forEach((cg) => {
      const rows = cg.rows.map((r) => r.items.map((it) => it.configKey));
      catRowsMap.set(cg.key, rows);

      rows.forEach((rCards, rIdx) => {
        rCards.forEach((cKey, cIdx) => {
          if (cKey.toLowerCase() === sourceKey.toLowerCase()) {
            sourceCatKey = cg.key;
            sourceRowIdx = rIdx;
            sourceColIdx = cIdx;
          }
          if (cKey.toLowerCase() === targetConfigKey.toLowerCase()) {
            targetActualCatKey = cg.key;
            targetRowIdx = rIdx;
            targetColIdx = cIdx;
          }
        });
      });
    });

    if (!sourceCatKey || sourceRowIdx === -1 || targetRowIdx === -1) {
      handleDragEnd();
      return;
    }

    const sRows = catRowsMap.get(sourceCatKey)!;
    const tRows = catRowsMap.get(targetActualCatKey)!;

    const targetItemMeta = currentItems.find((it) => it.config_key.toLowerCase() === targetConfigKey.toLowerCase());
    const targetTitle = targetItemMeta?.label || targetConfigKey;

    const action = dragAction || "insert-right";

    if (action === "swap") {
      const temp = sRows[sourceRowIdx][sourceColIdx];
      sRows[sourceRowIdx][sourceColIdx] = tRows[targetRowIdx][targetColIdx];
      tRows[targetRowIdx][targetColIdx] = temp;
      setDragToast(`✓ Menukar posisi '${sourceTitle}' dengan '${targetTitle}'`);
    } else {
      // Sisipkan di kiri atau kanan target
      sRows[sourceRowIdx].splice(sourceColIdx, 1);

      // Re-find targetColIdx in tRows[targetRowIdx] because splicing in same row might shift index
      const curTargetColIdx = tRows[targetRowIdx].findIndex(
        (k) => k.toLowerCase() === targetConfigKey.toLowerCase()
      );

      if (curTargetColIdx !== -1) {
        const insertIdx = action === "insert-left" ? curTargetColIdx : curTargetColIdx + 1;
        tRows[targetRowIdx].splice(insertIdx, 0, sourceKey);
        setDragToast(
          `✓ Memindahkan '${sourceTitle}' ke sebelah ${action === "insert-left" ? "kiri" : "kanan"} '${targetTitle}' (Ukuran baris otomatis menyesuaikan)`
        );
      }
    }

    // Flatten rows back to draftConfiguredItems
    const nextDraft: any[] = [];
    let counter = 1;

    categoryGroups.forEach((cg) => {
      const catKey = cg.key;
      const rows = catRowsMap.get(catKey) || [];
      const nonEmptyRows = rows.filter((r) => r.length > 0);

      nonEmptyRows.forEach((rowCards, newRowIdx) => {
        rowCards.forEach((cKey) => {
          const item = currentItems.find((it) => it.config_key.toLowerCase() === cKey.toLowerCase());
          if (item) {
            nextDraft.push({
              ...item,
              sort_order: counter++,
              value: {
                ...(item.value || {}),
                category: catKey,
                categoryLabel: cg.label,
                row: newRowIdx
              }
            });
          }
        });
      });
    });

    setDraftConfiguredItems(nextDraft);
    setHasUnsavedChanges(true);
    handleDragEnd();
    setTimeout(() => setDragToast(null), 3500);
  };

  const handleDropOnNewRow = (categoryKey: string) => {
    if (!draggedItem || !isEditPositionMode) return;
    const { configKey: sourceKey, title: sourceTitle } = draggedItem;

    const currentItems = draftConfiguredItems.length > 0
      ? [...draftConfiguredItems]
      : ((hasLoadedConfig && configuredItems.length > 0) ? [...configuredItems] : [...ALL_DEFAULT_ITEMS]);

    const catRowsMap = new Map<string, string[][]>();
    let sourceCatKey: string | null = null;
    let sourceRowIdx = -1;
    let sourceColIdx = -1;

    categoryGroups.forEach((cg) => {
      const rows = cg.rows.map((r) => r.items.map((it) => it.configKey));
      catRowsMap.set(cg.key, rows);

      rows.forEach((rCards, rIdx) => {
        rCards.forEach((cKey, cIdx) => {
          if (cKey.toLowerCase() === sourceKey.toLowerCase()) {
            sourceCatKey = cg.key;
            sourceRowIdx = rIdx;
            sourceColIdx = cIdx;
          }
        });
      });
    });

    if (!sourceCatKey || sourceRowIdx === -1) {
      handleDragEnd();
      return;
    }

    const sRows = catRowsMap.get(sourceCatKey)!;
    sRows[sourceRowIdx].splice(sourceColIdx, 1);

    const tRows = catRowsMap.get(categoryKey) || [];
    tRows.push([sourceKey]);
    catRowsMap.set(categoryKey, tRows);

    const nextDraft: any[] = [];
    let counter = 1;

    categoryGroups.forEach((cg) => {
      const catKey = cg.key;
      const rows = catRowsMap.get(catKey) || [];
      const nonEmptyRows = rows.filter((r) => r.length > 0);

      nonEmptyRows.forEach((rowCards, newRowIdx) => {
        rowCards.forEach((cKey) => {
          const item = currentItems.find((it) => it.config_key.toLowerCase() === cKey.toLowerCase());
          if (item) {
            nextDraft.push({
              ...item,
              sort_order: counter++,
              value: {
                ...(item.value || {}),
                category: catKey,
                categoryLabel: cg.label,
                row: newRowIdx
              }
            });
          }
        });
      });
    });

    setDraftConfiguredItems(nextDraft);
    setHasUnsavedChanges(true);
    handleDragEnd();
    setDragToast(`✓ Memindahkan '${sourceTitle}' ke baris baru di bawah`);
    setTimeout(() => setDragToast(null), 3500);
  };

  const handleMoveCardToNewRow = (configKey: string, categoryKey: string) => {
    const currentItems = draftConfiguredItems.length > 0
      ? [...draftConfiguredItems]
      : ((hasLoadedConfig && configuredItems.length > 0) ? [...configuredItems] : [...ALL_DEFAULT_ITEMS]);

    const catRowsMap = new Map<string, string[][]>();
    let sourceCatKey: string | null = null;
    let sourceRowIdx = -1;
    let sourceColIdx = -1;

    categoryGroups.forEach((cg) => {
      const rows = cg.rows.map((r) => r.items.map((it) => it.configKey));
      catRowsMap.set(cg.key, rows);

      rows.forEach((rCards, rIdx) => {
        rCards.forEach((cKey, cIdx) => {
          if (cKey.toLowerCase() === configKey.toLowerCase()) {
            sourceCatKey = cg.key;
            sourceRowIdx = rIdx;
            sourceColIdx = cIdx;
          }
        });
      });
    });

    if (!sourceCatKey || sourceRowIdx === -1) return;

    const sRows = catRowsMap.get(sourceCatKey)!;
    sRows[sourceRowIdx].splice(sourceColIdx, 1);

    const tRows = catRowsMap.get(categoryKey) || [];
    tRows.push([configKey]);
    catRowsMap.set(categoryKey, tRows);

    const itemMeta = currentItems.find((it) => it.config_key.toLowerCase() === configKey.toLowerCase());
    const itemTitle = itemMeta?.label || configKey;

    const nextDraft: any[] = [];
    let counter = 1;

    categoryGroups.forEach((cg) => {
      const catKey = cg.key;
      const rows = catRowsMap.get(catKey) || [];
      const nonEmptyRows = rows.filter((r) => r.length > 0);

      nonEmptyRows.forEach((rowCards, newRowIdx) => {
        rowCards.forEach((cKey) => {
          const item = currentItems.find((it) => it.config_key.toLowerCase() === cKey.toLowerCase());
          if (item) {
            nextDraft.push({
              ...item,
              sort_order: counter++,
              value: {
                ...(item.value || {}),
                category: catKey,
                categoryLabel: cg.label,
                row: newRowIdx
              }
            });
          }
        });
      });
    });

    setDraftConfiguredItems(nextDraft);
    setHasUnsavedChanges(true);
    setDragToast(`✓ Memindahkan '${itemTitle}' ke baris baru di bawah`);
    setTimeout(() => setDragToast(null), 3500);
  };

  const handleDropOnCategory = (e: React.DragEvent, categoryKey: string) => {
    e.preventDefault();
    e.stopPropagation();
    if (!draggedItem || !isEditPositionMode) return;

    const { configKey: sourceKey, title: sourceTitle } = draggedItem;
    const currentItems = draftConfiguredItems.length > 0
      ? [...draftConfiguredItems]
      : ((hasLoadedConfig && configuredItems.length > 0) ? [...configuredItems] : [...ALL_DEFAULT_ITEMS]);

    const catRowsMap = new Map<string, string[][]>();
    let sourceCatKey: string | null = null;
    let sourceRowIdx = -1;
    let sourceColIdx = -1;

    categoryGroups.forEach((cg) => {
      const rows = cg.rows.map((r) => r.items.map((it) => it.configKey));
      catRowsMap.set(cg.key, rows);

      rows.forEach((rCards, rIdx) => {
        rCards.forEach((cKey, cIdx) => {
          if (cKey.toLowerCase() === sourceKey.toLowerCase()) {
            sourceCatKey = cg.key;
            sourceRowIdx = rIdx;
            sourceColIdx = cIdx;
          }
        });
      });
    });

    if (!sourceCatKey || sourceRowIdx === -1) {
      handleDragEnd();
      return;
    }

    const sRows = catRowsMap.get(sourceCatKey)!;
    sRows[sourceRowIdx].splice(sourceColIdx, 1);

    const tRows = catRowsMap.get(categoryKey) || [];
    if (tRows.length === 0 || tRows[tRows.length - 1].length >= 4) {
      tRows.push([sourceKey]);
    } else {
      tRows[tRows.length - 1].push(sourceKey);
    }
    catRowsMap.set(categoryKey, tRows);

    const targetGroup = categoryGroups.find((g) => g.key === categoryKey);
    const targetCategoryLabel = targetGroup ? targetGroup.label : categoryKey;

    const nextDraft: any[] = [];
    let counter = 1;

    categoryGroups.forEach((cg) => {
      const catKey = cg.key;
      const rows = catRowsMap.get(catKey) || [];
      const nonEmptyRows = rows.filter((r) => r.length > 0);

      nonEmptyRows.forEach((rowCards, newRowIdx) => {
        rowCards.forEach((cKey) => {
          const item = currentItems.find((it) => it.config_key.toLowerCase() === cKey.toLowerCase());
          if (item) {
            nextDraft.push({
              ...item,
              sort_order: counter++,
              value: {
                ...(item.value || {}),
                category: catKey,
                categoryLabel: cg.label,
                row: newRowIdx
              }
            });
          }
        });
      });
    });

    setDraftConfiguredItems(nextDraft);
    setHasUnsavedChanges(true);
    handleDragEnd();
    setDragToast(`✓ Memindahkan '${sourceTitle}' ke kategori ${targetCategoryLabel.toUpperCase()}`);
    setTimeout(() => setDragToast(null), 3500);
  };

  // Inline Category Rename
  const handleSaveCategoryRename = async (categoryKey: string) => {
    const trimmed = editingCategoryLabel.trim();
    if (!trimmed) {
      setEditingCategoryKey(null);
      return;
    }

    try {
      await postJson("/config/electricity/equipment-items/rename-category", {
        category: categoryKey,
        newCategoryLabel: trimmed
      });

      setConfiguredItems((prev) =>
        prev.map((item) => {
          if ((item.value?.category || "") === categoryKey) {
            return {
              ...item,
              value: {
                ...item.value,
                categoryLabel: trimmed
              }
            };
          }
          return item;
        })
      );

      setCustomCategoryKeys((prev) =>
        prev.map((c) => (c.key === categoryKey ? { ...c, label: trimmed } : c))
      );

      setDragToast(`✓ Nama kategori berhasil diubah menjadi '${trimmed.toUpperCase()}'`);
      setTimeout(() => setDragToast(null), 3500);
    } catch (err: any) {
      console.error("Gagal mengubah nama kategori:", err);
    } finally {
      setEditingCategoryKey(null);
    }
  };

  // Add new category
  const handleCreateNewCategory = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newCategoryName.trim();
    if (!trimmed) {
      setIsAddingCategory(false);
      return;
    }

    const newKey = `cat_${Date.now()}`;
    setCustomCategoryKeys((prev) => [...prev, { key: newKey, label: trimmed }]);
    setNewCategoryName("");
    setIsAddingCategory(false);

    setDragToast(`✓ Kategori baru '${trimmed.toUpperCase()}' berhasil ditambahkan. Silakan tarik kartu ke kategori ini.`);
    setTimeout(() => setDragToast(null), 3500);
  };

  // Helper for responsive grid column count per row of cards
  // 1 card in row -> 1 column full width (100%)
  // 2 cards in row -> 2 columns (50% each)
  // 3 cards in row -> 3 columns (33.33% each)
  // 4 cards in row -> 4 columns (25% each)
  const getRowGridClass = (itemCount: number) => {
    if (itemCount <= 1) return "w-full";
    if (itemCount === 2) return "grid gap-6 grid-cols-1 md:grid-cols-2";
    if (itemCount === 3) return "grid gap-6 grid-cols-1 md:grid-cols-3";
    return "grid gap-6 grid-cols-1 sm:grid-cols-2 lg:grid-cols-4";
  };
  const getCategoryGridClass = (_catKey: string, itemCount: number) => getRowGridClass(itemCount);

  // Dynamic state from database batch endpoint
  const [batchData, setBatchData] = useState<Record<string, {
    pmId: string;
    label: string;
    current: number[];
    previous: number[];
    currentRanges?: (string | null)[];
    previousRanges?: (string | null)[];
    currTotalKwh: number;
    prevTotalKwh: number;
    hasData: boolean;
  }>>({});
  const [loading, setLoading] = useState(true);

  const fetchEquipmentBatch = useCallback((force = false) => {
    if (!force) setLoading(true);
    const currMonthStr = `${currentYear}-${String(currentMonthIdx + 1).padStart(2, "0")}`;
    const compMonthStr = `${compYear}-${String(compMonth + 1).padStart(2, "0")}`;
    const forceQuery = force ? `&force=true&_t=${Date.now()}` : "";
    getJson<{
      success: boolean;
      currentMonth: string;
      comparisonMonth: string;
      daysInCurrent: number;
      daysInComparison: number;
      data: Record<string, any>;
    }>(`/analytics/electricity/equipment-monthly-batch?currentMonth=${currMonthStr}&comparisonMonth=${compMonthStr}${forceQuery}`)
      .then((res) => {
        if (res?.data) {
          setBatchData(res.data);
          onBatchDataLoaded?.(res.data);
        }
        setLoading(false);
      })
      .catch((err) => {
        console.error("Failed to load equipment monthly batch data:", err);
        setLoading(false);
      });
  }, [currentYear, currentMonthIdx, compYear, compMonth, onBatchDataLoaded]);

  useEffect(() => {
    let isCancelled = false;
    fetchEquipmentBatch(false);

    // Auto-refresh when new minute or hourly historian telemetry arrives via websocket
    const socket = getSocket();
    let batchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
    const handleUpdate = () => {
      if (isCancelled) return;
      const now = new Date();
      if (currentYear === now.getFullYear() && currentMonthIdx === now.getMonth()) {
        if (batchDebounceTimer) clearTimeout(batchDebounceTimer);
        batchDebounceTimer = setTimeout(() => {
          if (!isCancelled) fetchEquipmentBatch(true);
        }, 180);
      }
    };
    socket.on("electricity:update", handleUpdate);
    socket.on("historian:minute_update", handleUpdate);

    // Auto-refresh equipment items on database update (synced across all devices/accounts)
    const handleConfigUpdate = () => {
      if (isCancelled) return;
      void fetchAndSyncPmRegistry();
      if (!isEditPositionMode) {
        loadConfiguredItems();
      }
      fetchEquipmentBatch(true);
    };
    socket.on("electricity:equipment_config_updated", handleConfigUpdate);
    socket.on("electricity:pm_registry_updated", handleConfigUpdate);

    return () => {
      isCancelled = true;
      if (batchDebounceTimer) clearTimeout(batchDebounceTimer);
      socket.off("electricity:update", handleUpdate);
      socket.off("historian:minute_update", handleUpdate);
      socket.off("electricity:equipment_config_updated", handleConfigUpdate);
      socket.off("electricity:pm_registry_updated", handleConfigUpdate);
    };
  }, [fetchEquipmentBatch, currentYear, currentMonthIdx, isEditPositionMode, loadConfiguredItems]);

  const renderCard = (
    item: { title: string; seriesKey: string; pmId: string; configKey: string; span?: string; align?: "left" | "center" | "right" | "full"; row?: number },
    categoryKey: string,
    cardIndex: number,
    rowIndex: number = 0,
    rowTotalCount: number = 1
  ) => {
    const itemData = batchData[item.pmId] || batchData[item.seriesKey.toLowerCase()] || batchData[item.title.toLowerCase()];
    const current = itemData?.current || [];
    const previous = itemData?.previous || [];

    const isBeingDragged = draggedItem?.configKey.toLowerCase() === item.configKey.toLowerCase();
    const isDropTarget = activeDropConfigKey?.toLowerCase() === item.configKey.toLowerCase();

    // Calm, non-dizzying gentle float in edit mode (zero rotation, soft sky ring)
    const wobbleClass = (isEditPositionMode && !isBeingDragged)
      ? "animate-card-gentle-float ring-2 ring-sky-400/50 border border-dashed border-sky-400 dark:border-sky-500 rounded-2xl shadow-sm"
      : "";

    const isSingleInRow = rowTotalCount === 1;
    const span = item.span || "full";
    const align = item.align || "center";

    // Card width inside container: if single in row, respects span setting; otherwise spans full grid column
    const cardWidthClass = isSingleInRow
      ? span === "1"
        ? "w-full sm:w-1/2 lg:w-1/4"
        : span === "2"
        ? "w-full sm:w-2/3 lg:w-1/2"
        : span === "3"
        ? "w-full lg:w-3/4"
        : "w-full"
      : "w-full";

    return (
      <div
        key={item.pmId || item.title}
        draggable={isSeniorUnitHead && isEditPositionMode}
        onDragStart={(e) => handleDragStart(e, item, categoryKey)}
        onDragEnd={handleDragEnd}
        onDragOver={(e) => handleDragOverCard(e, categoryKey, item.configKey)}
        onDrop={(e) => {
          e.stopPropagation();
          handleDropOnCard(categoryKey, item.configKey);
        }}
        className={`relative group transition-all duration-150 h-full min-h-[460px] flex flex-col justify-between ${cardWidthClass} ${wobbleClass} ${
          isBeingDragged
            ? "opacity-30 scale-95 ring-2 ring-sky-500 rounded-2xl cursor-grabbing"
            : isDropTarget
            ? "scale-[1.01] rounded-2xl"
            : isEditPositionMode
            ? "ring-1 ring-sky-400/40 hover:ring-sky-500 rounded-2xl cursor-grab active:cursor-grabbing"
            : ""
        }`}
      >
        {/* Drop Indicators: Insert Left, Insert Right, or Swap */}
        {isDropTarget && dragAction === "insert-left" && (
          <div className="absolute inset-y-0 -left-2 w-3 bg-sky-500 rounded-l-xl shadow-[0_0_16px_rgba(14,165,233,0.9)] z-40 flex items-center justify-center animate-pulse pointer-events-none">
            <div className="bg-sky-600 text-white text-[10px] font-black px-2.5 py-1 rounded-md shadow-lg whitespace-nowrap -translate-x-full mr-1 flex items-center gap-1">
              <span>←</span> Sisipkan di Kiri
            </div>
          </div>
        )}

        {isDropTarget && dragAction === "insert-right" && (
          <div className="absolute inset-y-0 -right-2 w-3 bg-sky-500 rounded-r-xl shadow-[0_0_16px_rgba(14,165,233,0.9)] z-40 flex items-center justify-center animate-pulse pointer-events-none">
            <div className="bg-sky-600 text-white text-[10px] font-black px-2.5 py-1 rounded-md shadow-lg whitespace-nowrap translate-x-full ml-1 flex items-center gap-1">
              Sisipkan di Kanan <span>→</span>
            </div>
          </div>
        )}

        {isDropTarget && dragAction === "swap" && (
          <div className="absolute inset-0 bg-amber-500/15 dark:bg-amber-400/15 border-2 border-amber-500 rounded-2xl z-40 flex items-center justify-center pointer-events-none shadow-[0_0_20px_rgba(245,158,11,0.5)]">
            <div className="bg-amber-600 text-white text-xs font-black px-3.5 py-2 rounded-xl shadow-xl flex items-center gap-1.5 animate-bounce">
              <span>🔄</span> Tukar Posisi dengan Kartu Ini
            </div>
          </div>
        )}

        {/* Move Handle: Only visible when in Edit Position Mode */}
        {isSeniorUnitHead && isEditPositionMode && (
          <div
            className="absolute top-3 right-3 z-30 flex items-center gap-1.5 bg-gradient-to-r from-sky-500 to-indigo-600 text-white shadow-md shadow-sky-500/30 px-2.5 py-1 rounded-lg text-[10px] font-bold cursor-grab active:cursor-grabbing select-none hover:scale-105 transition-transform"
            title="Tahan dan tarik kartu ini untuk memindahkan atau menukar posisi"
          >
            <span className="text-xs">⋮⋮</span>
            <span className="text-[9px] uppercase tracking-wider font-extrabold hidden sm:inline">Pindahkan</span>
          </div>
        )}

        <MonthlyComparisonChart
          title={`${item.title} (${item.pmId})`}
          currentData={current}
          previousData={previous}
          currentRanges={itemData?.currentRanges}
          previousRanges={itemData?.previousRanges}
          isDark={isDark}
          currMonthName={currMonthLabel}
          prevMonthName={compMonthLabel}
          isLoading={loading && Object.keys(batchData).length === 0}
        />

        {/* In-Card Layout Controls: ONLY rendered when Edit Position Mode is active AND only 1 card is in this row */}
        {isSeniorUnitHead && isEditPositionMode && isSingleInRow && (
          <div className="p-2.5 bg-slate-50/95 dark:bg-slate-800/95 border-t border-slate-200 dark:border-slate-700/80 rounded-b-2xl flex flex-wrap items-center justify-between gap-2 text-xs min-h-[46px]">
            {/* Ukuran Kolom (1, 2, 3, atau Penuh) */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[10px] text-slate-400 font-bold">Ukuran:</span>
              {[
                { key: "1", label: "1 Kolom" },
                { key: "2", label: "2 Kolom" },
                { key: "3", label: "3 Kolom" },
                { key: "full", label: "Penuh (4 Kolom)" }
              ].map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleSetCardSpan(item.configKey, opt.key as any);
                  }}
                  className={`px-2 py-0.5 rounded text-[10px] font-bold cursor-pointer transition ${
                    (span === opt.key || (!item.span && opt.key === "full"))
                      ? "bg-sky-500 text-white shadow-xs"
                      : "bg-white dark:bg-slate-700 text-slate-600 dark:text-slate-300 border border-slate-300 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-600"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {/* Posisi Alignment (Kiri, Tengah, Kanan) - hanya jika ukuran bukan penuh */}
            {span !== "full" && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[10px] text-slate-400 font-bold">Posisi:</span>
                {[
                  { key: "left", label: "Kiri" },
                  { key: "center", label: "Tengah" },
                  { key: "right", label: "Kanan" }
                ].map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleSetCardAlign(item.configKey, opt.key as any);
                    }}
                    className={`px-2 py-0.5 rounded text-[10px] font-bold cursor-pointer transition ${
                      (align === opt.key || (!item.align && opt.key === "center"))
                        ? "bg-indigo-500 text-white shadow-xs"
                        : "bg-white dark:bg-slate-700 text-slate-600 dark:text-slate-300 border border-slate-300 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-600"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-8 relative">
      {/* Gentle, non-dizzying float animation when Edit Position Mode is Active */}
      <style>{`
        @keyframes scadaCardGentleFloat {
          0% { transform: translateY(0px); }
          50% { transform: translateY(-3px); }
          100% { transform: translateY(0px); }
        }
        .animate-card-gentle-float {
          animation: scadaCardGentleFloat 2.2s ease-in-out infinite;
        }
      `}</style>

      {/* Floating Drag & Drop Toast Notification */}
      {dragToast && (
        <div className="fixed bottom-6 right-6 z-50 bg-slate-900/95 text-white dark:bg-white dark:text-slate-900 px-4 py-2.5 rounded-xl shadow-2xl border border-sky-500/40 flex items-center gap-2.5 text-xs font-bold animate-in fade-in slide-in-from-bottom-2 duration-200">
          <span className="text-emerald-400 dark:text-emerald-600 text-sm">✓</span>
          <span>{dragToast}</span>
        </div>
      )}

      {/* Header with Comparison Filter & Senior Unit Head Edit Button */}
      <div className="flex flex-wrap items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3 gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h3 className="text-sm font-bold uppercase tracking-[0.2em] text-slate-700 dark:text-slate-300">
              Konsumsi Per-Equipment (Bulanan vs Bulan Pembanding)
            </h3>
            {isSeniorUnitHead && (
              <div className="flex items-center gap-2">
                {!isEditPositionMode ? (
                  <button
                    type="button"
                    onClick={handleStartEditPosition}
                    className="flex items-center gap-1.5 px-3 py-1 text-xs font-bold rounded-lg border border-indigo-500/30 bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-500/20 transition cursor-pointer"
                    title="Aktifkan Mode Pengaturan Posisi (Drag & Drop & Susun Kartu)"
                  >
                    <span>📐 Atur Posisi</span>
                  </button>
                ) : (
                  <div className="flex items-center gap-1.5 animate-in fade-in duration-150">
                    <button
                      type="button"
                      onClick={handleCancelEditPosition}
                      disabled={isSavingPosition}
                      className="px-2.5 py-1 text-xs font-bold rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 transition cursor-pointer"
                    >
                      Batal
                    </button>
                    <button
                      type="button"
                      onClick={handleSavePosition}
                      disabled={isSavingPosition}
                      className="flex items-center gap-1.5 px-3 py-1 text-xs font-extrabold rounded-lg bg-emerald-500 hover:bg-emerald-600 text-white shadow-md shadow-emerald-500/25 transition cursor-pointer active:scale-95 disabled:opacity-50"
                    >
                      {isSavingPosition ? <span className="inline-flex items-center">Menyimpan<WaveDots /></span> : "💾 Simpan Posisi"}
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => setIsConfigModalOpen(true)}
                  className="flex items-center gap-1.5 px-3 py-1 text-xs font-bold rounded-lg border border-sky-500/30 bg-sky-500/10 text-sky-600 dark:text-sky-400 hover:bg-sky-500/20 transition cursor-pointer"
                  title="Kelola Tampilan Equipment & Tambah PM dari Sistem (Senior Unit Head & Admin)"
                >
                  <span>⚙️ Kelola Equipment</span>
                  {pendingNewEquipmentCount > 0 && (
                    <span className="px-1.5 py-0.5 rounded-full bg-emerald-500 text-white text-[10px] font-extrabold leading-none">
                      +{pendingNewEquipmentCount}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => setIsAddingCategory(true)}
                  className="flex items-center gap-1.5 px-3 py-1 text-xs font-bold rounded-lg border border-purple-500/30 bg-purple-500/10 text-purple-600 dark:text-purple-400 hover:bg-purple-500/20 transition cursor-pointer"
                  title="Tambah Kategori Dropzone Baru"
                >
                  <span>+ Kategori Baru</span>
                </button>
              </div>
            )}
          </div>
          <p className="text-xs text-slate-400 dark:text-slate-500 mt-0.5">
            Perbandingan konsumsi listrik per-equipment antara Bulan Ini dan Bulan Pembanding yang dipilih.
            {isSeniorUnitHead && (
              <span className="ml-1 text-sky-500 font-medium">
                {isEditPositionMode
                  ? "(Mode Atur Posisi aktif: tarik kartu untuk menukar atau menyisipkan posisi, lalu klik Simpan Posisi)."
                  : "(Klik tombol '📐 Atur Posisi' untuk memindahkan posisi atau menyusun ulang kartu)."}
              </span>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Base Month Chip */}
          <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-sky-500/20 bg-sky-500/5 text-sky-600 dark:text-sky-400 text-xs font-bold">
            <span className="text-[10px] uppercase text-sky-500/70">Bulan Ini:</span>
            <span>{currMonthLabel}</span>
          </div>

          <span className="text-xs font-bold text-slate-400">VS</span>

          {/* Comparison Month & Year Selectors */}
          <div className="flex items-center gap-1.5 bg-slate-50 dark:bg-slate-800/60 p-1 rounded-xl border border-slate-200 dark:border-slate-700">
            <span className="text-[10px] font-bold uppercase text-slate-400 px-1">Bulan Pembanding:</span>
            <select
              value={compMonth}
              onChange={(e) => setCompMonth(Number(e.target.value))}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs font-bold text-slate-700 dark:text-slate-200 focus:outline-none cursor-pointer"
            >
              {MONTH_NAMES_ID.map((name, idx) => (
                <option key={idx} value={idx}>{name}</option>
              ))}
            </select>
            <select
              value={compYear}
              onChange={(e) => setCompYear(Number(e.target.value))}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-xs font-bold text-slate-700 dark:text-slate-200 focus:outline-none cursor-pointer"
            >
              {AVAILABLE_YEARS.map((yr) => (
                <option key={yr} value={yr}>{yr}</option>
              ))}
            </select>
          </div>

          <span className="text-[11px] font-bold text-emerald-500 bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-1 rounded-full flex items-center gap-1.5">
            <span className={`w-2 h-2 rounded-full ${loading ? "bg-amber-500 animate-ping" : "bg-emerald-500 animate-pulse"}`} />
            {loading ? <span className="inline-flex items-center">Memuat Data Database<WaveDots /></span> : `${totalActiveCount} Unit Sub-Metering Terhubung (API Aktif)`}
          </span>
        </div>
      </div>

      {/* Sticky Banner when Edit Position Mode is Active */}
      {isEditPositionMode && (
        <div className="sticky top-16 z-30 p-3.5 sm:p-4 rounded-2xl bg-gradient-to-r from-sky-600 via-indigo-600 to-sky-700 text-white shadow-xl border border-sky-400/30 flex flex-wrap items-center justify-between gap-3 animate-in slide-in-from-top-3 duration-200">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-xl bg-white/20 text-white shadow-inner animate-pulse hidden sm:flex">
              <span className="text-lg">📐</span>
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h4 className="text-xs sm:text-sm font-black uppercase tracking-wider">Mode Pengaturan Posisi & Tata Letak Aktif</h4>
                {hasUnsavedChanges && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-400 text-amber-950 uppercase tracking-wider animate-bounce">
                    Perubahan Belum Disimpan
                  </span>
                )}
              </div>
              <p className="text-[11px] sm:text-xs text-sky-100 mt-0.5">
                Kartu bergoyang menandakan dapat digeser. Arahkan kursor ke <strong>kiri</strong> (sisipkan di kiri), <strong>tengah</strong> (tukar posisi), atau <strong>kanan</strong> (sisipkan di kanan). Klik <strong>Simpan Posisi</strong> setelah selesai.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleCancelEditPosition}
              disabled={isSavingPosition}
              className="px-3 py-1.5 rounded-xl text-xs font-bold text-white bg-white/10 hover:bg-white/20 border border-white/30 transition cursor-pointer"
            >
              Batal
            </button>
            <button
              type="button"
              onClick={handleSavePosition}
              disabled={isSavingPosition}
              className="flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-black text-slate-900 bg-emerald-400 hover:bg-emerald-300 shadow-md shadow-emerald-500/30 transition cursor-pointer active:scale-95 disabled:opacity-50"
            >
              {isSavingPosition ? (
                <>
                  <span className="w-3.5 h-3.5 border-2 border-slate-900 border-t-transparent rounded-full animate-spin" />
                  <span className="inline-flex items-center">Menyimpan<WaveDots /></span>
                </>
              ) : (
                <>
                  <span>💾 Simpan Posisi</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Inline Form to Add New Category */}
      {isAddingCategory && (
        <form
          onSubmit={handleCreateNewCategory}
          className="p-4 rounded-xl border border-purple-500/30 bg-purple-500/5 dark:bg-purple-950/20 flex flex-wrap items-center gap-3 animate-in fade-in duration-200"
        >
          <span className="text-xs font-bold text-purple-600 dark:text-purple-400">
            Nama Kategori Baru:
          </span>
          <input
            type="text"
            required
            autoFocus
            placeholder="Contoh: Air Compressor Tambahan, Ruang Produksi 3..."
            value={newCategoryName}
            onChange={(e) => setNewCategoryName(e.target.value)}
            className="flex-1 min-w-[200px] px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-200 font-bold focus:outline-none focus:ring-1 focus:ring-purple-500"
          />
          <button
            type="submit"
            className="px-4 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-700 text-white text-xs font-bold transition cursor-pointer"
          >
            Buat Kategori
          </button>
          <button
            type="button"
            onClick={() => setIsAddingCategory(false)}
            className="px-3 py-1.5 text-xs font-bold text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition cursor-pointer"
          >
            Batal
          </button>
        </form>
      )}

      {/* Loading Skeleton when no cached config exists yet */}
      {!hasLoadedConfig && configuredItems.length === 0 ? (
        <div className="space-y-6 animate-pulse">
          <div className="h-5 w-52 bg-slate-200 dark:bg-slate-800 rounded-lg" />
          <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3, 4, 5, 6].map((idx) => (
              <div
                key={idx}
                className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white/60 dark:bg-slate-900/60 p-5 space-y-4 shadow-sm"
              >
                <div className="flex items-center justify-between">
                  <div className="h-4 w-40 bg-slate-200 dark:bg-slate-700 rounded-md" />
                  <div className="h-4 w-16 bg-slate-200 dark:bg-slate-700 rounded-md" />
                </div>
                <div className="h-7 w-28 bg-slate-200 dark:bg-slate-700 rounded-lg" />
                <div className="h-44 w-full bg-slate-100 dark:bg-slate-800/80 rounded-xl" />
              </div>
            ))}
          </div>
        </div>
      ) : (
        /* Dynamic Category Sections with Drag & Drop */
        categoryGroups.map((cat) => {
          const isCatActiveDrop = activeDropCategory === cat.key && !activeDropConfigKey;

          return (
            <div
              key={cat.key}
              onDragOver={(e) => handleDragOverCategory(e, cat.key)}
              onDragLeave={handleDragLeaveCategory}
              onDrop={(e) => handleDropOnCategory(e, cat.key)}
              className={`space-y-3 transition-all duration-200 rounded-2xl p-2.5 ${
                isCatActiveDrop
                  ? "bg-sky-500/5 ring-2 ring-dashed ring-sky-400 p-4 shadow-inner"
                  : ""
              }`}
            >
              {/* Category Header with Auto-Adjusting Unit Count & Inline Rename */}
              <div className="flex items-center justify-between group pb-0.5">
                <div className="flex items-center gap-2">
                  {editingCategoryKey === cat.key ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        handleSaveCategoryRename(cat.key);
                      }}
                      className="flex items-center gap-2"
                    >
                      <span className="text-sky-500 text-xs">●</span>
                      <input
                        type="text"
                        autoFocus
                        value={editingCategoryLabel}
                        onChange={(e) => setEditingCategoryLabel(e.target.value)}
                        className="px-2.5 py-1 text-xs font-bold uppercase rounded-lg border border-sky-500 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 focus:outline-none shadow-sm"
                      />
                      <button
                        type="submit"
                        className="px-2.5 py-1 text-[11px] font-bold bg-sky-500 text-white rounded-lg hover:bg-sky-600 transition cursor-pointer"
                      >
                        Simpan
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingCategoryKey(null)}
                        className="px-2 py-1 text-[11px] font-bold text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition cursor-pointer"
                      >
                        Batal
                      </button>
                    </form>
                  ) : (
                    <div className="flex items-center gap-2">
                      <h4 className="text-xs font-bold uppercase tracking-wider text-sky-500 dark:text-sky-400">
                        ● {cat.label.toUpperCase()} ({cat.items.length} UNIT)
                      </h4>
                      {isSeniorUnitHead && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingCategoryKey(cat.key);
                            setEditingCategoryLabel(cat.label);
                          }}
                          className="opacity-0 group-hover:opacity-100 transition p-1 text-[11px] text-slate-400 hover:text-sky-500 rounded hover:bg-sky-500/10 cursor-pointer"
                          title="Klik untuk mengubah nama kategori ini"
                        >
                          ✏️
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {isSeniorUnitHead && (
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400/80 opacity-0 group-hover:opacity-100 transition hidden sm:inline">
                    Tarik kartu ke kategori ini
                  </span>
                )}
              </div>

              {/* Cards Rendered in Auto-Adjusting Rows (1->100%, 2->50%, 3->33.3%, 4->25%) */}
              {cat.items.length > 0 ? (
                <div className="space-y-6">
                  {cat.rows.map((row) => {
                    const isSingle = row.items.length === 1;
                    if (isSingle) {
                      const item = row.items[0];
                      const align = item.align || "center";
                      const justifyClass = align === "left" ? "justify-start" : align === "right" ? "justify-end" : "justify-center";
                      return (
                        <div key={row.rowIdx} className={`w-full flex items-stretch ${justifyClass}`}>
                          {renderCard(item, cat.key, 0, row.rowIdx, 1)}
                        </div>
                      );
                    }
                    return (
                      <div
                        key={row.rowIdx}
                        className={getRowGridClass(row.items.length)}
                      >
                        {row.items.map((item, idx) => renderCard(item, cat.key, idx, row.rowIdx, row.items.length))}
                      </div>
                    );
                  })}
                  {isSeniorUnitHead && isEditPositionMode && (
                    <div
                      onDragOver={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        e.dataTransfer.dropEffect = "move";
                      }}
                      onDrop={(e) => {
                        e.stopPropagation();
                        handleDropOnNewRow(cat.key);
                      }}
                      onClick={() => {
                        if (cat.items.length > 0) {
                          const lastItem = cat.items[cat.items.length - 1];
                          handleMoveCardToNewRow(lastItem.configKey, cat.key);
                        }
                      }}
                      className="border-2 border-dashed border-sky-300/60 dark:border-slate-700 hover:border-sky-500 hover:bg-sky-500/5 rounded-2xl p-3 text-center transition flex items-center justify-center gap-2 text-xs font-bold text-sky-600 dark:text-sky-400 cursor-pointer"
                      title="Tarik kartu ke sini atau klik untuk membuat baris baru di bawahnya"
                    >
                      <span className="text-sm font-black">+</span>
                      <span>Tarik kartu ke sini untuk membuat Baris Baru (atau Klik untuk pindah kartu terakhir)</span>
                    </div>
                  )}
                </div>
              ) : (
                <div
                  className={`border-2 border-dashed rounded-2xl p-6 text-center transition flex flex-col items-center justify-center gap-1.5 ${
                    isCatActiveDrop
                      ? "border-sky-500 bg-sky-500/10 text-sky-600 dark:text-sky-400"
                      : "border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/30 text-slate-400"
                  }`}
                >
                  <span className="text-xl">📥</span>
                  <span className="text-xs font-bold">Kategori Kosong (0 Unit)</span>
                  <span className="text-[10px] text-slate-400">
                    Tarik kartu chart dari kategori lain ke sini untuk memindahkan ke {cat.label}.
                  </span>
                </div>
              )}
            </div>
          );
        })
      )}

      {/* Dynamic Selection Chart (Sesuai Pilihan) */}
      <DynamicSelectionChart
        isDark={isDark}
        currMonthName={currMonthLabel}
        prevMonthName={compMonthLabel}
        currentYear={currentYear}
        currentMonthIdx={currentMonthIdx}
        compYear={compYear}
        compMonthIdx={compMonth}
        allEquipmentItems={configuredItems.length > 0 ? configuredItems : DEFAULT_ALL_EQUIPMENT_DISPLAY_ITEMS}
      />

      {/* Senior Unit Head Equipment Config Modal */}
      {isSeniorUnitHead && (
        <EquipmentConfigModal
          isOpen={isConfigModalOpen}
          onClose={() => setIsConfigModalOpen(false)}
          isDark={isDark}
          onItemsUpdated={() => {
            loadConfiguredItems();
            fetchEquipmentBatch(true);
          }}
        />
      )}
    </div>
  );
});

/* ═══════════ MAIN COMPONENT ═══════════ */
export default function Electricity() {
  const isPageActive = usePageActive();
  const [range, setRange] = useState<(typeof ranges)[number]["id"]>("ytd");
  const [selectedYear, setSelectedYear] = useState(() => new Date().getFullYear());
  const [selectedMonth, setSelectedMonth] = useState(() => new Date().getMonth());
  const config = ranges.find((item) => item.id === range) ?? ranges[0];

  const [chartStartDate, setChartStartDate] = useState(getLocalTodayString);
  const [chartEndDate, setChartEndDate] = useState(getLocalTodayString);

  const maxIdx = useMemo(() => getElapsedIndex(config.type), [config.type]);

  const [summaryData, setSummaryData] = useState<any>(null);
  const [summaryLoading, setSummaryLoading] = useState(true);
  const [chartData, setChartData] = useState<any>(null);
  const [chartLoading, setChartLoading] = useState(true);
  const [isFilterPending, setIsFilterPending] = useState(false);
  const [isSolarFilterPending, setIsSolarFilterPending] = useState(false);
  const plnCacheRef = useRef<Map<string, { data: any; ts: number }>>(new Map());
  const solarCacheRef = useRef<Map<string, { data: any; ts: number }>>(new Map());
  const lastOverviewLiveTsRef = useRef<number>(0);

  const [livePf, setLivePf] = useState<number | null>(null);
  const [pfStatus, setPfStatus] = useState<"connected" | "offline">("offline");

  // Live WIB clock state updating every second for progressive minute tooltips and real-time synchronization
  const [liveClock, setLiveClock] = useState(() => {
    const now = new Date();
    const utc = now.getTime() + (now.getTimezoneOffset() * 60000);
    const wib = new Date(utc + (7 * 3600000));
    return {
      hour: wib.getHours(),
      minute: wib.getMinutes(),
      second: wib.getSeconds(),
      dateStr: `${wib.getFullYear()}-${String(wib.getMonth() + 1).padStart(2, "0")}-${String(wib.getDate()).padStart(2, "0")}`
    };
  });

  useEffect(() => {
    const timer = setInterval(() => {
      const now = new Date();
      const utc = now.getTime() + (now.getTimezoneOffset() * 60000);
      const wib = new Date(utc + (7 * 3600000));
      setLiveClock({
        hour: wib.getHours(),
        minute: wib.getMinutes(),
        second: wib.getSeconds(),
        dateStr: `${wib.getFullYear()}-${String(wib.getMonth() + 1).padStart(2, "0")}-${String(wib.getDate()).padStart(2, "0")}`
      });
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  // Solar Panel (PLTS) states
  const [solarData, setSolarData] = useState<any>(null);
  const [solarLoading, setSolarLoading] = useState<boolean>(true);
  const [solarLive, setSolarLive] = useState<any>(null);
  const [pltsWeather, setPltsWeather] = useState<PltsWeatherPayload | null>(null);

  // Dedicated state for fixed monthly executive recap (Bulan Ini)
  const [fixedMonthlyPln, setFixedMonthlyPln] = useState<any>(null);
  const [fixedMonthlySolar, setFixedMonthlySolar] = useState<any>(null);
  const [fixedMonthlyLoading, setFixedMonthlyLoading] = useState<boolean>(true);
  const [solarRange, setSolarRange] = useState<"hour" | "day" | "month" | "ytd" | "custom">("ytd");
  const [solarStartDate, setSolarStartDate] = useState(getLocalTodayString);
  const [solarEndDate, setSolarEndDate] = useState(getLocalTodayString);
  const [solarSelectedYear, setSolarSelectedYear] = useState(() => new Date().getFullYear());
  const [solarSelectedMonth, setSolarSelectedMonth] = useState(() => new Date().getMonth());
  const [solarShowPoi1, setSolarShowPoi1] = useState(true);
  const [solarShowPoi2, setSolarShowPoi2] = useState(true);
  const [plnIncludePv, setPlnIncludePv] = useState(false);

  const theme = useSystemStore((state) => state.theme);
  const isDark = theme === "dark";
  const socketStatus = useSystemStore((state) => state.socketStatus);
  const isGatewayOffline = socketStatus === "disconnected";

  const wbpRate = useConfigStore((state) => state.wbpRate);
  const lwbpRate = useConfigStore((state) => state.lwbpRate);
  const pvRate = useConfigStore((state) => state.pvRate);

  // Live PLTS Data (Solar POI 1 & POI 2)
  const [pltsLive, setPltsLive] = useState<{
    poi1: { status: boolean; online?: boolean; volt_ab: number; active_power: number; peak_demand: number; total_kwh: number; frequency: number };
    poi2: { status: boolean; online?: boolean; volt_ab: number; active_power: number; peak_demand: number; total_kwh: number; frequency: number };
  }>({
    poi1: { status: false, online: false, volt_ab: 0, active_power: 0, peak_demand: 0, total_kwh: 0, frequency: 0 },
    poi2: { status: false, online: false, volt_ab: 0, active_power: 0, peak_demand: 0, total_kwh: 0, frequency: 0 }
  });

  // Live socket & API telemetry states for real-time streaming
  const [livePGridKw, setLivePGridKw] = useState<number | null>(null);
  const [livePlnStatus, setLivePlnStatus] = useState<boolean>(true);
  const [livePeakDemandKw, setLivePeakDemandKw] = useState<number | null>(null);
  const [liveWf1Kw, setLiveWf1Kw] = useState<number | null>(null);
  const [liveWf2Kw, setLiveWf2Kw] = useState<number | null>(null);
  const [liveWf1Status, setLiveWf1Status] = useState<boolean>(true);
  const [liveWf2Status, setLiveWf2Status] = useState<boolean>(true);
  const [isLiveLoading, setIsLiveLoading] = useState<boolean>(true);

  // Safety timeout so cards never get stuck indefinitely in "POLLING..." skeleton state
  useEffect(() => {
    const timer = setTimeout(() => {
      setIsLiveLoading(false);
    }, 1500);
    return () => clearTimeout(timer);
  }, []);

  // Incoming Cubicle selector (All, PLN, WF1, WF2, POI1, POI2)
  const [cubicleSelector, setCubicleSelector] = useState<"all" | "pln" | "wf1" | "wf2" | "poi1" | "poi2">("all");
  const [cubiclePoiView, setCubiclePoiView] = useState(false);
  const [cubicleAnalytics, setCubicleAnalytics] = useState<any>(null);
  const [cubicleLoading, setCubicleLoading] = useState<boolean>(true);

  // Section F: Monthly Consumption Filter States (Bulan Utama & Bulan Pembanding)
  const [monthlyPrimaryYear, setMonthlyPrimaryYear] = useState<number>(() => new Date().getFullYear());
  const [monthlyPrimaryMonth, setMonthlyPrimaryMonth] = useState<number>(() => new Date().getMonth()); // 0-11
  const [monthlyCompareEnabled, setMonthlyCompareEnabled] = useState<boolean>(true);
  const [monthlyCompareYear, setMonthlyCompareYear] = useState<number>(() => {
    const m = new Date().getMonth();
    return m === 0 ? new Date().getFullYear() - 1 : new Date().getFullYear();
  });
  const [monthlyCompareMonth, setMonthlyCompareMonth] = useState<number>(() => {
    const m = new Date().getMonth();
    return m === 0 ? 11 : m - 1;
  });

  // Fetch device-specific analytics when cubicle selector or selected month/year changes
  const fetchCubicleAnalytics = useCallback((force = false) => {
    if (!force) setCubicleLoading(true);
    let devId = "all";
    if (cubicleSelector === "pln") devId = "Cubicle_PLN_PM8000";
    if (cubicleSelector === "wf1") devId = "Feeder_WF1_PM5560";
    if (cubicleSelector === "wf2") devId = "Feeder_WF2_PM5500";
    if (cubicleSelector === "poi1") devId = "Solar_POI1";
    if (cubicleSelector === "poi2") devId = "Solar_POI2";

    const forceQuery = force ? "&force=true" : "";
    const yearsToFetch = new Set<number>([monthlyPrimaryYear]);
    if (monthlyCompareEnabled && monthlyCompareYear) {
      yearsToFetch.add(monthlyCompareYear);
    }

    Promise.all(
      Array.from(yearsToFetch).map((y) =>
        getJson<{ data: any }>(`/analytics/electricity?deviceId=${devId}&year=${y}&_t=${Date.now()}${forceQuery}`)
          .then((res) => ({ year: y, data: res?.data }))
          .catch((err) => {
            console.error(`Failed to load cubicle analytics for ${y}:`, err);
            return { year: y, data: null };
          })
      )
    ).then((results) => {
      const primaryRes = results.find((r) => r.year === monthlyPrimaryYear)?.data;
      const compareRes = results.find((r) => r.year === monthlyCompareYear)?.data;
      if (primaryRes) {
        if (compareRes && monthlyCompareYear !== monthlyPrimaryYear) {
          const mergedDaily = [...(primaryRes.charts?.daily || []), ...(compareRes.charts?.daily || [])];
          setCubicleAnalytics({
            ...primaryRes,
            charts: {
              ...primaryRes.charts,
              daily: mergedDaily
            }
          });
        } else {
          setCubicleAnalytics(primaryRes);
        }
      }
      setCubicleLoading(false);
    }).catch(() => {
      setCubicleLoading(false);
    });
  }, [cubicleSelector, monthlyPrimaryYear, monthlyCompareYear, monthlyCompareEnabled]);

  useEffect(() => {
    fetchCubicleAnalytics();
  }, [fetchCubicleAnalytics]);

  // Computed summary metrics based on selected cubicle
  const cubicleSummary = useMemo(() => {
    const s = cubicleAnalytics?.summary || (cubicleSelector === "pln" ? summaryData?.summary : {}) || {};
    const isSolar = cubicleSelector === "poi1" || cubicleSelector === "poi2";
    const isAll = cubicleSelector === "all";

    const poi1 = solarLive?.poi1?.totalKwh ?? solarData?.summary?.poi1TotalKwh ?? 0;
    const poi2 = solarLive?.poi2?.totalKwh ?? solarData?.summary?.poi2TotalKwh ?? 0;

    let peak = Number(s.peakDemand) || 0;
    if (peak === 0) {
      if (cubicleSelector === "poi1") peak = solarLive?.poi1?.peakDemand || pltsLive.poi1.peak_demand || pltsLive.poi1.active_power || 0;
      else if (cubicleSelector === "poi2") peak = solarLive?.poi2?.peakDemand || pltsLive.poi2.peak_demand || pltsLive.poi2.active_power || 0;
      else if (cubicleSelector === "pln") peak = livePeakDemandKw || Number(summaryData?.pqData?.peakDemand || 0) || Number(summaryData?.pqData?.activePower || 0);
      else if (cubicleSelector === "all") peak = (livePeakDemandKw || Number(summaryData?.pqData?.peakDemand || 0) || Number(summaryData?.pqData?.activePower || 0)) + (solarLive?.poi1?.peakDemand || 0) + (solarLive?.poi2?.peakDemand || 0);
      else peak = Number(summaryData?.pqData?.activePower || 0);
    }

    let lwbp = isSolar ? 0 : (Number(s.monthlyLwbpKwh ?? s.todayLwbpKwh) || 0);
    let wbp = isSolar ? 0 : (Number(s.monthlyWbpKwh ?? s.todayWbpKwh) || 0);
    let total = Number(s.monthlyKwh ?? (s.monthlyMwh ? s.monthlyMwh * 1000 : null) ?? (lwbp + wbp)) || 0;

    if (total === 0) {
      if (cubicleSelector === "poi1") total = pltsLive.poi1.total_kwh || (solarData?.summary?.poi1TodayKwh || 0);
      else if (cubicleSelector === "poi2") total = pltsLive.poi2.total_kwh || (solarData?.summary?.poi2TodayKwh || 0);
    }

    let cost = 0;
    if (isSolar) {
      const currentPvRate = typeof pvRate === "number" ? pvRate : (Number(solarData?.summary?.pvRate) || 0);
      cost = total * currentPvRate;
    } else {
      cost = Number(s.monthlyCost ?? (lwbp * lwbpRate + wbp * wbpRate)) || 0;
    }
    if (isAll && (!cost || cost === 0)) {
      cost = Number(summaryData?.summary?.monthlyCost || (lwbp * lwbpRate + wbp * wbpRate) || 0);
    }

    return {
      peakDemand: peak,
      lwbpKwh: lwbp,
      wbpKwh: wbp,
      monthlyKwh: total,
      cost: cost,
      poi1Kwh: poi1,
      poi2Kwh: poi2
    };
  }, [cubicleAnalytics, summaryData, cubicleSelector, solarLive, solarData, pltsLive, lwbpRate, wbpRate, pvRate]);

  // Daily Comparison Data (Bulan Utama vs Bulan Pembanding) for selected cubicle
  const cubicleDailyData = useMemo(() => {
    const dailyRecords = cubicleAnalytics?.charts?.daily || (cubicleSelector === "pln" ? summaryData?.charts?.daily : []) || [];
    
    const currYear = monthlyPrimaryYear;
    const currMonth = monthlyPrimaryMonth + 1; // 1-12
    const prevYear = monthlyCompareYear;
    const prevMonth = monthlyCompareMonth + 1; // 1-12

    const currMonthPrefix = `${currYear}-${String(currMonth).padStart(2, "0")}`;
    const prevMonthPrefix = `${prevYear}-${String(prevMonth).padStart(2, "0")}`;

    const daysInCurrMonth = new Date(currYear, currMonth, 0).getDate();
    const daysInPrevMonth = monthlyCompareEnabled ? new Date(prevYear, prevMonth, 0).getDate() : 0;
    const daysCount = Math.max(daysInCurrMonth, daysInPrevMonth, 28);

    // Build solar daily lookup from solarData if needed as fallback
    const solarDailyMap: Record<string, { poi1: number; poi2: number; wbp: number; lwbp: number; distributedNote?: string }> = {};
    (solarData?.charts?.daily || []).forEach((d: any) => {
      if (d.day) {
        const p1 = (typeof d.poi1 === "number" && d.poi1 > 0) ? d.poi1 : 0;
        const p2 = (typeof d.poi2 === "number" && d.poi2 > 0) ? d.poi2 : 0;
        solarDailyMap[d.day] = { poi1: p1, poi2: p2, wbp: d.wbp || 0, lwbp: d.lwbp || 0, distributedNote: d.distributedNote };
      }
    });

    // Build PLN daily lookup from summaryData if needed
    const plnDailyMap: Record<string, { value: number; wbp: number; lwbp: number }> = {};
    (summaryData?.charts?.daily || []).forEach((d: any) => {
      if (d.day) {
        plnDailyMap[d.day] = { value: d.value || 0, wbp: d.wbp || 0, lwbp: d.lwbp || 0 };
      }
    });

    interface DayDetail {
      val: number;
      pln: number;
      poi1: number;
      poi2: number;
      wbp: number;
      lwbp: number;
      plnWbp: number;
      plnLwbp: number;
      pvWbp: number;
      pvLwbp: number;
      distributedNote?: string;
    }

    const currMap: Record<number, DayDetail> = {};
    const prevMap: Record<number, DayDetail> = {};

    dailyRecords.forEach((d: any) => {
      if (!d.day) return;
      const dayNum = parseInt(d.day.split("-")[2], 10);
      const isCurr = d.day.startsWith(currMonthPrefix);
      const isPrev = monthlyCompareEnabled && d.day.startsWith(prevMonthPrefix);
      if (!isCurr && !isPrev) return;

      const plnVal = typeof d.pln === "number" ? d.pln : (cubicleSelector === "all" ? (plnDailyMap[d.day]?.value || 0) : d.value || 0);
      const rawPoi1 = typeof d.poi1 === "number" ? d.poi1 : (solarDailyMap[d.day]?.poi1 || 0);
      const rawPoi2 = typeof d.poi2 === "number" ? d.poi2 : (solarDailyMap[d.day]?.poi2 || 0);
      const poi1Val = (typeof rawPoi1 === "number" && rawPoi1 > 0) ? rawPoi1 : 0;
      const poi2Val = (typeof rawPoi2 === "number" && rawPoi2 > 0) ? rawPoi2 : 0;
      const totalVal = cubicleSelector === "all"
        ? (plnVal + poi1Val + poi2Val)
        : (cubicleSelector === "poi1" ? poi1Val : cubicleSelector === "poi2" ? poi2Val : (d.value || 0));

      const pvWbpVal = solarDailyMap[d.day]?.wbp || (typeof d.pvWbp === "number" ? d.pvWbp : 0);
      const pvLwbpVal = solarDailyMap[d.day]?.lwbp || (typeof d.pvLwbp === "number" ? d.pvLwbp : Math.max(0, poi1Val + poi2Val - pvWbpVal));

      const plnWbpVal = cubicleSelector === "all"
        ? (typeof d.plnWbp === "number" ? d.plnWbp : (plnDailyMap[d.day]?.wbp ?? Math.max(0, (d.wbp || 0) - pvWbpVal)))
        : (d.wbp || 0);
      const plnLwbpVal = cubicleSelector === "all"
        ? (typeof d.plnLwbp === "number" ? d.plnLwbp : (plnDailyMap[d.day]?.lwbp ?? Math.max(0, (d.lwbp || 0) - pvLwbpVal)))
        : (d.lwbp || 0);

      const isSolarRelated = cubicleSelector === "all" || cubicleSelector === "poi1" || cubicleSelector === "poi2";
      const entry: DayDetail = {
        val: totalVal,
        pln: plnVal,
        poi1: poi1Val,
        poi2: poi2Val,
        wbp: plnWbpVal + pvWbpVal,
        lwbp: plnLwbpVal + pvLwbpVal,
        plnWbp: plnWbpVal,
        plnLwbp: plnLwbpVal,
        pvWbp: pvWbpVal,
        pvLwbp: pvLwbpVal,
        distributedNote: d.distributedNote || (isSolarRelated ? solarDailyMap[d.day]?.distributedNote : undefined)
      };

      if (isCurr) currMap[dayNum] = entry;
      if (isPrev) prevMap[dayNum] = entry;
    });

    // If cubicleSelector === "all" and dailyRecords was empty or didn't have current days yet, fill from plnDailyMap + solarDailyMap
    if (cubicleSelector === "all") {
      for (let i = 1; i <= daysCount; i++) {
        const curDayStr = `${currMonthPrefix}-${String(i).padStart(2, "0")}`;
        const prevDayStr = `${prevMonthPrefix}-${String(i).padStart(2, "0")}`;

        if (!currMap[i] && (plnDailyMap[curDayStr] || solarDailyMap[curDayStr])) {
          const p = plnDailyMap[curDayStr]?.value || 0;
          const s1 = solarDailyMap[curDayStr]?.poi1 || 0;
          const s2 = solarDailyMap[curDayStr]?.poi2 || 0;
          const swbp = solarDailyMap[curDayStr]?.wbp || 0;
          const slwbp = solarDailyMap[curDayStr]?.lwbp || Math.max(0, s1 + s2 - swbp);
          const pwbp = plnDailyMap[curDayStr]?.wbp || 0;
          const plwbp = plnDailyMap[curDayStr]?.lwbp || 0;
          currMap[i] = {
            val: p + s1 + s2,
            pln: p,
            poi1: s1,
            poi2: s2,
            wbp: pwbp + swbp,
            lwbp: plwbp + slwbp,
            plnWbp: pwbp,
            plnLwbp: plwbp,
            pvWbp: swbp,
            pvLwbp: slwbp,
            distributedNote: solarDailyMap[curDayStr]?.distributedNote
          };
        }

        if (monthlyCompareEnabled && !prevMap[i] && (plnDailyMap[prevDayStr] || solarDailyMap[prevDayStr])) {
          const p = plnDailyMap[prevDayStr]?.value || 0;
          const s1 = solarDailyMap[prevDayStr]?.poi1 || 0;
          const s2 = solarDailyMap[prevDayStr]?.poi2 || 0;
          const swbp = solarDailyMap[prevDayStr]?.wbp || 0;
          const slwbp = solarDailyMap[prevDayStr]?.lwbp || Math.max(0, s1 + s2 - swbp);
          const pwbp = plnDailyMap[prevDayStr]?.wbp || 0;
          const plwbp = plnDailyMap[prevDayStr]?.lwbp || 0;
          prevMap[i] = {
            val: p + s1 + s2,
            pln: p,
            poi1: s1,
            poi2: s2,
            wbp: pwbp + swbp,
            lwbp: plwbp + slwbp,
            plnWbp: pwbp,
            plnLwbp: plwbp,
            pvWbp: swbp,
            pvLwbp: slwbp,
            distributedNote: solarDailyMap[prevDayStr]?.distributedNote
          };
        }
      }
    }

    const currentData: number[] = [];
    const previousData: number[] = [];
    const currentBreakdown: { day: number; pln: number; poi1: number; poi2: number; wbp: number; lwbp: number; plnWbp?: number; plnLwbp?: number; pvWbp: number; pvLwbp: number; distributedNote?: string }[] = [];
    const previousBreakdown: { day: number; pln: number; poi1: number; poi2: number; wbp: number; lwbp: number; plnWbp?: number; plnLwbp?: number; pvWbp: number; pvLwbp: number; distributedNote?: string }[] = [];

    for (let i = 1; i <= daysCount; i++) {
      const cur = currMap[i] || { val: 0, pln: 0, poi1: 0, poi2: 0, wbp: 0, lwbp: 0, plnWbp: 0, plnLwbp: 0, pvWbp: 0, pvLwbp: 0 };
      const prev = prevMap[i] || { val: 0, pln: 0, poi1: 0, poi2: 0, wbp: 0, lwbp: 0, plnWbp: 0, plnLwbp: 0, pvWbp: 0, pvLwbp: 0 };

      currentData.push(cur.val);
      previousData.push(monthlyCompareEnabled ? prev.val : 0);

      currentBreakdown.push({
        day: i,
        pln: cur.pln,
        poi1: cur.poi1,
        poi2: cur.poi2,
        wbp: cur.wbp,
        lwbp: cur.lwbp,
        plnWbp: cur.plnWbp,
        plnLwbp: cur.plnLwbp,
        pvWbp: cur.pvWbp,
        pvLwbp: cur.pvLwbp,
        ...(cur.distributedNote ? { distributedNote: cur.distributedNote } : {})
      });

      if (monthlyCompareEnabled) {
        previousBreakdown.push({
          day: i,
          pln: prev.pln,
          poi1: prev.poi1,
          poi2: prev.poi2,
          wbp: prev.wbp,
          lwbp: prev.lwbp,
          plnWbp: prev.plnWbp,
          plnLwbp: prev.plnLwbp,
          pvWbp: prev.pvWbp,
          pvLwbp: prev.pvLwbp,
          ...(prev.distributedNote ? { distributedNote: prev.distributedNote } : {})
        });
      }
    }

    return { currentData, previousData, currentBreakdown, previousBreakdown };
  }, [cubicleAnalytics, summaryData, solarData, cubicleSelector, monthlyPrimaryYear, monthlyPrimaryMonth, monthlyCompareYear, monthlyCompareMonth, monthlyCompareEnabled]);

  // Executive summary combining PLN and Solar PV - fixed for current active month (Bulan Saat Ini)
  const executiveSummary = useMemo(() => {
    const now = new Date();
    const currMonthIdx = now.getMonth(); // 0-11
    const currMonthStr = `${now.getFullYear()}-${String(currMonthIdx + 1).padStart(2, "0")}`;

    // 1. PLN Monthly Metrics for Current Month (fixed for active month)
    let plnKwh = 0;
    let plnCost = 0;
    let plnWbpKwh = 0;
    let plnLwbpKwh = 0;

    const plnSource = fixedMonthlyPln?.summary || (summaryData?.summary?.perMonthSummary ? summaryData?.summary : null);
    if (plnSource?.perMonthSummary && Array.isArray(plnSource.perMonthSummary)) {
      const curMonthPln = plnSource.perMonthSummary.find((m: any) => m.month === currMonthStr) || plnSource.perMonthSummary[currMonthIdx];
      if (curMonthPln) {
        plnKwh = Number(curMonthPln.totalKwh) || 0;
        plnCost = Number(curMonthPln.totalCost) || 0;
        plnWbpKwh = Number(curMonthPln.wbpKwh) || 0;
        plnLwbpKwh = Number(curMonthPln.lwbpKwh) || 0;
      }
    } else if (plnSource?.monthlyKwh) {
      plnKwh = Number(plnSource.monthlyKwh) || 0;
      plnCost = Number(plnSource.monthlyCost) || 0;
      plnWbpKwh = Number(plnSource.monthlyWbpKwh) || 0;
      plnLwbpKwh = Number(plnSource.monthlyLwbpKwh) || 0;
    }

    const effectiveLwbpRate = typeof lwbpRate === "number" && lwbpRate > 0 
      ? lwbpRate 
      : (Number(plnSource?.lwbpRate) > 0 ? Number(plnSource.lwbpRate) : 1035.78);
    const effectiveWbpRate = typeof wbpRate === "number" && wbpRate > 0 
      ? wbpRate 
      : (Number(plnSource?.wbpRate) > 0 ? Number(plnSource.wbpRate) : 1553.67);

    if (plnCost === 0 && plnKwh > 0) {
      if (plnWbpKwh > 0 || plnLwbpKwh > 0) {
        const wCost = Number((plnWbpKwh * effectiveWbpRate).toFixed(2));
        const lwCost = Number((plnLwbpKwh * effectiveLwbpRate).toFixed(2));
        plnCost = Number((wCost + lwCost).toFixed(2));
      } else {
        plnCost = Number((plnKwh * effectiveLwbpRate).toFixed(2));
      }
    }

    // 2. Solar PV Monthly Metrics for Current Month (fixed for active month)
    let poi1Kwh = 0;
    let poi2Kwh = 0;
    let totalPvKwh = 0;
    let pvWbpKwh = 0;
    let pvLwbpKwh = 0;

    // Prioritize active solarData if it covers current active month to ensure 100% synchronization across components
    const isSolarDataForCurrMonth = (solarRange === "day" && solarSelectedYear === now.getFullYear() && solarSelectedMonth === currMonthIdx) ||
      ((solarRange === "month" || solarRange === "ytd") && solarSelectedYear === now.getFullYear());
    const solarSource = (isSolarDataForCurrMonth && solarData?.charts?.monthly)
      ? solarData
      : (fixedMonthlySolar || (solarData?.charts?.monthly ? solarData : null));
    const monthlySolarCharts = solarSource?.charts?.monthly || [];
    const curMonthSolar = monthlySolarCharts.find((m: any) => m.month === currMonthStr) || monthlySolarCharts[currMonthIdx];
    if (curMonthSolar) {
      poi1Kwh = Number(curMonthSolar.poi1) || 0;
      poi2Kwh = Number(curMonthSolar.poi2) || 0;
      totalPvKwh = Number(curMonthSolar.total) || (poi1Kwh + poi2Kwh);
      pvWbpKwh = Number(curMonthSolar.wbp) || 0;
      pvLwbpKwh = Number(curMonthSolar.lwbp) || Math.max(0, totalPvKwh - pvWbpKwh);
    } else if (solarSource?.summary?.monthlyKwh) {
      totalPvKwh = Number(solarSource.summary.monthlyKwh) || 0;
      poi1Kwh = Number(solarSource.summary.poi1MonthlyKwh) || 0;
      poi2Kwh = Number(solarSource.summary.poi2MonthlyKwh) || 0;
      pvWbpKwh = Number(solarSource.summary.monthlyWbpKwh) || 0;
      pvLwbpKwh = Number(solarSource.summary.monthlyLwbpKwh) || Math.max(0, totalPvKwh - pvWbpKwh);
    }

    if (pvWbpKwh === 0 && pvLwbpKwh === 0 && solarSource?.summary) {
      pvWbpKwh = Number(solarSource.summary.monthlyWbpKwh) || 0;
      pvLwbpKwh = Number(solarSource.summary.monthlyLwbpKwh) || Math.max(0, totalPvKwh - pvWbpKwh);
    }
    if (pvWbpKwh === 0 && pvLwbpKwh === 0 && totalPvKwh > 0) {
      pvLwbpKwh = totalPvKwh;
    }
    // Pastikan total PV teralokasi utuh 100% ke LWBP dan WBP (tidak ada selisih kWh live yang bocor)
    if (totalPvKwh > 0 && (pvLwbpKwh + pvWbpKwh) < totalPvKwh) {
      pvLwbpKwh = Math.max(0, totalPvKwh - pvWbpKwh);
    }

    const effectiveSolarRate = (Number(solarSource?.summary?.solarRate) > 0 ? Number(solarSource.summary.solarRate) : effectiveLwbpRate);
    const effectivePvRate = typeof pvRate === "number" && pvRate > 0 
      ? pvRate 
      : (Number(solarSource?.summary?.pvRate) > 0 ? Number(solarSource.summary.pvRate) : 549);

    const pvCost = Number((totalPvKwh * effectivePvRate).toFixed(2));
    
    // Perhitungan dinamis: kWh WBP dihitung penghematannya dengan selisih tarif WBP - Tarif PV,
    // dan kWh LWBP dihitung penghematannya dengan selisih tarif LWBP - Tarif PV
    const plnAvoidedLwbp = Number((pvLwbpKwh * effectiveLwbpRate).toFixed(2));
    const plnAvoidedWbp = Number((pvWbpKwh * effectiveWbpRate).toFixed(2));
    const plnAvoidedCost = Number((plnAvoidedLwbp + plnAvoidedWbp).toFixed(2));
    const savingsCost = Number(Math.max(0, plnAvoidedCost - pvCost).toFixed(2));
    const savingsRate = totalPvKwh > 0 ? Number((savingsCost / totalPvKwh).toFixed(2)) : Number(Math.max(0, effectiveLwbpRate - effectivePvRate).toFixed(2));

    const totalCost = Number((plnCost + pvCost).toFixed(2));
    const totalKwh = Number((plnKwh + totalPvKwh).toFixed(2));
    const netCost = Number(Math.max(0, totalCost - savingsCost).toFixed(2));

    const pctCostPln = totalCost > 0 ? (plnCost / totalCost) * 100 : 0;
    const pctCostPv = totalCost > 0 ? (pvCost / totalCost) * 100 : 0;

    const pctKwhPln = totalKwh > 0 ? (plnKwh / totalKwh) * 100 : 0;
    const pctKwhPv = totalKwh > 0 ? (totalPvKwh / totalKwh) * 100 : 0;

    return {
      plnCost,
      pvCost,
      totalCost,
      pctCostPln,
      pctCostPv,
      plnKwh,
      poi1Kwh,
      poi2Kwh,
      totalPvKwh,
      pvWbpKwh,
      pvLwbpKwh,
      totalKwh,
      pctKwhPln,
      pctKwhPv,
      effectiveLwbpRate,
      effectiveWbpRate,
      effectiveSolarRate,
      effectivePvRate,
      savingsRate,
      savingsCost,
      netCost
    };
  }, [fixedMonthlyPln, fixedMonthlySolar, summaryData, solarData, solarRange, solarSelectedYear, solarSelectedMonth, lwbpRate, wbpRate, pvRate]);

  // Synchronize monthlyMetrics with executiveSummary so all monthly cards show identical numbers
  const monthlyMetrics = executiveSummary;

  // Section F: Monthly consumption metrics computed from selected month daily records (100% synchronized with chart)
  const monthlySelectedMetrics = useMemo(() => {
    const { currentData, currentBreakdown } = cubicleDailyData;
    const totalKwh = (currentData || []).reduce((sum, v) => sum + (Number(v) || 0), 0);

    const effectiveLwbpRate = typeof lwbpRate === "number" && lwbpRate > 0 ? lwbpRate : 1035.78;
    const effectiveWbpRate = typeof wbpRate === "number" && wbpRate > 0 ? wbpRate : 1553.67;
    const effectivePvRate = typeof pvRate === "number" && pvRate > 0 ? pvRate : 549;

    let plnKwh = 0;
    let poi1Kwh = 0;
    let poi2Kwh = 0;
    let totalPvKwh = 0;
    let plnWbpKwh = 0;
    let plnLwbpKwh = 0;
    let pvWbpKwh = 0;
    let pvLwbpKwh = 0;

    if (cubicleSelector === "all") {
      (currentBreakdown || []).forEach((b: any) => {
        plnKwh += (Number(b.pln) || 0);
        poi1Kwh += (Number(b.poi1) || 0);
        poi2Kwh += (Number(b.poi2) || 0);
        plnWbpKwh += (Number(b.plnWbp ?? (b.wbp - (b.pvWbp || 0))) || 0);
        plnLwbpKwh += (Number(b.plnLwbp ?? (b.lwbp - (b.pvLwbp || 0))) || 0);
        pvWbpKwh += (Number(b.pvWbp) || 0);
        pvLwbpKwh += (Number(b.pvLwbp) || 0);
      });
      totalPvKwh = poi1Kwh + poi2Kwh;
    } else if (cubicleSelector === "pln") {
      plnKwh = totalKwh;
      (currentBreakdown || []).forEach((b) => {
        plnWbpKwh += (Number(b.wbp) || 0);
        plnLwbpKwh += (Number(b.lwbp) || 0);
      });
    } else if (cubicleSelector === "poi1") {
      poi1Kwh = totalKwh;
      totalPvKwh = poi1Kwh;
    } else if (cubicleSelector === "poi2") {
      poi2Kwh = totalKwh;
      totalPvKwh = poi2Kwh;
    } else if (cubicleSelector === "wf1" || cubicleSelector === "wf2") {
      plnKwh = totalKwh;
      (currentBreakdown || []).forEach((b) => {
        plnWbpKwh += (Number(b.wbp) || 0);
        plnLwbpKwh += (Number(b.lwbp) || 0);
      });
    }

    const now = new Date();
    const isCurrentActiveMonth = monthlyPrimaryYear === now.getFullYear() && monthlyPrimaryMonth === now.getMonth();
    // When viewing current active month with all sources, ensure 100% alignment with executiveSummary
    if (isCurrentActiveMonth && cubicleSelector === "all" && executiveSummary && (executiveSummary.totalKwh > 0 || executiveSummary.plnKwh > 0 || executiveSummary.totalPvKwh > 0)) {
      return {
        totalKwh: executiveSummary.totalKwh,
        plnKwh: executiveSummary.plnKwh,
        poi1Kwh: executiveSummary.poi1Kwh,
        poi2Kwh: executiveSummary.poi2Kwh,
        totalPvKwh: executiveSummary.totalPvKwh,
        plnWbpKwh,
        plnLwbpKwh,
        pvWbpKwh,
        pvLwbpKwh,
        plnCost: executiveSummary.plnCost,
        pvCost: executiveSummary.pvCost,
        totalCost: executiveSummary.totalCost,
        savingsCost: executiveSummary.savingsCost,
        savingsRate: executiveSummary.savingsRate,
        effectiveLwbpRate,
        effectiveWbpRate,
        effectivePvRate
      };
    }

    const calcPlnWbpCost = Number((plnWbpKwh * effectiveWbpRate).toFixed(2));
    const calcPlnLwbpCost = Number((plnLwbpKwh * effectiveLwbpRate).toFixed(2));
    const plnCost = (plnWbpKwh > 0 || plnLwbpKwh > 0)
      ? Number((calcPlnWbpCost + calcPlnLwbpCost).toFixed(2))
      : Number((plnKwh * effectiveLwbpRate).toFixed(2));

    const pvCost = Number((totalPvKwh * effectivePvRate).toFixed(2));

    const calcPvAvoidedWbp = Number((pvWbpKwh * effectiveWbpRate).toFixed(2));
    const calcPvAvoidedLwbp = Number((pvLwbpKwh * effectiveLwbpRate).toFixed(2));
    const plnAvoidedCost = (pvWbpKwh > 0 || pvLwbpKwh > 0)
      ? Number((calcPvAvoidedWbp + calcPvAvoidedLwbp).toFixed(2))
      : Number((totalPvKwh * effectiveLwbpRate).toFixed(2));

    const savingsCost = Number(Math.max(0, plnAvoidedCost - pvCost).toFixed(2));
    const savingsRate = totalPvKwh > 0 ? Number((savingsCost / totalPvKwh).toFixed(2)) : Number(Math.max(0, effectiveLwbpRate - effectivePvRate).toFixed(2));
    const totalCost = Number((plnCost + pvCost).toFixed(2));

    return {
      totalKwh,
      plnKwh,
      poi1Kwh,
      poi2Kwh,
      totalPvKwh,
      plnWbpKwh,
      plnLwbpKwh,
      pvWbpKwh,
      pvLwbpKwh,
      plnCost,
      pvCost,
      totalCost,
      savingsCost,
      savingsRate,
      effectiveLwbpRate,
      effectiveWbpRate,
      effectivePvRate
    };
  }, [cubicleDailyData, cubicleSelector, lwbpRate, wbpRate, pvRate, monthlyPrimaryYear, monthlyPrimaryMonth, executiveSummary]);

  const [factCategories1, setFactCategories1] = useState<ConsumptionFactCategory[]>(defaultFact1Categories);
  const [factCategories2, setFactCategories2] = useState<ConsumptionFactCategory[]>(defaultFact2Categories);

  // Config panel & access control
  const role = useAuthStore((state) => state.user?.role ?? "user");
  const canAccessConfig = canAccessConfigAndAudit(role);
  const isSeniorUnitHead = isSeniorUnitHeadOrAdmin(role);
  const [showConfigPanel, setShowConfigPanel] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);

  // Senior Unit Head item configuration modal state
  const [showSeniorConfigModal, setShowSeniorConfigModal] = useState(false);
  const [seniorModalFact, setSeniorModalFact] = useState<"consumption_fact_1" | "consumption_fact_2">("consumption_fact_1");
  const [seniorModalDept, setSeniorModalDept] = useState<"all" | "Utility" | "HVAC" | "Other">("all");

  const openSeniorConfigModal = (fact: "consumption_fact_1" | "consumption_fact_2", dept: "all" | "Utility" | "HVAC" | "Other" = "all") => {
    setSeniorModalFact(fact);
    setSeniorModalDept(dept);
    setShowSeniorConfigModal(true);
  };

  const latestBatchRef = useRef<Record<string, any> | null>(null);

  const applyBatchToCategories = (list: ConsumptionFactCategory[], batch: Record<string, any>) => {
    return list.map(item => {
      const rawPm = String(item.value?.pm_id || item.config_key || item.id || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      const normalizedPm = rawPm.startsWith("PM") ? rawPm : `PM${rawPm}`;
      const bItem = batch[normalizedPm] || batch[rawPm] || batch[item.label?.toLowerCase()];
      if (bItem && typeof bItem.currTotalKwh === "number") {
        return { ...item, value: { ...item.value, kWh: bItem.currTotalKwh } };
      }
      return item;
    });
  };

  const latestBatchUpdatedAtRef = useRef<number>(0);

  const mergeLiveKwFromPrev = (next: ConsumptionFactCategory[], prev: ConsumptionFactCategory[]) => {
    const prevKwByKey = new Map<string, number>();
    for (const p of prev) {
      const lw = (p.value as any)?.liveKw;
      if (typeof lw === "number") {
        prevKwByKey.set(p.config_key, lw);
      }
    }
    if (prevKwByKey.size === 0) return next;
    return next.map(item => {
      const lw = prevKwByKey.get(item.config_key);
      return lw !== undefined ? { ...item, value: { ...item.value, liveKw: lw } } : item;
    });
  };

  const refreshFactCategories = useCallback((force: boolean = false) => {
    const reqStartedAt = Date.now();
    const forceParams = force ? `&force=true&_t=${reqStartedAt}` : "";
    getJson<{ data: ConsumptionFactCategory[] }>(`/config/electricity?configType=consumption_fact_1${forceParams}`)
      .then((res) => {
        const raw = (res?.data && res.data.length > 0) ? res.data : defaultFact1Categories;
        // Only apply latestBatchRef if it completed after this request started (prevents stale overwrite)
        const synced = (latestBatchRef.current && latestBatchUpdatedAtRef.current >= reqStartedAt)
          ? applyBatchToCategories(raw, latestBatchRef.current)
          : raw;
        setFactCategories1(prev => mergeLiveKwFromPrev(synced, prev));
      })
      .catch(() => {
        setFactCategories1(prev => mergeLiveKwFromPrev(
          latestBatchRef.current ? applyBatchToCategories(defaultFact1Categories, latestBatchRef.current) : defaultFact1Categories,
          prev
        ));
      });
    getJson<{ data: ConsumptionFactCategory[] }>(`/config/electricity?configType=consumption_fact_2${forceParams}`)
      .then((res) => {
        const raw = (res?.data && res.data.length > 0) ? res.data : defaultFact2Categories;
        const synced = (latestBatchRef.current && latestBatchUpdatedAtRef.current >= reqStartedAt)
          ? applyBatchToCategories(raw, latestBatchRef.current)
          : raw;
        setFactCategories2(prev => mergeLiveKwFromPrev(synced, prev));
      })
      .catch(() => {
        setFactCategories2(prev => mergeLiveKwFromPrev(
          latestBatchRef.current ? applyBatchToCategories(defaultFact2Categories, latestBatchRef.current) : defaultFact2Categories,
          prev
        ));
      });
  }, []);

  // Synchronize fact categories with equipment monthly batch data from database
  const handleEquipmentBatchLoaded = useCallback((batch: Record<string, any>) => {
    if (!batch) return;
    latestBatchRef.current = batch;
    latestBatchUpdatedAtRef.current = Date.now();
    setFactCategories1(prev => applyBatchToCategories(prev, batch));
    setFactCategories2(prev => applyBatchToCategories(prev, batch));
  }, []);

  // Live API Data states
  const [apiSourceUrls, setApiSourceUrls] = useState<Record<string, string>>({});
  const [jsonKeyMap, setJsonKeyMap] = useState<Record<string, string>>({});
  const [apiLiveData, setApiLiveData] = useState<Record<string, any>>({});

  // Sync API configurations for both targets
  useEffect(() => {
    Promise.all([
      getJson<{ success: boolean; rows?: any[] | null }>("/config/api-sources-map?unitId=electricity"),
      getJson<{ success: boolean; rows?: any[] | null }>("/config/api-sources-map?unitId=Cubicle_PLN_PM8000")
    ])
      .then(([resElec, resPln]) => {
        const urls: Record<string, string> = {};
        const keys: Record<string, string> = {};

        const addRows = (rows: any[] | null | undefined) => {
          if (rows) {
            rows.forEach((row: any) => {
              if (row.tagKey) {
                urls[row.tagKey] = row.url || "";
                keys[row.tagKey] = row.jsonKey || "";
              }
            });
          }
        };

        if (resElec && resElec.success) addRows(resElec.rows);
        if (resPln && resPln.success) addRows(resPln.rows);

        setApiSourceUrls(urls);
        setJsonKeyMap(keys);
      })
      .catch((err) => {
        console.error("Failed to load API sources for Electricity dashboard:", err);
      });
  }, []);

  // Poll active URLs (PLN, PLTS, WF1, WF2, EW21, EW22, EW23, etc.)
  useEffect(() => {
    let isMounted = true;

    // Dynamically update factCategories with live kW without overwriting monthly kWh
    const updateCategoriesWithLive = (aggregatedData: Record<string, any>) => {
      const updateWithLive = (list: ConsumptionFactCategory[]) => {
        let changed = false;
        const nextList = list.map(item => {
          const rawUrl = item.value?.endpoint_url;
          const fullUrl = (rawUrl && ENDPOINT_MAP[rawUrl]) ? ENDPOINT_MAP[rawUrl] : rawUrl;
          const dataPayload = (fullUrl && aggregatedData[fullUrl]) || (rawUrl && aggregatedData[rawUrl]);
          const pmId = (item.value?.pm_id || item.value?.json_key || item.config_key || "").toUpperCase();
          const cleanNum = pmId.replace(/\D/g, "");

          if (dataPayload) {
            let foundVal: number | null = null;
            if (Array.isArray(dataPayload)) {
              const entry = dataPayload.find((p: any) => {
                const pId = String(p.PM || p.pm_id || p.PM_ID || "").toUpperCase();
                return pId === pmId || (cleanNum && pId.replace(/\D/g, "") === cleanNum);
              });
              if (entry) {
                const candidate = entry[`Active_Power_Total_${pmId}`] ?? entry[`Active_Power_Total_PM${cleanNum}`] ?? entry.ActivePower ?? entry.Active_Power_Total ?? entry.kW;
                if (candidate !== undefined && candidate !== null) foundVal = Number(candidate);
              }
            } else if (typeof dataPayload === "object") {
              const sub = (item.value?.json_key && dataPayload[item.value.json_key])
                || dataPayload[pmId]
                || (cleanNum ? dataPayload[`PM${cleanNum}`] : undefined);

              if (sub !== undefined && sub !== null) {
                if (typeof sub === "object") {
                  const candidateKeys = [
                    `Active_Power_Total_${pmId}`, `Active_Power_Total_PM${cleanNum}`,
                    "Active_Power_Total", "ActivePower", "kW"
                  ];
                  for (const ck of candidateKeys) {
                    if (sub[ck] !== undefined && sub[ck] !== null) {
                      foundVal = Number(sub[ck]);
                      break;
                    }
                  }
                } else {
                  foundVal = Number(sub);
                }
              }
            }
            if (foundVal !== null && !isNaN(foundVal) && (item.value as any)?.liveKw !== foundVal) {
              changed = true;
              return { ...item, value: { ...item.value, liveKw: foundVal } };
            }
          }
          return item;
        });
        return changed ? nextList : list;
      };
      setFactCategories1(prev => updateWithLive(prev));
      setFactCategories2(prev => updateWithLive(prev));
    };

    const applyLiveTelemetryData = (d: any) => {
      if (!isMounted || !d) return;

      // 1. Extract PLN
      if (d.pln) {
        const isOnline = d.pln.online === true;
        setLivePlnStatus(isOnline);
        if (!isOnline) {
          setLivePGridKw(null);
          setPfStatus("offline");
          setLivePeakDemandKw(null);
        } else {
          setLivePGridKw(d.pln.activePower !== null ? Math.max(0, Number(d.pln.activePower)) : null);
          if (d.pln.powerFactor !== null && d.pln.powerFactor !== undefined) {
            const pfNum = Math.abs(Number(d.pln.powerFactor));
            if (!isNaN(pfNum)) {
              setLivePf(pfNum);
              setPfStatus("connected");
            }
          }
          if (d.pln.peakDemand !== null && d.pln.peakDemand !== undefined) {
            setLivePeakDemandKw(Number(d.pln.peakDemand));
          }
        }
      }

      // 2. Extract WF1
      if (d.wf1) {
        const isOnline = d.wf1.online === true;
        setLiveWf1Status(isOnline);
        setLiveWf1Kw(isOnline && d.wf1.activePower !== null ? Math.max(0, Number(d.wf1.activePower)) : null);
      }

      // 3. Extract WF2
      if (d.wf2) {
        const isOnline = d.wf2.online === true;
        setLiveWf2Status(isOnline);
        setLiveWf2Kw(isOnline && d.wf2.activePower !== null ? Math.max(0, Number(d.wf2.activePower)) : null);
      }

      // 4. Extract PLTS (POI_1 & POI_2)
      if (d.solar) {
        const poi1Online = Boolean(d.solar.poi1?.online);
        const poi2Online = Boolean(d.solar.poi2?.online);
        setPltsLive({
          poi1: {
            status: poi1Online,
            volt_ab: Number(d.solar.raw?.POI_1?.Volt_AB_POI_1) || 0,
            active_power: poi1Online && d.solar.poi1?.activePower !== null ? Math.max(0, Number(d.solar.poi1.activePower)) : 0,
            peak_demand: Number(d.solar.poi1?.peakDemand) || 0,
            total_kwh: Number(d.solar.poi1?.totalKwh) || 0,
            frequency: Number(d.solar.raw?.POI_1?.Frequency_POI_1) || 0
          },
          poi2: {
            status: poi2Online,
            volt_ab: Number(d.solar.raw?.POI_2?.Volt_AB_POI_2) || 0,
            active_power: poi2Online && d.solar.poi2?.activePower !== null ? Math.max(0, Number(d.solar.poi2.activePower)) : 0,
            peak_demand: Number(d.solar.poi2?.peakDemand) || 0,
            total_kwh: Number(d.solar.poi2?.totalKwh) || 0,
            frequency: Number(d.solar.raw?.POI_2?.Frequency_POI_2) || 0
          }
        });
      }

      // 5. Populate apiLiveData dictionary with raw endpoints for getApiVal and sub-cards
      if (d.rawEndpoints) {
        const nextApiData: Record<string, any> = { ...d.rawEndpoints };
        for (const [key, val] of Object.entries(d.rawEndpoints)) {
          if (ENDPOINT_MAP[key]) {
            nextApiData[ENDPOINT_MAP[key]] = val;
          }
          if (key === "electric_pln") {
            nextApiData["http://10.3.161.3:8088/system/webdev/Utility_Dashboard/electric_pln"] = val;
            nextApiData["http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_pln"] = val;
          }
          if (key === "electric_wf1") {
            nextApiData["http://10.3.161.3:8088/system/webdev/Utility_Dashboard/electric_wf1"] = val;
            nextApiData["http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_wf1"] = val;
          }
          if (key === "electric_wf2") {
            nextApiData["http://10.3.161.3:8088/system/webdev/Utility_Dashboard/electric_wf2"] = val;
            nextApiData["http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_wf2"] = val;
          }
          if (key === "electric_plts") {
            nextApiData["http://10.3.161.3:8088/system/webdev/Utility_Dashboard/electric_plts"] = val;
            nextApiData["http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_plts"] = val;
          }
        }
        setApiLiveData(nextApiData);
        updateCategoriesWithLive(nextApiData);
      }
      setIsLiveLoading(false);
    };

    const fetchActiveApiData = async () => {
      if (!isPageActive) return;
      // If WebSocket is actively receiving real-time stream (< 2500ms), do NOT perform redundant HTTP poll
      if (Date.now() - lastOverviewLiveTsRef.current < 2500) {
        return;
      }
      try {
        const res = await getJson<{ success: boolean; data?: any }>("/analytics/electricity/live");
        if (res && res.success && res.data) {
          applyLiveTelemetryData(res.data);
          return;
        }
      } catch {
        // Fallback polling if live batch endpoint fails
      }

      // Fallback candidate URLs check
      const candidateUrls = [
        DEFAULT_PLN_API_URL,
        DEFAULT_WF1_API_URL,
        DEFAULT_WF2_API_URL,
        DEFAULT_PLTS_API_URL,
        DEFAULT_EW21_API_URL,
        DEFAULT_EW22_API_URL,
        DEFAULT_EW23_API_URL,
        ...Object.values(apiSourceUrls).map(u => ENDPOINT_MAP[u] || u)
      ];

      const uniqueUrls = Array.from(new Set(
        candidateUrls.filter((u): u is string => typeof u === "string" && (u.startsWith("http://") || u.startsWith("https://")))
      ));
      if (uniqueUrls.length === 0) {
        if (isMounted) {
          setApiLiveData({});
          setIsLiveLoading(false);
        }
        return;
      }

      const aggregatedData: Record<string, any> = {};
      await Promise.all(
        uniqueUrls.map(async (url) => {
          try {
            const res = await postJson<{ success: boolean; data?: any }>("/config/api-sources/test", {
              url,
              method: "GET"
            });
            if (res && res.success && res.data) {
              aggregatedData[url] = res.data;
              for (const [shortKey, fullUrl] of Object.entries(ENDPOINT_MAP)) {
                if (url === fullUrl || url.includes(shortKey)) {
                  aggregatedData[shortKey] = res.data;
                }
              }
              if (url.includes("electric_pln")) {
                const isPlnOnline = res.data.Status_PM8000 !== false && res.data.status_pm8000 !== false;
                setLivePlnStatus(isPlnOnline);
                if (!isPlnOnline) {
                  setLivePGridKw(null);
                  setPfStatus("offline");
                } else {
                  if (res.data.Active_Power !== undefined) {
                    let plnKw = Number(res.data.Active_Power) || 0;
                    if (plnKw > 10000) plnKw = plnKw / 1000.0;
                    setLivePGridKw(Math.max(0, plnKw));
                  }
                  if (res.data.Power_Factor !== undefined && res.data.Power_Factor !== null) {
                    const pfNum = Math.abs(Number(res.data.Power_Factor));
                    if (!isNaN(pfNum)) {
                      setLivePf(pfNum);
                      setPfStatus("connected");
                    }
                  }
                  const rawPeak = res.data.Peak_Demand_W ?? res.data.Peak_Demand_w ?? res.data.PeakDemand_W ?? res.data.peak_demand_w ?? res.data.Peak_Demand ?? res.data.peak_demand;
                  if (rawPeak !== undefined && rawPeak !== null && !isNaN(Number(rawPeak))) {
                    const peakNum = Number(rawPeak);
                    setLivePeakDemandKw(peakNum > 10000 ? peakNum / 1000.0 : peakNum);
                  }
                }
              }
              if (url.includes("electric_wf1")) {
                const isWf1Online = res.data.Status_PM5500_WF1 !== false && res.data.Status_PM5560 !== false && res.data.Status_PM5500 !== false;
                setLiveWf1Status(isWf1Online);
                if (!isWf1Online) {
                  setLiveWf1Kw(null);
                } else if (res.data.Active_Power_Total !== undefined) {
                  setLiveWf1Kw(Math.max(0, Number(res.data.Active_Power_Total) || 0));
                }
              }
              if (url.includes("electric_wf2")) {
                const isWf2Online = res.data.Status_PM5500_WF2 !== false && res.data.Status_PM5500 !== false && res.data.Status_PM5500_WF1 !== false;
                setLiveWf2Status(isWf2Online);
                if (!isWf2Online) {
                  setLiveWf2Kw(null);
                } else if (res.data.Active_Power_Total !== undefined) {
                  setLiveWf2Kw(Math.max(0, Number(res.data.Active_Power_Total) || 0));
                }
              }
              if (url.includes("electric_plts") && res.data.POI_1 && res.data.POI_2) {
                const poi1Online = Boolean(res.data.POI_1.Status_POI_1 ?? true);
                const poi2Online = Boolean(res.data.POI_2.Status_POI_2 ?? true);
                setPltsLive({
                  poi1: {
                    status: poi1Online,
                    volt_ab: Number(res.data.POI_1.Volt_AB_POI_1) || 0,
                    active_power: poi1Online ? Math.max(0, Number(res.data.POI_1.Scale_Total_KW_POI_1) || 0) : 0,
                    peak_demand: Number(res.data.POI_1.Peak_Demand_ScaleKw_POI_1 ?? res.data.POI_1.Peak_Demand_ScaleKW_POI_1) || 0,
                    total_kwh: Number(res.data.POI_1.Total_KWH_POI_1) || 0,
                    frequency: Number(res.data.POI_1.Frequency_POI_1) || 0
                  },
                  poi2: {
                    status: poi2Online,
                    volt_ab: Number(res.data.POI_2.Volt_AB_POI_2) || 0,
                    active_power: poi2Online ? Math.max(0, Number(res.data.POI_2.Scale_Total_KW_POI_2) || 0) : 0,
                    peak_demand: Number(res.data.POI_2.Peak_Demand_ScaleKw_POI_2 ?? res.data.POI_2.Peak_Demand_ScaleKW_POI_2) || 0,
                    total_kwh: Number(res.data.POI_2.Total_KWH_POI_2) || 0,
                    frequency: Number(res.data.POI_2.Frequency_POI_2) || 0
                  }
                });
              }
            }
          } catch (err) {
            console.error(`Live API poll error on Electricity for URL ${url}:`, err);
          }
        })
      );

      if (isMounted) {
        setApiLiveData(aggregatedData);
        setIsLiveLoading(false);
        updateCategoriesWithLive(aggregatedData);
      }
    };

    fetchActiveApiData();
    const interval = setInterval(fetchActiveApiData, 1000); // Poll per detik (1000ms) stabil dan konsisten

    const socket = getSocket();
    const handleOverviewLive = (livePayload: any) => {
      if (livePayload) {
        lastOverviewLiveTsRef.current = Date.now();
        applyLiveTelemetryData(livePayload);
      }
    };
    socket.on("electricity:overview_live", handleOverviewLive);

    const handlePltsLive = (payload: any) => {
      // If unified overview_live stream is active (<3000ms), let it handle PLTS to avoid conflicting jitter
      if (Date.now() - lastOverviewLiveTsRef.current < 3000) return;
      if (payload?.online === false || payload?.status === false) {
        setPltsLive({
          poi1: { status: false, volt_ab: 0, active_power: 0, peak_demand: 0, total_kwh: 0, frequency: 0 },
          poi2: { status: false, volt_ab: 0, active_power: 0, peak_demand: 0, total_kwh: 0, frequency: 0 }
        });
        return;
      }
      if (payload?.data && Array.isArray(payload.data)) {
        const p1 = payload.data.find((p: any) => p.poi_id === "POI_1");
        const p2 = payload.data.find((p: any) => p.poi_id === "POI_2");
        if (p1 || p2) {
          setPltsLive(prev => ({
            poi1: p1 ? {
              status: p1.status !== null ? Boolean(p1.status) : false,
              volt_ab: p1.volt_ab,
              active_power: p1.active_power,
              peak_demand: Number(p1.peak_demand) || 0,
              total_kwh: p1.total_kwh,
              frequency: p1.frequency
            } : prev.poi1,
            poi2: p2 ? {
              status: p2.status !== null ? Boolean(p2.status) : false,
              volt_ab: p2.volt_ab,
              active_power: p2.active_power,
              peak_demand: Number(p2.peak_demand) || 0,
              total_kwh: p2.total_kwh,
              frequency: p2.frequency
            } : prev.poi2
          }));
        }
      }
    };
    socket.on("electricity:plts_live", handlePltsLive);

    return () => {
      isMounted = false;
      clearInterval(interval);
      socket.off("electricity:overview_live", handleOverviewLive);
      socket.off("electricity:plts_live", handlePltsLive);
    };
  }, [apiSourceUrls, isPageActive]);

  const getApiVal = useCallback((tagKey: string): any => {
    if (tagKey === "pln/power_factor") {
      const plnApi = apiLiveData[DEFAULT_PLN_API_URL];
      if (plnApi?.Status_PM8000 === false || plnApi?.status_pm8000 === false) {
        return null;
      }
      if (livePf !== null && livePf !== undefined && !isNaN(Number(livePf))) {
        return Math.abs(Number(livePf));
      }
      if (plnApi && plnApi.Power_Factor !== undefined && plnApi.Power_Factor !== null) {
        const num = Number(plnApi.Power_Factor);
        if (!isNaN(num)) return Math.abs(num);
      }
      return null;
    }
    const isPlnTag = tagKey.startsWith("pln/") || tagKey === "electricity/p_grid";
    const isWf1Tag = tagKey.startsWith("wf1/");
    const isWf2Tag = tagKey.startsWith("wf2/");
    const url = apiSourceUrls[tagKey] || (isPlnTag ? DEFAULT_PLN_API_URL : isWf1Tag ? DEFAULT_WF1_API_URL : isWf2Tag ? DEFAULT_WF2_API_URL : "");
    const rawJsonKey = jsonKeyMap[tagKey] || ((isPlnTag || isWf1Tag || isWf2Tag) ? DEFAULT_PLN_JSON_KEYS[tagKey] : undefined) || tagKey.split("/")[1];

    if (url && apiLiveData[url]) {
      const plnOff = (isPlnTag || url.includes("electric_pln")) && (apiLiveData[url]?.Status_PM8000 === false || apiLiveData[url]?.status_pm8000 === false);
      const wf1Off = (isWf1Tag || url.includes("electric_wf1")) && (apiLiveData[url]?.Status_PM5500_WF1 === false || apiLiveData[url]?.Status_PM5560 === false || apiLiveData[url]?.Status_PM5500 === false);
      const wf2Off = (isWf2Tag || url.includes("electric_wf2")) && (apiLiveData[url]?.Status_PM5500_WF2 === false || apiLiveData[url]?.Status_PM5500 === false || apiLiveData[url]?.Status_PM5500_WF1 === false);
      if (plnOff || wf1Off || wf2Off) {
        return null;
      }
    }

    if (url && apiLiveData[url] && rawJsonKey) {
      let val = apiLiveData[url][rawJsonKey] ?? 
        (rawJsonKey === "Current_Umbalance" ? apiLiveData[url]["Current_Unbalance"] : undefined) ??
        (rawJsonKey === "Current_Unbalance" ? apiLiveData[url]["Current_Umbalance"] : undefined) ??
        (rawJsonKey === "Volatage_Unbalance" ? apiLiveData[url]["Voltage_Unbalance"] : undefined) ??
        (rawJsonKey === "Voltage_Unbalance" ? apiLiveData[url]["Volatage_Unbalance"] : undefined);

      if (val !== undefined && val !== null) {
        // Power parameters (convert Watts to kW/kVAR/kVA if large)
        if (tagKey === "pln/active_power" || tagKey === "pln/reactive_power" || tagKey === "pln/apparent_power" || tagKey === "electricity/p_grid") {
          if (typeof val === "number" && val > 10000) val = val / 1000.0;
        }
        // Voltage LL (convert Volts to kV)
        if (tagKey === "pln/voltage" && typeof val === "number" && val > 1000) {
          val = val / 1000.0;
        }
        // Voltage L-N (convert Volts to kV)
        if ((tagKey === "pln/voltage_rn" || tagKey === "pln/voltage_sn" || tagKey === "pln/voltage_tn") && typeof val === "number" && val > 1000) {
          val = (val / Math.sqrt(3)) / 1000.0;
        }
        // Unbalances (convert decimal 0.0055 to %)
        if ((tagKey === "pln/unbalance_v" || tagKey === "pln/unbalance_i") && typeof val === "number" && val < 1.0) {
          val = val * 100.0;
        }
        // Power factor convert negative to positive
        if (tagKey === "pln/power_factor" && typeof val === "number") {
          val = Math.abs(val);
        }
        return val;
      }
    }

    // Fallback to live pqData from backend WebSocket / summaryData
    if (summaryData?.pqData && (isPlnTag || tagKey.startsWith("pln/"))) {
      const pq = summaryData.pqData;
      if (tagKey === "pln/reactive_power") return pq.reactivePower;
      if (tagKey === "pln/apparent_power") return pq.apparentPower;
      if (tagKey === "pln/voltage") return pq.voltage;
      if (tagKey === "pln/frequency") return pq.freq;
      if (tagKey === "pln/current_r") return pq.current1 ?? pq.iR;
      if (tagKey === "pln/current_s") return pq.current2 ?? pq.iS;
      if (tagKey === "pln/current_t") return pq.current3 ?? pq.iT;
      if (tagKey === "pln/voltage_rn") return pq.vR ?? pq.vln1;
      if (tagKey === "pln/voltage_sn") return pq.vS ?? pq.vln2;
      if (tagKey === "pln/voltage_tn") return pq.vT ?? pq.vln3;
      if (tagKey === "pln/unbalance_v") return pq.vUnb;
      if (tagKey === "pln/unbalance_i") return pq.iUnb;
    }

    // Solar tags integration from pltsLive / solarData / solarLive
    if (tagKey === "electricity/solar_generation" || tagKey === "solar/total_kwh") {
      const pltsTotal = (pltsLive.poi1.total_kwh || 0) + (pltsLive.poi2.total_kwh || 0);
      if (pltsTotal > 0) return pltsTotal;
      if (solarData?.summary?.totalKwh) return solarData.summary.totalKwh;
      if (solarLive?.totalKwh) return solarLive.totalKwh;
      return 0;
    }

    if (tagKey === "electricity/p_solar" || tagKey === "solar/active_power") {
      const liveKw = (pltsLive.poi1.active_power || 0) + (pltsLive.poi2.active_power || 0);
      if (liveKw > 0) return liveKw;
      if (solarLive?.poi1?.activePower || solarLive?.poi2?.activePower) {
        return (solarLive.poi1?.activePower || 0) + (solarLive.poi2?.activePower || 0);
      }
      return (solarData?.summary?.poi1PeakDemand || 0) + (solarData?.summary?.poi2PeakDemand || 0) || 0;
    }

    if (tagKey === "electricity/solar_capacity") {
      return 1700; // 1.700 kW Solar PV Capacity
    }

    if (tagKey === "electricity/solar_efficiency") {
      const p1Status = pltsLive.poi1.status;
      const p2Status = pltsLive.poi2.status;
      if (p1Status && p2Status) return 98.4;
      if (p1Status || p2Status) return 96.8;
      return 0;
    }

    if (tagKey === "electricity/p_grid") {
      if (livePGridKw !== null && livePGridKw !== undefined) return livePGridKw;
      const plnRaw = apiLiveData[DEFAULT_PLN_API_URL]?.[DEFAULT_PLN_JSON_KEYS["pln/active_power"]];
      if (typeof plnRaw === "number" && plnRaw > 10000) return plnRaw / 1000.0;
      if (typeof plnRaw === "number") return plnRaw;
      if (summaryData?.pln?.activePower) return summaryData.pln.activePower;
      return "API TIDAK TERKIRIM";
    }

    if (!url.trim()) return "BELUM ADA API";
    return "API TIDAK TERKIRIM";
  }, [apiSourceUrls, jsonKeyMap, apiLiveData, summaryData, pltsLive, solarData, solarLive, livePf]);

  const isOfflineVal = useCallback((val: any) => {
    return val === null || val === undefined || val === "BELUM ADA API" || val === "API TIDAK TERKIRIM" || val === "Gagal Polling API" || val === "GAGAL POLLING API" || val === "xx";
  }, []);

  const renderMetricVal = useCallback((val: any, formatFn: (v: number) => string) => {
    if (val === "BELUM ADA API") {
      return <span className="text-red-500 text-xs font-extrabold font-mono uppercase tracking-wider">BELUM ADA API</span>;
    }
    if (val === "API TIDAK TERKIRIM" || val === "xx" || val === "Gagal Polling API" || val === "GAGAL POLLING API" || val === null || val === undefined) {
      return <span className="text-amber-500 text-[10px] font-extrabold font-mono uppercase tracking-wider">Gagal Polling API</span>;
    }
    const num = Number(val);
    if (isNaN(num)) {
      return <span className="text-amber-500 text-[10px] font-extrabold font-mono uppercase tracking-wider">Gagal Polling API</span>;
    }
    return formatFn(num);
  }, []);

  const reqIdRef = useRef(0);
  const solarReqIdRef = useRef(0);

  /* ═══ DATA FETCHING (PLN) ═══ */
  const fetchData = useCallback((showLoading = false, force = false) => {
    const currentReqId = ++reqIdRef.current;
    let url = `/analytics/electricity?deviceId=Cubicle_PLN_PM8000`;
    let cacheKey = "";
    if (range === "custom") {
      url += `&from=${chartStartDate}&to=${chartEndDate}`;
      cacheKey = `custom_${chartStartDate}_${chartEndDate}`;
    } else if (range === "hour") {
      const targetDate = chartStartDate || getLocalTodayString();
      url += `&from=${targetDate}&to=${targetDate}`;
      cacheKey = `hour_${targetDate}`;
    } else if (range === "day") {
      const pad = (n: number) => String(n).padStart(2, "0");
      const monthNum = selectedMonth + 1;
      const lastDay = new Date(selectedYear, monthNum, 0).getDate();
      url += `&from=${selectedYear}-${pad(monthNum)}-01&to=${selectedYear}-${pad(monthNum)}-${pad(lastDay)}`;
      cacheKey = `day_${selectedYear}_${monthNum}`;
    } else {
      url += `&year=${selectedYear}`;
      cacheKey = `${range}_${selectedYear}`;
    }

    if (force) {
      url += `&force=true`;
      plnCacheRef.current.delete(cacheKey);
    }

    const todayStr = getLocalTodayString();
    const isTodayQuery = (range === "hour" && (chartStartDate || todayStr) === todayStr) ||
      (range === "day" && selectedYear === new Date().getFullYear() && selectedMonth === new Date().getMonth()) ||
      ((range === "month" || range === "ytd") && selectedYear === new Date().getFullYear());

    // Instant local memory cache lookup
    const cached = plnCacheRef.current.get(cacheKey);
    const now = Date.now();
    const isFresh = cached && (now - cached.ts < (isTodayQuery ? 30000 : 300000));

    if (!force && cached) {
      setSummaryData(cached.data);
      setChartData(cached.data);
      setSummaryLoading(false);
      setChartLoading(false);
      setIsFilterPending(false);
      if (isFresh) return; // 0ms instant display!
    } else if (showLoading) {
      setIsFilterPending(true);
      if (!summaryData) {
        setSummaryLoading(true);
        setChartLoading(true);
      }
    }

    getJson<{ data: any }>(url)
      .then((res) => {
        if (currentReqId !== reqIdRef.current) return;
        if (res?.data) {
          plnCacheRef.current.set(cacheKey, { data: res.data, ts: Date.now() });
          setSummaryData(res.data);
          setChartData(res.data);
        }
        setSummaryLoading(false);
        setChartLoading(false);
        setIsFilterPending(false);
      })
      .catch((err) => {
        if (currentReqId !== reqIdRef.current) return;
        console.error("Failed to load electricity data", err);
        setSummaryLoading(false);
        setChartLoading(false);
        setIsFilterPending(false);
      });
  }, [range, selectedYear, selectedMonth, chartStartDate, chartEndDate, summaryData]);

  /* ═══ DATA FETCHING (SOLAR) ═══ */
  const fetchSolarData = useCallback((showLoading = false, force = false) => {
    const currentReqId = ++solarReqIdRef.current;
    let solarUrl = `/analytics/solar?`;
    let cacheKey = "";
    if (solarRange === "custom") {
      solarUrl += `from=${solarStartDate}&to=${solarEndDate}`;
      cacheKey = `custom_${solarStartDate}_${solarEndDate}`;
    } else if (solarRange === "hour") {
      const targetDate = solarStartDate || getLocalTodayString();
      solarUrl += `from=${targetDate}&to=${targetDate}`;
      cacheKey = `hour_${targetDate}`;
    } else if (solarRange === "day") {
      const pad = (n: number) => String(n).padStart(2, "0");
      const monthNum = solarSelectedMonth + 1;
      const lastDay = new Date(solarSelectedYear, monthNum, 0).getDate();
      solarUrl += `from=${solarSelectedYear}-${pad(monthNum)}-01&to=${solarSelectedYear}-${pad(monthNum)}-${pad(lastDay)}`;
      cacheKey = `day_${solarSelectedYear}_${monthNum}`;
    } else {
      solarUrl += `year=${solarSelectedYear}`;
      cacheKey = `${solarRange}_${solarSelectedYear}`;
    }

    if (force) {
      solarUrl += `&force=true`;
      solarCacheRef.current.delete(cacheKey);
    }

    const todayStr = getLocalTodayString();
    const isTodayQuery = (solarRange === "hour" && (solarStartDate || todayStr) === todayStr) ||
      (solarRange === "day" && solarSelectedYear === new Date().getFullYear() && solarSelectedMonth === new Date().getMonth()) ||
      ((solarRange === "month" || solarRange === "ytd") && solarSelectedYear === new Date().getFullYear());

    // Instant local memory cache lookup
    const cached = solarCacheRef.current.get(cacheKey);
    const now = Date.now();
    const isFresh = cached && (now - cached.ts < (isTodayQuery ? 30000 : 300000));

    if (!force && cached) {
      setSolarData(cached.data);
      if (cached.data.live && isTodayQuery) {
        setSolarLive(cached.data.live);
      }
      setSolarLoading(false);
      setIsSolarFilterPending(false);
      if (isFresh) return; // 0ms instant display!
    } else if (showLoading) {
      setIsSolarFilterPending(true);
    }

    getJson<{ data: any }>(solarUrl)
      .then((res) => {
        if (currentReqId !== solarReqIdRef.current) return;
        if (res?.data) {
          solarCacheRef.current.set(cacheKey, { data: res.data, ts: Date.now() });
          setSolarData(res.data);
          if (res.data.live && isTodayQuery) {
            setSolarLive(res.data.live);
          }
        }
        setSolarLoading(false);
        setIsSolarFilterPending(false);
      })
      .catch((err) => {
        if (currentReqId !== solarReqIdRef.current) return;
        console.warn("Failed to load solar data", err);
        setSolarLoading(false);
        setIsSolarFilterPending(false);
      });
  }, [solarRange, solarSelectedYear, solarSelectedMonth, solarStartDate, solarEndDate]);

  // Dedicated fetcher for fixed monthly executive recap (Bulan Ini)
  const fetchFixedMonthlyData = useCallback((force = false) => {
    const curYear = new Date().getFullYear();
    const forceQuery = force ? "&force=true" : "";
    Promise.all([
      getJson<{ data: any }>(`/analytics/electricity?deviceId=Cubicle_PLN_PM8000&year=${curYear}&_t=${Date.now()}${forceQuery}`),
      getJson<{ data: any }>(`/analytics/solar?year=${curYear}&_t=${Date.now()}${forceQuery}`)
    ]).then(([resPln, resSolar]) => {
      if (resPln?.data) setFixedMonthlyPln(resPln.data);
      if (resSolar?.data) setFixedMonthlySolar(resSolar.data);
      setFixedMonthlyLoading(false);
    }).catch((err) => {
      console.warn("Failed to load fixed monthly executive data:", err);
      setFixedMonthlyLoading(false);
    });
  }, []);

  useEffect(() => {
    fetchFixedMonthlyData(true);
  }, [fetchFixedMonthlyData]);

  useEffect(() => {
    fetchData(true);
  }, [fetchData]);

  useEffect(() => {
    fetchSolarData(true);
  }, [fetchSolarData]);

  // Database historical auto-refresh only when new telemetry enters via websocket
  useEffect(() => {
    let active = true;
    const socket = getSocket();

    const isPlnCurrentActivePeriod = () => {
      const todayStr = getLocalTodayString();
      const curYear = new Date().getFullYear();
      const curMonth = new Date().getMonth();
      if (range === "hour") return (chartStartDate || todayStr) === todayStr;
      if (range === "day") return selectedYear === curYear && selectedMonth === curMonth;
      if (range === "month" || range === "ytd") return selectedYear === curYear;
      if (range === "custom") return chartEndDate >= todayStr;
      return true;
    };

    const isSolarCurrentActivePeriod = () => {
      const todayStr = getLocalTodayString();
      const curYear = new Date().getFullYear();
      const curMonth = new Date().getMonth();
      if (solarRange === "hour") return (solarStartDate || todayStr) === todayStr;
      if (solarRange === "day") return solarSelectedYear === curYear && solarSelectedMonth === curMonth;
      if (solarRange === "month" || solarRange === "ytd") return solarSelectedYear === curYear;
      if (solarRange === "custom") return solarEndDate >= todayStr;
      return true;
    };

    let refreshDebounceTimer: any = null;
    const triggerSimultaneousRefresh = () => {
      if (!active) return;
      if (refreshDebounceTimer) clearTimeout(refreshDebounceTimer);
      refreshDebounceTimer = setTimeout(() => {
        plnCacheRef.current.clear();
        solarCacheRef.current.clear();
        // Auto-refresh bersamaan untuk seluruh chart konsumsi kWh & Biaya serta rekapitulasi
        Promise.all([
          isPlnCurrentActivePeriod() ? fetchData(false, true) : Promise.resolve(),
          isSolarCurrentActivePeriod() ? fetchSolarData(false, true) : Promise.resolve(),
          fetchFixedMonthlyData(true),
          fetchCubicleAnalytics(true),
          refreshFactCategories(true)
        ]);
      }, 150);
    };

    const handleElectricityUpdate = () => {
      triggerSimultaneousRefresh();
    };

    const handleSolarUpdate = () => {
      triggerSimultaneousRefresh();
    };
    const handleLiveUpdate = (payload: any) => {
      if (!active || !payload) return;
      // If unified overview_live stream is actively handling overview data, yield to prevent jitter/flicker
      if (Date.now() - lastOverviewLiveTsRef.current < 3000) return;
      const isOffline = payload.online === false || payload.status === false || payload.pqData?.pfStatus === "offline";

      if (payload.deviceId === "Cubicle_PLN_PM8000") {
        if (isOffline) {
          setLivePGridKw(null);
          setPfStatus("offline");
          setLivePeakDemandKw(null);
        } else if (payload.pqData) {
          if (payload.pqData.pf !== undefined && payload.pqData.pf !== null) {
            setLivePf(payload.pqData.pf);
            setPfStatus(payload.pqData.pfStatus || "connected");
          }
          if (typeof payload.pqData.activePower === "number") {
            setLivePGridKw(payload.pqData.activePower);
            setIsLiveLoading(false);
          }
          if (payload.pqData.peakDemand !== undefined) {
            setLivePeakDemandKw(payload.pqData.peakDemand !== null ? Number(payload.pqData.peakDemand) : null);
          }
        }
      } else if (payload.deviceId === "Feeder_WF1_PM5560") {
        if (isOffline) {
          setLiveWf1Kw(null);
          setLiveWf1Status(false);
        } else if (payload.pqData && typeof payload.pqData.activePower === "number") {
          setLiveWf1Kw(payload.pqData.activePower);
          setLiveWf1Status(payload.pqData.pfStatus === "connected");
        }
      } else if (payload.deviceId === "Feeder_WF2_PM5500") {
        if (isOffline) {
          setLiveWf2Kw(null);
          setLiveWf2Status(false);
        } else if (payload.pqData && typeof payload.pqData.activePower === "number") {
          setLiveWf2Kw(payload.pqData.activePower);
          setLiveWf2Status(payload.pqData.pfStatus === "connected");
        }
      }
    };
    const handleSolarLive = (payload: any) => {
      if (!active || !payload) return;
      if (Date.now() - lastOverviewLiveTsRef.current < 3000) return;
      if (payload.online === false || payload.status === false) {
        setSolarLive((prev: any) => prev ? ({ ...prev, online: false, status: false, poi1: { ...prev.poi1, status: false, activePower: null as any }, poi2: { ...prev.poi2, status: false, activePower: null as any } }) : payload);
        return;
      }
      setSolarLive(payload);
    };
    const handlePmLiveUpdate = (payload: any) => {
      if (!active || !payload?.data || !Array.isArray(payload.data)) return;
      const records = payload.data;
      const updateList = (list: ConsumptionFactCategory[]) => {
        let changed = false;
        const next = list.map(item => {
          const pmId = (item.value?.pm_id || item.value?.json_key || item.config_key || "").toUpperCase();
          const cleanNum = pmId.replace(/\D/g, "");
          const match = records.find((r: any) => {
            const rId = String(r.pm_id || r.pm || "").toUpperCase();
            return rId === pmId || (cleanNum && rId.replace(/\D/g, "") === cleanNum);
          });
          if (match && typeof match.active_power_total === "number") {
            const kw = Math.max(0, match.active_power_total);
            if ((item.value as any)?.liveKw !== kw) {
              changed = true;
              return { ...item, value: { ...item.value, liveKw: kw } };
            }
          }
          return item;
        });
        return changed ? next : list;
      };
      setFactCategories1(prev => updateList(prev));
      setFactCategories2(prev => updateList(prev));
    };
    const handleConfigUpdate = () => {
      useConfigStore.getState().fetchRates().then(() => {
        if (active) {
          fetchData(false);
          fetchSolarData(false);
        }
      });
    };
    const handlePfStatus = (payload: any) => {
      if (active) {
        setLivePf(payload.value);
        setPfStatus(payload.status);
      }
    };

    const handleConnect = () => {
      if (!active) return;
      fetchFixedMonthlyData(true);
      fetchCubicleAnalytics(true);
    };

    socket.on("connect", handleConnect);
    socket.on("electricity:update", handleElectricityUpdate);
    socket.on("historian:minute_update", handleElectricityUpdate);
    socket.on("electricity:live_update", handleLiveUpdate);
    socket.on("electricity:pm_live_update", handlePmLiveUpdate);
    socket.on("electricity:solar_live", handleSolarLive);
    socket.on("solar:live_update", handleSolarLive);
    socket.on("solar:update", handleSolarUpdate);
    socket.on("config:update", handleConfigUpdate);
    socket.on("power_factor:status", handlePfStatus);
    return () => {
      active = false;
      socket.off("connect", handleConnect);
      socket.off("electricity:update", handleElectricityUpdate);
      socket.off("historian:minute_update", handleElectricityUpdate);
      socket.off("electricity:live_update", handleLiveUpdate);
      socket.off("electricity:pm_live_update", handlePmLiveUpdate);
      socket.off("electricity:solar_live", handleSolarLive);
      socket.off("solar:live_update", handleSolarLive);
      socket.off("solar:update", handleSolarUpdate);
      socket.off("config:update", handleConfigUpdate);
      socket.off("power_factor:status", handlePfStatus);
    };
  }, [fetchData, fetchSolarData, fetchCubicleAnalytics, fetchFixedMonthlyData, refreshFactCategories, range, selectedYear, selectedMonth, chartStartDate, chartEndDate, solarRange, solarSelectedYear, solarSelectedMonth, solarStartDate, solarEndDate]);

  // Load consumption fact categories
  useEffect(() => {
    refreshFactCategories();
  }, [refreshFactCategories]);

  // Filters for Utility and HVAC Departments ("Fact 1", "Fact 2")
  const [utilityFilter, setUtilityFilter] = useState<"Fact 1" | "Fact 2">("Fact 1");
  const [hvacFilter, setHvacFilter] = useState<"Fact 1" | "Fact 2">("Fact 1");

  // Helper to classify category name into department and sub-area
  const classifyArea = useCallback((label: string, itemValue?: any): { department: "Utility" | "HVAC" | "Other"; subArea: string } => {
    if (itemValue?.department) {
      return {
        department: itemValue.department,
        subArea: itemValue.subArea || (itemValue.department === "Utility" ? "Utility System" : itemValue.department === "HVAC" ? "HVAC System" : "Others")
      };
    }
    const lbl = (label || "").toLowerCase();
    
    // HVAC matchers
    if (lbl.includes("chiller")) return { department: "HVAC", subArea: "Chillers" };
    if (lbl.includes("ahu")) return { department: "HVAC", subArea: "AHUs" };
    if (lbl.includes("ac ") || lbl.endsWith(" ac") || lbl.includes("split") || lbl.includes("fcu")) {
      return { department: "HVAC", subArea: "AC Split / FCU" };
    }
    if (lbl.includes("hvac") || lbl.includes("cleanroom") || lbl.includes("stability") || lbl.includes("heater")) {
      return { department: "HVAC", subArea: "Cleanroom HVAC" };
    }
    
    // Utility matchers
    if (lbl.includes("boiler")) return { department: "Utility", subArea: "Boiler" };
    if (lbl.includes("compressor") || lbl.includes("dryer")) return { department: "Utility", subArea: "Compressors" };
    if (lbl.includes("cooling tower") || lbl.includes("fan-") || lbl.includes("ct-")) return { department: "Utility", subArea: "Cooling Towers" };
    if (lbl.includes("wtp") || lbl.includes("wwtp") || lbl.includes("pump") || lbl.includes("water")) {
      return { department: "Utility", subArea: "Water / WTP" };
    }
    
    // Default to Other
    if (lbl.includes("production") || lbl.includes("machinery") || lbl.includes("line")) {
      return { department: "Other", subArea: "Production Lines" };
    }
    return { department: "Other", subArea: "Others" };
  }, []);

  const combinedAllCategories = useMemo(() => {
    const list1 = factCategories1.length > 0 ? factCategories1 : defaultFact1Categories;
    const list2 = factCategories2.length > 0 ? factCategories2 : defaultFact2Categories;
    const items1 = list1.map(c => ({ ...c, fact: "Fact 1" as const }));
    const items2 = list2.map(c => ({ ...c, fact: "Fact 2" as const }));
    return [...items1, ...items2];
  }, [factCategories1, factCategories2]);

  // Memoized lists of parsed categories by department and source Fact
  const utilityData = useMemo(() => {
    const filtered = combinedAllCategories.filter(c => c.enabled && c.fact === utilityFilter);
    const categorized = filtered
      .map(c => ({ ...c, info: classifyArea(c.label, c.value) }))
      .filter(c => c.info.department === "Utility");

    const subAreaSums: Record<string, number> = {};
    categorized.forEach(c => {
      subAreaSums[c.info.subArea] = (subAreaSums[c.info.subArea] || 0) + (c.value?.kWh ?? 0);
    });

    const totalKwh = categorized.reduce((sum, c) => sum + (c.value?.kWh ?? 0), 0);
    const activeCount = categorized.length;

    return {
      totalKwh,
      activeCount,
      subAreaSums,
      items: categorized
    };
  }, [combinedAllCategories, utilityFilter, classifyArea]);

  const hvacData = useMemo(() => {
    const filtered = combinedAllCategories.filter(c => c.enabled && c.fact === hvacFilter);
    const categorized = filtered
      .map(c => ({ ...c, info: classifyArea(c.label, c.value) }))
      .filter(c => c.info.department === "HVAC");

    const subAreaSums: Record<string, number> = {};
    categorized.forEach(c => {
      subAreaSums[c.info.subArea] = (subAreaSums[c.info.subArea] || 0) + (c.value?.kWh ?? 0);
    });

    const totalKwh = categorized.reduce((sum, c) => sum + (c.value?.kWh ?? 0), 0);
    const activeCount = categorized.length;

    return {
      totalKwh,
      activeCount,
      subAreaSums,
      items: categorized
    };
  }, [combinedAllCategories, hvacFilter, classifyArea]);

  // Compute grand total of all enabled categories to get percentage shares
  const allFactTotal = useMemo(() => {
    const t1 = factCategories1.filter(c => c.enabled).reduce((sum, c) => sum + (c.value?.kWh ?? 0), 0);
    const t2 = factCategories2.filter(c => c.enabled).reduce((sum, c) => sum + (c.value?.kWh ?? 0), 0);
    return t1 + t2;
  }, [factCategories1, factCategories2]);

  const utilityDonutSegments = useMemo(() => {
    const total = utilityData.totalKwh;
    if (total === 0) return [];
    
    const colors = ["#3b82f6", "#10b981", "#f59e0b", "#8b5cf6", "#64748b"];
    return Object.entries(utilityData.subAreaSums)
      .sort((a, b) => b[1] - a[1])
      .map(([label, val], idx) => ({
        label,
        value: Math.round((val / total) * 100),
        color: colors[idx % colors.length]
      }));
  }, [utilityData]);

  const hvacDonutSegments = useMemo(() => {
    const total = hvacData.totalKwh;
    if (total === 0) return [];
    
    const colors = ["#06b6d4", "#ec4899", "#84cc16", "#eab308", "#64748b"];
    return Object.entries(hvacData.subAreaSums)
      .sort((a, b) => b[1] - a[1])
      .map(([label, val], idx) => ({
        label,
        value: Math.round((val / total) * 100),
        color: colors[idx % colors.length]
      }));
  }, [hvacData]);

  const hasSummaryData = !!summaryData;
  const hasChartData = !!chartData;

  /* ═══ COMPUTED: CARD SUMMARY ═══ */
  const currentMonth = useMemo(() => {
    if (range === "day") return selectedMonth + 1;
    const now = new Date();
    if (selectedYear === now.getFullYear()) return now.getMonth() + 1;
    if (hasChartData && chartData.charts.daily) {
      for (let m = 12; m >= 1; m--) {
        const monthPrefix = `${selectedYear}-${String(m).padStart(2, "0")}`;
        const hasVal = chartData.charts.daily.some((d: any) => d.day.startsWith(monthPrefix) && d.value > 0);
        if (hasVal) return m;
      }
    }
    return 12;
  }, [hasChartData, chartData, selectedYear, range, selectedMonth]);

  const monthlyDailyRecords = useMemo(() => {
    if (hasChartData && chartData.charts.daily) {
      const monthPrefix = `${selectedYear}-${String(currentMonth).padStart(2, "0")}`;
      return chartData.charts.daily.filter((d: any) => d.day.startsWith(monthPrefix));
    }
    return [];
  }, [hasChartData, chartData, selectedYear, currentMonth]);

  const customDailyRecords = useMemo(() => {
    if (hasChartData && chartData.charts.daily && range === "custom") {
      return chartData.charts.daily.filter((d: any) => d.day >= chartStartDate && d.day <= chartEndDate);
    }
    return [];
  }, [hasChartData, chartData, range, chartStartDate, chartEndDate]);

  const cardSummary = useMemo(() => {
    if (!hasSummaryData || !summaryData) {
      return { totalCost: 0, totalKwh: 0, peakDemand: 0, peakDemandTs: null, loadFactor: 0, wbpKwh: 0, lwbpKwh: 0, wbpCost: 0, lwbpCost: 0 };
    }
    if (range === "hour") {
      const isToday = (chartStartDate || getLocalTodayString()) === getLocalTodayString();
      const todayKwh = isToday ? ((summaryData.summary?.todayWbpKwh ?? 0) + (summaryData.summary?.todayLwbpKwh ?? 0) || (summaryData.summary?.todayKwh ?? 0)) : (summaryData.summary?.totalKwh ?? 0);
      const todayWbpKwh = isToday ? (summaryData.summary?.todayWbpKwh ?? 0) : (summaryData.summary?.wbpKwh ?? 0);
      const todayLwbpKwh = isToday ? (summaryData.summary?.todayLwbpKwh ?? 0) : (summaryData.summary?.lwbpKwh ?? 0);
      const todayWbpCost = isToday ? (summaryData.summary?.todayWbpCost ?? (todayWbpKwh * wbpRate)) : (summaryData.summary?.wbpCost ?? (todayWbpKwh * wbpRate));
      const todayLwbpCost = isToday ? (summaryData.summary?.todayLwbpCost ?? (todayLwbpKwh * lwbpRate)) : (summaryData.summary?.lwbpCost ?? (todayLwbpKwh * lwbpRate));
      const todayCost = (todayWbpCost + todayLwbpCost) || (summaryData.summary?.totalCost ?? 0);

      const plnRaw = apiLiveData["electric_pln"] || apiLiveData[DEFAULT_PLN_API_URL] || apiLiveData["http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_pln"] || apiLiveData["http://10.3.161.3:8088/system/webdev/Utility_Dashboard/electric_pln"];
      const rawPeak = plnRaw?.Peak_Demand_W ?? plnRaw?.Peak_Demand_w ?? plnRaw?.PeakDemand_W ?? plnRaw?.peak_demand_w ?? plnRaw?.Peak_Demand ?? plnRaw?.peak_demand;
      const livePeakFromApi = (rawPeak !== undefined && rawPeak !== null && !isNaN(Number(rawPeak)))
        ? (Number(rawPeak) > 10000 ? Number(rawPeak) / 1000.0 : Number(rawPeak))
        : (livePeakDemandKw !== null && !isNaN(Number(livePeakDemandKw)) ? Number(livePeakDemandKw) : null);

      return {
        totalCost: todayCost || (summaryData.summary?.totalCost ?? 0),
        totalKwh: todayKwh || (summaryData.summary?.totalKwh ?? 0),
        peakDemand: (isToday && livePeakFromApi) ? livePeakFromApi : (summaryData.summary?.peakDemand || livePeakFromApi || summaryData.pqData?.activePower || 0),
        peakDemandTs: (isToday && livePeakFromApi) ? (summaryData.summary?.peakDemandTs || new Date().toISOString()) : (summaryData.summary?.peakDemandTs || summaryData.pqData?.activePowerTs),
        loadFactor: summaryData.pqData?.pf ? Math.abs(summaryData.pqData.pf) * 100 : 0,
        wbpKwh: todayWbpKwh || (summaryData.summary?.wbpKwh ?? 0),
        lwbpKwh: todayLwbpKwh || (summaryData.summary?.lwbpKwh ?? 0),
        wbpCost: todayWbpCost || (summaryData.summary?.wbpCost ?? 0),
        lwbpCost: todayLwbpCost || (summaryData.summary?.lwbpCost ?? 0)
      };
    }
    if (range === "day") {
      const targetMonthKey = `${selectedYear}-${String(selectedMonth + 1).padStart(2, "0")}`;
      const monthData = summaryData.summary?.perMonthSummary?.find((pm: any) => pm.month === targetMonthKey) || summaryData.summary?.perMonthSummary?.[selectedMonth];
      if (monthData) {
        const mWbpKwh = Number(monthData.wbpKwh) || 0;
        const mLwbpKwh = Number(monthData.lwbpKwh) || 0;
        const effectiveWbp = (typeof wbpRate === "number" && wbpRate > 0) ? wbpRate : (Number(summaryData.summary?.wbpRate) || 1553.67);
        const effectiveLwbp = (typeof lwbpRate === "number" && lwbpRate > 0) ? lwbpRate : (Number(summaryData.summary?.lwbpRate) || 1035.78);
        const wbpCost = monthData.wbpCost ? Number(monthData.wbpCost) : (mWbpKwh * effectiveWbp);
        const lwbpCost = monthData.lwbpCost ? Number(monthData.lwbpCost) : (mLwbpKwh * effectiveLwbp);
        const totalCost = monthData.totalCost ? Number(monthData.totalCost) : (wbpCost + lwbpCost);
        return {
          totalCost,
          totalKwh: monthData.totalKwh,
          peakDemand: monthData.peakDemand,
          peakDemandTs: monthData.peakDemandTs,
          loadFactor: summaryData.pqData?.pf ? Math.abs(summaryData.pqData.pf) * 100 : 0,
          wbpKwh: mWbpKwh,
          lwbpKwh: mLwbpKwh,
          wbpCost,
          lwbpCost
        };
      }
    }
    const effectiveWbp = (typeof wbpRate === "number" && wbpRate > 0) ? wbpRate : (Number(summaryData.summary?.wbpRate) || 1553.67);
    const effectiveLwbp = (typeof lwbpRate === "number" && lwbpRate > 0) ? lwbpRate : (Number(summaryData.summary?.lwbpRate) || 1035.78);
    const defWbpKwh = Number(summaryData.summary?.wbpKwh) || 0;
    const defLwbpKwh = Number(summaryData.summary?.lwbpKwh) || 0;
    const defWbpCost = summaryData.summary?.wbpCost ? Number(summaryData.summary.wbpCost) : (defWbpKwh * effectiveWbp);
    const defLwbpCost = summaryData.summary?.lwbpCost ? Number(summaryData.summary.lwbpCost) : (defLwbpKwh * effectiveLwbp);
    const defTotalCost = summaryData.summary?.totalCost ? Number(summaryData.summary.totalCost) : (defWbpCost + defLwbpCost);
    return {
      totalCost: defTotalCost,
      totalKwh: summaryData.summary?.totalKwh ?? (defWbpKwh + defLwbpKwh),
      peakDemand: summaryData.summary?.peakDemand || summaryData.pqData?.activePower || 0,
      peakDemandTs: summaryData.summary?.peakDemandTs || summaryData.pqData?.activePowerTs,
      loadFactor: summaryData.pqData?.pf ? Math.abs(summaryData.pqData.pf) * 100 : 0,
      wbpKwh: defWbpKwh,
      lwbpKwh: defLwbpKwh,
      wbpCost: defWbpCost,
      lwbpCost: defLwbpCost
    };
  }, [hasSummaryData, summaryData, range, selectedYear, selectedMonth, chartStartDate, wbpRate, lwbpRate]);

  /* ═══ COMPUTED: CHART DATA ═══ */
  const barLabels = useMemo(() => {
    if (hasChartData) {
      if (range === "hour" || (range === "custom" && chartStartDate === chartEndDate)) {
        return Array.from({ length: 24 }, (_, i) => `${i.toString().padStart(2, "0")}:00`);
      } else if (range === "day") {
        return monthlyDailyRecords.map((d: any) => d.day.split("-")[2]);
      } else if (range === "custom") {
        return customDailyRecords.map((d: any) => { const p = d.day.split("-"); return `${p[2]}/${p[1]}`; });
      } else {
        return chartData.charts.monthly.map((m: any) => { const [yr, mo] = m.month.split("-").map(Number); return `${MONTH_SHORT_ID[mo - 1]} ${yr}`; });
      }
    }
    return buildTimeLabels(config.points, config.type);
  }, [hasChartData, range, config, chartData, monthlyDailyRecords, customDailyRecords, chartStartDate, chartEndDate]);

  const barWbpValues = useMemo(() => {
    if (hasChartData) {
      if (range === "hour") return chartData.charts.hourlyWbp || Array(24).fill(0);
      if (range === "day") return monthlyDailyRecords.map((d: any) => d.wbp || 0);
      if (range === "custom") return chartStartDate === chartEndDate ? (chartData.charts.hourlyWbp || Array(24).fill(0)) : customDailyRecords.map((d: any) => d.wbp || 0);
      return chartData.charts.monthly.map((m: any) => m.wbp || 0);
    }
    return Array(config.points).fill(0);
  }, [hasChartData, range, config, chartData, monthlyDailyRecords, customDailyRecords, chartStartDate, chartEndDate]);

  const barLwbpValues = useMemo(() => {
    if (hasChartData) {
      if (range === "hour") return chartData.charts.hourlyLwbp || Array(24).fill(0);
      if (range === "day") return monthlyDailyRecords.map((d: any) => d.lwbp || 0);
      if (range === "custom") return chartStartDate === chartEndDate ? (chartData.charts.hourlyLwbp || Array(24).fill(0)) : customDailyRecords.map((d: any) => d.lwbp || 0);
      return chartData.charts.monthly.map((m: any) => m.lwbp || 0);
    }
    return Array(config.points).fill(0);
  }, [hasChartData, range, config, chartData, monthlyDailyRecords, customDailyRecords, chartStartDate, chartEndDate]);

  const barUnit = useMemo(() => (range === "hour" || range === "day" || range === "custom") ? "kWh" : "MWh", [range]);

  const donutSegments = useMemo(() => {
    if (hasChartData) {
      let wbp = chartData.summary.wbpKwh ?? 0;
      let total = chartData.summary.totalKwh ?? 0;
      if (range === "hour") {
        const isToday = (chartStartDate || getLocalTodayString()) === getLocalTodayString();
        if (isToday && (chartData.summary.todayWbpKwh || chartData.summary.todayLwbpKwh)) {
          wbp = chartData.summary.todayWbpKwh ?? 0;
          total = (chartData.summary.todayWbpKwh ?? 0) + (chartData.summary.todayLwbpKwh ?? 0);
        } else {
          wbp = chartData.summary.wbpKwh ?? 0;
          total = chartData.summary.totalKwh ?? 0;
        }
      } else if (range === "day") {
        const targetMonthKey = `${selectedYear}-${String(selectedMonth + 1).padStart(2, "0")}`;
        const monthData = chartData.summary?.perMonthSummary?.find((pm: any) => pm.month === targetMonthKey);
        if (monthData) {
          wbp = monthData.wbpKwh ?? 0;
          total = monthData.totalKwh ?? 0;
        } else {
          wbp = chartData.summary.wbpKwh ?? 0;
          total = chartData.summary.totalKwh ?? 0;
        }
      } else if (range === "custom") {
        if (chartStartDate === chartEndDate) {
          const hW = chartData.charts.hourlyWbp || [];
          const hL = chartData.charts.hourlyLwbp || [];
          wbp = hW.reduce((a: number, c: number) => a + c, 0);
          total = wbp + hL.reduce((a: number, c: number) => a + c, 0);
        } else {
          wbp = customDailyRecords.reduce((a: number, c: any) => a + (c.wbp || 0), 0);
          total = wbp + customDailyRecords.reduce((a: number, c: any) => a + (c.lwbp || 0), 0);
        }
      }
      if (total > 0) {
        const wbpPct = Math.round((wbp / total) * 100);
        return [{ label: "Beban WBP (17-22)", value: wbpPct, color: "#ef4444" }, { label: "Beban LWBP", value: 100 - wbpPct, color: "#3b82f6" }];
      }
    }
    return [{ label: "Beban WBP (17-22)", value: 0, color: "#ef4444" }, { label: "Beban LWBP", value: 0, color: "#3b82f6" }];
  }, [hasChartData, chartData, range, selectedYear, selectedMonth, customDailyRecords, chartStartDate, chartEndDate]);

  /* ═══ PLN STACKED BAR (+ OPTIONAL PV OVERLAY) ═══ */
  const barPvValues = useMemo<number[]>(() => {
    if (!solarData?.charts) return Array(barLabels.length).fill(0);
    if (range === "hour" || (range === "custom" && chartStartDate === chartEndDate)) {
      const p1: number[] = solarData.charts.hourlyPoi1 || Array(24).fill(0);
      const p2: number[] = solarData.charts.hourlyPoi2 || Array(24).fill(0);
      return Array.from({ length: 24 }, (_, i) => Number(((Number(p1[i]) || 0) + (Number(p2[i]) || 0)).toFixed(2)));
    }
    if (range === "day") {
      const lookup = new Map<string, number>();
      (solarData.charts.daily || []).forEach((d: any) => {
        if (d?.day) lookup.set(d.day, (Number(d.poi1) || 0) + (Number(d.poi2) || 0));
      });
      return monthlyDailyRecords.map((d: any) => Number((lookup.get(d.day) || 0).toFixed(2)));
    }
    if (range === "custom") {
      const lookup = new Map<string, number>();
      (solarData.charts.daily || []).forEach((d: any) => {
        if (d?.day) lookup.set(d.day, (Number(d.poi1) || 0) + (Number(d.poi2) || 0));
      });
      return customDailyRecords.map((d: any) => Number((lookup.get(d.day) || 0).toFixed(2)));
    }
    // "month" | "ytd" — PLN monthly bars use MWh while Solar monthly data uses kWh
    const lookup = new Map<string, number>();
    (solarData.charts.monthly || []).forEach((m: any) => {
      if (m?.month) {
        const totKwh = typeof m.total === "number" && m.total > 0 ? m.total : (Number(m.poi1) || 0) + (Number(m.poi2) || 0);
        lookup.set(m.month, totKwh);
      }
    });
    const plnMonthly = chartData?.charts?.monthly || [];
    return plnMonthly.map((m: any) => Number(((lookup.get(m.month) || 0) / 1000).toFixed(3)));
  }, [solarData, barLabels.length, range, chartStartDate, chartEndDate, monthlyDailyRecords, customDailyRecords, chartData]);

  const plnTrendPvTotalKwh = useMemo(() => {
    const mult = barUnit === "MWh" ? 1000 : 1;
    return barPvValues.reduce((acc, v) => acc + (Number(v) || 0) * mult, 0);
  }, [barPvValues, barUnit]);

  const stackedBarData = useMemo(() => {
    const datasets: any[] = [
      {
        label: `LWBP ${barUnit}`,
        data: barLwbpValues.map((v: number) => (v > 0 ? v : null)),
        backgroundColor: "rgba(59,130,246,.85)",
        borderColor: "rgba(37,99,235,1)",
        borderWidth: 1,
        borderRadius: { topLeft: 0, topRight: 0, bottomLeft: 4, bottomRight: 4 },
        barPercentage: 0.65,
        minBarLength: 5,
        stack: "beban"
      },
      {
        label: `WBP ${barUnit}`,
        data: barWbpValues.map((v: number) => (v > 0 ? v : null)),
        backgroundColor: "rgba(239,68,68,.85)",
        borderColor: "rgba(220,38,38,1)",
        borderWidth: 1,
        borderRadius: plnIncludePv ? 0 : { topLeft: 4, topRight: 4, bottomLeft: 0, bottomRight: 0 },
        barPercentage: 0.65,
        minBarLength: 5,
        stack: "beban"
      }
    ];
    if (plnIncludePv) {
      datasets.push({
        label: `PV (PLTS) ${barUnit}`,
        data: barPvValues.map((v: number) => (v > 0 ? v : null)),
        backgroundColor: "rgba(245,158,11,.88)",
        borderColor: "rgba(217,119,6,1)",
        borderWidth: 1,
        borderRadius: { topLeft: 4, topRight: 4, bottomLeft: 0, bottomRight: 0 },
        barPercentage: 0.65,
        minBarLength: 4,
        stack: "beban"
      });
    }
    return {
      labels: barLabels,
      datasets
    };
  }, [barLabels, barUnit, barLwbpValues, barWbpValues, barPvValues, plnIncludePv]);

  const solarIsDarkRef = useRef<boolean>(isDark);
  solarIsDarkRef.current = isDark;
  const pltsExternalTooltipHandler = useMemo(
    () => createPltsExternalTooltipHandler(solarIsDarkRef),
    []
  );
  useEffect(() => () => destroyPltsExternalTooltip(), []);

  const stackedBarOptions: any = useMemo(() => ({
    responsive: true,
    maintainAspectRatio: false,
    animation: {
      duration: 350,
      easing: "easeOutQuart"
    },
    transitions: {
      active: {
        animation: {
          duration: 180,
          easing: "easeOutQuad"
        }
      }
    },
    interaction: {
      mode: "index",
      intersect: false
    },
    plugins: {
      legend: { display: true, position: "top", align: "end", labels: { color: isDark ? "rgba(148,163,184,.9)" : "rgba(71,85,105,.9)", font: { size: 10, weight: "600" as const }, usePointStyle: true, pointStyle: "rectRounded", padding: 12 } },
      tooltip: {
        enabled: false,
        external: pltsExternalTooltipHandler,
        animation: {
          duration: 180,
          easing: "easeOutQuad"
        },
        mode: "index",
        intersect: false,
        filter: (tooltipItem: any) => tooltipItem.raw !== null && tooltipItem.raw > 0,
        callbacks: {
          title: (tooltipItems: any[]) => {
            if (!tooltipItems.length) return "";
            const h = tooltipItems[0].dataIndex;
            const padH = String(h).padStart(2, "0");
            const isHourlyView = range === "hour" || (range === "custom" && chartStartDate === chartEndDate);
            if (!isHourlyView) {
              return tooltipItems[0].label;
            }
            const todayStr = getLocalTodayString();
            const isToday = !chartStartDate || chartStartDate === todayStr;
            const activeHour = typeof chartData?.charts?.currentHour === "number"
              ? chartData.charts.currentHour
              : liveClock.hour;
            if (isToday) {
              if (h === activeHour) {
                const endM = typeof chartData?.charts?.progressiveMinute === "number"
                  ? chartData.charts.progressiveMinute
                  : liveClock.minute;
                const padM = String(endM).padStart(2, "0");
                return `${padH}:00 - ${padH}:${padM}`;
              } else {
                return `${padH}:00 - ${padH}:59`;
              }
            }
            return `${padH}:00 - ${padH}:59`;
          },
          label: (ctx: any) => {
            const val = ctx.raw;
            if (val === null || val === undefined || val === 0) return null;
            return `${ctx.dataset.label}: ${val.toLocaleString("id-ID", { maximumFractionDigits: 2 })} ${barUnit}`;
          },
          footer: (tooltipItems: any[]) => {
            if (!tooltipItems || tooltipItems.length === 0) return "";
            const dataIndex = tooltipItems[0].dataIndex;
            const wbp = barWbpValues[dataIndex] || 0;
            const lwbp = barLwbpValues[dataIndex] || 0;
            const pv = plnIncludePv ? (barPvValues[dataIndex] || 0) : 0;
            const plnTotal = wbp + lwbp;
            const total = plnTotal + pv;
            if (total === 0) return "";
            const multiplier = barUnit === "MWh" ? 1000 : 1;
            const plnCost = (wbp * multiplier * wbpRate) + (lwbp * multiplier * lwbpRate);
            const currentPvRate = typeof pvRate === "number" ? pvRate : (Number(solarData?.summary?.pvRate) || 549);
            const pvCost = pv * multiplier * currentPvRate;
            const totalCost = plnCost + pvCost;
            const isHourlyView = range === "hour" || (range === "custom" && chartStartDate === chartEndDate);
            const isWbpZone = isHourlyView && (dataIndex >= 17 && dataIndex <= 21);
            const activeRate = isWbpZone ? wbpRate : lwbpRate;
            const lines = plnIncludePv
              ? [
                  `Total (PLN + PV): ${total.toLocaleString("id-ID", { maximumFractionDigits: 2 })} ${barUnit}`,
                  `Estimasi Biaya PLN: Rp ${plnCost.toLocaleString("id-ID", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
                  ...(pv > 0
                    ? [
                        `Estimasi Biaya PV: Rp ${pvCost.toLocaleString("id-ID", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
                        `Total Estimasi Biaya: Rp ${totalCost.toLocaleString("id-ID", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                      ]
                    : [])
                ]
              : [
                  `Total: ${total.toLocaleString("id-ID", { maximumFractionDigits: 2 })} ${barUnit}`,
                  `Estimasi Biaya: Rp ${plnCost.toLocaleString("id-ID", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                ];
            if (isHourlyView) {
              lines.push(`Zona Tarif: ${isWbpZone ? "WBP" : "LWBP"} (Rp ${activeRate.toLocaleString("id-ID", { minimumFractionDigits: 0, maximumFractionDigits: 6 })}/kWh)`);
            }
            return lines;
          }
        }
      }
    },
    scales: {
      x: { stacked: true, grid: { display: false }, ticks: { color: isDark ? "rgba(148,163,184,.8)" : "rgba(71,85,105,.8)", font: { size: 10 }, maxRotation: 0, autoSkip: true, maxTicksLimit: 12 } },
      y: { stacked: true, beginAtZero: true, grace: "15%", grid: { color: isDark ? "rgba(51,65,85,.4)" : "rgba(203,213,225,.6)" }, ticks: { color: isDark ? "rgba(148,163,184,.8)" : "rgba(71,85,105,.8)", callback: (v: number) => `${v}` } }
    }
  }), [isDark, barWbpValues, barLwbpValues, barPvValues, plnIncludePv, barUnit, wbpRate, lwbpRate, pvRate, solarData, range, chartStartDate, chartEndDate, liveClock, chartData]);

  /* ═══ SOLAR STACKED BAR ═══ */
  const solarBarLabels = useMemo(() => {
    if (solarRange === "hour" || (solarRange === "custom" && solarStartDate === solarEndDate)) {
      return Array.from({ length: 24 }, (_, i) => `${i.toString().padStart(2, "0")}:00`);
    } else if (solarRange === "day") {
      const daysCount = new Date(solarSelectedYear, solarSelectedMonth + 1, 0).getDate();
      return Array.from({ length: daysCount }, (_, i) => String(i + 1).padStart(2, "0"));
    } else if (solarRange === "custom") {
      const customDaily = solarData?.charts?.daily || [];
      if (customDaily.length > 0) {
        return customDaily.map((d: any) => {
          const p = d.day.split("-");
          return `${p[2]}/${p[1]}`;
        });
      }
      return [solarStartDate, solarEndDate];
    } else {
      const monthly = solarData?.charts?.monthly || [];
      if (monthly.length > 0) {
        return monthly.map((m: any) => {
          const [yr, mo] = m.month.split("-").map(Number);
          return `${MONTH_SHORT_ID[mo - 1]} ${yr}`;
        });
      }
      return MONTH_SHORT_ID.map((name) => `${name} ${solarSelectedYear}`);
    }
  }, [solarRange, solarStartDate, solarEndDate, solarSelectedYear, solarSelectedMonth, solarData]);

  const solarPoi1Values = useMemo(() => {
    if (solarRange === "hour" || (solarRange === "custom" && solarStartDate === solarEndDate)) {
      return solarData?.charts?.hourlyPoi1 || Array(24).fill(0);
    } else if (solarRange === "day") {
      const targetMonthStr = `${solarSelectedYear}-${String(solarSelectedMonth + 1).padStart(2, "0")}`;
      const daysCount = new Date(solarSelectedYear, solarSelectedMonth + 1, 0).getDate();
      const lookup: Record<string, number> = {};
      (solarData?.charts?.daily || []).forEach((d: any) => {
        if (d.day && d.day.startsWith(targetMonthStr)) {
          lookup[d.day] = Number(d.poi1) || 0;
        }
      });
      return Array.from({ length: daysCount }, (_, i) => {
        const dStr = `${targetMonthStr}-${String(i + 1).padStart(2, "0")}`;
        return lookup[dStr] || 0;
      });
    } else if (solarRange === "custom") {
      return (solarData?.charts?.daily || []).map((d: any) => d.poi1 || 0);
    } else {
      return (solarData?.charts?.monthly || []).map((m: any) => m.poi1 || 0);
    }
  }, [solarRange, solarStartDate, solarEndDate, solarSelectedYear, solarSelectedMonth, solarData]);

  const solarPoi2Values = useMemo(() => {
    if (solarRange === "hour" || (solarRange === "custom" && solarStartDate === solarEndDate)) {
      return solarData?.charts?.hourlyPoi2 || Array(24).fill(0);
    } else if (solarRange === "day") {
      const targetMonthStr = `${solarSelectedYear}-${String(solarSelectedMonth + 1).padStart(2, "0")}`;
      const daysCount = new Date(solarSelectedYear, solarSelectedMonth + 1, 0).getDate();
      const lookup: Record<string, number> = {};
      (solarData?.charts?.daily || []).forEach((d: any) => {
        if (d.day && d.day.startsWith(targetMonthStr)) {
          lookup[d.day] = Number(d.poi2) || 0;
        }
      });
      return Array.from({ length: daysCount }, (_, i) => {
        const dStr = `${targetMonthStr}-${String(i + 1).padStart(2, "0")}`;
        return lookup[dStr] || 0;
      });
    } else if (solarRange === "custom") {
      return (solarData?.charts?.daily || []).map((d: any) => d.poi2 || 0);
    } else {
      return (solarData?.charts?.monthly || []).map((m: any) => m.poi2 || 0);
    }
  }, [solarRange, solarStartDate, solarEndDate, solarSelectedYear, solarSelectedMonth, solarData]);

  // Filtered metrics for Solar Panel (PLTS) top cards
  const solarFilteredMetrics = useMemo(() => {
    let poi1Kwh = solarPoi1Values.reduce((acc: number, v: any) => acc + (Number(v) || 0), 0);
    let poi2Kwh = solarPoi2Values.reduce((acc: number, v: any) => acc + (Number(v) || 0), 0);

    // Saat filter adalah "day" (bulan tertentu), gunakan nilai bulanan resmi jika tersedia
    // agar 100% konsisten dengan kartu Rekapitulasi (menghilangkan deviasi akumulasi pembulatan harian 0.03 kWh)
    if (solarRange === "day") {
      const targetMonthStr = `${solarSelectedYear}-${String(solarSelectedMonth + 1).padStart(2, "0")}`;
      const monthlySolarCharts = solarData?.charts?.monthly || [];
      const curMonthSolar = monthlySolarCharts.find((m: any) => m.month === targetMonthStr);
      if (curMonthSolar && (curMonthSolar.poi1 > 0 || curMonthSolar.poi2 > 0 || curMonthSolar.total > 0)) {
        poi1Kwh = Number(curMonthSolar.poi1) || 0;
        poi2Kwh = Number(curMonthSolar.poi2) || 0;
      }
    }

    const activeTotalKwh = (solarShowPoi1 ? poi1Kwh : 0) + (solarShowPoi2 ? poi2Kwh : 0);

    const plnLwbpRate = typeof lwbpRate === "number" && lwbpRate > 0 ? lwbpRate : (Number(solarData?.summary?.lwbpRate) || 1035.78);
    const plnWbpRate = typeof wbpRate === "number" && wbpRate > 0 ? wbpRate : (Number(solarData?.summary?.wbpRate) || 1553.67);
    const currentPvRate = typeof pvRate === "number" ? pvRate : (Number(solarData?.summary?.pvRate) || 549);

    // Hitung porsi WBP vs LWBP untuk keakuratan biaya terhindar PLN
    let wbpKwh = 0;
    let lwbpKwh = 0;
    if (solarRange === "hour" || (solarRange === "custom" && solarStartDate === solarEndDate)) {
      solarPoi1Values.forEach((v: number, h: number) => {
        const p1 = solarShowPoi1 ? Number(v) || 0 : 0;
        const p2 = solarShowPoi2 ? Number(solarPoi2Values[h]) || 0 : 0;
        const tot = p1 + p2;
        if (h >= 17 && h <= 21) {
          wbpKwh += tot;
        } else {
          lwbpKwh += tot;
        }
      });
    } else {
      const dailyList = solarData?.charts?.daily || [];
      dailyList.forEach((d: any) => {
        wbpKwh += Number(d.wbp) || 0;
        lwbpKwh += Number(d.lwbp) || 0;
      });
      if (wbpKwh === 0 && lwbpKwh === 0) {
        wbpKwh = Number(solarData?.summary?.monthlyWbpKwh) || 0;
        lwbpKwh = Number(solarData?.summary?.monthlyLwbpKwh) || Math.max(0, activeTotalKwh - wbpKwh);
      }
    }
    if (wbpKwh === 0 && lwbpKwh === 0 && activeTotalKwh > 0) {
      lwbpKwh = activeTotalKwh;
    }

    const plnCost = (lwbpKwh * plnLwbpRate) + (wbpKwh * plnWbpRate);
    const pvCost = activeTotalKwh * currentPvRate;
    const savingsCost = Math.max(0, plnCost - pvCost);

    const isSolarToday = (solarRange === "hour" && (solarStartDate || getLocalTodayString()) === getLocalTodayString()) ||
      (solarRange === "day" && solarSelectedYear === new Date().getFullYear() && solarSelectedMonth === new Date().getMonth()) ||
      ((solarRange === "month" || solarRange === "ytd") && solarSelectedYear === new Date().getFullYear());

    const livePoi1Peak = (apiLiveData[DEFAULT_PLTS_API_URL]?.POI_1?.Peak_Demand_ScaleKw_POI_1 !== undefined && apiLiveData[DEFAULT_PLTS_API_URL]?.POI_1?.Peak_Demand_ScaleKw_POI_1 !== null)
      ? Number(apiLiveData[DEFAULT_PLTS_API_URL].POI_1.Peak_Demand_ScaleKw_POI_1)
      : (solarLive?.poi1?.peakDemand ?? null);
    const livePoi2Peak = (apiLiveData[DEFAULT_PLTS_API_URL]?.POI_2?.Peak_Demand_ScaleKw_POI_2 !== undefined && apiLiveData[DEFAULT_PLTS_API_URL]?.POI_2?.Peak_Demand_ScaleKw_POI_2 !== null)
      ? Number(apiLiveData[DEFAULT_PLTS_API_URL].POI_2.Peak_Demand_ScaleKw_POI_2)
      : (solarLive?.poi2?.peakDemand ?? null);

    let poi1Peak = (isSolarToday && livePoi1Peak)
      ? livePoi1Peak
      : (solarData?.summary?.rangePoi1PeakDemand ?? solarData?.summary?.poi1PeakDemand ?? livePoi1Peak ?? 0);
    let poi2Peak = (isSolarToday && livePoi2Peak)
      ? livePoi2Peak
      : (solarData?.summary?.rangePoi2PeakDemand ?? solarData?.summary?.poi2PeakDemand ?? livePoi2Peak ?? 0);

    let poi1PeakTs = (isSolarToday && livePoi1Peak)
      ? (solarData?.summary?.rangePoi1PeakDemandTs || new Date().toISOString())
      : (solarData?.summary?.rangePoi1PeakDemandTs ?? solarData?.summary?.poi1PeakDemandTs ?? null);
    let poi2PeakTs = (isSolarToday && livePoi2Peak)
      ? (solarData?.summary?.rangePoi2PeakDemandTs || new Date().toISOString())
      : (solarData?.summary?.rangePoi2PeakDemandTs ?? solarData?.summary?.poi2PeakDemandTs ?? null);

    let periodLabel = "Hari Ini";
    if (solarRange === "hour") {
      periodLabel = "Hari Ini (Per Jam)";
    } else if (solarRange === "day") {
      periodLabel = `${MONTH_NAMES_ID[solarSelectedMonth]} ${solarSelectedYear}`;
    } else if (solarRange === "month") {
      periodLabel = `Tahun ${solarSelectedYear}`;
    } else if (solarRange === "ytd") {
      periodLabel = `YTD ${solarSelectedYear}`;
    } else if (solarRange === "custom") {
      periodLabel = `${solarStartDate} s/d ${solarEndDate}`;
    }

    return {
      poi1Kwh,
      poi2Kwh,
      totalKwh: activeTotalKwh,
      plnCost,
      pvCost,
      savingsCost,
      poi1PeakDemand: poi1Peak,
      poi1PeakDemandTs: poi1PeakTs,
      poi2PeakDemand: poi2Peak,
      poi2PeakDemandTs: poi2PeakTs,
      periodLabel
    };
  }, [
    solarPoi1Values,
    solarPoi2Values,
    solarShowPoi1,
    solarShowPoi2,
    solarData,
    lwbpRate,
    pvRate,
    solarRange,
    solarSelectedMonth,
    solarSelectedYear,
    solarStartDate,
    solarEndDate
  ]);

  // Executive period label for the top summary cards - fixed to current active month (Bulan Saat Ini)
  const executivePeriodLabel = useMemo(() => {
    const now = new Date();
    const currMonthName = MONTH_NAMES_ID[now.getMonth()];
    const currYear = now.getFullYear();
    return `Bulan Ini (${currMonthName} ${currYear})`;
  }, []);



  // Sync weather from solarData and refresh live minute-level weather every 60s
  useEffect(() => {
    if (solarData?.weather) {
      setPltsWeather(solarData.weather as PltsWeatherPayload);
    }
  }, [solarData?.weather]);

  useEffect(() => {
    if (!isPageActive) return;
    let active = true;

    const loadWeather = async () => {
      try {
        const todayStr = getLocalTodayString();
        const qs = new URLSearchParams();
        if (solarRange === "hour") {
          const d = solarStartDate || todayStr;
          qs.set("date", d);
          qs.set("from", d);
          qs.set("to", d);
        } else if (solarRange === "custom") {
          qs.set("date", solarStartDate || todayStr);
          qs.set("from", solarStartDate || todayStr);
          qs.set("to", solarEndDate || solarStartDate || todayStr);
        } else if (solarRange === "day") {
          const mm = String(solarSelectedMonth + 1).padStart(2, "0");
          const daysInMo = new Date(solarSelectedYear, solarSelectedMonth + 1, 0).getDate();
          qs.set("date", todayStr);
          qs.set("from", `${solarSelectedYear}-${mm}-01`);
          qs.set("to", `${solarSelectedYear}-${mm}-${String(daysInMo).padStart(2, "0")}`);
          qs.set("year", String(solarSelectedYear));
        } else {
          qs.set("date", todayStr);
          qs.set("year", String(solarSelectedYear));
        }
        const res = await getJson<{ data?: PltsWeatherPayload }>(`/analytics/solar/weather?${qs.toString()}`);
        if (active && res?.data) {
          setPltsWeather(res.data);
        }
      } catch {
        // Non-fatal weather refresh error
      }
    };

    void loadWeather();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void loadWeather();
      }
    }, 60_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [isPageActive, solarRange, solarStartDate, solarEndDate, solarSelectedYear, solarSelectedMonth]);

  const effectivePltsWeather: PltsWeatherPayload | null = pltsWeather || solarData?.weather || null;

  const solarWeatherSlots = useMemo<(PltsBarWeatherSlot | null)[]>(() => {
    const w = effectivePltsWeather;
    if (!w) return solarBarLabels.map(() => null);

    if (solarRange === "hour" || (solarRange === "custom" && solarStartDate === solarEndDate)) {
      return Array.from({ length: 24 }, (_, h) => {
        const pt = w.hourly?.[h];
        if (!pt) return null;
        return {
          mode: "hourly",
          weatherKey: pt.dominantWeatherKey,
          label: pt.dominantLabel,
          tempC: pt.avgTempC,
          cloudPct: pt.avgCloudPct,
          radiationWm2: pt.avgRadiationWm2,
          precipMm: pt.totalPrecipMm,
          transitionCount: Math.max(1, pt.segments?.length || 1),
          hourlyPoint: pt
        };
      });
    }

    if (solarRange === "day") {
      const targetMonthStr = `${solarSelectedYear}-${String(solarSelectedMonth + 1).padStart(2, "0")}`;
      const daysCount = new Date(solarSelectedYear, solarSelectedMonth + 1, 0).getDate();
      return Array.from({ length: daysCount }, (_, i) => {
        const dStr = `${targetMonthStr}-${String(i + 1).padStart(2, "0")}`;
        const dp = w.daily?.[dStr];
        if (!dp) return null;
        return {
          mode: "daily",
          weatherKey: dp.dominantWeatherKey,
          label: dp.dominantLabel,
          tempC: dp.avgTempC,
          cloudPct: dp.avgCloudPct,
          radiationWm2: dp.avgRadiationWm2,
          precipMm: dp.totalPrecipMm,
          transitionCount: Math.max(1, dp.segments?.length || 1),
          dailyPoint: dp
        };
      });
    }

    if (solarRange === "custom") {
      const customDaily = solarData?.charts?.daily || [];
      return customDaily.map((d: any) => {
        const dp = d?.day ? w.daily?.[d.day] : undefined;
        if (!dp) return null;
        return {
          mode: "daily",
          weatherKey: dp.dominantWeatherKey,
          label: dp.dominantLabel,
          tempC: dp.avgTempC,
          cloudPct: dp.avgCloudPct,
          radiationWm2: dp.avgRadiationWm2,
          precipMm: dp.totalPrecipMm,
          transitionCount: Math.max(1, dp.segments?.length || 1),
          dailyPoint: dp
        };
      });
    }

    // Monthly / YTD
    const monthlyList = solarData?.charts?.monthly || [];
    if (monthlyList.length > 0) {
      return monthlyList.map((m: any) => {
        const mp = m?.month ? w.monthly?.[m.month] : undefined;
        if (!mp) return null;
        return {
          mode: "monthly",
          weatherKey: mp.dominantWeatherKey,
          label: mp.dominantLabel,
          tempC: mp.avgTempC,
          cloudPct: null,
          radiationWm2: mp.avgRadiationWm2,
          precipMm: mp.totalPrecipMm,
          transitionCount: 1,
          monthlyPoint: mp
        };
      });
    }

    return Array.from({ length: 12 }, (_, idx) => {
      const mStr = `${solarSelectedYear}-${String(idx + 1).padStart(2, "0")}`;
      const mp = w.monthly?.[mStr];
      if (!mp) return null;
      return {
        mode: "monthly",
        weatherKey: mp.dominantWeatherKey,
        label: mp.dominantLabel,
        tempC: mp.avgTempC,
        cloudPct: null,
        radiationWm2: mp.avgRadiationWm2,
        precipMm: mp.totalPrecipMm,
        transitionCount: 1,
        monthlyPoint: mp
      };
    });
  }, [effectivePltsWeather, solarBarLabels, solarRange, solarStartDate, solarEndDate, solarSelectedYear, solarSelectedMonth, solarData]);

  const solarHeaderWeatherBadge = useMemo(() => {
    const w = effectivePltsWeather;
    if (!w) return null;

    const todayStr = getLocalTodayString();
    const isHourlyView = solarRange === "hour" || (solarRange === "custom" && solarStartDate === solarEndDate);
    const activeDate = solarStartDate || todayStr;

    if (isHourlyView && activeDate === todayStr && w.current) {
      return {
        prefix: "Saat Ini",
        weatherKey: w.current.weatherKey,
        label: w.current.label,
        temperatureC: w.current.temperatureC,
        radiationWm2: w.current.radiationWm2,
        precipitationMm: w.current.precipitationMm,
        tooltip: `${w.location.address} (${w.location.lat}, ${w.location.lon}) • Sumber: ${w.current.source.toUpperCase()} • Update: ${w.current.t_stamp.slice(11, 16)} WIB`
      };
    }

    if (isHourlyView) {
      const dp = w.daily?.[activeDate];
      if (dp) {
        const [, mm, dd] = activeDate.split("-");
        const mShort = (MONTH_NAMES_ID[Math.max(0, Number(mm) - 1)] || mm).slice(0, 3);
        return {
          prefix: `${Number(dd)} ${mShort}`,
          weatherKey: dp.dominantWeatherKey,
          label: dp.dominantLabel,
          temperatureC: dp.avgTempC,
          radiationWm2: dp.avgRadiationWm2,
          precipitationMm: dp.totalPrecipMm,
          tooltip: `Rekap cuaca ${activeDate} • ${w.location.address}`
        };
      }
    }

    if (solarRange === "day") {
      const mKey = `${solarSelectedYear}-${String(solarSelectedMonth + 1).padStart(2, "0")}`;
      const mp = w.monthly?.[mKey];
      if (mp) {
        const mShort = (MONTH_NAMES_ID[solarSelectedMonth] || mKey).slice(0, 3);
        return {
          prefix: `${mShort} ${solarSelectedYear}`,
          weatherKey: mp.dominantWeatherKey,
          label: mp.dominantLabel,
          temperatureC: mp.avgTempC,
          radiationWm2: mp.avgRadiationWm2,
          tooltip: `Rekap cuaca bulan ${MONTH_NAMES_ID[solarSelectedMonth]} ${solarSelectedYear} (${mp.recordedDays} hari tercatat) • ${w.location.address}`
        };
      }
    }

    // Aggregate across currently visible filtered slots (Per Bulan, YTD, Kustom multi-day, or fallback)
    const validSlots = solarWeatherSlots.filter((s): s is PltsBarWeatherSlot => Boolean(s));
    if (validSlots.length === 0) return null;

    const freq = new Map<string, { count: number; slot: PltsBarWeatherSlot }>();
    for (const s of validSlots) {
      const prev = freq.get(s.weatherKey) || { count: 0, slot: s };
      prev.count += 1;
      freq.set(s.weatherKey, prev);
    }
    let dom = validSlots[0];
    let bestCount = -1;
    for (const entry of freq.values()) {
      if (entry.count > bestCount) {
        bestCount = entry.count;
        dom = entry.slot;
      }
    }
    const temps = validSlots.map((s) => s.tempC).filter((v): v is number => v !== null && Number.isFinite(v));
    const rads = validSlots.map((s) => s.radiationWm2).filter((v): v is number => v !== null && Number.isFinite(v) && v > 0);
    const avgTemp = temps.length > 0 ? Number((temps.reduce((a, b) => a + b, 0) / temps.length).toFixed(1)) : null;
    const avgRad = rads.length > 0 ? Math.round(rads.reduce((a, b) => a + b, 0) / rads.length) : null;

    const prefix =
      solarRange === "custom"
        ? `${solarStartDate} s/d ${solarEndDate}`
        : solarRange === "ytd"
          ? `YTD ${solarSelectedYear}`
          : String(solarSelectedYear);

    return {
      prefix,
      weatherKey: dom.weatherKey,
      label: dom.label,
      temperatureC: avgTemp,
      radiationWm2: avgRad,
      tooltip: `Rekap cuaca periode ${prefix} • ${w.location.address}`
    };
  }, [effectivePltsWeather, solarWeatherSlots, solarRange, solarStartDate, solarEndDate, solarSelectedYear, solarSelectedMonth]);

  const solarWeatherSlotsRef = useRef<(PltsBarWeatherSlot | null)[]>(solarWeatherSlots);
  solarWeatherSlotsRef.current = solarWeatherSlots;
  const pltsWeatherIconsPlugin = useMemo(
    () => createPltsWeatherIconsPlugin(solarWeatherSlotsRef, solarIsDarkRef),
    []
  );

  const solarDistributedFlags = useMemo<boolean[]>(() => {
    if (solarRange === "day") {
      const targetMonthStr = `${solarSelectedYear}-${String(solarSelectedMonth + 1).padStart(2, "0")}`;
      const daysCount = new Date(solarSelectedYear, solarSelectedMonth + 1, 0).getDate();
      const lookup: Record<string, boolean> = {};
      (solarData?.charts?.daily || []).forEach((d: any) => {
        if (d.day && d.day.startsWith(targetMonthStr) && d.isDistributed) {
          lookup[d.day] = true;
        }
      });
      return Array.from({ length: daysCount }, (_, i) => {
        const dStr = `${targetMonthStr}-${String(i + 1).padStart(2, "0")}`;
        return Boolean(lookup[dStr]);
      });
    }
    if (solarRange === "custom" && solarStartDate !== solarEndDate) {
      return (solarData?.charts?.daily || []).map((d: any) => Boolean(d?.isDistributed));
    }
    return [];
  }, [solarRange, solarStartDate, solarEndDate, solarSelectedYear, solarSelectedMonth, solarData]);

  const solarDistributedFlagsRef = useRef<boolean[]>(solarDistributedFlags);
  solarDistributedFlagsRef.current = solarDistributedFlags;
  const pltsDistributedBarsPlugin = useMemo(
    () =>
      createPltsDistributedBarsPlugin(solarDistributedFlagsRef, solarIsDarkRef, {
        badgePlacement: "inside",
        accentColor: "#0284c7"
      }),
    []
  );
  const hasSolarDistributedDays = solarDistributedFlags.some(Boolean);

  const solarBarData = useMemo(() => {
    const datasets: any[] = [];
    if (solarShowPoi1) {
      datasets.push({
        label: "POI-1 (kWh)",
        _isPltsDistributedTarget: true,
        data: solarPoi1Values.map((v: number) => (v > 0 ? v : null)),
        backgroundColor: "rgba(59, 130, 246, 0.85)",
        borderColor: "rgba(37, 99, 235, 1)",
        borderWidth: 1,
        borderRadius: solarShowPoi2 ? { topLeft: 0, topRight: 0, bottomLeft: 4, bottomRight: 4 } : 4,
        barPercentage: 0.65,
        minBarLength: 6,
        stack: "solar"
      });
    }
    if (solarShowPoi2) {
      datasets.push({
        label: "POI-2 (kWh)",
        _isPltsDistributedTarget: true,
        data: solarPoi2Values.map((v: number) => (v > 0 ? v : null)),
        backgroundColor: "rgba(6, 182, 212, 0.85)",
        borderColor: "rgba(8, 145, 178, 1)",
        borderWidth: 1,
        borderRadius: solarShowPoi1 ? { topLeft: 4, topRight: 4, bottomLeft: 0, bottomRight: 0 } : 4,
        barPercentage: 0.65,
        minBarLength: 6,
        stack: "solar"
      });
    }
    // Invisible zero-height hover anchor ONLY on already-recorded past slots that have weather data
    // (future unrecorded hours stay null so hovering them never opens any tooltip)
    if (solarWeatherSlots.some(Boolean)) {
      datasets.push({
        label: "__weather_anchor__",
        _isWeatherAnchor: true,
        data: solarBarLabels.map((_: string, idx: number) => {
          const p1 = solarShowPoi1 ? Number(solarPoi1Values[idx]) || 0 : 0;
          const p2 = solarShowPoi2 ? Number(solarPoi2Values[idx]) || 0 : 0;
          return p1 + p2 === 0 && solarWeatherSlots[idx] ? 0 : null;
        }),
        backgroundColor: "transparent",
        hoverBackgroundColor: "transparent",
        borderColor: "transparent",
        borderWidth: 0,
        minBarLength: 0,
        barPercentage: 0.65,
        stack: "solar"
      });
    }
    return {
      labels: solarBarLabels,
      datasets
    };
  }, [solarBarLabels, solarPoi1Values, solarPoi2Values, solarShowPoi1, solarShowPoi2, solarWeatherSlots]);

  const solarBarOptions: any = useMemo(() => ({
    responsive: true,
    maintainAspectRatio: false,
    layout: {
      padding: {
        top: 28
      }
    },
    animation: {
      duration: 350,
      easing: "easeOutQuart"
    },
    transitions: {
      active: {
        animation: {
          duration: 180,
          easing: "easeOutQuad"
        }
      }
    },
    interaction: {
      mode: "index",
      intersect: false
    },
    plugins: {
      legend: {
        display: true,
        position: "top",
        align: "end",
        labels: {
          color: isDark ? "rgba(148,163,184,.9)" : "rgba(71,85,105,.9)",
          font: { size: 10, weight: "600" as const },
          usePointStyle: true,
          pointStyle: "rectRounded",
          padding: 12,
          filter: (legendItem: any) => legendItem.text !== "__weather_anchor__"
        }
      },
      tooltip: {
        enabled: false,
        external: pltsExternalTooltipHandler,
        animation: {
          duration: 180,
          easing: "easeOutQuad"
        },
        mode: "index",
        intersect: false,
        backgroundColor: isDark ? "rgba(15, 23, 42, 0.98)" : "rgba(255, 255, 255, 1)",
        titleColor: isDark ? "#ffffff" : "#000000",
        bodyColor: isDark ? "#f8fafc" : "#0f172a",
        borderColor: isDark ? "rgba(51, 65, 85, 0.8)" : "rgba(226, 232, 240, 1)",
        borderWidth: 2,
        padding: 14,
        boxPadding: 6,
        titleFont: { family: "IBM Plex Mono, monospace", size: 14, weight: "700" as const },
        bodyFont: { family: "IBM Plex Mono, monospace", size: 12.5, weight: "600" as const },
        footerColor: isDark ? "#38bdf8" : "#0284c7",
        footerFont: { family: "IBM Plex Mono, monospace", size: 12, weight: "bold" as const },
        filter: (tooltipItem: any) => {
          if (tooltipItem.dataset?._isWeatherAnchor) {
            return tooltipItem.raw !== null && tooltipItem.raw !== undefined;
          }
          return tooltipItem.raw !== null && tooltipItem.raw > 0;
        },
        callbacks: {
          title: (tooltipItems: any[]) => {
            if (!tooltipItems.length) return "";
            const h = tooltipItems[0].dataIndex;
            const padH = String(h).padStart(2, "0");
            const isHourlyView = solarRange === "hour" || (solarRange === "custom" && solarStartDate === solarEndDate);
            if (!isHourlyView) {
              return tooltipItems[0].label;
            }
            const todayStr = getLocalTodayString();
            const isToday = !solarStartDate || solarStartDate === todayStr;
            const activeHour = typeof solarData?.charts?.currentHour === "number"
              ? solarData.charts.currentHour
              : liveClock.hour;
            if (isToday) {
              if (h === activeHour) {
                const endM = typeof solarData?.charts?.progressiveMinute === "number"
                  ? solarData.charts.progressiveMinute
                  : liveClock.minute;
                const padM = String(endM).padStart(2, "0");
                return `${padH}:00 - ${padH}:${padM}`;
              } else {
                return `${padH}:00 - ${padH}:59`;
              }
            }
            return `${padH}:00 - ${padH}:59`;
          },
          label: (ctx: any) => {
            if (ctx.dataset?._isWeatherAnchor) return null;
            const val = ctx.raw;
            if (val === null || val === undefined || val === 0) return null;
            return `${ctx.dataset.label}: ${val.toLocaleString("id-ID", { maximumFractionDigits: 2 })} kWh`;
          },
          afterBody: (tooltipItems: any[]) => {
            if (!tooltipItems.length) return [];
            const idx = tooltipItems[0].dataIndex;
            const p1 = solarShowPoi1 ? (solarPoi1Values[idx] || 0) : 0;
            const p2 = solarShowPoi2 ? (solarPoi2Values[idx] || 0) : 0;
            const tot = p1 + p2;
            const weatherSlot = solarWeatherSlots[idx] ?? null;
            const weatherLines = buildPltsWeatherTooltipLines(weatherSlot);

            if (tot <= 0) {
              // No consumption and no recorded weather (e.g. future hours) -> keep tooltip completely hidden
              if (weatherLines.length === 0) return [];
              const zeroLines: string[] = [];
              if (solarShowPoi1) zeroLines.push("POI-1 (kWh): 0 kWh");
              if (solarShowPoi2) zeroLines.push("POI-2 (kWh): 0 kWh");
              zeroLines.push("Total: 0 kWh");
              return [...zeroLines, ...weatherLines];
            }

            const isHourlyView = solarRange === "hour" || (solarRange === "custom" && solarStartDate === solarEndDate);
            const isWbpZone = isHourlyView && (idx >= 17 && idx <= 21);
            const plnRate = isWbpZone ? (wbpRate || 1553.67) : (lwbpRate || 1035.78);
            const currentPvRate = typeof pvRate === "number" ? pvRate : (Number(solarData?.summary?.pvRate) || 549);
            const pvCost = tot * currentPvRate;
            const savings = tot * Math.max(0, plnRate - currentPvRate);
            const lines = [`Total: ${tot.toLocaleString("id-ID", { maximumFractionDigits: 2 })} kWh`];
            if (currentPvRate > 0) {
              lines.push(`Biaya PV: Rp ${pvCost.toLocaleString("id-ID", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
            }
            lines.push(`Estimasi Hemat: Rp ${savings.toLocaleString("id-ID", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
            if (!isHourlyView && (solarRange === "day" || solarRange === "custom")) {
              const targetMonthStr = `${solarSelectedYear}-${String(solarSelectedMonth + 1).padStart(2, "0")}`;
              const dayObj = solarRange === "day"
                ? (solarData?.charts?.daily || []).find((d: any) => d.day === `${targetMonthStr}-${String(idx + 1).padStart(2, "0")}`)
                : (solarData?.charts?.daily || [])[idx];
              if (dayObj?.distributedNote) {
                lines.push(`ℹ ${dayObj.distributedNote}`);
              }
            }
            if (isHourlyView) {
              lines.push(`Zona Tarif PLN: ${isWbpZone ? "WBP" : "LWBP"} (Rp ${plnRate.toLocaleString("id-ID", { minimumFractionDigits: 0, maximumFractionDigits: 6 })}/kWh)`);
            }
            return [...lines, ...weatherLines];
          }
        }
      }
    },
    scales: {
      x: {
        stacked: true,
        grid: { display: false },
        ticks: { color: isDark ? "rgba(148,163,184,.8)" : "rgba(71,85,105,.8)", font: { size: 10 }, maxRotation: 0, autoSkip: true, maxTicksLimit: 12 }
      },
      y: {
        stacked: true,
        grace: "18%",
        grid: { color: isDark ? "rgba(51,65,85,.4)" : "rgba(203,213,225,.6)" },
        ticks: { color: isDark ? "rgba(148,163,184,.8)" : "rgba(71,85,105,.8)", callback: (v: number) => `${v}` }
      }
    }
  }), [isDark, solarPoi1Values, solarPoi2Values, solarShowPoi1, solarShowPoi2, lwbpRate, wbpRate, pvRate, solarData, liveClock, solarRange, solarStartDate, solarEndDate, solarWeatherSlots]);

  /* ═══ COMBINED FACT TIMELINE CHART & DONUT STATE ═══ */
  const fact1Total = useMemo(() => {
    return factCategories1.filter(c => c.enabled).reduce((sum, c) => sum + (c.value?.kWh ?? 0), 0);
  }, [factCategories1]);

  const fact2Total = useMemo(() => {
    return factCategories2.filter(c => c.enabled).reduce((sum, c) => sum + (c.value?.kWh ?? 0), 0);
  }, [factCategories2]);

  const factTimelineData = useMemo(() => {
    const labels = barLabels;
    if (fact1Total === 0 && fact2Total === 0) {
      return { labels, datasets: [] };
    }
    const len = labels.length;
    const f1Data = Array.from({ length: len }, () => 0);
    const f2Data = Array.from({ length: len }, () => 0);

    return {
      labels,
      datasets: [
        {
          label: "Fact-1 (Utility & Production) (kWh)",
          data: f1Data,
          backgroundColor: "rgba(59, 130, 246, 0.8)",
          borderColor: "#3b82f6",
          borderWidth: 1,
          borderRadius: 4
        },
        {
          label: "Fact-2 (Utility & HVAC) (kWh)",
          data: f2Data,
          backgroundColor: "rgba(6, 182, 212, 0.8)",
          borderColor: "#06b6d4",
          borderWidth: 1,
          borderRadius: 4
        }
      ]
    };
  }, [barLabels, fact1Total, fact2Total]);

  const factDonutSegments = useMemo(() => {
    const total = fact1Total + fact2Total;
    if (total === 0) return [];
    return [
      { label: "Fact-1 (Utility & Prod)", value: Math.round((fact1Total / total) * 100), color: "#3b82f6" },
      { label: "Fact-2 (Utility & HVAC)", value: Math.round((fact2Total / total) * 100), color: "#06b6d4" }
    ];
  }, [fact1Total, fact2Total]);

  const factBarOptions = {
    responsive: true, maintainAspectRatio: false,
    plugins: {
      legend: { display: true, position: "top" as const, labels: { color: isDark ? "#94a3b8" : "#475569", font: { size: 9, weight: "bold" as const } } }
    },
    scales: {
      x: { grid: { display: false }, ticks: { color: "#64748b", font: { size: 8 } } },
      y: { beginAtZero: true, grace: "15%", grid: { color: isDark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.04)" }, ticks: { color: "#64748b", font: { size: 8 } } }
    }
  };

  /* ═══ HORIZONTAL BAR FOR CONSUMPTION FACT ═══ */
  const makeHorizontalBarData = (categories: ConsumptionFactCategory[], fallbackSide: 1 | 2 = 1) => {
    const list = categories.length > 0 ? categories : (fallbackSide === 1 ? defaultFact1Categories : defaultFact2Categories);
    const sortedEnabled = [...list]
      .filter(c => c.enabled)
      .sort((a, b) => (b.value?.kWh ?? 0) - (a.value?.kWh ?? 0));
    return {
      labels: sortedEnabled.map(c => c.label),
      datasets: [{
        label: "kWh",
        data: sortedEnabled.map(c => c.value?.kWh ?? 0),
        backgroundColor: fallbackSide === 1 ? "rgba(31, 111, 181, 0.85)" : "rgba(6, 182, 212, 0.85)",
        borderWidth: 0,
        borderRadius: 4,
        barPercentage: 0.55
      }]
    };
  };

  const makeDeptHorizontalBarData = (items: any[], dept: "Utility" | "HVAC") => {
    const sorted = [...items].sort((a, b) => (b.value?.kWh ?? 0) - (a.value?.kWh ?? 0));
    return {
      labels: sorted.map(c => c.label),
      datasets: [{
        label: "kWh",
        data: sorted.map(c => c.value?.kWh ?? 0),
        backgroundColor: dept === "Utility" ? "rgba(31, 111, 181, 0.8)" : "rgba(6, 182, 212, 0.8)",
        borderWidth: 0,
        borderRadius: 4,
        barPercentage: 0.55
      }]
    };
  };

  const horizontalBarOptions: any = useMemo(() => ({
    indexAxis: "y",
    responsive: true,
    maintainAspectRatio: false,
    animation: {
      duration: 350,
      easing: "easeOutQuart"
    },
    transitions: {
      active: {
        animation: {
          duration: 180,
          easing: "easeOutQuad"
        }
      }
    },
    interaction: {
      mode: "nearest",
      axis: "y",
      intersect: false
    },
    plugins: {
      legend: { display: false },
      tooltip: {
        enabled: false,
        external: pltsExternalTooltipHandler,
        animation: {
          duration: 180,
          easing: "easeOutQuad"
        },
        filter: (tooltipItem: any) =>
          tooltipItem.raw !== null && tooltipItem.raw !== undefined && Number(tooltipItem.raw) > 0,
        callbacks: {
          label: (ctx: any) => `Konsumsi: ${formatNumber(Number(ctx.parsed.x))} kWh`
        }
      }
    },
    scales: {
      x: { beginAtZero: true, grace: "15%", grid: { color: isDark ? "rgba(51,65,85,.4)" : "rgba(203,213,225,.5)" }, ticks: { color: isDark ? "rgba(148,163,184,.7)" : "rgba(71,85,105,.7)", font: { size: 10 } } },
      y: { grid: { display: false }, ticks: { color: isDark ? "rgba(148,163,184,.8)" : "rgba(71,85,105,.8)", font: { size: 10 }, autoSkip: false } }
    }
  }), [isDark]);

  // Helper to extract clean numeric value or null
  const getCleanNum = (val: any): number | null => {
    if (val === null || val === undefined) return null;
    if (typeof val === "number") return isNaN(val) ? null : val;
    if (typeof val === "string") {
      const trimmed = val.trim();
      if (!trimmed || trimmed === "BELUM ADA API" || trimmed === "API TIDAK TERKIRIM" || trimmed === "Gagal Polling API" || trimmed === "GAGAL POLLING API" || trimmed === "xx") {
        return null;
      }
      const parsed = Number(trimmed);
      return isNaN(parsed) ? null : parsed;
    }
    return null;
  };

  // Power metrics & percentages for Top Overview Cards (Pure Real-Time API Polling)
  const apiWf1Val = getCleanNum(getApiVal("wf1/active_power"));
  const rawFact1Val = liveWf1Kw !== null && liveWf1Kw !== undefined ? liveWf1Kw : apiWf1Val;
  const isFact1Offline = isGatewayOffline || liveWf1Status === false || (!isLiveLoading && rawFact1Val === null);
  const fact1Kw = !isFact1Offline && rawFact1Val !== null ? Math.max(0, rawFact1Val) : null;

  const apiWf2Val = getCleanNum(getApiVal("wf2/active_power"));
  const rawFact2Val = liveWf2Kw !== null && liveWf2Kw !== undefined ? liveWf2Kw : apiWf2Val;
  const isFact2Offline = isGatewayOffline || liveWf2Status === false || (!isLiveLoading && rawFact2Val === null);
  const fact2Kw = !isFact2Offline && rawFact2Val !== null ? Math.max(0, rawFact2Val) : null;

  const apiPlnVal = getCleanNum(getApiVal("pln/active_power"));
  const rawPGridVal = livePGridKw !== null && livePGridKw !== undefined
    ? livePGridKw
    : (apiPlnVal !== null ? apiPlnVal : null);
  const isPlnOffline = isGatewayOffline || livePlnStatus === false || (!isLiveLoading && rawPGridVal === null);
  const pGridNum = !isPlnOffline && rawPGridVal !== null ? Math.max(0, rawPGridVal) : null;

  const isPoi1Offline = isGatewayOffline || pltsLive.poi1.status === false;
  const isPoi2Offline = isGatewayOffline || pltsLive.poi2.status === false;
  const poi1Kw = !isPoi1Offline ? Math.max(0, pltsLive.poi1.active_power || solarLive?.poi1?.activePower || 0) : null;
  const poi2Kw = !isPoi2Offline ? Math.max(0, pltsLive.poi2.active_power || solarLive?.poi2?.activePower || 0) : null;
  const isSolarOffline = isGatewayOffline || (isPoi1Offline && isPoi2Offline);
  const totalSolarKw = !isSolarOffline && (poi1Kw !== null || poi2Kw !== null) ? ((poi1Kw ?? 0) + (poi2Kw ?? 0)) : null;

  const gensetRunning = Number(getCleanNum(getApiVal("electricity/genset_running"))) || 0;
  const pGensetNum = gensetRunning === 1 ? 850 : gensetRunning > 1 ? 1850 : 0;

  const activePGrid = !isPlnOffline && pGridNum !== null ? pGridNum : 0;
  const activeSolar = !isSolarOffline && totalSolarKw !== null ? totalSolarKw : 0;
  const isAnyPowerSourceOnline = !isGatewayOffline && (!isPlnOffline || !isSolarOffline || pGensetNum > 0);
  const totalPlantLoadKw = isAnyPowerSourceOnline ? (activePGrid + activeSolar + pGensetNum) : null;

  const gridPct = totalPlantLoadKw !== null && totalPlantLoadKw > 0 && !isPlnOffline && pGridNum !== null ? (pGridNum / totalPlantLoadKw) * 100 : 0;
  const solarPct = totalPlantLoadKw !== null && totalPlantLoadKw > 0 && !isSolarOffline && totalSolarKw !== null ? (totalSolarKw / totalPlantLoadKw) * 100 : 0;
  const poi1Pct = totalPlantLoadKw !== null && totalPlantLoadKw > 0 && !isPoi1Offline && poi1Kw !== null ? (poi1Kw / totalPlantLoadKw) * 100 : 0;
  const poi2Pct = totalPlantLoadKw !== null && totalPlantLoadKw > 0 && !isPoi2Offline && poi2Kw !== null ? (poi2Kw / totalPlantLoadKw) * 100 : 0;
  const fact1Pct = totalPlantLoadKw !== null && totalPlantLoadKw > 0 && !isFact1Offline && fact1Kw !== null ? (fact1Kw / totalPlantLoadKw) * 100 : 0;
  const fact2Pct = totalPlantLoadKw !== null && totalPlantLoadKw > 0 && !isFact2Offline && fact2Kw !== null ? (fact2Kw / totalPlantLoadKw) * 100 : 0;

  // Unified initial skeleton loading flags across all Overview sections (matching Top 4 Live Cards)
  const isPlnSummaryInitialLoading = summaryLoading && !summaryData;
  const isSolarInitialLoading = solarLoading && !solarData;
  const isExecPlnLoading = (fixedMonthlyLoading || summaryLoading) && !fixedMonthlyPln && !summaryData;
  const isExecPvLoading = (fixedMonthlyLoading || solarLoading) && !fixedMonthlySolar && !solarData;
  const isExecBothLoading = isExecPlnLoading || isExecPvLoading;
  const isMonthlyCardLoading = cubicleLoading && !cubicleAnalytics && !(cubicleSelector === "pln" && summaryData);

  /* ═══ RENDER ═══ */
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <PageHeader title="Listrik — Overview" description="Monitor beban listrik utama, solar panel, genset, dan total plant load." />
        <div className="flex items-center gap-2.5">
          <button
            onClick={() => setShowExportModal(true)}
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-md shadow-emerald-600/20 hover:shadow-emerald-600/30 transition"
          >
            <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6zM6 4h7v5h5v11H6V4zm8 8.5 1.5 2.5-1.5 2.5h-1.5l1.5-2.5-1.5-2.5h1.5zm-5 0 1.5 2.5-1.5 2.5H7.5L9 14.5 7.5 12H9z"/>
            </svg>
            Export Excel
          </button>
          {canAccessConfig && (
            <button
              onClick={() => setShowConfigPanel(!showConfigPanel)}
              className="flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 transition border border-slate-200 dark:border-slate-700"
            >
              <IconSettings />
              Konfigurasi
            </button>
          )}
        </div>
      </div>

      {/* ═══════════ SECTION A: TOP 4 SUMMARY CARDS ═══════════ */}
      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {/* Grid Import (PLN) */}
        <div className="relative overflow-hidden rounded-2xl border p-5 shadow-sm transition hover:shadow-md"
             style={{
               background: isDark 
                 ? 'linear-gradient(135deg, #1e3a8a, #1e40af)' 
                 : 'linear-gradient(135deg, #f0f9ff, #e0f2fe)',
               borderColor: isDark ? '#1e293b' : '#bae6fd'
             }}>
          <Sparkline color={isDark ? "#93c5fd" : "#3b82f6"} />
          <div className="relative z-10">
            <div className="flex items-center justify-between mb-3">
              <span className={`text-[10px] font-bold uppercase tracking-widest ${isDark ? 'text-blue-200' : 'text-blue-800'}`}>Grid Import (PLN)</span>
              <div className="flex items-center gap-1.5">
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold font-mono border ${
                  isLiveLoading
                    ? isDark ? 'bg-blue-400/10 text-blue-300 border-blue-400/20 animate-pulse' : 'bg-blue-600/10 text-blue-700 border-blue-600/20 animate-pulse'
                    : isGatewayOffline
                    ? isDark ? 'bg-rose-500/20 text-rose-300 border-rose-500/30' : 'bg-rose-500/15 text-rose-700 border-rose-500/30'
                    : isPlnOffline
                    ? isDark ? 'bg-rose-500/20 text-rose-300 border-rose-500/30' : 'bg-rose-500/15 text-rose-700 border-rose-500/30'
                    : isDark ? 'bg-blue-400/20 text-blue-200 border-blue-400/30' : 'bg-blue-600/10 text-blue-700 border-blue-600/20'
                }`}>
                  {isLiveLoading ? <span className="inline-flex items-center">POLLING<WaveDots /></span> : isGatewayOffline ? "GATEWAY OFFLINE" : isPlnOffline ? "OFF" : `${gridPct.toFixed(1)}% Load`}
                </span>
                <div className={`h-8 w-8 rounded-lg ${isDark ? 'bg-white/10 text-white' : 'bg-blue-600/10 text-blue-700'} flex items-center justify-center`}><IconGrid /></div>
              </div>
            </div>
            <div className={`text-3xl font-extrabold font-mono ${isDark ? 'text-white' : 'text-blue-950'}`}>
              {isLiveLoading ? (
                <div className="h-9 w-32 bg-blue-400/20 dark:bg-blue-300/20 rounded-lg animate-pulse" />
              ) : isGatewayOffline ? (
                <span className="text-xl text-rose-500 dark:text-rose-400 font-bold font-mono">Gateway Offline</span>
              ) : isPlnOffline ? (
                <span className="text-2xl text-rose-500 dark:text-rose-400 font-bold font-mono">OFF</span>
              ) : (
                <>
                  {pGridNum !== null ? pGridNum.toLocaleString("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : "0.0"}
                  <span className={`text-sm font-bold ml-1 ${isDark ? 'text-blue-200' : 'text-blue-700'}`}>kW</span>
                </>
              )}
            </div>
            <div className={`mt-2 flex items-center justify-between text-[10px] ${isDark ? 'text-blue-200' : 'text-blue-800'}`}>
              <span>Fact 1: <strong className={isDark ? 'text-white' : 'text-blue-950'}>
                {isLiveLoading ? (
                  <span className="inline-block h-3 w-14 bg-blue-300/30 rounded animate-pulse align-middle" />
                ) : isGatewayOffline ? (
                  <span className="text-rose-500 dark:text-rose-400 font-bold">Offline</span>
                ) : isFact1Offline ? (
                  <span className="text-rose-500 dark:text-rose-400 font-bold">OFF</span>
                ) : (
                  `${(fact1Kw ?? 0).toLocaleString("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} kW (${fact1Pct.toFixed(1)}%)`
                )}
              </strong></span>
              <span>Fact 2: <strong className={isDark ? 'text-white' : 'text-blue-950'}>
                {isLiveLoading ? (
                  <span className="inline-block h-3 w-14 bg-blue-300/30 rounded animate-pulse align-middle" />
                ) : isGatewayOffline ? (
                  <span className="text-rose-500 dark:text-rose-400 font-bold">Offline</span>
                ) : isFact2Offline ? (
                  <span className="text-rose-500 dark:text-rose-400 font-bold">OFF</span>
                ) : (
                  `${(fact2Kw ?? 0).toLocaleString("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} kW (${fact2Pct.toFixed(1)}%)`
                )}
              </strong></span>
            </div>
          </div>
        </div>

        {/* Solar Generation */}
        <div className="relative overflow-hidden rounded-2xl border p-5 shadow-sm transition hover:shadow-md"
             style={{
               background: isDark 
                 ? 'linear-gradient(135deg, #064e3b, #047857)' 
                 : 'linear-gradient(135deg, #f0fdf4, #d1fae5)',
               borderColor: isDark ? '#1e293b' : '#a7f3d0'
             }}>
          <Sparkline color={isDark ? "#6ee7b7" : "#10b981"} />
          <div className="relative z-10">
            <div className="flex items-center justify-between mb-3">
              <span className={`text-[10px] font-bold uppercase tracking-widest ${isDark ? 'text-emerald-200' : 'text-emerald-800'}`}>Solar Generation</span>
              <div className="flex items-center gap-1.5">
                <span className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold font-mono border ${
                  isLiveLoading
                    ? isDark ? 'bg-emerald-400/10 text-emerald-300 border-emerald-400/20 animate-pulse' : 'bg-emerald-600/10 text-emerald-700 border-emerald-600/20 animate-pulse'
                    : isGatewayOffline
                    ? isDark ? 'bg-rose-500/20 text-rose-300 border-rose-500/30' : 'bg-rose-500/15 text-rose-700 border-rose-500/30'
                    : isSolarOffline
                    ? isDark ? 'bg-rose-500/20 text-rose-300 border-rose-500/30' : 'bg-rose-500/15 text-rose-700 border-rose-500/30'
                    : isDark ? 'bg-emerald-400/20 text-emerald-200 border-emerald-400/30' : 'bg-emerald-600/10 text-emerald-700 border-emerald-600/20'
                }`}>
                  {isLiveLoading ? <span className="inline-flex items-center">POLLING<WaveDots /></span> : isGatewayOffline ? "GATEWAY OFFLINE" : isSolarOffline ? "OFF" : `${solarPct.toFixed(1)}% Load`}
                </span>
                <div className={`h-8 w-8 rounded-lg ${isDark ? 'bg-white/10 text-white' : 'bg-emerald-600/10 text-emerald-700'} flex items-center justify-center`}><IconSolar /></div>
              </div>
            </div>
            <div className={`text-3xl font-extrabold font-mono ${isDark ? 'text-white' : 'text-emerald-950'}`}>
              {isLiveLoading ? (
                <div className="h-9 w-32 bg-emerald-400/20 dark:bg-emerald-300/20 rounded-lg animate-pulse" />
              ) : isGatewayOffline ? (
                <span className="text-xl text-rose-500 dark:text-rose-400 font-bold font-mono">Gateway Offline</span>
              ) : isSolarOffline ? (
                <span className="text-2xl text-rose-500 dark:text-rose-400 font-bold font-mono">OFF</span>
              ) : (
                <>
                  {totalSolarKw !== null ? totalSolarKw.toLocaleString("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : "0.0"}
                  <span className={`text-sm font-bold ml-1 ${isDark ? 'text-emerald-200' : 'text-emerald-700'}`}>kW</span>
                </>
              )}
            </div>
            <div className={`mt-2 flex items-center justify-between text-[10px] ${isDark ? 'text-emerald-200' : 'text-emerald-800'}`}>
              <span>POI-1: <strong className={isDark ? 'text-white' : 'text-emerald-950'}>
                {isLiveLoading ? (
                  <span className="inline-block h-3 w-14 bg-emerald-300/30 rounded animate-pulse align-middle" />
                ) : isGatewayOffline ? (
                  <span className="text-rose-500 dark:text-rose-400 font-bold">Offline</span>
                ) : isPoi1Offline ? (
                  <span className="text-rose-500 dark:text-rose-400 font-bold">OFF</span>
                ) : (
                  `${(poi1Kw ?? 0).toLocaleString("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} kW (${poi1Pct.toFixed(1)}%)`
                )}
              </strong></span>
              <span>POI-2: <strong className={isDark ? 'text-white' : 'text-emerald-950'}>
                {isLiveLoading ? (
                  <span className="inline-block h-3 w-14 bg-emerald-300/30 rounded animate-pulse align-middle" />
                ) : isGatewayOffline ? (
                  <span className="text-rose-500 dark:text-rose-400 font-bold">Offline</span>
                ) : isPoi2Offline ? (
                  <span className="text-rose-500 dark:text-rose-400 font-bold">OFF</span>
                ) : (
                  `${(poi2Kw ?? 0).toLocaleString("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} kW (${poi2Pct.toFixed(1)}%)`
                )}
              </strong></span>
            </div>
          </div>
        </div>

        {/* Genset Backup */}
        <div className="relative overflow-hidden rounded-2xl border p-4 shadow-sm transition hover:shadow-md"
             style={{
               background: isDark 
                 ? 'linear-gradient(135deg, #78350f, #b45309)' 
                 : 'linear-gradient(135deg, #fffbeb, #fef3c7)',
               borderColor: isDark ? '#1e293b' : '#fde68a'
             }}>
          <div className="relative z-10 flex flex-col h-full justify-between">
            <div className="flex items-center justify-between mb-2">
              <span className={`text-[10px] font-bold uppercase tracking-widest ${isDark ? 'text-amber-200' : 'text-amber-800'}`}>Genset Backup</span>
              <div className="flex items-center gap-1.5">
                {isLiveLoading && (
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold font-mono border animate-pulse ${
                    isDark ? 'bg-amber-400/15 text-amber-200 border-amber-400/30' : 'bg-amber-600/10 text-amber-700 border-amber-600/20'
                  }`}>
                    <span className="inline-flex items-center">POLLING<WaveDots /></span>
                  </span>
                )}
                <div className={`h-6 w-6 rounded-lg ${isDark ? 'bg-white/10 text-white' : 'bg-amber-600/10 text-amber-700'} flex items-center justify-center`}><IconGenset /></div>
              </div>
            </div>
            
            {/* 2 Inner Sub-Cards */}
            <div className="grid grid-cols-2 gap-2 mt-1">
              {/* Caterpillar */}
              <div className={`p-2 rounded-xl border transition duration-300 ${
                isDark ? 'bg-black/35 border-amber-500/20' : 'bg-white/80 border-amber-200/60'
              } flex flex-col justify-between`}>
                <div className="flex items-center justify-between">
                  <span className="text-[8px] font-extrabold uppercase text-slate-400">Caterpillar</span>
                  <span className={`h-1.5 w-1.5 rounded-full ${isLiveLoading ? "bg-amber-400 animate-pulse" : Number(getApiVal("electricity/genset_running")) > 0 ? "bg-emerald-500 animate-pulse" : "bg-slate-400"}`} />
                </div>
                <div className="mt-1">
                  {isLiveLoading ? (
                    <>
                      <div className="h-4 w-12 bg-amber-400/25 dark:bg-amber-300/20 rounded animate-pulse mt-0.5" />
                      <div className="h-2.5 w-8 bg-amber-400/20 dark:bg-amber-300/15 rounded animate-pulse mt-1" />
                    </>
                  ) : (
                    <>
                      <div className={`text-sm font-extrabold font-mono ${isDark ? 'text-white' : 'text-amber-950'}`}>
                        {Number(getApiVal("electricity/genset_running")) > 0 ? "850" : "0"} <span className="text-[8px] font-bold text-slate-400">kW</span>
                      </div>
                      <span className={`text-[8px] font-extrabold ${Number(getApiVal("electricity/genset_running")) > 0 ? "text-emerald-500" : "text-slate-400"}`}>
                        {Number(getApiVal("electricity/genset_running")) > 0 ? "ON (Gas)" : "OFF"}
                      </span>
                    </>
                  )}
                </div>
              </div>

              {/* Perkins */}
              <div className={`p-2 rounded-xl border transition duration-300 ${
                isDark ? 'bg-black/35 border-amber-500/20' : 'bg-white/80 border-amber-200/60'
              } flex flex-col justify-between`}>
                <div className="flex items-center justify-between">
                  <span className="text-[8px] font-extrabold uppercase text-slate-400">Perkins</span>
                  <span className={`h-1.5 w-1.5 rounded-full ${isLiveLoading ? "bg-amber-400 animate-pulse" : Number(getApiVal("electricity/genset_running")) > 1 ? "bg-emerald-500 animate-pulse" : "bg-slate-400"}`} />
                </div>
                <div className="mt-1">
                  {isLiveLoading ? (
                    <>
                      <div className="h-4 w-12 bg-amber-400/25 dark:bg-amber-300/20 rounded animate-pulse mt-0.5" />
                      <div className="h-2.5 w-8 bg-amber-400/20 dark:bg-amber-300/15 rounded animate-pulse mt-1" />
                    </>
                  ) : (
                    <>
                      <div className={`text-sm font-extrabold font-mono ${isDark ? 'text-white' : 'text-amber-950'}`}>
                        {Number(getApiVal("electricity/genset_running")) > 1 ? "1000" : "0"} <span className="text-[8px] font-bold text-slate-400">kW</span>
                      </div>
                      <span className={`text-[8px] font-extrabold ${Number(getApiVal("electricity/genset_running")) > 1 ? "text-emerald-500" : "text-slate-400"}`}>
                        {Number(getApiVal("electricity/genset_running")) > 1 ? "ON (Diesel)" : "OFF"}
                      </span>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Total Plant Load */}
        <div className="relative overflow-hidden rounded-2xl border p-5 shadow-sm transition hover:shadow-md"
             style={{
               background: isDark 
                 ? 'linear-gradient(135deg, #164e63, #0e7490)' 
                 : 'linear-gradient(135deg, #ecfeff, #cffafe)',
               borderColor: isDark ? '#1e293b' : '#a5f3fc'
             }}>
          <Sparkline color={isDark ? "#67e8f9" : "#06b6d4"} />
          <div className="relative z-10">
            <div className="flex items-center justify-between mb-3">
              <span className={`text-[10px] font-bold uppercase tracking-widest ${isDark ? 'text-cyan-200' : 'text-cyan-800'}`}>Total Plant Load</span>
              <div className="flex items-center gap-1.5">
                {isLiveLoading && (
                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold font-mono border animate-pulse ${
                    isDark ? 'bg-cyan-400/10 text-cyan-200 border-cyan-400/25' : 'bg-cyan-600/10 text-cyan-700 border-cyan-600/20'
                  }`}>
                    <span className="inline-flex items-center">POLLING<WaveDots /></span>
                  </span>
                )}
                <div className={`h-8 w-8 rounded-lg ${isDark ? 'bg-white/10 text-white' : 'bg-cyan-600/10 text-cyan-700'} flex items-center justify-center`}><IconPlant /></div>
              </div>
            </div>
            <div className={`text-3xl font-extrabold font-mono ${isDark ? 'text-white' : 'text-cyan-950'}`}>
              {isLiveLoading ? (
                <div className="h-9 w-36 bg-cyan-400/20 dark:bg-cyan-300/20 rounded-lg animate-pulse" />
              ) : isGatewayOffline ? (
                <span className="text-xl text-rose-500 dark:text-rose-400 font-bold font-mono">Gateway Offline</span>
              ) : !isAnyPowerSourceOnline ? (
                <span className="text-2xl text-rose-500 dark:text-rose-400 font-bold font-mono">OFF</span>
              ) : (
                <>
                  {totalPlantLoadKw !== null ? totalPlantLoadKw.toLocaleString("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : "0.0"}
                  <span className={`text-sm font-bold ml-1 ${isDark ? 'text-cyan-200' : 'text-cyan-700'}`}>kW</span>
                </>
              )}
            </div>
            <div className={`mt-2 flex items-center gap-3 text-[10px] ${isDark ? 'text-cyan-200' : 'text-cyan-800'}`}>
              <span>P Grid: <strong className={isDark ? 'text-white' : 'text-cyan-950'}>
                {isLiveLoading ? (
                  <span className="inline-block h-3 w-14 bg-cyan-300/30 rounded animate-pulse align-middle" />
                ) : isGatewayOffline ? (
                  <span className="text-rose-500 dark:text-rose-400 font-bold">Offline</span>
                ) : isPlnOffline ? (
                  <span className="text-rose-500 dark:text-rose-400 font-bold">OFF</span>
                ) : (
                  `${(pGridNum ?? 0).toLocaleString("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} kW (${gridPct.toFixed(1)}%)`
                )}
              </strong></span>
              <span>P Solar: <strong className={isDark ? 'text-white' : 'text-cyan-950'}>
                {isLiveLoading ? (
                  <span className="inline-block h-3 w-14 bg-cyan-300/30 rounded animate-pulse align-middle" />
                ) : isGatewayOffline ? (
                  <span className="text-rose-500 dark:text-rose-400 font-bold">Offline</span>
                ) : isSolarOffline ? (
                  <span className="text-rose-500 dark:text-rose-400 font-bold">OFF</span>
                ) : (
                  `${(totalSolarKw ?? 0).toLocaleString("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} kW (${solarPct.toFixed(1)}%)`
                )}
              </strong></span>
            </div>
          </div>
        </div>
      </section>

      {/* ═══════════ SECTION: TOTAL REKAPITULASI BIAYA & ENERGI (PLN + PV) ═══════════ */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="h-2 w-2 rounded-full bg-indigo-500 animate-pulse" />
            <h3 className="text-xs font-bold uppercase tracking-[0.2em] text-indigo-600 dark:text-indigo-400">
              Total Rekapitulasi Biaya & Konsumsi Listrik
            </h3>
            <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border border-indigo-500/20">
              PLN + Solar PV
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-500 dark:text-slate-400">
            {isExecBothLoading && (
              <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold font-mono border bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 border-indigo-500/20 animate-pulse">
                <span className="inline-flex items-center">POLLING<WaveDots /></span>
              </span>
            )}
            <span>Periode: <strong className="text-slate-700 dark:text-slate-200">{executivePeriodLabel}</strong></span>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {/* Card 1: PLN */}
          <div className="rounded-xl border border-blue-500/20 bg-blue-500/5 dark:bg-blue-950/30 p-4 hover:border-blue-400 transition flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400">
                  PLN (Incoming Grid)
                </span>
                <div className="h-6 w-6 rounded bg-blue-500/10 flex items-center justify-center text-blue-500">
                  <IconBolt />
                </div>
              </div>
              <div className="mt-2 text-xl font-extrabold text-slate-800 dark:text-white font-mono leading-tight">
                {isExecPlnLoading ? (
                  <div className="h-7 w-40 bg-blue-500/20 dark:bg-blue-400/20 rounded-lg animate-pulse" />
                ) : (
                  formatCurrency(executiveSummary.plnCost)
                )}
              </div>
              <div className="mt-1 flex items-center gap-1.5 text-xs font-bold font-mono text-blue-600 dark:text-blue-400">
                <span className="text-[10px] font-semibold text-slate-400 uppercase">Konsumsi:</span>
                {isExecPlnLoading ? (
                  <span className="inline-block h-3.5 w-24 bg-blue-500/15 dark:bg-blue-400/20 rounded animate-pulse align-middle" />
                ) : (
                  <span>{formatNumber(executiveSummary.plnKwh)} kWh</span>
                )}
              </div>
            </div>

            <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800/60">
              {/* Ratio bar */}
              <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden flex mb-2">
                {isExecBothLoading ? (
                  <div className="w-full bg-blue-500/25 dark:bg-blue-400/25 animate-pulse" />
                ) : (
                  <>
                    <div 
                      className="bg-blue-500 transition-all duration-500" 
                      style={{ width: `${executiveSummary.pctKwhPln}%` }} 
                      title={`PLN: ${executiveSummary.pctKwhPln.toFixed(1)}%`}
                    />
                    <div 
                      className="bg-slate-300 dark:bg-slate-700 transition-all duration-500" 
                      style={{ width: `${executiveSummary.pctKwhPv}%` }} 
                      title={`PV: ${executiveSummary.pctKwhPv.toFixed(1)}%`}
                    />
                  </>
                )}
              </div>
              <div className="text-center text-xs font-semibold text-slate-600 dark:text-slate-300">
                {isExecBothLoading ? (
                  <div className="h-3.5 w-40 mx-auto bg-blue-500/15 dark:bg-blue-400/15 rounded animate-pulse" />
                ) : (
                  <>
                    <strong className="text-blue-600 dark:text-blue-400 font-mono text-xs">{executiveSummary.pctKwhPln.toFixed(1)}%</strong> porsi energi <span className="text-slate-400 dark:text-slate-500 font-mono text-[11px]">(vs PV {executiveSummary.pctKwhPv.toFixed(1)}%)</span>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Card 2: Solar PV */}
          <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 dark:bg-amber-950/30 p-4 hover:border-amber-400 transition flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400">
                  Solar PV (PLTS)
                </span>
                <div className="h-6 w-6 rounded bg-amber-500/10 flex items-center justify-center text-amber-500">
                  <IconSun />
                </div>
              </div>
              <div className="mt-2 text-xl font-extrabold text-slate-800 dark:text-white font-mono leading-tight">
                {isExecPvLoading ? (
                  <div className="h-7 w-36 bg-amber-500/20 dark:bg-amber-400/20 rounded-lg animate-pulse" />
                ) : (
                  formatCurrency(executiveSummary.pvCost)
                )}
              </div>
              <div className="mt-1 flex items-center gap-1.5 text-xs font-bold font-mono text-amber-600 dark:text-amber-400">
                <span className="text-[10px] font-semibold text-slate-400 uppercase">Produksi:</span>
                {isExecPvLoading ? (
                  <span className="inline-block h-3.5 w-24 bg-amber-500/15 dark:bg-amber-400/20 rounded animate-pulse align-middle" />
                ) : (
                  <span>{formatNumber(executiveSummary.totalPvKwh)} kWh</span>
                )}
              </div>
            </div>

            <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800/60">
              {/* Ratio bar */}
              <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden flex mb-2">
                {isExecBothLoading ? (
                  <div className="w-full bg-amber-500/25 dark:bg-amber-400/25 animate-pulse" />
                ) : (
                  <>
                    <div 
                      className="bg-amber-500 transition-all duration-500" 
                      style={{ width: `${executiveSummary.pctKwhPv}%` }} 
                      title={`PV: ${executiveSummary.pctKwhPv.toFixed(1)}%`}
                    />
                    <div 
                      className="bg-slate-300 dark:bg-slate-700 transition-all duration-500" 
                      style={{ width: `${executiveSummary.pctKwhPln}%` }} 
                      title={`PLN: ${executiveSummary.pctKwhPln.toFixed(1)}%`}
                    />
                  </>
                )}
              </div>
              <div className="text-center text-xs font-semibold text-slate-600 dark:text-slate-300">
                {isExecBothLoading ? (
                  <div className="h-3.5 w-40 mx-auto bg-amber-500/15 dark:bg-amber-400/15 rounded animate-pulse" />
                ) : (
                  <>
                    <strong className="text-amber-600 dark:text-amber-400 font-mono text-xs">{executiveSummary.pctKwhPv.toFixed(1)}%</strong> porsi energi <span className="text-slate-400 dark:text-slate-500 font-mono text-[11px]">(vs PLN {executiveSummary.pctKwhPln.toFixed(1)}%)</span>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Card 3: Total Cost & Total kWh PLN & PV */}
          <div className="rounded-xl border border-indigo-500/20 bg-indigo-500/5 dark:bg-indigo-950/30 p-4 hover:border-indigo-400 transition flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                  Total (PLN + PV)
                </span>
                <div className="h-6 w-6 rounded bg-indigo-500/10 flex items-center justify-center text-indigo-500">
                  <IconMoney />
                </div>
              </div>
              <div className="mt-2 text-xl font-extrabold text-slate-800 dark:text-white font-mono leading-tight">
                {isExecBothLoading ? (
                  <div className="h-7 w-40 bg-indigo-500/20 dark:bg-indigo-400/20 rounded-lg animate-pulse" />
                ) : (
                  formatCurrency(executiveSummary.totalCost)
                )}
              </div>
              <div className="mt-1 flex items-center gap-1.5 text-xs font-bold font-mono text-indigo-600 dark:text-indigo-400">
                <span className="text-[10px] font-semibold text-slate-400 uppercase">Total Konsumsi:</span>
                {isExecBothLoading ? (
                  <span className="inline-block h-3.5 w-24 bg-indigo-500/15 dark:bg-indigo-400/20 rounded animate-pulse align-middle" />
                ) : (
                  <span>{formatNumber(executiveSummary.totalKwh)} kWh</span>
                )}
              </div>
            </div>

            <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800/60">
              {/* Ratio bar */}
              <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden flex mb-2">
                {isExecBothLoading ? (
                  <div className="w-full bg-indigo-500/25 dark:bg-indigo-400/25 animate-pulse" />
                ) : (
                  <>
                    <div 
                      className="bg-blue-500 transition-all duration-500" 
                      style={{ width: `${executiveSummary.pctKwhPln}%` }} 
                      title={`PLN: ${executiveSummary.pctKwhPln.toFixed(1)}%`}
                    />
                    <div 
                      className="bg-amber-500 transition-all duration-500" 
                      style={{ width: `${executiveSummary.pctKwhPv}%` }} 
                      title={`PV: ${executiveSummary.pctKwhPv.toFixed(1)}%`}
                    />
                  </>
                )}
              </div>
              <div className="flex items-center justify-center gap-2 text-xs font-semibold text-slate-600 dark:text-slate-300">
                {isExecBothLoading ? (
                  <div className="h-3.5 w-36 bg-indigo-500/15 dark:bg-indigo-400/15 rounded animate-pulse" />
                ) : (
                  <>
                    <span className="flex items-center gap-1">
                      <span className="h-1.5 w-1.5 rounded-full bg-blue-500" />
                      <strong className="text-blue-600 dark:text-blue-400 font-mono">PLN {executiveSummary.pctKwhPln.toFixed(1)}%</strong>
                    </span>
                    <span className="text-slate-300 dark:text-slate-600">•</span>
                    <span className="flex items-center gap-1">
                      <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                      <strong className="text-amber-600 dark:text-amber-400 font-mono">PV {executiveSummary.pctKwhPv.toFixed(1)}%</strong>
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Card 4: Total Estimasi Penghematan */}
          <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 dark:bg-emerald-950/30 p-4 hover:border-emerald-400 transition flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                  Estimasi Penghematan
                </span>
                <div className="h-6 w-6 rounded bg-emerald-500/10 flex items-center justify-center text-emerald-500">
                  <IconMoney />
                </div>
              </div>
              <div className="mt-2 text-xl font-extrabold text-emerald-600 dark:text-emerald-400 font-mono leading-tight">
                {isExecBothLoading ? (
                  <div className="h-7 w-36 bg-emerald-500/20 dark:bg-emerald-400/20 rounded-lg animate-pulse" />
                ) : (
                  formatCurrency(executiveSummary.savingsCost)
                )}
              </div>
              <div className="mt-1 flex items-center gap-1.5 text-xs font-bold font-mono text-emerald-600 dark:text-emerald-400">
                <span className="text-[10px] font-semibold text-slate-400 uppercase">Total PV:</span>
                {isExecPvLoading ? (
                  <span className="inline-block h-3.5 w-24 bg-emerald-500/15 dark:bg-emerald-400/20 rounded animate-pulse align-middle" />
                ) : (
                  <span>{formatNumber(executiveSummary.totalPvKwh)} kWh</span>
                )}
              </div>
            </div>

            <div className="mt-3 pt-2.5 border-t border-slate-100 dark:border-slate-800/60">
              {/* Savings bar */}
              <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden flex mb-2">
                {isExecBothLoading ? (
                  <div className="w-full bg-emerald-500/25 dark:bg-emerald-400/25 animate-pulse" />
                ) : (
                  <>
                    <div 
                      className="bg-emerald-500 transition-all duration-500" 
                      style={{ width: `${executiveSummary.totalCost > 0 ? ((executiveSummary.savingsCost / executiveSummary.totalCost) * 100).toFixed(1) : 0}%` }} 
                      title={`Terhemat: ${executiveSummary.totalCost > 0 ? ((executiveSummary.savingsCost / executiveSummary.totalCost) * 100).toFixed(1) : 0}%`}
                    />
                    <div 
                      className="bg-slate-300 dark:bg-slate-700 transition-all duration-500" 
                      style={{ width: `${executiveSummary.totalCost > 0 ? (100 - (executiveSummary.savingsCost / executiveSummary.totalCost) * 100).toFixed(1) : 100}%` }} 
                    />
                  </>
                )}
              </div>
              <div className="text-center text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                {isExecBothLoading ? (
                  <div className="h-3.5 w-40 mx-auto bg-emerald-500/15 dark:bg-emerald-400/15 rounded animate-pulse" />
                ) : (
                  <>
                    Selisih Tarif: <strong className="font-mono font-bold text-emerald-600 dark:text-emerald-300">
                      Rp {Number((executiveSummary.effectiveLwbpRate - executiveSummary.effectivePvRate).toFixed(6)).toLocaleString("id-ID", { minimumFractionDigits: 0, maximumFractionDigits: 6 })}/kWh
                    </strong>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ═══════════ SECTION B: PLN DETAIL ═══════════ */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <div className="flex items-center gap-2">
            <div className="h-2 w-2 rounded-full bg-blue-500 animate-pulse" />
            <h3 className="text-xs font-bold uppercase tracking-[0.2em] text-blue-500">PLN — Incoming Grid</h3>
          </div>
          {(isPlnSummaryInitialLoading || isLiveLoading) && (
            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold font-mono uppercase bg-blue-500/10 text-blue-600 dark:text-blue-400 border border-blue-500/20 animate-pulse">
              <span className="inline-flex items-center">POLLING<WaveDots /></span>
            </span>
          )}
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5 items-stretch">
          {/* Estimasi Biaya */}
          <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 dark:bg-emerald-950/30 p-4 hover:border-emerald-400 transition h-full flex flex-col justify-between min-h-[116px]">
            <div className="flex items-center justify-between min-h-[24px]">
              <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">Estimasi Biaya</span>
              <div className="h-6 w-6 rounded bg-emerald-500/10 flex items-center justify-center text-emerald-500"><IconMoney /></div>
            </div>
            <div className="mt-2 text-lg font-extrabold text-slate-800 dark:text-white font-mono leading-tight">
              {isPlnSummaryInitialLoading ? (
                <div className="h-6 w-36 bg-emerald-500/20 dark:bg-emerald-400/20 rounded-lg animate-pulse" />
              ) : (
                formatCurrency(cardSummary.totalCost)
              )}
            </div>
            <div className="mt-1 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 truncate">
              {isPlnSummaryInitialLoading ? (
                <div className="h-3 w-24 bg-emerald-500/15 dark:bg-emerald-400/20 rounded animate-pulse" />
              ) : (
                `${formatNumber(cardSummary.totalKwh)} kWh`
              )}
            </div>
          </div>

          {/* Beban LWBP */}
          <div className="rounded-xl border border-blue-500/20 bg-blue-500/5 dark:bg-blue-950/30 p-4 hover:border-blue-400 transition h-full flex flex-col justify-between min-h-[116px]">
            <div className="flex items-center justify-between min-h-[24px]">
              <span className="text-[10px] font-bold uppercase tracking-wider text-blue-500 px-2 py-0.5 rounded bg-blue-500/10 border border-blue-500/20">Beban LWBP</span>
            </div>
            <div className="mt-2 text-lg font-extrabold text-slate-800 dark:text-white font-mono">
              {isPlnSummaryInitialLoading ? (
                <div className="h-6 w-32 bg-blue-500/20 dark:bg-blue-400/20 rounded-lg animate-pulse" />
              ) : (
                `${formatNumber(cardSummary.lwbpKwh)} kWh`
              )}
            </div>
            <div className="mt-1 text-[10px] font-semibold text-blue-500 truncate">
              {isPlnSummaryInitialLoading ? (
                <div className="h-3 w-28 bg-blue-500/15 dark:bg-blue-400/20 rounded animate-pulse" />
              ) : (
                formatCurrency(cardSummary.lwbpCost)
              )}
            </div>
          </div>

          {/* Beban WBP */}
          <div className="rounded-xl border border-rose-500/20 bg-rose-500/5 dark:bg-rose-950/30 p-4 hover:border-rose-400 transition h-full flex flex-col justify-between min-h-[116px]">
            <div className="flex items-center justify-between min-h-[24px]">
              <span className="text-[10px] font-bold uppercase tracking-wider text-rose-500 px-2 py-0.5 rounded bg-rose-500/10 border border-rose-500/20">Beban WBP</span>
            </div>
            <div className="mt-2 text-lg font-extrabold text-slate-800 dark:text-white font-mono">
              {isPlnSummaryInitialLoading ? (
                <div className="h-6 w-32 bg-rose-500/20 dark:bg-rose-400/20 rounded-lg animate-pulse" />
              ) : (
                `${formatNumber(cardSummary.wbpKwh)} kWh`
              )}
            </div>
            <div className="mt-1 text-[10px] font-semibold text-rose-500 truncate">
              {isPlnSummaryInitialLoading ? (
                <div className="h-3 w-28 bg-rose-500/15 dark:bg-rose-400/20 rounded animate-pulse" />
              ) : (
                formatCurrency(cardSummary.wbpCost)
              )}
            </div>
          </div>

          {/* PF / Power Factor */}
          <div className="rounded-xl border border-purple-500/20 bg-purple-500/5 dark:bg-purple-950/30 p-4 hover:border-purple-400 transition h-full flex flex-col justify-between min-h-[116px]">
            <div className="flex items-center justify-between min-h-[24px]">
              <span className="text-[10px] font-bold uppercase tracking-wider text-purple-500 px-2 py-0.5 rounded bg-purple-500/10 border border-purple-500/20">PF</span>
              <span 
                className={`h-2 w-2 rounded-full ${
                  isLiveLoading
                    ? "bg-purple-400 animate-pulse"
                    : pfStatus === "connected" && livePlnStatus !== false && (livePf !== null || (apiLiveData[DEFAULT_PLN_API_URL]?.Power_Factor !== undefined && apiLiveData[DEFAULT_PLN_API_URL]?.Power_Factor !== null))
                    ? "bg-emerald-500 animate-pulse"
                    : "bg-rose-500"
                }`} 
                title={isLiveLoading ? "Status: POLLING" : pfStatus === "connected" && livePlnStatus !== false ? "Status: ONLINE" : "Status: OFF"} 
              />
            </div>
            <div className="mt-2 text-lg font-extrabold text-slate-800 dark:text-white font-mono leading-tight">
              {isLiveLoading ? (
                <div className="h-6 w-16 bg-purple-500/20 dark:bg-purple-400/20 rounded-lg animate-pulse" />
              ) : (() => {
                const isOnline = pfStatus === "connected" && livePlnStatus !== false;
                if (!isOnline) {
                  return <span className="text-rose-500 font-extrabold">OFF</span>;
                }
                const liveVal = (livePf !== null && livePf !== undefined && !isNaN(Number(livePf))) 
                  ? Number(livePf) 
                  : (apiLiveData[DEFAULT_PLN_API_URL]?.Power_Factor !== undefined && apiLiveData[DEFAULT_PLN_API_URL]?.Power_Factor !== null)
                    ? Number(apiLiveData[DEFAULT_PLN_API_URL].Power_Factor)
                    : null;
                if (liveVal === null) {
                  return <span className="text-rose-500 font-extrabold">OFF</span>;
                }
                return renderMetricVal(liveVal, (v) => `${Math.abs(v).toFixed(2)}`);
              })()}
            </div>
            <div className="mt-1 flex items-center justify-between text-[10px] text-slate-400">
              <span className="truncate">Stabilitas beban listrik</span>
              {!isLiveLoading && (pfStatus !== "connected" || livePlnStatus === false) ? (
                <span className="text-[9px] font-bold text-rose-500 font-mono shrink-0 uppercase">OFF</span>
              ) : null}
            </div>
          </div>

          {/* Peak Demand */}
          <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 dark:bg-amber-950/30 p-4 hover:border-amber-400 transition h-full flex flex-col justify-between min-h-[116px]">
            <div className="flex items-center justify-between min-h-[24px]">
              <span className="text-[10px] font-bold uppercase tracking-wider text-amber-500 px-2 py-0.5 rounded bg-amber-500/10 border border-amber-500/20">Peak Demand</span>
              <span className="h-2 w-2 rounded-full bg-amber-500 animate-pulse" title="Live Streaming" />
            </div>
            <div className="mt-2 text-lg font-extrabold text-slate-800 dark:text-white font-mono leading-tight">
              {(() => {
                const plnRaw = apiLiveData["electric_pln"] || apiLiveData[DEFAULT_PLN_API_URL] || apiLiveData["http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_pln"] || apiLiveData["http://10.3.161.3:8088/system/webdev/Utility_Dashboard/electric_pln"];
                const rawPeak = plnRaw?.Peak_Demand_W ?? plnRaw?.Peak_Demand_w ?? plnRaw?.PeakDemand_W ?? plnRaw?.peak_demand_w ?? plnRaw?.Peak_Demand ?? plnRaw?.peak_demand;
                const livePeak = (rawPeak !== undefined && rawPeak !== null && !isNaN(Number(rawPeak)))
                  ? (Number(rawPeak) > 10000 ? Number(rawPeak) / 1000.0 : Number(rawPeak))
                  : (livePeakDemandKw !== null && !isNaN(Number(livePeakDemandKw)) ? Number(livePeakDemandKw) : (cardSummary?.peakDemand ? Number(cardSummary.peakDemand) : null));
                if (livePeak === null && (isLiveLoading || isPlnSummaryInitialLoading)) {
                  return <div className="h-6 w-24 bg-amber-500/20 dark:bg-amber-400/20 rounded-lg animate-pulse" />;
                }
                return renderMetricVal(livePeak, (v) => `${v.toLocaleString("id-ID", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} kW`);
              })()}
            </div>
            <div className="mt-1 flex items-center justify-between text-[10px] text-slate-400">
              <span className="truncate">Puncak daya incoming PLN</span>
            </div>
          </div>
        </div>

      </div>

      {/* ═══════════ SECTION C: PLN TREND + DONUT ═══════════ */}
      <div className="grid gap-6 lg:grid-cols-[2fr_1fr] items-stretch">
        <section className={`rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm flex flex-col justify-between h-full min-h-[440px] transition-opacity duration-150 ${isFilterPending ? "opacity-75" : "opacity-100"}`}>
          <div className="flex flex-col gap-3 mb-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <h3 className="text-sm font-bold uppercase tracking-[0.2em] text-slate-400 dark:text-slate-500">Trend Panel Distribusi</h3>
                {isPlnSummaryInitialLoading ? (
                  <div className="h-5 w-32 bg-sky-500/15 dark:bg-sky-400/15 rounded-lg animate-pulse" />
                ) : (cardSummary.totalKwh > 0 || (plnIncludePv && plnTrendPvTotalKwh > 0)) && (
                  <span
                    title={
                      plnIncludePv
                        ? `PLN: ${formatNumber(cardSummary.totalKwh)} kWh • PV: ${formatNumber(plnTrendPvTotalKwh)} kWh`
                        : `Total Beban Incoming PLN`
                    }
                    className={`text-xs font-extrabold font-mono px-2.5 py-0.5 rounded-lg border ${
                      plnIncludePv
                        ? "text-amber-700 dark:text-amber-300 bg-amber-500/10 border-amber-500/25"
                        : "text-[#1f6fb5] dark:text-sky-400 bg-sky-500/10 border-sky-500/20"
                    }`}
                  >
                    {plnIncludePv
                      ? `Total (PLN + PV): ${formatNumber(cardSummary.totalKwh + plnTrendPvTotalKwh)} kWh`
                      : `Total: ${formatNumber(cardSummary.totalKwh)} kWh`}
                  </span>
                )}
                {(isFilterPending || isPlnSummaryInitialLoading) && (
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-cyan-600 dark:text-cyan-400 bg-cyan-500/10 border border-cyan-500/20 px-2 py-0.5 rounded-lg animate-pulse">
                    <span className="h-1.5 w-1.5 rounded-full bg-cyan-500 animate-ping" />
                    <span className="inline-flex items-center">Memuat<WaveDots /></span>
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <p className="text-xs text-slate-400 dark:text-slate-500">
                  {plnIncludePv
                    ? "Total Beban Gabungan PLN (WBP & LWBP) + PV (PLTS)."
                    : "Beban Incoming PLN — data historis (WBP & LWBP)."}
                </p>
                <label
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-bold cursor-pointer select-none transition ${
                    plnIncludePv
                      ? "bg-amber-500/15 border-amber-500/40 text-amber-700 dark:text-amber-300 shadow-2xs"
                      : "bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-amber-400/60"
                  }`}
                  title="Centang untuk menampilkan produksi Solar Panel (PV) dan melihat total beban gabungan PLN + PV"
                >
                  <input
                    type="checkbox"
                    checked={plnIncludePv}
                    onChange={(e) => setPlnIncludePv(e.target.checked)}
                    className="rounded border-slate-300 text-amber-500 focus:ring-amber-500 h-3.5 w-3.5 cursor-pointer accent-amber-500"
                  />
                  <span className="h-2 w-2 rounded-full bg-amber-500" />
                  <span>+ PV (PLTS)</span>
                </label>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-start sm:justify-end gap-2">
              {(range === "ytd" || range === "day" || range === "month") && (
                <select
                  value={selectedYear}
                  onChange={(e) => {
                    const yr = Number(e.target.value);
                    setSelectedYear(yr);
                    setSolarSelectedYear(yr);
                  }}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-bold text-slate-600 dark:text-slate-300 focus:outline-none focus:ring-2 focus:ring-cyan-500 cursor-pointer transition"
                >
                  {AVAILABLE_YEARS.map((yr) => <option key={yr} value={yr}>{yr}</option>)}
                </select>
              )}
              {range === "hour" && (
                <input
                  type="date"
                  value={chartStartDate}
                  onChange={(e) => {
                    setChartStartDate(e.target.value);
                    setSolarStartDate(e.target.value);
                    setChartEndDate(e.target.value);
                    setSolarEndDate(e.target.value);
                  }}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-bold text-slate-600 dark:text-slate-300 focus:outline-none focus:ring-2 focus:ring-cyan-500 cursor-pointer transition"
                />
              )}
              {range === "day" && (
                <select
                  value={selectedMonth}
                  onChange={(e) => {
                    const mo = Number(e.target.value);
                    setSelectedMonth(mo);
                    setSolarSelectedMonth(mo);
                  }}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-bold text-slate-600 dark:text-slate-300 focus:outline-none focus:ring-2 focus:ring-cyan-500 cursor-pointer transition"
                >
                  {MONTH_NAMES_ID.map((name, idx) => <option key={idx} value={idx}>{name}</option>)}
                </select>
              )}
              {range === "custom" && (
                <div className="flex items-center gap-2">
                  <input
                    type="date"
                    value={chartStartDate}
                    onChange={(e) => {
                      setChartStartDate(e.target.value);
                      setSolarStartDate(e.target.value);
                    }}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-bold text-slate-600 dark:text-slate-300 focus:outline-none focus:ring-2 focus:ring-cyan-500 cursor-pointer transition"
                  />
                  <span className="text-xs font-bold text-slate-400">s/d</span>
                  <input
                    type="date"
                    value={chartEndDate}
                    onChange={(e) => {
                      setChartEndDate(e.target.value);
                      setSolarEndDate(e.target.value);
                    }}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-bold text-slate-600 dark:text-slate-300 focus:outline-none focus:ring-2 focus:ring-cyan-500 cursor-pointer transition"
                  />
                </div>
              )}
              <div className="flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 p-0.5 text-xs">
                {ranges.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setRange(item.id);
                      setSolarRange(item.id);
                    }}
                    className={`rounded-md px-3 py-1.5 font-bold transition-all ${range === item.id ? "bg-cyan-500 text-white shadow-sm" : "text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"}`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="bg-slate-50 dark:bg-slate-950/40 rounded-xl p-4 border border-slate-100 dark:border-slate-800/80 flex-1 min-h-[260px] flex flex-col justify-center">
            <div className="h-[260px] w-full">
              <Bar data={stackedBarData} options={stackedBarOptions} />
            </div>
          </div>
        </section>

        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm flex flex-col justify-between h-full min-h-[440px]">
          <div>
            <h3 className="text-sm font-bold uppercase tracking-[0.2em] text-slate-400 dark:text-slate-500">Distribusi Beban</h3>
            <p className="text-xs text-slate-400 dark:text-slate-500 mt-0.5">Perbandingan konsumsi WBP vs LWBP.</p>
          </div>
          <div className="my-auto py-4 flex justify-center">
            {isPlnSummaryInitialLoading ? (
              <div className="h-[150px] w-[150px] rounded-full border-[18px] border-blue-500/20 dark:border-blue-400/20 animate-pulse flex items-center justify-center">
                <div className="h-4 w-16 bg-slate-200 dark:bg-slate-700 rounded animate-pulse" />
              </div>
            ) : (
              <DonutChart 
                segments={donutSegments} 
                size={150} 
                thickness={18} 
                centerLabel={donutSegments[0]?.value > 0 ? `WBP ${donutSegments[0].value}%` : `LWBP 100%`} 
              />
            )}
          </div>
          <div className="space-y-2 mt-auto">
            {donutSegments.map((item) => (
              <div key={item.label} className="flex items-center justify-between text-xs border-b border-slate-100 dark:border-slate-800/60 pb-1.5 last:border-0 last:pb-0">
                <span className="flex items-center gap-2 text-slate-600 dark:text-slate-300 font-medium">
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: item.color }} />
                  {item.label}
                </span>
                {isPlnSummaryInitialLoading ? (
                  <span className="inline-block h-3.5 w-10 bg-slate-200 dark:bg-slate-700 rounded animate-pulse" />
                ) : (
                  <span className="font-bold text-slate-800 dark:text-white font-mono">{item.value}%</span>
                )}
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* ═══════════ SECTION D: SOLAR PANEL ═══════════ */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <div className="flex items-center gap-2">
            <h3 className="text-xs font-bold uppercase tracking-[0.2em] text-emerald-500">Solar Panel (PLTS)</h3>
          </div>
          <span className={`text-[10px] font-extrabold font-mono uppercase px-2.5 py-0.5 rounded-full ${
            isLiveLoading || isSolarInitialLoading
              ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 animate-pulse"
              : isSolarOffline
              ? "bg-amber-500/10 text-amber-500 border border-amber-500/20"
              : "bg-emerald-500/10 text-emerald-500 border border-emerald-500/20"
          }`}>
            {isLiveLoading || isSolarInitialLoading ? (
              <span className="inline-flex items-center">POLLING<WaveDots /></span>
            ) : isSolarOffline ? (
              "GAGAL POLLING API"
            ) : (
              "ONLINE"
            )}
          </span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5 items-stretch">
          {/* Estimasi Biaya PV */}
          <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 dark:bg-amber-950/30 p-4 hover:border-amber-400 transition h-full flex flex-col justify-between min-h-[116px]">
            <div className="flex items-center justify-between min-h-[24px]">
              <span className="text-[10px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400">Estimasi Biaya PV</span>
              <div className="h-6 w-6 rounded bg-amber-500/10 flex items-center justify-center text-amber-500"><IconMoney /></div>
            </div>
            <div className="mt-2 text-lg font-extrabold text-slate-800 dark:text-white font-mono leading-tight">
              {isSolarInitialLoading ? (
                <div className="h-6 w-36 bg-amber-500/20 dark:bg-amber-400/20 rounded-lg animate-pulse" />
              ) : (
                formatCurrency(solarFilteredMetrics.pvCost)
              )}
            </div>
            <div className="mt-1 text-[10px] font-semibold text-amber-600 dark:text-amber-400 truncate" title={`${formatNumber(solarFilteredMetrics.totalKwh)} kWh (${solarFilteredMetrics.periodLabel})`}>
              {isSolarInitialLoading ? (
                <div className="h-3 w-28 bg-amber-500/15 dark:bg-amber-400/20 rounded animate-pulse" />
              ) : (
                `${formatNumber(solarFilteredMetrics.totalKwh)} kWh (${solarFilteredMetrics.periodLabel})`
              )}
            </div>
          </div>

          {/* POI-1 */}
          <div className={`rounded-xl border p-4 hover:border-blue-400 transition h-full flex flex-col justify-between min-h-[116px] ${
            isLiveLoading
              ? "border-blue-500/20 bg-blue-500/5 dark:bg-blue-950/30"
              : isPoi1Offline
              ? "border-amber-500/20 bg-amber-500/5 dark:bg-amber-950/30"
              : solarLive?.poi1?.status === false
              ? "border-rose-500/20 bg-rose-500/5 dark:bg-rose-950/30"
              : "border-blue-500/20 bg-blue-500/5 dark:bg-blue-950/30"
          }`}>
            <div className="flex items-center justify-between min-h-[24px]">
              <span className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded border ${
                isLiveLoading
                  ? "text-blue-500 bg-blue-500/10 border-blue-500/20"
                  : isPoi1Offline
                  ? "text-amber-500 bg-amber-500/10 border-amber-500/20"
                  : solarLive?.poi1?.status === false
                  ? "text-rose-500 bg-rose-500/10 border-rose-500/20"
                  : "text-blue-500 bg-blue-500/10 border-blue-500/20"
              }`}>
                {isLiveLoading ? "POI-1" : isPoi1Offline ? "POI-1 (GAGAL POLLING API)" : solarLive?.poi1?.status === false ? "POI-1 (TIDAK AKTIF)" : "POI-1"}
              </span>
              <span className={`h-2 w-2 rounded-full ${
                isLiveLoading
                  ? "bg-blue-400 animate-pulse"
                  : isPoi1Offline
                  ? "bg-amber-500"
                  : solarLive?.poi1?.status === false
                  ? "bg-rose-500"
                  : "bg-emerald-500 animate-pulse"
              }`} />
            </div>
            <div className="mt-2 text-lg font-extrabold text-slate-800 dark:text-white font-mono leading-tight">
              {isSolarInitialLoading ? (
                <div className="h-6 w-32 bg-blue-500/20 dark:bg-blue-400/20 rounded-lg animate-pulse" />
              ) : (
                `${formatNumber(solarFilteredMetrics.poi1Kwh)} kWh`
              )}
            </div>
            <div className="mt-1 text-[10px] font-semibold text-slate-500 dark:text-slate-400 truncate" title={
              isLiveLoading || isSolarInitialLoading
                ? "Memuat data POI-1"
                : isPoi1Offline
                ? "Status: GAGAL POLLING API"
                : solarLive?.poi1?.status === false
                ? "Status: TIDAK AKTIF"
                : `${solarFilteredMetrics.periodLabel}${solarLive?.poi1?.voltAb ? ` • ${solarLive.poi1.voltAb.toFixed(1)} V` : ""}`
            }>
              {isLiveLoading || isSolarInitialLoading ? (
                <div className="h-3 w-28 bg-blue-500/15 dark:bg-blue-400/20 rounded animate-pulse" />
              ) : isPoi1Offline
                ? "Status: GAGAL POLLING API"
                : solarLive?.poi1?.status === false
                ? "Status: TIDAK AKTIF"
                : `${solarFilteredMetrics.periodLabel}${solarLive?.poi1?.voltAb ? ` • ${solarLive.poi1.voltAb.toFixed(1)} V` : ""}`}
            </div>
          </div>

          {/* Peak Demand (POI-1) */}
          <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 dark:bg-amber-950/30 p-4 hover:border-amber-400 transition h-full flex flex-col justify-between min-h-[116px]">
            <div className="flex items-center justify-between min-h-[24px]">
              <span className="text-[10px] font-bold uppercase tracking-wider text-amber-500 px-2 py-0.5 rounded bg-amber-500/10 border border-amber-500/20">Peak Demand (POI-1)</span>
              <span className="h-2 w-2 rounded-full bg-amber-500 animate-pulse" title="Live Streaming" />
            </div>
            <div className="mt-2 text-lg font-extrabold text-slate-800 dark:text-white font-mono leading-tight">
              {(() => {
                const pltsRaw = apiLiveData["electric_plts"] || apiLiveData[DEFAULT_PLTS_API_URL] || apiLiveData["http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_plts"] || apiLiveData["http://10.3.161.3:8088/system/webdev/Utility_Dashboard/electric_plts"];
                const rawPeak = pltsRaw?.POI_1?.Peak_Demand_ScaleKw_POI_1 ?? pltsRaw?.POI_1?.Peak_Demand_ScaleKW_POI_1 ?? pltsLive?.poi1?.peak_demand;
                const hasLiveRaw = rawPeak !== undefined && rawPeak !== null && !isNaN(Number(rawPeak)) && Number(rawPeak) > 0;
                if (!hasLiveRaw && (isLiveLoading || isSolarInitialLoading)) {
                  return <div className="h-6 w-24 bg-amber-500/20 dark:bg-amber-400/20 rounded-lg animate-pulse" />;
                }
                const val = (rawPeak !== undefined && rawPeak !== null && !isNaN(Number(rawPeak)))
                  ? Number(rawPeak)
                  : (solarLive?.poi1?.peakDemand ?? solarFilteredMetrics.poi1PeakDemand ?? 0);
                return `${formatNumber(val)} kW`;
              })()}
            </div>
            <div className="mt-1 flex items-center justify-between text-[10px] text-slate-400">
              <span className="truncate">Puncak daya inverter POI-1</span>
            </div>
          </div>

          {/* POI-2 */}
          <div className={`rounded-xl border p-4 hover:border-cyan-400 transition h-full flex flex-col justify-between min-h-[116px] ${
            isLiveLoading
              ? "border-cyan-500/20 bg-cyan-500/5 dark:bg-cyan-950/30"
              : isPoi2Offline
              ? "border-amber-500/20 bg-amber-500/5 dark:bg-amber-950/30"
              : solarLive?.poi2?.status === false
              ? "border-rose-500/20 bg-rose-500/5 dark:bg-rose-950/30"
              : "border-cyan-500/20 bg-cyan-500/5 dark:bg-cyan-950/30"
          }`}>
            <div className="flex items-center justify-between min-h-[24px]">
              <span className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded border ${
                isLiveLoading
                  ? "text-cyan-500 bg-cyan-500/10 border-cyan-500/20"
                  : isPoi2Offline
                  ? "text-amber-500 bg-amber-500/10 border-amber-500/20"
                  : solarLive?.poi2?.status === false
                  ? "text-rose-500 bg-rose-500/10 border-rose-500/20"
                  : "text-cyan-500 bg-cyan-500/10 border-cyan-500/20"
              }`}>
                {isLiveLoading ? "POI-2" : isPoi2Offline ? "POI-2 (GAGAL POLLING API)" : solarLive?.poi2?.status === false ? "POI-2 (TIDAK AKTIF)" : "POI-2"}
              </span>
              <span className={`h-2 w-2 rounded-full ${
                isLiveLoading
                  ? "bg-cyan-400 animate-pulse"
                  : isPoi2Offline
                  ? "bg-amber-500"
                  : solarLive?.poi2?.status === false
                  ? "bg-rose-500"
                  : "bg-emerald-500 animate-pulse"
              }`} />
            </div>
            <div className="mt-2 text-lg font-extrabold text-slate-800 dark:text-white font-mono leading-tight">
              {isSolarInitialLoading ? (
                <div className="h-6 w-32 bg-cyan-500/20 dark:bg-cyan-400/20 rounded-lg animate-pulse" />
              ) : (
                `${formatNumber(solarFilteredMetrics.poi2Kwh)} kWh`
              )}
            </div>
            <div className="mt-1 text-[10px] font-semibold text-slate-500 dark:text-slate-400 truncate" title={
              isLiveLoading || isSolarInitialLoading
                ? "Memuat data POI-2"
                : isPoi2Offline
                ? "Status: GAGAL POLLING API"
                : solarLive?.poi2?.status === false
                ? "Status: TIDAK AKTIF"
                : `${solarFilteredMetrics.periodLabel}${solarLive?.poi2?.voltAb ? ` • ${solarLive.poi2.voltAb.toFixed(1)} V` : ""}`
            }>
              {isLiveLoading || isSolarInitialLoading ? (
                <div className="h-3 w-28 bg-cyan-500/15 dark:bg-cyan-400/20 rounded animate-pulse" />
              ) : isPoi2Offline
                ? "Status: GAGAL POLLING API"
                : solarLive?.poi2?.status === false
                ? "Status: TIDAK AKTIF"
                : `${solarFilteredMetrics.periodLabel}${solarLive?.poi2?.voltAb ? ` • ${solarLive.poi2.voltAb.toFixed(1)} V` : ""}`}
            </div>
          </div>

          {/* Peak Demand (POI-2) */}
          <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 dark:bg-amber-950/30 p-4 hover:border-amber-400 transition h-full flex flex-col justify-between min-h-[116px]">
            <div className="flex items-center justify-between min-h-[24px]">
              <span className="text-[10px] font-bold uppercase tracking-wider text-amber-500 px-2 py-0.5 rounded bg-amber-500/10 border border-amber-500/20">Peak Demand (POI-2)</span>
              <span className="h-2 w-2 rounded-full bg-amber-500 animate-pulse" title="Live Streaming" />
            </div>
            <div className="mt-2 text-lg font-extrabold text-slate-800 dark:text-white font-mono leading-tight">
              {(() => {
                const pltsRaw = apiLiveData["electric_plts"] || apiLiveData[DEFAULT_PLTS_API_URL] || apiLiveData["http://10.3.164.3:8088/system/webdev/Utility_Dashboard/electric_plts"] || apiLiveData["http://10.3.161.3:8088/system/webdev/Utility_Dashboard/electric_plts"];
                const rawPeak = pltsRaw?.POI_2?.Peak_Demand_ScaleKw_POI_2 ?? pltsRaw?.POI_2?.Peak_Demand_ScaleKW_POI_2 ?? pltsLive?.poi2?.peak_demand;
                const hasLiveRaw = rawPeak !== undefined && rawPeak !== null && !isNaN(Number(rawPeak)) && Number(rawPeak) > 0;
                if (!hasLiveRaw && (isLiveLoading || isSolarInitialLoading)) {
                  return <div className="h-6 w-24 bg-amber-500/20 dark:bg-amber-400/20 rounded-lg animate-pulse" />;
                }
                const val = (rawPeak !== undefined && rawPeak !== null && !isNaN(Number(rawPeak)))
                  ? Number(rawPeak)
                  : (solarLive?.poi2?.peakDemand ?? solarFilteredMetrics.poi2PeakDemand ?? 0);
                return `${formatNumber(val)} kW`;
              })()}
            </div>
            <div className="mt-1 flex items-center justify-between text-[10px] text-slate-400">
              <span className="truncate">Puncak daya inverter POI-2</span>
            </div>
          </div>
        </div>
      </div>

      {/* ═══════════ SECTION E: SOLAR PANEL CHART + DONUT ═══════════ */}
      <div className="grid gap-6 lg:grid-cols-[2fr_1fr] items-stretch">
        <section className={`rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm flex flex-col justify-between h-full min-h-[440px] transition-opacity duration-150 ${isSolarFilterPending ? "opacity-75" : "opacity-100"}`}>
          <div className="flex flex-col gap-3 mb-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-bold uppercase tracking-[0.2em] text-[#1f6fb5] dark:text-sky-400">Trend Produksi Solar Panel (PLTS)</h3>
                  {(isSolarFilterPending || isSolarInitialLoading) && (
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-cyan-600 dark:text-cyan-400 bg-cyan-500/10 border border-cyan-500/20 px-2 py-0.5 rounded-lg animate-pulse">
                      <span className="h-1.5 w-1.5 rounded-full bg-cyan-500 animate-ping" />
                      <span className="inline-flex items-center">Memuat<WaveDots /></span>
                    </span>
                  )}
                  {solarHeaderWeatherBadge && (() => {
                    const meta = getPltsWeatherMeta(solarHeaderWeatherBadge.weatherKey);
                    return (
                      <span
                        title={solarHeaderWeatherBadge.tooltip}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-[11px] font-bold ${meta.pillClass}`}
                      >
                        <PltsWeatherSvgIcon weatherKey={solarHeaderWeatherBadge.weatherKey} className="w-3.5 h-3.5 shrink-0" />
                        <span className="opacity-75">{solarHeaderWeatherBadge.prefix}:</span>
                        <span>{solarHeaderWeatherBadge.label}</span>
                        {solarHeaderWeatherBadge.temperatureC !== null && (
                          <span className="font-mono">{solarHeaderWeatherBadge.temperatureC.toLocaleString("id-ID", { maximumFractionDigits: 1 })}°C</span>
                        )}
                        {"precipitationMm" in solarHeaderWeatherBadge &&
                          isPltsRainWeatherKey(solarHeaderWeatherBadge.weatherKey) &&
                          solarHeaderWeatherBadge.precipitationMm !== null &&
                          solarHeaderWeatherBadge.precipitationMm !== undefined &&
                          solarHeaderWeatherBadge.precipitationMm >= 0.8 && (
                            <span className="font-mono opacity-90">
                              • {solarHeaderWeatherBadge.precipitationMm.toLocaleString("id-ID", { maximumFractionDigits: 1 })}{" "}
                              {solarHeaderWeatherBadge.prefix === "Saat Ini" ? "mm/jam" : "mm"}
                            </span>
                          )}
                        {solarHeaderWeatherBadge.radiationWm2 !== null && solarHeaderWeatherBadge.radiationWm2 > 0 && (
                          <span className="hidden sm:inline font-mono opacity-80">• {Math.round(solarHeaderWeatherBadge.radiationWm2)} W/m²</span>
                        )}
                      </span>
                    );
                  })()}
                </div>
              </div>
              {/* Checklist options: POI-1, POI-2 */}
              <div className="flex items-center gap-1.5 bg-slate-50 dark:bg-slate-800/60 p-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs">
                <label className="flex items-center gap-1.5 px-2 py-1 rounded cursor-pointer select-none font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-200/50 dark:hover:bg-slate-700/50 transition">
                  <input
                    type="checkbox"
                    checked={solarShowPoi1}
                    onChange={(e) => {
                      if (!e.target.checked && !solarShowPoi2) return;
                      setSolarShowPoi1(e.target.checked);
                    }}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 h-3.5 w-3.5 cursor-pointer accent-blue-600"
                  />
                  <span className="flex items-center gap-1">
                    <span className="h-2 w-2 rounded-full bg-blue-500" />
                    POI-1
                  </span>
                </label>
                <label className="flex items-center gap-1.5 px-2 py-1 rounded cursor-pointer select-none font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-200/50 dark:hover:bg-slate-700/50 transition">
                  <input
                    type="checkbox"
                    checked={solarShowPoi2}
                    onChange={(e) => {
                      if (!e.target.checked && !solarShowPoi1) return;
                      setSolarShowPoi2(e.target.checked);
                    }}
                    className="rounded border-slate-300 text-cyan-600 focus:ring-cyan-500 h-3.5 w-3.5 cursor-pointer accent-cyan-600"
                  />
                  <span className="flex items-center gap-1">
                    <span className="h-2 w-2 rounded-full bg-cyan-500" />
                    POI-2
                  </span>
                </label>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-start sm:justify-end gap-2">
              {/* Year / Month / Date Pickers */}
              {(solarRange === "ytd" || solarRange === "day" || solarRange === "month") && (
                <select
                  value={solarSelectedYear}
                  onChange={(e) => {
                    const yr = Number(e.target.value);
                    setSolarSelectedYear(yr);
                    setSelectedYear(yr);
                  }}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-bold text-slate-600 dark:text-slate-300 focus:outline-none focus:ring-2 focus:ring-cyan-500 cursor-pointer transition"
                >
                  {AVAILABLE_YEARS.map((yr) => <option key={yr} value={yr}>{yr}</option>)}
                </select>
              )}
              {solarRange === "hour" && (
                <input
                  type="date"
                  value={solarStartDate}
                  onChange={(e) => {
                    setSolarStartDate(e.target.value);
                    setChartStartDate(e.target.value);
                    setSolarEndDate(e.target.value);
                    setChartEndDate(e.target.value);
                  }}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-bold text-slate-600 dark:text-slate-300 focus:outline-none focus:ring-2 focus:ring-cyan-500 cursor-pointer transition"
                />
              )}
              {solarRange === "day" && (
                <select
                  value={solarSelectedMonth}
                  onChange={(e) => {
                    const mo = Number(e.target.value);
                    setSolarSelectedMonth(mo);
                    setSelectedMonth(mo);
                  }}
                  className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-bold text-slate-600 dark:text-slate-300 focus:outline-none focus:ring-2 focus:ring-cyan-500 cursor-pointer transition"
                >
                  {MONTH_NAMES_ID.map((name, idx) => <option key={idx} value={idx}>{name}</option>)}
                </select>
              )}
              {solarRange === "custom" && (
                <div className="flex items-center gap-2">
                  <input
                    type="date"
                    value={solarStartDate}
                    onChange={(e) => {
                      setSolarStartDate(e.target.value);
                      setChartStartDate(e.target.value);
                    }}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-bold text-slate-600 dark:text-slate-300 focus:outline-none focus:ring-2 focus:ring-cyan-500 cursor-pointer transition"
                  />
                  <span className="text-xs font-bold text-slate-400">s/d</span>
                  <input
                    type="date"
                    value={solarEndDate}
                    onChange={(e) => {
                      setSolarEndDate(e.target.value);
                      setChartEndDate(e.target.value);
                    }}
                    className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 px-3 py-1.5 text-xs font-bold text-slate-600 dark:text-slate-300 focus:outline-none focus:ring-2 focus:ring-cyan-500 cursor-pointer transition"
                  />
                </div>
              )}

              {/* Range Buttons */}
              <div className="flex items-center gap-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 p-0.5 text-xs">
                {ranges.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setSolarRange(item.id);
                      setRange(item.id);
                    }}
                    className={`rounded-md px-3 py-1.5 font-bold transition-all ${
                      solarRange === item.id
                        ? "bg-cyan-500 text-white shadow-sm"
                        : "text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="bg-slate-50 dark:bg-slate-950/40 rounded-xl p-4 border border-slate-100 dark:border-slate-800/80 flex-1 min-h-[290px] flex flex-col justify-between gap-2">
            <div className="h-[290px] w-full">
              <Bar data={solarBarData} options={solarBarOptions} plugins={[pltsDistributedBarsPlugin, pltsWeatherIconsPlugin]} />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-400 dark:text-slate-500 pt-1 border-t border-slate-200/60 dark:border-slate-800/60">
              <span>
                Lokasi Cuaca: <strong className="text-slate-600 dark:text-slate-300">Sidomukti, Kec. Pandaan, Pasuruan</strong> (Jl. Stadion / Jl. Sidomukti No. 1)
              </span>
              {hasSolarDistributedDays && (
                <span
                  title="Bar berpola garis diagonal menandakan hasil bagi rata dari akumulasi lonjakan setelah koneksi pembacaan sempat terputus"
                  className="inline-flex items-center gap-1.5 text-sky-700 dark:text-sky-300 font-semibold"
                >
                  <span
                    className="inline-block w-3.5 h-2.5 rounded-[3px] border border-sky-500/60 shrink-0"
                    style={{
                      background:
                        "repeating-linear-gradient(-45deg, rgba(6,182,212,0.85) 0 2px, rgba(255,255,255,0.85) 2px 4px)"
                    }}
                  />
                  <span><strong>≈ Rata</strong> = dibagi rata dari lonjakan pasca-disconnect</span>
                </span>
              )}
            </div>
          </div>
        </section>

        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm flex flex-col justify-between h-full min-h-[440px]">
          <div>
            <h3 className="text-sm font-bold uppercase tracking-[0.2em] text-[#1f6fb5] dark:text-sky-400">Distribusi Beban PLTS</h3>
            <p className="text-xs text-slate-400 dark:text-slate-500 mt-0.5">Perbandingan produksi POI-1 vs POI-2.</p>
          </div>
          {(() => {
            const totP1 = solarShowPoi1 ? (solarPoi1Values as number[]).reduce((a: number, b: number) => a + (b || 0), 0) : 0;
            const totP2 = solarShowPoi2 ? (solarPoi2Values as number[]).reduce((a: number, b: number) => a + (b || 0), 0) : 0;
            const total = totP1 + totP2;
            const p1Pct = total > 0 && solarShowPoi1 ? Number(((totP1 / total) * 100).toFixed(1)) : (solarShowPoi1 && !solarShowPoi2 ? 100 : 0);
            const p2Pct = total > 0 && solarShowPoi2 ? Number(((totP2 / total) * 100).toFixed(1)) : (solarShowPoi2 && !solarShowPoi1 ? 100 : 0);

            const segments = [];
            if (solarShowPoi1 && (p1Pct > 0 || !solarShowPoi2)) {
              segments.push({ label: "POI-1", value: p1Pct, color: "#3b82f6" });
            }
            if (solarShowPoi2 && (p2Pct > 0 || !solarShowPoi1)) {
              segments.push({ label: "POI-2", value: p2Pct, color: "#06b6d4" });
            }
            if (segments.length === 0) {
              segments.push({ label: "Tidak Ada Data", value: 100, color: "#94a3b8" });
            }

            const centerLabel = (solarShowPoi1 && solarShowPoi2)
              ? (total > 0 ? `${p1Pct}% : ${p2Pct}%` : "0% : 0%")
              : solarShowPoi1
              ? `POI-1 ${p1Pct}%`
              : `POI-2 ${p2Pct}%`;

            return (
              <>
                <div className="my-auto py-4 flex justify-center">
                  {isSolarInitialLoading ? (
                    <div className="h-[150px] w-[150px] rounded-full border-[18px] border-cyan-500/20 dark:border-cyan-400/20 animate-pulse flex items-center justify-center">
                      <div className="h-4 w-16 bg-slate-200 dark:bg-slate-700 rounded animate-pulse" />
                    </div>
                  ) : (
                    <DonutChart 
                      segments={segments} 
                      size={150} 
                      thickness={18} 
                      centerLabel={centerLabel} 
                      centerLabelSize="text-[11px]" 
                    />
                  )}
                </div>
                <div className="space-y-2 mt-auto">
                  {solarShowPoi1 && (
                    <div className="flex items-center justify-between text-xs border-b border-slate-100 dark:border-slate-800/60 pb-1.5">
                      <span className="flex items-center gap-2 text-slate-600 dark:text-slate-300 font-medium">
                        <span className="h-2 w-2 rounded-full bg-blue-500" />POI-1
                      </span>
                      <span className="font-bold text-slate-800 dark:text-white font-mono text-[11px]">
                        {isLiveLoading || isSolarInitialLoading ? (
                          <span className="inline-block h-3.5 w-24 bg-blue-500/20 dark:bg-blue-400/20 rounded animate-pulse align-middle" />
                        ) : isPoi1Offline ? (
                          <span className="text-amber-500">Gagal Polling API</span>
                        ) : solarLive?.poi1?.status === false ? (
                          <span className="text-rose-500">TIDAK AKTIF</span>
                        ) : (
                          `${p1Pct}% (${formatNumber(totP1)} kWh)`
                        )}
                      </span>
                    </div>
                  )}
                  {solarShowPoi2 && (
                    <div className="flex items-center justify-between text-xs">
                      <span className="flex items-center gap-2 text-slate-600 dark:text-slate-300 font-medium">
                        <span className="h-2 w-2 rounded-full bg-cyan-500" />POI-2
                      </span>
                      <span className="font-bold text-slate-800 dark:text-white font-mono text-[11px]">
                        {isLiveLoading || isSolarInitialLoading ? (
                          <span className="inline-block h-3.5 w-24 bg-cyan-500/20 dark:bg-cyan-400/20 rounded animate-pulse align-middle" />
                        ) : isPoi2Offline ? (
                          <span className="text-amber-500">Gagal Polling API</span>
                        ) : solarLive?.poi2?.status === false ? (
                          <span className="text-rose-500">TIDAK AKTIF</span>
                        ) : (
                          `${p2Pct}% (${formatNumber(totP2)} kWh)`
                        )}
                      </span>
                    </div>
                  )}
                </div>
              </>
            );
          })()}
        </section>
      </div>

      {/* ═══════════ SECTION F: INCOMING CUBICLE ═══════════ */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-sm space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <h3 className="text-sm font-bold text-slate-700 dark:text-white">
              Dashboard <span className="text-slate-400 dark:text-slate-500">|</span> <span className="text-blue-500">Home</span> <span className="text-slate-400 dark:text-slate-500">›</span> Monthly Consumption
            </h3>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {cubicleLoading && !isLiveLoading && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-bold bg-sky-500/10 text-sky-600 dark:text-sky-400 border border-sky-500/20 animate-pulse">
                <span className="h-1.5 w-1.5 rounded-full bg-sky-500 animate-ping" />
                <span className="inline-flex items-center">Memuat<WaveDots /></span>
              </span>
            )}
            {(() => {
              if (isLiveLoading) {
                return (
                  <span className="px-2.5 py-1 rounded-md text-[11px] font-extrabold font-mono uppercase border bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-500/20 animate-pulse">
                    <span className="inline-flex items-center">POLLING<WaveDots /></span>
                  </span>
                );
              }
              let isOnline = true;
              let isGagalPolling = false;
              if (cubicleSelector === "pln") {
                isOnline = !isPlnOffline;
                isGagalPolling = isPlnOffline;
              } else if (cubicleSelector === "wf1") {
                isOnline = !isFact1Offline;
                isGagalPolling = isFact1Offline;
              } else if (cubicleSelector === "wf2") {
                isOnline = !isFact2Offline;
                isGagalPolling = isFact2Offline;
              } else if (cubicleSelector === "poi1") {
                isOnline = !isPoi1Offline && solarLive?.poi1?.status !== false;
                isGagalPolling = isPoi1Offline;
              } else if (cubicleSelector === "poi2") {
                isOnline = !isPoi2Offline && solarLive?.poi2?.status !== false;
                isGagalPolling = isPoi2Offline;
              } else if (cubicleSelector === "all") {
                isOnline = !isPlnOffline || !isSolarOffline;
                isGagalPolling = isPlnOffline && isSolarOffline;
              }
              return (
                <span className={`px-2.5 py-1 rounded-md text-xs font-black uppercase border ${
                  isGagalPolling
                    ? "bg-amber-500/10 text-amber-500 border-amber-500/20"
                    : isOnline
                    ? "bg-emerald-500/10 text-emerald-500 border-emerald-500/20"
                    : "bg-rose-500/10 text-rose-500 border-rose-500/20"
                }`}>
                  {isGagalPolling ? "GAGAL POLLING API" : isOnline ? "ON" : "TIDAK AKTIF"}
                </span>
              );
            })()}
          </div>
        </div>

        {/* Monthly Filters Bar: Pilihan Beban, Bulan Utama & Bulan Pembanding */}
        <div className="bg-slate-50 dark:bg-slate-950/70 p-3 sm:p-4 rounded-xl border border-slate-200 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
          {/* Sisi Kiri: Selector Beban */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Sumber Beban:
            </span>
            <select
              value={cubicleSelector}
              onChange={(e) => setCubicleSelector(e.target.value as any)}
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-sky-500 cursor-pointer shadow-sm"
            >
              <option value="all">All (PLN + Total POI-1 & POI-2)</option>
              <option value="pln">Incoming PLN Grid</option>
              <option value="wf1">Incoming Feeder WF1</option>
              <option value="wf2">Incoming Feeder WF2</option>
              <option value="poi1">Solar PV POI-1</option>
              <option value="poi2">Solar PV POI-2</option>
            </select>
          </div>

          {/* Sisi Kanan: Filter Bulan Utama & Pembanding */}
          <div className="flex flex-wrap items-center gap-3">
            {/* Bulan Utama */}
            <div className="flex items-center gap-1.5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700/80 px-2.5 py-1 rounded-lg shadow-sm">
              <span className="text-xs font-bold text-sky-600 dark:text-sky-400 flex items-center gap-1">
                <span>📅</span> Bulan Utama:
              </span>
              <select
                value={monthlyPrimaryMonth}
                onChange={(e) => setMonthlyPrimaryMonth(Number(e.target.value))}
                className="bg-transparent text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer outline-none"
              >
                {MONTH_NAMES_ID.map((name, idx) => (
                  <option key={idx} value={idx} className="bg-white dark:bg-slate-800 text-slate-800 dark:text-white">
                    {name}
                  </option>
                ))}
              </select>
              <select
                value={monthlyPrimaryYear}
                onChange={(e) => setMonthlyPrimaryYear(Number(e.target.value))}
                className="bg-transparent text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer outline-none border-l border-slate-200 dark:border-slate-700 pl-1.5 ml-1"
              >
                {[2024, 2025, 2026, 2027].map((yr) => (
                  <option key={yr} value={yr} className="bg-white dark:bg-slate-800 text-slate-800 dark:text-white">
                    {yr}
                  </option>
                ))}
              </select>
            </div>

            {/* Separator */}
            <div className="h-5 w-px bg-slate-300 dark:bg-slate-700 hidden sm:block" />

            {/* Bulan Pembanding (Single Checkbox Toggle) */}
            <div className="flex items-center gap-2">
              <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={monthlyCompareEnabled}
                  onChange={(e) => setMonthlyCompareEnabled(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 h-3.5 w-3.5 cursor-pointer accent-blue-600"
                />
                <span>Bulan Pembanding</span>
              </label>

              {monthlyCompareEnabled && (
                <div className="flex items-center gap-1.5 bg-amber-500/10 border border-amber-500/20 px-2 py-1 rounded-lg">
                  <select
                    value={monthlyCompareMonth}
                    onChange={(e) => setMonthlyCompareMonth(Number(e.target.value))}
                    className="bg-transparent text-xs font-semibold text-amber-700 dark:text-amber-300 cursor-pointer outline-none"
                  >
                    {MONTH_NAMES_ID.map((name, idx) => (
                      <option key={idx} value={idx} className="bg-white dark:bg-slate-800 text-slate-800 dark:text-white">
                        {name}
                      </option>
                    ))}
                  </select>
                  <select
                    value={monthlyCompareYear}
                    onChange={(e) => setMonthlyCompareYear(Number(e.target.value))}
                    className="bg-transparent text-xs font-semibold text-amber-700 dark:text-amber-300 cursor-pointer outline-none border-l border-amber-500/20 pl-1.5 ml-1"
                  >
                    {[2024, 2025, 2026, 2027].map((yr) => (
                      <option key={yr} value={yr} className="bg-white dark:bg-slate-800 text-slate-800 dark:text-white">
                        {yr}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Monthly consumption summary cards */}
        {(() => {
          const mName = `${MONTH_NAMES_ID[monthlyPrimaryMonth]} ${monthlyPrimaryYear}`;
          const wf1Kwh = cubicleSelector === "wf1" ? monthlySelectedMetrics.totalKwh : 0;
          const wf1Cost = cubicleSelector === "wf1" ? monthlySelectedMetrics.plnCost : 0;

          const wf2Kwh = cubicleSelector === "wf2" ? monthlySelectedMetrics.totalKwh : 0;
          const wf2Cost = cubicleSelector === "wf2" ? monthlySelectedMetrics.plnCost : 0;

          const poi1Kwh = cubicleSelector === "poi1" ? monthlySelectedMetrics.totalKwh : monthlySelectedMetrics.poi1Kwh;
          const poi1Cost = poi1Kwh * monthlySelectedMetrics.effectivePvRate;
          const poi1Savings = poi1Kwh * (monthlySelectedMetrics.effectiveLwbpRate - monthlySelectedMetrics.effectivePvRate);

          const poi2Kwh = cubicleSelector === "poi2" ? monthlySelectedMetrics.totalKwh : monthlySelectedMetrics.poi2Kwh;
          const poi2Cost = poi2Kwh * monthlySelectedMetrics.effectivePvRate;
          const poi2Savings = poi2Kwh * (monthlySelectedMetrics.effectiveLwbpRate - monthlySelectedMetrics.effectivePvRate);

          const gridColsClass = cubicleSelector === "all"
            ? "sm:grid-cols-2 lg:grid-cols-4"
            : (cubicleSelector === "poi1" || cubicleSelector === "poi2")
            ? "sm:grid-cols-3"
            : "sm:grid-cols-2";

          return (
            <div className={`grid gap-3 ${gridColsClass}`}>
              {/* All (PLN + PV): 4 cards */}
              {cubicleSelector === "all" && (
                <>
                  <div className="rounded-xl border border-indigo-500/20 bg-indigo-500/5 dark:bg-indigo-950/30 p-4 hover:border-indigo-400 transition flex flex-col justify-between shadow-sm">
                    <div>
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                          kWh Total (PLN + PV)
                        </span>
                        <div className="h-6 w-6 rounded bg-indigo-500/10 flex items-center justify-center text-indigo-500">
                          <IconBolt />
                        </div>
                      </div>
                      <div className="mt-2 text-xl font-extrabold text-slate-800 dark:text-white font-mono leading-tight">
                        {isMonthlyCardLoading ? (
                          <div className="h-7 w-36 bg-indigo-500/20 dark:bg-indigo-400/20 rounded-lg animate-pulse" />
                        ) : (
                          <>
                            {formatNumber(monthlySelectedMetrics.totalKwh)} <span className="text-xs text-slate-400 font-sans font-semibold">kWh</span>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="mt-3 pt-2 border-t border-slate-100 dark:border-slate-800/60 text-[10px] text-slate-500 dark:text-slate-400 flex items-center justify-between">
                      <span>PLN: <strong className="text-slate-700 dark:text-slate-200 font-mono font-bold">
                        {isMonthlyCardLoading ? <span className="inline-block h-3 w-14 bg-indigo-500/15 dark:bg-indigo-400/20 rounded animate-pulse align-middle" /> : formatNumber(monthlySelectedMetrics.plnKwh)}
                      </strong></span>
                      <span>PV: <strong className="text-emerald-600 dark:text-emerald-400 font-mono font-bold">
                        {isMonthlyCardLoading ? <span className="inline-block h-3 w-14 bg-emerald-500/15 dark:bg-emerald-400/20 rounded animate-pulse align-middle" /> : formatNumber(monthlySelectedMetrics.totalPvKwh)}
                      </strong></span>
                    </div>
                  </div>

                  <div className="rounded-xl border border-blue-500/20 bg-blue-500/5 dark:bg-blue-950/30 p-4 hover:border-blue-400 transition flex flex-col justify-between shadow-sm">
                    <div>
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400">
                          Est Cost Total PLN
                        </span>
                        <div className="h-6 w-6 rounded bg-blue-500/10 flex items-center justify-center text-blue-500">
                          <IconMoney />
                        </div>
                      </div>
                      <div className="mt-2 text-xl font-extrabold text-slate-800 dark:text-white font-mono leading-tight">
                        {isMonthlyCardLoading ? (
                          <div className="h-7 w-40 bg-blue-500/20 dark:bg-blue-400/20 rounded-lg animate-pulse" />
                        ) : (
                          formatCurrency(monthlySelectedMetrics.plnCost)
                        )}
                      </div>
                    </div>
                    <div className="mt-3 pt-2 border-t border-slate-100 dark:border-slate-800/60 text-[10px] text-slate-500 dark:text-slate-400">
                      Beban Incoming PLN ({mName})
                    </div>
                  </div>

                  <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 dark:bg-amber-950/30 p-4 hover:border-amber-400 transition flex flex-col justify-between shadow-sm">
                    <div>
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400">
                          Est Cost Total PV
                        </span>
                        <div className="h-6 w-6 rounded bg-amber-500/10 flex items-center justify-center text-amber-500">
                          <IconMoney />
                        </div>
                      </div>
                      <div className="mt-2 text-xl font-extrabold text-slate-800 dark:text-white font-mono leading-tight">
                        {isMonthlyCardLoading ? (
                          <div className="h-7 w-36 bg-amber-500/20 dark:bg-amber-400/20 rounded-lg animate-pulse" />
                        ) : (
                          formatCurrency(monthlySelectedMetrics.pvCost)
                        )}
                      </div>
                    </div>
                    <div className="mt-3 pt-2 border-t border-slate-100 dark:border-slate-800/60 text-[10px] text-slate-500 dark:text-slate-400">
                      Tarif PV: Rp {monthlySelectedMetrics.effectivePvRate.toLocaleString("id-ID", { minimumFractionDigits: 0, maximumFractionDigits: 6 })}/kWh
                    </div>
                  </div>

                  <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 dark:bg-emerald-950/30 p-4 hover:border-emerald-400 transition flex flex-col justify-between shadow-sm">
                    <div>
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                          Est Saving
                        </span>
                        <div className="h-6 w-6 rounded bg-emerald-500/10 flex items-center justify-center text-emerald-500">
                          <IconMoney />
                        </div>
                      </div>
                      <div className="mt-2 text-xl font-extrabold text-emerald-600 dark:text-emerald-400 font-mono leading-tight">
                        {isMonthlyCardLoading ? (
                          <div className="h-7 w-36 bg-emerald-500/20 dark:bg-emerald-400/20 rounded-lg animate-pulse" />
                        ) : (
                          formatCurrency(monthlySelectedMetrics.savingsCost)
                        )}
                      </div>
                    </div>
                    <div className="mt-3 pt-2 border-t border-slate-100 dark:border-slate-800/60 text-[10px] text-slate-500 dark:text-slate-400">
                      Selisih PLN - Biaya PV ({mName})
                    </div>
                  </div>
                </>
              )}

              {/* PLN: 2 cards */}
              {cubicleSelector === "pln" && (
                <>
                  <div className="rounded-xl border border-indigo-500/20 bg-indigo-500/5 dark:bg-indigo-950/30 p-4 hover:border-indigo-400 transition flex flex-col justify-between shadow-sm">
                    <div>
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                          kWh Total PLN
                        </span>
                        <div className="h-6 w-6 rounded bg-indigo-500/10 flex items-center justify-center text-indigo-500">
                          <IconBolt />
                        </div>
                      </div>
                      <div className="mt-2 text-xl font-extrabold text-slate-800 dark:text-white font-mono leading-tight">
                        {isMonthlyCardLoading ? (
                          <div className="h-7 w-36 bg-indigo-500/20 dark:bg-indigo-400/20 rounded-lg animate-pulse" />
                        ) : (
                          <>
                            {formatNumber(monthlySelectedMetrics.totalKwh)} <span className="text-xs text-slate-400 font-sans font-semibold">kWh</span>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="mt-3 pt-2 border-t border-slate-100 dark:border-slate-800/60 text-[10px] text-slate-500 dark:text-slate-400">
                      Incoming PLN Grid ({mName})
                    </div>
                  </div>

                  <div className="rounded-xl border border-blue-500/20 bg-blue-500/5 dark:bg-blue-950/30 p-4 hover:border-blue-400 transition flex flex-col justify-between shadow-sm">
                    <div>
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400">
                          Est Cost Total PLN
                        </span>
                        <div className="h-6 w-6 rounded bg-blue-500/10 flex items-center justify-center text-blue-500">
                          <IconMoney />
                        </div>
                      </div>
                      <div className="mt-2 text-xl font-extrabold text-slate-800 dark:text-white font-mono leading-tight">
                        {isMonthlyCardLoading ? (
                          <div className="h-7 w-40 bg-blue-500/20 dark:bg-blue-400/20 rounded-lg animate-pulse" />
                        ) : (
                          formatCurrency(monthlySelectedMetrics.plnCost)
                        )}
                      </div>
                    </div>
                    <div className="mt-3 pt-2 border-t border-slate-100 dark:border-slate-800/60 text-[10px] text-slate-500 dark:text-slate-400">
                      Beban Incoming PLN ({mName})
                    </div>
                  </div>
                </>
              )}

              {/* WF1: 2 cards */}
              {cubicleSelector === "wf1" && (
                <>
                  <div className="rounded-xl border border-indigo-500/20 bg-indigo-500/5 dark:bg-indigo-950/30 p-4 hover:border-indigo-400 transition flex flex-col justify-between shadow-sm">
                    <div>
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                          kWh Total WF1
                        </span>
                        <div className="h-6 w-6 rounded bg-indigo-500/10 flex items-center justify-center text-indigo-500">
                          <IconBolt />
                        </div>
                      </div>
                      <div className="mt-2 text-xl font-extrabold text-slate-800 dark:text-white font-mono leading-tight">
                        {isMonthlyCardLoading ? (
                          <div className="h-7 w-36 bg-indigo-500/20 dark:bg-indigo-400/20 rounded-lg animate-pulse" />
                        ) : (
                          <>
                            {formatNumber(wf1Kwh)} <span className="text-xs text-slate-400 font-sans font-semibold">kWh</span>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="mt-3 pt-2 border-t border-slate-100 dark:border-slate-800/60 text-[10px] text-slate-500 dark:text-slate-400">
                      Incoming Feeder WF1 ({mName})
                    </div>
                  </div>

                  <div className="rounded-xl border border-blue-500/20 bg-blue-500/5 dark:bg-blue-950/30 p-4 hover:border-blue-400 transition flex flex-col justify-between shadow-sm">
                    <div>
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400">
                          Est Cost WF1
                        </span>
                        <div className="h-6 w-6 rounded bg-blue-500/10 flex items-center justify-center text-blue-500">
                          <IconMoney />
                        </div>
                      </div>
                      <div className="mt-2 text-xl font-extrabold text-slate-800 dark:text-white font-mono leading-tight">
                        {isMonthlyCardLoading ? (
                          <div className="h-7 w-40 bg-blue-500/20 dark:bg-blue-400/20 rounded-lg animate-pulse" />
                        ) : (
                          formatCurrency(wf1Cost)
                        )}
                      </div>
                    </div>
                    <div className="mt-3 pt-2 border-t border-slate-100 dark:border-slate-800/60 text-[10px] text-slate-500 dark:text-slate-400">
                      Estimasi biaya pemakaian WF1 ({mName})
                    </div>
                  </div>
                </>
              )}

              {/* WF2: 2 cards */}
              {cubicleSelector === "wf2" && (
                <>
                  <div className="rounded-xl border border-indigo-500/20 bg-indigo-500/5 dark:bg-indigo-950/30 p-4 hover:border-indigo-400 transition flex flex-col justify-between shadow-sm">
                    <div>
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                          kWh Total WF2
                        </span>
                        <div className="h-6 w-6 rounded bg-indigo-500/10 flex items-center justify-center text-indigo-500">
                          <IconBolt />
                        </div>
                      </div>
                      <div className="mt-2 text-xl font-extrabold text-slate-800 dark:text-white font-mono leading-tight">
                        {isMonthlyCardLoading ? (
                          <div className="h-7 w-36 bg-indigo-500/20 dark:bg-indigo-400/20 rounded-lg animate-pulse" />
                        ) : (
                          <>
                            {formatNumber(wf2Kwh)} <span className="text-xs text-slate-400 font-sans font-semibold">kWh</span>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="mt-3 pt-2 border-t border-slate-100 dark:border-slate-800/60 text-[10px] text-slate-500 dark:text-slate-400">
                      Incoming Feeder WF2 ({mName})
                    </div>
                  </div>

                  <div className="rounded-xl border border-blue-500/20 bg-blue-500/5 dark:bg-blue-950/30 p-4 hover:border-blue-400 transition flex flex-col justify-between shadow-sm">
                    <div>
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-blue-600 dark:text-blue-400">
                          Est Cost WF2
                        </span>
                        <div className="h-6 w-6 rounded bg-blue-500/10 flex items-center justify-center text-blue-500">
                          <IconMoney />
                        </div>
                      </div>
                      <div className="mt-2 text-xl font-extrabold text-slate-800 dark:text-white font-mono leading-tight">
                        {isMonthlyCardLoading ? (
                          <div className="h-7 w-40 bg-blue-500/20 dark:bg-blue-400/20 rounded-lg animate-pulse" />
                        ) : (
                          formatCurrency(wf2Cost)
                        )}
                      </div>
                    </div>
                    <div className="mt-3 pt-2 border-t border-slate-100 dark:border-slate-800/60 text-[10px] text-slate-500 dark:text-slate-400">
                      Estimasi biaya pemakaian WF2 ({mName})
                    </div>
                  </div>
                </>
              )}

              {/* POI-1: 3 cards */}
              {cubicleSelector === "poi1" && (
                <>
                  <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 dark:bg-amber-950/30 p-4 hover:border-amber-400 transition flex flex-col justify-between shadow-sm">
                    <div>
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400">
                          kWh Total POI-1
                        </span>
                        <div className="h-6 w-6 rounded bg-amber-500/10 flex items-center justify-center text-amber-500">
                          <IconSun />
                        </div>
                      </div>
                      <div className="mt-2 text-xl font-extrabold text-slate-800 dark:text-white font-mono leading-tight">
                        {isMonthlyCardLoading ? (
                          <div className="h-7 w-36 bg-amber-500/20 dark:bg-amber-400/20 rounded-lg animate-pulse" />
                        ) : (
                          <>
                            {formatNumber(poi1Kwh)} <span className="text-xs text-slate-400 font-sans font-semibold">kWh</span>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="mt-3 pt-2 border-t border-slate-100 dark:border-slate-800/60 text-[10px] text-slate-500 dark:text-slate-400">
                      Produksi Solar PV POI-1 ({mName})
                    </div>
                  </div>

                  <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 dark:bg-amber-950/30 p-4 hover:border-amber-400 transition flex flex-col justify-between shadow-sm">
                    <div>
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400">
                          Est Cost PV (POI-1)
                        </span>
                        <div className="h-6 w-6 rounded bg-amber-500/10 flex items-center justify-center text-amber-500">
                          <IconMoney />
                        </div>
                      </div>
                      <div className="mt-2 text-xl font-extrabold text-slate-800 dark:text-white font-mono leading-tight">
                        {isMonthlyCardLoading ? (
                          <div className="h-7 w-36 bg-amber-500/20 dark:bg-amber-400/20 rounded-lg animate-pulse" />
                        ) : (
                          formatCurrency(poi1Cost)
                        )}
                      </div>
                    </div>
                    <div className="mt-3 pt-2 border-t border-slate-100 dark:border-slate-800/60 text-[10px] text-slate-500 dark:text-slate-400">
                      Tarif PV: Rp {monthlySelectedMetrics.effectivePvRate.toLocaleString("id-ID", { minimumFractionDigits: 0, maximumFractionDigits: 6 })}/kWh
                    </div>
                  </div>

                  <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 dark:bg-emerald-950/30 p-4 hover:border-emerald-400 transition flex flex-col justify-between shadow-sm">
                    <div>
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                          Est Saving (POI-1)
                        </span>
                        <div className="h-6 w-6 rounded bg-emerald-500/10 flex items-center justify-center text-emerald-500">
                          <IconMoney />
                        </div>
                      </div>
                      <div className="mt-2 text-xl font-extrabold text-emerald-600 dark:text-emerald-400 font-mono leading-tight">
                        {isMonthlyCardLoading ? (
                          <div className="h-7 w-36 bg-emerald-500/20 dark:bg-emerald-400/20 rounded-lg animate-pulse" />
                        ) : (
                          formatCurrency(poi1Savings)
                        )}
                      </div>
                    </div>
                    <div className="mt-3 pt-2 border-t border-slate-100 dark:border-slate-800/60 text-[10px] text-slate-500 dark:text-slate-400">
                      Selisih PLN - Biaya PV ({mName})
                    </div>
                  </div>
                </>
              )}

              {/* POI-2: 3 cards */}
              {cubicleSelector === "poi2" && (
                <>
                  <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 dark:bg-amber-950/30 p-4 hover:border-amber-400 transition flex flex-col justify-between shadow-sm">
                    <div>
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400">
                          kWh Total POI-2
                        </span>
                        <div className="h-6 w-6 rounded bg-amber-500/10 flex items-center justify-center text-amber-500">
                          <IconSun />
                        </div>
                      </div>
                      <div className="mt-2 text-xl font-extrabold text-slate-800 dark:text-white font-mono leading-tight">
                        {isMonthlyCardLoading ? (
                          <div className="h-7 w-36 bg-amber-500/20 dark:bg-amber-400/20 rounded-lg animate-pulse" />
                        ) : (
                          <>
                            {formatNumber(poi2Kwh)} <span className="text-xs text-slate-400 font-sans font-semibold">kWh</span>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="mt-3 pt-2 border-t border-slate-100 dark:border-slate-800/60 text-[10px] text-slate-500 dark:text-slate-400">
                      Produksi Solar PV POI-2 ({mName})
                    </div>
                  </div>

                  <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 dark:bg-amber-950/30 p-4 hover:border-amber-400 transition flex flex-col justify-between shadow-sm">
                    <div>
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-amber-600 dark:text-amber-400">
                          Est Cost PV (POI-2)
                        </span>
                        <div className="h-6 w-6 rounded bg-amber-500/10 flex items-center justify-center text-amber-500">
                          <IconMoney />
                        </div>
                      </div>
                      <div className="mt-2 text-xl font-extrabold text-slate-800 dark:text-white font-mono leading-tight">
                        {isMonthlyCardLoading ? (
                          <div className="h-7 w-36 bg-amber-500/20 dark:bg-amber-400/20 rounded-lg animate-pulse" />
                        ) : (
                          formatCurrency(poi2Cost)
                        )}
                      </div>
                    </div>
                    <div className="mt-3 pt-2 border-t border-slate-100 dark:border-slate-800/60 text-[10px] text-slate-500 dark:text-slate-400">
                      Tarif PV: Rp {monthlySelectedMetrics.effectivePvRate.toLocaleString("id-ID", { minimumFractionDigits: 0, maximumFractionDigits: 6 })}/kWh
                    </div>
                  </div>

                  <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 dark:bg-emerald-950/30 p-4 hover:border-emerald-400 transition flex flex-col justify-between shadow-sm">
                    <div>
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                          Est Saving (POI-2)
                        </span>
                        <div className="h-6 w-6 rounded bg-emerald-500/10 flex items-center justify-center text-emerald-500">
                          <IconMoney />
                        </div>
                      </div>
                      <div className="mt-2 text-xl font-extrabold text-emerald-600 dark:text-emerald-400 font-mono leading-tight">
                        {isMonthlyCardLoading ? (
                          <div className="h-7 w-36 bg-emerald-500/20 dark:bg-emerald-400/20 rounded-lg animate-pulse" />
                        ) : (
                          formatCurrency(poi2Savings)
                        )}
                      </div>
                    </div>
                    <div className="mt-3 pt-2 border-t border-slate-100 dark:border-slate-800/60 text-[10px] text-slate-500 dark:text-slate-400">
                      Selisih PLN - Biaya PV ({mName})
                    </div>
                  </div>
                </>
              )}
            </div>
          );
        })()}

        {/* Cubicle monthly comparison chart */}
        <MonthlyComparisonChart
          title={`Konsumsi Bulanan — ${
            cubicleSelector === "all" ? "All (PLN + Total POI-1 & POI-2)" :
            cubicleSelector === "pln" ? "Incoming PLN Grid" :
            cubicleSelector === "wf1" ? "Incoming Cubicle WF1" :
            cubicleSelector === "wf2" ? "Incoming Cubicle WF2" :
            cubicleSelector === "poi1" ? "Solar PV POI-1" : "Solar PV POI-2"
          } — ${MONTH_NAMES_ID[monthlyPrimaryMonth]} ${monthlyPrimaryYear}${
            monthlyCompareEnabled ? ` (vs ${MONTH_NAMES_ID[monthlyCompareMonth]} ${monthlyCompareYear})` : ""
          }`}
          currentData={cubicleDailyData.currentData}
          previousData={cubicleDailyData.previousData}
          isDark={isDark}
          currMonthName={`${MONTH_NAMES_ID[monthlyPrimaryMonth]} ${monthlyPrimaryYear}`}
          prevMonthName={monthlyCompareEnabled ? `${MONTH_NAMES_ID[monthlyCompareMonth]} ${monthlyCompareYear}` : undefined}
          selectorType={cubicleSelector}
          currentBreakdown={cubicleDailyData.currentBreakdown}
          previousBreakdown={cubicleDailyData.previousBreakdown}
          solarRate={solarData?.summary?.solarRate || lwbpRate}
          pvRate={pvRate}
          showPreviousControlled={monthlyCompareEnabled}
          onToggleShowPrevious={setMonthlyCompareEnabled}
          isLoading={isMonthlyCardLoading}
        />
      </div>

      {/* Biggest Consumption, Utility Consumption & HVAC Consumption horizontal charts removed from Overview (covered by Realtime Consumption) */}

      {/* ═══════════ SECTION H: EQUIPMENT MONTHLY CHARTS ═══════════ */}
      {(() => {
        const equipNow = new Date();
        const equipCurrentMonthIdx = equipNow.getMonth();
        const equipCurrentYear = equipNow.getFullYear();

        return (
          <SectionHEquipment
            isDark={isDark}
            currentMonthIdx={equipCurrentMonthIdx}
            currentYear={equipCurrentYear}
            onBatchDataLoaded={handleEquipmentBatchLoaded}
          />
        );
      })()}

      {/* ═══════════ CONFIGURATION PANEL (API Sources) ═══════════ */}
      {canAccessConfig && showConfigPanel && typeof document !== "undefined" && createPortal(
        <div className="fixed inset-0 z-[9990] m-0 flex items-center justify-center bg-slate-950/60 backdrop-blur-md p-3 sm:p-6" onClick={() => setShowConfigPanel(false)}>
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl w-full max-w-3xl p-6 space-y-4 max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold uppercase tracking-wide text-slate-700 dark:text-white">Konfigurasi Electricity Dashboard</h3>
                <p className="text-xs text-slate-400 mt-0.5">Kelola API Sources dan Chart Data Sources untuk halaman Electricity.</p>
              </div>
              <button onClick={() => setShowConfigPanel(false)} className="text-slate-400 hover:text-slate-600 text-lg font-bold">✕</button>
            </div>

            {/* API Sources for Electricity */}
            <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">🔌 API Sources - General (Solar & Genset)</h4>
              <ApiSourcesPanel unitId="electricity" />
            </div>

            <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">🔌 API Sources - PLN Cubicle (PM8000)</h4>
              <ApiSourcesPanel unitId="Cubicle_PLN_PM8000" />
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Electricity Export Excel Modal */}
      <ErrorBoundary>
        <ElectricityExportModal
          isOpen={showExportModal}
          onClose={() => setShowExportModal(false)}
          isDark={isDark}
        />
      </ErrorBoundary>

      {/* Senior Unit Head Item Configuration Modal */}
      {isSeniorUnitHead && (
        <SeniorUnitHeadConfigModal
          isOpen={showSeniorConfigModal}
          onClose={() => setShowSeniorConfigModal(false)}
          isDark={isDark}
          fact1Items={factCategories1}
          fact2Items={factCategories2}
          onRefresh={refreshFactCategories}
          initialFact={seniorModalFact}
          initialDept={seniorModalDept}
        />
      )}
    </div>
  );
}
